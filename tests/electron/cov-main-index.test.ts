// src/main/index.ts — the handlers, closures and callbacks the existing main-process suites
// register but never drive.
//
// Three kinds of target live here, and each is a different kind of risk:
//
//   1. Handlers nothing has ever invoked (`memory:prepare-codex-context`, `claude:trust-workspace`,
//      the whole `tokenSavings:*` family). These are registered, shipped, and completely unproven.
//   2. The error arms of handlers whose happy path IS covered. A catch that returns err() is the
//      difference between "the renderer shows a message" and "main throws into the IPC bridge and
//      the promise never settles", and it is exactly the arm that never runs in a green test.
//   3. Callbacks index.ts hands to a collaborator — the gateway prompt, the proxy ledger flush, the
//      remote-bridge readers, the workflow trigger deps. They are only reachable through the mock
//      that received them, so an ordinary test file cannot see them at all.
//
// Every assertion below pins a DECISION: which argument survived, which arm ran, what the guard
// refused to do. Nothing here asserts merely that a function was reached.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { homedir, tmpdir } from 'os'
import { join } from 'path'

// ---------------------------------------------------------------------------
// Hoisted spies — referenced from inside vi.mock factories
// ---------------------------------------------------------------------------
const M = vi.hoisted(() => ({
  // child_process / fs
  execSync: vi.fn(),
  execFileSync: vi.fn(),
  spawn: vi.fn(),
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(() => '{}'),
  writeFileSync: vi.fn(),
  unlinkSync: vi.fn(),
  fsUnlink: vi.fn(async () => {}),
  // electron dialog
  showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
  showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: undefined })),
  showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
  // electron powerSaveBlocker: an id per blocker, as Electron hands them out
  powerSaveStart: vi.fn(() => 42),
  powerSaveStop: vi.fn(),
  // electron Notification: every one built, so a test can read and click it
  notifications: [] as Array<{ opts: unknown; handlers: Record<string, () => void>; shown: number; closed: number }>,
  notificationSupported: vi.fn(() => true),
  // lifecycle collaborators
  initAutoUpdater: vi.fn(),
  startMcpServer: vi.fn(() => ({ id: 'mcp-server-handle' })),
  stopMcpServer: vi.fn(),
  // terminal
  spawnTerminal: vi.fn(),
  setTerminalPalette: vi.fn(),
  setAppMouseControl: vi.fn(),
  writeToTerminal: vi.fn(),
  noteTerminalWritten: vi.fn(),
  // The direct typing line (1.61.0): what the pty host hands main, and what main tells it back.
  hostInput: null as null | ((i: { kind: 'typed' | 'via-main'; key: number | null; id: string; data: string }) => void),
  ptyHostRouted: vi.fn(),
  ptyHostSync: vi.fn(),
  killTerminal: vi.fn(),
  killAll: vi.fn(),
  getTerminalSize: vi.fn(() => ({ cols: 80, rows: 24 })),
  detectAvailableShells: vi.fn(async () => [{ type: 'powershell', name: 'PowerShell', executable: 'pwsh.exe' }]),
  // aiSecurity sinks we drive into their failure arms
  appendAudit: vi.fn(async () => {}),
  recentAudit: vi.fn(async () => [] as unknown[]),
  clearAudit: vi.fn(async () => {}),
  aiGetSettings: vi.fn<() => any>(),
  // sensitive file watcher
  sensitiveCount: vi.fn(() => 0),
  sensitiveRecent: vi.fn(() => [] as unknown[]),
  // telemetry
  setTelemetryConsent: vi.fn(),
  getTelemetryConsent: vi.fn(() => ({ crash: false, usage: false, consentVersion: 0, needsReview: true })),
  recordTelemetryEvent: vi.fn(),
  recordUncleanExit: vi.fn(),
  // diagnostics (dynamic import inside the handler)
  collectDiagnostics: vi.fn(() => ({ os: 'win32', version: '1.0.0' })),
  // git
  safeGit: vi.fn(() => ''),
  // v1.47.1: every handler spawns git off the main thread, so safeGitAsync is the one production
  // reaches. It DELEGATES to safeGit by default so a test can still stub either name and get the
  // same single queue of answers; stubbing safeGitAsync directly overrides the delegation.
  safeGitAsync: vi.fn(async (...a: unknown[]) => (M.safeGit as unknown as (...x: unknown[]) => string)(...a)),
  // git hooks
  hookStatus: vi.fn(() => ({ installed: false })),
  installHooks: vi.fn(() => []),
  uninstallHooks: vi.fn(() => []),
  // import trust
  listImported: vi.fn(() => [] as unknown[]),
  revokeArtifact: vi.fn(() => true),
  // memory settings
  getPrimerLimit: vi.fn(() => 12),
  setPrimerLimit: vi.fn((v: number) => v),
  getVectorQuantize: vi.fn(() => false),
  setVectorQuantize: vi.fn((v: boolean) => v),
  getLearnFromConversations: vi.fn(() => true),
  setLearnFromConversations: vi.fn((v: boolean) => ({ learnFromConversations: v })),
  getIndexClaudeNotes: vi.fn(() => true),
  setIndexClaudeNotes: vi.fn((v: boolean) => v),
  getShareNotesAcrossProjects: vi.fn(() => false),
  setShareNotesAcrossProjects: vi.fn((v: boolean) => v),
  getDistillWithHaiku: vi.fn(() => false),
  setDistillWithHaiku: vi.fn((v: boolean) => ({ distillWithHaiku: v })),
  getRerankSearch: vi.fn<() => boolean>(() => true),
  setRerankSearch: vi.fn((v: unknown) => ({ rerankSearch: v !== false })),
  isAgentIntegrationGranted: vi.fn<(...a: unknown[]) => boolean>(() => true),
  // context pins
  listPins: vi.fn(() => [] as unknown[]),
  addPin: vi.fn(() => ({ id: 'pin-1' })),
  updatePin: vi.fn<(...a: unknown[]) => unknown>(() => ({ id: 'pin-1' })),
  removePin: vi.fn(() => true),
  clearPins: vi.fn(),
  // agent integration (v1.49.0): every write into an agent's config goes through the consent-gated
  // manager, so index.ts only WIRES it. These stubs stand in for the manager wholesale; its own
  // suites prove what it does with the arguments, this file proves which arguments it is handed.
  agentPaths: {
    home: '/scratch/home', userData: '/scratch/ud', claudeDir: '/scratch/home/.claude',
    claudeJson: '/scratch/home/.claude.json', codexHome: '/scratch/home/.codex', geminiDir: '/scratch/home/.gemini',
  },
  resolveAgentIntegrationPaths: vi.fn<(...a: unknown[]) => any>(() => M.agentPaths),
  bootAgentIntegration: vi.fn<(...a: unknown[]) => any>(() => ({ status: {}, changes: [] })),
  disconnectAgentIntegration: vi.fn<(...a: unknown[]) => any>(() => []),
  getAgentIntegrationStatus: vi.fn<(...a: unknown[]) => any>(() => ({ connected: true })),
  setAgentIntegration: vi.fn<(...a: unknown[]) => any>(() => ({ status: {}, changes: [] })),
  isFolderTrustAllowed: vi.fn<(...a: unknown[]) => boolean>(() => true),
  trustFolderForAgents: vi.fn<(...a: unknown[]) => any>(() => ({ changed: true, keys: ['/repo'] })),
  prepareCodexLaunch: vi.fn<(...a: unknown[]) => any>(() => ({ developerInstructions: 'DEV', approvals: 2 })),
  removeCodexHomeTrust: vi.fn<(...a: unknown[]) => any>(() => ({ changed: true })),
  conductorMcpConfig: vi.fn<(...a: unknown[]) => any>(() => ({ mcpServers: { termpolis: { type: 'stdio' } } })),
  codexHasTermpolisServer: vi.fn<(...a: unknown[]) => any>(() => true),
  // workspace trust
  isWorkspaceTrusted: vi.fn(() => true),
  trustWorkspace: vi.fn(),
  revokeWorkspaceTrust: vi.fn(),
  // headroom
  getHeadroomSettings: vi.fn<() => any>(),
  setHeadroomSettings: vi.fn((p: any) => ({ mode: 'balanced', prefixDecay: false, thinkingCap: 0, ...p })),
  saveSettingsToDisk: vi.fn(),
  saveLedgerToDisk: vi.fn(),
  loadSettingsFromDisk: vi.fn(),
  loadLedgerBaseFromDisk: vi.fn(),
  setLedgerFlush: vi.fn(),
  summarizeHeadroomSavings: vi.fn(() => ({ layer: 'mcp', savedTokens: 11 })),
  summarizeUnifiedSavings: vi.fn(() => ({ cumulative: { savedTokens: 42, requests: 3, outputTokens: 900 } })),
  outputEconomyReport: vi.fn(() => ({ verdict: 'no-effect' })),
  issueReceipt: vi.fn((cum: any, ts: number) => ({ cum, ts, sig: 'sig' })),
  checkReceipt: vi.fn(() => ({ valid: true })),
  renderReceiptMarkdown: vi.fn(() => '# receipt'),
  renderReceiptJson: vi.fn(() => '{"receipt":true}'),
  armForSession: vi.fn(() => 'control'),
  adaptSteeringMode: vi.fn((mode: any) => mode),
  steeringDirective: vi.fn((mode?: string) => `STEER:${mode}`),
  flushOutputEconomy: vi.fn(),
  buildInjectedInstruction: vi.fn(() => 'INSTRUCTION'),
  headroomRetrieveFull: vi.fn(() => ({ ok: true, text: 'full' })),
  setCcrDir: vi.fn(),
  ccrPut: vi.fn(),
  resolveWireMode: vi.fn(() => 'aggressive'),
  saveDepthCurveToDisk: vi.fn(),
  loadDepthCurveFromDisk: vi.fn(),
  depthOfferFor: vi.fn((): unknown => null),
  // headroom proxy
  summarizeProxySavings: vi.fn(() => ({ cumulative: { outputTokens: 1000, requests: 10, savedTokens: 7 } })),
  recordProxyResult: vi.fn(),
  setProxyLedgerFlush: vi.fn(),
  saveProxyTotalsToDisk: vi.fn(),
  loadProxyBaseFromDisk: vi.fn(),
  resetProxyCounters: vi.fn(),
  onProxyResult: vi.fn(),
  setProxyRoute: vi.fn(),
  setProxyAgentRoute: vi.fn(),
  onProxyAgentTask: vi.fn(),
  setProxyCodexRoute: vi.fn(),
  onProxyCodexTurn: vi.fn(),
  forgetProxyCodexTerminal: vi.fn(),
  codexProxyBaseUrl: vi.fn(() => null),
  onProxyStash: vi.fn(),
  setProxySpawner: vi.fn(),
  createProxyTransport: vi.fn(() => ({ transport: true })),
  pickFreePort: vi.fn(async () => 0),
  startProxy: vi.fn(),
  stopProxy: vi.fn(),
  getProxyEnv: vi.fn(() => null),
  setProxyMode: vi.fn(),
  setProxyThinkingCap: vi.fn(),
  setProxyDecay: vi.fn(),
  setProxyFirstSight: vi.fn(),
  getProxyFirstSight: vi.fn((): string => 'legacy'),
  setProxyEnabled: vi.fn(),
  setAgentEnvReader: vi.fn(),
  isProxyEnabled: vi.fn(() => true),
  isProxyStarted: vi.fn(() => false),
  isProxyHealthy: vi.fn(() => true),
  whenProxyAnswered: vi.fn(async (_ms: number) => {}),
  abandonProxyStart: vi.fn(),
  userRoutingVar: vi.fn((): string | null => null),
  getProxyMode: vi.fn(() => 'aggressive'),
  // mcp gateway
  setGatewayPrompt: vi.fn(),
  getGatewayPolicy: vi.fn(() => ({ rules: [] })),
  setGatewayPolicy: vi.fn(),
  gatewayListTools: vi.fn(async () => [{ name: 'upstream.tool' }]),
  gatewayCall: vi.fn(async () => ({ ok: true })),
  remember: vi.fn((policy: any, server: string, tool: string, decision: string) => ({ ...policy, remembered: [server, tool, decision] })),
  // memory corrections
  correctMemory: vi.fn(() => ({ corrected: true })),
  // headless exec + recall bench
  runHeadless: vi.fn<(...a: any[]) => any>(async () => ({ ok: true, stdout: 'done' })),
  buildProbes: vi.fn(() => [{ q: 'probe' }]),
  runBench: vi.fn<(...a: any[]) => any>(async () => ({ score: 0.5 })),
  checkRegression: vi.fn(() => ({ regressed: false })),
  baselineFrom: vi.fn((r: any) => ({ base: r })),
  formatBench: vi.fn(() => 'BENCH TEXT'),
  loadBenchBaseline: vi.fn(() => ({ base: null })),
  saveBenchBaseline: vi.fn(() => true),
  // primer
  buildContextPrimer: vi.fn<(...a: any[]) => any>(async () => 'PRIMER TEXT'),
  // second opinion
  runSecondOpinion: vi.fn<(...a: any[]) => any>(async () => ({ ok: true, feedback: 'looks fine' })),
  secondOpinionSpawnPlan: vi.fn(() => ({ cmd: 'claude', cmdArgs: ['-p', 'PROMPT'] })),
  // remote bridge
  startRemoteBridgeHost: vi.fn(),
  stopRemoteBridgeHost: vi.fn(),
  registerRemoteIpc: vi.fn(),
  // linked machines
  startLinkedHost: vi.fn(),
  stopLinkedHost: vi.fn(),
  registerLinkedIpc: vi.fn(),
  linkedToolCall: vi.fn<(...a: any[]) => any>(async () => ({ thisMachine: 'here', machines: [] })),
  linkedInitForRemote: vi.fn(() => ({ enabled: true, links: [] })),
  linkedStartOverForRemote: vi.fn(),
  // learning signals
  startLearningSignals: vi.fn(),
  stopLearningSignals: vi.fn(),
  // workflow
  makeTerminalRunner: vi.fn(() => ({ kind: 'terminal-runner' })),
  makeAgentRunner: vi.fn(() => ({ kind: 'agent-runner' })),
  makeToolInvoker: vi.fn(() => ({ kind: 'tool-invoker' })),
  executeToolForWorkflow: vi.fn(async () => ({ ok: true })),
  registerWorkflowIpc: vi.fn<(...a: any[]) => any>(() => ({ startRun: M_startRun })),
  wfStartRun: vi.fn<(...a: any[]) => any>(() => ({ ok: true, done: Promise.resolve() })),
  oncePerVersion: vi.fn((_d: string, _v: string, _fs: unknown, cb: () => void) => { cb() }),
  cleanupDemoWorkflows: vi.fn(),
  // session
  loadSession: vi.fn<() => any>(() => ({ terminals: [] })),
  // misc
  singleInstanceLock: vi.fn(() => true),
}))
// `registerWorkflowIpc` must hand back the same spy the tests drive, but M is still being built
// when the factory closes over it, so the runner is bound through a stable outer reference.
const M_startRun = (...a: unknown[]): unknown => M.wfStartRun(...a)

// ---------------------------------------------------------------------------
// Electron
// ---------------------------------------------------------------------------
const ipcHandlers = new Map<string, Function>()
/** The window's once-listeners, by event: 1.65.0 starts the helper processes on the first of them. */
const webContentsOnce = new Map<string, Array<() => void>>()
const mockWebContents = {
  send: vi.fn(), executeJavaScript: vi.fn(), session: undefined,
  on: vi.fn(),
  // 1.65.0: the helper processes start on the window's first signal. The page is "up" at once here.
  once: vi.fn((ev: string, cb: () => void) => {
    webContentsOnce.set(ev, [...(webContentsOnce.get(ev) ?? []), cb])
    if (ev === 'dom-ready') cb()
  }),
}
const mockMainWindow = {
  minimize: vi.fn(), maximize: vi.fn(), unmaximize: vi.fn(),
  isMaximized: vi.fn(() => false), isMinimized: vi.fn(() => false),
  restore: vi.fn(), show: vi.fn(), focus: vi.fn(), close: vi.fn(), on: vi.fn(),
  setIcon: vi.fn(), loadURL: vi.fn(), loadFile: vi.fn(),
  webContents: mockWebContents,
}
// The gateway prompt picks a window through the CLASS, not through an instance, so the statics
// have to exist on the constructor the same way Electron puts them there.
const windowRegistry = { focused: null as unknown, all: [] as unknown[] }
function MockBrowserWindow(): unknown { return mockMainWindow }
MockBrowserWindow.prototype = {}
MockBrowserWindow.getFocusedWindow = vi.fn(() => windowRegistry.focused)
MockBrowserWindow.getAllWindows = vi.fn(() => windowRegistry.all)

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => require('os').tmpdir()),
    getVersion: vi.fn(() => '1.25.2'),
    whenReady: () => Promise.resolve(),
    requestSingleInstanceLock: () => M.singleInstanceLock(),
    setName: vi.fn(),
    setAppUserModelId: vi.fn(),
    on: vi.fn(),
    commandLine: { appendSwitch: vi.fn() },
    disableHardwareAcceleration: vi.fn(),
    isPackaged: false,
    quit: vi.fn(),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: Function) => { ipcHandlers.set(channel, handler) }),
    on: vi.fn(),
  },
  BrowserWindow: MockBrowserWindow,
  clipboard: { writeText: vi.fn(), readText: vi.fn(() => ''), write: vi.fn() },
  dialog: {
    showSaveDialog: M.showSaveDialog,
    showOpenDialog: M.showOpenDialog,
    showMessageBox: M.showMessageBox,
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn(() => ({})) },
  nativeImage: { createFromPath: vi.fn(() => ({})), createFromBuffer: vi.fn(() => ({ isEmpty: () => true })) },
  globalShortcut: { register: vi.fn(), unregisterAll: vi.fn() },
  shell: { openExternal: vi.fn(async () => undefined), openPath: vi.fn(async () => '') },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
  powerSaveBlocker: { start: M.powerSaveStart, stop: M.powerSaveStop },
  Notification: Object.assign(
    function MockNotification(opts: unknown) {
      const n = {
        opts, handlers: {} as Record<string, () => void>, shown: 0, closed: 0,
        on(event: string, fn: () => void) { n.handlers[event] = fn; return n },
        show() { n.shown++ },
        close() { n.closed++ },
      }
      M.notifications.push(n)
      return n
    },
    { isSupported: () => M.notificationSupported() },
  ),
}))

// ---------------------------------------------------------------------------
// Service modules
// ---------------------------------------------------------------------------
vi.mock('../../src/main/sentry', () => ({ initMainSentry: vi.fn() }))
/** How often each big helper was let go of. */
const LET_GO = vi.hoisted(() => ({ voice: vi.fn(), brain: vi.fn() }))
vi.mock('../../src/main/voice/voiceClient', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/voice/voiceClient')>()
  return { ...real, createVoiceClient: (d: Parameters<typeof real.createVoiceClient>[0]) => ({ ...real.createVoiceClient(d), release: LET_GO.voice }) }
})
vi.mock('../../src/main/brain/brainClient', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/brain/brainClient')>()
  return { ...real, createBrainClient: (d: Parameters<typeof real.createBrainClient>[0]) => ({ ...real.createBrainClient(d), release: LET_GO.brain }) }
})
vi.mock('../../src/main/ptyHostClient', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/ptyHostClient')>()
  return {
    ...real,
    onPtyHostInput: (cb: NonNullable<typeof M.hostInput>) => { M.hostInput = cb; real.onPtyHostInput(cb) },
    ptyHostRouted: M.ptyHostRouted,
    ptyHostSync: M.ptyHostSync,
  }
})
vi.mock('../../src/main/terminalManager', () => ({
  // Primed at startup so spawnTerminal never probes for jq/yq/nano on the main thread.
  primeBundledToolsCheck: vi.fn(async () => false),
  spawnTerminal: M.spawnTerminal,
  killTerminal: M.killTerminal,
  writeToTerminal: M.writeToTerminal,
  noteTerminalWritten: M.noteTerminalWritten,
  resizeTerminal: vi.fn(),
  killAll: M.killAll, whenTerminalsExit: vi.fn(() => Promise.resolve()), runningShellCount: vi.fn(() => 0),
  getTerminalCwd: vi.fn(() => '/repo'),
  getTerminalCwdAsync: vi.fn(async () => '/repo'),
  getTerminalPid: vi.fn(() => 0),
  getTerminalSize: M.getTerminalSize,
  computeWindowsPty: vi.fn(() => undefined),
  setTerminalPalette: M.setTerminalPalette,
  setAppMouseControl: M.setAppMouseControl,
}))
vi.mock('../../src/main/shellDetector', () => ({
  detectAvailableShells: M.detectAvailableShells,
  resolveShellExecutable: vi.fn((t: string) => `/bin/${t}`),
}))
vi.mock('../../src/main/sessionStore', () => ({
  loadSession: M.loadSession, loadRestoreSession: vi.fn(() => ({ terminals: [] })), saveSession: vi.fn(),
}))
vi.mock('../../src/main/historyStore', () => ({ appendCommand: vi.fn(), searchHistory: vi.fn(() => []), primeHistory: vi.fn(async () => {}) }))
vi.mock('../../src/main/configFileManager', () => ({ readConfigFile: vi.fn(), writeConfigFile: vi.fn() }))
vi.mock('../../src/main/completionService', () => ({
  listPathEntries: vi.fn(() => []), listPathCommands: vi.fn(() => []), listEnvVars: vi.fn(() => []),
}))
vi.mock('../../src/main/diagnostics', () => ({ collectDiagnostics: M.collectDiagnostics }))

// Real rule table + real scanner (processOutboundChunk drives the input-staging assertions below);
// only the audit SINKS and the settings read are spies, because those are the seams whose FAILURE
// arms are under test.
vi.mock('../../src/main/aiSecurity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/aiSecurity')>()
  M.aiGetSettings.mockImplementation(() => actual.getSettings())
  return {
    ...actual,
    appendAudit: M.appendAudit,
    getRecentAudit: M.recentAudit,
    clearAudit: M.clearAudit,
    getSettings: M.aiGetSettings,
  }
})
vi.mock('../../src/main/sensitiveFileWatcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/sensitiveFileWatcher')>()
  return { ...actual, getReadCount: M.sensitiveCount, getRecentReads: M.sensitiveRecent }
})
vi.mock('../../src/main/telemetry', () => ({
  initTelemetry: vi.fn(),
  setConsent: M.setTelemetryConsent,
  getConsentForRenderer: M.getTelemetryConsent,
  dailyLaunchPing: vi.fn(),
  recordEvent: M.recordTelemetryEvent,
  recordUncleanExit: M.recordUncleanExit,
}))
// Real ref validation (the guards under test ARE isValidGitRef), spied process spawners.
vi.mock('../../src/main/gitCommand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/gitCommand')>()
  return { ...actual, safeGit: M.safeGit, safeGitAsync: M.safeGitAsync }
})
vi.mock('../../src/main/gitHooks', () => ({
  installHooks: M.installHooks, uninstallHooks: M.uninstallHooks, hookStatus: M.hookStatus,
  // hookPathsFor bakes the node it finds into the hook paths (M1); these arms never reach a real install.
  shieldNodePath: () => '/usr/bin/node',
}))
vi.mock('../../src/main/importTrust', () => ({
  initImportTrust: vi.fn(),
  artifactHash: vi.fn(() => 'hash'),
  isApproved: vi.fn(() => false),
  approveArtifact: vi.fn(),
  revokeArtifact: M.revokeArtifact,
  listImported: M.listImported,
}))
vi.mock('../../src/main/memorySettings', () => ({
  getPrimerLimit: M.getPrimerLimit, setPrimerLimit: M.setPrimerLimit,
  getVectorQuantize: M.getVectorQuantize, setVectorQuantize: M.setVectorQuantize,
  initMemorySettings: vi.fn(),
  getLearnFromConversations: M.getLearnFromConversations, setLearnFromConversations: M.setLearnFromConversations,
  getIndexClaudeNotes: M.getIndexClaudeNotes, setIndexClaudeNotes: M.setIndexClaudeNotes,
  getShareNotesAcrossProjects: M.getShareNotesAcrossProjects, setShareNotesAcrossProjects: M.setShareNotesAcrossProjects,
  getDistillWithHaiku: M.getDistillWithHaiku, setDistillWithHaiku: M.setDistillWithHaiku,
  getRerankSearch: M.getRerankSearch, setRerankSearch: M.setRerankSearch,
}))
vi.mock('../../src/main/contextPinStore', () => ({
  initContextPinStore: vi.fn(),
  listPins: M.listPins, addPin: M.addPin, removePin: M.removePin,
  updatePin: M.updatePin, clearPins: M.clearPins,
}))
// The consent-gated manager is replaced wholesale: nothing below may reach a real agent config
// (codexParity / claudeTrust are only ever loaded through it, so they drop out with it).
vi.mock('../../src/main/agentIntegrationManager', () => ({
  resolveAgentIntegrationPaths: M.resolveAgentIntegrationPaths,
  bootAgentIntegration: M.bootAgentIntegration,
  disconnectAgentIntegration: M.disconnectAgentIntegration,
  getAgentIntegrationStatus: M.getAgentIntegrationStatus,
  isAgentIntegrationGranted: M.isAgentIntegrationGranted,
  setAgentIntegration: M.setAgentIntegration,
  isFolderTrustAllowed: M.isFolderTrustAllowed,
  trustFolderForAgents: M.trustFolderForAgents,
  prepareCodexLaunch: M.prepareCodexLaunch,
  removeCodexHomeTrust: M.removeCodexHomeTrust,
  conductorMcpConfig: M.conductorMcpConfig,
  codexHasTermpolisServer: M.codexHasTermpolisServer,
}))
vi.mock('../../src/main/workspaceTrust', () => ({
  initWorkspaceTrust: vi.fn(),
  isWorkspaceTrusted: M.isWorkspaceTrusted,
  trustWorkspace: M.trustWorkspace,
  revokeWorkspaceTrust: M.revokeWorkspaceTrust,
  listTrustedWorkspaces: vi.fn(() => []),
  ensureWorkspaceTrust: vi.fn(() => true),
}))
vi.mock('../../src/main/mcpServer', () => ({
  startMcpServer: M.startMcpServer,
  stopMcpServer: M.stopMcpServer,
  getMcpAuthToken: vi.fn(() => 'fake-token'),
  getMcpPort: vi.fn(() => 9315),
  initAuditLog: vi.fn(),
  awaitMcpPortBound: vi.fn(() => Promise.resolve(9315)),
  executeTool: vi.fn(async () => ({ ok: true })),
  executeToolForWorkflow: M.executeToolForWorkflow,
}))
vi.mock('../../src/main/swarmManager', () => ({
  sendMessage: vi.fn(), readMessages: vi.fn(() => []), getAllMessages: vi.fn(() => []),
  createTask: vi.fn(), listTasks: vi.fn(() => []), updateTask: vi.fn(), clearSwarm: vi.fn(),
}))
vi.mock('../../src/main/agentEventBus', () => ({
  initEventBus: vi.fn(), query: vi.fn(() => []), subscribe: vi.fn(), publish: vi.fn(),
  getRingSize: vi.fn(() => 0), getDroppedCount: vi.fn(() => 0), shutdownEventBus: vi.fn(),
}))
vi.mock('../../src/main/transcriptWatchers', () => ({
  attachWatcher: vi.fn(() => null), detachWatchers: vi.fn(), detachAll: vi.fn(),
}))
vi.mock('../../src/main/autoUpdater', () => ({ initAutoUpdater: M.initAutoUpdater }))
vi.mock('../../src/main/agentCommandSanitizer', () => ({
  sanitizeAgentCommand: vi.fn((c: string) => c),
  isClaudeAgentName: (name: string) => /(^|[^a-z])claude/i.test(name || ''),
}))
vi.mock('../../src/main/agentPaths', () => ({
  getAgentExtraPaths: vi.fn(() => ['/opt/agent-bin']),
  // 1.64.7: agents:detect reads the disk first (no process). The real lookup, over the mocked folder lists.
  agentSearchDirs: vi.fn(() => ['/opt/agent-bin']),
  findCommandInDirs: async (cmd: string, dirs: string[], opts: object = {}) => {
    const realFs = (await vi.importActual('fs')) as typeof import('fs')
    const isFile = async (p: string): Promise<boolean> => realFs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false
    return ((await vi.importActual('../../src/main/agentPaths')) as any).findCommandInDirs(cmd, dirs, { ...opts, isFile })
  },
  getAgentExtraPathsAsync: vi.fn(async () => ['/opt/agent-bin']),
  getExtendedPath: vi.fn(() => '/usr/bin:/opt/agent-bin'),
  getInteractiveShellPath: vi.fn(() => ''),
  __resetShellPathCacheForTests: vi.fn(),
  // v1.47.1: main primes the login-shell PATH ONCE at startup instead of shelling out the
  // first time an agent launches, and reads it back asynchronously thereafter.
  primeInteractiveShellPath: vi.fn(async () => ''),
  getExtendedPathAsync: vi.fn(async () => '/usr/bin:/opt/agent-bin'),
}))
vi.mock('../../src/main/groqKeyStore', () => ({
  getGroqKey: vi.fn(() => null), setGroqKey: vi.fn(),
  getGroqKeyStatus: vi.fn(() => ({ connected: false, hint: '' })), clearGroqKey: vi.fn(),
  groqKeyPath: vi.fn(() => '/tmp/groq'), maskKey: vi.fn(() => '••••'),
}))
vi.mock('../../src/main/groqTranscription', () => ({
  transcribeWithGroq: vi.fn(async () => ({ text: '' })), validateGroqKey: vi.fn(async () => ({ valid: true })),
}))
vi.mock('../../src/main/aiSessions', () => ({
  listAISessions: vi.fn(async () => []), digestAISession: vi.fn(async () => null),
  renderDigestAsPrompt: vi.fn(() => ''),
}))
vi.mock('../../src/main/liveTranscript', () => ({
  readActiveTranscript: vi.fn(async () => []), readSessionTranscript: vi.fn(async () => ({ turns: [] })),
}))
vi.mock('../../src/main/memoryIndexer', () => ({ startIndexer: vi.fn(), stopIndexer: vi.fn(), nudgeIndexer: vi.fn() }))
vi.mock('../../src/main/secondOpinion', () => ({
  runSecondOpinion: M.runSecondOpinion, secondOpinionSpawnPlan: M.secondOpinionSpawnPlan,
}))
// runHeadless is faked. The verb's checks run for real, so these tests see what index.ts sends.
vi.mock('../../src/main/headlessExec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/headlessExec')>()
  return { runHeadless: M.runHeadless, execRequestFromVerb: actual.execRequestFromVerb }
})
vi.mock('../../src/main/contextPrimer', () => ({ buildContextPrimer: M.buildContextPrimer }))
vi.mock('../../src/main/memoryCorrectionStore', () => ({
  initMemoryCorrections: vi.fn(), correctMemory: M.correctMemory, applyCorrections: vi.fn((x: unknown) => x), applyEntryCorrections: vi.fn((x: unknown) => x), correctedMemoryIds: vi.fn(() => []),
}))
vi.mock('../../src/main/recallBench', () => ({
  buildProbes: M.buildProbes, runBench: M.runBench, checkRegression: M.checkRegression,
  baselineFrom: M.baselineFrom, formatBench: M.formatBench,
}))
vi.mock('../../src/main/recallBenchStore', () => ({
  initRecallBench: vi.fn(), loadBenchBaseline: M.loadBenchBaseline, saveBenchBaseline: M.saveBenchBaseline,
}))
vi.mock('../../src/main/learningSignals', () => ({
  startLearningSignals: M.startLearningSignals, stopLearningSignals: M.stopLearningSignals,
}))
vi.mock('../../src/main/remoteHost', () => ({
  noteTerminalClosed: vi.fn(), noteTerminalOutput: vi.fn(), realBridgeTransport: vi.fn(),
  registerRemoteIpc: M.registerRemoteIpc,
  startRemoteBridgeHost: M.startRemoteBridgeHost, stopRemoteBridgeHost: M.stopRemoteBridgeHost,
}))
vi.mock('../../src/main/linkedHost', () => ({
  registerLinkedIpc: M.registerLinkedIpc,
  startLinkedHost: M.startLinkedHost, stopLinkedHost: M.stopLinkedHost,
  linkedToolCall: M.linkedToolCall, linkedInitForRemote: M.linkedInitForRemote,
  linkedStartOverForRemote: M.linkedStartOverForRemote,
}))
vi.mock('../../src/main/mcpGatewayRuntime', () => ({
  initMcpGateway: vi.fn(),
  gatewayListTools: M.gatewayListTools,
  gatewayCall: M.gatewayCall,
  setGatewayPrompt: M.setGatewayPrompt,
  getGatewayPolicy: M.getGatewayPolicy,
  setGatewayPolicy: M.setGatewayPolicy,
  setBuiltinTransports: vi.fn(),
}))
vi.mock('../../src/main/mcpGateway/policy', () => ({ remember: M.remember }))
vi.mock('../../src/main/mcpIpc', () => ({ registerMcpIpc: vi.fn() }))

// ---- headroom ----
vi.mock('../../src/main/headroom/config', () => ({
  getSettings: M.getHeadroomSettings, setSettings: M.setHeadroomSettings,
}))
vi.mock('../../src/main/headroom/persist', () => ({
  loadSettingsFromDisk: M.loadSettingsFromDisk, saveSettingsToDisk: M.saveSettingsToDisk,
  loadLedgerBaseFromDisk: M.loadLedgerBaseFromDisk, saveLedgerToDisk: M.saveLedgerToDisk,
}))
vi.mock('../../src/main/headroom/savingsLedger', () => ({
  summarizeSavings: M.summarizeHeadroomSavings, setLedgerFlush: M.setLedgerFlush,
}))
vi.mock('../../src/main/headroom/unifiedReceipt', () => ({ summarizeUnifiedSavings: M.summarizeUnifiedSavings }))
vi.mock('../../src/main/headroom/outputEconomyStore', () => ({
  initOutputEconomy: vi.fn(), armForSession: M.armForSession,
  flushOutputEconomy: M.flushOutputEconomy, outputEconomyReport: M.outputEconomyReport,
}))
vi.mock('../../src/main/headroom/outputSteering', () => ({
  adaptSteeringMode: M.adaptSteeringMode, steeringDirective: M.steeringDirective,
}))
vi.mock('../../src/main/headroom/savingsFloor', () => ({ resolveWireMode: M.resolveWireMode }))
vi.mock('../../src/main/headroom/ccrStore', () => ({ setCcrDir: M.setCcrDir, ccrPut: M.ccrPut }))
vi.mock('../../src/main/headroom/compressToolResult', () => ({ retrieveFull: M.headroomRetrieveFull }))
vi.mock('../../src/main/headroom/injectedInstruction', () => ({ buildInjectedInstruction: M.buildInjectedInstruction }))
vi.mock('../../src/main/headroom/receiptStore', () => ({
  initReceiptIdentity: vi.fn(), issueReceipt: M.issueReceipt, checkReceipt: M.checkReceipt,
}))
vi.mock('../../src/main/headroom/receiptArtifact', () => ({
  renderReceiptMarkdown: M.renderReceiptMarkdown, renderReceiptJson: M.renderReceiptJson,
}))
vi.mock('../../src/main/headroom/depthOffer', () => ({ depthOfferFor: M.depthOfferFor }))
vi.mock('../../src/main/headroom/sessionDepth', () => ({
  loadDepthCurveFromDisk: M.loadDepthCurveFromDisk, saveDepthCurveToDisk: M.saveDepthCurveToDisk,
}))
vi.mock('../../src/main/headroomProxy/proxyLedger', () => ({
  recordProxyResult: M.recordProxyResult, summarizeProxySavings: M.summarizeProxySavings,
  loadProxyBaseFromDisk: M.loadProxyBaseFromDisk, saveProxyTotalsToDisk: M.saveProxyTotalsToDisk,
  setProxyLedgerFlush: M.setProxyLedgerFlush, resetProxyCounters: M.resetProxyCounters,
  // The Elision health view reads the stub-kind counters off the totals through this; a ledger mocked without
  // them reads as zero, as a ledger file from before them does.
  stubKindsOf: (t: Record<string, number | undefined>) => ({
    plain: t.stubPlain ?? 0, compact: t.stubCompact ?? 0, dedup: t.stubDedup ?? 0, diff: t.stubDiff ?? 0,
    aged: t.stubAged ?? 0, agedEarly: t.stubAgedEarly ?? 0, agedEarlyRequests: t.stubAgedEarlyRequests ?? 0,
  }),
}))
vi.mock('../../src/main/headroomProxy/proxySupervisor', () => ({
  getProxyEnv: M.getProxyEnv, startProxy: M.startProxy, stopProxy: M.stopProxy,
  onProxyResult: M.onProxyResult, onProxyStash: M.onProxyStash,
  setProxySpawner: M.setProxySpawner, createProxyTransport: M.createProxyTransport,
  pickFreePort: M.pickFreePort, setProxyMode: M.setProxyMode,
  setProxyThinkingCap: M.setProxyThinkingCap, setProxyDecay: M.setProxyDecay,
  setProxyFirstSight: M.setProxyFirstSight, getProxyFirstSight: M.getProxyFirstSight,
  setProxyEnabled: M.setProxyEnabled, isProxyEnabled: M.isProxyEnabled, isProxyStarted: M.isProxyStarted,
  isProxyHealthy: M.isProxyHealthy, userRoutingVar: M.userRoutingVar, getProxyMode: M.getProxyMode,
  setAgentEnvReader: M.setAgentEnvReader,
  setProxyRoute: M.setProxyRoute, setProxyAgentRoute: M.setProxyAgentRoute, onProxyAgentTask: M.onProxyAgentTask,
  setProxyCodexRoute: M.setProxyCodexRoute, onProxyCodexTurn: M.onProxyCodexTurn,
  forgetProxyCodexTerminal: M.forgetProxyCodexTerminal, codexProxyBaseUrl: M.codexProxyBaseUrl,
  whenProxyAnswered: M.whenProxyAnswered, abandonProxyStart: M.abandonProxyStart,
}))

// ---- workflow ----
const wfCaptured = vi.hoisted(() => ({ triggerDeps: null as any, ipcOpts: null as any }))
vi.mock('../../src/main/workflow/adapters', () => ({
  makeTerminalRunner: M.makeTerminalRunner, makeAgentRunner: M.makeAgentRunner,
  makeToolInvoker: M.makeToolInvoker, realTimer: { setTimeout, clearTimeout },
}))
vi.mock('../../src/main/workflow/workflowEngine', () => ({ runWorkflow: vi.fn(), cancelRun: vi.fn() }))
vi.mock('../../src/main/workflow/ipc', () => ({
  registerWorkflowIpc: vi.fn((_ipc: unknown, _win: unknown, opts: unknown) => {
    wfCaptured.ipcOpts = opts
    return M.registerWorkflowIpc(_ipc, _win, opts)
  }),
}))
vi.mock('../../src/main/workflow/triggers', () => ({
  TriggerSupervisor: class {
    armedCount = 0
    constructor(deps: unknown) { wfCaptured.triggerDeps = deps }
    rearmAll = vi.fn()
    rearm = vi.fn()
    watchProject = vi.fn()
    start = vi.fn()
    stop = vi.fn()
  },
}))
vi.mock('../../src/main/workflow/demoCleanup', () => ({
  cleanupDemoWorkflows: M.cleanupDemoWorkflows, oncePerVersion: M.oncePerVersion,
}))

// ---- memory brain ----
const MEMC = vi.hoisted(() => ({
  initSwarmMemory: vi.fn(),
  routerClassify: vi.fn(async () => null), // no vote: the word rules route alone
  memoryWrite: vi.fn(async () => ({ id: 'mem-1' })),
  memorySearch: vi.fn(async () => [] as unknown[]),
  memoryRelated: vi.fn(() => []),
  memoryLink: vi.fn(async () => ({ ok: true })),
  memoryGraphQuery: vi.fn(() => []),
  memoryFeedback: vi.fn(),
  memoryList: vi.fn<(...a: any[]) => any>(async () => [] as unknown[]),
  memoryCount: vi.fn(async () => 0),
  memoryClear: vi.fn(async () => {}),
  memoryHasHash: vi.fn(() => false),
  memoryStats: vi.fn(async () => ({ total: 7 })),
  memoryDashboardStats: vi.fn(() => ({})),
  memoryGraphSample: vi.fn<(...a: any[]) => any>(async () => ({ nodes: [], edges: [] })),
  memoryRecentActivity: vi.fn(() => []),
  embeddingsReady: vi.fn(() => true),
  memorySourceById: vi.fn(() => null),
  memoryDelete: vi.fn(),
  consolidationCandidates: vi.fn(() => []),
  consolidationSimOf: vi.fn(() => () => 0),
  memoryPatchProjects: vi.fn(),
  normalizeProjectSlug: vi.fn((p: string) => (p || '').split(/[\\/]/).filter(Boolean).pop() || ''),
  memoryLessons: vi.fn(() => []),
  memoryPruneCodePath: vi.fn(),
  warmProbeEmbeddings: vi.fn(async () => true),
  compactSelfShard: vi.fn(async () => ({ compacted: false })),
  setMemoryScrubber: vi.fn(),
  weaveCandidates: vi.fn(() => []),
  weaveNeighbours: vi.fn(() => []),
  backfillCodeRefs: vi.fn(),
  symbolHistory: vi.fn(() => []),
  memoryArchive: vi.fn(),
  searchArchive: vi.fn<(...a: any[]) => any>(async () => [{ id: 'cold-1' }]),
  getSyncStatus: vi.fn<() => any>(async () => ({ enabled: false, dir: null })),
  setSyncDir: vi.fn<(...a: any[]) => any>(async (d: string | null) => ({ enabled: !!d, dir: d })),
  reloadMemoryFromSync: vi.fn(),
  setSyncPassphrase: vi.fn(async () => ({ encrypted: true })),
  disableSyncEncryption: vi.fn<() => any>(async () => ({ encrypted: false })),
  enableLocalEncryption: vi.fn(async () => ({ encrypted: true })),
  disableEncryption: vi.fn(async () => ({ encrypted: false })),
  persistMemoryIndex: vi.fn(),
  entityDedupHash: vi.fn(() => 'entity-hash'),
  projectKeyOf: vi.fn((p: string) => p),
  contentHash: vi.fn((c: string) => `h:${c}`),
  canonicalEntityName: vi.fn((n: string) => n.trim()),
  vectorRamStats: vi.fn(async () => ({ bytes: 0 })),
  setVectorQuantization: vi.fn(async () => ({ bytes: 0 })),
  graphStats: vi.fn(() => ({})),
  graphRelationStats: vi.fn(() => ({})),
  startMemoryHost: vi.fn(async () => 'host'),
  announceMemoryHostStart: vi.fn(),
  setMemoryHostSpawner: vi.fn(),
  createMemoryHostTransport: vi.fn(),
  stopMemoryHost: vi.fn(),
  memoryHostMode: vi.fn<() => any>(() => 'host'),
  onMemoryChanged: vi.fn<() => any>(() => () => {}),
  memoryHostPid: vi.fn<() => any>(() => 4242),
  memoryKnownHashes: vi.fn(async () => [] as string[]),
  weaveNeighboursBatch: vi.fn(async () => ({})),
  memorySupersedePass: vi.fn(async () => ({ considered: 0, minted: 0 })),
  memoryReleaseSupersedes: vi.fn(async () => 0),
  applyRerankSearch: vi.fn(async (on: boolean) => on),
  memoryActivity: vi.fn(async () => ({ sinceMs: 0, counts: { lessons: 0, decisions: 0, facts: 0, notes: 0, replaced: 0 }, learned: [], replaced: [], more: false })),
  exportMemorySnapshot: vi.fn(async () => ''),
  importMemorySnapshot: vi.fn(async () => ({ imported: 0 })),
}))
vi.mock('../../src/main/memoryClient', () => MEMC)
vi.mock('../../src/main/swarmMemory', () => MEMC)

vi.mock('child_process', () => ({
  default: { execSync: M.execSync, execFileSync: M.execFileSync, spawn: M.spawn },
  execSync: M.execSync, execFileSync: M.execFileSync, spawn: M.spawn,
}))

vi.mock('fs', () => {
  const impl = {
    writeFileSync: M.writeFileSync,
    existsSync: M.existsSync,
    readFileSync: M.readFileSync,
    readdirSync: vi.fn(() => []),
    statSync: vi.fn(() => ({ isDirectory: () => false, isFile: () => true, mtimeMs: 0, size: 0 })),
    mkdirSync: vi.fn(),
    appendFileSync: vi.fn(),
    renameSync: vi.fn(),
    unlinkSync: M.unlinkSync,
    chmodSync: vi.fn(),
    rmSync: vi.fn(),
    watch: vi.fn(),
    promises: {
      unlink: M.fsUnlink, appendFile: vi.fn(async () => {}), readFile: vi.fn(async () => ''),
      writeFile: vi.fn(async () => {}), rename: vi.fn(async () => {}), mkdir: vi.fn(async () => {}),
    },
  }
  return { ...impl, default: impl }
})

vi.mock('uuid', () => ({ v4: vi.fn(() => 'mock-uuid') }))

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
function invoke(channel: string, args: unknown = {}): any {
  const handler = ipcHandlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  return handler({}, args)
}

async function ipcOn(channel: string): Promise<Function> {
  const { ipcMain } = (await import('electron')) as any
  const call = [...ipcMain.on.mock.calls].reverse().find((c: unknown[]) => c[0] === channel)
  if (!call) throw new Error(`ipcMain.on(${channel}) was never registered`)
  return call[1]
}

/** The MCP tool table index.ts hands to startMcpServer — the only way in to the operator verbs. */
function mcp(): Record<string, (...a: any[]) => any> {
  const calls = M.startMcpServer.mock.calls as unknown as unknown[][]
  if (calls.length === 0) throw new Error('startMcpServer was never called — the whenReady chain did not run')
  return calls[calls.length - 1][0] as Record<string, (...a: any[]) => any>
}

/** First argument of the last call to a spy that was handed a callback. */
function cbOf(spy: { mock: { calls: unknown[][] } }): any {
  const calls = spy.mock.calls
  if (calls.length === 0) throw new Error('callback was never registered')
  return calls[calls.length - 1][0]
}

async function withPlatform(platform: NodeJS.Platform, fn: () => Promise<void> | void): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try { await fn() } finally { Object.defineProperty(process, 'platform', original) }
}

const BASE_HR = {
  enabled: true, wireProxy: true, steering: true, mode: 'balanced', adaptiveSteering: false,
  thinkingCap: 0, prefixDecay: false, floorControl: true, firstSightElision: 'late', contextCap: 0,
}

let exitSpy: ReturnType<typeof vi.spyOn>

beforeAll(async () => {
  // index.ts force-exits 500ms after the last window closes; a real exit would take the worker.
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  // floorControl:true at BOOT is what makes the whenReady proxy block consult resolveWireMode —
  // that arm is only decidable before import, because it runs exactly once.
  M.getHeadroomSettings.mockReturnValue({ ...BASE_HR })
  // A settings file that cannot be read at boot: the host still starts, with search reranking on (the default).
  M.getRerankSearch.mockImplementationOnce(() => { throw new Error('settings unreadable') })
  vi.resetModules()
  await import('../../src/main/index')
  await new Promise((resolve) => setTimeout(resolve, 80))
})

afterAll(() => { exitSpy.mockRestore() })

beforeEach(() => {
  M.getHeadroomSettings.mockReturnValue({ ...BASE_HR })
  M.armForSession.mockReturnValue('control')
  M.adaptSteeringMode.mockImplementation((mode: any) => mode)
  M.loadSession.mockReturnValue({ terminals: [] })
  mockWebContents.send.mockClear()
  // mockReset puts each manager stub back to its factory default AND drops any unconsumed
  // once-queue, so a verdict queued by one test can never answer the next test's call.
  for (const spy of [
    M.resolveAgentIntegrationPaths, M.getAgentIntegrationStatus, M.setAgentIntegration,
    M.isFolderTrustAllowed, M.trustFolderForAgents, M.prepareCodexLaunch, M.removeCodexHomeTrust,
  ]) spy.mockReset()
  M.steeringDirective.mockClear()
  M.writeFileSync.mockClear()
  M.appendAudit.mockClear()
})

// ===========================================================================
// "Re-read search results": the boot read rides in the host's init message, and the switch is saved, then applied.
// ===========================================================================
describe('memory:get-rerank-search / memory:set-rerank-search', () => {
  it('starts the memory host with reranking on when the settings file cannot be read at boot', () => {
    expect(MEMC.startMemoryHost).toHaveBeenCalledWith(expect.objectContaining({ rerank: true }))
  })

  it('reads the saved switch, and reports a settings error instead of throwing', async () => {
    M.getRerankSearch.mockReturnValueOnce(false)
    expect(await invoke('memory:get-rerank-search')).toEqual({ success: true, data: false })
    M.getRerankSearch.mockImplementationOnce(() => { throw new Error('settings unreadable') })
    expect(await invoke('memory:get-rerank-search')).toEqual({ success: false, error: 'settings unreadable' })
  })

  it('saves the switch, then applies the saved value where the store runs', async () => {
    MEMC.applyRerankSearch.mockClear()
    expect(await invoke('memory:set-rerank-search', { value: false })).toEqual({ success: true, data: { rerankSearch: false } })
    expect(M.setRerankSearch).toHaveBeenLastCalledWith(false)
    expect(MEMC.applyRerankSearch).toHaveBeenLastCalledWith(false)
    expect(await invoke('memory:set-rerank-search', { value: 'off' as never })).toEqual({ success: true, data: { rerankSearch: true } })
    expect(MEMC.applyRerankSearch).toHaveBeenLastCalledWith(true) // only a literal false turns it off
    expect((await invoke('memory:set-rerank-search')).data).toEqual({ rerankSearch: true }) // no payload at all
  })

  it('reports what was saved even when the host could not apply it now', async () => {
    MEMC.applyRerankSearch.mockRejectedValueOnce(new Error('memory host gone'))
    expect(await invoke('memory:set-rerank-search', { value: true })).toEqual({ success: true, data: { rerankSearch: true } })
  })
})

// ===========================================================================
// memory:prepare-codex-context — the Codex half of the parity pair.
// Since v1.49.0 every write (the AGENTS.md cleanup, the tool approvals) happens inside the
// consent-gated manager's prepareCodexLaunch. What is left in index.ts is the steering decision
// and the wiring, so that is what these tests pin: the exact arguments the manager is handed.
// ===========================================================================
describe('memory:prepare-codex-context', () => {
  it('refuses without a cwd BEFORE reaching the manager', async () => {
    expect(await invoke('memory:prepare-codex-context', {})).toEqual({ success: false, error: 'cwd required' })
    // A null payload must land on the same guard (`opts?.cwd`), not on a TypeError.
    expect(await invoke('memory:prepare-codex-context', null)).toEqual({ success: false, error: 'cwd required' })
    // The guard is only worth having if it runs first: `undefined` as the folder is how a
    // cleanup scribbles into the process cwd.
    expect(M.prepareCodexLaunch).not.toHaveBeenCalled()
  })

  it('hands the manager the resolved agent paths and the cwd, and returns its verdict as ok()', async () => {
    const verdict = { developerInstructions: 'use memory_primer first', approvals: 3, agentsMdCleaned: '/repo/AGENTS.md' }
    M.prepareCodexLaunch.mockReturnValueOnce(verdict)
    const r = await invoke('memory:prepare-codex-context', { cwd: '/repo' })
    // Paths are resolved per call from the real home, userData and env (CODEX_HOME is read the
    // way Codex reads it), never from a cached or hard-coded ~/.codex.
    expect(M.resolveAgentIntegrationPaths).toHaveBeenCalledWith(homedir(), tmpdir(), process.env)
    expect(M.prepareCodexLaunch).toHaveBeenCalledTimes(1)
    expect(M.prepareCodexLaunch).toHaveBeenCalledWith(M.agentPaths, '/repo', { steering: 'STEER:balanced', accountConnected: true }, undefined)
    // Passed through untouched: the renderer builds the launch command from developerInstructions.
    expect(r).toEqual({ success: true, data: verdict })
  })

  it('turns the user steering setting and mode into the directive', async () => {
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, enabled: true, steering: true, mode: 'aggressive' })
    await invoke('memory:prepare-codex-context', { cwd: '/repo' })
    expect(M.steeringDirective).toHaveBeenCalledWith('aggressive')
    expect(M.prepareCodexLaunch).toHaveBeenCalledWith(M.agentPaths, '/repo', { steering: 'STEER:aggressive', accountConnected: true }, undefined)
  })

  it('leaves steering off when headroom is disabled, even with steering ticked', async () => {
    // `hs.enabled && hs.steering` — the master switch has to dominate the sub-switch, or turning
    // headroom off would still steer Codex.
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, enabled: false, steering: true })
    await invoke('memory:prepare-codex-context', { cwd: '/repo' })
    expect(M.prepareCodexLaunch).toHaveBeenCalledWith(M.agentPaths, '/repo', { steering: null, accountConnected: true }, undefined)
    // null, not an empty directive: the manager treats null as "add no steering paragraph".
    expect(M.steeringDirective).not.toHaveBeenCalled()
  })

  it('leaves steering off when steering alone is unticked', async () => {
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, enabled: true, steering: false })
    await invoke('memory:prepare-codex-context', { cwd: '/repo' })
    expect(M.prepareCodexLaunch).toHaveBeenCalledWith(M.agentPaths, '/repo', { steering: null, accountConnected: true }, undefined)
    expect(M.steeringDirective).not.toHaveBeenCalled()
  })

  it('adapts the mode from measured proxy output when adaptiveSteering is on', async () => {
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, adaptiveSteering: true, mode: 'balanced' })
    M.summarizeProxySavings.mockReturnValueOnce({ cumulative: { outputTokens: 5000, requests: 40 } } as never)
    M.adaptSteeringMode.mockReturnValueOnce('aggressive' as never)
    await invoke('memory:prepare-codex-context', { cwd: '/repo' })
    // The adapter is fed the CUMULATIVE numbers, not the per-request ones — a single big response
    // must not be able to re-tier the whole session.
    expect(M.adaptSteeringMode).toHaveBeenCalledWith('balanced', 5000, 40)
    // The ADAPTED mode is the one that reaches the directive, not the configured one.
    expect(M.steeringDirective).toHaveBeenCalledWith('aggressive')
    expect(M.prepareCodexLaunch).toHaveBeenCalledWith(M.agentPaths, '/repo', { steering: 'STEER:aggressive', accountConnected: true }, undefined)
  })

  it('does not consult the adapter when adaptiveSteering is off', async () => {
    M.adaptSteeringMode.mockClear()
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, adaptiveSteering: false })
    await invoke('memory:prepare-codex-context', { cwd: '/repo' })
    expect(M.adaptSteeringMode).not.toHaveBeenCalled()
    expect(M.steeringDirective).toHaveBeenCalledWith('balanced')
  })

  it('drops steering for a cwd in the holdout arm, keyed by that cwd', async () => {
    M.armForSession.mockReturnValueOnce('holdout' as never)
    await invoke('memory:prepare-codex-context', { cwd: '/repo/holdout-project' })
    expect(M.armForSession).toHaveBeenCalledWith('/repo/holdout-project')
    // The holdout only means anything if it actually unsteers the run it selected.
    expect(M.prepareCodexLaunch).toHaveBeenCalledWith(M.agentPaths, '/repo/holdout-project', { steering: null, accountConnected: true }, undefined)
    expect(M.steeringDirective).not.toHaveBeenCalled()
  })

  it('does not consult the holdout at all when steering is already off', async () => {
    // `steering && armForSession(...)` short-circuits: an unsteered session must not be counted
    // into either arm of the experiment, or the comparison is polluted by sessions that were
    // never eligible.
    M.armForSession.mockClear()
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, steering: false })
    await invoke('memory:prepare-codex-context', { cwd: '/repo' })
    expect(M.armForSession).not.toHaveBeenCalled()
  })

  it('still prepares the launch, unsteered, when the steering settings are unreadable', async () => {
    // Steering is an optimisation; the memory approvals are the point. A broken settings file
    // must cost the user their steering, not their launch.
    M.getHeadroomSettings.mockImplementation(() => { throw new Error('settings.json is corrupt') })
    const r = await invoke('memory:prepare-codex-context', { cwd: '/repo' })
    expect(r).toEqual({ success: true, data: { developerInstructions: 'DEV', approvals: 2 } })
    expect(M.prepareCodexLaunch).toHaveBeenCalledWith(M.agentPaths, '/repo', { steering: null, accountConnected: true }, undefined)
    expect(M.steeringDirective).not.toHaveBeenCalled()
  })

  it('returns a manager failure as err() instead of rejecting the IPC promise', async () => {
    M.prepareCodexLaunch.mockImplementationOnce(() => { throw new Error('EACCES: /repo/AGENTS.md') })
    expect(await invoke('memory:prepare-codex-context', { cwd: '/repo' }))
      .toEqual({ success: false, error: 'EACCES: /repo/AGENTS.md' })
  })
})

// ===========================================================================
// claude:trust-workspace — pre-approves the folder in Claude Code's own config, now through the
// consent-gated manager. index.ts decides whether a git spawn is worth it and which root to seed.
// ===========================================================================
describe('claude:trust-workspace', () => {
  it('also seeds the git ROOT, trimmed, when the folder is allowed', async () => {
    M.safeGitAsync.mockResolvedValueOnce('/repo\n' as never)
    const r = await invoke('claude:trust-workspace', { cwd: '/repo/packages/app' })
    // The consent / unsafe-folder gate runs on the folder alone, before any git spawn.
    expect(M.isFolderTrustAllowed).toHaveBeenCalledWith(M.agentPaths, '/repo/packages/app')
    expect(M.isFolderTrustAllowed.mock.calls[0]).toHaveLength(2)
    expect(M.safeGitAsync).toHaveBeenCalledWith(['rev-parse', '--show-toplevel'], { cwd: '/repo/packages/app', timeout: 2000 })
    // Untrimmed, the key would be "/repo\n" — never equal to the key Claude itself writes.
    // No account named: the default profile's .claude.json (no target).
    expect(M.trustFolderForAgents).toHaveBeenCalledWith(M.agentPaths, '/repo/packages/app', '/repo', undefined)
    expect(r).toEqual({ success: true, data: { changed: true, keys: ['/repo'] } })
  })

  it('asks the manager for its verdict WITHOUT spawning git when the folder is not allowed', async () => {
    // No consent yet, or the home folder / a drive root. The manager still answers (with the
    // skip reason the renderer shows), but a rev-parse would be a wasted spawn on every launch.
    M.isFolderTrustAllowed.mockReturnValueOnce(false)
    M.trustFolderForAgents.mockReturnValueOnce({ changed: false, keys: [], skipped: 'no-consent' })
    M.safeGitAsync.mockClear()
    const r = await invoke('claude:trust-workspace', { cwd: '/home/me' })
    expect(M.safeGitAsync).not.toHaveBeenCalled()
    expect(M.trustFolderForAgents).toHaveBeenCalledWith(M.agentPaths, '/home/me', undefined, undefined)
    // No git root at all — not even null — on the refused path. (The fourth argument is the
    // launch's account profile: none here.)
    expect(M.trustFolderForAgents.mock.calls[0][2]).toBeUndefined()
    expect(r).toEqual({ success: true, data: { changed: false, keys: [], skipped: 'no-consent' } })
  })

  it('still trusts the cwd, with a null root, when the folder is not a git repo', async () => {
    // The rev-parse rejection is EXPECTED for a plain directory. Letting it propagate would turn
    // "not a repo" into "trust failed", and the dialog Termpolis exists to suppress comes back.
    M.safeGitAsync.mockRejectedValueOnce(new Error('not a git repository'))
    const r = await invoke('claude:trust-workspace', { cwd: '/plain/dir' })
    expect(M.trustFolderForAgents).toHaveBeenCalledWith(M.agentPaths, '/plain/dir', null, undefined)
    expect(r.success).toBe(true)
  })

  it('passes a null root, not an empty-string key, when rev-parse returns only whitespace', async () => {
    M.safeGitAsync.mockResolvedValueOnce('   \n' as never)
    await invoke('claude:trust-workspace', { cwd: '/repo' })
    expect(M.trustFolderForAgents).toHaveBeenCalledWith(M.agentPaths, '/repo', null, undefined)
  })

  it('surfaces a manager failure as err()', async () => {
    M.safeGitAsync.mockResolvedValueOnce('' as never)
    M.trustFolderForAgents.mockImplementationOnce(() => { throw new Error('~/.claude.json is read-only') })
    expect(await invoke('claude:trust-workspace', { cwd: '/repo' }))
      .toEqual({ success: false, error: '~/.claude.json is read-only' })
  })

  it('answers a missing or malformed payload with err(), before the manager or git is touched', async () => {
    // A null payload used to throw while the parameter list destructured it, before the handler's
    // try, so the call REJECTED instead of answering. A cwd that was not a non-empty string went on
    // to the manager and came back as a success with an odd skip reason.
    M.safeGitAsync.mockClear()
    // Straight to the handler: invoke() would turn an undefined payload into {}.
    const handler = ipcHandlers.get('claude:trust-workspace')!
    for (const payload of [null, undefined, {}, { cwd: 42 }, { cwd: '' }, { cwd: ['/repo'] }]) {
      await expect(Promise.resolve(handler({}, payload)), `payload ${JSON.stringify(payload)}`)
        .resolves.toEqual({ success: false, error: 'cwd required' })
    }
    expect(M.resolveAgentIntegrationPaths).not.toHaveBeenCalled()
    expect(M.isFolderTrustAllowed).not.toHaveBeenCalled()
    expect(M.trustFolderForAgents).not.toHaveBeenCalled()
    expect(M.safeGitAsync).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// workspace:is-trusted / workspace:trust / workspace:revoke-trust — Termpolis's own trust store
// (workspaceTrust.ts), which gates project scripts. The store is mocked here; mainIpcGit.test.ts
// pins its failures. These pin the payload check the three handlers share with
// claude:trust-workspace above.
// ===========================================================================
describe('workspace trust handlers', () => {
  const CHANNELS = ['workspace:is-trusted', 'workspace:trust', 'workspace:revoke-trust'] as const

  beforeEach(() => {
    for (const spy of [M.isWorkspaceTrusted, M.trustWorkspace, M.revokeWorkspaceTrust]) spy.mockReset()
  })

  it('hand a valid cwd to the store and answer with ok()', async () => {
    M.isWorkspaceTrusted.mockReturnValueOnce(false)
    expect(await invoke('workspace:is-trusted', { cwd: '/repo' })).toEqual({ success: true, data: false })
    expect(M.isWorkspaceTrusted).toHaveBeenCalledWith('/repo')
    expect(await invoke('workspace:trust', { cwd: '/repo' })).toEqual({ success: true, data: undefined })
    expect(M.trustWorkspace).toHaveBeenCalledWith('/repo')
    expect(await invoke('workspace:revoke-trust', { cwd: '/repo' })).toEqual({ success: true, data: undefined })
    expect(M.revokeWorkspaceTrust).toHaveBeenCalledWith('/repo')
  })

  it.each(CHANNELS)('%s answers a missing or malformed payload with err(), before the store is touched', async (channel) => {
    // A null payload used to throw while the parameter list destructured it, before the handler's
    // try, so the call REJECTED instead of answering. A cwd that was not a non-empty string went
    // on to the store, which ignored it, and came back as a success.
    // Straight to the handler: invoke() would turn an undefined payload into {}.
    const handler = ipcHandlers.get(channel)!
    for (const payload of [null, undefined, {}, { cwd: 42 }, { cwd: '' }, { cwd: ['/repo'] }]) {
      await expect(Promise.resolve(handler({}, payload)), `payload ${JSON.stringify(payload)}`)
        .resolves.toEqual({ success: false, error: 'cwd required' })
    }
    expect(M.isWorkspaceTrusted).not.toHaveBeenCalled()
    expect(M.trustWorkspace).not.toHaveBeenCalled()
    expect(M.revokeWorkspaceTrust).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// tokenSavings:* — registered inside whenReady, invoked by nothing until now.
// ===========================================================================
describe('tokenSavings IPC', () => {
  it('get-settings returns the live headroom settings', async () => {
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, mode: 'conservative' })
    expect(await invoke('tokenSavings:get-settings')).toEqual({ success: true, data: expect.objectContaining({ mode: 'conservative' }) })
  })

  it('set-settings persists, then pushes mode/decay/cap into the live proxy', async () => {
    M.setHeadroomSettings.mockReturnValueOnce({ mode: 'aggressive', prefixDecay: true, thinkingCap: 4096 } as never)
    const r = await invoke('tokenSavings:set-settings', { mode: 'aggressive' })
    expect(M.setHeadroomSettings).toHaveBeenCalledWith({ mode: 'aggressive' })
    expect(M.saveSettingsToDisk).toHaveBeenCalled()
    // The proxy is told the NORMALISED result, not the raw patch — a partial patch must not
    // blank out the fields it did not mention.
    expect(M.setProxyMode).toHaveBeenCalledWith('aggressive')
    expect(M.setProxyDecay).toHaveBeenCalledWith(true)
    expect(M.setProxyThinkingCap).toHaveBeenCalledWith(4096)
    expect(r).toEqual({ success: true, data: { mode: 'aggressive', prefixDecay: true, thinkingCap: 4096 } })
  })

  it('set-settings with the proxy switched off stops routing new launches and starts nothing', async () => {
    M.pickFreePort.mockClear(); M.startProxy.mockClear(); M.setProxyEnabled.mockClear()
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, wireProxy: false } as never)
    expect((await invoke('tokenSavings:set-settings', { wireProxy: false })).success).toBe(true)
    expect(M.setProxyEnabled).toHaveBeenCalledWith(false)
    expect(M.pickFreePort).not.toHaveBeenCalled()
  })

  it('set-settings switching the proxy back on starts the child when none is running', async () => {
    M.pickFreePort.mockClear(); M.startProxy.mockClear()
    M.pickFreePort.mockResolvedValueOnce(51234)
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, wireProxy: true } as never)
    await invoke('tokenSavings:set-settings', { wireProxy: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(M.setProxyEnabled).toHaveBeenCalledWith(true)
    expect(M.startProxy).toHaveBeenCalledWith({ port: 51234 })
  })

  it('set-settings never starts a second child over a running one', async () => {
    M.pickFreePort.mockClear(); M.startProxy.mockClear()
    M.isProxyStarted.mockReturnValueOnce(true)
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, wireProxy: true } as never)
    await invoke('tokenSavings:set-settings', { wireProxy: true })
    expect(M.pickFreePort).not.toHaveBeenCalled()
  })

  it('set-settings re-checks after the port lookup: started meanwhile, switched off, or no port', async () => {
    const flip = async () => { await invoke('tokenSavings:set-settings', { wireProxy: true }); await new Promise((r) => setTimeout(r, 0)) }
    M.startProxy.mockClear()
    // a second flip won the race
    M.pickFreePort.mockResolvedValueOnce(51235); M.isProxyStarted.mockReturnValueOnce(false).mockReturnValueOnce(true)
    await flip()
    // the user switched it straight back off
    M.pickFreePort.mockResolvedValueOnce(51236); M.isProxyEnabled.mockReturnValueOnce(false)
    await flip()
    // no free port
    M.pickFreePort.mockResolvedValueOnce(0)
    await flip()
    expect(M.startProxy).not.toHaveBeenCalled()
  })

  it('a start that does not happen says so, so no launch waits out the cap for it', async () => {
    const flip = async () => { await invoke('tokenSavings:set-settings', { wireProxy: true }); await new Promise((r) => setTimeout(r, 0)) }
    M.startProxy.mockClear(); M.abandonProxyStart.mockClear()
    for (let i = 0; i < 3; i++) M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, wireProxy: true } as never)
    M.pickFreePort.mockResolvedValueOnce(0)
    await flip()
    expect(M.abandonProxyStart).toHaveBeenCalledTimes(1)
    M.pickFreePort.mockRejectedValueOnce(new Error('no ports'))
    await flip()
    expect(M.abandonProxyStart).toHaveBeenCalledTimes(2)
    // started meanwhile by another flip: that child answers, nothing to abandon
    M.pickFreePort.mockResolvedValueOnce(51237); M.isProxyStarted.mockReturnValueOnce(false).mockReturnValueOnce(true).mockReturnValueOnce(true)
    await flip()
    expect(M.abandonProxyStart).toHaveBeenCalledTimes(2)
    expect(M.startProxy).not.toHaveBeenCalled()
  })

  it('set-settings still returns ok when the switch itself throws', async () => {
    M.setProxyEnabled.mockImplementationOnce(() => { throw new Error('proxy down') })
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, wireProxy: true } as never)
    expect((await invoke('tokenSavings:set-settings', { wireProxy: true })).success).toBe(true)
  })

  it('set-settings re-tiers through the floor when the tier or the floor changes', async () => {
    M.setProxyMode.mockClear(); M.resolveWireMode.mockClear()
    M.resolveWireMode.mockReturnValueOnce('max')
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, mode: 'aggressive', floorControl: true } as never)
    await invoke('tokenSavings:set-settings', { mode: 'aggressive' })
    expect(M.resolveWireMode).toHaveBeenCalledWith('aggressive', expect.anything(), 'legacy')
    expect(M.setProxyMode).toHaveBeenCalledWith('max')
    // Turning the floor off drops straight to the selector's tier, no ledger consulted.
    M.setProxyMode.mockClear(); M.resolveWireMode.mockClear()
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, mode: 'aggressive', floorControl: false } as never)
    await invoke('tokenSavings:set-settings', { floorControl: false })
    expect(M.resolveWireMode).not.toHaveBeenCalled()
    expect(M.setProxyMode).toHaveBeenCalledWith('aggressive')
  })

  it('set-settings asks the floor about the policy the proxy RUNS, not the one Settings now selects', async () => {
    // The proxy froze `late` at launch; Settings has since been switched to legacy for the next start.
    // Escalating the running proxy's window on the strength of the selection would change a live run.
    M.setProxyMode.mockClear(); M.resolveWireMode.mockClear()
    M.getProxyFirstSight.mockReturnValueOnce('late')
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, mode: 'aggressive', floorControl: true, firstSightElision: 'legacy' } as never)
    await invoke('tokenSavings:set-settings', { mode: 'aggressive' })
    expect(M.resolveWireMode).toHaveBeenCalledWith('aggressive', expect.anything(), 'late')
  })

  it('set-settings saves a change of the first-sight policy and pushes nothing live: it is frozen for the run', async () => {
    M.setProxyMode.mockClear(); M.resolveWireMode.mockClear(); M.setProxyFirstSight.mockClear(); M.saveSettingsToDisk.mockClear()
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, firstSightElision: 'legacy' } as never)
    const r = await invoke('tokenSavings:set-settings', { firstSightElision: 'legacy' })
    expect(r.success).toBe(true)
    expect(r.data.firstSightElision).toBe('legacy')
    expect(M.saveSettingsToDisk).toHaveBeenCalled()
    expect(M.setProxyFirstSight).not.toHaveBeenCalled()
    expect(M.setProxyMode).not.toHaveBeenCalled()
    expect(M.resolveWireMode).not.toHaveBeenCalled()
  })

  it('set-settings takes the context cap through the real validator, saves it, and pushes nothing to the proxy: it is read at launch', async () => {
    // The mocked setter is routed to the real settings module here, so the channel is proved end to end:
    // what Settings sends is what the validator accepts, and nothing about the cap reaches the proxy child.
    const real = await vi.importActual<typeof import('../../src/main/headroom/config')>('../../src/main/headroom/config')
    real.resetSettings()
    try {
      const send = async (payload: unknown) => {
        M.setHeadroomSettings.mockImplementationOnce(((p: Record<string, unknown>) => real.setSettings(p as never)) as never)
        return invoke('tokenSavings:set-settings', payload)
      }
      M.setProxyMode.mockClear(); M.setProxyDecay.mockClear(); M.setProxyThinkingCap.mockClear()
      M.setProxyFirstSight.mockClear(); M.setProxyEnabled.mockClear(); M.saveSettingsToDisk.mockClear(); M.resolveWireMode.mockClear()

      expect((await send({})).data.contextCap).toBe(0)
      expect((await send({ contextCap: 300_000 })).data.contextCap).toBe(300_000)
      expect(M.saveSettingsToDisk).toHaveBeenCalled()
      // A value the validator refuses leaves the choice where it was, whatever shape it arrives in.
      for (const bad of [12, 50_000, 5_000_000, 250_000.5, '400000', null, true, {}, []]) {
        expect((await send({ contextCap: bad })).data.contextCap, JSON.stringify(bad)).toBe(300_000)
      }
      // A payload about something else, or none, leaves it too.
      expect((await send({ steering: false })).data.contextCap).toBe(300_000)
      expect((await send(null)).data.contextCap).toBe(300_000)
      expect((await send({ contextCap: 200_000 })).data.contextCap).toBe(200_000)
      expect((await send({ contextCap: 0 })).data.contextCap).toBe(0)

      // Nothing about a window reaches the proxy: not the tier, not the policy, not as any argument.
      expect(M.setProxyMode).not.toHaveBeenCalled()
      expect(M.setProxyFirstSight).not.toHaveBeenCalled()
      expect(M.resolveWireMode).not.toHaveBeenCalled()
      const pushed = JSON.stringify([...M.setProxyDecay.mock.calls, ...M.setProxyThinkingCap.mock.calls, ...M.setProxyEnabled.mock.calls])
      expect(pushed).not.toMatch(/300000|200000|400000/)
    } finally {
      real.resetSettings()
    }
  })

  it('set-settings leaves a floor-raised tier alone when an unrelated box changes', async () => {
    M.setProxyMode.mockClear(); M.resolveWireMode.mockClear()
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, steering: false } as never)
    await invoke('tokenSavings:set-settings', { steering: false })
    expect(M.setProxyMode).not.toHaveBeenCalled()
    expect(M.resolveWireMode).not.toHaveBeenCalled()
  })

  it('set-settings still returns ok when the floor lookup throws', async () => {
    M.setProxyMode.mockClear()
    M.resolveWireMode.mockImplementationOnce(() => { throw new Error('ledger unreadable') })
    M.setHeadroomSettings.mockReturnValueOnce({ ...BASE_HR, mode: 'max', floorControl: true } as never)
    expect((await invoke('tokenSavings:set-settings', { mode: 'max' })).success).toBe(true)
    expect(M.setProxyMode).not.toHaveBeenCalled()
  })

  it('get-proxy-status reports the switch, the child, any bypass var and the tier actually in force', async () => {
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, mode: 'aggressive' })
    M.isProxyEnabled.mockReturnValueOnce(true); M.isProxyStarted.mockReturnValueOnce(true)
    M.isProxyHealthy.mockReturnValueOnce(false); M.userRoutingVar.mockReturnValueOnce('HTTPS_PROXY')
    M.getProxyMode.mockReturnValueOnce('max')
    M.getProxyFirstSight.mockReturnValueOnce('legacy')
    expect(await invoke('tokenSavings:get-proxy-status')).toEqual({
      success: true,
      data: {
        enabled: true, running: true, healthy: false, bypassVar: 'HTTPS_PROXY', selectedMode: 'aggressive', effectiveMode: 'max',
        selectedFirstSight: 'late', effectiveFirstSight: 'legacy',
      },
    })
  })

  it('set-settings treats a missing payload as an empty patch, not undefined', async () => {
    // setSettings(undefined) would read as "replace everything with defaults" in a spread-based
    // merge; `p || {}` is what keeps a no-op call a no-op.
    await invoke('tokenSavings:set-settings', null)
    expect(M.setHeadroomSettings).toHaveBeenCalledWith({})
  })

  it('set-settings still returns ok when the proxy refuses the new mode', async () => {
    // Each proxy push is guarded separately on purpose: the settings are already saved, so a
    // dead proxy must not make the user think their choice was rejected.
    M.setProxyMode.mockImplementationOnce(() => { throw new Error('proxy down') })
    M.setProxyDecay.mockImplementationOnce(() => { throw new Error('proxy down') })
    M.setProxyThinkingCap.mockImplementationOnce(() => { throw new Error('proxy down') })
    M.setHeadroomSettings.mockReturnValueOnce({ mode: 'balanced' } as never)
    expect(await invoke('tokenSavings:set-settings', { mode: 'balanced' })).toEqual({ success: true, data: { mode: 'balanced' } })
  })

  it('set-settings still returns ok when the settings file cannot be written', async () => {
    M.saveSettingsToDisk.mockImplementationOnce(() => { throw new Error('disk full') })
    M.setHeadroomSettings.mockReturnValueOnce({ mode: 'balanced' } as never)
    expect((await invoke('tokenSavings:set-settings', {})).success).toBe(true)
  })

  it('get-receipt and get-unified-receipt report different layers', async () => {
    expect(await invoke('tokenSavings:get-receipt')).toEqual({ success: true, data: { layer: 'mcp', savedTokens: 11 } })
    expect(await invoke('tokenSavings:get-unified-receipt'))
      .toEqual({ success: true, data: { cumulative: { savedTokens: 42, requests: 3, outputTokens: 900 } } })
  })

  it('get-proxy-receipt reports the wire layer', async () => {
    expect(await invoke('tokenSavings:get-proxy-receipt'))
      .toEqual({ success: true, data: { cumulative: { outputTokens: 1000, requests: 10, savedTokens: 7 } } })
  })

  it('get-elision-health reports the live elision view, reading a proxy ledger with no turn counters as zero', async () => {
    const r = await invoke('tokenSavings:get-elision-health')
    expect(r.success).toBe(true)
    expect(r.data).toMatchObject({ windowSize: 2000, classes: [], firstSight: { verdict: 'unknown' }, regime: 'unknown' })
    // The proxy ledger is mocked here without retrievalTurns, so the view must not need them.
    expect(r.data.turns).toMatchObject({ count: 0, units: 0, costBasis: 'assumed', sharePct: null })
  })

  it('get-elision-health returns err() rather than throwing into the IPC bridge', async () => {
    M.summarizeProxySavings.mockImplementationOnce(() => { throw new Error('ledger unreadable') })
    expect(await invoke('tokenSavings:get-elision-health')).toEqual({ success: false, error: 'ledger unreadable' })
  })

  it('get-output-economy passes a set thinking cap through', async () => {
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, thinkingCap: 8192 })
    expect(await invoke('tokenSavings:get-output-economy')).toEqual({ success: true, data: { verdict: 'no-effect' } })
    expect(M.outputEconomyReport).toHaveBeenCalledWith(8192)
  })

  it('get-output-economy reports a cap of 0 as null, not as a 0-token cap', async () => {
    // `|| null`: 0 means "off". Forwarded as 0 it would read as "cap everything at zero tokens".
    M.getHeadroomSettings.mockReturnValue({ ...BASE_HR, thinkingCap: 0 })
    await invoke('tokenSavings:get-output-economy')
    expect(M.outputEconomyReport).toHaveBeenCalledWith(null)
  })

  it('get-output-economy returns err() rather than throwing into the IPC bridge', async () => {
    M.outputEconomyReport.mockImplementationOnce(() => { throw new Error('ledger unreadable') })
    expect(await invoke('tokenSavings:get-output-economy')).toEqual({ success: false, error: 'ledger unreadable' })
  })

  it('export-receipt signs the CUMULATIVE totals and renders markdown by default', async () => {
    const r = await invoke('tokenSavings:export-receipt', {})
    expect(M.issueReceipt).toHaveBeenCalledWith({ savedTokens: 42, requests: 3, outputTokens: 900 }, expect.any(Number))
    expect(r.success).toBe(true)
    expect(r.data.text).toBe('# receipt')
  })

  it('export-receipt renders JSON only when json is asked for', async () => {
    const r = await invoke('tokenSavings:export-receipt', { format: 'json' })
    expect(r.data.text).toBe('{"receipt":true}')
    expect(M.renderReceiptMarkdown).not.toHaveBeenCalledWith(expect.anything(), 'json')
  })

  it('export-receipt returns err() when the identity key is missing', async () => {
    M.issueReceipt.mockImplementationOnce(() => { throw new Error('no signing identity') })
    expect(await invoke('tokenSavings:export-receipt', {})).toEqual({ success: false, error: 'no signing identity' })
  })
})

// ===========================================================================
// The ledger flush callbacks index.ts hands to the two savings ledgers.
// ===========================================================================
describe('headroom ledger flush debounce', () => {
  it('collapses a burst of ledger writes into a single disk write', async () => {
    const flush = cbOf(M.setLedgerFlush)
    M.saveLedgerToDisk.mockClear()
    vi.useFakeTimers()
    try {
      flush(); flush(); flush()
      // The whole point of the debounce: the ledger is touched on every request, and the hot
      // path must not pay a write each time.
      expect(M.saveLedgerToDisk).not.toHaveBeenCalled()
      vi.advanceTimersByTime(2000)
      expect(M.saveLedgerToDisk).toHaveBeenCalledTimes(1)
      // ...and the timer must re-arm, or the second minute of a session never persists.
      flush()
      vi.advanceTimersByTime(2000)
      expect(M.saveLedgerToDisk).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('flushes proxy totals, the depth curve and the output experiment on ONE timer', async () => {
    const flush = cbOf(M.setProxyLedgerFlush)
    M.saveProxyTotalsToDisk.mockClear()
    M.saveDepthCurveToDisk.mockClear()
    M.flushOutputEconomy.mockClear()
    vi.useFakeTimers()
    try {
      flush(); flush()
      vi.advanceTimersByTime(3000)
      // Three sinks, one timer: the experiment samples the ledger, so they must never disagree
      // about which requests happened.
      expect(M.saveProxyTotalsToDisk).toHaveBeenCalledTimes(1)
      expect(M.saveDepthCurveToDisk).toHaveBeenCalledTimes(1)
      expect(M.flushOutputEconomy).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
})

// ===========================================================================
// Proxy wiring: the result / stash / spawner callbacks, and the launch-time
// floor-control decision.
// ===========================================================================
describe('headroom proxy wiring', () => {
  it('reads the env block of Claude Code settings.json for the routing check', () => {
    const read = cbOf(M.setAgentEnvReader) as () => Record<string, unknown> | null
    const isSettings = (p: unknown) => String(p).replace(/\\/g, '/').endsWith('/scratch/home/.claude/settings.json')
    const [exists0, read0] = [M.existsSync.getMockImplementation(), M.readFileSync.getMockImplementation()]
    const serve = (text: string | null) => {
      M.existsSync.mockImplementation(((p: unknown) => (isSettings(p) ? text !== null : false)) as never)
      M.readFileSync.mockImplementation(((p: unknown) => (isSettings(p) ? text : '')) as never)
    }
    try {
      serve(JSON.stringify({ env: { HTTPS_PROXY: 'http://corp:8080' } }))
      expect(read()).toEqual({ HTTPS_PROXY: 'http://corp:8080' })
      serve(JSON.stringify({ env: ['HTTPS_PROXY'] }))
      expect(read()).toBeNull()
      serve(JSON.stringify({ env: 'HTTPS_PROXY=x' }))
      expect(read()).toBeNull()
      serve(JSON.stringify({ model: 'opus' }))
      expect(read()).toBeNull()
      serve('{ not json')
      expect(read()).toBeNull()
      serve(null)
      expect(read()).toBeNull()
      // A blank home leaves claudeDir '', and joined that is a settings.json in the cwd.
      serve(JSON.stringify({ env: { HTTPS_PROXY: 'http://corp:8080' } }))
      M.resolveAgentIntegrationPaths.mockReturnValueOnce({ ...M.agentPaths, home: '', claudeDir: '', claudeJson: '' })
      const reads = M.readFileSync.mock.calls.length
      expect(read()).toBeNull()
      expect(M.readFileSync.mock.calls.length).toBe(reads)
    } finally {
      M.existsSync.mockImplementation(exists0 as never); M.readFileSync.mockImplementation(read0 as never)
    }
  })

  it('forwards a proxy result to the ledger and swallows a ledger fault', async () => {
    const onResult = cbOf(M.onProxyResult)
    onResult({ savedTokens: 5 })
    expect(M.recordProxyResult).toHaveBeenCalledWith({ savedTokens: 5 })
    M.recordProxyResult.mockImplementationOnce(() => { throw new Error('ledger wedged') })
    // A bookkeeping failure must not propagate into the response path that is mid-flight.
    expect(() => onResult({ savedTokens: 6 })).not.toThrow()
  })

  it('a proxy result that earns a depth offer is sent to the window, and an offer fault is swallowed (v1.59.0)', async () => {
    const onResult = cbOf(M.onProxyResult)
    const offer = { terminalId: 't-1', messages: 120, savingPct: 55 }
    M.depthOfferFor.mockReturnValueOnce(offer)
    mockWebContents.send.mockClear()
    onResult({ terminal: 't-1' })
    expect(mockWebContents.send).toHaveBeenCalledWith('agent:depth-offer', offer)
    mockWebContents.send.mockClear()
    onResult({ terminal: 't-1' })
    expect(mockWebContents.send).not.toHaveBeenCalledWith('agent:depth-offer', expect.anything())
    M.depthOfferFor.mockImplementationOnce(() => { throw new Error('curve wedged') })
    expect(() => onResult({ terminal: 't-1' })).not.toThrow()
  })

  it('a subagent task from the proxy is routed, and its answer goes back to the proxy (v1.57.0)', async () => {
    const onTask = cbOf(M.onProxyAgentTask)
    M.setProxyAgentRoute.mockClear()
    // an unrouted pane: told to leave the subagent alone
    onTask({ terminal: 'nope', key: 3, task: 'find the callers', asked: 'opus' })
    await vi.waitFor(() => expect(M.setProxyAgentRoute).toHaveBeenCalledWith('nope', 3, null, null, false, false))
    const mr = await import('../../src/main/messageRouter')
    // A home pane's subagent reaches the proxy marked as one, so struggling is held under its effort (R2-I1).
    mr.registerTerminal('home-2', false)
    mr.setTerminalHome('home-2', 'opus')
    onTask({ terminal: 'home-2', key: 5, task: 'find every caller of routePrompt', asked: 'opus' })
    await vi.waitFor(() => expect(M.setProxyAgentRoute).toHaveBeenCalledWith('home-2', 5, expect.anything(), expect.anything(), true, true))
    mr.forgetTerminal('home-2')
    // MODELHOME: a step down from a terminal's home reaches the proxy flagged as one (setRoute's down).
    mr.registerTerminal('home-1', false)
    mr.setTerminalHome('home-1', 'opus')
    M.setProxyRoute.mockClear()
    await mr.routePrompt({ terminalId: 'home-1', prompt: 'fix the failing terminalManager test' })
    expect(M.setProxyRoute).toHaveBeenLastCalledWith('home-1', 'sonnet', expect.anything(), true, true)
    mr.forgetTerminal('home-1')
    expect(() => onTask(undefined)).not.toThrow()
  })

  it('a Codex turn from the proxy is routed, and a failure still answers it (v1.58.0)', async () => {
    const onTurn = cbOf(M.onProxyCodexTurn)
    M.setProxyCodexRoute.mockClear()
    // an unknown terminal: told to run the turn as Codex asked
    onTurn({ terminal: 'nope', key: 4, task: 'fix it', asked: 'medium' })
    await vi.waitFor(() => expect(M.setProxyCodexRoute).toHaveBeenCalledWith('nope', 4, null))
    // the router throwing (a bad frame) still answers null rather than leaving the turn waiting
    M.setProxyCodexRoute.mockClear()
    M.setProxyCodexRoute.mockImplementationOnce(() => { throw new Error('child gone') })
    onTurn({ terminal: 'nope', key: 5, task: 'x', asked: 'low' })
    await vi.waitFor(() => expect(M.setProxyCodexRoute).toHaveBeenCalledTimes(2))
    expect(M.setProxyCodexRoute).toHaveBeenLastCalledWith('nope', 5, null)
    const mr = await import('../../src/main/messageRouter')
    // a closed Codex terminal is forgotten in the proxy too
    mr.registerTerminal('cx-1', false, true)
    mr.forgetTerminal('cx-1')
    expect(M.forgetProxyCodexTerminal).toHaveBeenCalledWith('cx-1')
  })

  it('commits every stashed original, and one bad stash does not lose the rest', async () => {
    const onStash = cbOf(M.onProxyStash)
    M.ccrPut.mockClear()
    M.ccrPut.mockImplementationOnce(() => { throw new Error('disk full') })
    const meta = { kind: 'compact', tool: 'Read', chars: 5000, view: 1100 }
    onStash({ stashes: [{ token: 't1', original: 'A' }, { token: 't2', original: 'B', meta }] })
    // Second stash still lands: retrieve_full on t2 must work even though t1 could not be written.
    expect(M.ccrPut).toHaveBeenCalledTimes(2)
    // ...and carries what the proxy recorded about how it was elided, for the elision ledger.
    expect(M.ccrPut).toHaveBeenLastCalledWith('t2', 'B', 'proxy', meta)
    expect(M.ccrPut).toHaveBeenNthCalledWith(1, 't1', 'A', 'proxy', undefined)
  })

  it('restores the measured totals and the fitted depth curve from disk at boot', () => {
    // Both live under userData/headroom and both must be READ BACK at launch: a curve rebuilt
    // from scratch each launch never reaches its minimum sample count and the advisory stays
    // silent forever, and a ledger starting at zero reports a month's savings as a session's.
    const hrDir = join(tmpdir(), 'headroom')
    expect(M.loadProxyBaseFromDisk).toHaveBeenCalledWith(hrDir)
    expect(M.loadDepthCurveFromDisk).toHaveBeenCalledWith(hrDir)
  })
})

// ===========================================================================
// The gateway's human-in-the-loop prompt. Shipped inert before this existed:
// `defaultDecision:'ask'` resolves to deny when there is nobody to ask.
// ===========================================================================
describe('MCP gateway prompt', () => {
  const prompt = (): any => cbOf(M.setGatewayPrompt)

  beforeEach(() => {
    windowRegistry.focused = mockMainWindow
    windowRegistry.all = [mockMainWindow]
    M.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: false } as never)
    M.setGatewayPolicy.mockClear()
  })

  it('fails CLOSED when there is no window to ask', async () => {
    windowRegistry.focused = null
    windowRegistry.all = []
    // Headless or fully-closed: the call must be refused, never silently allowed and never hung.
    await expect(prompt()('srv', 'tool', [])).rejects.toThrow('no window to ask')
  })

  it('falls back to the first open window when none is focused', async () => {
    windowRegistry.focused = null
    windowRegistry.all = [mockMainWindow]
    await prompt()('srv', 'tool', [])
    expect(M.showMessageBox).toHaveBeenCalledWith(mockMainWindow, expect.anything())
  })

  it('names the server and tool, and lists deduped finding labels', async () => {
    await prompt()('github', 'create_issue', [{ label: 'AWS key' }, { label: 'AWS key' }, { label: 'JWT' }])
    const opts = M.showMessageBox.mock.calls.at(-1)![1] as any
    expect(opts.message).toBe('An agent wants to call "create_issue" on the MCP server "github".')
    // Deduped: three hits of the same rule is one thing to tell the user about, not three.
    expect(opts.detail).toBe('Its arguments look like they contain: AWS key, JWT.')
    // Deny is both default and cancel, so Esc / Enter-on-nothing cannot approve a call.
    expect(opts.defaultId).toBe(0)
    expect(opts.cancelId).toBe(0)
  })

  it('says plainly when nothing was detected rather than leaving the detail blank', async () => {
    await prompt()('github', 'list_repos', [])
    expect((M.showMessageBox.mock.calls.at(-1)![1] as any).detail).toBe('No secrets were detected in its arguments.')
  })

  it('button 0 denies', async () => {
    M.showMessageBox.mockResolvedValueOnce({ response: 0 } as never)
    expect(await prompt()('srv', 'tool', [])).toBe('deny')
  })

  it('button 1 allows ONCE — nothing is written to the policy', async () => {
    M.showMessageBox.mockResolvedValueOnce({ response: 1 } as never)
    expect(await prompt()('srv', 'tool', [])).toBe('allow')
    // "Allow once" that quietly persisted would be a consent bug, not a convenience.
    expect(M.setGatewayPolicy).not.toHaveBeenCalled()
  })

  it('button 2 allows AND remembers, so the next identical call skips the dialog', async () => {
    M.showMessageBox.mockResolvedValueOnce({ response: 2 } as never)
    expect(await prompt()('github', 'create_issue', [])).toBe('allow')
    expect(M.remember).toHaveBeenCalledWith({ rules: [] }, 'github', 'create_issue', 'allow')
    expect(M.setGatewayPolicy).toHaveBeenCalledWith(expect.objectContaining({ remembered: ['github', 'create_issue', 'allow'] }))
  })
})

// ===========================================================================
// The MCP operator verbs — CLI-only tools with no renderer surface at all.
// ===========================================================================
describe('MCP tool table — operator verbs', () => {
  it('memoryCorrect maps the tool payload onto a correction record', async () => {
    await mcp().memoryCorrect({ id: 'm1', kind: 'retract', reason: 'wrong repo', replacement: undefined })
    expect(M.correctMemory).toHaveBeenCalledWith({ id: 'm1', kind: 'retract', reason: 'wrong repo', replacement: undefined })
  })

  it('memoryCorrect releases what the memory replaced only when the correction took, and a host failure is swallowed', async () => {
    MEMC.memoryReleaseSupersedes.mockClear()
    M.correctMemory.mockReturnValueOnce({ ok: false, error: 'unknown kind' } as never)
    await mcp().memoryCorrect({ id: 'm1', kind: 'nope', reason: 'r' })
    expect(MEMC.memoryReleaseSupersedes).not.toHaveBeenCalled()
    M.correctMemory.mockReturnValueOnce({ ok: true } as never)
    MEMC.memoryReleaseSupersedes.mockRejectedValueOnce(new Error('host gone') as never)
    expect(await mcp().memoryCorrect({ id: 'm2', kind: 'retract', reason: 'r' })).toEqual({ ok: true })
    expect(MEMC.memoryReleaseSupersedes).toHaveBeenCalledWith('m2')
    await new Promise((r) => setImmediate(r)) // the rejection is handled, not left unhandled
  })

  it('gatewayListTools / gatewayCall / retrieveFull forward to the gateway runtime', async () => {
    expect(await mcp().gatewayListTools()).toEqual([{ name: 'upstream.tool' }])
    await mcp().gatewayCall({ server: 's', tool: 't', args: { a: 1 } })
    expect(M.gatewayCall).toHaveBeenCalledWith({ server: 's', tool: 't', args: { a: 1 } })
    expect(mcp().retrieveFull('hr_tok')).toEqual({ ok: true, text: 'full' })
    expect(M.headroomRetrieveFull).toHaveBeenCalledWith('hr_tok', undefined)
  })

  describe('agentExec', () => {
    it('omits every optional field the caller did not supply', async () => {
      await mcp().agentExec({ prompt: 'summarise the repo' })
      const [req] = M.runHeadless.mock.calls.at(-1)!
      // Spread-if-present, not `agent: opts.agent`: an explicit `undefined` would override
      // runHeadless's own default agent.
      // A read-only run is isolated, and says why when it can't be (SEC-1).
      expect(req).toEqual({ task: 'summarise the repo', isolated: true, isolationReason: true })
    })

    it('forwards write:false, and clamps timeoutMs:0 up to the floor — falsy is not the same as absent', async () => {
      await mcp().agentExec({ prompt: 'p', agent: 'codex', model: 'o3', cwd: '/repo', write: false, timeoutMs: 0 })
      const [req] = M.runHeadless.mock.calls.at(-1)!
      // `!== undefined` rather than truthiness: dropping write:false would let a CI job commit.
      // And 0 is deliver's "no limit", so the verb may no longer start an unbounded run.
      expect(req).toEqual({ task: 'p', agent: 'codex', model: 'o3', cwd: '/repo', write: false, timeoutMs: 10_000, isolated: true, isolationReason: true })
    })

    it('clamps a timeout past an hour down to the ceiling', async () => {
      await mcp().agentExec({ prompt: 'p', timeoutMs: 24 * 3_600_000 })
      const [req] = M.runHeadless.mock.calls.at(-1)!
      expect(req).toEqual({ task: 'p', timeoutMs: 3_600_000, isolated: true, isolationReason: true })
    })

    it('leaves a write run unisolated, as the person asked for one that changes the repo', async () => {
      await mcp().agentExec({ prompt: 'p', agent: 'codex', write: true })
      const [req] = M.runHeadless.mock.calls.at(-1)!
      expect(req).toEqual({ task: 'p', agent: 'codex', write: true })
    })

    it('refuses an unknown agent before anything runs', async () => {
      M.runHeadless.mockClear()
      // Before, an unknown name fell through execCommand and quietly ran agy.
      await expect(mcp().agentExec({ prompt: 'p', agent: 'agy' })).rejects.toThrow(/^Invalid agent/)
      expect(M.runHeadless).not.toHaveBeenCalled()
    })

    it('primes the run with a project-scoped primer when given a cwd', async () => {
      M.runHeadless.mockImplementationOnce(async (_req: any, deps: any) => ({ primer: await deps.primer('/work/termpolis') }))
      const r = await mcp().agentExec({ prompt: 'p' })
      const [, opts] = M.buildContextPrimer.mock.calls.at(-1)!
      expect(opts.query).toBe('recent work, decisions, conventions, and context for termpolis')
      expect(opts.project).toBe('termpolis')
      expect(opts.projectPath).toBe('/work/termpolis')
      expect(opts.limit).toBe(12)
      expect(opts.maxSnippetChars).toBe(400)
      expect(typeof opts.recent).toBe('function') // the freshness lane, as in every other digest
      expect(r).toEqual({ primer: 'PRIMER TEXT' })
    })

    it('searches through the correction overlay, like every other path that reaches an agent', async () => {
      // A memory someone retracted must not reach a headless run's digest: a correction binds to the memory, not to the tool.
      M.runHeadless.mockImplementationOnce(async (_req: any, deps: any) => ({ primer: await deps.primer('/work/termpolis') }))
      await mcp().agentExec({ prompt: 'p' })
      const [search] = M.buildContextPrimer.mock.calls.at(-1)!
      const { applyCorrections } = await import('../../src/main/memoryCorrectionStore')
      vi.mocked(applyCorrections).mockImplementationOnce(((rows: Array<{ id: string }>) => rows.filter((r) => r.id !== 'gone')) as never)
      MEMC.memorySearch.mockResolvedValueOnce([{ id: 'gone' }, { id: 'kept' }] as never)
      expect(await search({ query: 'q' })).toEqual([{ id: 'kept' }])
    })

    // HOLD-B #50: someone waits on a headless run (a terminal, a git hook, the other computer of a linked job), so its reads go
    // ahead of the memory host's background work, as an Ask's do, and stop when the run is cancelled. Rerank stays as it was.
    it('reads on the interactive lane with the signal of the run, rerank left as it was', async () => {
      const ctl = new AbortController()
      M.runHeadless.mockImplementationOnce(async (_req: any, deps: any) => ({ primer: await deps.primer('/work/termpolis', ctl.signal) }))
      await mcp().agentExec({ prompt: 'p' })
      const [search, opts] = M.buildContextPrimer.mock.calls.at(-1)!
      expect(opts.signal).toBe(ctl.signal)
      MEMC.memorySearch.mockClear()
      MEMC.memorySearch.mockResolvedValueOnce([] as never)
      await search({ query: 'q', limit: 4, signal: ctl.signal })
      const [sent] = MEMC.memorySearch.mock.calls.at(-1)! as [Record<string, unknown>]
      expect(sent).toMatchObject({ query: 'q', lane: 'interactive', signal: ctl.signal })
      expect(sent).not.toHaveProperty('rerank')
      MEMC.memoryList.mockClear()
      MEMC.memoryList.mockResolvedValueOnce([] as never)
      await opts.recent({ limit: 3, project: 'termpolis' })
      expect(MEMC.memoryList.mock.calls.at(-1)![0]).toMatchObject({ lane: 'interactive', signal: ctl.signal })
      // A run with no signal (the CLI verb) sends none.
      M.runHeadless.mockImplementationOnce(async (_req: any, deps: any) => ({ primer: await deps.primer('/work/termpolis') }))
      await mcp().agentExec({ prompt: 'p' })
      const [, plain] = M.buildContextPrimer.mock.calls.at(-1)!
      expect(plain).not.toHaveProperty('signal')
    })

    it('falls back to a generic primer query when there is no cwd', async () => {
      M.runHeadless.mockImplementationOnce(async (_req: any, deps: any) => ({ primer: await deps.primer('') }))
      await mcp().agentExec({ prompt: 'p' })
      const [, opts] = M.buildContextPrimer.mock.calls.at(-1)!
      expect(opts.query).toBe('recent work, key decisions, and conventions')
      // An empty project must become undefined, not '': '' would scope the search to a project
      // named empty-string and return nothing.
      expect(opts.project).toBeUndefined()
      expect(opts.projectPath).toBeUndefined()
    })

    it('files what the run learned under the headless-exec agent', async () => {
      M.runHeadless.mockImplementationOnce(async (_req: any, deps: any) => await deps.remember({ content: 'the build needs node 22', project: 'termpolis' }))
      await mcp().agentExec({ prompt: 'p' })
      expect(MEMC.memoryWrite).toHaveBeenCalledWith({
        agentId: 'headless-exec', kind: 'result', content: 'the build needs node 22', project: 'termpolis',
      })
    })
  })

  describe('savingsReceipt', () => {
    it('rejects a verify payload that is not JSON, with advice rather than a stack', async () => {
      expect(mcp().savingsReceipt({ verify: 'not json at all' }))
        .toEqual({ ok: false, error: 'not valid JSON — pass the contents of a receipt file' })
      expect(M.checkReceipt).not.toHaveBeenCalled()
    })

    it('verifies a parsed receipt instead of issuing a new one', async () => {
      M.issueReceipt.mockClear()
      const r = mcp().savingsReceipt({ verify: '{"sig":"abc"}' })
      expect(M.checkReceipt).toHaveBeenCalledWith({ sig: 'abc' })
      expect(r).toEqual({ ok: true, verify: { valid: true } })
      // Verification must never mint — otherwise "check this receipt" silently issues one.
      expect(M.issueReceipt).not.toHaveBeenCalled()
    })

    it('issues a markdown receipt by default and JSON on request', async () => {
      expect(mcp().savingsReceipt({}).text).toBe('# receipt')
      expect(mcp().savingsReceipt({ format: 'json' }).text).toBe('{"receipt":true}')
    })
  })

  describe('recallBench', () => {
    beforeEach(() => {
      MEMC.memoryList.mockResolvedValue([] as never)
      MEMC.memoryGraphSample.mockResolvedValue({ nodes: [], edges: [] } as never)
    })

    it('clamps the sample size into [20, 1000]', async () => {
      await mcp().recallBench({ limit: 5 })
      expect(MEMC.memoryList.mock.calls.at(-1)![0].limit).toBe(20)
      expect(MEMC.memoryList.mock.calls.at(-1)![0].active).toBe(true) // a replaced memory is no probe target
      await mcp().recallBench({ limit: 99999 })
      expect(MEMC.memoryList.mock.calls.at(-1)![0].limit).toBe(1000)
      await mcp().recallBench({})
      expect(MEMC.memoryList.mock.calls.at(-1)![0].limit).toBe(200)
    })

    it('caps the graph sample at 300 even when more memories were listed', async () => {
      await mcp().recallBench({ limit: 900 })
      expect(MEMC.memoryGraphSample).toHaveBeenLastCalledWith({ limit: 300 })
    })

    it('collapses multiple edges from one memory into a single links list', async () => {
      MEMC.memoryList.mockResolvedValue([
        { id: 'a', content: 'A', ts: 1, project: 'p' },
        { id: 'b', content: 'B', ts: 2 },
        { id: 'x', content: 'X', ts: 3 },
        { id: 'y', content: 'Y', ts: 4 },
      ] as never)
      MEMC.memoryGraphSample.mockResolvedValue({ nodes: [], edges: [{ from: 'a', to: 'x' }, { from: 'a', to: 'y' }, { from: 'a', to: 'gone' }] } as never)
      await mcp().recallBench({})
      const [memories] = M.buildProbes.mock.calls.at(-1)!
      // Both edges land on 'a' (the second takes the push arm, not a fresh list); the edge to a memory
      // outside the active list ('gone': replaced, or out of scope) is no target a search could return...
      expect(memories[0]).toEqual({ id: 'a', content: 'A', ts: 1, project: 'p', links: ['x', 'y'] })
      // ...and a memory with no edges and no project carries neither key, rather than undefined
      // values a probe builder would have to defend against.
      expect(memories[1]).toEqual({ id: 'b', content: 'B', ts: 2 })
    })

    it('scores against the saved baseline and does NOT rebaseline by default', async () => {
      const r = await mcp().recallBench({})
      expect(M.checkRegression).toHaveBeenCalledWith({ score: 0.5 }, { base: null })
      // A bench that rebaselines every run can never report a regression.
      expect(M.saveBenchBaseline).not.toHaveBeenCalled()
      expect(r).toEqual({ ok: true, text: 'BENCH TEXT', result: { score: 0.5 }, verdict: { regressed: false }, saved: false })
    })

    it('rebaselines only on an explicit save', async () => {
      const r = await mcp().recallBench({ save: true })
      expect(M.baselineFrom).toHaveBeenCalledWith({ score: 0.5 })
      expect(M.saveBenchBaseline).toHaveBeenCalledWith({ base: { score: 0.5 } })
      expect(r.saved).toBe(true)
    })

    it('searches inside the project scope it was asked for', async () => {
      M.runBench.mockImplementationOnce(async (_p: any, search: any) => await search('needle', 5))
      await mcp().recallBench({ project: 'termpolis' })
      expect(MEMC.memorySearch).toHaveBeenCalledWith({ query: 'needle', limit: 5, project: 'termpolis' })
    })
  })
})

// ===========================================================================
// The remote bridge's readers and senders.
// ===========================================================================
describe('remote bridge host wiring', () => {
  const opts = (): any => {
    const calls = M.startRemoteBridgeHost.mock.calls
    if (calls.length === 0) throw new Error('startRemoteBridgeHost was never called')
    return calls[calls.length - 1][0]
  }

  it('starts on the port the MCP server actually bound, with a key of its own', async () => {
    // A bridge pointed at a port nothing is listening on is a bridge to nothing.
    expect(opts().mcpPort).toBe(9315)
    // Not the key in mcp-token: that one is limited while a job another computer started runs.
    const { getMcpBridgeKey } = await import('../../src/main/mcpLinkedWindow')
    expect(opts().mcpToken).toBe(getMcpBridgeKey())
    expect(opts().mcpToken).not.toBe('fake-token')
  })

  it('pushes status and events to the renderer on their own channels', () => {
    opts().sendStatus({ running: true })
    opts().sendEvent({ kind: 'terminal-data' })
    expect(mockWebContents.send).toHaveBeenCalledWith('remote:status-changed', { running: true })
    expect(mockWebContents.send).toHaveBeenCalledWith('remote:event', { kind: 'terminal-data' })
  })

  it('swallows a send into a window that has gone away', () => {
    mockWebContents.send.mockImplementationOnce(() => { throw new Error('Object has been destroyed') })
    // The phone disconnecting must not take down the bridge; the window is simply gone.
    expect(() => opts().sendStatus({ running: false })).not.toThrow()
    mockWebContents.send.mockImplementationOnce(() => { throw new Error('Object has been destroyed') })
    expect(() => opts().sendEvent({ kind: 'x' })).not.toThrow()
  })

  it('reads a terminal size through the terminal manager', () => {
    expect(opts().terminalSize('t-1')).toEqual({ cols: 80, rows: 24 })
    expect(M.getTerminalSize).toHaveBeenCalledWith('t-1')
  })

  it('returns null for a terminal with no buffered output instead of an empty session', () => {
    // null is what tells the phone "there is nothing here"; {output:''} would render as a live
    // terminal that has printed nothing.
    expect(opts().readRecent('no-such-terminal')).toBeNull()
  })

  it("asks Linked machines for its half of the bridge's init, every time", () => {
    // A factory, not a snapshot: Remote asks it again at every bridge start and crash respawn.
    M.linkedInitForRemote.mockReturnValueOnce({ enabled: true, links: [{ id: 'x' }] } as never)
    expect(opts().linkedInit()).toEqual({ enabled: true, links: [{ id: 'x' }] })
    expect(M.linkedInitForRemote).toHaveBeenCalled()
  })

  it("hands Linked machines its half of Start over: the links forgotten with the keys", () => {
    opts().linkedStartOver()
    expect(M.linkedStartOverForRemote).toHaveBeenCalledTimes(1)
  })
})

// ===========================================================================
// Linked machines' wiring: the bindings index.ts hands the service.
// ===========================================================================
describe('linked machines wiring', () => {
  const linked = (): any => {
    const calls = M.startLinkedHost.mock.calls as unknown as unknown[][]
    if (calls.length === 0) throw new Error('startLinkedHost was never called')
    return calls[calls.length - 1][0]
  }

  it('registers its channels at module scope, so Settings can ask before it starts', async () => {
    const { ipcMain } = (await import('electron')) as any
    expect(M.registerLinkedIpc).toHaveBeenCalledWith(ipcMain)
  })

  it('starts just before Remote, in the same userData, with the app version', () => {
    // Before: Remote's start() asks linkedInit at once, so the bridge comes up with both kinds of
    // room instead of coming up for phones and being restarted for links a moment later.
    expect(M.startLinkedHost.mock.invocationCallOrder[0]).toBeLessThan(M.startRemoteBridgeHost.mock.invocationCallOrder[0])
    const remote = (M.startRemoteBridgeHost.mock.calls.at(-1) as unknown as any[])[0]
    expect(linked().userDataDir).toBe(remote.userDataDir)
    expect(linked().version).toBe('1.25.2')
  })

  it('pushes status and events to the renderer on their own channels', () => {
    linked().sendStatus({ enabled: true })
    linked().sendEvent({ kind: 'error', message: 'x' })
    expect(mockWebContents.send).toHaveBeenCalledWith('linked:status-changed', { enabled: true })
    expect(mockWebContents.send).toHaveBeenCalledWith('linked:event', { kind: 'error', message: 'x' })
  })

  it('notifies a job another computer started, one notification per computer at a time', () => {
    M.notifications.length = 0
    linked().notifyJob({ tag: 'device:aa', title: 'build-box started a job here', body: 'b1' })
    linked().notifyJob({ tag: 'device:aa', title: 'build-box started a job here', body: 'b2' })
    linked().notifyJob({ tag: 'link:bb', title: 'desk started a job here', body: 'b3' })
    // The newer one from the same computer replaces the older; another computer's stands.
    expect(M.notifications.map((n) => [n.opts, n.shown, n.closed])).toEqual([
      [{ title: 'build-box started a job here', body: 'b1' }, 1, 1],
      [{ title: 'build-box started a job here', body: 'b2' }, 1, 0],
      [{ title: 'desk started a job here', body: 'b3' }, 1, 0],
    ])
  })

  it('opens Settings ▸ Linked machines on a click, with the window brought forward first', () => {
    M.notifications.length = 0
    linked().notifyJob({ tag: 'device:aa', title: 't', body: 'b' })
    mockMainWindow.restore.mockClear()
    mockMainWindow.isMinimized.mockReturnValueOnce(true)
    mockWebContents.send.mockClear()
    M.notifications[0].handlers.click()
    expect(mockMainWindow.restore).toHaveBeenCalledTimes(1)
    expect(mockMainWindow.show).toHaveBeenCalled()
    expect(mockMainWindow.focus).toHaveBeenCalled()
    expect(mockWebContents.send).toHaveBeenCalledWith('linked:show')
    // Not minimized: nothing to restore.
    M.notifications[0].handlers.click()
    expect(mockMainWindow.restore).toHaveBeenCalledTimes(1)
    // A window that has gone away opens nothing, and the click doesn't throw.
    mockMainWindow.show.mockImplementationOnce(() => { throw new Error('Object has been destroyed') })
    expect(() => M.notifications[0].handlers.click()).not.toThrow()
  })

  it('shows nothing where the system has no notifications', () => {
    M.notifications.length = 0
    M.notificationSupported.mockReturnValueOnce(false)
    linked().notifyJob({ tag: 'device:aa', title: 't', body: 'b' })
    expect(M.notifications).toEqual([])
  })

  it('swallows a send into a window that has gone away', () => {
    mockWebContents.send.mockImplementationOnce(() => { throw new Error('Object has been destroyed') })
    expect(() => linked().sendStatus({})).not.toThrow()
    mockWebContents.send.mockImplementationOnce(() => { throw new Error('Object has been destroyed') })
    expect(() => linked().sendEvent({ kind: 'error', message: 'x' })).not.toThrow()
  })

  it('runs a delegated job as termpolis exec runs one -- same deliver, same primer -- and never remembers it', async () => {
    await mcp().agentExec({ prompt: 'p' })
    const [, execDeps] = M.runHeadless.mock.calls.at(-1)! as any[]
    const req = { task: 'delegated', agent: 'codex', noRemember: true }
    await linked().runHeadless(req)
    const [sent, deps] = M.runHeadless.mock.calls.at(-1)! as any[]
    expect(sent).toBe(req)
    expect(deps.deliver).toBe(execDeps.deliver)
    expect(deps.primer).toBe(execDeps.primer)
    // Text another machine asked for must never become a later run's primer here.
    expect(deps).not.toHaveProperty('remember')
  })

  it("hands a delegated job Termpolis's MCP server, restricted: claude a config file, codex its own server", async () => {
    await linked().runHeadless({ task: 'delegated', agent: 'claude', noRemember: true })
    const [, deps] = M.runHeadless.mock.calls.at(-1)! as any[]
    M.writeFileSync.mockClear()
    const claude = deps.linkedJobMcp('0123456789ab', 'claude')
    const file = require('path').join(require('os').tmpdir(), 'termpolis-linked-0123456789ab.mcp.json')
    expect(claude.claudeMcpConfig).toBe(file)
    const [written, text] = M.writeFileSync.mock.calls.at(-1)! as any[]
    expect(written).toBe(file)
    const server = JSON.parse(text).mcpServers.termpolis
    expect(server.type).toBe('stdio')
    expect(server.args[0]).toMatch(/mcp-adapter[\\/]stdio-adapter\.cjs$/)
    expect(server.env.TERMPOLIS_LINKED_JOB).toBe('0123456789ab')
    // Worked out once: a second job reuses the same entry.
    deps.linkedJobMcp('0123456789ac', 'claude')
    expect(JSON.parse((M.writeFileSync.mock.calls.at(-1)! as any[])[1]).mcpServers.termpolis.command).toBe(server.command)
    M.unlinkSync.mockClear()
    claude.dispose()
    expect(M.unlinkSync).toHaveBeenCalledWith(file)

    // HOLD-A N1: with the registration an isolated run pins the kept server to, the same entry claude's file holds.
    const entryEnv = Object.fromEntries(Object.entries(server.env as Record<string, string>).filter(([k]) => k !== 'TERMPOLIS_LINKED_JOB'))
    expect(deps.linkedJobMcp('0123456789ab', 'codex')).toEqual({
      codexHasTermpolis: true,
      codexServer: { command: server.command, args: server.args, ...(Object.keys(entryEnv).length > 0 ? { env: entryEnv } : {}) },
    })
    expect(M.codexHasTermpolisServer).toHaveBeenCalledWith(M.agentPaths)
    M.codexHasTermpolisServer.mockReturnValueOnce(false)
    expect(deps.linkedJobMcp('0123456789ab', 'codex')).toBeNull()
  })

  it("tells a delegated job's CLI not to save its session where it can, and only a delegated job's", async () => {
    await linked().runHeadless({ task: 'delegated', agent: 'claude', noRemember: true })
    const [, deps] = M.runHeadless.mock.calls.at(-1)! as any[]
    expect(typeof deps.noPersist).toBe('function')
    await mcp().agentExec({ prompt: 'p' })
    const [, execDeps] = M.runHeadless.mock.calls.at(-1)! as any[]
    expect(execDeps).not.toHaveProperty('noPersist')
  })

  it('screens what crosses to another computer with the AI Security rules, and audits what it found', async () => {
    const { screenText, maskForDisplay } = await import('../../src/main/aiSecurity')
    expect(linked().screenSecrets).toBe(screenText)
    // ...and a job's summary is masked, both tiers, before the history keeps it or a notification shows it.
    expect(linked().maskSecrets).toBe(maskForDisplay)
    M.appendAudit.mockClear()
    const entry = { agent: 'codex', event: 'linked_secret_removed', hitCount: 1, notes: 'answer from "linux": gh_pat x1' }
    await linked().audit(entry)
    expect(M.appendAudit).toHaveBeenCalledWith(entry)
  })

  it('tells a linked computer which agents are installed, from the agents:detect probe', async () => {
    // Forced, so the answer does not depend on what this machine has installed.
    process.env.TERMPOLIS_FORCE_MISSING_AGENTS = 'claude,codex,gemini'
    try {
      expect(await linked().agentsInstalled()).toEqual({ claude: false, codex: false, gemini: false })
    } finally {
      delete process.env.TERMPOLIS_FORCE_MISSING_AGENTS
    }
  })

  it('answers the linked_machines tool through the service', async () => {
    const r = await mcp().linkedMachines({ action: 'list' })
    expect(M.linkedToolCall).toHaveBeenCalledWith({ action: 'list' })
    expect(r).toEqual({ thisMachine: 'here', machines: [] })
  })

  it('keeps this computer from idle-sleeping, with one blocker, while another computer has a job running here', () => {
    M.powerSaveStart.mockClear()
    M.powerSaveStop.mockClear()
    linked().keepAwake(true)
    // Not a blocker per call: one is held, so nothing more is started.
    linked().keepAwake(true)
    // The system stays up and App Nap stays off; the display may still sleep.
    expect(M.powerSaveStart.mock.calls).toEqual([['prevent-app-suspension']])
    expect(M.powerSaveStop).not.toHaveBeenCalled()

    linked().keepAwake(false)
    // Released once: there is nothing left to stop.
    linked().keepAwake(false)
    expect(M.powerSaveStop.mock.calls).toEqual([[42]])

    // And taken afresh for the next job.
    linked().keepAwake(true)
    expect(M.powerSaveStart).toHaveBeenCalledTimes(2)
    linked().keepAwake(false)
    expect(M.powerSaveStop).toHaveBeenCalledTimes(2)
  })

  it("hands linked jobs the MCP server's hold, so the key in mcp-token is limited while one runs", async () => {
    const win = await import('../../src/main/mcpLinkedWindow')
    expect(linked().holdMcp).toBe(win.holdForLinkedJob)
  })
})

// ===========================================================================
// Learning-signal closures: the session reads behind every graded outcome.
// ===========================================================================
describe('learning signal deps', () => {
  const deps = (): any => {
    const calls = M.startLearningSignals.mock.calls
    if (calls.length === 0) throw new Error('startLearningSignals was never called')
    return calls[calls.length - 1][0]
  }

  it('lists the open projects from the saved session', () => {
    M.loadSession.mockReturnValue({ terminals: [{ id: 't1', cwd: homedir() }] })
    expect(deps().openProjects()).toContain(homedir())
  })

  it('returns no projects rather than throwing when the session file is broken', () => {
    // A corrupt session must cost the user their graded outcomes, not their app.
    M.loadSession.mockImplementation(() => { throw new Error('session.json is truncated') })
    expect(deps().openProjects()).toEqual([])
    M.loadSession.mockReturnValue({ terminals: [] })
  })

  it('resolves a terminal id to its cwd', () => {
    M.loadSession.mockReturnValue({ terminals: [{ id: 't1', cwd: '/repo/a' }, { id: 't2', cwd: '/repo/b' }] })
    expect(deps().cwdForTerminal('t2')).toBe('/repo/b')
  })

  it('returns null for an unknown terminal and for one with no cwd', () => {
    M.loadSession.mockReturnValue({ terminals: [{ id: 't1' }] })
    // `?? null`, not `?? undefined`: the signal emitter tests for null, and undefined would be
    // read as "not looked up yet".
    expect(deps().cwdForTerminal('missing')).toBeNull()
    expect(deps().cwdForTerminal('t1')).toBeNull()
  })

  it('returns null rather than throwing when the session cannot be read', () => {
    M.loadSession.mockImplementation(() => { throw new Error('EBUSY') })
    expect(deps().cwdForTerminal('t1')).toBeNull()
    M.loadSession.mockReturnValue({ terminals: [] })
  })
})

// ===========================================================================
// Workflow wiring closures.
// ===========================================================================
describe('workflow orchestrator wiring', () => {
  it("calls a Skill step's tool through the rate-limited, audited path, not executeTool itself", () => {
    expect(M.makeToolInvoker.mock.calls.at(-1)![1]).toBe(M.executeToolForWorkflow)
  })

  it('resolves a logical shell type to an executable before spawning a Command step', async () => {
    const spawnDeps = M.makeTerminalRunner.mock.calls.at(-1)![0] as any
    const onData = vi.fn()
    spawnDeps.spawnTerminal('wf-1', 'bash', '/repo', onData, ['/extra'], { A: '1' })
    // node-pty needs a real path — bare 'bash' throws "File not found" on Windows.
    expect(M.spawnTerminal).toHaveBeenCalledWith('wf-1', '/bin/bash', '/repo', onData, ['/extra'], { A: '1' }, undefined, undefined)
    // What the lookups found (made on the thread pool before the spawn) is handed on as the eighth argument.
    const prep = { cwd: '/repo', integrationScript: null }
    spawnDeps.spawnTerminal('wf-2', 'bash', '/repo', onData, undefined, undefined, undefined, prep)
    expect(M.spawnTerminal).toHaveBeenLastCalledWith('wf-2', '/bin/bash', '/repo', onData, undefined, undefined, undefined, prep)
  })

  it('has the Command step and the Agent step ask for their terminal lookups on the thread pool (prepare), for the real executable', async () => {
    const commandDeps = M.makeTerminalRunner.mock.calls.at(-1)![0] as any
    const agentDeps = M.makeAgentRunner.mock.calls.at(-1)![0] as any
    expect(typeof commandDeps.prepare).toBe('function')
    expect(typeof agentDeps.prepare).toBe('function')
    expect(await commandDeps.prepare('bash', '/repo')).toEqual(expect.objectContaining({ cwd: expect.any(String) }))
    expect(await agentDeps.prepare('claude', '/repo')).toEqual(expect.objectContaining({ cwd: expect.any(String) }))
  })

  it('has the Command step and the Agent step check main\'s lock on their terminal before each write (HOLD-C R5 H5-4)', async () => {
    const { takeLease, releaseLease } = await import('../../src/main/accountSwitch')
    const commandDeps = M.makeTerminalRunner.mock.calls.at(-1)![0] as any
    const agentDeps = M.makeAgentRunner.mock.calls.at(-1)![0] as any
    expect(commandDeps.relaunchLock('wf-lock')).toBeNull()
    expect(agentDeps.relaunchLock('wf-lock')).toBeNull()
    const lease = takeLease('wf-lock', 'account')!
    try {
      expect(commandDeps.relaunchLock('wf-lock')).toEqual(expect.any(String))
      expect(agentDeps.relaunchLock('wf-lock')).toEqual(expect.any(String))
    } finally {
      releaseLease(lease)
    }
    expect(agentDeps.relaunchLock('wf-lock')).toBeNull()
  })

  it('reads an unnamed agent as claude, and passes an explicit name straight through', async () => {
    const { detectAgentStatus } = await import('../../src/shared/agentStatusDetector')
    const statusOf = M.makeAgentRunner.mock.calls.at(-1)![1] as any
    const out = 'esc to interrupt\n> '
    // An Agent step may omit the agent name; the detector has per-agent prompt shapes, so an
    // undefined name must read as claude rather than fall through to a name it has no rules for.
    expect(statusOf(out, undefined)).toEqual(detectAgentStatus(out, 'claude'))
    expect(statusOf(out, 'codex')).toEqual(detectAgentStatus(out, 'codex'))
  })

  it('launches gemini through the agy binary', async () => {
    const launchFor = M.makeAgentRunner.mock.calls.at(-1)![2] as any
    expect(launchFor('gemini')).toBe('agy')
    expect(launchFor('claude')).toBe('claude')
    expect(launchFor('codex')).toBe('codex')
  })

  it('triggers only fire in a trusted workspace, and an unreadable trust store reads as untrusted', () => {
    const deps = wfCaptured.triggerDeps
    M.isWorkspaceTrusted.mockReturnValueOnce(true as never)
    expect(deps.isTrusted('/repo')).toBe(true)
    M.isWorkspaceTrusted.mockImplementationOnce(() => { throw new Error('trust store unreadable') })
    // Fail closed: an unreadable trust store must not arm a trigger that runs commands.
    expect(deps.isTrusted('/repo')).toBe(false)
  })

  it('a fired trigger returns the run promise so the supervisor can await it', () => {
    const done = Promise.resolve()
    M.wfStartRun.mockReturnValueOnce({ ok: true, done } as never)
    expect(wfCaptured.triggerDeps.fire('/repo', 'wf-1', 'schedule', 'project')).toBe(done)
    expect(M.wfStartRun).toHaveBeenCalledWith('/repo', 'wf-1', { scope: 'project' })
  })

  it('a refused trigger warns with the reason instead of failing silently', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      M.wfStartRun.mockReturnValueOnce({ ok: false, error: 'already running' } as never)
      expect(wfCaptured.triggerDeps.fire('/repo', 'wf-2', 'gitCommit', 'global')).toBeUndefined()
      expect(warn).toHaveBeenCalledWith('[workflow] trigger (gitCommit) could not start wf-2: already running')
      // ...and a supervisor that fired before the runner existed says so, rather than "undefined".
      M.wfStartRun.mockReturnValueOnce(undefined as never)
      wfCaptured.triggerDeps.fire('/repo', 'wf-3', 'fileWatch', 'project')
      expect(warn).toHaveBeenCalledWith('[workflow] trigger (fileWatch) could not start wf-3: no runner')
    } finally { warn.mockRestore() }
  })

  it('a global workflow change rearms every project, a local one only its own', () => {
    const sup = wfCaptured.triggerDeps
    const ipc = wfCaptured.ipcOpts
    const instance = (M.registerWorkflowIpc.mock.calls.at(-1) as any)
    expect(instance).toBeTruthy()
    ipc.onWorkflowsChanged('/repo', 'global')
    ipc.onWorkflowsChanged('/repo', 'project')
    ipc.onWatchProject('/repo/other')
    // Both arms exist because a global workflow arms in every watched project, not just the one
    // it was authored in.
    expect(sup).toBeTruthy()
  })

  it('mints a distinct run id per run, and pins the emitted id inside the deps', () => {
    const ipc = wfCaptured.ipcOpts
    const a = ipc.newRunId()
    const b = ipc.newRunId()
    expect(a).not.toBe(b)
    const emit = vi.fn()
    const deps = ipc.makeDeps(emit, 'run-42')
    // newRunId inside a run must return THAT run's id — a fresh uuid here would split one run's
    // events across two ids in the ledger.
    expect(deps.newRunId()).toBe('run-42')
    expect(deps.emit).toBe(emit)
    expect(typeof deps.now()).toBe('number')
  })

  it('a finished run is appended to its workflow history file on the thread pool, one line each, never throwing into the run', async () => {
    const { offMainFiles } = await import('../../src/main/offMainFiles')
    const fsMod = await import('fs')
    const appendFile = fsMod.promises.appendFile as unknown as ReturnType<typeof vi.fn>
    appendFile.mockClear()
    const ipc = wfCaptured.ipcOpts
    expect(typeof ipc.appendHistory).toBe('function')
    const dir = join(tmpdir(), 'wf-hist-fake')
    ipc.appendHistory(dir, { workflowId: 'wf-9', runId: 'r1', status: 'succeeded' })
    ipc.appendHistory(dir, { workflowId: 'wf-9', runId: 'r2', status: 'failed' })
    await offMainFiles.idle()
    // Both lines were asked for before the first write started: they go out together, in order, one JSON line each.
    const written = appendFile.mock.calls.filter((c) => String(c[0]) === join(dir, 'wf-9.jsonl')).map((c) => String(c[1])).join('')
    expect(written.split('\n').filter(Boolean).map((l) => JSON.parse(l).runId)).toEqual(['r1', 'r2'])
    // A write that fails is swallowed: a run's history is best-effort and must never take the run down.
    appendFile.mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
    expect(() => ipc.appendHistory(dir, { workflowId: 'wf-9', runId: 'r3', status: 'succeeded' })).not.toThrow()
    await offMainFiles.idle()
  })

  it('the demo-workflow sweep runs against the home store', () => {
    expect(M.oncePerVersion).toHaveBeenCalled()
    expect(M.cleanupDemoWorkflows).toHaveBeenCalledWith(homedir(), expect.anything(), undefined, expect.any(Function))
  })
})

// ===========================================================================
// Second Opinion delivery — the spawn path, including both failure arms.
// ===========================================================================
describe('agent:second-opinion', () => {
  it('refuses an agent that is not one of the three supported CLIs', async () => {
    expect(await invoke('agent:second-opinion', { agent: 'evilcli', content: 'x' }))
      .toEqual({ success: false, error: 'unsupported agent' })
    expect(M.runSecondOpinion).not.toHaveBeenCalled()
  })

  it('returns the review text on success', async () => {
    M.runSecondOpinion.mockResolvedValueOnce({ ok: true, feedback: 'looks fine' } as never)
    expect(await invoke('agent:second-opinion', { agent: 'claude', content: 'diff' }))
      .toEqual({ success: true, data: { feedback: 'looks fine' } })
  })

  it('reports the runner error, and a generic one when the runner gave none', async () => {
    M.runSecondOpinion.mockResolvedValueOnce({ ok: false, error: 'claude exited 127' } as never)
    expect(await invoke('agent:second-opinion', { agent: 'claude', content: 'd' }))
      .toEqual({ success: false, error: 'claude exited 127' })
    M.runSecondOpinion.mockResolvedValueOnce({ ok: false } as never)
    expect(await invoke('agent:second-opinion', { agent: 'codex', content: 'd' }))
      .toEqual({ success: false, error: 'second opinion failed' })
  })

  it('isolates every review with prepareIsolatedLaunch before it starts (SEC-1)', async () => {
    M.runSecondOpinion.mockResolvedValueOnce({ ok: true, feedback: '' } as never)
    await invoke('agent:second-opinion', { agent: 'codex', content: 'd' })
    const { prepareIsolatedLaunch } = await import('../../src/main/readOnlyIsolation')
    expect(M.runSecondOpinion.mock.calls.at(-1)![2]).toBe(prepareIsolatedLaunch)
  })

  it('defaults missing content to an empty string rather than sending undefined', async () => {
    M.runSecondOpinion.mockResolvedValueOnce({ ok: true, feedback: '' } as never)
    await invoke('agent:second-opinion', { agent: 'gemini' })
    expect(M.runSecondOpinion.mock.calls.at(-1)![0]).toEqual({ agent: 'gemini', model: undefined, content: '' })
  })

  it('surfaces a thrown runner as err()', async () => {
    M.runSecondOpinion.mockRejectedValueOnce(new Error('spawn EPERM'))
    expect(await invoke('agent:second-opinion', { agent: 'claude', content: 'd' }))
      .toEqual({ success: false, error: 'spawn EPERM' })
  })

  describe('deliver', () => {
    /** The delivery fn index.ts hands runSecondOpinion. secondOpinionDeliver.ts builds it and has
     *  suites of its own; what is checked here is the one index.ts wires up. */
    async function deliver(...args: unknown[]): Promise<any> {
      let captured: Function | null = null
      M.runSecondOpinion.mockImplementationOnce(async (_req: any, d: any) => { captured = d; return { ok: true, feedback: '' } })
      await invoke('agent:second-opinion', { agent: 'claude', content: 'x' })
      if (!captured) throw new Error('deliver was never handed to runSecondOpinion')
      return await (captured as Function)(...args)
    }

    it('gives up cleanly when the Windows prompt file cannot be written', async () => {
      await withPlatform('win32', async () => {
        M.writeFileSync.mockImplementationOnce(() => { throw new Error('EACCES') })
        // The prompt is UNTRUSTED terminal scrape; if it cannot go into a file it must NOT fall
        // back to a command line. Refusing the review is the safe outcome.
        expect(await deliver('claude', ['-p', 'TOKEN'], 'the prompt', 'TOKEN', { timeoutMs: 1000 }))
          .toEqual({ stdout: '', code: 1 })
        expect(M.spawn).not.toHaveBeenCalled()
      })
    })

    it('reports a spawn that throws outright as code 1 with the message', async () => {
      await withPlatform('linux', async () => {
        M.spawn.mockImplementationOnce(() => { throw new Error('ENOENT claude') })
        expect(await deliver('claude', ['-p', 'TOKEN'], 'p', 'TOKEN', { timeoutMs: 1000 }))
          .toEqual({ stdout: '', stderr: 'ENOENT claude', code: 1 })
      })
    })
  })
})

// ===========================================================================
// Git range guards. isValidGitRef is REAL here — these are the actual guards.
// ===========================================================================
describe('git range handlers reject invalid refs before shelling out', () => {
  beforeEach(() => { M.safeGit.mockClear() })

  it('git:diff-range refuses a bad "from" ref', async () => {
    expect(await invoke('git:diff-range', { cwd: '/repo', from: 'HEAD; rm -rf /' }))
      .toEqual({ success: false, error: 'Invalid "from" ref' })
    expect(M.safeGit).not.toHaveBeenCalled()
  })

  it('git:diff-range refuses a bad "to" ref', async () => {
    expect(await invoke('git:diff-range', { cwd: '/repo', from: 'HEAD', to: '--upload-pack=evil' }))
      .toEqual({ success: false, error: 'Invalid "to" ref' })
    expect(M.safeGit).not.toHaveBeenCalled()
  })

  it('git:diff-range accepts an omitted "to" and diffs against the working tree', async () => {
    // `to !== undefined`: omitting it is legal and means "include uncommitted swarm changes",
    // so the guard must not treat absence as invalid — and the range must then be the bare ref,
    // not "HEAD..undefined".
    M.safeGit.mockReturnValueOnce('diff text' as never)
    expect(await invoke('git:diff-range', { cwd: '/repo', from: 'HEAD' })).toEqual({ success: true, data: 'diff text' })
    expect(M.safeGit.mock.calls.at(-1)![0]).toEqual(['diff', '--no-color', '--no-ext-diff', 'HEAD'])
  })

  it('git:files-in-range refuses a bad "from" ref', async () => {
    expect(await invoke('git:files-in-range', { cwd: '/repo', from: 'a b c;id' }))
      .toEqual({ success: false, error: 'Invalid "from" ref' })
    expect(M.safeGit).not.toHaveBeenCalled()
  })

  it('git:files-in-range refuses a bad "to" ref', async () => {
    expect(await invoke('git:files-in-range', { cwd: '/repo', from: 'HEAD', to: '$(id)' }))
      .toEqual({ success: false, error: 'Invalid "to" ref' })
    expect(M.safeGit).not.toHaveBeenCalled()
  })

  it('git:files-in-range reads -z output: the FINAL name of a rename, names kept as they are, no blank rows', async () => {
    M.safeGit.mockReturnValueOnce('M\0src/a.ts\0\0R100\0src/old.ts\0src/new.ts\0A\0caf\u00e9 \0' as never)
    expect(await invoke('git:files-in-range', { cwd: '/repo', from: 'HEAD', to: 'main' })).toEqual({
      success: true,
      // "R100", old, new — the reviewer needs the name the file has NOW; a blank record must not become a
      // {file:'',status:''} row; a non-ASCII name and a trailing space survive (no quoting, no trim).
      data: [{ file: 'src/a.ts', status: 'M' }, { file: 'src/new.ts', status: 'R100' }, { file: 'caf\u00e9 ', status: 'A' }],
    })
    expect(M.safeGit.mock.calls.at(-1)![0]).toEqual(['diff', '--name-status', '-z', 'HEAD..main'])
  })
})

// ===========================================================================
// Error arms of handlers whose happy paths are already covered elsewhere.
// Each of these is the difference between a message in the UI and a promise
// that never settles.
// ===========================================================================
describe('memory handlers return err() instead of rejecting the IPC call', () => {
  it('memory:count', async () => {
    MEMC.memoryCount.mockRejectedValueOnce(new Error('memory host is down') as never)
    expect(await invoke('memory:count')).toEqual({ success: false, error: 'memory host is down' })
  })

  it('memory:count awaits the number rather than shipping a Promise', async () => {
    MEMC.memoryCount.mockResolvedValueOnce(1234 as never)
    // A Promise is not structured-clonable: the renderer would receive {} and read it as
    // "your memory is gone".
    expect(await invoke('memory:count')).toEqual({ success: true, data: 1234 })
  })

  it('memory:clear', async () => {
    MEMC.memoryClear.mockRejectedValueOnce(new Error('store is locked') as never)
    expect(await invoke('memory:clear')).toEqual({ success: false, error: 'store is locked' })
  })

  it('memory:stats merges the last Weave pass into the store stats', async () => {
    MEMC.memoryStats.mockResolvedValueOnce({ total: 7 } as never)
    const r = await invoke('memory:stats')
    // `weave: null` until the indexer has run one — "never ran" and "ran and minted nothing"
    // used to look identical from outside.
    expect(r).toEqual({ success: true, data: { total: 7, weave: null } })
  })

  it('memory:stats', async () => {
    MEMC.memoryStats.mockRejectedValueOnce(new Error('index unreadable') as never)
    expect(await invoke('memory:stats')).toEqual({ success: false, error: 'index unreadable' })
  })

  it('memory:deep-search defaults to 20 archive hits and surfaces failures', async () => {
    MEMC.searchArchive.mockResolvedValueOnce([{ id: 'cold-1' }] as never)
    expect(await invoke('memory:deep-search', { query: 'old decision' })).toEqual({ success: true, data: [{ id: 'cold-1' }] })
    expect(MEMC.searchArchive).toHaveBeenLastCalledWith('old decision', 20)
    await invoke('memory:deep-search', { query: 'q', limit: 3 })
    expect(MEMC.searchArchive).toHaveBeenLastCalledWith('q', 3)
    MEMC.searchArchive.mockRejectedValueOnce(new Error('archive shard missing') as never)
    expect(await invoke('memory:deep-search', {})).toEqual({ success: false, error: 'archive shard missing' })
  })

  it('memory:host-status reports the mode and pid, and null when there is no child', async () => {
    MEMC.memoryHostMode.mockReturnValueOnce('host' as never)
    MEMC.memoryHostPid.mockReturnValueOnce(4242 as never)
    expect(await invoke('memory:host-status')).toEqual({ success: true, data: { mode: 'host', pid: 4242 } })
    MEMC.memoryHostMode.mockReturnValueOnce('inline' as never)
    MEMC.memoryHostPid.mockReturnValueOnce(undefined as never)
    // The silent fallback to the main thread is DESIGNED to be invisible; surfacing it is the
    // whole point of this channel.
    expect(await invoke('memory:host-status')).toEqual({ success: true, data: { mode: 'inline', pid: null } })
  })

  it('memory:host-status', async () => {
    MEMC.memoryHostMode.mockImplementationOnce(() => { throw new Error('rpc closed') })
    expect(await invoke('memory:host-status')).toEqual({ success: false, error: 'rpc closed' })
  })

  it('memory:get-primer-limit / set-primer-limit round-trip and surface failures', async () => {
    M.getPrimerLimit.mockReturnValueOnce(25 as never)
    expect(await invoke('memory:get-primer-limit')).toEqual({ success: true, data: 25 })
    M.setPrimerLimit.mockReturnValueOnce(40 as never)
    expect(await invoke('memory:set-primer-limit', { value: 40 })).toEqual({ success: true, data: 40 })
    expect(M.setPrimerLimit).toHaveBeenCalledWith(40)
    M.getPrimerLimit.mockImplementationOnce(() => { throw new Error('settings unreadable') })
    expect(await invoke('memory:get-primer-limit')).toEqual({ success: false, error: 'settings unreadable' })
    M.setPrimerLimit.mockImplementationOnce(() => { throw new Error('out of range') })
    expect(await invoke('memory:set-primer-limit', { value: -1 })).toEqual({ success: false, error: 'out of range' })
  })

  it('memory:sync-status', async () => {
    MEMC.getSyncStatus.mockRejectedValueOnce(new Error('sync dir vanished') as never)
    expect(await invoke('memory:sync-status')).toEqual({ success: false, error: 'sync dir vanished' })
  })

  it('memory:set-sync-dir turns a missing dir into an explicit null (disable)', async () => {
    MEMC.setSyncDir.mockResolvedValueOnce({ enabled: false, dir: null } as never)
    expect(await invoke('memory:set-sync-dir', {})).toEqual({ success: true, data: { enabled: false, dir: null } })
    // undefined would read as "no argument supplied" and could leave sync on.
    expect(MEMC.setSyncDir).toHaveBeenLastCalledWith(null)
    MEMC.setSyncDir.mockRejectedValueOnce(new Error('not writable') as never)
    expect(await invoke('memory:set-sync-dir', { dir: null })).toEqual({ success: false, error: 'not writable' })
  })

  it('memory:set-sync-dir REFUSES a folder (Decision 5) without ever reaching the store', async () => {
    MEMC.setSyncDir.mockClear()
    const res = await invoke('memory:set-sync-dir', { dir: '/Dropbox/brain' }) as { success: boolean; error: string }
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/^SYNC_TEMPORARILY_DISABLED/)
    expect(MEMC.setSyncDir).not.toHaveBeenCalled()
  })

  it('memory:choose-sync-dir is refused before a picker opens, so nothing can turn sync on', async () => {
    M.showOpenDialog.mockClear()
    MEMC.setSyncDir.mockClear()
    const res = await invoke('memory:choose-sync-dir') as { success: boolean; error: string }
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/^SYNC_TEMPORARILY_DISABLED/)
    expect(M.showOpenDialog).not.toHaveBeenCalled()
    expect(MEMC.setSyncDir).not.toHaveBeenCalled()
  })

  it('memory:disable-sync-encryption', async () => {
    MEMC.disableSyncEncryption.mockRejectedValueOnce(new Error('wrong passphrase') as never)
    expect(await invoke('memory:disable-sync-encryption')).toEqual({ success: false, error: 'wrong passphrase' })
  })
})

describe('aiSecurity + telemetry error arms', () => {
  it('aiSecurity:recent-audit clamps the limit and never lets NaN return the whole log', async () => {
    M.recentAudit.mockClear()
    await invoke('aiSecurity:recent-audit', { limit: Number.NaN })
    // typeof NaN is 'number', so a typeof check would take the clamp arm and Math.min/max
    // PROPAGATE NaN — getRecentAudit(NaN) slices from 0 and returns everything.
    expect(M.recentAudit).toHaveBeenLastCalledWith(200)
    await invoke('aiSecurity:recent-audit', { limit: 99999 })
    expect(M.recentAudit).toHaveBeenLastCalledWith(2000)
    await invoke('aiSecurity:recent-audit', { limit: 0 })
    expect(M.recentAudit).toHaveBeenLastCalledWith(1)
  })

  it('aiSecurity:recent-audit', async () => {
    M.recentAudit.mockRejectedValueOnce(new Error('audit log corrupt') as never)
    expect(await invoke('aiSecurity:recent-audit', { limit: 10 })).toEqual({ success: false, error: 'audit log corrupt' })
  })

  it('aiSecurity:clear-audit awaits the clear before reporting success', async () => {
    M.clearAudit.mockResolvedValueOnce(undefined as never)
    expect(await invoke('aiSecurity:clear-audit')).toEqual({ success: true })
    M.clearAudit.mockRejectedValueOnce(new Error('file busy') as never)
    expect(await invoke('aiSecurity:clear-audit')).toEqual({ success: false, error: 'file busy' })
  })

  it('aiSecurity:append validates the shape and the event name before writing', async () => {
    expect(await invoke('aiSecurity:append', null)).toEqual({ success: false, error: 'invalid entry' })
    expect(await invoke('aiSecurity:append', { agent: 1, event: 'terminal_open' })).toEqual({ success: false, error: 'invalid entry' })
    expect(await invoke('aiSecurity:append', { agent: 'claude', event: 42 })).toEqual({ success: false, error: 'invalid entry' })
    // An open allowlist would let a renderer forge any event type into the security audit log.
    expect(await invoke('aiSecurity:append', { agent: 'claude', event: 'totally_made_up' })).toEqual({ success: false, error: 'invalid event' })
    expect(M.appendAudit).not.toHaveBeenCalled()
  })

  it('aiSecurity:append forwards an allowed event with its full detail', async () => {
    expect(await invoke('aiSecurity:append', {
      agent: 'claude', event: 'redaction_hit', terminalId: 't1', byteCount: 12, hitCount: 2, notes: 'n',
    })).toEqual({ success: true })
    expect(M.appendAudit).toHaveBeenCalledWith({
      agent: 'claude', event: 'redaction_hit', terminalId: 't1', byteCount: 12, hitCount: 2, notes: 'n',
    })
  })

  it('aiSecurity:append', async () => {
    M.appendAudit.mockRejectedValueOnce(new Error('audit disk full') as never)
    expect(await invoke('aiSecurity:append', { agent: 'claude', event: 'manual_scan' }))
      .toEqual({ success: false, error: 'audit disk full' })
  })

  it('ai-security:sensitive-reads reports the count and recent list, and errors cleanly', async () => {
    M.sensitiveCount.mockReturnValueOnce(3 as never)
    M.sensitiveRecent.mockReturnValueOnce([{ path: '~/.ssh/id_rsa' }] as never)
    expect(await invoke('ai-security:sensitive-reads', { terminalId: 't1' }))
      .toEqual({ success: true, data: { count: 3, recent: [{ path: '~/.ssh/id_rsa' }] } })
    M.sensitiveCount.mockImplementationOnce(() => { throw new Error('watcher gone') })
    expect(await invoke('ai-security:sensitive-reads', { terminalId: 't1' })).toEqual({ success: false, error: 'watcher gone' })
  })

  it('telemetry:record-event refuses a blank name before recording anything', async () => {
    M.recordTelemetryEvent.mockClear()
    expect(await invoke('telemetry:record-event', { name: '   ' })).toEqual({ success: false, error: 'event name required' })
    expect(await invoke('telemetry:record-event', { name: 42 })).toEqual({ success: false, error: 'event name required' })
    expect(M.recordTelemetryEvent).not.toHaveBeenCalled()
    expect(await invoke('telemetry:record-event', { name: 'swarm.start', props: { n: 1 } })).toEqual({ success: true })
    expect(M.recordTelemetryEvent).toHaveBeenCalledWith('swarm.start', { n: 1 })
  })

  it('telemetry:record-event', async () => {
    M.recordTelemetryEvent.mockImplementationOnce(() => { throw new Error('telemetry.json locked') })
    expect(await invoke('telemetry:record-event', { name: 'x' })).toEqual({ success: false, error: 'telemetry.json locked' })
  })

  it('telemetry:get-consent returns what main holds, and err() when it cannot be read', async () => {
    expect(await invoke('telemetry:get-consent')).toEqual({
      success: true,
      data: { crash: false, usage: false, consentVersion: 0, needsReview: true },
    })
    M.getTelemetryConsent.mockImplementationOnce(() => { throw new Error('telemetry.json locked') })
    expect(await invoke('telemetry:get-consent')).toEqual({ success: false, error: 'telemetry.json locked' })
  })

  it('telemetry:set-consent records each tier given, and echoes the new consent', async () => {
    const on = { crash: true, usage: false, consentVersion: 2, needsReview: false }
    M.setTelemetryConsent.mockClear()
    M.getTelemetryConsent.mockReturnValueOnce(on)
    expect(await invoke('telemetry:set-consent', { crash: true, usage: false })).toEqual({ success: true, data: on })
    expect(M.setTelemetryConsent).toHaveBeenLastCalledWith({ crash: true, usage: false })
    // A tier left out is passed as undefined — telemetry keeps its value.
    await invoke('telemetry:set-consent', { usage: true })
    expect(M.setTelemetryConsent).toHaveBeenLastCalledWith({ crash: undefined, usage: true })
    // No payload at all changes nothing, but still stamps the answer.
    await invoke('telemetry:set-consent')
    expect(M.setTelemetryConsent).toHaveBeenLastCalledWith({ crash: undefined, usage: undefined })
    await invoke('telemetry:set-consent', null)
    expect(M.setTelemetryConsent).toHaveBeenCalledTimes(4)
  })

  it('telemetry:set-consent refuses anything but a boolean, recording nothing', async () => {
    M.setTelemetryConsent.mockClear()
    // A truthy string from a renderer must never turn a tier on.
    expect(await invoke('telemetry:set-consent', { crash: 'yes' })).toEqual({ success: false, error: 'crash and usage must be booleans' })
    expect(await invoke('telemetry:set-consent', { crash: false, usage: 1 })).toEqual({ success: false, error: 'crash and usage must be booleans' })
    expect(M.setTelemetryConsent).not.toHaveBeenCalled()
  })

  it('telemetry:set-consent', async () => {
    M.setTelemetryConsent.mockImplementationOnce(() => { throw new Error('read-only profile') })
    expect(await invoke('telemetry:set-consent', { crash: true })).toEqual({ success: false, error: 'read-only profile' })
  })

  it('diagnostics:collect returns the report, and err() when collection throws', async () => {
    M.collectDiagnostics.mockReturnValueOnce({ os: 'win32', version: '1.0.0' } as never)
    expect(await invoke('diagnostics:collect')).toEqual({ success: true, data: { os: 'win32', version: '1.0.0' } })
    M.collectDiagnostics.mockImplementationOnce(() => { throw new Error('wmic not found') })
    expect(await invoke('diagnostics:collect')).toEqual({ success: false, error: 'wmic not found' })
  })
})

describe('safe-import and git-hook error arms', () => {
  it('safeImport:list returns the installed artifacts, and err() when the trust db is broken', async () => {
    M.listImported.mockReturnValueOnce([{ id: 'a1' }] as never)
    expect(await invoke('safeImport:list')).toEqual({ success: true, data: [{ id: 'a1' }] })
    M.listImported.mockImplementationOnce(() => { throw new Error('imported.json is corrupt') })
    expect(await invoke('safeImport:list')).toEqual({ success: false, error: 'imported.json is corrupt' })
  })

  it('safeImport:revoke revokes by id, and err() when the write fails', async () => {
    M.revokeArtifact.mockReturnValueOnce(true as never)
    expect(await invoke('safeImport:revoke', { id: 'a1' })).toEqual({ success: true, data: true })
    expect(M.revokeArtifact).toHaveBeenCalledWith('a1')
    M.revokeArtifact.mockImplementationOnce(() => { throw new Error('EROFS') })
    expect(await invoke('safeImport:revoke', { id: 'a1' })).toEqual({ success: false, error: 'EROFS' })
  })

  it('gitHooks:status refuses a folder git reports no hooks path for', async () => {
    // `rev-parse --git-path hooks` printing nothing is how a non-repo answers.
    M.safeGit.mockReturnValueOnce('' as never)
    expect(await invoke('gitHooks:status', { cwd: '/definitely/not/a/repo' }))
      .toEqual({ success: false, error: 'Not a git repository' })
    expect(M.hookStatus).not.toHaveBeenCalled()
  })

  it('gitHooks:status refuses a folder where rev-parse itself fails', async () => {
    // "fatal: not a git repository" is a THROW from safeGit, and it must read as the same
    // plain refusal — not as an unhandled error dialog on a folder the user just opened.
    M.safeGit.mockImplementationOnce(() => { throw new Error('fatal: not a git repository') })
    expect(await invoke('gitHooks:status', { cwd: '/definitely/not/a/repo' }))
      .toEqual({ success: false, error: 'Not a git repository' })
  })

  it('gitHooks:status surfaces a hook read failure as err()', async () => {
    M.safeGit.mockReturnValueOnce('.git/hooks' as never)
    M.hookStatus.mockImplementationOnce(() => { throw new Error('hooks dir unreadable') })
    expect(await invoke('gitHooks:status', { cwd: '/repo' })).toEqual({ success: false, error: 'hooks dir unreadable' })
  })

  it('gitHooks:list is empty, not broken, when no repo has been shielded', async () => {
    // The registry file does not exist until the first install, so the very first read ALWAYS
    // throws ENOENT. That must surface as an empty list — an err() here would put a failure
    // banner on the Security pane of every fresh install.
    expect(await invoke('gitHooks:list')).toEqual({ success: true, data: [] })
  })
})

describe('context pin error arms', () => {
  it('contextPins:list', async () => {
    M.listPins.mockReturnValueOnce([{ id: 'p1' }] as never)
    expect(await invoke('contextPins:list', { cwd: '/repo' })).toEqual({ success: true, data: [{ id: 'p1' }] })
    M.listPins.mockImplementationOnce(() => { throw new Error('pins.json is corrupt') })
    expect(await invoke('contextPins:list', { cwd: '/repo' })).toEqual({ success: false, error: 'pins.json is corrupt' })
  })

  it('contextPins:add', async () => {
    M.addPin.mockImplementationOnce(() => { throw new Error('pin store is read-only') })
    expect(await invoke('contextPins:add', { cwd: '/repo', input: { label: 'l', body: 'b' } }))
      .toEqual({ success: false, error: 'pin store is read-only' })
  })

  it('contextPins:update distinguishes "not found" from a store failure', async () => {
    M.updatePin.mockReturnValueOnce(null as never)
    // A missing pin is a normal outcome the UI must be able to report — not an exception.
    expect(await invoke('contextPins:update', { cwd: '/repo', id: 'nope', patch: {} }))
      .toEqual({ success: false, error: 'pin not found' })
    M.updatePin.mockImplementationOnce(() => { throw new Error('EBUSY') })
    expect(await invoke('contextPins:update', { cwd: '/repo', id: 'p1', patch: {} }))
      .toEqual({ success: false, error: 'EBUSY' })
  })

  it('contextPins:remove reports whether anything was actually removed', async () => {
    M.removePin.mockReturnValueOnce(false as never)
    expect(await invoke('contextPins:remove', { cwd: '/repo', id: 'gone' })).toEqual({ success: true, data: { removed: false } })
    M.removePin.mockImplementationOnce(() => { throw new Error('EBUSY') })
    expect(await invoke('contextPins:remove', { cwd: '/repo', id: 'p1' })).toEqual({ success: false, error: 'EBUSY' })
  })

  it('contextPins:clear', async () => {
    expect(await invoke('contextPins:clear', { cwd: '/repo' })).toEqual({ success: true })
    M.clearPins.mockImplementationOnce(() => { throw new Error('EBUSY') })
    expect(await invoke('contextPins:clear', { cwd: '/repo' })).toEqual({ success: false, error: 'EBUSY' })
  })
})

// ===========================================================================
// aiSecurity:input-pending — the "is the user mid-sentence" probe that every
// unprompted write has to consult. Driven through the real staging path.
// ===========================================================================
describe('aiSecurity:input-pending', () => {
  it('is false for a terminal nobody has typed into', async () => {
    // `?? ''` on a missing entry: without it, `.length` on undefined throws and every
    // compaction re-prime would fail instead of proceeding.
    expect(await invoke('aiSecurity:input-pending', { id: 'never-typed' })).toEqual({ success: true, data: false })
  })

  it('stays false in an ordinary shell, where nothing is staged at all', async () => {
    const write = await ipcOn('terminal:write')
    write({}, { id: 'ip-plain', data: 'ls -la' })
    // Staging only exists for terminals running an agent. A plain shell is not screened, so
    // there is nothing to report — and nothing to leak into the audit path either.
    expect(await invoke('aiSecurity:input-pending', { id: 'ip-plain' })).toEqual({ success: true, data: false })
  })

  it('becomes true while a draft is staged in an AI terminal and false once it is submitted', async () => {
    const write = await ipcOn('terminal:write')
    // Typing an agent name is what marks the terminal as an AI session.
    write({}, { id: 'ip-1', data: 'claude ' })
    write({}, { id: 'ip-1', data: 'review this' })
    // An unprompted write here would land in the middle of the user's half-typed prompt.
    expect(await invoke('aiSecurity:input-pending', { id: 'ip-1' })).toEqual({ success: true, data: true })
    write({}, { id: 'ip-1', data: '\r' })
    // Enter clears the staging buffer: the line is gone, so the coast is clear.
    expect(await invoke('aiSecurity:input-pending', { id: 'ip-1' })).toEqual({ success: true, data: false })
  })
})

// ===========================================================================
// The direct typing line, main's side (1.61.0): a write the pty host already made runs terminal:write's watchers and
// is not written again; one it handed back gets the whole handler, then the host is freed; the renderer's marks pass on.
// ===========================================================================
describe('the direct typing line, main side', () => {
  it('watches what the host wrote, writes what it handed back, and passes marks on', async () => {
    expect(M.hostInput).toBeTypeOf('function')
    M.writeToTerminal.mockClear()
    M.noteTerminalWritten.mockClear()
    M.hostInput!({ kind: 'typed', key: 1, id: 'dt-1', data: 'claude ' })
    M.hostInput!({ kind: 'typed', key: 1, id: 'dt-1', data: 'review this' })
    expect(M.writeToTerminal).not.toHaveBeenCalled()
    // Each is counted as typed all the same (HOLD-C R8, Windows soak 46326630435): a launch's wait for its prompt reads the count.
    expect(M.noteTerminalWritten.mock.calls).toEqual([['dt-1', 'claude '], ['dt-1', 'review this']])
    // OF-6: what the host wrote goes with it, so a focus report alone (the pane losing focus, which ConPTY takes itself) is told
    // apart from typing (shellLine.ts focusOnly) and leaves the launch's prompt current.
    M.noteTerminalWritten.mockClear()
    M.hostInput!({ kind: 'typed', key: 1, id: 'dt-1', data: '\x1b[O' })
    expect(M.noteTerminalWritten.mock.calls).toEqual([['dt-1', '\x1b[O']])
    M.noteTerminalWritten.mockClear()
    M.hostInput!({ kind: 'typed', key: 1, id: 'dt-1', data: 'claude ' })
    M.hostInput!({ kind: 'typed', key: 1, id: 'dt-1', data: 'review this' })
    // What the host wrote is the last write to the shell's line, stamped where the output ended (shellLine.ts, 1.63.4): text with no
    // Enter after it, so a switch types nothing there.
    const { lastForeignWrite } = await import('../../src/main/shellLine')
    expect(lastForeignWrite('dt-1')).toEqual({ at: expect.any(Number), enter: false })
    // The watchers ran: the agent session was noticed and the draft is staged.
    expect(await invoke('aiSecurity:input-pending', { id: 'dt-1' })).toEqual({ success: true, data: true })
    M.hostInput!({ kind: 'via-main', key: 4, id: 'dt-1', data: '\r' })
    expect(M.writeToTerminal).toHaveBeenCalledWith('dt-1', '\r')
    expect(M.ptyHostRouted).toHaveBeenCalledWith(4)
    // Handed back and written by main: counted there (writeToTerminal), never twice.
    expect(M.noteTerminalWritten).toHaveBeenCalledTimes(2)
    expect(await invoke('aiSecurity:input-pending', { id: 'dt-1' })).toEqual({ success: true, data: false })
    const mark = await ipcOn('terminal:direct-sync')
    mark({}, { id: 'dt-1', n: 3 })
    mark({}, { id: 'dt-1', n: 'x' })
    expect(M.ptyHostSync).toHaveBeenCalledTimes(1)
    expect(M.ptyHostSync).toHaveBeenCalledWith('dt-1', 3)
  })
})

// ===========================================================================
// TERMQUERY: what each terminal's model answers with comes from the renderer and is only passed on: a terminal's theme
// colours (null when it is gone; anything else that is not a palette is dropped), and the app's mouse setting.
// ===========================================================================
describe('the terminal answers IPC', () => {
  it('passes a palette or null on by terminal id, drops junk, and passes the mouse setting on as a boolean', async () => {
    const { resolvePalette } = await import('../../src/shared/terminalQueries')
    const pal = resolvePalette({ background: '#0a0b0c' })
    const palette = await ipcOn('terminal:answer-palette')
    M.setTerminalPalette.mockClear()
    palette({}, { id: 'qa-1', palette: pal })
    palette({}, { id: 'qa-1', palette: null })
    palette({}, { id: 'qa-1', palette: { foreground: 'red' } })
    palette({}, { id: 7, palette: pal })
    palette({}, null)
    palette({}, { id: 'qa-1' })
    expect(M.setTerminalPalette.mock.calls).toEqual([['qa-1', pal], ['qa-1', null]])

    const mouse = await ipcOn('terminal:answer-app-mouse')
    M.setAppMouseControl.mockClear()
    mouse({}, true)
    mouse({}, 'yes')
    mouse({}, false)
    expect(M.setAppMouseControl.mock.calls).toEqual([[true], [false], [false]])
  })
})

// ===========================================================================
// Closing the last window vs quitting, for the three services other machines reach this one
// through: the MCP server, Remote's bridge and Linked machines. LAST in the file on purpose:
// before-quit tears this module instance down, and the MCP handle it nulls stays gone.
// ===========================================================================
describe('closing the last window, then quitting', () => {
  /** Fire an app event as `platform` would. Fake timers absorb the force-exit a non-macOS close
   *  arms: a real one would land in whatever runs next and take the worker with it. */
  async function fire(name: string, platform: NodeJS.Platform, advanceMs = 0): Promise<void> {
    const { app } = (await import('electron')) as any
    const call = app.on.mock.calls.find((c: unknown[]) => c[0] === name)
    if (!call) throw new Error(`app.on(${name}) was never registered`)
    vi.useFakeTimers()
    try {
      await withPlatform(platform, () => call[1]())
      vi.advanceTimersByTime(advanceMs)
    } finally {
      vi.useRealTimers()
    }
  }

  it('on macOS a closed window leaves the MCP server, Remote and Linked machines running', async () => {
    const { app } = (await import('electron')) as any
    for (const spy of [M.killAll, M.stopMcpServer, M.stopRemoteBridgeHost, M.stopLinkedHost, app.quit, exitSpy]) spy.mockClear()
    await fire('window-all-closed', 'darwin', 60_000)
    // The terminals go with the window, as they always have...
    expect(M.killAll).toHaveBeenCalledTimes(1)
    // ...but the app stays in the Dock, and nothing would restart these when a window comes back.
    expect(M.stopLinkedHost).not.toHaveBeenCalled()
    expect(M.stopRemoteBridgeHost).not.toHaveBeenCalled()
    expect(M.stopMcpServer).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it("and quitting it stops all three: Cmd+Q, the Dock, an update restart and Playwright's app.close() all emit before-quit", async () => {
    for (const spy of [M.stopMcpServer, M.stopRemoteBridgeHost, M.stopLinkedHost]) spy.mockClear()
    // Each of those is app.quit(), and Electron never emits window-all-closed for a quit.
    await fire('before-quit', 'darwin')
    expect(M.stopLinkedHost).toHaveBeenCalledTimes(1)
    expect(M.stopRemoteBridgeHost).toHaveBeenCalledTimes(1)
    expect(M.stopMcpServer).toHaveBeenCalledWith({ id: 'mcp-server-handle' })
  })

  // Cmd+Q is app.quit(): Electron emits before-quit, THEN closes the windows. A close listener
  // that calls preventDefault cancels the whole quit -- and before-quit has already killed the
  // terminals and stopped the three services. On macOS the window then closed on its own a moment
  // later and window-all-closed (which never quits there) left the app windowless in the Dock,
  // offline, with nothing to restart it: the first Cmd+Q never quit.
  it('once a quit is under way, the agents-running close guard no longer holds the window', async () => {
    const savedEnv = process.env.NODE_ENV
    await fire('before-quit', 'darwin')
    const close = mockMainWindow.on.mock.calls.filter((c: unknown[]) => c[0] === 'close').at(-1)
    if (!close) throw new Error('createWindow never attached a close listener')
    delete process.env.NODE_ENV                   // the guard is skipped in test mode
    try {
      mockWebContents.executeJavaScript.mockClear()
      const e = { preventDefault: vi.fn() }
      ;(close[1] as (e: unknown) => void)(e)
      expect(e.preventDefault).not.toHaveBeenCalled()
      expect(mockWebContents.executeJavaScript).not.toHaveBeenCalled()
    } finally {
      process.env.NODE_ENV = savedEnv
    }
  })

  it('a window created again (a quit something else cancelled) gets the guard back', async () => {
    const { app } = (await import('electron')) as any
    const savedEnv = process.env.NODE_ENV
    await fire('before-quit', 'darwin')           // armed
    const listener = (event: string): ((...a: unknown[]) => void) | undefined =>
      mockMainWindow.on.mock.calls.filter((c: unknown[]) => c[0] === event).at(-1)?.[1] as never
    listener('closed')?.()                        // mainWindow = null
    app.on.mock.calls.find((c: unknown[]) => c[0] === 'activate')[1]()   // createWindow() disarms
    const close = listener('close')
    if (!close) throw new Error('createWindow never attached a close listener')
    delete process.env.NODE_ENV
    try {
      const e = { preventDefault: vi.fn() }
      close(e)
      expect(e.preventDefault).toHaveBeenCalled()
    } finally {
      process.env.NODE_ENV = savedEnv
    }
  })

  it('elsewhere closing the last window is the quit, so they stop with it', async () => {
    const { app } = (await import('electron')) as any
    for (const spy of [M.stopRemoteBridgeHost, M.stopLinkedHost, app.quit]) spy.mockClear()
    await fire('window-all-closed', 'linux')
    expect(M.stopLinkedHost).toHaveBeenCalledTimes(1)
    expect(M.stopRemoteBridgeHost).toHaveBeenCalledTimes(1)
    expect(app.quit).toHaveBeenCalledTimes(1)
  })

  // R15: a quit holds on the linked host's stop as it does on the memory host's -- the job history's last lines
  // (a cancelled job, the refusals still being counted) are still on their way when before-quit returns. Both are
  // started by before-quit, so will-quit waits for them side by side: the longest of the two, not their sum.
  it('the quit waits for the job history the linked host is still writing, beside the memory host', async () => {
    const { app } = (await import('electron')) as any
    let memoryDone: () => void = () => undefined
    let linkedDone: () => void = () => undefined
    for (const spy of [MEMC.stopMemoryHost, M.stopLinkedHost, app.quit]) spy.mockClear()
    MEMC.stopMemoryHost.mockReturnValueOnce(new Promise<void>((r) => { memoryDone = r }) as never)
    M.stopLinkedHost.mockReturnValueOnce(new Promise<void>((r) => { linkedDone = r }) as never)
    await fire('before-quit', 'win32')
    // Both already running when before-quit returns: started together, not one after the other.
    expect(MEMC.stopMemoryHost).toHaveBeenCalledTimes(1)
    expect(M.stopLinkedHost).toHaveBeenCalledTimes(1)
    const willQuit = app.on.mock.calls.find((c: unknown[]) => c[0] === 'will-quit')
    if (!willQuit) throw new Error('app.on(will-quit) was never registered')
    const event = { preventDefault: vi.fn() }
    await withPlatform('win32', () => willQuit[1](event))
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }
    memoryDone()
    await settle()
    // The memory host is done; the history is not, so the quit is still held.
    expect(app.quit).not.toHaveBeenCalled()
    linkedDone()
    await settle()
    expect(app.quit).toHaveBeenCalledTimes(1)
  })

  it('the quit waits for the code graph edits not saved yet, once', async () => {
    const { app } = (await import('electron')) as any
    const cg = await import('../../src/main/codeGraph')
    let saved = (): void => undefined
    const flush = vi.spyOn(cg, 'flushCodeGraphSaves').mockReturnValue(new Promise<void>((resolve) => { saved = resolve }))
    app.quit.mockClear()
    const willQuit = app.on.mock.calls.find((c: unknown[]) => c[0] === 'will-quit')
    const event = { preventDefault: vi.fn() }
    await withPlatform('win32', () => willQuit[1](event))
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r, 10))
    expect(app.quit).not.toHaveBeenCalled()
    saved()
    await vi.waitFor(() => { expect(app.quit).toHaveBeenCalledTimes(1) })
    expect(flush).toHaveBeenCalledTimes(1)
    flush.mockRestore()
  })
})

describe('window first: the helper processes start after the window (1.65.0)', () => {
  it('listens for the page coming up, failing to load and its process going, before the page is loaded', () => {
    for (const ev of ['dom-ready', 'did-fail-load', 'render-process-gone']) expect(webContentsOnce.has(ev), ev).toBe(true)
    // The first window's dom-ready listener goes on before its first load (a later window is another test's).
    const calls = mockWebContents.once.mock.calls
    const order = mockWebContents.once.mock.invocationCallOrder
    const firstDomReady = order[calls.findIndex((c: unknown[]) => c[0] === 'dom-ready')]
    const loadOrder = [...mockMainWindow.loadURL.mock.invocationCallOrder, ...mockMainWindow.loadFile.mock.invocationCallOrder]
    expect(loadOrder.length).toBeGreaterThan(0)
    expect(firstDomReady).toBeLessThan(Math.min(...loadOrder))
  })

  it('the voice and the on-device answerer, some 1 GB together, end with the page that used them: closed, or crashed', () => {
    const listener = (event: string): (() => void) => mockMainWindow.on.mock.calls.filter((c: unknown[]) => c[0] === event).at(-1)?.[1] as () => void
    const crashed = mockWebContents.on.mock.calls.filter((c: unknown[]) => c[0] === 'render-process-gone').map((c: unknown[]) => c[1] as () => void)
    LET_GO.voice.mockClear(); LET_GO.brain.mockClear()
    for (const cb of crashed) cb()
    expect(LET_GO.voice).toHaveBeenCalled()
    expect(LET_GO.brain).toHaveBeenCalled()
    LET_GO.voice.mockClear(); LET_GO.brain.mockClear()
    listener('closed')()
    expect(LET_GO.voice).toHaveBeenCalledTimes(1)
    expect(LET_GO.brain).toHaveBeenCalledTimes(1)
  })

  it('announces the memory host before it is made, so an early call waits instead of failing', () => {
    expect(MEMC.announceMemoryHostStart).toHaveBeenCalled()
    expect(MEMC.announceMemoryHostStart.mock.invocationCallOrder[0])
      .toBeLessThan(MEMC.startMemoryHost.mock.invocationCallOrder[0])
  })

  it('a later signal (a failed load, the renderer gone, the first paint) starts nothing a second time', async () => {
    const memory = MEMC.startMemoryHost.mock.calls.length
    const bridge = M.startRemoteBridgeHost.mock.calls.length
    for (const ev of ['did-fail-load', 'render-process-gone', 'dom-ready']) for (const cb of webContentsOnce.get(ev) ?? []) cb()
    const painted = await ipcOn('startup:painted')
    painted({}, { script: 1, paint: 2 })
    await new Promise((r) => setTimeout(r, 10))
    expect(MEMC.startMemoryHost.mock.calls.length).toBe(memory)
    expect(M.startRemoteBridgeHost.mock.calls.length).toBe(bridge)
  })
})
