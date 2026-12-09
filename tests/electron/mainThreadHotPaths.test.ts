// AC1 — the typing hot paths of the REAL main entry (src/main/index.ts) make no spawn and no
// synchronous file call.
//
// Why. node-pty runs inside the Electron main process, so every keystroke and every echo passes
// through the main thread, and anything else that thread does delays typing. On David's laptop one
// synchronous file call stalls it for up to 1.5 s and one spawn for 0.1-0.3 s (Defender inspects
// each; its queue grows with the load). This test loads the real index.ts and its real modules with
// only Electron, node-pty, the memory host and the MCP server faked, drives the IPC handlers a person
// causes, and COUNTS what src/main did on the main thread while each ran: Sync calls through the real
// fs and spawns through the real child_process (tests/helpers/mainThreadCounters.ts, attributed by call
// stack). No clock: every assertion is a count.
//
// The terminal's own shell is created by node-pty in this process (one `pty.spawn`, counted by the
// fake); that is the terminal itself, allowed, and the one thing moving it needs is a PTY host
// process (perf155 P14). Nothing else may be counted.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
// FIRST: it patches fs and child_process, and a module loaded before it keeps the original functions.
import { uninstall, arm, disarm, snapshot, describeCounts, describeSites, setAttribution, countSpawn, type Counts } from '../helpers/mainThreadCounters'
import { quiesceIndexer } from './_indexerQuiesce'

const H = vi.hoisted(() => {
  const os = require('os') as typeof import('os')
  const fs = require('fs') as typeof import('fs')
  const path = require('path') as typeof import('path')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-hot-'))
  const userData = path.join(root, 'userData')
  const home = path.join(root, 'home')
  fs.mkdirSync(userData, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  // The real entry starts a lot of things that look in the user's home (agent configs, transcripts, caches).
  // They must look in a synthetic one: this test never reads or writes the real profile.
  const saved: Record<string, string | undefined> = {}
  // No native launch splash (1.65.1): this window never paints, so its 4 s notice timer would put one up mid-test and
  // count its one-time module look-up against whatever was being measured then.
  for (const [k, v] of Object.entries({ USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), XDG_CONFIG_HOME: path.join(home, '.config'), TERMPOLIS_TEST_AGENT_HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), TERMPOLIS_TEST_NO_SPLASH: '1' })) { saved[k] = process.env[k]; process.env[k] = v }
  return {
    root, home, userData, saved,
    ipcHandlers: new Map<string, (...a: any[]) => any>(),
    ipcOn: new Map<string, Array<(...a: any[]) => any>>(),
    appOn: new Map<string, (...a: any[]) => any>(),
    ptys: [] as any[],
    sent: [] as Array<{ channel: string; args: any[] }>,
    hostRequests: [] as any[],
    memoryList: undefined as undefined | ((...a: unknown[]) => Promise<unknown[]>),
    hostReply: ((_req: any): { ok: boolean; stdout: string; stderr: string; error?: any } => ({ ok: true, stdout: '', stderr: '' })) as (req: any) => { ok: boolean; stdout: string; stderr: string; error?: any },
  }
})

vi.mock('electron', () => {
  const webContents = {
    send: vi.fn((channel: string, ...args: any[]) => { H.sent.push({ channel, args }) }),
    executeJavaScript: vi.fn(), setWindowOpenHandler: vi.fn(), on: vi.fn(),
    // 1.65.0: the helper processes start on the window's first signal. The page is "up" at once here.
    once: vi.fn((ev: string, cb: () => void) => { if (ev === 'dom-ready') cb() }),
    session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
  }
  const win = {
    minimize: vi.fn(), maximize: vi.fn(), unmaximize: vi.fn(), isMaximized: vi.fn(() => false), isMinimized: vi.fn(() => false),
    restore: vi.fn(), focus: vi.fn(), close: vi.fn(), on: vi.fn(), setIcon: vi.fn(), loadURL: vi.fn(), loadFile: vi.fn(), isDestroyed: vi.fn(() => false),
    webContents,
  }
  function MockBrowserWindow() { return win }
  MockBrowserWindow.prototype = {}
  MockBrowserWindow.getAllWindows = () => [win] // what the repository watcher reaches the renderer through
  return {
    app: {
      getPath: vi.fn(() => H.userData), getVersion: vi.fn(() => '9.9.9'), whenReady: () => Promise.resolve(),
      requestSingleInstanceLock: () => true, setName: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
      on: vi.fn((ev: string, h: any) => { H.appOn.set(ev, h) }), commandLine: { appendSwitch: vi.fn() }, isPackaged: false, quit: vi.fn(),
    },
    ipcMain: {
      handle: vi.fn((channel: string, handler: any) => { H.ipcHandlers.set(channel, handler) }),
      on: vi.fn((channel: string, handler: any) => { H.ipcOn.set(channel, [...(H.ipcOn.get(channel) ?? []), handler]) }),
    },
    BrowserWindow: MockBrowserWindow,
    clipboard: { writeText: vi.fn(), readText: vi.fn(() => ''), write: vi.fn() },
    dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn(), showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })) },
    Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn(() => ({})) },
    nativeImage: { createFromPath: vi.fn(() => ({})), createFromBuffer: vi.fn(() => ({ isEmpty: () => true })) },
    globalShortcut: { register: vi.fn(), unregisterAll: vi.fn() },
    shell: { openExternal: vi.fn(async () => undefined), openPath: vi.fn(async () => '') },
    safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s, 'utf8'), decryptString: (b: Buffer) => b.toString('utf8') },
    Notification: class { show() {} on() {} },
    powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() },
  }
})

// The terminal's own shell: a fake pty that counts its creation.
vi.mock('node-pty', async () => {
  const { countSpawn: count } = await import('../helpers/mainThreadCounters')
  const spawn = vi.fn((file: string, args: string[], opts: any) => {
    count('pty.spawn')
    const listeners = { data: [] as Array<(d: string) => void>, exit: [] as Array<(e: { exitCode: number }) => void> }
    const pid = 40_000 + H.ptys.length
    // node-pty's WindowsTerminal: its kill() lists the console's programs by FORKING a helper. spawnTerminal must have
    // replaced that, per terminal, on Windows: a call of this original is a fork on the main thread, and it is counted.
    const agent = { innerPid: pid, _getConsoleProcessList: () => { count('fork(node-pty console list)'); return Promise.resolve([pid]) } }
    const p = {
      pid, cols: opts?.cols ?? 80, rows: opts?.rows ?? 24, file, args, opts,
      ...(process.platform === 'win32' ? { _agent: agent } : {}),
      onData: (cb: (d: string) => void) => { listeners.data.push(cb); return { dispose() {} } },
      onExit: (cb: (e: { exitCode: number }) => void) => { listeners.exit.push(cb); return { dispose() {} } },
      write: vi.fn(), resize: vi.fn(), kill: vi.fn(() => { void (p as { _agent?: typeof agent })._agent?._getConsoleProcessList(); for (const cb of listeners.exit) cb({ exitCode: 0 }) }),
      emit: (d: string) => { for (const cb of listeners.data) cb(d) },
    }
    H.ptys.push(p)
    return p
  })
  return { spawn, default: { spawn } }
})

// The proc host: a fake that records what it is asked and answers from H.hostReply.
// The answer host (TERMQUERY): a fake that says ready and takes what it is sent, so the models' line is live on the
// terminal path being counted (the host itself is another process, and does none of its work on this thread).
vi.mock('../../src/main/answerHostTransport', () => ({
  createAnswerHostTransport: () => ({
    postMessage() {},
    onMessage(cb: (m: any) => void) { queueMicrotask(() => cb({ kind: 'ready' })) },
    onExit() {},
    kill() {},
  }),
}))

vi.mock('../../src/main/procHostTransport', () => ({
  createProcHostTransport: () => {
    let onMsg: ((m: any) => void) | null = null
    return {
      pid: 7777,
      postMessage(req: any) {
        H.hostRequests.push(req)
        const r = H.hostReply(req)
        queueMicrotask(() => onMsg?.({ kind: 'result', id: req.id, ...r }))
      },
      onMessage(cb: (m: any) => void) { onMsg = cb },
      onExit() {},
      kill() {},
    }
  },
}))

// The git watch host (GITUNWATCH): another process in the app, run here in this one over the real fs
// (tests/helpers/fakeWatchHost.ts), so test (d) still sees a real fs.watch event reach git:tree-changed. Its work is
// counted like main's (it is src/main code on this thread here), which only makes (d) stricter than the app.
vi.mock('../../src/main/watchHostTransport', async () => {
  const { createInProcessWatchHostTransport } = await import('../helpers/fakeWatchHost')
  return { createWatchHostTransport: () => createInProcessWatchHostTransport() }
})

vi.mock('../../src/main/sentry', () => ({ initMainSentry: vi.fn() }))
vi.mock('../../src/main/autoUpdater', () => ({ initAutoUpdater: vi.fn() }))
vi.mock('../../src/main/mcpServer', () => ({
  startMcpServer: vi.fn(), stopMcpServer: vi.fn(), getMcpAuthToken: vi.fn(() => 'fake-token'), getMcpPort: vi.fn(() => 9315),
  initAuditLog: vi.fn(), awaitMcpPortBound: vi.fn(() => Promise.resolve(9315)),
}))
vi.mock('../../src/main/memoryClient', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    // The host is never started: its client answers from the in-process store, which this test does not touch.
    startMemoryHost: vi.fn(async () => 'host'),
    stopMemoryHost: vi.fn(),
    announceMemoryHostStart: vi.fn(),
    setMemoryHostSpawner: vi.fn(),
    // The store's listing, as the client answers it, unless a test hands it an answer (the indexer pass below lists
    // an empty store, so its recheck passes run to the end and record themselves).
    memoryList: vi.fn((...a: unknown[]) => (H.memoryList ?? (actual.memoryList as (...x: unknown[]) => unknown))(...a)),
  }
})
vi.mock('../../src/main/headroomProxy/proxySupervisor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createProxyTransport: vi.fn(() => { throw new Error('no proxy process in this test') }),
}))
vi.stubGlobal('fetch', () => Promise.reject(new Error('no network in this test')))
vi.mock('uuid', () => ({ v4: vi.fn(() => 'mock-uuid') }))

function invoke(channel: string, args: unknown = {}): any {
  const h = H.ipcHandlers.get(channel)
  if (!h) throw new Error(`No handler for ${channel}`)
  return h({}, args)
}
function fire(channel: string, ...args: unknown[]): void {
  const list = H.ipcOn.get(channel)
  if (!list?.length) throw new Error(`No ipcMain.on handler for ${channel}`)
  list[list.length - 1]({}, ...args)
}
/** Let everything that was started finish, so a sync call that a timer or a promise defers still lands inside the window. */
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setTimeout(r, 15)) }

/** Count what src/main did, on the main thread, while `body` ran and settled. */
async function measure(body: () => unknown | Promise<unknown>): Promise<Counts> {
  arm()
  try {
    await body()
    await settle()
  } finally {
    // disarm below
  }
  return disarm()
}

/** What a hot path may do: nothing. `allow` lists the single thing it must (a terminal's own pty spawn). */
function expectNothing(c: Counts, allow: Record<string, number> = {}): void {
  const rest: Counts = { sync: { ...c.sync }, spawn: { ...c.spawn } }
  for (const [name, n] of Object.entries(allow)) {
    rest.spawn[name] = (rest.spawn[name] ?? 0) - n
    if (rest.spawn[name] === 0) delete rest.spawn[name]
  }
  expect(describeCounts(rest), `main thread did: ${describeCounts(c)} (${describeSites(c)})`).toBe('')
}

let ID = 'hot-term-1'

beforeAll(async () => {
  vi.resetModules()
  await import('../../src/main/index')
  await settle()
  // Startup's own work is no hot path: the model catalog's first look (1.64.7: each agent found by a stat of every
  // PATH folder, on the thread pool) ends in the catalog's write, which must not land inside the first measurement.
  const fs = await import('fs')
  const path = await import('path')
  const catalog = path.join(H.userData, 'model-catalog.json')
  for (let i = 0; i < 400 && !fs.existsSync(catalog); i++) await new Promise<void>((r) => setTimeout(r, 50))
  await settle()
}, 240_000)
afterAll(async () => {
  uninstall()
  for (const [k, v] of Object.entries(H.saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  const fs = await import('fs')
  fs.rmSync(H.root, { recursive: true, force: true })
})

beforeEach(() => { H.sent.length = 0 })

describe('the counters see what src/main does (control)', () => {
  it('counts a synchronous call made by src/main code and a spawn from it', async () => {
    const { readTextFile } = await import('../../src/main/agentConfigIO')
    arm()
    readTextFile(__filename)
    const c = disarm()
    expect(c.sync.existsSync).toBe(1)
    expect(c.sync.readFileSync).toBe(1)
    // The test's own calls are not the hot path: they are not counted.
    arm()
    ;(await import('fs')).existsSync(__filename)
    expect(describeCounts(disarm())).toBe('')
    // ...unless the control says so.
    // Put back however the control ends: a spawn the OS refuses (EPERM in a sandbox) must fail this test alone, not leave the
    // counters armed and counting the test's own calls in every later case (Codex R1 saw the watcher case "count" its write).
    let own: Counts
    try {
      setAttribution(/mainThreadHotPaths\.test/)
      arm()
      ;(await import('fs')).existsSync(__filename)
      // Nothing reads the child's output, so it gets none: Codex's Linux sandbox refuses the pipes with EPERM (Codex R2).
      ;(await import('child_process')).execFileSync(process.execPath, ['-e', '0'], { stdio: 'ignore' })
      own = disarm()
    } finally {
      disarm()
      setAttribution(null)
    }
    expect(own.sync.existsSync).toBe(1)
    expect(own.spawn.execFileSync).toBe(1)
    arm()
    disarm()
    countSpawn('ignored-while-disarmed')
    expect(describeCounts(snapshot())).toBe('')
  })

  it('has loaded the real entry: its handlers are registered', () => {
    for (const ch of ['terminal:create', 'terminal:kill', 'terminal:shell-alone']) expect(H.ipcHandlers.has(ch), ch).toBe(true)
    expect(H.ipcOn.has('terminal:write')).toBe(true)
    expect(H.ipcOn.has('terminal:resize')).toBe(true)
  })
})

describe('typing hot paths of the real main entry', () => {
  it('(f) creating a terminal: the terminal\'s own pty and nothing else', async () => {
    let res: any
    const c = await measure(async () => {
      res = await invoke('terminal:create', { id: ID, shellType: 'bash', cwd: process.cwd(), extraPaths: [], claudeHeadroom: false })
    })
    expect(res?.success, JSON.stringify(res)).toBe(true)
    expect(H.ptys.length).toBe(1)
    expectNothing(c, { 'pty.spawn': 1 })
  })

  it('(a) typing: 300 keystrokes, a paste and Enter reach the pty and cost no sync call and no spawn', async () => {
    const pty = H.ptys[0]
    pty.write.mockClear()
    const c = await measure(() => {
      for (let i = 0; i < 300; i++) fire('terminal:write', { id: ID, data: String.fromCharCode(97 + (i % 26)) })
      fire('terminal:write', { id: ID, data: '\x1b[200~' + 'some text pasted into the shell '.repeat(4) + '\x1b[201~' })
      fire('terminal:write', { id: ID, data: '\r' })
    })
    expect(pty.write.mock.calls.length).toBe(302)
    expectNothing(c)
  })

  it('(a) typing the name of an agent, then pasting code and a secret into it, records audit lines without a sync call', async () => {
    const pty = H.ptys[0]
    pty.write.mockClear()
    const fakeKey = 'sk-ant-' + 'a'.repeat(40) // synthetic: the repeat trick, not a real key
    const code = 'function add(a, b) {\n  return a + b\n}\n'.repeat(12) + `const token = "${fakeKey}"\n`
    const c = await measure(() => {
      fire('terminal:write', { id: ID, data: 'claude\r' })
      fire('terminal:write', { id: ID, data: code })
      fire('terminal:write', { id: ID, data: '\r' })
    })
    expect(pty.write.mock.calls.length).toBe(3)
    expectNothing(c)
  })

  it('(c) output: 2,000 chunks from the pty, in bursts, cost no sync call and no spawn', async () => {
    const pty = H.ptys[0]
    const c = await measure(async () => {
      for (let i = 0; i < 2000; i++) {
        pty.emit(`line ${i} of some build output \x1b[32mok\x1b[0m\r\n`)
        if (i % 250 === 249) await new Promise<void>((r) => setTimeout(r, 12))
      }
    })
    expect(H.sent.filter((s) => s.channel === 'terminal:data').length).toBeGreaterThan(0)
    expectNothing(c)
  })

  it('a resize costs no sync call and no spawn', async () => {
    const c = await measure(() => { for (let i = 0; i < 50; i++) fire('terminal:resize', { id: ID, cols: 80 + i, rows: 24 }) })
    expect(H.ptys[0].resize.mock.calls.length).toBe(50)
    expectNothing(c)
  })

  it('(f) closing a terminal costs no sync call and no spawn (its audit record included)', async () => {
    const c = await measure(async () => { await invoke('terminal:kill', { id: ID }) })
    expect(H.ptys[0].kill).toHaveBeenCalled()
    expectNothing(c)
  })

  it('creating twenty more terminals, as a swarm does, costs only their own ptys', async () => {
    const before = H.ptys.length
    const c = await measure(async () => {
      for (let i = 0; i < 20; i++) await invoke('terminal:create', { id: `swarm-${i}`, shellType: 'bash', cwd: process.cwd(), extraPaths: [], claudeHeadroom: false })
    })
    expect(H.ptys.length - before).toBe(20)
    expectNothing(c, { 'pty.spawn': 20 })
  })
})

describe('what a person does while typing, and what the app does behind it', () => {
  // Windows asks the terminal's console (one run of a helper script, by the proc host); Unix asks ps and pgrep (also by the
  // proc host). Either way main creates no process; the exact shape of the question is Windows-specific.
  it('(b) a submit: the shellAlone question goes to the proc host, and main creates no process', async () => {
    await invoke('terminal:create', { id: 'alone-1', shellType: process.platform === 'win32' ? 'powershell' : 'bash', cwd: process.cwd(), extraPaths: [], claudeHeadroom: false })
    H.hostRequests.length = 0
    let res: any
    const c = await measure(async () => { res = await invoke('terminal:shell-alone', { id: 'alone-1' }) })
    expect(res.success).toBe(true)
    expect(H.hostRequests.length).toBeGreaterThan(0)
    expect(H.hostRequests.every((r) => r.kind === 'exec')).toBe(true)
    if (process.platform === 'win32') {
      // Termpolis run as Node on the helper script, ONCE; main did not fork anything.
      expect(H.hostRequests).toHaveLength(1)
      expect(H.hostRequests[0].opts.env.ELECTRON_RUN_AS_NODE).toBe('1')
    }
    expectNothing(c)
  })

  it.runIf(process.platform === 'win32')('(b) a submit and a prime that ask together cost one host exec', async () => {
    H.hostRequests.length = 0
    // Past the 1.5 s the first answer is kept for, so these two are a fresh look, asked together.
    await new Promise<void>((r) => setTimeout(r, 1700))
    const c = await measure(async () => { await Promise.all([invoke('terminal:shell-alone', { id: 'alone-1' }), invoke('terminal:shell-alone', { id: 'alone-1' })]) })
    expect(H.hostRequests).toHaveLength(1)
    expectNothing(c)
  })

  it('pressing Enter in a terminal: the command history takes the line without reading its file', async () => {
    const c = await measure(() => { for (let i = 0; i < 40; i++) fire('history:append', { terminalId: 'alone-1', terminalName: 'T', command: `echo ${i}` }) })
    expectNothing(c)
  })

  it('the renderer saving its session after a change: no synchronous write, however many times', async () => {
    const data = { terminals: [], workspaces: [], defaultShell: 'bash', viewMode: 'tabs' }
    const c = await measure(() => { for (let i = 0; i < 40; i++) fire('session:save', data) })
    expectNothing(c)
  })

  it('autocomplete while typing a path: the listing is made on the thread pool', async () => {
    let res: any
    const c = await measure(async () => { res = await invoke('completion:path-entries', { dirPath: H.home }) })
    expect(res.success).toBe(true)
    expectNothing(c)
  })

  it('attaching the transcript watcher of a codex terminal looks on the thread pool', async () => {
    let res: any
    const c = await measure(async () => { res = await invoke('agentWatcher:attach', { terminalId: 'alone-1', cwd: H.home, agentType: 'codex' }) })
    expect(res.success).toBe(true)
    expectNothing(c)
  })

  it('(d) a file-system watcher event: a real fs.watch change in a watched repository reaches git:tree-changed with nothing counted', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const repo = path.join(H.root, 'watched-repo')
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
    const savedReply = H.hostReply
    // The proc host fake names the synthetic folder as the repository root (the real git is not asked in this test).
    H.hostReply = (req: any) => (req.args?.includes?.('--show-toplevel') ? { ok: true, stdout: repo + '\n', stderr: '' } : { ok: true, stdout: '', stderr: '' })
    let watched: any
    try {
      const c1 = await measure(async () => { watched = await invoke('git:watch', { cwd: repo }) })
      expect(watched?.data ?? watched?.success ? true : false, JSON.stringify(watched)).toBe(true)
      expectNothing(c1) // opening the watch: the root comes from the proc host, the folders are opened by the watcher itself
      H.sent.length = 0
      // The change is the test's own (not counted: it is not src/main). What is counted is what main does about it.
      const c2 = await measure(async () => {
        // The watcher opens its folders asynchronously after git:watch returned, so a write made too early is not seen:
        // write again until the event arrives (a bound on the wait, not a claim about its length).
        for (let i = 0; i < 200 && !H.sent.some((m) => m.channel === 'git:tree-changed'); i++) {
          fs.writeFileSync(path.join(repo, 'a.txt'), `change ${i}\n`)
          await new Promise<void>((r) => setTimeout(r, 25))
        }
      })
      // Not vacuous: the real watcher saw the real write and main told the renderer.
      expect(H.sent.filter((m) => m.channel === 'git:tree-changed').length, 'git:tree-changed sent for the change').toBeGreaterThanOrEqual(1)
      expectNothing(c2)
    } finally {
      H.hostReply = savedReply
      await invoke('git:unwatch', { cwd: repo }).catch(() => undefined)
      // The handles close after a 2 s grace, one per turn (gitWatcher.ts): let that finish before afterAll deletes
      // the folder, which Windows refuses while a watch is open in it.
      await new Promise<void>((r) => setTimeout(r, 2600))
    }
  })

  it('the git panel repainting after a git:tree-changed (status, branch info, diffs) asks the proc host and nothing else', async () => {
    // What the renderer asks for each time the repository watcher says the tree changed: three git processes in the
    // panel, one more per open file diff. They must all be the proc host's, not processes created by the main thread.
    H.hostRequests.length = 0
    const c = await measure(async () => {
      await invoke('git:status-parsed', { cwd: process.cwd() })
      await invoke('terminal:git-info', { cwd: process.cwd() })
      await invoke('terminal:git-diff', { cwd: process.cwd() })
      await invoke('git:file-diff', { cwd: process.cwd(), file: 'package.json' })
    })
    expect(H.hostRequests.length).toBeGreaterThanOrEqual(3)
    expectNothing(c)
  })

  it('the git panel reading a diff goes to the proc host, not a process of main', async () => {
    H.hostRequests.length = 0
    const c = await measure(async () => { await invoke('terminal:git-diff', { cwd: process.cwd() }) })
    expect(H.hostRequests.length).toBeGreaterThan(0)
    expectNothing(c)
  })
})

describe('the memory indexer behind the typing', () => {
  // The indexer's first pass starts 10 s after launch, on a timer, on the main thread, so under load it lands inside
  // whichever hot-path window is open then. Each pass asks whether the once-per-install recheck passes have run
  // (mnemeLessonRecheck's markers) and the first records them: that must cost no synchronous file call either.
  it('a full indexer pass asks for and records the recheck markers without a synchronous file call', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const indexer = await import('../../src/main/memoryIndexer')
    const recheck = await import('../../src/main/mnemeLessonRecheck')
    // No timed pass from here on; tick() runs the very pass the real entry configured. One already under way finishes
    // first, and the follow-up it may arm as it ends is cancelled, so nothing but the two ticks runs in the windows.
    await quiesceIndexer(indexer)
    expect(indexer.isIndexing()).toBe(false)
    // As at launch: nothing known about the markers yet, and none on disk, so the pass asks the disk and writes all three.
    recheck._resetRecheckMarkersForTests()
    const markers = ['linked-history-recheck.json', 'mneme-lesson-recheck.json', 'mneme-lesson-recheck-v2.json'].map((n) => path.join(H.userData, n))
    for (const m of markers) fs.rmSync(m, { force: true })
    H.memoryList = async () => [] // an empty store: each recheck pass lists it, finds nothing to demote and records itself
    try {
      let r: any
      const c = await measure(async () => { r = await indexer.tick() })
      expect(r, JSON.stringify(r)).toMatchObject({ written: expect.any(Number) })
      expect(r.error, JSON.stringify(r)).toBeUndefined()
      expect(r.skipped, JSON.stringify(r)).toBeUndefined()
      // Not vacuous: the pass did ask and did record (the markers are on disk now).
      for (const m of markers) expect(fs.existsSync(m), m).toBe(true)
      expectNothing(c)
      // Every later pass of the launch already knows: it asks and records nothing. The pass did run (not busy, not paused).
      const again = await measure(async () => { r = await indexer.tick() })
      expect(r, JSON.stringify(r)).toMatchObject({ written: expect.any(Number) })
      expect(r.error, JSON.stringify(r)).toBeUndefined()
      expect(r.skipped, JSON.stringify(r)).toBeUndefined()
      expectNothing(again)
    } finally {
      H.memoryList = undefined
    }
  }, 120_000)
})
