import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import electronPath from 'electron';

const rootDir = process.cwd();
const mainEntry = path.join(rootDir, 'dist-electron', 'main', 'index.js');
const preloadEntry = path.join(rootDir, 'dist-electron', 'preload', 'index.js');
const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');

function stripAnsi(str) {
  return str.replace(/\x1B\[[0-9;]*m/g, '');
}

function checkHttpReady(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForFileAndPort(getUrl, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const url = getUrl();
    if (url && fs.existsSync(mainEntry) && fs.existsSync(preloadEntry)) {
      if (await checkHttpReady(url)) return url;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for Vite dev server or TypeScript main build');
}

async function main() {
  let detectedViteUrl = null;

  const viteProc = spawn(process.execPath, [viteBin], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  viteProc.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    process.stdout.write(text);
    const clean = stripAnsi(text);
    const match = clean.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/i);
    if (match) {
      detectedViteUrl = match[0].replace('localhost', '127.0.0.1');
    }
  });

  viteProc.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
  });

  const tscProc = spawn(
    process.execPath,
    [tscBin, '-p', 'tsconfig.node.json', '--watch', '--preserveWatchOutput'],
    {
      cwd: rootDir,
      stdio: 'inherit'
    }
  );

  let electronProc = null;
  let exiting = false;

  const cleanup = (code = 0) => {
    if (exiting) return;
    exiting = true;
    electronProc?.kill();
    tscProc.kill();
    viteProc.kill();
    process.exit(code);
  };

  process.on('SIGINT', () => cleanup(0));
  process.on('SIGTERM', () => cleanup(0));

  viteProc.on('exit', (code) => {
    if (!exiting) {
      console.error(`Vite exited unexpectedly with code ${code ?? 'unknown'}`);
      cleanup(code || 1);
    }
  });

  let readyUrl;
  try {
    readyUrl = await waitForFileAndPort(() => detectedViteUrl);
  } catch (err) {
    console.error(err);
    cleanup(1);
    return;
  }

  electronProc = spawn(String(electronPath), ['.'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: readyUrl
    }
  });

  electronProc.on('close', () => cleanup(0));
}

void main();
