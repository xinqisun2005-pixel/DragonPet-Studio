import { contextBridge, ipcRenderer } from 'electron';
import {
  AgentDashboardPayload,
  AgentProactiveEvent,
  AgentStatusEvent,
  AppConfig,
  ChatMessage,
  ChatStreamEvent,
  ConversationSession,
  LocalModelEntry,
  LocalServerStatus,
  MemoryCategory,
  OpenCodeStatus,
  PendingPermissionRequest,
  PetAPI,
  ScreenCaptureResult,
  StateUpdatePayload
} from '../shared/types';

const petAPI: PetAPI = {
  getInitData: () => ipcRenderer.invoke('pet:get-init-data'),
  updateConfig: (patch: Partial<AppConfig>) =>
    ipcRenderer.invoke('pet:update-config', patch),
  reloadMods: () => ipcRenderer.invoke('pet:reload-mods'),
  openModsFolder: () => ipcRenderer.invoke('pet:open-mods-folder'),
  pickModsFolder: () => ipcRenderer.invoke('pet:pick-mods-folder'),
  openSettings: () => ipcRenderer.invoke('pet:open-settings'),
  showContextMenu: () => ipcRenderer.invoke('pet:show-context-menu'),

  setIgnoreMouseEvents: (ignore: boolean) =>
    ipcRenderer.send('pet:set-ignore-mouse', ignore),
  setWindowPosition: (x: number, y: number) =>
    ipcRenderer.send('pet:set-window-position', x, y),
  saveWindowPosition: (x: number, y: number) =>
    ipcRenderer.send('pet:save-window-position', x, y),
  getWindowBounds: () => ipcRenderer.invoke('pet:get-window-bounds'),
  getDisplayWorkArea: () => ipcRenderer.invoke('pet:get-display-work-area'),

  chat: (
    history: ChatMessage[],
    userText: string,
    attachedFilePaths?: string[],
    conversationId?: string
  ) => ipcRenderer.invoke('pet:chat', history, userText, attachedFilePaths, conversationId),
  chatWithImage: (
    history: ChatMessage[],
    userText: string,
    imageDataUrl: string,
    conversationId?: string
  ) => ipcRenderer.invoke('pet:chat-with-image', history, userText, imageDataUrl, conversationId),
  getOpenCodeStatus: () => ipcRenderer.invoke('pet:get-opencode-status'),
  restartOpenCode: () => ipcRenderer.invoke('pet:restart-opencode'),
  replyPermission: (
    sessionID: string,
    requestID: string,
    decision: 'once' | 'always' | 'reject',
    message?: string
  ) => ipcRenderer.invoke('pet:reply-permission', sessionID, requestID, decision, message),
  onOpenCodeStatus: (cb: (status: OpenCodeStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: OpenCodeStatus) => cb(status);
    ipcRenderer.on('pet:opencode-status', listener);
    return () => ipcRenderer.removeListener('pet:opencode-status', listener);
  },
  onPermissionAsked: (cb: (req: PendingPermissionRequest) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, req: PendingPermissionRequest) =>
      cb(req);
    ipcRenderer.on('pet:permission-asked', listener);
    return () => ipcRenderer.removeListener('pet:permission-asked', listener);
  },
  onPermissionReplied: (
    cb: (ev: { sessionID: string; requestID: string; reply: string }) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      ev: { sessionID: string; requestID: string; reply: string }
    ) => cb(ev);
    ipcRenderer.on('pet:permission-replied', listener);
    return () => ipcRenderer.removeListener('pet:permission-replied', listener);
  },
  onChatStream: (cb: (ev: ChatStreamEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, ev: ChatStreamEvent) => cb(ev);
    ipcRenderer.on('pet:chat-stream', listener);
    return () => ipcRenderer.removeListener('pet:chat-stream', listener);
  },
  transcribeAudio: (audioBuffer: ArrayBuffer, mimeType: string) =>
    ipcRenderer.invoke('pet:transcribe-audio', audioBuffer, mimeType),
  getLocalAsrStatus: () => ipcRenderer.invoke('pet:get-local-asr-status'),
  captureFullScreen: () => ipcRenderer.invoke('pet:capture-full-screen'),
  startRegionSnip: () => ipcRenderer.invoke('pet:start-region-snip'),
  submitSnipRect: (rect) => ipcRenderer.send('pet:submit-snip-rect', rect),
  pickDraftsDir: () => ipcRenderer.invoke('pet:pick-drafts-dir'),
  openDraftsFolder: () => ipcRenderer.invoke('pet:open-drafts-folder'),
  pickWorkspaceDir: () => ipcRenderer.invoke('pet:pick-workspace-dir'),
  pickContextFiles: () => ipcRenderer.invoke('pet:pick-context-files'),
  readClipboardPreview: () => ipcRenderer.invoke('pet:read-clipboard-preview'),
  openFileInVsCode: (targetPath: string) =>
    ipcRenderer.invoke('pet:open-file-in-vscode', targetPath),
  openPathInExplorer: (targetPath: string) =>
    ipcRenderer.invoke('pet:open-path-in-explorer', targetPath),
  closeAutomationBrowser: () => ipcRenderer.invoke('pet:close-automation-browser'),
  listSkills: () => ipcRenderer.invoke('pet:list-skills'),
  reloadSkills: () => ipcRenderer.invoke('pet:reload-skills'),
  pickSkillsDir: () => ipcRenderer.invoke('pet:pick-skills-dir'),
  toggleSkillEnabled: (skillId: string, enabled: boolean) =>
    ipcRenderer.invoke('pet:toggle-skill', skillId, enabled),
  listConversations: () => ipcRenderer.invoke('pet:list-conversations'),
  saveConversation: (session: ConversationSession) =>
    ipcRenderer.invoke('pet:save-conversation', session),
  deleteConversation: (sessionId: string) =>
    ipcRenderer.invoke('pet:delete-conversation', sessionId),
  compactHistory: (history: ChatMessage[]) =>
    ipcRenderer.invoke('pet:compact-history', history),
  onScreenCaptured: (cb: (result: ScreenCaptureResult) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, res: ScreenCaptureResult) => cb(res);
    ipcRenderer.on('pet:screen-captured', listener);
    return () => ipcRenderer.removeListener('pet:screen-captured', listener);
  },
  testAiConnection: (baseUrl: string, apiKey?: string) =>
    ipcRenderer.invoke('pet:test-ai-connection', baseUrl, apiKey),
  probeLocalServices: () => ipcRenderer.invoke('pet:probe-local-services'),
  scanLocalModelsDir: () => ipcRenderer.invoke('pet:scan-local-models-dir'),
  pickLocalFile: (kind: 'model' | 'runner') =>
    ipcRenderer.invoke('pet:pick-local-file', kind),
  startLocalModel: (entry: LocalModelEntry) =>
    ipcRenderer.invoke('pet:start-local-model', entry),
  stopLocalModel: () => ipcRenderer.invoke('pet:stop-local-model'),
  getLocalServerStatus: () => ipcRenderer.invoke('pet:get-local-server-status'),
  onLocalServerStatus: (cb: (status: LocalServerStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: LocalServerStatus) =>
      cb(status);
    ipcRenderer.on('pet:local-server-status', listener);
    return () => ipcRenderer.removeListener('pet:local-server-status', listener);
  },

  onStateUpdated: (cb: (payload: StateUpdatePayload) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: StateUpdatePayload) =>
      cb(payload);
    ipcRenderer.on('pet:state-updated', listener);
    return () => ipcRenderer.removeListener('pet:state-updated', listener);
  },

  onTriggerBehavior: (cb: (behaviorId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => cb(id);
    ipcRenderer.on('pet:trigger-behavior', listener);
    return () => ipcRenderer.removeListener('pet:trigger-behavior', listener);
  },

  onFocusChat: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('pet:focus-chat', listener);
    return () => ipcRenderer.removeListener('pet:focus-chat', listener);
  },

  onToggleVoice: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('pet:toggle-voice', listener);
    return () => ipcRenderer.removeListener('pet:toggle-voice', listener);
  },

  getAgentDashboard: () => ipcRenderer.invoke('pet:get-agent-dashboard'),
  getSystemSnapshot: () => ipcRenderer.invoke('pet:get-system-snapshot'),
  cancelReminder: (reminderId: string) =>
    ipcRenderer.invoke('pet:cancel-reminder', reminderId),
  clearAgentTraces: () => ipcRenderer.invoke('pet:clear-agent-traces'),
  addMemory: (content: string, category: MemoryCategory, importance = 3) =>
    ipcRenderer.invoke('pet:add-memory', content, category, importance),
  deleteMemory: (memoryId: string) => ipcRenderer.invoke('pet:delete-memory', memoryId),
  clearMemories: () => ipcRenderer.invoke('pet:clear-memories'),
  pickWhitelistApp: () => ipcRenderer.invoke('pet:pick-whitelist-app'),
  pickSearchDir: () => ipcRenderer.invoke('pet:pick-search-dir'),
  getShortcutStatuses: () => ipcRenderer.invoke('pet:get-shortcut-statuses'),
  resetDefaultShortcuts: () => ipcRenderer.invoke('pet:reset-default-shortcuts'),

  onAgentStatus: (cb: (event: AgentStatusEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, ev: AgentStatusEvent) => cb(ev);
    ipcRenderer.on('pet:agent-status', listener);
    return () => ipcRenderer.removeListener('pet:agent-status', listener);
  },

  onAgentProactive: (cb: (event: AgentProactiveEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, ev: AgentProactiveEvent) => cb(ev);
    ipcRenderer.on('pet:agent-proactive', listener);
    return () => ipcRenderer.removeListener('pet:agent-proactive', listener);
  },

  onAgentDashboardUpdated: (cb: (payload: AgentDashboardPayload) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: AgentDashboardPayload) =>
      cb(payload);
    ipcRenderer.on('pet:agent-dashboard-updated', listener);
    return () => ipcRenderer.removeListener('pet:agent-dashboard-updated', listener);
  },

  onQuickPrompt: (cb: (promptText: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, promptText: string) => cb(promptText);
    ipcRenderer.on('pet:quick-prompt', listener);
    return () => ipcRenderer.removeListener('pet:quick-prompt', listener);
  }
};

contextBridge.exposeInMainWorld('petAPI', petAPI);

