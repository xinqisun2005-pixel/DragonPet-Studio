import { app, protocol } from 'electron';
import { Dirent, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  LoadedMod,
  ModCharacterConfig,
  ModManifest,
  ModPersonaConfig,
  PresetBehavior,
  SpriteAnimationDef
} from '../shared/types';

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

interface ModRecord {
  mod: LoadedMod;
  rootDir: string;
}

interface AboutMeAnimationItem {
  id: string;
  name?: string;
  category?: string;
  sources?: {
    webp?: string;
    audio?: string;
  };
  spritesheet?: {
    frameWidth: number;
    frameHeight: number;
    columns: number;
    rows: number;
    frameCount: number;
    fps: number;
  };
  facing?: 'left' | 'right';
}

interface AboutMeManifest {
  schemaVersion: number;
  id?: string;
  name?: string;
  canvasWidth?: number;
  canvasHeight?: number;
  idleAnimationId?: string;
  movement?: {
    leftAnimationId?: string;
    rightAnimationId?: string;
    dragAnimationId?: string;
  };
  animations?: AboutMeAnimationItem[];
}

interface AboutMeActionsFile {
  animations?: AboutMeAnimationItem[];
}

const MOD_README_GUIDE = `DragonPet 外部 Mod 目录
=======================
此目录完全独立于桌面宠物主程序本体，你可以随时放入或替换角色包。

支持两种 Mod 格式：
1. 标准 DragonPet Mod：包含 manifest.json + character.json + persona.json + behaviors.json + assets/
2. 兼容 aboutme-pets 角色包：直接放入含 manifest.json + actions.json + spritesheet/ 的目录即可！
`;

function parseJsonSafe<T>(raw: string): T {
  return JSON.parse(raw.replace(/^\uFEFF/, '')) as T;
}

function hasValidIdleAnim(idle?: SpriteAnimationDef): boolean {
  if (!idle) return false;
  return Boolean(idle.frames?.length || idle.spritesheet?.src);
}

function buildDefaultAboutMePersona(displayName: string): ModPersonaConfig {
  return {
    displayName,
    systemPrompt: `你是住在用户桌面上的二次元桌面宠物“${displayName}”，性格活泼可爱又贴心，喜欢用简短自然的口语陪伴用户工作、写代码和日常聊天。`,
    greeting: `${displayName} 报道！今天也要元气满满哦~`,
    randomLines: [
      '工作再忙也要记得眨眨眼、喝一口水呀~',
      '刚才好像看见你敲键盘超认真的！',
      '随时可以戳我、拎起我或者找我聊天哦~'
    ],
    dragLines: ['呀！怎么突然把我拎起来了啦~', '好高好高！快放我下来！'],
    patLines: ['嘿嘿，摸头好开心~', '收到你的能量补充啦！'],
    sleepLines: ['呼……先小憩一下……']
  };
}

export class ModManager {
  private readonly builtinModsDir: string;
  private readonly userModsDir: string;
  private registry = new Map<string, ModRecord>();

  constructor() {
    this.builtinModsDir = app.isPackaged
      ? path.join(process.resourcesPath, 'builtin-mods')
      : path.join(app.getAppPath(), 'builtin-mods');
    this.userModsDir = path.join(app.getPath('userData'), 'mods');
  }

  getExternalModsDirs(customModsDir?: string): string[] {
    const candidates: string[] = [this.userModsDir];

    if (app.isPackaged) {
      const runtimeDir =
        process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
      const exeDir = path.dirname(app.getPath('exe'));
      const probeDirs = [
        path.join(exeDir, 'mods'),
        path.join(runtimeDir, 'mods'),
        path.resolve(runtimeDir, '..', 'mods'),
        path.resolve(exeDir, '..', '..', 'mods')
      ];
      for (const p of probeDirs) {
        if (existsSync(p)) candidates.push(p);
      }
    } else {
      const devMods = path.join(app.getAppPath(), 'mods');
      if (existsSync(devMods)) candidates.push(devMods);
    }

    if (customModsDir && customModsDir.trim()) {
      candidates.push(path.resolve(customModsDir.trim()));
    }

    const unique = new Set<string>();
    for (const dir of candidates) {
      unique.add(path.resolve(dir));
    }
    return Array.from(unique);
  }

  getPrimaryExternalModsDir(customModsDir?: string): string {
    if (customModsDir && customModsDir.trim() && existsSync(customModsDir.trim())) {
      return path.resolve(customModsDir.trim());
    }
    const dirs = this.getExternalModsDirs(customModsDir);
    // Prefer an existing workspace/portable mods dir over empty AppData dir
    for (let i = dirs.length - 1; i >= 0; i--) {
      if (dirs[i] !== path.resolve(this.userModsDir) && existsSync(dirs[i])) {
        return dirs[i];
      }
    }
    return this.userModsDir;
  }

  async ensureUserModsDir(): Promise<void> {
    await fs.mkdir(this.userModsDir, { recursive: true });
    const guidePath = path.join(this.userModsDir, 'README.txt');
    try {
      await fs.access(guidePath);
    } catch {
      await fs.writeFile(guidePath, MOD_README_GUIDE, 'utf-8');
    }
  }

  registerProtocol(): void {
    protocol.handle('pet-mod', async (request) => {
      try {
        const parsed = new URL(request.url);
        const modId = decodeURIComponent(parsed.hostname);
        const relPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
        const record = this.registry.get(modId);

        if (!record || !relPath) {
          return new Response('Mod resource not found', { status: 404 });
        }

        const resolvedRoot = path.resolve(record.rootDir);
        const targetPath = path.resolve(resolvedRoot, relPath);
        if (
          targetPath !== resolvedRoot &&
          !targetPath.startsWith(resolvedRoot + path.sep)
        ) {
          return new Response('Forbidden path', { status: 403 });
        }

        const data = await fs.readFile(targetPath);
        const ext = path.extname(targetPath).toLowerCase();
        const contentType = MIME_MAP[ext] ?? 'application/octet-stream';
        return new Response(data, {
          status: 200,
          headers: { 'Content-Type': contentType }
        });
      } catch {
        return new Response('Resource read error', { status: 404 });
      }
    });
  }

  async scanMods(customModsDir?: string): Promise<LoadedMod[]> {
    await this.ensureUserModsDir();
    const nextRegistry = new Map<string, ModRecord>();

    await this.scanDirectory(this.builtinModsDir, true, nextRegistry);
    for (const extDir of this.getExternalModsDirs(customModsDir)) {
      await this.scanDirectory(extDir, false, nextRegistry);
    }

    this.registry = nextRegistry;
    return Array.from(this.registry.values()).map((r) => r.mod);
  }

  getMod(modId: string): LoadedMod | undefined {
    return this.registry.get(modId)?.mod;
  }

  private async scanDirectory(
    dirPath: string,
    isBuiltin: boolean,
    target: Map<string, ModRecord>
  ): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const modRoot = path.join(dirPath, entry.name);
      const loaded = await this.loadSingleMod(modRoot, entry.name, isBuiltin);
      if (loaded) {
        target.set(loaded.manifest.id, { mod: loaded, rootDir: modRoot });
      }
    }
  }

  private async loadSingleMod(
    modRoot: string,
    folderName: string,
    isBuiltin: boolean
  ): Promise<LoadedMod | null> {
    try {
      const manifestRaw = await fs.readFile(path.join(modRoot, 'manifest.json'), 'utf-8');
      const parsedManifest = parseJsonSafe<Record<string, unknown>>(manifestRaw);

      if (typeof parsedManifest.schemaVersion === 'number') {
        return await this.loadAboutMePack(
          modRoot,
          folderName,
          parsedManifest as unknown as AboutMeManifest,
          isBuiltin
        );
      }

      const manifest = parsedManifest as unknown as ModManifest;
      const characterRaw = await fs.readFile(path.join(modRoot, 'character.json'), 'utf-8');
      const personaRaw = await fs.readFile(path.join(modRoot, 'persona.json'), 'utf-8');

      const character = parseJsonSafe<ModCharacterConfig>(characterRaw);
      const persona = parseJsonSafe<ModPersonaConfig>(personaRaw);

      let behaviors: PresetBehavior[] = [];
      try {
        const behaviorsRaw = await fs.readFile(path.join(modRoot, 'behaviors.json'), 'utf-8');
        behaviors = parseJsonSafe<PresetBehavior[]>(behaviorsRaw);
      } catch {
        behaviors = [];
      }

      if (!manifest.id) manifest.id = folderName;
      if (!hasValidIdleAnim(character.animations?.idle)) return null;

      return {
        manifest,
        character,
        persona,
        behaviors,
        baseUrl: `pet-mod://${encodeURIComponent(manifest.id)}`,
        isBuiltin
      };
    } catch {
      return null;
    }
  }

  private async loadAboutMePack(
    modRoot: string,
    folderName: string,
    rawManifest: AboutMeManifest,
    isBuiltin: boolean
  ): Promise<LoadedMod | null> {
    let actionsList: AboutMeAnimationItem[] = [];
    try {
      const actionsRaw = await fs.readFile(path.join(modRoot, 'actions.json'), 'utf-8');
      const parsedActions = parseJsonSafe<AboutMeActionsFile>(actionsRaw);
      actionsList = parsedActions.animations ?? [];
    } catch {
      actionsList = [];
    }

    const mergedMap = new Map<string, AboutMeAnimationItem>();
    for (const item of rawManifest.animations ?? []) {
      if (item.id && item.sources?.webp && item.spritesheet) {
        mergedMap.set(item.id, item);
      }
    }
    for (const item of actionsList) {
      if (item.id && item.sources?.webp && item.spritesheet) {
        mergedMap.set(item.id, item);
      }
    }

    if (mergedMap.size === 0) return null;

    const toAnimDef = (
      item: AboutMeAnimationItem,
      defaultFacing: 'left' | 'right',
      loop = true
    ): SpriteAnimationDef => ({
      spritesheet: {
        src: item.sources!.webp!,
        frameWidth: item.spritesheet!.frameWidth,
        frameHeight: item.spritesheet!.frameHeight,
        columns: item.spritesheet!.columns,
        rows: item.spritesheet!.rows,
        frameCount: item.spritesheet!.frameCount
      },
      fps: item.spritesheet!.fps || 12,
      loop,
      flipWhenLeft: (item.facing ?? defaultFacing) === 'left',
      audio: item.sources?.audio
    });

    const firstItem = Array.from(mergedMap.values())[0];
    const defaultFacing: 'left' | 'right' = firstItem?.facing ?? 'left';

    const findByPriority = (candidates: Array<string | undefined>): AboutMeAnimationItem => {
      for (const id of candidates) {
        if (id && mergedMap.has(id)) return mergedMap.get(id)!;
      }
      return firstItem;
    };

    const idleItem = findByPriority([rawManifest.idleAnimationId, '待机呼吸休闲']);
    const walkItem = findByPriority([
      '原地漂浮踏步',
      rawManifest.movement?.leftAnimationId,
      '原地左转奔跑'
    ]);
    const dragItem = findByPriority([
      rawManifest.movement?.dragAnimationId,
      '被鼠标拖拽悬空反馈'
    ]);
    const landItem = findByPriority(['原地重力下蹲压缩', idleItem.id]);
    const patItem = findByPriority(['开心跃动', '元气挥手', '害羞惊讶', idleItem.id]);
    const sleepItem = findByPriority(['原地小憩沉眠', '打瞌睡被惊醒', idleItem.id]);
    const talkItem = findByPriority(['元气挥手', '对屏碎碎念', '思考冒泡', idleItem.id]);

    const customAnimations: Record<string, SpriteAnimationDef> = {};
    const behaviors: PresetBehavior[] = [];

    for (const item of mergedMap.values()) {
      customAnimations[item.id] = toAnimDef(item, defaultFacing, true);
      const durationMs = Math.max(
        3500,
        Math.round((item.spritesheet!.frameCount / (item.spritesheet!.fps || 12)) * 1000)
      );
      behaviors.push({
        id: item.id,
        label: item.name ?? item.id,
        category: item.category ?? '全部',
        state: 'custom',
        customAnimKey: item.id,
        durationMs
      });
    }

    const srcW = rawManifest.canvasWidth || 640;
    const srcH = rawManifest.canvasHeight || 360;
    const displayW = 384;
    const displayH = Math.round((displayW * srcH) / srcW);

    let persona: ModPersonaConfig;
    try {
      const personaRaw = await fs.readFile(path.join(modRoot, 'persona.json'), 'utf-8');
      persona = parseJsonSafe<ModPersonaConfig>(personaRaw);
    } catch {
      persona = buildDefaultAboutMePersona(rawManifest.name ?? folderName);
    }

    let manifestMeta: Partial<ModManifest> = {};
    try {
      const customMetaRaw = await fs.readFile(
        path.join(modRoot, 'dragonpet.json'),
        'utf-8'
      );
      manifestMeta = parseJsonSafe<Partial<ModManifest>>(customMetaRaw);
    } catch {
      manifestMeta = {};
    }

    const modId = manifestMeta.id || folderName;
    const manifest: ModManifest = {
      id: modId,
      name: manifestMeta.name || rawManifest.name || folderName,
      version: manifestMeta.version || '1.0.0',
      author: manifestMeta.author || 'External Mod',
      description:
        manifestMeta.description ||
        `外部角色包，共收录 ${mergedMap.size} 套透明雪碧图动作。`,
      renderType: 'sprites',
      width: manifestMeta.width || displayW,
      height: manifestMeta.height || displayH,
      attribution: manifestMeta.attribution
    };

    const character: ModCharacterConfig = {
      defaultFacing,
      animations: {
        idle: toAnimDef(idleItem, defaultFacing, true),
        walk: toAnimDef(walkItem, defaultFacing, true),
        dragged: toAnimDef(dragItem, defaultFacing, true),
        falling: toAnimDef(dragItem, defaultFacing, true),
        land: toAnimDef(landItem, defaultFacing, false),
        pat: toAnimDef(patItem, defaultFacing, true),
        sleep: toAnimDef(sleepItem, defaultFacing, true),
        talk: toAnimDef(talkItem, defaultFacing, true)
      },
      customAnimations
    };

    return {
      manifest,
      character,
      persona,
      behaviors,
      baseUrl: `pet-mod://${encodeURIComponent(manifest.id)}`,
      isBuiltin
    };
  }
}
