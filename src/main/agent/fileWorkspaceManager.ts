import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DesktopLaunchDrivers, openWhitelistedTarget } from './desktopActionManager';
import { WhitelistEntry } from '../../shared/types';

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svgz',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.msi', '.lnk',
  '.mp3', '.wav', '.ogg', '.flac', '.mp4', '.avi', '.mkv', '.mov',
  '.gguf', '.onnx', '.pt', '.pth', '.ckpt', '.safetensors',
  '.ttf', '.otf', '.woff', '.woff2', '.db', '.sqlite', '.sqlite3'
]);

const MAX_READ_BYTES = 128 * 1024; // 128 KB text safety cap
const MAX_READ_CHARS = 12000;

export function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootDir);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function isPathInsideAnyDir(targetPath: string, allowedDirs: string[]): boolean {
  const validRoots = allowedDirs.map((d) => d.trim()).filter(Boolean);
  return validRoots.some((root) => isPathInsideDir(targetPath, root));
}

export function isLikelyBinaryExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

function bufferLooksBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  let nonTextCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i];
    if (b === 0) return true; // NUL byte is definitive binary indicator
    if (b < 7 || (b > 14 && b < 32)) {
      nonTextCount += 1;
    }
  }
  return sampleLen > 0 && nonTextCount / sampleLen > 0.15;
}

export function resolveVsCodeExecutable(): string | null {
  if (process.platform === 'win32') {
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
  return null;
}

export async function openPathInVsCode(
  targetPath: string,
  drivers: DesktopLaunchDrivers
): Promise<{ ok: boolean; openedWith: string; error?: string }> {
  const resolved = path.resolve(targetPath);
  if (!existsSync(resolved)) {
    return { ok: false, openedWith: 'none', error: `路径不存在：${resolved}` };
  }

  // Binary non-code files (PDF, Office, images, executables) -> open with system default viewer
  if (isLikelyBinaryExtension(resolved)) {
    const err = await drivers.openLocalPath(resolved);
    if (err) {
      return { ok: false, openedWith: 'system', error: err };
    }
    return { ok: true, openedWith: '系统默认程序' };
  }

  const codeExe = resolveVsCodeExecutable();
  if (codeExe) {
    const { spawn } = await import('node:child_process');
    try {
      const child = spawn(codeExe, [resolved], {
        detached: true,
        stdio: 'ignore',
        shell: false
      });
      child.unref();
      return { ok: true, openedWith: 'VS Code' };
    } catch (err) {
      return {
        ok: false,
        openedWith: 'VS Code',
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  // Fallback to whitelist VS Code or OS default
  const fallbackEntry: WhitelistEntry[] = [
    {
      id: 'tmp-vscode',
      name: 'VS Code',
      aliases: [],
      kind: 'app',
      target: resolved,
      enabled: true
    }
  ];
  const res = await openWhitelistedTarget('VS Code', fallbackEntry, drivers);
  return {
    ok: res.ok,
    openedWith: '系统默认程序',
    error: res.error
  };
}

/**
 * Strictly read-only file reader locked inside `allowedDirs` (+ `draftsDir`).
 * Refuses binary files and path traversal outside authorized directories.
 */
export async function readAuthorizedFile(
  filePath: string,
  allowedDirs: string[],
  draftsDir: string
): Promise<{
  ok: boolean;
  path?: string;
  isBinary?: boolean;
  truncated?: boolean;
  content?: string;
  sizeBytes?: number;
  error?: string;
}> {
  const cleanPath = filePath.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
  if (!cleanPath) {
    return { ok: false, error: '请提供要读取的文件完整路径。' };
  }

  const resolved = path.resolve(cleanPath);
  const readableRoots = [...allowedDirs, draftsDir].filter(Boolean);
  if (!isPathInsideAnyDir(resolved, readableRoots)) {
    return {
      ok: false,
      error: `安全沙箱拦截：文件「${resolved}」不在已授权的可读取目录或草稿目录内。`
    };
  }

  if (!existsSync(resolved)) {
    return { ok: false, error: `文件不存在：${resolved}` };
  }

  // Resolve symlinks to prevent symlink escape outside allowed roots
  const realPath = await fs.realpath(resolved);
  if (!isPathInsideAnyDir(realPath, readableRoots)) {
    return {
      ok: false,
      error: '安全沙箱拦截：检测到符号链接指向授权目录之外，已拒绝读取。'
    };
  }

  const stat = await fs.stat(realPath);
  if (!stat.isFile()) {
    return { ok: false, error: `目标不是普通文件：${realPath}` };
  }

  if (isLikelyBinaryExtension(realPath)) {
    return {
      ok: false,
      path: realPath,
      isBinary: true,
      sizeBytes: stat.size,
      error: `「${path.basename(realPath)}」属于二进制文件，禁止按纯文本读取或修改；你可以调用 open_in_vscode 用对应程序打开它。`
    };
  }

  const fh = await fs.open(realPath, 'r');
  try {
    const readLen = Math.min(stat.size, MAX_READ_BYTES);
    const buf = Buffer.alloc(readLen);
    await fh.read(buf, 0, readLen, 0);

    if (bufferLooksBinary(buf)) {
      return {
        ok: false,
        path: realPath,
        isBinary: true,
        sizeBytes: stat.size,
        error: `「${path.basename(realPath)}」内容包含二进制字节，已拒绝文本读取。`
      };
    }

    const rawText = buf.toString('utf-8');
    const truncated = stat.size > MAX_READ_BYTES || rawText.length > MAX_READ_CHARS;
    const content = truncated
      ? `${rawText.slice(0, MAX_READ_CHARS)}\n\n...(文件较长，已截断)`
      : rawText;

    return {
      ok: true,
      path: realPath,
      isBinary: false,
      truncated,
      sizeBytes: stat.size,
      content
    };
  } finally {
    await fh.close();
  }
}

function sanitizeDraftFileName(rawName: string): string {
  const base = path.basename(rawName.trim() || 'agent-note.md');
  const safe = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return safe || 'agent-note.md';
}

/**
 * Ultra-conservative draft-only writer:
 * NEVER modifies or overwrites any original file.
 * All edits and newly created files are written exclusively inside `draftsDir`
 * with a timestamp prefix, then opened directly in VS Code for manual review/merge.
 */
export async function writeIsolatedDraftFile(params: {
  fileName: string;
  content: string;
  sourcePath?: string;
  draftsDir: string;
  drivers: DesktopLaunchDrivers;
  autoOpenVsCode?: boolean;
}): Promise<{
  ok: boolean;
  draftPath?: string;
  openedWith?: string;
  error?: string;
}> {
  const { fileName, content, sourcePath, draftsDir, drivers, autoOpenVsCode = true } = params;
  if (!draftsDir || !draftsDir.trim()) {
    return { ok: false, error: '未配置专属草稿目录，已拒绝写入。' };
  }

  const safeName = sanitizeDraftFileName(fileName);
  if (isLikelyBinaryExtension(safeName)) {
    return {
      ok: false,
      error: `安全拦截：禁止向草稿箱写入二进制/可执行扩展名文件（${path.extname(safeName)}）。`
    };
  }

  const rootDrafts = path.resolve(draftsDir.trim());
  await fs.mkdir(rootDrafts, { recursive: true });

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(
    now.getHours()
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

  const ext = path.extname(safeName) || '.txt';
  const stem = path.basename(safeName, path.extname(safeName));
  const finalFileName = `${stamp}_${stem}.draft${ext}`;
  const draftPath = path.resolve(rootDrafts, finalFileName);

  // Double-check strict containment inside draftsDir
  if (!isPathInsideDir(draftPath, rootDrafts)) {
    return { ok: false, error: '安全沙箱拦截：目标草稿路径越界。' };
  }

  const headerComment =
    sourcePath && (ext === '.md' || ext === '.txt')
      ? `<!-- DragonPet Agent 草稿副本 | 对应源文件: ${sourcePath} -->\n\n`
      : '';

  await fs.writeFile(draftPath, `${headerComment}${content}`, 'utf-8');

  let openedWith = '未自动打开';
  if (autoOpenVsCode) {
    const openRes = await openPathInVsCode(draftPath, drivers);
    openedWith = openRes.ok ? openRes.openedWith : `打开失败(${openRes.error})`;
  }

  return {
    ok: true,
    draftPath,
    openedWith
  };
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

export function isImageExtension(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export async function loadAttachedContextForPrompt(filePaths: string[]): Promise<{
  textBlocks: string[];
  firstImageDataUrl?: string;
}> {
  const textBlocks: string[] = [];
  let firstImageDataUrl: string | undefined;

  for (const rawPath of filePaths.slice(0, 4)) {
    const resolved = path.resolve(rawPath);
    if (!existsSync(resolved)) continue;
    const stat = await fs.stat(resolved).catch(() => null);
    if (!stat || !stat.isFile()) continue;

    const base = path.basename(resolved);
    if (isImageExtension(resolved)) {
      if (!firstImageDataUrl && stat.size <= 8 * 1024 * 1024) {
        const buf = await fs.readFile(resolved);
        const ext = path.extname(resolved).toLowerCase().replace('.', '');
        const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext || 'png'}`;
        firstImageDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      }
      continue;
    }

    if (isLikelyBinaryExtension(resolved)) {
      textBlocks.push(`[用户附加了二进制文件: ${base} (${resolved})，请勿按文本读取，如需查看可建议用默认程序打开]`);
      continue;
    }

    const fh = await fs.open(resolved, 'r');
    try {
      const readLen = Math.min(stat.size, 32 * 1024);
      const buf = Buffer.alloc(readLen);
      await fh.read(buf, 0, readLen, 0);
      if (bufferLooksBinary(buf)) {
        textBlocks.push(`[用户附加了二进制文件: ${base} (${resolved})]`);
        continue;
      }
      const rawText = buf.toString('utf-8');
      const clipped =
        rawText.length > 8000 ? `${rawText.slice(0, 8000)}\n...(已截断)` : rawText;
      textBlocks.push(
        `【用户附加文件：${base}】\n路径：${resolved}\n\`\`\`\n${clipped}\n\`\`\``
      );
    } finally {
      await fh.close();
    }
  }

  return { textBlocks, firstImageDataUrl };
}

/**
 * Saves a structured Markdown error-analysis report inside `<activeWorkspaceDir>/DragonPet-Reports/`
 * (or `<draftsDir>/DragonPet-Reports/` when no workspace is selected). Never overwrites existing files.
 */
export async function writeDiagnosisMarkdownReport(params: {
  prompt: string;
  analysisText: string;
  modelName: string;
  workspaceDir?: string;
  draftsDir: string;
  kindLabel?: string;
}): Promise<{ reportPath: string; reportFileName: string }> {
  const baseRoot =
    params.workspaceDir && params.workspaceDir.trim() && existsSync(params.workspaceDir.trim())
      ? path.resolve(params.workspaceDir.trim())
      : path.resolve(params.draftsDir.trim());
  const reportDir = path.join(baseRoot, 'DragonPet-Reports');
  await fs.mkdir(reportDir, { recursive: true });

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(
    now.getHours()
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const label = params.kindLabel || '报错解析';
  const reportFileName = `${stamp}_${label}.md`;
  const reportPath = path.join(reportDir, reportFileName);

  const md = [
    `# DragonPet ${label}报告`,
    '',
    `- **生成时间**：${now.toLocaleString('zh-CN', { hour12: false })}`,
    `- **分析模型**：\`${params.modelName}\``,
    `- **所属工作区**：\`${baseRoot}\``,
    '',
    '## 提问内容',
    '',
    params.prompt.trim(),
    '',
    '## 详细解析与修复建议',
    '',
    params.analysisText.trim(),
    ''
  ].join('\n');

  await fs.writeFile(reportPath, md, 'utf-8');
  return { reportPath, reportFileName };
}
