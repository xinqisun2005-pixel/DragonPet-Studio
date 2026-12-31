export type PetState =
  | 'idle'
  | 'walk'
  | 'dragged'
  | 'falling'
  | 'land'
  | 'pat'
  | 'bored'
  | 'sleep'
  | 'talk'
  | 'custom';

export type BehaviorMode = 'auto' | 'stay' | 'sleep';

export type MoodTag =
  | 'neutral'
  | 'happy'
  | 'shy'
  | 'proud'
  | 'sleepy'
  | 'surprised'
  | 'bored'
  | 'annoyed'
  | 'angry'
  | 'sad';

export interface ChromaKeyConfig {
  enabled: boolean;
  /** Hex color like #00FF00 */
  color: string;
  /** Euclidean RGB distance threshold (0-255), typical 65-110 */
  tolerance: number;
  /** Soft edge feather range beyond tolerance */
  feather?: number;
}

export interface SpritesheetSpec {
  /** Path relative to mod root, e.g. "spritesheet/待机呼吸休闲.webp" */
  src: string;
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
  frameCount: number;
}

export interface SpriteAnimationDef {
  /** Paths relative to mod root for individual frame sequences */
  frames?: string[];
  /** Grid spritesheet definition (used by aboutme-pets & large packs) */
  spritesheet?: SpritesheetSpec;
  fps: number;
  loop?: boolean;
  /** Horizontal flip when walking left if sprite faces right (or vice versa) */
  flipWhenLeft?: boolean;
  /** Optional audio path relative to mod root */
  audio?: string;
}

export interface ModManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  renderType: 'sprites' | 'live2d';
  width: number;
  height: number;
  attribution?: string;
}

export interface ModCharacterConfig {
  defaultFacing: 'left' | 'right';
  chromaKey?: ChromaKeyConfig;
  animations: Partial<Record<PetState, SpriteAnimationDef>> & {
    idle: SpriteAnimationDef;
  };
  /** Optional named animations for custom preset behaviors */
  customAnimations?: Record<string, SpriteAnimationDef>;
  /** Optional pool of customAnimations keys to rotate/randomize per state */
  stateVariants?: Partial<Record<PetState, string[]>>;
  /** Idle ms before switching to bored state when untouched */
  idleToBoredMs?: number;
  /** Idle ms before entering sleep/patrol progression when untouched */
  idleToSleepMs?: number;
  /** Horizontal walk/glide speed in px/sec */
  walkSpeedPx?: number;
}

export interface PresetBehavior {
  id: string;
  label: string;
  category?: string;
  state: PetState;
  customAnimKey?: string;
  durationMs?: number;
  line?: string;
  mood?: MoodTag;
}

export interface ModPersonaConfig {
  displayName: string;
  systemPrompt: string;
  greeting: string;
  randomLines: string[];
  dragLines: string[];
  patLines: string[];
  sleepLines: string[];
  aiActionIds?: string[];
  moodMap?: Partial<Record<MoodTag, PetState>>;
  /** Optional direct animation keys per AI mood tag */
  moodAnimations?: Partial<Record<MoodTag, string[]>>;
}

export interface LoadedMod {
  manifest: ModManifest;
  character: ModCharacterConfig;
  persona: ModPersonaConfig;
  behaviors: PresetBehavior[];
  /** Base protocol URL, e.g. pet-mod://gpt-dragon-girl */
  baseUrl: string;
  isBuiltin: boolean;
}

export interface AIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  historyTurns: number;
  /** Adds structured mood-tag & concise reply guardrails for weaker/cheap models */
  weakModelGuardrails: boolean;
}

export interface AIModelProfile {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  weakModelGuardrails?: boolean;
}

export type ASRProviderType = 'local-offline' | 'whisper-api';

export interface ASRConfig {
  enabled: boolean;
  provider: ASRProviderType;
  baseUrl: string;
  apiKey: string;
  model: string;
  language: string;
}

export interface LocalAsrStatus {
  ready: boolean;
  modelDir: string;
  engine: string;
  message: string;
}

export interface ScreenCaptureResult {
  dataUrl: string;
  width: number;
  height: number;
  mode: 'fullscreen' | 'region';
  timestamp: number;
}

export type LocalRuntimeType =
  | 'koboldcpp'
  | 'ollama'
  | 'lmstudio'
  | 'llamacpp'
  | 'openai-api';

export interface LocalModelEntry {
  id: string;
  name: string;
  runtime: LocalRuntimeType;
  baseUrl: string;
  model: string;
  apiKey?: string;
  executablePath?: string;
  modelFilePath?: string;
  launchArgs?: string;
}

export interface LocalServerStatus {
  running: boolean;
  starting: boolean;
  entryId: string | null;
  baseUrl: string | null;
  pid: number | null;
  message?: string;
}

export interface ProbeEndpointResult {
  ok: boolean;
  baseUrl: string;
  models: string[];
  latencyMs: number;
  error?: string;
}

export type AgentToolName =
  | 'create_reminder'
  | 'list_reminders'
  | 'cancel_reminder'
  | 'get_system_status'
  | 'read_clipboard'
  | 'get_current_time'
  | 'get_weather'
  | 'save_memory'
  | 'search_memory'
  | 'delete_memory'
  | 'open_app_or_url'
  | 'search_local_files'
  | 'capture_screen'
  | 'read_local_file'
  | 'write_draft_file'
  | 'open_in_vscode'
  | 'browser_open_url'
  | 'browser_inspect_page'
  | 'browser_click_or_fill'
  | 'browser_screenshot'
  | 'read_skill'
  | (string & {});

export type AgentEngineType = 'opencode' | 'legacy';

export type SecurityMode = 'workspace-approval' | 'conservative-draft';

export interface OpenCodeStatus {
  running: boolean;
  starting: boolean;
  version: string | null;
  baseUrl: string | null;
  pid: number | null;
  workspaceDir: string;
  securityMode: SecurityMode;
  activePluginLoaded: boolean;
  loadedSkillsCount: number;
  message: string;
}

export interface PendingPermissionRequest {
  requestID: string;
  sessionID: string;
  action: string;
  resources: string[];
  message?: string;
  metadata?: Record<string, unknown>;
  createdAt: number;
}

export interface ChatStreamEvent {
  sessionID: string;
  kind: 'delta' | 'tool_start' | 'tool_done' | 'skill' | 'done' | 'error';
  text?: string;
  toolName?: string;
  summary?: string;
  ok?: boolean;
  skillName?: string;
}

export type AgentToolCallingMode = 'auto' | 'native' | 'prompt-fallback';

export type BrowserEngineType = 'edge' | 'chrome';

export interface AgentToolPermissions {
  reminders: boolean;
  systemMonitor: boolean;
  clipboard: boolean;
  webInfo: boolean;
  memory: boolean;
  desktopAction: boolean;
  screenVision: boolean;
  fileWorkspace: boolean;
  browserAutomation: boolean;
  skills: boolean;
}

export interface SkillEntry {
  id: string;
  name: string;
  description: string;
  filePath: string;
  rootDir: string;
  enabled: boolean;
}

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  mood?: MoodTag;
  toolCalls?: AgentToolTraceEntry[];
  toolModeUsed?: 'native' | 'prompt-fallback' | 'none';
  latencyMs?: number;
  reportPath?: string;
  reportFileName?: string;
  attachedFiles?: string[];
  skillUsed?: string;
}

export interface ConversationSession {
  id: string;
  title: string;
  workspaceDir?: string;
  createdAt: number;
  updatedAt: number;
  messages: ConversationMessage[];
}

export type MemoryCategory = 'profile' | 'preference' | 'note';

export interface MemoryEntry {
  id: string;
  content: string;
  category: MemoryCategory;
  tags: string[];
  importance: number; // 1-5
  createdAt: number;
  updatedAt: number;
}

export interface WhitelistEntry {
  id: string;
  name: string;
  aliases: string[];
  kind: 'app' | 'url';
  target: string;
  enabled: boolean;
}

export type ShortcutActionId =
  | 'toggleChat'
  | 'toggleVoice'
  | 'captureScreen'
  | 'snipScreen'
  | 'clipboardAssist'
  | 'openSettings'
  | 'toggleTelemetry'
  | 'toggleClickThrough';

export interface ShortcutBindingConfig {
  toggleChat: string;
  toggleVoice: string;
  captureScreen: string;
  snipScreen: string;
  clipboardAssist: string;
  openSettings: string;
  toggleTelemetry: string;
  toggleClickThrough: string;
}

export interface ShortcutStatusItem {
  action: ShortcutActionId;
  label: string;
  accelerator: string;
  registered: boolean;
  conflict: boolean;
  message: string;
}

export interface AgentProactiveCareConfig {
  enabled: boolean;
  checkIntervalSec: number;
  cpuThresholdPercent: number;
  memoryThresholdPercent: number;
  lateNightHour: number;
  cooldownMinutes: number;
}

export interface AgentConfig {
  enabled: boolean;
  engine: AgentEngineType;
  securityMode: SecurityMode;
  toolCallingMode: AgentToolCallingMode;
  maxToolSteps: number;
  ttsEnabled: boolean;
  showSystemOverlay: boolean;
  defaultCity: string;
  tools: AgentToolPermissions;
  proactiveCare: AgentProactiveCareConfig;
  appWhitelist: WhitelistEntry[];
  allowedSearchDirs: string[];
  activeWorkspaceDir: string;
  draftsDir: string;
  skillsDirs: string[];
  disabledSkillIds: string[];
  browserEngine: BrowserEngineType;
  shortcuts: ShortcutBindingConfig;
}

export interface ReminderItem {
  id: string;
  title: string;
  kind: 'reminder' | 'pomodoro';
  createdAt: number;
  triggerAt: number;
  status: 'pending' | 'fired' | 'cancelled';
  firedAt?: number;
}

export interface SystemSnapshot {
  cpuPercent: number;
  memoryUsedPercent: number;
  memoryUsedGb: number;
  memoryTotalGb: number;
  uptimeHours: number;
  platform: string;
  cpuModel: string;
  cpuCores: number;
  localTime: string;
  hour: number;
  sampledAt: number;
}

export interface AgentToolTraceEntry {
  id: string;
  timestamp: number;
  toolName: AgentToolName;
  mode: 'native' | 'prompt-fallback';
  args: Record<string, unknown>;
  ok: boolean;
  resultSummary: string;
  durationMs: number;
}

export interface AgentStatusEvent {
  phase: 'thinking' | 'tool_start' | 'tool_done' | 'done';
  toolName?: AgentToolName;
  label: string;
}

export interface AgentProactiveEvent {
  id: string;
  source: 'reminder' | 'pomodoro' | 'system_cpu' | 'system_memory' | 'late_night';
  text: string;
  mood: MoodTag;
  action?: string;
  speakTts?: boolean;
  timestamp: number;
}

export interface AgentDashboardPayload {
  reminders: ReminderItem[];
  traces: AgentToolTraceEntry[];
  memories: MemoryEntry[];
  skills: SkillEntry[];
  shortcutStatuses: ShortcutStatusItem[];
  systemSnapshot: SystemSnapshot;
  openCodeStatus?: OpenCodeStatus;
  pendingPermissions?: PendingPermissionRequest[];
}

export interface AppConfig {
  configVersion?: number;
  activeModId: string;
  customModsDir?: string;
  alwaysOnTop: boolean;
  clickThroughLocked: boolean;
  behaviorMode: BehaviorMode;
  scale: number;
  autoChatterEnabled: boolean;
  autoChatterIntervalSec: number;
  windowX?: number;
  windowY?: number;
  ai: AIConfig;
  aiProfiles?: AIModelProfile[];
  activeAiProfileId?: string;
  asr: ASRConfig;
  agent: AgentConfig;
  localModels?: LocalModelEntry[];
  activeLocalModelId?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

export interface AttachedContextFile {
  id: string;
  name: string;
  path: string;
  kind: 'text' | 'image' | 'binary';
  preview?: string;
  sizeBytes?: number;
}

export interface ChatReply {
  text: string;
  mood: MoodTag;
  action?: string;
  raw?: string;
  toolCalls?: AgentToolTraceEntry[];
  toolModeUsed?: 'native' | 'prompt-fallback' | 'none';
  latencyMs?: number;
  reportPath?: string;
  reportFileName?: string;
  skillUsed?: string;
}

export interface DisplayWorkArea {
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
}

export interface PlatformInfo {
  platform: 'win32' | 'darwin' | 'linux' | string;
  isWayland: boolean;
  modsDir: string;
  externalModsDirs: string[];
}

export interface InitPayload {
  config: AppConfig;
  mods: LoadedMod[];
  display: DisplayWorkArea;
  platformInfo: PlatformInfo;
}

export interface StateUpdatePayload {
  config: AppConfig;
  mods: LoadedMod[];
}

export interface PetAPI {
  getInitData: () => Promise<InitPayload>;
  updateConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>;
  reloadMods: () => Promise<LoadedMod[]>;
  openModsFolder: () => Promise<string>;
  pickModsFolder: () => Promise<string | null>;
  openSettings: () => Promise<void>;
  showContextMenu: () => Promise<void>;
  setIgnoreMouseEvents: (ignore: boolean) => void;
  setWindowPosition: (x: number, y: number) => void;
  saveWindowPosition: (x: number, y: number) => void;
  getWindowBounds: () => Promise<{ x: number; y: number; width: number; height: number }>;
  getDisplayWorkArea: () => Promise<DisplayWorkArea>;
  chat: (
    history: ChatMessage[],
    userText: string,
    attachedFilePaths?: string[],
    conversationId?: string
  ) => Promise<ChatReply>;
  chatWithImage: (
    history: ChatMessage[],
    userText: string,
    imageDataUrl: string,
    conversationId?: string
  ) => Promise<ChatReply>;
  getOpenCodeStatus: () => Promise<OpenCodeStatus>;
  restartOpenCode: () => Promise<OpenCodeStatus>;
  replyPermission: (
    sessionID: string,
    requestID: string,
    decision: 'once' | 'always' | 'reject',
    message?: string
  ) => Promise<void>;
  onOpenCodeStatus: (cb: (status: OpenCodeStatus) => void) => () => void;
  onPermissionAsked: (cb: (req: PendingPermissionRequest) => void) => () => void;
  onPermissionReplied: (
    cb: (ev: { sessionID: string; requestID: string; reply: string }) => void
  ) => () => void;
  onChatStream: (cb: (ev: ChatStreamEvent) => void) => () => void;
  transcribeAudio: (audioBuffer: ArrayBuffer, mimeType: string) => Promise<string>;
  getLocalAsrStatus: () => Promise<LocalAsrStatus>;
  captureFullScreen: () => Promise<ScreenCaptureResult>;
  startRegionSnip: () => Promise<ScreenCaptureResult | null>;
  submitSnipRect: (
    rect: { x: number; y: number; width: number; height: number } | null
  ) => void;
  pickDraftsDir: () => Promise<string | null>;
  openDraftsFolder: () => Promise<string>;
  pickWorkspaceDir: () => Promise<string | null>;
  pickContextFiles: () => Promise<AttachedContextFile[]>;
  readClipboardPreview: () => Promise<string>;
  openFileInVsCode: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  openPathInExplorer: (targetPath: string) => Promise<void>;
  closeAutomationBrowser: () => Promise<void>;
  listSkills: () => Promise<SkillEntry[]>;
  reloadSkills: () => Promise<SkillEntry[]>;
  pickSkillsDir: () => Promise<string | null>;
  toggleSkillEnabled: (skillId: string, enabled: boolean) => Promise<SkillEntry[]>;
  listConversations: () => Promise<ConversationSession[]>;
  saveConversation: (session: ConversationSession) => Promise<ConversationSession[]>;
  deleteConversation: (sessionId: string) => Promise<ConversationSession[]>;
  compactHistory: (history: ChatMessage[]) => Promise<string>;
  onScreenCaptured: (cb: (result: ScreenCaptureResult) => void) => () => void;
  testAiConnection: (baseUrl: string, apiKey?: string) => Promise<ProbeEndpointResult>;
  probeLocalServices: () => Promise<ProbeEndpointResult[]>;
  scanLocalModelsDir: () => Promise<LocalModelEntry[]>;
  pickLocalFile: (kind: 'model' | 'runner') => Promise<string | null>;
  startLocalModel: (entry: LocalModelEntry) => Promise<LocalServerStatus>;
  stopLocalModel: () => Promise<LocalServerStatus>;
  getLocalServerStatus: () => Promise<LocalServerStatus>;
  onLocalServerStatus: (cb: (status: LocalServerStatus) => void) => () => void;
  onStateUpdated: (cb: (payload: StateUpdatePayload) => void) => () => void;
  onTriggerBehavior: (cb: (behaviorId: string) => void) => () => void;
  onFocusChat: (cb: () => void) => () => void;
  onToggleVoice: (cb: () => void) => () => void;
  getAgentDashboard: () => Promise<AgentDashboardPayload>;
  getSystemSnapshot: () => Promise<SystemSnapshot>;
  cancelReminder: (reminderId: string) => Promise<boolean>;
  clearAgentTraces: () => Promise<void>;
  addMemory: (
    content: string,
    category: MemoryCategory,
    importance?: number
  ) => Promise<MemoryEntry>;
  deleteMemory: (memoryId: string) => Promise<boolean>;
  clearMemories: () => Promise<void>;
  pickWhitelistApp: () => Promise<string | null>;
  pickSearchDir: () => Promise<string | null>;
  getShortcutStatuses: () => Promise<ShortcutStatusItem[]>;
  resetDefaultShortcuts: () => Promise<AppConfig>;
  onAgentStatus: (cb: (event: AgentStatusEvent) => void) => () => void;
  onAgentProactive: (cb: (event: AgentProactiveEvent) => void) => () => void;
  onAgentDashboardUpdated: (cb: (payload: AgentDashboardPayload) => void) => () => void;
  onQuickPrompt: (cb: (promptText: string) => void) => () => void;
}
