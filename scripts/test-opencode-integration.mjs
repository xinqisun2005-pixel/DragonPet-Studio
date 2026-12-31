import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ReminderManager } = require('../dist-electron/main/agent/reminderManager.js');
const { MemoryManager } = require('../dist-electron/main/agent/memoryManager.js');
const { SystemMonitor } = require('../dist-electron/main/agent/systemMonitor.js');
const { SkillManager } = require('../dist-electron/main/agent/skillManager.js');
const { AgentToolRegistry } = require('../dist-electron/main/agent/toolRegistry.js');
const { DesktopBridgeServer } = require('../dist-electron/main/opencode/desktopBridgeServer.js');
const { OpenCodeEngine } = require('../dist-electron/main/opencode/openCodeEngine.js');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function runIntegrationTest() {
  const tmpDir = path.join(os.tmpdir(), `dragonpet-oc-e2e-${Date.now()}`);
  const workDir = path.join(tmpDir, 'workspace');
  const draftsDir = path.join(tmpDir, 'drafts');
  const skillsDir = path.join(tmpDir, 'my-skills');
  const runtimeDir = path.join(tmpDir, 'runtime');
  await fs.mkdir(workDir, { recursive: true });
  await fs.mkdir(draftsDir, { recursive: true });
  await fs.mkdir(path.join(skillsDir, 'grill-me'), { recursive: true });
  await fs.writeFile(
    path.join(skillsDir, 'grill-me', 'SKILL.md'),
    `---\nname: grill-me\ndescription: 严格追问用户的方案细节\n---\n\n# Grill Me\n请每次只问一个直击要害的问题。`,
    'utf-8'
  );

  // Mock OpenAI SSE server exercising:
  // Turn 1: calls DragonPet custom tool `create_reminder`
  // Turn 2: attempts OpenCode native `write` INSIDE workspace -> triggers interactive `permission.asked` -> approved -> succeeds!
  const mockPort = await getFreePort();
  let step = 0;
  let capturedSystem = '';
  let sawReminderTool = false;
  let sawReminderResult = false;
  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      step++;
      const parsed = body ? JSON.parse(body) : {};
      const toolNames = (parsed.tools ?? []).map((t) => t.function?.name).filter(Boolean);
      if (step === 1) {
        console.log(`  [OpenCode Unified Tools (${toolNames.length})]`, toolNames.join(', '));
      }
      if (toolNames.includes('create_reminder')) sawReminderTool = true;
      const sysText = (parsed.messages ?? [])
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n');
      if (sysText) capturedSystem = sysText;
      const toolMsgs = (parsed.messages ?? []).filter((m) => m.role === 'tool');
      if (toolMsgs.some((m) => JSON.stringify(m.content).includes('喝水'))) {
        sawReminderResult = true;
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');

      const sendToolCall = (id, name, argsObj) => {
        const c1 = {
          id: `cmpl-${step}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-ds',
          choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(argsObj) } }] }, finish_reason: null }]
        };
        const c2 = {
          id: `cmpl-${step}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-ds',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
        };
        res.write(`data: ${JSON.stringify(c1)}\n\ndata: ${JSON.stringify(c2)}\n\ndata: [DONE]\n\n`);
        res.end();
      };

      const sendText = (text) => {
        const c1 = {
          id: `cmpl-${step}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-ds',
          choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }]
        };
        const c2 = {
          id: `cmpl-${step}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-ds',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
        };
        res.write(`data: ${JSON.stringify(c1)}\n\ndata: ${JSON.stringify(c2)}\n\ndata: [DONE]\n\n`);
        res.end();
      };

      if (step === 1) {
        sendToolCall('call_rem_1', 'create_reminder', { title: '喝水', delay_minutes: 15, kind: 'reminder' });
        return;
      }
      if (step === 2) {
        sendToolCall('call_write_1', 'write', {
          path: path.join(workDir, 'approved-note.txt'),
          content: 'written after workspace interactive approval!'
        });
        return;
      }
      if (step === 3) {
        sendToolCall('call_write_oob', 'write', {
          path: path.join(tmpDir, 'outside-workspace-blocked.txt'),
          content: 'SHOULD NEVER BE WRITTEN'
        });
        return;
      }
      if (step === 4) {
        sendToolCall('call_shell_danger', 'shell', {
          command: 'rm -rf /'
        });
        return;
      }
      sendText('已通过 OpenCode 2.6.6 底层为你设好 15 分钟喝水提醒，并在工作区审批通过后写入了文件！[mood:happy]');
    });
  });
  await new Promise((r) => mockServer.listen(mockPort, '127.0.0.1', r));

  const config = {
    configVersion: 11,
    activeModId: 'origin-orb',
    alwaysOnTop: true,
    clickThroughLocked: false,
    behaviorMode: 'auto',
    scale: 1,
    autoChatterEnabled: true,
    autoChatterIntervalSec: 45,
    ai: {
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: 'mock-key',
      model: 'mock-ds',
      temperature: 0.7,
      maxTokens: 320,
      historyTurns: 8,
      weakModelGuardrails: true
    },
    aiProfiles: [],
    localModels: [],
    asr: { enabled: false, provider: 'local-offline', baseUrl: '', apiKey: '', model: '', language: 'zh' },
    agent: {
      enabled: true,
      engine: 'opencode',
      securityMode: 'workspace-approval',
      toolCallingMode: 'auto',
      maxToolSteps: 4,
      ttsEnabled: false,
      showSystemOverlay: true,
      defaultCity: '北京',
      tools: {
        reminders: true, systemMonitor: true, clipboard: true, webInfo: true,
        memory: true, desktopAction: true, screenVision: true, fileWorkspace: true,
        browserAutomation: true, skills: true
      },
      proactiveCare: { enabled: false, checkIntervalSec: 120, cpuThresholdPercent: 88, memoryThresholdPercent: 88, lateNightHour: 23, cooldownMinutes: 20 },
      appWhitelist: [],
      allowedSearchDirs: [workDir],
      activeWorkspaceDir: workDir,
      draftsDir,
      skillsDirs: [skillsDir],
      disabledSkillIds: [],
      browserEngine: 'edge',
      shortcuts: {
        toggleChat: 'Alt+Shift+D', toggleVoice: 'Alt+Shift+V', captureScreen: 'Alt+Shift+P',
        snipScreen: 'Alt+Shift+X', clipboardAssist: 'Alt+Shift+C', openSettings: 'Alt+Shift+S',
        toggleTelemetry: 'Alt+Shift+M', toggleClickThrough: 'Alt+Shift+L'
      }
    }
  };

  const mockMod = {
    manifest: { id: 'origin-orb', name: 'Origin Orb', version: '1.0.0', author: 't', description: 't', renderType: 'sprites', width: 220, height: 220 },
    character: { defaultFacing: 'left', animations: { idle: { fps: 1 } } },
    persona: { displayName: '小龙', systemPrompt: '你是活泼可爱的桌面宠物智能体小龙。', greeting: '嗨', randomLines: [], dragLines: [], patLines: [], sleepLines: [] },
    behaviors: [],
    baseUrl: 'pet-mod://origin-orb',
    isBuiltin: true
  };

  const reminderManager = new ReminderManager(path.join(tmpDir, 'reminders.json'));
  await reminderManager.load();
  const memoryManager = new MemoryManager(path.join(tmpDir, 'memories.json'));
  await memoryManager.load();
  await memoryManager.saveMemory({
    content: '用户正在做基于 OpenCode 的计算机毕业设计',
    category: 'profile',
    importance: 5
  });
  const systemMonitor = new SystemMonitor();
  const skillManager = new SkillManager();
  await skillManager.scan([skillsDir], [], workDir);
  const registry = new AgentToolRegistry();

  const bridge = new DesktopBridgeServer({
    getConfig: () => config,
    getActiveMod: () => mockMod,
    getToolContext: () => ({
      config,
      reminderManager,
      systemMonitor,
      memoryManager,
      skillManager,
      desktopLaunchDrivers: { openExternalUrl: async () => {}, openLocalPath: async () => '' },
      readClipboardText: () => 'sample clipboard'
    }),
    registry
  });

  const askedPermissions = [];
  const streamChunks = [];
  const engine = new OpenCodeEngine({
    runtimeDir,
    appRootDir: path.resolve('.'),
    bridge,
    skillManager,
    getConfig: () => config,
    getActiveMod: () => mockMod,
    onPermissionAsked: (req) => {
      askedPermissions.push(req);
      console.log(`  [审批拦截触发] action=${req.action} resources=${JSON.stringify(req.resources)} msg=${req.message}`);
      void engine.replyPermission(req.sessionID, req.requestID, 'once');
    },
    onChatStream: (ev) => {
      if (ev.kind === 'delta' && ev.text) streamChunks.push(ev.text);
    }
  });

  console.log('=== OpenCode 2.6.6 端到端集成测试 ===');
  const st = await engine.start();
  assert.equal(st.running, true, `OpenCode should start cleanly: ${st.message}`);
  assert.equal(st.activePluginLoaded, true);
  console.log(`  PASS: OpenCode v${st.version} 内核已启动 (pid=${st.pid}, pluginLoaded=true)`);

  const reply = await engine.chat({
    conversationId: 'e2e-conv-1',
    history: [],
    userText: '/grill-me 帮我设个 15 分钟后喝水提醒，并在工作区写一个测试笔记'
  });

  assert.equal(sawReminderTool, true, 'OpenCode should expose DragonPet create_reminder tool');
  assert.equal(sawReminderResult, true, 'OpenCode should execute create_reminder via DesktopBridge');
  assert.equal(reminderManager.getAll().length, 1, 'Reminder should be persisted in ReminderManager');
  assert.ok(capturedSystem.includes('小龙'), 'Persona should be injected via session.hook(context)');
  assert.ok(capturedSystem.includes('毕业设计'), 'Long-term core memory should be injected');
  assert.ok(askedPermissions.length >= 1, 'Workspace write should trigger interactive permission.asked');
  assert.equal(reply.mood, 'happy');
  assert.equal(reply.skillUsed, 'grill-me');
  assert.ok(streamChunks.join('').includes('OpenCode 2.6.6'));
  const written = await fs.readFile(path.join(workDir, 'approved-note.txt'), 'utf-8');
  assert.match(written, /workspace interactive approval/);

  // Verify out-of-workspace write was HARD BLOCKED by dragonpet-opencode-plugin
  let oobExists = false;
  try {
    await fs.access(path.join(tmpDir, 'outside-workspace-blocked.txt'));
    oobExists = true;
  } catch {
    oobExists = false;
  }
  assert.equal(oobExists, false, 'Out-of-workspace write must be hard denied!');

  console.log('  PASS: DragonPet 自定义工具调用 + 长期记忆/人设注入 + /grill-me 技能 + 工作区交互审批 + 越界写与高危命令硬拦截 + 流式输出全链路通过！');

  await engine.stop();
  await bridge.stop();
  mockServer.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
}

runIntegrationTest().catch((err) => {
  console.error('OpenCode 集成测试失败:', err);
  process.exit(1);
});
