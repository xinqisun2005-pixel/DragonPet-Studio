/**
 * Deterministic 1920x1080 30fps Video Renderer using Electron Offscreen BrowserWindow + FFmpeg H.264
 * Run with: D:\agent\opencode\node_modules\electron\dist\electron.exe D:\agent\opencode\demo-video\render-demo.mjs
 */
import { app, BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FFMPEG = 'D:\\Program Files\\JianyingPro\\12.1.0.15067\\ffmpeg.exe';
const AUDIO_WAV = path.join(__dirname, 'assets', 'bgm-sfx.wav');
const OUT_MP4 = 'D:\\agent\\opencode\\DragonPet-Studio-Demo-1080p.mp4';

const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 30;
const DURATION_SEC = 80;
const TOTAL_FRAMES = FPS * DURATION_SEC; // 2400 frames

// Force 1x device scale factor so capturePage() is exact 1920x1080 BGRA
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    useContentSize: true,
    show: false,
    frame: false,
    backgroundColor: '#161615',
    webPreferences: {
      offscreen: true,
      webSecurity: false,
      contextIsolation: false,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  win.setContentSize(WIDTH, HEIGHT);
  await win.loadFile(path.join(__dirname, 'scene.html'));
  await win.webContents.executeJavaScript('window.prepareScene()');
  // Let initial paint settle
  await new Promise((r) => setTimeout(r, 150));

  const ff = spawn(
    FFMPEG,
    [
      '-y',
      '-v',
      'warning',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'bgra',
      '-s',
      `${WIDTH}x${HEIGHT}`,
      '-r',
      String(FPS),
      '-i',
      'pipe:0',
      '-i',
      AUDIO_WAV,
      '-c:v',
      'h264_mf',
      '-b:v',
      '9M',
      '-maxrate',
      '12M',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-shortest',
      '-movflags',
      '+faststart',
      OUT_MP4
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] }
  );

  const ffDone = new Promise((resolve, reject) => {
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}`));
    });
  });

  const t0 = Date.now();
  const expectedBytes = WIDTH * HEIGHT * 4;

  for (let frame = 0; frame < TOTAL_FRAMES; frame++) {
    const timeSec = frame / FPS;
    await win.webContents.executeJavaScript(`window.renderAt(${timeSec.toFixed(4)})`);
    // Wait one compositor tick to ensure DOM/Canvas paints to offscreen surface
    await win.webContents.executeJavaScript(
      'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'
    );
    const img = await win.webContents.capturePage({ x: 0, y: 0, width: WIDTH, height: HEIGHT });
    const raw = img.toBitmap();
    if (raw.length !== expectedBytes) {
      throw new Error(`Unexpected bitmap size ${raw.length} != ${expectedBytes} at frame ${frame}`);
    }

    if (!ff.stdin.write(raw)) {
      await new Promise((resolve) => ff.stdin.once('drain', resolve));
    }

    if (frame % 300 === 0 || frame === TOTAL_FRAMES - 1) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      const pct = (((frame + 1) / TOTAL_FRAMES) * 100).toFixed(0);
      console.log(`[Render] Frame ${frame + 1}/${TOTAL_FRAMES} (${pct}%) — ${elapsed}s elapsed`);
    }
  }

  ff.stdin.end();
  await ffDone;
  console.log(`VIDEO_RENDER_COMPLETE: ${OUT_MP4}`);
  app.quit();
});
