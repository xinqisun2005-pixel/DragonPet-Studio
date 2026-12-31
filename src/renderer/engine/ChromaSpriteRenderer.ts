import {
  ChromaKeyConfig,
  LoadedMod,
  PetState,
  SpriteAnimationDef,
  SpritesheetSpec
} from '../../shared/types';

export interface ProcessedFrame {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

interface CachedSpritesheet {
  canvas: HTMLCanvasElement;
  spec: SpritesheetSpec;
  sheetScale: number;
  pinned: boolean;
}

export interface PetRenderer {
  loadMod(mod: LoadedMod): Promise<void>;
  setAnimation(state: PetState, customAnimKey?: string): void;
  setFacing(facing: 'left' | 'right'): void;
  setTilt(degrees: number): void;
  update(dtMs: number): void;
  render(): void;
  isOpaqueAt(canvasX: number, canvasY: number): boolean;
  dispose(): void;
}

const MAX_SHEET_CACHE = 10;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16)
    ];
  }
  return [0, 255, 0];
}

function applyChromaKey(imageData: ImageData, config: ChromaKeyConfig): void {
  const [kr, kg, kb] = hexToRgb(config.color);
  const tol = Math.max(1, config.tolerance);
  const feather = Math.max(1, config.feather ?? 32);
  const data = imageData.data;
  const greenDominant = kg > kr + 40 && kg > kb + 40;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const origA = data[i + 3];
    if (origA === 0) continue;

    const dist = Math.hypot(r - kr, g - kg, b - kb);
    if (dist <= tol) {
      data[i + 3] = 0;
      continue;
    }

    if (dist < tol + feather) {
      const factor = (dist - tol) / feather;
      data[i + 3] = Math.round(origA * factor);
      if (greenDominant) {
        const maxRB = Math.max(r, b);
        if (g > maxRB) {
          data[i + 1] = Math.round(maxRB + (g - maxRB) * factor * 0.35);
        }
      }
    } else if (greenDominant) {
      const maxRB = Math.max(r, b);
      if (g > maxRB + 28 && dist < tol + feather * 2.2) {
        data[i + 1] = Math.round(maxRB + (g - maxRB) * 0.45);
      }
    }
  }
}

export class ChromaSpriteRenderer implements PetRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private mod: LoadedMod | null = null;
  private modLoadEpoch = 0;

  private frameCache = new Map<string, ProcessedFrame>();
  private sheetCache = new Map<string, CachedSpritesheet>();
  private pendingSheets = new Map<string, Promise<void>>();

  private currentAnim: SpriteAnimationDef | null = null;
  private frameIndex = 0;
  private frameElapsedMs = 0;
  private elapsedIdleMs = 0;
  private facing: 'left' | 'right' = 'right';
  private tiltDeg = 0;
  private activeState: PetState = 'idle';
  private activeAudio: HTMLAudioElement | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Failed to initialize 2D canvas context');
    this.ctx = ctx;
  }

  async loadMod(mod: LoadedMod): Promise<void> {
    this.modLoadEpoch += 1;
    const epoch = this.modLoadEpoch;
    this.dispose();

    this.mod = mod;
    this.canvas.width = mod.manifest.width || 230;
    this.canvas.height = mod.manifest.height || 230;
    this.facing = mod.character.defaultFacing || 'right';

    // Preload small single-frame animations eagerly
    const frameUrls = new Set<string>();
    const collectFrames = (anim?: SpriteAnimationDef) => {
      if (!anim?.frames) return;
      for (const rel of anim.frames) frameUrls.add(rel);
    };

    for (const anim of Object.values(mod.character.animations)) {
      collectFrames(anim);
    }
    if (mod.character.customAnimations) {
      for (const anim of Object.values(mod.character.customAnimations)) {
        collectFrames(anim);
      }
    }

    await Promise.all(
      Array.from(frameUrls).map((rel) =>
        this.loadAndProcessFrame(mod.baseUrl, rel, mod.character.chromaKey, epoch)
      )
    );

    // For spritesheet mods, preload only core states immediately; lazy-load others on demand
    const coreStates: PetState[] = ['idle', 'walk', 'dragged'];
    await Promise.all(
      coreStates.map(async (st) => {
        const anim = mod.character.animations[st];
        if (anim?.spritesheet) {
          await this.ensureSpritesheetLoaded(
            mod.baseUrl,
            anim.spritesheet,
            st === 'idle',
            epoch
          );
        }
      })
    );

    if (this.modLoadEpoch !== epoch) return;
    this.setAnimation('idle');
    this.render();
  }

  private async loadAndProcessFrame(
    baseUrl: string,
    relPath: string,
    chromaKey: ChromaKeyConfig | undefined,
    epoch: number
  ): Promise<void> {
    const cleanRel = relPath.replace(/^\/+/, '');
    const fullUrl = `${baseUrl}/${cleanRel}`;
    try {
      const res = await fetch(fullUrl);
      if (!res.ok) return;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.src = objUrl;
      await img.decode();
      URL.revokeObjectURL(objUrl);

      if (this.modLoadEpoch !== epoch) return;

      const srcW = img.naturalWidth || this.canvas.width;
      const srcH = img.naturalHeight || this.canvas.height;
      const targetW = this.canvas.width;
      const targetH = this.canvas.height;
      const offscreen = document.createElement('canvas');
      offscreen.width = targetW;
      offscreen.height = targetH;
      const octx = offscreen.getContext('2d', { willReadFrequently: true });
      if (!octx) return;

      const scale = Math.min(targetW / srcW, targetH / srcH);
      const drawW = Math.round(srcW * scale);
      const drawH = Math.round(srcH * scale);
      const drawX = Math.round((targetW - drawW) / 2);
      const drawY = targetH - drawH;

      octx.drawImage(img, drawX, drawY, drawW, drawH);

      if (chromaKey?.enabled) {
        const imgData = octx.getImageData(0, 0, targetW, targetH);
        applyChromaKey(imgData, chromaKey);
        octx.putImageData(imgData, 0, 0);
      }

      this.frameCache.set(relPath, {
        canvas: offscreen,
        width: targetW,
        height: targetH
      });
    } catch {
      // Ignore missing individual frame gracefully
    }
  }

  private ensureSpritesheetLoaded(
    baseUrl: string,
    spec: SpritesheetSpec,
    pinned: boolean,
    epoch: number
  ): Promise<void> {
    const existing = this.sheetCache.get(spec.src);
    if (existing) {
      // Refresh LRU order
      this.sheetCache.delete(spec.src);
      this.sheetCache.set(spec.src, existing);
      return Promise.resolve();
    }

    const inflight = this.pendingSheets.get(spec.src);
    if (inflight) return inflight;

    const job = (async () => {
      const cleanRel = spec.src.replace(/^\/+/, '');
      const fullUrl = `${baseUrl}/${cleanRel}`;
      try {
        const res = await fetch(fullUrl);
        if (!res.ok) return;
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob);
        if (this.modLoadEpoch !== epoch) {
          bitmap.close();
          return;
        }

        // Scale down large 5120x5400 spritesheets to match display resolution (~0.5-0.6x) to save RAM
        const desiredFrameW = Math.min(spec.frameWidth, Math.max(this.canvas.width, 320));
        const sheetScale = Math.min(1, desiredFrameW / spec.frameWidth);
        const scaledW = Math.max(1, Math.round(bitmap.width * sheetScale));
        const scaledH = Math.max(1, Math.round(bitmap.height * sheetScale));

        const offscreen = document.createElement('canvas');
        offscreen.width = scaledW;
        offscreen.height = scaledH;
        const octx = offscreen.getContext('2d');
        if (!octx) {
          bitmap.close();
          return;
        }

        octx.drawImage(bitmap, 0, 0, scaledW, scaledH);
        bitmap.close();

        this.evictSheetIfNeeded();
        this.sheetCache.set(spec.src, {
          canvas: offscreen,
          spec,
          sheetScale,
          pinned
        });
      } catch {
        // Ignore broken/missing spritesheet gracefully
      } finally {
        this.pendingSheets.delete(spec.src);
      }
    })();

    this.pendingSheets.set(spec.src, job);
    return job;
  }

  private evictSheetIfNeeded(): void {
    if (this.sheetCache.size < MAX_SHEET_CACHE) return;
    for (const [key, entry] of this.sheetCache.entries()) {
      if (!entry.pinned) {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
        this.sheetCache.delete(key);
        break;
      }
    }
  }

  setAnimation(state: PetState, customAnimKey?: string): void {
    if (!this.mod) return;
    this.activeState = state;

    let anim: SpriteAnimationDef | undefined;
    if (state === 'custom' && customAnimKey) {
      anim = this.mod.character.customAnimations?.[customAnimKey];
    }
    if (!anim) {
      anim = this.mod.character.animations[state] ?? this.mod.character.animations.idle;
    }

    if (this.currentAnim !== anim) {
      this.currentAnim = anim;
      this.frameIndex = 0;
      this.frameElapsedMs = 0;

      if (anim.spritesheet) {
        void this.ensureSpritesheetLoaded(
          this.mod.baseUrl,
          anim.spritesheet,
          anim === this.mod.character.animations.idle,
          this.modLoadEpoch
        );
      }

      this.playActionAudio(anim.audio);
    }
  }

  private playActionAudio(audioRel?: string): void {
    if (this.activeAudio) {
      this.activeAudio.pause();
      this.activeAudio = null;
    }
    if (!audioRel || !this.mod) return;
    const cleanRel = audioRel.replace(/^\/+/, '');
    const audio = new Audio(`${this.mod.baseUrl}/${cleanRel}`);
    audio.volume = 0.7;
    this.activeAudio = audio;
    void audio.play().catch(() => {
      // Ignore autoplay errors if window is unfocused
    });
  }

  setFacing(facing: 'left' | 'right'): void {
    this.facing = facing;
  }

  setTilt(degrees: number): void {
    this.tiltDeg = degrees;
  }

  update(dtMs: number): void {
    this.elapsedIdleMs += dtMs;
    if (!this.currentAnim) return;

    const totalFrames = this.currentAnim.spritesheet
      ? this.currentAnim.spritesheet.frameCount
      : (this.currentAnim.frames?.length ?? 0);

    if (totalFrames <= 1) return;

    const fps = Math.max(1, this.currentAnim.fps || 12);
    const frameDuration = 1000 / fps;
    this.frameElapsedMs += dtMs;

    while (this.frameElapsedMs >= frameDuration) {
      this.frameElapsedMs -= frameDuration;
      if (this.frameIndex + 1 < totalFrames) {
        this.frameIndex += 1;
      } else if (this.currentAnim.loop !== false) {
        this.frameIndex = 0;
      }
    }
  }

  render(): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.ctx.clearRect(0, 0, w, h);

    if (!this.currentAnim) return;

    const shouldFlip = this.computeFlip(this.currentAnim);
    let bobY = 0;
    let scaleY = 1;

    if (!this.currentAnim.spritesheet) {
      if (this.activeState === 'idle' || this.activeState === 'talk') {
        const wave = Math.sin(this.elapsedIdleMs * 0.004);
        scaleY = 1 + wave * 0.015;
        bobY = -Math.abs(wave) * 1.5;
      } else if (this.activeState === 'walk') {
        bobY = -Math.abs(Math.sin(this.elapsedIdleMs * 0.014)) * 6;
      } else if (this.activeState === 'sleep') {
        scaleY = 1 + Math.sin(this.elapsedIdleMs * 0.0022) * 0.018;
      }
    }

    if (this.currentAnim.spritesheet) {
      const sheet = this.sheetCache.get(this.currentAnim.spritesheet.src);
      if (sheet) {
        this.drawSpritesheetFrame(sheet, this.frameIndex, w, h, shouldFlip, bobY, scaleY);
        return;
      }
      // Fallback to idle sheet while new spritesheet decodes (~30ms)
      const idleSheetSpec = this.mod?.character.animations.idle.spritesheet;
      const idleSheet = idleSheetSpec ? this.sheetCache.get(idleSheetSpec.src) : undefined;
      if (idleSheet) {
        this.drawSpritesheetFrame(idleSheet, 0, w, h, shouldFlip, 0, 1);
      }
      return;
    }

    if (!this.currentAnim.frames?.length) return;
    const key =
      this.currentAnim.frames[this.frameIndex] ?? this.currentAnim.frames[0];
    const frame = this.frameCache.get(key);
    if (!frame) return;

    this.ctx.save();
    this.ctx.translate(w / 2, h);
    if (this.tiltDeg !== 0) {
      this.ctx.rotate((this.tiltDeg * Math.PI) / 180);
    }
    this.ctx.scale(shouldFlip ? -1 : 1, scaleY);
    this.ctx.drawImage(frame.canvas, -w / 2, -h + bobY);
    this.ctx.restore();
  }

  private drawSpritesheetFrame(
    entry: CachedSpritesheet,
    index: number,
    w: number,
    h: number,
    shouldFlip: boolean,
    bobY: number,
    scaleY: number
  ): void {
    const { spec, sheetScale, canvas } = entry;
    const safeIdx = Math.max(0, Math.min(spec.frameCount - 1, index));
    const col = safeIdx % spec.columns;
    const row = Math.floor(safeIdx / spec.columns);

    const sx = col * spec.frameWidth * sheetScale;
    const sy = row * spec.frameHeight * sheetScale;
    const sw = spec.frameWidth * sheetScale;
    const sh = spec.frameHeight * sheetScale;

    this.ctx.save();
    this.ctx.translate(w / 2, h);
    if (this.tiltDeg !== 0) {
      this.ctx.rotate((this.tiltDeg * Math.PI) / 180);
    }
    this.ctx.scale(shouldFlip ? -1 : 1, scaleY);
    this.ctx.drawImage(canvas, sx, sy, sw, sh, -w / 2, -h + bobY, w, h);
    this.ctx.restore();
  }

  private computeFlip(anim: SpriteAnimationDef): boolean {
    const defaultFacing = this.mod?.character.defaultFacing ?? 'right';
    if (defaultFacing === 'left') {
      // Base sprite naturally faces left; flip when walking right
      return this.facing === 'right' && (anim.flipWhenLeft ?? true);
    }
    return this.facing === 'left' && (anim.flipWhenLeft ?? true);
  }

  isOpaqueAt(canvasX: number, canvasY: number): boolean {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ix = Math.round(canvasX);
    const iy = Math.round(canvasY);
    if (ix < 0 || iy < 0 || ix >= w || iy >= h) return false;

    const r = 4;
    const x0 = Math.max(0, ix - r);
    const y0 = Math.max(0, iy - r);
    const sw = Math.min(w - x0, r * 2 + 1);
    const sh = Math.min(h - y0, r * 2 + 1);

    const img = this.ctx.getImageData(x0, y0, sw, sh).data;
    for (let i = 3; i < img.length; i += 4) {
      if (img[i] > 20) return true;
    }
    return false;
  }

  dispose(): void {
    if (this.activeAudio) {
      this.activeAudio.pause();
      this.activeAudio = null;
    }
    this.frameCache.clear();
    for (const entry of this.sheetCache.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    this.sheetCache.clear();
    this.pendingSheets.clear();
  }
}
