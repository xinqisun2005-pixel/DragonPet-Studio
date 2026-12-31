import { Dirent, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SkillEntry } from '../../shared/types';

function parseFrontmatter(raw: string): {
  name?: string;
  description?: string;
  body: string;
} {
  const clean = raw.replace(/^\uFEFF/, '');
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { body: clean.trim() };
  }

  const yamlBlock = match[1];
  const body = match[2].trim();
  let name: string | undefined;
  let description: string | undefined;

  const lines = yamlBlock.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let val = kv[2].trim();

    // Handle YAML folded/literal multiline strings (>, |)
    if (val === '>' || val === '|') {
      const chunks: string[] = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
        i += 1;
        chunks.push(lines[i].trim());
      }
      val = chunks.join(' ');
    } else {
      val = val.replace(/^["']|["']$/g, '').trim();
    }

    if (key === 'name' && val) name = val;
    if (key === 'description' && val) description = val;
  }

  return { name, description, body };
}

function normalizeSlug(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', 'dist', 'build']);

export class SkillManager {
  private skills: SkillEntry[] = [];
  private onChange?: (skills: SkillEntry[]) => void;

  setChangeListener(cb: (skills: SkillEntry[]) => void): void {
    this.onChange = cb;
  }

  getAll(): SkillEntry[] {
    return [...this.skills];
  }

  getEnabled(): SkillEntry[] {
    return this.skills.filter((s) => s.enabled);
  }

  async scan(
    skillsDirs: string[],
    disabledSkillIds: string[] = [],
    activeWorkspaceDir?: string
  ): Promise<SkillEntry[]> {
    const disabledSet = new Set(disabledSkillIds.map((s) => s.toLowerCase()));
    const rootCandidates = [...skillsDirs];
    if (activeWorkspaceDir?.trim()) {
      const ws = path.resolve(activeWorkspaceDir.trim());
      for (const rel of ['.agent/skills', 'skills']) {
        const sub = path.join(ws, rel);
        if (existsSync(sub)) rootCandidates.push(sub);
      }
    }

    const uniqueRoots = Array.from(
      new Set(
        rootCandidates
          .map((d) => d.trim())
          .filter((d) => d && existsSync(d))
          .map((d) => path.resolve(d))
      )
    );

    const discovered: SkillEntry[] = [];
    const seenIds = new Set<string>();

    for (const rootDir of uniqueRoots) {
      await this.scanRoot(rootDir, rootDir, 0, disabledSet, seenIds, discovered);
    }

    discovered.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    this.skills = discovered;
    this.onChange?.(this.getAll());
    return this.getAll();
  }

  private async scanRoot(
    rootDir: string,
    currentDir: string,
    depth: number,
    disabledSet: Set<string>,
    seenIds: Set<string>,
    out: SkillEntry[]
  ): Promise<void> {
    if (depth > 3) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    // If this directory directly contains SKILL.md, treat it as a skill package and don't recurse deeper
    const skillMd = entries.find(
      (e) => e.isFile() && e.name.toLowerCase() === 'skill.md'
    );
    if (skillMd) {
      const filePath = path.join(currentDir, skillMd.name);
      const fallbackName = path.basename(currentDir);
      await this.tryAddSkillFile(filePath, rootDir, fallbackName, disabledSet, seenIds, out);
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        await this.scanRoot(rootDir, fullPath, depth + 1, disabledSet, seenIds, out);
      } else if (
        depth === 0 &&
        entry.isFile() &&
        entry.name.toLowerCase().endsWith('.md') &&
        entry.name.toLowerCase() !== 'readme.md'
      ) {
        // Also support flat standalone `.md` skill files placed directly inside a user's skills folder
        const fallbackName = path.basename(entry.name, path.extname(entry.name));
        await this.tryAddSkillFile(fullPath, rootDir, fallbackName, disabledSet, seenIds, out);
      }
    }
  }

  private async tryAddSkillFile(
    filePath: string,
    rootDir: string,
    fallbackName: string,
    disabledSet: Set<string>,
    seenIds: Set<string>,
    out: SkillEntry[]
  ): Promise<void> {
    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      const { name, description, body } = parseFrontmatter(raw);
      const skillName = (name || fallbackName).trim();
      const id = skillName.toLowerCase().replace(/\s+/g, '-');
      if (!skillName || seenIds.has(id)) return;
      seenIds.add(id);

      const firstLine = body
        .split(/\r?\n/)
        .map((l) => l.replace(/^#+\s*/, '').trim())
        .find((l) => l.length > 0);
      const desc = (description || firstLine || `来自 ${path.basename(rootDir)} 的自定义技能`).slice(
        0,
        180
      );

      out.push({
        id,
        name: skillName,
        description: desc,
        filePath,
        rootDir,
        enabled: !disabledSet.has(id)
      });
    } catch {
      // Ignore unreadable skill file
    }
  }

  findSkill(query: string): SkillEntry | undefined {
    const q = query.trim().replace(/^\/+/, '');
    if (!q) return undefined;
    const qLower = q.toLowerCase();
    const qSlug = normalizeSlug(q);

    return (
      this.skills.find((s) => s.id === qLower || s.name.toLowerCase() === qLower) ??
      this.skills.find((s) => normalizeSlug(s.name) === qSlug || normalizeSlug(s.id) === qSlug)
    );
  }

  async loadSkillInstructions(query: string): Promise<{
    ok: boolean;
    skill?: SkillEntry;
    instructions?: string;
    error?: string;
  }> {
    const skill = this.findSkill(query);
    if (!skill) {
      return {
        ok: false,
        error: `未找到名为「${query}」的技能。当前已加载技能：${this.getEnabled()
          .map((s) => `/${s.name}`)
          .join('、') || '（无）'}`
      };
    }
    if (!skill.enabled) {
      return {
        ok: false,
        skill,
        error: `技能「${skill.name}」已在技能库中被停用，请在左侧「技能库 Skills」重新开启。`
      };
    }
    try {
      const raw = await fs.readFile(skill.filePath, 'utf-8');
      const { body } = parseFrontmatter(raw);
      const clipped =
        body.length > 16000 ? `${body.slice(0, 16000)}\n\n...(技能说明过长已截断)` : body;
      return { ok: true, skill, instructions: clipped };
    } catch (err) {
      return {
        ok: false,
        skill,
        error: `读取技能文件失败：${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  buildSkillsIndexPrompt(): string {
    const enabled = this.getEnabled();
    if (enabled.length === 0) return '';
    const lines = enabled.slice(0, 24).map((s) => `- /${s.name}: ${s.description}`);
    return [
      '【已安装的 Agent Skills 技能库】',
      '当用户请求匹配下列某个技能领域时，可调用 read_skill 工具读取其完整规范并严格按技能流程执行：',
      ...lines
    ].join('\n');
  }
}
