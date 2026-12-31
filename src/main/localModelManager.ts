import { ChildProcess, spawn } from 'node:child_process';
import { Dirent, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  LocalModelEntry,
  LocalRuntimeType,
  LocalServerStatus,
  ProbeEndpointResult
} from '../shared/types';
import { probeAiEndpoint } from './aiService';

const COMMON_LOCAL_ENDPOINTS = [
  'http://127.0.0.1:5001/v1', // KoboldCpp
  'http://127.0.0.1:11434/v1', // Ollama
  'http://127.0.0.1:1234/v1', // LM Studio
  'http://127.0.0.1:8080/v1' // llama.cpp server
];

function splitCliArgs(input: string): string[] {
  const args: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        args.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) args.push(cur);
  return args;
}

export class LocalModelManager {
  private proc: ChildProcess | null = null;
  private status: LocalServerStatus = {
    running: false,
    starting: false,
    entryId: null,
    baseUrl: null,
    pid: null,
    message: '未启动本地推理进程'
  };
  private onStatusChange?: (status: LocalServerStatus) => void;

  setStatusListener(cb: (status: LocalServerStatus) => void): void {
    this.onStatusChange = cb;
  }

  getStatus(): LocalServerStatus {
    return this.status;
  }

  private emitStatus(next: LocalServerStatus): void {
    this.status = next;
    this.onStatusChange?.(next);
  }

  async probeCommonPorts(): Promise<ProbeEndpointResult[]> {
    const results = await Promise.all(
      COMMON_LOCAL_ENDPOINTS.map((url) => probeAiEndpoint(url))
    );
    return results.filter((r) => r.ok);
  }

  async scanDirectory(rootDir: string): Promise<LocalModelEntry[]> {
    const ggufFiles: string[] = [];
    const runners: Array<{ type: LocalRuntimeType; path: string }> = [];
    const batFiles: string[] = [];

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 3) return;
      let entries: Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === '__pycache__') continue;
          await walk(full, depth + 1);
          continue;
        }
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.gguf')) {
          ggufFiles.push(full);
        } else if (lower.endsWith('.bat')) {
          batFiles.push(full);
        } else if (
          lower === 'koboldcpp-launcher.exe' ||
          lower === 'koboldcpp.exe' ||
          lower === 'koboldcpp'
        ) {
          runners.push({ type: 'koboldcpp', path: full });
        } else if (lower === 'llama-server.exe' || lower === 'llama-server') {
          runners.push({ type: 'llamacpp', path: full });
        }
      }
    };

    await walk(rootDir, 0);

    // Prefer koboldcpp-launcher.exe if inside app/, else koboldcpp.exe
    runners.sort((a, b) => {
      const score = (p: string) => (p.toLowerCase().includes('launcher') ? 0 : 1);
      return score(a.path) - score(b.path);
    });

    const preferredRunner = runners[0];
    const batHints = await this.parseBatHints(batFiles);

    return ggufFiles.map((gguf) => {
      const fileBase = path.basename(gguf, path.extname(gguf));
      const runtime: LocalRuntimeType = preferredRunner?.type ?? 'koboldcpp';
      const port = batHints.port || (runtime === 'llamacpp' ? 8080 : 5001);
      const baseUrl = `http://127.0.0.1:${port}/v1`;

      let launchArgs = '';
      if (runtime === 'koboldcpp') {
        const extra =
          batHints.extraFlags ||
          '--usecuda --gpulayers 33 --contextsize 8192 --quantkv q8_0 --jinja --jinjathink false --skiplauncher';
        launchArgs = `--model "${gguf}" ${extra} --host 127.0.0.1 --port ${port}`.trim();
      } else if (runtime === 'llamacpp') {
        launchArgs = `-m "${gguf}" --host 127.0.0.1 --port ${port} -ngl 99`;
      }

      return {
        id: `local-${Buffer.from(gguf).toString('base64url').slice(0, 12)}`,
        name: fileBase,
        runtime,
        baseUrl,
        model: fileBase,
        apiKey: '',
        executablePath: preferredRunner?.path ?? '',
        modelFilePath: gguf,
        launchArgs
      };
    });
  }

  private async parseBatHints(
    batFiles: string[]
  ): Promise<{ port?: number; extraFlags?: string }> {
    // Prefer non-think rp script if present so desktop bubbles get fast direct replies
    const sorted = [...batFiles].sort((a, b) => {
      const aThink = a.toLowerCase().includes('think') ? 1 : 0;
      const bThink = b.toLowerCase().includes('think') ? 1 : 0;
      return aThink - bThink;
    });

    for (const bat of sorted) {
      try {
        const content = await fs.readFile(bat, 'utf-8');
        const line = content
          .split(/\r?\n/)
          .find((l) => l.toLowerCase().includes('koboldcpp'));
        if (!line) continue;

        const portMatch = line.match(/--port\s+(\d+)/i);
        const port = portMatch ? Number(portMatch[1]) : 5001;
        const tokens = splitCliArgs(line);
        const filtered: string[] = [];

        for (let i = 0; i < tokens.length; i++) {
          const t = tokens[i];
          const lower = t.toLowerCase();
          if (i === 0 || lower === '--launch') continue;
          if (
            lower === '--model' ||
            lower === '--host' ||
            lower === '--port'
          ) {
            i += 1;
            continue;
          }
          filtered.push(t.includes(' ') ? `"${t}"` : t);
        }

        return { port, extraFlags: filtered.join(' ') };
      } catch {
        continue;
      }
    }
    return {};
  }

  async startServer(entry: LocalModelEntry): Promise<LocalServerStatus> {
    if (!entry.executablePath || !existsSync(entry.executablePath)) {
      throw new Error('未找到本地推理启动程序 (.exe)，请先手动选择或单独启动本地服务。');
    }

    // If endpoint already responds, attach without spawning duplicate GPU load
    const existing = await probeAiEndpoint(entry.baseUrl, entry.apiKey);
    if (existing.ok) {
      const online: LocalServerStatus = {
        running: true,
        starting: false,
        entryId: entry.id,
        baseUrl: entry.baseUrl,
        pid: this.proc?.pid ?? null,
        message: '本地服务已在线'
      };
      this.emitStatus(online);
      return online;
    }

    await this.stopServer();

    const exePath = path.resolve(entry.executablePath);
    const exeDir = path.dirname(exePath);
    const workDir =
      path.basename(exeDir).toLowerCase() === 'app'
        ? path.dirname(exeDir)
        : exeDir;

    const rawArgs = (entry.launchArgs ?? '').trim();
    const args = rawArgs
      ? splitCliArgs(rawArgs)
      : entry.modelFilePath
        ? ['--model', entry.modelFilePath]
        : [];

    this.emitStatus({
      running: false,
      starting: true,
      entryId: entry.id,
      baseUrl: entry.baseUrl,
      pid: null,
      message: `正在加载模型 ${entry.name} 到内存/显存，请稍候 10~25 秒...`
    });

    const child = spawn(exePath, args, {
      cwd: workDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.proc = child;

    let lastStderr = '';
    child.stderr?.on('data', (buf: Buffer) => {
      lastStderr = (lastStderr + buf.toString()).slice(-600);
    });

    child.on('exit', (code) => {
      if (this.proc === child) {
        this.proc = null;
        this.emitStatus({
          running: false,
          starting: false,
          entryId: null,
          baseUrl: null,
          pid: null,
          message: code && code !== 0 ? `本地服务已退出 (code ${code})` : '本地服务已停止'
        });
      }
    });

    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      if (this.proc !== child) {
        throw new Error(
          `本地推理程序启动中断${lastStderr ? `：${lastStderr.trim().slice(-160)}` : ''}`
        );
      }
      const probe = await probeAiEndpoint(entry.baseUrl, entry.apiKey);
      if (probe.ok) {
        const ready: LocalServerStatus = {
          running: true,
          starting: false,
          entryId: entry.id,
          baseUrl: entry.baseUrl,
          pid: child.pid ?? null,
          message: `已就绪 (${probe.models[0] ?? entry.model})`
        };
        this.emitStatus(ready);
        return ready;
      }
      await new Promise((r) => setTimeout(r, 650));
    }

    await this.stopServer();
    throw new Error('等待本地模型服务就绪超时，请确认显存充足或未同时开启其他大模型工具。');
  }

  async stopServer(): Promise<LocalServerStatus> {
    const child = this.proc;
    this.proc = null;

    if (child && child.pid) {
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (process.platform === 'win32') {
        await new Promise<void>((resolve) => {
          const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true
          });
          killer.on('close', () => resolve());
          killer.on('error', () => resolve());
        });
      } else {
        child.kill('SIGTERM');
      }
    }

    const stopped: LocalServerStatus = {
      running: false,
      starting: false,
      entryId: null,
      baseUrl: null,
      pid: null,
      message: '本地服务已停止，显存已释放'
    };
    this.emitStatus(stopped);
    return stopped;
  }
}
