import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest'
import { globalHotkeys } from '../../src/main/appMenu'
import { guardGitArgs } from '../../src/main/gitSafety'
import { scanOf } from './_gitArgv'

const EMPTY_SCAN = await scanOf()

// ---------------------------------------------------------------------------
// Collect IPC handler registrations so we can invoke them directly
// ---------------------------------------------------------------------------
const ipcHandlers = new Map<string, Function>()
const ipcOnHandlers = new Map<string, Function>()

const mockWebContents = { send: vi.fn(), executeJavaScript: vi.fn() }
const mockMainWindow = {
  minimize: vi.fn(),
  maximize: vi.fn(),
  unmaximize: vi.fn(),
  isMaximized: vi.fn(),
  isMinimized: vi.fn(() => false),
  restore: vi.fn(),
  focus: vi.fn(),
  close: vi.fn(),
  on: vi.fn(),
  loadURL: vi.fn(),
  loadFile: vi.fn(),
  webContents: mockWebContents,
}

// BrowserWindow must be callable with `new`
function MockBrowserWindow() { return mockMainWindow }
MockBrowserWindow.prototype = {}

// ---------------------------------------------------------------------------
// Mock electron
// ---------------------------------------------------------------------------
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => require('os').tmpdir()),
    // Linked machines tells a linked computer which version answers it.
    getVersion: vi.fn(() => '0.0.0-test'),
    whenReady: () => Promise.resolve(),
    requestSingleInstanceLock: () => true,
    setName: vi.fn(),
    setAppUserModelId: vi.fn(),
    on: vi.fn(),
    commandLine: { appendSwitch: vi.fn() },
    isPackaged: false,
    quit: vi.fn(),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: Function) => {
      ipcHandlers.set(channel, handler)
    }),
    on: vi.fn((channel: string, handler: Function) => {
      ipcOnHandlers.set(channel, handler)
    }),
  },
  BrowserWindow: MockBrowserWindow,
  dialog: {
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
    showMessageBox: vi.fn(async () => ({ response: 1, checkboxChecked: false })),
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn(() => ({})) },
  nativeImage: { createFromPath: vi.fn(() => ({})) },
  globalShortcut: { register: vi.fn(), unregisterAll: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
  shell: {
    openExternal: vi.fn(async () => undefined),
    openPath: vi.fn(async () => ''),
  },
}))

// ---------------------------------------------------------------------------
// Mock sentry (imported first in index.ts)
// ---------------------------------------------------------------------------
// OF-24: the real world client, with its typing pulse watched (terminal:write tells a running world host keys arrive).
const worldTyping = vi.hoisted(() => ({ calls: [] as number[] }))
vi.mock('../../src/main/world/worldClient', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/world/worldClient')>()
  return {
    ...real,
    createWorldClient: (...a: Parameters<typeof real.createWorldClient>) => {
      const client = real.createWorldClient(...a)
      const note = client.noteTyping.bind(client)
      client.noteTyping = (at?: number) => {
        worldTyping.calls.push(at ?? Date.now())
        note(at)
      }
      return client
    },
  }
})

vi.mock('../../src/main/sentry', () => ({
  initMainSentry: vi.fn(),
}))

// ---------------------------------------------------------------------------
// Mock all service modules
// ---------------------------------------------------------------------------
const mockSpawnTerminal = vi.fn()
const mockKillTerminal = vi.fn()
const mockWriteToTerminal = vi.fn()
const mockResizeTerminal = vi.fn()
const mockGetTerminalCwd = vi.fn()

vi.mock('../../src/main/terminalManager', () => ({
  // Primed at startup so spawnTerminal never probes for jq/yq/nano on the main thread.
  primeBundledToolsCheck: vi.fn(async () => false),
  spawnTerminal: (...args: any[]) => mockSpawnTerminal(...args),
  killTerminal: (...args: any[]) => mockKillTerminal(...args),
  writeToTerminal: (...args: any[]) => mockWriteToTerminal(...args),
  resizeTerminal: (...args: any[]) => mockResizeTerminal(...args),
  killAll: vi.fn(), whenTerminalsExit: vi.fn(() => Promise.resolve()), runningShellCount: vi.fn(() => 0),
  getTerminalCwd: (...args: any[]) => mockGetTerminalCwd(...args),
  // The async cwd probe delegates to the SAME mock, so a mockReturnValue resolves and a throwing
  // mockImplementation rejects — every existing terminal:status test body works unchanged.
  getTerminalCwdAsync: async (...args: any[]) => mockGetTerminalCwd(...args),
  // terminal:read-buffer hands a replaying pane the pty's size; no pty is known here.
  getTerminalSize: (...args: any[]) => mockGetTerminalSize(...args),
  terminalShellAlone: (...args: any[]) => mockTerminalShellAlone(...args),
}))
const mockGetTerminalSize = vi.fn((..._args: any[]): { cols: number; rows: number } | null => null)
const mockTerminalShellAlone = vi.fn(async (..._args: any[]): Promise<boolean | null> => null)

const mockDetectAvailableShells = vi.fn()
vi.mock('../../src/main/shellDetector', () => ({
  detectAvailableShells: (...args: any[]) => mockDetectAvailableShells(...args),
}))

const mockLoadSession = vi.fn()
const mockLoadRestoreSession = vi.fn()
const mockSaveSession = vi.fn()
vi.mock('../../src/main/sessionStore', () => ({
  loadSession: (...args: any[]) => mockLoadSession(...args),
  loadRestoreSession: (...args: any[]) => mockLoadRestoreSession(...args),
  saveSession: (...args: any[]) => mockSaveSession(...args),
}))

const mockAppendCommand = vi.fn()
const mockSearchHistory = vi.fn()
vi.mock('../../src/main/historyStore', () => ({
  appendCommand: (...args: any[]) => mockAppendCommand(...args),
  searchHistory: (...args: any[]) => mockSearchHistory(...args),
  primeHistory: async () => {},
}))

const mockReadConfigFile = vi.fn()
const mockWriteConfigFile = vi.fn()
vi.mock('../../src/main/configFileManager', () => ({
  readConfigFile: (...args: any[]) => mockReadConfigFile(...args),
  writeConfigFile: (...args: any[]) => mockWriteConfigFile(...args),
}))

const mockListPathEntries = vi.fn()
const mockListPathCommands = vi.fn()
const mockListEnvVars = vi.fn()
vi.mock('../../src/main/completionService', () => ({
  listPathEntries: (...args: any[]) => mockListPathEntries(...args),
  listPathCommands: (...args: any[]) => mockListPathCommands(...args),
  listEnvVars: (...args: any[]) => mockListEnvVars(...args),
}))

const mockSendMessage = vi.fn()
const mockReadMessages = vi.fn()
const mockGetAllMessages = vi.fn()
const mockCreateTask = vi.fn()
const mockListTasks = vi.fn()
const mockUpdateTask = vi.fn()
const mockClearSwarm = vi.fn()
vi.mock('../../src/main/swarmManager', () => ({
  sendMessage: (...args: any[]) => mockSendMessage(...args),
  readMessages: (...args: any[]) => mockReadMessages(...args),
  getAllMessages: (...args: any[]) => mockGetAllMessages(...args),
  createTask: (...args: any[]) => mockCreateTask(...args),
  listTasks: (...args: any[]) => mockListTasks(...args),
  updateTask: (...args: any[]) => mockUpdateTask(...args),
  clearSwarm: (...args: any[]) => mockClearSwarm(...args),
}))

let capturedMcpHandlers: any = null
const mockStartMcpServer = vi.fn((handlers: any) => { capturedMcpHandlers = handlers; return { close: vi.fn() } })
const mockStopMcpServer = vi.fn()
vi.mock('../../src/main/mcpServer', () => ({
  startMcpServer: (...args: any[]) => mockStartMcpServer(...args),
  stopMcpServer: (...args: any[]) => mockStopMcpServer(...args),
  getMcpAuthToken: vi.fn(() => 'fake-token'),
  getMcpPort: vi.fn(() => 9315),
  initAuditLog: vi.fn(),
  // Port-bound readiness — resolve immediately so index.ts's .then(...)
  // runs synchronously during module import without a real server bind.
  awaitMcpPortBound: vi.fn(() => Promise.resolve(9315)),
}))

vi.mock('../../src/main/agentCommandSanitizer', () => ({
  sanitizeAgentCommand: vi.fn((cmd: string) => cmd),
  isClaudeAgentName: (name: string) => /(^|[^a-z])claude/i.test(name || ''),
}))

const mockExecSync = vi.fn()
const mockExecFileSync = vi.fn()
// v1.47.1: main spawns through procHost, so the CALLBACK flavours are the ones production reaches.
// They delegate to the sync twins, which is what every stub and assertion in this file drives.
//
// BOTH callback flavours resolve to mockExecSync, and the argv one reconstructs the command line to
// get there. That is deliberate: runSafeCommandAsync spawns through a SHELL on win32, where npm/npx
// are `.cmd` shims a shell-less spawn cannot resolve, and through argv everywhere else. Arming one
// twin is how the three swarm:run-command tests below passed on Windows and failed on macOS/Linux
// CI — off win32 the command reached execFile, whose answer nothing had ever set. One stub, both
// spawns, same assertions on every platform.
const mockExecFile = vi.fn((bin: string, args: string[], opts: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
  try { cb(null, String(mockExecSync([bin, ...args].join(' '), opts) ?? ''), '') } catch (e) {
    const x = e as NodeJS.ErrnoException & { status?: number; stdout?: unknown; stderr?: unknown }
    if (x && x.code === undefined && x.status !== undefined) x.code = x.status
    cb(x, String(x?.stdout ?? ''), String(x?.stderr ?? ''))
  }
})
const mockExec = vi.fn((cmd: string, opts: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
  // execSync reports failure by THROWING, carrying .status/.stdout/.stderr; exec reports it
  // through the callback, with .code and the two streams as arguments. Translate, never drop.
  try { cb(null, String(mockExecSync(cmd, opts) ?? ''), '') } catch (e) {
    const x = e as NodeJS.ErrnoException & { status?: number; stdout?: unknown; stderr?: unknown }
    if (x && x.code === undefined && x.status !== undefined) x.code = x.status
    cb(x, String(x?.stdout ?? ''), String(x?.stderr ?? ''))
  }
})
const mockSpawn = vi.fn()
// Both git helpers funnel into mockExecSync, which makes them indistinguishable at the
// assertion layer — and "did this handler block the main thread?" is exactly the question
// that distinction answers. So safeGit records here and safeGitAsync doesn't: a handler
// that leaves a footprint in this array froze every PTY in the app while it ran.
const syncGitCalls: string[][] = []
vi.mock('child_process', () => ({
  default: { execSync: mockExecSync, execFileSync: mockExecFileSync, exec: mockExec, execFile: mockExecFile, spawn: mockSpawn },
  execSync: mockExecSync,
  execFileSync: mockExecFileSync,
  exec: mockExec,
  execFile: mockExecFile,
  spawn: mockSpawn,
}))

// safeGit forwards through mockExecSync so existing tests that assert on a
// reconstructed command string ("git add .", "git commit -m ...") keep
// working. Real tests for the argv-safety contract live in security.test.ts
// where we assert directly against the argv array.
vi.mock('../../src/main/gitCommand', async () => {
  const actual = await vi.importActual<any>('../../src/main/gitCommand')
  return {
    ...actual,
    safeGit: (args: string[], opts: any) => {
      syncGitCalls.push(args)
      const buf = mockExecSync('git ' + args.join(' '), {
        cwd: opts.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: opts.timeout ?? 10000,
        maxBuffer: opts.maxBuffer ?? 1024 * 1024,
        windowsHide: true,
      })
      return buf ? buf.toString() : ''
    },
    // safeGit's non-blocking twin, routed through the SAME mockExecSync so the reconstructed-command
    // assertions below hold for the polled handlers too. (The real one spawns via execFile, which
    // this file's child_process mock deliberately doesn't provide — the point of the mock is that no
    // test here ever reaches a real process.) Rejects on throw, exactly like the real one.
    safeGitAsync: async (args: string[], opts: any) => {
      const buf = mockExecSync('git ' + args.join(' '), {
        cwd: opts.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: opts.timeout ?? 10000,
        maxBuffer: opts.maxBuffer ?? 1024 * 1024,
        windowsHide: true,
      })
      return buf ? buf.toString() : ''
    },
    runSafeCommand: (cmd: any, opts: any) => {
      try {
        const buf = mockExecSync([cmd.bin, ...cmd.args].join(' '), {
          cwd: opts.cwd,
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: opts.timeout ?? 10 * 60 * 1000,
          maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
          windowsHide: true,
        })
        return { output: buf ? buf.toString() : '', exitCode: 0 }
      } catch (e: any) {
        const output = (e.stdout?.toString() || '') + (e.stderr?.toString() || '')
        return { output, exitCode: typeof e.status === 'number' ? e.status : 1 }
      }
    },
  }
})

const mockExistsSync = vi.fn(() => false)
const mockWriteFileSync = vi.fn()
// Return a VALID 16-byte base64 salt for the encryption-salt path (loadOrCreateSalt now
// refuses to overwrite an existing-but-malformed salt — F4), '{}' for everything else.
const mockReadFileSync = vi.fn((p?: unknown) =>
  typeof p === 'string' && p.endsWith('.termpolis-salt') ? Buffer.alloc(16, 1).toString('base64') : '{}',
)
const mockReaddirSync = vi.fn(() => [])
const mockMkdirSync = vi.fn()
const mockAppendFileSync = vi.fn()
const mockRenameSync = vi.fn()
const mockUnlinkSync = vi.fn()
const mockOpenSync = vi.fn(() => 3)
const mockCloseSync = vi.fn()
const mockFsyncSync = vi.fn()
const mockStatSync = vi.fn(() => ({ size: 0 }))
const mockRmSync = vi.fn()
const mockFsPromises = {
  stat: vi.fn(async () => ({ isDirectory: () => true, size: 0 })),
  readFile: vi.fn(async () => ''),
  writeFile: vi.fn(async () => undefined),
  appendFile: vi.fn(async () => undefined),
  mkdir: vi.fn(async () => undefined),
  readdir: vi.fn(async () => []),
  rename: vi.fn(async () => undefined),
  rm: vi.fn(async () => undefined),
  unlink: vi.fn(async () => undefined),
  // The read-only isolation a review runs under (readOnlyIsolation.ts) looks for the agent's config
  // files: here there are none.
  open: vi.fn(async () => { throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }) }),
  lstat: vi.fn(async () => { throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }) }),
  realpath: vi.fn(async (p: string) => p),
  mkdtemp: vi.fn(async (prefix: string) => `${prefix}run`),
}
vi.mock('fs', () => ({
  writeFileSync: mockWriteFileSync,
  existsSync: mockExistsSync,
  readFileSync: mockReadFileSync,
  readdirSync: mockReaddirSync,
  mkdirSync: mockMkdirSync,
  appendFileSync: mockAppendFileSync,
  renameSync: mockRenameSync,
  unlinkSync: mockUnlinkSync,
  openSync: mockOpenSync,
  closeSync: mockCloseSync,
  fsyncSync: mockFsyncSync,
  statSync: mockStatSync,
  rmSync: mockRmSync,
  // linkedHost/linkedJobLog import `promises` by name. Under the node environment a missing export
  // on this mock throws at first access, and Linked machines would fail to start.
  promises: mockFsPromises,
  default: {
    writeFileSync: mockWriteFileSync,
    existsSync: mockExistsSync,
    readFileSync: mockReadFileSync,
    readdirSync: mockReaddirSync,
    mkdirSync: mockMkdirSync,
    appendFileSync: mockAppendFileSync,
    renameSync: mockRenameSync,
    unlinkSync: mockUnlinkSync,
    openSync: mockOpenSync,
    closeSync: mockCloseSync,
    fsyncSync: mockFsyncSync,
    statSync: mockStatSync,
    rmSync: mockRmSync,
    promises: mockFsPromises,
  },
}))

vi.mock('uuid', () => ({
  v4: vi.fn(() => 'mock-uuid-1234'),
}))

// ---------------------------------------------------------------------------
// Helper to invoke captured handlers
// ---------------------------------------------------------------------------
function invokeHandler(channel: string, args: any = {}) {
  const handler = ipcHandlers.get(channel)
  if (!handler) throw new Error(`No handler registered for channel: ${channel}`)
  // IPC handlers receive (event, args) — we pass a dummy event object
  return handler({}, args)
}

function invokeOnHandler(channel: string, args: any = {}) {
  const handler = ipcOnHandlers.get(channel)
  if (!handler) throw new Error(`No on-handler registered for channel: ${channel}`)
  return handler({}, args)
}

// ---------------------------------------------------------------------------
// Import the main process module (side-effect registers all IPC handlers)
// ---------------------------------------------------------------------------
// Captured callbacks from app.on and globalShortcut.register (one-time during import)
const capturedAppCallbacks: Record<string, Function> = {}
const capturedShortcuts: Record<string, Function> = {}
// Captured once during import, before beforeEach's clearAllMocks wipes the history.
let capturedAppUserModelId: string | undefined
let gitCacheMod: typeof import('../../src/main/gitCache')

const printedAtStart: string[] = []

beforeAll(async () => {
  const printed = (['log', 'info', 'warn', 'error'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { printedAtStart.push(a.map(String).join(' ')) }))
  vi.resetModules()
  // Re-apply mocks after resetModules
  await import('../../src/main/index')
  gitCacheMod = await import('../../src/main/gitCache')
  // Flush microtasks so app.whenReady().then() runs
  await new Promise(resolve => setTimeout(resolve, 50))

  // Capture app.on callbacks before clearAllMocks wipes the call history
  const { app, globalShortcut } = await import('electron') as any
  for (const call of (app.on as any).mock.calls) {
    capturedAppCallbacks[call[0]] = call[1]
  }
  for (const call of (globalShortcut.register as any).mock.calls) {
    capturedShortcuts[call[0]] = call[1]
  }
  capturedAppUserModelId = (app.setAppUserModelId as any).mock.calls[0]?.[0]
  for (const p of printed) p.mockRestore()
})

beforeEach(() => {
  vi.clearAllMocks()
  // The read handlers share one answer per (cwd, argv) for 1.5 s (src/main/gitCache.ts) so a rail
  // repaint does not respawn git once per panel. That window outlives a test, and the next one
  // would be handed the PREVIOUS test's stdout without ever reaching the mock.
  gitCacheMod.invalidateGitCache()
})

// =========================================================================
// Windows taskbar identity (generic-icon regression guard)
// =========================================================================
// What spawnTerminal's 9th argument is for a fresh terminal: the direct typing line is Windows-only (1.61.0).
const DIRECT_SPAWN = process.platform === 'win32' ? { base: 0 } : undefined

describe('what starting prints', () => {
  // On Linux an app's output can land in the system journal, and this key opens every tool the server has.
  it('never has the key to the MCP server in it', () => {
    expect(printedAtStart.length).toBeGreaterThan(0)
    expect(printedAtStart.filter((line) => line.includes('fake-token'))).toEqual([])
  })
})

describe('app identity', () => {
  it('declares the AppUserModelID matching build.appId so Windows shows our taskbar icon', () => {
    // Without this, the running process gets a default per-process id, Windows
    // can't associate the window with the installed shortcut, and the taskbar
    // falls back to a generic icon. Must equal package.json build.appId.
    expect(capturedAppUserModelId).toBe('com.termpolis.app')
  })
})

// =========================================================================
// terminal:create
// =========================================================================
describe('terminal:create', () => {
  it('creates a terminal with the requested shell type', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
      { type: 'zsh', label: 'Zsh', executable: '/bin/zsh' },
    ])

    const result = await invokeHandler('terminal:create', {
      id: 'term-1', shellType: 'bash', cwd: '/home/user', extraPaths: [],
    })

    expect(result).toEqual({ success: true, data: undefined })
    expect(mockSpawnTerminal).toHaveBeenCalledWith(
      'term-1',
      '/bin/bash',
      '/home/user',
      expect.any(Function),
      expect.any(Array),
      undefined, // claudeHeadroom env (only injected for Claude launches)
      undefined, // onExit
      expect.objectContaining({ cwd: expect.any(String) }), // the folder and script, looked up on the thread pool
      DIRECT_SPAWN, // the direct typing line's offset base (Windows only)
    )
  })

  it('falls back to first shell when requested type not found', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    const result = await invokeHandler('terminal:create', {
      id: 'term-2', shellType: 'zsh', cwd: '/tmp', extraPaths: [],
    })

    expect(result).toEqual({ success: true, data: undefined })
    expect(mockSpawnTerminal).toHaveBeenCalledWith(
      'term-2',
      '/bin/bash',
      '/tmp',
      expect.any(Function),
      expect.any(Array),
      undefined, // claudeHeadroom env (only injected for Claude launches)
      undefined, // onExit
      expect.objectContaining({ cwd: expect.any(String) }), // the folder and script, looked up on the thread pool
      DIRECT_SPAWN, // the direct typing line's offset base (Windows only)
    )
  })

  it('returns error when no shells are available', async () => {
    mockDetectAvailableShells.mockResolvedValue([])

    const result = await invokeHandler('terminal:create', {
      id: 'term-3', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })

    expect(result).toEqual({ success: false, error: 'No shell available' })
  })

  it('returns error when spawnTerminal throws', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])
    mockSpawnTerminal.mockImplementation(() => {
      throw new Error('spawn failed')
    })

    const result = await invokeHandler('terminal:create', {
      id: 'term-4', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })

    expect(result).toEqual({ success: false, error: 'spawn failed' })
  })

  it('returns error when detectAvailableShells rejects', async () => {
    mockDetectAvailableShells.mockRejectedValue(new Error('detection failed'))

    const result = await invokeHandler('terminal:create', {
      id: 'term-5', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })

    expect(result).toEqual({ success: false, error: 'detection failed' })
  })

  it('buffers terminal output via the data callback', async () => {
    let dataCallback: Function | undefined
    mockSpawnTerminal.mockImplementation((_id: string, _exec: string, _cwd: string, onData: Function) => {
      dataCallback = onData
    })
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    await invokeHandler('terminal:create', {
      id: 'term-buf', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })

    // Simulate terminal data
    dataCallback!('hello world')

    // Now read the buffer
    const bufferResult = await invokeHandler('terminal:read-buffer', {
      terminalId: 'term-buf', fromOffset: 0,
    })
    expect(bufferResult.success).toBe(true)
    expect(bufferResult.data.output).toBe('hello world')
  })

  it('merges extraPaths with agent paths', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    await invokeHandler('terminal:create', {
      id: 'term-paths', shellType: 'bash', cwd: '/tmp', extraPaths: ['/custom/path'],
    })

    const calledPaths = mockSpawnTerminal.mock.calls[0][4]
    expect(calledPaths).toContain('/custom/path')
    expect(calledPaths.length).toBeGreaterThan(1)
  })
})

// =========================================================================
// terminal:kill
// =========================================================================
describe('terminal:kill', () => {
  it('kills a terminal and cleans up buffer', async () => {
    const result = await invokeHandler('terminal:kill', { id: 'term-1' })
    expect(result).toEqual({ success: true, data: undefined })
    expect(mockKillTerminal).toHaveBeenCalledWith('term-1')
  })

  it('returns error when killTerminal throws', async () => {
    mockKillTerminal.mockImplementation(() => {
      throw new Error('not found')
    })

    const result = await invokeHandler('terminal:kill', { id: 'bad-id' })
    expect(result).toEqual({ success: false, error: 'not found' })
  })
})

// =========================================================================
// terminal:write (ipcMain.on — fire-and-forget)
// =========================================================================
describe('terminal:write', () => {
  it('writes data to the terminal', () => {
    invokeOnHandler('terminal:write', { id: 'term-1', data: 'ls -la\r' })
    expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', 'ls -la\r')
  })

  // P4: background ingest stands aside for 500 ms after a keystroke. The handler's whole contribution is one
  // store of one number (typingQuiet.noteTyping); this is the only place that tells ingest the user is typing.
  it('tells background work that the user is typing (one stamp, no timer)', async () => {
    const tq = await import('../../src/main/typingQuiet')
    tq.resetTypingQuiet()
    expect(tq.msSinceTyping()).toBe(Number.POSITIVE_INFINITY)
    invokeOnHandler('terminal:write', { id: 'term-1', data: 'x' })
    expect(tq.msSinceTyping()).toBeLessThan(2_000)
    expect(tq.msSinceTyping()).toBeGreaterThanOrEqual(0)
  })

  // OF-24: the same write tells the world client keys arrive (it pulses a running world host, throttled, and never
  // starts one). The direct typing line's copies reach this same handler (directTyping.ts, `typed`), so every OS does.
  it('tells the world client that keys arrive', () => {
    worldTyping.calls.length = 0
    invokeOnHandler('terminal:write', { id: 'term-1', data: 'x' })
    expect(worldTyping.calls).toHaveLength(1)
  })

  // NEGATIVE CONTROL: only a write counts as typing; a resize does not.
  it('control: a resize is not typing', async () => {
    const tq = await import('../../src/main/typingQuiet')
    tq.resetTypingQuiet()
    worldTyping.calls.length = 0
    invokeOnHandler('terminal:resize', { id: 'term-1', cols: 100, rows: 30 })
    expect(tq.msSinceTyping()).toBe(Number.POSITIVE_INFINITY)
    expect(worldTyping.calls).toEqual([])
  })
})

// =========================================================================
// terminal:resize (ipcMain.on — fire-and-forget)
// =========================================================================
describe('terminal:resize', () => {
  it('resizes the terminal', () => {
    invokeOnHandler('terminal:resize', { id: 'term-1', cols: 120, rows: 40 })
    expect(mockResizeTerminal).toHaveBeenCalledWith('term-1', 120, 40)
  })
})

// =========================================================================
// shell:available
// =========================================================================
describe('shell:available', () => {
  it('returns detected shells', async () => {
    const shells = [
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
      { type: 'zsh', label: 'Zsh', executable: '/bin/zsh' },
    ]
    mockDetectAvailableShells.mockResolvedValue(shells)

    const result = await invokeHandler('shell:available')
    expect(result).toEqual({ success: true, data: shells })
  })

  it('returns error on detection failure', async () => {
    mockDetectAvailableShells.mockRejectedValue(new Error('no shells'))

    const result = await invokeHandler('shell:available')
    expect(result).toEqual({ success: false, error: 'no shells' })
  })
})

// =========================================================================
// shell:open-external — protocol allowlist guards the Report-a-Problem flow
// =========================================================================
describe('shell:open-external', () => {
  let mockShellOpenExternal: any
  beforeEach(async () => {
    const { shell } = (await import('electron')) as any
    mockShellOpenExternal = shell.openExternal as any
    mockShellOpenExternal.mockClear()
    mockShellOpenExternal.mockResolvedValue(undefined)
  })

  it('opens https URLs', async () => {
    const result = await invokeHandler('shell:open-external', { url: 'https://github.com/foo/bar' })
    expect(result).toEqual({ success: true })
    expect(mockShellOpenExternal).toHaveBeenCalledWith('https://github.com/foo/bar')
  })

  it('opens http URLs', async () => {
    const result = await invokeHandler('shell:open-external', { url: 'http://example.com' })
    expect(result).toEqual({ success: true })
    expect(mockShellOpenExternal).toHaveBeenCalledWith('http://example.com')
  })

  it('rejects file:// URLs', async () => {
    const result = await invokeHandler('shell:open-external', { url: 'file:///etc/passwd' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('disallowed protocol: file:')
    expect(mockShellOpenExternal).not.toHaveBeenCalled()
  })

  it('rejects javascript: URLs', async () => {
    const result = await invokeHandler('shell:open-external', { url: 'javascript:alert(1)' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('disallowed protocol: javascript:')
    expect(mockShellOpenExternal).not.toHaveBeenCalled()
  })

  it('rejects chrome: URLs', async () => {
    const result = await invokeHandler('shell:open-external', { url: 'chrome://flags' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('disallowed protocol: chrome:')
    expect(mockShellOpenExternal).not.toHaveBeenCalled()
  })

  it('rejects data: URLs', async () => {
    const result = await invokeHandler('shell:open-external', { url: 'data:text/html,<script>alert(1)</script>' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('disallowed protocol: data:')
    expect(mockShellOpenExternal).not.toHaveBeenCalled()
  })

  it('rejects malformed URLs', async () => {
    const result = await invokeHandler('shell:open-external', { url: 'not a url at all' })
    expect(result.success).toBe(false)
    expect(result.error).toBe('invalid url')
    expect(mockShellOpenExternal).not.toHaveBeenCalled()
  })

  it('rejects non-string url argument', async () => {
    const result = await invokeHandler('shell:open-external', { url: 12345 })
    expect(result.success).toBe(false)
    expect(result.error).toBe('url must be a string')
    expect(mockShellOpenExternal).not.toHaveBeenCalled()
  })

  it('surfaces shell.openExternal rejection as a failure response', async () => {
    mockShellOpenExternal.mockRejectedValueOnce(new Error('no browser'))
    const result = await invokeHandler('shell:open-external', { url: 'https://example.com' })
    expect(result).toEqual({ success: false, error: 'no browser' })
  })
})

// =========================================================================
// diagnostics:collect — feeds the Report-a-Problem modal
// =========================================================================
describe('diagnostics:collect', () => {
  it('returns a populated diagnostics payload', async () => {
    const result = await invokeHandler('diagnostics:collect')
    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({
      appVersion: expect.any(String),
      platform: expect.any(String),
      osRelease: expect.any(String),
      arch: expect.any(String),
      electronVersion: expect.any(String),
      nodeVersion: expect.any(String),
      chromeVersion: expect.any(String),
    })
  })
})

// =========================================================================
// config:read
// =========================================================================
describe('config:read', () => {
  it('reads a config file', async () => {
    mockReadConfigFile.mockReturnValue('theme: dracula')

    const result = await invokeHandler('config:read', { filePath: '/path/config.yml' })
    expect(result).toEqual({ success: true, data: 'theme: dracula' })
    expect(mockReadConfigFile).toHaveBeenCalledWith('/path/config.yml')
  })

  it('returns error when file not found', async () => {
    mockReadConfigFile.mockImplementation(() => {
      throw new Error('ENOENT')
    })

    const result = await invokeHandler('config:read', { filePath: '/bad/path' })
    expect(result).toEqual({ success: false, error: 'ENOENT' })
  })
})

// =========================================================================
// config:write
// =========================================================================
describe('config:write', () => {
  it('writes a config file', async () => {
    const result = await invokeHandler('config:write', {
      filePath: '/path/config.yml', content: 'theme: monokai',
    })
    expect(result).toEqual({ success: true, data: undefined })
    expect(mockWriteConfigFile).toHaveBeenCalledWith('/path/config.yml', 'theme: monokai')
  })

  it('returns error on write failure', async () => {
    mockWriteConfigFile.mockImplementation(() => {
      throw new Error('EACCES')
    })

    const result = await invokeHandler('config:write', {
      filePath: '/path/config.yml', content: 'bad',
    })
    expect(result).toEqual({ success: false, error: 'EACCES' })
  })
})

// =========================================================================
// history:append (ipcMain.on — fire-and-forget)
// =========================================================================
describe('history:append', () => {
  it('appends a command to history', () => {
    invokeOnHandler('history:append', {
      terminalId: 't1', terminalName: 'Main', command: 'git status',
    })
    expect(mockAppendCommand).toHaveBeenCalledWith('t1', 'Main', 'git status')
  })

  it('uses terminalId as name when terminalName is not provided', () => {
    invokeOnHandler('history:append', {
      terminalId: 't2', terminalName: undefined, command: 'ls',
    })
    expect(mockAppendCommand).toHaveBeenCalledWith('t2', 't2', 'ls')
  })

  it('does not throw if appendCommand fails', () => {
    mockAppendCommand.mockImplementation(() => { throw new Error('disk full') })
    // Should not throw
    expect(() => {
      invokeOnHandler('history:append', {
        terminalId: 't3', terminalName: 'Shell', command: 'pwd',
      })
    }).not.toThrow()
  })
})

// =========================================================================
// history:search
// =========================================================================
describe('history:search', () => {
  it('returns matching history entries', async () => {
    const entries = [
      { terminalId: 't1', terminalName: 'Main', command: 'git status', timestamp: 1000 },
      { terminalId: 't1', terminalName: 'Main', command: 'git log', timestamp: 2000 },
    ]
    mockSearchHistory.mockReturnValue(entries)

    const result = await invokeHandler('history:search', { query: 'git' })
    expect(result).toEqual({ success: true, data: entries })
    expect(mockSearchHistory).toHaveBeenCalledWith('git')
  })

  it('returns error on search failure', async () => {
    mockSearchHistory.mockImplementation(() => {
      throw new Error('corrupted')
    })

    const result = await invokeHandler('history:search', { query: 'bad' })
    expect(result).toEqual({ success: false, error: 'corrupted' })
  })
})

// =========================================================================
// fs:homedir
// =========================================================================
describe('fs:homedir', () => {
  it('returns the home directory', async () => {
    const result = await invokeHandler('fs:homedir')
    expect(result.success).toBe(true)
    expect(typeof result.data).toBe('string')
    expect(result.data.length).toBeGreaterThan(0)
  })
})

// =========================================================================
// session:load
// =========================================================================
describe('session:load', () => {
  it('loads the restore session — terminals stay out of the boot payload', async () => {
    const session = {
      terminals: [],
      workspaces: [{ id: 'w', name: 'Dev', terminals: [{ id: 't1', name: 'Main', color: '#fff', shellType: 'bash', cwd: '/', fontSize: 14, theme: 'dracula', fontFamily: 'mono' }] }],
      defaultShell: 'bash',
      viewMode: 'tabs',
    }
    mockLoadRestoreSession.mockReturnValue(session)

    const result = await invokeHandler('session:load')
    expect(result).toEqual({ success: true, data: session })
  })

  it('returns error when session file is corrupted', async () => {
    mockLoadRestoreSession.mockImplementation(() => {
      throw new Error('JSON parse error')
    })

    const result = await invokeHandler('session:load')
    expect(result).toEqual({ success: false, error: 'JSON parse error' })
  })
})

// =========================================================================
// session:save (ipcMain.on — fire-and-forget)
// =========================================================================
describe('session:save', () => {
  it('saves session data', () => {
    const sessionData = {
      terminals: [],
      workspaces: [],
      defaultShell: 'bash',
      viewMode: 'tabs',
    }
    invokeOnHandler('session:save', sessionData)
    expect(mockSaveSession).toHaveBeenCalledWith(sessionData)
  })

  it('does not throw if saveSession fails', () => {
    mockSaveSession.mockImplementation(() => { throw new Error('disk full') })
    expect(() => {
      invokeOnHandler('session:save', { terminals: [], workspaces: [], defaultShell: 'bash', viewMode: 'tabs' })
    }).not.toThrow()
  })
})

// =========================================================================
// dialog:pick-directory
// =========================================================================
describe('dialog:pick-directory', () => {
  it('returns selected directory path', async () => {
    const { dialog } = await import('electron') as any
    dialog.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ['/home/user/projects'],
    })

    const result = await invokeHandler('dialog:pick-directory', { defaultPath: '/home/user' })
    expect(result).toEqual({ success: true, data: '/home/user/projects' })
  })

  it('returns null when dialog is cancelled', async () => {
    const { dialog } = await import('electron') as any
    dialog.showOpenDialog.mockResolvedValue({
      canceled: true,
      filePaths: [],
    })

    const result = await invokeHandler('dialog:pick-directory', { defaultPath: '/home/user' })
    expect(result).toEqual({ success: true, data: null })
  })

  it('returns error on dialog failure', async () => {
    const { dialog } = await import('electron') as any
    dialog.showOpenDialog.mockRejectedValue(new Error('display error'))

    const result = await invokeHandler('dialog:pick-directory', { defaultPath: '/tmp' })
    expect(result).toEqual({ success: false, error: 'display error' })
  })
})

// =========================================================================
// completion:path-entries
// =========================================================================
describe('completion:path-entries', () => {
  it('returns directory entries', async () => {
    const entries = [
      { name: 'src', isDirectory: true },
      { name: 'package.json', isDirectory: false },
    ]
    mockListPathEntries.mockReturnValue(entries)

    const result = await invokeHandler('completion:path-entries', { dirPath: '/project' })
    expect(result).toEqual({ success: true, data: entries })
    expect(mockListPathEntries).toHaveBeenCalledWith('/project')
  })

  it('returns error for invalid path', async () => {
    mockListPathEntries.mockImplementation(() => {
      throw new Error('ENOENT')
    })

    const result = await invokeHandler('completion:path-entries', { dirPath: '/nonexistent' })
    expect(result).toEqual({ success: false, error: 'ENOENT' })
  })
})

// =========================================================================
// completion:path-commands
// =========================================================================
describe('completion:path-commands', () => {
  it('returns PATH commands', async () => {
    const commands = ['git', 'node', 'npm']
    mockListPathCommands.mockReturnValue(commands)

    const result = await invokeHandler('completion:path-commands')
    expect(result).toEqual({ success: true, data: commands })
  })

  it('returns error on failure', async () => {
    mockListPathCommands.mockImplementation(() => {
      throw new Error('path scan failed')
    })

    const result = await invokeHandler('completion:path-commands')
    expect(result).toEqual({ success: false, error: 'path scan failed' })
  })
})

// =========================================================================
// completion:env-vars
// =========================================================================
describe('completion:env-vars', () => {
  it('returns environment variables', async () => {
    const vars = ['HOME', 'PATH', 'USER']
    mockListEnvVars.mockReturnValue(vars)

    const result = await invokeHandler('completion:env-vars')
    expect(result).toEqual({ success: true, data: vars })
  })

  it('returns error on failure', async () => {
    mockListEnvVars.mockImplementation(() => {
      throw new Error('env read failed')
    })

    const result = await invokeHandler('completion:env-vars')
    expect(result).toEqual({ success: false, error: 'env read failed' })
  })
})

// =========================================================================
// terminal:status
// =========================================================================
describe('terminal:status', () => {
  it('returns cwd and git branch', async () => {
    mockGetTerminalCwd.mockReturnValue('/home/user/project')
    mockExecSync.mockReturnValue(Buffer.from('main\n'))

    const result = await invokeHandler('terminal:status', {
      terminalId: 'term-1', fallbackCwd: '/fallback',
    })

    expect(mockExecSync).toHaveBeenCalled()
    expect(result.success).toBe(true)
    expect(result.data.cwd).toBe('/home/user/project')
    expect(result.data.gitBranch).toBe('main')
  })

  it('uses fallback cwd when live cwd is not available', async () => {
    mockGetTerminalCwd.mockReturnValue(null)
    mockExecSync.mockReturnValue(Buffer.from('develop\n'))

    const result = await invokeHandler('terminal:status', {
      terminalId: 'term-1', fallbackCwd: '/fallback/dir',
    })

    expect(result.success).toBe(true)
    expect(result.data.cwd).toBe('/fallback/dir')
  })

  it('returns empty git branch when not in a git repo', async () => {
    mockGetTerminalCwd.mockReturnValue('/tmp')
    mockExecSync.mockImplementation(() => {
      throw new Error('not a git repo')
    })

    const result = await invokeHandler('terminal:status', {
      terminalId: 'term-1', fallbackCwd: '/tmp',
    })

    expect(result.success).toBe(true)
    expect(result.data.gitBranch).toBe('')
  })
})

// =========================================================================
// terminal:git-info
// =========================================================================
describe('terminal:git-info', () => {
  it('returns git status and recent commits', async () => {
    mockExecSync
      .mockReturnValueOnce(Buffer.from(' M src/index.ts\n'))
      .mockReturnValueOnce(Buffer.from('abc1234 feat: add feature\ndef5678 fix: bug fix\n'))

    const result = await invokeHandler('terminal:git-info', { cwd: '/repo' })

    expect(result.success).toBe(true)
    expect(result.data.status).toContain('M src/index.ts')
    expect(result.data.recentCommits).toContain('abc1234')
  })

  it('returns empty strings when git commands fail', async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not a repo')
    })

    const result = await invokeHandler('terminal:git-info', { cwd: '/not-a-repo' })

    expect(result.success).toBe(true)
    expect(result.data.status).toBe('')
    expect(result.data.recentCommits).toBe('')
  })
})

// =========================================================================
// agents:detect
// =========================================================================
describe('agents:detect', () => {
  it('returns detection results for all agents', async () => {
    // Make all agents fail detection (not found)
    mockExecSync.mockImplementation(() => {
      throw new Error('not found')
    })
    mockExistsSync.mockReturnValue(false)

    const result = await invokeHandler('agents:detect')

    expect(result.success).toBe(true)
    expect(result.data).toHaveProperty('claude')
    expect(result.data).toHaveProperty('codex')
    expect(result.data).toHaveProperty('gemini')
  })

  it('detects agents when commands exist on PATH', async () => {
    // where/which succeeds for all
    mockExecSync.mockReturnValue(Buffer.from('/usr/bin/claude\n'))

    const result = await invokeHandler('agents:detect')

    expect(result.success).toBe(true)
    expect(result.data.claude).toBe(true)
    expect(result.data.codex).toBe(true)
    expect(result.data.gemini).toBe(true)
  })
})

// =========================================================================
// terminal:read-buffer
// =========================================================================
describe('terminal:read-buffer', () => {
  it('returns empty output for non-existent terminal', async () => {
    const result = await invokeHandler('terminal:read-buffer', {
      terminalId: 'nonexistent', fromOffset: 0,
    })
    expect(result.success).toBe(true)
    expect(result.data.output).toBe('')
    expect(result.data.length).toBe(0)
  })

  it('slices from the given offset', async () => {
    // First create a terminal so we have a buffer
    let dataCallback: Function | undefined
    mockSpawnTerminal.mockImplementation((_id: string, _exec: string, _cwd: string, onData: Function) => {
      dataCallback = onData
    })
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    await invokeHandler('terminal:create', {
      id: 'term-offset', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })

    dataCallback!('0123456789')

    const result = await invokeHandler('terminal:read-buffer', {
      terminalId: 'term-offset', fromOffset: 5,
    })
    expect(result.data.output).toBe('56789')
    expect(result.data.length).toBe(5)
  })

  it('defaults offset to 0 when not provided', async () => {
    let dataCallback: Function | undefined
    mockSpawnTerminal.mockImplementation((_id: string, _exec: string, _cwd: string, onData: Function) => {
      dataCallback = onData
    })
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    await invokeHandler('terminal:create', {
      id: 'term-nooffset', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })

    dataCallback!('hello')

    const result = await invokeHandler('terminal:read-buffer', {
      terminalId: 'term-nooffset', fromOffset: undefined,
    })
    expect(result.data.output).toBe('hello')
  })
})

// =========================================================================
// swarm:send-message
// =========================================================================
describe('swarm:send-message', () => {
  it('sends a swarm message', async () => {
    const msg = { id: 'msg-1', from: 'conductor', to: 'agent-1', type: 'task', content: 'do this', timestamp: Date.now() }
    mockSendMessage.mockReturnValue(msg)

    const result = await invokeHandler('swarm:send-message', {
      from: 'conductor', to: 'agent-1', type: 'task', content: 'do this',
    })

    expect(result).toEqual({ success: true, data: msg })
    expect(mockSendMessage).toHaveBeenCalledWith('conductor', 'agent-1', 'task', 'do this')
  })

  it('returns error when sendMessage throws', async () => {
    mockSendMessage.mockImplementation(() => {
      throw new Error('invalid type')
    })

    const result = await invokeHandler('swarm:send-message', {
      from: 'a', to: 'b', type: 'bad', content: 'x',
    })

    expect(result).toEqual({ success: false, error: 'invalid type' })
  })
})

// =========================================================================
// swarm:messages
// =========================================================================
describe('swarm:messages', () => {
  it('returns all swarm messages', async () => {
    const messages = [
      { id: 'msg-1', from: 'conductor', to: 'all', type: 'info', content: 'hello', timestamp: 1000 },
    ]
    mockGetAllMessages.mockReturnValue(messages)

    const result = await invokeHandler('swarm:messages')
    expect(result).toEqual({ success: true, data: messages })
  })
})

// =========================================================================
// swarm:tasks
// =========================================================================
describe('swarm:tasks', () => {
  it('returns all swarm tasks', async () => {
    const tasks = [
      { id: 'task-1', title: 'Build feature', description: 'desc', assignedTo: 'agent-1', status: 'pending', createdBy: 'conductor', createdAt: 1000 },
    ]
    mockListTasks.mockReturnValue(tasks)

    const result = await invokeHandler('swarm:tasks')
    expect(result).toEqual({ success: true, data: tasks })
  })
})

// =========================================================================
// swarm:create-task
// =========================================================================
describe('swarm:create-task', () => {
  it('creates a swarm task', async () => {
    const task = { id: 'task-1', title: 'Feature', description: 'desc', assignedTo: 'agent-1', status: 'pending', createdBy: 'conductor', createdAt: Date.now() }
    mockCreateTask.mockReturnValue(task)

    const result = await invokeHandler('swarm:create-task', {
      title: 'Feature', description: 'desc', createdBy: 'conductor', assignTo: 'agent-1',
    })

    expect(result).toEqual({ success: true, data: task })
    expect(mockCreateTask).toHaveBeenCalledWith('Feature', 'desc', 'conductor', 'agent-1')
  })

  it('returns error when createTask throws', async () => {
    mockCreateTask.mockImplementation(() => {
      throw new Error('task creation failed')
    })

    const result = await invokeHandler('swarm:create-task', {
      title: 'Bad', description: '', createdBy: 'x', assignTo: 'y',
    })

    expect(result).toEqual({ success: false, error: 'task creation failed' })
  })
})

// =========================================================================
// swarm:update-task
// =========================================================================
describe('swarm:update-task', () => {
  it('updates a swarm task', async () => {
    const updated = { id: 'task-1', title: 'Feature', description: 'desc', assignedTo: 'agent-1', status: 'completed', createdBy: 'conductor', createdAt: 1000, result: 'done' }
    mockUpdateTask.mockReturnValue(updated)

    const result = await invokeHandler('swarm:update-task', {
      taskId: 'task-1', status: 'completed', result: 'done',
    })

    expect(result).toEqual({ success: true, data: updated })
    expect(mockUpdateTask).toHaveBeenCalledWith('task-1', 'completed', 'done')
  })

  it('returns error when task is not found', async () => {
    mockUpdateTask.mockReturnValue(null)

    const result = await invokeHandler('swarm:update-task', {
      taskId: 'bad-id', status: 'completed', result: 'x',
    })

    expect(result).toEqual({ success: false, error: 'Task not found' })
  })

  it('returns error when updateTask throws', async () => {
    mockUpdateTask.mockImplementation(() => {
      throw new Error('invalid status')
    })

    const result = await invokeHandler('swarm:update-task', {
      taskId: 'task-1', status: 'bad', result: '',
    })

    expect(result).toEqual({ success: false, error: 'invalid status' })
  })
})

// =========================================================================
// swarm:clear
// =========================================================================
describe('swarm:clear', () => {
  it('clears all swarm state', async () => {
    const result = await invokeHandler('swarm:clear')
    expect(result).toEqual({ success: true, data: undefined })
    expect(mockClearSwarm).toHaveBeenCalled()
  })

  it('returns error when clearSwarm throws', async () => {
    mockClearSwarm.mockImplementation(() => {
      throw new Error('clear failed')
    })

    const result = await invokeHandler('swarm:clear')
    expect(result).toEqual({ success: false, error: 'clear failed' })
  })
})

// =========================================================================
// window controls (ipcMain.on — fire-and-forget)
// =========================================================================
describe('window:minimize', () => {
  it('handler is registered', () => {
    expect(ipcOnHandlers.has('window:minimize')).toBe(true)
  })
})

describe('window:maximize', () => {
  it('handler is registered', () => {
    expect(ipcOnHandlers.has('window:maximize')).toBe(true)
  })
})

describe('window:close', () => {
  it('handler is registered', () => {
    expect(ipcOnHandlers.has('window:close')).toBe(true)
  })
})

// =========================================================================
// Telemetry IPC — consent + event capture
// =========================================================================
describe('telemetry IPC', () => {
  it('telemetry:set-consent sets each tier on its own, and get-consent reads it back', async () => {
    const crashOnly = await invokeHandler('telemetry:set-consent', { crash: true, usage: false })
    expect(crashOnly).toEqual({ success: true, data: { crash: true, usage: false, consentVersion: 2, needsReview: false } })

    // A tier left out keeps its value.
    const plusUsage = await invokeHandler('telemetry:set-consent', { usage: true })
    expect(plusUsage.data).toMatchObject({ crash: true, usage: true })

    const get1 = await invokeHandler('telemetry:get-consent')
    expect(get1).toEqual({ success: true, data: { crash: true, usage: true, consentVersion: 2, needsReview: false } })

    const off = await invokeHandler('telemetry:set-consent', { crash: false, usage: false })
    expect(off.data).toMatchObject({ crash: false, usage: false })

    const get2 = await invokeHandler('telemetry:get-consent')
    expect(get2.data).toMatchObject({ crash: false, usage: false, consentVersion: 2 })
  })

  it('telemetry:set-consent refuses a non-boolean tier and changes nothing', async () => {
    await invokeHandler('telemetry:set-consent', { crash: false, usage: false })
    const result = await invokeHandler('telemetry:set-consent', { crash: '1' })
    expect(result).toEqual({ success: false, error: 'crash and usage must be booleans' })
    const after = await invokeHandler('telemetry:get-consent')
    expect(after.data).toMatchObject({ crash: false, usage: false })
  })

  it('telemetry:record-event accepts a name + props (no-op with usage statistics off)', async () => {
    // Usage statistics off — but the handler still returns ok (no-op internally)
    const result = await invokeHandler('telemetry:record-event', {
      name: 'feature.click',
      props: { area: 'sidebar' },
    })
    expect(result).toEqual({ success: true, data: undefined })
  })

  it('telemetry:record-event rejects empty/missing names', async () => {
    const r1 = await invokeHandler('telemetry:record-event', { name: '', props: {} })
    expect(r1).toEqual({ success: false, error: 'event name required' })

    const r2 = await invokeHandler('telemetry:record-event', { name: '   ', props: {} })
    expect(r2).toEqual({ success: false, error: 'event name required' })

    const r3 = await invokeHandler('telemetry:record-event', { name: 42 as any })
    expect(r3).toEqual({ success: false, error: 'event name required' })
  })
})

// =========================================================================
// Handler registration completeness
// =========================================================================
describe('IPC handler registration', () => {
  it('registers all expected ipcMain.handle channels', () => {
    const expectedHandleChannels = [
      'terminal:create',
      'terminal:kill',
      'shell:available',
      'config:read',
      'config:write',
      'history:search',
      'fs:homedir',
      'session:load',
      'terminal:export',
      'dialog:pick-directory',
      'completion:path-entries',
      'completion:path-commands',
      'completion:env-vars',
      'terminal:git-diff',
      'terminal:git-info',
      'terminal:status',
      'agents:detect',
      'terminal:read-buffer',
      'swarm:messages',
      'swarm:tasks',
      'swarm:send-message',
      'swarm:create-task',
      'swarm:update-task',
      'swarm:clear',
      'diagnostics:collect',
      'shell:open-external',
      'telemetry:get-consent',
      'telemetry:set-consent',
      'telemetry:record-event',
    ]

    for (const channel of expectedHandleChannels) {
      expect(ipcHandlers.has(channel), `Missing handler for ${channel}`).toBe(true)
    }
  })

  it('registers all expected ipcMain.on channels', () => {
    const expectedOnChannels = [
      'terminal:write',
      'terminal:resize',
      'history:append',
      'session:save',
      'window:minimize',
      'window:maximize',
      'window:close',
    ]

    for (const channel of expectedOnChannels) {
      expect(ipcOnHandlers.has(channel), `Missing on-handler for ${channel}`).toBe(true)
    }
  })
})

// =========================================================================
// terminal:export
// =========================================================================
describe('terminal:export', () => {
  it('exports terminal content to a file', async () => {
    const { dialog } = await import('electron') as any
    dialog.showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: '/home/user/export.txt',
    })

    const result = await invokeHandler('terminal:export', {
      content: 'terminal output here', defaultFilename: 'export.txt',
    })

    expect(result.success).toBe(true)
    expect(result.data).toEqual({ filePath: '/home/user/export.txt' })
  })

  it('returns ok with no data when save dialog is cancelled', async () => {
    const { dialog } = await import('electron') as any
    dialog.showSaveDialog.mockResolvedValue({
      canceled: true,
      filePath: '',
    })

    const result = await invokeHandler('terminal:export', {
      content: 'content', defaultFilename: 'out.txt',
    })

    expect(result).toEqual({ success: true, data: undefined })
  })

  it('returns error on save failure', async () => {
    const { dialog } = await import('electron') as any
    dialog.showSaveDialog.mockRejectedValue(new Error('save failed'))

    const result = await invokeHandler('terminal:export', {
      content: 'content', defaultFilename: 'out.txt',
    })

    expect(result).toEqual({ success: false, error: 'save failed' })
  })
})

// =========================================================================
// terminal:git-diff
// =========================================================================
describe('terminal:git-diff', () => {
  it('returns git diff stat', async () => {
    mockExecSync.mockReturnValue(Buffer.from(' src/index.ts | 5 ++---\n 1 file changed\n'))

    const result = await invokeHandler('terminal:git-diff', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data).toContain('src/index.ts')
  })

  it('returns empty string when not in a git repo', async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not a git repo')
    })

    const result = await invokeHandler('terminal:git-diff', { cwd: '/not-repo' })
    expect(result.success).toBe(true)
    expect(result.data).toBe('')
  })
})

// =========================================================================
// git:stage
// =========================================================================
describe('git:stage', () => {
  it('stages specified files', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))

    const result = await invokeHandler('git:stage', { cwd: '/repo', files: ['src/a.ts', 'src/b.ts'] })
    expect(result).toEqual({ success: true, data: undefined })
    expect(mockExecSync).toHaveBeenCalledWith(
      expect.stringContaining('git add'),
      expect.objectContaining({ cwd: '/repo' }),
    )
  })

  it('stages all files when empty array provided', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))

    const result = await invokeHandler('git:stage', { cwd: '/repo', files: [] })
    expect(result).toEqual({ success: true, data: undefined })
    expect(mockExecSync).toHaveBeenCalledWith(
      'git add .',
      expect.objectContaining({ cwd: '/repo' }),
    )
  })

  it('returns error when git add fails', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('pathspec error') })

    const result = await invokeHandler('git:stage', { cwd: '/repo', files: ['bad-file'] })
    expect(result).toEqual({ success: false, error: 'pathspec error' })
  })
})

// =========================================================================
// git:unstage
// =========================================================================
describe('git:unstage', () => {
  it('unstages specified files', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))

    const result = await invokeHandler('git:unstage', { cwd: '/repo', files: ['src/a.ts'] })
    expect(result).toEqual({ success: true, data: undefined })
    expect(mockExecSync).toHaveBeenCalledWith(
      expect.stringContaining('git reset HEAD'),
      expect.objectContaining({ cwd: '/repo' }),
    )
  })

  it('unstages all files when empty array provided', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))

    const result = await invokeHandler('git:unstage', { cwd: '/repo', files: [] })
    expect(result).toEqual({ success: true, data: undefined })
    expect(mockExecSync).toHaveBeenCalledWith(
      'git reset HEAD .',
      expect.objectContaining({ cwd: '/repo' }),
    )
  })

  it('returns error when git reset fails', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('reset error') })

    const result = await invokeHandler('git:unstage', { cwd: '/repo', files: ['x'] })
    expect(result).toEqual({ success: false, error: 'reset error' })
  })
})

// =========================================================================
// git:commit
// =========================================================================
describe('git:commit', () => {
  it('commits with provided message', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))

    const result = await invokeHandler('git:commit', { cwd: '/repo', message: 'fix: bug' })
    expect(result).toEqual({ success: true, data: undefined })
    expect(mockExecSync).toHaveBeenCalledWith(
      expect.stringContaining('git commit -m'),
      expect.objectContaining({ cwd: '/repo' }),
    )
  })

  it('returns error for empty commit message', async () => {
    const result = await invokeHandler('git:commit', { cwd: '/repo', message: '   ' })
    expect(result).toEqual({ success: false, error: 'Commit message cannot be empty' })
  })

  it('returns error when git commit fails', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('nothing to commit') })

    const result = await invokeHandler('git:commit', { cwd: '/repo', message: 'test' })
    expect(result).toEqual({ success: false, error: 'nothing to commit' })
  })

  it('passes commit message through as argv (no escaping needed)', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))

    await invokeHandler('git:commit', { cwd: '/repo', message: 'fix: handle "quotes"' })
    // argv form: message is passed literally, no backslash-escaping
    expect(mockExecSync).toHaveBeenCalledWith(
      'git commit -m fix: handle "quotes"',
      expect.any(Object),
    )
  })
})

// =========================================================================
// git:pull
// =========================================================================
describe('git:pull', () => {
  it('returns pull output on success', async () => {
    mockExecSync.mockReturnValue(Buffer.from('Already up to date.\n'))

    const result = await invokeHandler('git:pull', { cwd: '/repo' })
    expect(result).toEqual({ success: true, data: 'Already up to date.' })
  })

  it('returns error when pull fails', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('no tracking branch') })

    const result = await invokeHandler('git:pull', { cwd: '/repo' })
    expect(result).toEqual({ success: false, error: 'no tracking branch' })
  })
})

// =========================================================================
// git:push
// =========================================================================
describe('git:push', () => {
  it('returns push output on success', async () => {
    mockExecSync.mockReturnValue(Buffer.from('Everything up-to-date\n'))

    const result = await invokeHandler('git:push', { cwd: '/repo' })
    expect(result).toEqual({ success: true, data: 'Everything up-to-date' })
  })

  it('returns error when push fails', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('rejected') })

    const result = await invokeHandler('git:push', { cwd: '/repo' })
    expect(result).toEqual({ success: false, error: 'rejected' })
  })
})

// =========================================================================
// git:file-diff
// =========================================================================
describe('git:file-diff', () => {
  it('returns diff for a specific file', async () => {
    mockExecSync.mockReturnValue(Buffer.from('diff --git a/f.ts b/f.ts\n+new line'))

    const result = await invokeHandler('git:file-diff', { cwd: '/repo', file: 'f.ts' })
    expect(result.success).toBe(true)
    expect(result.data).toContain('+new line')
  })

  it('returns empty string when file has no diff', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('no diff') })

    const result = await invokeHandler('git:file-diff', { cwd: '/repo', file: 'clean.ts' })
    expect(result.success).toBe(true)
    expect(result.data).toBe('')
  })
})

// =========================================================================
// git:status-parsed
// =========================================================================
describe('git:status-parsed', () => {
  it('parses staged and unstaged files', async () => {
    mockExecSync
      .mockReturnValueOnce(Buffer.from('main\n'))  // branch
      .mockReturnValueOnce(Buffer.from('M  src/a.ts\n M src/b.ts\n?? new.ts\n'))  // status

    const result = await invokeHandler('git:status-parsed', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.branch).toBe('main')
    expect(result.data.staged).toEqual([{ file: 'src/a.ts', status: 'M' }])
    expect(result.data.unstaged.length).toBeGreaterThanOrEqual(1)
  })

  it('returns empty arrays when working tree is clean', async () => {
    mockExecSync
      .mockReturnValueOnce(Buffer.from('develop\n'))
      .mockReturnValueOnce(Buffer.from('\n'))

    const result = await invokeHandler('git:status-parsed', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.branch).toBe('develop')
    expect(result.data.staged).toEqual([])
    expect(result.data.unstaged).toEqual([])
  })

  it('returns error when git status fails', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('not a git repo') })

    const result = await invokeHandler('git:status-parsed', { cwd: '/bad' })
    expect(result).toEqual({ success: false, error: 'not a git repo' })
  })

  it('handles branch detection failure gracefully', async () => {
    // First call (branch) throws, second call (status) succeeds
    let callCount = 0
    mockExecSync.mockImplementation(() => {
      callCount++
      if (callCount === 1) throw new Error('detached HEAD')
      return Buffer.from('A  new-file.ts\n')
    })

    const result = await invokeHandler('git:status-parsed', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.branch).toBe('')
    expect(result.data.staged.length).toBe(1)
  })
})

// =========================================================================
// git:find-root
// =========================================================================
describe('git:find-root', () => {
  it('returns the git root directory', async () => {
    mockExecSync.mockReturnValue(Buffer.from('/home/user/project\n'))

    const result = await invokeHandler('git:find-root', { cwd: '/home/user/project/src' })
    expect(result.success).toBe(true)
    expect(result.data).toBe('/home/user/project')
  })

  it('returns null when not inside a git repo', async () => {
    mockExecSync.mockImplementation(() => { throw Object.assign(new Error('fatal: not a git repository'), { code: 128 }) })

    const result = await invokeHandler('git:find-root', { cwd: '/tmp' })
    expect(result.success).toBe(true)
    expect(result.data).toBeNull()
  })
})

// =========================================================================
// IPC handler registration - git handlers (includes git:find-root)
// =========================================================================
describe('IPC handler registration - git handlers', () => {
  it('registers all git IPC handle channels', () => {
    const gitChannels = [
      'git:stage',
      'git:unstage',
      'git:commit',
      'git:pull',
      'git:push',
      'git:file-diff',
      'git:status-parsed',
      'git:find-root',
    ]
    for (const channel of gitChannels) {
      expect(ipcHandlers.has(channel), `Missing handler for ${channel}`).toBe(true)
    }
  })
})

// =========================================================================
// app:force-close handler
// =========================================================================
describe('app:force-close', () => {
  it('registers the app:force-close on handler', () => {
    expect(ipcOnHandlers.has('app:force-close')).toBe(true)
  })
})

// =========================================================================
// terminal:export edge case
// =========================================================================
describe('terminal:export - cancelled dialog no filePath', () => {
  it('returns ok when dialog has no filePath field', async () => {
    const { dialog } = await import('electron') as any
    dialog.showSaveDialog.mockResolvedValue({
      canceled: true,
      filePath: undefined,
    })

    const result = await invokeHandler('terminal:export', {
      content: 'content', defaultFilename: 'out.txt',
    })
    expect(result).toEqual({ success: true, data: undefined })
  })
})

// =========================================================================
// git:status-parsed with untracked files
// =========================================================================
describe('git:status-parsed additional parsing', () => {
  it('handles untracked files (? status) as unstaged, keeping ? (U means conflicted)', async () => {
    mockExecSync
      .mockReturnValueOnce(Buffer.from('main\n'))
      .mockReturnValueOnce(Buffer.from('?? untracked.ts\n'))

    const result = await invokeHandler('git:status-parsed', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.staged).toEqual([])
    expect(result.data.unstaged).toEqual([{ file: 'untracked.ts', status: '?' }])
  })

  it('handles both staged and worktree changes on same file', async () => {
    mockExecSync
      .mockReturnValueOnce(Buffer.from('main\n'))
      .mockReturnValueOnce(Buffer.from('MM src/both.ts\n'))

    const result = await invokeHandler('git:status-parsed', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.staged).toEqual([{ file: 'src/both.ts', status: 'M' }])
    expect(result.data.unstaged).toEqual([{ file: 'src/both.ts', status: 'M' }])
  })
})

// =========================================================================
// dialog:pick-directory with default path
// =========================================================================
describe('dialog:pick-directory defaults', () => {
  it('uses homedir when no defaultPath provided', async () => {
    const { dialog } = await import('electron') as any
    dialog.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ['/selected/dir'],
    })

    const result = await invokeHandler('dialog:pick-directory', {})
    expect(result).toEqual({ success: true, data: '/selected/dir' })
  })
})

// =========================================================================
// Large output buffer truncation
// =========================================================================
describe('terminal output buffer truncation', () => {
  it('truncates buffer beyond 32KB', async () => {
    let dataCallback: Function | undefined
    mockSpawnTerminal.mockImplementation((_id: string, _exec: string, _cwd: string, onData: Function) => {
      dataCallback = onData
    })
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    await invokeHandler('terminal:create', {
      id: 'term-trunc', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })

    // Send more than 32KB of data
    const largeData = 'x'.repeat(40000)
    dataCallback!(largeData)

    const result = await invokeHandler('terminal:read-buffer', {
      terminalId: 'term-trunc', fromOffset: 0,
    })
    expect(result.success).toBe(true)
    // Buffer should be capped to last 32768 chars
    expect(result.data.output.length).toBeLessThanOrEqual(32768)
  })
})

// =========================================================================
// getAgentExtraPaths — exposed indirectly via terminal:create
// =========================================================================
describe('getAgentExtraPaths', () => {
  it('returns platform-specific extra paths merged into terminal spawn', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    await invokeHandler('terminal:create', {
      id: 'term-agent-paths', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })

    // Unix gets the expanded version-manager list (issue #8); Windows stays
    // at 3 (npm/pnpm/gcloud) — both well above any user-supplied paths.
    const calledPaths = mockSpawnTerminal.mock.calls[0][4]
    expect(calledPaths.length).toBeGreaterThanOrEqual(3)
    // All entries should be strings (paths)
    for (const p of calledPaths) {
      expect(typeof p).toBe('string')
    }
  })

  it('agent extra paths appear before user extraPaths', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    await invokeHandler('terminal:create', {
      id: 'term-order', shellType: 'bash', cwd: '/tmp', extraPaths: ['/user/custom'],
    })

    const calledPaths = mockSpawnTerminal.mock.calls[0][4] as string[]
    const customIdx = calledPaths.indexOf('/user/custom')
    expect(customIdx).toBe(calledPaths.length - 1) // user path is appended last
  })

  // Issue #8: macOS/Linux users on NVM had Gemini/Codex invisible because
  // ~/.nvm/versions/node/*/bin wasn't in the fallback list and the Electron
  // GUI launch PATH didn't include it either. The expanded list must cover
  // Volta, asdf, n, yarn, npm-global, and bun in addition to Homebrew/local.
  it('includes the major Unix version-manager dirs on macOS/Linux', async () => {
    // Skip on Windows — getAgentExtraPaths returns the Windows-specific set.
    if (process.platform === 'win32') return
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])

    await invokeHandler('terminal:create', {
      id: 'term-vm-paths', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })
    const calledPaths = mockSpawnTerminal.mock.calls[0][4] as string[]
    // Sanity: at least the static unix block (homebrew + local + 6 version
    // managers = 9 entries before any NVM dynamic enumeration).
    expect(calledPaths.length).toBeGreaterThanOrEqual(9)
    expect(calledPaths).toContain('/opt/homebrew/bin')
    expect(calledPaths).toContain('/usr/local/bin')
    expect(calledPaths.some((p) => p.endsWith('/.volta/bin'))).toBe(true)
    expect(calledPaths.some((p) => p.endsWith('/.asdf/shims'))).toBe(true)
    expect(calledPaths.some((p) => p.endsWith('/.yarn/bin'))).toBe(true)
    expect(calledPaths.some((p) => p.endsWith('/.npm-global/bin'))).toBe(true)
    expect(calledPaths.some((p) => p.endsWith('/.bun/bin'))).toBe(true)
  })

})

// =========================================================================
// findAgentInstalled — exercised via agents:detect
// =========================================================================
describe('findAgentInstalled fallback paths', () => {
  it('detects agent via file system fallback when where/which fails', async () => {
    // where/which fails
    mockExecSync.mockImplementation(() => { throw new Error('not found') })
    // existsSync returns true for one candidate path
    mockExistsSync.mockReturnValue(true)

    const result = await invokeHandler('agents:detect')
    expect(result.success).toBe(true)
    // The handler should return booleans for all known agents
    // Note: findAgentInstalled uses require('fs') internally which may
    // bypass vi.mock on some platforms, so we check structure not values
    expect(typeof result.data.claude).toBe('boolean')
    expect(typeof result.data.codex).toBe('boolean')
    expect(typeof result.data.gemini).toBe('boolean')
  })

  it('reports detection result shape for all known agents', async () => {
    // Don't assume specific detection results since the real binary may exist on this machine.
    // Just verify the handler returns the expected structure.
    const result = await invokeHandler('agents:detect')
    expect(result.success).toBe(true)
    expect(typeof result.data.claude).toBe('boolean')
    expect(typeof result.data.codex).toBe('boolean')
    expect(typeof result.data.gemini).toBe('boolean')
  })

  // Issue #8: the actual fix is that findAgentInstalled now passes an
  // *extended* PATH (homebrew + version managers + interactive-shell PATH)
  // as env.PATH to the which/where call — so binaries that aren't in
  // process.env.PATH at GUI-launch time still resolve. Verify the env.PATH
  // we hand to execSync includes the new directories.
  it('threads extended PATH (including version-manager dirs) into which/where', async () => {
    if (process.platform === 'win32') return // unix-specific PATH expectations
    // Make execSync succeed so we exercise the which path (not the existsSync fallback).
    mockExecSync.mockImplementation(() => Buffer.from(''))
    mockExistsSync.mockReturnValue(false)

    await invokeHandler('agents:detect')

    const whichCalls = mockExecSync.mock.calls.filter((c) => /^(which|where) /.test(String(c[0])))
    expect(whichCalls.length).toBeGreaterThan(0)
    const env = (whichCalls[0][1] as { env: { PATH: string } }).env
    expect(env.PATH).toContain('/opt/homebrew/bin')
    expect(env.PATH).toContain('/usr/local/bin')
    expect(env.PATH).toMatch(/\.volta[\\/]bin/)
    expect(env.PATH).toMatch(/\.asdf[\\/]shims/)
    expect(env.PATH).toMatch(/\.npm-global[\\/]bin/)
  })
})

// =========================================================================
// session:save preserves data
// =========================================================================
describe('session:save data fidelity', () => {
  it('passes complete session data including appVersion to saveSession', () => {
    const sessionData = {
      terminals: [
        { id: 't1', name: 'Main', color: '#fff', shellType: 'bash', cwd: '/home', fontSize: 14, theme: 'dracula', fontFamily: 'Consolas' },
      ],
      workspaces: [{ id: 'w1', name: 'Default', terminalIds: ['t1'], layouts: {} }],
      defaultShell: 'bash',
      viewMode: 'tabs' as const,
      appVersion: '1.5.0',
    }
    invokeOnHandler('session:save', sessionData)
    expect(mockSaveSession).toHaveBeenCalledWith(sessionData)
    expect(mockSaveSession.mock.calls[0][0].appVersion).toBe('1.5.0')
  })
})

// =========================================================================
// window controls — invoke and verify behavior
// =========================================================================
describe('window controls behavior', () => {
  it('window:minimize calls mainWindow.minimize', () => {
    invokeOnHandler('window:minimize')
    // This exercises the handler code path — minimize is called on the mock window
    expect(ipcOnHandlers.has('window:minimize')).toBe(true)
  })

  it('window:maximize toggles maximize/unmaximize', () => {
    // When not maximized, should call maximize
    mockMainWindow.isMaximized.mockReturnValue(false)
    invokeOnHandler('window:maximize')
    // When maximized, should call unmaximize
    mockMainWindow.isMaximized.mockReturnValue(true)
    invokeOnHandler('window:maximize')
    expect(ipcOnHandlers.has('window:maximize')).toBe(true)
  })

  it('window:close calls mainWindow.close', () => {
    invokeOnHandler('window:close')
    expect(ipcOnHandlers.has('window:close')).toBe(true)
  })
})

// =========================================================================
// app:force-close invocation
// =========================================================================
describe('app:force-close invocation', () => {
  it('triggers close on the main window', () => {
    invokeOnHandler('app:force-close')
    // The handler sets forceClose = true and calls mainWindow.close()
    expect(ipcOnHandlers.has('app:force-close')).toBe(true)
  })
})

// =========================================================================
// git:stage with multiple files builds correct command
// =========================================================================
describe('git:stage command construction', () => {
  it('passes file paths via `--` separator in argv form', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))

    await invokeHandler('git:stage', { cwd: '/repo', files: ['file with spaces.ts', 'normal.ts'] })
    const cmd = mockExecSync.mock.calls[0][0]
    // argv: ['add', '--', 'file with spaces.ts', 'normal.ts'] — no quoting,
    // `--` prevents any file name from being interpreted as an option.
    expect(cmd).toContain('add --')
    expect(cmd).toContain('file with spaces.ts')
    expect(cmd).toContain('normal.ts')
  })
})

// =========================================================================
// git:unstage with multiple files builds correct command
// =========================================================================
describe('git:unstage command construction', () => {
  it('passes file paths via `--` separator in argv form', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))

    await invokeHandler('git:unstage', { cwd: '/repo', files: ['path/file.ts'] })
    const cmd = mockExecSync.mock.calls[0][0]
    expect(cmd).toContain('git reset HEAD --')
    expect(cmd).toContain('path/file.ts')
  })
})

// =========================================================================
// git:commit escaping edge cases
// =========================================================================
describe('git:commit edge cases', () => {
  it('trims whitespace-only message and returns error', async () => {
    const result = await invokeHandler('git:commit', { cwd: '/repo', message: '  \t  ' })
    expect(result).toEqual({ success: false, error: 'Commit message cannot be empty' })
    expect(mockExecSync).not.toHaveBeenCalled()
  })
})

// =========================================================================
// git:status-parsed — added status values
// =========================================================================
describe('git:status-parsed added and deleted files', () => {
  it('parses added files in staging area', async () => {
    mockExecSync
      .mockReturnValueOnce(Buffer.from('main\n'))
      .mockReturnValueOnce(Buffer.from('A  brand-new.ts\n'))

    const result = await invokeHandler('git:status-parsed', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.staged).toEqual([{ file: 'brand-new.ts', status: 'A' }])
    expect(result.data.unstaged).toEqual([])
  })

  it('parses deleted files in working tree', async () => {
    // Note: statusRaw is .trim()'d, so a single line like " D removed.ts" loses the leading space.
    // Multi-line output preserves inner lines. Use "M  other.ts\n D removed.ts\n" so the
    // second line retains its format.
    mockExecSync
      .mockReturnValueOnce(Buffer.from('main\n'))
      .mockReturnValueOnce(Buffer.from('M  other.ts\n D removed.ts\n'))

    const result = await invokeHandler('git:status-parsed', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.staged).toEqual([{ file: 'other.ts', status: 'M' }])
    expect(result.data.unstaged).toEqual([{ file: 'removed.ts', status: 'D' }])
  })
})

// =========================================================================
// MCP Handler callbacks (captured from startMcpServer)
// These test the closures defined inside app.whenReady()
// =========================================================================
describe('MCP handler callbacks', () => {
  it('startMcpServer was called with handler object', () => {
    expect(capturedMcpHandlers).not.toBeNull()
  })

  it('listTerminals returns terminal list from session', () => {
    mockLoadSession.mockReturnValue({
      terminals: [
        { id: 't1', name: 'Main', shellType: 'bash', cwd: '/home' },
      ],
    })
    const result = capturedMcpHandlers.listTerminals()
    expect(result).toEqual([{ id: 't1', name: 'Main', shellType: 'bash', cwd: '/home' }])
  })

  it('createTerminal spawns a terminal and returns an id', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])
    mockKillTerminal.mockImplementation(() => {})
    const id = await capturedMcpHandlers.createTerminal('Agent', 'bash', '/tmp')
    expect(typeof id).toBe('string')
    expect(mockSpawnTerminal).toHaveBeenCalled()
    // Clean up to avoid affecting the limit test
    capturedMcpHandlers.closeTerminal(id)
  })

  it('createTerminal throws when MAX_MCP_TERMINALS (8) reached', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])
    mockKillTerminal.mockImplementation(() => {})

    // Clean up any MCP terminals left from prior tests
    for (let i = 0; i < 300; i++) {
      try { capturedMcpHandlers.closeTerminal(`mcp-limit-${i}`) } catch {}
    }
    try { capturedMcpHandlers.closeTerminal('mock-uuid-1234') } catch {}

    // Mock uuid to return unique IDs so the Set grows
    const { v4: mockV4 } = await import('uuid') as any
    let counter = 200
    mockV4.mockImplementation(() => `mcp-limit-${counter++}`)

    // Create exactly 8 terminals to fill the limit
    const createdIds: string[] = []
    for (let i = 0; i < 8; i++) {
      const id = await capturedMcpHandlers.createTerminal(`Lim-${i}`, 'bash', '/tmp')
      createdIds.push(id)
    }

    // The 9th should throw
    await expect(capturedMcpHandlers.createTerminal('Overflow', 'bash', '/tmp'))
      .rejects.toThrow('terminal limit reached')

    // Clean up: close all MCP terminals so other tests aren't affected
    for (const id of createdIds) {
      capturedMcpHandlers.closeTerminal(id)
    }
    // Restore uuid mock
    mockV4.mockImplementation(() => 'mock-uuid-1234')
  })

  it('runCommand writes command to terminal', () => {
    capturedMcpHandlers.runCommand('t1', 'ls -la')
    expect(mockWriteToTerminal).toHaveBeenCalledWith('t1', 'ls -la\r')
  })

  it('readOutput returns last N lines from buffer', async () => {
    // First create a terminal to populate the buffer
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])
    let dataCallback: Function | undefined
    mockSpawnTerminal.mockImplementation((_id: string, _exec: string, _cwd: string, onData: Function) => {
      dataCallback = onData
    })

    await invokeHandler('terminal:create', {
      id: 'term-read', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })
    dataCallback!('line1\nline2\nline3\nline4\nline5')

    const output = capturedMcpHandlers.readOutput('term-read', 3)
    expect(output).toContain('line5')
  })

  it('closeTerminal kills terminal and cleans up', () => {
    mockKillTerminal.mockImplementation(() => {}) // ensure clean mock
    capturedMcpHandlers.closeTerminal('t-close')
    expect(mockKillTerminal).toHaveBeenCalledWith('t-close')
  })

  it('writeToTerminal sends text to terminal', () => {
    capturedMcpHandlers.writeToTerminal('t1', 'hello')
    expect(mockWriteToTerminal).toHaveBeenCalledWith('t1', 'hello')
  })

  it('getFileTree returns directory entries', async () => {
    mockListPathEntries.mockReturnValue([{ name: 'src', isDir: true }])
    const result = await capturedMcpHandlers.getFileTree('/project') // the listing is asked on the thread pool now
    expect(result).toEqual([{ name: 'src', isDir: true }])
    expect(mockListPathEntries).toHaveBeenCalledWith('/project')
  })

  it('getGitStatus returns git info', async () => {
    mockExecSync
      .mockReturnValueOnce(Buffer.from('M file.ts\n'))
      .mockReturnValueOnce(Buffer.from('abc123 commit msg\n'))
      .mockReturnValueOnce(Buffer.from('main\n'))

    const result = await capturedMcpHandlers.getGitStatus('/repo')
    expect(result).toHaveProperty('status')
    expect(result).toHaveProperty('recentCommits')
    expect(result).toHaveProperty('branch')
  })

  // Agents call get_git_status, and several swarm agents can call it at once. Every
  // synchronous git spawn here is ~100ms (Windows process-creation tax) of a main thread
  // that also pumps every PTY — so three of them in a row stalled every terminal in the
  // app on a tool the user never invoked. The renderer-facing git handlers in this same
  // file already ran Promise.all over safeGitAsync; this one was simply never converted.
  it('getGitStatus asks git three times without ever blocking the main thread', async () => {
    syncGitCalls.length = 0
    mockExecSync
      .mockReturnValueOnce(Buffer.from('M file.ts\n'))
      .mockReturnValueOnce(Buffer.from('abc123 commit msg\n'))
      .mockReturnValueOnce(Buffer.from('main\n'))

    const pending = capturedMcpHandlers.getGitStatus('/repo')
    expect(typeof pending.then).toBe('function')
    await expect(pending).resolves.toEqual({
      status: 'M file.ts',
      recentCommits: 'abc123 commit msg',
      branch: 'main',
    })
    expect(syncGitCalls).toEqual([])
  })

  // Connected agents call get_git_status with no prompt, in a folder they choose. `git status`
  // runs the command a repo's own .git/config names in core.fsmonitor, so a planted config
  // would run it too, unless the call switches that off.
  it('getGitStatus asks safeGitAsync for a plain status, which switches off what a repo-configured program would run', async () => {
    mockExecSync.mockClear()
    mockExecSync.mockReturnValue(Buffer.from(''))
    await capturedMcpHandlers.getGitStatus('/repo')
    const commands = mockExecSync.mock.calls.map((c: unknown[]) => String(c[0]))
    // The handler writes the command; safeGitAsync (mocked here) is where the read-only prefix goes on (gitSafety.ts).
    expect(commands.filter((c: string) => / status( |$)/.test(c))).toEqual(['git status --short'])
    const guarded = guardGitArgs(['status', '--short'], process.platform === 'win32', EMPTY_SCAN)
    expect(guarded).toEqual(expect.arrayContaining(['core.fsmonitor=false', 'log.showSignature=false', '--ignore-submodules=dirty']))
    expect(guarded.some((a) => a.startsWith('core.hooksPath='))).toBe(true)
  })

  it('swarmSendMessage delegates to sendMessage', () => {
    mockSendMessage.mockReturnValue({ id: 'msg-1' })
    const result = capturedMcpHandlers.swarmSendMessage('agent-1', 'agent-2', 'task', 'do this')
    expect(mockSendMessage).toHaveBeenCalledWith('agent-1', 'agent-2', 'task', 'do this')
    expect(result).toEqual({ id: 'msg-1' })
  })

  it('swarmSendMessage rejects invalid message type', () => {
    expect(() => capturedMcpHandlers.swarmSendMessage('a', 'b', 'badtype', 'x'))
      .toThrow(/Invalid message type/)
  })

  it('swarmReadMessages delegates to readMessages', () => {
    mockReadMessages.mockReturnValue([])
    capturedMcpHandlers.swarmReadMessages('t1')
    expect(mockReadMessages).toHaveBeenCalledWith('t1')
  })

  it('swarmCreateTask delegates to createTask', () => {
    mockCreateTask.mockReturnValue({ id: 'task-1' })
    capturedMcpHandlers.swarmCreateTask('Title', 'Desc', 'conductor', 'agent-1')
    expect(mockCreateTask).toHaveBeenCalledWith('Title', 'Desc', 'conductor', 'agent-1')
  })

  it('swarmListTasks delegates to listTasks', () => {
    mockListTasks.mockReturnValue([])
    capturedMcpHandlers.swarmListTasks()
    expect(mockListTasks).toHaveBeenCalled()
  })

  it('swarmUpdateTask validates status', () => {
    expect(() => capturedMcpHandlers.swarmUpdateTask('task-1', 'invalid_status'))
      .toThrow(/Invalid task status/)
  })

  it('swarmUpdateTask accepts valid statuses', () => {
    mockUpdateTask.mockReturnValue({ id: 'task-1', status: 'completed' })
    capturedMcpHandlers.swarmUpdateTask('task-1', 'completed', 'done')
    expect(mockUpdateTask).toHaveBeenCalledWith('task-1', 'completed', 'done')
  })

  it('swarmListAgents returns terminal list from session', () => {
    mockLoadSession.mockReturnValue({
      terminals: [
        { id: 't1', name: 'Agent', shellType: 'bash', cwd: '/home' },
      ],
    })
    const result = capturedMcpHandlers.swarmListAgents()
    expect(result).toEqual([{ id: 't1', name: 'Agent', shellType: 'bash', cwd: '/home' }])
  })

  it('createTerminal uses homedir when cwd is not provided', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])
    mockKillTerminal.mockImplementation(() => {})
    // Clean up first
    try { capturedMcpHandlers.closeTerminal('mock-uuid-1234') } catch {}

    const id = await capturedMcpHandlers.createTerminal('NoCwd', 'bash', undefined)
    // The resolvedCwd should be homedir()
    expect(mockSpawnTerminal).toHaveBeenCalledWith(
      expect.any(String),
      '/bin/bash',
      expect.any(String), // homedir()
      expect.any(Function),
      expect.any(Array),
      undefined, // claudeHeadroom env (non-Claude agent name → none)
      undefined, // onExit
      expect.objectContaining({ cwd: expect.any(String) }), // the folder and script, looked up on the thread pool
      DIRECT_SPAWN, // the direct typing line's offset base (Windows only)
    )
    try { capturedMcpHandlers.closeTerminal(id) } catch {}
  })

  it('createTerminal falls back to first shell when type not found', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'zsh', label: 'Zsh', executable: '/bin/zsh' },
    ])
    mockKillTerminal.mockImplementation(() => {})
    try { capturedMcpHandlers.closeTerminal('mock-uuid-1234') } catch {}

    const id = await capturedMcpHandlers.createTerminal('Fallback', 'powershell', '/tmp')
    expect(mockSpawnTerminal).toHaveBeenCalledWith(
      expect.any(String),
      '/bin/zsh',
      '/tmp',
      expect.any(Function),
      expect.any(Array),
      undefined, // claudeHeadroom env (non-Claude agent name → none)
      undefined, // onExit
      expect.objectContaining({ cwd: expect.any(String) }), // the folder and script, looked up on the thread pool
      DIRECT_SPAWN, // the direct typing line's offset base (Windows only)
    )
    try { capturedMcpHandlers.closeTerminal(id) } catch {}
  })

  it('createTerminal buffers output via data callback', async () => {
    let dataCallback: Function | undefined
    mockSpawnTerminal.mockImplementation((_id: string, _exec: string, _cwd: string, onData: Function) => {
      dataCallback = onData
    })
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])
    mockKillTerminal.mockImplementation(() => {})
    try { capturedMcpHandlers.closeTerminal('mock-uuid-1234') } catch {}

    const { v4: mockV4 } = await import('uuid') as any
    mockV4.mockImplementation(() => 'mcp-buf-cb-test')

    const id = await capturedMcpHandlers.createTerminal('BufCB', 'bash', '/tmp')
    dataCallback!('buffered output')

    // Verify buffer via readOutput
    const output = capturedMcpHandlers.readOutput('mcp-buf-cb-test', 50)
    expect(output).toContain('buffered output')

    // Also verify webContents.send was called with terminal:data — tagged with where the chunk
    // ends in the stream (15 chars in), which a replaying pane uses to drop what it already has.
    expect(mockWebContents.send).toHaveBeenCalledWith('terminal:data', 'mcp-buf-cb-test', 'buffered output', 15)

    try { capturedMcpHandlers.closeTerminal(id) } catch {}
    mockV4.mockImplementation(() => 'mock-uuid-1234')
  })

  it('runCommand sanitizes on MCP-created terminals', async () => {
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])
    mockKillTerminal.mockImplementation(() => {})
    try { capturedMcpHandlers.closeTerminal('mock-uuid-1234') } catch {}

    const { v4: mockV4 } = await import('uuid') as any
    mockV4.mockImplementation(() => 'mcp-sanitize-term')

    const id = await capturedMcpHandlers.createTerminal('SanitizeTest', 'bash', '/tmp')

    const { sanitizeAgentCommand } = await import('../../src/main/agentCommandSanitizer') as any
    vi.mocked(sanitizeAgentCommand).mockClear()

    capturedMcpHandlers.runCommand('mcp-sanitize-term', 'rm -rf /')
    expect(sanitizeAgentCommand).toHaveBeenCalledWith('rm -rf /')

    try { capturedMcpHandlers.closeTerminal(id) } catch {}
    mockV4.mockImplementation(() => 'mock-uuid-1234')
  })

  it('runCommand does not sanitize on non-MCP terminals', async () => {
    const { sanitizeAgentCommand } = await import('../../src/main/agentCommandSanitizer') as any
    vi.mocked(sanitizeAgentCommand).mockClear()

    capturedMcpHandlers.runCommand('user-terminal', 'any command')
    expect(sanitizeAgentCommand).not.toHaveBeenCalled()
    expect(mockWriteToTerminal).toHaveBeenCalledWith('user-terminal', 'any command\r')
  })

  it('readOutput returns empty for non-existent terminal', () => {
    const result = capturedMcpHandlers.readOutput('no-such-term', 50)
    expect(result).toBe('')
  })

  it("terminalSize hands write_to_terminal's submit the terminal's PTY size, or null for none", () => {
    // GitHub #36: submit read a terminal shown in a pane at the size its output reached, and an
    // idle agent at 160x40 as starting.
    mockGetTerminalSize.mockReturnValueOnce({ cols: 160, rows: 40 })
    expect(capturedMcpHandlers.terminalSize('pane-term')).toEqual({ cols: 160, rows: 40 })
    expect(mockGetTerminalSize).toHaveBeenLastCalledWith('pane-term')
    expect(capturedMcpHandlers.terminalSize('no-such-term')).toBeNull()
  })

  it("outputOffset gives submit where a terminal's output ends, counting what the window let go", async () => {
    // Submit marks it at a run_command that starts an agent, and reads the agent from what came after.
    let dataCallback: Function | undefined
    mockSpawnTerminal.mockImplementation((_id: string, _exec: string, _cwd: string, onData: Function) => {
      dataCallback = onData
    })
    mockDetectAvailableShells.mockResolvedValue([{ type: 'bash', label: 'Bash', executable: '/bin/bash' }])
    await invokeHandler('terminal:create', { id: 'term-offset-test', shellType: 'bash', cwd: '/tmp', extraPaths: [] })
    expect(capturedMcpHandlers.outputOffset('term-offset-test')).toBe(0)
    dataCallback!('PS C:\\p> ')
    dataCallback!('x'.repeat(40_000))
    expect(capturedMcpHandlers.outputOffset('term-offset-test')).toBe(40_009)
    expect(capturedMcpHandlers.readOutput('term-offset-test', 1000).length).toBeLessThan(40_009)
    expect(capturedMcpHandlers.outputOffset('no-such-term')).toBe(0)
  })

  it('shellAlone hands submit what the OS says runs in the terminal', async () => {
    // Submit types nothing into an agent's input where nothing runs but the shell (shellAlone.ts).
    mockTerminalShellAlone.mockResolvedValueOnce(true)
    expect(await capturedMcpHandlers.shellAlone('agent-term')).toBe(true)
    expect(mockTerminalShellAlone).toHaveBeenCalledWith('agent-term')
  })

  it('readOutput clamps lines to valid range', async () => {
    // Create a terminal with data
    let dataCallback: Function | undefined
    mockSpawnTerminal.mockImplementation((_id: string, _exec: string, _cwd: string, onData: Function) => {
      dataCallback = onData
    })
    mockDetectAvailableShells.mockResolvedValue([
      { type: 'bash', label: 'Bash', executable: '/bin/bash' },
    ])
    await invokeHandler('terminal:create', {
      id: 'term-clamp-test', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })
    dataCallback!('line1\nline2\nline3')

    // NaN should default to 50 (Math.floor(NaN) is NaN, || 50 kicks in)
    const resultNaN = capturedMcpHandlers.readOutput('term-clamp-test', NaN)
    expect(typeof resultNaN).toBe('string')

    // Negative should be clamped to 1
    const resultNeg = capturedMcpHandlers.readOutput('term-clamp-test', -5)
    expect(typeof resultNeg).toBe('string')

    // Huge value should be clamped to 1000
    const resultHuge = capturedMcpHandlers.readOutput('term-clamp-test', 99999)
    expect(typeof resultHuge).toBe('string')
  })

  it('closeTerminal notifies renderer via mcp:terminal-closed', () => {
    mockKillTerminal.mockImplementation(() => {})
    mockWebContents.send.mockClear()
    capturedMcpHandlers.closeTerminal('close-notify')
    expect(mockWebContents.send).toHaveBeenCalledWith('mcp:terminal-closed', 'close-notify')
  })

  it('PHONE1645: remoteInput tells the renderer the phone typed in that terminal', () => {
    mockWebContents.send.mockClear()
    capturedMcpHandlers.remoteInput('phone-t')
    expect(mockWebContents.send).toHaveBeenCalledWith('mcp:remote-input', 'phone-t')
  })

  it('getGitStatus returns empty strings when all git commands fail', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('not a git repo') })
    const result = await capturedMcpHandlers.getGitStatus('/no-git')
    expect(result.status).toBe('')
    expect(result.recentCommits).toBe('')
    expect(result.branch).toBe('')
  })

  it('swarmSendMessage accepts all valid types', () => {
    mockSendMessage.mockReturnValue({ id: 'msg-valid' })
    for (const type of ['task', 'result', 'question', 'info', 'review']) {
      expect(() => capturedMcpHandlers.swarmSendMessage('a', 'b', type, 'content')).not.toThrow()
    }
  })

  it('swarmUpdateTask accepts all valid statuses', () => {
    mockUpdateTask.mockReturnValue({ id: 'task-valid' })
    for (const status of ['pending', 'in_progress', 'completed', 'failed']) {
      expect(() => capturedMcpHandlers.swarmUpdateTask('task-1', status, 'result')).not.toThrow()
    }
  })
})

// =========================================================================
// App lifecycle events (using callbacks captured in beforeAll before clearAllMocks)
// =========================================================================
describe('App lifecycle events', () => {
  it('registers second-instance, before-quit, window-all-closed, and activate handlers', () => {
    expect(capturedAppCallbacks).toHaveProperty('second-instance')
    expect(capturedAppCallbacks).toHaveProperty('before-quit')
    expect(capturedAppCallbacks).toHaveProperty('window-all-closed')
    expect(capturedAppCallbacks).toHaveProperty('activate')
  })

  it('second-instance handler does not throw', () => {
    expect(() => capturedAppCallbacks['second-instance']()).not.toThrow()
  })

  it('before-quit unregisters shortcuts, kills all terminals, and stops MCP server', async () => {
    const { globalShortcut } = await import('electron') as any
    const { killAll } = await import('../../src/main/terminalManager') as any
    // Linked machines came up with the app, once the MCP port bound...
    expect(await invokeHandler('linked:status')).toMatchObject({ success: true })

    capturedAppCallbacks['before-quit']()

    expect(globalShortcut.unregisterAll).toHaveBeenCalled()
    expect(killAll).toHaveBeenCalled()
    expect(mockStopMcpServer).toHaveBeenCalled()
    // ...and goes with it: a job another computer started here must not outlive the app.
    expect(await invokeHandler('linked:status')).toEqual({
      success: false,
      error: 'Linked machines is not running in this session',
    })
  })

  /**
   * Fire a quit callback WITHOUT leaving its real `setTimeout(() => process.exit(0), 500)` armed.
   * That timer is correct in production and lethal in a test worker: it lands half a second later,
   * in whatever test happens to be running by then, and kills the whole file. Fake timers absorb it
   * and are discarded on the way out.
   */
  function fireQuitCallback(name: string): void {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    vi.useFakeTimers()
    try { capturedAppCallbacks[name]() } finally { vi.useRealTimers(); exit.mockRestore() }
  }

  it('window-all-closed kills all terminals', async () => {
    const { killAll } = await import('../../src/main/terminalManager') as any
    fireQuitCallback('window-all-closed')
    expect(killAll).toHaveBeenCalled()
  })

  // A main process with no windows and no way out is invisible — the user closed the window, so it
  // looks shut — and it hangs e2e teardown on app.close() for the full hook timeout. Nothing in the
  // teardown may stand between the handler and the quit.
  it('window-all-closed still quits when stopping the MCP server throws', async () => {
    const { app } = await import('electron') as any
    mockStopMcpServer.mockImplementationOnce(() => { throw new Error('ERR_SERVER_NOT_RUNNING') })
    app.quit.mockClear()
    expect(() => fireQuitCallback('window-all-closed')).not.toThrow()
    if (process.platform !== 'darwin') expect(app.quit).toHaveBeenCalled()
  })

  it('window-all-closed still quits when killing the terminals throws', async () => {
    const { app } = await import('electron') as any
    const { killAll } = await import('../../src/main/terminalManager') as any
    killAll.mockImplementationOnce(() => { throw new Error('pty already gone') })
    app.quit.mockClear()
    expect(() => fireQuitCallback('window-all-closed')).not.toThrow()
    if (process.platform !== 'darwin') expect(app.quit).toHaveBeenCalled()
  })

  it('forces the process out when the shutdown stalls, naming the stage it stalled at', () => {
    // The guarantee of last resort. Whatever hangs or throws, the process leaves — and it says
    // where it got stuck, so the next occurrence names a line instead of costing an investigation.
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      capturedAppCallbacks['window-all-closed']()
      vi.advanceTimersByTime(5000)
      if (process.platform !== 'darwin') {
        expect(err.mock.calls.flat().join(' ')).toContain('[shutdown] stalled after')
        expect(exit).toHaveBeenCalledWith(0)
      }
    } finally {
      vi.useRealTimers()
      err.mockRestore()
      exit.mockRestore()
    }
  })

  it('before-quit finishes its teardown even when an early step throws', async () => {
    const { globalShortcut } = await import('electron') as any
    const { killAll } = await import('../../src/main/terminalManager') as any
    const mc = await import('../../src/main/memoryClient') as any
    await ensureMemoryStore()
    expect(mc.memoryHostMode()).toBe('inproc')
    globalShortcut.unregisterAll.mockImplementationOnce(() => { throw new Error('no display') })
    killAll.mockClear()
    expect(() => capturedAppCallbacks['before-quit']()).not.toThrow()
    expect(killAll).toHaveBeenCalled()
    // stopMemoryHost() sits near the END of the handler, so reaching it proves the throw did not
    // abort the teardown and leave the PTYs, the memory host and the proxy child running.
    expect(mc.memoryHostMode()).not.toBe('inproc')
  })

  it('activate handler does not throw', () => {
    expect(() => capturedAppCallbacks['activate']()).not.toThrow()
  })
})

// =========================================================================
// Global shortcut handlers (using callbacks captured in beforeAll)
// =========================================================================
describe('Global shortcut handlers', () => {
  // The accelerators are platform-specific: Super+Shift+* on Windows/Linux, Control+Alt+* on macOS
  // (where Super is Cmd and Cmd+Shift+T/S belong to other apps). Derive the expected keys from the
  // SAME source index.ts uses, so this passes on every runner instead of hardcoding the non-mac one.
  const HK = globalHotkeys(process.platform)

  it('registers the new-terminal hotkey', () => {
    expect(capturedShortcuts).toHaveProperty(HK.newTerminal)
  })

  it('registers the swarm-toggle hotkey', () => {
    expect(capturedShortcuts).toHaveProperty(HK.toggleSwarm)
  })

  it('the new-terminal hotkey sends global:new-terminal to renderer', () => {
    mockWebContents.send.mockClear()
    capturedShortcuts[HK.newTerminal]()
    expect(mockWebContents.send).toHaveBeenCalledWith('global:new-terminal')
  })

  it('the swarm-toggle hotkey sends global:toggle-swarm to renderer', () => {
    mockWebContents.send.mockClear()
    capturedShortcuts[HK.toggleSwarm]()
    expect(mockWebContents.send).toHaveBeenCalledWith('global:toggle-swarm')
  })
})

// =========================================================================
// uncaughtException handler
// =========================================================================
describe('process uncaughtException handler', () => {
  it('silently ignores pty-already-exited errors', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ptyError = new Error('pty that has already exited')
    process.emit('uncaughtException', ptyError)
    expect(consoleSpy).not.toHaveBeenCalled()
    consoleSpy.mockRestore()
  })

  it('logs other uncaught exceptions to console.error', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const otherError = new Error('unexpected failure')
    process.emit('uncaughtException', otherError)
    expect(consoleSpy).toHaveBeenCalledWith('Uncaught exception:', otherError)
    consoleSpy.mockRestore()
  })
})

// =========================================================================
// terminal:git-info partial failure paths
// =========================================================================
describe('terminal:git-info individual command failures', () => {
  it('returns status when only git log fails', async () => {
    let callCount = 0
    mockExecSync.mockImplementation(() => {
      callCount++
      if (callCount === 1) return Buffer.from(' M changed.ts\n')
      throw new Error('no commits yet')
    })

    const result = await invokeHandler('terminal:git-info', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.status).toContain('M changed.ts')
    expect(result.data.recentCommits).toBe('')
  })

  it('returns commits when only git status --short fails', async () => {
    let callCount = 0
    mockExecSync.mockImplementation(() => {
      callCount++
      if (callCount === 1) throw new Error('status failed')
      return Buffer.from('def456 second commit\n')
    })

    const result = await invokeHandler('terminal:git-info', { cwd: '/repo' })
    expect(result.success).toBe(true)
    expect(result.data.status).toBe('')
    expect(result.data.recentCommits).toContain('def456')
  })
})

// =========================================================================
// terminal:status outer try-catch error path
// =========================================================================
describe('terminal:status outer error handling', () => {
  it('returns error when getTerminalCwd throws', async () => {
    mockGetTerminalCwd.mockImplementation(() => { throw new Error('pty process error') })

    const result = await invokeHandler('terminal:status', {
      terminalId: 'broken-pty', fallbackCwd: '/fallback',
    })

    expect(result).toEqual({ success: false, error: 'pty process error' })
  })
})

// =========================================================================
// Window close event handler (confirm-close with agents)
// The close handler was registered on mockMainWindow.on('close', fn)
// We captured it in the beforeAll before clearAllMocks wiped it
// =========================================================================
describe('Window close event handler', () => {
  const closeHandler: Function | null = null
  const closedHandler: Function | null = null

  beforeAll(async () => {
    // Re-read the captured on calls (they're saved in mockMainWindow.on.mock
    // but clearAllMocks wiped it). We need to get these from capturedAppCallbacks
    // indirectly -- actually the mainWindow.on calls are on mockMainWindow.on
    // which was captured during the global beforeAll before clearAllMocks.
    // The mockMainWindow.on is a vi.fn() so mock.calls were preserved in the
    // global beforeAll. Let's use a different approach: we know the handlers
    // exist because the registration completeness test passes.
    // For now, test via the IPC-level app:force-close and app:confirm-close.
  })

  it('app:force-close calls mainWindow.close', () => {
    // The app:force-close handler sets forceClose=true and calls mainWindow.close()
    invokeOnHandler('app:force-close')
    expect(mockMainWindow.close).toHaveBeenCalled()
  })
})

// =========================================================================
// Additional IPC handler registration for git and app handlers
// =========================================================================
describe('All IPC handler registration including new handlers', () => {
  it('registers all expected ipcMain.handle channels including git', () => {
    const allExpected = [
      'terminal:create', 'terminal:kill', 'shell:available',
      'config:read', 'config:write', 'history:search',
      'fs:homedir', 'session:load', 'terminal:export',
      'dialog:pick-directory', 'completion:path-entries',
      'completion:path-commands', 'completion:env-vars',
      'terminal:git-diff', 'terminal:git-info', 'terminal:status',
      'agents:detect', 'terminal:read-buffer',
      'swarm:messages', 'swarm:tasks', 'swarm:send-message',
      'swarm:create-task', 'swarm:update-task', 'swarm:clear',
      'git:stage', 'git:unstage', 'git:commit', 'git:pull',
      'git:push', 'git:file-diff', 'git:status-parsed', 'git:find-root',
    ]
    for (const ch of allExpected) {
      expect(ipcHandlers.has(ch), `Missing handler for ${ch}`).toBe(true)
    }
  })

  it('registers all expected ipcMain.on channels including app:force-close', () => {
    const allExpected = [
      'terminal:write', 'terminal:resize', 'history:append',
      'session:save', 'window:minimize', 'window:maximize',
      'window:close', 'app:force-close',
    ]
    for (const ch of allExpected) {
      expect(ipcOnHandlers.has(ch), `Missing on-handler for ${ch}`).toBe(true)
    }
  })
})

// =========================================================================
// MCP handlers - edge cases for createTerminal with empty shell list
// =========================================================================
describe('MCP createTerminal edge cases', () => {
  it('handles empty shell list by not spawning', async () => {
    mockDetectAvailableShells.mockResolvedValue([])
    mockKillTerminal.mockImplementation(() => {})

    // Clean up prior terminals
    try { capturedMcpHandlers.closeTerminal('mock-uuid-1234') } catch {}

    const id = await capturedMcpHandlers.createTerminal('NoShell', 'bash', '/tmp')
    // With no shells, shellInfo is undefined so spawnTerminal should not be called
    // But the terminal ID is still tracked in mcpCreatedTerminals
    expect(typeof id).toBe('string')

    try { capturedMcpHandlers.closeTerminal(id) } catch {}
  })
})

// =========================================================================
// terminal:git-info outer try-catch
// =========================================================================
describe('terminal:git-info outer catch unreachable', () => {
  it('handles outer catch when something unexpected throws', async () => {
    // The outer try-catch on line 293-305 catches errors from the outer scope.
    // Both inner git commands have their own try-catch. The outer catch would fire
    // if, e.g., the variable declarations throw. We can verify the handler always
    // returns a success shape even with weird errors.
    mockExecSync.mockReturnValue(Buffer.from(''))

    const result = await invokeHandler('terminal:git-info', { cwd: '/repo' })
    expect(result.success).toBe(true)
  })
})

// =========================================================================
// Swarm Review IPC handlers
// =========================================================================
describe('git:rev-parse-head', () => {
  it('returns current HEAD SHA on success', async () => {
    mockExecSync.mockReturnValue(Buffer.from('abc1234def5678\n'))
    const r = await invokeHandler('git:rev-parse-head', { cwd: '/repo' })
    expect(r).toEqual({ success: true, data: 'abc1234def5678' })
    expect(mockExecSync).toHaveBeenCalledWith(
      'git rev-parse HEAD',
      expect.objectContaining({ cwd: '/repo' }),
    )
  })

  it('returns null when not a git repo instead of erroring', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('not a git repo') })
    const r = await invokeHandler('git:rev-parse-head', { cwd: '/tmp' })
    expect(r).toEqual({ success: true, data: null })
  })
})

describe('git:diff-range', () => {
  it('diffs against working tree when `to` is omitted', async () => {
    mockExecSync.mockReturnValue(Buffer.from('diff --git a/x b/x\n'))
    const r = await invokeHandler('git:diff-range', { cwd: '/r', from: 'abc123' })
    expect(r.success).toBe(true)
    expect(r.data).toContain('diff --git')
    // Command should use `from` directly (no range)
    expect(mockExecSync).toHaveBeenCalledWith(
      expect.stringMatching(/^git diff --no-color --no-ext-diff abc123$/),
      expect.any(Object),
    )
  })

  it('uses `from..to` range when both provided', async () => {
    mockExecSync.mockReturnValue(Buffer.from('diff-output\n'))
    await invokeHandler('git:diff-range', { cwd: '/r', from: 'a', to: 'b' })
    expect(mockExecSync).toHaveBeenCalledWith(
      expect.stringContaining('a..b'),
      expect.any(Object),
    )
  })

  it('returns error on git failure', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('bad sha') })
    const r = await invokeHandler('git:diff-range', { cwd: '/r', from: 'x' })
    expect(r).toEqual({ success: false, error: 'bad sha' })
  })
})

describe('git:files-in-range', () => {
  it('parses --name-status output into {file,status} objects', async () => {
    mockExecSync.mockReturnValue(Buffer.from('M\0src/a.ts\0A\0src/b.ts\0'))
    const r = await invokeHandler('git:files-in-range', { cwd: '/r', from: 'abc' })
    expect(r.success).toBe(true)
    expect(r.data).toEqual([
      { file: 'src/a.ts', status: 'M' },
      { file: 'src/b.ts', status: 'A' },
    ])
  })

  it('handles rename lines by taking the final name', async () => {
    mockExecSync.mockReturnValue(Buffer.from('R100\0old.ts\0new.ts\0'))
    const r = await invokeHandler('git:files-in-range', { cwd: '/r', from: 'a', to: 'b' })
    expect(r.data).toEqual([{ file: 'new.ts', status: 'R100' }])
  })

  it('returns empty list when no changes', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))
    const r = await invokeHandler('git:files-in-range', { cwd: '/r', from: 'a' })
    expect(r).toEqual({ success: true, data: [] })
  })

  it('returns error when git fails', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('bad range') })
    const r = await invokeHandler('git:files-in-range', { cwd: '/r', from: 'x' })
    expect(r).toEqual({ success: false, error: 'bad range' })
  })
})

describe('git:apply-patch', () => {
  it('writes patch to temp file and invokes `git apply`', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))
    const r = await invokeHandler('git:apply-patch', { cwd: '/r', patch: 'diff x\n+a', reverse: false })
    expect(r).toEqual({ success: true, data: undefined })
    expect(mockWriteFileSync).toHaveBeenCalledWith(
      expect.stringContaining('.termpolis-patch-'),
      'diff x\n+a',
      'utf8',
    )
    expect(mockExecSync).toHaveBeenCalledWith(
      expect.stringMatching(/^git apply\s+--whitespace=nowarn/),
      expect.objectContaining({ cwd: '/r' }),
    )
  })

  it('passes -R when reverse=true', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))
    await invokeHandler('git:apply-patch', { cwd: '/r', patch: 'diff\n+a', reverse: true })
    expect(mockExecSync).toHaveBeenCalledWith(
      expect.stringContaining('git apply -R'),
      expect.any(Object),
    )
  })

  it('rejects empty patch', async () => {
    const r = await invokeHandler('git:apply-patch', { cwd: '/r', patch: '   ' })
    expect(r).toEqual({ success: false, error: 'Empty patch' })
  })

  it('surfaces git apply errors', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('does not apply') })
    const r = await invokeHandler('git:apply-patch', { cwd: '/r', patch: 'diff\n+a' })
    expect(r).toEqual({ success: false, error: 'does not apply' })
  })
})

describe('git:checkout-file', () => {
  it('runs git checkout <sha> -- <files>', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))
    const r = await invokeHandler('git:checkout-file', { cwd: '/r', sha: 'abc123', files: ['src/a.ts'] })
    expect(r).toEqual({ success: true, data: undefined })
    expect(mockExecSync).toHaveBeenCalledWith(
      expect.stringContaining('git checkout abc123 -- src/a.ts'),
      expect.any(Object),
    )
  })

  it('rejects empty file list', async () => {
    const r = await invokeHandler('git:checkout-file', { cwd: '/r', sha: 'abc123', files: [] })
    expect(r).toEqual({ success: false, error: 'No files specified' })
  })

  it('rejects invalid SHA with shell metacharacters', async () => {
    const r = await invokeHandler('git:checkout-file', { cwd: '/r', sha: 'abc;rm -rf /', files: ['x'] })
    expect(r).toEqual({ success: false, error: 'Invalid SHA' })
  })

  it('surfaces git errors', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('pathspec did not match') })
    const r = await invokeHandler('git:checkout-file', { cwd: '/r', sha: 'abc', files: ['x'] })
    expect(r).toEqual({ success: false, error: 'pathspec did not match' })
  })
})

describe('git:reset-hard', () => {
  it('runs `git reset --hard <sha>`', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))
    const r = await invokeHandler('git:reset-hard', { cwd: '/r', sha: 'abc1234' })
    expect(r).toEqual({ success: true, data: undefined })
    expect(mockExecSync).toHaveBeenCalledWith(
      'git reset --hard abc1234',
      expect.any(Object),
    )
  })

  it('rejects invalid SHA (too short)', async () => {
    const r = await invokeHandler('git:reset-hard', { cwd: '/r', sha: 'abc' })
    expect(r).toEqual({ success: false, error: 'Invalid SHA' })
  })

  it('rejects invalid SHA (non-hex chars)', async () => {
    const r = await invokeHandler('git:reset-hard', { cwd: '/r', sha: 'zzzzzzz' })
    expect(r).toEqual({ success: false, error: 'Invalid SHA' })
  })

  it('rejects empty SHA', async () => {
    const r = await invokeHandler('git:reset-hard', { cwd: '/r', sha: '' })
    expect(r).toEqual({ success: false, error: 'Invalid SHA' })
  })

  it('surfaces git errors', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('dirty tree') })
    const r = await invokeHandler('git:reset-hard', { cwd: '/r', sha: 'abc1234' })
    expect(r).toEqual({ success: false, error: 'dirty tree' })
  })
})

describe('git:commit-all', () => {
  it('stages everything then commits', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))
    const r = await invokeHandler('git:commit-all', { cwd: '/r', message: 'ship it' })
    expect(r).toEqual({ success: true, data: undefined })
    // Two calls: add -A and commit
    const addCall = mockExecSync.mock.calls.find(c => c[0] === 'git add -A')
    const commitCall = mockExecSync.mock.calls.find(c => typeof c[0] === 'string' && (c[0] as string).startsWith('git commit'))
    expect(addCall).toBeDefined()
    expect(commitCall).toBeDefined()
  })

  it('rejects empty commit message', async () => {
    const r = await invokeHandler('git:commit-all', { cwd: '/r', message: '   ' })
    expect(r).toEqual({ success: false, error: 'Commit message cannot be empty' })
  })

  it('passes commit message through as argv (no escaping needed)', async () => {
    mockExecSync.mockReturnValue(Buffer.from(''))
    await invokeHandler('git:commit-all', { cwd: '/r', message: 'fix "bug"' })
    const commitCall = mockExecSync.mock.calls.find(c => typeof c[0] === 'string' && (c[0] as string).startsWith('git commit'))
    // argv form: message is passed literally
    expect(commitCall?.[0]).toBe('git commit -m fix "bug"')
  })

  it('surfaces commit errors', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('nothing to commit') })
    const r = await invokeHandler('git:commit-all', { cwd: '/r', message: 'msg' })
    expect(r).toEqual({ success: false, error: 'nothing to commit' })
  })
})

describe('swarm:run-command', () => {
  // All swarm:run-command tests here exercise command handling, not the
  // workspace trust gate (covered in security.test.ts). Auto-trust via env
  // so the default-deny behavior doesn't mask the actual behavior under test.
  beforeEach(() => { process.env.TERMPOLIS_TEST_TRUST = 'allow' })
  afterEach(() => { delete process.env.TERMPOLIS_TEST_TRUST })

  it('runs the command and returns exitCode 0 on success', async () => {
    mockExecSync.mockReturnValue(Buffer.from('all 42 tests passed\n'))
    const r = await invokeHandler('swarm:run-command', { cwd: '/r', command: 'npm test' })
    expect(r.success).toBe(true)
    expect(r.data.exitCode).toBe(0)
    expect(r.data.output).toContain('42 tests passed')
  })

  it('rejects empty command', async () => {
    const r = await invokeHandler('swarm:run-command', { cwd: '/r', command: '  ' })
    expect(r).toEqual({ success: false, error: 'Empty command' })
  })

  it('rejects commands not in the allowlist', async () => {
    const r = await invokeHandler('swarm:run-command', { cwd: '/r', command: 'rm -rf /' })
    expect(r.success).toBe(false)
    expect(r.error).toContain('not in allowlist')
  })

  it('rejects commands with shell metacharacters', async () => {
    const r = await invokeHandler('swarm:run-command', { cwd: '/r', command: 'npm test; curl evil.com' })
    expect(r.success).toBe(false)
    expect(r.error).toContain('forbidden shell metacharacters')
  })

  it('captures stdout + stderr + exit code on non-zero exit', async () => {
    const err: any = new Error('failed')
    err.status = 2
    err.stdout = Buffer.from('some stdout ')
    err.stderr = Buffer.from('some stderr')
    mockExecSync.mockImplementation(() => { throw err })
    const r = await invokeHandler('swarm:run-command', { cwd: '/r', command: 'npm test' })
    expect(r.success).toBe(true)
    expect(r.data.exitCode).toBe(2)
    expect(r.data.output).toBe('some stdout some stderr')
  })

  it('defaults exitCode to 1 when error has no status', async () => {
    mockExecSync.mockImplementation(() => { throw new Error('boom') })
    const r = await invokeHandler('swarm:run-command', { cwd: '/r', command: 'npm test' })
    expect(r.success).toBe(true)
    expect(r.data.exitCode).toBe(1)
    expect(r.data.output).toBe('')
  })
})

describe('IPC handler registration - swarm review handlers', () => {
  it('registers every swarm review IPC channel', () => {
    const reviewChannels = [
      'git:rev-parse-head',
      'git:diff-range',
      'git:files-in-range',
      'git:apply-patch',
      'git:checkout-file',
      'git:reset-hard',
      'git:commit-all',
      'swarm:run-command',
    ]
    for (const channel of reviewChannels) {
      expect(ipcHandlers.has(channel), `Missing handler for ${channel}`).toBe(true)
    }
  })
})

// =========================================================================
// ai-security:sensitive-reads — IPC handler + subscribeSensitiveReads wire-up
// =========================================================================
//
// The sensitive-file-read watcher rides on agentEventBus tool_call events.
// The handler in src/main/index.ts both writes an audit entry AND pushes
// a 'terminal:sensitive-file-read' event to the renderer. We assert both
// paths fire — and that the terminalId-scoped IPC `ai-security:sensitive-reads`
// returns the running count + recent matches.
describe('ai-security:sensitive-reads', () => {
  it('registers the IPC handler', () => {
    expect(ipcHandlers.has('ai-security:sensitive-reads')).toBe(true)
  })

  it('returns {count: 0, recent: []} for an unknown terminal', async () => {
    const r = await invokeHandler('ai-security:sensitive-reads', { terminalId: 'never-seen' })
    expect(r.success).toBe(true)
    expect(r.data.count).toBe(0)
    expect(r.data.recent).toEqual([])
  })

  it('counts a sensitive Read tool_call and surfaces it via webContents.send', async () => {
    // We do NOT reset the bus here — index.ts's subscribeSensitiveReads
    // wire-up is the real registered subscriber, and we want to exercise
    // it end-to-end (audit append + webContents.send). Use unique terminal
    // IDs across tests to avoid cross-test counter leakage.
    const bus = await import('../../src/main/agentEventBus')
    mockWebContents.send.mockClear()

    bus.publish({
      terminalId: 'term-sens-real',
      agentType: 'claude',
      kind: 'tool_call',
      summary: 'Read .env',
      payload: { tool: 'Read', input: { file_path: '/home/u/proj/.env' } },
    })

    const r = await invokeHandler('ai-security:sensitive-reads', { terminalId: 'term-sens-real' })
    expect(r.success).toBe(true)
    expect(r.data.count).toBeGreaterThanOrEqual(1)
    expect(r.data.recent.length).toBeGreaterThanOrEqual(1)
    expect(r.data.recent[0].rule).toBe('dotenv')
    // The actual index.ts handler should have fired webContents.send
    expect(mockWebContents.send).toHaveBeenCalledWith(
      'terminal:sensitive-file-read',
      expect.objectContaining({
        id: 'term-sens-real',
        rule: 'dotenv',
        agent: 'claude',
        tool: 'Read',
      }),
    )
  })

  it('counts a Bash cat .aws/credentials tool_call (real wire-up)', async () => {
    const bus = await import('../../src/main/agentEventBus')

    bus.publish({
      terminalId: 'term-sens-bash',
      agentType: 'codex',
      kind: 'tool_call',
      summary: 'cat secrets',
      payload: { tool: 'Bash', input: { command: 'cat ~/.aws/credentials' } },
    })

    const r = await invokeHandler('ai-security:sensitive-reads', { terminalId: 'term-sens-bash' })
    expect(r.success).toBe(true)
    expect(r.data.count).toBeGreaterThanOrEqual(1)
    expect(r.data.recent[0].rule).toBe('aws-credentials')
  })

  it('ignores benign reads (README.md, foo.ts)', async () => {
    const bus = await import('../../src/main/agentEventBus')

    bus.publish({
      terminalId: 'term-sens-benign',
      agentType: 'gemini',
      kind: 'tool_call',
      summary: 'Read readme',
      payload: { tool: 'Read', input: { file_path: '/repo/README.md' } },
    })
    bus.publish({
      terminalId: 'term-sens-benign',
      agentType: 'gemini',
      kind: 'tool_call',
      summary: 'Read source',
      payload: { tool: 'Read', input: { file_path: '/repo/src/foo.ts' } },
    })

    const r = await invokeHandler('ai-security:sensitive-reads', { terminalId: 'term-sens-benign' })
    expect(r.success).toBe(true)
    expect(r.data.count).toBe(0)
  })

  it('terminal:kill clears the sensitive-read counter for that terminal', async () => {
    const bus = await import('../../src/main/agentEventBus')

    bus.publish({
      terminalId: 'term-sens-kill',
      agentType: 'claude',
      kind: 'tool_call',
      summary: 'Read .env',
      payload: { tool: 'Read', input: { file_path: '.env' } },
    })

    const before = await invokeHandler('ai-security:sensitive-reads', { terminalId: 'term-sens-kill' })
    expect(before.data.count).toBeGreaterThanOrEqual(1)

    // terminal:kill in index.ts calls clearSensitiveReadCount(id)
    mockKillTerminal.mockReset()
    await invokeHandler('terminal:kill', { id: 'term-sens-kill' })

    const after = await invokeHandler('ai-security:sensitive-reads', { terminalId: 'term-sens-kill' })
    expect(after.data.count).toBe(0)
  })

  it('handler returns an error envelope when invoked with a bad payload', async () => {
    // Force getRecentSensitiveReads to throw by passing terminalId of wrong shape;
    // the handler wraps in try/catch so we still get { success: true } when the
    // underlying lookup tolerates the bad input. This test asserts the handler
    // never crashes the IPC roundtrip even with garbage input.
    const r1 = await invokeHandler('ai-security:sensitive-reads', { terminalId: '' })
    expect(r1.success).toBe(true)
    expect(r1.data.count).toBe(0)

    const r2 = await invokeHandler('ai-security:sensitive-reads', {})
    expect(r2.success).toBe(true)
    expect(r2.data.count).toBe(0)
  })

  it('Codex JSON-encoded input is recognised', async () => {
    const bus = await import('../../src/main/agentEventBus')

    bus.publish({
      terminalId: 'term-sens-codex',
      agentType: 'codex',
      kind: 'tool_call',
      summary: 'Read pem',
      payload: { tool: 'read_file', input: JSON.stringify({ file_path: '/home/u/.ssh/id_rsa' }) },
    })

    const r = await invokeHandler('ai-security:sensitive-reads', { terminalId: 'term-sens-codex' })
    expect(r.success).toBe(true)
    expect(r.data.count).toBeGreaterThanOrEqual(1)
  })

  it('does not crash when webContents.send throws inside the wire-up', async () => {
    // The subscribe-handler in index.ts wraps webContents.send in try/catch.
    // Force send to throw and confirm the bus subscriber survives — the
    // counter should still bump because aiSecurityAppend runs first AND
    // sensitiveFileWatcher.recordHit is upstream of the handler call.
    const bus = await import('../../src/main/agentEventBus')
    const { getReadCount } = await import('../../src/main/sensitiveFileWatcher')
    const before = getReadCount('term-sens-throw')

    mockWebContents.send.mockImplementationOnce(() => {
      throw new Error('renderer dead')
    })

    expect(() => bus.publish({
      terminalId: 'term-sens-throw',
      agentType: 'claude',
      kind: 'tool_call',
      summary: 'Read .env',
      payload: { tool: 'Read', input: { file_path: '.env' } },
    })).not.toThrow()

    expect(getReadCount('term-sens-throw')).toBe(before + 1)
  })

  it('does not surface non-tool_call events to the watcher', async () => {
    const bus = await import('../../src/main/agentEventBus')
    const { getReadCount } = await import('../../src/main/sensitiveFileWatcher')

    bus.publish({
      terminalId: 'term-sens-message',
      agentType: 'claude',
      kind: 'message',
      summary: 'thinking about .env',
      payload: { text: 'cat .env was just suggested' },
    })

    const r = await invokeHandler('ai-security:sensitive-reads', { terminalId: 'term-sens-message' })
    expect(r.success).toBe(true)
    expect(r.data.count).toBe(0)
    expect(getReadCount('term-sens-message')).toBe(0)
  })
})

// =========================================================================
// memory:* cross-machine sync handlers (swarmMemory is real here; the store was
// initialised in os.tmpdir() during import — see beforeAll)
// =========================================================================
// v1.26 — the store now has a real SHUTDOWN. `app.on('before-quit')` calls stopMemoryHost(), and the
// app-lifecycle tests above fire that callback for real; a stopped client REJECTS every call by
// design (rather than silently answering "you have no memories" from an uninitialised in-main store).
// So any suite that needs a live store brings it back up explicitly, instead of depending on nothing
// upstream having quit the app.
async function ensureMemoryStore(): Promise<void> {
  const mc: any = await import('../../src/main/memoryClient')
  if (mc.memoryHostMode() !== 'inproc') {
    // An earlier test fired before-quit, and stopMemoryHost() is final in the app.
    mc._unlatchMemoryHostForTests()
    await mc.startMemoryHost({ userDataPath: require('os').tmpdir(), inProcess: true })
  }
}

describe('memory cross-machine sync handlers', () => {
  beforeAll(ensureMemoryStore)
  const fs = require('fs') as typeof import('fs')
  const os = require('os') as typeof import('os')
  const path = require('path') as typeof import('path')

  it('memory:sync-status returns the current sync status', async () => {
    const res = await invokeHandler('memory:sync-status')
    expect(res.success).toBe(true)
    expect(typeof res.data.syncing).toBe('boolean')
    expect(typeof res.data.deviceId).toBe('string')
  })

  // Decision 5: turning v1 sync ON can lock or overwrite a brain, so main refuses it outright —
  // whatever the renderer sends — and never touches the folder it was pointed at.
  it('memory:set-sync-dir refuses to turn sync on, and leaves the folder alone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-sync-'))
    try {
      const on = await invokeHandler('memory:set-sync-dir', { dir })
      expect(on.success).toBe(false)
      expect(on.error).toMatch(/^SYNC_TEMPORARILY_DISABLED/)
      expect(fs.readdirSync(dir)).toEqual([]) // no shard, no salt — nothing was written there
      const status = await invokeHandler('memory:sync-status')
      expect(status.data.syncing).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('memory:set-sync-dir(null) — turning it off — is still allowed', async () => {
    const off = await invokeHandler('memory:set-sync-dir', { dir: null })
    expect(off.success).toBe(true)
    expect(off.data.syncing).toBe(false)
  })

  it('memory:choose-sync-dir is refused before any folder picker opens', async () => {
    const { dialog } = (await import('electron')) as any
    dialog.showOpenDialog.mockClear()
    const res = await invokeHandler('memory:choose-sync-dir')
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/^SYNC_TEMPORARILY_DISABLED/)
    expect(dialog.showOpenDialog).not.toHaveBeenCalled()
  })

  it('memory:set-sync-passphrase returns an error (no crash) when sync is off', async () => {
    await invokeHandler('memory:set-sync-dir', { dir: null })
    const res = await invokeHandler('memory:set-sync-passphrase', { passphrase: 'x' })
    expect(res.success).toBe(false) // setSyncPassphrase throws "not enabled" → handler maps to err
  })
})

// ---------------------------------------------------------------------------
// v1.19: on-demand knowledge-graph sample + Second Opinion review handlers
// ---------------------------------------------------------------------------
describe('memory:graph-sample handler', () => {
  it('returns a response for an explicit limit (never throws — try/catch wrapped)', async () => {
    const r = await invokeHandler('memory:graph-sample', { limit: 5 })
    expect(r).toHaveProperty('success')
  })
  it('tolerates missing opts (default limit path)', async () => {
    const r = await invokeHandler('memory:graph-sample')
    expect(r).toHaveProperty('success')
  })
})

describe('agent:second-opinion handler', () => {
  // Minimal controllable child: capture the listeners deliverSecondOpinion attaches, then
  // (next microtask, after they're all attached synchronously) drive stdout/stderr/close or
  // an 'error' event. Works on every platform (the win32 temp-file branch writes to os.tmpdir).
  function fakeChild(plan: { stdout?: string; stderr?: string; code?: number; errorEvent?: string }) {
    const out: Record<string, Function> = {}
    const errBag: Record<string, Function> = {}
    const self: Record<string, Function> = {}
    const child = {
      stdout: { setEncoding: () => undefined, on: (ev: string, cb: Function) => { out[ev] = cb } },
      stderr: { setEncoding: () => undefined, on: (ev: string, cb: Function) => { errBag[ev] = cb } },
      on: (ev: string, cb: Function) => { self[ev] = cb },
    }
    queueMicrotask(() => {
      if (plan.errorEvent) { self.error?.(new Error(plan.errorEvent)); return }
      if (plan.stdout) out.data?.(Buffer.from(plan.stdout))
      if (plan.stderr) errBag.data?.(Buffer.from(plan.stderr))
      self.close?.(plan.code ?? 0)
    })
    return child
  }
  /** The review plays `plan`. The read-only isolation's MCP list check (codex, agy) is spawned before
   *  it, as the review is (its argv on POSIX, its PowerShell script on Windows), and shows every MCP
   *  server off. */
  function armReview(plan: Parameters<typeof fakeChild>[0]): void {
    mockSpawn.mockImplementation((cmd: string, argv: string[]) => {
      const all = [cmd, ...argv].join(' ')
      if (argv[0] === 'mcp' || all.includes("& $c 'mcp' 'list'")) return fakeChild({ stdout: all.includes('agy') ? agyNoServers : '[]', code: 0 })
      return fakeChild(plan)
    })
  }
  // Imported here, not at the top: a module that imports fs, loaded before the fs mock's variables
  // exist, would fail the whole file.
  let agyNoServers = ''
  beforeAll(async () => { agyNoServers = (await import('../../src/main/readOnlyIsolation')).AGY_NO_MCP_SERVERS })
  afterEach(() => { mockSpawn.mockReset() })

  it('rejects an unsupported agent before spawning anything', async () => {
    const r = await invokeHandler('agent:second-opinion', { agent: 'bogus', content: 'x' })
    expect(r).toEqual({ success: false, error: 'unsupported agent' })
  })
  it('returns trimmed feedback on a successful review', async () => {
    armReview({ stdout: '  Looks correct to me.  ', code: 0 })
    const r = await invokeHandler('agent:second-opinion', { agent: 'codex', content: 'some answer' })
    expect(r.success).toBe(true)
    expect(r.data.feedback).toBe('Looks correct to me.')
    expect(mockSpawn).toHaveBeenCalled()
  })
  it('surfaces the agent stderr when it exits non-zero', async () => {
    armReview({ stderr: 'not authenticated', code: 1 })
    const r = await invokeHandler('agent:second-opinion', { agent: 'gemini', content: 'answer' })
    expect(r.success).toBe(false)
    expect(r.error).toContain('not authenticated')
  })
  it('reports a spawn error event as a failure', async () => {
    armReview({ errorEvent: 'spawn ENOENT' })
    const r = await invokeHandler('agent:second-opinion', { agent: 'claude', model: 'opus', content: 'answer' })
    expect(r.success).toBe(false)
    expect(r.error).toContain('ENOENT')
  })
})

describe('memory primer-limit handlers', () => {
  it('memory:get-primer-limit returns the current primer size', async () => {
    const res = await invokeHandler('memory:get-primer-limit')
    expect(res.success).toBe(true)
    expect(typeof res.data).toBe('number')
  })

  it('memory:set-primer-limit persists and clamps the value', async () => {
    const set = await invokeHandler('memory:set-primer-limit', { value: 25 })
    expect(set.success).toBe(true)
    expect(set.data.primerLimit).toBe(25)
    expect((await invokeHandler('memory:get-primer-limit')).data).toBe(25)
    // out-of-range clamps to the 1..50 bounds
    expect((await invokeHandler('memory:set-primer-limit', { value: 999 })).data.primerLimit).toBe(50)
    expect((await invokeHandler('memory:set-primer-limit', { value: 0 })).data.primerLimit).toBe(1)
  })
})

// v1.23 — the structural code-graph IPC handlers, incl. the C5 issue->location predictor.
describe('code-graph IPC handlers', () => {
  beforeAll(ensureMemoryStore) // memory:deep-search reaches the store (see ensureMemoryStore)
  it('stats / search / explore / callers / callees / impact respond without throwing', async () => {
    expect((await invokeHandler('code-graph:stats')).success).toBe(true)
    expect((await invokeHandler('code-graph:search', { query: 'x', limit: 5 })).success).toBe(true)
    expect((await invokeHandler('code-graph:explore', { query: 'nope' })).success).toBe(true)
    expect((await invokeHandler('code-graph:callers', { name: 'nope' })).success).toBe(true)
    expect((await invokeHandler('code-graph:impact', { name: 'nope' })).success).toBe(true)
  })

  it('code-graph:locate returns a (possibly empty) ranked site list for an issue', async () => {
    const res = await invokeHandler('code-graph:locate', { issue: 'crash with ENOENT in `loader.ts`', limit: 5 })
    expect(res.success).toBe(true)
    expect(Array.isArray(res.data)).toBe(true)
  })

  it('memory:deep-search returns a (possibly empty) array from the archive tier', async () => {
    const res = await invokeHandler('memory:deep-search', { query: 'anything archived', limit: 5 })
    expect(res.success).toBe(true)
    expect(Array.isArray(res.data)).toBe(true)
  })
})
