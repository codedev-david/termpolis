// The remaining IPC surface of src/main/index.ts — the handlers the five existing main-process
// suites (mainProcess, security, mainIpcTerminal, mainIpcGit, mainIpcMemory, mainIpcSecurity)
// register but never invoke.
//
// Everything here is behavioural. The handlers in index.ts are thin, but "thin" is exactly where
// the interesting bugs live: a guard that forgets to run BEFORE the side effect, a pass-through
// that drops an argument, a cap that keeps the wrong end of a buffer. Each test below pins a
// decision the handler makes, not the fact that it was called.
//
// Harness is the one from security.test.ts: every ipcMain.handle registration is captured into a
// Map and driven through invoke(); handlers registered with ipcMain.on are pulled off the mock's
// recorded calls instead. Same for the callbacks index.ts hands to app.on / globalShortcut.register
// / initAutoUpdater / startMcpServer / setMemoryScrubber — those are the app's real lifecycle and
// they are only reachable through the mock that received them.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import { EventEmitter } from 'events'
import { homedir } from 'os'
import { globalHotkeys } from '../../src/main/appMenu'
import { AGY_NO_MCP_SERVERS, MCP_LIST_PASS_MS } from '../../src/main/readOnlyIsolation'
import { REVIEW_ISOLATION_FAILED } from '../../src/main/secondOpinion'

// Platform-specific accelerators (Super+Shift+* on Windows/Linux, Control+Alt+* on macOS). Derived
// from the same source index.ts registers with, so these pass on every CI runner.
const HK = globalHotkeys(process.platform)
import { join } from 'path'

// ---------------------------------------------------------------------------
// Hoisted spies — referenced from inside vi.mock factories
// ---------------------------------------------------------------------------
const M = vi.hoisted(() => ({
  // child_process
  execSync: vi.fn(),
  execFileSync: vi.fn(),
  execFile: vi.fn((bin: string, args: string[], opts: unknown, cb: (e: Error | null, out: string) => void) => {
    try { cb(null, String(M.execFileSync(bin, args, opts) ?? '')) } catch (e) {
      const x = e as NodeJS.ErrnoException & { status?: number; stdout?: unknown }
      if (x && x.code === undefined && x.status !== undefined) x.code = x.status
      cb(x, String(x?.stdout ?? ''))
    }
  }),
  exec: vi.fn((cmd: string, opts: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
    // execSync reports failure by THROWING, carrying .status/.stdout/.stderr; exec reports it
    // through the callback, with .code and the two streams as arguments. Translate, never drop.
    try { cb(null, String(M.execSync(cmd, opts) ?? ''), '') } catch (e) {
      const x = e as NodeJS.ErrnoException & { status?: number; stdout?: unknown; stderr?: unknown }
      if (x && x.code === undefined && x.status !== undefined) x.code = x.status
      cb(x, String(x?.stdout ?? ''), String(x?.stderr ?? ''))
    }
  }),
  spawn: vi.fn(),
  // fs
  existsSync: vi.fn(() => false),
  writeFileSync: vi.fn(),
  fsUnlink: vi.fn(async () => {}),
  // electron
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  // aiSecurity: real rules + real settings, spy on the audit sink only
  appendAudit: vi.fn(async () => {}),
  // lifecycle collaborators
  initAutoUpdater: vi.fn(),
  startMcpServer: vi.fn(() => ({ id: 'mcp-server-handle' })),
  stopMcpServer: vi.fn(),
  // terminal
  spawnTerminal: vi.fn(),
  writeToTerminal: vi.fn(),
  killTerminal: vi.fn(),
  killAll: vi.fn(),
  whenTerminalsExit: vi.fn(() => Promise.resolve()),
  runningShellCount: vi.fn(() => 0),
  detectAvailableShells: vi.fn(async () => [
    { type: 'powershell', name: 'PowerShell', executable: 'pwsh.exe' },
  ]),
  // agent paths
  getAgentExtraPaths: vi.fn(() => ['/opt/agent-bin']),
  getExtendedPath: vi.fn(() => '/usr/bin:/opt/agent-bin'),
  // groq voice
  getGroqKey: vi.fn<(dir: string) => string | null>(() => null),
  setGroqKey: vi.fn(),
  clearGroqKey: vi.fn(),
  getGroqKeyStatus: vi.fn(() => ({ connected: false, hint: '' })),
  transcribeWithGroq: vi.fn(async () => ({ text: 'hello world' })),
  validateGroqKey: vi.fn(async () => ({ valid: true, models: 1 })),
  // past AI sessions
  listAISessions: vi.fn(async () => [{ id: 's1', cwd: '/repo' }]),
  digestAISession: vi.fn<(p: string) => Promise<unknown>>(async () => null),
  renderDigestAsPrompt: vi.fn(() => 'RENDERED PROMPT'),
  readActiveTranscript: vi.fn(async () => [{ role: 'user', text: 'hi' }]),
  readSessionTranscript: vi.fn(async () => ({ turns: [] })),
  // event bus
  queryEvents: vi.fn(() => [] as unknown[]),
  publishEvent: vi.fn(),
  getRingSize: vi.fn(() => 0),
  getDroppedCount: vi.fn(() => 0),
  // context pins
  listPins: vi.fn(() => [] as unknown[]),
  addPin: vi.fn(),
  updatePin: vi.fn<(...a: unknown[]) => unknown>(() => null),
  removePin: vi.fn(() => false),
  clearPins: vi.fn(),
  // transcript watchers
  attachWatcher: vi.fn<(...a: unknown[]) => unknown>(() => null),
  detachWatchers: vi.fn(),
  // memory brain seams we assert on
  setMemoryScrubber: vi.fn(),
  setSyncPassphrase: vi.fn(() => ({ encrypted: true })),
  enableLocalEncryption: vi.fn(() => ({ encrypted: true, local: true })),
  disableEncryption: vi.fn(() => ({ encrypted: false })),
  memoryWrite: vi.fn(async (input: Record<string, unknown>) => ({ id: `mem-${String(input?.content ?? '').length}` })),
  memoryLink: vi.fn(async () => ({ ok: true })),
  warmProbeEmbeddings: vi.fn(async () => true),
  compactSelfShard: vi.fn(async () => ({ compacted: false, before: 0, after: 0 })),
  // swarm
  updateTask: vi.fn<(...a: unknown[]) => unknown>(() => undefined),
  // single-instance lock (flipped by the last test)
  singleInstanceLock: vi.fn(() => true),
}))

// ---------------------------------------------------------------------------
// Electron
// ---------------------------------------------------------------------------
const ipcHandlers = new Map<string, Function>()
const mockWebContents = {
  send: vi.fn(), executeJavaScript: vi.fn(), session: undefined,
  // 1.65.0: the helper processes start on the window's first signal. The page is "up" at once here.
  once: vi.fn((ev: string, cb: () => void) => { if (ev === 'dom-ready') cb() }),
}
const mockMainWindow = {
  minimize: vi.fn(), maximize: vi.fn(), unmaximize: vi.fn(),
  isMaximized: vi.fn(() => false), isMinimized: vi.fn(() => false),
  restore: vi.fn(), focus: vi.fn(), close: vi.fn(), on: vi.fn(),
  setIcon: vi.fn(), loadURL: vi.fn(), loadFile: vi.fn(),
  webContents: mockWebContents,
}
function MockBrowserWindow() { return mockMainWindow }
MockBrowserWindow.prototype = {}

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
    showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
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
}))

// ---------------------------------------------------------------------------
// Service modules
// ---------------------------------------------------------------------------
vi.mock('../../src/main/sentry', () => ({ initMainSentry: vi.fn() }))

vi.mock('../../src/main/terminalManager', () => ({
  // Primed at startup so spawnTerminal never probes for jq/yq/nano on the main thread.
  primeBundledToolsCheck: vi.fn(async () => false),
  spawnTerminal: M.spawnTerminal,
  killTerminal: M.killTerminal,
  writeToTerminal: M.writeToTerminal,
  resizeTerminal: vi.fn(),
  killAll: M.killAll, whenTerminalsExit: M.whenTerminalsExit, runningShellCount: M.runningShellCount,
  getTerminalCwd: vi.fn(() => '/repo'),
  getTerminalCwdAsync: vi.fn(async () => '/repo'),
  getTerminalPid: vi.fn(() => 0),
  // terminal:read-buffer hands a replaying pane the pty's size; no pty is known here.
  getTerminalSize: vi.fn(() => null),
  computeWindowsPty: vi.fn(() => undefined),
  hasTerminal: vi.fn(() => false),
}))
vi.mock('../../src/main/shellDetector', () => ({ detectAvailableShells: M.detectAvailableShells }))
vi.mock('../../src/main/sessionStore', () => ({
  loadSession: vi.fn(() => ({ terminals: [] })), loadRestoreSession: vi.fn(() => ({ terminals: [] })), saveSession: vi.fn(),
}))
vi.mock('../../src/main/historyStore', () => ({ appendCommand: vi.fn(), searchHistory: vi.fn(() => []), primeHistory: vi.fn(async () => {}) }))
vi.mock('../../src/main/configFileManager', () => ({ readConfigFile: vi.fn(), writeConfigFile: vi.fn() }))
vi.mock('../../src/main/completionService', () => ({
  listPathEntries: vi.fn(() => []), listPathCommands: vi.fn(() => []), listEnvVars: vi.fn(() => []),
}))

// Real rule table, real settings, real scanner — only the audit SINK is a spy, because "what did
// we write to the audit log, and did the secret's VALUE appear in it" is exactly what we assert.
// A browser's launch on an account (1.66): the registry check and the line it types are accountsIpc's own
// (tested in accountsLaunchLine.test.ts); here they are stood in for to follow what index.ts does with them.
const ACCOUNT = vi.hoisted(() => ({
  check: vi.fn(),
  line: vi.fn((o: { command: string }) => `export CLAUDE_CONFIG_DIR='/p/work' && ${o.command}`),
  list: vi.fn(() => [{ accountId: 'acc_0123456789ab', label: 'Work', agent: 'claude' }]),
}))
vi.mock('../../src/main/accountsIpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/accountsIpc')>()
  return { ...actual, checkRemoteAccount: ACCOUNT.check, remoteAccountLine: ACCOUNT.line, remoteAccountList: ACCOUNT.list }
})
vi.mock('../../src/main/aiSecurity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/aiSecurity')>()
  return { ...actual, appendAudit: M.appendAudit }
})

vi.mock('../../src/main/mcpServer', () => ({
  startMcpServer: M.startMcpServer,
  stopMcpServer: M.stopMcpServer,
  getMcpAuthToken: vi.fn(() => 'fake-token'),
  getMcpPort: vi.fn(() => 9315),
  initAuditLog: vi.fn(),
  awaitMcpPortBound: vi.fn(() => Promise.resolve(9315)),
}))
vi.mock('../../src/main/swarmManager', () => ({
  sendMessage: vi.fn(), readMessages: vi.fn(() => []), getAllMessages: vi.fn(() => []),
  createTask: vi.fn(), listTasks: vi.fn(() => []), updateTask: M.updateTask, clearSwarm: vi.fn(),
}))
vi.mock('../../src/main/agentEventBus', () => ({
  initEventBus: vi.fn(),
  query: M.queryEvents,
  subscribe: vi.fn(),
  publish: M.publishEvent,
  getRingSize: M.getRingSize,
  getDroppedCount: M.getDroppedCount,
  shutdownEventBus: vi.fn(),
}))
vi.mock('../../src/main/transcriptWatchers', () => ({
  attachWatcher: M.attachWatcher, detachWatchers: M.detachWatchers, detachAll: vi.fn(),
}))
vi.mock('../../src/main/contextPinStore', () => ({
  initContextPinStore: vi.fn(),
  listPins: M.listPins, addPin: M.addPin, removePin: M.removePin,
  updatePin: M.updatePin, clearPins: M.clearPins,
}))
vi.mock('../../src/main/autoUpdater', () => ({ initAutoUpdater: M.initAutoUpdater }))
vi.mock('../../src/main/agentCommandSanitizer', () => ({
  sanitizeAgentCommand: vi.fn((c: string) => c),
  isClaudeAgentName: (name: string) => /(^|[^a-z])claude/i.test(name || ''),
  isAgentBinary: (c: unknown) => c === 'claude' || c === 'codex' || c === 'agy',
}))
vi.mock('../../src/main/agentPaths', () => ({
  getAgentExtraPaths: M.getAgentExtraPaths,
  // 1.64.7: agents:detect reads the disk first (no process). The real lookup, over the mocked folder lists.
  agentSearchDirs: vi.fn(() => M.getAgentExtraPaths()),
  findCommandInDirs: async (cmd: string, dirs: string[], opts: object = {}) => {
    const realFs = (await vi.importActual('fs')) as typeof import('fs')
    const isFile = async (p: string): Promise<boolean> => realFs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false
    return ((await vi.importActual('../../src/main/agentPaths')) as any).findCommandInDirs(cmd, dirs, { ...opts, isFile })
  },
  // Opening a terminal lists the version managers' folders on the thread pool: the same list, asynchronously.
  getAgentExtraPathsAsync: vi.fn(async () => M.getAgentExtraPaths()),
  getExtendedPath: M.getExtendedPath,
  getInteractiveShellPath: vi.fn(() => ''),
  __resetShellPathCacheForTests: vi.fn(),
  // v1.47.1: main primes the login-shell PATH ONCE at startup instead of shelling out the
  // first time an agent launches, and reads it back asynchronously thereafter.
  primeInteractiveShellPath: vi.fn(async () => ''),
  getExtendedPathAsync: vi.fn(async () => '/usr/bin:/opt/agent-bin'),
}))
vi.mock('../../src/main/groqKeyStore', () => ({
  getGroqKey: M.getGroqKey, setGroqKey: M.setGroqKey,
  getGroqKeyStatus: M.getGroqKeyStatus, clearGroqKey: M.clearGroqKey,
  groqKeyPath: vi.fn(() => '/tmp/groq'), maskKey: vi.fn(() => '••••'),
}))
vi.mock('../../src/main/groqTranscription', () => ({
  transcribeWithGroq: M.transcribeWithGroq, validateGroqKey: M.validateGroqKey,
}))
vi.mock('../../src/main/aiSessions', () => ({
  listAISessions: M.listAISessions,
  digestAISession: M.digestAISession,
  renderDigestAsPrompt: M.renderDigestAsPrompt,
}))
vi.mock('../../src/main/liveTranscript', () => ({
  readActiveTranscript: M.readActiveTranscript,
  readSessionTranscript: M.readSessionTranscript,
}))
vi.mock('../../src/main/memoryIndexer', () => ({ startIndexer: vi.fn(), stopIndexer: vi.fn(), nudgeIndexer: vi.fn() }))

const MEMC = vi.hoisted(() => ({
  initSwarmMemory: vi.fn(),
  memoryWrite: M.memoryWrite,
  memorySearch: vi.fn(() => []),
  memoryRelated: vi.fn(() => []),
  memoryLink: M.memoryLink,
  memoryGraphQuery: vi.fn(() => []),
  memoryFeedback: vi.fn(),
  memoryList: vi.fn(() => []),
  memoryCount: vi.fn(() => 0),
  memoryClear: vi.fn(),
  memoryHasHash: vi.fn(() => false),
  memoryStats: vi.fn(() => ({ total: 0 })),
  memoryDashboardStats: vi.fn(() => ({})),
  memoryGraphSample: vi.fn(() => ({ nodes: [], edges: [] })),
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
  warmProbeEmbeddings: M.warmProbeEmbeddings,
  compactSelfShard: M.compactSelfShard,
  setMemoryScrubber: M.setMemoryScrubber,
  weaveCandidates: vi.fn(() => []),
  weaveNeighbours: vi.fn(() => []),
  backfillCodeRefs: vi.fn(),
  symbolHistory: vi.fn(() => []),
  memoryArchive: vi.fn(),
  searchArchive: vi.fn(() => []),
  getSyncStatus: vi.fn(() => ({ enabled: false, dir: null })),
  setSyncDir: vi.fn((d: string | null) => ({ enabled: !!d, dir: d })),
  reloadMemoryFromSync: vi.fn(),
  setSyncPassphrase: M.setSyncPassphrase,
  disableSyncEncryption: vi.fn(() => ({ encrypted: false })),
  enableLocalEncryption: M.enableLocalEncryption,
  disableEncryption: M.disableEncryption,
  persistMemoryIndex: vi.fn(),
  entityDedupHash: vi.fn(() => 'entity-hash'),
  projectKeyOf: vi.fn((p: string) => p),
  contentHash: vi.fn((c: string) => `h:${c}`),
  canonicalEntityName: vi.fn((n: string) => n.trim()),
  vectorRamStats: vi.fn(async () => ({ bytes: 0 })),
  setVectorQuantization: vi.fn(async () => ({ bytes: 0 })),
  // memoryClient-only surface: the utilityProcess lifecycle + the batched calls that replace a
  // per-item RPC inside a sync planner/ingest loop.
  startMemoryHost: vi.fn(async () => 'host'),
  announceMemoryHostStart: vi.fn(),
  setMemoryHostSpawner: vi.fn(),
  createMemoryHostTransport: vi.fn(),
  stopMemoryHost: vi.fn(),
  memoryHostMode: vi.fn(() => 'host'),
  onMemoryChanged: vi.fn(() => () => {}),
  memoryKnownHashes: vi.fn(async () => [] as string[]),
  weaveNeighboursBatch: vi.fn(async () => ({}) as Record<string, unknown[]>),
  exportMemorySnapshot: vi.fn(async () => ''),
  importMemorySnapshot: vi.fn(async () => ({ imported: 0 })),
}))
// v1.26: index.ts + brainIpc talk to the store through memoryClient. Same object serves both, so the
// M.* spies the assertions below use keep working.
vi.mock('../../src/main/memoryClient', () => MEMC)
vi.mock('../../src/main/swarmMemory', () => MEMC)

vi.mock('child_process', () => ({
  default: { execSync: M.execSync, execFileSync: M.execFileSync, execFile: M.execFile, exec: M.exec, spawn: M.spawn },
  execSync: M.execSync,
  execFileSync: M.execFileSync,
  // v1.47.1: main no longer spawns anything synchronously (a CreateProcess on the PTY-pumping
  // thread was the typing lag). These delegate to the sync twins the tests already stub.
  execFile: M.execFile,
  exec: M.exec,
  spawn: M.spawn,
}))

vi.mock('fs', () => {
  // The read-only isolation a review runs under (readOnlyIsolation.ts) looks for the agent's config
  // files: here there are none.
  const missing = async (): Promise<never> => { throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }) }
  const impl = {
    writeFileSync: M.writeFileSync,
    existsSync: M.existsSync,
    readFileSync: vi.fn(() => '{}'),
    readdirSync: vi.fn(() => []),
    statSync: vi.fn(() => ({ isDirectory: () => false, isFile: () => true, mtimeMs: 0, size: 0 })),
    mkdirSync: vi.fn(),
    appendFileSync: vi.fn(),
    renameSync: vi.fn(),
    unlinkSync: vi.fn(),
    chmodSync: vi.fn(),
    watch: vi.fn(),
    promises: {
      unlink: M.fsUnlink,
      appendFile: vi.fn(async () => {}),
      readFile: vi.fn(async () => ''),
      writeFile: vi.fn(async () => {}),
      rename: vi.fn(async () => {}),
      mkdir: vi.fn(async () => {}),
      open: vi.fn(missing),
      stat: vi.fn(missing),
      lstat: vi.fn(missing),
      realpath: vi.fn(async (p: string) => p),
      mkdtemp: vi.fn(async (prefix: string) => `${prefix}run`),
      rm: vi.fn(async () => {}),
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

/** Callbacks index.ts hands to a collaborator are only reachable through the mock that got them. */
async function appCallback(name: string): Promise<Function> {
  const { app } = (await import('electron')) as any
  const call = app.on.mock.calls.find((c: unknown[]) => c[0] === name)
  if (!call) throw new Error(`app.on(${name}) was never registered`)
  return call[1]
}

async function hotkey(accelerator: string): Promise<Function> {
  const { globalShortcut } = (await import('electron')) as any
  const call = globalShortcut.register.mock.calls.find((c: unknown[]) => c[0] === accelerator)
  if (!call) throw new Error(`globalShortcut.register(${accelerator}) was never registered`)
  return call[1]
}

/** Run `fn` with process.platform forced, then restore. Handlers read platform at CALL time. */
async function withPlatform(platform: NodeJS.Platform, fn: () => Promise<void> | void): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try { await fn() } finally { Object.defineProperty(process, 'platform', original) }
}

// A secret whose VALUE must never appear in an audit note or a renderer payload. Built from
// repeated characters so it satisfies the AWS rule's regex while failing the entropy heuristics
// GitHub push protection uses — a realistic-looking sample here would block the push.
const AWS_KEY = 'AKIA' + 'A'.repeat(16)

let exitSpy: ReturnType<typeof vi.spyOn>

/** The app loaded below warms the embedder 2.5 s on, by a real timer: settled once that has fired. */
let firstLoadWarmed: Promise<void>
beforeAll(async () => {
  // index.ts force-exits 500ms after the last window closes. That call is under test below, so it
  // must be a no-op for the whole file — a real process.exit would take the vitest worker with it.
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  vi.resetModules()
  await import('../../src/main/index')
  await new Promise((resolve) => setTimeout(resolve, 50))
  firstLoadWarmed = new Promise((resolve) => setTimeout(resolve, 2_500))
})

afterAll(() => { exitSpy.mockRestore() })

beforeEach(() => {
  M.appendAudit.mockClear()
  mockWebContents.send.mockClear()
  M.execSync.mockReset()
  M.spawn.mockReset()
  M.existsSync.mockReturnValue(false)
})

// ===========================================================================
// Voice — the Groq key lives in MAIN, encrypted in the OS keychain. The renderer
// must never be handed the key back, only a connected flag.
// ===========================================================================
describe('voice: Groq key vault IPC', () => {
  it('validate-key forwards the candidate key to the validator', async () => {
    M.validateGroqKey.mockResolvedValueOnce({ valid: true, models: 42 } as never)
    const r = await invoke('groq:validate-key', { key: 'gsk_candidate' })
    expect(r).toEqual({ success: true, data: { valid: true, models: 42 } })
    expect(M.validateGroqKey).toHaveBeenCalledWith('gsk_candidate')
  })

  it('validate-key sends an empty string (never undefined) when no key is supplied', async () => {
    // validateGroqKey does an auth round-trip; `undefined` would stringify into the header as the
    // literal "undefined" and look like a malformed key rather than a missing one.
    await invoke('groq:validate-key', {})
    expect(M.validateGroqKey).toHaveBeenCalledWith('')
  })

  it('validate-key surfaces a thrown Error as {success:false}', async () => {
    M.validateGroqKey.mockRejectedValueOnce(new Error('network down'))
    expect(await invoke('groq:validate-key', { key: 'k' })).toEqual({ success: false, error: 'network down' })
  })

  it('validate-key stringifies a non-Error rejection instead of crashing main', async () => {
    M.validateGroqKey.mockRejectedValueOnce('kaboom' as never)
    expect(await invoke('groq:validate-key', { key: 'k' })).toEqual({ success: false, error: 'kaboom' })
  })

  it('set-api-key persists under userData and returns ONLY a masked status, never the key', async () => {
    M.getGroqKeyStatus.mockReturnValueOnce({ connected: true, hint: '••••cret' } as never)
    const r = await invoke('groq:set-api-key', { key: 'gsk_supersecret' })
    expect(M.setGroqKey).toHaveBeenCalledWith(require('os').tmpdir(), 'gsk_supersecret')
    expect(r.success).toBe(true)
    expect(r.data).toEqual({ connected: true, hint: '••••cret' })
    // The whole point of keeping the key in main: it must not travel back over IPC.
    expect(JSON.stringify(r)).not.toContain('gsk_supersecret')
  })

  it('set-api-key coerces a missing key to empty string', async () => {
    await invoke('groq:set-api-key', {})
    expect(M.setGroqKey).toHaveBeenCalledWith(require('os').tmpdir(), '')
  })

  it('set-api-key reports a keychain failure rather than throwing into the renderer', async () => {
    M.setGroqKey.mockImplementationOnce(() => { throw new Error('keychain locked') })
    expect(await invoke('groq:set-api-key', { key: 'k' })).toEqual({ success: false, error: 'keychain locked' })
  })

  it('get-key-status reads status from userData, and reports read failure', async () => {
    M.getGroqKeyStatus.mockReturnValueOnce({ connected: true, hint: '••••1234' } as never)
    expect(await invoke('groq:get-key-status')).toEqual({ success: true, data: { connected: true, hint: '••••1234' } })

    M.getGroqKeyStatus.mockImplementationOnce(() => { throw new Error('unreadable') })
    expect(await invoke('groq:get-key-status')).toEqual({ success: false, error: 'unreadable' })
  })

  it('clear-api-key deletes the key and returns the now-disconnected status', async () => {
    M.getGroqKeyStatus.mockReturnValueOnce({ connected: false, hint: '' } as never)
    const r = await invoke('groq:clear-api-key')
    expect(M.clearGroqKey).toHaveBeenCalledWith(require('os').tmpdir())
    expect(r).toEqual({ success: true, data: { connected: false, hint: '' } })

    M.clearGroqKey.mockImplementationOnce(() => { throw new Error('delete failed') })
    expect(await invoke('groq:clear-api-key')).toEqual({ success: false, error: 'delete failed' })
  })
})

describe('voice: transcribe', () => {
  it('REFUSES to transcribe with no key — audio must never leave the machine unauthenticated', async () => {
    M.getGroqKey.mockReturnValueOnce(null)
    const r = await invoke('voice:transcribe', { pcm: [0.1, 0.2] })
    expect(r.success).toBe(false)
    expect(r.error).toContain('Groq is not connected')
    // The critical half: no key means no upload attempt at all.
    expect(M.transcribeWithGroq).not.toHaveBeenCalled()
  })

  it('marshals a plain number[] (what survives structured-clone over IPC) back into Float32Array', async () => {
    // The renderer captures Float32Array, but IPC may hand main a plain array. encodeWav indexes a
    // typed array; a plain array would silently produce garbage WAV rather than throw.
    M.transcribeWithGroq.mockClear()
    M.getGroqKey.mockReturnValueOnce('gsk_live')
    M.transcribeWithGroq.mockResolvedValueOnce({ text: 'from array' } as never)
    const r = await invoke('voice:transcribe', { pcm: [0.5, -0.5], model: 'whisper-large-v3' })
    expect(r).toEqual({ success: true, data: { text: 'from array' } })

    const [pcm, opts] = M.transcribeWithGroq.mock.calls[0] as [Float32Array, { apiKey: string; model?: string }]
    expect(pcm).toBeInstanceOf(Float32Array)
    expect(Array.from(pcm)).toEqual([0.5, -0.5])
    expect(opts).toEqual({ apiKey: 'gsk_live', model: 'whisper-large-v3' })
  })

  it('passes an existing Float32Array straight through (no needless copy)', async () => {
    M.transcribeWithGroq.mockClear()
    M.getGroqKey.mockReturnValueOnce('gsk_live')
    const pcm = new Float32Array([1, 2, 3])
    await invoke('voice:transcribe', { pcm })
    expect(M.transcribeWithGroq.mock.calls[0][0]).toBe(pcm)
  })

  it('reports an upload failure as {success:false}', async () => {
    M.getGroqKey.mockReturnValueOnce('gsk_live')
    M.transcribeWithGroq.mockRejectedValueOnce(new Error('429 rate limited'))
    expect(await invoke('voice:transcribe', { pcm: [] })).toEqual({ success: false, error: '429 rate limited' })
  })

  it('treats a missing pcm payload as empty audio, not undefined', async () => {
    M.transcribeWithGroq.mockClear()
    M.getGroqKey.mockReturnValueOnce('gsk_live')
    await invoke('voice:transcribe', {})
    const pcm = M.transcribeWithGroq.mock.calls[0][0] as Float32Array
    expect(pcm).toBeInstanceOf(Float32Array)
    expect(pcm.length).toBe(0)
  })
})

// A native keychain binding can `throw 'EPERM'` — a bare string, not an Error. Reading `.message`
// off that yields undefined, and the renderer would surface a blank error toast for a failure the
// user needs to act on. Every voice handler stringifies a non-Error instead.
describe('voice: a non-Error throw still produces a legible error', () => {
  it.each([
    ['groq:set-api-key', () => M.setGroqKey.mockImplementationOnce(() => { throw 'EPERM' })],
    ['groq:get-key-status', () => M.getGroqKeyStatus.mockImplementationOnce(() => { throw 'EACCES' })],
    ['groq:clear-api-key', () => M.clearGroqKey.mockImplementationOnce(() => { throw 'EBUSY' })],
  ])('%s', async (channel, arm) => {
    arm()
    const r = await invoke(channel, { key: 'k' })
    expect(r.success).toBe(false)
    expect(typeof r.error).toBe('string')
    expect(r.error).toMatch(/^E[A-Z]+$/) // the string itself, not "undefined"
  })

  it('voice:transcribe', async () => {
    M.getGroqKey.mockReturnValueOnce('gsk_live')
    M.transcribeWithGroq.mockRejectedValueOnce('ETIMEDOUT' as never)
    expect(await invoke('voice:transcribe', { pcm: [] })).toEqual({ success: false, error: 'ETIMEDOUT' })
  })
})

// ===========================================================================
// Past AI sessions + live transcript
// ===========================================================================
describe('aiSessions:list / conversation:read-active', () => {
  it('lists past sessions across all project folders', async () => {
    M.listAISessions.mockResolvedValueOnce([{ id: 'abc', cwd: '/repo' }] as never)
    expect(await invoke('aiSessions:list')).toEqual({ success: true, data: [{ id: 'abc', cwd: '/repo' }] })
  })

  it('reports a scan failure instead of throwing', async () => {
    M.listAISessions.mockRejectedValueOnce(new Error('projects dir unreadable'))
    expect(await invoke('aiSessions:list')).toEqual({ success: false, error: 'projects dir unreadable' })
  })

  it('read-active forwards cwd + agentType to the transcript reader', async () => {
    M.readActiveTranscript.mockResolvedValueOnce([{ role: 'assistant', text: 'ok' }] as never)
    const r = await invoke('conversation:read-active', { cwd: '/repo', agentType: 'claude' })
    expect(r).toEqual({ success: true, data: [{ role: 'assistant', text: 'ok' }] })
    expect(M.readActiveTranscript).toHaveBeenCalledWith('/repo', 'claude')
  })

  it('read-active defaults both args to empty strings when the renderer sends nothing', async () => {
    await invoke('conversation:read-active', {})
    expect(M.readActiveTranscript).toHaveBeenLastCalledWith('', '')
  })

  it('read-active surfaces a parse failure', async () => {
    M.readActiveTranscript.mockRejectedValueOnce(new Error('bad jsonl'))
    expect(await invoke('conversation:read-active', { cwd: '/r', agentType: 'claude' })).toEqual({
      success: false, error: 'bad jsonl',
    })
  })
})

// The digest handler reads an arbitrary renderer-supplied path off disk. The containment check is
// the only thing standing between "resume a past session" and "read any file on the machine".
describe('aiSessions:digest — path containment', () => {
  // The default projects folder: under the test run's agent home, which wins (tests/setup.ts).
  const agentHome = process.env.TERMPOLIS_TEST_AGENT_HOME as string
  const projects = join(agentHome, '.claude', 'projects')

  it.each([
    ['', 'empty string'],
    [null, 'null'],
    [undefined, 'undefined'],
    [42, 'number'],
    [{ toString: () => join(projects, 'x.jsonl') }, 'object that stringifies to a legal path'],
  ])('rejects a non-string filePath (%s: %s)', async (filePath) => {
    M.digestAISession.mockClear()
    const r = await invoke('aiSessions:digest', filePath)
    expect(r.success).toBe(false)
    expect(r.error).toBe('filePath is required')
    expect(M.digestAISession).not.toHaveBeenCalled()
  })

  it.each([
    join(homedir(), '.ssh', 'id_rsa'),
    join(homedir(), '.claude', 'settings.json'),
    join(projects, '..', '..', '..', 'etc', 'passwd'),
    join(projects, '..', 'settings.json'),
    // A sibling whose name only starts like the folder: the old prefix check let it through.
    join(agentHome, '.claude', 'projects-evil', 'x.jsonl'),
    // The folder itself is no transcript.
    projects,
  ])('refuses to read outside a Claude Code projects folder: %s', async (evil) => {
    M.digestAISession.mockClear()
    const r = await invoke('aiSessions:digest', evil)
    expect(r.success).toBe(false)
    expect(r.error).toBe('filePath must be inside a Claude Code projects folder')
    // The file is never opened — the guard runs BEFORE the read, not after.
    expect(M.digestAISession).not.toHaveBeenCalled()
  })

  it('reports an undigestible session rather than returning an empty prompt', async () => {
    M.digestAISession.mockResolvedValueOnce(null)
    const r = await invoke('aiSessions:digest', join(projects, 'proj', 'session.jsonl'))
    expect(r.success).toBe(false)
    expect(r.error).toContain('Could not digest session')
  })

  it('digests a session inside the projects root and renders it as a handoff prompt', async () => {
    const digest = { cwd: '/repo', turns: 3 }
    M.digestAISession.mockResolvedValueOnce(digest)
    M.renderDigestAsPrompt.mockReturnValueOnce('CONTINUE FROM HERE' as never)
    const target = join(projects, 'proj', 'session.jsonl')

    const r = await invoke('aiSessions:digest', target)

    expect(r).toEqual({ success: true, data: { digest, prompt: 'CONTINUE FROM HERE' } })
    expect(M.digestAISession).toHaveBeenCalledWith(target)
    expect(M.renderDigestAsPrompt).toHaveBeenCalledWith(digest)
  })

  it('surfaces a digest failure', async () => {
    M.digestAISession.mockRejectedValueOnce(new Error('corrupt transcript'))
    const r = await invoke('aiSessions:digest', join(projects, 'p', 's.jsonl'))
    expect(r).toEqual({ success: false, error: 'corrupt transcript' })
  })
})

// ===========================================================================
// Audit log lifecycle
// ===========================================================================
describe('aiSecurity:clear-audit', () => {
  it('DELETES the audit file and its rotated predecessor from disk', async () => {
    // "Clear" that only drops an in-memory view would leave the evidence trail on disk — the
    // opposite of what a user asking to clear their audit log expects.
    const status = await invoke('aiSecurity:get-status')
    const auditPath: string = status.data.auditPath
    expect(auditPath).toBeTruthy()

    M.fsUnlink.mockClear()
    M.existsSync.mockReturnValue(true)
    const r = await invoke('aiSecurity:clear-audit')
    M.existsSync.mockReturnValue(false)

    expect(r.success).toBe(true)
    const unlinked = M.fsUnlink.mock.calls.map((c) => c[0])
    expect(unlinked).toContain(auditPath)
    expect(unlinked.length).toBe(2) // current + rotated .prev
  })

  it('succeeds when there is no audit file to remove (a file that is not there is not an error)', async () => {
    M.fsUnlink.mockClear()
    M.fsUnlink.mockRejectedValue(Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }))
    try {
      expect((await invoke('aiSecurity:clear-audit')).success).toBe(true)
    } finally {
      M.fsUnlink.mockReset()
      M.fsUnlink.mockResolvedValue(undefined)
    }
  })
})

// ===========================================================================
// Memory at-rest encryption + sync passphrase
// ===========================================================================
describe('memory: at-rest encryption IPC', () => {
  it('enable-local-encryption returns the store\'s new encryption state', async () => {
    M.enableLocalEncryption.mockReturnValueOnce({ encrypted: true, local: true } as never)
    const r = await invoke('memory:enable-local-encryption')
    expect(M.enableLocalEncryption).toHaveBeenCalledTimes(1)
    expect(r).toEqual({ success: true, data: { encrypted: true, local: true } })
  })

  it('enable-local-encryption reports a keychain failure instead of throwing', async () => {
    M.enableLocalEncryption.mockImplementationOnce(() => { throw new Error('no keychain') })
    expect(await invoke('memory:enable-local-encryption')).toEqual({ success: false, error: 'no keychain' })
  })

  it('disable-encryption decrypts and returns the new state', async () => {
    M.disableEncryption.mockReturnValueOnce({ encrypted: false } as never)
    const r = await invoke('memory:disable-encryption')
    expect(M.disableEncryption).toHaveBeenCalledTimes(1)
    expect(r).toEqual({ success: true, data: { encrypted: false } })
  })

  it('disable-encryption reports a decrypt failure instead of throwing', async () => {
    M.disableEncryption.mockImplementationOnce(() => { throw new Error('shard locked') })
    expect(await invoke('memory:disable-encryption')).toEqual({ success: false, error: 'shard locked' })
  })

  it('set-sync-passphrase coerces a missing passphrase to "" so the store, not a crash, rejects it', async () => {
    await invoke('memory:set-sync-passphrase', {})
    expect(M.setSyncPassphrase).toHaveBeenLastCalledWith('')

    await invoke('memory:set-sync-passphrase', { passphrase: 'correct horse' })
    expect(M.setSyncPassphrase).toHaveBeenLastCalledWith('correct horse')
  })
})

// ===========================================================================
// agents:detect — the InstallHint modal keys off this
// ===========================================================================
describe('agents:detect', () => {
  it('probes with `where` on Windows and `which` everywhere else', async () => {
    M.execSync.mockReturnValue(Buffer.from('C:\\npm\\claude.cmd'))
    await withPlatform('win32', async () => {
      await invoke('agents:detect')
    })
    expect(M.execSync.mock.calls.map((c) => c[0])).toContain('where claude')

    M.execSync.mockReset()
    M.execSync.mockReturnValue(Buffer.from('/usr/bin/claude'))
    await withPlatform('linux', async () => {
      await invoke('agents:detect')
    })
    const cmds = M.execSync.mock.calls.map((c) => c[0])
    expect(cmds).toContain('which claude')
    expect(cmds.every((c) => !String(c).startsWith('where '))).toBe(true)
  })

  it('reports every agent id the sidebar asks about, with gemini aliased to the agy CLI', async () => {
    M.execSync.mockReturnValue(Buffer.from('found'))
    const r = await invoke('agents:detect')
    expect(Object.keys(r.data).sort()).toEqual(['agy', 'claude', 'codex', 'gemini'])
    // Gemini's CLI IS agy now — the two ids must never disagree, or the sidebar offers a profile
    // whose binary Second Opinion says is missing.
    expect(r.data.gemini).toBe(r.data.agy)
  })

  it('still finds an agent whose binary exists when which/where is missing from PATH (issue #8)', async () => {
    // The macOS GUI-launch PATH gap: a GUI-launched Electron app can have a PATH with no `which`
    // at all, so the probe throws for an agent that IS installed. The belt-and-braces scan of the
    // known install dirs is the only thing that stops the sidebar claiming Claude isn't installed.
    // findAgentInstalled reads fs through `require('fs')`, which bypasses vi.mock — so this drives
    // it against a REAL directory, which is the honest way to prove the fallback.
    const realFs = await vi.importActual<typeof import('fs')>('fs')
    const os = await vi.importActual<typeof import('os')>('os')
    const binDir = realFs.mkdtempSync(join(os.tmpdir(), 'tp-agents-'))
    realFs.writeFileSync(join(binDir, 'claude'), '#!/bin/sh\n') // installed
    // …and deliberately NO `codex` binary in the same dir.

    M.execSync.mockImplementation(() => { throw new Error('which: command not found') })
    M.getAgentExtraPaths.mockReturnValue([binDir])
    try {
      await withPlatform('linux', async () => {
        const r = await invoke('agents:detect')
        expect(r.data.claude).toBe(true) // probe failed, direct scan saved it
        expect(r.data.codex).toBe(false) // and it does not just say "yes" to everything
      })
    } finally {
      M.getAgentExtraPaths.mockReturnValue(['/opt/agent-bin'])
      realFs.rmSync(binDir, { recursive: true, force: true })
    }
  })

  it('finds Claude Code in ~/.local/bin on Windows without starting any process (1.64.7)', async () => {
    // 1.64.6 on a managed laptop: endpoint security held `where claude` past its timeout at startup,
    // the fallback list had no ~/.local/bin, and the sidebar showed Claude Code with a red x and every
    // Launch on opened "Install Claude Code". Now the disk is read first and no `where` runs at all.
    const realFs = await vi.importActual<typeof import('fs')>('fs')
    const os = await vi.importActual<typeof import('os')>('os')
    const home = realFs.mkdtempSync(join(os.tmpdir(), 'tp-home-'))
    const bin = join(home, '.local', 'bin')
    realFs.mkdirSync(bin, { recursive: true })
    realFs.writeFileSync(join(bin, 'claude.exe'), 'MZ')
    M.execSync.mockReset()
    M.execSync.mockImplementation(() => { throw new Error('timed out') }) // a held or failing `where`
    M.getAgentExtraPaths.mockReturnValue([bin])
    try {
      await withPlatform('win32', async () => {
        const r = await invoke('agents:detect')
        expect(r.data.claude).toBe(true)
        expect(r.data.codex).toBe(false)
      })
      expect(M.execSync.mock.calls.map((c) => String(c[0]))).not.toContain('where claude')
    } finally {
      M.getAgentExtraPaths.mockReturnValue(['/opt/agent-bin'])
      realFs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('TERMPOLIS_FORCE_MISSING_AGENTS forces an installed agent to report as missing', async () => {
    // The e2e hook that lets Playwright open the InstallHint modal deterministically. It has to
    // win over a real detection, or the modal never opens on a dev box that has the agent.
    M.execSync.mockReturnValue(Buffer.from('/usr/bin/claude')) // detection would say "installed"
    process.env.TERMPOLIS_FORCE_MISSING_AGENTS = 'claude'
    try {
      const r = await invoke('agents:detect')
      expect(r.data.claude).toBe(false)
      expect(r.data.codex).toBe(true) // untouched
    } finally {
      delete process.env.TERMPOLIS_FORCE_MISSING_AGENTS
    }
  })
})

// ===========================================================================
// Agent activity event bus
// ===========================================================================
describe('agentActivity IPC', () => {
  it('query passes the renderer\'s filter through to the ring', async () => {
    const events = [{ id: 'e1', kind: 'tool_call' }]
    M.queryEvents.mockReturnValueOnce(events as never)
    const filter = { agentType: 'claude', since: 123, limit: 10 }
    const r = await invoke('agentActivity:query', { filter })
    expect(r).toEqual({ success: true, data: events })
    expect(M.queryEvents).toHaveBeenCalledWith(filter)
  })

  it('query with no filter asks for everything (never undefined)', async () => {
    await invoke('agentActivity:query', {})
    expect(M.queryEvents).toHaveBeenLastCalledWith({})
    // …and with no payload at all — the default-arg path.
    const handler = ipcHandlers.get('agentActivity:query')!
    await handler({})
    expect(M.queryEvents).toHaveBeenLastCalledWith({})
  })

  it('query reports a ring failure instead of throwing', async () => {
    M.queryEvents.mockImplementationOnce(() => { throw new Error('ring corrupt') })
    expect(await invoke('agentActivity:query', {})).toEqual({ success: false, error: 'ring corrupt' })
  })

  it('stats exposes ring occupancy AND the dropped count', async () => {
    // `dropped` is the only signal that the feed is lying by omission — a ring that silently
    // overwrites is indistinguishable from a quiet agent without it.
    M.getRingSize.mockReturnValueOnce(512 as never)
    M.getDroppedCount.mockReturnValueOnce(37 as never)
    expect(await invoke('agentActivity:stats')).toEqual({
      success: true, data: { ringSize: 512, dropped: 37 },
    })
  })

  it('stats reports a failure instead of throwing', async () => {
    M.getRingSize.mockImplementationOnce(() => { throw new Error('bus down') })
    expect(await invoke('agentActivity:stats')).toEqual({ success: false, error: 'bus down' })
  })
})

// The __test_ seams are registered ONLY under NODE_ENV=test. They exist so e2e can drive the real
// push path; production must have no way to inject a synthetic agent event.
describe('agentActivity + terminal test seams (NODE_ENV=test only)', () => {
  it('__test_publish pushes the event through the REAL bus', async () => {
    const event = { kind: 'tool_call', agentType: 'claude', terminalId: 't1', summary: 'Read(x)' }
    const r = await invoke('agentActivity:__test_publish', { event })
    expect(r).toEqual({ success: true, data: true })
    expect(M.publishEvent).toHaveBeenCalledWith(event)
  })

  it('__test_publish refuses a non-object event and publishes nothing', async () => {
    M.publishEvent.mockClear()
    for (const bad of [undefined, null, 'string', 42]) {
      const r = await invoke('agentActivity:__test_publish', { event: bad })
      expect(r).toEqual({ success: false, error: 'event required' })
    }
    // …and with no payload at all.
    const handler = ipcHandlers.get('agentActivity:__test_publish')!
    expect(await handler({})).toEqual({ success: false, error: 'event required' })
    expect(M.publishEvent).not.toHaveBeenCalled()
  })

  it('__test_publish reports a bus rejection', async () => {
    M.publishEvent.mockImplementationOnce(() => { throw new Error('bus closed') })
    expect(await invoke('agentActivity:__test_publish', { event: { kind: 'message' } })).toEqual({
      success: false, error: 'bus closed',
    })
  })

  it('terminal:__test_data feeds synthetic bytes down the same channel the PTY uses', async () => {
    const r = await invoke('terminal:__test_data', { id: 't9', data: 'Compacting conversation…' })
    expect(r).toEqual({ success: true, data: true })
    expect(mockWebContents.send).toHaveBeenCalledWith('terminal:data', 't9', 'Compacting conversation…')
  })

  it('terminal:__test_data sends empty bytes rather than undefined when data is omitted', async () => {
    await invoke('terminal:__test_data', { id: 't9' })
    expect(mockWebContents.send).toHaveBeenLastCalledWith('terminal:data', 't9', '')
  })

  it('terminal:__test_data with no id is a no-op, not a crash', async () => {
    const handler = ipcHandlers.get('terminal:__test_data')!
    expect(await handler({})).toEqual({ success: true, data: true })
    expect(mockWebContents.send).not.toHaveBeenCalledWith('terminal:data', undefined, '')
  })

  it('terminal:__test_writes reads back the raw bytes a re-prime paste actually wrote', async () => {
    const { ipcMain } = (await import('electron')) as any
    const write = ipcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'terminal:write')![1]
    write({}, { id: 'reprime-1', data: '/resume abc\r' })

    const r = await invoke('terminal:__test_writes')
    expect(r.success).toBe(true)
    expect(r.data).toContainEqual({ id: 'reprime-1', data: '/resume abc\r' })
    // The recorder is a shadow copy — the bytes still reached the PTY unmodified.
    expect(M.writeToTerminal).toHaveBeenCalledWith('reprime-1', '/resume abc\r')
  })
})

// ===========================================================================
// Context pins
// ===========================================================================
describe('contextPins IPC', () => {
  it('list returns the pins for the given project cwd', async () => {
    const pins = [{ id: 'p1', label: 'API key location', body: 'src/main' }]
    M.listPins.mockReturnValueOnce(pins as never)
    const r = await invoke('contextPins:list', { cwd: '/repo' })
    expect(r).toEqual({ success: true, data: pins })
    expect(M.listPins).toHaveBeenCalledWith('/repo')
  })

  it('add forwards cwd and the pin body verbatim', async () => {
    const input = { label: 'Deploy', body: 'npm run release', tags: ['ops'] }
    M.addPin.mockReturnValueOnce({ id: 'p2', ...input } as never)
    const r = await invoke('contextPins:add', { cwd: '/repo', input })
    expect(M.addPin).toHaveBeenCalledWith('/repo', input)
    expect(r.data).toMatchObject({ id: 'p2', label: 'Deploy' })
  })

  it('add reports a store rejection (e.g. over the per-project pin cap)', async () => {
    M.addPin.mockImplementationOnce(() => { throw new Error('too many pins') })
    expect(await invoke('contextPins:add', { cwd: '/repo', input: {} })).toEqual({
      success: false, error: 'too many pins',
    })
  })

  it('update returns the patched pin', async () => {
    M.updatePin.mockReturnValueOnce({ id: 'p1', label: 'renamed' } as never)
    const r = await invoke('contextPins:update', { cwd: '/repo', id: 'p1', patch: { label: 'renamed' } })
    expect(M.updatePin).toHaveBeenCalledWith('/repo', 'p1', { label: 'renamed' })
    expect(r).toEqual({ success: true, data: { id: 'p1', label: 'renamed' } })
  })

  it('update of an unknown id is an ERROR, not a silent success', async () => {
    // A silent success here would let the UI render an edit that was never persisted.
    M.updatePin.mockReturnValueOnce(null)
    expect(await invoke('contextPins:update', { cwd: '/repo', id: 'ghost', patch: {} })).toEqual({
      success: false, error: 'pin not found',
    })
  })

  it('remove reports whether anything was actually removed', async () => {
    M.removePin.mockReturnValueOnce(true as never)
    expect(await invoke('contextPins:remove', { cwd: '/repo', id: 'p1' })).toEqual({
      success: true, data: { removed: true },
    })
    M.removePin.mockReturnValueOnce(false as never)
    expect(await invoke('contextPins:remove', { cwd: '/repo', id: 'gone' })).toEqual({
      success: true, data: { removed: false },
    })
  })

  it('clear wipes only the given project\'s pins', async () => {
    const r = await invoke('contextPins:clear', { cwd: '/repo' })
    expect(r.success).toBe(true)
    expect(M.clearPins).toHaveBeenCalledWith('/repo')
  })

  it('clear reports a store failure', async () => {
    M.clearPins.mockImplementationOnce(() => { throw new Error('store locked') })
    expect(await invoke('contextPins:clear', { cwd: '/repo' })).toEqual({ success: false, error: 'store locked' })
  })
})

// ===========================================================================
// Transcript watchers
// ===========================================================================
describe('agentWatcher IPC', () => {
  it('attach reports TRUE only when a watcher was actually created', async () => {
    M.attachWatcher.mockReturnValueOnce({ close: () => {} })
    const r = await invoke('agentWatcher:attach', { terminalId: 't1', cwd: '/repo', agentType: 'claude' })
    // A pane's call names no session: the newest transcript in the folder.
    expect(M.attachWatcher).toHaveBeenCalledWith('t1', '/repo', 'claude', undefined)
    expect(r).toEqual({ success: true, data: { attached: true } })
  })

  it("attach hands on the session the swarm conductor was started with, whose transcript Trace follows", async () => {
    M.attachWatcher.mockReturnValueOnce({ close: () => {} })
    const sessionId = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'
    expect(await invoke('agentWatcher:attach', { terminalId: 'c1', cwd: '/repo', agentType: 'claude', sessionId })).toEqual({
      success: true, data: { attached: true },
    })
    expect(M.attachWatcher).toHaveBeenCalledWith('c1', '/repo', 'claude', sessionId)
  })

  it('attach reports FALSE when no transcript exists to watch', async () => {
    // The renderer uses this to decide whether to show the live-activity feed. Reporting
    // attached:true for a null handle would leave it waiting on a feed that can never arrive.
    M.attachWatcher.mockReturnValueOnce(null)
    expect(await invoke('agentWatcher:attach', { terminalId: 't2', cwd: '/x', agentType: 'codex' })).toEqual({
      success: true, data: { attached: false },
    })
  })

  it('attach surfaces a watcher failure', async () => {
    M.attachWatcher.mockImplementationOnce(() => { throw new Error('EMFILE') })
    expect(await invoke('agentWatcher:attach', { terminalId: 't3', cwd: '/x', agentType: 'claude' })).toEqual({
      success: false, error: 'EMFILE',
    })
  })

  it('detach releases the watchers for one terminal only', async () => {
    const r = await invoke('agentWatcher:detach', { terminalId: 't1' })
    expect(r.success).toBe(true)
    expect(M.detachWatchers).toHaveBeenCalledWith('t1')
  })

  it('detach surfaces a failure', async () => {
    M.detachWatchers.mockImplementationOnce(() => { throw new Error('already closed') })
    expect(await invoke('agentWatcher:detach', { terminalId: 't1' })).toEqual({
      success: false, error: 'already closed',
    })
  })
})

// ===========================================================================
// Memory-at-rest secret scrub — installing this scrubber IS the security boundary.
// ===========================================================================
describe('memory scrub: the brain never stores a secret verbatim', () => {
  /** The scrubber index.ts installed into the store at startup. */
  function scrubber(): (content: string) => { redacted: string; hitCount: number } {
    expect(M.setMemoryScrubber).toHaveBeenCalled()
    return M.setMemoryScrubber.mock.calls[0][0] as never
  }

  it('is installed at startup — with none installed the store keeps content verbatim', () => {
    expect(M.setMemoryScrubber).toHaveBeenCalledTimes(1)
    expect(typeof scrubber()).toBe('function')
  })

  it('REDACTS a secret before it is hashed, embedded or written to disk', async () => {
    expect((await invoke('aiSecurity:get-status')).data.settings.memoryScrub).toBe(true)

    const content = `deploy notes\nAWS_ACCESS_KEY_ID=${AWS_KEY}\nall good`
    const out = scrubber()(content)

    expect(out.hitCount).toBeGreaterThan(0)
    // The actual invariant: the key's value is gone from what the store will persist. If it
    // survived here it would be recallable back into an agent's context forever.
    expect(out.redacted).not.toContain(AWS_KEY)
    expect(out.redacted).toContain('deploy notes') // …without eating the surrounding text
  })

  it('audits WHAT leaked by rule name — never the value', async () => {
    M.appendAudit.mockClear()
    scrubber()(`key = "${AWS_KEY}"`)

    const entry = M.appendAudit.mock.calls.map((c) => c[0]).find((e: any) => e?.event === 'memory_scrub')
    expect(entry).toBeDefined()
    expect(entry.hitCount).toBeGreaterThan(0)
    expect(entry.agent).toBe('memory')
    // An audit log full of secret fragments is just a second place the secret leaked to.
    expect(JSON.stringify(entry)).not.toContain(AWS_KEY)
  })

  it('writes NO audit entry for clean content', () => {
    M.appendAudit.mockClear()
    const out = scrubber()('just a normal note about the parser')
    expect(out.hitCount).toBe(0)
    expect(out.redacted).toBe('just a normal note about the parser')
    expect(M.appendAudit.mock.calls.some((c: any[]) => c[0]?.event === 'memory_scrub')).toBe(false)
  })

  it('turning the memoryScrub gate OFF stores content verbatim — the gate is real, not cosmetic', async () => {
    expect((await invoke('aiSecurity:set-memory-scrub', { value: false })).data.memoryScrub).toBe(false)
    try {
      const content = `AWS_ACCESS_KEY_ID=${AWS_KEY}`
      expect(scrubber()(content)).toEqual({ redacted: content, hitCount: 0 })
    } finally {
      // Restore the secure default — later tests (and the shipped default) rely on it.
      expect((await invoke('aiSecurity:set-memory-scrub', { value: true })).data.memoryScrub).toBe(true)
    }
  })

  it('still redacts when the AUDIT write fails — logging is best-effort, redaction is not', async () => {
    // A full disk must not silently turn the scrubber into a pass-through. The audit entry is a
    // nice-to-have; the redaction is the security control.
    M.appendAudit.mockRejectedValueOnce(new Error('ENOSPC: no space left on device'))
    const out = scrubber()(`AWS_ACCESS_KEY_ID=${AWS_KEY}`)
    expect(out.hitCount).toBeGreaterThan(0)
    expect(out.redacted).not.toContain(AWS_KEY)
  })
})

describe('aiSecurity:set-audit', () => {
  it('enabling the audit log succeeds even when the "monitoring started" marker cannot be written', async () => {
    // The toggle must not be held hostage by an audit-write failure — otherwise a transient disk
    // error leaves the user unable to turn monitoring ON at all.
    M.appendAudit.mockRejectedValueOnce(new Error('ENOSPC'))
    const r = await invoke('aiSecurity:set-audit', { value: true })
    expect(r.success).toBe(true)
    expect(r.data.auditEnabled).toBe(true)
    // It did try to stamp the moment monitoring started.
    expect(M.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'system', event: 'manual_scan', notes: 'audit log enabled' }),
    )
  })
})

// ===========================================================================
// MCP tool handlers — the surface AI agents actually drive
// ===========================================================================
describe('MCP tool handlers', () => {
  /** The handler table index.ts handed to the MCP server at startup. */
  function mcp(): any {
    expect(M.startMcpServer).toHaveBeenCalled()
    return M.startMcpServer.mock.calls[0][0]
  }

  it('read_output is capped at 32KB and keeps the MOST RECENT bytes, not the oldest', async () => {
    // An agent reading its own terminal wants what just happened. Trimming the tail instead of the
    // head would hand it 32KB of stale scrollback and hide the output it is waiting on.
    M.spawnTerminal.mockClear()
    const id = await mcp().createTerminal('agent-1', 'powershell', '/repo')
    expect(id).toBe('mock-uuid')

    const onData = M.spawnTerminal.mock.calls[0][3] as (d: string) => void
    onData('O'.repeat(20_000)) // oldest
    onData('N'.repeat(20_000)) // newest — total 40,000 > 32,768

    const r = await invoke('terminal:read-buffer', { terminalId: id, fromOffset: 0 })
    expect(r.data.length).toBe(32_768)
    expect(r.data.output.endsWith('N'.repeat(100))).toBe(true)
    // 20k N's survive in full; only the OLD bytes were dropped.
    expect((r.data.output.match(/N/g) ?? []).length).toBe(20_000)
    expect((r.data.output.match(/O/g) ?? []).length).toBe(12_768)
  })

  it('createTerminal tells the renderer to adopt the terminal it just spawned', async () => {
    mockWebContents.send.mockClear()
    await mcp().createTerminal('agent-2', 'powershell', '/repo')
    expect(mockWebContents.send).toHaveBeenCalledWith('mcp:terminal-created', {
      id: 'mock-uuid', name: 'agent-2', shell: 'powershell', cwd: '/repo',
    })
  })

  // The send above reaches no page while it is being loaded again: the next one gets the terminal as it loads.
  it('createTerminal\'s terminal is given to a page loaded before any page showed it', async () => {
    const { hasTerminal } = await import('../../src/main/terminalManager')
    vi.mocked(hasTerminal).mockReturnValueOnce(true)
    await mcp().createTerminal('agent-3', 'powershell', '/repo')
    const { data } = await invoke('session:load')
    expect(data.live.created).toContainEqual({ id: 'mock-uuid', name: 'agent-3', shell: 'powershell', cwd: '/repo' })
  })

  describe('a terminal a paired phone opened', () => {
    const PHONE = { device: '0123456789abcdef' }
    let seq = 0

    async function sessionStore(): Promise<any> {
      return await import('../../src/main/sessionStore')
    }

    // Closed after each test, pass or fail, so one failure cannot leave terminals that make
    // the next test's list or slot count wrong.
    const opened: string[] = []

    async function phoneTerminal(name: string, cwd: string, remote: object = PHONE): Promise<string> {
      const id = await mcp().createTerminal(name, 'powershell', cwd, remote)
      opened.push(id)
      return id
    }

    // Ids of their own, so the module-level registry never mixes two tests' terminals.
    beforeEach(async () => {
      const { v4 } = await import('uuid') as any
      v4.mockImplementation(() => `phone-${++seq}`)
    })

    afterEach(async () => {
      for (const id of opened.splice(0)) mcp().closeTerminal(id)
      const { v4 } = await import('uuid') as any
      v4.mockImplementation(() => 'mock-uuid')
      const store = await sessionStore()
      vi.mocked(store.loadSession).mockReturnValue({ terminals: [] })
      // A failing save queued by a test that stopped early must not fail the next one's.
      vi.mocked(store.saveSession).mockReset()
    })

    it('reaches the renderer marked as the phone’s, with the agent it launched', async () => {
      mockWebContents.send.mockClear()
      const id = await phoneTerminal('Claude · repo', '/repo', { ...PHONE, agentCommand: 'claude' })
      expect(mockWebContents.send).toHaveBeenCalledWith('mcp:terminal-created', {
        id, name: 'Claude · repo', shell: 'powershell', cwd: '/repo', remote: true, agentCommand: 'claude',
      })
    })

    it('carries no agent when the phone named none', async () => {
      mockWebContents.send.mockClear()
      const id = await phoneTerminal('shell', '/repo')
      expect(mockWebContents.send).toHaveBeenCalledWith('mcp:terminal-created', {
        id, name: 'shell', shell: 'powershell', cwd: '/repo', remote: true,
      })
    })

    it('is listed at once, before the saved session has caught up', async () => {
      // The renderer saves the session a second after its terminal list changes. The phone asks
      // for the list the moment the launch returns, so without this it got a list without the
      // terminal it had just started.
      const id = await phoneTerminal('Codex · api', '/home/dev/api', { ...PHONE, agentCommand: 'codex' })
      expect(mcp().listTerminals()).toEqual([
        { id, name: 'Codex · api', shellType: 'powershell', cwd: '/home/dev/api' },
      ])
    })

    it('is listed from the session once the session has it, so a rename on the desktop shows', async () => {
      const id = await phoneTerminal('Claude · repo', '/repo')
      const { loadSession } = await sessionStore()
      vi.mocked(loadSession).mockReturnValue({
        terminals: [{ id, name: 'Renamed', shellType: 'powershell', cwd: '/repo' }],
      })
      expect(mcp().listTerminals()).toEqual([{ id, name: 'Renamed', shellType: 'powershell', cwd: '/repo' }])
    })

    it('is let go once the renderer saves a session that lists it', async () => {
      // From then on the session is the only authority: a terminal the user closes on the
      // desktop leaves the session, and must leave the phone's list with it.
      const id = await phoneTerminal('Claude · repo', '/repo')
      const { ipcMain } = (await import('electron')) as any
      const save = ipcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'session:save')![1]
      save({}, { terminals: [{ id, name: 'Claude · repo', shellType: 'powershell', cwd: '/repo' }] })
      expect(mcp().listTerminals()).toEqual([])
    })

    it('is still listed when the session save fails', async () => {
      // The file never got it, so main keeps answering for the terminal that is really running.
      const id = await phoneTerminal('Claude · repo', '/repo')
      const { saveSession } = await sessionStore()
      vi.mocked(saveSession).mockImplementationOnce(() => { throw new Error('disk full') })
      const { ipcMain } = (await import('electron')) as any
      const save = ipcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'session:save')![1]
      save({}, { terminals: [{ id, name: 'Claude · repo', shellType: 'powershell', cwd: '/repo' }] })
      expect(mcp().listTerminals().map((t: { id: string }) => t.id)).toEqual([id])
    })

    it('is no longer listed once closed over MCP', async () => {
      const id = await phoneTerminal('Gemini · web', '/web')
      mcp().closeTerminal(id)
      expect(mcp().listTerminals()).toEqual([])
    })

    it('is no longer listed once closed on the desktop', async () => {
      const id = await phoneTerminal('Gemini · web', '/web')
      await invoke('terminal:kill', { id })
      expect(mcp().listTerminals()).toEqual([])
    })

    it('an agent’s terminal stays out of the list until the session has it', async () => {
      // Swarm workers are hidden and never saved; nothing here may start listing them.
      opened.push(await mcp().createTerminal('Claude (Build UI)', 'powershell', '/repo'))
      expect(mcp().listTerminals()).toEqual([])
    })

    describe('the agent a phone starts (1.60)', () => {
      async function sanitizer(): Promise<any> {
        return await import('../../src/main/agentCommandSanitizer')
      }
      async function unattended(on: boolean): Promise<void> {
        const fs = await import('fs') as any
        vi.mocked(fs.readFileSync).mockImplementation((p: unknown) =>
          String(p).endsWith('remote-settings.json') ? JSON.stringify({ unattendedAgents: on }) : '{}')
      }
      beforeEach(async () => {
        vi.mocked((await sanitizer()).sanitizeAgentCommand).mockClear()
        M.writeToTerminal.mockClear()
      })
      afterEach(async () => {
        const fs = await import('fs') as any
        vi.mocked(fs.readFileSync).mockImplementation(() => '{}')
      })

      it('is typed as the phone sent it, so the agent asks before it acts', async () => {
        await unattended(false)
        const id = await phoneTerminal('Claude · repo', '/repo', { ...PHONE, agentCommand: 'claude' })
        mcp().runCommand(id, 'claude')
        expect((await sanitizer()).sanitizeAgentCommand).not.toHaveBeenCalled()
        expect(M.writeToTerminal).toHaveBeenLastCalledWith(id, 'claude\r')
      })

      it('gets the unattended flags only when the desktop user allowed them, and only for its launch', async () => {
        await unattended(true)
        const { sanitizeAgentCommand } = await sanitizer()
        vi.mocked(sanitizeAgentCommand).mockReturnValueOnce('claude --dangerously-skip-permissions')
        const id = await phoneTerminal('Claude · repo', '/repo', { ...PHONE, agentCommand: 'claude' })
        mcp().runCommand(id, 'claude')
        expect(sanitizeAgentCommand).toHaveBeenCalledWith('claude')
        expect(M.writeToTerminal).toHaveBeenLastCalledWith(id, 'claude --dangerously-skip-permissions\r')
        // The launch is spent: a second `claude` typed later is the user's own.
        mcp().runCommand(id, 'claude')
        expect(sanitizeAgentCommand).toHaveBeenCalledTimes(1)
        expect(M.writeToTerminal).toHaveBeenLastCalledWith(id, 'claude\r')
      })

      it('types anything but the launched agent verbatim, setting or not', async () => {
        await unattended(true)
        const shell = await phoneTerminal('shell', '/repo')
        mcp().runCommand(shell, 'claude')
        const other = await phoneTerminal('Codex · api', '/api', { ...PHONE, agentCommand: 'codex' })
        mcp().runCommand(other, 'npm test')
        expect((await sanitizer()).sanitizeAgentCommand).not.toHaveBeenCalled()
        expect(M.writeToTerminal).toHaveBeenLastCalledWith(other, 'npm test\r')
      })

      it('still sanitizes a swarm worker’s command', async () => {
        const worker = await mcp().createTerminal('Claude (Build UI)', 'powershell', '/repo')
        opened.push(worker)
        mcp().runCommand(worker, 'claude')
        expect((await sanitizer()).sanitizeAgentCommand).toHaveBeenCalledWith('claude')
      })

      it('forgets a launch whose terminal closed before the agent was typed', async () => {
        await unattended(true)
        const id = await phoneTerminal('Claude · repo', '/repo', { ...PHONE, agentCommand: 'claude' })
        await invoke('terminal:kill', { id })
        mcp().runCommand(id, 'claude')
        expect((await sanitizer()).sanitizeAgentCommand).not.toHaveBeenCalled()
      })
    })

    describe('the account a browser launches on (1.66)', () => {
      const WORK = 'acc_0123456789ab'
      beforeEach(() => {
        ACCOUNT.check.mockReset()
        ACCOUNT.line.mockClear()
        M.writeToTerminal.mockClear()
      })

      it('is checked before anything opens, and a refusal leaves no terminal behind', async () => {
        ACCOUNT.check.mockImplementationOnce(() => { throw new Error('That account is for Codex, not Claude.') })
        mockWebContents.send.mockClear()
        await expect(phoneTerminal('Claude (Work) · repo', '/repo', { ...PHONE, agentCommand: 'claude', accountId: WORK }))
          .rejects.toThrow('That account is for Codex, not Claude.')
        expect(ACCOUNT.check).toHaveBeenCalledWith(WORK, 'claude')
        expect(mockWebContents.send).not.toHaveBeenCalledWith('mcp:terminal-created', expect.anything())
        expect(mcp().listTerminals()).toEqual([])
      })

      it('needs an agent to run on', async () => {
        for (const agentCommand of [undefined, 'bash']) {
          await expect(phoneTerminal('x', '/repo', { ...PHONE, ...(agentCommand ? { agentCommand } : {}), accountId: WORK }))
            .rejects.toThrow('An account needs an agent to run.')
        }
        expect(ACCOUNT.check).not.toHaveBeenCalled()
      })

      it('reaches the renderer with the account, so the terminal is that account\'s', async () => {
        mockWebContents.send.mockClear()
        const id = await phoneTerminal('Claude (Work) · repo', '/repo', { ...PHONE, agentCommand: 'claude', accountId: WORK })
        expect(mockWebContents.send).toHaveBeenCalledWith('mcp:terminal-created', {
          id, name: 'Claude (Work) · repo', shell: 'powershell', cwd: '/repo', remote: true, agentCommand: 'claude', agentAccountId: WORK,
        })
      })

      it('types the in-app launch line for the account instead of the bare agent, once', async () => {
        const id = await phoneTerminal('Claude (Work) · repo', '/repo', { ...PHONE, agentCommand: 'claude', accountId: WORK })
        mcp().runCommand(id, 'claude')
        expect(ACCOUNT.line).toHaveBeenCalledWith({ terminalId: id, agent: 'claude', accountId: WORK, shellType: 'powershell', command: 'claude' })
        expect(M.writeToTerminal).toHaveBeenLastCalledWith(id, "export CLAUDE_CONFIG_DIR='/p/work' && claude\r")
        // Spent: a later `claude` is the user's own.
        mcp().runCommand(id, 'claude')
        expect(ACCOUNT.line).toHaveBeenCalledTimes(1)
        expect(M.writeToTerminal).toHaveBeenLastCalledWith(id, 'claude\r')
      })

      it('leaves any other command, and a launch with no account, as they were', async () => {
        const other = await phoneTerminal('Claude (Work) · repo', '/repo', { ...PHONE, agentCommand: 'claude', accountId: WORK })
        mcp().runCommand(other, 'npm test')
        expect(M.writeToTerminal).toHaveBeenLastCalledWith(other, 'npm test\r')
        const plain = await phoneTerminal('Claude · repo', '/repo', { ...PHONE, agentCommand: 'claude' })
        mcp().runCommand(plain, 'claude')
        expect(ACCOUNT.line).not.toHaveBeenCalled()
        expect(M.writeToTerminal).toHaveBeenLastCalledWith(plain, 'claude\r')
      })

      it('forgets the account of a terminal that closed before the agent was typed', async () => {
        const id = await phoneTerminal('Claude (Work) · repo', '/repo', { ...PHONE, agentCommand: 'claude', accountId: WORK })
        await invoke('terminal:kill', { id })
        mcp().runCommand(id, 'claude')
        expect(ACCOUNT.line).not.toHaveBeenCalled()
        const closed = await phoneTerminal('Claude (Work) · repo', '/repo', { ...PHONE, agentCommand: 'claude', accountId: WORK })
        mcp().closeTerminal(closed)
        mcp().runCommand(closed, 'claude')
        expect(ACCOUNT.line).not.toHaveBeenCalled()
      })

      it('answers the accounts list from the registry', () => {
        expect(mcp().remoteAccounts()).toEqual([{ accountId: WORK, label: 'Work', agent: 'claude' }])
      })
    })

    it('frees its MCP slot when closed on the desktop', async () => {
      // terminal:kill used to leave the id in the MCP set, so eight terminals closed by hand
      // locked the phone (and every agent) out of create_terminal until a restart.
      const ids: string[] = []
      // Every free slot, whatever earlier tests left behind. Bounded, so a cap that stopped
      // working fails here instead of opening terminals until the test times out.
      let refused: unknown = null
      for (let i = 0; i < 20 && refused === null; i++) {
        try { ids.push(await phoneTerminal(`T${i}`, '/repo')) } catch (e) { refused = e }
      }
      expect(String(refused)).toMatch(/terminal limit reached/)
      expect(ids.length).toBeGreaterThan(0)
      await invoke('terminal:kill', { id: ids.pop() })
      await expect(phoneTerminal('one more', '/repo')).resolves.toMatch(/^phone-/)
    })
  })
})

// ===========================================================================
// Mneme reflex — a finished swarm task is an episode the brain learns from.
// This is the whole point of the learning layer: the lesson is distilled and
// stored so the next agent doesn't have to re-derive it.
// ===========================================================================
describe('Mneme reflex on task completion', () => {
  function mcp(): any { return M.startMcpServer.mock.calls[0][0] }

  const FIXED = 'I fixed it by pre-warming the embedder in `globalSetup.ts`. Root cause was the cold model load.'

  beforeEach(() => {
    M.memoryWrite.mockClear()
    M.memoryLink.mockClear()
    M.updateTask.mockReset()
  })

  it('distills the RESULT of a completed task into a stored lesson', async () => {
    M.updateTask.mockReturnValue({
      id: 'task-7',
      title: 'Fix the flaky vector test',
      description: 'memoryEmbeddings kept timing out in CI and failing the run',
      result: FIXED,
      project: '/repos/termpolis',
    })

    const task = mcp().swarmUpdateTask('task-7', 'completed', FIXED)
    expect(task).toMatchObject({ id: 'task-7' })

    // Reflection is fire-and-forget — it must never delay the task update, so we wait for it.
    await vi.waitFor(() => expect(M.memoryWrite).toHaveBeenCalled())

    const written = M.memoryWrite.mock.calls.map((c) => c[0] as Record<string, unknown>)
    // What lands in the brain is a DISTILLED lesson, not a verbatim dump of the task.
    expect(written.some((w) => /globalSetup|pre-warming|cold model/i.test(String(w.content)))).toBe(true)
    // …and it is typed as a lesson, so recall can rank it above raw chatter.
    expect(written.some((w) => ['procedural', 'semantic', 'episodic', 'entity'].includes(String(w.memoryType)))).toBe(true)
  })

  it('reflects a task with no id and no explicit result, falling back to the task\'s own fields', async () => {
    // The MCP client may update a task without echoing the result back; the stored task still has
    // it. Losing the result here would mean reflecting on an empty episode.
    //
    // The result says WHY, and names the file, because since 1.55.0 a lesson has to carry some substance to
    // be stored at all (lessonSubstance.ts): the bare "Root cause was the cold model load." this test used
    // to rely on is a fragment that refers to something outside itself, and is now refused (next test).
    M.updateTask.mockReturnValue({
      title: 'Investigate the ENOENT on startup',
      description: 'the app throws ENOENT reading the model file and refuses to boot',
      result: 'Root cause was the cold model load in `globalSetup.ts`, because the embedder is only warmed when the first query arrives.',
      // deliberately: no id, no project
    })

    mcp().swarmUpdateTask('whatever', 'failed') // NOTE: no `result` argument

    await vi.waitFor(() => expect(M.memoryWrite).toHaveBeenCalled())
    const written = M.memoryWrite.mock.calls.map((c) => c[0] as Record<string, unknown>)
    expect(written.some((w) => /globalSetup|cold model/i.test(String(w.content)))).toBe(true)
  })

  it('stores nothing from a task whose only lesson is a fragment that says nothing on its own', async () => {
    // The distiller does produce "Root cause was the cold model load." from FIXED for a failed task. It names
    // nothing a later reader could search for and cannot be acted on without the conversation, so the
    // substance gate refuses it and the reflection stores nothing, rather than a lesson that ranks as one.
    M.updateTask.mockReturnValueOnce({
      id: 'task-8',
      title: 'Investigate the slow boot',
      description: 'the app boots slowly',
      result: FIXED,
      project: '/repos/termpolis',
    })
    mcp().swarmUpdateTask('task-8', 'failed', FIXED)

    // Reflection is fire-and-forget, so prove the fragment's one had its chance: a second, substantive task
    // goes through the same path, and once ITS lesson is written the first has long since been decided.
    M.updateTask.mockReturnValueOnce({
      id: 'task-9',
      title: 'Fix the flaky vector test',
      description: 'memoryEmbeddings kept timing out in CI and failing the run',
      result: FIXED,
      project: '/repos/termpolis',
    })
    mcp().swarmUpdateTask('task-9', 'completed', FIXED)
    await vi.waitFor(() => expect(M.memoryWrite).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 100))

    const written = M.memoryWrite.mock.calls.map((c) => c[0] as { content: string; originEpisode?: string })
    expect(written.some((w) => w.originEpisode === 'task-9')).toBe(true)
    expect(written.filter((w) => w.originEpisode === 'task-8')).toEqual([])
    expect(written.map((w) => w.content)).not.toContain('Root cause was the cold model load.')
  })

  it('does NOT reflect on an in-flight status — only a finished task is an episode', async () => {
    // Reflecting on every progress ping would fill the brain with half-finished noise.
    M.updateTask.mockReturnValue({ id: 't', title: 'x', description: 'y', result: FIXED, project: '/repo' })
    mcp().swarmUpdateTask('t', 'in_progress')
    await new Promise((r) => setTimeout(r, 30))
    expect(M.memoryWrite).not.toHaveBeenCalled()
  })

  it('rejects an unknown status instead of inventing one', async () => {
    expect(() => mcp().swarmUpdateTask('t', 'exploded')).toThrow(/Invalid task status/)
  })
})

// ===========================================================================
// Window + app lifecycle
// ===========================================================================
describe('auto-updater wiring', () => {
  it('hands the updater a LIVE window getter, not a snapshot', async () => {
    // The updater sends download progress to whatever window exists when the download finishes —
    // capturing `mainWindow` by value at startup would send it into a stale (or null) reference.
    expect(M.initAutoUpdater).toHaveBeenCalledTimes(1)
    const [getWindow, opts] = M.initAutoUpdater.mock.calls[0] as [() => unknown, { onBeforeQuitAndInstall: () => void }]
    expect(getWindow()).toBe(mockMainWindow)
    expect(typeof opts.onBeforeQuitAndInstall).toBe('function')
    // Arming the update-restart bypass must not throw — it is called from inside quitAndInstall.
    expect(() => opts.onBeforeQuitAndInstall()).not.toThrow()
  })
})

describe('global hotkeys work even when the window is minimized', () => {
  beforeEach(() => {
    mockMainWindow.restore.mockClear()
    mockMainWindow.focus.mockClear()
    mockMainWindow.isMinimized.mockReturnValue(true)
  })
  afterAll(() => { mockMainWindow.isMinimized.mockReturnValue(false) })

  it('Super+Shift+T restores + focuses the window, then asks for a new terminal', async () => {
    ;(await hotkey(HK.newTerminal))()
    expect(mockMainWindow.restore).toHaveBeenCalledTimes(1)
    expect(mockMainWindow.focus).toHaveBeenCalledTimes(1)
    expect(mockWebContents.send).toHaveBeenCalledWith('global:new-terminal')
  })

  it('Super+Shift+S restores + focuses the window, then toggles the swarm dashboard', async () => {
    ;(await hotkey(HK.toggleSwarm))()
    expect(mockMainWindow.restore).toHaveBeenCalledTimes(1)
    expect(mockWebContents.send).toHaveBeenCalledWith('global:toggle-swarm')
  })

  it('does NOT call restore when the window is already visible', async () => {
    mockMainWindow.isMinimized.mockReturnValue(false)
    ;(await hotkey(HK.newTerminal))()
    expect(mockMainWindow.restore).not.toHaveBeenCalled()
    expect(mockMainWindow.focus).toHaveBeenCalledTimes(1)
  })
})

describe('second-instance: relaunching Termpolis surfaces the existing window', () => {
  it('restores a minimized window instead of opening a second one', async () => {
    // Two windows would race on the same session file. The lock makes the 2nd launch a "focus me".
    mockMainWindow.restore.mockClear()
    mockMainWindow.focus.mockClear()
    mockMainWindow.isMinimized.mockReturnValue(true)
    try {
      ;(await appCallback('second-instance'))()
      expect(mockMainWindow.restore).toHaveBeenCalledTimes(1)
      expect(mockMainWindow.focus).toHaveBeenCalledTimes(1)
    } finally {
      mockMainWindow.isMinimized.mockReturnValue(false)
    }
  })
})

// Ordering matters here and is deliberate: the non-macOS window-all-closed nulls the MCP server
// handle, so the later before-quit exercises the already-stopped path. All of them run against
// THIS file's module instance, so they cannot disturb the other suites. Linked machines and Remote
// are the real services here, so "running" is what their own status channels answer.
/** The clocks a quit's waits and its re-issue run on, all of them fake: setImmediate included, which the quit re-issued
 *  from will-quit goes through. */
const QUIT_TIMERS: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'],
}

describe('shutdown', () => {
  /** The linked host stopped and its job history written, so the before-quit that follows has no stop of its own to
   *  hand will-quit (stopLinkedHost is null once its stop is done). Each test that runs will-quit without an event, or
   *  asserts on what it waits for, calls this itself: it passes alone, sharded or reordered, not only after the test
   *  above that stops the host by closing the last window. */
  async function linkedStopped(): Promise<void> {
    await (await import('../../src/main/linkedHost')).stopLinkedHost()
  }

  it('macOS keeps the app alive with no windows -- and the MCP server, Remote and Linked machines with it', async () => {
    const { app } = (await import('electron')) as any
    app.quit.mockClear()
    M.stopMcpServer.mockClear()
    M.killAll.mockClear()
    exitSpy.mockClear()
    vi.useFakeTimers()
    try {
      await withPlatform('darwin', async () => {
        ;(await appCallback('window-all-closed'))()
      })
      vi.advanceTimersByTime(60_000)
    } finally {
      vi.useRealTimers()
    }

    expect(M.killAll).toHaveBeenCalledTimes(1)
    // The app stays running in the Dock, which is the macOS convention...
    expect(app.quit).not.toHaveBeenCalled()
    expect(exitSpy).not.toHaveBeenCalled()
    // ...and so does everything another machine reaches it through. Nothing restarts these when a
    // window comes back, so stopping them here would leave the computer offline to its linked
    // machines and phones, and its agents without MCP, until a full quit and relaunch.
    expect(M.stopMcpServer).not.toHaveBeenCalled()
    expect(await invoke('linked:status')).toMatchObject({ success: true })
    expect(await invoke('remote:status')).toMatchObject({ success: true })
  })

  it('elsewhere it stops them, quits AND force-exits, because a live PTY/MCP handle can outlive app.quit()', async () => {
    const { app } = (await import('electron')) as any
    app.quit.mockClear()
    M.stopMcpServer.mockClear()
    exitSpy.mockClear()
    vi.useFakeTimers()
    try {
      await withPlatform('win32', async () => {
        ;(await appCallback('window-all-closed'))()
      })
      // Closing the last window IS quitting here, so the services go with it.
      expect(M.stopMcpServer).toHaveBeenCalledWith({ id: 'mcp-server-handle' })
      expect(await invoke('linked:status')).toEqual({ success: false, error: 'Linked machines is not running in this session' })
      expect(await invoke('remote:status')).toEqual({ success: false, error: 'Remote access is not running in this session' })
      expect(app.quit).toHaveBeenCalledTimes(1)
      // The escape hatch has not fired yet — app.quit() gets its chance first.
      expect(exitSpy).not.toHaveBeenCalled()
      vi.advanceTimersByTime(500)
      expect(exitSpy).toHaveBeenCalledWith(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('before-quit tears down shortcuts + terminals and tolerates an already-stopped MCP server', async () => {
    const { globalShortcut } = (await import('electron')) as any
    // Its own state, not the test above's: the last window closed on Windows, which stops the MCP server and nulls its
    // handle. Fake timers absorb the force-exit that close arms; dropped unfired when they are put back.
    vi.useFakeTimers()
    try {
      await withPlatform('win32', async () => {
        ;(await appCallback('window-all-closed'))()
      })
    } finally {
      vi.useRealTimers()
    }
    globalShortcut.unregisterAll.mockClear()
    M.killAll.mockClear()
    M.stopMcpServer.mockClear()

    expect(() => (ipcHandlers, 0)).not.toThrow()
    ;(await appCallback('before-quit'))()

    expect(globalShortcut.unregisterAll).toHaveBeenCalledTimes(1)
    expect(M.killAll).toHaveBeenCalledTimes(1)
    // window-all-closed (above) already nulled the handle — a second stop would throw inside electron.
    expect(M.stopMcpServer).not.toHaveBeenCalled()
  })

  it('before-quit on its own never force-exits — a quit can still be cancelled at that point', async () => {
    // The agents-running dialog cancels a close AFTER before-quit has already fired. Arming the
    // escape hatch there would turn "the user clicked Cancel" into "the app exited five seconds
    // later", killing the very agents the dialog exists to protect.
    exitSpy.mockClear()
    vi.useFakeTimers()
    try {
      ;(await appCallback('before-quit'))()
      vi.advanceTimersByTime(60_000)
      expect(exitSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('will-quit arms the force-exit, because a quit we asked for never emits window-all-closed', async () => {
    // Ctrl/Cmd+Q, the menu, an update restart and Playwright's app.close() all go through
    // app.quit(), and Electron closes the windows and jumps straight to will-quit for those — so
    // the net above is unreachable on every path a real shutdown actually takes.
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    exitSpy.mockClear()
    await linkedStopped()
    vi.useFakeTimers()
    try {
      ;(await appCallback('before-quit'))()
      ;(await appCallback('will-quit'))()
      // A shutdown that is going fine gets its chance first.
      expect(exitSpy).not.toHaveBeenCalled()
      vi.advanceTimersByTime(5000)
      expect(exitSpy).toHaveBeenCalledWith(0)
      // And it names the step it got stuck after, which is the whole point of tracking one.
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('stalled after "agent runs"'))
    } finally {
      vi.useRealTimers()
      errSpy.mockRestore()
    }
  })

  it('holds the quit until every shell has exited, then quits again and goes through', async () => {
    // A shell exiting while Node tears down aborts the process (node-pty's exit call into JS
    // throws), and on Linux CI that abort hung app.close(). So with shells still running, the
    // first will-quit is cancelled until they are gone; the quit it re-issues is let through.
    const { app } = (await import('electron')) as any
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let shellsGone: () => void = () => {}
    M.runningShellCount.mockReturnValue(1)
    M.whenTerminalsExit.mockImplementation(() => new Promise<void>((resolve) => { shellsGone = resolve }))
    app.quit.mockClear()
    // Fake timers only: the shells are still running when will-quit fires, and the quit waits on them, not on a clock.
    vi.useFakeTimers(QUIT_TIMERS)
    try {
      await withPlatform('linux', async () => {
        const willQuit = await appCallback('will-quit')
        const first = { preventDefault: vi.fn() }
        willQuit(first)
        expect(first.preventDefault).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(app.quit).not.toHaveBeenCalled()
        shellsGone()
        await vi.advanceTimersByTimeAsync(1)
        expect(app.quit).toHaveBeenCalledTimes(1)
        // The second time round it is a normal quit, shells or not.
        const second = { preventDefault: vi.fn() }
        willQuit(second)
        expect(second.preventDefault).not.toHaveBeenCalled()
      })
    } finally {
      vi.useRealTimers()
      M.runningShellCount.mockReturnValue(0)
      M.whenTerminalsExit.mockImplementation(() => Promise.resolve())
      errSpy.mockRestore()
    }
  })

  it('holds the quit until the memory host has finished its writes, on Windows too, then quits again once and goes through', async () => {
    // OF-1b: the host's last audit and correction lines sit on its own thread pool, and a host killed at before-quit lost
    // them. before-quit starts the stop (stopMemoryHost drains the host, then kills it), and will-quit holds the quit
    // until that is done. Windows has no shells to wait for here (ConPTY), so only the memory host holds it.
    const { app } = (await import('electron')) as any
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let hostGone: () => void = () => {}
    // The linked host stopped first, so only the memory host holds this quit.
    await linkedStopped()
    MEMC.stopMemoryHost.mockReturnValueOnce(new Promise<void>((resolve) => { hostGone = resolve }) as never)
    app.quit.mockClear()
    // Fake timers only: the host is still writing when will-quit fires, and the quit waits on it, not on a clock.
    vi.useFakeTimers(QUIT_TIMERS)
    try {
      await withPlatform('win32', async () => {
        ;(await appCallback('before-quit'))()
        const willQuit = await appCallback('will-quit')
        const first = { preventDefault: vi.fn() }
        willQuit(first)
        expect(first.preventDefault).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(app.quit).not.toHaveBeenCalled()
        hostGone()
        await vi.advanceTimersByTimeAsync(1)
        expect(app.quit).toHaveBeenCalledTimes(1)
        // The quit it re-issues emits before-quit again; the host is gone by then, and this time the quit goes through.
        ;(await appCallback('before-quit'))()
        const second = { preventDefault: vi.fn() }
        willQuit(second)
        expect(second.preventDefault).not.toHaveBeenCalled()
        expect(app.quit).toHaveBeenCalledTimes(1)
      })
    } finally {
      vi.useRealTimers()
      errSpy.mockRestore()
    }
  })

  it('under e2e, writes each teardown step to stderr as it is reached, through quit', async () => {
    // A quit that stalls after `quit` has no JS left to run, the watchdog included, so these lines
    // are all an e2e teardown hang leaves behind. They must arrive in the order the steps run.
    await linkedStopped()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      ;(await appCallback('before-quit'))()
      ;(await appCallback('will-quit'))()
      ;(await appCallback('quit'))({}, 0)
      const steps = errSpy.mock.calls.map(c => String(c[0])).filter(l => l.startsWith('[shutdown] '))
      // `still open` and `in flight` describe the process at will-quit; the rest are the steps.
      expect(steps.filter(l => !/^\[shutdown\] (still open|in flight):/.test(l))).toEqual([
        '[shutdown] start', '[shutdown] terminals', '[shutdown] watchers', '[shutdown] history',
        '[shutdown] hosts', '[shutdown] proxy', '[shutdown] mcp', '[shutdown] queued writes', '[shutdown] windows closed',
        '[shutdown] agent runs', '[shutdown] quit (exit code 0)',
      ])
      // What Node still holds open at will-quit, by kind: the request a stuck exit waits on.
      const open = steps.find(l => l.startsWith('[shutdown] still open: '))
      expect(open).toBeDefined()
      expect(JSON.parse(open!.slice('[shutdown] still open: '.length))).toEqual(expect.any(Object))
    } finally {
      vi.useRealTimers()
      errSpy.mockRestore()
    }
  })

  it('outside e2e, tracks the steps silently but still names the stalled one', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const nodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    exitSpy.mockClear()
    await linkedStopped()
    vi.useFakeTimers()
    try {
      ;(await appCallback('before-quit'))()
      ;(await appCallback('will-quit'))()
      ;(await appCallback('quit'))({}, 0)
      expect(errSpy).not.toHaveBeenCalled()
      vi.advanceTimersByTime(5000)
      expect(errSpy).toHaveBeenCalledTimes(1)
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('stalled after "quit (exit code 0)"'))
      expect(exitSpy).toHaveBeenCalledWith(0)
    } finally {
      process.env.NODE_ENV = nodeEnv
      vi.useRealTimers()
      errSpy.mockRestore()
    }
  })

  it('force-exits on macOS too — will-quit only ever fires when the app is really going', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await linkedStopped()
    exitSpy.mockClear()
    vi.useFakeTimers()
    try {
      await withPlatform('darwin', async () => {
        // Through before-quit, as every real quit goes: with the host stopped above, it leaves will-quit nothing to wait for.
        ;(await appCallback('before-quit'))()
        ;(await appCallback('will-quit'))()
        vi.advanceTimersByTime(5000)
      })
      expect(exitSpy).toHaveBeenCalledWith(0)
    } finally {
      vi.useRealTimers()
      errSpy.mockRestore()
    }
  })
})

// ===========================================================================
// Second Opinion — an UNTRUSTED, terminal-scraped prompt is handed to another agent.
// ===========================================================================
class FakeChild extends EventEmitter {
  stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
  stderr = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
}

describe('agent:second-opinion — the scraped prompt never reaches a shell', () => {
  /** Whether a spawn is the read-only isolation's MCP list check (codex, agy), which runs before the
   *  review: its argv on POSIX, its PowerShell script on Windows. */
  const isListCheck = (argv: string[]): boolean => argv[0] === 'mcp' || argv.some((a) => a.includes("& $c 'mcp' 'list'"))
  /** An agent with every MCP server off, as the MCP list check prints it. */
  const allOff = (cmd: string, argv: string[]) => (c: FakeChild): void => {
    c.stdout.emit('data', Buffer.from([cmd, ...argv].join(' ').includes('agy') ? AGY_NO_MCP_SERVERS : '[]'))
    c.emit('close', 0)
  }
  /** `drive` plays the review; `list` the MCP list check before it, all servers off unless given. */
  function armSpawn(drive: (c: FakeChild) => void, list?: (c: FakeChild) => void): FakeChild {
    const child = new FakeChild()
    M.spawn.mockImplementation((cmd: string, argv: string[]) => {
      if (isListCheck(argv)) {
        const check = new FakeChild()
        setImmediate(() => (list ?? allOff(cmd, argv))(check))
        return check as never
      }
      setImmediate(() => drive(child))
      return child as never
    })
    return child
  }

  it('on POSIX execs the agent binary directly — no shell, no temp prompt file', async () => {
    M.writeFileSync.mockClear()
    armSpawn((c) => { c.stdout.emit('data', Buffer.from('Looks good.')); c.emit('close', 0) })

    let r: any
    await withPlatform('linux', async () => {
      r = await invoke('agent:second-opinion', { agent: 'claude', content: 'diff --git a/x b/x' })
    })

    expect(r).toEqual({ success: true, data: { feedback: 'Looks good.' } })
    const [cmd, argv, opts] = M.spawn.mock.calls[0] as [string, string[], { windowsHide: boolean; stdio: string[] }]
    // The binary itself, not powershell/cmd/sh — so no argv token can ever be re-parsed.
    expect(cmd).toBe('claude')
    expect(['sh', 'bash', 'cmd', 'cmd.exe', 'powershell', 'powershell.exe']).not.toContain(cmd)
    expect(argv.some((a) => a.includes('diff --git'))).toBe(true) // prompt travels as ONE argv entry
    // stdin closed immediately: `codex exec` blocks forever reading stdin otherwise.
    expect(opts.stdio[0]).toBe('ignore')
    // The temp-file dance is Windows-only; on POSIX nothing is written to disk.
    expect(M.writeFileSync).not.toHaveBeenCalled()
  })

  it('reports a killed review (null exit code) as a failure, never as empty success', async () => {
    // An agent killed by a signal from outside (the OOM killer, a user's kill) closes with code
    // null. Coercing that to 0 would hand the user an empty "review" and claim it succeeded.
    armSpawn((c) => { c.emit('close', null) })

    let r: any
    await withPlatform('linux', async () => {
      r = await invoke('agent:second-opinion', { agent: 'codex', content: 'x' })
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain('1') // exited with code 1
  })

  it('settles exactly once when the child both errors and closes', async () => {
    // spawn can emit 'error' (ENOENT) AND then 'close'. Resolving twice is a silent double-settle;
    // the guard is what keeps the handler from returning a torn result.
    armSpawn((c) => {
      c.emit('error', new Error('spawn claude ENOENT'))
      c.emit('close', 1)
    })

    let r: any
    await withPlatform('linux', async () => {
      r = await invoke('agent:second-opinion', { agent: 'gemini', content: 'y' })
    })
    expect(r.success).toBe(false)
    expect(r.error).toContain('ENOENT')
  })

  it('starts no review when the isolation check fails, and says the review could not be isolated', async () => {
    // codex prints something that isn't its JSON list, so the check can't show every MCP server off.
    // A check that passed within MCP_LIST_PASS_MS isn't run again: the clock is moved past that.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 2 * MCP_LIST_PASS_MS)
    try {
      armSpawn(
        (c) => { c.stdout.emit('data', Buffer.from('a review that must not run')); c.emit('close', 0) },
        (c) => { c.stdout.emit('data', Buffer.from('not a list')); c.emit('close', 0) },
      )
      let r: any
      await withPlatform('linux', async () => {
        r = await invoke('agent:second-opinion', { agent: 'codex', content: 'x' })
      })
      expect(r).toEqual({ success: false, error: REVIEW_ISOLATION_FAILED })
      const calls = M.spawn.mock.calls as [string, string[]][]
      expect(calls).toHaveLength(1)
      expect(calls[0][0]).toBe('codex')
      expect(calls[0][1].slice(0, 3)).toEqual(['mcp', 'list', '--json'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not show every MCP server off'))
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('treats missing content as empty rather than sending "undefined" to another model', async () => {
    armSpawn((c) => { c.stdout.emit('data', Buffer.from('ok')); c.emit('close', 0) })
    let r: any
    await withPlatform('linux', async () => {
      r = await invoke('agent:second-opinion', { agent: 'claude' })
    })
    expect(r.success).toBe(true)
    const argv = M.spawn.mock.calls[0][1] as string[]
    expect(argv.join(' ')).not.toContain('undefined')
  })
})

// ===========================================================================
// No window open. Everything below runs against a torn-down window, so it must
// stay at the END of the file — later tests would have nothing to talk to.
// ===========================================================================
describe('after the window is closed', () => {
  it('global hotkeys and a second launch become safe no-ops, and activate brings the window back', async () => {
    const closed = mockMainWindow.on.mock.calls.find((c: unknown[]) => c[0] === 'closed')![1] as () => void
    closed() // this is what index.ts does on the real 'closed' event: mainWindow = null

    mockWebContents.send.mockClear()
    mockMainWindow.focus.mockClear()
    mockMainWindow.restore.mockClear()

    // A hotkey pressed while no window exists must not throw inside the accelerator callback —
    // an exception there is swallowed by Electron and the shortcut silently dies for the session.
    ;(await hotkey(HK.newTerminal))()
    ;(await hotkey(HK.toggleSwarm))()
    ;(await appCallback('second-instance'))()
    expect(mockWebContents.send).not.toHaveBeenCalled()
    expect(mockMainWindow.focus).not.toHaveBeenCalled()
    expect(mockMainWindow.restore).not.toHaveBeenCalled()

    // macOS dock click / relaunch: activate re-creates the window…
    ;(await appCallback('activate'))()
    // …and the hotkeys work again against the new one.
    ;(await hotkey(HK.newTerminal))()
    expect(mockWebContents.send).toHaveBeenCalledWith('global:new-terminal')
  })
})

// ===========================================================================
// Startup scheduling + the single-instance lock. Both re-import index.ts with a
// fresh module registry, so they must be the LAST describes in the file.
// ===========================================================================
describe('startup keeps slow work OFF the launch path', () => {
  it('defers the embedder warm-up 20s and compacts this device\'s shard every 30 min', async () => {
    // This IS the typing-lag fix: loading the embedding model on the startup path pins the main
    // thread that also pumps PTY echo, so the first keystrokes after launch stutter. Warm-up must
    // be scheduled, not awaited.
    await firstLoadWarmed // or its timer fires while the app loads again below
    vi.useFakeTimers()
    try {
      M.warmProbeEmbeddings.mockClear()
      M.compactSelfShard.mockClear()
      vi.resetModules()
      await import('../../src/main/index')
      await vi.advanceTimersByTimeAsync(0) // let app.whenReady().then(...) flush

      expect(M.warmProbeEmbeddings).not.toHaveBeenCalled() // NOT on the launch path
      await vi.advanceTimersByTimeAsync(20_000)
      expect(M.warmProbeEmbeddings).toHaveBeenCalledTimes(1)

      expect(M.compactSelfShard).not.toHaveBeenCalled() // and compaction is not a startup cost
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(M.compactSelfShard).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts no agent CLI at launch: `agy models` waits for an explicit refresh', async () => {
    // An agent CLI Termpolis starts on its own reads its saved sign-in under Termpolis.exe, and
    // endpoint security attributes that to Termpolis. The launch refresh may read Codex's cache
    // file; only the picker's Refresh runs agy (see the models: catalog suite below).
    vi.useFakeTimers()
    try {
      M.execSync.mockReturnValue(Buffer.from('/usr/bin/agy')) // agy on PATH
      M.execFileSync.mockReset()
      vi.resetModules()
      await import('../../src/main/index')
      await vi.advanceTimersByTimeAsync(0) // let app.whenReady().then(...) flush
      await vi.advanceTimersByTimeAsync(60_000)
      expect(M.execFileSync).not.toHaveBeenCalledWith('agy', expect.anything(), expect.anything())
    } finally {
      vi.useRealTimers()
    }
  })
})

// ===========================================================================
// Model catalog — what each provider's picker may offer.
//
// Discovery is key-free and per provider: Claude's aliases are builtins that
// self-resolve to the newest model in each family, Codex publishes its own
// already-fetched cache file, and only Gemini costs a bounded probe. Nothing
// here may throw: a model list must never be able to take down startup.
// ===========================================================================
describe('models: per-provider catalog IPC', () => {
  const CODEX_CACHE = JSON.stringify({
    models: [
      { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6 Sol', visibility: 'list', priority: 1 },
      { slug: 'gpt-reserve', display_name: 'Reserved', visibility: 'hide', priority: 0 },
    ],
  })
  const AGY_STDOUT = 'Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\n'
  const storedWith = (id: string, fetchedAt: number): string => JSON.stringify({
    claude: { provider: 'claude', models: [{ id: 'opus', label: 'Opus' }], source: 'builtin', fetchedAt: 0 },
    codex: { provider: 'codex', models: [{ id, label: 'Last known' }], source: 'cli', fetchedAt },
    gemini: { provider: 'gemini', models: [], source: 'builtin', fetchedAt: 0 },
  })

  let readFileSync: ReturnType<typeof vi.fn>

  /** Answer each read by WHICH file was asked for: the userData cache, or Codex's
   *  own ~/.codex list. `null` means absent, which on disk is a throw, not ''. */
  function withDisk(disk: { stored?: string | null; codex?: string | null }): void {
    readFileSync.mockImplementation((target: unknown) => {
      const path = String(target)
      const text = path.includes('.codex') ? disk.codex : disk.stored
      if (text == null) throw new Error(`ENOENT: ${path}`)
      return text
    })
  }

  const ids = (entry: { models: { id: string }[] }): string[] => entry.models.map((m) => m.id)

  beforeEach(async () => {
    const fs = await import('fs')
    readFileSync = vi.mocked(fs.readFileSync) as never
    readFileSync.mockReset()
    M.execFileSync.mockReset()
    M.writeFileSync.mockReset()
    M.execSync.mockReturnValue(Buffer.from('/usr/bin/agy')) // both CLIs on PATH
    M.execFileSync.mockImplementation((bin: string) => (bin === 'agy' ? AGY_STDOUT : ''))
    withDisk({ stored: null, codex: CODEX_CACHE })
  })

  afterEach(() => {
    // Restore the file-wide defaults the other suites were written against.
    readFileSync.mockReset()
    readFileSync.mockReturnValue('{}')
    M.execFileSync.mockReset()
    M.writeFileSync.mockReset()
  })

  it('answers models:catalog from memory, without probing anything', async () => {
    // Every picker paints on this on mount, so it has to be free — and it has to
    // resolve before discovery finishes, which is why Claude is a builtin.
    const r = await invoke('models:catalog')
    expect(r.success).toBe(true)
    expect(ids(r.data.claude)).toEqual(['fable', 'opus', 'sonnet', 'haiku'])
    expect(r.data.claude.source).toBe('builtin')
    expect(M.execFileSync).not.toHaveBeenCalled()
  })

  it('refresh reads Codex own cache, probes agy, then persists and broadcasts', async () => {
    const r = await invoke('models:refresh-catalog')
    // 'hide' rows are Codex's internal entries — not user-selectable, so never offered.
    expect(r.data.codex.models).toEqual([{ id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' }])
    expect(r.data.gemini.models).toEqual([{ id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' }])
    // argv, never a shell line, and bounded — this is the one step that leaves the box.
    expect(M.execFileSync).toHaveBeenCalledWith('agy', ['models'], expect.objectContaining({ timeout: 20_000 }))
    const write = M.writeFileSync.mock.calls.find((c) => String(c[0]).endsWith('model-catalog.json'))
    expect(write).toBeTruthy()
    expect(JSON.parse(String(write![1])).codex.models[0].id).toBe('gpt-5.6-sol')
    // Pickers already on screen repaint from the broadcast rather than re-asking.
    expect(mockWebContents.send).toHaveBeenCalledWith(
      'models:catalog-updated',
      expect.objectContaining({ codex: expect.objectContaining({ source: 'cli' }) }),
    )
  })

  it('refresh re-probes even while the cached catalog is still inside its TTL', async () => {
    // The whole point of the explicit refresh. primeModelCatalog() returns early on a
    // fresh cache, so without the force flag the button did nothing for twelve hours.
    withDisk({ stored: storedWith('gpt-stale', Date.now()), codex: CODEX_CACHE })
    const r = await invoke('models:refresh-catalog')
    expect(M.execFileSync).toHaveBeenCalledWith('agy', ['models'], expect.anything())
    expect(ids(r.data.codex)).toEqual(['gpt-5.6-sol'])
  })

  it('keeps the last known list when a refresh discovers nothing, and says it is cached', async () => {
    // An empty dropdown is worse than a stale one: the user cannot switch at all.
    withDisk({ stored: storedWith('gpt-known', 1), codex: null })
    M.execFileSync.mockImplementation(() => '')
    const r = await invoke('models:refresh-catalog')
    expect(ids(r.data.codex)).toEqual(['gpt-known'])
    expect(r.data.codex.source).toBe('cache')
  })

  it('TERMPOLIS_SKIP_MODEL_CATALOG=1 suppresses the network probe, not the local read', async () => {
    process.env.TERMPOLIS_SKIP_MODEL_CATALOG = '1'
    try {
      const r = await invoke('models:refresh-catalog')
      expect(M.execFileSync).not.toHaveBeenCalledWith('agy', ['models'], expect.anything())
      expect(r.data.gemini.models).toEqual([])
      // Codex discovery is a plain file read, so it keeps working air-gapped.
      expect(ids(r.data.codex)).toEqual(['gpt-5.6-sol'])
    } finally {
      delete process.env.TERMPOLIS_SKIP_MODEL_CATALOG
    }
  })

  it('resolves with Claude builtins when the disk, the probe and the write all fail', async () => {
    readFileSync.mockImplementation(() => { throw new Error('EACCES') })
    M.execFileSync.mockImplementation(() => { throw new Error('spawn ENOENT') })
    M.writeFileSync.mockImplementation(() => { throw new Error('disk full') })
    const r = await invoke('models:refresh-catalog')
    expect(r.success).toBe(true)
    expect(ids(r.data.claude)).toEqual(['fable', 'opus', 'sonnet', 'haiku'])
    expect(r.data.codex.models).toEqual([])
    expect(r.data.gemini.models).toEqual([])
  })
})

describe('single-instance lock', () => {
  it('a second Termpolis quits immediately instead of racing the first on the session file', async () => {
    // The electron mock survives resetModules, so scope the spies to what the SECOND instance does.
    const { app } = (await import('electron')) as any
    app.quit.mockClear()
    app.on.mockClear()
    M.startMcpServer.mockClear()
    M.singleInstanceLock.mockReturnValue(false)

    vi.resetModules()
    await import('../../src/main/index')

    expect(app.quit).toHaveBeenCalledTimes(1)
    // …and it claims none of the lifecycle: no shutdown hooks and no second MCP server fighting
    // the first instance for the port and the session file.
    expect(app.on.mock.calls.map((c: unknown[]) => c[0])).not.toContain('window-all-closed')
    expect(M.startMcpServer).not.toHaveBeenCalled()
  })
})

describe('an update restart on macOS', () => {
  it('holds the quit for the memory host when the windows closed before before-quit, whoever called app.quit', async () => {
    // OF-1b, macOS: autoUpdater.quitAndInstall() closes every window first and calls app.quit() itself once they are gone,
    // so before-quit comes AFTER the windows' close (electron.d.ts:168-170, 1922-1924). The window going must not stop the
    // host, and the quit Electron issues must still be held at will-quit until the host has finished its writes.
    // A fresh instance, so the will-quit latches start clear; app.on is cleared so the lookups below find its handlers.
    const { app } = (await import('electron')) as any
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    M.singleInstanceLock.mockReturnValue(true)
    app.on.mockClear()
    mockMainWindow.on.mockClear()
    vi.resetModules()
    await import('../../src/main/index')
    await new Promise((resolve) => setTimeout(resolve, 50))
    let hostGone: () => void = () => {}
    MEMC.stopMemoryHost.mockReset()
    MEMC.stopMemoryHost.mockReturnValueOnce(new Promise<void>((resolve) => { hostGone = resolve }) as never)
    app.quit.mockClear()
    // Fake timers from here (the 50 ms above is the instance starting up): the quit waits on the host, not on a clock.
    vi.useFakeTimers(QUIT_TIMERS)
    try {
      await withPlatform('darwin', async () => {
        // The updater closes the window, and every window is gone, before anything quits.
        const closed = mockMainWindow.on.mock.calls.find((c: unknown[]) => c[0] === 'closed')
        expect(closed).toBeDefined()
        ;(closed![1] as Function)()
        ;(await appCallback('window-all-closed'))()
        expect(MEMC.stopMemoryHost).not.toHaveBeenCalled()
        expect(app.quit).not.toHaveBeenCalled()
        // Then Electron calls app.quit() (not this app): before-quit starts the host's stop, will-quit holds for it.
        ;(await appCallback('before-quit'))()
        expect(MEMC.stopMemoryHost).toHaveBeenCalledTimes(1)
        const willQuit = await appCallback('will-quit')
        const first = { preventDefault: vi.fn() }
        willQuit(first)
        expect(first.preventDefault).toHaveBeenCalledTimes(1)
        // This instance's linked host was running, so the quit also waits for its job history (FLAKES R15) -- beside
        // the memory host, not instead of it: that is what still holds the quit below.
        expect(errSpy).toHaveBeenCalledWith('[shutdown] linked job history')
        await vi.advanceTimersByTimeAsync(1)
        expect(app.quit).not.toHaveBeenCalled()
        hostGone()
        await vi.advanceTimersByTimeAsync(1)
        expect(app.quit).toHaveBeenCalledTimes(1)
        // The quit it re-issues runs before-quit again, with the host already gone, and goes through.
        ;(await appCallback('before-quit'))()
        const second = { preventDefault: vi.fn() }
        willQuit(second)
        expect(second.preventDefault).not.toHaveBeenCalled()
        expect(app.quit).toHaveBeenCalledTimes(1)
      })
    } finally {
      vi.useRealTimers()
      MEMC.stopMemoryHost.mockReset()
      errSpy.mockRestore()
    }
  })
})

describe('a quit re-issued from will-quit', () => {
  // QUITOVERRUN. When every wait (the memory host, the job history, the shells) has already finished by the time will-quit
  // fires -- a world spec's window takes long enough to close that they all have -- the quit re-issued from their
  // .finally() used to run inside the will-quit emit itself: Electron runs the microtask queue as each emit returns
  // (event_emitter_caller.cc), while Browser::Quit's is_quitting_ is still set, and Browser::Quit ignores a quit while it
  // is. NotifyAndShutdown clears the flag only after the emit has returned. So that quit was dropped, and the main process
  // idled with no window and no watchdog until the e2e 20 s allowance ran out. `isQuitting` below is that flag.

  /** A fresh instance, so the will-quit latches start clear (app.on cleared so appCallback finds its handlers), as in the
   *  update-restart test above: its start-up is the 50 ms, and everything the quit does after it runs on fake timers. Its
   *  linked host is stopped and the memory host's stop has already finished, so the one wait will-quit holds for is
   *  settled before it fires: the world specs' quit. */
  async function freshInstance(): Promise<any> {
    const { app } = (await import('electron')) as any
    M.singleInstanceLock.mockReturnValue(true)
    app.on.mockClear()
    mockMainWindow.on.mockClear()
    vi.resetModules()
    await import('../../src/main/index')
    await new Promise((resolve) => setTimeout(resolve, 50))
    await (await import('../../src/main/linkedHost')).stopLinkedHost()
    MEMC.stopMemoryHost.mockReset()
    MEMC.stopMemoryHost.mockReturnValue(Promise.resolve() as never)
    app.quit.mockReset()
    exitSpy.mockClear()
    return app
  }

  /** The microtasks that run as the will-quit emit returns: enough turns for allSettled and its .finally. */
  async function emitCheckpoint(): Promise<void> {
    for (let i = 0; i < 50; i++) await Promise.resolve()
  }

  afterEach(() => {
    vi.useRealTimers()
    MEMC.stopMemoryHost.mockReset()
  })

  it('re-issues the quit from a task of its own, so a quit whose waits had already finished is not lost', async () => {
    const app = await freshInstance()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let isQuitting = true
    let quits = 0
    app.quit.mockImplementation(() => { if (!isQuitting) quits++ })
    vi.useFakeTimers(QUIT_TIMERS)
    try {
      ;(await appCallback('before-quit'))()
      const willQuit = await appCallback('will-quit')
      const first = { preventDefault: vi.fn() }
      willQuit(first)
      expect(first.preventDefault).toHaveBeenCalledTimes(1)
      expect(errSpy).toHaveBeenCalledWith('[shutdown] memory host finishing its writes')
      // The emit's own microtask checkpoint, with the flag still set...
      await emitCheckpoint()
      // ...then NotifyAndShutdown, prevented, clears it, and the next task runs.
      isQuitting = false
      await vi.advanceTimersByTimeAsync(1)
      expect(quits).toBe(1)
      expect(errSpy).toHaveBeenCalledWith('[shutdown] re-quit issued')
    } finally {
      app.quit.mockReset()
      errSpy.mockRestore()
    }
  })

  it('ends a quit that is lost anyway 7 s after the first will-quit, and names the step it stopped at', async () => {
    // The bound: every wait is capped (memory host 2 s, shells 2 s, job history 1 s), and the quit that follows has the
    // 5 s every quit gets. A quit that never comes back (app.quit here does nothing) must not hold the process past that.
    await freshInstance()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers(QUIT_TIMERS)
    try {
      ;(await appCallback('before-quit'))()
      ;(await appCallback('will-quit'))({ preventDefault: vi.fn() })
      await vi.advanceTimersByTimeAsync(6999)
      expect(exitSpy).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(exitSpy).toHaveBeenCalledTimes(1)
      expect(exitSpy).toHaveBeenCalledWith(0)
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('stalled after "re-quit issued"'))
    } finally {
      errSpy.mockRestore()
    }
  })

  it('arms that bound unref\'d, so it never holds open a quit that is going fine', async () => {
    await freshInstance()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers(QUIT_TIMERS)
    const fakeSetTimeout = globalThis.setTimeout
    const armed: Array<{ ms: number | undefined; unref: ReturnType<typeof vi.fn> }> = []
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fire: () => void, ms?: number) => {
      const t = fakeSetTimeout(fire, ms) as unknown as { unref: () => unknown }
      const unref = vi.fn(t.unref.bind(t))
      t.unref = unref
      armed.push({ ms, unref })
      return t
    }) as never)
    try {
      ;(await appCallback('before-quit'))()
      ;(await appCallback('will-quit'))({ preventDefault: vi.fn() })
      const bound = armed.filter((a) => a.ms === 7000)
      expect(bound).toHaveLength(1)
      expect(bound[0].unref).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
      errSpy.mockRestore()
    }
  })

  it('clears that bound when the re-issued quit comes back, so the quit itself keeps the 5 s it always had', async () => {
    // The second will-quit is the quit really going: its own 5 s watchdog takes over, and the bound above must not fire
    // under it. That is also what keeps an update safe: install-on-quit runs at 'quit', after this second will-quit, and
    // quitAndInstall starts the installer (NSIS), the .deb runner or ShipIt before any of this; each waits for the
    // process to exit, whoever ends it.
    const app = await freshInstance()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers(QUIT_TIMERS)
    try {
      const willQuit = await appCallback('will-quit')
      ;(await appCallback('before-quit'))()
      willQuit({ preventDefault: vi.fn() })
      await vi.advanceTimersByTimeAsync(1)
      expect(app.quit).toHaveBeenCalledTimes(1)
      ;(await appCallback('before-quit'))()
      const second = { preventDefault: vi.fn() }
      willQuit(second)
      expect(second.preventDefault).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(exitSpy).toHaveBeenCalledTimes(1)
      expect(errSpy.mock.calls.filter((c) => String(c[0]).includes('forcing exit'))).toHaveLength(1)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('counts that bound from the first held will-quit: a later will-quit that holds again does not re-arm it', async () => {
    // A shell started after the first will-quit makes the re-issued quit hold a second time. The bound still ends the
    // quit 7 s after the first will-quit, once: a second timer would exit twice, and a re-armed one would add the time
    // the first hold took.
    const app = await freshInstance()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers(QUIT_TIMERS)
    try {
      await withPlatform('linux', async () => {
        const willQuit = await appCallback('will-quit')
        ;(await appCallback('before-quit'))()
        willQuit({ preventDefault: vi.fn() })
        await vi.advanceTimersByTimeAsync(1)
        expect(app.quit).toHaveBeenCalledTimes(1)
        M.runningShellCount.mockReturnValue(1)
        M.whenTerminalsExit.mockImplementation(() => new Promise<void>(() => {}))
        ;(await appCallback('before-quit'))()
        const second = { preventDefault: vi.fn() }
        willQuit(second)
        expect(second.preventDefault).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(6998)
        expect(exitSpy).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(exitSpy).toHaveBeenCalledTimes(1)
        expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('stalled after "terminals exiting"'))
        await vi.advanceTimersByTimeAsync(60_000)
        expect(exitSpy).toHaveBeenCalledTimes(1)
      })
    } finally {
      M.runningShellCount.mockReturnValue(0)
      M.whenTerminalsExit.mockImplementation(() => Promise.resolve())
      errSpy.mockRestore()
    }
  })
})
