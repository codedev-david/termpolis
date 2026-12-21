import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Unlike the other launch tests, this file keeps delays REAL (driven by fake timers) — the whole
// point here is when things happen, which a testDelay stub of 0 collapses away.
vi.mock('../../src/renderer/src/lib/testAgents', () => ({
  resolveAgentCommand: (cmd: string) => cmd,
  testDelay: (ms: number) => ms,
}))
vi.mock('../../src/renderer/src/lib/terminalDefaults', () => ({
  getTerminalDefaults: () => ({ fontSize: 14, theme: 'dark', fontFamily: 'monospace' }),
  agentTerminalName: (profileName: string) => profileName,
}))
vi.mock('../../src/renderer/src/hooks/useAutoPrimer', () => ({ isAutoPrimerEnabled: () => true }))
vi.mock('../../src/renderer/src/hooks/useAutoCodeIndex', () => ({ autoIndexRepo: () => Promise.resolve() }))

import { DEFAULT_AI_PROFILES, launchAgentProfile } from '../../src/renderer/src/lib/aiProfiles'
import {
  LEGACY_COMMAND_AT_MS, SHELL_QUIET_MS, SHELL_READY_CEILING_MS, PROMPT_ECHO_CEILING_MS, PRIMER_WAIT_MS,
} from '../../src/renderer/src/lib/launchSequence'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import { __setPlatformForTests } from '../../src/renderer/src/lib/platform'
import { LAUNCH_PATIENCE_MS, LAUNCH_REASK_MS, dismissLaunch, retryLaunch, useLaunchStalls } from '../../src/renderer/src/lib/launchStall'
import type { ShellInfo } from '../../src/renderer/src/types'

const shells: ShellInfo[] = [{ type: 'bash', label: 'Bash', executable: '/bin/bash' }]
const claude = DEFAULT_AI_PROFILES[0]
const codex = DEFAULT_AI_PROFILES[1]
const gemini = DEFAULT_AI_PROFILES[2]

let addTerminal: ReturnType<typeof vi.fn>
let setLaunchingAgent: ReturnType<typeof vi.fn>
let ptyListeners: Array<(id: string, data: string) => void>
const deps = () => ({ availableShells: shells, addTerminal, setLaunchingAgent })

/** Every string typed into the terminal so far, in order. */
const typed = (): string[] => (window as never as { termpolis: { writeToTerminal: { mock: { calls: unknown[][] } } } })
  .termpolis.writeToTerminal.mock.calls.map((c) => String(c[1]))
const api = (): Record<string, ReturnType<typeof vi.fn>> =>
  (window as never as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
/** The terminal id the launch actually created, so we can emit output as that PTY. */
const createdId = (): string => String(api().createTerminal.mock.calls[0][0])
const emit = (id: string, data: string): void => ptyListeners.forEach((l) => l(id, data))
/** Did the launch command itself get typed? (The sacrificial newline does not count.) */
const commandTyped = (): boolean => typed().some((s) => s.startsWith('claude') || s.startsWith('codex') || s.startsWith('agy'))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  addTerminal = vi.fn()
  setLaunchingAgent = vi.fn()
  ptyListeners = []
  ;(window as never as { termpolis: unknown }).termpolis = {
    pickDirectory: vi.fn().mockResolvedValue({ success: true, data: '/test/project' }),
    createTerminal: vi.fn().mockResolvedValue({ success: true }),
    writeToTerminal: vi.fn(),
    memoryPreparePrimerFile: vi.fn().mockResolvedValue({ success: true, data: { file: null, count: 0 } }),
    memoryPrepareCodexContext: vi.fn().mockResolvedValue({ success: true, data: { developerInstructions: null, approvals: 0 } }),
    claudeTrustWorkspace: vi.fn().mockResolvedValue({ success: true, data: { changed: true, keys: [] } }),
    onTerminalData: vi.fn((cb: (id: string, data: string) => void) => {
      ptyListeners.push(cb)
      return () => { ptyListeners = ptyListeners.filter((l) => l !== cb) }
    }),
  }
})
afterEach(() => vi.useRealTimers())

/**
 * Start a launch and let the pre-shell async work (pick + create) settle, WITHOUT waiting for the
 * launch itself. The handle is wrapped in an object on purpose: returning the promise bare from an
 * async function makes the caller's `await` adopt it, which would block until the launch finished —
 * with the fake clock frozen, that is a deadlock.
 */
async function startLaunch(profile = claude): Promise<{ done: Promise<void> }> {
  const done = launchAgentProfile(profile, deps())
  await vi.advanceTimersByTimeAsync(0)
  return { done }
}

/**
 * Play the shell's side of the whole handshake, ending at the instant the command is typed: the
 * prompt appears and goes quiet, the sacrificial newline goes out, the shell echoes a fresh prompt
 * back, and that goes quiet too.
 */
async function shellSpeaksAndEchoes(): Promise<void> {
  const id = createdId()
  emit(id, 'user@host MINGW64 ~/project\n$ ')
  await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
  emit(id, '\r\n$ ') // the shell consumed the newline and reprinted its prompt
  await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
}

describe('launchAgentProfile — types the command when the shell is ready, not on a fixed sleep', () => {
  it('types the command shortly after the shell goes quiet, long before the old 4.5s', async () => {
    const started = Date.now()
    const { done: p } = await startLaunch()
    await shellSpeaksAndEchoes()
    expect(commandTyped()).toBe(true)
    // The handshake costs two quiet windows, not the 4.5 s blind sleep it replaced.
    expect(Date.now() - started).toBeLessThan(LEGACY_COMMAND_AT_MS)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it('does not type the command while the shell is still initialising', async () => {
    const { done: p } = await startLaunch()
    emit(createdId(), 'partial init output')
    await vi.advanceTimersByTimeAsync(50) // inside the quiet window
    expect(typed()).toEqual([]) // not even the sacrificial newline yet
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it('still types the command when the shell never says anything (both ceilings hold)', async () => {
    const { done: p } = await startLaunch()
    await vi.advanceTimersByTimeAsync(SHELL_READY_CEILING_MS + PROMPT_ECHO_CEILING_MS)
    expect(commandTyped()).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })
})

// v1.38.0 dropped the sacrificial newline that had always preceded the command, on the reasoning
// that a quiet shell is a ready shell. Quiet only proves the shell stopped SPEAKING; the first byte
// typed can still be dropped before it starts READING (Git Bash under ConPTY reliably eats it), and
// with the command typed first, that byte is the `c` of `claude` — `bash: laude: command not found`.
describe('launchAgentProfile — the first byte typed is expendable', () => {
  it('types a bare newline BEFORE the command, so a swallowed first byte is never the command', async () => {
    const { done: p } = await startLaunch()
    emit(createdId(), '$ ')
    await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
    expect(typed()[0]).toBe('\r') // whatever gets eaten, it is this
    expect(commandTyped()).toBe(false) // and not yet the command
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it('waits for the shell to ECHO that newline before typing the command', async () => {
    const { done: p } = await startLaunch()
    emit(createdId(), '$ ')
    await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
    // The newline is out; nothing has come back yet, so the command must not follow it.
    await vi.advanceTimersByTimeAsync(PROMPT_ECHO_CEILING_MS - 1)
    expect(commandTyped()).toBe(false)
    emit(createdId(), '\r\n$ ') // proof the shell is reading input, not discarding it
    await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
    expect(commandTyped()).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it('types the command anyway when the newline itself was the swallowed byte (ceiling holds)', async () => {
    const { done: p } = await startLaunch()
    emit(createdId(), '$ ')
    await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
    expect(commandTyped()).toBe(false)
    await vi.advanceTimersByTimeAsync(PROMPT_ECHO_CEILING_MS) // no echo ever comes
    expect(commandTyped()).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it('sends the command whole — the launch flag is not clipped off the front', async () => {
    api().memoryPreparePrimerFile = vi.fn().mockResolvedValue({
      success: true, data: { file: 'C:/p/primer.md', count: 3 },
    })
    const p = launchAgentProfile(claude, deps())
    await vi.advanceTimersByTimeAsync(0)
    await shellSpeaksAndEchoes()
    expect(typed().find((s) => s.includes('--append-system-prompt-file')))
      .toBe('claude --append-system-prompt-file "C:/p/primer.md"\r')
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })
})

describe('launchAgentProfile — the memory primer overlaps the shell wait', () => {
  it('starts the recall immediately instead of blocking the shell wait behind it', async () => {
    await startLaunch()
    // Called already, while we are still waiting on the shell — not afterwards.
    expect(api().memoryPreparePrimerFile).toHaveBeenCalled()
    expect(commandTyped()).toBe(false)
    await vi.advanceTimersByTimeAsync(20_000)
  })

  it('still waits for a slow recall before typing, so the flag is never dropped', async () => {
    let release!: (v: unknown) => void
    api().memoryPreparePrimerFile = vi.fn(() => new Promise((r) => { release = r }))
    const p = launchAgentProfile(claude, deps())
    await vi.advanceTimersByTimeAsync(0)
    emit(createdId(), '$ ')
    await vi.advanceTimersByTimeAsync(1000) // shell ready long ago; recall still outstanding
    expect(typed()).toEqual([]) // the newline waits on the recall too — nothing is typed yet
    release({ success: true, data: { file: 'C:/p/primer.md', count: 3 } })
    await vi.advanceTimersByTimeAsync(0)
    emit(createdId(), '\r\n$ ')
    await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
    expect(typed().find((s) => s.startsWith('claude'))).toContain('--append-system-prompt-file')
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  // A busy memory host once held a new pane off screen for 116 s: the pane, and the command, waited
  // on a recall with no ceiling.
  it('shows the pane as soon as the shell exists, without waiting on the recall', async () => {
    api().memoryPreparePrimerFile = vi.fn(() => new Promise(() => { /* never answers */ }))
    await startLaunch()
    expect(addTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: createdId(), launchPrimed: false }))
    await vi.advanceTimersByTimeAsync(20_000)
  })

  it('launches without the primer once the recall overruns PRIMER_WAIT_MS, and says so', async () => {
    useTerminalStore.getState().setMemoryNotice(null)
    api().memoryPreparePrimerFile = vi.fn(() => new Promise(() => { /* never answers */ }))
    const p = launchAgentProfile(claude, deps())
    await vi.advanceTimersByTimeAsync(0)
    emit(createdId(), '$ ')
    await vi.advanceTimersByTimeAsync(PRIMER_WAIT_MS - 1)
    expect(typed()).toEqual([]) // still inside the budget
    await vi.advanceTimersByTimeAsync(1)
    emit(createdId(), '\r\n$ ')
    await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
    expect(typed()).toEqual(['\r', 'claude\r'])
    expect(useTerminalStore.getState().memoryNotice).toContain('Memory recall was slow')
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })
})

describe('launchAgentProfile — downstream timers are re-based onto the command', () => {
  // The Claude trust Enter USED to fire here, 4.5s after the command. It is gone:
  // Claude Code 2.1.x opens that dialog focused on "No, exit", so the blind Enter
  // quit the session and the launch looked cut off. The folder is pre-approved in
  // Claude's own config before the command is typed instead.
  it('never types a blind Enter at Claude — that Enter used to answer "No, exit"', async () => {
    const { done: p } = await startLaunch()
    await shellSpeaksAndEchoes() // command is typed exactly now
    const afterCommand = typed().length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(typed().slice(afterCommand)).toEqual([])
    await p
  })

  it('seeds Claude trust for the picked folder BEFORE typing the command', async () => {
    const { done: p } = await startLaunch()
    // Seeded during the shell wait, so it is on disk by the time Claude reads it.
    expect(api().claudeTrustWorkspace).toHaveBeenCalledWith('/test/project')
    expect(commandTyped()).toBe(false)
    await shellSpeaksAndEchoes()
    expect(commandTyped()).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it('launches anyway when the trust seed fails', async () => {
    api().claudeTrustWorkspace = vi.fn(() => Promise.reject(new Error('config locked')))
    const p = launchAgentProfile(claude, deps())
    await vi.advanceTimersByTimeAsync(0)
    await shellSpeaksAndEchoes()
    expect(commandTyped()).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  // Codex USED to get a blind `1⏎` here, 9 s after the old fixed launch point. That accepted its
  // folder-trust prompt whether or not the user wanted the folder trusted. The prompt is theirs.
  it('never types "1" (or anything else) at Codex after the command', async () => {
    const { done: p } = await startLaunch(codex)
    await shellSpeaksAndEchoes() // command is typed exactly now
    expect(typed()).toEqual(['\r', 'codex\r'])
    await vi.advanceTimersByTimeAsync(30_000) // far past where the "1" used to land
    expect(typed()).toEqual(['\r', 'codex\r'])
    expect(typed()).not.toContain('1\r')
    await p
  })

  it('waits for a slow Codex context before typing, so the instruction is never dropped', async () => {
    let release!: (v: unknown) => void
    api().memoryPrepareCodexContext = vi.fn(() => new Promise((r) => { release = r }))
    const p = launchAgentProfile(codex, deps())
    await vi.advanceTimersByTimeAsync(0)
    emit(createdId(), '$ ')
    await vi.advanceTimersByTimeAsync(1000) // shell ready long ago; the context is still outstanding
    expect(typed()).toEqual([])
    release({ success: true, data: { developerInstructions: 'Recall project memory first.', approvals: 0 } })
    await vi.advanceTimersByTimeAsync(0)
    emit(createdId(), '\r\n$ ')
    await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS)
    expect(typed()).toEqual(['\r', `codex -c "developer_instructions='Recall project memory first.'"\r`])
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it('never sends a trust confirmation for Gemini', async () => {
    const { done: p } = await startLaunch(gemini)
    await shellSpeaksAndEchoes()
    const afterCommand = typed().length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(typed().slice(afterCommand)).toEqual([])
    await p
  })

  it('dismisses the launch spinner relative to the command as well', async () => {
    const { done: p } = await startLaunch()
    await shellSpeaksAndEchoes() // command is typed exactly now
    setLaunchingAgent.mockClear()
    await vi.advanceTimersByTimeAsync(8000 - LEGACY_COMMAND_AT_MS - 1)
    expect(setLaunchingAgent).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(setLaunchingAgent).toHaveBeenCalledWith(null)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it('launches even with no PTY output stream to subscribe to (fail-open)', async () => {
    api().onTerminalData = vi.fn(() => { throw new Error('no bridge') })
    const { done: p } = await startLaunch()
    await vi.advanceTimersByTimeAsync(SHELL_READY_CEILING_MS + PROMPT_ECHO_CEILING_MS)
    expect(commandTyped()).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })
})

describe('launchAgentProfile — the launch can outlive the window it started in', () => {
  it('drops its keystrokes instead of throwing when the bridge goes away mid-launch', async () => {
    // The launch waits seconds on the shell before typing anything. If the window closes in that
    // time — or jsdom tears down — `window.termpolis` is gone when the newline and the command are
    // due, and an unguarded write would reject the launch with a TypeError.
    const { done: p } = await startLaunch(codex)
    const writeToTerminal = api().writeToTerminal
    ;(window as never as { termpolis: unknown }).termpolis = {} // bridge torn down mid-flight
    await vi.advanceTimersByTimeAsync(SHELL_READY_CEILING_MS + PROMPT_ECHO_CEILING_MS + 20_000)
    await expect(p).resolves.toBeUndefined()
    expect(writeToTerminal).not.toHaveBeenCalled() // both writes were dropped, not thrown
  })
})

// HOLD-C R8 H8-7 (e): Windows proves the agent against the console read at a verified prompt with the shell alone there
// (terminalBaselineReady). The Windows soak of 46357186073 typed the flush Enter and the line after quiet spells alone, all four writes
// before PowerShell's first prompt: no reading was taken at a prompt before the line, and every announce of agy and of Claude got 409.
describe('launchAgentProfile — on Windows the flush and the line each wait on main\'s console reading at a prompt (HOLD-C R8 H8-7)', () => {
  const READY = { success: true, data: 'ready' }
  const TIMEOUT = { success: true, data: 'timeout' }
  const stallOf = (id: string) => useLaunchStalls.getState().stalls[id]
  afterEach(() => {
    __setPlatformForTests(null)
    for (const id of Object.keys(useLaunchStalls.getState().stalls)) dismissLaunch(id)
    useLaunchStalls.setState({ stalls: {} })
  })

  it.each([['Claude Code', claude, 'claude'], ['Codex', codex, 'codex'], ['agy', gemini, 'agy']] as const)(
    '%s: typing ahead of the prompt: the flush waits for the reading at the shell\'s first prompt, the line for the one at the prompt the flush drew',
    async (_, profile, command) => {
      __setPlatformForTests('win32')
      const answers: Array<(v: unknown) => void> = []
      api().terminalBaselineReady = vi.fn(() => new Promise((r) => { answers.push(r) }))
      const { done: p } = await startLaunch(profile)
      const id = createdId()
      emit(id, 'PS C:\\project> ')
      await vi.advanceTimersByTimeAsync(SHELL_QUIET_MS * 4)
      // Quiet, and not yet read: nothing is typed, not even the flush.
      expect(api().terminalBaselineReady).toHaveBeenCalledTimes(1)
      expect(api().terminalBaselineReady).toHaveBeenLastCalledWith(id)
      expect(typed()).toEqual([])
      answers[0](READY)
      await vi.advanceTimersByTimeAsync(0)
      expect(typed()).toEqual(['\r'])
      emit(id, '\r\nPS C:\\project> ')
      await vi.advanceTimersByTimeAsync(PROMPT_ECHO_CEILING_MS)
      // The flush's prompt is quiet; its reading has not come back: the line waits.
      expect(api().terminalBaselineReady).toHaveBeenCalledTimes(2)
      expect(commandTyped()).toBe(false)
      answers[1](READY)
      await vi.advanceTimersByTimeAsync(0)
      expect(typed()).toHaveLength(2)
      expect(typed()[1].startsWith(command)).toBe(true)
      await vi.advanceTimersByTimeAsync(20_000)
      await p
    },
  )

  // The lead's ruling of 2026-11-30: main's cap is no reading. Typing then is the typing-ahead bug on a slow machine, so nothing is
  // typed: the pane shows "{Agent} didn't start", and Try again asks main again, typing only on its 'ready'.
  it('the cap expires: nothing is written, the card shows, a second timeout on Try again shows it again without typing, and Try again types once main answers ready', async () => {
    __setPlatformForTests('win32')
    let answer = TIMEOUT
    api().terminalBaselineReady = vi.fn(() => Promise.resolve(answer))
    const { done: p } = await startLaunch()
    const id = createdId()
    await shellSpeaksAndEchoes()
    await vi.advanceTimersByTimeAsync(30_000)
    // Within the patience (2.0 rc.10) the cap is asked again by itself and the card says the agent is starting; nothing is typed.
    expect(typed()).toEqual([])
    expect(stallOf(id)).toEqual({ agent: 'Claude Code', waiting: true, starting: true })
    expect(setLaunchingAgent).toHaveBeenLastCalledWith(null)
    await vi.advanceTimersByTimeAsync(LAUNCH_PATIENCE_MS)
    expect(typed()).toEqual([])
    expect(stallOf(id)).toEqual({ agent: 'Claude Code', waiting: false })
    const asked = vi.mocked(api().terminalBaselineReady).mock.calls.length
    // Try again, and main's cap again: the card stays waiting and asks again, nothing typed.
    retryLaunch(id)
    expect(stallOf(id)).toEqual({ agent: 'Claude Code', waiting: true })
    retryLaunch(id) // pressed again while it waits: one ask, not two
    await vi.advanceTimersByTimeAsync(0)
    expect(api().terminalBaselineReady).toHaveBeenCalledTimes(asked + 1)
    expect(stallOf(id)).toEqual({ agent: 'Claude Code', waiting: true })
    expect(typed()).toEqual([])
    // Main says ready: the flush goes, then the line at the flush's own prompt.
    answer = READY
    await vi.advanceTimersByTimeAsync(LAUNCH_REASK_MS)
    expect(stallOf(id)).toBeUndefined()
    expect(typed()).toEqual(['\r'])
    emit(id, '\r\nPS C:\\project> ')
    await vi.advanceTimersByTimeAsync(PROMPT_ECHO_CEILING_MS)
    expect(typed()).toEqual(['\r', 'claude\r'])
    expect(api().terminalBaselineReady).toHaveBeenCalledTimes(asked + 3)
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })

  it.each([
    ['a timeout at the line\'s own wait', () => vi.fn().mockResolvedValueOnce(READY).mockResolvedValue(TIMEOUT), ['\r']],
    ['a wait that rejects', () => vi.fn().mockRejectedValue(new Error('ipc gone')), []],
    ['an answer that is not one of main\'s', () => vi.fn().mockResolvedValue({ success: true, data: true }), []],
    ['a failed answer', () => vi.fn().mockResolvedValue({ success: false, error: 'x' }), []],
  ] as const)('%s types nothing more and holds the launch at the card; Dismiss ends it a plain shell, marked failed', async (_why, ask, before) => {
    __setPlatformForTests('win32')
    api().terminalBaselineReady = ask()
    const { done: p } = await startLaunch(codex)
    const id = createdId()
    await shellSpeaksAndEchoes()
    await vi.advanceTimersByTimeAsync(PROMPT_ECHO_CEILING_MS + LAUNCH_PATIENCE_MS + 30_000)
    expect(typed()).toEqual(before)
    expect(stallOf(id)).toEqual({ agent: 'OpenAI Codex', waiting: false })
    let finished = false
    void p.then(() => { finished = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(finished).toBe(false)
    useTerminalStore.setState({ terminals: [{ id, name: 'c', color: '', shellType: 'powershell', cwd: 'C:/', fontSize: 1, theme: '', fontFamily: '', agentCommand: 'codex', agentLaunchPending: true }] })
    dismissLaunch(id)
    await vi.advanceTimersByTimeAsync(0)
    expect(finished).toBe(true)
    expect(stallOf(id)).toBeUndefined()
    expect(typed()).toEqual(before)
    expect(useTerminalStore.getState().terminals[0]).toMatchObject({ agentLaunchPending: false, agentLaunchFailed: true })
    useTerminalStore.setState({ terminals: [] })
  })

  it('a bridge without the call types nothing either, and main\'s word that the terminal is gone ends the launch with no card', async () => {
    __setPlatformForTests('win32')
    delete api().terminalBaselineReady
    const { done: p } = await startLaunch(codex)
    await shellSpeaksAndEchoes()
    expect(typed()).toEqual([])
    expect(stallOf(createdId())).toEqual({ agent: 'OpenAI Codex', waiting: false })
    dismissLaunch(createdId())
    await p
    vi.clearAllMocks()
    api().terminalBaselineReady = vi.fn().mockResolvedValue({ success: true, data: 'gone' })
    const again = await startLaunch()
    await shellSpeaksAndEchoes()
    await again.done
    expect(typed()).toEqual([])
    expect(useLaunchStalls.getState().stalls).toEqual({})
  })

  it.each(['darwin', 'linux'])('%s: no reading is asked for; the flush and the line go on the shell\'s quiet spells', async (os) => {
    __setPlatformForTests(os)
    api().terminalBaselineReady = vi.fn(() => new Promise(() => { /* never answers */ }))
    const { done: p } = await startLaunch()
    await shellSpeaksAndEchoes()
    expect(api().terminalBaselineReady).not.toHaveBeenCalled()
    expect(typed()).toEqual(['\r', 'claude\r'])
    await vi.advanceTimersByTimeAsync(20_000)
    await p
  })
})
