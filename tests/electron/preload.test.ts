import { describe, it, expect, vi, beforeEach } from 'vitest'

// ---------------------------------------------------------------------------
// Track what gets exposed via contextBridge
// ---------------------------------------------------------------------------
const exposed: Record<string, any> = {}

const mockIpcRenderer = {
  invoke: vi.fn().mockResolvedValue({ success: true }),
  send: vi.fn(),
  sendSync: vi.fn(() => ({ platform: 'win32', windowsPty: { backend: 'conpty', buildNumber: 22631 } })),
  on: vi.fn((_channel: string, handler: Function) => handler),
  removeListener: vi.fn(),
}
const mockGetPathForFile = vi.fn((_file: unknown) => 'C:\\work\\notes.txt')

vi.mock('electron', () => ({
  webUtils: { getPathForFile: (file: unknown) => mockGetPathForFile(file) },
  contextBridge: {
    exposeInMainWorld: vi.fn((key: string, api: any) => {
      exposed[key] = api
    }),
  },
  ipcRenderer: {
    invoke: (...args: any[]) => mockIpcRenderer.invoke(...args),
    send: (...args: any[]) => mockIpcRenderer.send(...args),
    sendSync: (...args: any[]) => mockIpcRenderer.sendSync(...args),
    on: (...args: any[]) => mockIpcRenderer.on(...args),
    removeListener: (...args: any[]) => mockIpcRenderer.removeListener(...args),
  },
}))

// Import preload — side effect registers everything
await import('../../src/preload/index')

beforeEach(() => {
  vi.clearAllMocks()
})

describe('preload: termpolis API', () => {
  it('exposes termpolis on the window', () => {
    expect(exposed.termpolis).toBeDefined()
  })

  it('exposes platformInfo, resolved synchronously at load (xterm windowsPty source)', () => {
    // sendSync returns a payload → platformInfo carries it straight through, so
    // the renderer can hand xterm the Windows ConPTY backend at Terminal construction.
    expect(exposed.termpolis.platformInfo).toEqual({
      platform: 'win32',
      windowsPty: { backend: 'conpty', buildNumber: 22631 },
    })
  })

  it('falls back to what it knows of the platform when the sync channel answers nothing', async () => {
    // A second load of the preload, whose sendSync answers nothing (a stubbed bridge), and then
    // the first one's API back, for the tests after this one.
    const first = { ...exposed }
    try {
      mockIpcRenderer.sendSync.mockReturnValueOnce(undefined as never)
      vi.resetModules()
      await import('../../src/preload/index')
      expect(exposed.termpolis.platformInfo).toEqual({ platform: process.platform, windowsPty: null, homedir: '' })
    } finally {
      Object.assign(exposed, first)
    }
  })

  it('launchIntro is true only when main answers exactly true on launch-intro:should-play', async () => {
    const first = { ...exposed }
    const load = async (answer: unknown) => {
      mockIpcRenderer.sendSync.mockReturnValueOnce(answer as never) // platformInfo reads first
      mockIpcRenderer.sendSync.mockReturnValueOnce(answer as never)
      vi.resetModules()
      await import('../../src/preload/index')
      return exposed.termpolis.launchIntro
    }
    try {
      expect(await load(true)).toBe(true)
      expect(await load(false)).toBe(false)
      expect(await load('true')).toBe(false)
      expect(await load(undefined)).toBe(false)
    } finally {
      Object.assign(exposed, first)
    }
  })

  it('launchIntro is false when the bridge has no sendSync at all', async () => {
    const first = { ...exposed }
    try {
      vi.resetModules()
      vi.doMock('electron', () => ({
        webUtils: { getPathForFile: vi.fn() },
        contextBridge: { exposeInMainWorld: (key: string, api: unknown) => { exposed[key] = api } },
        ipcRenderer: { invoke: vi.fn(), send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
      }))
      await import('../../src/preload/index')
      expect(exposed.termpolis.launchIntro).toBe(false)
    } finally {
      vi.doUnmock('electron')
      Object.assign(exposed, first)
    }
  })

  it('createTerminal invokes terminal:create', async () => {
    await exposed.termpolis.createTerminal('id1', 'bash', '/tmp', [])
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:create', {
      id: 'id1', shellType: 'bash', cwd: '/tmp', extraPaths: [],
    })
  })

  it('killTerminal invokes terminal:kill', async () => {
    await exposed.termpolis.killTerminal('id1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:kill', { id: 'id1' })
  })

  it('getPathForFile asks webUtils where a dropped file lives (File.path is gone since Electron 32)', () => {
    const file = { name: 'notes.txt' }
    expect(exposed.termpolis.getPathForFile(file)).toBe('C:\\work\\notes.txt')
    expect(mockGetPathForFile).toHaveBeenCalledWith(file)
  })

  it('writeToTerminal sends terminal:write', () => {
    exposed.termpolis.writeToTerminal('id1', 'ls\r')
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('terminal:write', { id: 'id1', data: 'ls\r' })
  })

  it('writeToTerminal carries the echo trace stamp only when it is given one', () => {
    exposed.termpolis.writeToTerminal('id1', 'a', 1_700_000_000_123)
    expect(mockIpcRenderer.send).toHaveBeenLastCalledWith('terminal:write', { id: 'id1', data: 'a', t: 1_700_000_000_123 })
    // NEGATIVE CONTROL: no stamp, no `t` key at all: the payload is exactly what it always was
    exposed.termpolis.writeToTerminal('id1', 'b')
    expect(mockIpcRenderer.send).toHaveBeenLastCalledWith('terminal:write', { id: 'id1', data: 'b' })
    expect(Object.keys(mockIpcRenderer.send.mock.calls[mockIpcRenderer.send.mock.calls.length - 1][1])).toEqual(['id', 'data'])
  })

  it('writeToTerminal sends the model picker\'s hold key with its writes, and no key field without one', () => {
    exposed.termpolis.writeToTerminal('id1', '/quit', undefined, 'k-picker')
    expect(mockIpcRenderer.send).toHaveBeenLastCalledWith('terminal:write', { id: 'id1', data: '/quit', key: 'k-picker' })
    exposed.termpolis.writeToTerminal('id1', 'x', undefined, '')
    expect(mockIpcRenderer.send).toHaveBeenLastCalledWith('terminal:write', { id: 'id1', data: 'x' })
    expect(Object.keys(mockIpcRenderer.send.mock.calls[mockIpcRenderer.send.mock.calls.length - 1][1])).toEqual(['id', 'data'])
  })

  it('resizeTerminal sends terminal:resize', () => {
    exposed.termpolis.resizeTerminal('id1', 120, 40)
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('terminal:resize', { id: 'id1', cols: 120, rows: 40 })
  })

  it('the terminal answers: a palette (or null) by id, and the mouse setting as a boolean (TERMQUERY)', () => {
    exposed.termpolis.setTerminalAnswerPalette('id1', null)
    expect(mockIpcRenderer.send).toHaveBeenLastCalledWith('terminal:answer-palette', { id: 'id1', palette: null })
    exposed.termpolis.setTerminalAnswerAppMouse(true)
    expect(mockIpcRenderer.send).toHaveBeenLastCalledWith('terminal:answer-app-mouse', true)
    exposed.termpolis.setTerminalAnswerAppMouse('yes')
    expect(mockIpcRenderer.send).toHaveBeenLastCalledWith('terminal:answer-app-mouse', false)
  })

  it('onTerminalData registers listener and returns cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.termpolis.onTerminalData(cb)
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('terminal:data', expect.any(Function))
    expect(typeof cleanup).toBe('function')
  })

  it('getAvailableShells invokes shell:available', async () => {
    await exposed.termpolis.getAvailableShells()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('shell:available')
  })

  it('readConfigFile invokes config:read', async () => {
    await exposed.termpolis.readConfigFile('/path/file')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('config:read', { filePath: '/path/file' })
  })

  it('writeConfigFile invokes config:write', async () => {
    await exposed.termpolis.writeConfigFile('/path/file', 'content')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('config:write', { filePath: '/path/file', content: 'content' })
  })

  it('appendHistory sends history:append', () => {
    exposed.termpolis.appendHistory('t1', 'Main', 'git status')
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('history:append', {
      terminalId: 't1', terminalName: 'Main', command: 'git status',
    })
  })

  it('searchHistory invokes history:search', async () => {
    await exposed.termpolis.searchHistory('git')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('history:search', { query: 'git' })
  })

  it('getHomedir invokes fs:homedir', async () => {
    await exposed.termpolis.getHomedir()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('fs:homedir')
  })

  it('getMcpConfigPath invokes fs:mcp-config-path', async () => {
    await exposed.termpolis.getMcpConfigPath()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('fs:mcp-config-path')
  })

  it('loadSession invokes session:load', async () => {
    await exposed.termpolis.loadSession()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('session:load')
  })

  it('saveSession sends session:save', () => {
    const data = { terminals: [], workspaces: [] }
    exposed.termpolis.saveSession(data)
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('session:save', data)
  })

  it('noteLiveSession sends session:live', () => {
    const live = { terminals: [], swarmActive: false }
    exposed.termpolis.noteLiveSession(live)
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('session:live', live)
  })

  it('exportTerminal invokes terminal:export', async () => {
    await exposed.termpolis.exportTerminal({ content: 'x', defaultFilename: 'f.txt' })
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:export', { content: 'x', defaultFilename: 'f.txt' })
  })

  it('detectAgents invokes agents:detect', async () => {
    await exposed.termpolis.detectAgents()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('agents:detect')
  })

  it('pickDirectory invokes dialog:pick-directory', async () => {
    await exposed.termpolis.pickDirectory('/home')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('dialog:pick-directory', { defaultPath: '/home' })
  })

  it('completionPathEntries invokes completion:path-entries', async () => {
    await exposed.termpolis.completionPathEntries('/src')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('completion:path-entries', { dirPath: '/src' })
  })

  it('completionPathCommands invokes completion:path-commands', async () => {
    await exposed.termpolis.completionPathCommands()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('completion:path-commands')
  })

  it('completionEnvVars invokes completion:env-vars', async () => {
    await exposed.termpolis.completionEnvVars()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('completion:env-vars')
  })

  it('getTerminalStatus invokes terminal:status', async () => {
    await exposed.termpolis.getTerminalStatus('t1', '/fallback')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:status', { terminalId: 't1', fallbackCwd: '/fallback' })
  })

  it('getGitInfo invokes terminal:git-info', async () => {
    await exposed.termpolis.getGitInfo('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:git-info', { cwd: '/repo' })
  })

  it('getGitDiff invokes terminal:git-diff', async () => {
    await exposed.termpolis.getGitDiff('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:git-diff', { cwd: '/repo' })
  })

  it('readTerminalBuffer invokes terminal:read-buffer', async () => {
    await exposed.termpolis.readTerminalBuffer('t1', 100)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:read-buffer', { terminalId: 't1', fromOffset: 100 })
  })

  it('clearTerminalBuffer invokes terminal:clear, keying the id as `terminalId`', async () => {
    // The main handler destructures `{ terminalId }` and answers err() for anything
    // else, so the KEY NAME is the contract: an `{ id }` payload (the shape
    // createTerminal/killTerminal use) would be rejected and the transcript would come
    // straight back on the next TerminalPane mount, with no error the user can see.
    await exposed.termpolis.clearTerminalBuffer('t1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:clear', { terminalId: 't1' })
  })

  // --- App log (the app's own output, surfaced by the Ctrl+Shift+O viewer) ---

  it('readAppLog invokes app-log:read with the requested limit', async () => {
    await exposed.termpolis.readAppLog(250)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('app-log:read', { limit: 250 })
  })

  it('readAppLog with no argument still sends a payload and invents no limit of its own', async () => {
    // `limit` is optional in the type, and main answers an absent one with its own
    // default of 500. A wrapper that threw on undefined — or quietly substituted a
    // number here — would make that default unreachable and put the size of the log
    // window in two places at once.
    await exposed.termpolis.readAppLog()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('app-log:read', { limit: undefined })
  })

  it('clearAppLog invokes app-log:clear with no payload', async () => {
    await exposed.termpolis.clearAppLog()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('app-log:clear')
  })

  it('processesCancelScan asks main to stop the scan in flight (1.63.3)', async () => {
    await exposed.termpolis.processesCancelScan()
    expect(mockIpcRenderer.invoke).toHaveBeenLastCalledWith('processes:cancel-scan')
  })

  it('processesKillStuck sends stuckOnly only as a real boolean true', async () => {
    const targets = [{ pid: 20, created: 5000 }]
    await exposed.termpolis.processesKillStuck(targets)
    expect(mockIpcRenderer.invoke).toHaveBeenLastCalledWith('processes:kill-stuck', { targets, stuckOnly: false })
    await exposed.termpolis.processesKillStuck(targets, { stuckOnly: true })
    expect(mockIpcRenderer.invoke).toHaveBeenLastCalledWith('processes:kill-stuck', { targets, stuckOnly: true })
    await exposed.termpolis.processesKillStuck(targets, { stuckOnly: 'yes' })
    expect(mockIpcRenderer.invoke).toHaveBeenLastCalledWith('processes:kill-stuck', { targets, stuckOnly: false })
  })

  it('appLogPath invokes app-log:path with no payload', async () => {
    await exposed.termpolis.appLogPath()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('app-log:path')
  })

  it('writeAppLog SENDS app-log:append — fire-and-forget, never invoke', () => {
    // Every console.* in the renderer is funnelled through this one wrapper. `invoke`
    // would put an IPC round trip (and a floating promise) inside every log line in the
    // app, so a chatty render would be paying main-process latency to say something
    // nobody is waiting for. `send` is the entire reason this method is not a Promise.
    exposed.termpolis.writeAppLog('warn', 'shell probe timed out')
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('app-log:append', {
      level: 'warn', message: 'shell probe timed out',
    })
    expect(mockIpcRenderer.invoke).not.toHaveBeenCalled()
  })

  it('reportStartupPainted SENDS startup:painted once with the renderer timings, never invoke', () => {
    exposed.termpolis.reportStartupPainted({ script: 310, paint: 520 })
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('startup:painted', { script: 310, paint: 520 })
    expect(mockIpcRenderer.invoke).not.toHaveBeenCalled()
  })

  // --- Git methods ---

  it('gitStatusParsed invokes git:status-parsed', async () => {
    await exposed.termpolis.gitStatusParsed('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:status-parsed', { cwd: '/repo' })
  })

  it('gitStage invokes git:stage', async () => {
    await exposed.termpolis.gitStage('/repo', ['file.ts'])
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:stage', { cwd: '/repo', files: ['file.ts'] })
  })

  it('gitUnstage invokes git:unstage', async () => {
    await exposed.termpolis.gitUnstage('/repo', ['file.ts'])
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:unstage', { cwd: '/repo', files: ['file.ts'] })
  })

  it('gitCommit invokes git:commit', async () => {
    await exposed.termpolis.gitCommit('/repo', 'fix: bug')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:commit', { cwd: '/repo', message: 'fix: bug' })
  })

  it('gitPull invokes git:pull', async () => {
    await exposed.termpolis.gitPull('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:pull', { cwd: '/repo' })
  })

  it('gitPush invokes git:push', async () => {
    await exposed.termpolis.gitPush('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:push', { cwd: '/repo' })
  })

  it('gitFileDiff invokes git:file-diff', async () => {
    await exposed.termpolis.gitFileDiff('/repo', 'src/a.ts')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:file-diff', { cwd: '/repo', file: 'src/a.ts' })
  })
})

describe('preload: termpolisTestFlags', () => {
  it('ferries the E2E switches across, since the renderer has no process of its own', () => {
    expect(exposed.termpolisTestFlags).toBeDefined()
    // Plain booleans, both off in a normal (non-E2E) run.
    expect(exposed.termpolisTestFlags).toEqual({ agents: false, timing: false, promptTrace: false, worldProbe: false, echoNudgeProbe: false, worldHang: false, webglProbe: false, introHold: false })
  })

  describe('the launch intro hold switch', () => {
    const reloadHold = async (env: { NODE_ENV?: string; TERMPOLIS_TEST_INTRO_HOLD?: string }): Promise<unknown> => {
      const first = { ...exposed }
      const saved = { NODE_ENV: process.env.NODE_ENV, TERMPOLIS_TEST_INTRO_HOLD: process.env.TERMPOLIS_TEST_INTRO_HOLD }
      try {
        for (const [k, v] of Object.entries(env)) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
        vi.resetModules()
        vi.doMock('electron', () => ({
          webUtils: { getPathForFile: vi.fn() },
          contextBridge: { exposeInMainWorld: (key: string, api: unknown) => { exposed[key] = api } },
          ipcRenderer: { invoke: vi.fn(), send: vi.fn(), sendSync: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
        }))
        await import('../../src/preload/index')
        return exposed.termpolisTestFlags.introHold
      } finally {
        vi.doUnmock('electron')
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
        Object.assign(exposed, first)
      }
    }

    it('is on only in a test run that asks for it', async () => {
      expect(await reloadHold({ NODE_ENV: 'test', TERMPOLIS_TEST_INTRO_HOLD: '1' })).toBe(true)
      expect(await reloadHold({ NODE_ENV: 'test', TERMPOLIS_TEST_INTRO_HOLD: undefined })).toBe(false)
      expect(await reloadHold({ NODE_ENV: 'test', TERMPOLIS_TEST_INTRO_HOLD: 'true' })).toBe(false)
    })

    it('is off outside a test run, even when asked for', async () => {
      expect(await reloadHold({ NODE_ENV: 'production', TERMPOLIS_TEST_INTRO_HOLD: '1' })).toBe(false)
      expect(await reloadHold({ NODE_ENV: undefined, TERMPOLIS_TEST_INTRO_HOLD: '1' })).toBe(false)
    })
  })

  describe('the Lumopolis hang switch', () => {
    const reload = async (env: { NODE_ENV?: string; TERMPOLIS_TEST_WORLD_HANG?: string }): Promise<unknown> => {
      const first = { ...exposed }
      const saved = { NODE_ENV: process.env.NODE_ENV, TERMPOLIS_TEST_WORLD_HANG: process.env.TERMPOLIS_TEST_WORLD_HANG }
      try {
        for (const [k, v] of Object.entries(env)) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
        vi.resetModules()
        // Its own electron: the launchIntro test above undoes the file's mock with doUnmock.
        vi.doMock('electron', () => ({
          webUtils: { getPathForFile: vi.fn() },
          contextBridge: { exposeInMainWorld: (key: string, api: unknown) => { exposed[key] = api } },
          ipcRenderer: { invoke: vi.fn(), send: vi.fn(), sendSync: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
        }))
        await import('../../src/preload/index')
        return exposed.termpolisTestFlags.worldHang
      } finally {
        vi.doUnmock('electron')
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
        Object.assign(exposed, first)
      }
    }

    it('is on only in a test run that asks for it', async () => {
      expect(await reload({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HANG: '1' })).toBe(true)
      expect(await reload({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HANG: undefined })).toBe(false)
      expect(await reload({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HANG: 'true' })).toBe(false)
    })

    it('is off outside a test run, even when asked for', async () => {
      expect(await reload({ NODE_ENV: 'production', TERMPOLIS_TEST_WORLD_HANG: '1' })).toBe(false)
      expect(await reload({ NODE_ENV: undefined, TERMPOLIS_TEST_WORLD_HANG: '1' })).toBe(false)
    })
  })
})

describe('preload: termpolisTestConsole (SHELLFLAKE :425 e2e console list, inert test infrastructure)', () => {
  /** A fresh load of the preload under `env`: what it exposes, and its ipcRenderer.invoke. */
  const reload = async (env: { NODE_ENV?: string; TERMPOLIS_TEST_CONSOLE_LIST?: string }): Promise<{ api: any; invoke: ReturnType<typeof vi.fn> }> => {
    const first = { ...exposed }
    const saved = { NODE_ENV: process.env.NODE_ENV, TERMPOLIS_TEST_CONSOLE_LIST: process.env.TERMPOLIS_TEST_CONSOLE_LIST }
    const invoke = vi.fn().mockResolvedValue({ success: true, data: { list: [1, 2], own: 1 } })
    try {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      delete exposed.termpolisTestConsole
      vi.resetModules()
      vi.doMock('electron', () => ({
        webUtils: { getPathForFile: vi.fn() },
        contextBridge: { exposeInMainWorld: (key: string, api: unknown) => { exposed[key] = api } },
        ipcRenderer: { invoke, send: vi.fn(), sendSync: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
      }))
      await import('../../src/preload/index')
      return { api: exposed.termpolisTestConsole, invoke }
    } finally {
      vi.doUnmock('electron')
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      for (const k of Object.keys(exposed)) delete exposed[k]
      Object.assign(exposed, first)
    }
  }

  it('is absent from a normal run', () => {
    expect(exposed.termpolisTestConsole).toBeUndefined()
  })

  it('is exposed only in a test run that asks for it, and reads over the test channel', async () => {
    const { api, invoke } = await reload({ NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: '1' })
    expect(Object.keys(api)).toEqual(['list'])
    expect(await api.list('e2e-shell-alone-cmd')).toEqual({ success: true, data: { list: [1, 2], own: 1 } })
    expect(invoke).toHaveBeenCalledWith('test:console-list', { id: 'e2e-shell-alone-cmd' })
  })

  it('is absent when either switch is unset or wrong', async () => {
    expect((await reload({ NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: undefined })).api).toBeUndefined()
    expect((await reload({ NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: 'true' })).api).toBeUndefined()
    expect((await reload({ NODE_ENV: 'production', TERMPOLIS_TEST_CONSOLE_LIST: '1' })).api).toBeUndefined()
    expect((await reload({ NODE_ENV: undefined, TERMPOLIS_TEST_CONSOLE_LIST: '1' })).api).toBeUndefined()
  })
})

describe('preload: windowControls API', () => {
  it('exposes windowControls on the window', () => {
    expect(exposed.windowControls).toBeDefined()
  })

  it('minimize sends window:minimize', () => {
    exposed.windowControls.minimize()
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('window:minimize')
  })

  it('maximize sends window:maximize', () => {
    exposed.windowControls.maximize()
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('window:maximize')
  })

  it('close sends window:close', () => {
    exposed.windowControls.close()
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('window:close')
  })

  it('onShown hands each window:shown to the callback as a boolean, and its cleanup removes the listener', () => {
    const cb = vi.fn()
    const cleanup = exposed.windowControls.onShown(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'window:shown')?.[1]
    handler({}, false)
    handler({}, true)
    handler({}, 'yes')
    expect(cb.mock.calls).toEqual([[false], [true], [false]])
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('window:shown', handler)
  })
})

describe('preload: Hey Lumo bridge', () => {
  it('wakeFrame and wakeStop only send, with no reply to wait for', () => {
    const f = new Int16Array(1280)
    exposed.termpolis.wakeFrame(f)
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('wake:frame', f)
    exposed.termpolis.wakeStop()
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('wake:stop')
  })
  it('onWakeDetected and onWakeState follow their channels, and each cleanup removes its listener', () => {
    const det = vi.fn(); const st = vi.fn()
    const offDet = exposed.termpolis.onWakeDetected(det)
    const offSt = exposed.termpolis.onWakeState(st)
    const hDet = mockIpcRenderer.on.mock.calls.filter((c: any) => c[0] === 'wake:detected').at(-1)?.[1]
    const hSt = mockIpcRenderer.on.mock.calls.filter((c: any) => c[0] === 'wake:state').at(-1)?.[1]
    hDet({})
    hSt({}, 'listening')
    hSt({}, 5)
    expect(det).toHaveBeenCalledTimes(1)
    expect(st.mock.calls).toEqual([['listening'], ['5']])
    offDet(); offSt()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('wake:detected', hDet)
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('wake:state', hSt)
  })
  it('the world settings patch carries worldWakeWord', async () => {
    await exposed.termpolis.worldSettingsSet({ worldWakeWord: true })
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:settings-set', { worldWakeWord: true })
  })
})

describe('preload: model catalog API', () => {
  it('getModelCatalog invokes models:catalog', async () => {
    await exposed.termpolis.getModelCatalog()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('models:catalog')
  })

  it('refreshModelCatalog invokes models:refresh-catalog', async () => {
    await exposed.termpolis.refreshModelCatalog()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('models:refresh-catalog')
  })

  it('onModelCatalogUpdated subscribes, forwards the catalog, and unsubscribes', () => {
    const cb = vi.fn()
    const off = exposed.termpolis.onModelCatalogUpdated(cb)
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('models:catalog-updated', expect.any(Function))
    // The IpcRenderer event object must be stripped before the catalog reaches the renderer.
    const handler = mockIpcRenderer.on.mock.calls.find((c: any[]) => c[0] === 'models:catalog-updated')![1] as Function
    handler({}, { claude: { models: [] } })
    expect(cb).toHaveBeenCalledWith({ claude: { models: [] } })
    off()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('models:catalog-updated', handler)
  })
})

describe('preload: terminal shell-alone API', () => {
  it('terminalShellAlone invokes terminal:shell-alone with the terminal id', async () => {
    await exposed.termpolis.terminalShellAlone('t-7')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:shell-alone', { id: 't-7' })
  })

  it('terminalBaselineReady invokes terminal:baseline-ready with the terminal id', async () => {
    await exposed.termpolis.terminalBaselineReady('t-8')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('terminal:baseline-ready', { id: 't-8' })
  })
})

describe('preload: globalEvents API', () => {
  it('exposes globalEvents on the window', () => {
    expect(exposed.globalEvents).toBeDefined()
  })

  it('onNewTerminal registers listener and returns cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.globalEvents.onNewTerminal(cb)
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('global:new-terminal', expect.any(Function))
    expect(typeof cleanup).toBe('function')
  })

  it('onToggleSwarm registers listener and returns cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.globalEvents.onToggleSwarm(cb)
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('global:toggle-swarm', expect.any(Function))
    expect(typeof cleanup).toBe('function')
  })

  it('onConfirmClose registers listener and returns cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.globalEvents.onConfirmClose(cb)
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('app:confirm-close', expect.any(Function))
    expect(typeof cleanup).toBe('function')
  })

  it('forceClose sends app:force-close', () => {
    exposed.globalEvents.forceClose()
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('app:force-close')
  })
})

describe('preload: swarmAPI', () => {
  it('exposes swarmAPI on the window', () => {
    expect(exposed.swarmAPI).toBeDefined()
  })

  it('getMessages invokes swarm:messages', async () => {
    await exposed.swarmAPI.getMessages()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('swarm:messages')
  })

  it('getTasks invokes swarm:tasks', async () => {
    await exposed.swarmAPI.getTasks()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('swarm:tasks')
  })

  it('sendMessage invokes swarm:send-message', async () => {
    await exposed.swarmAPI.sendMessage('from', 'to', 'info', 'hello')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('swarm:send-message', {
      from: 'from', to: 'to', type: 'info', content: 'hello',
    })
  })

  it('createTask invokes swarm:create-task', async () => {
    await exposed.swarmAPI.createTask('title', 'desc', 'creator', 'assignee')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('swarm:create-task', {
      title: 'title', description: 'desc', createdBy: 'creator', assignTo: 'assignee',
    })
  })

  it('updateTask invokes swarm:update-task', async () => {
    await exposed.swarmAPI.updateTask('t1', 'completed', 'result')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('swarm:update-task', {
      taskId: 't1', status: 'completed', result: 'result',
    })
  })

  it('clear invokes swarm:clear', async () => {
    await exposed.swarmAPI.clear()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('swarm:clear')
  })
})

describe('preload: mcpEvents', () => {
  it('exposes mcpEvents on the window', () => {
    expect(exposed.mcpEvents).toBeDefined()
  })

  it('onTerminalCreated registers listener and returns cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.mcpEvents.onTerminalCreated(cb)
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('mcp:terminal-created', expect.any(Function))
    expect(typeof cleanup).toBe('function')
  })

  it('onTerminalClosed registers listener and returns cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.mcpEvents.onTerminalClosed(cb)
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('mcp:terminal-closed', expect.any(Function))
    expect(typeof cleanup).toBe('function')
  })

  it('onRemoteInput passes the terminal id on and returns cleanup (PHONE1645)', () => {
    const cb = vi.fn()
    const cleanup = exposed.mcpEvents.onRemoteInput(cb)
    const call = mockIpcRenderer.on.mock.calls.find((c: unknown[]) => c[0] === 'mcp:remote-input')!
    call[1]({}, 't9')
    expect(cb).toHaveBeenCalledWith('t9')
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('mcp:remote-input', call[1])
  })
})

describe('preload: termpolis API — additional methods', () => {
  it('openPath invokes shell:open-path', async () => {
    await exposed.termpolis.openPath('/some/path')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('shell:open-path', { path: '/some/path' })
  })

  it('gitFindRoot invokes git:find-root', async () => {
    await exposed.termpolis.gitFindRoot('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:find-root', { cwd: '/repo' })
  })

  it('onTerminalData cleanup removes the listener', () => {
    const cb = vi.fn()
    const cleanup = exposed.termpolis.onTerminalData(cb)
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('terminal:data', expect.any(Function))
  })

  it('onTerminalData handler invokes callback with id, data and the end offset main tagged it with', () => {
    const cb = vi.fn()
    exposed.termpolis.onTerminalData(cb)
    // Grab the handler that was registered
    const registeredHandler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'terminal:data')?.[1]
    registeredHandler({}, 'tid-1', 'output-data', 42)
    // The offset is what lets a replaying TerminalPane drop a chunk its replay already holds.
    expect(cb).toHaveBeenCalledWith('tid-1', 'output-data', 42)
    // Output main never buffered (a Strict-Mode banner) arrives without one.
    registeredHandler({}, 'tid-1', 'banner')
    expect(cb).toHaveBeenLastCalledWith('tid-1', 'banner', undefined)
  })
})

describe('preload: globalEvents cleanup handlers', () => {
  it('onNewTerminal cleanup removes listener', () => {
    const cleanup = exposed.globalEvents.onNewTerminal(vi.fn())
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('global:new-terminal', expect.any(Function))
  })

  it('onNewTerminal invokes callback on event', () => {
    const cb = vi.fn()
    exposed.globalEvents.onNewTerminal(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'global:new-terminal')?.[1]
    handler()
    expect(cb).toHaveBeenCalled()
  })

  it('onToggleSwarm cleanup removes listener', () => {
    const cleanup = exposed.globalEvents.onToggleSwarm(vi.fn())
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('global:toggle-swarm', expect.any(Function))
  })

  it('onToggleSwarm invokes callback on event', () => {
    const cb = vi.fn()
    exposed.globalEvents.onToggleSwarm(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'global:toggle-swarm')?.[1]
    handler()
    expect(cb).toHaveBeenCalled()
  })

  it('onConfirmClose cleanup removes listener', () => {
    const cleanup = exposed.globalEvents.onConfirmClose(vi.fn())
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('app:confirm-close', expect.any(Function))
  })

  it('onConfirmClose invokes callback on event', () => {
    const cb = vi.fn()
    exposed.globalEvents.onConfirmClose(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'app:confirm-close')?.[1]
    handler()
    expect(cb).toHaveBeenCalled()
  })
})

describe('preload: mcpEvents cleanup handlers', () => {
  it('onTerminalCreated cleanup removes listener', () => {
    const cleanup = exposed.mcpEvents.onTerminalCreated(vi.fn())
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('mcp:terminal-created', expect.any(Function))
  })

  it('onTerminalCreated invokes callback with data', () => {
    const cb = vi.fn()
    exposed.mcpEvents.onTerminalCreated(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'mcp:terminal-created')?.[1]
    handler({}, { id: 'x', name: 'n', shell: 'bash', cwd: '/home' })
    expect(cb).toHaveBeenCalledWith({ id: 'x', name: 'n', shell: 'bash', cwd: '/home' })
  })

  it('onTerminalClosed cleanup removes listener', () => {
    const cleanup = exposed.mcpEvents.onTerminalClosed(vi.fn())
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('mcp:terminal-closed', expect.any(Function))
  })

  it('onTerminalClosed invokes callback with id', () => {
    const cb = vi.fn()
    exposed.mcpEvents.onTerminalClosed(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'mcp:terminal-closed')?.[1]
    handler({}, 'term-id')
    expect(cb).toHaveBeenCalledWith('term-id')
  })
})

describe('preload: contextPins API', () => {
  it('list invokes contextPins:list', async () => {
    await exposed.contextPins.list('/cwd')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('contextPins:list', { cwd: '/cwd' })
  })

  it('add invokes contextPins:add', async () => {
    const input = { label: 'L', body: 'B' }
    await exposed.contextPins.add('/cwd', input)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('contextPins:add', { cwd: '/cwd', input })
  })

  it('update invokes contextPins:update', async () => {
    const patch = { label: 'New' }
    await exposed.contextPins.update('/cwd', 'pin-1', patch)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('contextPins:update', { cwd: '/cwd', id: 'pin-1', patch })
  })

  it('remove invokes contextPins:remove', async () => {
    await exposed.contextPins.remove('/cwd', 'pin-1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('contextPins:remove', { cwd: '/cwd', id: 'pin-1' })
  })

  it('clear invokes contextPins:clear', async () => {
    await exposed.contextPins.clear('/cwd')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('contextPins:clear', { cwd: '/cwd' })
  })
})

describe('preload: telemetry API', () => {
  it('telemetrySetConsent invokes telemetry:set-consent with the choice as given', async () => {
    await exposed.termpolis.telemetrySetConsent({ crash: true, usage: false })
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('telemetry:set-consent', { crash: true, usage: false })
  })

  it('telemetrySetConsent passes a single tier through unchanged', async () => {
    await exposed.termpolis.telemetrySetConsent({ usage: true })
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('telemetry:set-consent', { usage: true })
  })

  it('telemetryGetConsent invokes telemetry:get-consent', async () => {
    await exposed.termpolis.telemetryGetConsent()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('telemetry:get-consent')
  })

  it('no longer exposes the retired opt-in bridge', () => {
    expect(exposed.termpolis.setTelemetryOptIn).toBeUndefined()
    expect(exposed.termpolis.getTelemetryOptIn).toBeUndefined()
  })

  it('recordTelemetryEvent invokes telemetry:record-event with name + props', async () => {
    await exposed.termpolis.recordTelemetryEvent('feature.click', { area: 'sidebar' })
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('telemetry:record-event', {
      name: 'feature.click',
      props: { area: 'sidebar' },
    })
  })

  it('recordTelemetryEvent with no props sends undefined', async () => {
    await exposed.termpolis.recordTelemetryEvent('boot')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('telemetry:record-event', {
      name: 'boot',
      props: undefined,
    })
  })
})

describe('preload: agentActivity API', () => {
  it('query invokes agentActivity:query', async () => {
    await exposed.agentActivity.query({ limit: 50 })
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('agentActivity:query', { filter: { limit: 50 } })
  })

  it('query with no filter still invokes', async () => {
    await exposed.agentActivity.query()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('agentActivity:query', { filter: undefined })
  })

  it('stats invokes agentActivity:stats', async () => {
    await exposed.agentActivity.stats()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('agentActivity:stats')
  })

  it('attachWatcher invokes agentWatcher:attach', async () => {
    await exposed.agentActivity.attachWatcher('t1', '/cwd', 'claude')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('agentWatcher:attach', { terminalId: 't1', cwd: '/cwd', agentType: 'claude' })
  })

  it("attachWatcher hands on a session id, the swarm conductor's", async () => {
    await exposed.agentActivity.attachWatcher('c1', '/cwd', 'claude', '1b4e28ba-2fa1-41d2-883f-0016d3cca427')
    expect(mockIpcRenderer.invoke).toHaveBeenLastCalledWith('agentWatcher:attach', {
      terminalId: 'c1', cwd: '/cwd', agentType: 'claude', sessionId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427',
    })
  })

  it('detachWatcher invokes agentWatcher:detach', async () => {
    await exposed.agentActivity.detachWatcher('t1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('agentWatcher:detach', { terminalId: 't1' })
  })

  it('onEvent registers and cleanup removes', () => {
    const cleanup = exposed.agentActivity.onEvent(vi.fn())
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('agentActivity:event', expect.any(Function))
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('agentActivity:event', expect.any(Function))
  })

  it('onEvent handler forwards event to callback', () => {
    const cb = vi.fn()
    exposed.agentActivity.onEvent(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'agentActivity:event')?.[1]
    handler({}, { id: 'ev1' })
    expect(cb).toHaveBeenCalledWith({ id: 'ev1' })
  })
})

describe('preload: termpolis API — workspace trust + memory + swarm-review git', () => {
  it('workspaceIsTrusted', async () => {
    await exposed.termpolis.workspaceIsTrusted('/r')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workspace:is-trusted', { cwd: '/r' })
  })

  it('workspaceTrust', async () => {
    await exposed.termpolis.workspaceTrust('/r')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workspace:trust', { cwd: '/r' })
  })

  it('workspaceRevokeTrust', async () => {
    await exposed.termpolis.workspaceRevokeTrust('/r')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workspace:revoke-trust', { cwd: '/r' })
  })

  it('workspaceListTrusted', async () => {
    await exposed.termpolis.workspaceListTrusted()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workspace:list-trusted')
  })

  it('memoryWrite', async () => {
    const input = { agentId: 'claude', kind: 'fact', body: 'b' } as any
    await exposed.termpolis.memoryWrite(input)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('memory:write', input)
  })

  it('memorySearch', async () => {
    await exposed.termpolis.memorySearch({ q: 'x' } as any)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('memory:search', { q: 'x' })
  })

  it('memoryList with explicit opts', async () => {
    await exposed.termpolis.memoryList({ limit: 10 } as any)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('memory:list', { limit: 10 })
  })

  it('memoryList with no opts defaults to {}', async () => {
    await (exposed.termpolis.memoryList as any)()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('memory:list', {})
  })

  it('memoryCount', async () => {
    await exposed.termpolis.memoryCount()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('memory:count')
  })

  it('memoryClear', async () => {
    await exposed.termpolis.memoryClear()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('memory:clear')
  })

  it('memoryGetPrimerLimit invokes memory:get-primer-limit', async () => {
    await exposed.termpolis.memoryGetPrimerLimit()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('memory:get-primer-limit')
  })

  it('memorySetPrimerLimit invokes memory:set-primer-limit with the value', async () => {
    await exposed.termpolis.memorySetPrimerLimit(12)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('memory:set-primer-limit', { value: 12 })
  })

  it('gitRevParseHead', async () => {
    await exposed.termpolis.gitRevParseHead('/r')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:rev-parse-head', { cwd: '/r' })
  })

  it('gitDiffRange', async () => {
    await exposed.termpolis.gitDiffRange('/r', 'a', 'b')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:diff-range', { cwd: '/r', from: 'a', to: 'b' })
  })

  it('gitFilesInRange', async () => {
    await exposed.termpolis.gitFilesInRange('/r', 'a', 'b')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:files-in-range', { cwd: '/r', from: 'a', to: 'b' })
  })

  it('gitApplyPatch', async () => {
    await exposed.termpolis.gitApplyPatch('/r', 'patch-text', false)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:apply-patch', { cwd: '/r', patch: 'patch-text', reverse: false })
  })

  it('gitCheckoutFile', async () => {
    await exposed.termpolis.gitCheckoutFile('/r', 'sha', ['f.ts'])
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:checkout-file', { cwd: '/r', sha: 'sha', files: ['f.ts'] })
  })

  it('gitResetHard', async () => {
    await exposed.termpolis.gitResetHard('/r', 'sha')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:reset-hard', { cwd: '/r', sha: 'sha' })
  })

  it('gitCommitAll', async () => {
    await exposed.termpolis.gitCommitAll('/r', 'msg')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('git:commit-all', { cwd: '/r', message: 'msg' })
  })

  it('swarmRunCommand', async () => {
    await exposed.termpolis.swarmRunCommand('/r', 'npm test')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('swarm:run-command', { cwd: '/r', command: 'npm test' })
  })

  it('getAppVersion', async () => {
    await exposed.termpolis.getAppVersion()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('app:get-version')
  })

  it('getMcpPort', async () => {
    await exposed.termpolis.getMcpPort()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('mcp:get-port')
  })

  it('listAISessions', async () => {
    await exposed.termpolis.listAISessions()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSessions:list')
  })

  it('digestAISession', async () => {
    await exposed.termpolis.digestAISession('/path/to/session.jsonl')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSessions:digest', '/path/to/session.jsonl')
  })

  it('collectDiagnostics', async () => {
    await exposed.termpolis.collectDiagnostics()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('diagnostics:collect')
  })

  it('openExternal', async () => {
    await exposed.termpolis.openExternal('https://example.com')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('shell:open-external', { url: 'https://example.com' })
  })

  it('appendHistory', () => {
    exposed.termpolis.appendHistory('t1', 'name', 'ls')
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('history:append', { terminalId: 't1', terminalName: 'name', command: 'ls' })
  })

  it('searchHistory', async () => {
    await exposed.termpolis.searchHistory('foo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('history:search', { query: 'foo' })
  })

  it('getHomedir', async () => {
    await exposed.termpolis.getHomedir()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('fs:homedir')
  })
})

describe('preload: aiSecurity API', () => {
  it('exposes aiSecurity', () => {
    expect(exposed.aiSecurity).toBeDefined()
  })

  it('getStatus', async () => {
    await exposed.aiSecurity.getStatus()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:get-status')
  })

  // The `setRedaction` bridge and its `aiSecurity:set-redaction` channel are GONE, along with
  // the setting behind them. The test that drove them is deleted rather than stubbed; this
  // negative assertion is what stops the API creeping back in unnoticed.
  it('no longer exposes setRedaction — the redaction toggle is gone, not merely defaulted off', () => {
    expect(exposed.aiSecurity.setRedaction).toBeUndefined()
  })

  it('setAudit', async () => {
    await exposed.aiSecurity.setAudit(false)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:set-audit', { value: false })
  })

  it('setStrictGemini', async () => {
    await exposed.aiSecurity.setStrictGemini(true)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:set-strict-gemini', { value: true })
  })

  it('scan', async () => {
    await exposed.aiSecurity.scan('hello world')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:scan', { text: 'hello world' })
  })

  it('recentAudit with limit', async () => {
    await exposed.aiSecurity.recentAudit(50)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:recent-audit', { limit: 50 })
  })

  it('recentAudit without limit', async () => {
    await exposed.aiSecurity.recentAudit()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:recent-audit', { limit: undefined })
  })

  it('clearAudit', async () => {
    await exposed.aiSecurity.clearAudit()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:clear-audit')
  })

  it('append forwards a real audit event', async () => {
    // 'manual_scan' is one of the events main actually accepts from the renderer
    // (terminal_open / terminal_close / redaction_hit / manual_scan). The old test sent
    // event: 'redacted', which was never a valid event at all.
    const entry = { agent: 'claude', event: 'manual_scan', hitCount: 2 }
    await exposed.aiSecurity.append(entry)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:append', entry)
  })

  it('onSecretSent listens on the channel main actually emits', () => {
    // The dead bridge, pinned. main emits 'terminal:secret-observed'; preload used to listen on
    // 'terminal:secrets-redacted', so the leak banner could never fire — the one user-visible
    // symptom of a real leak was silently unreachable. Renaming a channel on one side of an IPC
    // pair is invisible to both TypeScript and the runtime, so the only thing that catches it is
    // an assertion that names the channel on both sides. See also: the source-drift test below.
    const cb = vi.fn()
    const cleanup = exposed.aiSecurity.onSecretSent(cb)
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('terminal:secret-observed', expect.any(Function))
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'terminal:secret-observed')?.[1]
    handler({}, { id: 't', hits: [{ rule: 'env_secret', label: 'env', name: 'DB_PASSWORD' }], agent: 'claude' })
    expect(cb).toHaveBeenCalledWith({
      id: 't',
      hits: [{ rule: 'env_secret', label: 'env', name: 'DB_PASSWORD' }],
      agent: 'claude',
    })
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('terminal:secret-observed', expect.any(Function))
  })

  it('inputPending asks main whether the user has an un-submitted draft', async () => {
    // Gates the compaction re-prime: an unprompted write appends at the cursor, so it must not
    // fire while the user is mid-sentence.
    await exposed.aiSecurity.inputPending('t1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:input-pending', { id: 't1' })
  })

  it('does not expose the deleted onSecretsRedacted bridge', () => {
    // Negative pin: the redaction API is gone, not renamed-and-aliased.
    expect((exposed.aiSecurity as Record<string, unknown>).onSecretsRedacted).toBeUndefined()
    expect((exposed.aiSecurity as Record<string, unknown>).setRedaction).toBeUndefined()
  })

  it('onCodeChunkDetected registers handler and returns cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.aiSecurity.onCodeChunkDetected(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'terminal:code-chunk-detected')?.[1]
    handler({}, { id: 't', agent: null, byteSize: 100, lineCount: 10, signals: ['x'] })
    expect(cb).toHaveBeenCalledWith({ id: 't', agent: null, byteSize: 100, lineCount: 10, signals: ['x'] })
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('terminal:code-chunk-detected', expect.any(Function))
  })

  it('onEnvDumpDetected registers handler and returns cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.aiSecurity.onEnvDumpDetected(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'terminal:env-dump-detected')?.[1]
    handler({}, { id: 't', agent: 'codex', varCount: 5, variableNames: ['HOME'] })
    expect(cb).toHaveBeenCalledWith({ id: 't', agent: 'codex', varCount: 5, variableNames: ['HOME'] })
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('terminal:env-dump-detected', expect.any(Function))
  })

  it('egress', async () => {
    await exposed.aiSecurity.egress('term-1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('ai-security:egress', { terminalId: 'term-1' })
  })

  it('sensitiveReads', async () => {
    await exposed.aiSecurity.sensitiveReads('term-1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('ai-security:sensitive-reads', { terminalId: 'term-1' })
  })

  it('onSensitiveFileRead registers handler and forwards payload', () => {
    const cb = vi.fn()
    const cleanup = exposed.aiSecurity.onSensitiveFileRead(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'terminal:sensitive-file-read')?.[1]
    const payload = {
      id: 't1', agent: 'claude', tool: 'Read', rule: 'dotenv',
      label: '.env file', filePath: '/p/.env', source: 'path' as const, ts: 1234,
    }
    handler({}, payload)
    expect(cb).toHaveBeenCalledWith(payload)
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('terminal:sensitive-file-read', expect.any(Function))
  })
})

describe('preload: updater API', () => {
  it('exposes updater', () => {
    expect(exposed.updater).toBeDefined()
  })

  it('getStatus invokes updater:status', async () => {
    await exposed.updater.getStatus()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('updater:status')
  })

  it('check invokes updater:check', async () => {
    await exposed.updater.check()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('updater:check')
  })

  it('quitAndInstall invokes updater:quit-and-install', async () => {
    await exposed.updater.quitAndInstall()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('updater:quit-and-install')
  })

  it('onState registers handler, forwards state, and cleans up', () => {
    const cb = vi.fn()
    const cleanup = exposed.updater.onState(cb)
    const handler = mockIpcRenderer.on.mock.calls.find((c: any) => c[0] === 'updater:state')?.[1]
    handler({}, { phase: 'downloading' })
    expect(cb).toHaveBeenCalledWith({ phase: 'downloading' })
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('updater:state', expect.any(Function))
  })

  it('code graph bridge methods invoke the right IPC channels', async () => {
    const api = exposed.termpolis
    await api.codeGraphStats()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('code-graph:stats')
    await api.codeGraphSearch('foo', 10)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('code-graph:search', { query: 'foo', limit: 10 })
    await api.codeGraphExplore('foo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('code-graph:explore', { query: 'foo' })
    await api.codeGraphImpact('foo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('code-graph:impact', { name: 'foo' })
    await api.codeGraphCallers('foo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('code-graph:callers', { name: 'foo' })
    await api.codeGraphBuild('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('code-graph:build', { repoRoot: '/repo' })
  })
})

// ---------------------------------------------------------------------------
// v1.25 — Safe Import bridge + the three new AI-Security gates
// ---------------------------------------------------------------------------
describe('preload: safeImport bridge', () => {
  it('exposes the safe-import surface', () => {
    expect(exposed.safeImport).toBeDefined()
  })

  it('routes scan / approveInstall / list / revoke to their IPC channels', async () => {
    await exposed.safeImport.scan()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('safeImport:scan')

    await exposed.safeImport.approveInstall(['claude', 'codex'])
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('safeImport:approve-install', { targets: ['claude', 'codex'] })

    await exposed.safeImport.list()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('safeImport:list')

    await exposed.safeImport.revoke('pdf-tools')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('safeImport:revoke', { id: 'pdf-tools' })
  })

  it('onProgress subscribes, forwards the payload, and returns a working unsubscribe', () => {
    const seen: { pct: number; stage: string }[] = []
    const off = exposed.safeImport.onProgress((p: { pct: number; stage: string }) => seen.push(p))
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('safeImport:progress', expect.any(Function))

    // Drive the registered listener exactly as the main process would.
    const call = mockIpcRenderer.on.mock.calls.find((c: any[]) => c[0] === 'safeImport:progress')
    const handler = call![1] as (e: unknown, p: { pct: number; stage: string }) => void
    handler({}, { pct: 40, stage: 'Scanning skill.js' })
    expect(seen).toEqual([{ pct: 40, stage: 'Scanning skill.js' }])

    off()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('safeImport:progress', expect.any(Function))
  })
})

describe('preload: aiSecurity v1.25 gates', () => {
  it('routes the commit shield, egress guard, and memory scrub toggles', async () => {
    await exposed.aiSecurity.setCommitShield(true)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:set-commit-shield', { value: true })

    await exposed.aiSecurity.setEgressGuard(false)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:set-egress-guard', { value: false })

    await exposed.aiSecurity.setMemoryScrub(true)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('aiSecurity:set-memory-scrub', { value: true })
  })
})

// ---------------------------------------------------------------------------
// Commit Shield git hooks — the bridge that lets the Security panel install the
// pre-commit/pre-push hooks that make the shield cover terminal-typed git.
// ---------------------------------------------------------------------------
describe('preload: commit shield git-hook bridge', () => {
  it('routes list / install / uninstall to their IPC channels', async () => {
    await exposed.aiSecurity.gitHooksList()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('gitHooks:list')

    await exposed.aiSecurity.gitHooksInstall('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('gitHooks:install', { cwd: '/repo' })

    await exposed.aiSecurity.gitHooksUninstall('/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('gitHooks:uninstall', { cwd: '/repo' })
  })

  it('install with no argument lets MAIN own the folder picker (never the renderer)', async () => {
    await exposed.aiSecurity.gitHooksInstall()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('gitHooks:install', { cwd: undefined })
  })
})

// ---------------------------------------------------------------------------
// Workflow Orchestrator bridge — the renderer's only door to the main-process
// workflow store + engine. Each method must invoke the exact channel with the
// exact payload shape the main handlers destructure, and onWorkflowRunEvent must
// register a listener, forward each event to the callback, and return a cleanup
// that unsubscribes.
// ---------------------------------------------------------------------------
describe('preload: accounts (Settings ▸ Accounts)', () => {
  it('is its own namespace, like Linked machines', () => {
    expect(exposed.accounts).toBeDefined()
  })

  it('sends each call to the channel main registers, with the payload accountsIpc reads', async () => {
    const { ACCOUNTS_IPC } = await import('../../src/shared/agentAccounts')
    const a = exposed.accounts
    const cases: Array<[() => unknown, string, unknown]> = [
      [() => a.list(), ACCOUNTS_IPC.list, undefined],
      [() => a.pickFolder('codex'), ACCOUNTS_IPC.pickFolder, { agent: 'codex' }],
      [() => a.add({ agent: 'claude', label: 'work', folder: 'new' }), ACCOUNTS_IPC.add, { agent: 'claude', label: 'work', folder: 'new' }],
      [() => a.update('acc_1', { label: 'w', color: null }), ACCOUNTS_IPC.update, { id: 'acc_1', label: 'w', color: null }],
      [() => a.move('acc_1', -1), ACCOUNTS_IPC.move, { id: 'acc_1', by: -1 }],
      [() => a.remove('acc_1'), ACCOUNTS_IPC.remove, { id: 'acc_1' }],
      [() => a.setConnect('acc_1', true), ACCOUNTS_IPC.setConnect, { id: 'acc_1', connect: true }],
      [() => a.stripCopied('acc_1'), ACCOUNTS_IPC.stripCopied, { id: 'acc_1' }],
      [() => a.recopy('acc_1'), ACCOUNTS_IPC.recopy, { id: 'acc_1' }],
      [() => a.setPreferred('claude', null), ACCOUNTS_IPC.setPreferred, { agent: 'claude', id: null }],
      [() => a.setChooser(false), ACCOUNTS_IPC.setChooser, { on: false }],
      [() => a.hideAdvice('hookAdvice'), ACCOUNTS_IPC.hideAdvice, { which: 'hookAdvice' }],
      [() => a.importPreview(), ACCOUNTS_IPC.importPreview, undefined],
      [() => a.import(['work'], { work: true }), ACCOUNTS_IPC.import, { keys: ['work'], connect: { work: true } }],
      [() => a.check('acc_1'), ACCOUNTS_IPC.check, { id: 'acc_1' }],
      [() => a.noteLimit('acc_1', { text: 'You\'ve hit your session limit', resetsAt: 5 }), ACCOUNTS_IPC.noteLimit, { id: 'acc_1', text: 'You\'ve hit your session limit', resetsAt: 5 }],
      [() => a.clearLimit('acc_1'), ACCOUNTS_IPC.clearLimit, { id: 'acc_1' }],
      [() => a.launchAccount('codex', 'acc_1'), ACCOUNTS_IPC.launchAccount, { agent: 'codex', accountId: 'acc_1' }],
      [() => a.switchAccount({ terminalId: 't1', targetId: 'acc_1', shellType: 'cmd', fresh: true }), ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: 'acc_1', shellType: 'cmd', fresh: true }],
      [() => a.agySwitch({ terminalId: 't1', targetId: 'g1', shellType: 'bash', step: 'check', mark: 3 }), ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: 'g1', shellType: 'bash', step: 'check', mark: 3 }],
      [() => a.modelHold({ terminalId: 't1', line: 'codex --model gpt-5.5 resume --last' }), ACCOUNTS_IPC.modelHold, { terminalId: 't1', line: 'codex --model gpt-5.5 resume --last' }],
      [() => a.modelRelease('t1', 'k1'), ACCOUNTS_IPC.modelRelease, { terminalId: 't1', key: 'k1' }],
      [() => a.launchLine({ terminalId: 't1', agent: 'claude', shellType: 'gitbash', command: 'claude', accountId: 'acc_1' }), ACCOUNTS_IPC.launchLine, { terminalId: 't1', agent: 'claude', shellType: 'gitbash', command: 'claude', accountId: 'acc_1' }],
      [() => a.limitLook('t1'), ACCOUNTS_IPC.limitLook, { terminalId: 't1' }],
      [() => a.signInStart({ accountId: 'acc_1', method: 'console' }), ACCOUNTS_IPC.signInStart, { accountId: 'acc_1', method: 'console' }],
      // The session's id wins over any the input carried.
      [() => a.signInInput('s1', { kind: 'code', value: 'c', sessionId: 'other' } as never), ACCOUNTS_IPC.signInInput, { kind: 'code', value: 'c', sessionId: 's1' }],
    ]
    for (const [call, channel, payload] of cases) {
      mockIpcRenderer.invoke.mockClear()
      await call()
      expect(mockIpcRenderer.invoke.mock.calls, channel).toEqual([payload === undefined ? [channel] : [channel, payload]])
    }
    // Every invoke channel main registers has its bridge method; signInProgress and terminalAccount
    // are main → renderer.
    const invoked = new Set(cases.map((c) => c[1]))
    expect(Object.values(ACCOUNTS_IPC).filter((ch) => !invoked.has(ch))).toEqual([ACCOUNTS_IPC.terminalAccount, ACCOUNTS_IPC.switchProgress, ACCOUNTS_IPC.signInState])
  })

  it('passes a sign-in session\'s state to the subscriber, and unsubscribes', async () => {
    const { ACCOUNTS_IPC } = await import('../../src/shared/agentAccounts')
    const cb = vi.fn()
    const off = exposed.accounts.onSignInState(cb)
    const [channel, handler] = mockIpcRenderer.on.mock.calls[0]
    expect(channel).toBe(ACCOUNTS_IPC.signInState)
    const state = { sessionId: 's1', accountId: 'acc_1', agent: 'claude', phase: { kind: 'starting' } }
    handler({}, state)
    expect(cb).toHaveBeenCalledWith(state)
    off()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith(ACCOUNTS_IPC.signInState, handler)
  })

  it('hands main the launch\'s account for its writes only when there is one, so today\'s payloads stay as they were', async () => {
    const t = exposed.termpolis
    const cases: Array<[() => unknown, unknown[], unknown[]]> = [
      [() => t.createTerminal('id1', 'bash', '/tmp', [], true), ['terminal:create', { id: 'id1', shellType: 'bash', cwd: '/tmp', extraPaths: [], claudeHeadroom: true }], []],
      [() => t.createTerminal('id1', 'bash', '/tmp', [], true, 'acc_1'), ['terminal:create', { id: 'id1', shellType: 'bash', cwd: '/tmp', extraPaths: [], claudeHeadroom: true, accountId: 'acc_1' }], []],
      // What the launch watches for usage limits (R6), only when there is one: a plain terminal's payload is as it was.
      [() => t.createTerminal('id1', 'bash', '/tmp', [], true, 'acc_1', 'claude'), ['terminal:create', { id: 'id1', shellType: 'bash', cwd: '/tmp', extraPaths: [], claudeHeadroom: true, accountId: 'acc_1', limitWatch: 'claude' }], []],
      [() => t.createTerminal('id1', 'bash', '/tmp', undefined, false, undefined, true), ['terminal:create', { id: 'id1', shellType: 'bash', cwd: '/tmp', extraPaths: undefined, claudeHeadroom: false, limitWatch: true }], []],
      [() => t.claudeTrustWorkspace('/repo'), ['claude:trust-workspace', { cwd: '/repo' }], []],
      [() => t.claudeTrustWorkspace('/repo', 'acc_1'), ['claude:trust-workspace', { cwd: '/repo', accountId: 'acc_1' }], []],
      // The primer file's gate (R9, R17) reads the account id from this one hop: dropped here, main reads "no account", the default
      // profile, which is connected, and a primer file is written for an account the user did not connect (SAFETY-R3-4).
      [() => t.memoryPreparePrimerFile('q', '/repo', 'acc_1'), ['memory:prepare-primer-file', { query: 'q', cwd: '/repo', accountId: 'acc_1' }], []],
      [() => t.memoryPreparePrimerFile('q', '/repo'), ['memory:prepare-primer-file', { query: 'q', cwd: '/repo', accountId: undefined }], []],
      [() => t.memoryPrepareCodexContext('/repo'), ['memory:prepare-codex-context', { cwd: '/repo' }], []],
      [() => t.memoryPrepareCodexContext('/repo', 'acc_1'), ['memory:prepare-codex-context', { cwd: '/repo', accountId: 'acc_1' }], []],
      [() => t.agentRemoveCodexHomeTrust(), ['agents:remove-codex-home-trust'], []],
      [() => t.agentRemoveCodexHomeTrust('acc_1'), ['agents:remove-codex-home-trust', { accountId: 'acc_1' }], []],
    ]
    for (const [call, expected] of cases) {
      mockIpcRenderer.invoke.mockClear()
      await call()
      expect(mockIpcRenderer.invoke.mock.calls).toEqual([expected])
      // Exactly these keys: no accountId key at all when none was given.
      if (expected.length > 1) expect(Object.keys(mockIpcRenderer.invoke.mock.calls[0][1] as object)).toEqual(Object.keys(expected[1] as object))
    }
  })

  it("hands main the relay's calls with their arguments as they are, in order (AUTORELAY)", async () => {
    const t = exposed.termpolis
    const cases: Array<[() => unknown, unknown[]]> = [
      [() => t.relayReady!('acc_1'), ['relay:ready', 'acc_1']],
      [() => t.relayReady!(), ['relay:ready', undefined]],
      [() => t.relayReady!('acc_1', 'term-1'), ['relay:ready', 'acc_1', 'term-1']],
      [() => t.relayReady!(undefined, 'term-1'), ['relay:ready', undefined, 'term-1']],
      [() => t.relayBusy!('t1'), ['relay:busy', 't1']],
      [() => t.relayPrepare!('t1', 'mem-1', 'sid-old', 5), ['relay:prepare', 't1', 'mem-1', 'sid-old', 5]],
      [() => t.relayReceipt!('t1', 'n1'), ['relay:receipt', 't1', 'n1']],
      [() => t.relayCancel!('t1', 'not-now'), ['relay:cancel', 't1', 'not-now']],
      [() => t.relayKeep!('t1', 'n1'), ['relay:keep', 't1', 'n1']],
    ]
    for (const [call, expected] of cases) {
      mockIpcRenderer.invoke.mockClear()
      await call()
      expect(mockIpcRenderer.invoke.mock.calls).toEqual([expected])
    }
  })

  it("passes main's context trigger to the subscriber as it is, and unsubscribes (AUTORELAY)", () => {
    const cb = vi.fn()
    mockIpcRenderer.on.mockClear()
    mockIpcRenderer.removeListener.mockClear()
    const off = exposed.termpolis.onRelayContext!(cb)
    const [channel, handler] = mockIpcRenderer.on.mock.calls[0]
    expect(channel).toBe('relay:context')
    const p = { terminalId: 't1', sessionId: 'sid-1', context: 120_000 }
    handler({}, p)
    expect(cb.mock.calls).toEqual([[p]])
    off()
    expect(mockIpcRenderer.removeListener.mock.calls).toEqual([['relay:context', handler]])
  })

  it('a Model menu pick goes to main, and a refusal of it reaches the subscriber until it unsubscribes (v1.64.6)', async () => {
    mockIpcRenderer.invoke.mockClear()
    await exposed.termpolis.routerPickModel!({ terminalId: 't1', model: 'sonnet' })
    expect(mockIpcRenderer.invoke.mock.calls).toEqual([['router:pick-model', { terminalId: 't1', model: 'sonnet' }]])
    const cb = vi.fn()
    mockIpcRenderer.on.mockClear()
    mockIpcRenderer.removeListener.mockClear()
    const off = exposed.termpolis.onRouterPinRefused!(cb)
    const [channel, handler] = mockIpcRenderer.on.mock.calls[0]
    expect(channel).toBe('router:pin-refused')
    handler({}, { terminalId: 't1', model: 'sonnet' })
    expect(cb.mock.calls).toEqual([[{ terminalId: 't1', model: 'sonnet' }]])
    off()
    expect(mockIpcRenderer.removeListener.mock.calls).toEqual([['router:pin-refused', handler]])
  })

  it("passes a switch's progress to the subscriber, and unsubscribes", async () => {
    const { ACCOUNTS_IPC } = await import('../../src/shared/agentAccounts')
    const cb = vi.fn()
    mockIpcRenderer.on.mockClear()
    const off = exposed.accounts.onSwitchProgress(cb)
    const [channel, handler] = mockIpcRenderer.on.mock.calls[0]
    expect(channel).toBe(ACCOUNTS_IPC.switchProgress)
    handler({}, { terminalId: 't1', step: 'typing' })
    expect(cb).toHaveBeenCalledWith({ terminalId: 't1', step: 'typing' })
    off()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith(ACCOUNTS_IPC.switchProgress, handler)
  })

  it("passes a terminal's account to the subscriber, and unsubscribes", async () => {
    const { ACCOUNTS_IPC } = await import('../../src/shared/agentAccounts')
    const cb = vi.fn()
    mockIpcRenderer.on.mockClear()
    const off = exposed.accounts.onTerminalAccount(cb)
    const [channel, handler] = mockIpcRenderer.on.mock.calls[0]
    expect(channel).toBe(ACCOUNTS_IPC.terminalAccount)
    handler({}, { terminalId: 't1', accountId: null, byHand: true })
    expect(cb).toHaveBeenCalledWith({ terminalId: 't1', accountId: null, byHand: true })
    off()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith(ACCOUNTS_IPC.terminalAccount, handler)
  })
})

describe('preload — workflow orchestrator bridge', () => {
  it('listWorkflows invokes workflow:list with the cwd', async () => {
    await exposed.termpolis.listWorkflows('/proj')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workflow:list', { cwd: '/proj' })
  })

  it('readWorkflow invokes workflow:read with cwd + id', async () => {
    await exposed.termpolis.readWorkflow('/proj', 'wf1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workflow:read', { cwd: '/proj', id: 'wf1' })
  })

  it('saveWorkflow invokes workflow:save with cwd + workflow', async () => {
    const wf = { id: 'wf1', name: 'W', steps: [] }
    await exposed.termpolis.saveWorkflow('/proj', wf)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workflow:save', { cwd: '/proj', workflow: wf })
  })

  it('deleteWorkflow invokes workflow:delete with cwd + id', async () => {
    await exposed.termpolis.deleteWorkflow('/proj', 'wf1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workflow:delete', { cwd: '/proj', id: 'wf1' })
  })

  it('runWorkflow invokes workflow:run with cwd + id', async () => {
    await exposed.termpolis.runWorkflow('/proj', 'wf1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workflow:run', { cwd: '/proj', id: 'wf1' })
  })

  it('cancelWorkflow invokes workflow:cancel with the runId', async () => {
    await exposed.termpolis.cancelWorkflow('run-42')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('workflow:cancel', { runId: 'run-42' })
  })

  it('onWorkflowRunEvent registers a listener, forwards events, and returns a working cleanup', () => {
    const cb = vi.fn()
    const cleanup = exposed.termpolis.onWorkflowRunEvent(cb)
    // The listener is registered on the run-event channel.
    expect(mockIpcRenderer.on).toHaveBeenCalledWith('workflow:run-event', expect.any(Function))
    // The registered handler forwards the event payload (dropping the ipc event arg) to cb.
    const handler = mockIpcRenderer.on.mock.calls.find(c => c[0] === 'workflow:run-event')![1] as Function
    const evt = { runId: 'r', kind: 'run-started' }
    handler({}, evt)
    expect(cb).toHaveBeenCalledWith(evt)
    // Cleanup removes exactly that handler.
    expect(typeof cleanup).toBe('function')
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('workflow:run-event', handler)
  })

  it('world bridge methods invoke the world channels with { root }', async () => {
    const api = exposed.termpolis
    await api.worldGet('C:/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:get', { root: 'C:/repo' })
    await api.worldCompile('C:/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:compile', { root: 'C:/repo' })
    await api.worldRelayout('C:/repo')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:relayout', { root: 'C:/repo' })
    await api.worldAnnotate('k', 'b1', 'text')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:annotate', { key: 'k', itemId: 'b1', text: 'text' })
    await api.worldSettingsGet()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:settings-get')
    await api.worldSettingsSet({ worldLabelling: false })
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:settings-set', { worldLabelling: false })
    await api.worldHandCamera(true)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:hand-camera', { on: true })
    await api.worldHandCamera(false)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:hand-camera', { on: false })
    const req = { askId: 'a1', root: 'C:/repo', question: 'Q', selection: [], cameraRegion: [], summary: '' }
    await api.worldAsk(req)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:ask', req)
    await api.worldAskCancel('a1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:ask-cancel', { askId: 'a1' })
    await api.worldDesignDraft('A shop')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:design-draft', { description: 'A shop' })
    await api.worldDesignRefine('design:d1', 'Add a cache', 'Q: a')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('world:design-refine', { key: 'design:d1', message: 'Add a cache', summary: 'Q: a' })
  })

  it('world source bridge methods invoke the Lumopolis home channels', async () => {
    const api = exposed.termpolis
    const calls: [() => Promise<unknown>, string, unknown?][] = [
      [() => api.worldDesignDraft('A shop', 'draft:t1'), 'world:design-draft', { description: 'A shop', cancelKey: 'draft:t1' }],
      [() => api.worldDesignCancel('draft:t1'), 'world:design-cancel', { key: 'draft:t1' }],
      [() => api.worldDesignConfirm('design:d1', 'c7'), 'world:design-confirm', { key: 'design:d1', id: 'c7' }],
      [() => api.worldSourcesList(), 'world:sources-list'],
      [() => api.worldMapProject('C:/repo'), 'world:map-project', { root: 'C:/repo' }],
      [() => api.worldOpenFolder(), 'world:open-folder'],
      [() => api.worldPickFolder(), 'world:pick-folder'],
      [() => api.worldClone('https://x/r', 'main'), 'world:clone', { url: 'https://x/r', ref: 'main' }],
      [() => api.worldClone('https://x/r'), 'world:clone', { url: 'https://x/r' }],
      [() => api.worldClone('https://x/r', undefined, { mode: 'machine' }), 'world:clone', { url: 'https://x/r', access: { mode: 'machine' } }],
      [() => api.worldClone('https://x/r', 'dev', { mode: 'token', value: 'neutral-value-11' }), 'world:clone', { url: 'https://x/r', ref: 'dev', access: { mode: 'token', value: 'neutral-value-11' } }],
      [() => api.worldUpdateSource('kg'), 'world:update-source', { key: 'kg' }],
      [() => api.worldUpdateSource('kg', { mode: 'machine' }), 'world:update-source', { key: 'kg', access: { mode: 'machine' } }],
      [() => api.worldCloneCancel('https://x/r', 'dev'), 'world:clone-cancel', { url: 'https://x/r', ref: 'dev' }],
      [() => api.worldCloneCancel('https://x/r'), 'world:clone-cancel', { url: 'https://x/r' }],
      [() => api.worldUpdateCancel('kg'), 'world:update-cancel', { key: 'kg' }],
      [() => api.worldCompileCancel('C:/r'), 'world:compile-cancel', { root: 'C:/r' }],
      [() => api.worldRemoveSource('design:d1'), 'world:remove-source', { key: 'design:d1' }],
      [() => api.worldTouchSource('kf'), 'world:touch-source', { key: 'kf' }],
      [() => api.worldDesignGet('design:d1'), 'world:design-get', { key: 'design:d1' }],
      [() => api.worldBuildIt({ key: 'design:d1', root: 'C:/b', agent: 'claude', confirmNonEmpty: true }), 'world:build-it', { key: 'design:d1', root: 'C:/b', agent: 'claude', confirmNonEmpty: true }],
      [() => api.worldExportInfo({ root: 'C:/r' }), 'world:export-info', { root: 'C:/r' }],
      [() => api.worldExport({ exportId: 'x1', designKey: 'design:d1', smart: true, proposalId: 'p1' }), 'world:export', { exportId: 'x1', designKey: 'design:d1', smart: true, proposalId: 'p1' }],
      [() => api.worldExport({ exportId: 'x2', root: 'C:/r', smart: false, pageAi: true }), 'world:export', { exportId: 'x2', root: 'C:/r', smart: false, pageAi: true }],
      [() => api.worldExportAiInfo(), 'world:export-ai-info', undefined],
      [() => api.worldExportCancel('x1'), 'world:export-cancel', { exportId: 'x1' }],
      [() => api.worldDocument({ root: 'C:/r', title: 'Shop', picturePng: 'data:image/png;base64,AA==' }), 'world:document', { root: 'C:/r', title: 'Shop', picturePng: 'data:image/png;base64,AA==' }],
      [() => api.worldDocument({ documentId: 'd1', designKey: 'design:a', title: 'Shop' }), 'world:document', { documentId: 'd1', designKey: 'design:a', title: 'Shop' }],
      [() => api.worldDocumentCancel('d1'), 'world:document-cancel', { documentId: 'd1' }],
      [() => api.worldShowFile('C:/x/a.html'), 'world:show-file', { path: 'C:/x/a.html' }],
      [() => api.worldCloudInfo('C:/r'), 'world:cloud-info', { root: 'C:/r' }],
      [() => api.worldCloudOn('aws', true), 'world:cloud-on', { cloud: 'aws', on: true }],
      [() => api.worldCloudChoices({ cloud: 'aws', account: 'a', region: 'r' }), 'world:cloud-choices', { cloud: 'aws', account: 'a', region: 'r' }],
      [() => api.worldCloudRefresh({ root: 'C:/r', cloud: 'azure', account: 's', groups: ['g'] }), 'world:cloud-refresh', { root: 'C:/r', cloud: 'azure', account: 's', groups: ['g'] }],
      [() => api.worldCloudCancel('C:/r'), 'world:cloud-cancel', { root: 'C:/r' }],
      [() => api.worldOpenFile('C:/x/a.html'), 'world:open-file', { path: 'C:/x/a.html' }],
    ]
    for (const [call, channel, args] of calls) {
      await call()
      if (args === undefined) expect(mockIpcRenderer.invoke).toHaveBeenLastCalledWith(channel)
      else expect(mockIpcRenderer.invoke).toHaveBeenLastCalledWith(channel, args)
    }
  })

  it.each([
    ['onWorldProgress', 'world:progress', { root: 'C:/repo', projectKey: 'k', stage: 'layout', pct: 50 }],
    ['onWorldUpdated', 'world:updated', { root: 'C:/repo', projectKey: 'k' }],
    ['onWorldExportProgress', 'world:export-progress', { exportId: 'x1', step: 'index', done: 16, total: 40 }],
  ] as const)('%s forwards %s events and returns a working cleanup', (method, channel, evt) => {
    const cb = vi.fn()
    const cleanup = (exposed.termpolis[method] as (cb: (e: unknown) => void) => () => void)(cb)
    const handler = mockIpcRenderer.on.mock.calls.find(c => c[0] === channel)![1] as Function
    handler({}, evt)
    expect(cb).toHaveBeenCalledWith(evt)
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith(channel, handler)
  })
})

describe('preload: event bridges that only ever fire from main', () => {
  // These three registrars hand main a closure and hand the renderer an unsubscribe.
  // The sweep at the bottom of this file proves they can be CALLED, but never that the
  // closure they registered actually forwards anything — so a handler that dropped its
  // payload, or forwarded the raw IpcRendererEvent instead of the data, would ship
  // green. Each case below registers, fires the handler main would fire, and checks
  // both the payload the renderer sees and that cleanup removes that exact handler.

  it('aiSecurity.onShieldScanFailed forwards the failure, dropping the ipc event arg', () => {
    // Commit Shield fails OPEN: the git op already went through unscanned. This event is
    // the only thing that stops that from also being fail-SILENT, so a handler that
    // swallowed the payload would turn a broken control into an invisible one.
    const cb = vi.fn()
    const cleanup = exposed.aiSecurity.onShieldScanFailed(cb)
    const handler = mockIpcRenderer.on.mock.calls.find(c => c[0] === 'shield:scan-failed')![1] as Function
    const data = { op: 'commit', cwd: '/repo', error: 'scanner crashed' }
    handler({}, data)
    expect(cb).toHaveBeenCalledWith(data)
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('shield:scan-failed', handler)
  })

  it('remote.onStatus forwards the status view and unsubscribes cleanly', () => {
    const cb = vi.fn()
    const cleanup = exposed.remote.onStatus(cb)
    const handler = mockIpcRenderer.on.mock.calls.find(c => c[0] === 'remote:status-changed')![1] as Function
    const status = { running: true, devices: [] }
    handler({}, status)
    expect(cb).toHaveBeenCalledWith(status)
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('remote:status-changed', handler)
  })

  it('remote.onEvent forwards the event and unsubscribes cleanly', () => {
    const cb = vi.fn()
    const cleanup = exposed.remote.onEvent(cb)
    const handler = mockIpcRenderer.on.mock.calls.find(c => c[0] === 'remote:event')![1] as Function
    const evt = { kind: 'paired', deviceId: 'd1' }
    handler({}, evt)
    expect(cb).toHaveBeenCalledWith(evt)
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('remote:event', handler)
  })

  it('linked.onStatus forwards the status view and unsubscribes cleanly', () => {
    const cb = vi.fn()
    const cleanup = exposed.linked.onStatus(cb)
    const handler = mockIpcRenderer.on.mock.calls.find(c => c[0] === 'linked:status-changed')![1] as Function
    const status = { enabled: true, running: true, machines: [] }
    handler({}, status)
    expect(cb).toHaveBeenCalledWith(status)
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('linked:status-changed', handler)
  })

  it('linked.onShow calls back with nothing from main, and unsubscribes cleanly', () => {
    const cb = vi.fn()
    const cleanup = exposed.linked.onShow(cb)
    const handler = mockIpcRenderer.on.mock.calls.find(c => c[0] === 'linked:show')![1] as Function
    handler({}, { anything: 'main might send' })
    expect(cb).toHaveBeenCalledWith()
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('linked:show', handler)
  })

  it('linked.onEvent forwards the event and unsubscribes cleanly', () => {
    const cb = vi.fn()
    const cleanup = exposed.linked.onEvent(cb)
    const handler = mockIpcRenderer.on.mock.calls.find(c => c[0] === 'linked:event')![1] as Function
    const evt = { kind: 'pending', ref: 'device:0011223344556677', phrase: 'a b c d e f g h', suggestedName: 'linux' }
    handler({}, evt)
    expect(cb).toHaveBeenCalledWith(evt)
    cleanup()
    expect(mockIpcRenderer.removeListener).toHaveBeenCalledWith('linked:event', handler)
  })
})

describe('preload: linked machines', () => {
  // Every method is one invoke on one channel with one payload shape, and main reads
  // exactly these field names (linkedHost.ts registerLinkedIpc). A renamed field here
  // would reach main as undefined and be refused as malformed.
  const grants = { run: true, write: false }
  it.each([
    ['status', [], 'linked:status', undefined],
    ['setEnabled', [true], 'linked:set-enabled', { enabled: true }],
    ['createCode', [grants], 'linked:create-code', { grants }],
    ['cancelCode', [], 'linked:cancel-code', undefined],
    ['join', ['termpolis-link:abc', grants], 'linked:join', { code: 'termpolis-link:abc', grants }],
    ['cancelJoin', [], 'linked:cancel-join', undefined],
    ['confirm', ['link:0011223344556677', 'linux'], 'linked:confirm', { ref: 'link:0011223344556677', name: 'linux' }],
    ['rename', ['link:0011223344556677', 'mac'], 'linked:rename', { ref: 'link:0011223344556677', name: 'mac' }],
    ['setGrants', ['device:0011223344556677', grants], 'linked:set-grants', { ref: 'device:0011223344556677', grants }],
    // Only the edit confirm panel's Allow sends it, and main turns edit on for nothing else.
    [
      'setGrants',
      ['device:0011223344556677', { run: true, write: true }, true],
      'linked:set-grants',
      { ref: 'device:0011223344556677', grants: { run: true, write: true }, confirmWrite: true },
    ],
    ['setGrants', ['device:0011223344556677', grants, false], 'linked:set-grants', { ref: 'device:0011223344556677', grants }],
    ['unlink', ['device:0011223344556677'], 'linked:unlink', { ref: 'device:0011223344556677' }],
    ['encryptKeys', [], 'linked:encrypt-keys', undefined],
    ['startOver', [], 'linked:start-over', undefined],
    ['setNotify', [false], 'linked:set-notify', { enabled: false }],
    ['stopJob', ['0123456789ab'], 'linked:stop-job', { id: '0123456789ab' }],
    ['jobLog', [200], 'linked:job-log', { limit: 200 }],
  ])('linked.%s invokes its channel with its payload', async (method, args, channel, payload) => {
    await exposed.linked[method](...args)
    if (payload === undefined) expect(mockIpcRenderer.invoke).toHaveBeenCalledWith(channel)
    else expect(mockIpcRenderer.invoke).toHaveBeenCalledWith(channel, payload)
    expect(mockIpcRenderer.invoke).toHaveBeenCalledTimes(1)
  })
})

describe('preload: the keys under Remote and Linked machines', () => {
  // Both carry no payload: main decides what to seal or set aside, from its own
  // files, never from anything the renderer names.
  it.each([
    ['encryptKeys', 'remote:encrypt-keys'],
    ['startOver', 'remote:start-over'],
  ])('remote.%s invokes %s with nothing else', async (method, channel) => {
    await exposed.remote[method]()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith(channel)
    expect(mockIpcRenderer.invoke.mock.calls.at(-1)).toEqual([channel])
  })

  // 1.60: the desktop half of pairing, and the dangerous switch for phone agents.
  it.each([
    ['confirmDevice', ['dev-1'], 'remote:confirm-device', { deviceId: 'dev-1' }],
    ['setUnattendedAgents', [true], 'remote:set-unattended-agents', { enabled: true }],
    // 1.66: a browser may be paired only once this switch is on.
    ['setAllowBrowser', [true], 'remote:set-allow-browser', { enabled: true }],
    ['beginPairing', ['Desk', undefined, true], 'remote:begin-pairing', { label: 'Desk', capabilities: undefined, browser: true }],
  ])('remote.%s invokes its channel with its payload', async (method, args, channel, payload) => {
    await exposed.remote[method as string](...(args as unknown[]))
    expect(mockIpcRenderer.invoke.mock.calls.at(-1)).toEqual([channel, payload])
  })
})

describe('preload IPC surface — every exposed wrapper forwards without throwing', () => {
  // The preload bridge is the renderer's ONLY door to the main process, so every
  // exposed function must be safely invocable: a wrapper that throws in the
  // renderer breaks the feature it fronts (workflow save/run/trust included).
  // This sweep calls each function on every exposed bridge with benign args
  // (ipcRenderer is fully mocked) — a regression that makes any wrapper throw is
  // caught here, and it proves the whole surface is wired end-to-end.
  it('calls every function on every exposed bridge', () => {
    expect(Object.keys(exposed)).toEqual(
      expect.arrayContaining([
        'termpolis', 'windowControls', 'globalEvents', 'swarmAPI',
        'updater', 'safeImport', 'aiSecurity', 'mcpEvents',
      ]),
    )
    const threw: string[] = []
    let called = 0
    for (const [bridgeName, bridge] of Object.entries(exposed)) {
      if (!bridge || typeof bridge !== 'object') continue
      for (const [fnName, val] of Object.entries(bridge as Record<string, unknown>)) {
        if (typeof val !== 'function') continue
        called++
        try {
          const ret = (val as (...a: unknown[]) => unknown)(vi.fn(), 'x', 'y', 1, {})
          // Event registrars return an unsubscribe fn — call it to cover teardown.
          if (typeof ret === 'function') (ret as () => void)()
        } catch (e) {
          threw.push(`${bridgeName}.${fnName}: ${(e as Error).message}`)
        }
      }
    }
    expect(threw).toEqual([])
    expect(called).toBeGreaterThan(120)
  })
})
