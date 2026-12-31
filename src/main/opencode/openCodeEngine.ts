import { ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AgentStatusEvent,
  AgentToolTraceEntry,
  AppConfig,
  ChatMessage,
  ChatReply,
  ChatStreamEvent,
  LoadedMod,
  OpenCodeStatus,
  PendingPermissionRequest
} from '../../shared/types';
import { writeDiagnosisMarkdownReport } from '../agent/fileWorkspaceManager';
import { SkillManager } from '../agent/skillManager';
import { parseReply } from '../aiService';
import { DesktopBridgeServer } from './desktopBridgeServer';

const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<{ OpenCode: { make: (opts: any) => any } }>;

interface ProviderMapping {
  providers: Record<string, any>;
  activeProviderId: string;
  activeModelId: string;
}

interface PendingTurn {
  sessionID: string;
  text: string;
  skillUsed?: string;
  traces: AgentToolTraceEntry[];
  startedAt: number;
  resolve: (result: { text: string; skillUsed?: string; traces: AgentToolTraceEntry[] }) => void;
  reject: (err: Error) => void;
  timeoutId: NodeJS.Timeout;
}

export interface OpenCodeEngineOptions {
  runtimeDir: string;
  appRootDir: string;
  resourcesPath?: string;
  bridge: DesktopBridgeServer;
  skillManager: SkillManager;
  getConfig: () => AppConfig;
  getActiveMod: () => LoadedMod | null;
  onStatusChanged?: (status: OpenCodeStatus) => void;
  onPermissionAsked?: (req: PendingPermissionRequest) => void;
  onPermissionReplied?: (ev: { sessionID: string; requestID: string; reply: string }) => void;
  onAgentStatus?: (ev: AgentStatusEvent) => void;
  onChatStream?: (ev: ChatStreamEvent) => void;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const p = addr.port;
        srv.close(() => resolve(p));
      } else {
        srv.close(() => reject(new Error('Failed to allocate free port')));
      }
    });
    srv.on('error', reject);
  });
}

function slugProviderId(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  return cleaned || fallback;
}

function normalizeBaseUrl(url: string): string {
  return (url || '').trim().replace(/\/+$/, '');
}

export class OpenCodeEngine {
  private readonly opts: OpenCodeEngineOptions;
  private child: ChildProcess | null = null;
  private client: any = null;
  private sseAbort: AbortController | null = null;
  private port = 0;
  private password = '';
  private configFingerprint = '';
  private startPromise: Promise<OpenCodeStatus> | null = null;

  private readonly sessionMap = new Map<string, string>(); // conversationId -> opencode sessionID
  private readonly pendingPermissions = new Map<string, PendingPermissionRequest>();
  private readonly pendingTurns = new Map<string, PendingTurn>();

  private status: OpenCodeStatus = {
    running: false,
    starting: false,
    version: null,
    baseUrl: null,
    pid: null,
    workspaceDir: '',
    securityMode: 'workspace-approval',
    activePluginLoaded: false,
    loadedSkillsCount: 0,
    message: 'OpenCode 2.x 内核尚未启动'
  };

  constructor(opts: OpenCodeEngineOptions) {
    this.opts = opts;
  }

  getStatus(): OpenCodeStatus {
    const cfg = this.opts.getConfig();
    return {
      ...this.status,
      securityMode: cfg.agent.securityMode ?? 'workspace-approval',
      workspaceDir: this.getEffectiveWorkspaceDir(cfg)
    };
  }

  getPendingPermissions(): PendingPermissionRequest[] {
    return Array.from(this.pendingPermissions.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  private setStatus(patch: Partial<OpenCodeStatus>): void {
    const cfg = this.opts.getConfig();
    this.status = {
      ...this.status,
      ...patch,
      securityMode: cfg.agent.securityMode ?? 'workspace-approval',
      workspaceDir: this.getEffectiveWorkspaceDir(cfg)
    };
    this.opts.onStatusChanged?.(this.getStatus());
  }

  private getEffectiveWorkspaceDir(cfg: AppConfig): string {
    const ws = cfg.agent.activeWorkspaceDir?.trim();
    if (ws && existsSync(ws)) return path.resolve(ws);
    const drafts = cfg.agent.draftsDir?.trim();
    if (drafts) return path.resolve(drafts);
    return path.join(os.homedir(), 'Documents', 'DragonPet-Drafts');
  }

  resolveBinaryPath(): string | null {
    const candidates = [
      this.opts.resourcesPath
        ? path.join(this.opts.resourcesPath, 'opencode', 'opencode.exe')
        : '',
      this.opts.resourcesPath
        ? path.join(
            this.opts.resourcesPath,
            'app.asar.unpacked',
            'node_modules',
            '@opencode',
            'cli-windows-x64',
            'bin',
            'opencode.exe'
          )
        : '',
      path.join(
        this.opts.appRootDir,
        'node_modules',
        '@opencode',
        'cli-windows-x64',
        'bin',
        'opencode.exe'
      ),
      path.join(
        this.opts.appRootDir,
        'node_modules',
        '@opencode',
        'cli-windows-x64-baseline',
        'bin',
        'opencode.exe'
      )
    ].filter(Boolean);

    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
    return null;
  }

  resolvePluginDirPath(): string | null {
    const candidates = [
      this.opts.resourcesPath
        ? path.join(this.opts.resourcesPath, 'plugins', 'dragonpet-opencode-plugin')
        : '',
      this.opts.resourcesPath
        ? path.join(
            this.opts.resourcesPath,
            'app.asar.unpacked',
            'plugins',
            'dragonpet-opencode-plugin'
          )
        : '',
      path.join(this.opts.appRootDir, 'plugins', 'dragonpet-opencode-plugin')
    ].filter(Boolean);

    for (const c of candidates) {
      if (existsSync(path.join(c, 'index.mjs'))) return c;
    }
    return null;
  }

  buildProviderMapping(cfg: AppConfig): ProviderMapping {
    const providers: Record<string, any> = {};

    const registerEndpoint = (
      idHint: string,
      displayName: string,
      baseUrl: string,
      apiKey: string,
      modelId: string
    ): { providerId: string; modelId: string } => {
      const normUrl = normalizeBaseUrl(baseUrl) || 'https://api.deepseek.com/v1';
      const normModel = (modelId || 'deepseek-chat').trim();
      const pid = slugProviderId(idHint, 'dragon_ai');
      if (!providers[pid]) {
        providers[pid] = {
          name: displayName || pid,
          package: '@opencode/ai/providers/openai-compatible',
          settings: {
            baseURL: normUrl,
            apiKey: apiKey?.trim() || 'local-no-key'
          },
          models: {}
        };
      }
      providers[pid].models[normModel] = { name: normModel };
      return { providerId: pid, modelId: normModel };
    };

    // Always register current active AI endpoint as primary provider
    const active = registerEndpoint(
      'dragon_active',
      'DragonPet 当前模型',
      cfg.ai.baseUrl,
      cfg.ai.apiKey,
      cfg.ai.model
    );

    // Register all saved cloud profiles
    for (const p of cfg.aiProfiles ?? []) {
      registerEndpoint(`cloud_${p.id}`, p.name, p.baseUrl, p.apiKey, p.model);
    }

    // Register all saved local models
    for (const m of cfg.localModels ?? []) {
      registerEndpoint(`local_${m.id}`, m.name, m.baseUrl, m.apiKey ?? '', m.model);
    }

    return {
      providers,
      activeProviderId: active.providerId,
      activeModelId: active.modelId
    };
  }

  private computeConfigFingerprint(cfg: AppConfig): string {
    return JSON.stringify({
      ai: { baseUrl: cfg.ai.baseUrl, apiKey: cfg.ai.apiKey, model: cfg.ai.model },
      profiles: (cfg.aiProfiles ?? []).map((p) => [p.id, p.baseUrl, p.model, Boolean(p.apiKey)]),
      locals: (cfg.localModels ?? []).map((m) => [m.id, m.baseUrl, m.model]),
      skillsDirs: cfg.agent.skillsDirs ?? [],
      workspace: this.getEffectiveWorkspaceDir(cfg)
    });
  }

  async start(): Promise<OpenCodeStatus> {
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.doStart().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async doStart(): Promise<OpenCodeStatus> {
    const cfg = this.opts.getConfig();
    const binPath = this.resolveBinaryPath();
    if (!binPath) {
      this.setStatus({
        running: false,
        starting: false,
        message: '未找到 opencode.exe 内核二进制，已自动降级为内置轻量化引擎'
      });
      return this.getStatus();
    }

    await this.stop();

    this.setStatus({
      running: false,
      starting: true,
      message: '正在启动 OpenCode 2.6.6 Agent 底层内核...'
    });

    const bridgeInfo = await this.opts.bridge.start();
    const workDir = this.getEffectiveWorkspaceDir(cfg);
    await fs.mkdir(workDir, { recursive: true });
    await fs.mkdir(this.opts.runtimeDir, { recursive: true });

    const pluginDir = this.resolvePluginDirPath();
    const mapping = this.buildProviderMapping(cfg);
    const validSkillDirs = (cfg.agent.skillsDirs ?? [])
      .map((d) => d.trim())
      .filter((d) => d && existsSync(d));

    const ocConfig: Record<string, unknown> = {
      model: `${mapping.activeProviderId}/${mapping.activeModelId}`,
      skills: validSkillDirs,
      plugins: pluginDir ? [pluginDir] : [],
      providers: mapping.providers
    };

    const configPath = path.join(this.opts.runtimeDir, 'opencode.json');
    await fs.writeFile(configPath, JSON.stringify(ocConfig, null, 2), 'utf-8');

    this.port = await getFreePort();
    this.password = crypto.randomBytes(18).toString('base64url');
    this.configFingerprint = this.computeConfigFingerprint(cfg);

    const child = spawn(
      binPath,
      ['serve', '--hostname', '127.0.0.1', '--port', String(this.port)],
      {
        cwd: workDir,
        windowsHide: true,
        env: {
          ...process.env,
          OPENCODE_CONFIG: configPath,
          OPENCODE_PASSWORD: this.password,
          DRAGONPET_BRIDGE_URL: bridgeInfo.url,
          DRAGONPET_BRIDGE_TOKEN: bridgeInfo.token
        },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    this.child = child;

    let stderrTail = '';
    child.stderr?.on('data', (d) => {
      stderrTail = `${stderrTail}${String(d)}`.slice(-1800);
    });
    child.on('exit', (code) => {
      if (this.child === child) {
        this.child = null;
        this.client = null;
        this.sseAbort?.abort();
        this.setStatus({
          running: false,
          starting: false,
          pid: null,
          baseUrl: null,
          message: `OpenCode 内核已退出 (code=${code ?? 'null'})`
        });
      }
    });

    const baseUrl = `http://127.0.0.1:${this.port}`;
    const authHeader = `Basic ${Buffer.from(`opencode:${this.password}`).toString('base64')}`;
    const { OpenCode } = await dynamicImport('@opencode/client');
    const client = OpenCode.make({
      baseUrl,
      headers: { Authorization: authHeader }
    });

    let serverInfo: any = null;
    for (let i = 0; i < 45; i++) {
      if (!this.child) break;
      try {
        serverInfo = await client.server.info();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 220));
      }
    }

    if (!serverInfo) {
      await this.stop();
      this.setStatus({
        running: false,
        starting: false,
        message: `OpenCode 启动超时：${stderrTail.slice(-180) || '请检查防火墙或本地端口'}`
      });
      return this.getStatus();
    }

    this.client = client;
    this.startEventLoop();

    let skillsCount = this.opts.skillManager.getEnabled().length;
    try {
      const sk = await client.skill.list({ location: { directory: workDir } });
      if (Array.isArray(sk?.data) && sk.data.length > 0) {
        skillsCount = sk.data.length;
      }
    } catch {
      // Keep local SkillManager count
    }

    this.setStatus({
      running: true,
      starting: false,
      version: String(serverInfo.version ?? '2.6.6'),
      baseUrl,
      pid: child.pid ?? null,
      activePluginLoaded: Boolean(pluginDir),
      loadedSkillsCount: skillsCount,
      message: `OpenCode v${serverInfo.version ?? '2.6.6'} 内核运行中（已挂载 DragonPet 插件与安全护栏）`
    });

    return this.getStatus();
  }

  async syncConfigIfNeeded(): Promise<void> {
    const cfg = this.opts.getConfig();
    if (cfg.agent.engine !== 'opencode') return;
    const nextFp = this.computeConfigFingerprint(cfg);
    if (!this.status.running) {
      await this.start();
      return;
    }
    if (nextFp !== this.configFingerprint) {
      this.sessionMap.clear();
      await this.start();
    } else {
      // Lightweight update (e.g., securityMode toggle takes effect instantly via DesktopBridge)
      this.setStatus({});
    }
  }

  async stop(): Promise<void> {
    this.sseAbort?.abort();
    this.sseAbort = null;
    this.client = null;
    this.sessionMap.clear();
    this.pendingPermissions.clear();

    for (const turn of this.pendingTurns.values()) {
      clearTimeout(turn.timeoutId);
      turn.reject(new Error('OpenCode 内核已重启或停止'));
    }
    this.pendingTurns.clear();

    if (this.child) {
      const c = this.child;
      this.child = null;
      try {
        c.kill();
      } catch {
        // ignore
      }
    }

    this.setStatus({
      running: false,
      starting: false,
      pid: null,
      baseUrl: null
    });
  }

  private startEventLoop(): void {
    this.sseAbort?.abort();
    const ac = new AbortController();
    this.sseAbort = ac;

    void (async () => {
      while (!ac.signal.aborted && this.client) {
        try {
          for await (const ev of this.client.event.subscribe({ signal: ac.signal })) {
            this.handleOpenCodeEvent(ev);
          }
        } catch {
          if (ac.signal.aborted) break;
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    })();
  }

  private handleOpenCodeEvent(ev: any): void {
    if (!ev || typeof ev.type !== 'string') return;
    const data = ev.data ?? {};
    const sessionID = String(data.sessionID ?? '');

    if (ev.type === 'permission.asked') {
      const req: PendingPermissionRequest = {
        requestID: String(data.id ?? ''),
        sessionID,
        action: String(data.action ?? 'unknown'),
        resources: Array.isArray(data.resources) ? data.resources.map(String) : [],
        message: typeof data.message === 'string' ? data.message : undefined,
        metadata:
          data.metadata && typeof data.metadata === 'object'
            ? (data.metadata as Record<string, unknown>)
            : undefined,
        createdAt: Date.now()
      };
      this.pendingPermissions.set(req.requestID, req);
      this.opts.onPermissionAsked?.(req);
      this.opts.onAgentStatus?.({
        phase: 'tool_start',
        label: `🛡️ 等待确认：${req.action}（请在工作台或气泡中审批）`
      });
      return;
    }

    if (ev.type === 'permission.replied') {
      const requestID = String(data.requestID ?? '');
      this.pendingPermissions.delete(requestID);
      this.opts.onPermissionReplied?.({
        sessionID,
        requestID,
        reply: String(data.reply ?? '')
      });
      return;
    }

    if (ev.type === 'session.text.delta') {
      const delta = String(data.delta ?? '');
      const turn = this.pendingTurns.get(sessionID);
      if (turn && delta) {
        turn.text += delta;
      }
      if (delta) {
        this.opts.onChatStream?.({ sessionID, kind: 'delta', text: delta });
      }
      return;
    }

    if (ev.type === 'session.tool.input.started') {
      const toolName = String(data.name ?? 'tool');
      this.opts.onAgentStatus?.({
        phase: 'tool_start',
        toolName,
        label: `🛠️ OpenCode 正在调用 ${toolName}...`
      });
      this.opts.onChatStream?.({ sessionID, kind: 'tool_start', toolName });
      return;
    }

    if (ev.type === 'session.tool.success' || ev.type === 'session.tool.failed') {
      const ok = ev.type === 'session.tool.success';
      const toolName = String(data.name ?? data.tool ?? 'tool');
      const turn = this.pendingTurns.get(sessionID);
      if (turn) {
        turn.traces.push({
          id: `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          timestamp: Date.now(),
          toolName,
          mode: 'native',
          args: {},
          ok,
          resultSummary: ok ? `${toolName} 执行完成` : `${toolName} 执行失败`,
          durationMs: 0
        });
      }
      this.opts.onAgentStatus?.({
        phase: 'tool_done',
        toolName,
        label: ok ? `✅ ${toolName} 完成，继续整理回答...` : `⚠️ ${toolName} 未成功`
      });
      this.opts.onChatStream?.({ sessionID, kind: 'tool_done', toolName, ok });
      return;
    }

    if (ev.type === 'session.skill.activated') {
      const skillName = String(data.name ?? data.skill ?? '');
      const turn = this.pendingTurns.get(sessionID);
      if (turn && skillName) {
        turn.skillUsed = skillName;
      }
      if (skillName) {
        this.opts.onChatStream?.({ sessionID, kind: 'skill', skillName });
      }
      return;
    }

    if (ev.type === 'session.execution.succeeded') {
      const turn = this.pendingTurns.get(sessionID);
      if (turn) {
        clearTimeout(turn.timeoutId);
        this.pendingTurns.delete(sessionID);
        this.opts.onChatStream?.({ sessionID, kind: 'done' });
        turn.resolve({
          text: turn.text,
          skillUsed: turn.skillUsed,
          traces: turn.traces
        });
      }
      return;
    }

    if (ev.type === 'session.execution.failed' || ev.type === 'session.execution.interrupted') {
      const turn = this.pendingTurns.get(sessionID);
      if (turn) {
        clearTimeout(turn.timeoutId);
        this.pendingTurns.delete(sessionID);
        const errMsg =
          typeof data.error?.message === 'string'
            ? data.error.message
            : typeof data.message === 'string'
              ? data.message
              : 'OpenCode 本轮执行中断或失败';
        this.opts.onChatStream?.({ sessionID, kind: 'error', text: errMsg });
        turn.reject(new Error(errMsg));
      }
    }
  }

  async replyPermission(
    sessionID: string,
    requestID: string,
    decision: 'once' | 'always' | 'reject',
    message?: string
  ): Promise<void> {
    if (!this.client) throw new Error('OpenCode 内核未连接');
    await this.client.permission.reply({
      sessionID,
      requestID,
      decision,
      message
    });
    this.pendingPermissions.delete(requestID);
  }

  private async ensureSession(conversationKey: string): Promise<string> {
    const existing = this.sessionMap.get(conversationKey);
    if (existing) return existing;

    const cfg = this.opts.getConfig();
    const workDir = this.getEffectiveWorkspaceDir(cfg);
    const mapping = this.buildProviderMapping(cfg);

    const created = await this.client.session.create({
      location: { directory: workDir },
      title: `DragonPet-${conversationKey.slice(0, 16)}`,
      model: {
        providerID: mapping.activeProviderId,
        id: mapping.activeModelId
      }
    });
    const sid = String(created.id);
    this.sessionMap.set(conversationKey, sid);
    return sid;
  }

  async chat(params: {
    conversationId?: string;
    history: ChatMessage[];
    userText: string;
    attachedFilePaths?: string[];
  }): Promise<ChatReply> {
    const startedAt = Date.now();
    await this.syncConfigIfNeeded();
    if (!this.client || !this.status.running) {
      throw new Error(this.status.message || 'OpenCode 引擎未就绪');
    }

    const cfg = this.opts.getConfig();
    const convKey = params.conversationId?.trim() || 'default-pet-stage';
    const sessionID = await this.ensureSession(convKey);

    let effectiveText = params.userText.trim();
    let explicitSkillName: string | undefined;

    // Support /plan and /<skill-name> slash commands cleanly
    const slashLead = effectiveText.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
    if (slashLead) {
      const cmd = slashLead[1].toLowerCase();
      const rest = (slashLead[2] ?? '').trim();
      if (cmd === 'plan') {
        effectiveText = `【分步规划模式】请先不要修改任何文件或执行写操作，而是为以下任务输出清晰的方案、步骤清单和风险评估，等我确认后再动手：\n${rest || '请协助规划当前任务'}`;
      } else {
        const matched = this.opts.skillManager.findSkill(cmd);
        if (matched && matched.enabled) {
          const loaded = await this.opts.skillManager.loadSkillInstructions(matched.name);
          if (loaded.ok && loaded.skill && loaded.instructions) {
            explicitSkillName = loaded.skill.name;
            effectiveText = `【请严格按照以下外部 Skill「/${loaded.skill.name}」的规范完成任务】\n\n${loaded.instructions}\n\n【用户任务】\n${rest || `请按 /${loaded.skill.name} 技能开始引导我。`}`;
          }
        }
      }
    }

    const files = (params.attachedFilePaths ?? [])
      .filter((p) => p && existsSync(p))
      .map((p) => ({
        uri: pathToFileURL(path.resolve(p)).href,
        name: path.basename(p)
      }));

    this.opts.onAgentStatus?.({
      phase: 'thinking',
      label: explicitSkillName
        ? `🧩 OpenCode 正在按 /${explicitSkillName} 思考...`
        : '🧠 OpenCode 2.6.6 正在思考...'
    });

    const waitTurn = new Promise<{ text: string; skillUsed?: string; traces: AgentToolTraceEntry[] }>(
      (resolve, reject) => {
        const timeoutId = setTimeout(() => {
          this.pendingTurns.delete(sessionID);
          reject(new Error('OpenCode 响应超时（超过 180 秒）'));
        }, 180_000);
        this.pendingTurns.set(sessionID, {
          sessionID,
          text: '',
          skillUsed: explicitSkillName,
          traces: [],
          startedAt,
          resolve,
          reject,
          timeoutId
        });
      }
    );

    await this.client.session.prompt({
      sessionID,
      text: effectiveText,
      ...(files.length > 0 ? { files } : {})
    });

    const turnResult = await waitTurn;

    // Fallback fetch from message.list if delta stream missed text
    let rawText = turnResult.text.trim();
    if (!rawText) {
      try {
        const list = await this.client.message.list({ sessionID });
        const latestAssistant = (list?.data ?? []).find((m: any) => m.type === 'assistant');
        if (latestAssistant && Array.isArray(latestAssistant.content)) {
          rawText = latestAssistant.content
            .filter((p: any) => p.type === 'text' && typeof p.text === 'string')
            .map((p: any) => p.text)
            .join('\n')
            .trim();
        }
      } catch {
        // ignore
      }
    }

    const parsed = parseReply(rawText || '任务已完成！');
    let finalText = parsed.text;
    let reportPath: string | undefined;
    let reportFileName: string | undefined;

    const looksLikeErrorAnalysis =
      /报错|错误|异常|error|exception|stack|修复|诊断|排查/i.test(params.userText);
    if (looksLikeErrorAnalysis && parsed.text.length > 180) {
      try {
        const saved = await writeDiagnosisMarkdownReport({
          prompt: params.userText,
          analysisText: parsed.text,
          modelName: `OpenCode / ${cfg.ai.model}`,
          workspaceDir: cfg.agent.activeWorkspaceDir,
          draftsDir: cfg.agent.draftsDir,
          kindLabel: '报错解析'
        });
        reportPath = saved.reportPath;
        reportFileName = saved.reportFileName;
        const brief = parsed.text.replace(/\s+/g, ' ').slice(0, 150);
        finalText = `${brief}…\n\n📄 完整详细排查步骤已自动生成为工作区文档「${saved.reportFileName}」，点击下方按钮即可直接用 VS Code 打开查看！`;
      } catch {
        // Keep full reply if report write fails
      }
    }

    this.opts.onAgentStatus?.({ phase: 'done', label: '已完成' });

    return {
      text: finalText,
      mood: parsed.mood,
      action: parsed.action,
      raw: rawText,
      toolCalls: turnResult.traces,
      toolModeUsed: 'native',
      latencyMs: Date.now() - startedAt,
      reportPath,
      reportFileName,
      skillUsed: turnResult.skillUsed || explicitSkillName
    };
  }

  async compactConversation(conversationId: string): Promise<string> {
    if (!this.client || !this.status.running) {
      throw new Error('OpenCode 内核未启动');
    }
    const sessionID = this.sessionMap.get(conversationId);
    if (!sessionID) {
      return '当前会话尚未在 OpenCode 中产生多轮历史，无需压缩。';
    }
    await this.client.session.compact({ sessionID });
    return '已触发 OpenCode 底层上下文压缩（Compaction），长对话 Token 已优化。';
  }
}
