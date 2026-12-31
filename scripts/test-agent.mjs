import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ReminderManager } = require('../dist-electron/main/agent/reminderManager.js');
const { MemoryManager } = require('../dist-electron/main/agent/memoryManager.js');
const { SystemMonitor } = require('../dist-electron/main/agent/systemMonitor.js');
const { AgentToolRegistry } = require('../dist-electron/main/agent/toolRegistry.js');
const {
  parsePromptFallbackToolCall,
  resolveVisionEndpoint,
  runAgentChat
} = require('../dist-electron/main/agent/agentRunner.js');
const {
  readAuthorizedFile,
  writeDiagnosisMarkdownReport,
  writeIsolatedDraftFile
} = require('../dist-electron/main/agent/fileWorkspaceManager.js');
const {
  extractAllowedBrowserHosts,
  isHostWhitelisted
} = require('../dist-electron/main/agent/browserAutomationManager.js');
const {
  GlobalShortcutManager,
  validateAccelerator
} = require('../dist-electron/main/shortcutManager.js');
const { SkillManager } = require('../dist-electron/main/agent/skillManager.js');
const { ConversationManager } = require('../dist-electron/main/conversationManager.js');

function makeConfig(baseUrl, toolCallingMode = 'auto', searchDir = '') {
  return {
    configVersion: 6,
    activeModId: 'origin-orb',
    alwaysOnTop: true,
    clickThroughLocked: false,
    behaviorMode: 'auto',
    scale: 1,
    autoChatterEnabled: true,
    autoChatterIntervalSec: 45,
    ai: {
      baseUrl,
      apiKey: '',
      model: 'mock-model',
      temperature: 0.7,
      maxTokens: 260,
      historyTurns: 8,
      weakModelGuardrails: true
    },
    asr: {
      enabled: false,
      provider: 'local-offline',
      baseUrl: 'http://127.0.0.1:5001/v1',
      apiKey: '',
      model: 'whisper-1',
      language: 'zh'
    },
    aiProfiles: [
      {
        id: 'prof-ds',
        name: 'DeepSeek Flash',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-mock-vision-key',
        model: 'deepseek-flash'
      }
    ],
    agent: {
      enabled: true,
      engine: 'opencode',
      securityMode: 'workspace-approval',
      toolCallingMode,
      maxToolSteps: 4,
      ttsEnabled: false,
      showSystemOverlay: true,
      defaultCity: '北京',
      tools: {
        reminders: true,
        systemMonitor: true,
        clipboard: true,
        webInfo: true,
        memory: true,
        desktopAction: true,
        screenVision: true,
        fileWorkspace: true,
        browserAutomation: true,
        skills: true
      },
      proactiveCare: {
        enabled: true,
        checkIntervalSec: 120,
        cpuThresholdPercent: 88,
        memoryThresholdPercent: 88,
        lateNightHour: 23,
        cooldownMinutes: 20
      },
      appWhitelist: [
        {
          id: 'wl-github',
          name: 'GitHub',
          aliases: ['gh'],
          kind: 'url',
          target: 'https://github.com',
          enabled: true
        },
        {
          id: 'wl-bad-proto',
          name: '危险协议',
          aliases: [],
          kind: 'url',
          target: 'javascript:alert(1)',
          enabled: true
        }
      ],
      allowedSearchDirs: searchDir ? [searchDir] : [],
      activeWorkspaceDir: searchDir || '',
      draftsDir: searchDir ? path.join(searchDir, 'drafts') : '',
      skillsDirs: searchDir ? [path.join(searchDir, 'custom-skills')] : [],
      disabledSkillIds: [],
      browserEngine: 'edge',
      shortcuts: {
        toggleChat: 'Alt+Shift+D',
        toggleVoice: 'Alt+Shift+V',
        captureScreen: 'Alt+Shift+P',
        snipScreen: 'Alt+Shift+X',
        clipboardAssist: 'Alt+Shift+C',
        openSettings: 'Alt+Shift+S',
        toggleTelemetry: 'Alt+Shift+M',
        toggleClickThrough: 'Alt+Shift+L'
      }
    }
  };
}

const mockMod = {
  manifest: {
    id: 'origin-orb',
    name: 'Origin Orb',
    version: '1.0.0',
    author: 'test',
    description: 'test',
    renderType: 'sprites',
    width: 220,
    height: 220
  },
  character: { defaultFacing: 'left', animations: { idle: { fps: 1 } } },
  persona: {
    displayName: '测试宠',
    systemPrompt: '你是一个可爱的桌面智能体助手。',
    greeting: '你好',
    randomLines: [],
    dragLines: [],
    patLines: [],
    sleepLines: []
  },
  behaviors: [],
  baseUrl: 'pet-mod://origin-orb',
  isBuiltin: true
};

async function runTests() {
  console.log('=== 1. 测试多格式工具调用解析器（含 Qwen3 XML / 混合标签 / Hermes JSON） ===');
  const knownTools = new Set([
    'create_reminder',
    'open_app_or_url',
    'get_weather',
    'read_clipboard'
  ]);
  const p1 = parsePromptFallbackToolCall(
    '<think>用户要设提醒</think>[tool:create_reminder]{"title":"喝水","delay_minutes":20,"kind":"reminder"}',
    knownTools
  );
  assert.equal(p1.name, 'create_reminder');
  assert.equal(p1.args.title, '喝水');
  assert.equal(p1.args.delay_minutes, 20);

  // Exact hybrid format seen in user screenshot
  const pHybrid = parsePromptFallbackToolCall(
    '好的哦，已经帮你打开 VS Code 啦！要开始写代码了吗？ [open_app_or_url] <parameter=target> VS Code </parameter> </function> </tool_call>',
    knownTools
  );
  assert.equal(pHybrid.name, 'open_app_or_url');
  assert.equal(pHybrid.args.target, 'VS Code');

  // Standard Qwen3 XML format with numeric coercion
  const pQwenXml = parsePromptFallbackToolCall(
    '<tool_call><function=create_reminder><parameter=title>喝水</parameter><parameter=delay_minutes>15</parameter></function></tool_call>',
    knownTools
  );
  assert.equal(pQwenXml.name, 'create_reminder');
  assert.equal(pQwenXml.args.title, '喝水');
  assert.equal(pQwenXml.args.delay_minutes, 15);

  // Hermes JSON XML format
  const pHermes = parsePromptFallbackToolCall(
    '<tool_call>{"name":"get_weather","arguments":{"city":"上海"}}</tool_call>',
    knownTools
  );
  assert.equal(pHermes.name, 'get_weather');
  assert.equal(pHermes.args.city, '上海');

  assert.equal(parsePromptFallbackToolCall('今天心情真好呀！[mood:happy]', knownTools), null);
  console.log('  PASS: 全部 4 种文本工具调用格式解析与闲聊过滤正常');

  console.log('=== 2. 测试定时提醒、系统监控、剪贴板、长期记忆与白名单安全沙箱 ===');
  const tmpDir = path.join(os.tmpdir(), `dragonpet-test-${Date.now()}`);
  await fs.mkdir(tmpDir, { recursive: true });
  await fs.writeFile(path.join(tmpDir, '毕业设计开题报告_终版.docx'), 'demo', 'utf-8');

  const tmpRemFile = path.join(tmpDir, 'reminders.json');
  const tmpMemFile = path.join(tmpDir, 'memories.json');
  const reminderManager = new ReminderManager(tmpRemFile);
  await reminderManager.load();
  const memoryManager = new MemoryManager(tmpMemFile);
  await memoryManager.load();
  const systemMonitor = new SystemMonitor();
  const registry = new AgentToolRegistry();
  const baseConfig = makeConfig('http://127.0.0.1:1/v1', 'auto', tmpDir);

  let openedUrls = [];
  const toolCtx = {
    config: baseConfig,
    reminderManager,
    systemMonitor,
    memoryManager,
    desktopLaunchDrivers: {
      openExternalUrl: async (u) => {
        openedUrls.push(u);
      },
      openLocalPath: async () => ''
    },
    readClipboardText: () => 'TypeError: Cannot read properties of undefined (reading "map")'
  };

  // Reminders & System & Clipboard
  const rCreate = await registry.executeTool(
    'create_reminder',
    { title: '写毕设论文', delay_minutes: 25, kind: 'pomodoro' },
    'native',
    toolCtx
  );
  assert.equal(rCreate.trace.ok, true);
  const rList = await registry.executeTool('list_reminders', {}, 'native', toolCtx);
  assert.equal(rList.payload.count, 1);
  const rCancel = await registry.executeTool(
    'cancel_reminder',
    { target: '毕设' },
    'native',
    toolCtx
  );
  assert.equal(rCancel.trace.ok, true);

  const rSys = await registry.executeTool('get_system_status', {}, 'native', toolCtx);
  assert.equal(rSys.trace.ok, true);
  assert.ok(rSys.payload.memoryTotalGb > 0);

  const rClip = await registry.executeTool('read_clipboard', {}, 'native', toolCtx);
  assert.equal(rClip.trace.ok, true);
  assert.match(rClip.payload.content, /TypeError/);

  // Long-term Memory tools
  const rSaveMem = await registry.executeTool(
    'save_memory',
    { content: '用户周四下午三点要参加毕业设计开题答辩', category: 'note', importance: 5 },
    'native',
    toolCtx
  );
  assert.equal(rSaveMem.trace.ok, true);
  const rSearchMem = await registry.executeTool(
    'search_memory',
    { query: '开题答辩' },
    'native',
    toolCtx
  );
  assert.equal(rSearchMem.payload.count, 1);
  assert.match(memoryManager.buildCoreMemoryPrompt(), /开题答辩/);
  const rDelMem = await registry.executeTool(
    'delete_memory',
    { target: '开题答辩' },
    'native',
    toolCtx
  );
  assert.equal(rDelMem.trace.ok, true);

  // Whitelist desktop actions & file search
  const rOpenOk = await registry.executeTool(
    'open_app_or_url',
    { target: 'GitHub' },
    'native',
    toolCtx
  );
  assert.equal(rOpenOk.trace.ok, true);
  assert.equal(openedUrls[0], 'https://github.com/');

  const rOpenBlocked = await registry.executeTool(
    'open_app_or_url',
    { target: 'powershell.exe -c rm -rf' },
    'native',
    toolCtx
  );
  assert.equal(rOpenBlocked.trace.ok, false);

  const rBadProto = await registry.executeTool(
    'open_app_or_url',
    { target: '危险协议' },
    'native',
    toolCtx
  );
  assert.equal(rBadProto.trace.ok, false);

  const rSearchFile = await registry.executeTool(
    'search_local_files',
    { keyword: '开题报告' },
    'native',
    toolCtx
  );
  assert.equal(rSearchFile.trace.ok, true);
  assert.equal(rSearchFile.payload.matches.length, 1);
  console.log('  PASS: 全部 12 项本地/记忆/白名单安全工具与越权拦截测试通过');

  console.log('=== 3. 测试全局快捷键冲突检测与拦截机制 ===');
  assert.equal(validateAccelerator('Alt+Space').valid, false);
  assert.equal(validateAccelerator('Ctrl+C').valid, false);
  assert.equal(validateAccelerator('Alt+F4').valid, false);
  assert.equal(validateAccelerator('A').valid, false);
  assert.equal(validateAccelerator('Alt+Shift+D').valid, true);

  const occupiedByOtherApp = new Set(['Alt+Shift+C']);
  const sm = new GlobalShortcutManager({
    register: (acc) => !occupiedByOtherApp.has(acc),
    unregisterAll: () => {}
  });
  const statuses = sm.applyBindings(
    {
      toggleChat: 'Alt+Shift+D',
      toggleVoice: 'Alt+Shift+V',
      captureScreen: 'Alt+Shift+P',
      snipScreen: 'Alt+Shift+X',
      clipboardAssist: 'Alt+Shift+C',
      openSettings: 'Alt+Shift+D', // duplicate
      toggleTelemetry: 'Alt+Space', // OS reserved
      toggleClickThrough: ''
    },
    {
      toggleChat: () => {},
      toggleVoice: () => {},
      captureScreen: () => {},
      snipScreen: () => {},
      clipboardAssist: () => {},
      openSettings: () => {},
      toggleTelemetry: () => {},
      toggleClickThrough: () => {}
    }
  );
  assert.equal(statuses.find((s) => s.action === 'toggleChat').registered, true);
  assert.equal(statuses.find((s) => s.action === 'toggleVoice').registered, true);
  assert.equal(statuses.find((s) => s.action === 'captureScreen').registered, true);
  assert.equal(statuses.find((s) => s.action === 'snipScreen').registered, true);
  assert.equal(statuses.find((s) => s.action === 'clipboardAssist').conflict, true);
  assert.equal(statuses.find((s) => s.action === 'openSettings').conflict, true);
  assert.equal(statuses.find((s) => s.action === 'toggleTelemetry').conflict, true);
  assert.equal(statuses.find((s) => s.action === 'toggleClickThrough').conflict, false);
  console.log('  PASS: 保留键静态拦截、内部重键检测与外部软件占用检测全部正常');

  console.log('=== 3b. 测试极保守草稿文件沙箱、二进制拦截、浏览器白名单与视觉自动借用 ===');
  const sampleCodePath = path.join(tmpDir, 'demo.ts');
  const sampleBinPath = path.join(tmpDir, 'pic.png');
  const draftsDir = path.join(tmpDir, 'drafts');
  await fs.writeFile(sampleCodePath, 'export const hello = "world";\n', 'utf-8');
  await fs.writeFile(sampleBinPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

  const readOk = await readAuthorizedFile(sampleCodePath, [tmpDir], draftsDir);
  assert.equal(readOk.ok, true);
  assert.match(readOk.content, /hello/);

  const readBinBlocked = await readAuthorizedFile(sampleBinPath, [tmpDir], draftsDir);
  assert.equal(readBinBlocked.ok, false);
  assert.equal(readBinBlocked.isBinary, true);

  const readOutsideBlocked = await readAuthorizedFile(
    path.join(os.tmpdir(), 'outside-secret.txt'),
    [tmpDir],
    draftsDir
  );
  assert.equal(readOutsideBlocked.ok, false);

  const draftRes = await writeIsolatedDraftFile({
    fileName: 'demo.ts',
    content: 'export const hello = "updated";\n',
    sourcePath: sampleCodePath,
    draftsDir,
    drivers: toolCtx.desktopLaunchDrivers,
    autoOpenVsCode: false
  });
  assert.equal(draftRes.ok, true);
  assert.ok(draftRes.draftPath.startsWith(path.resolve(draftsDir)));
  // Verify original file is untouched!
  const origAfter = await fs.readFile(sampleCodePath, 'utf-8');
  assert.equal(origAfter, 'export const hello = "world";\n');

  const draftBinBlocked = await writeIsolatedDraftFile({
    fileName: 'evil.exe',
    content: 'bad',
    draftsDir,
    drivers: toolCtx.desktopLaunchDrivers,
    autoOpenVsCode: false
  });
  assert.equal(draftBinBlocked.ok, false);

  const allowedHosts = extractAllowedBrowserHosts(baseConfig);
  assert.equal(isHostWhitelisted('localhost', allowedHosts), true);
  assert.equal(isHostWhitelisted('127.0.0.1', allowedHosts), true);
  assert.equal(isHostWhitelisted('github.com', allowedHosts), true);
  assert.equal(isHostWhitelisted('docs.github.com', allowedHosts), true);
  assert.equal(isHostWhitelisted('untrusted-site.example', allowedHosts), false);

  const borrowedVision = resolveVisionEndpoint(baseConfig);
  assert.equal(borrowedVision.model, 'deepseek-flash');
  assert.equal(borrowedVision.borrowedProfileName, 'DeepSeek Flash');

  const mdReport = await writeDiagnosisMarkdownReport({
    prompt: '帮我分析这个报错',
    analysisText: '详细排查步骤：1. 关闭重复进程；2. 检查注册表路径；3. 重启客户端。',
    modelName: 'deepseek-flash',
    workspaceDir: tmpDir,
    draftsDir,
    kindLabel: '屏幕报错解析'
  });
  assert.ok(mdReport.reportPath.includes('DragonPet-Reports'));
  assert.ok(mdReport.reportFileName.endsWith('.md'));
  const mdBody = await fs.readFile(mdReport.reportPath, 'utf-8');
  assert.match(mdBody, /屏幕报错解析报告/);
  console.log('  PASS: 草稿沙箱永不覆写原文件、二进制拦截、浏览器域名白名单、视觉借用与 .md 报告生成全部通过');

  console.log('=== 4. 测试 Native Function Calling 多轮 ReAct 闭环 ===');
  let nativeStep = 0;
  const nativeServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      res.setHeader('Content-Type', 'application/json');
      if (nativeStep === 0) {
        nativeStep++;
        assert.ok(Array.isArray(parsed.tools) && parsed.tools.length >= 10);
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_sys_1',
                      type: 'function',
                      function: { name: 'get_system_status', arguments: '{}' }
                    }
                  ]
                }
              }
            ]
          })
        );
      } else {
        const toolMsg = parsed.messages.find((m) => m.role === 'tool');
        assert.ok(toolMsg && toolMsg.name === 'get_system_status');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '我刚帮你看了下，电脑状态很健康哦！[mood:happy]'
                }
              }
            ]
          })
        );
      }
    });
  });

  await new Promise((r) => nativeServer.listen(0, '127.0.0.1', r));
  const nativePort = nativeServer.address().port;
  const nativeCfg = makeConfig(`http://127.0.0.1:${nativePort}/v1`, 'auto', tmpDir);

  const nativeReply = await runAgentChat({
    config: nativeCfg,
    mod: mockMod,
    history: [],
    userText: '帮我看看电脑卡不卡？',
    registry,
    toolCtx: { ...toolCtx, config: nativeCfg }
  });
  assert.equal(nativeReply.mood, 'happy');
  assert.equal(nativeReply.toolModeUsed, 'native');
  assert.equal(nativeReply.toolCalls.length, 1);
  nativeServer.close();
  console.log('  PASS: Native Function Calling ReAct 闭环正常');

  console.log('=== 5. 测试 Auto -> Prompt-Fallback 自动降级协议 ===');
  let fbStep = 0;
  const fallbackServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      if (parsed.tools) {
        res.statusCode = 400;
        res.end('{"error":"This local llama server does not support tools parameter"}');
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      if (fbStep === 0) {
        fbStep++;
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: '[tool:read_clipboard]{}' } }]
          })
        );
      } else {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '这是 JS 空引用报错，调用 map 前检查下数组是不是 undefined 哦~[mood:proud]'
                }
              }
            ]
          })
        );
      }
    });
  });

  await new Promise((r) => fallbackServer.listen(0, '127.0.0.1', r));
  const fbPort = fallbackServer.address().port;
  const fbCfg = makeConfig(`http://127.0.0.1:${fbPort}/v1`, 'auto', tmpDir);

  const fbReply = await runAgentChat({
    config: fbCfg,
    mod: mockMod,
    history: [],
    userText: '帮我看看刚复制的报错',
    registry,
    toolCtx: { ...toolCtx, config: fbCfg }
  });
  assert.equal(fbReply.toolModeUsed, 'prompt-fallback');
  assert.equal(fbReply.mood, 'proud');
  assert.equal(fbReply.toolCalls.length, 1);
  fallbackServer.close();
  console.log('  PASS: Auto 自动降级 Prompt-Fallback 协议正常');

  console.log('=== 6. 测试外部任意路径 Skills 扫描、read_skill 工具、/skill-name 直调与对话持久化 ===');
  const customSkillsDir = path.join(tmpDir, 'custom-skills');
  const grillDir = path.join(customSkillsDir, 'grill-me');
  await fs.mkdir(grillDir, { recursive: true });
  await fs.writeFile(
    path.join(grillDir, 'SKILL.md'),
    `---\nname: grill-me\ndescription: 严格追问用户的方案细节，直到每个分支都有明确结论。\n---\n\n# Grill Me Protocol\n请每次只问一个直击要害的问题，并给出你的推荐选项。`,
    'utf-8'
  );
  await fs.writeFile(
    path.join(customSkillsDir, 'code-review.md'),
    `---\nname: code-review\ndescription: 快速审查代码安全性与边界条件。\n---\n\n请按安全、性能、可维护性三点输出审查意见。`,
    'utf-8'
  );

  const skillManager = new SkillManager();
  const scannedSkills = await skillManager.scan([customSkillsDir], [], '');
  assert.equal(scannedSkills.length, 2);
  assert.ok(scannedSkills.some((s) => s.name === 'grill-me'));
  assert.ok(scannedSkills.some((s) => s.name === 'code-review'));

  const readSkillRes = await registry.executeTool(
    'read_skill',
    { name: 'grill-me' },
    'native',
    { ...toolCtx, skillManager }
  );
  assert.equal(readSkillRes.trace.ok, true);
  assert.match(readSkillRes.payload.instructions, /Grill Me Protocol/);

  // Test direct /grill-me slash invocation inside runAgentChat
  let capturedSystemMsg = '';
  const skillServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      capturedSystemMsg = parsed.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n');
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '好的，我先追问第一个问题：目标用户是谁？[mood:curious]'
              }
            }
          ]
        })
      );
    });
  });
  await new Promise((r) => skillServer.listen(0, '127.0.0.1', r));
  const skillPort = skillServer.address().port;
  const skillCfg = makeConfig(`http://127.0.0.1:${skillPort}/v1`, 'auto', tmpDir);

  const skillReply = await runAgentChat({
    config: skillCfg,
    mod: mockMod,
    history: [],
    userText: '/grill-me 帮我审视我的毕业设计架构',
    registry,
    toolCtx: { ...toolCtx, config: skillCfg, skillManager }
  });
  assert.equal(skillReply.skillUsed, 'grill-me');
  assert.match(capturedSystemMsg, /Grill Me Protocol/);
  skillServer.close();

  // Test ConversationManager persistence
  const convManager = new ConversationManager(path.join(tmpDir, 'conversations.json'));
  await convManager.load();
  await convManager.upsert({
    id: 'conv-test-1',
    title: '毕业设计架构追问',
    workspaceDir: tmpDir,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [{ id: 'm1', role: 'user', content: '/grill-me 测试', timestamp: Date.now() }]
  });
  const convReload = new ConversationManager(path.join(tmpDir, 'conversations.json'));
  const loadedConvs = await convReload.load();
  assert.equal(loadedConvs.length, 1);
  assert.equal(loadedConvs[0].title, '毕业设计架构追问');

  await fs.rm(tmpDir, { recursive: true, force: true });
  console.log('  PASS: 外部任意路径 Skills 扫描、/skill-name 直调、read_skill 与对话持久化全部通过');

  console.log('\n🎉 全部桌面 AI Agent（含 Skills、工作台对话持久化、记忆、安全白名单、防冲突快捷键）核心测试通过！');
}

runTests().catch((err) => {
  console.error('测试失败:', err);
  process.exit(1);
});
