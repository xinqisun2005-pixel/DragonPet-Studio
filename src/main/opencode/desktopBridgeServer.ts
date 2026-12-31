import crypto from 'node:crypto';
import http from 'node:http';
import {
  AgentToolName,
  AgentToolTraceEntry,
  AppConfig,
  LoadedMod
} from '../../shared/types';
import { AgentToolRegistry, ToolExecutionContext } from '../agent/toolRegistry';

export interface DesktopBridgeOptions {
  getConfig: () => AppConfig;
  getActiveMod: () => LoadedMod | null;
  getToolContext: () => ToolExecutionContext;
  registry: AgentToolRegistry;
  onToolTrace?: (trace: AgentToolTraceEntry) => void;
}

export class DesktopBridgeServer {
  private readonly opts: DesktopBridgeOptions;
  private readonly token = crypto.randomBytes(24).toString('hex');
  private server: http.Server | null = null;
  private port = 0;

  constructor(opts: DesktopBridgeOptions) {
    this.opts = opts;
  }

  getAuthToken(): string {
    return this.token;
  }

  getBaseUrl(): string {
    return this.port > 0 ? `http://127.0.0.1:${this.port}` : '';
  }

  async start(): Promise<{ url: string; token: string }> {
    if (this.server && this.port > 0) {
      return { url: this.getBaseUrl(), token: this.token };
    }

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });

    return { url: this.getBaseUrl(), token: this.token };
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = 0;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    const incomingToken = req.headers['x-dragonpet-token'];
    if (incomingToken !== this.token) {
      res.statusCode = 401;
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized bridge token' }));
      return;
    }

    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
      return;
    }

    let rawBody = '';
    for await (const chunk of req) {
      rawBody += String(chunk);
    }
    let body: Record<string, unknown> = {};
    try {
      body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
      return;
    }

    try {
      if (req.url === '/context') {
        const cfg = this.opts.getConfig();
        const mod = this.opts.getActiveMod();
        const ctx = this.opts.getToolContext();
        const coreMemoryPrompt = ctx.memoryManager?.buildCoreMemoryPrompt() ?? '';
        const skillsIndexPrompt =
          cfg.agent.tools.skills && ctx.skillManager
            ? ctx.skillManager.buildSkillsIndexPrompt()
            : '';

        res.end(
          JSON.stringify({
            ok: true,
            petDisplayName: mod?.persona.displayName ?? '桌宠',
            personaPrompt:
              mod?.persona.systemPrompt ?? '你是一个友好、高效、可靠的桌面 AI 智能体助手。',
            coreMemoryPrompt,
            skillsIndexPrompt,
            securityMode: cfg.agent.securityMode ?? 'workspace-approval',
            activeWorkspaceDir: cfg.agent.activeWorkspaceDir || '',
            draftsDir: cfg.agent.draftsDir || '',
            allowedSearchDirs: cfg.agent.allowedSearchDirs ?? [],
            skillsDirs: cfg.agent.skillsDirs ?? [],
            enabledTools: cfg.agent.tools
          })
        );
        return;
      }

      if (req.url === '/tool') {
        const toolName = String(body.toolName ?? '').trim() as AgentToolName;
        const args =
          body.args && typeof body.args === 'object'
            ? (body.args as Record<string, unknown>)
            : {};
        if (!toolName) {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false, error: 'Missing toolName' }));
          return;
        }
        const toolCtx = this.opts.getToolContext();
        const result = await this.opts.registry.executeTool(
          toolName,
          args,
          'native',
          toolCtx
        );
        this.opts.onToolTrace?.(result.trace);
        res.end(
          JSON.stringify({
            ok: result.trace.ok,
            content: JSON.stringify(result.payload, null, 2),
            payload: result.payload,
            trace: result.trace
          })
        );
        return;
      }

      if (req.url === '/trace') {
        const trace: AgentToolTraceEntry = {
          id: `oc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          toolName: String(body.toolName ?? 'opencode_tool'),
          mode: 'native',
          args:
            body.args && typeof body.args === 'object'
              ? (body.args as Record<string, unknown>)
              : {},
          ok: body.ok !== false,
          resultSummary: String(body.resultSummary ?? 'OpenCode 原生工具执行完成').slice(
            0,
            180
          ),
          durationMs: Number(body.durationMs ?? 0) || 0
        };
        this.opts.onToolTrace?.(trace);
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: 'Unknown bridge route' }));
    } catch (err) {
      res.statusCode = 500;
      res.end(
        JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        })
      );
    }
  }
}
