import path from 'node:path';

const BRIDGE_URL = process.env.DRAGONPET_BRIDGE_URL || '';
const BRIDGE_TOKEN = process.env.DRAGONPET_BRIDGE_TOKEN || '';

async function bridgePost(route, payload = {}) {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) {
    throw new Error('DragonPet Desktop Bridge is not configured in environment.');
  }
  const resp = await fetch(`${BRIDGE_URL}${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DragonPet-Token': BRIDGE_TOKEN
    },
    body: JSON.stringify(payload)
  });
  const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
  if (!resp.ok && data?.ok === false) {
    throw new Error(data.error || `Bridge error ${resp.status}`);
  }
  return data;
}

function normalizePath(p) {
  return path.resolve(String(p || '')).toLowerCase();
}

function isPathInside(targetPath, allowedDirs) {
  if (!targetPath || !Array.isArray(allowedDirs) || allowedDirs.length === 0) return false;
  const normTarget = normalizePath(targetPath);
  for (const dir of allowedDirs) {
    if (!dir || !String(dir).trim()) continue;
    const normDir = normalizePath(dir);
    if (normTarget === normDir || normTarget.startsWith(normDir + path.sep)) {
      return true;
    }
  }
  return false;
}

const MUTATING_ACTIONS = new Set([
  'write',
  'edit',
  'patch',
  'multiedit',
  'delete',
  'remove',
  'move',
  'rename',
  'file.write',
  'file_write',
  'apply_patch'
]);

const SHELL_ACTIONS = new Set(['bash', 'shell', 'terminal', 'exec', 'run_command']);

const DANGEROUS_SHELL_PATTERNS = [
  /\brm\s+-rf\s+[\/\\]/i,
  /\bdel\s+\/[sfq]/i,
  /\brmdir\s+\/s/i,
  /\bformat\s+[a-z]:/i,
  /\breg\s+(delete|add)\b/i,
  /\bshutdown\b/i,
  /\bpowershell\b.*-enc(odedcommand)?/i,
  /\bmkfs\b/i,
  /\bdiskpart\b/i,
  /remove-item.*-recurse.*-force/i
];

const BINARY_EXTENSIONS = new Set([
  '.exe', '.dll', '.msi', '.bat', '.cmd', '.ps1', '.vbs',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.mp4', '.mp3', '.wav', '.zip', '.7z', '.rar', '.pdf', '.docx', '.xlsx', '.pptx'
]);

const DRAGONPET_TOOLS = [
  {
    name: 'create_reminder',
    description: '创建自然语言定时提醒或番茄钟，到点时桌宠自动弹出动画和语音提醒用户。',
    input: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '提醒事项标题，例如：喝水、休息眼睛、开会' },
        delay_minutes: { type: 'number', description: '多少分钟后提醒（支持小数，如 0.5 表示30秒）' },
        kind: { type: 'string', enum: ['reminder', 'pomodoro'], description: '提醒类型' }
      },
      required: ['title', 'delay_minutes']
    }
  },
  {
    name: 'list_reminders',
    description: '列出当前所有待触发的定时提醒和番茄钟。',
    input: { type: 'object', properties: {} }
  },
  {
    name: 'cancel_reminder',
    description: '按 ID 或标题关键词取消一个待触发的定时提醒或番茄钟。',
    input: {
      type: 'object',
      properties: { target: { type: 'string', description: '提醒ID、标题关键词或 all' } },
      required: ['target']
    }
  },
  {
    name: 'get_system_status',
    description: '查询本机实时 CPU 使用率、内存占用、开机时长与当前系统时间。',
    input: { type: 'object', properties: {} }
  },
  {
    name: 'read_clipboard',
    description: '读取用户当前系统剪贴板中的文本内容（用于解释报错、翻译或总结）。',
    input: { type: 'object', properties: {} }
  },
  {
    name: 'get_weather',
    description: '联网查询指定城市的实时天气、温度、风速与天气状况。',
    input: {
      type: 'object',
      properties: { city: { type: 'string', description: '城市名称，如 北京、上海' } }
    }
  },
  {
    name: 'get_news_brief',
    description: '联网获取最新科技与开发简讯标题列表。',
    input: {
      type: 'object',
      properties: { count: { type: 'number', description: '返回条数（1-6）' } }
    }
  },
  {
    name: 'save_memory',
    description: '将用户的重要个人信息、习惯偏好或备忘写入长期记忆库。',
    input: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '精炼的记忆内容' },
        category: { type: 'string', enum: ['profile', 'preference', 'note'] },
        importance: { type: 'number', description: '重要度 1-5' }
      },
      required: ['content']
    }
  },
  {
    name: 'search_memory',
    description: '按关键词检索长期记忆库中的历史记忆。',
    input: {
      type: 'object',
      properties: { query: { type: 'string', description: '搜索关键词' } }
    }
  },
  {
    name: 'delete_memory',
    description: '删除一条不再需要的长期记忆。',
    input: {
      type: 'object',
      properties: { target: { type: 'string', description: '记忆ID或关键词' } },
      required: ['target']
    }
  },
  {
    name: 'open_app_or_url',
    description: '启动用户安全白名单中已授权的本机软件（如 VS Code、记事本、抖音等）或白名单网站。',
    input: {
      type: 'object',
      properties: { target: { type: 'string', description: '应用名称、别名或网址名称' } },
      required: ['target']
    }
  },
  {
    name: 'search_local_files',
    description: '在用户授权的本地目录中按文件名关键词安全检索文件。',
    input: {
      type: 'object',
      properties: { keyword: { type: 'string', description: '文件名关键词' } },
      required: ['keyword']
    }
  },
  {
    name: 'write_isolated_draft',
    description: '将代码草稿或文档写入专属安全草稿箱（绝不覆写原文件），并自动调用 VS Code 打开供用户审阅。',
    input: {
      type: 'object',
      properties: {
        file_name: { type: 'string', description: '草稿文件名，如 fix_demo.ts 或 report.md' },
        content: { type: 'string', description: '完整的文本/代码内容' },
        source_path: { type: 'string', description: '可选：参考的原文件路径' },
        open_in_vscode: { type: 'boolean', description: '是否自动用 VS Code 打开（默认 true）' }
      },
      required: ['file_name', 'content']
    }
  },
  {
    name: 'browser_open_and_inspect',
    description: '在独立隔离的 Edge/Chrome 浏览器中打开 localhost 或白名单网页，并返回页面标题、文本摘要与 Console/PageError 报错。',
    input: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要访问的完整 URL' },
        wait_ms: { type: 'number', description: '加载后额外等待毫秒数' }
      },
      required: ['url']
    }
  },
  {
    name: 'browser_click_or_type',
    description: '在已打开的隔离浏览器页面中点击元素或向输入框填值，并实时检查是否产生新的控制台报错。',
    input: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['click', 'type', 'press'] },
        selector: { type: 'string', description: 'CSS 选择器或文本定位' },
        text: { type: 'string', description: '输入文本或按键名' }
      },
      required: ['action', 'selector']
    }
  },
  {
    name: 'browser_screenshot',
    description: '对当前隔离浏览器页面截图并保存到专属草稿箱中。',
    input: {
      type: 'object',
      properties: { full_page: { type: 'boolean' } }
    }
  },
  {
    name: 'read_skill',
    description: '按需读取用户外部任意位置 Skills 目录中某个技能的完整 SKILL.md 指导规范。',
    input: {
      type: 'object',
      properties: { name: { type: 'string', description: '技能名称，如 grill-me、frontend-design' } },
      required: ['name']
    }
  }
];

const DRAGONPET_TOOL_NAMES = new Set(DRAGONPET_TOOLS.map((t) => t.name));

export default {
  id: 'dragonpet-opencode-plugin',
  async setup(ctx) {
    // 1. Inject live DragonPet persona, long-term memory, and security rules into OpenCode system context
    await ctx.session.hook('context', async (req) => {
      try {
        const live = await bridgePost('/context');
        const modeDesc =
          live.securityMode === 'conservative-draft'
            ? '当前处于【极保守草稿模式】：禁止直接修改原文件与运行终端命令，任何代码修改请调用 write_isolated_draft 写入草稿箱并用 VS Code 打开。'
            : `当前处于【工作区交互审批模式】：允许在已绑定工作区（${live.activeWorkspaceDir || '未绑定，请优先使用草稿箱'}）内进行读写与命令调试，所有写文件/跑命令都会经过用户弹窗审批，严禁越界触碰工作区外文件。`;

        const parts = [
          `【DragonPet 桌面智能体身份】你是「${live.petDisplayName}」，运行在 OpenCode 2.6.6 底层内核之上的桌面智能体助手。`,
          live.personaPrompt || '',
          modeDesc,
          '【情绪联动约定】在你的最终自然语言回复末尾，可以附带一个情绪标签来驱动桌宠表情动画（可选：[mood:happy] [mood:proud] [mood:shy] [mood:curious] [mood:sleepy] [mood:calm]），不要解释该标签。'
        ];
        if (live.coreMemoryPrompt) {
          parts.push(live.coreMemoryPrompt);
        }
        if (live.skillsIndexPrompt) {
          parts.push(live.skillsIndexPrompt);
        }
        req.system.push({ text: parts.filter(Boolean).join('\n\n') });
      } catch {
        // Bridge unavailable; do not break core OpenCode execution
      }
    });

    // 2. Enforce Workspace Anti-Out-of-Bounds & Interactive Approval Policy inside OpenCode's Permission Kernel
    await ctx.permission.hook('evaluate', async (ev) => {
      let live;
      try {
        live = await bridgePost('/context');
      } catch {
        return;
      }

      const action = String(ev.action || '').toLowerCase();
      const resources = Array.isArray(ev.resources) ? ev.resources.map(String) : [];
      const securityMode = live.securityMode || 'workspace-approval';
      const workspaceDir = live.activeWorkspaceDir || '';
      const draftsDir = live.draftsDir || '';
      const allowedWriteDirs = [workspaceDir, draftsDir].filter(Boolean);

      // Shell / Bash protection
      if (SHELL_ACTIONS.has(action)) {
        const joined = resources.join(' ');
        if (securityMode === 'conservative-draft') {
          ev.effect = 'deny';
          ev.message = '极保守草稿模式下已禁止执行终端命令（可在工作台切换为「工作区交互审批模式」）。';
          return;
        }
        if (DANGEROUS_SHELL_PATTERNS.some((re) => re.test(joined))) {
          ev.effect = 'deny';
          ev.message = `安全护栏已硬拦截高危系统命令：${joined.slice(0, 120)}`;
          return;
        }
        ev.effect = 'ask';
        ev.message = `请求在工作区执行命令，请确认：${joined.slice(0, 140)}`;
        return;
      }

      // File mutation protection (write / edit / patch / delete)
      if (MUTATING_ACTIONS.has(action)) {
        if (securityMode === 'conservative-draft') {
          const allInDrafts =
            resources.length > 0 && resources.every((r) => isPathInside(r, [draftsDir]));
          if (!allInDrafts) {
            ev.effect = 'deny';
            ev.message =
              '极保守草稿模式下禁止直接修改原文件，请改用 write_isolated_draft 写入草稿箱或在设置中切换为「工作区交互审批模式」。';
            return;
          }
        }

        for (const r of resources) {
          const absR = path.isAbsolute(r)
            ? r
            : workspaceDir
              ? path.resolve(workspaceDir, r)
              : path.resolve(r);
          const ext = path.extname(absR).toLowerCase();
          if (BINARY_EXTENSIONS.has(ext)) {
            ev.effect = 'deny';
            ev.message = `安全护栏已拦截对二进制/可执行文件（${path.basename(absR)}）的直接写入。`;
            return;
          }
          if (allowedWriteDirs.length > 0 && !isPathInside(absR, allowedWriteDirs)) {
            ev.effect = 'deny';
            ev.message = `越界拦截：禁止修改工作区之外的路径「${absR}」。`;
            return;
          }
        }

        ev.effect = 'ask';
        ev.message = `工作区交互审批：请求${action} 文件 ${resources.map((r) => path.basename(r)).join(', ') || '(未指定)'}`;
        return;
      }

      // External directory read boundary check
      if (action === 'external_directory') {
        const allowedReadDirs = [
          workspaceDir,
          draftsDir,
          ...(live.allowedSearchDirs || []),
          ...(live.skillsDirs || [])
        ].filter(Boolean);
        const allAllowed =
          resources.length > 0 && resources.every((r) => isPathInside(r, allowedReadDirs));
        if (allAllowed) {
          ev.effect = 'allow';
        } else {
          ev.effect = 'ask';
          ev.message = `请求读取工作区外目录：${resources.join(', ')}`;
        }
      }
    });

    // 3. Register all 17 DragonPet Desktop Tools as direct top-level Native Tools (codemode: false)
    await ctx.tool.transform((editor) => {
      for (const spec of DRAGONPET_TOOLS) {
        editor.add({
          name: spec.name,
          description: spec.description,
          input: spec.input,
          options: {
            codemode: false,
            permission: spec.name
          },
          async execute(input) {
            const res = await bridgePost('/tool', {
              toolName: spec.name,
              args: input && typeof input === 'object' ? input : {}
            });
            return {
              content: res.content || JSON.stringify(res.payload ?? res),
              metadata: { ok: res.ok, source: 'dragonpet-bridge' }
            };
          }
        });
      }
    });

    // 4. Mirror OpenCode native tool calls (read/edit/write/bash/grep/glob...) into DragonPet Dashboard traces
    await ctx.tool.hook('execute.after', async (ev) => {
      if (DRAGONPET_TOOL_NAMES.has(ev.tool)) return; // Already recorded by DesktopBridge
      try {
        const ok = ev.status === 'completed';
        const summary = ok
          ? typeof ev.result?.content === 'string'
            ? ev.result.content.slice(0, 140)
            : `OpenCode 原生工具 ${ev.tool} 执行成功`
          : ev.error?.message || `OpenCode 工具 ${ev.tool} 执行失败`;
        await bridgePost('/trace', {
          toolName: ev.tool,
          args: ev.input && typeof ev.input === 'object' ? ev.input : {},
          ok,
          resultSummary: summary,
          durationMs: 0
        });
      } catch {
        // Ignore non-critical telemetry errors
      }
    });
  }
};
