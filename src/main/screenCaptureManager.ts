import { BrowserWindow, desktopCapturer, NativeImage, screen } from 'electron';
import path from 'node:path';
import { ScreenCaptureResult } from '../shared/types';

export interface SnipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function buildSnipOverlayHtml(bgDataUrl: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; user-select: none; }
  html, body {
    width: 100vw; height: 100vh; overflow: hidden;
    cursor: crosshair; background: #000;
  }
  #bg {
    position: fixed; inset: 0; width: 100%; height: 100%;
    object-fit: cover; pointer-events: none; filter: brightness(0.62);
  }
  #hint {
    position: fixed; top: 18px; left: 50%; transform: translateX(-50%);
    padding: 8px 16px; border-radius: 999px;
    background: rgba(18, 15, 30, 0.9); border: 1px solid rgba(167, 139, 250, 0.6);
    color: #f3effc; font-size: 13px; font-family: "Microsoft YaHei", sans-serif;
    box-shadow: 0 8px 24px rgba(0,0,0,0.45); pointer-events: none; z-index: 10;
  }
  #box {
    position: fixed; display: none;
    border: 2px solid #a78bfa;
    background: rgba(167, 139, 250, 0.14);
    box-shadow: 0 0 0 9999px rgba(8, 6, 16, 0.35);
    pointer-events: none; z-index: 5;
  }
  #size-tag {
    position: fixed; display: none;
    padding: 2px 8px; border-radius: 6px;
    background: rgba(18, 15, 30, 0.92); color: #e9d5ff;
    font-size: 11px; font-family: Consolas, monospace;
    pointer-events: none; z-index: 12;
  }
</style>
</head>
<body>
  <img id="bg" src="${bgDataUrl}" />
  <div id="hint">✂️ 拖动鼠标框选要识别报错的屏幕区域 · 松手确认 · 按 Esc 或右键取消</div>
  <div id="box"></div>
  <div id="size-tag"></div>
  <script>
    const box = document.getElementById('box');
    const tag = document.getElementById('size-tag');
    let dragging = false;
    let sx = 0, sy = 0, cx = 0, cy = 0;

    function updateBox() {
      const x = Math.min(sx, cx);
      const y = Math.min(sy, cy);
      const w = Math.abs(cx - sx);
      const h = Math.abs(cy - sy);
      box.style.display = 'block';
      box.style.left = x + 'px';
      box.style.top = y + 'px';
      box.style.width = w + 'px';
      box.style.height = h + 'px';
      tag.style.display = 'block';
      tag.style.left = Math.min(window.innerWidth - 90, x + 6) + 'px';
      tag.style.top = Math.max(8, y - 24) + 'px';
      tag.textContent = Math.round(w) + ' × ' + Math.round(h);
    }

    window.addEventListener('mousedown', (e) => {
      if (e.button === 2) {
        window.petAPI.submitSnipRect(null);
        return;
      }
      if (e.button !== 0) return;
      dragging = true;
      sx = cx = e.clientX;
      sy = cy = e.clientY;
      updateBox();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      cx = e.clientX;
      cy = e.clientY;
      updateBox();
    });

    window.addEventListener('mouseup', (e) => {
      if (!dragging) return;
      dragging = false;
      cx = e.clientX;
      cy = e.clientY;
      const x = Math.min(sx, cx);
      const y = Math.min(sy, cy);
      const width = Math.abs(cx - sx);
      const height = Math.abs(cy - sy);
      if (width < 12 || height < 12) {
        window.petAPI.submitSnipRect(null);
      } else {
        window.petAPI.submitSnipRect({ x, y, width, height });
      }
    });

    window.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      window.petAPI.submitSnipRect(null);
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        window.petAPI.submitSnipRect(null);
      }
    });
  </script>
</body>
</html>`;
}

export class ScreenCaptureManager {
  private readonly preloadPath: string;
  private snipWindow: BrowserWindow | null = null;
  private pendingResolve: ((rect: SnipRect | null) => void) | null = null;

  constructor() {
    this.preloadPath = path.join(__dirname, '..', 'preload', 'index.js');
  }

  resolveSnip(rect: SnipRect | null): void {
    const fn = this.pendingResolve;
    this.pendingResolve = null;
    if (this.snipWindow && !this.snipWindow.isDestroyed()) {
      this.snipWindow.close();
    }
    this.snipWindow = null;
    fn?.(rect);
  }

  private async captureActiveDisplayImage(
    petWindow: BrowserWindow | null
  ): Promise<{ image: NativeImage; display: Electron.Display }> {
    const cursorPt = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPt);
    const { width, height } = display.size;
    const scale = display.scaleFactor || 1;
    const captureW = Math.min(2560, Math.round(width * scale));
    const captureH = Math.min(1440, Math.round(height * scale));

    const wasVisible = Boolean(petWindow && !petWindow.isDestroyed() && petWindow.isVisible());
    if (wasVisible && petWindow) {
      petWindow.setOpacity(0);
      await new Promise((r) => setTimeout(r, 90));
    }

    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: captureW, height: captureH }
      });

      const matched =
        sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
      if (!matched || matched.thumbnail.isEmpty()) {
        throw new Error('未能获取到桌面画面，请检查系统屏幕录制权限。');
      }
      return { image: matched.thumbnail, display };
    } finally {
      if (wasVisible && petWindow && !petWindow.isDestroyed()) {
        petWindow.setOpacity(1);
      }
    }
  }

  async captureFullScreen(petWindow: BrowserWindow | null): Promise<ScreenCaptureResult> {
    const { image } = await this.captureActiveDisplayImage(petWindow);
    const size = image.getSize();
    const finalImg =
      size.width > 1440 ? image.resize({ width: 1440, quality: 'good' }) : image;
    const finalSize = finalImg.getSize();
    const jpeg = finalImg.toJPEG(82);

    return {
      dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
      width: finalSize.width,
      height: finalSize.height,
      mode: 'fullscreen',
      timestamp: Date.now()
    };
  }

  async startRegionSnip(petWindow: BrowserWindow | null): Promise<ScreenCaptureResult | null> {
    if (this.snipWindow && !this.snipWindow.isDestroyed()) {
      this.resolveSnip(null);
    }

    const { image, display } = await this.captureActiveDisplayImage(petWindow);
    const imgSize = image.getSize();
    const bgDataUrl = `data:image/jpeg;base64,${image.toJPEG(80).toString('base64')}`;

    const bounds = display.bounds;
    const snipWin = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreenable: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    snipWin.setAlwaysOnTop(true, 'screen-saver');
    this.snipWindow = snipWin;

    const html = buildSnipOverlayHtml(bgDataUrl);
    await snipWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    snipWin.focus();

    const rect = await new Promise<SnipRect | null>((resolve) => {
      this.pendingResolve = resolve;
      snipWin.once('closed', () => {
        if (this.pendingResolve) {
          const fn = this.pendingResolve;
          this.pendingResolve = null;
          fn(null);
        }
      });
    });

    if (!rect) return null;

    const rx = imgSize.width / Math.max(1, bounds.width);
    const ry = imgSize.height / Math.max(1, bounds.height);
    const cropX = Math.max(0, Math.min(imgSize.width - 1, Math.round(rect.x * rx)));
    const cropY = Math.max(0, Math.min(imgSize.height - 1, Math.round(rect.y * ry)));
    const cropW = Math.max(
      1,
      Math.min(imgSize.width - cropX, Math.round(rect.width * rx))
    );
    const cropH = Math.max(
      1,
      Math.min(imgSize.height - cropY, Math.round(rect.height * ry))
    );

    let cropped = image.crop({ x: cropX, y: cropY, width: cropW, height: cropH });
    if (cropW > 1440) {
      cropped = cropped.resize({ width: 1440, quality: 'better' });
    }
    const finalSize = cropped.getSize();
    return {
      dataUrl: `data:image/jpeg;base64,${cropped.toJPEG(88).toString('base64')}`,
      width: finalSize.width,
      height: finalSize.height,
      mode: 'region',
      timestamp: Date.now()
    };
  }
}
