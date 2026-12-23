import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { join } from 'path'

// --- Mocks ---

const mockPty = {
  onData: vi.fn(),
  onExit: vi.fn(),
  write: vi.fn(),
  resize: vi.fn(),
  kill: vi.fn(),
  pid: 12345,
}

vi.mock('node-pty', () => ({ spawn: vi.fn(() => mockPty) }))
// A real folder: the fs mock below does not reach terminalManager's own fs import, so the
// integration script is really written (and removed again in afterAll).
const { USER_DATA } = vi.hoisted(() => {
  const base = process.env.RUNNER_TEMP || process.env.TEMP || process.env.TMPDIR || '/tmp'
  return { USER_DATA: `${base}${base.includes('\\') ? '\\' : '/'}termpolis-test-userdata-${process.pid}` }
})
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: (name: string) => (name === 'userData' ? USER_DATA : '') } }))
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal() as any
  // writeFileSync (and the rename that puts its temp file in place) is stubbed so spawning a PowerShell terminal in a unit test does
  // not drop a real integration script into the machine's temp directory.
  return { ...actual, existsSync: vi.fn(() => true), writeFileSync: vi.fn(), renameSync: vi.fn() }
})
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal() as any
  return { ...actual, homedir: () => '/home/testuser' }
})
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal() as any
  return { ...actual, execSync: vi.fn() }
})
// What the OS says runs in a terminal is shellAlone.test.ts's; here, only whose question it gets.
vi.mock('../../src/main/shellAlone', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/shellAlone')>()
  // readConsoleProcessList passes through to the real one unless a test answers it (terminalConsoleList, SHELLFLAKE :425).
  return { ...real, shellAlone: vi.fn(async () => true), inputHolder: vi.fn(async () => ({ shell: true })), readConsoleProcessList: vi.fn(real.readConsoleProcessList) }
})
// The agent proof as it is, its two OS-weighing calls watched: which shell pid terminalManager hands each (the contract proof-13 rests on).
vi.mock('../../src/main/agentProof', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/agentProof')>()
  return { ...real, observeHolder: vi.fn(real.observeHolder), announceClaim: vi.fn(real.announceClaim) }
})

const { existsSync, writeFileSync } = await import('fs')
const { execSync } = await import('child_process')
// The mocked os, as terminalManager sees it. A bare require('os') in a test is Node's own module, not the
// mock, under the node environment.
const { homedir } = await import('os')
const pty = await import('node-pty')

const {
  spawnTerminal,
  killTerminal,
  writeToTerminal,
  resizeTerminal,
  killAll,
  whenTerminalsExit,
  runningShellCount,
  _resetTerminalExitsForTests,
  getTerminalPid,
  getTerminalSize,
  terminalShellAlone,
  terminalConsoleList,
  shellAloneSince,
  computeWindowsPty,
  isShellInForeground,
  terminalLumopolis,
  terminalPromptState,
  terminalShellKind,
  terminalInputHolder,
  terminalBaselineReady,
  noteTerminalWritten,
  announceAgent,
  noteLaunch,
  BASELINE_WAIT_MS,
} = await import('../../src/main/terminalManager')
const { shellAlone, inputHolder, readConsoleProcessList } = await import('../../src/main/shellAlone')
// The record terminalManager writes to: the instance it loaded, taken before test 4's vi.resetModules would hand a fresh one.
const { lastForeignWrite } = await import('../../src/main/shellLine')
const { observeHolder, announceClaim, proofView, TERMINAL_SPAWN_ENV } = await import('../../src/main/agentProof')
type InputHolder = import('../../src/main/shellAlone').InputHolder

afterAll(async () => {
  const { rmSync } = await vi.importActual<typeof import('fs')>('fs')
  rmSync(USER_DATA, { recursive: true, force: true })
})

describe('terminalManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Default: all tools installed (execSync succeeds = tools found)
    vi.mocked(execSync).mockReturnValue(Buffer.from(''))
    vi.mocked(existsSync).mockReturnValue(true)
    // Reset mockPty callbacks for each test
    mockPty.onData.mockReset()
    mockPty.onExit.mockReset()
    mockPty.write.mockReset()
    mockPty.resize.mockReset()
    mockPty.kill.mockReset()
    // killTerminal/killAll end the shell with process.kill(pty.pid), and 12345 is a made-up pid that a REAL process
    // on a CI runner may hold: an unguarded SIGTERM to it can kill a vitest worker or the runner. Nothing real is
    // signalled; a test that spies process.kill itself gets this same spy back.
    vi.spyOn(process, 'kill').mockImplementation(() => true)
  })

  afterEach(() => {
    // Clean up all terminals between tests so the internal map is fresh. Spied again first: a test may have
    // restored process.kill, and killAll still signals each shell's pid.
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    killAll()
    kill.mockRestore()
  })

  // 1. spawnTerminal creates a pty with correct args and stores it
  it('spawnTerminal spawns a pty and stores the process in the map', () => {
    const onData = vi.fn()
    spawnTerminal('t1', '/bin/bash', '/tmp', onData)

    expect(pty.spawn).toHaveBeenCalledWith(
      '/bin/bash',
      ['--rcfile', join(USER_DATA, 'termpolis-bash.rc').replace(/\\/g, '/')],
      expect.objectContaining({
        name: 'xterm-256color',
        cols: 80,
        rows: 24,
      })
    )
    // Terminal is now in the map — pid should be retrievable
    expect(getTerminalPid('t1')).toBe(12345)
  })

  // 2. spawnTerminal falls back to homedir when cwd doesn't exist
  it('spawnTerminal falls back to homedir when cwd does not exist', () => {
    vi.mocked(existsSync).mockReturnValue(false)
    const onData = vi.fn()
    spawnTerminal('t2', '/bin/bash', '/nonexistent/path', onData)

    expect(pty.spawn).toHaveBeenCalledWith(
      '/bin/bash',
      ['--rcfile', join(USER_DATA, 'termpolis-bash.rc').replace(/\\/g, '/')],
      expect.objectContaining({ cwd: homedir() })
    )
  })

  // 3. spawnTerminal passes --login for zsh, its rcfile for bash (which reads the login files for it), empty for others
  it('spawnTerminal hands bash its rcfile in place of --login, and tells the rcfile it is a login shell (HOLD-C R8 H8-5)', () => {
    spawnTerminal('t3a', '/bin/bash', '/tmp', vi.fn())
    expect(pty.spawn).toHaveBeenCalledWith('/bin/bash', ['--rcfile', join(USER_DATA, 'termpolis-bash.rc').replace(/\\/g, '/')], expect.any(Object))
    const env = vi.mocked(pty.spawn).mock.calls[0][2]?.env as Record<string, string>
    expect(env.TERMPOLIS_BASH_LOGIN).toBe('1')
    expect(env.TERMPOLIS_PROMPT_NONCE).toMatch(/^[0-9a-f]{32}$/)
  })

  // The real-shell tests' harness starts its bash with integrationLaunch too (realPtyHarness.test.ts): the two cannot drift apart.
  it('spawnTerminal starts bash with exactly what integrationLaunch builds, its login flag included (HOLD-C R8)', async () => {
    const { integrationLaunch } = await import('../../src/main/shellIntegration')
    spawnTerminal('t3h', '/bin/bash', '/tmp', vi.fn())
    const [, args, opts] = vi.mocked(pty.spawn).mock.calls[0]
    const want = integrationLaunch('bash', ['--login'], join(USER_DATA, 'termpolis-bash.rc'))
    expect(args).toEqual(want.args)
    expect(want.login).toBe(true)
    expect((opts?.env as Record<string, string>).TERMPOLIS_BASH_LOGIN).toBe('1')
  })

  it('spawnTerminal keeps --login, and sets no login flag, for bash started as sh (it reads no rcfile)', () => {
    spawnTerminal('t3s', '/bin/sh', '/tmp', vi.fn())
    const [file, args, opts] = vi.mocked(pty.spawn).mock.calls[0]
    expect(file).toBe('/bin/sh')
    expect(args).not.toContain('--rcfile')
    expect(opts?.env as Record<string, string>).not.toHaveProperty('TERMPOLIS_BASH_LOGIN')
    expect(opts?.env as Record<string, string>).not.toHaveProperty('TERMPOLIS_PROMPT_NONCE')
  })

  it('spawnTerminal passes --login args for zsh', () => {
    spawnTerminal('t3b', '/bin/zsh', '/tmp', vi.fn())
    expect(pty.spawn).toHaveBeenCalledWith('/bin/zsh', ['--login'], expect.any(Object))
  })

  it('spawnTerminal passes empty args for other shells', () => {
    spawnTerminal('t3c', '/bin/tcsh', '/tmp', vi.fn())
    expect(pty.spawn).toHaveBeenCalledWith('/bin/tcsh', [], expect.any(Object))
  })

  it('spawnTerminal hands fish its integration file with --init-command', () => {
    spawnTerminal('t3d', '/usr/bin/fish', '/tmp', vi.fn())
    const [, args] = vi.mocked(pty.spawn).mock.calls[vi.mocked(pty.spawn).mock.calls.length - 1]
    expect(args[0]).toBe('--init-command')
    expect(args[1]).toMatch(/^builtin source '.*termpolis-integration\.fish'$/)
  })

  // --- Shell integration: making the working directory observable ---
  //
  // Without these the git mark is frozen at whatever directory the terminal was
  // launched in, because Windows offers no way to read a live child's cwd.

  it('spawnTerminal dot-sources the integration script for PowerShell', () => {
    spawnTerminal('si1', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '/tmp', vi.fn())
    const args = vi.mocked(pty.spawn).mock.calls[0][1] as string[]
    expect(args[0]).toBe('-NoProfile') // the script runs the profiles, once the nonce is out of the environment (HOLD-C R8 H8-5)
    expect(args[1]).toBe('-NoExit')
    expect(args[2]).toBe('-Command')
    expect(args[3]).toContain('termpolis-shell-integration.ps1')
  })

  it('keeps the integration script in Termpolis\'s data folder, never the temp dir', async () => {
    // PowerShell dot-sourcing a script from %TEMP% is a pattern endpoint security flags.
    const { tmpdir } = await vi.importActual<typeof import('os')>('os')
    const { join } = await vi.importActual<typeof import('path')>('path')
    spawnTerminal('si-dir', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '/tmp', vi.fn())
    const args = vi.mocked(pty.spawn).mock.calls[0][1] as string[]
    expect(args[3]).toBe(`. '${join(USER_DATA, 'termpolis-shell-integration.ps1')}'`)
    expect(args[3]).not.toContain(join(tmpdir(), 'termpolis-shell-integration.ps1'))
  })

  it('spawnTerminal gives bash a prompt hook, and its rcfile in place of --login', () => {
    spawnTerminal('si2', '/bin/bash', '/tmp', vi.fn())
    const call = vi.mocked(pty.spawn).mock.calls[0]
    // --login goes only because the rcfile reads the login files when TERMPOLIS_BASH_LOGIN says so: the profile still loads.
    expect(call[1]).toEqual(['--rcfile', join(USER_DATA, 'termpolis-bash.rc').replace(/\\/g, '/')])
    expect((call[2]?.env as Record<string, string>).TERMPOLIS_BASH_LOGIN).toBe('1')
    expect((call[2]?.env as Record<string, string>).PROMPT_COMMAND).toContain(']7;file://')
  })

  it('spawnTerminal gives cmd a PROMPT carrying the directory', () => {
    spawnTerminal('si3', 'C:\\Windows\\System32\\cmd.exe', '/tmp', vi.fn())
    const env = vi.mocked(pty.spawn).mock.calls[0][2]?.env as Record<string, string>
    expect(env.PROMPT).toContain(']9;9;$p')
  })

  it("spawnTerminal chains onto a caller-supplied PROMPT_COMMAND", () => {
    spawnTerminal('si4', '/bin/bash', '/tmp', vi.fn(), undefined, { PROMPT_COMMAND: 'history -a' })
    const env = vi.mocked(pty.spawn).mock.calls[0][2]?.env as Record<string, string>
    expect(env.PROMPT_COMMAND).toContain(']7;file://')
    expect(env.PROMPT_COMMAND).toContain('history -a')
  })

  describe('SUDO_ASKPASS', () => {
    const own = process.env.SUDO_ASKPASS
    const fs = { mkdir: vi.fn(), write: vi.fn(), chmod: vi.fn(), rename: vi.fn() }
    afterEach(async () => {
      const { installSudoAskpass } = await import('../../src/main/sudoAskpass')
      installSudoAskpass('/unused', 'win32')
      if (own === undefined) delete process.env.SUDO_ASKPASS
      else process.env.SUDO_ASKPASS = own
    })

    it("points sudo -A at Termpolis's password dialog once the helper is installed", async () => {
      const { installSudoAskpass } = await import('../../src/main/sudoAskpass')
      delete process.env.SUDO_ASKPASS
      const helper = installSudoAskpass('/home/testuser/.config/termpolis', 'linux', fs)
      spawnTerminal('sa1', '/bin/bash', '/tmp', vi.fn())
      const env = vi.mocked(pty.spawn).mock.calls[0][2]?.env as Record<string, string>
      expect(env.SUDO_ASKPASS).toBe(helper)
    })

    it('leaves a helper the user chose, and a caller can still override it', async () => {
      const { installSudoAskpass } = await import('../../src/main/sudoAskpass')
      installSudoAskpass('/home/testuser/.config/termpolis', 'linux', fs)
      process.env.SUDO_ASKPASS = '/usr/bin/ksshaskpass'
      spawnTerminal('sa2', '/bin/bash', '/tmp', vi.fn())
      expect((vi.mocked(pty.spawn).mock.calls[0][2]?.env as Record<string, string>).SUDO_ASKPASS).toBe('/usr/bin/ksshaskpass')
      delete process.env.SUDO_ASKPASS
      spawnTerminal('sa3', '/bin/bash', '/tmp', vi.fn(), undefined, { SUDO_ASKPASS: '/x' })
      expect((vi.mocked(pty.spawn).mock.calls[1][2]?.env as Record<string, string>).SUDO_ASKPASS).toBe('/x')
    })

    it('sets nothing where there is no helper (Windows)', () => {
      delete process.env.SUDO_ASKPASS
      spawnTerminal('sa4', '/bin/bash', '/tmp', vi.fn())
      expect((vi.mocked(pty.spawn).mock.calls[0][2]?.env as Record<string, string>).SUDO_ASKPASS).toBeUndefined()
    })
  })

  it('spawnTerminal leaves the spawn untouched when integration is disabled', () => {
    // The escape hatch has to restore the exact previous behaviour, or it is not an
    // escape hatch.
    //
    // PROMPT_COMMAND and PROMPT are cleared for the duration because spawnTerminal spreads
    // process.env into the child. The claim under test is that we inject nothing when
    // integration is off — not that whoever runs the suite happens to have no prompt hook
    // of their own. PROMPT_COMMAND is a standard bash variable, so an inherited one failed
    // this assertion for a reason that had nothing to do with the product.
    //
    // Saved and restored rather than just deleted: the enabled-path test above asserts our
    // marker is CHAINED onto an existing value, and that needs the real environment back.
    const priorEnv = { PROMPT_COMMAND: process.env.PROMPT_COMMAND, PROMPT: process.env.PROMPT }
    delete process.env.PROMPT_COMMAND
    delete process.env.PROMPT
    process.env.TERMPOLIS_DISABLE_SHELL_INTEGRATION = '1'
    try {
      spawnTerminal('si5', '/bin/bash', '/tmp', vi.fn())
      const call = vi.mocked(pty.spawn).mock.calls[0]
      expect(call[1]).toEqual(['--login'])
      expect((call[2]?.env as Record<string, string>).PROMPT_COMMAND).toBeUndefined()
      // No lumopolis either: no exported function, no nonce.
      expect(call[2]?.env as Record<string, string>).not.toHaveProperty('BASH_FUNC_lumopolis%%')
      expect(call[2]?.env as Record<string, string>).not.toHaveProperty('TERMPOLIS_LUMOPOLIS_NONCE')

      vi.mocked(pty.spawn).mockClear()
      spawnTerminal('si6', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '/tmp', vi.fn())
      expect(vi.mocked(pty.spawn).mock.calls[0][1]).toEqual([])

      vi.mocked(pty.spawn).mockClear()
      spawnTerminal('si5-cmd', 'C:\\Windows\\System32\\cmd.exe', '/tmp', vi.fn())
      expect(vi.mocked(pty.spawn).mock.calls[0][1]).toEqual([])
    } finally {
      delete process.env.TERMPOLIS_DISABLE_SHELL_INTEGRATION
      for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  it('spawnTerminal still opens a terminal when the script cannot be written', () => {
    // A locked-down temp directory must cost the git mark, not the terminal.
    vi.mocked(writeFileSync).mockImplementationOnce(() => { throw new Error('EACCES') })
    vi.mocked(existsSync).mockReturnValue(false)
    expect(() => spawnTerminal('si7', 'pwsh', '/tmp', vi.fn())).not.toThrow()
    expect(getTerminalPid('si7')).toBe(12345)
  })

  // 4. spawnTerminal prepends bundled tools dir to PATH when tools are not installed
  it('spawnTerminal prepends bundled tools dir to PATH when tools are missing', async () => {
    // Earlier spawns cache the probe result. Load a fresh module for the missing-tools case.
    vi.resetModules()
    const terminalManager = await import('../../src/main/terminalManager')
    vi.mocked(execSync).mockImplementationOnce(() => { throw new Error('not found') })
    vi.stubEnv('PATH', '/fixture/bin')
    vi.stubEnv('TERMPOLIS_TEST_SHIM_DIR', undefined)

    try {
      await terminalManager.spawnTerminal('t4', '/bin/bash', '/tmp', vi.fn())

      const call = vi.mocked(pty.spawn).mock.calls[0]
      const env = call[2]?.env as Record<string, string>
      const separator = process.platform === 'win32' ? ';' : ':'
      expect(env.PATH.split(separator)[0]).toMatch(/[\\/]tools[\\/][^\\/]+$/)
    } finally {
      terminalManager.killAll()
      vi.unstubAllEnvs()
    }
  })

  // 5. killTerminal calls pty.kill() and process.kill(pid), removes from map
  it('killTerminal kills the pty process and removes it from the map', () => {
    const processKillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    spawnTerminal('t5', '/bin/bash', '/tmp', vi.fn())
    expect(getTerminalPid('t5')).toBe(12345)

    killTerminal('t5')

    expect(mockPty.kill).toHaveBeenCalled()
    expect(processKillSpy).toHaveBeenCalledWith(12345)
    expect(getTerminalPid('t5')).toBeNull()
    processKillSpy.mockRestore()
  })

  it('asks what runs in a terminal of the shell it started there, by its pid', async () => {
    spawnTerminal('alone-1', '/bin/zsh', '/tmp', vi.fn())
    expect(await terminalShellAlone('alone-1')).toBe(true)
    expect(shellAlone).toHaveBeenCalledWith(12345, '/bin/zsh', process.platform, false)
    // A fresh read when the switch asks before a key (HOLD-C R4, H4-2), never one shared from the last moments.
    expect(await terminalShellAlone('alone-1', true)).toBe(true)
    expect(shellAlone).toHaveBeenLastCalledWith(12345, '/bin/zsh', process.platform, true)
  })

  it('has no answer for a terminal it has no process for', async () => {
    expect(await terminalShellAlone('no-such-terminal')).toBeNull()
    expect(shellAlone).not.toHaveBeenCalled()
  })

  it("reads the console list of a terminal's shell fresh, and how many pids are the shell's own (e2e only, SHELLFLAKE :425)", async () => {
    spawnTerminal('clist-1', 'C:\\Windows\\System32\\cmd.exe', '/tmp', vi.fn())
    vi.mocked(readConsoleProcessList).mockResolvedValueOnce([12345, 999])
    expect(await terminalConsoleList('clist-1')).toEqual({ list: [12345, 999], own: 1 })
    expect(readConsoleProcessList).toHaveBeenCalledWith(12345)
    vi.mocked(readConsoleProcessList).mockResolvedValueOnce(null)
    expect(await terminalConsoleList('clist-1')).toEqual({ list: null, own: 1 })
  })

  it('has no console list for a terminal it has no process for', async () => {
    expect(await terminalConsoleList('no-such-terminal')).toBeNull()
    expect(readConsoleProcessList).not.toHaveBeenCalled()
  })

  // HOLD-C R1 F2: the usage-limit look never asks the OS (endpoint security reads a process query on a timer as discovery), but it
  // reads the last answer an ask that something needed got (a switch, the model switch, a submit): with when it was asked, for that
  // terminal's own shell, and only an answer the OS gave.
  it('keeps the OS\'s last answer for the terminal\'s shell, with when it was asked, and gives it only for an ask since the time named', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(5000)
    spawnTerminal('alone-2', '/bin/zsh', '/tmp', vi.fn())
    expect(shellAloneSince('alone-2', 0)).toBeNull()
    vi.mocked(shellAlone).mockResolvedValueOnce(true)
    await terminalShellAlone('alone-2')
    expect(shellAloneSince('alone-2', 5000)).toBe(true)
    expect(shellAloneSince('alone-2', 5001)).toBeNull()
    // "Still running" is kept too; "can't tell" keeps the answer before it.
    now.mockReturnValue(6000)
    vi.mocked(shellAlone).mockResolvedValueOnce(false)
    await terminalShellAlone('alone-2')
    expect(shellAloneSince('alone-2', 5500)).toBe(false)
    now.mockReturnValue(7000)
    vi.mocked(shellAlone).mockResolvedValueOnce(null)
    await terminalShellAlone('alone-2')
    expect(shellAloneSince('alone-2', 5500)).toBe(false)
    expect(shellAloneSince('no-such-terminal', 0)).toBeNull()
    now.mockRestore()
  })

  // HOLD-C R5 H5-1W/U: who holds the terminal's input is asked of the OS for that terminal's own shell, its pts named where the pty has one.
  it('terminalBaselineReady is true at once off Windows: only Windows proves an agent by its console baseline', async () => {
    const was = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    try {
      spawnTerminal('bl-unix', '/bin/zsh', '/tmp', vi.fn())
      expect(await terminalBaselineReady('bl-unix', 5000)).toBe('ready')
      killTerminal('bl-unix')
    } finally {
      Object.defineProperty(process, 'platform', was)
    }
  })

  it('asks the OS who holds the terminal\'s input, for its own shell and pts; null with no such terminal or no pid', async () => {
    spawnTerminal('holder-1', '/bin/zsh', '/tmp', vi.fn())
    vi.mocked(inputHolder).mockClear()
    // Stamped with the proof epoch the ask began at (HOLD-C R8 H8-1): an answer from before a prompt moves no proof on.
    expect(await terminalInputHolder('holder-1')).toEqual({ shell: true, epoch: 0 })
    expect(vi.mocked(inputHolder)).toHaveBeenLastCalledWith(12345, '/bin/zsh', null, process.platform)
    const pts = mockPty as unknown as { ptsName?: string }
    try {
      pts.ptsName = '/dev/pts/7'
      await terminalInputHolder('holder-1')
      expect(vi.mocked(inputHolder)).toHaveBeenLastCalledWith(12345, '/bin/zsh', '/dev/pts/7', process.platform)
      // A pty whose pts can't be read is asked with none (the OS then can't tell on Unix).
      Object.defineProperty(pts, 'ptsName', { configurable: true, get: () => { throw new Error('gone') } })
      await terminalInputHolder('holder-1')
      expect(vi.mocked(inputHolder)).toHaveBeenLastCalledWith(12345, '/bin/zsh', null, process.platform)
    } finally {
      delete pts.ptsName
    }
    vi.mocked(inputHolder).mockClear()
    expect(await terminalInputHolder('no-such-terminal')).toBeNull()
    mockPty.pid = 0
    try {
      expect(await terminalInputHolder('holder-1')).toBeNull()
    } finally {
      mockPty.pid = 12345
    }
    expect(vi.mocked(inputHolder)).not.toHaveBeenCalled()
  })

  it('gives no answer the OS gave for a shell the terminal no longer runs, or one asked before it started', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(5000)
    spawnTerminal('alone-3', '/bin/zsh', '/tmp', vi.fn())
    let answer!: (alone: boolean) => void
    vi.mocked(shellAlone).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const asked = terminalShellAlone('alone-3')
    // The terminal is closed and opened again under the same id while the OS answers: that answer was for the shell before.
    killTerminal('alone-3')
    spawnTerminal('alone-3', '/bin/zsh', '/tmp', vi.fn())
    answer(true)
    await asked
    expect(shellAloneSince('alone-3', 0)).toBeNull()
    killTerminal('alone-3')
    now.mockRestore()
  })

  // 6. killTerminal handles non-existent terminal gracefully
  it('killTerminal does not throw for a non-existent terminal', () => {
    expect(() => killTerminal('nonexistent')).not.toThrow()
  })

  // 7. writeToTerminal calls pty.write() on the correct process
  it('writeToTerminal writes data to the terminal pty', () => {
    spawnTerminal('t7', '/bin/bash', '/tmp', vi.fn())
    writeToTerminal('t7', 'hello\n')
    expect(mockPty.write).toHaveBeenCalledWith('hello\n')
  })

  // 8. writeToTerminal is a no-op for non-existent terminal
  it('writeToTerminal is a no-op for a non-existent terminal', () => {
    expect(() => writeToTerminal('ghost', 'data')).not.toThrow()
    expect(mockPty.write).not.toHaveBeenCalled()
  })

  // 8b. 1.63.4: the chokepoint. Every write but a switch's own is recorded as the last write to the shell's line (shellLine.ts),
  // and a new shell under the id starts with none.
  it('writeToTerminal records every write but a switch\'s own, and a new shell starts with no record', async () => {
    spawnTerminal('t8b', '/bin/bash', '/tmp', vi.fn())
    expect(lastForeignWrite('t8b')).toBeNull()
    writeToTerminal('t8b', 'git com')
    expect(lastForeignWrite('t8b')).toEqual({ at: 0, enter: false })
    // The switch's own Enter goes to the PTY and leaves the record as it was.
    writeToTerminal('t8b', '\r', true)
    expect(mockPty.write).toHaveBeenLastCalledWith('\r')
    expect(lastForeignWrite('t8b')).toEqual({ at: 0, enter: false })
    writeToTerminal('t8b', '\r')
    expect(lastForeignWrite('t8b')).toEqual({ at: 0, enter: true })
    // A terminal's answer to a query is no input to the line.
    writeToTerminal('t8b', '\x1b[12;1R')
    expect(lastForeignWrite('t8b')).toEqual({ at: 0, enter: true })
    spawnTerminal('t8b', '/bin/bash', '/tmp', vi.fn())
    expect(lastForeignWrite('t8b')).toBeNull()
  })

  // 9. resizeTerminal calls pty.resize() with correct args
  it('resizeTerminal resizes the pty with the given cols and rows', () => {
    spawnTerminal('t9', '/bin/bash', '/tmp', vi.fn())
    resizeTerminal('t9', 120, 40)
    expect(mockPty.resize).toHaveBeenCalledWith(120, 40)
  })

  it('getTerminalSize reports the geometry the pty is actually drawing for', () => {
    // node-pty does not update the child's reported cols/rows after a resize, so
    // this is the only record of the grid the bytes were drawn against. The
    // phone emulates against it; guessing punches holes through words.
    spawnTerminal('t9b', '/bin/bash', '/tmp', vi.fn())
    expect(getTerminalSize('t9b')).toEqual({ cols: 80, rows: 24 })
    resizeTerminal('t9b', 148, 41)
    expect(getTerminalSize('t9b')).toEqual({ cols: 148, rows: 41 })
  })

  it('getTerminalSize returns null for a non-existent terminal', () => {
    expect(getTerminalSize('ghost')).toBeNull()
  })

  // 10. killAll kills all spawned terminals
  it('killAll kills every terminal in the map', () => {
    const processKillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    spawnTerminal('ta', '/bin/bash', '/tmp', vi.fn())
    spawnTerminal('tb', '/bin/bash', '/tmp', vi.fn())

    killAll()

    expect(getTerminalPid('ta')).toBeNull()
    expect(getTerminalPid('tb')).toBeNull()
    processKillSpy.mockRestore()
  })

  // 11. getTerminalPid returns pid when terminal exists, null otherwise
  it('getTerminalPid returns pid for existing terminal and null for missing', () => {
    spawnTerminal('t11', '/bin/bash', '/tmp', vi.fn())
    expect(getTerminalPid('t11')).toBe(12345)
    expect(getTerminalPid('missing')).toBeNull()
  })

  // The account switch's evidence that an agent exited on macOS and Linux (§7.2 step 4).
  it('isShellInForeground: the shell back in the PTY\'s foreground on macOS and Linux, nothing on Windows', () => {
    const originalPlatform = process.platform
    const fake = mockPty as any
    spawnTerminal('fg1', '/usr/bin/zsh', '/tmp', vi.fn())
    try {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      fake.process = 'claude'
      expect(isShellInForeground('fg1')).toBe(false)
      fake.process = '/usr/bin/zsh'
      expect(isShellInForeground('fg1')).toBe(true)
      // A login shell's name, as macOS reports it.
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
      fake.process = '-zsh'
      expect(isShellInForeground('fg1')).toBe(true)
      expect(isShellInForeground('missing')).toBeNull()
      Object.defineProperty(fake, 'process', { get: () => { throw new Error('the pty is gone') }, configurable: true })
      expect(isShellInForeground('fg1')).toBeNull()
      Object.defineProperty(fake, 'process', { value: 'zsh', writable: true, configurable: true })
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      expect(isShellInForeground('fg1')).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
      delete fake.process
    }
  })

  // A shell that keeps what it runs in its own process group (PowerShell and Nushell on Unix) is the
  // PTY's foreground process while an agent runs in it, so "the shell is in the foreground" would
  // read as an agent that exited, and a usage limit or a switch would act on the screen of one that
  // is still there. Only a shell with job control (shellAlone.ts) has a foreground that means it.
  it('isShellInForeground: says nothing for a shell that keeps what it runs in its own process group, or a program that is not a shell', () => {
    const originalPlatform = process.platform
    const fake = mockPty as any
    try {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      for (const [id, exe] of [['fgp', '/usr/bin/pwsh'], ['fgn', '/usr/bin/nu'], ['fga', '/usr/local/bin/claude']] as const) {
        spawnTerminal(id, exe, '/tmp', vi.fn())
        fake.process = exe.slice(exe.lastIndexOf('/') + 1)
        expect(isShellInForeground(id)).toBeNull()
      }
      // ...while every shell with job control answers, whatever its path.
      for (const [id, exe] of [['fgb', '/bin/bash'], ['fgs', '/bin/sh'], ['fgd', '/usr/bin/dash'], ['fgf', '/usr/bin/fish'], ['fgk', '/bin/ksh']] as const) {
        spawnTerminal(id, exe, '/tmp', vi.fn())
        fake.process = exe.slice(exe.lastIndexOf('/') + 1)
        expect(isShellInForeground(id)).toBe(true)
        fake.process = 'claude'
        expect(isShellInForeground(id)).toBe(false)
      }
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
      delete fake.process
    }
  })

  // 13. onData callback is wired up correctly
  it('spawnTerminal wires up the onData callback via pty.onData', () => {
    const onData = vi.fn()
    spawnTerminal('t13', '/bin/bash', '/tmp', onData)

    // The first call to mockPty.onData should have received our callback
    expect(mockPty.onData).toHaveBeenCalledTimes(1)
    const registeredCallback = mockPty.onData.mock.calls[0][0]
    // Simulate data arriving
    registeredCallback('some output')
    expect(onData).toHaveBeenCalledWith('some output')
  })

  // 14. onExit callback cleans up the process from the map
  it('onExit callback removes the terminal from the map', () => {
    spawnTerminal('t14', '/bin/bash', '/tmp', vi.fn())
    expect(getTerminalPid('t14')).toBe(12345)

    // Simulate the exit event by invoking the registered onExit callback
    expect(mockPty.onExit).toHaveBeenCalledTimes(1)
    const exitCallback = mockPty.onExit.mock.calls[0][0]
    exitCallback({ exitCode: 0, signal: 0 })

    expect(getTerminalPid('t14')).toBeNull()
  })

  // 15. resizeTerminal is a no-op for non-existent terminal
  it('resizeTerminal does not throw for a non-existent terminal', () => {
    expect(() => resizeTerminal('ghost', 100, 50)).not.toThrow()
    expect(mockPty.resize).not.toHaveBeenCalled()
  })

  // 17. spawnTerminal falls back to homedir when existsSync throws
  it('spawnTerminal falls back to homedir when existsSync throws', () => {
    vi.mocked(existsSync).mockImplementation(() => { throw new Error('EPERM') })
    spawnTerminal('t17', '/bin/bash', '/bad/path', vi.fn())
    const call = vi.mocked(pty.spawn).mock.calls[0]
    expect(call[2]?.cwd).toBe(homedir())
  })

  // 18. spawnTerminal throws a descriptive error when pty.spawn fails
  it('spawnTerminal throws a descriptive error when pty.spawn fails', () => {
    vi.mocked(pty.spawn).mockImplementationOnce(() => {
      throw new Error('posix_spawnp: no such file')
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => spawnTerminal('t18', '/bad/shell', '/tmp', vi.fn())).toThrow(
      /Failed to open terminal/,
    )
    errSpy.mockRestore()
  })

  // 19. spawnTerminal sets BASH_SILENCE_DEPRECATION_WARNING to silence macOS bash warning
  it('spawnTerminal sets BASH_SILENCE_DEPRECATION_WARNING env var', () => {
    spawnTerminal('t19', '/bin/bash', '/tmp', vi.fn())
    const call = vi.mocked(pty.spawn).mock.calls[0]
    const env = call[2]?.env as Record<string, string>
    expect(env?.BASH_SILENCE_DEPRECATION_WARNING).toBe('1')
  })

  it('names the pane in every terminal, over anything the caller passed (v1.55.0 early re-route)', () => {
    spawnTerminal('pane-7', '/bin/bash', '/tmp', vi.fn(), [], { TERMPOLIS_TERMINAL_ID: 'other' })
    const env = vi.mocked(pty.spawn).mock.calls[0][2]?.env as Record<string, string>
    expect(env.TERMPOLIS_TERMINAL_ID).toBe('pane-7')
  })

  it('a pane never inherits the entrypoint of the Claude Code that started Termpolis (the automatic fresh session reads it)', () => {
    const saved = { a: process.env.CLAUDECODE, b: process.env.CLAUDE_CODE_ENTRYPOINT }
    process.env.CLAUDECODE = '1'
    process.env.CLAUDE_CODE_ENTRYPOINT = 'sdk-cli'
    try {
      spawnTerminal('pane-ep', '/bin/bash', '/tmp', vi.fn())
      const env = vi.mocked(pty.spawn).mock.calls[0][2]?.env as Record<string, string>
      expect('CLAUDECODE' in env).toBe(false)
      expect('CLAUDE_CODE_ENTRYPOINT' in env).toBe(false)
    } finally {
      if (saved.a === undefined) delete process.env.CLAUDECODE; else process.env.CLAUDECODE = saved.a
      if (saved.b === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT; else process.env.CLAUDE_CODE_ENTRYPOINT = saved.b
    }
  })

  // 23. spawnTerminal accepts extra PATH entries
  it('spawnTerminal prepends extra paths to PATH env var', () => {
    spawnTerminal('t23', '/bin/bash', '/tmp', vi.fn(), ['/opt/custom/bin'])
    const call = vi.mocked(pty.spawn).mock.calls[0]
    const env = call[2]?.env as Record<string, string>
    expect(env?.PATH || '').toContain('/opt/custom/bin')
  })

  // 24. spawnTerminal honors TERMPOLIS_TEST_SHIM_DIR env var
  it('spawnTerminal prepends TERMPOLIS_TEST_SHIM_DIR to PATH', () => {
    const original = process.env.TERMPOLIS_TEST_SHIM_DIR
    process.env.TERMPOLIS_TEST_SHIM_DIR = '/test/shim'
    spawnTerminal('t24', '/bin/bash', '/tmp', vi.fn())
    const call = vi.mocked(pty.spawn).mock.calls[0]
    const env = call[2]?.env as Record<string, string>
    expect(env?.PATH || '').toContain('/test/shim')
    if (original === undefined) delete process.env.TERMPOLIS_TEST_SHIM_DIR
    else process.env.TERMPOLIS_TEST_SHIM_DIR = original
  })

  // 25. spawnTerminal respects existing OLLAMA_API_BASE env var
  it('spawnTerminal respects existing OLLAMA_API_BASE env var', () => {
    const original = process.env.OLLAMA_API_BASE
    process.env.OLLAMA_API_BASE = 'http://custom-ollama:9999'
    spawnTerminal('t25', '/bin/bash', '/tmp', vi.fn())
    const call = vi.mocked(pty.spawn).mock.calls[0]
    const env = call[2]?.env as Record<string, string>
    expect(env?.OLLAMA_API_BASE).toBe('http://custom-ollama:9999')
    if (original === undefined) delete process.env.OLLAMA_API_BASE
    else process.env.OLLAMA_API_BASE = original
  })

  // ---- Windows PATH composition: the v1.11.4 regression guard ----
  //
  // Before the fix, winSystemPath used `existingPath.includes(p)`, which meant
  // `C:\Windows\System32` was considered already-present whenever the longer
  // `C:\Windows\System32\WindowsPowerShell\v1.0` was on PATH — even though the
  // shorter System32 entry (where cmd.exe and powershell.exe actually live)
  // was NOT. Result on affected systems: `cmd` and `powershell` unresolvable.

  describe('Windows system PATH injection', () => {
    let origPlatform: PropertyDescriptor | undefined
    let origPath: string | undefined

    beforeEach(() => {
      origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
      origPath = process.env.PATH
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true, writable: true })
    })

    afterEach(() => {
      if (origPlatform) Object.defineProperty(process, 'platform', origPlatform)
      if (origPath === undefined) delete process.env.PATH
      else process.env.PATH = origPath
    })

    function getPath(): string {
      const call = vi.mocked(pty.spawn).mock.calls[0]
      return (call[2]?.env as any)?.PATH || ''
    }

    it('injects System32 when PATH only has the PS 1.0 subdirectory (regression)', () => {
      process.env.PATH = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0'
      spawnTerminal('win-reg-1', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      const finalPath = getPath()
      // System32 must appear before the substring-colliding PS 1.0 entry
      expect(finalPath).toContain('C:\\Windows\\System32;')
      // And both should be on PATH
      expect(finalPath).toContain('C:\\Windows\\System32\\WindowsPowerShell\\v1.0')
    })

    it('does not duplicate System32 when it is already on PATH exactly', () => {
      process.env.PATH = 'C:\\Windows\\System32;C:\\Windows'
      spawnTerminal('win-reg-2', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      const finalPath = getPath()
      // The original System32 entry stays; the injector must skip re-adding.
      // Count occurrences of the exact entry surrounded by separator boundaries.
      const segments = finalPath.split(';').map((e: string) =>
        e.replace(/[\\/]+$/, '').toLowerCase(),
      )
      const dupes = segments.filter((e: string) => e === 'c:\\windows\\system32').length
      expect(dupes).toBe(1)
    })

    it('does not duplicate when PATH entry has trailing backslash', () => {
      process.env.PATH = 'C:\\Windows\\System32\\;C:\\Windows\\'
      spawnTerminal('win-reg-3', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      const finalPath = getPath()
      const segments = finalPath.split(';').map((e: string) =>
        e.replace(/[\\/]+$/, '').toLowerCase(),
      )
      expect(segments.filter((e: string) => e === 'c:\\windows\\system32').length).toBe(1)
      expect(segments.filter((e: string) => e === 'c:\\windows').length).toBe(1)
    })

    it('does not duplicate when case differs (Windows PATH is case-insensitive)', () => {
      process.env.PATH = 'c:\\windows\\system32;c:\\windows'
      spawnTerminal('win-reg-4', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      const finalPath = getPath()
      const segments = finalPath.split(';').map((e: string) =>
        e.replace(/[\\/]+$/, '').toLowerCase(),
      )
      expect(segments.filter((e: string) => e === 'c:\\windows\\system32').length).toBe(1)
    })

    it('injects all four system dirs when PATH is empty', () => {
      process.env.PATH = ''
      spawnTerminal('win-reg-5', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      const finalPath = getPath()
      expect(finalPath).toContain('C:\\Windows\\System32')
      expect(finalPath).toContain('C:\\Windows')
      expect(finalPath).toContain('C:\\Windows\\System32\\Wbem')
      expect(finalPath).toContain('C:\\Windows\\System32\\WindowsPowerShell\\v1.0')
    })

    it('does not inject anything on non-Windows platforms', () => {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true, writable: true })
      process.env.PATH = '/usr/bin:/bin'
      spawnTerminal('non-win-1', '/bin/bash', '/tmp', vi.fn())
      const finalPath = getPath()
      expect(finalPath).not.toContain('C:\\Windows\\System32')
    })
  })

  // ---- Git Bash /usr/bin injection — v1.11.10 regression guard ----
  //
  // Symptom: bash-wrapped CLIs (Claude Code's `claude`, gh completion, etc.)
  // fail with "sed: command not found" / "dirname: command not found" inside
  // a Git Bash terminal. Root cause: users whose ~/.bash_profile does not
  // chain to ~/.bashrc end up in a login shell where Git's /usr/bin is not
  // on PATH. Termpolis now injects it up-front so those helpers always work.

  describe('Git Bash /usr/bin injection', () => {
    let origPlatform: PropertyDescriptor | undefined
    let origPath: string | undefined

    beforeEach(() => {
      origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
      origPath = process.env.PATH
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true, writable: true })
    })

    afterEach(() => {
      if (origPlatform) Object.defineProperty(process, 'platform', origPlatform)
      if (origPath === undefined) delete process.env.PATH
      else process.env.PATH = origPath
    })

    function getPath(): string {
      const call = vi.mocked(pty.spawn).mock.calls[0]
      return (call[2]?.env as any)?.PATH || ''
    }

    it('injects Git usr\\bin when launching Git Bash and it is not on PATH', () => {
      process.env.PATH = 'C:\\Windows\\System32;C:\\Windows'
      spawnTerminal('gb-1', 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\tmp', vi.fn())
      expect(getPath()).toContain('C:\\Program Files\\Git\\usr\\bin')
    })

    it('does not duplicate when Git usr\\bin is already on PATH', () => {
      process.env.PATH = 'C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32'
      spawnTerminal('gb-2', 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\tmp', vi.fn())
      const segments = getPath().split(';').map((e: string) =>
        e.replace(/[\\/]+$/, '').toLowerCase(),
      )
      expect(segments.filter((e: string) => e === 'c:\\program files\\git\\usr\\bin').length).toBe(1)
    })

    it('does not inject when launching a non-Git-Bash shell', () => {
      process.env.PATH = 'C:\\Windows\\System32'
      spawnTerminal('gb-3', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      expect(getPath()).not.toContain('\\Git\\usr\\bin')
    })

    it('derives usr\\bin from a non-standard Git install path', () => {
      process.env.PATH = 'C:\\Windows\\System32'
      spawnTerminal('gb-4', 'D:\\tools\\Git\\bin\\bash.exe', 'C:\\tmp', vi.fn())
      expect(getPath()).toContain('D:\\tools\\Git\\usr\\bin')
    })
  })

  // ---- Shell-variant launch smoke: cmd, PS5, PS7, Git Bash ----
  //
  // Task #17 gate. Each of the four Windows-supported shells must spawn
  // with the right args and the right PATH composition. Regressions here
  // mean users see "cmd not found", missing --login behavior, or bash
  // helpers (sed, dirname) disappearing mid-session.

  describe('shell-variant launch smoke (win32)', () => {
    let origPlatform: PropertyDescriptor | undefined
    let origPath: string | undefined

    beforeEach(() => {
      origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
      origPath = process.env.PATH
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true, writable: true })
      process.env.PATH = 'C:\\Windows\\System32'
    })

    afterEach(() => {
      if (origPlatform) Object.defineProperty(process, 'platform', origPlatform)
      if (origPath === undefined) delete process.env.PATH
      else process.env.PATH = origPath
    })

    function lastCall() {
      const calls = vi.mocked(pty.spawn).mock.calls
      return calls[calls.length - 1]
    }

    it('cmd.exe launches loading its lumopolis macro (doskey, file named in the env) with System32 on PATH', () => {
      spawnTerminal('sv-cmd', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      const call = lastCall()
      expect(call[0]).toBe('C:\\Windows\\System32\\cmd.exe')
      expect(call[1]).toEqual(['/k', 'doskey', '/macrofile=%TERMPOLIS_LUMOPOLIS_MACROS%'])
      const env = (call[2]?.env as Record<string, string>)
      expect(env.PATH).toContain('C:\\Windows\\System32')
      expect(env.TERMPOLIS_LUMOPOLIS_MACROS).toMatch(/^".*termpolis-lumopolis\.doskey"$/)
      expect(env.TERMPOLIS_LUMOPOLIS_NONCE).toMatch(/^[0-9a-f]{32}$/)
    })

    it('PowerShell 5 (powershell.exe) launches with shell integration and PS1.0 dir on PATH', () => {
      const ps5 = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
      spawnTerminal('sv-ps5', ps5, 'C:\\tmp', vi.fn())
      const call = lastCall()
      expect(call[0]).toBe(ps5)
      // PowerShell is the one shell with no environment-side prompt hook, so the
      // directory reporter has to be dot-sourced from argv. -NoExit is what keeps the
      // session interactive after the script runs.
      expect(call[1][0]).toBe('-NoProfile')
      expect(call[1][1]).toBe('-NoExit')
      expect(call[1][2]).toBe('-Command')
      expect(call[1][3]).toContain('termpolis-shell-integration.ps1')
      const env = (call[2]?.env as Record<string, string>)
      expect(env.PATH).toContain('C:\\Windows\\System32\\WindowsPowerShell\\v1.0')
    })

    // HOLD-C R4 (H4-3): each integrated shell is given its own nonce, and only a prompt mark carrying it is read as the shell's.
    it('a shell is started with its own prompt nonce, and only a mark that carries it reaches the terminal as one', () => {
      const onData = vi.fn()
      spawnTerminal('sv-pn', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\tmp', onData)
      const env = lastCall()[2]!.env as Record<string, string>
      const nonce = env.TERMPOLIS_PROMPT_NONCE
      expect(nonce).toMatch(/^[0-9a-f]{32}$/)
      const out = mockPty.onData.mock.calls.at(-1)![0]
      out('$ \x1b]7378;' + nonce + '\x07')
      out('\x1b]7378;' + '0'.repeat(32) + '\x07')
      const seen = onData.mock.calls.map((c) => c[0]).join('')
      // Its own mark becomes the verified one; any other is never passed on as a mark.
      expect(seen.startsWith('$ \x1b]7378;' + 'v'.repeat(32) + '\x07')).toBe(true)
      expect(seen).not.toContain('\x1b]7378;' + '0'.repeat(32))
    })

    // HOLD-C R5 (Opus R5 1, H5-2): bash is given the nonce too (R4 gave it none, so its marks were void and no shell key could go out),
    // and cmd's is in its PROMPT, out of the environment. A line is entered only by an accepted mark, never a line feed (HOLD-C R6: ConPTY
    // can bring the line break before a prompt after its mark); cmd's own PROMPT carries its folder.
    it('Git Bash is started with its prompt nonce and a mark that carries it is read as the shell\'s (Opus R5 1); cmd gets none (R7 H7-3)', () => {
      spawnTerminal('sv-pn-bash', 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\tmp', vi.fn())
      const env = lastCall()[2]!.env as Record<string, string>
      const nonce = env.TERMPOLIS_PROMPT_NONCE
      expect(nonce).toMatch(/^[0-9a-f]{32}$/)
      // The rcfile takes the nonce before ~/.bashrc runs (HOLD-C R8 H8-5): PROMPT_COMMAND only keeps it out of the environment.
      expect(env.PROMPT_COMMAND).toContain('builtin unset TERMPOLIS_PROMPT_NONCE')
      expect(env.PROMPT_COMMAND).not.toContain('${TERMPOLIS_PROMPT_NONCE-}')
      expect(lastCall()[1][0]).toBe('--rcfile')
      expect(env.PROMPT_COMMAND).toContain(String.raw`\e]7378;${'$'}{__termpolis_pn}${'$'}{__termpolis_ht}\a`)
      expect(env.PROMPT_COMMAND).not.toContain(nonce)
      expect(terminalShellKind('sv-pn-bash')).toBe('bash')
      expect(terminalPromptState('sv-pn-bash')).toEqual({ marks: 0, entered: false, hooked: false, continuation: false })
      const out = mockPty.onData.mock.calls.at(-1)![0]
      out('R5-ok\x1b]7378;' + nonce + ';H\x07\r\n$ ')
      expect(terminalPromptState('sv-pn-bash')).toEqual({ marks: 1, entered: false, hooked: true, continuation: false })
      out('ls\r\n')
      expect(terminalPromptState('sv-pn-bash')).toEqual({ marks: 1, entered: false, hooked: true, continuation: false })
      out('\x1b]7378;' + nonce + ';C\x07')
      expect(terminalPromptState('sv-pn-bash')).toEqual({ marks: 1, entered: true, hooked: true, continuation: false })
      // A continuation mark (R7 H7-2) is the latest: the shell waits for the rest of a line.
      out('for x in 1; do\r\n> \x1b]7378;' + nonce + ';2\x07')
      expect(terminalPromptState('sv-pn-bash')).toMatchObject({ continuation: true })

      spawnTerminal('sv-pn-cmd', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      const cenv = lastCall()[2]!.env as Record<string, string>
      expect(cenv).not.toHaveProperty('TERMPOLIS_PROMPT_NONCE')
      expect(cenv.PROMPT).not.toContain('7378')
      expect(terminalShellKind('sv-pn-cmd')).toBe('cmd')
      // A terminal it doesn't know, or one with integration off: no state, so no key.
      expect(terminalPromptState('nope')).toBeNull()
      expect(terminalShellKind('nope')).toBeNull()
    })

    // HOLD-C R8 H8-7 (e), Windows soak 46323573837: a launch types its agent only once the prompt's console reading has the shell alone.
    describe('terminalBaselineReady: a launch waits for the console baseline at the prompt', () => {
      const ALONE = { shell: true, pids: [12345], own: 1 }
      const markOf = (nonce: string, suffix = ''): string => `\x1b]7378;${nonce}${suffix}\x07`
      function pwsh(id: string): { out: (s: string) => void; nonce: string } {
        spawnTerminal(id, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\tmp', vi.fn())
        const nonce = (lastCall()[2]!.env as Record<string, string>).TERMPOLIS_PROMPT_NONCE
        return { out: mockPty.onData.mock.calls.at(-1)![0], nonce }
      }
      const tick = () => new Promise<void>((r) => setTimeout(r, 0))

      it('resolves ready once the prompt\'s own reading shows the shell alone, and asks the OS nothing itself', async () => {
        let answer!: (h: unknown) => void
        vi.mocked(inputHolder).mockImplementationOnce(() => new Promise((r) => { answer = r as (h: unknown) => void }))
        const { out, nonce } = pwsh('bl-1')
        vi.mocked(inputHolder).mockClear()
        let done: string | null = null
        void terminalBaselineReady('bl-1', 5000).then((v) => { done = v })
        await new Promise((r) => setTimeout(r, 120))
        expect(done).toBeNull()
        expect(vi.mocked(inputHolder)).not.toHaveBeenCalled()
        out(`PS> ${markOf(nonce, ';H')}`)
        await tick()
        expect(vi.mocked(inputHolder)).toHaveBeenCalledTimes(1)
        await new Promise((r) => setTimeout(r, 120))
        expect(done).toBeNull()
        answer(ALONE)
        await new Promise((r) => setTimeout(r, 120))
        expect(done).toBe('ready')
        expect(vi.mocked(inputHolder)).toHaveBeenCalledTimes(1)
        killTerminal('bl-1')
      })

      it('timeout after its cap where the reading shows more than the shell, or a line was already accepted at the prompt', async () => {
        vi.mocked(inputHolder).mockResolvedValueOnce({ shell: false, pids: [12345, 600], own: 1 })
        const { out, nonce } = pwsh('bl-2')
        out(markOf(nonce, ';H'))
        expect(await terminalBaselineReady('bl-2', 150)).toBe('timeout')
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE)
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-2', 150)).toBe('ready')
        out(markOf(nonce, ';C'))
        expect(await terminalBaselineReady('bl-2', 150)).toBe('timeout')
        killTerminal('bl-2')
      })

      // The launch's own Enter (its flush) written after the prompt came: that prompt is not where the agent's line lands, the next one is.
      it('waits past a write made after the prompt for the next prompt and its reading', async () => {
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE).mockResolvedValueOnce(ALONE)
        const { out, nonce } = pwsh('bl-4')
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-4', 150)).toBe('ready')
        writeToTerminal('bl-4', '\r')
        expect(await terminalBaselineReady('bl-4', 150)).toBe('timeout')
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-4', 150)).toBe('ready')
        killTerminal('bl-4')
      })

      // Windows soak 46326630435 (agy announce 409): on Windows the launch's Enter goes down the direct typing line, written by the pty host
      // and only told to main after (index.ts handleTerminalWrite, written). Uncounted, the wait took the prompt before that Enter for the
      // one the agent's line lands at, and the Enter's own prompt then reset the agent proof.
      it('a write the pty host made itself counts like one main made: it waits past it for the next prompt and its reading', async () => {
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE).mockResolvedValueOnce(ALONE)
        const { out, nonce } = pwsh('bl-5')
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-5', 150)).toBe('ready')
        const writes = mockPty.write.mock.calls.length
        noteTerminalWritten('bl-5', '\r')
        expect(mockPty.write.mock.calls.length).toBe(writes)
        expect(await terminalBaselineReady('bl-5', 150)).toBe('timeout')
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-5', 150)).toBe('ready')
        noteTerminalWritten('no-such-terminal', '\r')
        killTerminal('bl-5')
      })

      it('a Try again after the user typed at the card waits for a prompt printed after the user\'s last key, and its reading', async () => {
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE).mockResolvedValueOnce(ALONE)
        const { out, nonce } = pwsh('bl-6')
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-6', 150)).toBe('ready')
        // The user types a half line, by the direct typing line and by main's: no prompt since, so no reading for it.
        noteTerminalWritten('bl-6', 'd')
        writeToTerminal('bl-6', 'dir')
        expect(await terminalBaselineReady('bl-6', 150)).toBe('timeout')
        // They run it: the shell answers and prints its prompt, read with the shell alone.
        writeToTerminal('bl-6', '\r')
        expect(await terminalBaselineReady('bl-6', 150)).toBe('timeout')
        out(`output\r\nPS> ${markOf(nonce, ';H')}`)
        await tick()
        expect(await terminalBaselineReady('bl-6', 150)).toBe('ready')
        killTerminal('bl-6')
      })

      // OF-6 (GROUPCAP-3 CI-1 47011836744, e2e-windows (2)): the pane's focus report as the user clicks away while an agent starts. On
      // Windows ConPTY turns focus reporting on in every terminal and takes the reports itself, so the shell prints no prompt after one;
      // counted, the prompt after the launch's Enter was stale for good and the launch timed out at its stall card. Every other write
      // still waits for a new prompt: a report with text, an answer-shaped key (Shift+F3), the Enter, a write that is not a string.
      it('a focus report alone, by main or by the pty host, leaves the prompt current; anything else written waits for the next prompt', async () => {
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE).mockResolvedValueOnce(ALONE).mockResolvedValueOnce(ALONE).mockResolvedValueOnce(ALONE)
        // A red must not leak: the terminal and any answer left queued are cleared whatever fails (vitest 4's mockReset puts
        // back the factory's own answer).
        try {
          const { out, nonce } = pwsh('bl-f')
          out(markOf(nonce, ';H'))
          await tick()
          expect(await terminalBaselineReady('bl-f', 150)).toBe('ready')
          mockPty.write.mockClear()
          writeToTerminal('bl-f', '\x1b[O')
          expect(await terminalBaselineReady('bl-f', 150)).toBe('ready')
          writeToTerminal('bl-f', '\x1b[I\x1b[O')
          noteTerminalWritten('bl-f', '\x1b[I')
          noteTerminalWritten('bl-f', '')
          expect(await terminalBaselineReady('bl-f', 150)).toBe('ready')
          // The reports still reach the pty: nothing is withheld, only not counted.
          expect(mockPty.write.mock.calls.map((c) => c[0])).toEqual(['\x1b[O', '\x1b[I\x1b[O'])
          const counted: Array<[(id: string, d: string) => void, string]> = [
            [writeToTerminal, '\x1b[Ols'],
            [noteTerminalWritten, '\x1b[1;2R'],
            [writeToTerminal, '\r'],
          ]
          for (const [write, data] of counted) {
            write('bl-f', data)
            expect(await terminalBaselineReady('bl-f', 150)).toBe('timeout')
            out(markOf(nonce, ';H'))
            await tick()
            expect(await terminalBaselineReady('bl-f', 150)).toBe('ready')
          }
          noteTerminalWritten('bl-f', undefined)
          expect(await terminalBaselineReady('bl-f', 150)).toBe('timeout')
        } finally {
          killTerminal('bl-f')
          vi.mocked(inputHolder).mockReset()
        }
      })

      // OF-6b (SHELLFLAKE, diag soak 47042004569 copy (3,5)): the prompt's one reading came back "cannot tell" (null) and nothing asked
      // again, so the launch timed out at its stall card with the shell sitting at its prompt. A launch's wait now asks again after a
      // null: one ask in flight per terminal, the next only once the last has settled and not sooner than 1 s after the null. The cap
      // stays BASELINE_WAIT_MS: an ask that can't finish before it ends the wait in 'timeout' at the same moment, and its late answer
      // changes nothing and starts nothing. Only a null at the prompt still current is asked again: not after a counted write, an
      // answer that tells, or for a shell spawned since. Fake clocks: the wait is the real 10 s one.
      describe('OF-6b: a reading that cannot tell is asked again within the wait', () => {
        const fake = (): void => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) }
        const step = (ms: number): Promise<void> => vi.advanceTimersByTimeAsync(ms)
        /** inputHolder answers held by the test: `asks` is every ask made, in order, each with its own answer to give (once). */
        function heldAnswers(): { asks: Array<{ at: number; answer: (h: unknown) => void }>; inFlight: () => number; maxInFlight: () => number } {
          const asks: Array<{ at: number; answer: (h: unknown) => void }> = []
          let open = 0
          let most = 0
          vi.mocked(inputHolder).mockImplementation(() => new Promise((resolve) => {
            open++
            most = Math.max(most, open)
            let settled = false
            asks.push({ at: Date.now(), answer: (h) => { if (settled) return; settled = true; open--; resolve(h as Awaited<ReturnType<typeof inputHolder>>) } })
          }))
          return { asks, inFlight: () => open, maxInFlight: () => most }
        }

        it('null, then the shell alone: ready, from a second ask made by the wait', async () => {
          const held = heldAnswers()
          try {
            const { out, nonce } = pwsh('bl-n1')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            expect(held.asks).toHaveLength(1)
            let done: string | null = null
            void terminalBaselineReady('bl-n1').then((v) => { done = v })
            held.asks[0].answer(null)
            await step(2_000)
            expect(held.asks).toHaveLength(2)
            expect(done).toBeNull()
            held.asks[1].answer(ALONE)
            await step(100)
            expect(done).toBe('ready')
            expect(held.asks).toHaveLength(2)
          } finally {
            vi.useRealTimers()
            killTerminal('bl-n1')
            vi.mocked(inputHolder).mockReset()
          }
        })

        it('null every time: asked again, never sooner than 1 s after the null, and the wait still ends at its 10 s cap with timeout', async () => {
          const held = heldAnswers()
          try {
            const { out, nonce } = pwsh('bl-n2')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            let done: string | null = null
            const start = Date.now()
            void terminalBaselineReady('bl-n2').then((v) => { done = v })
            // Each ask answers null at once, as a helper that fails fast would.
            for (let ms = 0; ms < BASELINE_WAIT_MS - 50; ms += 50) {
              for (const a of held.asks) a.answer(null)
              await step(50)
              expect(done).toBeNull()
            }
            await step(100)
            expect(done).toBe('timeout')
            // Each null is answered within 50 ms of its ask, so a 1 s gap gives a re-ask about every 1.05-1.1 s: at least 8 in the 10 s.
            expect(held.asks.length).toBeGreaterThanOrEqual(9)
            for (let i = 1; i < held.asks.length; i++) expect(held.asks[i].at - held.asks[i - 1].at).toBeGreaterThanOrEqual(1_000)
            expect(held.asks.every((a) => a.at < start + BASELINE_WAIT_MS)).toBe(true)
            expect(held.maxInFlight()).toBe(1)
          } finally {
            vi.useRealTimers()
            killTerminal('bl-n2')
            vi.mocked(inputHolder).mockReset()
          }
        })

        it('a re-ask still out when the cap comes: timeout at the cap, and its late answer changes nothing and starts nothing', async () => {
          const held = heldAnswers()
          try {
            const { out, nonce } = pwsh('bl-n5')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            let done: string | null = null
            const start = Date.now()
            void terminalBaselineReady('bl-n5').then((v) => { done = v })
            await step(8_500)
            held.asks[0].answer(null)
            await step(1_200)
            // The re-ask went out about 9.5 s in, with less of the wait left than a helper run takes: asked all the same.
            expect(held.asks).toHaveLength(2)
            expect(done).toBeNull()
            await step(Math.max(0, start + BASELINE_WAIT_MS - Date.now()) + 100)
            expect(done).toBe('timeout')
            held.asks[1].answer(null)
            await step(5_000)
            expect(held.asks).toHaveLength(2)
            expect(done).toBe('timeout')
            expect(held.maxInFlight()).toBe(1)
          } finally {
            vi.useRealTimers()
            killTerminal('bl-n5')
            vi.mocked(inputHolder).mockReset()
          }
        })

        it('a counted write after the null: not asked again, as the shell is no longer at its prompt, and timeout at the cap', async () => {
          const held = heldAnswers()
          try {
            const { out, nonce } = pwsh('bl-n6')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            let done: string | null = null
            void terminalBaselineReady('bl-n6').then((v) => { done = v })
            held.asks[0].answer(null)
            await step(200)
            writeToTerminal('bl-n6', 'x')
            await step(3_000)
            expect(held.asks).toHaveLength(1)
            expect(done).toBeNull()
            await step(7_000)
            expect(done).toBe('timeout')
            expect(held.asks).toHaveLength(1)
          } finally {
            vi.useRealTimers()
            killTerminal('bl-n6')
            vi.mocked(inputHolder).mockReset()
          }
        })

        it('a shell spawned again under the id owes the null of the shell before it nothing: not asked before its own first prompt', async () => {
          const held = heldAnswers()
          try {
            const first = pwsh('bl-n7')
            fake()
            first.out(markOf(first.nonce, ';H'))
            await step(0)
            held.asks[0].answer(null)
            await step(0)
            pwsh('bl-n7')
            let done: string | null = null
            void terminalBaselineReady('bl-n7').then((v) => { done = v })
            await step(3_000)
            expect(held.asks).toHaveLength(1)
            expect(done).toBeNull()
            await step(7_100)
            expect(done).toBe('timeout')
            expect(held.asks).toHaveLength(1)
          } finally {
            vi.useRealTimers()
            killTerminal('bl-n7')
            vi.mocked(inputHolder).mockReset()
          }
        })

        it('an answer that tells (the shell not alone) is not asked again: only a null is', async () => {
          const held = heldAnswers()
          try {
            const { out, nonce } = pwsh('bl-n8')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            let done: string | null = null
            void terminalBaselineReady('bl-n8').then((v) => { done = v })
            held.asks[0].answer(null)
            await step(1_500)
            expect(held.asks).toHaveLength(2)
            held.asks[1].answer({ shell: true, pids: [12345, 777], own: 1 })
            await step(3_000)
            expect(held.asks).toHaveLength(2)
            // At a verified prompt, still: the launch types without that baseline (typeAnyway).
            await step(1_000)
            expect(done).toBe('ready')
            expect(held.asks).toHaveLength(2)
          } finally {
            vi.useRealTimers()
            killTerminal('bl-n8')
            vi.mocked(inputHolder).mockReset()
          }
        })

        // 2.0.0-rc.10: a launch must open its agent, with or without the reading its proof needs (typeAnyway).
        const SHELL = { shell: true, pids: [12345, 777], own: 1 }
        const waitFrom = (id: string): { done: () => string | null } => {
          let done: string | null = null
          void terminalBaselineReady(id).then((v) => { done = v })
          return { done: () => done }
        }

        it('at a verified prompt, more than the shell on the console: types once it has been there STILL_MS, not after a write or an accepted line', async () => {
          vi.mocked(inputHolder).mockResolvedValue(SHELL)
          try {
            const { out, nonce } = pwsh('bl-a1')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            const first = waitFrom('bl-a1')
            await step(4_900)
            expect(first.done()).toBeNull()
            await step(200)
            expect(first.done()).toBe('ready')
            // The launch's Enter: the prompt before it is not where the command lands.
            writeToTerminal('bl-a1', '\r')
            const second = waitFrom('bl-a1')
            await step(10_100)
            expect(second.done()).toBe('timeout')
            out(markOf(nonce, ';H'))
            await step(0)
            const third = waitFrom('bl-a1')
            await step(4_900)
            expect(third.done()).toBeNull()
            await step(200)
            expect(third.done()).toBe('ready')
            out(markOf(nonce, ';C'))
            const running = waitFrom('bl-a1')
            await step(10_100)
            expect(running.done()).toBe('timeout')
          } finally { vi.useRealTimers(); killTerminal('bl-a1'); vi.mocked(inputHolder).mockReset() }
        })

        it('at a verified prompt, a reading that never comes: waited for READING_PATIENCE_MS from the first prompt, then types', async () => {
          vi.mocked(inputHolder).mockImplementation(() => new Promise(() => {}))
          try {
            const { out, nonce } = pwsh('bl-a2')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            for (let i = 0; i < 2; i++) {
              const w = waitFrom('bl-a2')
              await step(10_100)
              expect(w.done()).toBe('timeout')
            }
            const last = waitFrom('bl-a2')
            await step(9_600)
            expect(last.done()).toBeNull()
            await step(300)
            expect(last.done()).toBe('ready')
          } finally { vi.useRealTimers(); killTerminal('bl-a2'); vi.mocked(inputHolder).mockReset() }
        })

        it('no prompt mark ever: types NO_MARK_MS on, once the shell is still and the OS says it holds the input', async () => {
          vi.mocked(inputHolder).mockResolvedValue(SHELL)
          try {
            fake()
            const { out } = pwsh('bl-a3')
            vi.mocked(inputHolder).mockClear()
            out('PS C:\\> ')
            const early = waitFrom('bl-a3')
            await step(10_050)
            expect(early.done()).toBe('timeout')
            const w = waitFrom('bl-a3')
            await step(9_900)
            expect(w.done()).toBeNull()
            expect(vi.mocked(inputHolder)).not.toHaveBeenCalled()
            await step(150)
            expect(w.done()).toBe('ready')
            // After the launch's Enter it must go still again, and be asked about again.
            writeToTerminal('bl-a3', '\r')
            const next = waitFrom('bl-a3')
            await step(4_900)
            expect(next.done()).toBeNull()
            await step(300)
            expect(next.done()).toBe('ready')
          } finally { vi.useRealTimers(); killTerminal('bl-a3'); vi.mocked(inputHolder).mockReset() }
        })

        it.each([
          ['a program holds the input', 'Load the agent? ', { shell: false, pids: [12345, 600], own: 1 }, null],
          ['the OS cannot tell', 'PS> ', null, null],
          ['nothing to read was printed', '\x1b]0;title\x07\x1b[?25h', SHELL, null],
          ['a half line was typed', 'PS> ', SHELL, 'dir'],
        ])('no prompt mark ever: never types where %s', async (_what, printed, answer, typed) => {
          vi.mocked(inputHolder).mockResolvedValue(answer as never)
          try {
            fake()
            const { out } = pwsh('bl-a4')
            out(printed)
            if (typed) writeToTerminal('bl-a4', typed)
            for (let i = 0; i < 5; i++) {
              const w = waitFrom('bl-a4')
              await step(10_050)
              expect(w.done()).toBe('timeout')
            }
          } finally { vi.useRealTimers(); killTerminal('bl-a4'); vi.mocked(inputHolder).mockReset() }
        })

        const ONE_MORE = { shell: false, pids: [12345, 600], own: 1 }
        it.each([
          ['a prompt, plain', '\r\nme@pc ~ $ ', ONE_MORE, true],
          ['a prompt, coloured, with a title and the cursor shown after it', '\x1b]0;~\x07\x1b[32mme@pc\x1b[0m $ \x1b[?25h', ONE_MORE, true],
          ['a start-up file asking something', 'Start ssh-agent? [y/n] ', ONE_MORE, false],
          ['a start-up file asking for a name', '$ \r\nYour name: ', ONE_MORE, false],
          ['a program at its progress', 'Updating tools: 45%', ONE_MORE, false],
          ['a prompt, but two programs more', 'me@pc ~ $ ', { ...ONE_MORE, pids: [12345, 600, 601] }, false],
        ])('no prompt mark ever, one process more than the shell (exec bash in a .bashrc): %s', async (_what, printed, answer, types) => {
          vi.mocked(inputHolder).mockResolvedValue(answer as never)
          try {
            fake()
            const { out } = pwsh('bl-a5')
            out(printed)
            const ends: Array<string | null> = []
            for (let i = 0; i < 4; i++) {
              const w = waitFrom('bl-a5')
              await step(10_050)
              ends.push(w.done())
            }
            expect(ends.includes('ready')).toBe(types)
          } finally { vi.useRealTimers(); killTerminal('bl-a5'); vi.mocked(inputHolder).mockReset() }
        })

        it('never two asks in flight: a slow ask is waited out, and a prompt meanwhile is owed one ask after it', async () => {
          const held = heldAnswers()
          try {
            const { out, nonce } = pwsh('bl-n3')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            let done: string | null = null
            void terminalBaselineReady('bl-n3').then((v) => { done = v })
            // The first ask hangs past the time a re-ask could start: nothing else is asked while it runs.
            await step(2_000)
            expect(held.asks).toHaveLength(1)
            out(markOf(nonce, ';H'))
            await step(500)
            expect(held.asks).toHaveLength(1)
            held.asks[0].answer(null)
            await step(0)
            // The prompt's owed ask, at once and alone.
            expect(held.asks).toHaveLength(2)
            expect(held.inFlight()).toBe(1)
            held.asks[1].answer(null)
            await step(2_000)
            expect(held.asks).toHaveLength(3)
            held.asks[2].answer(ALONE)
            await step(100)
            expect(done).toBe('ready')
            expect(held.maxInFlight()).toBe(1)
          } finally {
            vi.useRealTimers()
            killTerminal('bl-n3')
            vi.mocked(inputHolder).mockReset()
          }
        })

        it('a late answer from an ask a newer prompt superseded is ignored, the shell alone or null', async () => {
          const held = heldAnswers()
          try {
            const { out, nonce } = pwsh('bl-n4')
            fake()
            out(markOf(nonce, ';H'))
            await step(0)
            let done: string | null = null
            void terminalBaselineReady('bl-n4').then((v) => { done = v })
            out(markOf(nonce, ';H'))
            await step(0)
            // The first prompt's reading, late: the shell alone, but at a prompt that is gone. Not the baseline.
            held.asks[0].answer(ALONE)
            await step(0)
            expect(held.asks).toHaveLength(2)
            await step(300)
            expect(done).toBeNull()
            // The current prompt's own ask answers null and is asked again; the null of a superseded ask asks nothing.
            held.asks[1].answer(null)
            await step(2_000)
            expect(held.asks).toHaveLength(3)
            out(markOf(nonce, ';H'))
            await step(0)
            held.asks[2].answer(null)
            await step(0)
            expect(held.asks).toHaveLength(4)
            held.asks[3].answer(ALONE)
            await step(100)
            expect(done).toBe('ready')
            expect(held.maxInFlight()).toBe(1)
          } finally {
            vi.useRealTimers()
            killTerminal('bl-n4')
            vi.mocked(inputHolder).mockReset()
          }
        })
      })

      // HOLD-C's baseline (v1.63.4 draft protection), the base's way: an answer to a query written through main (as the pane's was before
      // TERMQUERY) after a draft with no Enter leaves the prompt stale and the line's last write the draft. The model's own answer, straight
      // to the pty, is terminalManagerAnswers.test.ts's.
      it('a draft with no Enter, then a query and an answer written through main: still not ready, and the draft is never typed over', async () => {
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE)
        const { out, nonce } = pwsh('bl-q')
        out(`PS> ${markOf(nonce, ';H')}`)
        await tick()
        expect(await terminalBaselineReady('bl-q', 150)).toBe('ready')
        mockPty.write.mockClear()
        writeToTerminal('bl-q', 'git sta')
        out('git sta\x1b[6n')
        writeToTerminal('bl-q', '\x1b[1;12R')
        expect(await terminalBaselineReady('bl-q', 150)).toBe('timeout')
        expect(lastForeignWrite('bl-q')).toMatchObject({ enter: false })
        expect(mockPty.write.mock.calls.map((c) => c[0])).toEqual(['git sta', '\x1b[1;12R'])
        killTerminal('bl-q')
      })

      // agentProof.ts announceClaim refuses the shell's own pid twice over: by name, and (Windows) by the baseline holding it, which holds
      // only because terminalManager weighs the baseline's answer (observeHolder) and the announce (announceClaim) against one pid, the pty's.
      it("the baseline's answer and the announce are weighed against the same shell pid, the pty's own; the shell's pid is never the agent", async () => {
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE).mockResolvedValueOnce({ shell: false, pids: [12345, 600], own: 1 })
        const { out, nonce } = pwsh('bl-pid')
        const spawn = (lastCall()[2]!.env as Record<string, string>)[TERMINAL_SPAWN_ENV]
        vi.mocked(observeHolder).mockClear()
        vi.mocked(announceClaim).mockClear()
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-pid', 150)).toBe('ready')
        out(markOf(nonce, ';C'))
        expect(await announceAgent('bl-pid', spawn, 600)).toBe('ok')
        vi.mocked(inputHolder).mockResolvedValueOnce({ shell: false, pids: [12345, 600], own: 1 })
        expect(await announceAgent('bl-pid', spawn, 12345)).toBe('unproven')
        const observed = vi.mocked(observeHolder).mock.calls.map((c) => c[3])
        const announced = vi.mocked(announceClaim).mock.calls.map((c) => c[3])
        expect(observed.length).toBeGreaterThanOrEqual(2)
        expect(announced).toEqual([12345, 12345])
        expect([...new Set(observed)]).toEqual([12345])
        killTerminal('bl-pid')
      })

      // HOLD-C R8, the blind review of mutant proof-13: a spawn under an id a live terminal still holds (a workflow agent step run again:
      // workflow/adapters.ts ends the step, not its terminal) that fails to start leaves no terminal of its own, so it must leave the live
      // one's agent proof and prompt marks as they were: its prompts still count, its typing still counts, and its agent still announces.
      it('a failed spawn under a live terminal\'s id leaves that terminal its proof and its prompt marks', async () => {
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE).mockResolvedValueOnce({ shell: false, pids: [12345, 600], own: 1 })
        const { out, nonce } = pwsh('bl-re')
        const spawn = (lastCall()[2]!.env as Record<string, string>)[TERMINAL_SPAWN_ENV]
        vi.mocked(pty.spawn).mockImplementationOnce(() => { throw new Error('posix_spawnp: no such file') })
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
        expect(() => spawnTerminal('bl-re', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\tmp', vi.fn())).toThrow(/Failed to open terminal/)
        errSpy.mockRestore()
        // The live terminal's own write, counted on its own marks: only a prompt printed after it is ready.
        writeToTerminal('bl-re', 'dir\r')
        out(`PS> ${markOf(nonce, ';H')}`)
        await tick()
        expect(terminalPromptState('bl-re')?.marks).toBeGreaterThan(0)
        expect(await terminalBaselineReady('bl-re', 150)).toBe('ready')
        out(markOf(nonce, ';C'))
        expect(await announceAgent('bl-re', spawn, 600)).toBe('ok')
        killTerminal('bl-re')
      })

      // HOLD-C R8 backfill: a late mark from a shell gone since, an answer of null, one for a terminal replaced meanwhile, a prompt while a
      // reading is in flight, a reading that fails, and the announce's own refusals.
      it("a mark the shell gone since prints moves nothing: the new spawn's claim stays, and the OS is asked nothing (terminalManager :353)", async () => {
        const old = pwsh('bl-late')
        killTerminal('bl-late')
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE).mockResolvedValueOnce({ shell: false, pids: [12345, 600], own: 1 })
        const { out, nonce } = pwsh('bl-late')
        const spawn = (lastCall()[2]!.env as Record<string, string>)[TERMINAL_SPAWN_ENV]
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-late', 150)).toBe('ready')
        out(markOf(nonce, ';C'))
        expect(await announceAgent('bl-late', spawn, 600)).toBe('ok')
        vi.mocked(inputHolder).mockClear()
        old.out(`PS> ${markOf(old.nonce, ';H')}`)
        await tick()
        expect(vi.mocked(inputHolder)).not.toHaveBeenCalled()
        expect(proofView('bl-late').claims.map((c) => c.pid)).toEqual([600])
        // The new shell's own prompt is what ends the claim.
        out(markOf(nonce, ';H'))
        await tick()
        expect(proofView('bl-late').claims).toEqual([])
        killTerminal('bl-late')
      })

      it('an answer of null is no reading, and a reading that comes back after its terminal was replaced is no baseline for the new one (terminalManager :716, :717)', async () => {
        pwsh('bl-null')
        vi.mocked(inputHolder).mockResolvedValueOnce(null)
        expect(await terminalInputHolder('bl-null')).toBeNull()
        killTerminal('bl-null')

        let answer!: (h: unknown) => void
        vi.mocked(inputHolder).mockImplementationOnce(() => new Promise((r) => { answer = r as (h: unknown) => void }))
        const old = pwsh('bl-swap')
        old.out(markOf(old.nonce, ';H'))
        await tick()
        killTerminal('bl-swap')
        const { out, nonce } = pwsh('bl-swap')
        // The new shell's first prompt (its proof at the epoch the old reading was asked at): its reading is owed behind the old one.
        out(markOf(nonce, ';H'))
        vi.mocked(inputHolder).mockResolvedValueOnce({ shell: false, pids: [12345, 600], own: 1 })
        answer(ALONE)
        await new Promise((r) => setTimeout(r, 20))
        // The old shell's reading had it alone; the new one's shows a program: no baseline.
        expect(await terminalBaselineReady('bl-swap', 150)).toBe('timeout')
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE)
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-swap', 150)).toBe('ready')
        killTerminal('bl-swap')
      })

      it('one reading at a time: a prompt during one is owed another after it, and a terminal gone meanwhile is asked nothing more (terminalManager :729, :736)', async () => {
        let answer!: (h: unknown) => void
        vi.mocked(inputHolder).mockImplementationOnce(() => new Promise((r) => { answer = r as (h: unknown) => void }))
        const { out, nonce } = pwsh('bl-two')
        vi.mocked(inputHolder).mockClear()
        out(markOf(nonce, ';H'))
        await tick()
        out(markOf(nonce, ';H'))
        await tick()
        expect(vi.mocked(inputHolder)).toHaveBeenCalledTimes(1)
        // The first reading was asked before the second prompt, so it is no baseline: the one owed is, with the shell alone.
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE)
        answer({ shell: false, pids: [12345, 600], own: 1 })
        await new Promise((r) => setTimeout(r, 20))
        expect(vi.mocked(inputHolder)).toHaveBeenCalledTimes(2)
        expect(await terminalBaselineReady('bl-two', 150)).toBe('ready')

        // Ended with a reading in flight and another owed: terminalInputHolder answers null for it, and the OS is asked nothing more.
        let late!: (h: unknown) => void
        vi.mocked(inputHolder).mockImplementationOnce(() => new Promise((r) => { late = r as (h: unknown) => void }))
        out(markOf(nonce, ';H'))
        await tick()
        out(markOf(nonce, ';H'))
        await tick()
        expect(vi.mocked(inputHolder)).toHaveBeenCalledTimes(3)
        killTerminal('bl-two')
        late(ALONE)
        await new Promise((r) => setTimeout(r, 20))
        expect(vi.mocked(inputHolder)).toHaveBeenCalledTimes(3)
        expect(await terminalInputHolder('bl-two')).toBeNull()
        expect(vi.mocked(inputHolder)).toHaveBeenCalledTimes(3)
      })

      it('a reading that fails is no baseline, and the next prompt is read again (terminalManager :734)', async () => {
        vi.mocked(inputHolder).mockRejectedValueOnce(new Error('console read failed'))
        const { out, nonce } = pwsh('bl-fail')
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-fail', 150)).toBe('timeout')
        vi.mocked(inputHolder).mockResolvedValueOnce(ALONE)
        out(markOf(nonce, ';H'))
        await tick()
        expect(await terminalBaselineReady('bl-fail', 150)).toBe('ready')
        killTerminal('bl-fail')
      })

      it('announceAgent: no-terminal for no such terminal, a spawn value not its own, or one ended while the OS was asked; unproven for a pid that is no number or a reading that fails (terminalManager :770-:774)', async () => {
        pwsh('bl-ann')
        const spawn = (lastCall()[2]!.env as Record<string, string>)[TERMINAL_SPAWN_ENV]
        vi.mocked(inputHolder).mockClear()
        expect(await announceAgent('bl-nobody', spawn, 600)).toBe('no-terminal')
        expect(await announceAgent('bl-ann', 'not-its-spawn', 600)).toBe('no-terminal')
        expect(await announceAgent('bl-ann', spawn, '600')).toBe('unproven')
        expect(vi.mocked(inputHolder)).not.toHaveBeenCalled()
        vi.mocked(inputHolder).mockRejectedValueOnce(new Error('console read failed'))
        expect(await announceAgent('bl-ann', spawn, 600)).toBe('unproven')
        let answer!: (h: unknown) => void
        vi.mocked(inputHolder).mockImplementationOnce(() => new Promise((r) => { answer = r as (h: unknown) => void }))
        const asked = announceAgent('bl-ann', spawn, 600)
        await tick()
        killTerminal('bl-ann')
        answer({ shell: false, pids: [12345, 600], own: 1 })
        expect(await asked).toBe('no-terminal')
      })

      it('gone for no such terminal and for one that ends while it waits; ready at once for a shell given no nonce (cmd)', async () => {
        expect(await terminalBaselineReady('bl-none')).toBe('gone')
        pwsh('bl-3')
        const waiting = terminalBaselineReady('bl-3', 5000)
        killTerminal('bl-3')
        expect(await waiting).toBe('gone')
        spawnTerminal('bl-cmd', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
        expect(await terminalBaselineReady('bl-cmd', 5000)).toBe('ready')
        killTerminal('bl-cmd')
        expect(BASELINE_WAIT_MS).toBe(10_000)
      })
    })

    it('PowerShell 7 (pwsh.exe) launches with shell integration', () => {
      const ps7 = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
      spawnTerminal('sv-ps7', ps7, 'C:\\tmp', vi.fn())
      const call = lastCall()
      expect(call[0]).toBe(ps7)
      expect(call[1][1]).toBe('-NoExit')
      expect(call[1][3]).toContain('termpolis-shell-integration.ps1')
      const env = (call[2]?.env as Record<string, string>)
      // System32 still injected — pwsh needs it for net/wmi helpers
      expect(env.PATH).toContain('C:\\Windows\\System32')
    })

    it('Git Bash launches as interactive shell (no --login) and injects usr\\bin', () => {
      // Deliberately NOT --login: users with broken .bash_profile->/.bashrc
      // chains would land in a login shell missing /usr/bin. We sidestep
      // that by launching as interactive non-login + injecting usr\\bin.
      // Its rcfile reads ~/.bashrc as bash would have (HOLD-C R8 H8-5), and is told it is no login shell.
      const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe'
      spawnTerminal('sv-gitbash', gitBash, 'C:\\tmp', vi.fn())
      const call = lastCall()
      expect(call[0]).toBe(gitBash)
      expect(call[1]).toEqual(['--rcfile', join(USER_DATA, 'termpolis-bash.rc').replace(/\\/g, '/')])
      const env = (call[2]?.env as Record<string, string>)
      expect(env).not.toHaveProperty('TERMPOLIS_BASH_LOGIN')
      expect(env.PATH).toContain('C:\\Program Files\\Git\\usr\\bin')
      // And System32 stays reachable for win32-native binaries
      expect(env.PATH).toContain('C:\\Windows\\System32')
    })

    // HOLD-C R8 backfill (terminalManager :330): bash started as sh, by a Windows path as by a POSIX one, reads no rcfile, so it is given
    // none and no prompt nonce; the bash.exe beside it is given both.
    it("Git's sh.exe is bash started as sh: no rcfile and no prompt nonce, where bash.exe beside it gets both", () => {
      spawnTerminal('sv-sh', 'C:\\Program Files\\Git\\bin\\sh.exe', 'C:\\tmp', vi.fn())
      const sh = lastCall()
      expect(terminalShellKind('sv-sh')).toBe('bash')
      expect(sh[1]).not.toContain('--rcfile')
      expect(sh[2]?.env as Record<string, string>).not.toHaveProperty('TERMPOLIS_PROMPT_NONCE')
      spawnTerminal('sv-sh-bash', 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\tmp', vi.fn())
      expect(lastCall()[1][0]).toBe('--rcfile')
      expect(lastCall()[2]?.env as Record<string, string>).toHaveProperty('TERMPOLIS_PROMPT_NONCE')
    })

    it('all four shells produce distinct, non-empty PATHs (no cross-contamination)', () => {
      spawnTerminal('sv-a', 'C:\\Windows\\System32\\cmd.exe', 'C:\\tmp', vi.fn())
      spawnTerminal('sv-b', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\tmp', vi.fn())
      spawnTerminal('sv-c', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\tmp', vi.fn())
      spawnTerminal('sv-d', 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\tmp', vi.fn())
      const calls = vi.mocked(pty.spawn).mock.calls.slice(-4)
      for (const c of calls) {
        const env = c[2]?.env as Record<string, string>
        expect(env.PATH.length).toBeGreaterThan(0)
      }
      // Git Bash call should be the only one with usr\\bin on PATH
      const gitBashEnv = calls[3][2]?.env as Record<string, string>
      const cmdEnv = calls[0][2]?.env as Record<string, string>
      expect(gitBashEnv.PATH).toContain('\\Git\\usr\\bin')
      expect(cmdEnv.PATH).not.toContain('\\Git\\usr\\bin')
    })
  })

  // ---- computeWindowsPty: tell xterm.js how the Windows PTY wraps + scrolls ----
  //
  // xterm.js needs to know it is driving a Windows ConPTY so its line-reflow and
  // scrollback heuristics match ConPTY's behavior. Without it, a heavy-redraw TUI
  // (Claude Code's Ink UI) progressively desyncs and the output overlaps the
  // prompt box ("text gets jumbled with the prompt area"). We mirror node-pty's
  // OWN backend decision — ConPTY when the OS build >= 18309, else winpty (see
  // node-pty's windowsPtyAgent._getWindowsBuildNumber) — so the hint we hand
  // xterm matches the pty we actually spawned.
  describe('computeWindowsPty', () => {
    it('returns null off Windows (Unix ptys reflow natively, need no hint)', () => {
      expect(computeWindowsPty('linux', '6.8.0-generic')).toBeNull()
      expect(computeWindowsPty('darwin', '23.5.0')).toBeNull()
    })

    it('reports conpty + the parsed build number on Windows 11', () => {
      expect(computeWindowsPty('win32', '10.0.22631')).toEqual({ backend: 'conpty', buildNumber: 22631 })
    })

    it("treats node-pty's 18309 threshold as conpty (boundary)", () => {
      expect(computeWindowsPty('win32', '10.0.18309')).toEqual({ backend: 'conpty', buildNumber: 18309 })
    })

    it('reports winpty just below the threshold and on older Windows 10', () => {
      expect(computeWindowsPty('win32', '10.0.18308')).toEqual({ backend: 'winpty', buildNumber: 18308 })
      expect(computeWindowsPty('win32', '10.0.17763')).toEqual({ backend: 'winpty', buildNumber: 17763 })
    })

    it('falls back to winpty/0 when the release string has no build (mirrors node-pty)', () => {
      expect(computeWindowsPty('win32', 'weird-release')).toEqual({ backend: 'winpty', buildNumber: 0 })
    })
  })

  // HOLD-C R8 backfill, macOS and Linux: a verified prompt asks the OS nothing there, and the switch's launch is kept as the agent
  // (switchGate.ts proveLaunch, by index.ts's SwitchIO noteLaunch).
  describe('macOS and Linux: prompt marks and the launch claim (noteLaunch)', () => {
    let origPlatform: PropertyDescriptor | undefined
    beforeEach(() => {
      origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true, writable: true })
    })
    afterEach(() => {
      if (origPlatform) Object.defineProperty(process, 'platform', origPlatform)
    })
    const markOf = (nonce: string, suffix = ''): string => `\x1b]7378;${nonce}${suffix}\x07`
    function bash(id: string): { out: (s: string) => void; nonce: string } {
      spawnTerminal(id, '/bin/bash', '/tmp', vi.fn())
      const calls = vi.mocked(pty.spawn).mock.calls
      const nonce = (calls[calls.length - 1][2]!.env as Record<string, string>).TERMPOLIS_PROMPT_NONCE
      return { out: mockPty.onData.mock.calls.at(-1)![0], nonce }
    }
    const START = 'Wed Dec  2 10:00:00 2026'
    const LAUNCHED: InputHolder = {
      shell: false,
      rows: [{ pid: 12345, ppid: 1, pgid: 12345, tpgid: 600, comm: 'bash' }, { pid: 600, ppid: 12345, pgid: 600, tpgid: 600, start: START, comm: 'claude' }],
      child: true,
      leader: 600,
    }

    it('a verified prompt is counted and asks the OS nothing; the launch waits for no baseline (terminalManager :357)', async () => {
      const { out, nonce } = bash('lx-mark')
      expect(nonce).toMatch(/^[0-9a-f]{32}$/)
      vi.mocked(inputHolder).mockClear()
      out(`$ ${markOf(nonce, ';H')}`)
      await new Promise((r) => setTimeout(r, 0))
      expect(terminalPromptState('lx-mark')).toMatchObject({ marks: 1, hooked: true })
      expect(vi.mocked(inputHolder)).not.toHaveBeenCalled()
      expect(await terminalBaselineReady('lx-mark', 150)).toBe('ready')
      killTerminal('lx-mark')
    })

    it('noteLaunch keeps the launched leader as the agent only for an answer stamped since the latest prompt, and none for a terminal that ended (terminalManager :780)', async () => {
      const { out, nonce } = bash('lx-launch')
      vi.mocked(inputHolder).mockResolvedValueOnce(LAUNCHED)
      const h = await terminalInputHolder('lx-launch')
      expect(h?.epoch).toBe(0)
      noteLaunch('lx-launch', h!)
      expect(proofView('lx-launch').claims).toEqual([{ pid: 600, start: START }])
      // A prompt ends it; an answer with no epoch stamped, or one asked before that prompt, is no launch.
      out(`$ ${markOf(nonce, ';H')}`)
      expect(proofView('lx-launch').claims).toEqual([])
      noteLaunch('lx-launch', { ...LAUNCHED })
      noteLaunch('lx-launch', h!)
      expect(proofView('lx-launch').claims).toEqual([])
      vi.mocked(inputHolder).mockResolvedValueOnce(LAUNCHED)
      const fresh = await terminalInputHolder('lx-launch')
      expect(fresh?.epoch).toBe(1)
      noteLaunch('lx-launch', fresh!)
      expect(proofView('lx-launch').claims).toEqual([{ pid: 600, start: START }])
      // Ended: its proof is gone with it, so launchClaim refuses the launch on its own (no throw, no claim), and terminalInputHolder
      // answers null for it without asking the OS.
      killTerminal('lx-launch')
      vi.mocked(inputHolder).mockClear()
      expect(() => noteLaunch('lx-launch', fresh!)).not.toThrow()
      expect(proofView('lx-launch').claims).toEqual([])
      expect(await terminalInputHolder('lx-launch')).toBeNull()
      expect(vi.mocked(inputHolder)).not.toHaveBeenCalled()
    })
  })

  describe('whenTerminalsExit: no shell may outlive the quit', () => {
    // node-pty reports a shell's exit by calling into JS from its own thread. A shell still
    // running when Node tears down either holds the teardown open or exits during it, and then
    // that call throws and aborts the process. The app waits on this before it really quits.
    afterEach(() => { _resetTerminalExitsForTests(); vi.useRealTimers() })
    const exitOf = (n: number) => mockPty.onExit.mock.calls[n][0] as (e: { exitCode: number }) => void

    it('resolves at once with no shell running', async () => {
      _resetTerminalExitsForTests()
      expect(runningShellCount()).toBe(0)
      await expect(whenTerminalsExit()).resolves.toBeUndefined()
    })

    it('waits for every shell to report its exit, even one killAll already let go of', async () => {
      _resetTerminalExitsForTests()
      spawnTerminal('w1', '/bin/bash', '/tmp', vi.fn())
      expect(runningShellCount()).toBe(1)
      killAll() // forgets the terminal, but the shell is not gone until node-pty says so
      expect(getTerminalPid('w1')).toBeNull()
      expect(runningShellCount()).toBe(1)
      let done = false
      const waiting = whenTerminalsExit(60_000).then(() => { done = true })
      await Promise.resolve()
      expect(done).toBe(false)
      exitOf(0)({ exitCode: 0 })
      await waiting
      expect(done).toBe(true)
      expect(runningShellCount()).toBe(0)
    })

    it('SIGKILLs a shell still running half way through, and gives up at the deadline', async () => {
      _resetTerminalExitsForTests()
      vi.useFakeTimers()
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
      try {
        spawnTerminal('w2', '/bin/bash', '/tmp', vi.fn())
        let done = false
        void whenTerminalsExit(2000).then(() => { done = true })
        vi.advanceTimersByTime(999)
        expect(kill).not.toHaveBeenCalledWith(12345, 'SIGKILL')
        vi.advanceTimersByTime(1)
        expect(kill).toHaveBeenCalledWith(12345, 'SIGKILL')
        await vi.advanceTimersByTimeAsync(1000)
        expect(done).toBe(true) // never forever, whatever the shell does
      } finally {
        kill.mockRestore()
      }
    })

    it('a kill that fails, for a shell already gone, does not stop the wait ending', async () => {
      _resetTerminalExitsForTests()
      vi.useFakeTimers()
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw new Error('ESRCH') })
      try {
        spawnTerminal('w3', '/bin/bash', '/tmp', vi.fn())
        let done = false
        void whenTerminalsExit(2000).then(() => { done = true })
        await vi.advanceTimersByTimeAsync(2000)
        expect(done).toBe(true)
      } finally {
        kill.mockRestore()
      }
    })
  })
})


// #29. How each terminal's shell was given lumopolis, and when it started: the sidebar hint asks before it says "or type lumopolis".
describe('terminalLumopolis (#29)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(execSync).mockReturnValue(Buffer.from(''))
    vi.mocked(existsSync).mockReturnValue(true)
    mockPty.onExit.mockReset()
  })

  it('bash has it defined, zsh reports it, and a program that is no shell has none; each with when it started', () => {
    const before = Date.now()
    spawnTerminal('tl-bash', '/bin/bash', '/tmp', vi.fn())
    spawnTerminal('tl-zsh', '/usr/bin/zsh', '/tmp', vi.fn())
    spawnTerminal('tl-nu', '/usr/bin/nu', '/tmp', vi.fn())
    expect(terminalLumopolis('tl-bash')?.way).toBe('defined')
    expect(terminalLumopolis('tl-zsh')?.way).toBe('reports')
    expect(terminalLumopolis('tl-nu')?.way).toBe('none')
    const at = terminalLumopolis('tl-zsh')!.startedAt
    expect(at).toBeGreaterThanOrEqual(before)
    expect(at).toBeLessThanOrEqual(Date.now())
    for (const id of ['tl-bash', 'tl-zsh', 'tl-nu']) killTerminal(id)
  })

  it('every shell has none with integration switched off', () => {
    process.env.TERMPOLIS_DISABLE_SHELL_INTEGRATION = '1'
    try {
      spawnTerminal('tl-off', '/bin/bash', '/tmp', vi.fn())
      expect(terminalLumopolis('tl-off')?.way).toBe('none')
      killTerminal('tl-off')
    } finally { delete process.env.TERMPOLIS_DISABLE_SHELL_INTEGRATION }
  })

  it('is null for a terminal that is not open, or that has exited', () => {
    expect(terminalLumopolis('never')).toBeNull()
    spawnTerminal('tl-exit', '/bin/bash', '/tmp', vi.fn())
    ;(mockPty.onExit.mock.calls[0][0] as (e: { exitCode: number }) => void)({ exitCode: 0 })
    expect(terminalLumopolis('tl-exit')).toBeNull()
  })
})
