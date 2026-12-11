// IMPORT ORDER: the counters first (they patch fs and child_process before the module under test loads).
import { arm, disarm, describeCounts, uninstall } from '../helpers/mainThreadCounters'
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

// shellAlone.ts: whether nothing runs in a terminal but its shell, from the OS. Windows reads the console's process
// list with a small helper script that the proc host runs (procClient, faked here: nothing is forked from main); Unix
// asks ps and pgrep (procClient, faked) for the terminal's foreground process group.

const h = vi.hoisted(() => ({ exec: vi.fn(), ensure: vi.fn(), fork: vi.fn() }))
const HELPER_PATH = 'C:\data\termpolis-console-list.cjs'
vi.mock('../../src/main/procClient', () => ({ execCaptureOffThread: h.exec }))
vi.mock('../../src/main/consoleListHelper', () => ({ ensureConsoleListHelper: h.ensure }))
// The 1.54.4 in-process read (TERMPOLIS_CONSOLE_LIST_INPROC=1): its fork faked, the switch read as it is.
vi.mock('../../src/main/consoleListInProc', async (orig) => ({ ...(await orig<typeof import('../../src/main/consoleListInProc')>()), forkConsoleList: h.fork }))

import { shellAlone, ownConsoleProcesses, hasJobControl, parseConsoleList, primeShellAlone, prepareShellAlone, readConsoleProcessList, consoleListCounters, CONSOLE_LIST_TIMEOUT_MS, CONSOLE_LIST_SHARE_MS, CONSOLE_LIST_KEPT_ENV, _resetShellAloneForTests, inputHolder, parsePsRows } from '../../src/main/shellAlone'

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const SHELL = 100
const HELPER = 900

beforeEach(() => {
  _resetShellAloneForTests() // answers are shared for 1.5 s: one test must not read another's
  h.exec.mockReset()
  h.ensure.mockReset()
  h.ensure.mockResolvedValue(HELPER_PATH)
})
afterAll(() => { uninstall() })

describe('ownConsoleProcesses', () => {
  it.each([
    [POWERSHELL, 1],
    ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 1],
    ['C:\\Windows\\System32\\cmd.exe', 1],
    ['powershell.exe', 1],
    [GIT_BASH, 2],
    ['C:/Program Files/Git/bin/bash.exe', 2],
    ['C:\\Program Files\\Git\\usr\\bin\\bash.exe', 1],
    ['C:\\msys64\\usr\\bin\\zsh.exe', 1],
    // WSL's: the programs it runs are Linux processes, on no console.
    ['C:\\Windows\\System32\\bash.exe', null],
    ['C:\\Windows\\System32\\wsl.exe', null],
    // A bare bash is whichever PATH finds first, WSL's among them.
    ['bash', null],
    ['C:\\tools\\nu.exe', null],
    ['claude', null],
  ])('%s keeps %s', (exe, own) => {
    expect(ownConsoleProcesses(exe)).toBe(own)
  })
})

/** What the console helper prints for a console holding `list` (its own pid, HELPER, among them). */
const printed = (list: unknown, self: number = HELPER) => ({ stdout: JSON.stringify({ self, list }), stderr: '' })

describe('shellAlone on Windows', () => {
  it('reads the console with the helper script, run by the proc host, never forked from main', async () => {
    h.exec.mockResolvedValue(printed([HELPER, SHELL]))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(true)
    expect(h.exec).toHaveBeenCalledTimes(1)
    const [bin, args, opts] = h.exec.mock.calls[0]
    expect(bin).toBe(process.execPath)
    expect(args[0]).toBe(HELPER_PATH)
    expect(args[1]).toBe(String(SHELL))
    // node-pty's own lib folder, from where the package keeps it on disk.
    expect(args[2]).toMatch(new RegExp(`${join('node-pty', 'lib').replace(/\\/g, '\\\\')}$`))
    expect(args).toHaveLength(3)
    // Termpolis run as Node, with the shell's console to read; and the 5 s a console may take.
    expect(opts.env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(opts.timeout).toBe(CONSOLE_LIST_TIMEOUT_MS)
    // OF-6: the proc host answers it from its kept helper (consoleListServer.ts), not a new process per ask.
    expect(opts.consoleList).toBe('ask')
  })

  it('OF-6 kill switch: TERMPOLIS_CONSOLE_LIST_KEPT=0 asks for a one-shot run, as before the kept helper', async () => {
    process.env[CONSOLE_LIST_KEPT_ENV] = '0'
    try {
      h.exec.mockResolvedValue(printed([HELPER, SHELL]))
      expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(true)
      const [, args, opts] = h.exec.mock.calls[0]
      expect(args).toHaveLength(3)
      // Marked 'once', not unmarked: it still goes to the host that serves console asks (procHost.procRouteOf), never to
      // the lowered background host, and that host runs the helper once instead of from its kept helper.
      expect(opts.consoleList).toBe('once')
    } finally {
      delete process.env[CONSOLE_LIST_KEPT_ENV]
    }
  })

  it('does not import child_process any more: the Windows path cannot fork on the main thread', () => {
    const source = readFileSync(join(__dirname, '..', '..', 'src', 'main', 'shellAlone.ts'), 'utf8')
    expect(source).not.toMatch(/child_process/)
    expect(source).not.toMatch(/\bfork\(/)
  })

  it.each([
    ['PowerShell with an agent running', POWERSHELL, [HELPER, 300, SHELL], false],
    ['Git Bash at its prompt', GIT_BASH, [HELPER, 101, SHELL], true],
    ['Git Bash running a program', GIT_BASH, [HELPER, 303, 302, 101, SHELL], false],
  ])('%s', async (_case, exe, list, alone) => {
    h.exec.mockResolvedValue(printed(list))
    expect(await shellAlone(SHELL, exe, 'win32')).toBe(alone)
  })

  it("can't tell for WSL, and asks nothing", async () => {
    expect(await shellAlone(SHELL, 'C:\\Windows\\System32\\wsl.exe', 'win32')).toBeNull()
    expect(h.exec).not.toHaveBeenCalled()
    expect(h.ensure).not.toHaveBeenCalled()
  })

  it.each([
    ['no list', JSON.stringify({ other: 1 })],
    ['a list of other things', JSON.stringify({ self: HELPER, list: ['100'] })],
    ['nothing at all', 'null'],
    ['text that is not JSON', 'Segmentation fault'],
    ['nothing printed', ''],
    ['a list without the shell', JSON.stringify({ self: HELPER, list: [HELPER, 300] })],
  ])("can't tell from a helper that printed %s", async (_case, stdout) => {
    h.exec.mockResolvedValue({ stdout, stderr: '' })
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBeNull()
  })

  it("can't tell when the helper failed or was stopped for taking too long (the host reports an error)", async () => {
    h.exec.mockResolvedValue({ stdout: '', stderr: 'boom', error: { message: 'Command failed', code: 1 } })
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBeNull()
    h.exec.mockResolvedValue({ stdout: '', stderr: '', error: { message: 'timed out', signal: 'SIGTERM', killed: true } })
    expect(await shellAlone(SHELL + 1, POWERSHELL, 'win32')).toBeNull()
  })

  it("can't tell when the proc host is gone (the call is rejected)", async () => {
    h.exec.mockRejectedValue(new Error('proc host exited (code 1) with the call in flight'))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBeNull()
  })

  it("can't tell when the helper script cannot be written, and runs nothing", async () => {
    h.ensure.mockResolvedValue(null)
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBeNull()
    expect(h.exec).not.toHaveBeenCalled()
  })

  it('waits for the answer and never on a timer: no timer is armed while it waits', async () => {
    vi.useFakeTimers()
    try {
      let answer: (v: { stdout: string; stderr: string }) => void = () => {}
      h.exec.mockReturnValue(new Promise((r) => { answer = r }))
      const asked = shellAlone(SHELL, POWERSHELL, 'win32')
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000) // however long it takes, nothing resolves it but the answer
      let settled = false
      void asked.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      answer(printed([HELPER, SHELL]))
      expect(await asked).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the platform it runs on by default', async () => {
    // Neither platform knows an agent's binary for a shell, so neither asks anything.
    expect(await shellAlone(SHELL, 'claude')).toBeNull()
    expect(h.exec).not.toHaveBeenCalled()
  })
})

describe('shellAlone shares one run of the helper between asks made together (key shellAlone:<pid>, 1.5 s)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('a submit and an auto-primer asking at once cost one host exec', async () => {
    h.exec.mockResolvedValue(printed([HELPER, SHELL]))
    const [a, b, c] = await Promise.all([shellAlone(SHELL, POWERSHELL, 'win32'), shellAlone(SHELL, POWERSHELL, 'win32'), shellAlone(SHELL, POWERSHELL, 'win32')])
    expect([a, b, c]).toEqual([true, true, true])
    expect(h.exec).toHaveBeenCalledTimes(1)
  })

  it('a "not alone" answer is kept for 1.5 s, and the next ask after that is a fresh look', async () => {
    h.exec.mockResolvedValue(printed([HELPER, SHELL, 300]))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(false)
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_SHARE_MS - 1)
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(false)
    expect(h.exec).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await shellAlone(SHELL, POWERSHELL, 'win32')
    expect(h.exec).toHaveBeenCalledTimes(2)
  })

  // HOLD-C R4 (H4-2): a key the account switch types is authorized only by an answer taken after the terminal's last output, so its
  // ask is never served from the kept one; the kept one may only veto (the switch asks again before every key).
  it('with the in-process read switched on, every ask (fresh or not) is that read\'s', async () => {
    process.env.TERMPOLIS_CONSOLE_LIST_INPROC = '1'
    try {
      h.fork.mockResolvedValue([SHELL])
      expect(await shellAlone(SHELL, POWERSHELL, 'win32', true)).toBe(true)
      expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(true)
      expect(h.fork).toHaveBeenCalledTimes(2)
      expect(h.exec).not.toHaveBeenCalled()
    } finally {
      delete process.env.TERMPOLIS_CONSOLE_LIST_INPROC
    }
  })

  it('a fresh ask (the switch\'s gate) is a new look even inside the 1.5 s, and sees the agent gone', async () => {
    h.exec.mockResolvedValueOnce(printed([HELPER, SHELL, 300]))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(false)
    h.exec.mockResolvedValueOnce(printed([HELPER, SHELL]))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32', true)).toBe(true)
    expect(h.exec).toHaveBeenCalledTimes(2)
  })

  // HP-6: a kept "alone" outlives the shell going busy again: the model switcher relaunches the agent (or the user
  // starts it by hand), and a submit inside the 1.5 s would read the old "alone" and be refused as "agent exited".
  // Only "not alone" is kept; that one only delays seeing an exit, which the quit loop asks again for.
  it('HP-6: an "alone" answer is never kept: the next ask, even at once, is a fresh look and sees the agent started again', async () => {
    h.exec.mockResolvedValueOnce(printed([HELPER, SHELL]))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(true)
    h.exec.mockResolvedValueOnce(printed([HELPER, SHELL, 4242])) // the agent was started again
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(false)
    expect(h.exec).toHaveBeenCalledTimes(2)
  })

  it('HP-6: nor is a list that does not hold the shell (cannot tell)', async () => {
    h.exec.mockResolvedValueOnce(printed([HELPER, 999]))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBeNull()
    h.exec.mockResolvedValueOnce(printed([HELPER, SHELL]))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(true)
    expect(h.exec).toHaveBeenCalledTimes(2)
  })

  it("keeps the auto-primer's own asks, 2 s apart, as separate looks", async () => {
    h.exec.mockResolvedValue(printed([HELPER, SHELL, 300]))
    for (let i = 0; i < 3; i++) {
      await shellAlone(SHELL, POWERSHELL, 'win32')
      await vi.advanceTimersByTimeAsync(2000)
    }
    expect(h.exec).toHaveBeenCalledTimes(3)
  })

  it('never shares what it could not tell, nor an answer between two terminals', async () => {
    h.exec.mockResolvedValueOnce({ stdout: '', stderr: '', error: { message: 'failed' } })
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBeNull()
    h.exec.mockResolvedValueOnce(printed([HELPER, SHELL]))
    expect(await shellAlone(SHELL, POWERSHELL, 'win32')).toBe(true) // the failure was not replayed
    h.exec.mockResolvedValueOnce(printed([HELPER, SHELL + 5, 300]))
    expect(await shellAlone(SHELL + 5, POWERSHELL, 'win32')).toBe(false) // another terminal: its own look
    expect(h.exec).toHaveBeenCalledTimes(3)
  })
})

// EDR-2: the helper runs from the below-normal proc host. Whether that ever makes it run out of time is counted here,
// so a run can say how many asks it cost and how many came back "cannot tell" because the time ran out.
describe('EDR-2: the console helper\'s runs, failures and timeouts are counted', () => {
  it('counts a run that answered, one that failed, one stopped for taking too long, and one the host never answered', async () => {
    expect(consoleListCounters()).toEqual({ runs: 0, failures: 0, timeouts: 0, missingHelper: 0 })
    h.exec.mockResolvedValueOnce(printed([HELPER, SHELL]))
    await shellAlone(SHELL, POWERSHELL, 'win32')
    expect(consoleListCounters()).toEqual({ runs: 1, failures: 0, timeouts: 0, missingHelper: 0 })
    h.exec.mockResolvedValueOnce({ stdout: '', stderr: 'boom', error: { message: 'Command failed', code: 1 } })
    await shellAlone(SHELL + 1, POWERSHELL, 'win32')
    expect(consoleListCounters()).toEqual({ runs: 2, failures: 1, timeouts: 0, missingHelper: 0 })
    h.exec.mockResolvedValueOnce({ stdout: '', stderr: '', error: { message: 'timed out', signal: 'SIGTERM', killed: true } })
    await shellAlone(SHELL + 2, POWERSHELL, 'win32')
    expect(consoleListCounters()).toEqual({ runs: 3, failures: 2, timeouts: 1, missingHelper: 0 })
    h.exec.mockRejectedValueOnce(new Error('proc host call timed out after 6000ms'))
    await shellAlone(SHELL + 3, POWERSHELL, 'win32')
    expect(consoleListCounters()).toEqual({ runs: 4, failures: 3, timeouts: 2, missingHelper: 0 })
  })

  it('control: no helper (nothing run) counts no run, only a missing helper, and an answer shared between two asks is one run', async () => {
    h.ensure.mockResolvedValueOnce(null)
    await shellAlone(SHELL, POWERSHELL, 'win32')
    h.ensure.mockRejectedValueOnce(new Error('no resources folder'))
    expect(await shellAlone(SHELL + 8, POWERSHELL, 'win32')).toBeNull()
    expect(consoleListCounters()).toEqual({ runs: 0, failures: 0, timeouts: 0, missingHelper: 2 }) // EDR2-2: counted, nothing run
    h.exec.mockResolvedValue(printed([HELPER, SHELL + 9]))
    await Promise.all([shellAlone(SHELL + 9, POWERSHELL, 'win32'), shellAlone(SHELL + 9, POWERSHELL, 'win32')])
    expect(consoleListCounters().runs).toBe(1)
  })

  it('readConsoleProcessList (closing a terminal) is a fresh run each time, counted the same way', async () => {
    h.exec.mockResolvedValue(printed([HELPER, SHELL, 4242]))
    expect(await readConsoleProcessList(SHELL)).toEqual([SHELL, 4242])
    expect(await readConsoleProcessList(SHELL)).toEqual([SHELL, 4242])
    expect(h.exec).toHaveBeenCalledTimes(2)
    expect(consoleListCounters()).toEqual({ runs: 2, failures: 0, timeouts: 0, missingHelper: 0 })
  })
})

describe('shellAlone costs the main thread no process creation (counted)', () => {
  it('ten asks make ten host execs and zero spawns, forks or execFiles of its own', async () => {
    h.exec.mockImplementation(async (_bin: string, args: string[]) => printed([HELPER, Number(args[1])]))
    arm()
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => shellAlone(1000 + i, POWERSHELL, 'win32')))
    const c = disarm()
    expect(answers.every((a) => a === true)).toBe(true)
    expect(h.exec).toHaveBeenCalledTimes(10)
    expect(describeCounts(c)).toBe('')
  })
})

describe('parseConsoleList', () => {
  it('takes the helper out of the list, and reads nothing else as a list', () => {
    expect(parseConsoleList(JSON.stringify({ self: 9, list: [9, 4, 5] }))).toEqual([4, 5])
    expect(parseConsoleList(JSON.stringify({ list: [4, 5] }))).toEqual([4, 5])
    expect(parseConsoleList(JSON.stringify({ self: 9, list: [4.5] }))).toBeNull()
    expect(parseConsoleList('[1,2]')).toBeNull()
    expect(parseConsoleList('')).toBeNull()
  })
})

describe('shellAlone on Unix', () => {
  /** ps's answer for the shell, then pgrep's for the shell's process group. */
  function answers(ps: string, pgrep = '') {
    h.exec.mockImplementation(async (bin: string) => ({ stdout: bin === 'ps' ? ps : pgrep, stderr: '' }))
  }

  it("is the shell alone when the terminal's foreground group is the shell's, and holds only it", async () => {
    answers(`  ${SHELL} /bin/bash\n`, `${SHELL}\n`)
    expect(await shellAlone(SHELL, '/bin/bash', 'linux')).toBe(true)
    expect(h.exec).toHaveBeenCalledWith('ps', ['-o', 'tpgid=', '-o', 'comm=', '-p', String(SHELL)], { timeout: 3000 })
    expect(h.exec).toHaveBeenCalledWith('pgrep', ['-g', String(SHELL)], { timeout: 3000 })
  })

  it("reads macOS's name for a login shell", async () => {
    answers(`${SHELL} -zsh\n`, `${SHELL}\n`)
    expect(await shellAlone(SHELL, '/bin/zsh', 'darwin')).toBe(true)
  })

  it('is not, with a program in the foreground, and asks nothing more', async () => {
    answers(`  250 zsh\n`)
    expect(await shellAlone(SHELL, '/bin/zsh', 'darwin')).toBe(false)
    expect(h.exec).toHaveBeenCalledTimes(1)
  })

  it('is not, with a program in the shell\'s own group (job control off)', async () => {
    answers(`  ${SHELL} bash\n`, `${SHELL}\n250\n`)
    expect(await shellAlone(SHELL, '/usr/bin/bash', 'linux')).toBe(false)
  })

  it.each([
    ['the terminal\'s process is the agent now (exec)', `  ${SHELL} claude\n`, `${SHELL}\n`],
    ['ps found no such process', '', ''],
    ['the terminal has no foreground group', `  -1 bash\n`, ''],
    ['the shell is in no group of its own', `  ${SHELL} bash\n`, '250\n'],
  ])("can't tell where %s", async (_case, ps, pgrep) => {
    answers(ps, pgrep)
    expect(await shellAlone(SHELL, '/bin/bash', 'linux')).toBeNull()
  })

  it("can't tell where asking failed", async () => {
    h.exec.mockRejectedValue(new Error('no proc host'))
    expect(await shellAlone(SHELL, '/bin/bash', 'linux')).toBeNull()
  })

  it.each(['/usr/bin/pwsh', '/opt/homebrew/bin/nu'])("can't tell for %s, which keeps what it runs in its own group, and asks nothing", async (exe) => {
    expect(await shellAlone(SHELL, exe, 'darwin')).toBeNull()
    expect(h.exec).not.toHaveBeenCalled()
  })
})

describe('primeShellAlone', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
  afterEach(() => { Object.defineProperty(process, 'platform', realPlatform) })

  it('on Windows it writes the helper at start-up, once, so the first submit makes no file call', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    await primeShellAlone()
    expect(h.ensure).toHaveBeenCalledTimes(1)
  })

  it('OF-6: on Windows it then has the proc host start its kept helper (a prime: the helper argv with pid 0, nothing read)', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    h.exec.mockResolvedValue({ stdout: '', stderr: '' })
    await primeShellAlone()
    expect(h.exec).toHaveBeenCalledTimes(1)
    const [bin, args, opts] = h.exec.mock.calls[0]
    expect(bin).toBe(process.execPath)
    expect(args[0]).toBe(HELPER_PATH)
    expect(args[1]).toBe('0')
    expect(args[2]).toMatch(new RegExp(`${join('node-pty', 'lib').replace(/\\/g, '\\\\')}$`))
    expect(args).toHaveLength(3)
    expect(opts).toMatchObject({ consoleList: 'prime', timeout: CONSOLE_LIST_TIMEOUT_MS, env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' }) })
  })

  it('OF-6: a prime that fails is let go (the first ask starts the helper), and none is sent without the helper or with the kill switch', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    h.exec.mockRejectedValue(new Error('proc host gone'))
    await expect(primeShellAlone()).resolves.toBeUndefined()
    expect(h.exec).toHaveBeenCalledTimes(1)
    h.exec.mockReset()
    h.ensure.mockResolvedValue(null)
    await primeShellAlone()
    expect(h.exec).not.toHaveBeenCalled()
    h.ensure.mockResolvedValue(HELPER_PATH)
    process.env[CONSOLE_LIST_KEPT_ENV] = '0'
    try {
      await primeShellAlone()
      expect(h.ensure).toHaveBeenCalledTimes(3)
      expect(h.exec).not.toHaveBeenCalled()
    } finally {
      delete process.env[CONSOLE_LIST_KEPT_ENV]
    }
  })

  it('elsewhere it asks for nothing: there is no console to read', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    await primeShellAlone()
    expect(h.ensure).not.toHaveBeenCalled()
    expect(h.exec).not.toHaveBeenCalled()
  })

  it('P5: prepareShellAlone, run at boot before the window loads, writes the helper and starts no process (the prime waits)', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    await expect(prepareShellAlone()).resolves.toBe(HELPER_PATH)
    expect(h.ensure).toHaveBeenCalledTimes(1)
    expect(h.exec).not.toHaveBeenCalled()
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    await expect(prepareShellAlone()).resolves.toBeNull()
    expect(h.ensure).toHaveBeenCalledTimes(1)
    expect(h.exec).not.toHaveBeenCalled()
  })
})

describe('hasJobControl', () => {
  it('is true for the shells that give what they run the terminal, whatever their path', () => {
    for (const exe of ['/bin/bash', '/usr/bin/zsh', '/bin/sh', '/usr/bin/dash', '/usr/bin/fish', '/bin/ksh', 'bash']) expect(hasJobControl(exe)).toBe(true)
  })

  it('is false for PowerShell and Nushell on Unix, which keep what they run in their own group, and for any program that is not a shell', () => {
    for (const exe of ['/usr/bin/pwsh', 'pwsh', '/usr/bin/nu', '/usr/local/bin/claude', '/usr/bin/bashful', '']) expect(hasJobControl(exe)).toBe(false)
  })
})

// HOLD-C R5 H5-1W/U: who holds the terminal's input, as the OS tells it. The gate's authorizer, asked fresh before every key.
describe('inputHolder on Unix: one ps for this terminal\'s tty alone', () => {
  const PS = (rows: string) => h.exec.mockResolvedValue({ stdout: rows, stderr: '' })
  const TTY = '/dev/pts/7'

  it('is the shell where the terminal\'s foreground group is the shell\'s; it asks ps for this tty alone, seven columns in the C locale', async () => {
    PS(`  ${SHELL}     1   ${SHELL}   ${SHELL} Ss+  Sun Nov 29 10:04:05 2026 bash\n`)
    // The foreground group and the whole answer go with it (HOLD-C R8 H8-1, H8-3): the agent's proof reads a pid's row and start.
    expect(await inputHolder(SHELL, '/bin/bash', TTY, 'linux')).toEqual({
      shell: true, fg: SHELL, rows: [{ pid: SHELL, ppid: 1, pgid: SHELL, tpgid: SHELL, start: 'Sun Nov 29 10:04:05 2026', comm: 'bash' }],
    })
    expect(h.exec).toHaveBeenCalledTimes(1)
    expect(h.exec).toHaveBeenCalledWith('ps', ['-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'tpgid=', '-o', 'stat=', '-o', 'lstart=', '-o', 'comm=', '-t', 'pts/7'],
      { timeout: 3000, env: expect.objectContaining({ LC_ALL: 'C' }) })
  })

  it('names the foreground leader: its pid, its program\'s base name, and whether the shell started it', async () => {
    PS(`${SHELL} 1 ${SHELL} 250 Ss -zsh\n250 ${SHELL} 250 250 S+ /usr/local/bin/claude\n251 250 250 250 S+ node\n`)
    expect(await inputHolder(SHELL, '/bin/zsh', 'ttys004', 'darwin')).toMatchObject({ shell: false, leader: 250, comm: 'claude', child: true, group: [250, 251], fg: 250 })
    // A leader the shell did not start (a grandchild's group): not its child.
    PS(`${SHELL} 1 ${SHELL} 300 Ss bash\n300 299 300 300 S+ less\n`)
    expect(await inputHolder(SHELL, '/bin/bash', TTY, 'linux')).toEqual({
      shell: false, leader: 300, comm: 'less', child: false, group: [300], fg: 300,
      rows: [{ pid: SHELL, ppid: 1, pgid: SHELL, tpgid: 300, comm: 'bash' }, { pid: 300, ppid: 299, pgid: 300, tpgid: 300, comm: 'less' }],
    })
    // The foreground group's leader has gone: a program, unnamed.
    PS(`${SHELL} 1 ${SHELL} 400 Ss bash\n401 400 400 400 S+ sleep\n`)
    expect(await inputHolder(SHELL, '/bin/bash', TTY, 'linux')).toMatchObject({ shell: false, group: [401], fg: 400 })
    expect(await inputHolder(SHELL, '/bin/bash', TTY, 'linux')).not.toHaveProperty('leader')
  })

  // OF-46: an agent that has exited but that its shell has not reaped yet is a zombie (state Z) that ps still lists on the
  // terminal, and the terminal's foreground group is still its group until the shell takes the terminal back. It holds
  // nothing: never the named leader, nor in the group, nor a row a pid can be proved by.
  it('never counts a process that has died but is not reaped yet (state Z) as holding the terminal', async () => {
    PS(
      `${SHELL} 1 ${SHELL} 250 Ss Sun Nov 29 09:00:00 2026 -zsh\n` +
        `250 ${SHELL} 250 250 Z Sun Nov 29 10:04:05 2026 claude\n` +
        `251 250 250 250 S+ Sun Nov 29 10:04:06 2026 node\n`,
    )
    const held = await inputHolder(SHELL, '/bin/zsh', 'ttys004', 'darwin')
    expect(held).toEqual({
      shell: false, group: [251], fg: 250,
      rows: [
        { pid: SHELL, ppid: 1, pgid: SHELL, tpgid: 250, start: 'Sun Nov 29 09:00:00 2026', comm: '-zsh' },
        { pid: 251, ppid: 250, pgid: 250, tpgid: 250, start: 'Sun Nov 29 10:04:06 2026', comm: 'node' },
      ],
    })
    expect(h.exec.mock.calls[0][1]).toEqual(['-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'tpgid=', '-o', 'stat=', '-o', 'lstart=', '-o', 'comm=', '-t', 'ttys004'])
    // The whole group dead: a program, unnamed, with no one in it.
    PS(`${SHELL} 1 ${SHELL} 250 Ss Sun Nov 29 09:00:00 2026 -zsh\n250 ${SHELL} 250 250 Z+ Sun Nov 29 10:04:05 2026 <defunct>\n`)
    expect(await inputHolder(SHELL, '/bin/zsh', 'ttys004', 'darwin')).toMatchObject({ shell: false, group: [], fg: 250 })
    expect(await inputHolder(SHELL, '/bin/zsh', 'ttys004', 'darwin')).not.toHaveProperty('leader')
  })

  it.each([
    ['no row for the shell', `250 ${SHELL} 250 250 S+ claude\n`],
    ['the terminal\'s process is another program now (exec)', `${SHELL} 1 ${SHELL} ${SHELL} Ss+ claude\n`],
    ['no foreground group', `${SHELL} 1 ${SHELL} -1 Ss bash\n`],
    ['a zero foreground group', `${SHELL} 1 ${SHELL} 0 Ss bash\n`],
    ['the shell has died itself', `${SHELL} 1 ${SHELL} ${SHELL} Z bash\n`],
    ['ps printed nothing', ''],
  ])("can't tell where %s", async (_case, rows) => {
    PS(rows)
    expect(await inputHolder(SHELL, '/bin/bash', TTY, 'linux')).toBeNull()
  })

  it("can't tell where ps failed, with no tty, or for a shell without job control, and asks nothing for the last two", async () => {
    h.exec.mockRejectedValue(new Error('no proc host'))
    expect(await inputHolder(SHELL, '/bin/bash', TTY, 'linux')).toBeNull()
    h.exec.mockReset()
    expect(await inputHolder(SHELL, '/bin/bash', null, 'linux')).toBeNull()
    expect(await inputHolder(SHELL, '/usr/bin/pwsh', TTY, 'linux')).toBeNull()
    expect(h.exec).not.toHaveBeenCalled()
  })
})

describe('inputHolder on Windows: the console\'s processes, fresh', () => {
  it('is the shell with only its own processes on the console; a program with any other, every pid and the shell\'s count kept', async () => {
    h.exec.mockResolvedValue(printed([HELPER, SHELL]))
    expect(await inputHolder(SHELL, POWERSHELL, null, 'win32')).toEqual({ shell: true, pids: [SHELL], own: 1 })
    _resetShellAloneForTests()
    h.exec.mockResolvedValue(printed([HELPER, SHELL, 4242]))
    expect(await inputHolder(SHELL, POWERSHELL, null, 'win32')).toEqual({ shell: false, pids: [SHELL, 4242], own: 1 })
    // Git Bash keeps two of its own on the console: two is still only the shell.
    _resetShellAloneForTests()
    h.exec.mockResolvedValue(printed([HELPER, SHELL, 101]))
    expect(await inputHolder(SHELL, GIT_BASH, null, 'win32')).toEqual({ shell: true, pids: [SHELL, 101], own: 2 })
  })

  it('never shares an answer: two asks, two reads', async () => {
    h.exec.mockResolvedValue(printed([HELPER, SHELL, 4242]))
    await inputHolder(SHELL, POWERSHELL, null, 'win32')
    await inputHolder(SHELL, POWERSHELL, null, 'win32')
    expect(h.exec).toHaveBeenCalledTimes(2)
  })

  it("can't tell for a shell not known here, a console without the shell, or a failed read", async () => {
    expect(await inputHolder(SHELL, 'C:\\tools\\nu.exe', null, 'win32')).toBeNull()
    expect(h.exec).not.toHaveBeenCalled()
    h.exec.mockResolvedValue(printed([HELPER, 777]))
    expect(await inputHolder(SHELL, POWERSHELL, null, 'win32')).toBeNull()
    h.exec.mockRejectedValue(new Error('host down'))
    expect(await inputHolder(SHELL, POWERSHELL, null, 'win32')).toBeNull()
  })
})

describe('parsePsRows', () => {
  it('reads each six-column row, a program name with spaces whole, and skips what is not a row and a dead row (state Z)', () => {
    expect(parsePsRows('  10  1  10  -1 Ss   bash\nnot a row\n20 10 20 20 S+ Google Chrome Helper \n30 10 20 20 Z <defunct>\n31 10 20 20 Z+ claude\n40 10 40 40 node\n\n')).toEqual([
      { pid: 10, ppid: 1, pgid: 10, tpgid: -1, comm: 'bash' },
      { pid: 20, ppid: 10, pgid: 20, tpgid: 20, comm: 'Google Chrome Helper' },
    ])
  })

  it('reads the start time of a seven-column row (HOLD-C R8 H8-3 (b)), its padded day made one space, the name after it whole', () => {
    expect(parsePsRows('10 1 10 10 S Sun Nov  1 09:04:05 2026 Google Chrome Helper\n11 10 10 10 Ss+ Mon Nov 30 23:59:59 2026 -zsh\n')).toEqual([
      { pid: 10, ppid: 1, pgid: 10, tpgid: 10, start: 'Sun Nov 1 09:04:05 2026', comm: 'Google Chrome Helper' },
      { pid: 11, ppid: 10, pgid: 10, tpgid: 10, start: 'Mon Nov 30 23:59:59 2026', comm: '-zsh' },
    ])
    // A program whose name only looks like a date's start is a name: no start where the row has none.
    expect(parsePsRows('12 1 12 12 R Sun Nov\n')).toEqual([{ pid: 12, ppid: 1, pgid: 12, tpgid: 12, comm: 'Sun Nov' }])
  })
})
