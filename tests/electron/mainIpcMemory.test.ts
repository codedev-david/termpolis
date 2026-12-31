// Main-process IPC: MEMORY, CODE GRAPH and the PRIMER.
//
// These exercise the HANDLERS in src/main/index.ts — their plumbing, validation,
// fallback arms and error paths — not the brain itself. Every memory module the
// handlers lean on (swarmMemory, memoryGraph, contextPrimer, codeGraph, the mneme
// learning layer, the metrics ledger) is mocked, so each test controls exactly what
// comes back and asserts what the handler DID with it: the shape it returned, the
// args it forwarded, the metric it recorded, the file it wrote, or the
// {success:false,error} it degraded to.
//
// The electron mock + `invoke(channel, args)` harness mirrors security.test.ts.
// `invoke` here is variadic so a handler's own default parameter (`opts = {}`) can
// be reached by calling it with no args at all.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import * as path from 'path'
import { NOTES_MANIFEST_FILE } from '../../src/main/claudeNotesIngest'

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
const ipcHandlers = new Map<string, Function>()
const mockWebContents = { send: vi.fn(), executeJavaScript: vi.fn(), once: vi.fn() }
const mockMainWindow = {
  minimize: vi.fn(), maximize: vi.fn(), unmaximize: vi.fn(),
  isMaximized: vi.fn(), isMinimized: vi.fn(() => false),
  restore: vi.fn(), focus: vi.fn(), close: vi.fn(), on: vi.fn(),
  loadURL: vi.fn(), loadFile: vi.fn(), webContents: mockWebContents, setProgressBar: vi.fn(),
}
function MockBrowserWindow() { return mockMainWindow }
MockBrowserWindow.prototype = {}

const USER_DATA = require('os').tmpdir()

const {
  mockShowOpenDialog, mockShowSaveDialog, mockStartMcpServer, mockStartIndexer, mockSubscribeEvents, fsMock,
} = vi.hoisted(() => {
  const fsm = {
    writeFileSync: vi.fn(),
    readFileSync: vi.fn(() => '{}'),
    readdirSync: vi.fn(() => [] as string[]),
    existsSync: vi.fn(() => false),
    mkdirSync: vi.fn(),
    appendFileSync: vi.fn(),
    renameSync: vi.fn(),
    unlinkSync: vi.fn(),
    statSync: vi.fn(() => ({ mtimeMs: Date.now(), size: 0, isDirectory: () => false, isFile: () => true })),
    chmodSync: vi.fn(),
    rmSync: vi.fn(),
    watch: vi.fn(() => ({ close: vi.fn() })),
    // The code-graph sweep MUST read through this, not readFileSync — see the reader tests below.
    // The saved-notes record is read and written through these too (claudeNotesIngest.ts fileManifest), off the main thread.
    // The indexer's recheck markers are asked for with access (a missing one is ENOENT) and recorded with writeFile, off the main thread.
    promises: { readFile: vi.fn(async () => '{}'), writeFile: vi.fn(async () => {}), rename: vi.fn(async () => {}), unlink: vi.fn(async () => {}), readdir: vi.fn(async () => []), stat: vi.fn(async () => ({ isDirectory: () => false })), access: vi.fn(async (_p: string): Promise<void> => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }) },
  }
  return {
    mockShowOpenDialog: vi.fn(),
    mockShowSaveDialog: vi.fn(),
    mockStartMcpServer: vi.fn(() => ({ close: vi.fn() })),
    mockStartIndexer: vi.fn(),
    mockSubscribeEvents: vi.fn(),
    fsMock: fsm,
  }
})

vi.mock('fs', () => ({ ...fsMock, default: fsMock }))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  realpath: vi.fn(async (p: string) => p.endsWith('/outside.ts') ? '/outside.ts' : p),
}))

vi.mock('electron', () => ({
  app: {
    // Only 'userData' is USER_DATA; every other name has a folder of its own. (USER_DATA is the OS temp folder, so answering every
    // name with it let a call that asked for 'temp' by mistake pass for one that asked for 'userData'.)
    getPath: vi.fn((name: string) => (name === 'userData' ? USER_DATA : `${USER_DATA}-not-user-data-${name}`)),
    getVersion: vi.fn(() => '1.25.3'),
    whenReady: () => Promise.resolve(),
    requestSingleInstanceLock: () => true,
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
    showSaveDialog: mockShowSaveDialog,
    showOpenDialog: mockShowOpenDialog,
    showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn(() => ({})) },
  nativeImage: { createFromPath: vi.fn(() => ({})) },
  globalShortcut: { register: vi.fn(), unregisterAll: vi.fn() },
  shell: { openExternal: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
}))

// --- infrastructure the memory handlers don't care about -------------------
vi.mock('../../src/main/sentry', () => ({ initMainSentry: vi.fn() }))
vi.mock('../../src/main/terminalManager', () => ({
  // Primed at startup so spawnTerminal never probes for jq/yq/nano on the main thread.
  primeBundledToolsCheck: vi.fn(async () => false),
  spawnTerminal: vi.fn(), killTerminal: vi.fn(), writeToTerminal: vi.fn(),
  resizeTerminal: vi.fn(), killAll: vi.fn(), whenTerminalsExit: vi.fn(() => Promise.resolve()), runningShellCount: vi.fn(() => 0), getTerminalCwd: vi.fn(), getTerminalCwdAsync: vi.fn(async () => ''), getTerminalPid: vi.fn(),
  computeWindowsPty: vi.fn(() => ({})),
  hasTerminal: vi.fn((id: string) => id === 'pty-1'),
  // #29: pty-1 a zsh long started, pty-2 a bash.
  terminalLumopolis: vi.fn((id: string) => (id === 'pty-1' ? { way: 'reports', startedAt: 0 } : id === 'pty-2' ? { way: 'defined', startedAt: 0 } : null)),
}))
vi.mock('../../src/main/sessionStore', () => ({ loadSession: vi.fn(() => ({ terminals: [] })), loadRestoreSession: vi.fn(() => ({ terminals: [] })), saveSession: vi.fn() }))
vi.mock('../../src/main/historyStore', () => ({ appendCommand: vi.fn(), searchHistory: vi.fn(() => []), primeHistory: vi.fn(async () => {}) }))
vi.mock('../../src/main/configFileManager', () => ({ readConfigFile: vi.fn(), writeConfigFile: vi.fn() }))
vi.mock('../../src/main/completionService', () => ({
  listPathEntries: vi.fn(() => []), listPathCommands: vi.fn(() => []), listEnvVars: vi.fn(() => []),
}))
vi.mock('../../src/main/shellDetector', () => ({ detectAvailableShells: vi.fn(async () => []) }))
vi.mock('../../src/main/mcpServer', () => ({
  startMcpServer: mockStartMcpServer, stopMcpServer: vi.fn(),
  getMcpAuthToken: vi.fn(() => 'fake-token'), getMcpPort: vi.fn(() => 9315),
  initAuditLog: vi.fn(), awaitMcpPortBound: vi.fn(() => Promise.resolve(9315)),
}))
vi.mock('../../src/main/swarmManager', () => ({
  sendMessage: vi.fn(), readMessages: vi.fn(() => []), getAllMessages: vi.fn(() => []),
  createTask: vi.fn(), listTasks: vi.fn(() => []), updateTask: vi.fn(), clearSwarm: vi.fn(),
}))
vi.mock('../../src/main/agentEventBus', () => ({
  initEventBus: vi.fn(), query: vi.fn(() => []), subscribe: mockSubscribeEvents, publish: vi.fn(),
  getRingSize: vi.fn(() => 0), getDroppedCount: vi.fn(() => 0), shutdownEventBus: vi.fn(),
}))
vi.mock('../../src/main/transcriptWatchers', () => ({
  attachWatcher: vi.fn(), detachWatchers: vi.fn(), detachAll: vi.fn(),
}))
vi.mock('../../src/main/contextPinStore', () => ({
  initContextPinStore: vi.fn(), listPins: vi.fn(() => []), addPin: vi.fn(),
  removePin: vi.fn(), updatePin: vi.fn(), clearPins: vi.fn(),
}))
vi.mock('../../src/main/autoUpdater', () => ({ initAutoUpdater: vi.fn() }))
vi.mock('../../src/main/agentCommandSanitizer', () => ({ sanitizeAgentCommand: vi.fn((c: string) => c) }))
vi.mock('../../src/main/localEmbedder', () => ({ isEmbedderReady: vi.fn(() => true), setWorkerSpawner: vi.fn() }))
vi.mock('../../src/main/embedWorker', () => ({ createWorkerTransport: vi.fn() }))
vi.mock('uuid', () => ({ v4: vi.fn(() => 'mock-uuid') }))

// --- the memory brain: fully mocked, so the handlers are what's under test --
//
// v1.26: index.ts talks to the store through memoryClient (the store itself now lives in a
// utilityProcess), so THAT is what gets mocked. Every proxied call is ASYNC in the real client and
// the mock mirrors that — a mock answering synchronously where production returns a Promise would
// hide exactly the bug class this port is about (a Promise is truthy; `.map`/spread/`>` on one
// misbehaves silently). The pure helpers stay sync, as memoryClient re-exports them.
const mem = vi.hoisted(() => ({
  // memoryClient-only surface (lifecycle + the batched calls)
  startMemoryHost: vi.fn(async () => 'host'),
  announceMemoryHostStart: vi.fn(),
  // v1.56.0 per-message router
  routerClassify: vi.fn(async () => ({ cls: { label: 'haiku', confidence: 0.9, topSim: 0.9 }, ms: 2 })),
  routerLearn: vi.fn(async () => true),
  routerWarm: vi.fn(async () => true),
  setMemoryHostSpawner: vi.fn(),
  createMemoryHostTransport: vi.fn(),
  stopMemoryHost: vi.fn(),
  memoryHostMode: vi.fn(() => 'host'),
  onMemoryChanged: vi.fn(() => () => {}),
  memoryHostPid: vi.fn(() => 4242),
  // The graph lives in the memory process with the store — so these are ASYNC, like every other
  // proxied read. They were the last thing still being read from the in-main module (a singleton
  // that is never initialised there), which is why the dashboard reported an empty graph.
  graphStats: vi.fn(async () => ({ nodes: 5, edges: 9 })),
  graphRelationStats: vi.fn(async () => ({ explains: 2, follows: 1 })),
  exportGraphEdges: vi.fn(async () => ''),
  importGraphEdges: vi.fn(async () => 0),
  exportMemorySnapshot: vi.fn(async () => ''),
  importMemorySnapshot: vi.fn(async () => ({ imported: 0 })),
  memoryKnownHashes: vi.fn(async () => [] as string[]),
  edgeKeysIncident: vi.fn(async () => [] as string[]),
  weaveNeighboursBatch: vi.fn(async () => ({ w1: [{ id: 'w2', score: 0.9 }] }) as Record<string, any[]>),
  memorySupersedePass: vi.fn(async () => ({ considered: 0, minted: 0 })),
  applyRerankSearch: vi.fn(async (on: boolean) => on),
  memoryReleaseSupersedes: vi.fn(async () => 0),
  memoryActivity: vi.fn(async () => ({ sinceMs: 0, counts: { lessons: 0, decisions: 0, facts: 0, notes: 0, replaced: 0 }, learned: [], replaced: [], more: false })),

  initSwarmMemory: vi.fn(),
  memoryWrite: vi.fn(async (i: any) => ({ id: 'm1', memoryType: 'semantic', ...i })),
  memorySearch: vi.fn(async () => [] as any[]),
  memoryRelated: vi.fn(async () => [{ id: 'r1' }]),
  memoryLink: vi.fn(async () => ({ ok: true })),
  memoryGraphQuery: vi.fn(async () => ({ nodes: [], edges: [] })),
  memoryFeedback: vi.fn(async () => ({ ok: true })),
  memoryList: vi.fn(async () => [{ id: 'l1' }]),
  memoryCount: vi.fn(async () => 42),
  memoryClear: vi.fn(async () => {}),
  memoryHasHash: vi.fn(async () => false),
  memoryStats: vi.fn(async () => ({ total: 7 })),
  memoryDashboardStats: vi.fn(async () => ({ total: 7, byType: {} })),
  memoryGraphSample: vi.fn(async () => ({ nodes: [{ id: 'n1' }], edges: [] })),
  memoryRecentActivity: vi.fn(async () => [{ day: '2026-07-12', count: 3 }]),
  embeddingsReady: vi.fn(async () => true),
  memorySourceById: vi.fn(async () => 'claude'),
  memoryDelete: vi.fn(async () => {}),
  consolidationCandidates: vi.fn(async () => [{ id: 'c1' }]),
  // The real client resolves to a SYNC comparator, rebuilt in main over the shipped matrix.
  consolidationSimOf: vi.fn(async () => () => 0.9),
  memoryPatchProjects: vi.fn(async () => 0),
  normalizeProjectSlug: vi.fn((p: string) => (p || '').split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() || ''),
  memoryLessons: vi.fn(async () => [] as any[]),
  entrySimMatrix: vi.fn(async (_ids: string[]) => [] as number[]),
  memoryPruneCodePath: vi.fn(async () => 0),
  warmProbeEmbeddings: vi.fn(async () => true),
  compactSelfShard: vi.fn(async () => ({ compacted: false, before: 0, after: 0 })),
  setMemoryScrubber: vi.fn(),
  weaveCandidates: vi.fn(async () => [{ id: 'w1' }]),
  weaveNeighbours: vi.fn(async () => [{ id: 'w2' }]),
  backfillCodeRefs: vi.fn(async () => {}),
  symbolHistory: vi.fn(async () => [{ id: 'h1', content: 'hist', importance: 0.5, ts: 1, memoryType: 'procedural' }]),
  memoryArchive: vi.fn(async () => {}),
  searchArchive: vi.fn(async () => [{ id: 'a1' }]),
  getSyncStatus: vi.fn(async () => ({ enabled: false })),
  setSyncDir: vi.fn(async () => ({ enabled: true })),
  reloadMemoryFromSync: vi.fn(async () => {}),
  setSyncPassphrase: vi.fn(async () => ({ ok: true })),
  disableSyncEncryption: vi.fn(async () => ({ ok: true })),
  enableLocalEncryption: vi.fn(async () => ({ ok: true })),
  disableEncryption: vi.fn(async () => ({ ok: true })),
  startNewMemoryKey: vi.fn(async () => ({ ownLocked: false, lockReason: null })),
  persistMemoryIndex: vi.fn(async () => {}),
  entityDedupHash: vi.fn((n: string, key?: string) => `edh:${n}:${key ?? ''}`),
  projectKeyOf: vi.fn((p: string) => `pk:${p}`),
  // v1.25.5 — int8 vector quantization (the RAM/exactness dial).
  vectorRamStats: vi.fn(async () => ({
    vectors: 1000, dim: 384, quantized: false,
    ramBytes: 1000 * 384 * 4, ramBytesFloat: 1000 * 384 * 4, ramBytesInt8: 1000 * 384,
  })),
  setVectorQuantization: vi.fn(async (on: boolean) => ({
    vectors: 1000, dim: 384, quantized: on,
    ramBytes: 1000 * 384 * (on ? 1 : 4), ramBytesFloat: 1000 * 384 * 4, ramBytesInt8: 1000 * 384,
  })),
}))
vi.mock('../../src/main/memoryClient', () => mem) // what index.ts + brainIpc import now
vi.mock('../../src/main/swarmMemory', () => mem)

const graph = vi.hoisted(() => ({
  // Counts relations in place. The dashboard used to call getAllEdges(), which built a fresh flat
  // copy of every edge in the graph purely to tally it — garbage, on the thread that pumps the PTY.
  graphRelationStats: vi.fn(() => ({}) as Record<string, number>),
  graphStats: vi.fn(() => ({ nodes: 0, edges: 0 })),
}))
vi.mock('../../src/main/memoryGraph', () => graph)

const primer = vi.hoisted(() => ({
  buildContextPrimer: vi.fn(async () => null as string | null),
  DEFAULT_PRIMER_LIMIT: 10,
}))
vi.mock('../../src/main/contextPrimer', () => primer)

const cg = vi.hoisted(() => ({
  initCodeGraph: vi.fn(),
  loadCodeGraphInBackground: vi.fn(async () => {}),
  buildCodeGraph: vi.fn(async () => ({ symbols: 12, edges: 5 })),
  reindexWatchedChange: vi.fn(),
  exploreOrWaiting: vi.fn(() => ({ symbols: [] })),
  codeCallers: vi.fn(() => [{ name: 'caller' }]),
  codeCallees: vi.fn(() => [{ name: 'callee' }]),
  codeImpact: vi.fn(() => [{ name: 'a' }, { name: 'b' }]),
  codeSymbols: vi.fn(() => [{ name: 'sym' }]),
  codeGraphStats: vi.fn(() => ({ symbols: 3, edges: 1 })),
  allCodeGraphStats: vi.fn(async () => ({ symbols: 9, edges: 4 })),
  flushCodeGraphSaves: vi.fn((): Promise<unknown> | null => null),
  graphKeyForRoot: vi.fn((r: string) => `key:${r}`),
  graphSnapshot: vi.fn((_key: string, _root: string) => ({ files: ['a.ts'] as string[], symbols: [], edges: [] }) as any),
  graphSweeping: vi.fn((_key: string) => false),
  graphStale: vi.fn((_key: string) => false),
  graphLoaded: vi.fn(async (_key: string, _ms: number) => true),
  openedInPane: vi.fn(async (_root: string) => {}),
  activateAfter: vi.fn((_root: string) => vi.fn(async () => {})),
  oneFolder: vi.fn(async (_a: string, _b: string) => false),
  GRAPH_LOAD_WAIT_MS: 3000,
  resolveCodeRefs: vi.fn(() => [{ symbol: 'foo', file: 'a.ts' }]),
  resolveToken: vi.fn(() => ({ symbols: [{ id: 's1', name: 'foo', file: 'a.ts', extra: 'dropped' }], files: ['a.ts'] })),
  ALL_REPOS: '__ALL_REPOS__',
}))
vi.mock('../../src/main/codeGraph', () => cg)

// Lumopolis: the world client is a stub that keeps the options index.ts built it with, so the
// wiring (head, snapshot, labelling call, token-proxy env) can be driven here without a utility process.
const world = vi.hoisted(() => ({
  opts: null as any,
  client: {
    get: vi.fn(async (_root: string) => null as unknown),
    compile: vi.fn(async (_root: string) => ({ projectKey: 'k' }) as unknown),
    relayout: vi.fn(async (_root: string) => ({ projectKey: 'k' }) as unknown),
    notifyChanged: vi.fn(),
    hasWorld: vi.fn(async (_root: string) => true),
    snapshotFromFiles: vi.fn(async (root: string) => ({ root, files: ['h.ts'], symbols: [], callEdges: [], fileImports: { 'h.ts': [] } }) as any),
    whenCompiled: vi.fn(async (_root: string) => {}),
    read: vi.fn(async (_root: string, _q: unknown) => ({ items: [], evidence: [] }) as unknown),
    onProgress: vi.fn(() => () => {}),
    onUpdated: vi.fn(() => () => {}),
    applySettings: vi.fn(),
    dispose: vi.fn(),
  },
  llm: vi.fn(async (_prompt: string) => 'labels' as string | null),
  makeWorldLlm: vi.fn(),
  cheapModelFor: vi.fn(() => 'haiku'),
  execCapture: vi.fn(async (_bin: string, _args: string[], _opts?: any) => ({ stdout: 'out', stderr: '' }) as any),
  runHeadless: vi.fn(async (_req: any, _deps?: any) => ({ ok: true }) as any),
  /** When set, stands in for the token proxy's launch env (otherwise the real getProxyEnv answers). */
  proxyEnv: null as null | ((...a: unknown[]) => Record<string, string> | null),
}))
vi.mock('../../src/main/headroomProxy/proxySupervisor', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/main/headroomProxy/proxySupervisor')>()
  return {
    ...orig,
    getProxyEnv: (...a: Parameters<typeof orig.getProxyEnv>) => (world.proxyEnv ? world.proxyEnv(...a) : orig.getProxyEnv(...a)),
  }
})
vi.mock('../../src/main/world/worldClient', () => ({
  createWorldClient: (_spawn: unknown, opts: unknown) => {
    world.opts = opts
    return world.client
  },
}))
/** The one source registry main makes, so a test can say what it holds without writing the user-data folder. */
const sourcesReg = vi.hoisted(() => ({ reg: null as null | import('../../src/main/world/sources').SourceRegistry }))
vi.mock('../../src/main/world/sources', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/main/world/sources')>()
  return {
    ...orig,
    createSourceRegistry: (...a: Parameters<typeof orig.createSourceRegistry>) => (sourcesReg.reg = orig.createSourceRegistry(...a)),
  }
})
vi.mock('../../src/main/world/label', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/world/label')>()),
  makeWorldLlm: (...a: unknown[]) => {
    world.makeWorldLlm(...a)
    return world.llm
  },
  cheapModelFor: world.cheapModelFor,
}))
// Where Claude is on this machine must not matter: the wiring is what is tested (tests/electron/binPath.test.ts has the search).
const claudeStart = vi.hoisted(() => vi.fn(async (name: string): Promise<{ bin: string; args: string[] } | null> => ({ bin: name, args: [] })))
vi.mock('../../src/main/binPath', async (original) => ({ ...(await original<typeof import('../../src/main/binPath')>()), programStart: claudeStart }))
vi.mock('../../src/main/procClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/procClient')>()),
  execCaptureOffThread: (bin: string, args: string[], opts?: unknown) => world.execCapture(bin, args, opts),
}))
vi.mock('../../src/main/headlessExec', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/headlessExec')>()),
  runHeadless: (req: unknown, deps?: unknown) => world.runHeadless(req, deps),
}))

const ledger = vi.hoisted(() => ({
  initMetrics: vi.fn(),
  recordMetric: vi.fn(),
  metricsSummary: vi.fn(() => ({ recalls: 1 })),
}))
vi.mock('../../src/main/metricsLedger', () => ledger)

const mneme = vi.hoisted(() => ({
  // memoryAnomalyLog
  initAnomalyLog: vi.fn(), getAnomalies: vi.fn(() => [{ e: 'anom' }]), anomalyCount: vi.fn(() => 3),
  // memoryIndexer
  stopIndexer: vi.fn(),
  nudgeIndexer: vi.fn(),
  // conversation / code ingest
  runConversationIngest: vi.fn(async () => ({ chunksWritten: 4, truncated: false })),
  runCodeIngest: vi.fn(async () => ({ filesIndexed: 2 })),
  discoverRepoFiles: vi.fn(() => ['a.ts']),
  repoListingNotes: vi.fn((): { nested: string[] } | null => null),
  // codeWatch
  ensureRepoWatch: vi.fn(), stopRepoWatches: vi.fn(), fsBackedWatchDeps: vi.fn(() => ({ watch: vi.fn() })),
  // brainIpc
  buildBrainArchive: vi.fn(() => Buffer.from('ZIPDATA')),
  mergeBrainArchive: vi.fn(() => ({ ok: true, memoriesImported: 5, edgesImported: 2, restored: ['competence'] })),
  realBrainFs: vi.fn(() => ({ read: vi.fn(), write: vi.fn(), sizeOrZero: vi.fn() })),
  // learning layer
  distillEpisode: vi.fn(async () => [{ content: 'lesson' }]),
  isHighValueEpisode: vi.fn(() => false),
  makeHeadlessDistiller: vi.fn(() => vi.fn()),
  onTaskComplete: vi.fn(async () => ({ fired: false, lessons: 0, written: [] })),
  onSessionEpisode: vi.fn(async () => ({ fired: true, lessons: 2, written: ['w1'] })),
  reflectSoloSession: vi.fn(async () => ({ fired: true, lessons: 2 })),
  readSessionTranscript: vi.fn(() => [{ role: 'user', text: 'hi' }]),
  initCompetence: vi.fn(), recordOutcome: vi.fn(),
  assessCompetence: vi.fn(() => ({ domain: 'termpolis', confidence: 0.4 })),
  competenceSummary: vi.fn(() => 'weak at flaky tests'),
  competenceRecords: vi.fn(() => [] as any[]),
  initIdentity: vi.fn(), identitySummary: vi.fn(() => 'I am the termpolis brain'),
  findGaps: vi.fn(() => [{ domain: 'gap' }]),
  curiosityPrompts: vi.fn(() => ['what breaks CI?']),
  runConsolidation: vi.fn(), runSummarization: vi.fn(async () => {}),
  runWeave: vi.fn(),
  poolLessons: vi.fn(() => [{ content: 'pooled', corroboration: 2 }]),
  toAgentLesson: vi.fn((m: any) => ({ ...(m.id ? { id: m.id } : {}), source: m.source, content: m.content })),
  detectConflictsNli: vi.fn(async () => [{
    a: { id: 'ca', source: 'claude', content: 'always X', extra: 'dropped' },
    b: { id: 'cb', source: 'codex', content: 'never X', extra: 'dropped' },
  }]),
  auditMemory: vi.fn(),
  initMemoryAudit: vi.fn(),
  proactiveQuery: vi.fn((t: string) => (t ? `signals:${t}` : '')),
  proactiveSignals: vi.fn((t: string) => (t ? [t] : [])),
  codeLocate: vi.fn(() => [{ file: 'a.ts', score: 1, why: [] }]),
}))
vi.mock('../../src/main/memoryAnomalyLog', () => ({
  initAnomalyLog: mneme.initAnomalyLog, getAnomalies: mneme.getAnomalies, anomalyCount: mneme.anomalyCount,
}))
vi.mock('../../src/main/memoryIndexer', () => ({ startIndexer: mockStartIndexer, stopIndexer: mneme.stopIndexer, nudgeIndexer: mneme.nudgeIndexer }))
// The transcript roots: accountsIpc.ts wires the registry's in, aiSessions:digest checks a path.
vi.mock('../../src/main/conversationIngest', () => ({
  runConversationIngest: mneme.runConversationIngest, setExtraTranscriptRoots: vi.fn(), isInTranscriptRoot: vi.fn(() => false),
}))
// The rest of codeIngest is the real one: the real code graph (WP6 W4-4's end-to-end test) reads files through it.
vi.mock('../../src/main/codeIngest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/codeIngest')>()),
  runCodeIngest: mneme.runCodeIngest, discoverRepoFiles: mneme.discoverRepoFiles, repoListingNotes: mneme.repoListingNotes,
}))
vi.mock('../../src/main/codeWatch', () => ({
  ensureRepoWatch: mneme.ensureRepoWatch, stopRepoWatches: mneme.stopRepoWatches, fsBackedWatchDeps: mneme.fsBackedWatchDeps,
}))
vi.mock('../../src/main/brainIpc', () => ({
  buildBrainArchive: mneme.buildBrainArchive, mergeBrainArchive: mneme.mergeBrainArchive, realBrainFs: mneme.realBrainFs,
}))
// The sentence rules stay REAL: the lesson rechecks in the indexer pass judge stored lessons with them, and a
// stubbed splitSentences would make every one of those throw (into a catch that hides it).
vi.mock('../../src/main/mnemeReflect', async () => ({
  ...(await vi.importActual<typeof import('../../src/main/mnemeReflect')>('../../src/main/mnemeReflect')),
  distillEpisode: mneme.distillEpisode, isHighValueEpisode: mneme.isHighValueEpisode,
}))
vi.mock('../../src/main/mnemeDistiller', () => ({ makeHeadlessDistiller: mneme.makeHeadlessDistiller }))
vi.mock('../../src/main/mnemeReflex', () => ({ onTaskComplete: mneme.onTaskComplete, onSessionEpisode: mneme.onSessionEpisode }))
vi.mock('../../src/main/mnemeSession', () => ({ reflectSoloSession: mneme.reflectSoloSession }))
vi.mock('../../src/main/liveTranscript', () => ({ readSessionTranscript: mneme.readSessionTranscript }))
vi.mock('../../src/main/mnemeCompetence', () => ({
  initCompetence: mneme.initCompetence, recordOutcome: mneme.recordOutcome,
  assessCompetence: mneme.assessCompetence, competenceSummary: mneme.competenceSummary,
  competenceRecords: mneme.competenceRecords,
}))
vi.mock('../../src/main/mnemeIdentity', () => ({ initIdentity: mneme.initIdentity, identitySummary: mneme.identitySummary }))
vi.mock('../../src/main/mnemeCuriosity', () => ({ findGaps: mneme.findGaps, curiosityPrompts: mneme.curiosityPrompts }))
vi.mock('../../src/main/mnemeConsolidateRun', () => ({ runConsolidation: mneme.runConsolidation, runSummarization: mneme.runSummarization }))
// Claude Code's saved notes (1.55.0): the pass, the undo and the status are spies, so this suite tests the WIRING in
// index.ts (when the pass runs, what it is handed, how the settings IPC answers). The module's own behaviour is in
// claudeNotesIngest*.test.ts; the real file, manifest and noteRoots stay real.
const notesMock = vi.hoisted(() => ({
  runClaudeNotesIngest: vi.fn(async (_deps?: any) => ({ chunksWritten: 0, truncated: false })),
  removeImportedNotes: vi.fn(async (_deps?: any) => ({ removed: 2, failed: 0 })),
  finishQueuedRemovals: vi.fn(async (_deps?: any) => ({ removed: 0, failed: 0 })),
  // "Clear memory" runs the store's clear inside it; the real one is in claudeNotesIngest.test.ts. This spy runs the clear as it does.
  clearNotesRecord: vi.fn(async (_deps: any, clear: () => Promise<unknown>) => { await clear() }),
  notesStatus: vi.fn((_io?: any) => ({ notes: 3, chunks: 4, projects: 2, lastAt: 1700000000000, noProject: 0, secretsRedacted: 0, pending: 0 })),
}))
vi.mock('../../src/main/claudeNotesIngest', async () => ({
  ...(await vi.importActual<typeof import('../../src/main/claudeNotesIngest')>('../../src/main/claudeNotesIngest')),
  runClaudeNotesIngest: notesMock.runClaudeNotesIngest,
  removeImportedNotes: notesMock.removeImportedNotes,
  finishQueuedRemovals: notesMock.finishQueuedRemovals,
  clearNotesRecord: notesMock.clearNotesRecord,
  notesStatus: notesMock.notesStatus,
}))
// The saved-notes import waits for a yes (isAgentIntegrationGranted), not for the broader "connected" that an install an older
// version connected, and nobody has asked, also has. This file runs the real module against a mocked fs, where no ledger exists:
// this lets a test say what the ledger would, and leaves everything else to the real module.
const integration = vi.hoisted(() => ({ granted: undefined as boolean | undefined }))
vi.mock('../../src/main/agentIntegrationManager', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/agentIntegrationManager')>()
  return {
    ...real,
    isAgentIntegrationGranted: (...a: Parameters<typeof real.isAgentIntegrationGranted>) => integration.granted ?? real.isAgentIntegrationGranted(...a),
    isAgentIntegrationGrantedAsync: async (...a: Parameters<typeof real.isAgentIntegrationGrantedAsync>) => integration.granted ?? real.isAgentIntegrationGrantedAsync(...a),
  }
})
// A commit has to land for an outcome to be charged back to the memories recalled for it ("recall noting" below). git is a
// spy that answers with nothing, so the commit shield sees an empty staged diff and the commit itself succeeds; no process runs.
const gitMock = vi.hoisted(() => ({ safeGitAsync: vi.fn(async (_args?: string[], _opts?: unknown) => '') }))
vi.mock('../../src/main/gitCommand', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/gitCommand')>()),
  safeGitAsync: gitMock.safeGitAsync,
}))
// WEAVE_NEIGHBOUR_K is a real export index.ts now reads (so the k it pre-fetches neighbours with
// cannot drift from the k runWeave uses). Omitting it here makes vitest's mock proxy THROW on access
// — inside the weave's best-effort catch, so the whole pass would silently do nothing.
vi.mock('../../src/main/mnemeWeave', () => ({ runWeave: mneme.runWeave, WEAVE_NEIGHBOUR_K: 6 }))
vi.mock('../../src/main/mnemeSociety', async () => {
  // poolLessons is stubbed (this suite tests the WIRING, not the pooling maths), but the word
  // scorer stays REAL — the vector-less fallback is the behaviour under test here, and a stubbed
  // similarity would prove nothing about it.
  const real = await vi.importActual<typeof import('../../src/main/mnemeSociety')>('../../src/main/mnemeSociety')
  return { ...real, poolLessons: mneme.poolLessons, toAgentLesson: mneme.toAgentLesson }
})
vi.mock('../../src/main/nliContradict', () => ({ detectConflictsNli: mneme.detectConflictsNli }))
// The record of what memory did: its size and clearing it (Settings > Memory & Learning > Activity record). Main hands both the
// app-data folder; the real functions are in memoryAudit.test.ts.
const auditRecord = vi.hoisted(() => ({
  size: vi.fn((_dir: string) => ({ files: 2, bytes: 10 })),
  clear: vi.fn((_dir: string) => ({ removed: 2, failed: 0 })),
}))
vi.mock('../../src/main/memoryAudit', () => ({
  auditMemory: mneme.auditMemory,
  initMemoryAudit: mneme.initMemoryAudit,
  memoryAuditSize: auditRecord.size,
  clearMemoryAudit: auditRecord.clear,
}))
vi.mock('../../src/main/mnemeRetrieval', () => ({ proactiveQuery: mneme.proactiveQuery, proactiveSignals: mneme.proactiveSignals }))
vi.mock('../../src/main/codeLocate', () => ({ codeLocate: mneme.codeLocate }))

// mnemePrimerAugment is REAL on purpose: memoryPrimer's contract is that the brain's
// self-competence / curiosity / identity actually land in the primer it hands the agent.

function invoke(channel: string, ...args: any[]) {
  const handler = ipcHandlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  return handler({}, ...args)
}

/** The MCP tool handler object index.ts hands to startMcpServer (memory_* / code_* tools). */
let mcp: any
/** The idle-indexer options (run / fastRun) index.ts hands to startIndexer. */
let indexer: any
/** The agent-event subscriber index.ts registers on the event bus. */
let eventFeed: Function

// index.ts registers these ONCE at startup, so they are captured here rather than
// read from mock.calls (which every test's clearAllMocks() wipes).
let recalls: typeof import('../../src/main/recallLedger')
let recheckModule: typeof import('../../src/main/mnemeLessonRecheck')
/** What index.ts told the audit at startup, captured for the same reason. */
let auditInit: unknown[] | undefined
/** The quit handler index.ts registers at startup: it tears the module down, so only the LAST describe of this file fires it. */
let onBeforeQuit: (() => void) | undefined
/** How often index.ts told the world host the settings during startup (they load off the main thread). */
let settingsAppliedAtStart = 0
/** index.ts's 'startup:painted' listener (the renderer's first frame), captured for the same reason. */
let onStartupPainted: ((e: unknown, report: unknown) => void) | undefined
/** The window's taskbar busy bar and the page listeners index.ts set when it made the window, captured for the same reason. */
let busyAtStart: unknown[][] = []
let pageOnce: [string, () => void][] = []

beforeAll(async () => {
  vi.resetModules()
  // userData here is the shared temp folder: a world-settings.json left by an earlier run (its last
  // queued write can land after a test changed the agent) must not seed this one.
  await require('fs/promises').rm(require('path').join(USER_DATA, 'world-settings.json'), { force: true })
  await import('../../src/main/index')
  auditInit = mneme.initMemoryAudit.mock.calls[0]
  onBeforeQuit = ((await import('electron')) as any).app.on.mock.calls.find((c: unknown[]) => c[0] === 'before-quit')?.[1]
  onStartupPainted = ((await import('electron')) as any).ipcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'startup:painted')?.[1]
  busyAtStart = mockMainWindow.setProgressBar.mock.calls.slice()
  pageOnce = (mockWebContents.once.mock.calls as unknown as [string, () => void][]).slice()
  // Same post-reset registry index.ts loaded from — a statically imported ledger would be a
  // different module object holding a different Map.
  recalls = await import('../../src/main/recallLedger')
  // The recheck markers remember what the disk said at the first look of a launch; each test here is a new launch.
  recheckModule = await import('../../src/main/mnemeLessonRecheck')
  await new Promise((resolve) => setTimeout(resolve, 50))
  // The settings file is read off the main thread; on a busy machine that takes longer than the 50 ms above. Wait
  // for the read itself (up to 5 s), so a slow disk is never mistaken for a host that was not told; a host never
  // told still fails the test below with 0.
  await vi.waitFor(() => { if (world.client.applySettings.mock.calls.length === 0) throw new Error('settings not applied yet') }, { timeout: 5000, interval: 10 }).catch(() => undefined)
  settingsAppliedAtStart = world.client.applySettings.mock.calls.length
  mcp = mockStartMcpServer.mock.calls[0]?.[0]
  indexer = mockStartIndexer.mock.calls[0]?.[0]

  // The sensitive-file watcher subscribes to the same bus (and gets in first), so pick
  // index.ts's own live-feed subscriber by what only it does: forward to the renderer.
  for (const [cb] of mockSubscribeEvents.mock.calls as [Function][]) {
    mockWebContents.send.mockClear()
    try { cb({ kind: 'probe', summary: '' }) } catch { /* not the one */ }
    if (mockWebContents.send.mock.calls.some((c) => c[0] === 'agentActivity:event')) {
      eventFeed = cb
      break
    }
  }
  mockWebContents.send.mockClear()
})

it('registers the memory brain with the MCP server, the indexer and the event bus', () => {
  expect(mcp).toBeTruthy()
  expect(indexer).toBeTruthy()
  expect(typeof eventFeed).toBe('function')
})

// The events about what agents recalled and were injected are raised in main, so main's copy of the audit has
// to be pointed at the data folder, as its own writer (the memory host keeps the other file).
it('starts the main process\'s side of the memory audit at launch, in the user-data folder, as the main writer', () => {
  expect(auditInit).toEqual([USER_DATA, 'main'])
})

beforeEach(() => {
  recheckModule._resetRecheckMarkersForTests()
  vi.clearAllMocks()
  // Re-arm the defaults vi.clearAllMocks() strips (it clears implementations set via
  // the vi.fn(impl) constructor form only for *Once* impls, but resets call history —
  // re-stating the ones tests rely on keeps every test independent of ordering).
  mem.memoryWrite.mockImplementation(async (i: any) => ({ id: 'm1', memoryType: 'semantic', ...i }))
  mem.memorySearch.mockResolvedValue([])
  mem.memoryList.mockReturnValue([{ id: 'l1' }])
  mem.memoryCount.mockReturnValue(42)
  mem.memoryStats.mockReturnValue({ total: 7 })
  mem.memoryDashboardStats.mockReturnValue({ total: 7, byType: {} })
  mem.memoryGraphSample.mockReturnValue({ nodes: [{ id: 'n1' }], edges: [] })
  mem.memoryRecentActivity.mockReturnValue([{ day: '2026-07-12', count: 3 }])
  mem.embeddingsReady.mockReturnValue(true)
  mem.memorySourceById.mockReturnValue('claude')
  mem.normalizeProjectSlug.mockImplementation((p: string) => (p || '').split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() || '')
  mem.memoryLessons.mockReturnValue([])
  mem.searchArchive.mockReturnValue([{ id: 'a1' }])
  mem.symbolHistory.mockReturnValue([{ id: 'h1', content: 'hist', importance: 0.5, ts: 1, memoryType: 'procedural' }])
  mem.entityDedupHash.mockImplementation((n: string, key?: string) => `edh:${n}:${key ?? ''}`)
  mem.projectKeyOf.mockImplementation((p: string) => `pk:${p}`)
  mem.memoryRelated.mockReturnValue([{ id: 'r1' }])
  mem.memoryGraphQuery.mockReturnValue({ nodes: [], edges: [] })
  mem.memoryFeedback.mockReturnValue({ ok: true })
  mem.consolidationCandidates.mockReturnValue([{ id: 'c1' }])
  mem.consolidationSimOf.mockReturnValue(() => 0.9)
  mem.weaveCandidates.mockReturnValue([{ id: 'w1' }])
  mem.weaveNeighbours.mockReturnValue([{ id: 'w2' }])
  graph.graphRelationStats.mockReturnValue({})
  graph.graphStats.mockReturnValue({ nodes: 0, edges: 0 })
  primer.buildContextPrimer.mockResolvedValue(null)
  cg.buildCodeGraph.mockResolvedValue({ symbols: 12, edges: 5 })
  cg.exploreOrWaiting.mockReturnValue({ symbols: [] })
  cg.codeCallers.mockReturnValue([{ name: 'caller' }])
  cg.codeCallees.mockReturnValue([{ name: 'callee' }])
  cg.codeImpact.mockReturnValue([{ name: 'a' }, { name: 'b' }])
  cg.codeSymbols.mockReturnValue([{ name: 'sym' }])
  cg.codeGraphStats.mockReturnValue({ symbols: 3, edges: 1 })
  cg.graphKeyForRoot.mockImplementation((r: string) => `key:${r}`)
  cg.activateAfter.mockImplementation((_root: string) => vi.fn(async () => {}))
  cg.oneFolder.mockReset().mockImplementation(async () => false)
  cg.resolveCodeRefs.mockReturnValue([{ symbol: 'foo', file: 'a.ts' }])
  cg.resolveToken.mockReturnValue({ symbols: [{ id: 's1', name: 'foo', file: 'a.ts', extra: 'dropped' }], files: ['a.ts'] })
  ledger.metricsSummary.mockReturnValue({ recalls: 1 })
  mneme.getAnomalies.mockReturnValue([{ e: 'anom' }])
  mneme.anomalyCount.mockReturnValue(3)
  mneme.runConversationIngest.mockResolvedValue({ chunksWritten: 4, truncated: false })
  mneme.runCodeIngest.mockResolvedValue({ filesIndexed: 2 })
  mneme.discoverRepoFiles.mockReturnValue(['a.ts'])
  mneme.buildBrainArchive.mockReturnValue(Buffer.from('ZIPDATA'))
  mneme.mergeBrainArchive.mockReturnValue({ ok: true, memoriesImported: 5, edgesImported: 2, restored: ['competence'] })
  mneme.realBrainFs.mockReturnValue({ read: vi.fn(), write: vi.fn(), sizeOrZero: vi.fn() })
  mneme.distillEpisode.mockResolvedValue([{ content: 'lesson' }])
  mneme.isHighValueEpisode.mockReturnValue(false)
  mneme.onSessionEpisode.mockResolvedValue({ fired: true, lessons: 2, written: ['w1'] })
  mneme.reflectSoloSession.mockResolvedValue({ fired: true, lessons: 2 })
  mneme.readSessionTranscript.mockReturnValue([{ role: 'user', text: 'hi' }])
  mneme.assessCompetence.mockReturnValue({ domain: 'termpolis', confidence: 0.4 })
  mneme.competenceSummary.mockReturnValue('weak at flaky tests')
  mneme.competenceRecords.mockReturnValue([])
  mneme.identitySummary.mockReturnValue('I am the termpolis brain')
  mneme.findGaps.mockReturnValue([{ domain: 'gap' }])
  mneme.curiosityPrompts.mockReturnValue(['what breaks CI?'])
  mneme.poolLessons.mockReturnValue([{ content: 'pooled', corroboration: 2 }])
  mneme.toAgentLesson.mockImplementation((m: any) => ({ ...(m.id ? { id: m.id } : {}), source: m.source, content: m.content }))
  mneme.detectConflictsNli.mockResolvedValue([{
    a: { id: 'ca', source: 'claude', content: 'always X', extra: 'dropped' },
    b: { id: 'cb', source: 'codex', content: 'never X', extra: 'dropped' },
  }])
  mneme.proactiveQuery.mockImplementation((t: string) => (t ? `signals:${t}` : ''))
  mneme.proactiveSignals.mockImplementation((t: string) => (t ? [t] : []))
  mneme.codeLocate.mockReturnValue([{ file: 'a.ts', score: 1, why: [] }])
  mneme.runSummarization.mockResolvedValue(undefined)
  fsMock.readFileSync.mockReturnValue('{}')
  fsMock.readdirSync.mockReturnValue([])
  fsMock.existsSync.mockReturnValue(false)
  fsMock.promises.access.mockImplementation(async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })
  fsMock.statSync.mockReturnValue({ mtimeMs: Date.now(), size: 0, isDirectory: () => false, isFile: () => true })
  fsMock.writeFileSync.mockImplementation(() => {})
  fsMock.unlinkSync.mockImplementation(() => {})
  fsMock.mkdirSync.mockImplementation(() => {})
})

const metricsOfType = (t: string) => ledger.recordMetric.mock.calls.map((c) => c[0]).filter((m: any) => m.t === t)

// ===========================================================================
// memory:write
// ===========================================================================

/** The text of a recheck marker as it landed: written whole to a temp file beside it, then renamed onto it (markerFs). */
function markerLanded(file: string): string | undefined {
  const tmp = fsMock.promises.rename.mock.calls.map((c) => c as unknown[]).find((c) => c[1] === file)?.[0]
  const wrote = fsMock.promises.writeFile.mock.calls.map((c) => c as unknown[]).find((c) => c[0] === tmp)
  return wrote === undefined ? undefined : String(wrote[1])
}

describe('memory:write', () => {
  it('writes the entry and returns it', async () => {
    mem.memoryWrite.mockResolvedValueOnce({ id: 'e9', memoryType: 'procedural' })
    const r = await invoke('memory:write', { agentId: 'claude', kind: 'lesson', content: 'x', tags: ['t'], taskId: 'task-1' })
    expect(r).toEqual({ success: true, data: { id: 'e9', memoryType: 'procedural' } })
    expect(mem.memoryWrite).toHaveBeenCalledWith({
      agentId: 'claude', kind: 'lesson', content: 'x', tags: ['t'], taskId: 'task-1',
    })
  })

  it('defaults a missing kind to "note" rather than writing undefined', async () => {
    await invoke('memory:write', { agentId: 'a', kind: '', content: 'c' })
    expect(mem.memoryWrite).toHaveBeenCalledWith(expect.objectContaining({ kind: 'note' }))
  })

  it('records a successful write in the metrics ledger, carrying the memoryType', async () => {
    mem.memoryWrite.mockResolvedValueOnce({ id: 'e1', memoryType: 'episodic' })
    await invoke('memory:write', { agentId: 'a', kind: 'note', content: 'c' })
    expect(metricsOfType('write')).toEqual([expect.objectContaining({ ok: true, memoryType: 'episodic' })])
  })

  it('returns {success:false} AND records a failed write when the store throws', async () => {
    mem.memoryWrite.mockRejectedValueOnce(new Error('disk full'))
    const r = await invoke('memory:write', { agentId: 'a', kind: 'note', content: 'c' })
    expect(r).toEqual({ success: false, error: 'disk full' })
    expect(metricsOfType('write')).toEqual([expect.objectContaining({ ok: false })])
  })

  it('still returns the entry when the metrics ledger itself throws (metrics are best-effort)', async () => {
    ledger.recordMetric.mockImplementationOnce(() => { throw new Error('ledger down') })
    const r = await invoke('memory:write', { agentId: 'a', kind: 'note', content: 'c' })
    expect(r.success).toBe(true)
    expect(r.data.id).toBe('m1')
  })
})

// ===========================================================================
// memory:search
// ===========================================================================
// 1.63.3: a store that answers as the real one does for a query naming a handoff id (swarmMemoryNamedId.test.ts pins it):
// the named note at score 1 first only when the search asks for named ids, then the transcript line that quotes the id.
const NAMED_NOTE = 'mem-1764000000000-7-abcdef'
function namedStore(o: { namedIds?: boolean; limit?: number }): Array<{ id: string; score: number; kind: string; agentId: string; content: string }> {
  const echo = { id: 'echo', score: 0.9, kind: 'message', agentId: 'claude-history', content: `assistant: ${NAMED_NOTE}` }
  const note = { id: NAMED_NOTE, score: 1, kind: 'note', agentId: 'term-1', content: 'Handoff. Next step: run the unit tests.' }
  return (o.namedIds ? [note, echo] : [echo]).slice(0, o.limit ?? 10)
}

describe('memory:search', () => {
  it('forwards every filter and returns the hits', async () => {
    mem.memorySearch.mockResolvedValueOnce([{ id: 'h1', score: 0.9 }])
    const r = await invoke('memory:search', { query: 'flaky test', limit: 3, agentId: 'codex', kind: 'lesson', taskId: 't1' })
    expect(r).toEqual({ success: true, data: [{ id: 'h1', score: 0.9 }] })
    expect(mem.memorySearch).toHaveBeenCalledWith({
      query: 'flaky test', limit: 3, agentId: 'codex', kind: 'lesson', taskId: 't1', namedIds: true, lane: 'interactive',
    })
  })

  // 1.63.3 round 2: the Memory panel's search is one of the two doors that look a named memory id up (swarmMemory.ts).
  // The store below answers as the real store does (swarmMemoryNamedId.test.ts): the named note at score 1 comes first only
  // when the search asks for it; without that, only the transcript line that quotes the id matches.
  it('a memory id typed into the Memory panel finds that memory first, at score 1 (1.63.3)', async () => {
    mem.memorySearch.mockImplementation(async (o: any) => namedStore(o))
    const r = await invoke('memory:search', { query: NAMED_NOTE })
    expect(r.success).toBe(true)
    expect(r.data[0]).toMatchObject({ id: NAMED_NOTE, score: 1 })
  })

  it('rides the interactive lane: a person is waiting on a search from the UI (WPA fix I5)', async () => {
    mem.memorySearch.mockResolvedValueOnce([])
    await invoke('memory:search', { query: 'q' })
    expect(mem.memorySearch).toHaveBeenCalledTimes(1)
    expect(mem.memorySearch.mock.calls[0][0]).toMatchObject({ lane: 'interactive' })
  })

  it('records a recall metric carrying the hit count and top score', async () => {
    mem.memorySearch.mockResolvedValueOnce([{ id: 'h1', score: 0.81 }, { id: 'h2', score: 0.4 }])
    await invoke('memory:search', { query: 'q' })
    expect(metricsOfType('recall')).toEqual([expect.objectContaining({ hits: 2, topScore: 0.81 })])
  })

  it('records topScore 0 — not undefined — when nothing was recalled', async () => {
    mem.memorySearch.mockResolvedValueOnce([])
    await invoke('memory:search', { query: 'nothing matches' })
    expect(metricsOfType('recall')).toEqual([expect.objectContaining({ hits: 0, topScore: 0 })])
  })

  it('records embedder availability alongside the recall', async () => {
    mem.embeddingsReady.mockReturnValue(false)
    await invoke('memory:search', { query: 'q' })
    expect(metricsOfType('embed')).toEqual([expect.objectContaining({ available: false })])
    mem.embeddingsReady.mockReturnValue(true)
  })

  // FIXED in v1.25.6. `path` was hardcoded to 'vector', so a UI search that had fallen back to
  // keyword (embedder down) was still booked as a VECTOR recall. The Memory dashboard exists to
  // PROVE the brain works — a proof dashboard that flatters itself is worse than no dashboard.
  it('books a keyword fallback as keyword, not as a vector recall', async () => {
    mem.embeddingsReady.mockReturnValue(false)
    await invoke('memory:search', { query: 'q' })
    expect(metricsOfType('recall')).toEqual([expect.objectContaining({ path: 'keyword' })])
    mem.embeddingsReady.mockReturnValue(true)
  })

  it('books a real vector recall as vector', async () => {
    mem.embeddingsReady.mockReturnValue(true)
    await invoke('memory:search', { query: 'q' })
    expect(metricsOfType('recall')).toEqual([expect.objectContaining({ path: 'vector' })])
  })

  it('the recall and embed metrics can never disagree about the embedder', async () => {
    // They describe the same moment. Reading embeddingsReady() twice allowed them to contradict.
    mem.embeddingsReady.mockReturnValue(false)
    await invoke('memory:search', { query: 'q' })
    expect(metricsOfType('recall')[0]).toMatchObject({ path: 'keyword' })
    expect(metricsOfType('embed')[0]).toMatchObject({ available: false })
    mem.embeddingsReady.mockReturnValue(true)
  })

  it('degrades to {success:false,error} when the search throws', async () => {
    mem.memorySearch.mockRejectedValueOnce(new Error('index corrupt'))
    expect(await invoke('memory:search', { query: 'q' })).toEqual({ success: false, error: 'index corrupt' })
  })
})

// ===========================================================================
// memory:list / count / clear / stats
// ===========================================================================
describe('memory:list', () => {
  it('forwards limit / agentId / kind / since', async () => {
    const r = await invoke('memory:list', { limit: 5, agentId: 'a', kind: 'fact', since: 123 })
    expect(r).toEqual({ success: true, data: [{ id: 'l1' }] })
    expect(mem.memoryList).toHaveBeenCalledWith({ limit: 5, agentId: 'a', kind: 'fact', since: 123 })
  })

  it('tolerates being called with no options at all', async () => {
    const r = await invoke('memory:list')
    expect(r.success).toBe(true)
    expect(mem.memoryList).toHaveBeenCalledWith({ limit: undefined, agentId: undefined, kind: undefined, since: undefined })
  })

  it('degrades to {success:false,error} when the store throws', async () => {
    mem.memoryList.mockImplementationOnce(() => { throw new Error('bad since') })
    expect(await invoke('memory:list', { since: NaN })).toEqual({ success: false, error: 'bad since' })
  })
})

// Memory ▸ This week and the memory tour
describe('memory:activity / memory:release-supersedes / memory:delete', () => {
  it('memory:activity forwards sinceMs, and drops anything that is not a number', async () => {
    const r = await invoke('memory:activity', { sinceMs: 123 })
    expect(r.success).toBe(true)
    expect(r.data.counts.replaced).toBe(0)
    expect(mem.memoryActivity).toHaveBeenLastCalledWith({ sinceMs: 123 })
    await invoke('memory:activity')
    expect(mem.memoryActivity).toHaveBeenLastCalledWith({})
    await invoke('memory:activity', null)
    expect(mem.memoryActivity).toHaveBeenLastCalledWith({})
    await invoke('memory:activity', { sinceMs: 'soon' })
    expect(mem.memoryActivity).toHaveBeenLastCalledWith({})
  })

  it('memory:activity degrades to {success:false,error} when the host fails', async () => {
    mem.memoryActivity.mockRejectedValueOnce(new Error('host gone'))
    expect(await invoke('memory:activity', {})).toEqual({ success: false, error: 'host gone' })
  })

  it('memory:release-supersedes releases by the newer id and returns how many came back', async () => {
    mem.memoryReleaseSupersedes.mockResolvedValueOnce(2)
    expect(await invoke('memory:release-supersedes', 'n1')).toEqual({ success: true, data: 2 })
    expect(mem.memoryReleaseSupersedes).toHaveBeenLastCalledWith('n1')
    expect((await invoke('memory:release-supersedes', '')).success).toBe(false)
    expect((await invoke('memory:release-supersedes', 42)).success).toBe(false)
    mem.memoryReleaseSupersedes.mockRejectedValueOnce(new Error('locked'))
    expect(await invoke('memory:release-supersedes', 'n1')).toEqual({ success: false, error: 'locked' })
  })

  it('memory:delete deletes by id and refuses a missing id', async () => {
    expect((await invoke('memory:delete', 'm1')).success).toBe(true)
    expect(mem.memoryDelete).toHaveBeenLastCalledWith('m1', { keepContentHash: true })
    expect(await invoke('memory:delete', '')).toEqual({ success: false, error: 'id required' })
    expect((await invoke('memory:delete', undefined)).success).toBe(false)
    mem.memoryDelete.mockRejectedValueOnce(new Error('read-only'))
    expect(await invoke('memory:delete', 'm1')).toEqual({ success: false, error: 'read-only' })
  })
})

describe('memory:count / memory:clear / memory:stats', () => {
  it('count returns the store count', async () => {
    expect(await invoke('memory:count')).toEqual({ success: true, data: 42 })
  })

  it('clear wipes the store and returns success with no payload', async () => {
    const r = await invoke('memory:clear')
    expect(mem.memoryClear).toHaveBeenCalledTimes(1)
    expect(r).toEqual({ success: true, data: undefined })
  })

  // The store's clear goes through the saved-notes record, so Settings stops counting notes that were in the store it just emptied.
  // It runs the clear itself (inside the turn-taking that keeps a pass from writing meanwhile), and hands over the manifest only.
  it('clear runs through the saved-notes record, so that Settings does not go on counting notes that are gone', async () => {
    notesMock.clearNotesRecord.mockClear()
    mem.memoryClear.mockClear()
    await invoke('memory:clear')
    expect(notesMock.clearNotesRecord).toHaveBeenCalledTimes(1)
    const [deps] = notesMock.clearNotesRecord.mock.calls[0] as unknown as [{ manifest: { read: unknown; write: unknown } }]
    expect(typeof deps.manifest.read).toBe('function')
    expect(typeof deps.manifest.write).toBe('function')
    expect(mem.memoryClear).toHaveBeenCalledTimes(1)
  })

  // Settings > Memory & Learning > Activity record asks main how big the record of what memory did is, and to clear it. Both work on
  // the app-data folder main holds, never on anything the renderer sends.
  it('serves the activity record on the app-data folder, whatever the renderer sends along', async () => {
    auditRecord.size.mockClear()
    auditRecord.clear.mockClear()
    expect(await invoke('memory:audit-size', { dir: 'C:\\elsewhere' })).toEqual({ success: true, data: { files: 2, bytes: 10 } })
    expect(auditRecord.size).toHaveBeenCalledWith(USER_DATA)
    expect(await invoke('memory:audit-clear', { dir: 'C:\\elsewhere' })).toEqual({ success: true, data: { removed: 2, failed: 0 } })
    expect(auditRecord.clear).toHaveBeenCalledWith(USER_DATA)
  })

  // The manifest it hands over has to be the one the passes keep (<userData>/claude-notes-manifest.json): a stand-in would leave
  // Settings counting notes that are gone, and no other test would notice. `fs` is a spy in this file, so what it saw is the proof.
  it('hands the record over as the one file the passes keep, in the user data folder', async () => {
    notesMock.clearNotesRecord.mockClear()
    await invoke('memory:clear')
    const [deps] = notesMock.clearNotesRecord.mock.calls[0] as unknown as [{ manifest: { read: () => Promise<string | null>; write: (text: string) => Promise<void> } }]
    const file = path.join(USER_DATA, NOTES_MANIFEST_FILE)
    fsMock.promises.readFile.mockClear()
    fsMock.promises.writeFile.mockClear()
    await deps.manifest.read()
    expect(fsMock.promises.readFile.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual([file])
    await deps.manifest.write('{"version":1}')
    const written = fsMock.promises.writeFile.mock.calls.map((c: unknown[]) => String(c[0]))
    expect(written).toHaveLength(1)
    expect(written[0].startsWith(file)).toBe(true) // the atomic write goes through a temporary file beside it, then renames onto it
    expect(String((fsMock.promises.rename.mock.calls.at(-1) as unknown[] | undefined)?.[1])).toBe(file)
  })

  it('clear that the store refuses (locked) is reported and the record is left as it was', async () => {
    mem.memoryClear.mockRejectedValueOnce(new Error('memory is locked'))
    expect(await invoke('memory:clear')).toEqual({ success: false, error: 'memory is locked' })
  })

  it('stats returns the store stats, plus what the last Weave pass drew', async () => {
    // `weave: null` is the honest answer before the indexer has run a pass, and it is a distinct
    // answer from "ran and minted nothing" — which is the whole reason B2 surfaces it.
    expect(await invoke('memory:stats')).toEqual({ success: true, data: { total: 7, weave: null } })
  })
})

// ===========================================================================
// memory:metrics — the Memory & Learning dashboard's proof numbers
// ===========================================================================
describe('memory:metrics', () => {
  // The graph lives in the MEMORY PROCESS, with the store. Read it from the in-main module and you
  // get an honest report on an empty singleton: "Connections mapped: 0 — 0 nodes, 0 relation types",
  // drawn over a 4.4 MB memory-graph.jsonl the child is still appending to. That shipped in v1.26.0.
  it('reads the graph from the memory process, not the in-main module', async () => {
    const r = await invoke('memory:metrics')
    expect(mem.graphStats).toHaveBeenCalled()
    expect(mem.graphRelationStats).toHaveBeenCalled()
    expect(r.data.graph).toEqual({ nodes: 5, edges: 9, byRelation: { explains: 2, follows: 1 } })
  })

  // The failure mode this handler's OWN comment warns about, one line above the bug: an un-awaited
  // proxy call sits in the payload as a Promise. `gs.nodes` is then undefined and byRelation
  // structured-clones to {} — a dashboard reporting an empty brain, with nothing thrown anywhere.
  it('AWAITS the graph reads — a Promise in the payload is an empty dashboard', async () => {
    const r = await invoke('memory:metrics')
    expect(typeof r.data.graph.nodes).toBe('number')
    expect(typeof r.data.graph.edges).toBe('number')
    expect(r.data.graph.byRelation).not.toBeInstanceOf(Promise)
    expect(Object.keys(r.data.graph.byRelation)).not.toEqual([])
  })

  // The dashboard is read on demand (tab open / Refresh), never on a timer — so the one thing this
  // must never do is build a throwaway copy of the whole edge set to count it. Counting happens in
  // the child now, in place, and only the tallies cross the wire.
  it('counts relations without shipping the edge set across the process boundary', async () => {
    const r = await invoke('memory:metrics')
    expect(mem.graphRelationStats).toHaveBeenCalled()
    expect(r.data.graph).not.toHaveProperty('edgeList')
    expect((mem as Record<string, unknown>).getAllEdges).toBeUndefined()
  })

  it('surfaces the STRUCTURAL code graph across all repos — a separate store from the memory graph', async () => {
    const r = await invoke('memory:metrics')
    expect(r.data.codeGraph).toEqual({ symbols: 9, edges: 4 }) // allCodeGraphStats: every repo, a graph per event-loop turn
    expect(r.data.store).toEqual({ total: 7, byType: {} })
    expect(r.data.ledger).toEqual({ recalls: 1, embedUp: true }) // embedUp is the LIVE embedder probe, added by the handler
    expect(r.data.recentActivity).toEqual([{ day: '2026-07-12', count: 3 }])
    expect(mem.memoryRecentActivity).toHaveBeenCalledWith(14)
  })

  it('reports the LIVE embedder state on the tile, not a stale historical embedUp (v1.27.5)', async () => {
    // The field bug: after an upgrade the ledger's last recorded embed event was a stale `false`, so
    // the tile read "down — keyword fallback" over a brain that was actually serving semantic hits.
    // The handler now overrides embedUp with a fresh embeddingsReady() probe; the historical window
    // (embedRecentUp/Total) is left untouched.
    ledger.metricsSummary.mockReturnValue({ recalls: 20, embedUp: false, embedRecentUp: 12, embedRecentTotal: 20 })
    mem.embeddingsReady.mockReturnValue(true) // the embedder is actually UP right now
    const r = await invoke('memory:metrics')
    expect(r.data.ledger.embedUp).toBe(true)       // live truth wins over the stale last event
    expect(r.data.ledger.embedRecentUp).toBe(12)   // ...but the historical window is preserved
    expect(mem.embeddingsReady).toHaveBeenCalled()
  })

  it('returns the 8 busiest competence domains, most-attempted first, and only the display fields', async () => {
    const records = Array.from({ length: 9 }, (_, i) => ({
      domain: `d${i}`, attempts: i, confidence: 0.5, secret: 'not-for-the-ui',
    }))
    mneme.competenceRecords.mockReturnValueOnce(records)
    const r = await invoke('memory:metrics')
    expect(r.data.competence).toHaveLength(8)
    expect(r.data.competence[0]).toEqual({ domain: 'd8', attempts: 8, confidence: 0.5 })
    expect(r.data.competence.at(-1)).toEqual({ domain: 'd1', attempts: 1, confidence: 0.5 })
    // d0 (fewest attempts) fell off the end, and no extra fields leaked through
    expect(r.data.competence.map((c: any) => c.domain)).not.toContain('d0')
  })

  it('does not mutate the caller\'s competence records while sorting', async () => {
    const records = [{ domain: 'a', attempts: 1, confidence: 0.1 }, { domain: 'b', attempts: 9, confidence: 0.2 }]
    mneme.competenceRecords.mockReturnValueOnce(records)
    await invoke('memory:metrics')
    expect(records.map((r) => r.domain)).toEqual(['a', 'b']) // the .slice() before .sort() is load-bearing
  })

  it('degrades to {success:false,error} when a stats source throws', async () => {
    mem.graphStats.mockRejectedValueOnce(new Error('graph unreadable'))
    expect(await invoke('memory:metrics')).toEqual({ success: false, error: 'graph unreadable' })
  })
})

// ===========================================================================
// memory:host-status — is the brain actually in its own process?
// ===========================================================================
// v1.26.1 shipped this handler calling memoryHostPid() without importing it. A free identifier is a
// ReferenceError, the try/catch swallowed it, and the panel — whose only job was to prove the
// process split had worked — silently reported "unknown" forever. Nothing typechecked main, so the
// build never saw `Cannot find name 'memoryHostPid'`; and the panel's own tests mock
// `window.termpolis`, so they never reached this handler. Both halves were tested. The seam was not.
describe('memory:host-status', () => {
  it('reports the mode and the pid of the memory process', async () => {
    expect(await invoke('memory:host-status')).toEqual({ success: true, data: { mode: 'host', pid: 4242 } })
  })

  it('reports the DEGRADED fallback honestly — the whole reason the panel exists', async () => {
    mem.memoryHostMode.mockReturnValueOnce('inproc')
    mem.memoryHostPid.mockReturnValueOnce(undefined)
    // pid null, not undefined: `undefined` is dropped by structured clone, and the panel would then
    // read a payload with no `pid` key at all rather than one that says "there is no child".
    expect(await invoke('memory:host-status')).toEqual({ success: true, data: { mode: 'inproc', pid: null } })
  })

  it('v1.54.5: an UNAVAILABLE brain carries what the panel shows: the attempt, the wait, the sizes and the cause', async () => {
    // The mode alone would only say "unavailable". The panel also tells a person how big the store
    // is against the limit, which attempt this is and when the next one is; those ride on the same
    // payload, from the one small module that holds them, so this handler gained one spread.
    const { setMemoryUnavailableState } = await import('../../src/main/memoryFallbackGuard')
    mem.memoryHostMode.mockReturnValueOnce('unavailable')
    mem.memoryHostPid.mockReturnValueOnce(undefined)
    setMemoryUnavailableState({
      attempt: 2, nextRetryAt: Date.now() + 20_000, retrying: false,
      storeBytes: 475 * 1024 * 1024, limitBytes: 256 * 1024 * 1024,
      reason: 'memory host exited during startup (code 9)', since: Date.now(),
    })
    try {
      const res = await invoke('memory:host-status') as { success: boolean; data: Record<string, unknown> }
      expect(res.success).toBe(true)
      expect(res.data).toMatchObject({
        mode: 'unavailable', pid: null, attempt: 2, retrying: false, storeMB: 475, limitMB: 256,
        reason: 'memory host exited during startup (code 9)',
      })
      expect(res.data.retryInMs as number).toBeGreaterThan(0)
      expect(res.data.retryInMs as number).toBeLessThanOrEqual(20_000)
    } finally {
      setMemoryUnavailableState(null)
    }
  })

  it('CONTROL: with nothing unavailable the payload is still exactly {mode, pid}, with no extra keys', async () => {
    const res = await invoke('memory:host-status') as { data: Record<string, unknown> }
    expect(Object.keys(res.data).sort()).toEqual(['mode', 'pid'])
  })
})

// ===========================================================================
// memory:graph-sample / memory:deep-search / memory:anomalies
// ===========================================================================
describe('memory:graph-sample', () => {
  it('forwards the requested limit', async () => {
    const r = await invoke('memory:graph-sample', { limit: 25 })
    expect(mem.memoryGraphSample).toHaveBeenCalledWith({ limit: 25 })
    expect(r.data).toEqual({ nodes: [{ id: 'n1' }], edges: [] })
  })

  it('passes an undefined limit through when called with no options', async () => {
    await invoke('memory:graph-sample')
    expect(mem.memoryGraphSample).toHaveBeenCalledWith({ limit: undefined })
  })

  it('degrades to {success:false,error} when sampling throws', async () => {
    mem.memoryGraphSample.mockImplementationOnce(() => { throw new Error('no graph') })
    expect(await invoke('memory:graph-sample')).toEqual({ success: false, error: 'no graph' })
  })
})

describe('memory:deep-search (archive tier)', () => {
  it('searches the archive with a default limit of 20', async () => {
    const r = await invoke('memory:deep-search', { query: 'old bug' })
    expect(mem.searchArchive).toHaveBeenCalledWith('old bug', 20)
    expect(r.data).toEqual([{ id: 'a1' }])
  })

  it('coerces a missing query to the empty string instead of passing undefined', async () => {
    await invoke('memory:deep-search', {})
    expect(mem.searchArchive).toHaveBeenCalledWith('', 20)
  })

  it('honours an explicit limit and degrades on error', async () => {
    await invoke('memory:deep-search', { query: 'q', limit: 3 })
    expect(mem.searchArchive).toHaveBeenCalledWith('q', 3)
    mem.searchArchive.mockImplementationOnce(() => { throw new Error('archive gone') })
    expect(await invoke('memory:deep-search', { query: 'q' })).toEqual({ success: false, error: 'archive gone' })
  })
})

describe('memory:anomalies', () => {
  it('returns the anomalies plus the total, defaulting the limit to 100', async () => {
    const r = await invoke('memory:anomalies')
    expect(mneme.getAnomalies).toHaveBeenCalledWith(100)
    expect(r.data).toEqual({ anomalies: [{ e: 'anom' }], total: 3 })
  })

  it('honours an explicit limit', async () => {
    await invoke('memory:anomalies', { limit: 5 })
    expect(mneme.getAnomalies).toHaveBeenCalledWith(5)
  })

  it('degrades to {success:false,error} when the anomaly log throws', async () => {
    mneme.getAnomalies.mockImplementationOnce(() => { throw new Error('log locked') })
    expect(await invoke('memory:anomalies')).toEqual({ success: false, error: 'log locked' })
  })
})

// ===========================================================================
// memory:ingest-conversations / memory:ingest-code
// ===========================================================================
describe('memory:ingest-conversations', () => {
  it('returns the ingest stats', async () => {
    const r = await invoke('memory:ingest-conversations')
    expect(r).toEqual({ success: true, data: { chunksWritten: 4, truncated: false } })
  })

  it('wires the ingest deps to the real store, stamping ingest-authored edges', async () => {
    await invoke('memory:ingest-conversations')
    const deps = mneme.runConversationIngest.mock.calls[0][0]
    // WPA fix round 3 (R2-M1): ingest writes on the background lane, its input unchanged.
    await deps.write({ agentId: 'a', content: 'c' })
    expect(mem.memoryWrite).toHaveBeenLastCalledWith({ agentId: 'a', content: 'c' }, { lane: 'background' })

    // v1.26 — THE trap. The ingest loop consumes membership as a SYNC predicate (`if
    // (deps.hasHash(h))`), and every store call is a Promise now. A Promise is TRUTHY, so wiring the
    // async proxy to `hasHash` would mark every chunk "already stored" and ingestion would silently
    // write NOTHING, forever, with no error anywhere. Pin BOTH halves: the batch is wired, and the
    // per-chunk sync predicate is NOT.
    expect(deps.hasHashes).toBe(mem.memoryKnownHashes)
    expect(deps.hasHash).toBeUndefined()

    deps.patchProjects([{ hash: 'h1', project: 'p' }])
    expect(mem.memoryPatchProjects).toHaveBeenCalledWith([{ hash: 'h1', project: 'p' }])
    deps.link('a', 'b', 'follows', 0.5, 99)
    expect(mem.memoryLink).toHaveBeenCalledWith({ from: 'a', to: 'b', relation: 'follows', weight: 0.5, ts: 99, createdBy: 'ingest' })
  })

  it('degrades to {success:false,error} when ingest throws', async () => {
    mneme.runConversationIngest.mockRejectedValueOnce(new Error('transcripts unreadable'))
    expect(await invoke('memory:ingest-conversations')).toEqual({ success: false, error: 'transcripts unreadable' })
  })
})

describe('memory:ingest-code', () => {
  it('refuses without a repoRoot — before any indexing happens', async () => {
    expect(await invoke('memory:ingest-code', {})).toEqual({ success: false, error: 'repoRoot required' })
    expect(await invoke('memory:ingest-code')).toEqual({ success: false, error: 'repoRoot required' })
    expect(mneme.runCodeIngest).not.toHaveBeenCalled()
  })

  it('ingests the repo AND rebuilds the structural code graph for that repo key', async () => {
    const r = await invoke('memory:ingest-code', { repoRoot: '/repos/termpolis' })
    expect(r.data).toEqual({ filesIndexed: 2, codeGraph: { symbols: 12, edges: 5 } })
    expect(mneme.runCodeIngest).toHaveBeenCalledWith(expect.anything(), { repoRoot: '/repos/termpolis' })
    expect(cg.buildCodeGraph).toHaveBeenCalledWith(expect.anything(), 'key:/repos/termpolis')
    // …and keeps the graph fresh by watching the repo
    expect(mneme.ensureRepoWatch).toHaveBeenCalledWith('/repos/termpolis', expect.anything())
    // …including inside the nested repositories the last listing mapped, read fresh each time it is asked.
    const watchDeps = mneme.ensureRepoWatch.mock.calls[0][1] as { nestedKept: () => Iterable<string> }
    expect([...watchDeps.nestedKept()]).toEqual([])
    mneme.repoListingNotes.mockReturnValueOnce({ nested: ['tools/sdk'] })
    expect([...watchDeps.nestedKept()]).toEqual(['tools/sdk'])
    expect(mneme.repoListingNotes).toHaveBeenLastCalledWith('/repos/termpolis')
  })

  it('wires the ingest deps and the graph builder to the real repo readers', async () => {
    await invoke('memory:ingest-code', { repoRoot: '/repos/x' })
    const ingestDeps = mneme.runCodeIngest.mock.calls[0][0]
    await ingestDeps.write({ agentId: 'code', content: 'c' }) // the background lane (WPA fix round 3, R2-M1)
    expect(mem.memoryWrite).toHaveBeenLastCalledWith({ agentId: 'code', content: 'c' }, { lane: 'background' })
    // Same trap as the transcript ingester: the sync per-chunk predicate must NOT be an async proxy.
    expect(ingestDeps.hasHashes).toBe(mem.memoryKnownHashes)
    expect(ingestDeps.hasHash).toBeUndefined()
    // prunePath is wrapped (the proxy resolves to a count, the dep is void) — assert it DELEGATES,
    // which pins the behaviour rather than the identity.
    await ingestDeps.prunePath('/repos/x/a.ts')
    expect(mem.memoryPruneCodePath).toHaveBeenCalledWith('/repos/x/a.ts')

    const graphDeps = cg.buildCodeGraph.mock.calls[0][0]
    // sweepPause (the governor, then the typing gate), not whenNotShed alone: it resolves with nothing, at once here.
    await expect(graphDeps.pause()).resolves.toBeUndefined()
    expect(graphDeps.listFiles()).toEqual(['a.ts'])
    expect(mneme.discoverRepoFiles).toHaveBeenCalledWith('/repos/x')
    await expect(graphDeps.readFile('/repos/x/a.ts')).resolves.toBe('{}')
    // It must be a REAL async read. The sweep awaits this once per file, and an `await` on the
    // already-resolved promise that an async-wrapped readFileSync returns yields only a microtask —
    // which Node drains WITHOUT running the event loop. That made the whole sweep one unbroken 2.8s
    // block: no PTY, no IPC, "(Not Responding)". This test previously asserted readFileSync, which is
    // how the freeze shipped, so pin the property that actually matters in BOTH directions.
    expect(fsMock.promises.readFile).toHaveBeenCalledWith('/repos/x/a.ts', 'utf8')
    expect(fsMock.readFileSync).not.toHaveBeenCalledWith('/repos/x/a.ts', 'utf8')
  })

  it('keeps the graph FRESH: a watched source change re-indexes just those files', async () => {
    // A watcher that is wired but never re-indexes leaves a silently stale graph, so pin
    // the callback itself: it must forward the changed files AND a real file reader.
    await invoke('memory:ingest-code', { repoRoot: '/repos/x' })
    const [watchImpl, onChange, , scoped] = mneme.fsBackedWatchDeps.mock.calls[0]
    expect(watchImpl).toBe(fsMock.watch) // the REAL fs watcher, not a stub
    // And scoped (scopedWatch.ts): subscribed directory by directory, so nothing under .worktrees,
    // node_modules, dist ... is ever delivered to the main thread by the OS. A plain recursive watch of the
    // root cost 1.79 ms of CPU per event while agents wrote there.
    expect(scoped).toBe(true)

    onChange('/repos/x', ['a.ts', 'b.ts'])
    expect(cg.reindexWatchedChange).toHaveBeenCalledWith('/repos/x', ['a.ts', 'b.ts'], expect.any(Function))
    const readFile = cg.reindexWatchedChange.mock.calls[0][2] as (f: string) => Promise<string>
    await expect(readFile('/repos/x/a.ts')).resolves.toBe('{}')
    // Async read, not readFileSync — the watch path starves the loop exactly like the full sweep.
    expect(fsMock.promises.readFile).toHaveBeenCalledWith('/repos/x/a.ts', 'utf8')
    expect(fsMock.readFileSync).not.toHaveBeenCalledWith('/repos/x/a.ts', 'utf8')
    // Confined as the sweep is (WP6 F09): a watched file linked out of the project is never read.
    await expect(readFile('/repos/x/outside.ts')).rejects.toThrow('outside the folder')
    expect(fsMock.promises.readFile).not.toHaveBeenCalledWith('/outside.ts', 'utf8')
  })

  it('hands the re-index promise back to the watch gate, so two re-indexes never overlap', async () => {
    // The gate (watchGuard.ts) waits for what the callback returns. A callback that dropped the
    // promise (`void ...`) would let a slow re-index and the next one run at the same time.
    await invoke('memory:ingest-code', { repoRoot: '/repos/x' })
    const onChange = mneme.fsBackedWatchDeps.mock.calls[0][1]
    const pending = Promise.resolve()
    cg.reindexWatchedChange.mockReturnValueOnce(pending)
    expect(onChange('/repos/x', ['a.ts'])).toBe(pending)
  })

  it('still succeeds when the code graph blows up — a graph hiccup never fails a good ingest', async () => {
    cg.buildCodeGraph.mockRejectedValueOnce(new Error('parser exploded'))
    const r = await invoke('memory:ingest-code', { repoRoot: '/repos/x' })
    expect(r.success).toBe(true)
    expect(r.data).toEqual({ filesIndexed: 2, codeGraph: undefined })
  })

  it('degrades to {success:false,error} when the semantic ingest itself throws', async () => {
    mneme.runCodeIngest.mockRejectedValueOnce(new Error('git not found'))
    expect(await invoke('memory:ingest-code', { repoRoot: '/r' })).toEqual({ success: false, error: 'git not found' })
  })
})

// ===========================================================================
// code-graph:* IPC
// ===========================================================================
describe('code-graph:build', () => {
  it('refuses without a repoRoot', async () => {
    expect(await invoke('code-graph:build', {})).toEqual({ success: false, error: 'repoRoot required' })
    expect(await invoke('code-graph:build')).toEqual({ success: false, error: 'repoRoot required' })
    expect(cg.buildCodeGraph).not.toHaveBeenCalled()
  })

  it('builds the graph under the repo-scoped key', async () => {
    const r = await invoke('code-graph:build', { repoRoot: '/repos/y' })
    expect(r).toEqual({ success: true, data: { symbols: 12, edges: 5 } })
    expect(cg.buildCodeGraph).toHaveBeenCalledWith(expect.anything(), 'key:/repos/y')
  })

  it('indexes the repo\'s discovered files, read off disk', async () => {
    await invoke('code-graph:build', { repoRoot: '/repos/y' })
    const deps = cg.buildCodeGraph.mock.calls[0][0]
    expect(deps.listFiles()).toEqual(['a.ts'])
    expect(mneme.discoverRepoFiles).toHaveBeenCalledWith('/repos/y')
    await expect(deps.readFile('/repos/y/a.ts')).resolves.toBe('{}')
    expect(fsMock.promises.readFile).toHaveBeenCalledWith('/repos/y/a.ts', 'utf8')
    expect(fsMock.readFileSync).not.toHaveBeenCalledWith('/repos/y/a.ts', 'utf8')
  })

  it('rejects a discovered path whose resolved file is outside the project', async () => {
    await invoke('code-graph:build', { repoRoot: '/repos/y' })
    const deps = cg.buildCodeGraph.mock.calls[0][0]
    await expect(deps.readFile('/repos/y/outside.ts')).rejects.toThrow('outside the folder')
    expect(fsMock.promises.readFile).not.toHaveBeenCalledWith('/outside.ts', 'utf8')
  })

  it('degrades to {success:false,error} when the build throws', async () => {
    cg.buildCodeGraph.mockRejectedValueOnce(new Error('unsupported language'))
    expect(await invoke('code-graph:build', { repoRoot: '/r' })).toEqual({ success: false, error: 'unsupported language' })
  })
})

describe('code-graph read handlers', () => {
  it('stats returns the graph stats, and degrades on error', async () => {
    expect(await invoke('code-graph:stats')).toEqual({ success: true, data: { symbols: 3, edges: 1 } })
    cg.codeGraphStats.mockImplementationOnce(() => { throw new Error('no graph') })
    expect(await invoke('code-graph:stats')).toEqual({ success: false, error: 'no graph' })
  })

  it('explore forwards the query, and coerces a missing one to ""', async () => {
    await invoke('code-graph:explore', { query: 'parse' })
    expect(cg.exploreOrWaiting).toHaveBeenCalledWith('parse')
    await invoke('code-graph:explore')
    expect(cg.exploreOrWaiting).toHaveBeenLastCalledWith('')
  })

  it('explore degrades to {success:false,error}', async () => {
    cg.exploreOrWaiting.mockImplementationOnce(() => { throw new Error('boom') })
    expect(await invoke('code-graph:explore', { query: 'x' })).toEqual({ success: false, error: 'boom' })
  })

  it('search defaults the limit to 50 and passes an undefined query through', async () => {
    await invoke('code-graph:search')
    expect(cg.codeSymbols).toHaveBeenCalledWith(undefined, 50)
    await invoke('code-graph:search', { query: 'foo', limit: 5 })
    expect(cg.codeSymbols).toHaveBeenLastCalledWith('foo', 5)
  })

  it('search degrades to {success:false,error}', async () => {
    cg.codeSymbols.mockImplementationOnce(() => { throw new Error('index missing') })
    expect(await invoke('code-graph:search', { query: 'x' })).toEqual({ success: false, error: 'index missing' })
  })

  it('callers / impact forward the symbol name and coerce a missing one to ""', async () => {
    expect((await invoke('code-graph:callers', { name: 'foo' })).data).toEqual([{ name: 'caller' }])
    expect(cg.codeCallers).toHaveBeenCalledWith('foo')
    await invoke('code-graph:callers')
    expect(cg.codeCallers).toHaveBeenLastCalledWith('')

    expect((await invoke('code-graph:impact', { name: 'foo' })).data).toEqual([{ name: 'a' }, { name: 'b' }])
    expect(cg.codeImpact).toHaveBeenCalledWith('foo')
    await invoke('code-graph:impact')
    expect(cg.codeImpact).toHaveBeenLastCalledWith('')
  })

  it('callers / impact degrade to {success:false,error}', async () => {
    cg.codeCallers.mockImplementationOnce(() => { throw new Error('cg down') })
    expect(await invoke('code-graph:callers', { name: 'x' })).toEqual({ success: false, error: 'cg down' })
    cg.codeImpact.mockImplementationOnce(() => { throw new Error('cg down') })
    expect(await invoke('code-graph:impact', { name: 'x' })).toEqual({ success: false, error: 'cg down' })
  })
})

// ---------------------------------------------------------------------------
// code-graph:locate — the issue->location predictor, and the deps index.ts wires
// into it (the code graph + the memory<->code bridge).
// ---------------------------------------------------------------------------
describe('code-graph:locate', () => {
  it('locates the sites for an issue, scoped to a project key and capped by limit', async () => {
    const r = await invoke('code-graph:locate', { issue: 'null deref in parse', projectKey: 'pk1', limit: 3 })
    expect(r).toEqual({ success: true, data: [{ file: 'a.ts', score: 1, why: [] }] })
    const [issue, , opts] = mneme.codeLocate.mock.calls[0]
    expect(issue).toBe('null deref in parse')
    expect(opts).toEqual({ limit: 3 })
  })

  it('coerces a missing issue to "" rather than passing undefined into the locator', async () => {
    await invoke('code-graph:locate', {})
    expect(mneme.codeLocate.mock.calls[0][0]).toBe('')
  })

  it('wires signals -> resolve -> history -> impact onto the real graph + bridge', async () => {
    await invoke('code-graph:locate', { issue: 'boom', projectKey: 'pk1' })
    const deps = mneme.codeLocate.mock.calls[0][1]

    expect(deps.signals('crash in foo')).toEqual(['crash in foo'])

    // resolve() must SHRINK graph symbols to the locator's contract (id/name/file only)
    expect(deps.resolve('foo')).toEqual({ symbols: [{ id: 's1', name: 'foo', file: 'a.ts' }], files: ['a.ts'] })
    expect(cg.resolveToken).toHaveBeenCalledWith('foo', 'pk1')

    // history() is the memory<->code bridge, scoped to the same project key
    expect(deps.history('foo')).toEqual([{ id: 'h1', content: 'hist', importance: 0.5, ts: 1, memoryType: 'procedural' }])
    expect(mem.symbolHistory).toHaveBeenCalledWith('foo', 'pk1')

    // impact() is a COUNT (blast-radius size), not the symbol list
    expect(deps.impact('foo')).toBe(2)
    expect(cg.codeImpact).toHaveBeenCalledWith('foo', 6, 'pk1')

    expect(typeof deps.now).toBe('number')
  })

  it('returns an empty list — never an exception — when the locator blows up', async () => {
    mneme.codeLocate.mockImplementationOnce(() => { throw new Error('locator exploded') })
    expect(await invoke('code-graph:locate', { issue: 'x' })).toEqual({ success: true, data: [] })
  })

  // 1.55: the locator's `why` is lesson TEXT, read straight from the store through symbolHistory, a path none of
  // the correction filters sit on. A lesson the substance gate holds back must not come out of it either.
  it('history() leaves out a lesson the substance gate holds back, for the panel and for an agent alike', async () => {
    const rows = [
      { id: 'held', content: 'held back lesson', importance: 0.45, ts: 3, memoryType: 'semantic', tags: ['candidate'] },
      { id: 'h1', content: 'hist', importance: 0.5, ts: 1, memoryType: 'procedural', tags: ['note:x'] },
    ]
    mem.symbolHistory.mockReturnValue(rows)
    await invoke('code-graph:locate', { issue: 'boom', projectKey: 'pk1' })
    expect(mneme.codeLocate.mock.calls[0][1].history('foo').map((m: any) => m.id)).toEqual(['h1'])

    mneme.codeLocate.mockClear()
    await mcp.codeLocate({ issue: 'crash' })
    expect(mneme.codeLocate.mock.calls[0][1].history('foo').map((m: any) => m.id)).toEqual(['h1'])
  })
})

// ===========================================================================
// brain:export / brain:import  (portable .zip, integrity-gated)
// ===========================================================================
describe('brain:export', () => {
  it('writes the archive the user picked and reports its size', async () => {
    mockShowSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '/out/brain.zip' })
    const r = await invoke('brain:export')
    expect(r.data).toEqual({ canceled: false, path: '/out/brain.zip', bytes: 7 })
    expect(fsMock.writeFileSync).toHaveBeenCalledWith('/out/brain.zip', Buffer.from('ZIPDATA'))
    expect(mneme.buildBrainArchive).toHaveBeenCalledWith(USER_DATA, '1.25.3', expect.any(Number), expect.anything())
  })

  it('writes NOTHING when the user cancels the save dialog', async () => {
    mockShowSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: undefined })
    expect((await invoke('brain:export')).data).toEqual({ canceled: true })
    expect(mneme.buildBrainArchive).not.toHaveBeenCalled()
    expect(fsMock.writeFileSync).not.toHaveBeenCalled()
  })

  it('treats a dismissed dialog with no path as a cancel', async () => {
    mockShowSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '' })
    expect((await invoke('brain:export')).data).toEqual({ canceled: true })
    expect(fsMock.writeFileSync).not.toHaveBeenCalled()
  })

  it('degrades to {success:false,error} when the write fails', async () => {
    mockShowSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '/out/brain.zip' })
    fsMock.writeFileSync.mockImplementationOnce(() => { throw new Error('EACCES') })
    expect(await invoke('brain:export')).toEqual({ success: false, error: 'EACCES' })
  })
})

describe('startup:painted', () => {
  // 1.64.7 (forward-ported for 2.0): Windows' busy bar on the taskbar button from the window's creation to the page's
  // first frame, so a launch the computer's security software holds for a minute never looks like a dead window.
  const onWebContents = (event: string) => pageOnce.find((c) => c[0] === event)?.[1]
  const win = process.platform === 'win32'

  it('shows the busy bar on Windows from the creation of the window, and nowhere else', () => {
    expect(pageOnce.map((c) => c[0])).toEqual(expect.arrayContaining(['did-stop-loading', 'did-fail-load', 'render-process-gone']))
    expect(busyAtStart).toEqual(win ? [[2, { mode: 'indeterminate' }]] : [])
  })

  it('takes the busy bar down at the first paint, once the page stopped loading, when it fails to load, or when its process goes', () => {
    for (const end of [
      () => onStartupPainted!({}, { script: 300, paint: 500 }),
      () => onWebContents('did-stop-loading')!(),
      () => onWebContents('did-fail-load')!(),
      () => onWebContents('render-process-gone')!(),
    ]) {
      mockMainWindow.setProgressBar.mockClear()
      end()
      if (win) expect(mockMainWindow.setProgressBar).toHaveBeenCalledWith(-1, undefined)
      else expect(mockMainWindow.setProgressBar).not.toHaveBeenCalled()
    }
  })

  it('a taskbar that refuses the hint never breaks the launch', () => {
    mockMainWindow.setProgressBar.mockImplementationOnce(() => { throw new Error('no taskbar') })
    expect(() => onWebContents('did-fail-load')!()).not.toThrow()
  })

  it('starts loading the persisted code graphs once the window has painted (they no longer block the first frame)', () => {
    expect(onStartupPainted).toBeTypeOf('function')
    onStartupPainted!({}, { script: 300, paint: 500 })
    expect(cg.loadCodeGraphInBackground).toHaveBeenCalledTimes(1)
  })
})

describe('brain:import', () => {
  it('merges the archive and reloads the stores a fresh-machine import may have restored', async () => {
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/in/brain.zip'] })
    fsMock.readFileSync.mockReturnValueOnce(Buffer.from('ZIPDATA') as any)
    const r = await invoke('brain:import')
    expect(r.data).toEqual({ canceled: false, memoriesImported: 5, edgesImported: 2, restored: ['competence'] })
    expect(mneme.mergeBrainArchive).toHaveBeenCalledWith(USER_DATA, Buffer.from('ZIPDATA'), expect.anything())
    // the reload is what makes an import take effect NOW rather than after a restart
    expect(mneme.initCompetence).toHaveBeenCalledWith(USER_DATA)
    expect(mneme.initIdentity).toHaveBeenCalledWith(USER_DATA)
    expect(ledger.initMetrics).toHaveBeenCalledWith(USER_DATA)
    expect(cg.initCodeGraph).toHaveBeenCalledWith(USER_DATA, { rebuild: expect.any(Function) })
    // The reload is handed the background indexer (WP6 W5-2): a graph it cannot serve as it is is built again from its
    // folder, so Explore says it is being indexed rather than coming back empty after an import.
    const { rebuild } = (cg.initCodeGraph.mock.calls.at(-1) as unknown[] | undefined)?.[1] as { rebuild: (root: string) => Promise<void> }
    cg.buildCodeGraph.mockClear()
    await rebuild('/imported/proj')
    expect(cg.buildCodeGraph).toHaveBeenCalledWith(expect.objectContaining({ root: '/imported/proj' }), 'key:/imported/proj')
  })

  it('saves the edits still waiting to be saved before the import reads the graphs again', async () => {
    mneme.mergeBrainArchive.mockClear()
    cg.initCodeGraph.mockClear()
    let saved = (): void => undefined
    cg.flushCodeGraphSaves.mockReturnValueOnce(new Promise<void>((resolve) => { saved = resolve }))
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/in/brain.zip'] })
    fsMock.readFileSync.mockReturnValueOnce(Buffer.from('ZIPDATA') as any)
    const done = invoke('brain:import')
    await vi.waitFor(() => { expect(cg.flushCodeGraphSaves).toHaveBeenCalled() })
    expect(mneme.mergeBrainArchive).not.toHaveBeenCalled()
    saved()
    expect((await done).success).toBe(true)
    expect(cg.initCodeGraph).toHaveBeenCalled()
  })

  it('reads nothing when the user cancels', async () => {
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect((await invoke('brain:import')).data).toEqual({ canceled: true })
    expect(mneme.mergeBrainArchive).not.toHaveBeenCalled()
  })

  it('treats an empty selection as a cancel', async () => {
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [] })
    expect((await invoke('brain:import')).data).toEqual({ canceled: true })
    expect(mneme.mergeBrainArchive).not.toHaveBeenCalled()
  })

  it('surfaces the merge failure — a failed integrity check must NOT report success', async () => {
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/in/bad.zip'] })
    mneme.mergeBrainArchive.mockReturnValueOnce({ ok: false, error: 'manifest SHA mismatch' } as any)
    expect(await invoke('brain:import')).toEqual({ success: false, error: 'manifest SHA mismatch' })
    expect(mneme.initCompetence).not.toHaveBeenCalled()
  })

  it('falls back to a generic message when the merge fails without one', async () => {
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/in/bad.zip'] })
    mneme.mergeBrainArchive.mockReturnValueOnce({ ok: false } as any)
    expect(await invoke('brain:import')).toEqual({ success: false, error: 'Import failed' })
  })

  it('still reports the import when a store reload throws (reloads are best-effort)', async () => {
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/in/brain.zip'] })
    mneme.initCompetence.mockImplementationOnce(() => { throw new Error('competence file locked') })
    const r = await invoke('brain:import')
    expect(r.success).toBe(true)
    expect(r.data.memoriesImported).toBe(5)
    expect(cg.initCodeGraph).toHaveBeenCalled() // the later reloads still ran
  })

  it('degrades to {success:false,error} when the archive cannot be read', async () => {
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/in/gone.zip'] })
    fsMock.readFileSync.mockImplementationOnce(() => { throw new Error('ENOENT') })
    expect(await invoke('brain:import')).toEqual({ success: false, error: 'ENOENT' })
  })
})

// ===========================================================================
// memory:build-primer + the primer-size setting
// ===========================================================================
describe('memory:build-primer', () => {
  it('leads with the cwd\'s project and defaults the size to the user\'s primer limit', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] did a thing')
    const r = await invoke('memory:build-primer', { query: 'what were we doing', cwd: 'C:/repos/Termpolis' })
    expect(r).toEqual({ success: true, data: '- [claude] did a thing' })
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), {
      // projectPath carries the FULL cwd so the digest scopes by projectKey, not just the
      // basename slug; `recent` is the newest-first lane that guarantees a session-start
      // digest can answer "where did we leave off" and not only "what is most similar".
      query: 'what were we doing', limit: 10, project: 'termpolis',
      projectPath: 'C:/repos/Termpolis', recent: expect.any(Function),
      hasWorld: expect.any(Function), // adds the Lumopolis line when the project has a map
    })
  })

  it('asks the Lumopolis map check about the project root, never for a blank path', async () => {
    await invoke('memory:build-primer', { query: 'q', cwd: '/repos/lumo-a/src' })
    const probe = primer.buildContextPrimer.mock.calls.at(-1)![1].hasWorld as (p: string) => Promise<boolean>
    world.client.hasWorld.mockClear()
    // Inside a repository the map belongs to its top level, the way the Lumopolis pane resolves it.
    gitMock.safeGitAsync.mockResolvedValueOnce('/repos/lumo-a\n')
    expect(await probe('/repos/lumo-a/src')).toBe(true)
    expect(gitMock.safeGitAsync).toHaveBeenLastCalledWith(['rev-parse', '--show-toplevel'], expect.objectContaining({ cwd: '/repos/lumo-a/src' }))
    expect(world.client.hasWorld).toHaveBeenLastCalledWith('/repos/lumo-a')
    // Outside one the folder itself is the project: git failing, or answering nothing.
    gitMock.safeGitAsync.mockRejectedValueOnce(Object.assign(new Error('not a git repository'), { code: 128 }))
    world.client.hasWorld.mockResolvedValueOnce(false)
    expect(await probe('/scratch/lumo-b')).toBe(false)
    expect(world.client.hasWorld).toHaveBeenLastCalledWith('/scratch/lumo-b')
    // ...and that failure is kept: asking again about the same folder spawns no second git.
    const gitCalls = gitMock.safeGitAsync.mock.calls.length
    expect(await probe('/scratch/lumo-b')).toBe(true)
    expect(gitMock.safeGitAsync.mock.calls.length).toBe(gitCalls)
    expect(world.client.hasWorld).toHaveBeenLastCalledWith('/scratch/lumo-b')
    gitMock.safeGitAsync.mockResolvedValueOnce('  ')
    expect(await probe('/scratch/lumo-c')).toBe(true)
    expect(world.client.hasWorld).toHaveBeenLastCalledWith('/scratch/lumo-c')
    world.client.hasWorld.mockClear()
    expect(await probe('   ')).toBe(false)
    expect(world.client.hasWorld).not.toHaveBeenCalled()
  })

  it('passes project: undefined (not "") when there is no cwd', async () => {
    await invoke('memory:build-primer', { query: 'q' })
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), {
      query: 'q', limit: 10, project: undefined, projectPath: undefined, recent: expect.any(Function), hasWorld: expect.any(Function),
    })
  })

  it('coerces a missing query to "" rather than passing undefined to the builder', async () => {
    await invoke('memory:build-primer', {})
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ query: '' }))
  })

  it('returns null and injects NOTHING when there is no relevant memory', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce(null)
    const r = await invoke('memory:build-primer', { query: 'unheard-of topic' })
    expect(r).toEqual({ success: true, data: null })
    expect(metricsOfType('inject')).toEqual([]) // nothing was injected, so nothing is billed
  })

  it('records the injected token estimate for a primer it actually returns', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('x'.repeat(41))
    await invoke('memory:build-primer', { query: 'q' })
    expect(metricsOfType('inject')).toEqual([expect.objectContaining({ tokens: 11 })]) // ceil(41/4)
  })

  it('honours an explicit limit over the persisted primer size', async () => {
    await invoke('memory:build-primer', { query: 'q', limit: 3 })
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ limit: 3 }))
  })

  it('degrades to {success:false,error} when the builder throws', async () => {
    primer.buildContextPrimer.mockRejectedValueOnce(new Error('embedder unavailable'))
    expect(await invoke('memory:build-primer', { query: 'q' })).toEqual({ success: false, error: 'embedder unavailable' })
  })
})

// 1.55.0: every primer carries the same freshness lane (primerRecent), a newest-first LISTING. It used to skip every
// filter a search applies; now it asks the store for what a search would return and runs the rows through the
// correction overlay (primerLane.ts), and the builder drops what is left marked as corrected.
describe('the freshness lane behind every primer', () => {
  afterEach(async () => {
    const { resetMemoryCorrections } = await import('../../src/main/memoryCorrectionStore')
    resetMemoryCorrections()
  })

  const laneOf = async (channel: string, ...args: unknown[]) => {
    await invoke(channel, ...args)
    const calls = primer.buildContextPrimer.mock.calls as unknown as Array<[unknown, { recent: (o: unknown) => Promise<Array<{ id: string; content: string }>> }]>
    return calls[calls.length - 1][1].recent
  }

  it('asks the store for what a search would return, in the window and scope the primer asked for', async () => {
    const recent = await laneOf('memory:build-primer', { query: 'q', cwd: 'C:/repos/Termpolis' })
    mem.memoryList.mockClear()
    mem.memoryList.mockResolvedValueOnce([])
    await recent({ limit: 24, project: 'C:/repos/Termpolis', since: 99 })
    expect(mem.memoryList).toHaveBeenCalledWith({ limit: 24, project: 'C:/repos/Termpolis', since: 99, active: true })
  })

  it('hands the builder the fields it reads, including what tells a lesson from a chunk', async () => {
    const recent = await laneOf('memory:build-primer', { query: 'q' })
    mem.memoryList.mockResolvedValueOnce([
      { id: 'a', content: 'Never call app.quit() because it re-enters.', source: 'claude', kind: 'fact', project: 'termpolis', projectKey: 'k', ts: 5, tags: ['t'], agentId: 'mneme', memoryType: 'procedural' },
    ])
    expect(await recent({ limit: 3 })).toEqual([
      { id: 'a', content: 'Never call app.quit() because it re-enters.', source: 'claude', kind: 'fact', score: 0, project: 'termpolis', projectKey: 'k', ts: 5, tags: ['t'], agentId: 'mneme', memoryType: 'procedural', correction: undefined },
    ])
  })

  it('lets a retraction take a row out of the lane, and marks a demoted one for the builder', async () => {
    const { correctMemory } = await import('../../src/main/memoryCorrectionStore')
    correctMemory({ id: 'gone', kind: 'retract', reason: 'wrong', by: 'david' })
    correctMemory({ id: 'weak', kind: 'demote', reason: 'unreliable', by: 'david' })
    const recent = await laneOf('memory:build-primer', { query: 'q' })
    mem.memoryList.mockResolvedValueOnce([{ id: 'live', content: 'a' }, { id: 'gone', content: 'b' }, { id: 'weak', content: 'c' }])
    const out = (await recent({ limit: 5 })) as Array<{ id: string; correction?: { kind: string } }>
    expect(out.map((h) => h.id)).toEqual(['live', 'weak'])
    expect(out[1].correction?.kind).toBe('demote')
  })

  it('is the one lane every primer path hands the builder', async () => {
    const lanes = [
      await laneOf('memory:build-primer', { query: 'q' }),
      await laneOf('memory:prepare-primer-file', { query: 'q', cwd: '/repos/x' }),
    ]
    mem.memoryList.mockClear()
    mem.memoryList.mockResolvedValue([])
    for (const recent of lanes) await recent({ limit: 4 })
    expect((mem.memoryList.mock.calls as unknown[][]).every(([o]) => (o as { active?: boolean }).active === true)).toBe(true)
    expect(mem.memoryList).toHaveBeenCalledTimes(2)
  })
})

// 1.55.0: a correction binds to the memory, not to the tool that served it (correctedSearch in index.ts). The MCP primer
// always searched through the overlay; the Memory panel's preview, the launch check and the headless run's primer used
// the raw search, so a memory someone had retracted still led their digest and a demoted lesson still led the project
// block (the builder reads the overlay's demote marker to decide that).
describe('the search behind every primer applies corrections', () => {
  afterEach(async () => {
    const { resetMemoryCorrections } = await import('../../src/main/memoryCorrectionStore')
    resetMemoryCorrections()
  })

  type Served = Array<{ id: string; score: number; correction?: { kind: string } }>
  const searchOf = async (channel: string, args: unknown): Promise<(o: { query: string }) => Promise<Served>> => {
    await invoke(channel, args)
    const calls = primer.buildContextPrimer.mock.calls as unknown as Array<[(o: { query: string }) => Promise<Served>, unknown]>
    return calls[calls.length - 1][0]
  }

  it.each([
    ['the Memory panel preview', 'memory:build-primer', { query: 'q', cwd: 'C:/repos/Termpolis' }],
    ['the launch check', 'memory:prepare-primer-file', { query: 'q', cwd: '/repos/x' }],
  ])('drops a retracted memory and marks a demoted one: %s', async (_name, channel, args) => {
    const { correctMemory } = await import('../../src/main/memoryCorrectionStore')
    correctMemory({ id: 'gone', kind: 'retract', reason: 'wrong', by: 'david' })
    correctMemory({ id: 'weak', kind: 'demote', reason: 'unreliable', by: 'david' })
    const search = await searchOf(channel, args)
    mem.memorySearch.mockResolvedValueOnce([{ id: 'live', score: 0.9 }, { id: 'gone', score: 0.8 }, { id: 'weak', score: 0.7 }])
    const hits = await search({ query: 'q' })
    expect(hits.map((h) => h.id).sort()).toEqual(['live', 'weak'])
    expect(hits.find((h) => h.id === 'weak')?.correction?.kind).toBe('demote')
    expect(hits.find((h) => h.id === 'live')?.correction).toBeUndefined()
  })

  it('hands the builder the same overlay-applied search the MCP primer uses', async () => {
    const { correctMemory } = await import('../../src/main/memoryCorrectionStore')
    correctMemory({ id: 'gone', kind: 'retract', reason: 'wrong', by: 'david' })
    await invoke('memory:build-primer', { query: 'q' })
    mneme.competenceSummary.mockReturnValueOnce('')
    mneme.curiosityPrompts.mockReturnValueOnce([])
    mneme.identitySummary.mockReturnValueOnce('')
    await mcp.memoryPrimer({ query: 'q', cwd: '/repos/x' })
    const calls = primer.buildContextPrimer.mock.calls as unknown as Array<[(o: { query: string }) => Promise<Served>]>
    for (const [search] of calls.slice(-2)) {
      mem.memorySearch.mockResolvedValueOnce([{ id: 'gone', score: 0.9 }, { id: 'live', score: 0.5 }])
      expect((await search({ query: 'q' })).map((h) => h.id)).toEqual(['live'])
    }
  })
})

describe('memory:get-primer-limit / memory:set-primer-limit', () => {
  // The real memorySettings module backs these (fs is stubbed, so it stays in-memory).
  // Restore the default afterwards — memory:build-primer reads the same setting.
  afterEach(async () => { await invoke('memory:set-primer-limit', { value: 10 }) })

  it('returns the current limit as a bare number', async () => {
    expect(await invoke('memory:get-primer-limit')).toEqual({ success: true, data: 10 })
  })

  it('clamps a too-small value up to the minimum', async () => {
    expect((await invoke('memory:set-primer-limit', { value: 0 })).data).toEqual({ primerLimit: 1, vectorQuantize: false, learnFromConversations: true, indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
    expect((await invoke('memory:set-primer-limit', { value: -99 })).data).toEqual({ primerLimit: 1, vectorQuantize: false, learnFromConversations: true, indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
  })

  it('clamps a too-large value down to the maximum', async () => {
    expect((await invoke('memory:set-primer-limit', { value: 9999 })).data).toEqual({ primerLimit: 50, vectorQuantize: false, learnFromConversations: true, indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
  })

  it('rounds a fractional value', async () => {
    expect((await invoke('memory:set-primer-limit', { value: 12.6 })).data).toEqual({ primerLimit: 13, vectorQuantize: false, learnFromConversations: true, indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
  })

  it('falls back to the default for junk and for a missing value', async () => {
    expect((await invoke('memory:set-primer-limit', { value: 'lots' })).data).toEqual({ primerLimit: 10, vectorQuantize: false, learnFromConversations: true, indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
    expect((await invoke('memory:set-primer-limit', {})).data).toEqual({ primerLimit: 10, vectorQuantize: false, learnFromConversations: true, indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
    expect((await invoke('memory:set-primer-limit')).data).toEqual({ primerLimit: 10, vectorQuantize: false, learnFromConversations: true, indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
  })

  it('a new limit is what the NEXT primer is built with', async () => {
    await invoke('memory:set-primer-limit', { value: 4 })
    expect((await invoke('memory:get-primer-limit')).data).toBe(4)
    await invoke('memory:build-primer', { query: 'q' })
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ limit: 4 }))
  })
})

// ===========================================================================
// memory:prepare-primer-file — the Claude launch primer.
//
// This is the file passed to `claude --append-system-prompt-file`. Its wording is
// load-bearing (v1.25.3): the system prompt is re-sent every request and therefore
// SURVIVES compaction, while the digest the agent loaded lives in the conversation
// and does NOT. If this instruction stops telling the agent to re-call memory_primer
// after a compaction, the agent silently loses its project memory mid-session and
// nothing in the app can tell.
// ===========================================================================
describe('memory:prepare-primer-file', () => {
  const writtenInstruction = () => String(fsMock.writeFileSync.mock.calls[0][1])

  it('writes NO file and seeds NOTHING when there is no relevant memory', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce(null)
    const r = await invoke('memory:prepare-primer-file', { query: 'nothing known', cwd: '/repos/x' })
    expect(r).toEqual({ success: true, data: { file: null, count: 0 } })
    expect(fsMock.writeFileSync).not.toHaveBeenCalled()
    expect(metricsOfType('inject')).toEqual([])
  })

  it('coerces a missing query to "" rather than passing undefined to the builder', async () => {
    const r = await invoke('memory:prepare-primer-file', {})
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), {
      query: '', limit: 10, project: undefined, projectPath: undefined, recent: expect.any(Function), hasWorld: expect.any(Function),
    })
    expect(r.data).toEqual({ file: null, count: 0 })
  })

  it('writes the instruction file and counts the memories in the digest', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('Context:\n- [claude] one\n- [codex] two\nnot a memory line')
    const r = await invoke('memory:prepare-primer-file', { query: 'q', cwd: '/repos/termpolis' })
    expect(r.data.count).toBe(2) // only the "- [" lines are memories
    expect(String(r.data.file)).toMatch(/primers[\\/]primer-mock-uuid\.txt$/)
    expect(fsMock.writeFileSync).toHaveBeenCalledWith(r.data.file, expect.any(String), 'utf8')
    expect(metricsOfType('inject')).toHaveLength(1)
  })

  it('tells the agent to LOAD memory via the MCP tools — the digest never goes inline', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] the digest body')
    await invoke('memory:prepare-primer-file', { query: 'q', cwd: 'C:/repos/termpolis' })
    const instruction = writtenInstruction()
    expect(instruction).toContain('memory_primer')
    expect(instruction).toContain('memory_search')
    expect(instruction).toContain('(cwd "C:/repos/termpolis")')
    // The digest body must NOT be inlined into the system prompt (that's the whole design).
    expect(instruction).not.toContain('the digest body')
    // Background reference only — the agent must not resume or summarize past work unprompted.
    expect(instruction).toMatch(/background reference only/i)
    expect(instruction).toMatch(/do NOT resume past work/i)
    // Degrade gracefully where the MCP server isn't running.
    expect(instruction).toMatch(/unavailable, ignore this and proceed normally/i)
  })

  it('PINS the v1.25.3 compaction self-reprime: a compacted agent must re-call memory_primer', async () => {
    // The system prompt survives compaction; the loaded digest does not. Without this
    // sentence the agent quietly continues with its memory summarized away.
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] one')
    await invoke('memory:prepare-primer-file', { query: 'q' })
    const instruction = writtenInstruction()
    expect(instruction).toMatch(/compacted or summarized/i)
    expect(instruction).toMatch(/call memory_primer once more/i)
    expect(instruction).toMatch(/silently/i)
    // and it must not tell the agent to announce it / stop what it was doing
    expect(instruction).toMatch(/carry on with the task in hand/i)
  })

  it('omits the cwd hint entirely when launched without one', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] one')
    await invoke('memory:prepare-primer-file', { query: 'q' })
    expect(writtenInstruction()).not.toContain('(cwd')
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ project: undefined }))
  })

  it('sweeps STALE primer files and leaves fresh ones alone', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] one')
    fsMock.readdirSync.mockReturnValueOnce(['stale.txt', 'fresh.txt'] as any)
    const now = Date.now()
    fsMock.statSync.mockImplementation((p: any) => ({
      mtimeMs: String(p).includes('stale') ? now - 6 * 60_000 : now - 10_000,
      size: 0, isDirectory: () => false, isFile: () => true,
    }))
    await invoke('memory:prepare-primer-file', { query: 'q' })
    const unlinked = fsMock.unlinkSync.mock.calls.map((c) => String(c[0]))
    expect(unlinked).toHaveLength(1)
    expect(unlinked[0]).toContain('stale.txt')
  })

  it('keeps sweeping when one file cannot be stat-ed', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] one')
    fsMock.readdirSync.mockReturnValueOnce(['ghost.txt', 'stale.txt'] as any)
    fsMock.statSync.mockImplementation((p: any) => {
      if (String(p).includes('ghost')) throw new Error('ENOENT')
      return { mtimeMs: Date.now() - 10 * 60_000, size: 0, isDirectory: () => false, isFile: () => true }
    })
    const r = await invoke('memory:prepare-primer-file', { query: 'q' })
    expect(fsMock.unlinkSync.mock.calls.map((c) => String(c[0]))[0]).toContain('stale.txt')
    expect(r.success).toBe(true)
  })

  it('still writes the primer when the sweep itself fails (an unreadable dir must not block a launch)', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] one')
    fsMock.mkdirSync.mockImplementationOnce(() => { throw new Error('EEXIST') })
    fsMock.readdirSync.mockImplementationOnce(() => { throw new Error('EPERM') })
    const r = await invoke('memory:prepare-primer-file', { query: 'q' })
    expect(r.success).toBe(true)
    expect(r.data.count).toBe(1)
    expect(fsMock.writeFileSync).toHaveBeenCalledTimes(1)
  })

  it('degrades to {success:false,error} when the primer file cannot be written', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] one')
    fsMock.writeFileSync.mockImplementationOnce(() => { throw new Error('EROFS') })
    expect(await invoke('memory:prepare-primer-file', { query: 'q' })).toEqual({ success: false, error: 'EROFS' })
  })
})

// ===========================================================================
// memory:reflect-session — solo-session learning
// ===========================================================================
describe('memory:reflect-session', () => {
  it.each([
    ['terminalId', { cwd: '/r', agent: 'claude' }],
    ['cwd', { terminalId: 't1', agent: 'claude' }],
    ['agent', { terminalId: 't1', cwd: '/r' }],
  ])('does not fire when %s is missing', async (_missing, opts) => {
    const r = await invoke('memory:reflect-session', opts)
    expect(r).toEqual({ success: true, data: { fired: false, lessons: 0 } })
    expect(mneme.reflectSoloSession).not.toHaveBeenCalled()
  })

  // 1.54.5 (MEM-F2): "Learn from conversations" OFF must stop this pass too, not only the ingest. Otherwise every
  // idle-settle of an agent terminal lists the agent's session folder, stats and reads its transcript.
  it('does nothing with "Learn from conversations" off: no transcript read, no reflection, cursor untouched', async () => {
    await invoke('memory:set-learn-conversations', { value: false })
    try {
      const r = await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
      expect(r).toEqual({ success: true, data: { fired: false, lessons: 0 } })
      expect(mneme.reflectSoloSession).not.toHaveBeenCalled()
      expect(mneme.readSessionTranscript).not.toHaveBeenCalled()
    } finally {
      await invoke('memory:set-learn-conversations', { value: true })
    }
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(1) // control: on again, it reflects
  })

  it('reflects the session under the cwd\'s project slug and returns the result', async () => {
    const r = await invoke('memory:reflect-session', { terminalId: 't1', cwd: 'C:/repos/Termpolis', agent: 'claude' })
    expect(r).toEqual({ success: true, data: { fired: true, lessons: 2 } })
    expect(mneme.reflectSoloSession.mock.calls[0][0]).toEqual({
      terminalId: 't1', cwd: 'C:/repos/Termpolis', agent: 'claude', project: 'termpolis',
    })
  })

  it('reads the transcript through the live-transcript reader', async () => {
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'codex' })
    const deps = mneme.reflectSoloSession.mock.calls[0][1]
    expect(deps.readTranscript('/r', 'codex')).toEqual([{ role: 'user', text: 'hi' }])
    expect(mneme.readSessionTranscript).toHaveBeenCalledWith('/r', 'codex')
  })

  // v1.47: the cursor is keyed on the TRANSCRIPT (cwd + agent), not on the terminal showing
  // it. terminalId is minted fresh every launch, so the old per-terminal Map lost the position
  // on every quit and re-read transcripts it had already learned end to end — and two panes on
  // the same repo reflected the same turns twice.
  it('persists a per-transcript cursor so each pass only reflects the NEW turns', async () => {
    const { resetSessionCursors } = await import('../../src/main/sessionCursorStore')
    resetSessionCursors()

    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    const a = mneme.reflectSoloSession.mock.calls.at(-1)![1]
    expect(a.getCursor('t1')).toBeUndefined()
    a.setCursor('t1', { count: 4, hash: 'abc' })
    expect(a.getCursor('t1')).toEqual({ count: 4, hash: 'abc' })

    // A SECOND pane on the same repo + agent reads the same transcript, so it must inherit the
    // position rather than re-learn from turn zero.
    await invoke('memory:reflect-session', { terminalId: 't2', cwd: '/r', agent: 'claude' })
    expect(mneme.reflectSoloSession.mock.calls.at(-1)![1].getCursor('t2')).toEqual({ count: 4, hash: 'abc' })

    // A different agent on the same repo is a different transcript.
    await invoke('memory:reflect-session', { terminalId: 't3', cwd: '/r', agent: 'codex' })
    expect(mneme.reflectSoloSession.mock.calls.at(-1)![1].getCursor('t3')).toBeUndefined()

    // ...as is the same agent in a different repo.
    await invoke('memory:reflect-session', { terminalId: 't4', cwd: '/other', agent: 'claude' })
    expect(mneme.reflectSoloSession.mock.calls.at(-1)![1].getCursor('t4')).toBeUndefined()

    resetSessionCursors()
  })

  it('records a reflect metric only when lessons were actually distilled', async () => {
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    const deps = mneme.reflectSoloSession.mock.calls[0][1]

    expect(await deps.reflect({ id: 'ep1' })).toEqual({ fired: true, lessons: 2 })
    expect(metricsOfType('reflect')).toEqual([expect.objectContaining({ lessons: 2 })])

    ledger.recordMetric.mockClear()
    mneme.onSessionEpisode.mockResolvedValueOnce({ fired: true, lessons: 0, written: [] })
    expect(await deps.reflect({ id: 'ep2' })).toEqual({ fired: true, lessons: 0 })
    expect(metricsOfType('reflect')).toEqual([])

    ledger.recordMetric.mockClear()
    mneme.onSessionEpisode.mockResolvedValueOnce({ fired: false, lessons: 3, written: [] })
    expect(await deps.reflect({ id: 'ep3' })).toEqual({ fired: false, lessons: 3 })
    expect(metricsOfType('reflect')).toEqual([]) // didn't fire → nothing learned
  })

  // "Smarter lessons" (Settings): the Haiku distiller is attached only with the switch on AND a high-value episode, and the
  // switch is read per episode, so turning it on takes effect on the next reflection without a restart.
  it('attaches the Haiku distiller only with "Smarter lessons" on and a high-value episode', async () => {
    expect(await invoke('memory:get-distill-haiku')).toEqual({ success: true, data: false })
    const distillArg = async (): Promise<unknown> => {
      await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
      await mneme.reflectSoloSession.mock.calls.at(-1)![1].reflect({ id: 'ep' })
      mneme.distillEpisode.mockClear()
      await mneme.onSessionEpisode.mock.calls.at(-1)![1].distill({ id: 'ep' })
      return mneme.distillEpisode.mock.calls[0][1]
    }
    try {
      mneme.isHighValueEpisode.mockClear()
      mneme.isHighValueEpisode.mockReturnValue(true)
      expect(await distillArg()).toEqual({}) // switch off: deterministic only
      expect(mneme.isHighValueEpisode).not.toHaveBeenCalled() // and the episode is not even weighed
      expect((await invoke('memory:set-distill-haiku', { value: true })).data).toEqual(expect.objectContaining({ distillWithHaiku: true }))
      expect(await distillArg()).toEqual({ llm: expect.any(Function) })
      mneme.isHighValueEpisode.mockReturnValue(false)
      expect(await distillArg()).toEqual({}) // on, but an ordinary episode: deterministic only
      expect((await invoke('memory:set-distill-haiku', { value: 'yes' })).data.distillWithHaiku).toBe(false) // only a literal true
    } finally {
      await invoke('memory:set-distill-haiku', { value: false })
      mneme.isHighValueEpisode.mockReturnValue(false)
    }
  })

  // "Re-read search results" (Settings): on by default, saved by the real memorySettings, then handed to the memory host.
  it('"Re-read search results" is on by default, and a change is saved before the host applies it', async () => {
    mem.applyRerankSearch.mockClear()
    expect(await invoke('memory:get-rerank-search')).toEqual({ success: true, data: true })
    try {
      expect((await invoke('memory:set-rerank-search', { value: false })).data).toEqual(expect.objectContaining({ rerankSearch: false }))
      expect(mem.applyRerankSearch).toHaveBeenLastCalledWith(false)
      expect(await invoke('memory:get-rerank-search')).toEqual({ success: true, data: false })
      mem.applyRerankSearch.mockRejectedValueOnce(new Error('memory host gone'))
      expect(await invoke('memory:set-rerank-search', { value: true })).toEqual({ success: true, data: expect.objectContaining({ rerankSearch: true }) })
      expect(await invoke('memory:get-rerank-search')).toEqual({ success: true, data: true }) // saved even so: the next start applies it
    } finally {
      await invoke('memory:set-rerank-search', { value: true })
    }
  })

  // 1.55: the substance gate refuses some lessons outright; the ledger has to say so, or "N distilled"
  // reads as "N learned" and a gate that drops 70% of them looks like a reflection that found nothing.
  it('records how many distilled lessons the substance gate refused, and still returns the same shape', async () => {
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    const deps = mneme.reflectSoloSession.mock.calls[0][1]
    ledger.recordMetric.mockClear()
    mneme.onSessionEpisode.mockResolvedValueOnce({ fired: true, lessons: 5, written: ['w1', 'w2'], skipped: 3 })
    expect(await deps.reflect({ id: 'ep4' })).toEqual({ fired: true, lessons: 5 })
    expect(metricsOfType('reflect')).toEqual([expect.objectContaining({ t: 'reflect', lessons: 5, skipped: 3 })])
  })

  // The other producer of the same metric: a swarm task that finishes, whether an agent finishes it (MCP) or the user (IPC).
  // The acceptance criterion is that the ledger carries `skipped` from BOTH, or "N distilled" overstates what was learned.
  describe('a finished swarm task', () => {
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 25))

    it.each([
      ['an agent finishes it (swarm_update_task)', async () => { await mcp.swarmUpdateTask('t1', 'completed', 'done') }],
      ['the user finishes it (swarm:update-task)', async () => { await invoke('swarm:update-task', { taskId: 't1', status: 'failed', result: 'no' }) }],
    ])('records how many lessons the gate refused when %s', async (_who, finish) => {
      ledger.recordMetric.mockClear()
      // The IPC route answers "Task not found" (and learns nothing) unless the swarm has the task; the same registry index.ts loaded.
      const { updateTask } = await import('../../src/main/swarmManager')
      vi.mocked(updateTask).mockReturnValueOnce({ id: 't1', title: 'tidy the retry helper' } as never)
      mneme.onTaskComplete.mockResolvedValueOnce({ fired: true, lessons: 3, written: [], skipped: 2 })
      await finish()
      await settle()
      expect(metricsOfType('reflect')).toEqual([expect.objectContaining({ t: 'reflect', lessons: 3, skipped: 2 })])
    })

    it('records nothing when no lesson was distilled, and nothing when the reflex did not fire', async () => {
      ledger.recordMetric.mockClear()
      mneme.onTaskComplete.mockResolvedValueOnce({ fired: true, lessons: 0, written: [], skipped: 0 })
      mneme.onTaskComplete.mockResolvedValueOnce({ fired: false, lessons: 4, written: [], skipped: 4 })
      await mcp.swarmUpdateTask('t2', 'completed', 'done')
      await mcp.swarmUpdateTask('t3', 'completed', 'done')
      await settle()
      expect(metricsOfType('reflect')).toEqual([])
    })
  })

  it('records a reflection whose every lesson the gate refused: lessons found, none learned', async () => {
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    const deps = mneme.reflectSoloSession.mock.calls[0][1]
    ledger.recordMetric.mockClear()
    mneme.onSessionEpisode.mockResolvedValueOnce({ fired: true, lessons: 2, written: [], skipped: 2 })
    await deps.reflect({ id: 'ep5' })
    expect(metricsOfType('reflect')).toEqual([expect.objectContaining({ lessons: 2, skipped: 2 })])
  })

  it('wires the reflex deps to the real store, graph and code resolver', async () => {
    // v1.26: `link` is a SYNC void dep and memoryLink is a Promise now, so the reflector's edges are
    // COLLECTED during the pass and minted — awaited — after it returns. Calling link() in isolation
    // would therefore no longer prove the edge ever reaches the graph. Drive it through the planner,
    // which is the assertion that actually matters: by the time reflect() resolves, the edge is minted.
    mneme.onSessionEpisode.mockImplementationOnce(async (_ep: any, deps: any) => {
      deps.link('a', 'b', 'explains', 0.9)
      return { fired: true, lessons: 1 }
    })
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    await mneme.reflectSoloSession.mock.calls[0][1].reflect({ id: 'ep1' })
    expect(mem.memoryLink).toHaveBeenCalledWith({ from: 'a', to: 'b', relation: 'explains', weight: 0.9 })

    const reflexDeps = mneme.onSessionEpisode.mock.calls[0][1]

    await reflexDeps.distill({ id: 'ep1' })
    expect(mneme.distillEpisode).toHaveBeenCalledWith({ id: 'ep1' }, {}) // distiller OFF by default → no llm

    await reflexDeps.write({ agentId: 'a', kind: 'note', content: 'c' })
    // Reflection runs after a session segment with nobody waiting: the background lane (WPA final minors, R3-M1).
    expect(mem.memoryWrite).toHaveBeenCalledWith({ agentId: 'a', kind: 'note', content: 'c' }, { lane: 'background' })

    expect(reflexDeps.resolveCode(['foo'], '/repos/x')).toEqual([{ symbol: 'foo', file: 'a.ts' }])
    expect(cg.resolveCodeRefs).toHaveBeenCalledWith(['foo'], 'key:/repos/x')
    reflexDeps.resolveCode(['foo'])
    expect(cg.graphKeyForRoot).toHaveBeenLastCalledWith('') // no project → empty key, not undefined
    expect(reflexDeps.recordOutcome).toBe(mneme.recordOutcome)
  })

  it('mints an entity node for a named thing, scoped so the same name in two repos stays distinct', async () => {
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    await mneme.reflectSoloSession.mock.calls[0][1].reflect({ id: 'ep1' })
    const { ensureEntity } = mneme.onSessionEpisode.mock.calls[0][1]

    mem.memoryWrite.mockResolvedValueOnce({ id: 'ent-1' })
    expect(await ensureEntity('parseArgs', 'repo-a')).toBe('ent-1')
    expect(mem.memoryWrite).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'mneme', kind: 'fact', memoryType: 'entity', content: 'parseArgs',
      source: 'mneme', importance: 0.3, project: 'repo-a',
      hash: 'edh:parseArgs:pk:repo-a', // dedup hash scoped BY PROJECT KEY
    }), { lane: 'background' }) // an entity stub is reflection's write too: the background lane (WPA final minors, R3-M1)
  })

  it('mints an unscoped entity when no project is given, and skips blank names entirely', async () => {
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    await mneme.reflectSoloSession.mock.calls[0][1].reflect({ id: 'ep1' })
    const { ensureEntity } = mneme.onSessionEpisode.mock.calls[0][1]

    mem.memoryWrite.mockClear()
    mem.memoryWrite.mockResolvedValueOnce({ id: 'ent-2' })
    expect(await ensureEntity('  spaced  ')).toBe('ent-2')
    const arg = mem.memoryWrite.mock.calls[0][0]
    expect(arg.content).toBe('spaced') // trimmed
    expect(arg.hash).toBe('edh:spaced:') // no project → unscoped hash
    expect('project' in arg).toBe(false)

    mem.memoryWrite.mockClear()
    expect(await ensureEntity('   ')).toBeNull()
    expect(await ensureEntity('')).toBeNull()
    expect(mem.memoryWrite).not.toHaveBeenCalled() // a blank name must never mint a node
  })

  it('never breaks reflection when the entity write fails or returns nothing', async () => {
    await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    await mneme.reflectSoloSession.mock.calls[0][1].reflect({ id: 'ep1' })
    const { ensureEntity } = mneme.onSessionEpisode.mock.calls[0][1]

    mem.memoryWrite.mockRejectedValueOnce(new Error('store locked'))
    expect(await ensureEntity('foo')).toBeNull()

    mem.memoryWrite.mockResolvedValueOnce(undefined as any)
    expect(await ensureEntity('foo')).toBeNull()
  })

  it('degrades to {success:false,error} when reflection throws', async () => {
    mneme.reflectSoloSession.mockRejectedValueOnce(new Error('transcript unreadable'))
    const r = await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    expect(r).toEqual({ success: false, error: 'transcript unreadable' })
  })

  // The pass used to read the WHOLE transcript before it looked at the cursor, and five terminals on one
  // repo each ran it (the cursor only moves after the reflex resolves, so all five reflected the same turns).
  // The handler now goes through runSessionReflection: a delta reader that is told the cursor first, and
  // one pass per (cwd, agent) at a time. TERMPOLIS_REFLECT_FAST=off is today's call, exactly.
  describe('the cursor is read first, and one pass runs per transcript (TERMPOLIS_REFLECT_FAST)', () => {
    const saved = process.env.TERMPOLIS_REFLECT_FAST
    afterEach(async () => {
      if (saved === undefined) delete process.env.TERMPOLIS_REFLECT_FAST
      else process.env.TERMPOLIS_REFLECT_FAST = saved
      mneme.reflectSoloSession.mockImplementation(async () => ({ fired: true, lessons: 2 }))
      const { resetFlights } = await import('../../src/main/sessionReflectPass')
      resetFlights()
    })

    /** Hold every reflectSoloSession call until `release()`, so five requests can be in flight together. */
    function held() {
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      mneme.reflectSoloSession.mockImplementation(async () => {
        await gate
        return { fired: true, lessons: 2 }
      })
      return release
    }
    const five = () =>
      Array.from({ length: 5 }, (_, i) => invoke('memory:reflect-session', { terminalId: `t${i}`, cwd: 'C:/repos/Termpolis', agent: 'claude' }))
    const settle = () => new Promise((r) => setTimeout(r, 25))

    it('hands the reflex the delta reader, so the cursor decides what is read', async () => {
      delete process.env.TERMPOLIS_REFLECT_FAST
      await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
      const deps = mneme.reflectSoloSession.mock.calls[0][1]
      const { readSessionDelta } = await import('../../src/main/transcriptDelta')
      expect(deps.readDelta).toBe(readSessionDelta)
      expect(typeof deps.readTranscript).toBe('function') // the whole-transcript read is still there to fall back on
    })

    it('five terminals on one repo: ONE pass runs, then ONE shared trailing pass, not five', async () => {
      delete process.env.TERMPOLIS_REFLECT_FAST
      const release = held()
      const calls = five()
      await vi.waitFor(() => expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(1))
      await settle() // the other four have arrived by now, and none started a pass of its own
      expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(1)
      release()
      const results = await Promise.all(calls)
      expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(2)
      expect(results.every((r: { success: boolean }) => r.success)).toBe(true)
    })

    it('different repos, and different agents on one repo, are different transcripts: each runs at once', async () => {
      delete process.env.TERMPOLIS_REFLECT_FAST
      const release = held()
      const calls = [
        invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r/one', agent: 'claude' }),
        invoke('memory:reflect-session', { terminalId: 't2', cwd: '/r/two', agent: 'claude' }),
        invoke('memory:reflect-session', { terminalId: 't3', cwd: '/r/one', agent: 'codex' }),
      ]
      await vi.waitFor(() => expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(3))
      release()
      await Promise.all(calls)
      expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(3)
    })

    it('records the pass in the pass counters (numbers only)', async () => {
      delete process.env.TERMPOLIS_REFLECT_FAST
      const { resetPasses, snapshotPasses } = await import('../../src/main/passCounters')
      resetPasses()
      await invoke('memory:reflect-session', { terminalId: 't1', cwd: 'C:/very/private/project', agent: 'claude' })
      const snap = snapshotPasses()
      expect(snap.kinds.reflect.n).toBe(1)
      expect(snap.kinds.reflect.sum).toMatchObject({ callers: 1, fired: 1, lessons: 2 })
      expect(JSON.stringify(snap)).not.toContain('private')
    })

    it('CONTROL: with the switch off the deps are the old ones (no delta reader) and five requests are five passes', async () => {
      process.env.TERMPOLIS_REFLECT_FAST = 'off'
      const release = held()
      const calls = five()
      await vi.waitFor(() => expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(5))
      expect(mneme.reflectSoloSession.mock.calls[0][1].readDelta).toBeUndefined()
      release()
      await Promise.all(calls)
      expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(5)
    })
  })
})

// ===========================================================================
// MCP tool handlers — the memory_* / code_* tools the AGENTS call.
// (index.ts builds this handler object and hands it to startMcpServer.)
// ===========================================================================
describe('MCP memory tools', () => {
  it('memory_write returns the entry and records a successful write', async () => {
    mem.memoryWrite.mockResolvedValueOnce({ id: 'w1', memoryType: 'procedural' })
    const e = await mcp.memoryWrite({ agentId: 'claude', kind: 'lesson', content: 'c', tags: ['t'], taskId: 'k', project: 'p' })
    expect(e).toEqual({ id: 'w1', memoryType: 'procedural' })
    expect(mem.memoryWrite).toHaveBeenCalledWith({
      agentId: 'claude', kind: 'lesson', content: 'c', tags: ['t'], taskId: 'k', project: 'p',
    })
    expect(metricsOfType('write')).toEqual([expect.objectContaining({ ok: true, memoryType: 'procedural' })])
  })

  it('memory_write RETHROWS to the agent (never a silent success) and books the failure', async () => {
    mem.memoryWrite.mockRejectedValueOnce(new Error('store locked'))
    await expect(mcp.memoryWrite({ agentId: 'a', kind: 'note', content: 'c' })).rejects.toThrow('store locked')
    expect(metricsOfType('write')).toEqual([expect.objectContaining({ ok: false })])
  })

  it('memory_write defaults a missing kind to "note"', async () => {
    await mcp.memoryWrite({ agentId: 'a', content: 'c' })
    expect(mem.memoryWrite).toHaveBeenCalledWith(expect.objectContaining({ kind: 'note' }))
  })

  it('memory_search forwards the agent-facing gates (diversify + graph fusion)', async () => {
    mem.memorySearch.mockResolvedValueOnce([{ id: 's1', score: 0.7 }])
    const res = await mcp.memorySearch({ query: 'q', limit: 5, agentId: 'a', kind: 'lesson', taskId: 't', project: 'p', diversify: true, fuseGraph: true })
    expect(res).toEqual([{ id: 's1', score: 0.7 }])
    expect(mem.memorySearch).toHaveBeenCalledWith({
      query: 'q', limit: 5, agentId: 'a', kind: 'lesson', taskId: 't', project: 'p', diversify: true, fuseGraph: true,
      namedIds: true, // 1.63.3: an agent typed the query, so a memory id in it finds that memory
      lane: 'interactive', // WPA: an agent waits on it, so it goes ahead of the host's background work
    })
  })

  // 1.63.3 round 2: the relay's fresh session asks with this exact prompt, through this handler and its read path
  // (fillVisible, visibleNotes, the correction overlay's re-sort, the borrowed notes). The store answers as the real one does.
  it('memory_search with the relay prompt serves the handoff note first, at score 1, through the real read path (1.63.3)', async () => {
    mem.memorySearch.mockImplementation(async (o: any) => namedStore(o))
    const res = await mcp.memorySearch({ query: `Continue from handoff ${NAMED_NOTE}: call memory_search for that id first, then carry on with its next step. If that id is not found, say so before doing anything else.`, diversify: true })
    expect(res[0]).toMatchObject({ id: NAMED_NOTE, score: 1, content: 'Handoff. Next step: run the unit tests.' })
    // The lead's question: the door adds no project of its own when the agent passes none (no cwd default).
    const asked = mem.memorySearch.mock.calls.map((c: any[]) => c[0]).filter((o: any) => o.namedIds)
    expect(asked).toHaveLength(1)
    expect(asked[0].project).toBeUndefined()
  })

  it('memory_search books the recall as a VECTOR path when the embedder is ready', async () => {
    mem.memorySearch.mockResolvedValueOnce([{ id: 's1', score: 0.7 }])
    await mcp.memorySearch({ query: 'q' })
    expect(metricsOfType('recall')).toEqual([expect.objectContaining({ path: 'vector', hits: 1, topScore: 0.7 })])
    expect(metricsOfType('embed')).toEqual([expect.objectContaining({ available: true })])
  })

  it('memory_search books it as a KEYWORD-path recall when the child embedder is down', async () => {
    mem.embeddingsReady.mockReturnValueOnce(false)
    mem.memorySearch.mockResolvedValueOnce([])
    await mcp.memorySearch({ query: 'q' })
    expect(metricsOfType('recall')).toEqual([expect.objectContaining({ path: 'keyword', hits: 0, topScore: 0 })])
    expect(metricsOfType('embed')).toEqual([expect.objectContaining({ available: false })])
  })

  // REGRESSION (v1.26.0 process split): the embedder moved into the memory utilityProcess, so main's
  // localEmbedder.isEmbedderReady() is ALWAYS false here. Reading it booked every agent recall as a
  // keyword fallback even while the child served a real semantic hit (cosine ~0.99) — the dashboard
  // then read "Embedding model: down — keyword fallback" over a perfectly working brain. The recall
  // path must reflect the CHILD's embedder, via the proxied embeddingsReady() the UI path already uses.
  it('memory_search trusts the child embedder, not main\'s always-false isEmbedderReady (post-split)', async () => {
    const { isEmbedderReady } = await import('../../src/main/localEmbedder')
    vi.mocked(isEmbedderReady).mockReturnValue(false) // the post-split reality inside main
    mem.embeddingsReady.mockReturnValue(true)          // the child actually has the model loaded
    mem.memorySearch.mockResolvedValueOnce([{ id: 's1', score: 0.994 }])
    await mcp.memorySearch({ query: 'q' })
    expect(metricsOfType('recall')).toEqual([expect.objectContaining({ path: 'vector' })])
    expect(metricsOfType('embed')).toEqual([expect.objectContaining({ available: true })])
    vi.mocked(isEmbedderReady).mockReturnValue(true)
  })

  it('memory_list forwards its filters, project scope included', async () => {
    expect(await mcp.memoryList({ limit: 2, agentId: 'a', kind: 'note', since: 5, project: 'C:/repos/termpolis' })).toEqual([{ id: 'l1' }])
    expect(mem.memoryList).toHaveBeenCalledWith({ limit: 2, agentId: 'a', kind: 'note', since: 5, project: 'C:/repos/termpolis', active: true })
  })

  it('memory_related and memory_graph forward their queries', async () => {
    expect(await mcp.memoryRelated({ id: 'm1', query: 'q', limit: 3 })).toEqual([{ id: 'r1' }])
    expect(mem.memoryRelated).toHaveBeenCalledWith({ id: 'm1', query: 'q', limit: 3 })

    expect(await mcp.memoryGraph({ id: 'm1', query: 'q', relation: 'explains', depth: 2, limit: 9 })).toEqual({ nodes: [], edges: [] })
    expect(mem.memoryGraphQuery).toHaveBeenCalledWith({ id: 'm1', query: 'q', relation: 'explains', depth: 2, limit: 9 })
  })

  it('memory_link STAMPS the edge as agent-authored', () => {
    mcp.memoryLink({ from: 'a', to: 'b', relation: 'explains' })
    expect(mem.memoryLink).toHaveBeenCalledWith({ from: 'a', to: 'b', relation: 'explains', createdBy: 'agent' })
  })
})

describe('MCP memory_primer', () => {
  it('leads with the cwd project and asks for a bigger snippet than the launch primer', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] digest')
    mneme.competenceSummary.mockReturnValueOnce('')
    mneme.curiosityPrompts.mockReturnValueOnce([])
    mneme.identitySummary.mockReturnValueOnce('')
    const out = await mcp.memoryPrimer({ query: 'what now', cwd: 'C:/repos/Termpolis', limit: 6 })
    expect(out).toEqual({ project: 'termpolis', primer: '- [claude] digest' })
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), {
      query: 'what now', limit: 6, maxSnippetChars: 600, project: 'termpolis', projectPath: 'C:/repos/Termpolis',
      recent: expect.any(Function), // the newest-first freshness lane
      hasWorld: expect.any(Function), // the Lumopolis line, only when the project has a map
    })
  })

  it('synthesizes a project-scoped query when the agent supplies none', async () => {
    mneme.competenceSummary.mockReturnValueOnce('')
    mneme.curiosityPrompts.mockReturnValueOnce([])
    mneme.identitySummary.mockReturnValueOnce('')
    await mcp.memoryPrimer({ query: '   ', cwd: '/repos/termpolis' })
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      query: 'recent work, decisions, conventions, and context for termpolis',
      limit: 10, // falls back to the persisted primer limit
    }))
  })

  it('falls back to a global query — and a null project — with no cwd at all', async () => {
    mneme.competenceSummary.mockReturnValueOnce('')
    mneme.curiosityPrompts.mockReturnValueOnce([])
    mneme.identitySummary.mockReturnValueOnce('')
    const out = await mcp.memoryPrimer({})
    expect(out.project).toBeNull()
    expect(primer.buildContextPrimer).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      query: 'recent work, key decisions, and conventions',
      project: undefined, projectPath: undefined,
    }))
  })

  it('augments the digest with the brain\'s self-competence, open questions and identity', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce('- [claude] digest')
    const records = [{ domain: 'd', attempts: 2, confidence: 0.3 }]
    mneme.competenceRecords.mockReturnValueOnce(records)
    const out = await mcp.memoryPrimer({ query: 'q', cwd: '/repos/x' })

    expect(out.primer).toContain('- [claude] digest')
    expect(out.primer).toContain('weak at flaky tests')
    expect(out.primer).toContain('what breaks CI?')
    expect(out.primer).toContain('I am the termpolis brain')
    expect(mneme.competenceSummary).toHaveBeenCalledWith(3)
    expect(mneme.findGaps).toHaveBeenCalledWith(records)
    expect(mneme.curiosityPrompts).toHaveBeenCalledWith([{ domain: 'gap' }], 2)
    expect(metricsOfType('inject')).toEqual([expect.objectContaining({ tokens: Math.ceil(out.primer.length / 4) })])
  })

  it('returns a null primer — and injects nothing — when the brain knows nothing yet', async () => {
    primer.buildContextPrimer.mockResolvedValueOnce(null)
    mneme.competenceSummary.mockReturnValueOnce('')
    mneme.curiosityPrompts.mockReturnValueOnce([])
    mneme.identitySummary.mockReturnValueOnce('')
    const out = await mcp.memoryPrimer({ query: 'q' })
    expect(out).toEqual({ project: null, primer: null })
    expect(metricsOfType('inject')).toEqual([])
  })
})

describe('MCP memory_feedback', () => {
  it('treats an unspecified verdict as helpful', async () => {
    await mcp.memoryFeedback({ id: 'm1', query: 'q' })
    expect(metricsOfType('feedback')).toEqual([expect.objectContaining({ helpful: true })])
    expect(mem.memoryFeedback).toHaveBeenCalledWith({ id: 'm1', helpful: undefined, query: 'q' })
  })

  // memorySourceById is an RPC now, so the author must be AWAITED. Un-awaited it is a Promise —
  // never === the reader's agentId — so every single feedback would book a cross-agent recall with
  // "[object Promise]" as the teaching agent. These three pin that in both directions.
  it('books CROSS-AGENT reuse when a helpful memory was authored by a DIFFERENT agent', async () => {
    mem.memorySourceById.mockResolvedValueOnce('claude')
    await mcp.memoryFeedback({ id: 'm1', helpful: true, agentId: 'codex' })
    expect(metricsOfType('cross_recall')).toEqual([expect.objectContaining({ author: 'claude', reader: 'codex' })])
  })

  it('does NOT book cross-agent reuse for an agent recalling its own memory', async () => {
    mem.memorySourceById.mockResolvedValueOnce('codex')
    await mcp.memoryFeedback({ id: 'm1', helpful: true, agentId: 'codex' })
    expect(metricsOfType('cross_recall')).toEqual([])
  })

  it('does NOT book cross-agent reuse for an unhelpful memory, or an unknown author', async () => {
    await mcp.memoryFeedback({ id: 'm1', helpful: false, agentId: 'codex' })
    expect(metricsOfType('feedback')).toEqual([expect.objectContaining({ helpful: false })])
    expect(metricsOfType('cross_recall')).toEqual([])
    expect(mem.memorySourceById).not.toHaveBeenCalled() // not even looked up

    mem.memorySourceById.mockResolvedValueOnce(undefined as any)
    await mcp.memoryFeedback({ id: 'm1', helpful: true, agentId: 'codex' })
    expect(metricsOfType('cross_recall')).toEqual([])
  })

  it('records the feedback even when the metrics ledger throws', async () => {
    ledger.recordMetric.mockImplementationOnce(() => { throw new Error('ledger down') })
    await expect(mcp.memoryFeedback({ id: 'm1', helpful: true })).resolves.toEqual({ ok: true })
    expect(mem.memoryFeedback).toHaveBeenCalled()
  })
})

describe('MCP memory_selfcheck / memory_pool / memory_conflicts', () => {
  it('selfcheck answers about the domain ASKED about, not the fleet-wide digest', () => {
    // The summary used to be competenceSummary(3) — the global warnings list — so asking about
    // `termpolis` could come back "⚠ low competence in mesh". A reader who is answered about
    // something they did not ask learns to skip the answer.
    mneme.competenceRecords.mockReturnValueOnce([
      { domain: 'termpolis', attempts: 30, successes: 28, lastTs: 1, confidence: 0 },
      { domain: 'mesh', attempts: 3, successes: 3, lastTs: 1, confidence: 0 },
    ])
    const out = mcp.memorySelfcheck({ domain: 'termpolis' }) as { domain: string; summary: string }
    expect(out.domain).toBe('termpolis')
    expect(out.summary).toContain('termpolis')
    expect(out.summary).not.toContain('mesh')
    expect(mneme.assessCompetence).toHaveBeenCalledWith('termpolis')
  })

  it('pool draws on the LESSONS window (default 200) and labels an unattributable lesson "unknown"', async () => {
    // poolLessons takes an ARRAY — .map() on an un-awaited memoryLessons() would throw.
    mem.memoryLessons.mockResolvedValueOnce([
      { id: 'L1', source: 'claude', content: 'a', memoryType: 'procedural', importance: 0.9 },
      { id: 'L2', agentId: 'codex', content: 'b', memoryType: 'semantic', importance: 0.5 },
      { id: 'L3', content: 'c' },
    ])
    mem.entrySimMatrix.mockResolvedValueOnce([1, 0, 0, 0, 1, 0, 0, 0, 1])
    await expect(mcp.memoryPool({})).resolves.toEqual([{ content: 'pooled', corroboration: 2 }])
    expect(mem.memoryLessons).toHaveBeenCalledWith(200)
    // Each lesson carries its memory id, so the pooled answer can name the lessons it fused (and an agent
    // can say one of them `supersedes` another with memory_link).
    expect(mneme.poolLessons).toHaveBeenCalledWith([
      { id: 'L1', source: 'claude', content: 'a', memoryType: 'procedural', importance: 0.9 },
      { id: 'L2', source: 'codex', content: 'b', memoryType: 'semantic', importance: 0.5 },
      { id: 'L3', source: 'unknown', content: 'c', memoryType: undefined, importance: undefined },
    ], expect.objectContaining({ similar: expect.any(Function), threshold: expect.any(Number) }))
  })

  it('pool returns what poolLessons made of them, ids included, untouched', async () => {
    mem.memoryLessons.mockResolvedValueOnce([{ id: 'L1', source: 'claude', content: 'a' }])
    const pooled = [{ content: 'a', sources: ['claude', 'codex'], corroboration: 2, importance: 0.8, id: 'L1', ids: ['L1', 'L2'] }]
    mneme.poolLessons.mockReturnValueOnce(pooled)
    expect(await mcp.memoryPool({})).toBe(pooled)
  })

  // Cross-agent corroboration only pays off if two agents SAYING the same thing pool together.
  // Shared words cannot see that "bump the toolchain before touching the addon" and "recompile
  // bindings when the runtime version moves" are one lesson. Embeddings can — and the whole set
  // has to cross the process boundary in ONE call, not one per pair.
  it('pools by MEANING: hands poolLessons an embedding-backed similarity over one matrix call', async () => {
    const A = 'Bump the toolchain before touching the addon.'
    const B = 'Recompile bindings whenever the runtime version moves.'
    mem.memoryLessons.mockResolvedValueOnce([
      { id: 'L1', source: 'claude', content: A },
      { id: 'L2', source: 'codex', content: B },
    ])
    mem.entrySimMatrix.mockResolvedValueOnce([1, 0.93, 0.93, 1])

    await mcp.memoryPool({})

    expect(mem.entrySimMatrix).toHaveBeenCalledWith(['L1', 'L2'])
    expect(mem.entrySimMatrix).toHaveBeenCalledTimes(1)
    const opts = mneme.poolLessons.mock.calls.at(-1)![1] as { similar: (a: string, b: string) => number; threshold: number }
    expect(opts.similar(A, B)).toBeCloseTo(0.93)
    expect(opts.similar(B, A)).toBeCloseTo(0.93)
    expect(opts.similar(A, A)).toBeCloseTo(1)
    // Cosine lives on a different scale than word overlap: 0.6 Jaccard is strict, 0.6 cosine
    // merges almost anything. The injected threshold must move with the injected scorer.
    expect(opts.threshold).toBeGreaterThanOrEqual(0.85)
  })

  it('still pools on words for a lesson the matrix has no vector for', async () => {
    const A = 'Rebuild the native module after upgrading node.'
    const B = 'After upgrading node, rebuild the native module.'
    mem.memoryLessons.mockResolvedValueOnce([
      { id: 'L1', source: 'claude', content: A },
      { id: 'L2', source: 'codex', content: B },
    ])
    mem.entrySimMatrix.mockResolvedValueOnce([0, 0, 0, 0]) // never embedded

    await mcp.memoryPool({})
    const opts = mneme.poolLessons.mock.calls.at(-1)![1] as { similar: (a: string, b: string) => number; threshold: number }
    // The words are plainly the same lesson, so the lexical vote clears the bar …
    expect(opts.similar(A, B)).toBeGreaterThanOrEqual(opts.threshold)
    // … but only just: a genuine semantic match must still outrank a word vote.
    expect(opts.similar(A, B)).toBeLessThan(1)
    expect(opts.similar(A, 'Prefer the async fs API in the main process.')).toBe(0)
  })

  it('falls back to plain word pooling when the matrix call fails, rather than pooling nothing', async () => {
    mem.memoryLessons.mockResolvedValueOnce([
      { id: 'L1', source: 'claude', content: 'a' },
      { id: 'L2', source: 'codex', content: 'b' },
    ])
    mem.entrySimMatrix.mockRejectedValueOnce(new Error('host down'))
    await expect(mcp.memoryPool({})).resolves.toBeDefined()
    expect(mneme.poolLessons.mock.calls.at(-1)![1]).toBeUndefined()
  })

  it('pool honours an explicit window size', async () => {
    await mcp.memoryPool({ limit: 25 })
    expect(mem.memoryLessons).toHaveBeenCalledWith(25)
  })

  it('conflicts returns only the two contradicting sides, each with its id — read-only, nothing else leaks', async () => {
    mem.memoryLessons.mockResolvedValueOnce([{ id: 'ca', source: 'claude', content: 'always X' }])
    const out = await mcp.memoryConflicts({})
    // The ids are what the advised `supersedes` memory_link needs; memoryType, importance and the rest stay out.
    expect(out).toEqual([{ a: { id: 'ca', source: 'claude', content: 'always X' }, b: { id: 'cb', source: 'codex', content: 'never X' } }])
    expect(mem.memoryLessons).toHaveBeenCalledWith(200)
    expect(mneme.detectConflictsNli).toHaveBeenCalledWith([{ id: 'ca', source: 'claude', content: 'always X' }])
  })

  it('conflicts says nothing about an id a side does not have, rather than inventing one', async () => {
    mem.memoryLessons.mockResolvedValueOnce([{ source: 'claude', content: 'always X' }])
    mneme.detectConflictsNli.mockResolvedValueOnce([{ a: { source: 'claude', content: 'always X' }, b: { source: 'codex', content: 'never X' } }])
    const [pair] = await mcp.memoryConflicts({})
    expect(pair.a.id).toBeUndefined()
    expect(pair.b.id).toBeUndefined()
    expect(Object.keys(JSON.parse(JSON.stringify(pair.a)))).toEqual(['source', 'content']) // as it goes over the wire
  })
})

describe('MCP memory_anticipate', () => {
  it('returns nothing when the task text carries no usable signal — never a blind top-N', async () => {
    mneme.proactiveQuery.mockReturnValueOnce('')
    expect(await mcp.memoryAnticipate({ task: 'uh' })).toEqual([])
    expect(mem.memorySearch).not.toHaveBeenCalled()
  })

  it('over-fetches, then keeps only procedural or high-importance memories, capped at the limit', async () => {
    mem.memorySearch.mockResolvedValueOnce([
      { id: 'p', memoryType: 'procedural', importance: 0 },   // kept: procedural
      { id: 'h', memoryType: 'semantic', importance: 0.6 },   // kept: important enough
      { id: 'l', memoryType: 'semantic', importance: 0.59 },  // dropped: below the bar
      { id: 'u', memoryType: 'semantic' },                    // dropped: no importance at all
    ])
    const out = await mcp.memoryAnticipate({ task: 'fix the flaky test', limit: 2 })
    expect(out.map((m: any) => m.id)).toEqual(['p', 'h'])
    // the over-fetch (limit * 8) is what stops a just-below-top-N lesson being a false negative
    expect(mem.memorySearch).toHaveBeenCalledWith({ query: 'signals:fix the flaky test', limit: 16 })
  })

  it('defaults the limit to 5 (over-fetching 40) and truncates to it', async () => {
    mem.memorySearch.mockResolvedValueOnce(
      Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, memoryType: 'procedural' })),
    )
    const out = await mcp.memoryAnticipate({ task: 'x' })
    expect(out).toHaveLength(5)
    expect(mem.memorySearch).toHaveBeenCalledWith({ query: 'signals:x', limit: 40 })
  })

  it('handles an entirely missing task string', async () => {
    mneme.proactiveQuery.mockReturnValueOnce('')
    expect(await mcp.memoryAnticipate({})).toEqual([])
    expect(mneme.proactiveQuery).toHaveBeenCalledWith('')
  })
})

describe('MCP code_* tools', () => {
  it('explore / callers / callees / impact forward the symbol straight to the graph', () => {
    expect(mcp.codeExplore({ query: 'parse' })).toEqual({ symbols: [] })
    expect(cg.exploreOrWaiting).toHaveBeenCalledWith('parse')
    expect(mcp.codeCallers({ name: 'foo' })).toEqual([{ name: 'caller' }])
    expect(cg.codeCallers).toHaveBeenCalledWith('foo')
    expect(mcp.codeCallees({ name: 'foo' })).toEqual([{ name: 'callee' }])
    expect(cg.codeCallees).toHaveBeenCalledWith('foo')
    expect(mcp.codeImpact({ name: 'foo' })).toEqual([{ name: 'a' }, { name: 'b' }])
    expect(cg.codeImpact).toHaveBeenCalledWith('foo')
  })

  it('code_search defaults the limit to 50', () => {
    expect(mcp.codeSearch({ query: 'foo' })).toEqual([{ name: 'sym' }])
    expect(cg.codeSymbols).toHaveBeenCalledWith('foo', 50)
    mcp.codeSearch({ query: 'foo', limit: 5 })
    expect(cg.codeSymbols).toHaveBeenLastCalledWith('foo', 5)
  })

  it('code_locate runs UNSCOPED for agents (no project key) and honours the limit', async () => {
    await expect(mcp.codeLocate({ issue: 'crash', limit: 4 })).resolves.toEqual([{ file: 'a.ts', score: 1, why: [] }])
    const [issue, , opts] = mneme.codeLocate.mock.calls[0]
    expect(issue).toBe('crash')
    expect(opts).toEqual({ limit: 4 })
    // an agent's locate is cross-repo: resolveToken must be called with an undefined key
    mneme.codeLocate.mock.calls[0][1].resolve('foo')
    expect(cg.resolveToken).toHaveBeenCalledWith('foo', undefined)
  })
})

// ===========================================================================
// The idle indexer — how the brain feeds itself. index.ts owns these closures.
// ===========================================================================
describe('memory indexer passes', () => {
  const indexerOpts = () => indexer

  it('the full pass: pulls synced shards, ingests, persists the ANN index, then consolidates + weaves', async () => {
    const out = await indexerOpts().run()
    expect(out).toEqual({ written: 4, more: false })
    expect(mem.reloadMemoryFromSync).toHaveBeenCalled()
    expect(mneme.runConversationIngest).toHaveBeenCalledWith(expect.anything(), { maxChunks: 250, stopped: expect.any(Function), onDelegated: expect.any(Function) })
    expect(mem.persistMemoryIndex).toHaveBeenCalled()
    expect(mneme.runConsolidation).toHaveBeenCalled()
    expect(mneme.runSummarization).toHaveBeenCalled()
    expect(mneme.runWeave).toHaveBeenCalled()
    expect(mneme.auditMemory).toHaveBeenCalledWith(expect.objectContaining({ event: 'learn', kind: 'consolidate' }))
  })

  // Once per install, after a pass that read every transcript: the sessions other computers' jobs
  // left in memory through 1.52 are demoted whole (linkedHistoryRecheck.ts).
  it('the full pass re-checks linked-job history once it has read every transcript, with the sessions it skipped', async () => {
    const { delegationHeader } = await import('../../src/shared/headlessPrompt')
    const { LINKED_RECHECK_MARKER, LINKED_SINCE } = await import('../../src/main/linkedHistoryRecheck')
    const { correctionForMemory, resetMemoryCorrections } = await import('../../src/main/memoryCorrectionStore')
    resetMemoryCorrections()
    const at = LINKED_SINCE + 1_000
    // The job's opening chunk carries the header; the chunk after it is reached along `follows`,
    // and one from a later pass only by the hash the ingest reported.
    // Nothing for any other history, nor for the lesson recheck's page of mneme lessons.
    mem.memoryList.mockImplementation(async (opts: { agentId?: string }) =>
      opts.agentId === 'claude-history'
        ? [
            { id: 'job-0', ts: at + 2, agentId: 'claude-history', content: `user: ${delegationHeader('laptop', '/r')}\n\nGo.`, project: 'r' },
            { id: 'job-1', ts: at + 1, agentId: 'claude-history', content: 'assistant: done', project: 'r' },
            { id: 'job-2', ts: at, agentId: 'claude-history', content: 'assistant: more', hash: 'h-later', project: 'r' },
            { id: 'own-0', ts: at, agentId: 'claude-history', content: 'user: my own work', project: 'r' },
          ]
        : [],
    )
    mem.edgeKeysIncident.mockResolvedValue(['job-0\u0000job-1\u0000follows'])
    mneme.runConversationIngest.mockImplementationOnce(async (_deps: unknown, opts: { onDelegated: (h: string[]) => void }) => {
      opts.onDelegated(['h-later'])
      return { chunksWritten: 0, truncated: false }
    })
    await indexerOpts().run()
    expect(mem.memoryList).toHaveBeenCalledWith({ agentId: 'claude-history', kind: 'message', since: LINKED_SINCE, limit: 500 })
    expect(mem.edgeKeysIncident).toHaveBeenCalledWith(['job-0', 'job-1', 'job-2', 'own-0'])
    for (const id of ['job-0', 'job-1', 'job-2']) expect(correctionForMemory(id)).toMatchObject({ kind: 'demote', by: 'termpolis' })
    expect(correctionForMemory('own-0')).toBeNull()
    expect(markerLanded(require('path').join(USER_DATA, LINKED_RECHECK_MARKER))).toBe(JSON.stringify({ version: 1 }))
    expect(fsMock.writeFileSync).not.toHaveBeenCalledWith(require('path').join(USER_DATA, LINKED_RECHECK_MARKER), expect.anything())
    resetMemoryCorrections()
    mem.memoryList.mockReset()
    mem.memoryList.mockReturnValue([{ id: 'l1' }])
  })

  // 1.55.0: the second lesson recheck, judged by the substance gate. Same page of mneme lessons, its own marker.
  it('the full pass re-judges the stored lessons by the substance gate, demoting what it would refuse and marking the pass', async () => {
    const { RECHECK_V2_MARKER, RECHECK_V2_REASON } = await import('../../src/main/mnemeLessonRecheck')
    const { correctionForMemory, resetMemoryCorrections } = await import('../../src/main/memoryCorrectionStore')
    resetMemoryCorrections()
    const keeper = 'Never call `app.quit()` from the `will-quit` handler because it re-enters the quit sequence.'
    mem.memoryList.mockImplementation(async (opts: { agentId?: string }) =>
      opts.agentId === 'mneme'
        ? [
            { id: 'junk-1', ts: 9, agentId: 'mneme', kind: 'fact', memoryType: 'semantic', content: 'Root cause found.' },
            { id: 'junk-2', ts: 8, agentId: 'mneme', kind: 'fact', memoryType: 'semantic', content: "I'll start with the failing spec and then look through the logs." },
            { id: 'good-1', ts: 7, agentId: 'mneme', kind: 'fact', memoryType: 'semantic', content: keeper },
            { id: 'stub-1', ts: 6, agentId: 'mneme', kind: 'note', memoryType: 'entity', content: 'EACCES' },
          ]
        : [],
    )
    await indexerOpts().run()
    for (const id of ['junk-1', 'junk-2']) {
      expect(correctionForMemory(id)).toMatchObject({ kind: 'demote', by: 'termpolis', reason: RECHECK_V2_REASON })
    }
    expect(correctionForMemory('good-1')).toBeNull()
    expect(correctionForMemory('stub-1')).toBeNull()
    expect(markerLanded(require('path').join(USER_DATA, RECHECK_V2_MARKER))).toBe(JSON.stringify({ version: 2 }))
    expect(fsMock.writeFileSync).not.toHaveBeenCalledWith(require('path').join(USER_DATA, RECHECK_V2_MARKER), expect.anything())
    resetMemoryCorrections()
    mem.memoryList.mockReset()
    mem.memoryList.mockReturnValue([{ id: 'l1' }])
  })

  // A correction is the user's (or an agent's) word on a memory. The recheck sees every lesson, including ones someone amended or
  // retracted, and a demotion REPLACES the live correction, so skipping them is what keeps the recheck from overwriting a person.
  it('the second recheck lists whole pages of lessons and leaves alone one that somebody has already corrected', async () => {
    const { correctMemory, correctionForMemory, resetMemoryCorrections } = await import('../../src/main/memoryCorrectionStore')
    resetMemoryCorrections()
    correctMemory({ id: 'mine-1', kind: 'amend', replacement: 'The root cause was the stale lock file.', reason: 'rewritten by hand', by: 'david' })
    correctMemory({ id: 'mine-2', kind: 'retract', reason: 'wrong', by: 'david' })
    correctMemory({ id: 'mine-3', kind: 'amend', replacement: 'Decide on the retry budget before the release.', reason: 'rewritten by hand', by: 'david' })
    mem.memoryList.mockClear()
    mem.memoryList.mockImplementation(async (opts: { agentId?: string }) =>
      opts.agentId === 'mneme'
        ? [
            { id: 'mine-1', ts: 9, agentId: 'mneme', kind: 'fact', memoryType: 'semantic', content: 'Root cause found.' },
            { id: 'mine-2', ts: 8, agentId: 'mneme', kind: 'fact', memoryType: 'semantic', content: 'Next:' },
            { id: 'junk-1', ts: 7, agentId: 'mneme', kind: 'fact', memoryType: 'semantic', content: 'Root cause found.' },
            // what the 1.50.1 pass refuses too (a to-do read as a decision), so that pass's own skip of a corrected lesson shows
            { id: 'mine-3', ts: 6, agentId: 'mneme', kind: 'decision', memoryType: 'semantic', content: '- decide later.' },
          ]
        : [],
    )
    await indexerOpts().run()
    expect(correctionForMemory('mine-1')).toMatchObject({ kind: 'amend', by: 'david' }) // not turned into a demotion
    expect(correctionForMemory('mine-2')).toMatchObject({ kind: 'retract', by: 'david' })
    expect(correctionForMemory('mine-3')).toMatchObject({ kind: 'amend', by: 'david' }) // by neither pass
    expect(correctionForMemory('junk-1')).toMatchObject({ kind: 'demote', by: 'termpolis' })
    // Both passes list the whole page the module pages by, not a few rows (one call each: the two markers are absent).
    const pages = mem.memoryList.mock.calls.map(([o]) => o as { agentId?: string; limit?: number }).filter((o) => o?.agentId === 'mneme')
    expect(pages).toEqual([{ agentId: 'mneme', limit: 500 }, { agentId: 'mneme', limit: 500 }])
    resetMemoryCorrections()
    mem.memoryList.mockReset()
    mem.memoryList.mockReturnValue([{ id: 'l1' }])
  })

  it('runs the second lesson recheck even when the first is already marked done, and skips it once its own marker exists', async () => {
    const { RECHECK_V2_MARKER } = await import('../../src/main/mnemeLessonRecheck')
    const lessonPages = () => mem.memoryList.mock.calls.filter(([o]) => (o as { agentId?: string })?.agentId === 'mneme')
    const marker = require('path').join(USER_DATA, RECHECK_V2_MARKER)
    const first = require('path').join(USER_DATA, 'mneme-lesson-recheck.json')

    const onDisk = (...there: string[]) => async (p: string): Promise<void> => {
      if (!there.includes(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    mem.memoryList.mockClear()
    fsMock.promises.access.mockImplementation(onDisk(first)) // the 1.50.1 pass has run; the new one has not
    await indexerOpts().run()
    expect(lessonPages()).toHaveLength(1) // only the new pass listed the lessons
    expect(fsMock.existsSync).not.toHaveBeenCalledWith(first) // asked off the main thread

    mem.memoryList.mockClear()
    recheckModule._resetRecheckMarkersForTests() // the next launch: the disk is asked again
    fsMock.promises.access.mockImplementation(onDisk(first, marker)) // both marked
    await indexerOpts().run()
    expect(lessonPages()).toHaveLength(0)
  })

  it('leaves the second lesson recheck for a later pass when the store cannot be listed, and the pass carries on', async () => {
    const { RECHECK_V2_MARKER } = await import('../../src/main/mnemeLessonRecheck')
    const marked = () => fsMock.promises.rename.mock.calls.filter((c) => String((c as unknown[])[1]).endsWith(RECHECK_V2_MARKER))
    mem.memoryList.mockRejectedValue(new Error('host down'))
    await expect(indexerOpts().run()).resolves.toEqual({ written: 4, more: false })
    expect(marked()).toHaveLength(0)
    mem.memoryList.mockReset()
    mem.memoryList.mockReturnValue([{ id: 'l1' }])
  })

  it('leaves the linked-history recheck for a later pass when this one was cut short, or the store is unreadable', async () => {
    const { LINKED_RECHECK_MARKER } = await import('../../src/main/linkedHistoryRecheck')
    const marked = () => fsMock.promises.rename.mock.calls.filter((c) => String((c as unknown[])[1]).endsWith(LINKED_RECHECK_MARKER))
    mneme.runConversationIngest.mockResolvedValueOnce({ chunksWritten: 250, truncated: true })
    await indexerOpts().run()
    expect(mem.edgeKeysIncident).not.toHaveBeenCalled()
    expect(marked()).toHaveLength(0)
    // The store can't be listed: the pass is not marked, and the indexer carries on.
    mem.memoryList.mockRejectedValueOnce(new Error('host down'))
    await expect(indexerOpts().run()).resolves.toEqual({ written: 4, more: false })
    expect(marked()).toHaveLength(0)
  })

  // v1.26 — THE PLANNER CONTRACT. runConsolidation and runWeave are SYNC and runSummarization hands
  // its deps to a sync planMerges: they call candidates()/simOf()/neighbours() and use the result
  // IMMEDIATELY. Every store call is a Promise now, so the deps handed to them must be sync closures
  // over ALREADY-RESOLVED data, and their side-effects (forget / link / backfill) must be COLLECTED
  // and applied afterwards. These assert both halves: the planner sees plain values, and the
  // decisions it makes actually land in the store.
  it('consolidation ARCHIVES cold memories — it must never hard-delete them', async () => {
    // The mocked planner stands in for the real one: it decides to forget c1, exactly where the real
    // runConsolidation would. That decision must reach memoryArchive — and never memoryDelete.
    mneme.runConsolidation.mockImplementationOnce((deps: any) => {
      expect(Array.isArray(deps.candidates())).toBe(true) // NOT a Promise
      expect(deps.candidates()).toEqual([{ id: 'c1' }])
      // v1.47: the scheduled pass MERGES as well as decays. `simOf` used to be hardcoded
      // `() => 0` against planMerges' 0.92 threshold, so near-duplicate merging could never
      // fire anywhere — the comment promised an "on-demand" merge path that did not exist.
      expect(typeof deps.simOf).toBe('function')
      expect(deps.simOf({ id: 'c1' }, { id: 'c1' })).toBe(0.9) // the REAL comparator, not a stub
      deps.forget('c1')
      return { mergedDuplicates: 0, decayedCold: 1 }
    })
    mneme.runSummarization.mockImplementationOnce(async (deps: any) => {
      expect(deps.candidates()).toEqual([{ id: 'c1' }]) // NOT a Promise
      expect(typeof deps.simOf).toBe('function')
      expect(deps.simOf({ id: 'c1' }, { id: 'c1' })).toBe(0.9) // a real NUMBER, not a Promise
      await deps.write({ agentId: 'a', kind: 'note', content: 'c' })
      deps.link('a', 'b', 'summarizes')
      return { summarized: 1 }
    })
    await indexerOpts().run()

    expect(mem.consolidationCandidates).toHaveBeenCalledWith(500)
    expect(mem.memoryArchive).toHaveBeenCalledWith('c1') // v1.23 C6: archive...
    expect(mem.memoryDelete).not.toHaveBeenCalled()      // ...never tombstone

    // The summariser's limit must match the matrix's, or the comparator would not know the entries
    // it is asked about (and would silently score them 0).
    expect(mem.consolidationCandidates).toHaveBeenCalledWith(200)
    expect(mem.consolidationSimOf).toHaveBeenCalledWith(200)
    expect(mem.memoryWrite).toHaveBeenCalledWith({ agentId: 'a', kind: 'note', content: 'c' }, { lane: 'background' })
    expect(mem.memoryLink).toHaveBeenCalledWith({ from: 'a', to: 'b', relation: 'summarizes', createdBy: 'consolidate' })
  })

  // Near-duplicate merging was dead code in production: every scheduled pass handed the planner
  // `simOf: () => 0`, and planMerges needs > 0.92 to group anything. A store that ingests the same
  // lesson from four agents kept all four forever, and the fifth recall returned the same fact four
  // times instead of four different facts.
  it('the scheduled pass merges near-duplicates, archiving the copies it drops', async () => {
    let seen: any
    mneme.runConsolidation.mockImplementationOnce((deps: any) => {
      seen = deps
      // A merge decision must reach the store the same way a decay decision does.
      deps.forget('dup')
      return { mergedDuplicates: 1, decayedCold: 0 }
    })
    await indexerOpts().run()

    // The planner must receive a comparator that can actually clear planMerges' 0.92 bar.
    expect(typeof seen.simOf).toBe('function')
    expect(seen.simOf({ id: 'c1' }, { id: 'c1' })).toBe(0.9)
    expect(mem.consolidationSimOf).toHaveBeenCalledWith(200)
    expect(mem.memoryArchive).toHaveBeenCalledWith('dup')
    expect(mem.memoryDelete).not.toHaveBeenCalled()
  })

  it('the weave draws bounded cross-repo analogies and backfills code anchors', async () => {
    mneme.runWeave.mockImplementationOnce((deps: any, opts: any) => {
      expect(opts).toEqual({ maxPerPass: 200, neighbourK: 6 })
      expect(deps.candidates()).toEqual([{ id: 'w1' }])              // NOT a Promise
      expect(deps.neighbours('w1')).toEqual([{ id: 'w2', score: 0.9 }]) // pre-fetched, sync
      expect(deps.neighbours('unknown-id')).toEqual([])              // an unseen id is [], never undefined
      expect(deps.resolveCode(['foo'], 'pk')).toEqual([{ symbol: 'foo', file: 'a.ts' }]) // code graph: still sync, still in main
      deps.link('a', 'b', 'analogous', 0.4)
      deps.backfillCodeRefs('m1', [{ symbol: 'foo' }])
      return { considered: 1, bridged: 1, codeAnalogies: 1, knowledgeAnalogies: 0, explains: 0, minted: 1 }
    })
    await indexerOpts().run()

    expect(mem.weaveCandidates).toHaveBeenCalledWith(300)
    // ONE batched neighbour call for the whole candidate set — not 300 round trips from inside the loop.
    expect(mem.weaveNeighboursBatch).toHaveBeenCalledWith(['w1'], 6)
    expect(mem.weaveNeighbours).not.toHaveBeenCalled()
    expect(cg.resolveCodeRefs).toHaveBeenCalledWith(['foo'], 'pk')
    // The deferred effects really are applied.
    expect(mem.memoryLink).toHaveBeenCalledWith({ from: 'a', to: 'b', relation: 'analogous', weight: 0.4, createdBy: 'weave' })
    expect(mem.backfillCodeRefs).toHaveBeenCalledWith('m1', [{ symbol: 'foo' }])
  })

  it('the idle pass draws supersedes edges in the memory process, logs only when it minted, and survives a failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await indexerOpts().run()
      expect(mem.memorySupersedePass).toHaveBeenCalledWith({ batch: 100, max: 200, exclude: [] })
      // A memory with a correction on file takes no part (and gets back what it replaced).
      const store = await import('../../src/main/memoryCorrectionStore')
      store.correctMemory({ id: 'fixed-1', kind: 'retract', reason: 'wrong', by: 'david' })
      await indexerOpts().run()
      expect(mem.memorySupersedePass).toHaveBeenLastCalledWith({ batch: 100, max: 200, exclude: ['fixed-1'] })
      store.resetMemoryCorrections()
      expect(log.mock.calls.some((c) => String(c[0]).includes('[mneme] supersede'))).toBe(false)
      mem.memorySupersedePass.mockResolvedValueOnce({ considered: 7, minted: 2 })
      await indexerOpts().run()
      expect(log).toHaveBeenCalledWith('[mneme] supersede: considered 7, minted 2')
      mem.memorySupersedePass.mockRejectedValueOnce(new Error('host gone'))
      mneme.runConversationIngest.mockResolvedValueOnce({ chunksWritten: 3, truncated: false })
      await expect(indexerOpts().run()).resolves.toEqual({ written: 3, more: false })
    } finally {
      log.mockRestore()
    }
  })

  it('a consolidation or weave failure never loses the ingest that already succeeded', async () => {
    mneme.runConsolidation.mockImplementationOnce(() => { throw new Error('consolidation exploded') })
    mneme.runWeave.mockImplementationOnce(() => { throw new Error('weave exploded') })
    mem.reloadMemoryFromSync.mockImplementationOnce(() => { throw new Error('sync dir gone') })
    mem.persistMemoryIndex.mockImplementationOnce(() => { throw new Error('hnsw locked') })
    mneme.runConversationIngest.mockResolvedValueOnce({ chunksWritten: 9, truncated: true })
    await expect(indexerOpts().run()).resolves.toEqual({ written: 9, more: true })
  })

  it('the FAST pass re-reads only the ACTIVE session, and emits only SEALED chunks', async () => {
    expect(indexerOpts().fastIntervalMs).toBe(90_000)
    const out = await indexerOpts().fastRun()
    expect(out).toEqual({ written: 4, more: false })
    const [, opts] = mneme.runConversationIngest.mock.calls[0]
    expect(opts.maxChunks).toBe(250)
    expect(opts.chunkOptions).toEqual({ sealedOnly: true }) // a growing partial must not deposit a dup every 90s
    expect(opts.freshSinceTs).toBeGreaterThan(Date.now() - 11 * 60_000)
    expect(opts.freshSinceTs).toBeLessThanOrEqual(Date.now() - 10 * 60_000 + 1000)
    expect(mem.persistMemoryIndex).toHaveBeenCalled()
  })

  it('both passes stamp ingest-authored edges', async () => {
    await indexerOpts().run()
    mneme.runConversationIngest.mock.calls[0][0].link('a', 'b', 'follows', 0.2, 7)
    expect(mem.memoryLink).toHaveBeenCalledWith({ from: 'a', to: 'b', relation: 'follows', weight: 0.2, ts: 7, createdBy: 'ingest' })

    mem.memoryLink.mockClear()
    await indexerOpts().fastRun()
    mneme.runConversationIngest.mock.calls[1][0].link('c', 'd', 'follows', 0.3, 8)
    expect(mem.memoryLink).toHaveBeenCalledWith({ from: 'c', to: 'd', relation: 'follows', weight: 0.3, ts: 8, createdBy: 'ingest' })
  })
})

// ===========================================================================
// P4 — "Learn from conversations", the drain tier, and what index.ts hands the indexer.
// ===========================================================================
describe('Learn from conversations (the pause switch) and the drain tier', () => {
  const indexerOpts = () => indexer

  afterEach(async () => { await invoke('memory:set-learn-conversations', { value: true }) })

  it('is ON by default, and the handlers read and set it (a literal false turns it off)', async () => {
    expect(await invoke('memory:get-learn-conversations')).toEqual({ success: true, data: true })
    const off = await invoke('memory:set-learn-conversations', { value: false })
    expect(off).toEqual({ success: true, data: expect.objectContaining({ learnFromConversations: false }) })
    expect((await invoke('memory:get-learn-conversations')).data).toBe(false)
    expect((await invoke('memory:set-learn-conversations', { value: true })).data.learnFromConversations).toBe(true)
    expect((await invoke('memory:set-learn-conversations', {})).data.learnFromConversations).toBe(true) // only a literal false stops learning
  })

  it('turning it back ON nudges the indexer (so the catch-up is not 30 minutes away); turning it OFF does not', async () => {
    mneme.nudgeIndexer.mockClear()
    await invoke('memory:set-learn-conversations', { value: false })
    expect(mneme.nudgeIndexer).not.toHaveBeenCalled()
    await invoke('memory:set-learn-conversations', { value: true })
    expect(mneme.nudgeIndexer).toHaveBeenCalledTimes(1)
  })

  it('the indexer is handed the switch: paused() follows it, and every timer asks it', async () => {
    expect(indexerOpts().paused()).toBe(false)
    await invoke('memory:set-learn-conversations', { value: false })
    expect(indexerOpts().paused()).toBe(true)
    await invoke('memory:set-learn-conversations', { value: true })
    expect(indexerOpts().paused()).toBe(false)
  })

  it('the manual "index everything" refuses with a plain message while it is OFF, and reads nothing', async () => {
    await invoke('memory:set-learn-conversations', { value: false })
    mneme.runConversationIngest.mockClear()
    const r = await invoke('memory:ingest-conversations')
    expect(r).toEqual({ success: false, error: expect.stringMatching(/turned off/i) })
    expect(mneme.runConversationIngest).not.toHaveBeenCalled()
    // NEGATIVE CONTROL: back ON, the same call runs
    await invoke('memory:set-learn-conversations', { value: true })
    expect((await invoke('memory:ingest-conversations')).success).toBe(true)
    expect(mneme.runConversationIngest).toHaveBeenCalledTimes(1)
  })

  it('the indexer is handed a typing gate, a log, and the drain tier; the runtime was configured once at start-up', async () => {
    const o = indexerOpts()
    expect(typeof o.quiet).toBe('function')
    await expect(o.quiet()).resolves.toMatchObject({ capped: false })
    expect(typeof o.log).toBe('function')
    expect(typeof o.drainRun).toBe('function')
    const { getIngestRuntime } = await import('../../src/main/ingestRuntime')
    const rt = getIngestRuntime()
    expect(rt).not.toBeNull()
    // and every ingest pass reads the very same switch, at every file and every slice
    expect(rt!.paused()).toBe(false)
    await invoke('memory:set-learn-conversations', { value: false })
    expect(rt!.paused()).toBe(true)
    await invoke('memory:set-learn-conversations', { value: true })
    expect(rt!.paused()).toBe(false)
  })

  it('the drain tier ingests only: capped at 250 chunks, told which drain pass it is, with no recheck, no planners, no Weave', async () => {
    mneme.runConversationIngest.mockClear()
    mneme.runConsolidation.mockClear()
    mneme.runSummarization.mockClear()
    mneme.runWeave.mockClear()
    mem.persistMemoryIndex.mockClear()
    mem.reloadMemoryFromSync.mockClear()
    mem.edgeKeysIncident.mockClear()
    mneme.runConversationIngest.mockResolvedValueOnce({ filesScanned: 9, chunksWritten: 250, chunksSkipped: 0, truncated: true, stop: 'chunks' })
    const out = await indexerOpts().drainRun({ drainPass: 3 })
    expect(out).toMatchObject({ written: 250, more: true })
    expect(mneme.runConversationIngest).toHaveBeenCalledWith(expect.anything(), { maxChunks: 250, stopped: expect.any(Function), drainPass: 3 })
    expect(mem.persistMemoryIndex).not.toHaveBeenCalled() // still draining: persisted when it is done
    for (const planner of [mneme.runConsolidation, mneme.runSummarization, mneme.runWeave, mem.reloadMemoryFromSync, mem.edgeKeysIncident]) expect(planner).not.toHaveBeenCalled()
    // caught up: the index is persisted, still no planners
    const done = await indexerOpts().drainRun({ drainPass: 4 })
    expect(done).toMatchObject({ written: 4, more: false })
    expect(mem.persistMemoryIndex).toHaveBeenCalledTimes(1)
    expect(mneme.runConsolidation).not.toHaveBeenCalled()
  })

  // NEGATIVE CONTROL: the FULL pass is the one that plans and rechecks.
  it('control: the full pass still runs the planners the drain tier skips', async () => {
    mneme.runConsolidation.mockClear()
    mneme.runWeave.mockClear()
    await indexerOpts().run()
    expect(mneme.runConsolidation).toHaveBeenCalled()
    expect(mneme.runWeave).toHaveBeenCalled()
  })

  it('a drain pass over a LOCKED brain does nothing at all', async () => {
    mem.getSyncStatus.mockResolvedValueOnce({ ownLocked: true })
    mneme.runConversationIngest.mockClear()
    expect(await indexerOpts().drainRun({ drainPass: 1 })).toEqual({ written: 0 })
    expect(mneme.runConversationIngest).not.toHaveBeenCalled()
  })

  it('the full pass ends at once when the switch goes OFF while it ingests (no persist, no planners)', async () => {
    mneme.runConsolidation.mockClear()
    mneme.runWeave.mockClear()
    mem.persistMemoryIndex.mockClear()
    mneme.runConversationIngest.mockImplementationOnce(async () => {
      await invoke('memory:set-learn-conversations', { value: false })
      return { filesScanned: 2, chunksWritten: 1, chunksSkipped: 0, truncated: true, stop: 'stopped' }
    })
    const out = await indexerOpts().run()
    expect(out).toMatchObject({ written: 1, more: false }) // a stopped pass asks for no follow-up
    expect(mem.persistMemoryIndex).not.toHaveBeenCalled()
    expect(mneme.runConsolidation).not.toHaveBeenCalled()
    expect(mneme.runWeave).not.toHaveBeenCalled()
  })

  it('the fast pass ends at once too when the switch goes OFF while it ingests (no index persist); a quit-stop still persists as it always did', async () => {
    mem.persistMemoryIndex.mockClear()
    mneme.runConversationIngest.mockImplementationOnce(async () => {
      await invoke('memory:set-learn-conversations', { value: false })
      return { filesScanned: 1, chunksWritten: 0, chunksSkipped: 0, truncated: true, stop: 'stopped' }
    })
    expect(await indexerOpts().fastRun()).toMatchObject({ more: false })
    expect(mem.persistMemoryIndex).not.toHaveBeenCalled()
    // CONTROL: a pass stopped by something else (the app quitting) with the switch still ON is handled as before
    await invoke('memory:set-learn-conversations', { value: true })
    mneme.runConversationIngest.mockResolvedValueOnce({ filesScanned: 1, chunksWritten: 0, chunksSkipped: 0, truncated: true, stop: 'stopped' })
    await indexerOpts().fastRun()
    expect(mem.persistMemoryIndex).toHaveBeenCalledTimes(1)
  })

  it('both passes report their counters as a note for the log', async () => {
    mneme.runConversationIngest.mockResolvedValueOnce({ filesScanned: 9, chunksWritten: 5, chunksSkipped: 0, truncated: false, unchanged: 40, bytesRead: 8 * 1024 * 1024 })
    expect((await indexerOpts().run()).note).toMatch(/files 9 skipped 40 8\.0 MB/)
    mneme.runConversationIngest.mockResolvedValueOnce({ filesScanned: 1, chunksWritten: 0, chunksSkipped: 3, truncated: false, unchanged: 2 })
    expect((await indexerOpts().fastRun()).note).toMatch(/files 1 skipped 2/)
  })
})

// ===========================================================================
// Decision 2 — a LOCKED brain. The store refuses every write itself; main makes the BULK writers skip
// the pass entirely, so nothing that records "done" (a reflection cursor, the lesson recheck marker)
// advances over memories that were never saved, and no pass reads every transcript to fail every chunk.
// ===========================================================================
describe('a LOCKED brain — the bulk writers stand down', () => {
  const lockedOnce = (n = 1): void => {
    for (let i = 0; i < n; i++) mem.getSyncStatus.mockResolvedValueOnce({ ownLocked: true, lockReason: 'key-unreadable' } as never)
  }

  it('the full indexer pass does nothing at all — no ingest, recheck, consolidation, weave or persist', async () => {
    lockedOnce()
    await expect(indexer.run()).resolves.toEqual({ written: 0 })
    expect(mem.reloadMemoryFromSync).not.toHaveBeenCalled()
    expect(mneme.runConversationIngest).not.toHaveBeenCalled()
    expect(mem.persistMemoryIndex).not.toHaveBeenCalled()
    expect(mneme.runConsolidation).not.toHaveBeenCalled()
    expect(mneme.runWeave).not.toHaveBeenCalled()
  })

  it('the fast pass does nothing either', async () => {
    lockedOnce()
    await expect(indexer.fastRun()).resolves.toEqual({ written: 0 })
    expect(mneme.runConversationIngest).not.toHaveBeenCalled()
  })

  it('reflect-session fires nothing and leaves the cursor where it was', async () => {
    lockedOnce()
    const r = await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    expect(r).toEqual({ success: true, data: { fired: false, lessons: 0 } })
    expect(mneme.reflectSoloSession).not.toHaveBeenCalled()
  })

  it('a user-triggered ingest says the brain is locked instead of failing every chunk', async () => {
    lockedOnce(2)
    expect(await invoke('memory:ingest-conversations')).toEqual({ success: false, error: expect.stringMatching(/^Memory is locked/) })
    expect(await invoke('memory:ingest-code', { repoRoot: '/r' })).toEqual({ success: false, error: expect.stringMatching(/^Memory is locked/) })
    expect(mneme.runConversationIngest).not.toHaveBeenCalled()
    expect(mneme.runCodeIngest).not.toHaveBeenCalled()
  })

  it('a store that cannot even answer is not treated as locked — its own writes fail loudly enough', async () => {
    mem.getSyncStatus.mockRejectedValueOnce(new Error('memory host exited') as never)
    await expect(indexer.fastRun()).resolves.toEqual({ written: 4, more: false })
    expect(mneme.runConversationIngest).toHaveBeenCalled()
  })
})

// ===========================================================================
// 1.54.5 (MEM2-1): memory UNAVAILABLE (the host is down and the in-process fallback refused). Every write
// throws unavailableMessage(), and getSyncStatus throws too, so the LOCKED gate above lets the pass through.
// A reflection that ran then distilled, failed every write (groundEpisode swallows each one) and still
// moved the cursor past the turns: those lessons were gone for good.
// ===========================================================================
describe('reflect-session while memory is UNAVAILABLE or refuses the writes: the cursor never moves', () => {
  const unavailable = async (): Promise<void> => {
    const { setMemoryUnavailableState } = await import('../../src/main/memoryFallbackGuard')
    setMemoryUnavailableState({
      attempt: 1, nextRetryAt: Date.now() + 20_000, retrying: true,
      storeBytes: 1, limitBytes: 2, reason: 'memory host exited during startup (code 9)', since: Date.now(),
    })
  }
  afterEach(async () => {
    const { setMemoryUnavailableState } = await import('../../src/main/memoryFallbackGuard')
    setMemoryUnavailableState(null)
    delete process.env.TERMPOLIS_INGEST_UNAVAILABLE_SKIP
    const { resetSessionCursors } = await import('../../src/main/sessionCursorStore')
    resetSessionCursors()
  })

  // The real reflectSoloSession over the handler's own deps, with a groundEpisode-shaped reflex: each write
  // is tried, a throw is swallowed and counted out of `written`, exactly as mnemeGround does.
  const realPass = async (): Promise<void> => {
    const actual = await vi.importActual<typeof import('../../src/main/mnemeSession')>('../../src/main/mnemeSession')
    mneme.reflectSoloSession.mockImplementationOnce(async (input: any, deps: any) =>
      actual.reflectSoloSession(input, { ...deps, readDelta: undefined }))
    mneme.onSessionEpisode.mockImplementationOnce(async (_ep: any, deps: any) => {
      const written: string[] = []
      try { const r = await deps.write({ agentId: 'mneme', kind: 'lesson', content: 'x' }); if (r?.id) written.push(r.id) } catch { /* swallowed */ }
      return { fired: true, lessons: 1, written }
    })
  }

  it('does not read, distil or move the cursor while memory is unavailable', async () => {
    await unavailable()
    const r = await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    expect(r).toEqual({ success: true, data: { fired: false, lessons: 0 } })
    expect(mneme.reflectSoloSession).not.toHaveBeenCalled()
    expect(mneme.readSessionTranscript).not.toHaveBeenCalled()
  })

  it('TERMPOLIS_INGEST_UNAVAILABLE_SKIP=off runs the pass anyway (the 1.54.4 behaviour), and still keeps the cursor', async () => {
    await unavailable()
    process.env.TERMPOLIS_INGEST_UNAVAILABLE_SKIP = 'off'
    await realPass()
    mem.memoryWrite.mockImplementationOnce(async () => { throw new Error((await import('../../src/main/memoryFallbackGuard')).unavailableMessage()) })
    const r = await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    expect(mneme.reflectSoloSession).toHaveBeenCalledTimes(1)
    expect(r).toEqual({ success: true, data: { fired: false, lessons: 0 } })
    const { getSessionCursor, sessionCursorKey } = await import('../../src/main/sessionCursorStore')
    expect(getSessionCursor(sessionCursorKey('/r', 'claude'))).toBeUndefined()
  })

  it.each([
    ['unavailable', async () => (await import('../../src/main/memoryFallbackGuard')).unavailableMessage()],
    ['locked', async () => 'Memory is locked (key-unreadable): the key cannot be read. Nothing new is being saved; open the Memory panel to see why.'],
  ])('a write refused as %s during the pass leaves the cursor where it was, so the next pass reflects the turns again', async (_k, msg) => {
    await realPass()
    const text = await msg()
    mem.memoryWrite.mockImplementationOnce(async () => { throw new Error(text) })
    const r = await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' })
    expect(r).toEqual({ success: true, data: { fired: false, lessons: 0 } })
    const { getSessionCursor, sessionCursorKey } = await import('../../src/main/sessionCursorStore')
    expect(getSessionCursor(sessionCursorKey('/r', 'claude'))).toBeUndefined()
  })

  it('control: a write that lands moves the cursor; a write that fails for another reason stays best effort', async () => {
    const { getSessionCursor, sessionCursorKey } = await import('../../src/main/sessionCursorStore')
    await realPass()
    expect(await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' }))
      .toEqual({ success: true, data: { fired: true, lessons: 1 } })
    expect(getSessionCursor(sessionCursorKey('/r', 'claude'))).toMatchObject({ count: 1 })

    const { resetSessionCursors } = await import('../../src/main/sessionCursorStore')
    resetSessionCursors()
    await realPass()
    mem.memoryWrite.mockImplementationOnce(async () => { throw new Error('content too long') })
    expect(await invoke('memory:reflect-session', { terminalId: 't1', cwd: '/r', agent: 'claude' }))
      .toEqual({ success: true, data: { fired: true, lessons: 1 } })
    expect(getSessionCursor(sessionCursorKey('/r', 'claude'))).toMatchObject({ count: 1 })
  })
})

describe('memory:start-new-key — the only way past LOCKED (Decision 1)', () => {
  it('returns the new status', async () => {
    expect(await invoke('memory:start-new-key')).toEqual({ success: true, data: { ownLocked: false, lockReason: null } })
    expect(mem.startNewMemoryKey).toHaveBeenCalledTimes(1)
  })

  it('surfaces a refusal as {success:false,error}', async () => {
    mem.startNewMemoryKey.mockRejectedValueOnce(new Error("Memory isn't locked — there is no need to start a new key.") as never)
    expect(await invoke('memory:start-new-key')).toEqual({ success: false, error: "Memory isn't locked — there is no need to start a new key." })
  })
})

// ===========================================================================
// Auto-ingest of the live agent event feed into shared memory.
// ===========================================================================
describe('agent-event auto-ingest into memory', () => {
  const feed = (event: any) => eventFeed(event)

  it('writes a swarm message into memory, tagged with the agent that sent it', () => {
    feed({ kind: 'message', summary: 'found the bug', terminalId: 't1', agentType: 'claude', taskId: 'task-9' })
    expect(mem.memoryWrite).toHaveBeenCalledWith({
      agentId: 't1', kind: 'message', content: 'found the bug', tags: ['claude'], taskId: 'task-9',
    }, { lane: 'background' }) // the background lane (WPA fix round 3, R2-M1)
    expect(mockWebContents.send).toHaveBeenCalledWith('agentActivity:event', expect.objectContaining({ kind: 'message' }))
  })

  it('writes a tool_result as a "result" memory and omits an absent taskId key entirely', () => {
    feed({ kind: 'tool_result', summary: 'tests pass', agentType: 'codex' })
    const arg = mem.memoryWrite.mock.calls[0][0]
    expect(arg).toMatchObject({ agentId: 'codex', kind: 'result', content: 'tests pass', tags: ['codex'] })
    expect('taskId' in arg).toBe(false)
  })

  it('falls back to "unknown" when the event names no terminal or agent', () => {
    feed({ kind: 'message', summary: 's' })
    expect(mem.memoryWrite).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'unknown', tags: [] }), { lane: 'background' })
  })

  it('ingests NOTHING for other event kinds, or a summary-less event', () => {
    feed({ kind: 'tool_call', summary: 'ran ls', terminalId: 't1' })
    feed({ kind: 'message', terminalId: 't1' })
    expect(mem.memoryWrite).not.toHaveBeenCalled()
  })

  it('survives a rejected memory write — the live feed must never throw', () => {
    mem.memoryWrite.mockRejectedValueOnce(new Error('store locked'))
    expect(() => feed({ kind: 'message', summary: 's', terminalId: 't1' })).not.toThrow()
  })
})

// --------------------------------------------------------------------------------------------
// Vector RAM + the int8 quantization toggle.
//
// v1.25.16 deleted this IPC along with the tiles it fed. That was half right. The tiles carried live
// PROCESS HEALTH — RSS, heap, GC pauses, event-loop percentiles — polled every 2 s off the thread
// that echoes the user's keystrokes, and they had to go. But the toggle's own numbers never needed
// any of that: `vectorRamStats()` multiplies a row count by a dimension. So the read is back, with
// the health stripped out, and the handler's job is now exactly one thing — hand the renderer enough
// to make an INFORMED choice, including the choice to leave it alone.
// --------------------------------------------------------------------------------------------
describe('memory:get-vector-ram', () => {
  it('returns live vector stats and the persisted choice', async () => {
    const res = await invoke('memory:get-vector-ram')
    expect(res.success).toBe(true)
    expect(res.data.vectors).toBe(1000)
    expect(res.data.dim).toBe(384)
    expect(res.data.quantized).toBe(false)
    expect(res.data.ramBytes).toBe(1000 * 384 * 4)
    expect(res.data.ramBytesFloat).toBe(1000 * 384 * 4)
    expect(res.data.ramBytesInt8).toBe(1000 * 384)
    expect(res.data.persisted).toBe(false)
  })

  // The whole point of the v1.25.16 amputation. A read the UI performs on tab-open must not drag
  // the state of the process off the thread that is trying to echo keystrokes.
  it('carries NO process health — no RSS, no heap, no GC, no event-loop percentiles', async () => {
    const res = await invoke('memory:get-vector-ram')
    expect(res.data.health).toBeUndefined()
    expect(Object.keys(res.data).sort()).toEqual(
      ['dim', 'persisted', 'quantized', 'ramBytes', 'ramBytesFloat', 'ramBytesInt8', 'vectors'],
    )
  })

  it('reports the error instead of throwing when the store cannot be read', async () => {
    mem.vectorRamStats.mockImplementationOnce(() => { throw new Error('store gone') })
    const res = await invoke('memory:get-vector-ram')
    expect(res).toEqual({ success: false, error: 'store gone' })
  })
})

describe('memory:set-vector-quantize', () => {
  // The persisted setting is REAL here (memorySettings is not mocked), and memory:set-primer-limit
  // asserts on the whole settings object — so put it back the way we found it.
  afterEach(async () => { await invoke('memory:set-vector-quantize', { value: false }) })

  it('turning it ON persists the choice AND rebuilds the packed store', async () => {
    const res = await invoke('memory:set-vector-quantize', { value: true })
    expect(res.success).toBe(true)
    expect(mem.setVectorQuantization).toHaveBeenCalledWith(true) // the store was actually rebuilt
    expect(res.data.quantized).toBe(true)
    expect(res.data.persisted).toBe(true)                        // …and the choice will survive restart
    expect(res.data.ramBytes).toBe(1000 * 384)                   // 1 B/component
  })

  it('the persisted choice is what the NEXT read reports', async () => {
    await invoke('memory:set-vector-quantize', { value: true })
    expect((await invoke('memory:get-vector-ram')).data.persisted).toBe(true)
  })

  it('turning it OFF restores exact floats — the de-implement path', async () => {
    await invoke('memory:set-vector-quantize', { value: true })
    const res = await invoke('memory:set-vector-quantize', { value: false })
    expect(mem.setVectorQuantization).toHaveBeenLastCalledWith(false)
    expect(res.data.quantized).toBe(false)
    expect(res.data.persisted).toBe(false)
    expect(res.data.ramBytes).toBe(1000 * 384 * 4) // back to 4 B/component
  })

  it('only a literal true enables it — junk must not silently quantize the brain', async () => {
    for (const junk of [undefined, null, 0, '', 'true', 1, {}]) {
      mem.setVectorQuantization.mockClear()
      await invoke('memory:set-vector-quantize', { value: junk as never })
      expect(mem.setVectorQuantization).toHaveBeenCalledWith(false)
    }
    await invoke('memory:set-vector-quantize')  // no args at all
    expect(mem.setVectorQuantization).toHaveBeenLastCalledWith(false)
  })

  it('reports a rebuild failure rather than lying that it worked', async () => {
    mem.setVectorQuantization.mockImplementationOnce(() => { throw new Error('rebuild failed') })
    const res = await invoke('memory:set-vector-quantize', { value: true })
    expect(res).toEqual({ success: false, error: 'rebuild failed' })
  })
})

// The freeze history is a different animal and it stays dead. Its detector named each stall by
// harvesting a V8 CPU profile ON THE MAIN THREAD — a ~1 s block at a 1.1 GB heap — from the very
// watchdog that reacted to blocking. See tests/electron/noMainThreadInstruments.test.ts.
it('never exposes the freeze-history IPC again', () => {
  expect(ipcHandlers.has('memory:get-stalls')).toBe(false)
})

// WP10: a correction binds to the MEMORY, not to the one tool the user happened to notice
// the bad fact in. Through v1.46 the overlay was applied at exactly ONE call site —
// `memory_search` — so retracting a wrong fact and then watching an agent quote it straight
// back via memory_list / memory_related / memory_graph / memory_pool / memory_anticipate /
// memory_primer was the norm. That is worse than never offering the retract button, because
// the user believes it worked.
describe('MCP read paths honour in-flow corrections', () => {
  afterEach(async () => {
    const { resetMemoryCorrections } = await import('../../src/main/memoryCorrectionStore')
    resetMemoryCorrections()
  })

  const retract = async (id: string) => {
    const { correctMemory } = await import('../../src/main/memoryCorrectionStore')
    correctMemory({ id, kind: 'retract', reason: 'wrong', by: 'david' })
  }

  it('memory_list drops a retracted memory', async () => {
    await retract('bad')
    mem.memoryList.mockReturnValueOnce([
      { id: 'bad', content: 'the key is in .env' },
      { id: 'good', content: 'the build runs on node 22' },
    ])
    expect((await mcp.memoryList({ limit: 5 })).map((r: any) => r.id)).toEqual(['good'])
  })

  it('memory_related drops a retracted memory', async () => {
    await retract('bad')
    mem.memoryRelated.mockResolvedValueOnce([{ id: 'bad', content: 'x', score: 1 }, { id: 'ok', content: 'y', score: 0.5 }])
    expect((await mcp.memoryRelated({ id: 'seed' })).map((r: any) => r.id)).toEqual(['ok'])
  })

  it('memory_graph drops a retracted memory', async () => {
    await retract('bad')
    mem.memoryGraphQuery.mockResolvedValueOnce([{ id: 'bad', content: 'x', score: 1 }, { id: 'ok', content: 'y', score: 0.5 }])
    expect((await mcp.memoryGraph({ id: 'seed' })).map((r: any) => r.id)).toEqual(['ok'])
  })

  it('memory_anticipate drops a retracted memory', async () => {
    await retract('bad')
    mem.memorySearch.mockResolvedValueOnce([
      { id: 'bad', content: 'x', score: 1, memoryType: 'procedural' },
      { id: 'ok', content: 'y', score: 0.9, memoryType: 'procedural' },
    ])
    expect((await mcp.memoryAnticipate({ task: 'the deploy fails with ENOENT' })).map((r: any) => r.id)).toEqual(['ok'])
  })

  it('memory_primer searches through the correction overlay, not around it', async () => {
    await retract('bad')
    mem.memorySearch.mockResolvedValueOnce([{ id: 'bad', content: 'x', score: 1 }, { id: 'ok', content: 'y', score: 0.5 }])
    primer.buildContextPrimer.mockResolvedValueOnce('- digest')
    mneme.competenceSummary.mockReturnValueOnce('')
    mneme.curiosityPrompts.mockReturnValueOnce([])
    await mcp.memoryPrimer({ cwd: 'C:/repos/termpolis' })

    // The primer is handed a SEARCH FUNCTION; assert the one it got is correction-aware
    // rather than asserting which object it is.
    const search = primer.buildContextPrimer.mock.calls.at(-1)![0] as (o: any) => Promise<any[]>
    expect((await search({ query: 'q' })).map((r: any) => r.id)).toEqual(['ok'])
  })

  it('serves the replacement text for an amended memory on an unranked list', async () => {
    const { correctMemory } = await import('../../src/main/memoryCorrectionStore')
    correctMemory({ id: 'm', kind: 'amend', reason: 'moved', by: 'david', replacement: 'the key is in the keychain' })
    mem.memoryList.mockReturnValueOnce([{ id: 'm', content: 'the key is in .env' }])
    expect((await mcp.memoryList({ limit: 5 }))[0].content).toBe('the key is in the keychain')
  })
})

// 1.55: a lesson the substance gate stores but holds back (the `candidate` tag) must not reach an agent
// through ANY tool, with no correction on file for it. One test per tool, because the bug this prevents is
// "hidden in the tool the author thought of, quoted back through the one they did not".
describe('MCP read paths never serve a lesson the substance gate holds back', () => {
  const held = { id: 'held', content: 'held back lesson', tags: ['candidate'], score: 1, memoryType: 'procedural', source: 'claude' }
  const kept = { id: 'kept', content: 'a kept lesson', tags: ['note:x'], score: 0.9, memoryType: 'procedural', source: 'claude' }

  it('memory_search', async () => {
    mem.memorySearch.mockResolvedValueOnce([held, kept])
    expect((await mcp.memorySearch({ query: 'q' })).map((r: any) => r.id)).toEqual(['kept'])
  })

  it('memory_list', async () => {
    mem.memoryList.mockReturnValueOnce([held, kept])
    expect((await mcp.memoryList({ limit: 5 })).map((r: any) => r.id)).toEqual(['kept'])
  })

  it('memory_related', async () => {
    mem.memoryRelated.mockResolvedValueOnce([held, kept])
    expect((await mcp.memoryRelated({ id: 'seed' })).map((r: any) => r.id)).toEqual(['kept'])
  })

  it('memory_graph', async () => {
    mem.memoryGraphQuery.mockResolvedValueOnce([held, kept])
    expect((await mcp.memoryGraph({ id: 'seed' })).map((r: any) => r.id)).toEqual(['kept'])
  })

  it('memory_anticipate', async () => {
    mem.memorySearch.mockResolvedValueOnce([held, kept])
    expect((await mcp.memoryAnticipate({ task: 'the deploy fails with ENOENT' })).map((r: any) => r.id)).toEqual(['kept'])
  })

  it('memory_primer searches through it', async () => {
    mem.memorySearch.mockResolvedValueOnce([held, kept])
    primer.buildContextPrimer.mockResolvedValueOnce('- digest')
    mneme.competenceSummary.mockReturnValueOnce('')
    mneme.curiosityPrompts.mockReturnValueOnce([])
    await mcp.memoryPrimer({ cwd: 'C:/repos/termpolis' })
    const search = primer.buildContextPrimer.mock.calls.at(-1)![0] as (o: any) => Promise<any[]>
    expect((await search({ query: 'q' })).map((r: any) => r.id)).toEqual(['kept'])
  })

  it('memory_pool never pools one', async () => {
    mem.memoryLessons.mockResolvedValueOnce([held, kept])
    await mcp.memoryPool({})
    const pooled = mneme.poolLessons.mock.calls.at(-1)![0] as Array<{ content: string }>
    expect(pooled.map((l) => l.content)).toEqual(['a kept lesson'])
  })

  it('memory_conflicts never compares one', async () => {
    mem.memoryLessons.mockResolvedValueOnce([held, kept])
    await mcp.memoryConflicts({})
    const compared = mneme.detectConflictsNli.mock.calls.at(-1)![0] as Array<{ content: string }>
    expect(compared.map((l) => l.content)).toEqual(['a kept lesson'])
  })

  // The freshness lane lister is a read like the others: since 1.55.0 it goes through the same door (the correction
  // overlay), so a held-back lesson never leaves it, and the tags of what does are still handed to the primer.
  it('the primer\'s freshness lane goes through the same door: a held-back lesson never leaves it, and the tags of the rest are handed along', async () => {
    mem.memoryList.mockResolvedValueOnce([
      { id: 'h', content: 'x', kind: 'note', tags: ['candidate'], ts: 5 },
      { id: 'k', content: 'y', kind: 'note', ts: 4 },
      { id: 't', content: 'z', kind: 'note', tags: ['note:x'], ts: 3 },
    ])
    await invoke('memory:build-primer', { query: 'q', cwd: 'C:/repos/termpolis' })
    const opts = primer.buildContextPrimer.mock.calls.at(-1)![1] as { recent: (o: any) => Promise<any[]> }
    const lane = await opts.recent({ limit: 8, project: 'C:/repos/termpolis', since: 0 })
    expect(lane.map((h) => [h.id, h.tags])).toEqual([['k', undefined], ['t', ['note:x']]])
  })

  it('...and who wrote each, because only a lesson Termpolis itself held back is dropped, not any note carrying the word', async () => {
    mem.memoryList.mockResolvedValueOnce([
      { id: 'h', content: 'x', kind: 'note', agentId: 'mneme', tags: ['candidate'], ts: 5 },
      { id: 'own', content: 'y', kind: 'note', agentId: 'claude', tags: ['candidate'], ts: 4 },
    ])
    await invoke('memory:build-primer', { query: 'q', cwd: 'C:/repos/termpolis' })
    const opts = primer.buildContextPrimer.mock.calls.at(-1)![1] as { recent: (o: any) => Promise<any[]> }
    const lane = await opts.recent({ limit: 8, project: 'C:/repos/termpolis', since: 0 })
    expect(lane.map((h) => [h.id, h.agentId])).toEqual([['own', 'claude']])
  })

  it('an agent\'s own note that carries the word as a tag still comes back from every read', async () => {
    const own = { id: 'own', content: 'interview candidate shortlist', tags: ['candidate'], agentId: 'claude', score: 0.8, memoryType: 'procedural' }
    mem.memorySearch.mockResolvedValueOnce([own])
    expect((await mcp.memorySearch({ query: 'q' })).map((r: any) => r.id)).toEqual(['own'])
    mem.memoryList.mockReturnValueOnce([own])
    expect((await mcp.memoryList({ limit: 5 })).map((r: any) => r.id)).toEqual(['own'])
  })
})

// The searches behind every digest and memory_anticipate drop a retracted memory and a lesson the gate holds back AFTER the
// store has cut the read to its limit, best rows first. A read whose best rows were of that kind used to come back short, or
// empty, with rows the agent may have sitting just behind them (the four doors had the same defect: see doorFill.ts). The store
// here answers the way the real one does: the best rows first, cut to the limit it is given, at most 100.
describe('the searches behind a digest and memory_anticipate ask again, deeper, when hidden rows crowd the page', () => {
  const held = (n: number): any[] => Array.from({ length: n }, (_, i) => ({ id: `k${i + 1}`, content: `held back lesson ${i + 1}`, tags: ['candidate'], agentId: 'mneme', score: 1, memoryType: 'procedural', source: 'claude', importance: 0.9 }))
  const kept = (n: number): any[] => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, content: `a kept lesson ${i + 1}`, tags: ['note:x'], score: 0.8, memoryType: 'procedural', source: 'claude', importance: 0.7 }))
  const notes = (n: number): any[] => Array.from({ length: n }, (_, i) => ({ id: `n${i + 1}`, content: `note ${i + 1}`, source: 'claude-notes', agentId: 'claude-notes', tags: ['type:reference', `note:n${i + 1}.md`], score: 1, memoryType: 'summary', importance: 0.9, project: 'billing' }))
  const faithful = (rows: any[]) => async (o: any) => rows.slice(0, Math.min(Math.max(o.limit ?? 10, 1), 100)) as never
  const asked = (): unknown[] => mem.memorySearch.mock.calls.map((c) => (c[0] as { limit?: number }).limit)
  /** The very search function every digest is built from (the Memory panel's, the launch check's, memory_primer's, exec's). */
  const digestSearch = async (): Promise<(o: any) => Promise<any[]>> => {
    primer.buildContextPrimer.mockResolvedValueOnce('- digest')
    await invoke('memory:build-primer', { query: 'q', cwd: 'C:/repos/termpolis' })
    return primer.buildContextPrimer.mock.calls.at(-1)![0] as (o: any) => Promise<any[]>
  }

  // The correction overlay is module state: a retraction made here must not reach the next test.
  const forgetCorrections = async (): Promise<void> => { (await import('../../src/main/memoryCorrectionStore')).resetMemoryCorrections() }
  beforeEach(async () => {
    await forgetCorrections()
    mem.memorySearch.mockReset()
    mem.memorySearch.mockImplementation(async () => [] as any[])
    await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: false })
  })
  afterEach(async () => {
    await forgetCorrections()
    mem.memorySearch.mockReset()
    mem.memorySearch.mockImplementation(async () => [] as any[])
  })

  it.each([5, 10, 40])('gives a digest the %i rows it asks for when 30 held-back lessons hold the best places', async (limit) => {
    mem.memorySearch.mockImplementation(faithful([...held(30), ...kept(60)]))
    const search = await digestSearch()
    mem.memorySearch.mockClear()
    const got = await search({ query: 'q', limit })
    expect(got.map((r: any) => r.id)).toEqual(Array.from({ length: limit }, (_, i) => `c${i + 1}`))
  })

  it('asks for what the digest asked for first, then twice that, and never above the most the store gives', async () => {
    mem.memorySearch.mockImplementation(faithful([...held(150), ...kept(5)]))
    const search = await digestSearch()
    mem.memorySearch.mockClear()
    expect(await search({ query: 'q', limit: 40 })).toEqual([]) // 150 held back ahead of everything: nothing it may show within the store's reach
    expect(asked()).toEqual([40, 80, 100])
  })

  it('starts from the store\'s own default when no limit is named', async () => {
    mem.memorySearch.mockImplementation(faithful([...held(15), ...kept(12)]))
    const search = await digestSearch()
    mem.memorySearch.mockClear()
    const got = await search({ query: 'q' })
    expect(got.map((r: any) => r.id)).toEqual(Array.from({ length: 10 }, (_, i) => `c${i + 1}`)) // the 10 it would have read
    expect(asked()).toEqual([undefined, 20, 40]) // a page of 20 that came back cut short may have more behind it: one more ask finds there is not
  })

  it('asks the store once when nothing was hidden', async () => {
    mem.memorySearch.mockImplementation(faithful(kept(60)))
    const search = await digestSearch()
    mem.memorySearch.mockClear()
    expect(await search({ query: 'q', limit: 5 })).toHaveLength(5)
    expect(asked()).toEqual([5])
  })

  it('asks the store once when it had no more to give than was asked for', async () => {
    mem.memorySearch.mockImplementation(faithful([...held(2), ...kept(2)]))
    const search = await digestSearch()
    mem.memorySearch.mockClear()
    expect((await search({ query: 'q', limit: 10 })).map((r: any) => r.id)).toEqual(['c1', 'c2'])
    expect(asked()).toEqual([10])
  })

  it('does the same for what someone retracted, which the overlay drops after the cut as well', async () => {
    const { correctMemory } = await import('../../src/main/memoryCorrectionStore')
    for (const id of ['c1', 'c2']) correctMemory({ id, kind: 'retract', reason: 'wrong', by: 'david' })
    mem.memorySearch.mockImplementation(faithful(kept(20)))
    const search = await digestSearch()
    mem.memorySearch.mockClear()
    expect((await search({ query: 'q', limit: 3 })).map((r: any) => r.id)).toEqual(['c3', 'c4', 'c5'])
    expect(asked()).toEqual([3, 6])
  })

  it('leaves the options it was given alone but for the limit', async () => {
    mem.memorySearch.mockImplementation(faithful([...held(4), ...kept(10)]))
    const search = await digestSearch()
    mem.memorySearch.mockClear()
    await search({ query: 'q', limit: 4, project: 'C:/repos/termpolis' })
    expect(mem.memorySearch.mock.calls.map((c) => c[0])).toEqual([
      { query: 'q', limit: 4, project: 'C:/repos/termpolis' },
      { query: 'q', limit: 8, project: 'C:/repos/termpolis' },
    ])
  })

  describe('memory_anticipate', () => {
    const task = 'the deploy fails with ENOENT'

    it('reads its window of rows an agent may be handed: 30 saved notes at the top do not eat it', async () => {
      mem.memorySearch.mockImplementation(faithful([...notes(30), ...kept(10)]))
      const got = await mcp.memoryAnticipate({ task, limit: 2 })
      expect(got.map((r: any) => r.id)).toEqual(['c1', 'c2'])
      expect(asked().slice(0, 2)).toEqual([16, 32]) // 2 x 8, then twice that
    })

    // The default limit is 5, so the window is 40. The most the store gives is 100: a first read of 40 still has room to go deeper,
    // 40 -> 80 -> 100. (With a ceiling of 40 the first read would be the last, and 60 notes at the top would leave an empty answer.)
    it('at the default limit reads a window of 40 and goes deeper, to the most the store gives, under a crowd of notes', async () => {
      mem.memorySearch.mockImplementation(faithful([...notes(60), ...kept(60)]))
      const got = await mcp.memoryAnticipate({ task })
      expect(got.map((r: any) => r.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5'])
      expect(asked().slice(0, 3)).toEqual([40, 80, 100])
    })

    it('still reads the window once when there was nothing to hide', async () => {
      mem.memorySearch.mockImplementation(faithful(kept(30)))
      expect((await mcp.memoryAnticipate({ task, limit: 2 })).map((r: any) => r.id)).toEqual(['c1', 'c2'])
      expect(asked()).toEqual([16])
    })

    it('hands the general notes along once notes may help in other projects, and reads the window once', async () => {
      await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
      mem.memorySearch.mockImplementation(faithful([...notes(30), ...kept(10)]))
      const got = await mcp.memoryAnticipate({ task, limit: 2 })
      expect(got.map((r: any) => r.id)).toEqual(['n1', 'n2']) // type:reference travels; the importance bar (0.6) holds
      expect(asked()).toEqual([16])
    })
  })
})

// =========================================================================
// recall noting — the half that makes outcome grounding possible
// =========================================================================
// An outcome can only be charged back to the memories that informed it if something remembered
// WHICH memories were served into that project. These are the two recall paths that carry a
// project: everything else (memory_anticipate, memory_list) has no attribution key, and guessing
// one would charge a failure to memories that had nothing to do with it.

// The outcome is written into the activity record, which memory_audit hands to every agent: it says HOW MANY memories an outcome
// was charged to and never which project, or one project's agent would learn what else is being worked on. PRIVACY.md and
// DOCUMENTATION.md say "never which project".
describe('the activity record\'s line for an outcome', () => {
  beforeEach(() => recalls.resetRecallLedger())

  const learnLines = (): unknown[] => mneme.auditMemory.mock.calls.map((c: any[]) => c[0]).filter((e: any) => e?.event === 'learn' && e.kind === 'feedback')

  it('charges a commit that landed to the recalled memories and names no project', async () => {
    mem.memorySearch.mockResolvedValueOnce([{ id: 'm1', content: 'a' }, { id: 'm2', content: 'b' }])
    await mcp.memorySearch({ query: 'q', project: 'C:\\w\\billing-ledger-team' })
    mneme.auditMemory.mockClear()
    mem.memoryFeedback.mockClear()
    expect((await invoke('git:commit', { cwd: 'C:\\w\\billing-ledger-team', message: 'feat: x' })).success).toBe(true)
    expect(learnLines()).toEqual([{ event: 'learn', kind: 'feedback', detail: 'outcome success → 2 recalled memories reinforced' }])
    expect(JSON.stringify(learnLines())).not.toMatch(/billing|ledger|team/i)
    expect(mem.memoryFeedback).toHaveBeenCalledTimes(2)
  })

  it('writes no line when nothing was recalled for the project', async () => {
    mneme.auditMemory.mockClear()
    await invoke('git:commit', { cwd: 'C:\\w\\nothing-recalled', message: 'feat: x' })
    expect(learnLines()).toEqual([])
  })
})

describe('recall noting — a recall is remembered long enough for the outcome to find it', () => {
  beforeEach(() => recalls.resetRecallLedger())

  it('notes a project-scoped search, so a later outcome in that project can charge it', async () => {
    mem.memorySearch.mockResolvedValueOnce([{ id: 'm1', content: 'a' }, { id: 'm2', content: 'b' }])
    await mcp.memorySearch({ query: 'q', project: 'C:/repos/termpolis' })
    expect(recalls.claimRecalled('termpolis', Date.now()).sort()).toEqual(['m1', 'm2'])
  })

  it('does not note a search with no project — there is nothing to attribute it to', async () => {
    mem.memorySearch.mockResolvedValueOnce([{ id: 'm1', content: 'a' }])
    await mcp.memorySearch({ query: 'q' })
    expect(recalls.claimRecalled('', Date.now())).toEqual([])
    expect(recalls.claimRecalled('termpolis', Date.now())).toEqual([])
  })

  it('notes what the primer injected — the biggest single recall an agent ever gets', async () => {
    mem.memorySearch.mockResolvedValue([{ id: 'p1', content: 'primed' }])
    primer.buildContextPrimer.mockImplementationOnce(async (search: (a: { query: string; limit?: number }) => Promise<unknown[]>) => {
      await search({ query: 'anything', limit: 5 })
      return '- [claude] primed'
    })
    await mcp.memoryPrimer({ cwd: 'C:/repos/termpolis' })
    expect(recalls.claimRecalled('termpolis', Date.now())).toEqual(['p1'])
  })
})

// ===========================================================================
// Claude Code's saved notes (1.55.0): how index.ts wires them. The pass, the undo and the status are spies
// (see notesMock); the settings, the sync status and the corrections are the real ones.
// ===========================================================================
describe('Claude Code\'s saved notes: the wiring in index.ts', () => {
  const NO_RUN = { chunksWritten: 0, truncated: false }
  const lockedOnce = (): void => { mem.getSyncStatus.mockResolvedValueOnce({ ownLocked: true, lockReason: 'key-unreadable' } as never) }
  const depsOfLastPass = (): any => { const calls = notesMock.runClaudeNotesIngest.mock.calls; return calls[calls.length - 1][0] }

  afterEach(async () => {
    integration.granted = undefined
    notesMock.runClaudeNotesIngest.mockReset()
    notesMock.runClaudeNotesIngest.mockImplementation(async () => NO_RUN)
    notesMock.removeImportedNotes.mockClear()
    notesMock.finishQueuedRemovals.mockReset()
    notesMock.finishQueuedRemovals.mockImplementation(async () => ({ removed: 0, failed: 0 }))
    // Back to the defaults, whatever a test chose: notes on, sharing off.
    await invoke('memory:set-notes-settings', { indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
  })

  it('the full pass runs the notes pass, adds what it stored to the pass total, and carries its backlog forward', async () => {
    notesMock.runClaudeNotesIngest.mockResolvedValueOnce({ chunksWritten: 3, truncated: true })
    expect(await indexer.run()).toEqual({ written: 4 + 3, more: true }) // the conversation ingest wrote 4
    expect(notesMock.runClaudeNotesIngest).toHaveBeenCalledTimes(1)
  })

  it('runs it before the index is persisted, so the notes are in the persisted graph', async () => {
    const order: string[] = []
    notesMock.runClaudeNotesIngest.mockImplementationOnce(async () => { order.push('notes'); return NO_RUN })
    mem.persistMemoryIndex.mockImplementationOnce(async () => { order.push('persist') })
    await indexer.run()
    expect(order).toEqual(['notes', 'persist'])
  })

  it('a failing notes pass costs the tick nothing else', async () => {
    notesMock.runClaudeNotesIngest.mockRejectedValueOnce(new Error('disk gone'))
    mneme.runConsolidation.mockClear()
    expect(await indexer.run()).toEqual({ written: 4, more: false })
    expect(mneme.runConsolidation).toHaveBeenCalled()
    expect(mneme.runWeave).toHaveBeenCalled()
  })

  // v1.49 left an install an older Termpolis connected, and nobody has asked since, working in a narrower form until its owner
  // answers the one-time review. The saved notes are a read that did not exist then, so they wait for the answer: the pass, and
  // the panel that says whether it can run, ask whether the user said yes.
  it('waits for a yes: an install connected by an older version that nobody has asked does not start the import', async () => {
    integration.granted = false // what an unasked older install answers to "said yes"
    await indexer.run()
    const d = depsOfLastPass()
    expect(await d.connected()).toBe(false)
    expect((await invoke('memory:get-notes-settings')).data.connected).toBe(false)
    integration.granted = true // the owner answers the review with yes
    expect(await d.connected()).toBe(true)
    expect((await invoke('memory:get-notes-settings')).data.connected).toBe(true)
  })

  it('asks whether the user said yes and nothing broader: the answer is the ledger\'s, whatever the agents\' configs say', async () => {
    // The mocked fs holds no ledger, so any other question (the status's connected) would answer no here: only the granted
    // answer says yes.
    integration.granted = true
    await indexer.run()
    expect(await depsOfLastPass().connected()).toBe(true)
  })

  it('the fast pass never runs it: notes are checked on the slow tick only', async () => {
    await indexer.fastRun()
    expect(notesMock.runClaudeNotesIngest).not.toHaveBeenCalled()
  })

  it('a locked brain does not run it', async () => {
    lockedOnce()
    await expect(indexer.run()).resolves.toEqual({ written: 0 })
    expect(notesMock.runClaudeNotesIngest).not.toHaveBeenCalled()
  })

  it('hands the pass the real switch, the real consent, the noteRoots seam, the real store calls and the quit signal', async () => {
    const { noteRoots, realNotesFs } = await import('../../src/main/claudeNotesIngest')
    await indexer.run()
    const d = depsOfLastPass()
    expect(d.roots).toBe(noteRoots)
    expect(d.fs).toBe(realNotesFs)
    // The switch is memorySettings' (on by default); consent is the agent-integration ledger's (not granted here).
    expect(d.enabled()).toBe(true)
    await invoke('memory:set-notes-settings', { indexClaudeNotes: false })
    expect(d.enabled()).toBe(false)
    expect(await d.connected()).toBe(false)
    // The store: the memory client's own write / delete / list.
    mem.memoryWrite.mockClear()
    await d.store.write({ agentId: 'claude-notes', content: 'x' })
    // The notes pass writes and removes on the background lane (WPA fix round 3, R2-M1).
    expect(mem.memoryWrite).toHaveBeenCalledWith({ agentId: 'claude-notes', content: 'x' }, { lane: 'background' })
    await d.store.remove('mem-1')
    expect(mem.memoryDelete).toHaveBeenCalledWith('mem-1', undefined, { lane: 'background' })
    await d.store.list({ agentId: 'claude-notes', limit: 5 })
    expect(mem.memoryList).toHaveBeenCalledWith({ agentId: 'claude-notes', limit: 5 })
    expect(d.stopped()).toBe(false)
    // The manifest lives beside the other app data, and a read of an absent one is null.
    expect(typeof d.manifest.read).toBe('function')
  })

  // An idle pass (the switch is off, or the agents are not connected) reads nothing, so it cannot retry a removal that memory
  // being locked left queued ("Remove imported notes" turns the switch off first). The tick finishes those itself.
  describe('a pass that stayed idle', () => {
    it('is followed by finishing the removals still queued, handed the same deps', async () => {
      for (const idle of ['off', 'not-connected']) {
        notesMock.finishQueuedRemovals.mockClear()
        notesMock.runClaudeNotesIngest.mockResolvedValueOnce({ chunksWritten: 0, truncated: false, idle })
        await indexer.run()
        expect(notesMock.finishQueuedRemovals, idle).toHaveBeenCalledTimes(1)
        const d = notesMock.finishQueuedRemovals.mock.calls[0][0]
        expect(typeof d.store.remove).toBe('function')
        expect(d.enabled).toBe(depsOfLastPass().enabled)
      }
    })

    it('is not, when the pass ran: its own first step retires the queue', async () => {
      await indexer.run()
      expect(notesMock.runClaudeNotesIngest).toHaveBeenCalled()
      expect(notesMock.finishQueuedRemovals).not.toHaveBeenCalled()
    })

    it('costs the tick nothing when the finishing fails', async () => {
      const baseline = await indexer.run() // what a tick with a quiet notes pass does
      notesMock.runClaudeNotesIngest.mockResolvedValueOnce({ chunksWritten: 0, truncated: false, idle: 'off' })
      notesMock.finishQueuedRemovals.mockRejectedValueOnce(new Error('memory is locked'))
      await expect(indexer.run()).resolves.toEqual(baseline)
      expect(notesMock.finishQueuedRemovals).toHaveBeenCalledTimes(1)
    })
  })

  it('tells the pass which computer this is once the store says so (memory sync), and none before', async () => {
    await indexer.run()
    const d = depsOfLastPass()
    expect(await d.ownOrigin()).toBeUndefined() // the store reports no device id today
    mem.getSyncStatus.mockResolvedValueOnce({ deviceId: 'laptop-7' } as never)
    expect(await d.ownOrigin()).toBe('laptop-7')
    mem.getSyncStatus.mockResolvedValueOnce({ deviceId: '' } as never)
    expect(await d.ownOrigin()).toBeUndefined()
    mem.getSyncStatus.mockResolvedValueOnce({ deviceId: 42 } as never)
    expect(await d.ownOrigin()).toBeUndefined()
  })

  describe('memory:get-notes-settings / memory:set-notes-settings / memory:remove-imported-notes', () => {
    it('says whether memory is locked, from the same answer every other writer is held by', async () => {
      expect((await invoke('memory:get-notes-settings')).data.locked).toBe(false)
      lockedOnce()
      expect((await invoke('memory:get-notes-settings')).data.locked).toBe(true)
      expect((await invoke('memory:get-notes-settings')).data.locked).toBe(false) // and only the once
    })

    // Three places hand the notes record to something: the pass, the Settings status and Clear memory. If any asked a folder other than
    // the app-data one, the pass would keep one record and Settings count another, and nothing else would notice. `fs` is a spy in this
    // file and the other folder names answer with folders of their own, so the file each one reads is the proof.
    it('reads the same record in the pass, in the Settings status and in Clear memory: the one file in the user data folder', async () => {
      const file = path.join(USER_DATA, NOTES_MANIFEST_FILE)
      const readsOf = async (io: { read: () => Promise<string | null> }): Promise<string[]> => {
        fsMock.promises.readFile.mockClear()
        await io.read()
        return fsMock.promises.readFile.mock.calls.map((c: unknown[]) => String(c[0]))
      }
      notesMock.notesStatus.mockClear()
      await invoke('memory:get-notes-settings')
      expect(await readsOf(notesMock.notesStatus.mock.calls[0][0])).toEqual([file])
      await indexer.run()
      expect(await readsOf(depsOfLastPass().manifest)).toEqual([file])
      notesMock.clearNotesRecord.mockClear()
      await invoke('memory:clear')
      expect(await readsOf((notesMock.clearNotesRecord.mock.calls[0] as unknown as [{ manifest: { read: () => Promise<string | null> } }])[0].manifest)).toEqual([file])
    })

    it('answers with both switches at their defaults, whether the agents are connected, and the status', async () => {
      const res = await invoke('memory:get-notes-settings')
      expect(res).toEqual({
        success: true,
        data: {
          indexClaudeNotes: true,
          shareNotesAcrossProjects: false,
          connected: false,
          locked: false,
          status: { notes: 3, chunks: 4, projects: 2, lastAt: 1700000000000, noProject: 0, secretsRedacted: 0, pending: 0 },
        },
      })
    })

    it('changes a switch, and the change is the real setting, kept on disk', async () => {
      const res = await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
      expect(res.data).toMatchObject({ indexClaudeNotes: true, shareNotesAcrossProjects: true })
      // The settings file is replaced whole: the new text is written to a copy beside it, and the copy renamed over the file.
      const copy = fsMock.writeFileSync.mock.calls.find(([f, text]) => /memory-settings\.json\.termpolis-\d+\.tmp$/.test(String(f)) && JSON.parse(String(text)).shareNotesAcrossProjects === true)
      expect(copy).toBeDefined()
      expect(fsMock.renameSync.mock.calls.some(([from, to]) => from === copy![0] && String(to).endsWith('memory-settings.json'))).toBe(true)
    })

    it('turning the notes on starts a pass at once, unless memory is locked', async () => {
      await invoke('memory:set-notes-settings', { indexClaudeNotes: false })
      notesMock.runClaudeNotesIngest.mockClear()
      await invoke('memory:set-notes-settings', { indexClaudeNotes: true })
      await vi.waitFor(() => expect(notesMock.runClaudeNotesIngest).toHaveBeenCalledTimes(1), { timeout: 10_000 })

      await invoke('memory:set-notes-settings', { indexClaudeNotes: false })
      notesMock.runClaudeNotesIngest.mockClear()
      lockedOnce()
      await invoke('memory:set-notes-settings', { indexClaudeNotes: true })
      await new Promise((r) => setTimeout(r, 30))
      expect(notesMock.runClaudeNotesIngest).not.toHaveBeenCalled()
    })

    it('a pass started that way which fails is not an unhandled rejection', async () => {
      await invoke('memory:set-notes-settings', { indexClaudeNotes: false })
      notesMock.runClaudeNotesIngest.mockRejectedValueOnce(new Error('boom'))
      await invoke('memory:set-notes-settings', { indexClaudeNotes: true })
      await new Promise((r) => setTimeout(r, 30))
      expect(notesMock.runClaudeNotesIngest).toHaveBeenCalled()
    })

    it('"Remove imported notes" turns the import off, then removes with the same deps a pass gets', async () => {
      const res = await invoke('memory:remove-imported-notes')
      expect(res.success).toBe(true)
      expect(res.data).toMatchObject({ removed: 2, failed: 0, settings: { indexClaudeNotes: false } })
      expect(notesMock.removeImportedNotes).toHaveBeenCalledTimes(1)
      expect(typeof notesMock.removeImportedNotes.mock.calls[0][0].store.remove).toBe('function')
      expect((await invoke('memory:get-notes-settings')).data.indexClaudeNotes).toBe(false)
    })
  })

  describe('memory_search lends general notes to another project only when both switches say so', () => {
    const own = { id: 'own1', content: 'billing own result', score: 0.9, project: 'billing', source: 'claude', agentId: 'claude-history', tags: [] as string[] }
    const lendable = { id: 'note1', content: 'a reference note from the app project', score: 0.8, project: 'app', source: 'claude-notes', agentId: 'claude-notes', tags: ['type:reference', 'note:a.md'] }
    const projectNote = { ...lendable, id: 'note2', tags: ['type:project', 'note:b.md'] }
    const backend = (): void => {
      mem.memorySearch.mockImplementation(async (o: any) => (o.agentId === 'claude-notes' ? [projectNote, lendable] : [own]) as never)
    }
    const ask = (over: Record<string, unknown> = {}) => mcp.memorySearch({ query: 'cache', limit: 5, project: 'C:\\w\\billing', ...over })

    afterEach(() => { mem.memorySearch.mockReset(); mem.memorySearch.mockImplementation(async () => [] as any[]) })

    it('does not, by default', async () => {
      backend()
      expect((await ask()).map((r: any) => r.id)).toEqual(['own1'])
      expect(mem.memorySearch).toHaveBeenCalledTimes(1)
    })

    it('does not when only the import switch is on', async () => {
      backend()
      await invoke('memory:set-notes-settings', { indexClaudeNotes: true, shareNotesAcrossProjects: false, distillWithHaiku: false, rerankSearch: true })
      expect((await ask()).map((r: any) => r.id)).toEqual(['own1'])
    })

    it('goes by the sharing switch alone: copies already made stay in use after the import is turned off', async () => {
      backend()
      await invoke('memory:set-notes-settings', { indexClaudeNotes: false, shareNotesAcrossProjects: true })
      expect((await ask()).map((r: any) => r.id)).toEqual(['own1', 'note1'])
    })

    it('does, after the project\'s own results, one project note left out, when sharing is on', async () => {
      backend()
      await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
      expect((await ask()).map((r: any) => r.id)).toEqual(['own1', 'note1'])
      expect(mem.memorySearch).toHaveBeenLastCalledWith({ query: 'cache', limit: 6, agentId: 'claude-notes', lane: 'interactive' })
    })

    it('lends nothing to a search that names no project', async () => {
      backend()
      await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
      expect((await ask({ project: undefined })).map((r: any) => r.id)).toEqual(['own1'])
    })

    // A caller that asked for one agent's memories, one kind, or one task's, asked for something narrower than the notes it
    // would be handed: the extra notes would be more than it asked for.
    it.each([['an agent', { agentId: 'codex' }], ['a kind', { kind: 'result' }], ['a task', { taskId: 'T-123' }]])(
      'lends nothing to a search that is filtered to %s',
      async (_name, filter) => {
        backend()
        await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
        expect((await ask(filter)).map((r: any) => r.id)).toEqual(['own1'])
        expect(mem.memorySearch).toHaveBeenCalledTimes(1) // and no extra search was even made
      },
    )

    it('never lends beyond the limit the search was given', async () => {
      backend()
      await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
      expect((await ask({ limit: 1 })).map((r: any) => r.id)).toEqual(['own1']) // the project's own result fills it
      expect((await ask({ limit: 2 })).map((r: any) => r.id)).toEqual(['own1', 'note1'])
      expect((await ask({ limit: 'abc' })).map((r: any) => r.id)).toEqual(['own1']) // a limit the store cannot read gets nothing lent
    })

    // The project the model passes is usually its working directory, a path. Notes are told apart by slug, so the lender has to
    // compare THIS project's slug and not the path it was given: a path never equals a slug, and a note of the project's own
    // name would be lent back to it as if it came from another project.
    it('compares the project by its slug when the model passes a path', async () => {
      const sameName = { ...lendable, id: 'note3', project: 'billing', tags: ['type:reference', 'note:c.md'] }
      mem.memorySearch.mockImplementation(async (o: any) => (o.agentId === 'claude-notes' ? [sameName, lendable] : [own]) as never)
      await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
      expect((await ask({ project: 'C:\\work\\billing' })).map((r: any) => r.id)).toEqual(['own1', 'note1'])
    })

    // The wall is at every door an agent reads through, not only the two that know which project is asking. A read that names no
    // project (memory_search and memory_list without `project`, and the graph walks, which start from a memory and not a
    // project) cannot say whose notes it may have: it gets none while the switch is off, and the general kinds once it is on.
    // What the store itself scopes to a project (a search or a listing that names one) is left as the store gave it.
    describe('the doors that name no project', () => {
      const mine = { id: 'mine', content: 'billing own result', ts: 5, score: 0.9, project: 'billing', source: 'claude-notes', agentId: 'claude-notes', tags: ['type:project', 'note:own.md'] }
      const ref = { ...lendable, id: 'ref1' }
      const chunk = { ...own, id: 'chunk1' }
      const everything = (): any[] => [chunk, ref, projectNote, { ...ref, id: 'user1', tags: ['type:user', 'note:u.md'] }, { ...ref, id: 'untyped1', tags: ['type:untyped', 'note:x.md'] }]
      const ids = (rows: any[]): string[] => rows.map((r) => r.id)
      const sharing = (on: boolean) => invoke('memory:set-notes-settings', { shareNotesAcrossProjects: on })

      afterEach(async () => {
        const { resetMemoryCorrections } = await import('../../src/main/memoryCorrectionStore')
        resetMemoryCorrections()
        mem.memoryList.mockReset(); mem.memoryList.mockImplementation(async () => [{ id: 'l1' }] as any[])
        mem.memoryRelated.mockReset(); mem.memoryRelated.mockImplementation(async () => [{ id: 'r1' }] as any[])
        mem.memoryGraphQuery.mockReset(); mem.memoryGraphQuery.mockImplementation(async () => ({ nodes: [], edges: [] }) as any)
      })

      describe.each([
        ['memory_search', (over: Record<string, unknown>) => mcp.memorySearch({ query: 'cache', limit: 20, ...over }), (rows: any[]) => mem.memorySearch.mockImplementation(async () => rows as never)],
        ['memory_list', (over: Record<string, unknown>) => mcp.memoryList({ limit: 20, ...over }), (rows: any[]) => mem.memoryList.mockImplementation(async () => rows as never)],
      ])('%s', (_name, call, backend) => {
        it('returns no saved note by default, and everything else', async () => {
          backend(everything())
          expect(ids(await call({}))).toEqual(['chunk1'])
        })

        it('returns the general kinds once notes may help in other projects, never a project note or an untyped one', async () => {
          backend(everything())
          await sharing(true)
          expect(ids(await call({}))).toEqual(['chunk1', 'ref1', 'user1'])
        })

        it('leaves what the store scoped to the named project alone, this project\'s own notes included', async () => {
          backend([chunk, mine])
          expect(ids(await call({ project: 'C:\\w\\billing' }))).toEqual(['chunk1', 'mine'])
        })
      })

      describe.each([
        ['memory_related', (over: Record<string, unknown> = {}) => mcp.memoryRelated({ id: 'seed', ...over }), (rows: any[]) => mem.memoryRelated.mockImplementation(async () => rows as never)],
        ['memory_graph', (over: Record<string, unknown> = {}) => mcp.memoryGraph({ id: 'seed', ...over }), (rows: any[]) => mem.memoryGraphQuery.mockImplementation(async () => rows as never)],
      ])('%s, a walk the store auto-links across projects', (_name, call, backend) => {
        it('reaches no saved note by default, and every other memory', async () => {
          backend(everything())
          expect(ids(await call())).toEqual(['chunk1'])
        })

        it('reaches the general kinds once notes may help in other projects', async () => {
          backend(everything())
          await sharing(true)
          expect(ids(await call())).toEqual(['chunk1', 'ref1', 'user1'])
        })

        it('still hides what was retracted, whatever the notes switch says', async () => {
          const { correctMemory } = await import('../../src/main/memoryCorrectionStore')
          correctMemory({ id: 'chunk1', kind: 'retract', reason: 'wrong', by: 'david' })
          backend([chunk, { ...chunk, id: 'chunk2' }])
          expect(ids(await call())).toEqual(['chunk2'])
        })
      })

      // The store cuts a read to its limit, best first, BEFORE the door drops what the agent may not be handed. A note is stored at
      // importance 0.9 and matches the topic it was written about, so a read whose best rows were notes used to come back short,
      // or empty, with rows the agent may have sitting just behind them. The store here answers the way the real one does: the
      // best rows first, cut to the limit it is given.
      describe('a read whose best rows are ones the agent may not be handed', () => {
        const noteRows = (n: number, type = 'reference'): any[] => Array.from({ length: n }, (_, i) => ({ ...lendable, id: `n${i + 1}`, tags: [`type:${type}`, `note:n${i + 1}.md`] }))
        const chunks = (n: number): any[] => Array.from({ length: n }, (_, i) => ({ ...chunk, id: `c${i + 1}` }))
        const held = (n: number): any[] => Array.from({ length: n }, (_, i) => ({ ...chunk, id: `k${i + 1}`, agentId: 'mneme', tags: ['candidate'] }))
        const faithful = (rows: any[], dflt: number, ceiling: number) => async (o: any) => rows.slice(0, Math.min(Math.max(o.limit ?? dflt, 1), ceiling)) as never
        const sharing = (on: boolean) => invoke('memory:set-notes-settings', { shareNotesAcrossProjects: on })

        beforeEach(async () => { await sharing(false) })
        afterEach(() => {
          mem.memorySearch.mockReset(); mem.memorySearch.mockImplementation(async () => [] as any[])
        })

        // The numbers each door reads a missing limit and a deep one by are the store's own (swarmMemory.ts): what it reads when
        // none is named (10, 50, 5, 20), and the most it gives in one read (100, 500, 100; the graph walk has no clamp and is held to 100).
        const LADDERS = {
          memory_search: { asked30: [30, 60, 100], none: [undefined, 20, 40, 80, 100] },
          memory_list: { asked30: [30, 60, 120, 240, 480, 500], none: [undefined, 100, 200, 400, 500] },
          memory_related: { asked30: [30, 60, 100], none: [undefined, 10, 20, 40, 80, 100] },
          memory_graph: { asked30: [30, 60, 100], none: [undefined, 40, 80, 100] },
        } as const
        describe.each([
          ['memory_search', (over: Record<string, unknown>) => mcp.memorySearch({ query: 'cache', ...over }), (rows: any[]) => mem.memorySearch.mockImplementation(faithful(rows, 10, 100)), () => mem.memorySearch],
          ['memory_list', (over: Record<string, unknown>) => mcp.memoryList({ ...over }), (rows: any[]) => mem.memoryList.mockImplementation(faithful(rows, 50, 500)), () => mem.memoryList],
          ['memory_related', (over: Record<string, unknown>) => mcp.memoryRelated({ id: 'seed', ...over }), (rows: any[]) => mem.memoryRelated.mockImplementation(faithful(rows, 5, 100)), () => mem.memoryRelated],
          ['memory_graph', (over: Record<string, unknown>) => mcp.memoryGraph({ id: 'seed', ...over }), (rows: any[]) => mem.memoryGraphQuery.mockImplementation(faithful(rows, 20, 1000)), () => mem.memoryGraphQuery],
        ])('%s', (name, call, backend, spy) => {
          it('never asks the store for more than it gives in one read, and starts from the number it would have used', async () => {
            const ladder = LADDERS[name as keyof typeof LADDERS]
            backend(noteRows(700))
            await sharing(false)
            spy().mockClear()
            expect(await call({ limit: 30 })).toEqual([])
            expect(spy().mock.calls.map((c: any[]) => c[0].limit)).toEqual(ladder.asked30)
            spy().mockClear()
            expect(await call({})).toEqual([])
            expect(spy().mock.calls.map((c: any[]) => c[0].limit)).toEqual(ladder.none)
          })

          it.each([3, 5, 10])('still gives an agent %i rows when 12 notes hold the best places and notes may not travel', async (limit) => {
            backend([...noteRows(12), ...chunks(30)])
            await sharing(false)
            const got = ids(await call({ limit }))
            expect(got).toEqual(Array.from({ length: limit }, (_, i) => `c${i + 1}`))
          })

          it('does the same when the notes are project notes, which never travel even once notes may', async () => {
            backend([...noteRows(12, 'project'), ...chunks(30)])
            await sharing(true)
            expect(ids(await call({ limit: 5 }))).toEqual(['c1', 'c2', 'c3', 'c4', 'c5'])
          })

          it('counts the general notes as results once notes may help in other projects, and never goes above the limit', async () => {
            backend([...noteRows(2), ...noteRows(6, 'project').map((n, i) => ({ ...n, id: `p${i + 1}` })), ...chunks(30)])
            await sharing(true)
            // (memory_search puts what it serves in score order, which differs between a note and a chunk in these fixtures)
            expect(ids(await call({ limit: 5 })).sort()).toEqual(['c1', 'c2', 'c3', 'n1', 'n2'])
          })

          it('asks the store once when there was nothing to hide', async () => {
            backend(chunks(30))
            await sharing(false)
            spy().mockClear()
            expect(ids(await call({ limit: 4 }))).toEqual(['c1', 'c2', 'c3', 'c4'])
            expect(spy()).toHaveBeenCalledTimes(1)
          })

          it('returns what there is when everything the store holds is hidden, and stops asking', async () => {
            backend(noteRows(4))
            await sharing(false)
            spy().mockClear()
            expect(await call({ limit: 3 })).toEqual([])
            expect(spy().mock.calls.length).toBeLessThanOrEqual(3) // 3, then 6, which came back with 4: that is all of it
          })
        })

        // Lessons the gate stores but holds back are dropped at every door too, and shrank a read the same way.
        describe.each([
          ['memory_search', (over: Record<string, unknown>) => mcp.memorySearch({ query: 'cache', ...over }), (rows: any[]) => mem.memorySearch.mockImplementation(faithful(rows, 10, 100))],
          ['memory_list', (over: Record<string, unknown>) => mcp.memoryList({ ...over }), (rows: any[]) => mem.memoryList.mockImplementation(faithful(rows, 50, 500))],
        ])('%s, with a project named, and held-back lessons at the top', (_name, call, backend) => {
          it('gives the limit asked for', async () => {
            backend([...held(8), ...chunks(20)])
            expect(ids(await call({ limit: 3, project: 'C:\\w\\billing' }))).toEqual(['c1', 'c2', 'c3'])
          })

          it('leaves the project\'s own notes as the store scoped them, and fills the rest', async () => {
            backend([...held(3), { ...chunk, id: 'mine', source: 'claude-notes', agentId: 'claude-notes', tags: ['type:project', 'note:own.md'] }, ...chunks(20)])
            expect(ids(await call({ limit: 3, project: 'C:\\w\\billing' }))).toEqual(['mine', 'c1', 'c2'])
          })
        })

        it('keeps a note someone tagged candidate: only the lesson writer\'s rows are held back', async () => {
          mem.memorySearch.mockImplementation(faithful([{ ...chunk, id: 'mine', agentId: 'claude', tags: ['candidate'] }, ...chunks(5)], 10, 100))
          expect(ids(await mcp.memorySearch({ query: 'cache', limit: 2, project: 'C:\\w\\billing' }))).toEqual(['mine', 'c1'])
        })
      })
    })

    // memory_anticipate names no project and keeps anything with importance >= 0.6, which a note (0.9) is.
    describe('memory_anticipate, which cannot tell which project is asking', () => {
      const lesson = { id: 'les1', content: 'a procedural lesson', score: 0.9, memoryType: 'procedural', importance: 0.5, tags: [] as string[], source: 'claude', agentId: 'mneme' }
      const noteOf = (id: string, type: string) => ({ ...lendable, id, importance: 0.9, memoryType: 'summary', tags: [`type:${type}`, 'note:x.md'] })
      const hits = (): any[] => [noteOf('n-ref', 'reference'), noteOf('n-proj', 'project'), noteOf('n-fb', 'feedback'), lesson, noteOf('n-user', 'user'), noteOf('n-untyped', 'untyped')]
      const ids = async (): Promise<string[]> => (await mcp.memoryAnticipate({ task: 'the deploy fails with ENOENT', limit: 10 })).map((r: any) => r.id)

      it('returns no saved note by default, only the lesson', async () => {
        mem.memorySearch.mockResolvedValueOnce(hits() as never)
        expect(await ids()).toEqual(['les1'])
      })

      it('returns the general kinds once notes may help in other projects, never a project or untyped note', async () => {
        await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
        mem.memorySearch.mockResolvedValueOnce(hits() as never)
        expect(await ids()).toEqual(['les1', 'n-ref', 'n-fb', 'n-user']) // by score: the lesson 0.9, the notes 0.8
      })
    })

    it('a retracted note is not lent: the lending search goes through the same corrections', async () => {
      backend()
      await invoke('memory:set-notes-settings', { shareNotesAcrossProjects: true })
      const { correctMemory, resetMemoryCorrections } = await import('../../src/main/memoryCorrectionStore')
      resetMemoryCorrections()
      correctMemory({ id: 'note1', kind: 'retract', reason: 'wrong', by: 'user' })
      expect((await ask()).map((r: any) => r.id)).toEqual(['own1'])
      resetMemoryCorrections()
    })
  })

  describe('the freshness lane carries the project key, so a saved note reaches only its own project\'s primer', () => {
    it('hands the primer the key of each recent entry', async () => {
      mem.memoryList.mockResolvedValueOnce([{ id: 'r1', content: 'recent', kind: 'note', ts: 5, project: 'app', projectKey: 'pk:app', tags: [], agentId: 'a' }] as never)
      const { buildContextPrimer } = await import('../../src/main/contextPrimer')
      ;(buildContextPrimer as any).mockClear()
      await invoke('memory:build-primer', { query: 'q', cwd: 'C:\\w\\app' })
      const recent = (buildContextPrimer as any).mock.calls[0][1].recent
      expect(await recent({ limit: 3, project: 'app' })).toEqual([expect.objectContaining({ id: 'r1', projectKey: 'pk:app' })])
    })
  })
})

// v1.56.0 per-message routing: the router's IPC and the MCP hook into it.
describe('router IPC', () => {
  it('configure validates the mode and the tuning; status reports it', async () => {
    expect(await invoke('router:configure', { mode: 'off', tuning: { haikuMaxWords: 10, misroutes: {} } })).toEqual({ success: true, data: 'off' })
    expect(await invoke('router:status')).toEqual({ success: true, data: 'off' })
    expect(await invoke('router:configure', { mode: 'bogus', tuning: 'nope' })).toEqual({ success: true, data: 'off' })
    expect(await invoke('router:configure', { tuning: { haikuMaxWords: 'x' } })).toEqual({ success: true, data: 'off' })
    expect(await invoke('router:configure')).toEqual({ success: true, data: 'off' })
    // MODELHOME: the modes before 2.0 both mean the one default now.
    expect(await invoke('router:configure', { mode: 'all' })).toEqual({ success: true, data: 'every' })
    expect(await invoke('router:configure', { mode: 'auto-panes' })).toEqual({ success: true, data: 'every' })
  })

  // v1.64.6: a model picked by hand through the proxy, and the window told when the API refuses it.
  it('pick-model answers false when the proxy cannot run it, and a refusal of a picked model reaches the window', async () => {
    expect(await invoke('router:pick-model', { terminalId: 'nope', model: 'opus' })).toEqual({ success: true, data: false })
    expect(await invoke('router:pick-model')).toEqual({ success: true, data: false })
    const mr = await import('../../src/main/messageRouter')
    mr.registerTerminal('pk-1', false)
    mr.noteProxyResult({ terminal: 'pk-1', main: true, model: 'sonnet', usage: { input_tokens: 1 } } as never)
    expect(mr.pickModel('pk-1', 'opus', true)).toBe(true)
    mockWebContents.send.mockClear()
    mr.noteProxyResult({ terminal: 'pk-1', main: true, model: 'sonnet', refused: 'opus', usage: { input_tokens: 1 } } as never)
    expect(mockWebContents.send).toHaveBeenCalledWith('router:pin-refused', { terminalId: 'pk-1', model: 'opus' })
    mr.forgetTerminal('pk-1')
  })

  it('MODELHOME: home sets the model a pane starts on, and ignores what is not one', async () => {
    const mr = await import('../../src/main/messageRouter')
    mr.registerTerminal('home-ipc', true)
    expect(await invoke('router:home', { terminalId: 'home-ipc', model: 'sonnet' })).toEqual({ success: true })
    expect(await invoke('router:home', { terminalId: 'home-ipc', model: 7 })).toEqual({ success: true })
    expect(await invoke('router:home')).toEqual({ success: true })
    mr.forgetTerminal('home-ipc')
  })

  it('learn validates the example and forwards it capped', async () => {
    mem.routerLearn.mockClear()
    expect((await invoke('router:learn', { prompt: '  ', label: 'haiku' })).success).toBe(false)
    expect((await invoke('router:learn', { prompt: 'x', label: 'fable' })).success).toBe(false)
    expect((await invoke('router:learn')).success).toBe(false)
    expect(await invoke('router:learn', { prompt: 'y'.repeat(3000), label: 'keep' })).toEqual({ success: true, data: true })
    expect(mem.routerLearn).toHaveBeenCalledWith(USER_DATA, 'y'.repeat(2000), 'keep')
    mem.routerLearn.mockRejectedValueOnce(new Error('host down'))
    expect(await invoke('router:learn', { prompt: 'z', label: 'opus' })).toEqual({ success: false, error: 'host down' })
    mem.routerLearn.mockRejectedValueOnce({})
    expect(await invoke('router:learn', { prompt: 'z', label: 'opus' })).toEqual({ success: false, error: 'Could not learn' })
  })

  it('the MCP handler routes a registered pane through the classifier and the proxy', async () => {
    expect(typeof mcp.routePrompt).toBe('function')
    // an unknown pane is not routed
    expect(await mcp.routePrompt({ terminalId: 'nope', prompt: 'what branch am I on' })).toBeNull()
    // the same module instance index.ts loaded (imported after its vi.resetModules)
    const mr = await import('../../src/main/messageRouter')
    await invoke('router:configure', { mode: 'all', tuning: { haikuMaxWords: 25, misroutes: {} } })
    mr.registerTerminal('rt-1', false)
    mem.routerClassify.mockClear()
    const e = await mcp.routePrompt({ terminalId: 'rt-1', prompt: 'what branch am I on' })
    expect(mem.routerClassify).toHaveBeenCalledWith(USER_DATA, 'what branch am I on')
    expect(e).toMatchObject({ terminalId: 'rt-1', model: 'haiku', reason: 'first' })
    mr.forgetTerminal('rt-1')
    await invoke('router:configure', { mode: 'auto-panes' })
  })
})

describe('Lumopolis world wiring in index.ts', () => {
  it('once the world settings have loaded at startup, a running world host is told them', () => {
    // Settings load off the main thread; a host that started on the defaults must not keep labelling on.
    // At least once: the model catalog's first load at startup tells it again (its labeller's cheap model, review I1).
    expect(settingsAppliedAtStart).toBeGreaterThanOrEqual(1)
  })

  it('registers world:get / world:compile / world:relayout over the world client', async () => {
    expect(await invoke('world:get', { root: '/repos/x' })).toEqual({ success: true, data: null })
    // The pane's get may be answered with a first map (WP4a fix round 1, I1).
    expect(world.client.get).toHaveBeenCalledWith('/repos/x', { provisional: true })
    expect(await invoke('world:compile', { root: '/repos/x' })).toEqual({ success: true, data: { projectKey: 'k' } })
    expect(await invoke('world:relayout', { root: '/repos/x' })).toEqual({ success: true, data: { projectKey: 'k' } })
    expect(world.client.relayout).toHaveBeenCalledWith('/repos/x')
  })

  it('world:ask runs the agent read-only with no memory write, through runHeadless', async () => {
    world.client.get.mockResolvedValueOnce({ version: 1, projectKey: 'k', districts: [], buildings: [], edges: [], externals: [], glossary: {}, cargo: {}, processes: {}, tours: [], layout: { seed: 1, positions: {} }, runtimeNames: {}, layers: { plan: [] } })
    world.runHeadless.mockResolvedValueOnce({ ok: true, output: 'It is a tool.' })
    const r = await invoke('world:ask', { askId: 'a1', root: '/repos/x', question: 'What is this?', selection: [], cameraRegion: [] })
    expect(r).toMatchObject({ success: true, data: { askId: 'a1', ok: true, answer: { text: 'It is a tool.' } } })
    const [req, deps] = world.runHeadless.mock.calls.at(-1) as [any, any]
    expect(req).toMatchObject({ cwd: '/repos/x', write: false, noRemember: true })
    expect(req.agent).toBe('claude')
    expect(deps.primer).toEqual(expect.any(Function))
    expect(deps.deliver).toEqual(expect.any(Function))
    expect(await invoke('world:ask-cancel', { askId: 'a1' })).toEqual({ success: true, data: true })
  })

  it('world:design-draft / world:design-refine run the agent read-only in a folder per design under userData', async () => {
    const designs = require('path').join(USER_DATA, 'world', 'designs')
    world.runHeadless.mockResolvedValueOnce({ ok: true, output: 'No sketch.' })
    expect(await invoke('world:design-draft', { description: 'A shop' })).toEqual({ success: false, error: "Your agent didn't sketch a design. Try describing it another way." })
    const [req, deps] = world.runHeadless.mock.calls.at(-1) as [any, any]
    try {
      expect(req).toMatchObject({ write: false, noRemember: true, noPrimer: true, timeoutMs: 90_000 })
      expect(require('path').dirname(req.cwd)).toBe(designs)
      expect(require('path').basename(req.cwd)).toMatch(/^[0-9a-f-]{36}$/)
      expect(req.agent).toBe('claude')
      expect(deps.deliver).toEqual(expect.any(Function))
    } finally {
      await require('fs/promises').rm(req.cwd, { recursive: true, force: true })
    }
    const calls = world.runHeadless.mock.calls.length
    expect(await invoke('world:design-refine', { key: 'design:none-here', message: 'Add a cache' })).toEqual({ success: false, error: "Lumopolis couldn't find that design." })
    expect(world.runHeadless.mock.calls.length).toBe(calls)
  })

  it('registers the Lumopolis settings pair over the world settings store', async () => {
    expect(await invoke('world:settings-get')).toEqual({ success: true, data: { worldLabelling: true, worldSpeakAnswers: false, worldAnswerLocal: true, worldWakeWord: false, worldCiResults: true, worldAgent: 'claude', worldOpened: false, worldHintDismissed: false, showFrameRate: false, quality: 'auto', handControl: false, worldCloud: false, cloudPlaces: {} } })
    expect(await invoke('world:settings-set', 'nope')).toEqual({ success: false, error: 'settings patch required' })
  })

  it('registers the lumopolis command check: one of its own terminals, the nonce of this run, a folder that exists', async () => {
    const nonce = (await import('../../src/main/world/lumopolisOpen')).lumopolisNonce()
    const folder = require('path').resolve(USER_DATA, 'lumo-wiring')
    const payload = (p: string): string => `lumopolis;${nonce};${p}`
    fsMock.promises.stat.mockResolvedValueOnce({ isDirectory: () => true })
    expect(await invoke('world:terminal-open', { terminalId: 'pty-1', payload: payload(folder), cwd: null })).toEqual({ success: true, data: folder })
    expect(fsMock.promises.stat).toHaveBeenLastCalledWith(folder)
    // A file, and a path that is gone (stat rejects): refused.
    expect(await invoke('world:terminal-open', { terminalId: 'pty-1', payload: payload(folder), cwd: null })).toMatchObject({ success: false })
    fsMock.promises.stat.mockRejectedValueOnce(new Error('ENOENT'))
    expect(await invoke('world:terminal-open', { terminalId: 'pty-1', payload: payload(folder), cwd: null })).toMatchObject({ success: false })
    // Not one of its own terminals: refused before anything is looked at.
    const looks = fsMock.promises.stat.mock.calls.length
    expect(await invoke('world:terminal-open', { terminalId: 'pty-9', payload: payload(folder), cwd: null })).toMatchObject({ success: false })
    expect(fsMock.promises.stat.mock.calls.length).toBe(looks)
  })

  it('registers the lumopolis typing check over the terminals and their output (#29)', async () => {
    // A bash: yes. A zsh started long ago whose output never held the ready mark: no. Not a terminal: refused.
    expect(await invoke('world:terminal-typable', { terminalId: 'pty-2' })).toEqual({ success: true, data: true })
    expect(await invoke('world:terminal-typable', { terminalId: 'pty-1' })).toEqual({ success: true, data: false })
    expect(await invoke('world:terminal-typable', { terminalId: 'pty-9' })).toMatchObject({ success: false })
  })

  it('a watched change refreshes the world after the re-index, and the gate still waits on the re-index alone', async () => {
    await invoke('memory:ingest-code', { repoRoot: '/repos/x' })
    const onChange = mneme.fsBackedWatchDeps.mock.calls[0][1]
    let release!: () => void
    const pending = new Promise<void>((r) => { release = r })
    cg.reindexWatchedChange.mockReturnValueOnce(pending)
    expect(onChange('/repos/x', ['a.ts'])).toBe(pending)
    await Promise.resolve()
    expect(world.client.notifyChanged).not.toHaveBeenCalled() // not before the graph has the change
    release()
    await vi.waitFor(() => expect(world.client.notifyChanged).toHaveBeenCalledWith('/repos/x', ['a.ts']))
  })

  it('names userData, reads the labelling setting, and stamps the git head with a dirty flag', async () => {
    expect(world.opts.userDataPath()).toBe(USER_DATA)
    expect(world.opts.labelling()).toBe(true) // no settings file: labelling stays on
    // Who labels: the agent and its cheap model (review I1); a catalog with no cheap model names the agent alone.
    expect(world.opts.labeller()).toBe('claude/haiku')
    world.cheapModelFor.mockReturnValueOnce(undefined)
    expect(world.opts.labeller()).toBe('claude/')
    gitMock.safeGitAsync.mockResolvedValueOnce('abc123\n').mockResolvedValueOnce(' M src/a.ts\n')
    expect(await world.opts.head('/repos/x')).toEqual({ head: 'abc123', dirty: true })
    expect(gitMock.safeGitAsync).toHaveBeenNthCalledWith(1, ['rev-parse', 'HEAD'], expect.objectContaining({ cwd: '/repos/x' }))
    // A plain status: safeGitAsync gives it the read-only prefix and switches off the repository's filters (gitSafety.ts).
    expect(gitMock.safeGitAsync.mock.calls[1][0]).toEqual(['status', '--porcelain', '--untracked-files=no'])
    gitMock.safeGitAsync.mockResolvedValueOnce('abc123').mockResolvedValueOnce('')
    expect(await world.opts.head('/repos/x')).toEqual({ head: 'abc123', dirty: false })
    gitMock.safeGitAsync.mockRejectedValueOnce(new Error('not a repo'))
    expect(await world.opts.head('/repos/x')).toEqual({ head: '', dirty: false })
  })

  it('stamps staged files as dirty before the initial commit', async () => {
    gitMock.safeGitAsync.mockRejectedValueOnce(new Error('fatal: ambiguous argument HEAD')).mockResolvedValueOnce('A  index.ts\n')
    expect(await world.opts.head('/repos/x')).toEqual({ head: '', dirty: true })
  })

  // Review 1 (M1): with the status unknown, a revision would read as a clean commit, so the revision is unknown too.
  it('stamps no revision when git status fails, rather than a clean one', async () => {
    gitMock.safeGitAsync.mockResolvedValueOnce('abc123\n').mockRejectedValueOnce(new Error('status failed'))
    expect(await world.opts.head('/repos/x')).toEqual({ head: '', dirty: false })
  })

  it('asks git for the head and the status at once, so a live change waits for one git call, not two (round 3 D)', async () => {
    let release: (v: string) => void = () => undefined
    gitMock.safeGitAsync.mockReturnValueOnce(new Promise<string>((r) => { release = r })).mockResolvedValueOnce('')
    const out = world.opts.head('/repos/x')
    await vi.waitFor(() => expect(gitMock.safeGitAsync).toHaveBeenCalledTimes(2)) // the status was asked while rev-parse runs
    release('abc123\n')
    expect(await out).toEqual({ head: 'abc123', dirty: false })
  })

  it('snapshots the code graph when it has the project, with no host snapshot and no build', async () => {
    expect(await world.opts.snapshot('/repos/x')).toEqual({ files: ['a.ts'], symbols: [], edges: [] })
    expect(cg.graphSnapshot).toHaveBeenCalledWith('key:/repos/x', '/repos/x', { structureOnly: true }) // the world needs no symbols or call edges
    expect(cg.buildCodeGraph).not.toHaveBeenCalled()
    expect(world.client.snapshotFromFiles).not.toHaveBeenCalled()
  })

  it('an unindexed root compiles from the host snapshot; main buildCodeGraph is not awaited', async () => {
    let finish!: (v: unknown) => void
    cg.buildCodeGraph.mockImplementationOnce(() => new Promise((r) => { finish = r }) as any)
    cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
    // WP4a Ruling R3: main's index waits until the world's compile is done, so it never competes with the first map.
    let compiled!: () => void
    world.client.whenCompiled.mockImplementationOnce(() => new Promise<void>((r) => { compiled = r }))
    // The build never settles here, yet the snapshot answers: the hook does not wait on it.
    expect(await world.opts.snapshot('/repos/y')).toEqual({ root: '/repos/y', files: ['h.ts'], symbols: [], callEdges: [], fileImports: { 'h.ts': [] } })
    expect(world.client.snapshotFromFiles).toHaveBeenCalledWith('/repos/y')
    expect(world.client.whenCompiled).toHaveBeenCalledWith('/repos/y')
    await new Promise((r) => setTimeout(r, 5))
    expect(cg.buildCodeGraph).not.toHaveBeenCalled()
    compiled()
    // Main's own index started in the background once the compile ended, through the code-graph:build path (governed, async reads).
    await vi.waitFor(() => expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1))
    const [deps, key] = cg.buildCodeGraph.mock.calls[0] as unknown as [any, string]
    expect(key).toBe('key:/repos/y')
    await expect(deps.pause()).resolves.toBeUndefined() // sweepPause: the governor, then the typing gate
    await deps.listFiles()
    expect(mneme.discoverRepoFiles).toHaveBeenCalledWith('/repos/y')
    await expect(deps.readFile('/repos/y/a.ts')).resolves.toBe('{}')
    // A second first-world compile while that index runs starts no second one.
    cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
    await world.opts.snapshot('/repos/y')
    await new Promise((r) => setTimeout(r, 5))
    expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1)
    finish({ symbols: 1, edges: 0 })
    await vi.waitFor(async () => {
      cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
      await world.opts.snapshot('/repos/y')
      expect(cg.buildCodeGraph).toHaveBeenCalledTimes(2)
    })
    // A failed background index is logged, never thrown at the compile.
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      cg.buildCodeGraph.mockRejectedValueOnce(new Error('parser exploded'))
      cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
      await expect(world.opts.snapshot('/repos/z')).resolves.toMatchObject({ files: ['h.ts'] })
      await vi.waitFor(() => expect(errSpy).toHaveBeenCalledWith('[world] background index failed:', 'parser exploded'))
      cg.buildCodeGraph.mockRejectedValueOnce('no message')
      cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
      await world.opts.snapshot('/repos/w')
      await vi.waitFor(() => expect(errSpy).toHaveBeenCalledWith('[world] background index failed:', 'no message'))
    } finally {
      errSpy.mockRestore()
    }
  })

  it('graphSnapshot stays a pure in-memory read (no fs or sqlite import in its call path)', async () => {
    const { readFile } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const ts = await vi.importActual<typeof import('typescript')>('typescript')
    const path = await vi.importActual<typeof import('node:path')>('node:path')
    const file = path.join(__dirname, '..', '..', 'src', 'main', 'codeGraph.ts')
    const sf = ts.createSourceFile(file, await readFile(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const fns = new Map<string, import('typescript').Node>()
    const visit = (n: import('typescript').Node): void => {
      if (ts.isFunctionDeclaration(n) && n.name) fns.set(n.name.text, n)
      else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) fns.set(n.name.text, n.initializer)
      ts.forEachChild(n, visit)
    }
    visit(sf)
    // Every identifier a function reaches, through the module's own functions.
    const reachedFrom = (start: string): Set<string> => {
      const reached = new Set<string>()
      const seen = new Set<string>()
      const walk = (name: string): void => {
        if (seen.has(name)) return
        seen.add(name)
        const ids = (n: import('typescript').Node): void => {
          if (ts.isIdentifier(n)) {
            reached.add(n.text)
            if (fns.has(n.text)) walk(n.text)
          }
          ts.forEachChild(n, ids)
        }
        ids(fns.get(name) as import('typescript').Node)
      }
      walk(start)
      return reached
    }
    expect(fns.has('graphSnapshot')).toBe(true)
    // What the module imports from fs, sqlite or a database layer: none of it is reachable.
    const ioNames = new Set<string>()
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue
      if (!/^(node:)?fs(\/promises)?$|sqlite|database|^\.\/db\b|codeGraphStore/i.test(st.moduleSpecifier.text)) continue
      const clause = st.importClause
      if (clause?.name) ioNames.add(clause.name.text)
      const nb = clause?.namedBindings
      if (nb && ts.isNamespaceImport(nb)) ioNames.add(nb.name.text)
      if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) ioNames.add(e.name.text)
    }
    const io = (start: string): string[] => [...reachedFrom(start)].filter((n) => ioNames.has(n) || /Sync$|^(readFile|stat|open|prepare|exec)$/.test(n))
    expect(io('graphSnapshot')).toEqual([])
    // Control: the loader, which does read disk, is caught by the same check.
    expect(io('initCodeGraph')).toEqual(expect.arrayContaining(['fs', 'readFileSync']))
  })

  it('a world is never compiled from a code graph still being swept: the graph holds only the files read so far, so the world lists the folder itself', async () => {
    world.client.snapshotFromFiles.mockClear()
    cg.graphSweeping.mockReturnValueOnce(true)
    const snap = await world.opts.snapshot('/repo/mid-sweep')
    expect(cg.graphSweeping).toHaveBeenCalledWith('key:/repo/mid-sweep')
    expect(world.client.snapshotFromFiles).toHaveBeenCalledWith('/repo/mid-sweep')
    expect(snap.files).toEqual(['h.ts'])
    // Once the sweep is over the graph is the project again, and no listing is made.
    world.client.snapshotFromFiles.mockClear()
    expect((await world.opts.snapshot('/repo/mid-sweep')).files).toEqual(['a.ts'])
    expect(world.client.snapshotFromFiles).not.toHaveBeenCalled()
  })

  // WP6 fix round 2, W2-3 (P19/F09 upgrade): a code graph saved before WP6 (an oversized file left out, a file linked
  // out of the folder kept) is never the world's snapshot: the world lists the folder itself, and the graph is built
  // again once, in the background after that compile, so the snapshot never waits on it. A current graph is used as is.
  it('W2-3: a code graph saved before this format is rebuilt once in the background, and a current one is used as is', async () => {
    const stale = new Set(['key:/repo/old'])
    cg.graphStale.mockImplementation((key: string) => stale.has(key))
    let finish!: (v: unknown) => void
    cg.buildCodeGraph.mockImplementationOnce(() => new Promise((r) => { finish = r }) as any)
    try {
      const snap = await world.opts.snapshot('/repo/old')
      expect(cg.graphStale).toHaveBeenCalledWith('key:/repo/old')
      expect(world.client.snapshotFromFiles).toHaveBeenCalledWith('/repo/old')
      expect(snap.files).toEqual(['h.ts'])
      await vi.waitFor(() => expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1))
      expect((cg.buildCodeGraph.mock.calls[0] as unknown as [unknown, string])[1]).toBe('key:/repo/old')
      // Another compile while that build runs starts no second one.
      await world.opts.snapshot('/repo/old')
      await new Promise((r) => setTimeout(r, 5))
      expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1)
      // Built: the graph is current, so it is the snapshot, with no listing and no build.
      stale.delete('key:/repo/old')
      finish({ symbols: 1, edges: 0 })
      await new Promise((r) => setTimeout(r, 5))
      world.client.snapshotFromFiles.mockClear()
      expect((await world.opts.snapshot('/repo/old')).files).toEqual(['a.ts'])
      await new Promise((r) => setTimeout(r, 5))
      expect(world.client.snapshotFromFiles).not.toHaveBeenCalled()
      expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1)
    } finally {
      cg.graphStale.mockImplementation(() => false)
    }
  })

  // WP6 fix round 3, R3-1: whether the graph can be the world's is asked before any snapshot is built from it, so a graph
  // saved in an unknown format (one the snapshot would trip on) or still being swept is never copied: the world lists the folder.
  it('R3-1: a stale or sweeping graph is never snapshotted, so a graph the snapshot would trip on still gives a world', async () => {
    cg.graphStale.mockImplementation((key: string) => key === 'key:/repo/future')
    cg.graphSnapshot.mockClear()
    cg.graphSnapshot.mockImplementation(() => { throw new TypeError('imps is not iterable') })
    try {
      world.client.snapshotFromFiles.mockClear()
      const snap = await world.opts.snapshot('/repo/future')
      expect(world.client.snapshotFromFiles).toHaveBeenCalledWith('/repo/future')
      expect(snap.files).toEqual(['h.ts'])
      cg.graphSweeping.mockReturnValueOnce(true)
      expect((await world.opts.snapshot('/repo/swept')).files).toEqual(['h.ts'])
      expect(cg.graphSnapshot).not.toHaveBeenCalled()
    } finally {
      cg.graphStale.mockImplementation(() => false)
      cg.graphSnapshot.mockImplementation((_key: string, _root: string) => ({ files: ['a.ts'] as string[], symbols: [], edges: [] }) as any)
    }
  })

  // WP6 fix round 4, W4-4: end to end, with the real code graph behind the world's snapshot (graphStale not mocked). A
  // graph saved in a newer format, of a shape the snapshot would trip on, builds nothing at load: the project has no
  // graph, so the world lists the folder, and the background build that follows saves this format.
  it('W4-4: a newer graph of the wrong shape on disk still gives a world, and the build after it saves this format', async () => {
    const actual = await vi.importActual<typeof import('../../src/main/codeGraph')>('../../src/main/codeGraph')
    const root = '/repo/v3'
    const key = actual.graphKeyForRoot(root)
    const graphDir = '/ud/code-graph'
    const saved = `code-graph-${key}.json`
    const v3 = JSON.stringify({ version: actual.CODE_GRAPH_VERSION + 1, symbols: { a: 1 }, imports: [['/repo/v3/a.ts', { from: './b' }]] })
    const real = { graphKeyForRoot: cg.graphKeyForRoot.getMockImplementation(), graphStale: cg.graphStale.getMockImplementation(), graphSweeping: cg.graphSweeping.getMockImplementation(), graphSnapshot: cg.graphSnapshot.getMockImplementation(), graphLoaded: cg.graphLoaded.getMockImplementation(), openedInPane: cg.openedInPane.getMockImplementation() }
    cg.graphKeyForRoot.mockImplementation(actual.graphKeyForRoot)
    cg.graphStale.mockImplementation(actual.graphStale)
    cg.graphSweeping.mockImplementation(actual.graphSweeping)
    cg.graphSnapshot.mockImplementation(actual.graphSnapshot as any)
    cg.graphLoaded.mockImplementation(actual.graphLoaded)
    cg.openedInPane.mockImplementation(actual.openedInPane)
    fsMock.readdirSync.mockImplementation(((d: string) => (d === graphDir ? [saved] : [])) as any)
    fsMock.readFileSync.mockImplementation(((f: string) => (String(f).endsWith(saved) ? v3 : '{}')) as any)
    const src = 'export function alpha() { return 1 }\n'
    cg.buildCodeGraph.mockImplementationOnce(((deps: any, k: string) => actual.buildCodeGraph({ ...deps, listFiles: async () => ['/repo/v3/a.ts'], readFile: async () => src, pause: async () => {} }, k)) as any)
    try {
      actual._resetCodeGraphForTests()
      actual.initCodeGraph(graphDir)
      await actual.codeGraphReady()
      expect({ stale: actual.graphStale(key), files: actual.graphSnapshot(key, root).files }).toEqual({ stale: false, files: [] })
      world.client.snapshotFromFiles.mockClear()
      fsMock.promises.writeFile.mockClear()
      const snap = await world.opts.snapshot(root)
      expect(world.client.snapshotFromFiles).toHaveBeenCalledWith(root)
      expect(snap.files).toEqual(['h.ts'])
      // The background build after the compile saves the graph in this format, with the folder it was built from.
      const savedGraph = (): any => {
        const call = fsMock.promises.writeFile.mock.calls.find((c: unknown[]) => typeof c[1] === 'string' && (c[1] as string).includes('"symbols"'))
        return call ? JSON.parse(call[1] as string) : null
      }
      await vi.waitFor(() => expect(savedGraph()).toMatchObject({ version: actual.CODE_GRAPH_VERSION, root }), { timeout: 10000 })
      expect(savedGraph().symbols.map((r: { name: string }) => r.name)).toEqual(['alpha'])
      // And the next compile takes the graph, with no listing.
      world.client.snapshotFromFiles.mockClear()
      expect((await world.opts.snapshot(root)).files).toEqual(['a.ts'])
      expect(world.client.snapshotFromFiles).not.toHaveBeenCalled()
      // The file saved, loaded again at the next launch, is that graph: current, of the folder, holding what was built.
      const text = fsMock.promises.writeFile.mock.calls.filter((c: unknown[]) => typeof c[1] === 'string' && (c[1] as string).includes('"symbols"')).at(-1)![1] as string
      fsMock.readFileSync.mockImplementation(((f: string) => (String(f).endsWith(saved) ? text : '{}')) as any)
      actual._resetCodeGraphForTests()
      actual.initCodeGraph(graphDir)
      await actual.codeGraphReady()
      expect({ stale: actual.graphStale(key), files: actual.graphSnapshot(key, root).files, names: actual.codeSymbols('', 50, key).map((r) => r.name) })
        .toEqual({ stale: false, files: ['a.ts'], names: ['alpha'] })
      world.client.snapshotFromFiles.mockClear()
      expect((await world.opts.snapshot(root)).files).toEqual(['a.ts'])
      expect(world.client.snapshotFromFiles).not.toHaveBeenCalled()
    } finally {
      actual._resetCodeGraphForTests()
      cg.graphKeyForRoot.mockImplementation(real.graphKeyForRoot!)
      cg.graphStale.mockImplementation(real.graphStale!)
      cg.graphSweeping.mockImplementation(real.graphSweeping!)
      cg.graphSnapshot.mockImplementation(real.graphSnapshot!)
      cg.graphLoaded.mockImplementation(real.graphLoaded!)
      cg.openedInPane.mockImplementation(real.openedInPane!)
      fsMock.readdirSync.mockImplementation(() => [] as string[])
      fsMock.readFileSync.mockImplementation(() => '{}')
    }
  })

  // WP6 fix round 5: the world waits for a saved graph's confinement for GRAPH_LOAD_WAIT_MS at most. A real path that
  // never comes back (a hung mount) leaves the graph loading, which reads as stale: the world lists the folder itself.
  it('W5: a saved graph whose confinement never settles holds the world GRAPH_LOAD_WAIT_MS at most, then the world lists the folder', async () => {
    const actual = await vi.importActual<typeof import('../../src/main/codeGraph')>('../../src/main/codeGraph')
    const fspm = await import('node:fs/promises')
    const root = '/repo/hung'
    const file = `${root}/a.ts`
    const key = actual.graphKeyForRoot(root)
    const graphDir = '/ud/code-graph'
    const saved = `code-graph-${key}.json`
    const rec = { id: `${file}#alpha@1`, name: 'alpha', kind: 'function', file, startLine: 1, endLine: 1, lang: 'typescript', refs: [] }
    const v2 = JSON.stringify({ version: actual.CODE_GRAPH_VERSION, root, symbols: [rec], imports: [[file, []]] })
    const realpath = vi.mocked(fspm.realpath)
    const was = realpath.getMockImplementation()!
    realpath.mockImplementation(((p: string) => (String(p).startsWith(root) ? new Promise(() => {}) : was(p))) as any)
    const real = { graphKeyForRoot: cg.graphKeyForRoot.getMockImplementation(), graphStale: cg.graphStale.getMockImplementation(), graphSweeping: cg.graphSweeping.getMockImplementation(), graphSnapshot: cg.graphSnapshot.getMockImplementation(), graphLoaded: cg.graphLoaded.getMockImplementation(), openedInPane: cg.openedInPane.getMockImplementation() }
    cg.graphKeyForRoot.mockImplementation(actual.graphKeyForRoot)
    cg.graphStale.mockImplementation(actual.graphStale)
    cg.graphSweeping.mockImplementation(actual.graphSweeping)
    cg.graphSnapshot.mockImplementation(actual.graphSnapshot as any)
    cg.graphLoaded.mockImplementation(actual.graphLoaded)
    cg.openedInPane.mockImplementation(actual.openedInPane)
    fsMock.readdirSync.mockImplementation(((d: string) => (d === graphDir ? [saved] : [])) as any)
    fsMock.readFileSync.mockImplementation(((f: string) => (String(f).endsWith(saved) ? v2 : '{}')) as any)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      actual._resetCodeGraphForTests()
      actual.initCodeGraph(graphDir)
      expect(actual.graphStale(key)).toBe(true) // being confined
      world.client.snapshotFromFiles.mockClear()
      let settled = false
      const snap = world.opts.snapshot(root).finally(() => { settled = true })
      await vi.advanceTimersByTimeAsync(actual.GRAPH_LOAD_WAIT_MS - 1)
      expect(settled).toBe(false) // it waits for the graph
      await vi.advanceTimersByTimeAsync(1)
      expect((await snap).files).toEqual(['h.ts']) // then opens from the listing
      expect(world.client.snapshotFromFiles).toHaveBeenCalledWith(root)
      expect(actual.graphStale(key)).toBe(true)
    } finally {
      vi.useRealTimers()
      realpath.mockImplementation(was as any)
      actual._resetCodeGraphForTests()
      cg.graphKeyForRoot.mockImplementation(real.graphKeyForRoot!)
      cg.graphStale.mockImplementation(real.graphStale!)
      cg.graphSweeping.mockImplementation(real.graphSweeping!)
      cg.graphSnapshot.mockImplementation(real.graphSnapshot!)
      cg.graphLoaded.mockImplementation(real.graphLoaded!)
      cg.openedInPane.mockImplementation(real.openedInPane!)
      fsMock.readdirSync.mockImplementation(() => [] as string[])
      fsMock.readFileSync.mockImplementation(() => '{}')
    }
  })

  it('a folder with no source files is an error, so world:compile never saves an empty world; a Build it folder linked to a design may start empty', async () => {
    const empty = { root: '/mnt/gone', files: [], symbols: [], callEdges: [], fileImports: {} }
    cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
    world.client.snapshotFromFiles.mockResolvedValueOnce(empty)
    // In its own plain words (WP4b F-R9): a snapshot with no reason reads as an empty folder.
    await expect(world.opts.snapshot('/mnt/gone')).rejects.toThrow('This folder has no files Lumopolis can map yet.')
    expect(world.client.snapshotFromFiles).toHaveBeenCalledWith('/mnt/gone') // it did look first
    // Through the real ipc handler: a rejected compile is answered err(message), never a saved world.
    world.client.compile.mockImplementationOnce(async (root: string) => world.opts.snapshot(root))
    cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
    world.client.snapshotFromFiles.mockResolvedValueOnce(empty)
    expect(await invoke('world:compile', { root: '/mnt/gone' })).toEqual({ success: false, error: 'This folder has no files Lumopolis can map yet.' })
    for (const [noFiles, words] of [
      ['unsupported', 'Lumopolis found files here, but none in a language it maps yet.'],
      ['unreadable', "Lumopolis can't read this folder. Check that it still exists and that you can open it."]
    ] as const) {
      cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
      world.client.snapshotFromFiles.mockResolvedValueOnce({ ...empty, noFiles })
      await expect(world.opts.snapshot('/mnt/gone')).rejects.toThrow(words)
    }
    // A Build it folder or clone linked to a design starts empty with no failure, and its world never hears why the
    // folder is empty (WP4b fix round 1, M2); an unlinked one, or a design, is still the failure.
    const reg = sourcesReg.reg as NonNullable<typeof sourcesReg.reg>
    const get = vi.spyOn(reg, 'get')
    try {
      const linked = [
        { kind: 'folder', root: '/mnt/gone', linkedDesign: 'design:d1' },
        { kind: 'git', url: 'https://github.com/o/r', root: '/mnt/gone', linkedDesign: 'design:d1' }
      ] as const
      for (const source of linked) {
        get.mockResolvedValueOnce({ key: 'key:/mnt/gone', source, title: 'r', lastOpened: 1 })
        cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
        world.client.snapshotFromFiles.mockResolvedValueOnce({ ...empty, noFiles: 'empty' })
        const snap = await world.opts.snapshot('/mnt/gone')
        expect(snap.files).toEqual([])
        expect('noFiles' in snap).toBe(false)
      }
      expect(get).toHaveBeenCalledWith('key:/mnt/gone')
      const unlinked = [
        { kind: 'folder', root: '/mnt/gone' },
        { kind: 'design', id: 'd1', title: 'Design' }
      ] as const
      for (const source of unlinked) {
        get.mockResolvedValueOnce({ key: 'key:/mnt/gone', source, title: 'r', lastOpened: 1 })
        cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] })
        world.client.snapshotFromFiles.mockResolvedValueOnce({ ...empty, noFiles: 'empty' })
        await expect(world.opts.snapshot('/mnt/gone')).rejects.toThrow('This folder has no files Lumopolis can map yet.')
      }
    } finally {
      get.mockRestore()
    }
  })

  it('labels with the cheapest Claude model, through claude -p on the proc host with the launch env, or runHeadless in the root', async () => {
    expect(await world.opts.llm('/repos/x', 'name these')).toBe('labels')
    expect(world.llm).toHaveBeenCalledWith('name these')
    const [agent, model, deps] = world.makeWorldLlm.mock.calls[0] as [string, string, any]
    expect([agent, model]).toEqual(['claude', 'haiku'])

    // The launch env an agent in this root gets, token proxy included, reaches the labelling call.
    world.proxyEnv = () => ({ TERMPOLIS_WORLD_PROXY_PROBE: 'http://127.0.0.1:1' })
    try {
      expect(await deps.claudeExec('claude', ['-p'], { timeoutMs: 5000 })).toEqual({ stdout: 'out', code: 0 })
    } finally {
      world.proxyEnv = null
    }
    const [bin, args, opts] = world.execCapture.mock.calls[0]
    expect([bin, args]).toEqual(['claude', ['-p']])
    expect(opts).toMatchObject({ cwd: '/repos/x', timeout: 5000 })
    expect(typeof opts.env.PATH).toBe('string')
    expect(opts.env.TERMPOLIS_WORLD_PROXY_PROBE).toBe('http://127.0.0.1:1')
    expect('input' in opts).toBe(false) // no stdin unless the caller sends some
    // Found on the launch PATH, never in the project itself.
    expect(claudeStart).toHaveBeenLastCalledWith('claude', opts.env, '/repos/x')
    // The labelling prompt rides on stdin, never in argv.
    await deps.claudeExec('claude', ['-p', '--model', 'haiku'], { timeoutMs: 5000, input: 'PROMPT BODY' })
    const [, args2, opts2] = world.execCapture.mock.calls[1]
    expect(args2).toEqual(['-p', '--model', 'haiku'])
    expect(opts2.input).toBe('PROMPT BODY')
    world.execCapture.mockResolvedValueOnce({ stdout: 'partial', stderr: '', error: { message: 'exit 3', code: 3 } })
    expect(await deps.claudeExec('claude', [], { timeoutMs: 1 })).toEqual({ stdout: 'partial', code: 3 })
    world.execCapture.mockResolvedValueOnce({ stdout: undefined, stderr: '', error: { message: 'missing', code: 'ENOENT' } })
    expect(await deps.claudeExec('claude', [], { timeoutMs: 1 })).toEqual({ stdout: '', code: 1 })
    // Installed with npm on Windows: what the .cmd runs is started. Not installed: nothing is.
    claudeStart.mockResolvedValueOnce({ bin: 'node.exe', args: ['cli.js'] })
    await deps.claudeExec('claude', ['-p'], { timeoutMs: 1 })
    expect(world.execCapture.mock.calls.at(-1)!.slice(0, 2)).toEqual(['node.exe', ['cli.js', '-p']])
    const started = world.execCapture.mock.calls.length
    claudeStart.mockResolvedValueOnce(null)
    expect(await deps.claudeExec('claude', ['-p'], { timeoutMs: 1 })).toEqual({ stdout: '', code: 1 })
    expect(world.execCapture).toHaveBeenCalledTimes(started)
    world.execCapture.mockRejectedValueOnce(new Error('proc host down'))
    expect(await deps.claudeExec('claude', [], { timeoutMs: 1 })).toEqual({ stdout: '', code: 1 })

    await deps.run({ task: 'json please', agent: 'codex', write: false })
    expect(world.runHeadless).toHaveBeenCalledWith({ task: 'json please', agent: 'codex', write: false, cwd: '/repos/x', env: {} }, { deliver: expect.any(Function) })
  })

  it('a labelling call cancelled before its CLI starts runs nothing, and runHeadless gets its signal (caveat 4)', async () => {
    // Cancelled while it waited (its world removed, labelling turned off): no model call is even built.
    const gone = new AbortController()
    gone.abort()
    world.makeWorldLlm.mockClear()
    expect(await world.opts.llm('/repos/x', 'name these', gone.signal)).toBeNull()
    expect(world.makeWorldLlm).not.toHaveBeenCalled()

    // Cancelled while claude's launch env was being built: claude -p never starts.
    const late = new AbortController()
    await world.opts.llm('/repos/x', 'name these', late.signal)
    const deps = (world.makeWorldLlm.mock.calls.at(-1) as [string, string, any])[2]
    world.execCapture.mockClear()
    late.abort()
    expect(await deps.claudeExec('claude', ['-p'], { timeoutMs: 5000 })).toEqual({ stdout: '', code: 1 })
    expect(world.execCapture).not.toHaveBeenCalled()

    // Codex and Gemini run through runHeadless, which stops the CLI when the signal aborts.
    const live = new AbortController()
    await world.opts.llm('/repos/x', 'name these', live.signal)
    const runDeps = (world.makeWorldLlm.mock.calls.at(-1) as [string, string, any])[2]
    await runDeps.run({ task: 't', agent: 'codex', write: false })
    expect(world.runHeadless).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/repos/x', signal: live.signal }), { deliver: expect.any(Function) })
  })

  it('runs the Lumopolis agent from the settings: Codex and Gemini ask and label direct or by proxy URL, and a broken proxy still runs', async () => {
    const doc = { version: 1, projectKey: 'k', districts: [], buildings: [], edges: [], externals: [], glossary: {}, cargo: {}, processes: {}, tours: [], layout: { seed: 1, positions: {} }, runtimeNames: {}, layers: { plan: [] } }
    try {
      for (const agent of ['codex', 'gemini'] as const) {
        await invoke('world:settings-set', { worldAgent: agent })
        expect(await invoke('world:settings-get')).toMatchObject({ data: { worldAgent: agent } })
        world.client.get.mockResolvedValueOnce(doc)
        world.runHeadless.mockResolvedValueOnce({ ok: true, output: 'It is a tool.' })
        await invoke('world:ask', { askId: 'a-' + agent, root: '/repos/x', question: 'What is this?', selection: [], cameraRegion: [], model: 'some-model' })
        const [req] = world.runHeadless.mock.calls.at(-1) as [any]
        expect(req).toMatchObject({ agent, model: 'some-model', cwd: '/repos/x', env: {} })
        await world.opts.llm('/repos/x', 'name these')
        const [lAgent, , deps] = world.makeWorldLlm.mock.calls.at(-1) as [string, string, any]
        expect(lAgent).toBe(agent)
        expect(world.opts.labeller()).toBe(`${agent}/haiku`)
        await deps.run({ task: 't', agent, write: false })
        expect(world.runHeadless).toHaveBeenLastCalledWith(expect.objectContaining({ agent, cwd: '/repos/x', env: {} }), { deliver: expect.any(Function) })
      }
      // The proxy route failing for Claude: labelling still runs, without it.
      await invoke('world:settings-set', { worldAgent: 'claude' })
      world.proxyEnv = () => { throw new Error('proxy down') }
      await world.opts.llm('/repos/x', 'name these')
      const deps = (world.makeWorldLlm.mock.calls.at(-1) as [string, string, any])[2]
      await deps.run({ task: 't', agent: 'claude', write: false })
      expect(world.runHeadless).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/repos/x', env: {} }), { deliver: expect.any(Function) })
    } finally {
      world.proxyEnv = null
      await invoke('world:settings-set', { worldAgent: 'claude' })
    }
  })

  it('a refreshed model catalog tells the world host its labeller again (the cheap model may have changed)', async () => {
    const before = world.client.applySettings.mock.calls.length
    await invoke('models:refresh-catalog')
    await vi.waitFor(() => expect(world.client.applySettings.mock.calls.length).toBeGreaterThan(before))
  })

  it('labelling turned off while the launch env is being built sends nothing (consent at the last moment)', async () => {
    await world.opts.llm('/repos/x', 'name these')
    const deps = (world.makeWorldLlm.mock.calls.at(-1) as [string, string, any])[2]
    world.execCapture.mockClear()
    world.proxyEnv = () => {
      // the user turns labelling off while claudeLaunchEnv is still resolving
      void invoke('world:settings-set', { worldLabelling: false })
      return {}
    }
    try {
      expect(await deps.claudeExec('claude', ['-p'], { timeoutMs: 5000, input: 'SOURCE EXCERPT' })).toEqual({ stdout: '', code: 1 })
      expect(world.execCapture).not.toHaveBeenCalled()
    } finally {
      world.proxyEnv = null
      await invoke('world:settings-set', { worldLabelling: true })
    }
  })
})

// LAST in the file, on purpose: before-quit tears the module down (the memory host stops, the terminals are killed).
describe('the saved-notes pass and the app quitting', () => {
  it('ends its pass when the app quits: the pass is handed a quit signal that turns true at before-quit', async () => {
    expect(typeof onBeforeQuit).toBe('function')
    notesMock.runClaudeNotesIngest.mockClear()
    await indexer.run()
    const d = notesMock.runClaudeNotesIngest.mock.calls[notesMock.runClaudeNotesIngest.mock.calls.length - 1][0]
    expect(d.stopped()).toBe(false)
    onBeforeQuit!()
    expect(d.stopped()).toBe(true)
    expect(world.client.dispose).toHaveBeenCalled() // the Lumopolis world process stops with the app
  })
})

// WP6 fix round 6: the world's background index (indexInBackground) and the load's rebuild.
describe('W6: the background index of a first world, and the rebuild a load schedules', () => {
  /** The rebuild a reload hands the code graph (brain:import, as at startup). */
  async function loadRebuild(): Promise<(root: string) => Promise<void>> {
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/in/brain.zip'] })
    fsMock.readFileSync.mockReturnValueOnce(Buffer.from('ZIPDATA') as any)
    await invoke('brain:import')
    return ((cg.initCodeGraph.mock.calls.at(-1) as unknown[])[1] as { rebuild: (root: string) => Promise<void> }).rebuild
  }
  /** The next graph snapshot has no files: the world lists the folder, then main indexes it in the background. */
  const unindexed = (): void => { cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] }) }
  /** The next build is held until the function returned is called. */
  function heldBuild(): () => void {
    let finish!: (v: unknown) => void
    cg.buildCodeGraph.mockImplementationOnce(() => new Promise((r) => { finish = r }) as any)
    return () => finish({ symbols: 1, edges: 0 })
  }
  const rootsBuilt = (): Array<[string, string]> =>
    cg.buildCodeGraph.mock.calls.map((c) => [(c as unknown as [{ root: string }, string])[0].root, (c as unknown as [unknown, string])[1]])

  it("W6-1: the load's rebuild is a background build, which never makes its folder the active project", async () => {
    const rebuild = await loadRebuild()
    cg.buildCodeGraph.mockClear()
    await rebuild('/imported/bg')
    expect(cg.buildCodeGraph).toHaveBeenCalledWith(expect.objectContaining({ root: '/imported/bg', background: true }), 'key:/imported/bg')
    expect(cg.activateAfter).not.toHaveBeenCalled()
  })

  it("pin: W6-1: a first world's index and Rebuild are the user's builds", async () => {
    unindexed()
    await world.opts.snapshot('/repos/mine')
    await vi.waitFor(() => expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1))
    await invoke('code-graph:build', { repoRoot: '/repos/mine2' })
    expect(cg.buildCodeGraph.mock.calls.map((c) => (c as unknown as [{ background?: boolean }])[0].background === true)).toEqual([false, false])
  })

  it('W6-1: a first world that joins the background build of its folder makes it the active project once that build ends', async () => {
    const rebuild = await loadRebuild()
    cg.buildCodeGraph.mockClear()
    const finish = heldBuild()
    const bg = rebuild('/repos/joined')
    unindexed()
    await world.opts.snapshot('/repos/joined')
    await vi.waitFor(() => expect(cg.activateAfter).toHaveBeenCalledWith('/repos/joined'))
    const activate = cg.activateAfter.mock.results[0].value as ReturnType<typeof vi.fn>
    await new Promise((r) => setTimeout(r, 5))
    expect({ builds: rootsBuilt(), activated: activate.mock.calls.length }).toEqual({ builds: [['/repos/joined', 'key:/repos/joined']], activated: 0 })
    finish()
    await bg
    await vi.waitFor(() => expect(activate).toHaveBeenCalledTimes(1))
    expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1)
  })

  it("W6-2: a pane folder set aside while a sibling of its key builds gets its own build, after the sibling's", async () => {
    cg.graphKeyForRoot.mockImplementation((r: string) => (r.toLowerCase() === '/repos/sib' ? 'key:sib' : `key:${r}`))
    const finish = heldBuild()
    unindexed()
    await world.opts.snapshot('/repos/SIB')
    await vi.waitFor(() => expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1))
    unindexed()
    await world.opts.snapshot('/repos/sib') // the pane opens `sib`: SIB's graph is set aside
    await new Promise((r) => setTimeout(r, 5))
    expect(rootsBuilt()).toEqual([['/repos/SIB', 'key:sib']]) // queued behind SIB's build, never beside it
    finish()
    await vi.waitFor(() => expect(rootsBuilt()).toEqual([['/repos/SIB', 'key:sib'], ['/repos/sib', 'key:sib']]))
    expect(cg.activateAfter).not.toHaveBeenCalled()
  })

  it("W6-2: a background rebuild of a sibling's folder queued behind a first world's build is a background build", async () => {
    cg.graphKeyForRoot.mockImplementation((r: string) => (r.toLowerCase() === '/repos/sib2' ? 'key:sib2' : `key:${r}`))
    const rebuild = await loadRebuild()
    cg.buildCodeGraph.mockClear()
    const finish = heldBuild()
    unindexed()
    await world.opts.snapshot('/repos/sib2')
    await vi.waitFor(() => expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1))
    const bg = rebuild('/repos/SIB2')
    finish()
    await bg
    const flags = cg.buildCodeGraph.mock.calls.map((c) => [(c as unknown as [{ root: string; background?: boolean }])[0].root, (c as unknown as [{ background?: boolean }])[0].background === true])
    expect(flags).toEqual([['/repos/sib2', false], ['/repos/SIB2', true]])
  })
})

// WP6 fix round 7: two spellings of one folder (W7-3).
describe('W7-3: a folder spelled two ways gets one background index', () => {
  /** Every build a test held, so one that fails before it lets go cannot leave index.ts's build queue (loaded once for the file) stuck for the next test. */
  const held: Array<(v: unknown) => void> = []
  /** The next build is held until the function returned is called. */
  function heldBuild(): () => void {
    let finish!: (v: unknown) => void
    cg.buildCodeGraph.mockImplementationOnce(() => new Promise((r) => { finish = r; held.push(r) }) as any)
    return () => finish({ symbols: 1, edges: 0 })
  }
  /** Waits until no build has started for 10 ms; a queue that keeps building fails at vitest's 1 s waitFor timeout. */
  const drained = (): Promise<void> => vi.waitFor(async () => {
    const before = cg.buildCodeGraph.mock.calls.length
    await new Promise((r) => setTimeout(r, 10))
    expect(cg.buildCodeGraph.mock.calls.length).toBe(before)
  })
  afterEach(async () => {
    cg.buildCodeGraph.mockReset() // a held build no call took, and its snapshot, go with the test
    cg.graphSnapshot.mockReset()
    held.splice(0).forEach((release) => release({ symbols: 1, edges: 0 })) // only the parser stand-ins a test held
    await drained()
    // The queue is free, not merely quiet: a new folder's first build starts. A queue the product left
    // stuck fails here (waitFor's 1 s, or the 30 s hook timeout if the snapshot itself never returns).
    unindexed()
    await world.opts.snapshot('/w7-3/probe')
    await vi.waitFor(() => expect(rootsBuilt()).toContain('/w7-3/probe'))
    await drained()
  })
  const unindexed = (): void => { cg.graphSnapshot.mockReturnValueOnce({ files: [], symbols: [], edges: [] }) }
  const rootsBuilt = (): string[] => cg.buildCodeGraph.mock.calls.map((c) => (c as unknown as [{ root: string }])[0].root)
  /** `C:\App` and `c:\app` share a key, as they do where names fold case (projectKey.ts). */
  const oneKey = (): void => { cg.graphKeyForRoot.mockImplementation((r: string) => (r.toLowerCase() === 'c:\\app' ? 'key:app' : `key:${r}`)) }

  it('W7-3: the second spelling of the folder building joins its build: one build, not two', async () => {
    oneKey()
    cg.oneFolder.mockResolvedValueOnce(true)
    const finish = heldBuild()
    unindexed()
    await world.opts.snapshot('C:\\App')
    await vi.waitFor(() => expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1))
    unindexed()
    await world.opts.snapshot('c:\\app')
    await vi.waitFor(() => expect(cg.oneFolder).toHaveBeenCalledWith('C:\\App', 'c:\\app'))
    finish()
    await new Promise((r) => setTimeout(r, 20))
    expect({ builds: rootsBuilt(), activated: cg.activateAfter.mock.calls.length }).toEqual({ builds: ['C:\\App'], activated: 0 })
  })

  it("W7-3: the user's spelling joining a load's build of the folder takes the user's turn at once, and is the active project once that build ends", async () => {
    oneKey()
    mockShowOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/in/brain.zip'] })
    fsMock.readFileSync.mockReturnValueOnce(Buffer.from('ZIPDATA') as any)
    await invoke('brain:import')
    const rebuild = ((cg.initCodeGraph.mock.calls.at(-1) as unknown[])[1] as { rebuild: (root: string) => Promise<void> }).rebuild
    cg.buildCodeGraph.mockClear()
    let same!: (v: boolean) => void
    cg.oneFolder.mockImplementationOnce(() => new Promise<boolean>((r) => { same = r }))
    const finish = heldBuild()
    const bg = rebuild('C:\\App')
    unindexed()
    await world.opts.snapshot('c:\\app')
    await vi.waitFor(() => expect(cg.oneFolder).toHaveBeenCalledTimes(1))
    expect(cg.activateAfter.mock.calls).toEqual([['c:\\app']]) // taken at the user's act, before the disk answers
    const activate = cg.activateAfter.mock.results[0].value as ReturnType<typeof vi.fn>
    same(true)
    await new Promise((r) => setTimeout(r, 5))
    expect(activate).not.toHaveBeenCalled()
    finish()
    await bg
    await vi.waitFor(() => expect(activate).toHaveBeenCalledTimes(1))
    expect(rootsBuilt()).toEqual(['C:\\App'])
  })

  it('pin: W7-3: two spellings the disk says are two folders get two builds, one after the other', async () => {
    oneKey()
    const finish = heldBuild()
    unindexed()
    await world.opts.snapshot('C:\\App')
    await vi.waitFor(() => expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1))
    unindexed()
    await world.opts.snapshot('c:\\app')
    await new Promise((r) => setTimeout(r, 5))
    expect(rootsBuilt()).toEqual(['C:\\App'])
    finish()
    await vi.waitFor(() => expect(rootsBuilt()).toEqual(['C:\\App', 'c:\\app']))
  })

  it.runIf(process.platform === 'linux')('pin: W7-3: on Linux /a/App and /a/app are two roots with two keys: two builds, and the disk is not asked', async () => {
    const actual = await vi.importActual<typeof import('../../src/main/codeGraph')>('../../src/main/codeGraph')
    cg.graphKeyForRoot.mockImplementation(actual.graphKeyForRoot)
    cg.oneFolder.mockResolvedValue(true)
    const finish = heldBuild()
    unindexed()
    await world.opts.snapshot('/a/App')
    await vi.waitFor(() => expect(cg.buildCodeGraph).toHaveBeenCalledTimes(1))
    unindexed()
    await world.opts.snapshot('/a/app')
    await vi.waitFor(() => expect(rootsBuilt()).toEqual(['/a/App', '/a/app'])) // beside each other: two folders
    finish()
    expect(cg.oneFolder).not.toHaveBeenCalled()
  })
})
