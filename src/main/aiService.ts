import {
  AppConfig,
  ChatMessage,
  ChatReply,
  LoadedMod,
  MoodTag,
  ProbeEndpointResult
} from '../shared/types';

const VALID_MOODS: Set<MoodTag> = new Set([
  'neutral',
  'happy',
  'shy',
  'proud',
  'sleepy',
  'surprised',
  'bored',
  'annoyed',
  'angry',
  'sad'
]);

const MOOD_ALIAS: Record<string, MoodTag> = {
  joy: 'happy',
  excited: 'happy',
  cheerful: 'happy',
  love: 'shy',
  embarrassed: 'shy',
  blush: 'shy',
  confused: 'shy',
  puzzled: 'shy',
  smug: 'proud',
  confident: 'proud',
  tired: 'sleepy',
  drowsy: 'sleepy',
  dull: 'bored',
  boredom: 'bored',
  upset: 'annoyed',
  irritated: 'annoyed',
  mad: 'angry',
  furious: 'angry',
  cry: 'sad',
  sorrow: 'sad',
  depressed: 'sad',
  shock: 'surprised',
  amazed: 'surprised',
  calm: 'neutral'
};

export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    const host = u.hostname.toLowerCase();
    return (
      host === '127.0.0.1' ||
      host === 'localhost' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    );
  } catch {
    return false;
  }
}

export function buildSystemPrompt(mod: LoadedMod, config: AppConfig): string {
  const sections = [mod.persona.systemPrompt.trim()];

  if (config.ai.weakModelGuardrails) {
    const preferredIds = new Set(mod.persona.aiActionIds ?? []);
    const prioritized =
      preferredIds.size > 0
        ? mod.behaviors.filter((b) => preferredIds.has(b.id))
        : [];
    const chosen = (prioritized.length > 0 ? prioritized : mod.behaviors).slice(0, 14);
    const behaviorList = chosen.map((b) => b.id).join(', ');

    sections.push(
      [
        '【桌面气泡对话格式约束（请严格遵守）】',
        '1. 用口语化的自然短句回复，控制在 1~3 句话（尽量不超过 80 个字），不要输出 Markdown 表格或长篇代码。',
        '2. 保持角色人设语气，不要跳出角色自称 AI 语言模型。',
        '3. 必须在回复末尾附带一个情绪标签，格式严格为 [mood:标签]，可选标签仅限：neutral, happy, shy, proud, sleepy, surprised, bored, annoyed, angry, sad。',
        behaviorList
          ? `4. 如需触发桌宠动作，可在末尾额外附带 [action:动作ID]，可选动作ID：${behaviorList}。`
          : ''
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  return sections.join('\n\n');
}

export function parseReply(rawContent: string): ChatReply {
  let mood: MoodTag = 'neutral';
  let action: string | undefined;

  let text = rawContent
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/<function\s*=[\s\S]*?<\/function>/gi, '')
    .replace(/\[(?:tool\s*:)?[a-zA-Z0-9_-]+\]\s*<parameter\s*=[\s\S]*$/gi, '')
    .replace(/<parameter\s*=[^>]*>[\s\S]*?<\/parameter>/gi, '')
    .replace(/<\/?(?:tool_call|function|parameter)[^>]*>/gi, '')
    .trim();

  const moodMatch = text.match(/\[mood\s*:\s*([a-zA-Z_-]+)\]/i);
  if (moodMatch) {
    const rawMood = moodMatch[1].toLowerCase() as MoodTag;
    if (VALID_MOODS.has(rawMood)) {
      mood = rawMood;
    } else if (MOOD_ALIAS[rawMood]) {
      mood = MOOD_ALIAS[rawMood];
    }
    text = text.replace(/\[mood\s*:\s*[a-zA-Z_-]+\]/gi, '');
  }

  const actionMatch = text.match(/\[action\s*:\s*([^\]]+)\]/i);
  if (actionMatch) {
    action = actionMatch[1].trim();
    text = text.replace(/\[action\s*:\s*[^\]]+\]/gi, '');
  }

  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!text) {
    text = '唔……刚才走神了一下，再说一遍嘛？';
  }

  return { text, mood, action, raw: rawContent };
}

export async function probeAiEndpoint(
  baseUrl: string,
  apiKey?: string
): Promise<ProbeEndpointResult> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const startedAt = Date.now();

  if (!cleanBase) {
    return {
      ok: false,
      baseUrl: cleanBase,
      models: [],
      latencyMs: 0,
      error: 'Base URL 不能为空'
    };
  }

  const headers: Record<string, string> = {};
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  try {
    const res = await fetch(`${cleanBase}/models`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(4500)
    });

    if (!res.ok) {
      return {
        ok: false,
        baseUrl: cleanBase,
        models: [],
        latencyMs: Date.now() - startedAt,
        error: `HTTP ${res.status} ${res.statusText}`
      };
    }

    const json = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };

    const models: string[] = [];
    if (Array.isArray(json.data)) {
      for (const item of json.data) {
        if (item?.id) models.push(item.id);
      }
    } else if (Array.isArray(json.models)) {
      for (const item of json.models) {
        if (item?.id) models.push(item.id);
        else if (item?.name) models.push(item.name);
      }
    } else {
      return {
        ok: false,
        baseUrl: cleanBase,
        models: [],
        latencyMs: Date.now() - startedAt,
        error: '该端口返回的不是标准 OpenAI /models 响应'
      };
    }

    return {
      ok: true,
      baseUrl: cleanBase,
      models,
      latencyMs: Date.now() - startedAt
    };
  } catch (err) {
    return {
      ok: false,
      baseUrl: cleanBase,
      models: [],
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

export async function chatWithPet(
  config: AppConfig,
  mod: LoadedMod,
  history: ChatMessage[],
  userText: string
): Promise<ChatReply> {
  const isLocal = isLocalEndpoint(config.ai.baseUrl);
  const key = config.ai.apiKey.trim();

  if (!isLocal && !key) {
    throw new Error('请先在设置中填写云端 AI 接口的 API Key（本地模型可留空）。');
  }

  const base = config.ai.baseUrl.replace(/\/+$/, '');
  const endpoint = `${base}/chat/completions`;

  const recent = history
    .slice(-(config.ai.historyTurns * 2))
    .map((m) => ({ role: m.role, content: m.content }));

  const messages = [
    { role: 'system', content: buildSystemPrompt(mod, config) },
    ...recent,
    { role: 'user', content: userText }
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: config.ai.model.trim() || 'deepseek-v4.1-flash-1017',
      messages,
      temperature: config.ai.temperature,
      max_tokens: config.ai.maxTokens
    }),
    signal: AbortSignal.timeout(isLocal ? 60000 : 25000)
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(
      `AI 接口请求失败 (${response.status}): ${errBody.slice(0, 180) || response.statusText}`
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  const content = data.choices?.[0]?.message?.content ?? '';
  return parseReply(content);
}

export async function transcribeAudio(
  config: AppConfig,
  audioBuffer: ArrayBuffer,
  mimeType = 'audio/wav'
): Promise<string> {
  if (!config.asr.enabled) {
    throw new Error('语音识别未启用。');
  }

  const isLocal = isLocalEndpoint(config.asr.baseUrl);
  const key = config.asr.apiKey.trim() || config.ai.apiKey.trim();
  if (!isLocal && !key) {
    throw new Error('请先在设置中填写语音识别 (ASR) 的 API Key。');
  }

  const base = config.asr.baseUrl.replace(/\/+$/, '');
  const endpoint = `${base}/audio/transcriptions`;
  const ext = mimeType.includes('webm') ? 'webm' : 'wav';

  const form = new FormData();
  form.append('file', new Blob([audioBuffer], { type: mimeType }), `voice.${ext}`);
  form.append('model', config.asr.model.trim() || 'whisper-1');
  if (config.asr.language.trim()) {
    form.append('language', config.asr.language.trim());
  }

  const headers: Record<string, string> = {};
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(25000)
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(
      `语音识别请求失败 (${response.status}): ${errBody.slice(0, 180) || response.statusText}`
    );
  }

  const data = (await response.json()) as { text?: string };
  return (data.text ?? '').trim();
}
