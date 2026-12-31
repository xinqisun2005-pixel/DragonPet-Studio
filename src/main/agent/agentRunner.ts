import {
  AgentStatusEvent,
  AgentToolTraceEntry,
  AIModelProfile,
  AppConfig,
  ChatMessage,
  ChatReply,
  LoadedMod
} from '../../shared/types';
import { buildSystemPrompt, isLocalEndpoint, parseReply } from '../aiService';
import { matchWhitelistEntry } from './desktopActionManager';
import {
  loadAttachedContextForPrompt,
  writeDiagnosisMarkdownReport
} from './fileWorkspaceManager';
import {
  AgentToolRegistry,
  OpenAIToolSchema,
  RegisteredTool,
  ToolExecutionContext
} from './toolRegistry';

interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content:
    | string
    | null
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
  name?: string;
}

export function resolveVisionEndpoint(config: AppConfig): {
  baseUrl: string;
  apiKey: string;
  model: string;
  borrowedProfileName?: string;
} {
  // If current active model is already a cloud model with API key, use it directly
  if (!isLocalEndpoint(config.ai.baseUrl) && config.ai.apiKey.trim()) {
    return {
      baseUrl: config.ai.baseUrl,
      apiKey: config.ai.apiKey.trim(),
      model: config.ai.model.trim() || 'deepseek-flash'
    };
  }

  // Otherwise temporarily borrow a saved cloud vision-capable profile (preferring deepseek-flash / v4-pro)
  const cloudProfiles: AIModelProfile[] = (config.aiProfiles ?? []).filter(
    (p) => !isLocalEndpoint(p.baseUrl) && Boolean(p.apiKey?.trim())
  );
  const preferred =
    cloudProfiles.find((p) => /flash|v4|vl|vision|4o|gemini|claude/i.test(`${p.name} ${p.model}`)) ??
    cloudProfiles[0];

  if (preferred) {
    return {
      baseUrl: preferred.baseUrl,
      apiKey: preferred.apiKey.trim(),
      model: preferred.model.trim(),
      borrowedProfileName: preferred.name
    };
  }

  throw new Error(
    '当前选中的是本地纯文本模型，且预设库中尚未保存支持看图的云端模型（如 deepseek-flash）。请先在设置页保存一个云端视觉模型预设。'
  );
}

export async function analyzeImageWithVisionModel(params: {
  config: AppConfig;
  prompt: string;
  imageDataUrl: string;
  systemPrompt?: string;
  onStatus?: (event: AgentStatusEvent) => void;
}): Promise<{ text: string; modelUsed: string; borrowedProfileName?: string }> {
  const { config, prompt, imageDataUrl, systemPrompt, onStatus } = params;
  const target = resolveVisionEndpoint(config);

  onStatus?.({
    phase: 'thinking',
    label: target.borrowedProfileName
      ? `👁️ 已临时借用视觉模型 ${target.borrowedProfileName} 分析画面...`
      : `👁️ 正在使用 ${target.model} 分析屏幕画面...`
  });

  const endpoint = `${target.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const messages: OpenAIMessage[] = [];
  if (systemPrompt) {
    messages.push({ role: 'system', content: systemPrompt });
  }
  messages.push({
    role: 'user',
    content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: imageDataUrl } }
    ]
  });

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${target.apiKey}`
    },
    body: JSON.stringify({
      model: target.model,
      messages,
      temperature: 0.4,
      max_tokens: Math.max(config.ai.maxTokens || 320, 520)
    }),
    signal: AbortSignal.timeout(35000)
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`视觉分析请求失败 (${res.status}): ${errBody.slice(0, 180)}`);
  }

  const data = (await res.json()) as ChatCompletionResponse;
  const content = data.choices?.[0]?.message?.content ?? '';
  return {
    text: content,
    modelUsed: target.model,
    borrowedProfileName: target.borrowedProfileName
  };
}

export async function runVisionChat(params: {
  config: AppConfig;
  mod: LoadedMod;
  history: ChatMessage[];
  userText: string;
  imageDataUrl: string;
  onStatus?: (event: AgentStatusEvent) => void;
}): Promise<ChatReply> {
  const { config, mod, userText, imageDataUrl, onStatus } = params;
  const startedAt = Date.now();
  const promptText =
    userText.trim() || '请帮我识别图中的报错或关键问题，直接说明原因并给出清晰的修复建议。';

  const sysPrompt = [
    buildSystemPrompt(mod, config),
    '【屏幕视觉识错说明】你正在查看用户刚刚截取的屏幕画面。请精准指出画面中的报错信息、根本原因与可执行的修复步骤；如果问题很简单请用 2~3 句简短回答，如果报错复杂可以给出清晰分点步骤（系统会自动把长解析存为 Markdown 报告方便用户打开阅读），末尾附带 [mood:...] 标签。'
  ].join('\n\n');

  const res = await analyzeImageWithVisionModel({
    config,
    prompt: promptText,
    imageDataUrl,
    systemPrompt: sysPrompt,
    onStatus
  });

  const reply = parseReply(res.text);
  let reportPath: string | undefined;
  let reportFileName: string | undefined;

  // Short/simple error explanations stay purely in the chat bubble;
  // Detailed/long analyses (> 160 chars) are automatically saved as a structured .md report in the active workspace!
  if (reply.text.length > 160) {
    try {
      const saved = await writeDiagnosisMarkdownReport({
        prompt: promptText,
        analysisText: reply.text,
        modelName: res.modelUsed,
        workspaceDir: config.agent.activeWorkspaceDir,
        draftsDir: config.agent.draftsDir,
        kindLabel: '屏幕报错解析'
      });
      reportPath = saved.reportPath;
      reportFileName = saved.reportFileName;
    } catch {
      // Non-fatal: still display the reply in the scrollable bubble
    }
  }

  onStatus?.({ phase: 'done', label: '完成' });
  const trace: AgentToolTraceEntry = {
    id: `tr-vis-${Date.now().toString(36)}`,
    timestamp: Date.now(),
    toolName: 'capture_screen',
    mode: 'native',
    args: { prompt: promptText.slice(0, 60), model: res.modelUsed },
    ok: true,
    resultSummary: reportFileName
      ? `${res.borrowedProfileName ? `借用 ${res.borrowedProfileName}` : res.modelUsed} 识图 · 已生成 ${reportFileName}`
      : res.borrowedProfileName
        ? `临时借用 ${res.borrowedProfileName} 完成识图`
        : `使用 ${res.modelUsed} 完成识图`,
    durationMs: Date.now() - startedAt
  };

  return {
    ...reply,
    reportPath,
    reportFileName,
    toolCalls: [trace],
    toolModeUsed: 'native',
    latencyMs: Date.now() - startedAt
  };
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: OpenAIToolCall[];
    };
    finish_reason?: string;
  }>;
}

export interface ParsedFallbackToolCall {
  name: string;
  args: Record<string, unknown>;
}

function coerceXmlParamValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function parseXmlParameters(segment: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const paramRegex = /<parameter\s*=\s*["']?([a-zA-Z0-9_-]+)["']?\s*>([\s\S]*?)<\/parameter>/gi;
  let match: RegExpExecArray | null;
  while ((match = paramRegex.exec(segment)) !== null) {
    args[match[1].trim()] = coerceXmlParamValue(match[2]);
  }
  return args;
}

/**
 * Extracts text-mode tool calls emitted by cloud/local models when structured `tool_calls` is absent.
 * Supports:
 * 1. Prompt-Fallback format: `[tool:tool_name]{...}`
 * 2. Hermes / Qwen2.5 JSON XML: `<tool_call>{"name":"...","arguments":{...}}</tool_call>`
 * 3. Qwen3 XML: `<tool_call><function=tool_name><parameter=k>v</parameter></function></tool_call>`
 * 4. Hybrid/malformed Qwen XML: `[tool_name] <parameter=k>v</parameter> </function> </tool_call>`
 * 5. Bare known-tool JSON: `[tool_name]{...}`
 */
export function parsePromptFallbackToolCall(
  raw: string,
  knownToolNames?: ReadonlySet<string>
): ParsedFallbackToolCall | null {
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .trim();

  // Format 1: [tool:name]{json}
  const headerMatch = cleaned.match(/\[tool\s*:\s*([a-zA-Z0-9_-]+)\]/i);
  if (headerMatch && headerMatch.index !== undefined) {
    const name = headerMatch[1].trim();
    const after = cleaned.slice(headerMatch.index + headerMatch[0].length).trim();
    if (after.startsWith('<parameter')) {
      return { name, args: parseXmlParameters(after) };
    }
    return { name, args: extractLeadingJsonObject(after) };
  }

  // Format 2: <tool_call>{"name":"...","arguments":{...}}</tool_call>
  const jsonTagMatch = cleaned.match(/<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/i);
  if (jsonTagMatch) {
    try {
      const obj = JSON.parse(jsonTagMatch[1]) as {
        name?: string;
        arguments?: Record<string, unknown> | string;
        parameters?: Record<string, unknown> | string;
      };
      if (obj && typeof obj.name === 'string' && obj.name.trim()) {
        const rawArgs = obj.arguments ?? obj.parameters ?? {};
        const args =
          typeof rawArgs === 'string'
            ? safeParseJsonObject(rawArgs)
            : rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
              ? rawArgs
              : {};
        return { name: obj.name.trim(), args };
      }
    } catch {
      // Fall through to XML parser
    }
  }

  // Format 3: <function=name> ... <parameter=k>v</parameter>
  const fnXmlMatch = cleaned.match(/<function\s*=\s*["']?([a-zA-Z0-9_-]+)["']?\s*>/i);
  if (fnXmlMatch && fnXmlMatch.index !== undefined) {
    const name = fnXmlMatch[1].trim();
    const after = cleaned.slice(fnXmlMatch.index + fnXmlMatch[0].length);
    return { name, args: parseXmlParameters(after) };
  }

  // Format 4: Hybrid `[tool_name] <parameter=k>v</parameter> ... </tool_call>`
  const hybridMatch = cleaned.match(/\[([a-zA-Z0-9_-]+)\]\s*(<parameter\s*=[\s\S]*)/i);
  if (hybridMatch) {
    const name = hybridMatch[1].trim();
    if (!knownToolNames || knownToolNames.has(name)) {
      return { name, args: parseXmlParameters(hybridMatch[2]) };
    }
  }

  // Format 5: Known tool `[tool_name]{json}` or `[tool_name]` followed by `</function>` / `</tool_call>`
  if (knownToolNames && knownToolNames.size > 0) {
    const bareMatch = cleaned.match(/\[([a-zA-Z0-9_-]+)\]([\s\S]*)/);
    if (bareMatch) {
      const name = bareMatch[1].trim();
      const tail = bareMatch[2].trim();
      if (
        knownToolNames.has(name) &&
        (tail.startsWith('{') ||
          /<\/function>/i.test(tail) ||
          /<\/tool_call>/i.test(tail))
      ) {
        const args = tail.startsWith('{')
          ? extractLeadingJsonObject(tail)
          : parseXmlParameters(tail);
        return { name, args };
      }
    }
  }

  return null;
}

function extractLeadingJsonObject(after: string): Record<string, unknown> {
  if (!after.startsWith('{')) {
    return {};
  }

  // Balanced-brace scan for JSON object
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let endIdx = -1;

  for (let i = 0; i < after.length; i++) {
    const ch = after[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }

    if (ch === '"') {
      inStr = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }

  const jsonSlice = endIdx >= 0 ? after.slice(0, endIdx + 1) : after;
  try {
    const parsed = JSON.parse(jsonSlice);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback to empty object if model emitted malformed JSON
  }
  return {};
}

function safeParseJsonObject(rawArgs: string): Record<string, unknown> {
  if (!rawArgs || !rawArgs.trim()) return {};
  try {
    const parsed = JSON.parse(rawArgs);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Attempt extracting first {...} block
    const match = rawArgs.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return {};
      }
    }
  }
  return {};
}

function buildFallbackToolGuide(tools: RegisteredTool[], config: AppConfig): string {
  const lines = tools.map((t) => {
    const props = t.schema.function.parameters.properties;
    const keys = Object.keys(props);
    const paramSpec = keys.length > 0 ? `{${keys.map((k) => `"${k}":...`).join(', ')}}` : '{}';
    return `- ${t.name}(${paramSpec}): ${t.schema.function.description}`;
  });
  const wlNames = (config.agent.appWhitelist ?? [])
    .filter((w) => w.enabled)
    .map((w) => w.name)
    .slice(0, 15)
    .join('、');

  return [
    '【桌面工具调用协议（Prompt-Fallback 模式）】',
    '你可以调用以下本地/实时工具来帮助用户：',
    ...lines,
    wlNames ? `当前已授权白名单应用/网址：${wlNames}。` : '',
    '规则：',
    '1. 仅当用户确实需要定时提醒、查看电脑状态、读取剪贴板、查询时间/天气、保存/检索长期记忆、打开白名单应用或查找本地文件时才调用工具；普通闲聊请直接自然回复，不要调用工具。',
    '2. 需要调用工具时，请**只输出一行**工具指令，格式严格为：[tool:工具名]{"参数名":参数值}，不要附加多余解释。',
    '3. 收到工具执行结果后，请结合结果用简短口语化的角色语气回复用户，并在末尾附上 [mood:...] 标签。'
  ]
    .filter(Boolean)
    .join('\n');
}

function buildNativeToolHint(tools: RegisteredTool[], config: AppConfig): string {
  const names = tools.map((t) => t.name).join(', ');
  const wlNames = (config.agent.appWhitelist ?? [])
    .filter((w) => w.enabled)
    .map((w) => w.name)
    .slice(0, 15)
    .join('、');
  const wsHint = config.agent.activeWorkspaceDir
    ? `当前激活的工作区目录：${config.agent.activeWorkspaceDir}（可只读检索和阅读其中的代码/文档，修改或新建草稿仍写入专属草稿箱）。`
    : '';
  return [
    '【桌面智能体工具调用铁律】',
    `当前可用桌面工具：${names}。`,
    wlNames ? `当前已授权白名单应用/网址：${wlNames}。` : '',
    wsHint,
    '1. 严禁口头假装执行！只要用户明确要求打开应用/网站、截屏看报错、读写代码草稿、用 VS Code 打开文件、在隔离浏览器中打开/操作/调试前端网页、设提醒/番茄钟、查电脑状态、读剪贴板、查天气/时间或记住事项，必须先调用对应工具，绝不能不调工具就回复“已打开/已修改”。',
    '2. 极保守文件原则：修改已有代码/MD 或新建文件时，必须使用 write_draft_file 写入专属草稿目录并自动用 VS Code 打开，严禁宣称已覆盖原文件。',
    '3. 普通日常闲聊请直接用角色语气自然回复，不要乱调工具；工具返回 error 失败时必须如实说明原因。'
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Anti-hallucination safety net for lightweight local models (e.g. 4B quantized models):
 * If the user explicitly asks to open a whitelisted app/URL, but the model replies verbally
 * without invoking any tool, detect the explicit open intent and execute `open_app_or_url`.
 */
function detectMissedOpenIntent(
  userText: string,
  config: AppConfig,
  enabledToolNames: ReadonlySet<string>
): ParsedFallbackToolCall | null {
  if (!enabledToolNames.has('open_app_or_url')) return null;
  const text = userText.trim();
  if (!text || /番茄钟|提醒|闹钟|计时|监控|监测|穿透|语音|声音/.test(text)) {
    return null;
  }

  const openVerbMatch = text.match(
    /(?:打开|启动|运行|帮我开|给我开|开一下|打开一下|启动一下)\s*([a-zA-Z0-9\u4e00-\u9fff ._-]{1,30})/i
  );
  if (!openVerbMatch) return null;

  const candidate = openVerbMatch[1]
    .replace(/(?:吧|呀|哦|啊|一下|软件|程序|应用|网页|网站|客户端)+$/g, '')
    .trim();
  if (!candidate) return null;

  const matched = matchWhitelistEntry(candidate, config.agent.appWhitelist ?? []);
  if (!matched) return null;

  return { name: 'open_app_or_url', args: { target: matched.name } };
}

function isUnsupportedToolsError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422 && status !== 501) return false;
  const lower = bodyText.toLowerCase();
  return (
    lower.includes('tool') ||
    lower.includes('function') ||
    lower.includes('unsupported') ||
    lower.includes('not support') ||
    lower.includes('jinja')
  );
}

export async function runAgentChat(params: {
  config: AppConfig;
  mod: LoadedMod;
  history: ChatMessage[];
  userText: string;
  attachedFilePaths?: string[];
  registry: AgentToolRegistry;
  toolCtx: ToolExecutionContext;
  onStatus?: (event: AgentStatusEvent) => void;
}): Promise<ChatReply> {
  const { config, mod, history, attachedFilePaths, registry, toolCtx, onStatus } = params;
  let userText = params.userText;

  // Inject user-attached files (or route attached screenshot image straight into vision diagnosis)
  if (attachedFilePaths && attachedFilePaths.length > 0) {
    const loaded = await loadAttachedContextForPrompt(attachedFilePaths);
    if (loaded.firstImageDataUrl && loaded.textBlocks.length === 0) {
      return runVisionChat({
        config,
        mod,
        history,
        userText,
        imageDataUrl: loaded.firstImageDataUrl,
        onStatus
      });
    }
    if (loaded.textBlocks.length > 0) {
      userText = `${userText}\n\n${loaded.textBlocks.join('\n\n')}`;
    }
  }

  const startedAt = Date.now();
  let activatedSkillName: string | undefined;
  let extraDirectivePrompt = '';

  // Support standard Agent slash commands: `/plan ...` and `/<skill-name> ...` (anywhere or leading)
  const leadingSlash = userText.trim().match(/^\/([a-zA-Z0-9_\u4e00-\u9fff-]+)(?:\s+([\s\S]*))?$/);
  const inlineSlash =
    !leadingSlash ? userText.match(/(?:^|\s)\/([a-zA-Z0-9_-]{2,40})(?:\s|$)/) : null;
  const slashToken = leadingSlash?.[1] || inlineSlash?.[1];

  if (slashToken) {
    const lowerTok = slashToken.toLowerCase();
    if (lowerTok === 'plan') {
      activatedSkillName = 'plan';
      const rest = leadingSlash?.[2]?.trim() || userText.replace(/^\/plan\s*/i, '').trim();
      userText = rest || '请先帮我梳理当前任务的分步执行方案。';
      extraDirectivePrompt = [
        '【规划模式（/plan）已激活】',
        '请先不要直接修改文件或执行高风险工具，先输出清晰的分步实施计划：1) 目标拆解；2) 涉及文件或工具；3) 潜在风险与边界；4) 待用户确认的关键点。'
      ].join('\n');
    } else if (config.agent?.tools?.skills !== false && toolCtx.skillManager) {
      const skillRes = await toolCtx.skillManager.loadSkillInstructions(slashToken);
      if (skillRes.ok && skillRes.skill && skillRes.instructions) {
        activatedSkillName = skillRes.skill.name;
        onStatus?.({
          phase: 'tool_start',
          toolName: 'read_skill',
          label: `🧩 已激活技能 /${skillRes.skill.name}...`
        });
        if (leadingSlash) {
          userText =
            leadingSlash[2]?.trim() ||
            `请按照技能「${skillRes.skill.name}」的规范开始执行或引导我。`;
        }
        extraDirectivePrompt = [
          `【已主动激活外部技能：/${skillRes.skill.name}】`,
          `技能文件路径：${skillRes.skill.filePath}`,
          '请严格遵循以下 SKILL.md 规范来完成用户本次请求（若技能要求多轮追问或结构化输出，请完整遵守）：',
          skillRes.instructions
        ].join('\n\n');
      }
    }
  }

  const isLocal = isLocalEndpoint(config.ai.baseUrl);
  const key = config.ai.apiKey.trim();
  if (!isLocal && !key) {
    throw new Error('请先在设置中填写云端 AI 接口的 API Key（本地模型可留空）。');
  }

  const endpoint = `${config.ai.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;

  const enabledTools = registry.getEnabledTools(config);
  const maxSteps = Math.max(1, Math.min(5, config.agent?.maxToolSteps ?? 3));
  const recentHistory: OpenAIMessage[] = history
    .slice(-(config.ai.historyTurns * 2))
    .map((m) => ({ role: m.role, content: m.content }));

  const callLlm = async (
    messages: OpenAIMessage[],
    tools?: OpenAIToolSchema[]
  ): Promise<{ ok: true; data: ChatCompletionResponse } | { ok: false; status: number; errBody: string }> => {
    const body: Record<string, unknown> = {
      model: config.ai.model.trim() || 'deepseek-v4.1-flash-1017',
      messages,
      temperature: config.ai.temperature,
      max_tokens: Math.max(config.ai.maxTokens || 260, tools?.length ? 320 : 180)
    };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(isLocal ? 65000 : 28000)
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return { ok: false, status: res.status, errBody };
    }

    const data = (await res.json()) as ChatCompletionResponse;
    return { ok: true, data };
  };

  // No tools enabled -> direct standard chat
  if (!config.agent?.enabled || enabledTools.length === 0) {
    onStatus?.({ phase: 'thinking', label: `${mod.persona.displayName}正在思考...` });
    const messages: OpenAIMessage[] = [
      { role: 'system', content: buildSystemPrompt(mod, config) },
      ...recentHistory,
      { role: 'user', content: userText }
    ];
    const resp = await callLlm(messages);
    if (!resp.ok) {
      throw new Error(`AI 接口请求失败 (${resp.status}): ${resp.errBody.slice(0, 180)}`);
    }
    const content = resp.data.choices?.[0]?.message?.content ?? '';
    const reply = parseReply(content);
    onStatus?.({ phase: 'done', label: '完成' });
    return {
      ...reply,
      toolCalls: [],
      toolModeUsed: 'none',
      latencyMs: Date.now() - startedAt
    };
  }

  const requestedMode = config.agent.toolCallingMode ?? 'auto';
  const executedTraces: AgentToolTraceEntry[] = [];
  const enabledToolNames = new Set<string>(enabledTools.map((t) => t.name));
  const memoryContext = config.agent.tools.memory
    ? toolCtx.memoryManager.buildCoreMemoryPrompt(8)
    : '';
  const skillsIndexContext =
    config.agent.tools.skills !== false && toolCtx.skillManager && !activatedSkillName
      ? toolCtx.skillManager.buildSkillsIndexPrompt()
      : '';

  // Mode 1: Prompt-Fallback execution loop
  const runFallbackLoop = async (): Promise<ChatReply> => {
    const systemContent = [
      buildSystemPrompt(mod, config),
      memoryContext,
      skillsIndexContext,
      extraDirectivePrompt,
      buildFallbackToolGuide(enabledTools, config)
    ]
      .filter(Boolean)
      .join('\n\n');

    const messages: OpenAIMessage[] = [
      { role: 'system', content: systemContent },
      ...recentHistory,
      { role: 'user', content: userText }
    ];

    for (let step = 0; step <= maxSteps; step++) {
      onStatus?.({
        phase: 'thinking',
        label:
          step === 0
            ? `${mod.persona.displayName}正在思考...`
            : `${mod.persona.displayName}正在整理工具结果...`
      });

      const resp = await callLlm(messages);
      if (!resp.ok) {
        throw new Error(`AI 接口请求失败 (${resp.status}): ${resp.errBody.slice(0, 180)}`);
      }

      const content = resp.data.choices?.[0]?.message?.content ?? '';
      const parsedTool =
        step < maxSteps
          ? parsePromptFallbackToolCall(content, enabledToolNames) ??
            (step === 0 && executedTraces.length === 0
              ? detectMissedOpenIntent(userText, config, enabledToolNames)
              : null)
          : null;

      if (!parsedTool) {
        const reply = parseReply(content);
        onStatus?.({ phase: 'done', label: '完成' });
        return {
          ...reply,
          skillUsed: activatedSkillName,
          toolCalls: executedTraces,
          toolModeUsed: executedTraces.length > 0 ? 'prompt-fallback' : 'none',
          latencyMs: Date.now() - startedAt
        };
      }

      const toolMeta = registry.getToolByName(parsedTool.name);
      onStatus?.({
        phase: 'tool_start',
        toolName: toolMeta?.name,
        label: `🛠️ ${toolMeta?.statusLabel ?? `正在执行工具 ${parsedTool.name}...`}`
      });

      const { trace, payload } = await registry.executeTool(
        parsedTool.name,
        parsedTool.args,
        'prompt-fallback',
        toolCtx
      );
      executedTraces.push(trace);

      onStatus?.({
        phase: 'tool_done',
        toolName: toolMeta?.name,
        label: `✅ ${trace.resultSummary}`
      });

      messages.push({ role: 'assistant', content });
      messages.push({
        role: 'user',
        content: `[工具执行结果 ${parsedTool.name}]: ${JSON.stringify(payload)}\n请基于以上工具结果，用角色语气给用户一个简短自然的回答，并附带 [mood:...] 标签。`
      });
    }

    onStatus?.({ phase: 'done', label: '完成' });
    return {
      text: '我已经帮你查好啦，不过刚刚整理思路时稍微走神了一下~',
      mood: 'shy',
      toolCalls: executedTraces,
      toolModeUsed: 'prompt-fallback',
      latencyMs: Date.now() - startedAt
    };
  };

  if (requestedMode === 'prompt-fallback') {
    return runFallbackLoop();
  }

  // Mode 2: Native OpenAI Function Calling loop (with automatic fallback in 'auto' mode)
  const nativeTools = registry.getOpenAITools(config);
  const systemContent = [
    buildSystemPrompt(mod, config),
    memoryContext,
    skillsIndexContext,
    extraDirectivePrompt,
    buildNativeToolHint(enabledTools, config)
  ]
    .filter(Boolean)
    .join('\n\n');

  const messages: OpenAIMessage[] = [
    { role: 'system', content: systemContent },
    ...recentHistory,
    { role: 'user', content: userText }
  ];

  for (let step = 0; step <= maxSteps; step++) {
    onStatus?.({
      phase: 'thinking',
      label:
        step === 0
          ? `${mod.persona.displayName}正在思考...`
          : `${mod.persona.displayName}正在整理工具结果...`
    });

    const resp = await callLlm(messages, step < maxSteps ? nativeTools : undefined);
    if (!resp.ok) {
      if (
        requestedMode === 'auto' &&
        step === 0 &&
        isUnsupportedToolsError(resp.status, resp.errBody)
      ) {
        return runFallbackLoop();
      }
      throw new Error(`AI 接口请求失败 (${resp.status}): ${resp.errBody.slice(0, 180)}`);
    }

    const msg = resp.data.choices?.[0]?.message;
    const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
    const content = msg?.content ?? '';

    if (toolCalls.length > 0 && step < maxSteps) {
      messages.push({
        role: 'assistant',
        content: content || null,
        tool_calls: toolCalls
      });

      for (const tc of toolCalls) {
        const fnName = tc.function?.name || '';
        const args = safeParseJsonObject(tc.function?.arguments || '{}');
        const toolMeta = registry.getToolByName(fnName);

        onStatus?.({
          phase: 'tool_start',
          toolName: toolMeta?.name,
          label: `🛠️ ${toolMeta?.statusLabel ?? `正在调用 ${fnName}...`}`
        });

        const { trace, payload } = await registry.executeTool(
          fnName,
          args,
          'native',
          toolCtx
        );
        executedTraces.push(trace);

        onStatus?.({
          phase: 'tool_done',
          toolName: toolMeta?.name,
          label: `✅ ${trace.resultSummary}`
        });

        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${step}_${fnName}`,
          name: fnName,
          content: JSON.stringify(payload)
        });
      }
      continue;
    }

    // If a local/open-source model (e.g. Qwen3/KoboldCpp/Ollama) emitted text-mode XML or [tool:...] instead of structured tool_calls, intercept and execute it!
    if (step < maxSteps) {
      const fallbackCall =
        parsePromptFallbackToolCall(content, enabledToolNames) ??
        (step === 0 && executedTraces.length === 0
          ? detectMissedOpenIntent(userText, config, enabledToolNames)
          : null);
      if (fallbackCall) {
        const toolMeta = registry.getToolByName(fallbackCall.name);
        onStatus?.({
          phase: 'tool_start',
          toolName: toolMeta?.name,
          label: `🛠️ ${toolMeta?.statusLabel ?? `正在调用 ${fallbackCall.name}...`}`
        });
        const { trace, payload } = await registry.executeTool(
          fallbackCall.name,
          fallbackCall.args,
          'prompt-fallback',
          toolCtx
        );
        executedTraces.push(trace);
        onStatus?.({
          phase: 'tool_done',
          toolName: toolMeta?.name,
          label: `${trace.ok ? '✅' : '⚠️'} ${trace.resultSummary}`
        });
        messages.push({ role: 'assistant', content });
        messages.push({
          role: 'user',
          content: `[工具执行结果 ${fallbackCall.name}]: ${JSON.stringify(payload)}\n工具已执行完毕，请结合以上真实结果用简短自然的语气回复用户（若失败必须如实说明），不要再输出任何工具标签或 XML 标签，仅在末尾附带 [mood:...] 标签。`
        });
        continue;
      }
    }

    const reply = parseReply(content);
    let reportPath: string | undefined;
    let reportFileName: string | undefined;
    const looksLikeErrorDiagnosis =
      reply.text.length > 260 &&
      (executedTraces.some(
        (t) =>
          t.toolName === 'capture_screen' ||
          t.toolName === 'read_clipboard' ||
          t.toolName === 'browser_inspect_page' ||
          t.toolName === 'browser_screenshot'
      ) ||
        /报错|错误|异常|error|exception|stack|修复|排查/i.test(userText));
    if (looksLikeErrorDiagnosis) {
      try {
        const saved = await writeDiagnosisMarkdownReport({
          prompt: params.userText,
          analysisText: reply.text,
          modelName: config.ai.model || 'ai-agent',
          workspaceDir: config.agent.activeWorkspaceDir,
          draftsDir: config.agent.draftsDir,
          kindLabel: '问题解析'
        });
        reportPath = saved.reportPath;
        reportFileName = saved.reportFileName;
      } catch {
        // Non-fatal
      }
    }
    onStatus?.({ phase: 'done', label: '完成' });
    return {
      ...reply,
      reportPath,
      reportFileName,
      skillUsed: activatedSkillName,
      toolCalls: executedTraces,
      toolModeUsed:
        executedTraces.length > 0
          ? executedTraces[0].mode
          : 'none',
      latencyMs: Date.now() - startedAt
    };
  }

  onStatus?.({ phase: 'done', label: '完成' });
  return {
    text: '任务执行完毕啦，不过整理回复时稍微超出步数上限了~',
    mood: 'shy',
    skillUsed: activatedSkillName,
    toolCalls: executedTraces,
    toolModeUsed: executedTraces[0]?.mode ?? 'native',
    latencyMs: Date.now() - startedAt
  };
}

export async function compactConversationHistory(
  config: AppConfig,
  history: ChatMessage[]
): Promise<string> {
  if (history.length === 0) return '当前对话为空，无需压缩。';
  const isLocal = isLocalEndpoint(config.ai.baseUrl);
  const key = config.ai.apiKey.trim();
  if (!isLocal && !key) {
    throw new Error('请先配置 AI API Key 才能执行上下文压缩。');
  }

  const transcript = history
    .slice(-24)
    .map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${m.content.slice(0, 300)}`)
    .join('\n');

  const endpoint = `${config.ai.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: config.ai.model.trim() || 'deepseek-flash',
      messages: [
        {
          role: 'system',
          content:
            '请将以下对话历史压缩为一段不超过 220 字的精炼中文上下文摘要，保留关键目标、已做决定、文件路径和未完成事项，使用清晰要点。'
        },
        { role: 'user', content: transcript }
      ],
      temperature: 0.2,
      max_tokens: 320
    }),
    signal: AbortSignal.timeout(25000)
  });

  if (!res.ok) {
    throw new Error(`压缩上下文失败 (HTTP ${res.status})`);
  }
  const json = (await res.json()) as ChatCompletionResponse;
  return parseReply(json.choices?.[0]?.message?.content ?? '').text;
}
