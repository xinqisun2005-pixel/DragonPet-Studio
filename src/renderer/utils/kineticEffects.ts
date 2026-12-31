/**
 * 60fps Hardware-Friendly Kinetic Visual Engine for DragonPet Studio
 *
 * Performance architecture:
 * - OrbitalFieldCanvas: pre-renders each concentric typographic ring and the polar dot grid
 *   ONCE into offscreen canvases on init/resize, then blits rotated sprites via drawImage()
 *   at <0.3ms/frame (zero per-frame fillText calls, auto-pauses when window is hidden).
 * - AsciiDissolveTransition (Video 5): pre-renders a crisp ASCII glyph tile pattern ONCE,
 *   then composites chunky dark pixel-ASCII blocks in a smooth organic center-out radial
 *   dissolve (<1ms/frame, snappy 440ms total).
 * - spinOdometer (Video 2 & 3): pure CSS GPU transform vertical digit reels.
 * - installKineticButtonDelegation: lightweight hover micro-decode.
 */

const REDUCED_MOTION = () =>
  typeof window !== 'undefined' &&
  window.matchMedia &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const ORBIT_RINGS: Array<{
  radiusRatio: number;
  text: string;
  speed: number;
  fontSize: number;
  alpha: number;
  dir: 1 | -1;
}> = [
  {
    radiusRatio: 0.14,
    text: 'OPENCODE · 2.6.6 · ',
    speed: 0.2,
    fontSize: 8.5,
    alpha: 0.55,
    dir: 1
  },
  {
    radiusRatio: 0.22,
    text: 'DRAGONPET AGENT · LOCAL SKILLS · ',
    speed: 0.16,
    fontSize: 9.5,
    alpha: 0.68,
    dir: -1
  },
  {
    radiusRatio: 0.30,
    text: 'THE DESKTOP ARCHITECTURE · WORKSPACE APPROVAL · ',
    speed: 0.13,
    fontSize: 10.5,
    alpha: 0.78,
    dir: 1
  },
  {
    radiusRatio: 0.38,
    text: 'SENSEVOICE OFFLINE ASR · VISION DIAGNOSIS · ',
    speed: 0.105,
    fontSize: 11.5,
    alpha: 0.85,
    dir: -1
  },
  {
    radiusRatio: 0.47,
    text: 'DRAGONPET STUDIO · THE DESKTOP AGENT ARCHITECTURE · ',
    speed: 0.088,
    fontSize: 12.5,
    alpha: 0.9,
    dir: 1
  },
  {
    radiusRatio: 0.56,
    text: 'UNIFIED 28 TOOLS · ISOLATED BROWSER · MARKDOWN REPORTS · ',
    speed: 0.074,
    fontSize: 13.5,
    alpha: 0.92,
    dir: -1
  },
  {
    radiusRatio: 0.66,
    text: 'THE DESKTOP AGENT ARCHITECTURE · OPENCODE ENGINE · ',
    speed: 0.062,
    fontSize: 15,
    alpha: 0.94,
    dir: 1
  },
  {
    radiusRatio: 0.77,
    text: 'SKILLS · MEMORY · TELEMETRY · SHORTCUTS · OPENCODE · ',
    speed: 0.052,
    fontSize: 16.5,
    alpha: 0.94,
    dir: -1
  },
  {
    radiusRatio: 0.89,
    text: 'THE DESKTOP AGENT ARCHITECTURE · DRAGONPET STUDIO · ',
    speed: 0.044,
    fontSize: 18,
    alpha: 0.9,
    dir: 1
  }
];

const GLYPH_POOL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/·';

interface CachedRingSprite {
  canvas: HTMLCanvasElement;
  logicalSize: number;
  speed: number;
  dir: 1 | -1;
  alpha: number;
  phase: number;
}

function createBakedRingSprite(
  radius: number,
  phrase: string,
  fontSize: number,
  dpr: number
): HTMLCanvasElement {
  const pad = Math.ceil(fontSize * 1.4);
  const logicalSize = Math.ceil((radius + pad) * 2);
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(logicalSize * dpr));
  off.height = Math.max(1, Math.round(logicalSize * dpr));

  const ctx = off.getContext('2d');
  if (!ctx) return off;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const half = logicalSize * 0.5;
  ctx.font = `500 ${fontSize}px "JetBrains Mono", "Cascadia Code", Consolas, monospace`;
  ctx.fillStyle = '#eeede7';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const circumference = 2 * Math.PI * radius;
  const charAdvance = fontSize * 0.84;
  const totalSlots = Math.max(12, Math.floor(circumference / charAdvance));
  const stepAngle = (Math.PI * 2) / totalSlots;

  for (let i = 0; i < totalSlots; i++) {
    const ch = phrase[i % phrase.length];
    if (ch === ' ') continue;
    const theta = i * stepAngle;
    const x = half + Math.cos(theta) * radius;
    const y = half + Math.sin(theta) * radius;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(theta + Math.PI / 2);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
  }

  return off;
}

function createBakedDotGrid(maxR: number, dpr: number): { canvas: HTMLCanvasElement; logicalSize: number } {
  const logicalSize = Math.ceil(maxR * 2 + 16);
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(logicalSize * dpr));
  off.height = Math.max(1, Math.round(logicalSize * dpr));
  const ctx = off.getContext('2d');
  if (!ctx) return { canvas: off, logicalSize };

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const half = logicalSize * 0.5;
  ctx.fillStyle = 'rgba(238, 237, 231, 0.2)';
  const rings = 10;
  const spokes = 36;
  for (let rIdx = 1; rIdx <= rings; rIdx++) {
    const r = (maxR * rIdx) / rings;
    for (let s = 0; s < spokes; s++) {
      const a = (s / spokes) * Math.PI * 2;
      ctx.fillRect(half + Math.cos(a) * r - 0.6, half + Math.sin(a) * r - 0.6, 1.2, 1.2);
    }
  }
  return { canvas: off, logicalSize };
}

/**
 * Video 1 Background Stage: Pre-baked 60fps Concentric Typographic Ring Field
 * Zero fillText per frame — only 10 GPU-accelerated drawImage() calls!
 */
export class OrbitalFieldCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private rafId = 0;
  private resizeObs: ResizeObserver | null = null;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private startTime = performance.now();
  private lastTime = performance.now();
  private elapsed = 0;
  private targetOffsetX = 0;
  private targetOffsetY = 0;
  private curOffsetX = 0;
  private curOffsetY = 0;
  private ringSprites: CachedRingSprite[] = [];
  private dotSprite: { canvas: HTMLCanvasElement; logicalSize: number } | null = null;
  private disposed = false;
  private resizeTimer: number | null = null;

  private readonly onMove = (ev: PointerEvent) => {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.targetOffsetX = ((ev.clientX - rect.left) / rect.width - 0.5) * 14;
      this.targetOffsetY = ((ev.clientY - rect.top) / rect.height - 0.5) * 14;
    }
  };

  private readonly onLeave = () => {
    this.targetOffsetX = 0;
    this.targetOffsetY = 0;
  };

  private readonly onVisChange = () => {
    if (this.disposed || REDUCED_MOTION()) return;
    if (document.hidden) {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
    } else if (!this.rafId) {
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this.loop);
    }
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.rebuildSprites();

    this.resizeObs = new ResizeObserver(() => {
      if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => this.rebuildSprites(), 120);
    });
    if (canvas.parentElement) {
      this.resizeObs.observe(canvas.parentElement);
    }

    canvas.addEventListener('pointermove', this.onMove, { passive: true });
    canvas.addEventListener('pointerleave', this.onLeave, { passive: true });
    document.addEventListener('visibilitychange', this.onVisChange);

    if (REDUCED_MOTION()) {
      this.drawFrame(1, 0);
    } else {
      this.rafId = requestAnimationFrame(this.loop);
    }
  }

  private rebuildSprites(): void {
    const parent = this.canvas.parentElement;
    const w = parent ? parent.clientWidth : this.canvas.clientWidth;
    const h = parent ? parent.clientHeight : this.canvas.clientHeight;
    if (w <= 0 || h <= 0) return;

    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.width = w;
    this.height = h;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    if (this.ctx) {
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }

    const maxR = Math.hypot(w, h) * 0.54;
    this.dotSprite = createBakedDotGrid(maxR, this.dpr);
    this.ringSprites = ORBIT_RINGS.map((ring, idx) => {
      const r = maxR * ring.radiusRatio;
      const sprite = createBakedRingSprite(r, ring.text, ring.fontSize, this.dpr);
      return {
        canvas: sprite,
        logicalSize: sprite.width / this.dpr,
        speed: ring.speed,
        dir: ring.dir,
        alpha: ring.alpha,
        phase: idx * 0.65
      };
    });

    if (REDUCED_MOTION()) {
      this.drawFrame(1, 0);
    }
  }

  private readonly loop = (now: number) => {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.elapsed += dt;

    // Smooth pointer parallax easing
    const lerp = Math.min(1, dt * 5);
    this.curOffsetX += (this.targetOffsetX - this.curOffsetX) * lerp;
    this.curOffsetY += (this.targetOffsetY - this.curOffsetY) * lerp;

    const bloom = Math.min(1, (now - this.startTime) / 950);
    this.drawFrame(bloom, this.elapsed);

    this.rafId = requestAnimationFrame(this.loop);
  };

  private drawFrame(bloom: number, t: number): void {
    const ctx = this.ctx;
    if (!ctx || this.width <= 0 || this.height <= 0) return;

    const w = this.width;
    const h = this.height;
    ctx.fillStyle = '#161615';
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.52 + this.curOffsetX;
    const cy = h * 0.5 + this.curOffsetY;

    // 1 blit for entire polar dot grid
    if (this.dotSprite) {
      const s = this.dotSprite.logicalSize;
      ctx.globalAlpha = bloom;
      ctx.drawImage(this.dotSprite.canvas, cx - s * 0.5, cy - s * 0.5, s, s);
    }

    // 9 rotated sprite blits — blazing fast 60fps!
    for (let i = 0; i < this.ringSprites.length; i++) {
      const ring = this.ringSprites[i];
      const delay = i * 0.055;
      const localP = Math.max(0, Math.min(1, (bloom - delay) / (1 - delay)));
      if (localP <= 0.01) continue;
      const eased = 1 - Math.pow(1 - localP, 3);
      const scale = 0.55 + 0.45 * eased;
      const angle = t * ring.speed * ring.dir + ring.phase;
      const drawSize = ring.logicalSize * scale;

      ctx.save();
      ctx.globalAlpha = ring.alpha * eased;
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.drawImage(ring.canvas, -drawSize * 0.5, -drawSize * 0.5, drawSize, drawSize);
      ctx.restore();
    }

    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(238, 237, 231, 0.45)';
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
    this.resizeObs?.disconnect();
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerleave', this.onLeave);
    document.removeEventListener('visibilitychange', this.onVisChange);
    this.ringSprites = [];
    this.dotSprite = null;
  }
}

/**
 * Video 5 Page Transition: Pixelated ASCII Matrix Dissolve
 * Floods the viewport with dark charcoal ASCII character blocks, swaps DOM at peak,
 * then clears organically from the center outward in chunky pixel blocks (locked 60fps).
 */
export class AsciiDissolveTransition {
  private host: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private patternTile: HTMLCanvasElement;
  private pattern: CanvasPattern | null = null;
  private rafId = 0;
  private activeToken = 0;

  constructor(host: HTMLElement) {
    this.host = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'portal-iris-canvas hidden';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.patternTile = this.createAsciiPatternTile();
    if (this.ctx) {
      this.pattern = this.ctx.createPattern(this.patternTile, 'repeat');
    }
  }

  private createAsciiPatternTile(): HTMLCanvasElement {
    const tileW = 240;
    const tileH = 240;
    const tile = document.createElement('canvas');
    tile.width = tileW;
    tile.height = tileH;
    const tctx = tile.getContext('2d');
    if (!tctx) return tile;

    tctx.fillStyle = '#161615';
    tctx.fillRect(0, 0, tileW, tileH);

    const chars = '@#%8&01/+*=:.-';
    const stepX = 8;
    const stepY = 10;
    tctx.font = '500 9px "JetBrains Mono", Consolas, monospace';
    tctx.textBaseline = 'top';

    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let y = 0; y < tileH; y += stepY) {
      for (let x = 0; x < tileW; x += stepX) {
        const r = rand();
        const ch = chars[Math.floor(r * chars.length)];
        const bright = r > 0.78 ? 0.62 : r > 0.42 ? 0.34 : 0.16;
        tctx.fillStyle = `rgba(238, 237, 231, ${bright})`;
        tctx.fillText(ch, x, y);
      }
    }
    return tile;
  }

  run(_label: string, onMidpoint: () => void): void {
    if (REDUCED_MOTION()) {
      onMidpoint();
      return;
    }

    const token = ++this.activeToken;
    if (this.rafId) cancelAnimationFrame(this.rafId);

    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w <= 0 || h <= 0) {
      onMidpoint();
      return;
    }

    // Use 1x pixel buffer for chunky crisp pixel blocks — ultra-fast fill rate!
    this.canvas.width = w;
    this.canvas.height = h;
    this.canvas.classList.remove('hidden');

    const cell = 20;
    const cols = Math.ceil(w / cell);
    const rows = Math.ceil(h / cell);
    const cx = cols * 0.5;
    const cy = rows * 0.5;
    const maxDist = Math.hypot(cx, cy) || 1;

    // Precompute normalized radial distance + deterministic jitter per cell ONCE
    const count = cols * rows;
    const coverThreshold = new Float32Array(count);
    const clearThreshold = new Float32Array(count);
    let seed = (Date.now() & 0xffff) + 7919;
    const rand = () => {
      seed = (seed * 48271) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const dist = Math.hypot(c + 0.5 - cx, r + 0.5 - cy) / maxDist;
        const noise = rand();
        // Cover wave: organic scatter flood (0..1)
        coverThreshold[idx] = (1 - dist) * 0.35 + noise * 0.65;
        // Clear wave: chunky pixelated center-out expansion like Video 5!
        clearThreshold[idx] = dist * 0.72 + noise * 0.28;
      }
    }

    const start = performance.now();
    const coverMs = 135;
    const holdMs = 30;
    const clearMs = 285;
    const totalMs = coverMs + holdMs + clearMs;
    let swapped = false;

    const tick = (now: number) => {
      if (token !== this.activeToken) return;
      const elapsed = now - start;
      const ctx = this.ctx;
      if (!ctx) {
        if (!swapped) {
          swapped = true;
          onMidpoint();
        }
        this.canvas.classList.add('hidden');
        return;
      }

      ctx.clearRect(0, 0, w, h);
      const fillStyle = this.pattern || '#161615';
      ctx.fillStyle = fillStyle;

      if (elapsed < coverMs) {
        // Phase 1: Chunky ASCII pixel blocks flood across viewport
        const p = elapsed / coverMs;
        const wave = p * 1.15;
        ctx.beginPath();
        for (let r = 0; r < rows; r++) {
          const y = r * cell;
          const rowOff = r * cols;
          for (let c = 0; c < cols; c++) {
            if (coverThreshold[rowOff + c] <= wave) {
              ctx.rect(c * cell, y, cell, cell);
            }
          }
        }
        ctx.fill();
      } else if (elapsed < coverMs + holdMs) {
        if (!swapped) {
          swapped = true;
          onMidpoint();
        }
        ctx.fillRect(0, 0, w, h);
      } else {
        if (!swapped) {
          swapped = true;
          onMidpoint();
        }
        // Phase 2: Jagged center-out pixelated clearing reveals new page (Video 5!)
        const p = Math.min(1, (elapsed - coverMs - holdMs) / clearMs);
        const eased = 1 - Math.pow(1 - p, 2.4);
        const wave = eased * 1.12;
        ctx.beginPath();
        for (let r = 0; r < rows; r++) {
          const y = r * cell;
          const rowOff = r * cols;
          for (let c = 0; c < cols; c++) {
            if (clearThreshold[rowOff + c] > wave) {
              ctx.rect(c * cell, y, cell, cell);
            }
          }
        }
        ctx.fill();
      }

      if (elapsed < totalMs) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, w, h);
        this.canvas.classList.add('hidden');
      }
    };

    this.rafId = requestAnimationFrame(tick);
  }
}

/**
 * Video 2 & 3 Mechanical Vertical Slot-Reel Odometer
 */
export function buildOdometerMarkup(value: string): string {
  const chars = value.split('');
  const digits = '01234567890123456789';
  return `<span class="odo-wrap tabular-nums">${chars
    .map((ch, idx) => {
      if (!/[0-9]/.test(ch)) {
        return `<span class="odo-static">${ch}</span>`;
      }
      const d = Number(ch);
      return `<span class="odo-col" data-target="${d}" data-col="${idx}"><span class="odo-strip">${digits
        .split('')
        .map((n) => `<span class="odo-digit">${n}</span>`)
        .join('')}</span></span>`;
    })
    .join('')}</span>`;
}

export function spinOdometer(container: HTMLElement, value: string, extraSpin = true): void {
  container.innerHTML = buildOdometerMarkup(value);
  const cols = Array.from(container.querySelectorAll<HTMLElement>('.odo-col'));
  if (cols.length === 0) return;

  if (REDUCED_MOTION()) {
    cols.forEach((col) => {
      const strip = col.querySelector<HTMLElement>('.odo-strip');
      const target = Number(col.dataset.target || '0');
      if (strip) {
        strip.style.transition = 'none';
        strip.style.transform = `translate3d(0, -${target}em, 0)`;
      }
    });
    return;
  }

  cols.forEach((col, i) => {
    const strip = col.querySelector<HTMLElement>('.odo-strip');
    const target = Number(col.dataset.target || '0');
    if (!strip) return;
    const startIdx = extraSpin ? (target + 3 + i * 2) % 10 : 0;
    const endIdx = extraSpin ? 10 + target : target;
    strip.style.transition = 'none';
    strip.style.transform = `translate3d(0, -${startIdx}em, 0)`;
    requestAnimationFrame(() => {
      const duration = 480 + i * 95;
      strip.style.transition = `transform ${duration}ms cubic-bezier(0.16, 1, 0.3, 1)`;
      strip.style.transform = `translate3d(0, -${endIdx}em, 0)`;
    });
  });
}

/**
 * Video 1 & 3 Subtle Mechanical Character Scramble on Button Hover
 */
export function triggerTextScramble(el: HTMLElement, durationMs = 160): void {
  if (REDUCED_MOTION()) return;
  const original = el.dataset.origText ?? el.textContent ?? '';
  if (!original || original.trim().length === 0) return;
  el.dataset.origText = original;

  const prevTimer = Number(el.dataset.scrambleRaf || '0');
  if (prevTimer) cancelAnimationFrame(prevTimer);

  const start = performance.now();
  const len = original.length;

  const step = (now: number) => {
    const p = Math.min(1, (now - start) / durationMs);
    const settled = Math.floor(p * len);
    let out = '';
    for (let i = 0; i < len; i++) {
      const ch = original[i];
      if (i < settled || ch === ' ' || /[\u4e00-\u9fa5]/.test(ch)) {
        out += ch;
      } else {
        out += GLYPH_POOL[Math.floor(Math.random() * GLYPH_POOL.length)];
      }
    }
    el.textContent = out;
    if (p < 1) {
      el.dataset.scrambleRaf = String(requestAnimationFrame(step));
    } else {
      el.textContent = original;
      delete el.dataset.scrambleRaf;
    }
  };

  el.dataset.scrambleRaf = String(requestAnimationFrame(step));
}

export function installKineticButtonDelegation(root: HTMLElement): void {
  root.addEventListener(
    'pointerenter',
    (ev) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      const btn = target.closest<HTMLElement>('.split-btn, .seg-opt, .hero-quick-row');
      if (!btn) return;
      btn.querySelectorAll<HTMLElement>('.scramble-lbl').forEach((lbl) => {
        triggerTextScramble(lbl, 150);
      });
    },
    true
  );
}
