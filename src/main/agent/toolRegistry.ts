import {
  AgentToolName,
  AgentToolPermissions,
  AgentToolTraceEntry,
  AppConfig,
  MemoryCategory,
  ScreenCaptureResult
} from '../../shared/types';
import {
  BrowserAutomationManager,
  BrowserConfirmFn
} from './browserAutomationManager';
import {
  DesktopLaunchDrivers,
  openWhitelistedTarget,
  searchLocalFiles
} from './desktopActionManager';
import {
  openPathInVsCode,
  readAuthorizedFile,
  writeIsolatedDraftFile
} from './fileWorkspaceManager';
import { MemoryManager } from './memoryManager';
import { ReminderManager } from './reminderManager';
import { SkillManager } from './skillManager';
import { SystemMonitor } from './systemMonitor';

export interface OpenAIToolSchema {
  type: 'function';
  function: {
    name: AgentToolName;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, Record<string, unknown>>;
      required?: string[];
    };
  };
}

export interface ToolExecutionContext {
  config: AppConfig;
  reminderManager: ReminderManager;
  systemMonitor: SystemMonitor;
  memoryManager: MemoryManager;
  skillManager?: SkillManager;
  desktopLaunchDrivers: DesktopLaunchDrivers;
  readClipboardText: () => string | Promise<string>;
  browserManager?: BrowserAutomationManager;
  confirmBrowserAction?: BrowserConfirmFn;
  captureScreenForTool?: () => Promise<ScreenCaptureResult>;
  analyzeImage?: (prompt: string, imageDataUrl: string) => Promise<string>;
}

export interface RegisteredTool {
  name: AgentToolName;
  group: keyof AgentToolPermissions;
  statusLabel: string;
  schema: OpenAIToolSchema;
  execute: (
    args: Record<string, unknown>,
    ctx: ToolExecutionContext
  ) => Promise<{ ok: boolean; data: unknown; summary: string }>;
}

const FALLBACK_CITY_COORDS: Record<string, { name: string; lat: number; lon: number }> = {
  北京: { name: '北京', lat: 39.9042, lon: 116.4074 },
  上海: { name: '上海', lat: 31.2304, lon: 121.4737 },
  广州: { name: '广州', lat: 23.1291, lon: 113.2644 },
  深圳: { name: '深圳', lat: 22.5431, lon: 114.0579 },
  杭州: { name: '杭州', lat: 30.2741, lon: 120.1551 },
  成都: { name: '成都', lat: 30.5728, lon: 104.0668 },
  武汉: { name: '武汉', lat: 30.5928, lon: 114.3055 },
  南京: { name: '南京', lat: 32.0603, lon: 118.7969 },
  西安: { name: '西安', lat: 34.3416, lon: 108.9398 },
  重庆: { name: '重庆', lat: 29.563, lon: 106.5516 },
  天津: { name: '天津', lat: 39.0842, lon: 117.2009 },
  苏州: { name: '苏州', lat: 31.2989, lon: 120.5853 },
  长沙: { name: '长沙', lat: 28.2282, lon: 112.9388 },
  郑州: { name: '郑州', lat: 34.7466, lon: 113.6253 },
  青岛: { name: '青岛', lat: 36.0671, lon: 120.3826 },
  哈尔滨: { name: '哈尔滨', lat: 45.8038, lon: 126.535 },
  beijing: { name: '北京', lat: 39.9042, lon: 116.4074 },
  shanghai: { name: '上海', lat: 31.2304, lon: 121.4737 },
  guangzhou: { name: '广州', lat: 23.1291, lon: 113.2644 },
  shenzhen: { name: '深圳', lat: 22.5431, lon: 114.0579 }
};

function describeWmoWeather(code: number): string {
  if (code === 0) return '晴朗';
  if (code === 1 || code === 2) return '多云';
  if (code === 3) return '阴天';
  if (code === 45 || code === 48) return '有雾';
  if (code >= 51 && code <= 57) return '毛毛雨';
  if (code >= 61 && code <= 67) return '降雨';
  if (code >= 71 && code <= 77) return '降雪';
  if (code >= 80 && code <= 82) return '阵雨';
  if (code >= 85 && code <= 86) return '阵雪';
  if (code >= 95) return '雷阵雨';
  return '天气多变';
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDurationText(delaySec: number): string {
  if (delaySec < 60) return `${delaySec} 秒`;
  const mins = Math.round((delaySec / 60) * 10) / 10;
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(delaySec / 3600);
  const remMins = Math.round((delaySec % 3600) / 60);
  return remMins > 0 ? `${hours} 小时 ${remMins} 分钟` : `${hours} 小时`;
}

async function resolveCityCoords(
  rawCity: string
): Promise<{ name: string; lat: number; lon: number } | null> {
  const clean = rawCity.trim().replace(/市$/, '');
  const key = clean.toLowerCase();
  if (FALLBACK_CITY_COORDS[clean]) return FALLBACK_CITY_COORDS[clean];
  if (FALLBACK_CITY_COORDS[key]) return FALLBACK_CITY_COORDS[key];

  try {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
      clean
    )}&count=1&language=zh&format=json`;
    const res = await fetch(geoUrl, { signal: AbortSignal.timeout(5500) });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      results?: Array<{ name?: string; latitude?: number; longitude?: number }>;
    };
    const hit = json.results?.[0];
    if (hit && typeof hit.latitude === 'number' && typeof hit.longitude === 'number') {
      return { name: hit.name || clean, lat: hit.latitude, lon: hit.longitude };
    }
  } catch {
    return null;
  }
  return null;
}

const ALL_TOOLS: RegisteredTool[] = [
  {
    name: 'create_reminder',
    group: 'reminders',
    statusLabel: '正在设定定时提醒...',
    schema: {
      type: 'function',
      function: {
        name: 'create_reminder',
        description:
          '创建一个本地定时提醒或番茄钟倒计时。当用户说“X分钟后提醒我做某事”“定个闹钟”“开启一个番茄钟”时调用。',
        parameters: {
          type: 'object',
          properties: {
            title: {
              type: 'string',
              description: '提醒事项内容，例如“喝水”“休息一下”“提交代码”'
            },
            delay_minutes: {
              type: 'number',
              description: '延迟多少分钟后触发（例如 25、10、0.5），番茄钟默认 25 分钟'
            },
            delay_seconds: {
              type: 'number',
              description: '可选，按秒指定延迟时间（如测试用 10 秒）'
            },
            kind: {
              type: 'string',
              enum: ['reminder', 'pomodoro'],
              description: '类型：普通提醒 reminder 或番茄钟 pomodoro'
            }
          },
          required: ['title']
        }
      }
    },
    execute: async (args, ctx) => {
      const kind = args.kind === 'pomodoro' ? 'pomodoro' : 'reminder';
      const title =
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim()
          : kind === 'pomodoro'
            ? '番茄钟专注结束，休息一下吧'
            : '定时提醒';

      let delaySec = 0;
      if (typeof args.delay_seconds === 'number' && Number.isFinite(args.delay_seconds)) {
        delaySec = args.delay_seconds;
      } else if (
        typeof args.delay_minutes === 'number' &&
        Number.isFinite(args.delay_minutes)
      ) {
        delaySec = args.delay_minutes * 60;
      } else {
        delaySec = kind === 'pomodoro' ? 25 * 60 : 10 * 60;
      }

      if (delaySec < 5) {
        return {
          ok: false,
          data: { error: '提醒时间至少需要 5 秒。' },
          summary: '参数校验失败：延迟时间过短'
        };
      }

      const item = await ctx.reminderManager.createReminder({
        title,
        delaySeconds: delaySec,
        kind
      });
      const durationText = formatDurationText(Math.round(delaySec));
      const triggerTime = formatClock(item.triggerAt);
      return {
        ok: true,
        data: {
          id: item.id,
          title: item.title,
          kind: item.kind,
          durationText,
          triggerTime
        },
        summary: `已创建${kind === 'pomodoro' ? '番茄钟' : '提醒'}「${item.title}」(${durationText}后 ${triggerTime})`
      };
    }
  },
  {
    name: 'list_reminders',
    group: 'reminders',
    statusLabel: '正在查看待办提醒列表...',
    schema: {
      type: 'function',
      function: {
        name: 'list_reminders',
        description: '查看当前待触发的定时提醒与番茄钟列表。',
        parameters: {
          type: 'object',
          properties: {
            include_completed: {
              type: 'boolean',
              description: '是否包含已触发或已取消的历史记录，默认 false'
            }
          }
        }
      }
    },
    execute: async (args, ctx) => {
      const includeCompleted = Boolean(args.include_completed);
      const list = includeCompleted
        ? ctx.reminderManager.getAll().slice(0, 12)
        : ctx.reminderManager.getPending();
      const now = Date.now();
      const formatted = list.map((item) => ({
        id: item.id,
        title: item.title,
        kind: item.kind,
        status: item.status,
        triggerTime: formatClock(item.triggerAt),
        remainingSeconds: Math.max(0, Math.round((item.triggerAt - now) / 1000))
      }));
      return {
        ok: true,
        data: { count: formatted.length, reminders: formatted },
        summary: `查询到 ${formatted.length} 条${includeCompleted ? '' : '待触发'}提醒`
      };
    }
  },
  {
    name: 'cancel_reminder',
    group: 'reminders',
    statusLabel: '正在取消指定提醒...',
    schema: {
      type: 'function',
      function: {
        name: 'cancel_reminder',
        description: '根据提醒 ID 或标题关键词取消一个待触发的定时提醒或番茄钟。',
        parameters: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: '要取消的提醒 ID 或标题中的关键词，例如“喝水”或“番茄钟”'
            }
          },
          required: ['target']
        }
      }
    },
    execute: async (args, ctx) => {
      const target = typeof args.target === 'string' ? args.target.trim() : '';
      if (!target) {
        return {
          ok: false,
          data: { error: '请提供要取消的提醒关键词或 ID。' },
          summary: '缺少 target 参数'
        };
      }
      const cancelled = await ctx.reminderManager.cancelReminder(target);
      if (!cancelled) {
        return {
          ok: false,
          data: { error: `没有找到匹配「${target}」的待触发提醒。` },
          summary: `未找到匹配「${target}」的提醒`
        };
      }
      return {
        ok: true,
        data: { id: cancelled.id, title: cancelled.title, status: 'cancelled' },
        summary: `已取消提醒「${cancelled.title}」`
      };
    }
  },
  {
    name: 'get_system_status',
    group: 'systemMonitor',
    statusLabel: '正在检测本机 CPU 和内存状态...',
    schema: {
      type: 'function',
      function: {
        name: 'get_system_status',
        description:
          '获取用户当前电脑的实时 CPU 使用率、内存占用率、开机运行时长和系统信息。当用户询问电脑卡不卡、内存够不够、系统状态时调用。',
        parameters: {
          type: 'object',
          properties: {}
        }
      }
    },
    execute: async (_args, ctx) => {
      const snap = ctx.systemMonitor.getSnapshot();
      return {
        ok: true,
        data: snap,
        summary: `CPU ${snap.cpuPercent}% · 内存 ${snap.memoryUsedPercent}% (${snap.memoryUsedGb}/${snap.memoryTotalGb}GB)`
      };
    }
  },
  {
    name: 'read_clipboard',
    group: 'clipboard',
    statusLabel: '正在读取剪贴板内容...',
    schema: {
      type: 'function',
      function: {
        name: 'read_clipboard',
        description:
          '读取用户当前系统剪贴板中的文本内容。当用户说“帮我翻译刚复制的句子”“看看我剪贴板里的报错”“总结我刚复制的这段话”时调用。',
        parameters: {
          type: 'object',
          properties: {
            max_chars: {
              type: 'number',
              description: '最多读取的字符数，默认 1600'
            }
          }
        }
      }
    },
    execute: async (args, ctx) => {
      const maxChars =
        typeof args.max_chars === 'number' && Number.isFinite(args.max_chars)
          ? Math.max(100, Math.min(3000, Math.round(args.max_chars)))
          : 1600;
      const raw = (await ctx.readClipboardText()).trim();
      if (!raw) {
        return {
          ok: true,
          data: { empty: true, content: '' },
          summary: '剪贴板当前为空'
        };
      }
      const truncated = raw.length > maxChars;
      const content = truncated ? `${raw.slice(0, maxChars)}\n...(已截断)` : raw;
      return {
        ok: true,
        data: { empty: false, length: raw.length, truncated, content },
        summary: `已读取剪贴板 ${raw.length} 字符${truncated ? '（已截断）' : ''}`
      };
    }
  },
  {
    name: 'get_current_time',
    group: 'webInfo',
    statusLabel: '正在查看当前时间...',
    schema: {
      type: 'function',
      function: {
        name: 'get_current_time',
        description: '获取用户本机当前的准确日期、星期、具体时刻和时段。',
        parameters: {
          type: 'object',
          properties: {}
        }
      }
    },
    execute: async () => {
      const now = new Date();
      const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
      const pad = (n: number) => String(n).padStart(2, '0');
      const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
      const h = now.getHours();
      const period =
        h < 6
          ? '凌晨'
          : h < 9
            ? '早晨'
            : h < 12
              ? '上午'
              : h < 14
                ? '中午'
                : h < 18
                  ? '下午'
                  : h < 23
                    ? '晚上'
                    : '深夜';
      const data = {
        date: dateStr,
        time: timeStr,
        weekday: weekdays[now.getDay()],
        period
      };
      return {
        ok: true,
        data,
        summary: `${dateStr} ${weekdays[now.getDay()]} ${timeStr} (${period})`
      };
    }
  },
  {
    name: 'get_weather',
    group: 'webInfo',
    statusLabel: '正在联网查询实时天气...',
    schema: {
      type: 'function',
      function: {
        name: 'get_weather',
        description:
          '联网查询指定城市的实时天气、温度、体感温度、湿度与今日最高/最低温。若用户未指定城市则查询默认城市。',
        parameters: {
          type: 'object',
          properties: {
            city: {
              type: 'string',
              description: '城市名称，例如“北京”“上海”“杭州”'
            }
          }
        }
      }
    },
    execute: async (args, ctx) => {
      const requestedCity =
        typeof args.city === 'string' && args.city.trim()
          ? args.city.trim()
          : ctx.config.agent.defaultCity || '北京';

      const coords = await resolveCityCoords(requestedCity);
      if (!coords) {
        return {
          ok: false,
          data: { error: `未能解析城市「${requestedCity}」的坐标，请检查城市名称或网络连接。` },
          summary: `城市解析失败：${requestedCity}`
        };
      }

      try {
        const url =
          `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}` +
          '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m' +
          '&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1';
        const res = await fetch(url, { signal: AbortSignal.timeout(6500) });
        if (!res.ok) {
          return {
            ok: false,
            data: { error: `天气服务返回 HTTP ${res.status}` },
            summary: `天气接口错误 HTTP ${res.status}`
          };
        }
        const json = (await res.json()) as {
          current?: {
            temperature_2m?: number;
            relative_humidity_2m?: number;
            apparent_temperature?: number;
            weather_code?: number;
            wind_speed_10m?: number;
          };
          daily?: {
            temperature_2m_max?: number[];
            temperature_2m_min?: number[];
          };
        };

        const cur = json.current ?? {};
        const weatherDesc =
          typeof cur.weather_code === 'number' ? describeWmoWeather(cur.weather_code) : '未知';
        const temp = cur.temperature_2m;
        const apparent = cur.apparent_temperature;
        const humidity = cur.relative_humidity_2m;
        const wind = cur.wind_speed_10m;
        const maxT = json.daily?.temperature_2m_max?.[0];
        const minT = json.daily?.temperature_2m_min?.[0];

        return {
          ok: true,
          data: {
            city: coords.name,
            weather: weatherDesc,
            temperatureC: temp,
            apparentTemperatureC: apparent,
            humidityPercent: humidity,
            windSpeedKmh: wind,
            todayMinC: minT,
            todayMaxC: maxT
          },
          summary: `${coords.name} ${weatherDesc} ${temp ?? '?'}°C（${minT ?? '?'}~${maxT ?? '?'}°C）`
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          data: { error: `联网查询天气失败：${msg}` },
          summary: `联网失败：${msg.slice(0, 40)}`
        };
      }
    }
  },
  {
    name: 'save_memory',
    group: 'memory',
    statusLabel: '正在写入长期记忆...',
    schema: {
      type: 'function',
      function: {
        name: 'save_memory',
        description:
          '将用户的个人画像、偏好习惯或重要备忘保存到本地长期记忆中。当用户说“记住我……”“帮我记一下……”或主动透露重要个人信息/日程偏好时调用。',
        parameters: {
          type: 'object',
          properties: {
            content: {
              type: 'string',
              description: '要记住的具体事实或备忘内容，简洁明确'
            },
            category: {
              type: 'string',
              enum: ['profile', 'preference', 'note'],
              description: 'profile(用户画像/身份)、preference(偏好习惯)、note(备忘事项)'
            },
            importance: {
              type: 'number',
              description: '重要程度 1-5，默认 3'
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: '可选标签列表'
            }
          },
          required: ['content']
        }
      }
    },
    execute: async (args, ctx) => {
      const content = typeof args.content === 'string' ? args.content.trim() : '';
      if (!content) {
        return {
          ok: false,
          data: { error: '记忆内容不能为空。' },
          summary: '缺少 content 参数'
        };
      }
      const category =
        args.category === 'profile' || args.category === 'preference'
          ? (args.category as MemoryCategory)
          : 'note';
      const importance =
        typeof args.importance === 'number' && Number.isFinite(args.importance)
          ? args.importance
          : 3;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : [];
      const saved = await ctx.memoryManager.saveMemory({
        content,
        category,
        importance,
        tags
      });
      return {
        ok: true,
        data: saved,
        summary: `已记住[${saved.category}]：${saved.content.slice(0, 28)}`
      };
    }
  },
  {
    name: 'search_memory',
    group: 'memory',
    statusLabel: '正在检索长期记忆...',
    schema: {
      type: 'function',
      function: {
        name: 'search_memory',
        description:
          '检索之前保存的用户长期记忆和备忘录。当用户询问“我之前让你记住什么了”“我下周有什么安排”“你记得我的偏好吗”时调用。',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: '检索关键词；留空则返回最近/最重要的记忆列表'
            },
            limit: {
              type: 'number',
              description: '最多返回条数，默认 6'
            }
          }
        }
      }
    },
    execute: async (args, ctx) => {
      const query = typeof args.query === 'string' ? args.query : '';
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(12, Math.round(args.limit)))
          : 6;
      const hits = ctx.memoryManager.search(query, limit);
      return {
        ok: true,
        data: { count: hits.length, memories: hits },
        summary: `检索到 ${hits.length} 条相关记忆`
      };
    }
  },
  {
    name: 'delete_memory',
    group: 'memory',
    statusLabel: '正在删除指定记忆...',
    schema: {
      type: 'function',
      function: {
        name: 'delete_memory',
        description: '根据记忆 ID 或关键词遗忘/删除一条已保存的长期记忆。',
        parameters: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: '要遗忘的记忆 ID 或内容关键词'
            }
          },
          required: ['target']
        }
      }
    },
    execute: async (args, ctx) => {
      const target = typeof args.target === 'string' ? args.target.trim() : '';
      if (!target) {
        return {
          ok: false,
          data: { error: '请提供要删除的记忆关键词或 ID。' },
          summary: '缺少 target 参数'
        };
      }
      const deleted = await ctx.memoryManager.deleteMemory(target);
      if (!deleted) {
        return {
          ok: false,
          data: { error: `未找到包含「${target}」的记忆。` },
          summary: `未找到匹配「${target}」的记忆`
        };
      }
      return {
        ok: true,
        data: { id: deleted.id, content: deleted.content },
        summary: `已遗忘记忆：${deleted.content.slice(0, 28)}`
      };
    }
  },
  {
    name: 'open_app_or_url',
    group: 'desktopAction',
    statusLabel: '正在安全启动白名单应用/网址...',
    schema: {
      type: 'function',
      function: {
        name: 'open_app_or_url',
        description:
          '打开用户安全白名单中已授权的本地应用程序或常用网址（例如记事本、计算器、VS Code、GitHub、B站等）。严禁打开不在白名单内的未授权程序。',
        parameters: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: '应用或网站名称，例如“记事本”“VS Code”“GitHub”“B站”'
            }
          },
          required: ['target']
        }
      }
    },
    execute: async (args, ctx) => {
      const target = typeof args.target === 'string' ? args.target.trim() : '';
      if (!target) {
        return {
          ok: false,
          data: { error: '请指定要打开的应用或网址名称。' },
          summary: '缺少 target 参数'
        };
      }
      const result = await openWhitelistedTarget(
        target,
        ctx.config.agent.appWhitelist ?? [],
        ctx.desktopLaunchDrivers
      );
      if (!result.ok) {
        return {
          ok: false,
          data: { error: result.error, allowed: result.availableNames },
          summary: `启动受阻：${(result.error || target).slice(0, 60)}`
        };
      }
      return {
        ok: true,
        data: {
          opened: result.entry?.name,
          kind: result.entry?.kind,
          target: result.entry?.target
        },
        summary: `已启动白名单${result.entry?.kind === 'url' ? '网址' : '应用'}：${result.entry?.name}`
      };
    }
  },
  {
    name: 'search_local_files',
    group: 'desktopAction',
    statusLabel: '正在授权目录中检索本地文件...',
    schema: {
      type: 'function',
      function: {
        name: 'search_local_files',
        description:
          '仅在用户已授权的本地安全目录（默认桌面与文档）中按文件名关键词只读检索文件，返回匹配路径与修改时间。',
        parameters: {
          type: 'object',
          properties: {
            keyword: {
              type: 'string',
              description: '文件名关键词，例如“开题报告”“简历”“ppt”'
            },
            max_results: {
              type: 'number',
              description: '最多返回条数，默认 10'
            }
          },
          required: ['keyword']
        }
      }
    },
    execute: async (args, ctx) => {
      const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : '';
      if (!keyword) {
        return {
          ok: false,
          data: { error: '请提供文件名关键词。' },
          summary: '缺少 keyword 参数'
        };
      }
      const maxResults =
        typeof args.max_results === 'number' && Number.isFinite(args.max_results)
          ? args.max_results
          : 10;
      const searchRoots = Array.from(
        new Set(
          [
            ...(ctx.config.agent.allowedSearchDirs ?? []),
            ctx.config.agent.activeWorkspaceDir
          ].filter(Boolean)
        )
      );
      const result = await searchLocalFiles(keyword, searchRoots, maxResults);
      return {
        ok: true,
        data: result,
        summary: `在 ${result.searchedDirs.length} 个授权目录中找到 ${result.matches.length} 个匹配文件`
      };
    }
  },
  {
    name: 'capture_screen',
    group: 'screenVision',
    statusLabel: '正在截取屏幕并进行视觉分析...',
    schema: {
      type: 'function',
      function: {
        name: 'capture_screen',
        description:
          '截取用户当前屏幕画面并调用视觉模型识别报错、界面布局或内容。当用户说“看看我屏幕上这个报错”“帮我看看当前页面有什么问题”时调用。',
        parameters: {
          type: 'object',
          properties: {
            question: {
              type: 'string',
              description: '针对屏幕画面要分析的具体问题，例如“识别代码报错并给修复建议”'
            }
          }
        }
      }
    },
    execute: async (args, ctx) => {
      if (!ctx.captureScreenForTool || !ctx.analyzeImage) {
        return {
          ok: false,
          data: { error: '当前运行环境不支持截屏视觉分析。' },
          summary: '截屏视觉服务不可用'
        };
      }
      const question =
        typeof args.question === 'string' && args.question.trim()
          ? args.question.trim()
          : '请识别图中最明显的报错、警告或问题，并给出简洁清晰的修复建议。';
      const shot = await ctx.captureScreenForTool();
      const analysis = await ctx.analyzeImage(question, shot.dataUrl);
      return {
        ok: true,
        data: { width: shot.width, height: shot.height, analysis },
        summary: `已截屏 (${shot.width}×${shot.height}) 并完成视觉识错`
      };
    }
  },
  {
    name: 'read_local_file',
    group: 'fileWorkspace',
    statusLabel: '正在授权目录中只读查看文件...',
    schema: {
      type: 'function',
      function: {
        name: 'read_local_file',
        description:
          '在已授权的目录或草稿箱内，以只读方式读取文本、代码或 Markdown 文件内容。严禁读取二进制文件或越界路径。',
        parameters: {
          type: 'object',
          properties: {
            file_path: {
              type: 'string',
              description: '要读取的文件完整路径（可先通过 search_local_files 获取）'
            }
          },
          required: ['file_path']
        }
      }
    },
    execute: async (args, ctx) => {
      const filePath = typeof args.file_path === 'string' ? args.file_path : '';
      const readRoots = Array.from(
        new Set(
          [
            ...(ctx.config.agent.allowedSearchDirs ?? []),
            ctx.config.agent.activeWorkspaceDir
          ].filter(Boolean)
        )
      );
      const res = await readAuthorizedFile(
        filePath,
        readRoots,
        ctx.config.agent.draftsDir
      );
      if (!res.ok) {
        return {
          ok: false,
          data: { error: res.error, isBinary: res.isBinary },
          summary: `读取受阻：${(res.error || '').slice(0, 56)}`
        };
      }
      return {
        ok: true,
        data: res,
        summary: `已只读加载 ${res.path?.split(/[\\/]/).pop()} (${res.sizeBytes} B)`
      };
    }
  },
  {
    name: 'write_draft_file',
    group: 'fileWorkspace',
    statusLabel: '正在专属草稿箱生成副本并用 VS Code 打开...',
    schema: {
      type: 'function',
      function: {
        name: 'write_draft_file',
        description:
          '【极致安全草稿写入】永不覆盖用户原文件！仅将修改后的代码/Markdown/新建笔记写入专属草稿目录，并自动调用 VS Code 打开供用户审阅合并。',
        parameters: {
          type: 'object',
          properties: {
            file_name: {
              type: 'string',
              description: '草稿文件名（含后缀），例如 App.tsx、report.md、index.html'
            },
            content: {
              type: 'string',
              description: '完整的文本、代码或 Markdown 内容'
            },
            source_path: {
              type: 'string',
              description: '可选，如果基于已有文件修改，填原文件路径方便标注来源'
            },
            open_in_vscode: {
              type: 'boolean',
              description: '写入后是否自动用 VS Code 打开，默认 true'
            }
          },
          required: ['file_name', 'content']
        }
      }
    },
    execute: async (args, ctx) => {
      const fileName = typeof args.file_name === 'string' ? args.file_name : 'note.md';
      const content = typeof args.content === 'string' ? args.content : '';
      if (!content.trim()) {
        return {
          ok: false,
          data: { error: '草稿内容不能为空。' },
          summary: '草稿内容为空'
        };
      }
      const res = await writeIsolatedDraftFile({
        fileName,
        content,
        sourcePath: typeof args.source_path === 'string' ? args.source_path : undefined,
        draftsDir: ctx.config.agent.draftsDir,
        drivers: ctx.desktopLaunchDrivers,
        autoOpenVsCode: args.open_in_vscode !== false
      });
      if (!res.ok) {
        return {
          ok: false,
          data: { error: res.error },
          summary: `草稿写入受阻：${(res.error || '').slice(0, 56)}`
        };
      }
      return {
        ok: true,
        data: res,
        summary: `已生成草稿 ${res.draftPath?.split(/[\\/]/).pop()} (${res.openedWith})`
      };
    }
  },
  {
    name: 'open_in_vscode',
    group: 'fileWorkspace',
    statusLabel: '正在调用 VS Code / 默认程序打开目标...',
    schema: {
      type: 'function',
      function: {
        name: 'open_in_vscode',
        description:
          '用 VS Code 打开已授权目录或草稿箱中的代码/Markdown 文件或文件夹；若是图片/PDF/Office 等二进制文件，则自动使用系统默认程序安全打开。',
        parameters: {
          type: 'object',
          properties: {
            target_path: {
              type: 'string',
              description: '位于授权目录或草稿箱内的文件/目录完整路径'
            }
          },
          required: ['target_path']
        }
      }
    },
    execute: async (args, ctx) => {
      const raw = typeof args.target_path === 'string' ? args.target_path.trim() : '';
      const clean = raw.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
      const roots = [
        ...(ctx.config.agent.allowedSearchDirs ?? []),
        ctx.config.agent.activeWorkspaceDir,
        ctx.config.agent.draftsDir
      ].filter(Boolean);
      const { isPathInsideAnyDir } = await import('./fileWorkspaceManager');
      if (!clean || !isPathInsideAnyDir(clean, roots)) {
        return {
          ok: false,
          data: { error: `安全沙箱拦截：路径「${clean}」不在授权目录或草稿目录内。` },
          summary: '路径越界拦截'
        };
      }
      const res = await openPathInVsCode(clean, ctx.desktopLaunchDrivers);
      if (!res.ok) {
        return {
          ok: false,
          data: { error: res.error },
          summary: `打开失败：${(res.error || '').slice(0, 50)}`
        };
      }
      return {
        ok: true,
        data: { path: clean, openedWith: res.openedWith },
        summary: `已用 ${res.openedWith} 打开 ${clean.split(/[\\/]/).pop()}`
      };
    }
  },
  {
    name: 'browser_open_url',
    group: 'browserAutomation',
    statusLabel: '正在隔离浏览器（Edge/Chrome）中打开网页...',
    schema: {
      type: 'function',
      function: {
        name: 'browser_open_url',
        description:
          '在完全隔离的 Edge/Chrome 自动化窗口中打开网页、搜索页或本地前端页面（localhost / 草稿 HTML），返回页面标题、正文摘要与 JS Console 报错。白名单域名与 localhost 自动放行，其余域名会弹人工确认框。',
        parameters: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: '要打开的网址（https://... / http://localhost:...）或授权本地 HTML 路径'
            }
          },
          required: ['url']
        }
      }
    },
    execute: async (args, ctx) => {
      if (!ctx.browserManager || !ctx.confirmBrowserAction) {
        return {
          ok: false,
          data: { error: '浏览器自动化引擎未就绪。' },
          summary: '浏览器引擎不可用'
        };
      }
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!url) {
        return { ok: false, data: { error: '请提供目标网址。' }, summary: '缺少 url 参数' };
      }
      const res = await ctx.browserManager.openUrl(
        url,
        ctx.config,
        ctx.confirmBrowserAction
      );
      if (!res.ok) {
        return {
          ok: false,
          data: { error: res.error },
          summary: `浏览器受阻：${(res.error || '').slice(0, 56)}`
        };
      }
      return {
        ok: true,
        data: res,
        summary: `已在隔离 ${res.browser} 打开：${(res.title || res.url || '').slice(0, 32)}`
      };
    }
  },
  {
    name: 'browser_inspect_page',
    group: 'browserAutomation',
    statusLabel: '正在检查隔离浏览器页面内容与前端报错...',
    schema: {
      type: 'function',
      function: {
        name: 'browser_inspect_page',
        description:
          '检查当前隔离自动化浏览器中的页面正文、可点击/输入元素列表以及 JavaScript 控制台报错（前端调试神器）。',
        parameters: {
          type: 'object',
          properties: {}
        }
      }
    },
    execute: async (_args, ctx) => {
      if (!ctx.browserManager) {
        return {
          ok: false,
          data: { error: '浏览器自动化引擎未就绪。' },
          summary: '浏览器引擎不可用'
        };
      }
      const res = await ctx.browserManager.inspectPage();
      if (!res.ok) {
        return { ok: false, data: { error: res.error }, summary: res.error || '检查失败' };
      }
      return {
        ok: true,
        data: res,
        summary: `已检查页面「${(res.title || '').slice(0, 20)}」· JS报错 ${res.consoleErrors?.length ?? 0} 条`
      };
    }
  },
  {
    name: 'browser_click_or_fill',
    group: 'browserAutomation',
    statusLabel: '正在隔离浏览器中执行页面交互...',
    schema: {
      type: 'function',
      function: {
        name: 'browser_click_or_fill',
        description:
          '在当前隔离自动化浏览器页面中点击按钮/链接、向输入框填内容或按回车。非白名单域名会自动弹窗请用户确认。',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['click', 'fill', 'press_enter'],
              description: '操作类型：click(点击)、fill(填表输入)、press_enter(按回车提交)'
            },
            selector: {
              type: 'string',
              description: '可选 CSS 选择器（可先通过 browser_inspect_page 获取）'
            },
            text: {
              type: 'string',
              description: '可选，按可见文字定位元素'
            },
            value: {
              type: 'string',
              description: 'action 为 fill 时要输入的文本内容'
            }
          },
          required: ['action']
        }
      }
    },
    execute: async (args, ctx) => {
      if (!ctx.browserManager || !ctx.confirmBrowserAction) {
        return {
          ok: false,
          data: { error: '浏览器自动化引擎未就绪。' },
          summary: '浏览器引擎不可用'
        };
      }
      const action =
        args.action === 'fill' || args.action === 'press_enter' ? args.action : 'click';
      const res = await ctx.browserManager.clickOrFill({
        action,
        selector: typeof args.selector === 'string' ? args.selector : undefined,
        text: typeof args.text === 'string' ? args.text : undefined,
        value: typeof args.value === 'string' ? args.value : undefined,
        config: ctx.config,
        confirmFn: ctx.confirmBrowserAction
      });
      if (!res.ok) {
        return {
          ok: false,
          data: { error: res.error },
          summary: `交互受阻：${(res.error || '').slice(0, 52)}`
        };
      }
      return {
        ok: true,
        data: res,
        summary: res.detail || '浏览器页面交互成功'
      };
    }
  },
  {
    name: 'browser_screenshot',
    group: 'browserAutomation',
    statusLabel: '正在截取隔离浏览器页面并进行视觉检查...',
    schema: {
      type: 'function',
      function: {
        name: 'browser_screenshot',
        description:
          '截取当前隔离自动化浏览器中的网页画面并交给视觉模型检查前端样式、排版或视觉报错。',
        parameters: {
          type: 'object',
          properties: {
            question: {
              type: 'string',
              description: '要视觉检查的问题，例如“检查前端布局有没有错位或样式异常”'
            }
          }
        }
      }
    },
    execute: async (args, ctx) => {
      if (!ctx.browserManager || !ctx.analyzeImage) {
        return {
          ok: false,
          data: { error: '浏览器截图或视觉服务不可用。' },
          summary: '服务不可用'
        };
      }
      const shot = await ctx.browserManager.capturePageScreenshot();
      if (!shot.ok || !shot.dataUrl) {
        return { ok: false, data: { error: shot.error }, summary: shot.error || '截图失败' };
      }
      const question =
        typeof args.question === 'string' && args.question.trim()
          ? args.question.trim()
          : '请检查这个网页画面的布局、文字和显示效果，指出明显问题或报错。';
      const analysis = await ctx.analyzeImage(question, shot.dataUrl);
      return {
        ok: true,
        data: { url: shot.url, title: shot.title, analysis },
        summary: `已完成网页截图视觉检查：${(shot.title || '').slice(0, 24)}`
      };
    }
  },
  {
    name: 'read_skill',
    group: 'skills',
    statusLabel: '正在加载外部 Agent Skill 技能规范...',
    schema: {
      type: 'function',
      function: {
        name: 'read_skill',
        description:
          '从用户配置的任意 Skills 文件夹中读取指定技能（SKILL.md）的完整执行指南。当任务匹配已安装技能时调用。',
        parameters: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: '技能名称或 ID，例如 grill-me、frontend-design、ui-ux-pro-max'
            }
          },
          required: ['name']
        }
      }
    },
    execute: async (args, ctx) => {
      if (!ctx.skillManager) {
        return { ok: false, data: { error: '技能管理器未就绪。' }, summary: '技能服务不可用' };
      }
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) {
        return {
          ok: false,
          data: {
            error: '请提供技能名称。',
            available: ctx.skillManager.getEnabled().map((s) => s.name)
          },
          summary: '缺少技能名'
        };
      }
      const res = await ctx.skillManager.loadSkillInstructions(name);
      if (!res.ok || !res.skill) {
        return {
          ok: false,
          data: { error: res.error },
          summary: `加载技能失败：${name}`
        };
      }
      return {
        ok: true,
        data: {
          name: res.skill.name,
          filePath: res.skill.filePath,
          instructions: res.instructions
        },
        summary: `已加载技能 /${res.skill.name}`
      };
    }
  }
];

const MAX_TRACES = 50;

export class AgentToolRegistry {
  private traces: AgentToolTraceEntry[] = [];
  private onTracesChange?: (traces: AgentToolTraceEntry[]) => void;

  setTracesListener(cb: (traces: AgentToolTraceEntry[]) => void): void {
    this.onTracesChange = cb;
  }

  getEnabledTools(config: AppConfig): RegisteredTool[] {
    if (!config.agent?.enabled) return [];
    const perms = config.agent.tools;
    return ALL_TOOLS.filter((tool) => perms[tool.group]);
  }

  getToolByName(name: string): RegisteredTool | undefined {
    return ALL_TOOLS.find((t) => t.name === name);
  }

  getOpenAITools(config: AppConfig): OpenAIToolSchema[] {
    return this.getEnabledTools(config).map((t) => t.schema);
  }

  getTraces(): AgentToolTraceEntry[] {
    return [...this.traces];
  }

  clearTraces(): void {
    this.traces = [];
    this.onTracesChange?.([]);
  }

  async executeTool(
    toolName: string,
    args: Record<string, unknown>,
    mode: 'native' | 'prompt-fallback',
    ctx: ToolExecutionContext
  ): Promise<{ trace: AgentToolTraceEntry; payload: unknown }> {
    const startedAt = Date.now();
    const tool = this.getToolByName(toolName);

    if (!tool) {
      const trace: AgentToolTraceEntry = {
        id: `tr-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: startedAt,
        toolName: toolName as AgentToolName,
        mode,
        args,
        ok: false,
        resultSummary: `未知工具：${toolName}`,
        durationMs: Date.now() - startedAt
      };
      this.recordTrace(trace);
      return { trace, payload: { error: `工具 ${toolName} 不存在` } };
    }

    if (!ctx.config.agent?.enabled || !ctx.config.agent.tools[tool.group]) {
      const trace: AgentToolTraceEntry = {
        id: `tr-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: startedAt,
        toolName: tool.name,
        mode,
        args,
        ok: false,
        resultSummary: `工具 ${tool.name} 未在设置中授权启用`,
        durationMs: Date.now() - startedAt
      };
      this.recordTrace(trace);
      return {
        trace,
        payload: { error: `用户已在设置中关闭了工具 ${tool.name} 的权限，请礼貌告知用户。` }
      };
    }

    try {
      const res = await tool.execute(args, ctx);
      const trace: AgentToolTraceEntry = {
        id: `tr-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: startedAt,
        toolName: tool.name,
        mode,
        args,
        ok: res.ok,
        resultSummary: res.summary,
        durationMs: Date.now() - startedAt
      };
      this.recordTrace(trace);
      return { trace, payload: res.data };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const trace: AgentToolTraceEntry = {
        id: `tr-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: startedAt,
        toolName: tool.name,
        mode,
        args,
        ok: false,
        resultSummary: `执行异常：${msg.slice(0, 80)}`,
        durationMs: Date.now() - startedAt
      };
      this.recordTrace(trace);
      return { trace, payload: { error: msg } };
    }
  }

  public recordTrace(trace: AgentToolTraceEntry): void {
    this.traces.unshift(trace);
    if (this.traces.length > MAX_TRACES) {
      this.traces = this.traces.slice(0, MAX_TRACES);
    }
    this.onTracesChange?.(this.getTraces());
  }
}
