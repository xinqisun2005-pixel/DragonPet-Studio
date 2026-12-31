import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const FFMPEG = 'D:\\Program Files\\JianyingPro\\12.1.0.15067\\ffmpeg.exe';
const SUCAI_DIR = 'D:\\作业\\desktop_pet\\sucai';
const OUT_DIR = 'D:\\agent\\opencode\\demo-video\\assets';
const RAW_DIR = path.join(OUT_DIR, '_raw');
const SPRITES_DIR = path.join(OUT_DIR, 'sprites');

fs.mkdirSync(RAW_DIR, { recursive: true });
fs.mkdirSync(SPRITES_DIR, { recursive: true });

// Copy user's browser reference screenshots
const chromeSrc =
  'C:\\Users\\Administrator\\.gemini\\antigravity\\brain\\0a281ea3-1d21-493e-ba32-1556b690ea68\\.user_uploaded\\media_1798598220697_00cb866c.png';
const biliSrc =
  'C:\\Users\\Administrator\\.gemini\\antigravity\\brain\\0a281ea3-1d21-493e-ba32-1556b690ea68\\.user_uploaded\\media_1798598324702_c858ba73.jpg';
if (fs.existsSync(chromeSrc)) fs.copyFileSync(chromeSrc, path.join(OUT_DIR, 'chrome-newtab.png'));
if (fs.existsSync(biliSrc)) fs.copyFileSync(biliSrc, path.join(OUT_DIR, 'bilibili-home.jpg'));

const CLIPS = [
  { key: 'idle', file: 'FemmeSoule_Standby_A01.gif', fps: 12, maxFrames: 24 },
  { key: 'blink', file: 'FemmeSoule_Standby_A_Blink.gif', fps: 12, maxFrames: 24 },
  { key: 'wave', file: 'FemmeSoule_Shuffle_A.gif', fps: 12, maxFrames: 24 },
  { key: 'happy', file: 'FemmeSoule_Result_A2.gif', fps: 12, maxFrames: 24 },
  { key: 'cheer', file: 'FemmeSoule_Result_C.gif', fps: 12, maxFrames: 24 }
];

// Crop tightly around FemmeSoule character (1280x720 -> 760x720 centered, scaled to 440x416)
const W = 440;
const H = 416;

function floodFillRemoveOuterWhite(rgba, width, height) {
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const isBgLike = (idx) => {
    const o = idx * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];
    if (a < 20) return true;
    // Outer background is near-white #FCFCFC with low saturation
    return r >= 232 && g >= 232 && b >= 232 && Math.max(r, g, b) - Math.min(r, g, b) <= 18;
  };

  const enqueue = (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const idx = y * width + x;
    if (visited[idx]) return;
    if (!isBgLike(idx)) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  };

  // Seed from all 4 outer borders
  for (let x = 0; x < width; x++) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    rgba[idx * 4 + 3] = 0;

    if (x > 0) enqueue(x - 1, y);
    if (x + 1 < width) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y + 1 < height) enqueue(x, y + 1);
  }

  // Soft 1px anti-alias edge cleanup on light halo pixels directly touching transparent pixels
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (visited[idx]) continue;
      const o = idx * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const lum = (r + g + b) / 3;
      if (lum > 205 && Math.max(r, g, b) - Math.min(r, g, b) < 25) {
        if (
          visited[idx - 1] ||
          visited[idx + 1] ||
          visited[idx - width] ||
          visited[idx + width]
        ) {
          rgba[o + 3] = Math.round(rgba[o + 3] * 0.25);
        }
      }
    }
  }
}

const manifest = {};

for (const clip of CLIPS) {
  const srcPath = path.join(SUCAI_DIR, clip.file);
  const rawBin = path.join(RAW_DIR, `${clip.key}.rgba`);
  execFileSync(
    FFMPEG,
    [
      '-y',
      '-v',
      'error',
      '-i',
      srcPath,
      '-vf',
      `fps=${clip.fps},crop=760:720:260:0,scale=${W}:${H}:flags=lanczos,format=rgba`,
      '-frames:v',
      String(clip.maxFrames),
      '-f',
      'rawvideo',
      rawBin
    ],
    { stdio: 'pipe' }
  );

  const buf = fs.readFileSync(rawBin);
  const frameBytes = W * H * 4;
  const frameCount = Math.max(1, Math.floor(buf.length / frameBytes));

  // Build horizontal spritesheet raw RGBA buffer (W * frameCount x H)
  const sheetW = W * frameCount;
  const sheetBuf = Buffer.alloc(sheetW * H * 4);

  for (let f = 0; f < frameCount; f++) {
    const frameSlice = Buffer.from(buf.subarray(f * frameBytes, (f + 1) * frameBytes));
    floodFillRemoveOuterWhite(frameSlice, W, H);

    // Copy frame into spritesheet at offset x = f * W
    for (let y = 0; y < H; y++) {
      const srcRowStart = y * W * 4;
      const dstRowStart = (y * sheetW + f * W) * 4;
      frameSlice.copy(sheetBuf, dstRowStart, srcRowStart, srcRowStart + W * 4);
    }
  }

  const sheetRaw = path.join(RAW_DIR, `${clip.key}-sheet.rgba`);
  const sheetPng = path.join(SPRITES_DIR, `${clip.key}.png`);
  fs.writeFileSync(sheetRaw, sheetBuf);

  execFileSync(
    FFMPEG,
    [
      '-y',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${sheetW}x${H}`,
      '-i',
      sheetRaw,
      '-frames:v',
      '1',
      sheetPng
    ],
    { stdio: 'pipe' }
  );

  manifest[clip.key] = { file: `./assets/sprites/${clip.key}.png`, frames: frameCount, w: W, h: H, fps: clip.fps };
  console.log(`Prepared ${clip.key}: ${frameCount} frames (${sheetW}x${H}) -> ${sheetPng}`);
}

fs.rmSync(RAW_DIR, { recursive: true, force: true });
fs.writeFileSync(path.join(OUT_DIR, 'sprites-manifest.json'), JSON.stringify(manifest, null, 2));
console.log('ALL_SPRITES_READY');
