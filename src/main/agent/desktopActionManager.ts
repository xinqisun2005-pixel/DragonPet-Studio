import { spawn } from 'node:child_process';
import { Dirent, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WhitelistEntry } from '../../shared/types';

export interface DesktopLaunchDrivers {
  openExternalUrl: (url: string) => Promise<void>;
  openLocalPath: (targetPath: string) => Promise<string>;
}

export interface LocalFileMatch {
  name: string;
  path: string;
  sizeKb: number;
  modifiedAt: string;
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.vscode',
  '__pycache__',
  '$recycle.bin',
  'system volume information',
  'appdata'
]);

export function sanitizeTargetString(raw: string): string {
  return raw.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
}

function resolveWindowsSystemExe(command: string): string | null {
  if (process.platform !== 'win32') return null;
  const lower = command.toLowerCase();
  if (lower === 'code' || lower === 'code.exe') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const candidates = [
      localAppData
        ? path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe')
        : '',
      'C:\\Program Files\\Microsoft VS Code\\Code.exe',
      'C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe'
    ].filter(Boolean);
    return candidates.find((p) => existsSync(p)) ?? null;
  }
  if (lower.endsWith('.exe') && !command.includes('\\') && !command.includes('/')) {
    const winDir = process.env.WINDIR || 'C:\\Windows';
    const candidates = [
      path.join(winDir, 'System32', command),
      path.join(winDir, command)
    ];
    return candidates.find((p) => existsSync(p)) ?? null;
  }
  return null;
}

function spawnDetachedSafe(
  command: string,
  args: string[],
  windowsHide = false
): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide,
        shell: false
      });
      let settled = false;
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, error: err.message });
        }
      });
      child.once('spawn', () => {
        if (!settled) {
          settled = true;
          child.unref();
          resolve({ ok: true });
        }
      });
      setTimeout(() => {
        if (!settled) {
          settled = true;
          child.unref();
          resolve({ ok: true });
        }
      }, 300);
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

const SAFE_COMMAND_PATTERN = /^[a-zA-Z0-9._-]+$/;

export function matchWhitelistEntry(
  query: string,
  whitelist: WhitelistEntry[]
): WhitelistEntry | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;

  const enabled = whitelist.filter((w) => w.enabled);

  // 1. Exact ID / Name / Alias match
  for (const item of enabled) {
    if (
      item.id.toLowerCase() === q ||
      item.name.toLowerCase() === q ||
      item.aliases.some((a) => a.toLowerCase() === q)
    ) {
      return item;
    }
  }

  // 2. Substring match
  for (const item of enabled) {
    if (
      item.name.toLowerCase().includes(q) ||
      q.includes(item.name.toLowerCase()) ||
      item.aliases.some(
        (a) => a.toLowerCase().includes(q) || (a.length >= 2 && q.includes(a.toLowerCase()))
      )
    ) {
      return item;
    }
  }

  return null;
}

export async function openWhitelistedTarget(
  query: string,
  whitelist: WhitelistEntry[],
  drivers: DesktopLaunchDrivers
): Promise<{
  ok: boolean;
  entry?: WhitelistEntry;
  error?: string;
  availableNames: string[];
}> {
  const enabledNames = whitelist.filter((w) => w.enabled).map((w) => w.name);
  const entry = matchWhitelistEntry(query, whitelist);
  if (!entry) {
    return {
      ok: false,
      error: `安全白名单中未找到匹配「${query}」的已启用项目。当前白名单仅允许：${enabledNames.join('、') || '（空）'}。用户可在设置页自由添加。`,
      availableNames: enabledNames
    };
  }

  const target = sanitizeTargetString(entry.target);
  if (!target) {
    return {
      ok: false,
      entry,
      error: `白名单条目「${entry.name}」的目标路径为空。`,
      availableNames: enabledNames
    };
  }

  const effectiveKind: 'app' | 'url' =
    entry.kind === 'url' || /^https?:\/\//i.test(target) ? 'url' : 'app';

  if (effectiveKind === 'url') {
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      return {
        ok: false,
        entry,
        error: `无效的网址格式：${target}`,
        availableNames: enabledNames
      };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        entry,
        error: `出于安全限制，仅允许打开 http/https 网址（拒绝 ${parsed.protocol}）。`,
        availableNames: enabledNames
      };
    }
    await drivers.openExternalUrl(parsed.toString());
    return { ok: true, entry, availableNames: enabledNames };
  }

  // kind === 'app'
  const resolvedTarget = resolveWindowsSystemExe(target) ?? target;

  if (path.isAbsolute(resolvedTarget) || existsSync(resolvedTarget)) {
    if (!existsSync(resolvedTarget)) {
      return {
        ok: false,
        entry,
        error: `白名单程序路径不存在：${resolvedTarget}，请在设置页重新选择正确的程序路径。`,
        availableNames: enabledNames
      };
    }
    const errMsg = await drivers.openLocalPath(resolvedTarget);
    if (errMsg) {
      return {
        ok: false,
        entry,
        error: `启动应用失败：${errMsg}`,
        availableNames: enabledNames
      };
    }
    return { ok: true, entry, availableNames: enabledNames };
  }

  // Safe command name without shell metacharacters (e.g. notepad.exe, calc.exe, code)
  if (!SAFE_COMMAND_PATTERN.test(resolvedTarget)) {
    return {
      ok: false,
      entry,
      error: `出于安全沙箱策略，仅允许启动绝对路径程序或纯命令名（拒绝含特殊字符的目标：${resolvedTarget}）。`,
      availableNames: enabledNames
    };
  }

  let launchRes: { ok: true } | { ok: false; error: string };
  if (process.platform === 'darwin') {
    launchRes = await spawnDetachedSafe('open', ['-a', resolvedTarget], false);
  } else if (process.platform === 'win32' && !resolvedTarget.toLowerCase().endsWith('.exe')) {
    launchRes = await spawnDetachedSafe(
      'cmd.exe',
      ['/d', '/c', 'start', '', resolvedTarget],
      true
    );
  } else {
    launchRes = await spawnDetachedSafe(resolvedTarget, [], false);
  }

  if (!launchRes.ok) {
    return {
      ok: false,
      entry,
      error: `无法启动「${entry.name}」：${launchRes.error}`,
      availableNames: enabledNames
    };
  }
  return { ok: true, entry, availableNames: enabledNames };
}

export async function searchLocalFiles(
  keyword: string,
  allowedDirs: string[],
  maxResults = 15
): Promise<{
  matches: LocalFileMatch[];
  searchedDirs: string[];
  truncated: boolean;
}> {
  const cleanKeyword = keyword.trim().toLowerCase();
  const limit = Math.max(1, Math.min(30, maxResults));
  const validDirs = Array.from(
    new Set(
      allowedDirs
        .map((d) => d.trim())
        .filter((d) => d && existsSync(d))
        .map((d) => path.resolve(d))
    )
  );

  if (!cleanKeyword || validDirs.length === 0) {
    return { matches: [], searchedDirs: validDirs, truncated: false };
  }

  const matches: Array<LocalFileMatch & { score: number }> = [];
  let visited = 0;
  const maxVisited = 4000;
  let truncated = false;

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4 || visited >= maxVisited) {
      if (visited >= maxVisited) truncated = true;
      return;
    }

    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (visited >= maxVisited) {
        truncated = true;
        return;
      }
      visited += 1;

      const lowerName = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (lowerName.startsWith('.') || SKIP_DIRS.has(lowerName)) continue;
        await walk(path.join(dir, entry.name), depth + 1);
        continue;
      }

      if (lowerName.includes(cleanKeyword)) {
        const fullPath = path.join(dir, entry.name);
        try {
          const stat = await fs.stat(fullPath);
          const exactBonus = lowerName.startsWith(cleanKeyword) ? 2 : 1;
          matches.push({
            name: entry.name,
            path: fullPath,
            sizeKb: Math.max(0.1, Math.round((stat.size / 1024) * 10) / 10),
            modifiedAt: new Date(stat.mtimeMs).toLocaleString('zh-CN', { hour12: false }),
            score: exactBonus * 1e12 + stat.mtimeMs
          });
        } catch {
          // Ignore unreadable file
        }
      }
    }
  };

  for (const dir of validDirs) {
    await walk(dir, 0);
  }

  matches.sort((a, b) => b.score - a.score);
  return {
    matches: matches.slice(0, limit).map(({ score: _s, ...rest }) => rest),
    searchedDirs: validDirs,
    truncated: truncated || matches.length > limit
  };
}
