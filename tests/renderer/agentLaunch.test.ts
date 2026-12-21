import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setAgentModelDefault } from '../../src/renderer/src/lib/agentModelDefaults'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import {
  launchAgents,
  agentTargets,
  SHELL_SETTLE_MS,
  COMMAND_DELAY_MS,
  DISMISS_MS,
  SLOW_DISMISS_MS,
  PROMPT_POLL_MS,
  PROMPT_WAIT_MS,
} from '../../src/renderer/src/lib/agentLaunch'
import { __setPlatformForTests } from '../../src/renderer/src/lib/platform'
import { LAUNCH_PATIENCE_MS, LAUNCH_REASK_MS, dismissLaunch, retryLaunch, useLaunchStalls } from '../../src/renderer/src/lib/launchStall'

describe('agentLaunch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('agentTargets', () => {
    it('keeps only terminals carrying an agent command', () => {
      const kept = agentTargets([
        { id: 'a', agentCommand: 'claude' },
        { id: 'b' },
        { id: 'c', agentCommand: '' },
        { id: 'd', agentCommand: 'codex' },
      ])
      expect(kept.map(t => t.id)).toEqual(['a', 'd'])
    })
  })

  describe('launchAgents', () => {
    it('flushes the shell, then types the command', () => {
      const write = vi.fn()
      launchAgents([{ id: 't1', agentCommand: 'claude' }], { write })

      // Nothing is typed while the shell is still initialising.
      vi.advanceTimersByTime(SHELL_SETTLE_MS - 1)
      expect(write).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1)
      expect(write).toHaveBeenCalledExactlyOnceWith('t1', '\r')

      vi.advanceTimersByTime(COMMAND_DELAY_MS)
      expect(write).toHaveBeenLastCalledWith('t1', 'claude\r')
    })

    // Claude Code 2.1.x opens its workspace-trust dialog focused on "No, exit"
    // (`cancelFirst: true, focus: "cancel"`), so the blind Enter that used to be
    // sent here QUIT the session — the launch looked cut off. Trust is seeded in
    // Claude's own config instead; nothing is typed at the dialog.
    it('types NOTHING at Claude after the command — a blind Enter would quit it', () => {
      const write = vi.fn()
      launchAgents([{ id: 't1', agentCommand: 'claude' }], { write, trustClaudeWorkspace: vi.fn() })

      vi.advanceTimersByTime(SLOW_DISMISS_MS)
      expect(write.mock.calls).toEqual([['t1', '\r'], ['t1', 'claude\r']])
    })

    it('pre-approves each Claude folder in Claude Code\'s own config', () => {
      const write = vi.fn()
      const trustClaudeWorkspace = vi.fn().mockResolvedValue(undefined)
      launchAgents(
        [
          { id: 't1', agentCommand: 'claude', cwd: 'C:/repo' },
          { id: 't2', agentCommand: 'codex', cwd: 'C:/other' },
          { id: 't3', agentCommand: 'claude' }, // no cwd known — nothing to seed
        ],
        { write, trustClaudeWorkspace },
      )

      expect(trustClaudeWorkspace).toHaveBeenCalledExactlyOnceWith('C:/repo')
    })

    it('defaults to the preload bridge for both the write and the trust seed', () => {
      const writeToTerminal = vi.fn()
      const claudeTrustWorkspace = vi.fn().mockResolvedValue({ success: true })
      ;(window as never as { termpolis: unknown }).termpolis = { writeToTerminal, claudeTrustWorkspace }

      launchAgents([{ id: 't1', agentCommand: 'claude', cwd: 'C:/repo' }])

      expect(claudeTrustWorkspace).toHaveBeenCalledWith('C:/repo')
      vi.advanceTimersByTime(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(writeToTerminal).toHaveBeenLastCalledWith('t1', 'claude\r')
    })

    it('still launches when the trust seed rejects', () => {
      const write = vi.fn()
      const trustClaudeWorkspace = vi.fn().mockRejectedValue(new Error('config locked'))
      launchAgents([{ id: 't1', agentCommand: 'claude', cwd: 'C:/repo' }], { write, trustClaudeWorkspace })

      vi.advanceTimersByTime(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write).toHaveBeenLastCalledWith('t1', 'claude\r')
    })

    // Codex used to get a blind `1⏎` ten seconds in. That accepted its folder-trust prompt
    // whether or not the user wanted the folder trusted, and it became a chat message when no
    // prompt showed. A trust prompt is the user's to answer (or App.tsx's poller's, once they
    // connected the agents), so nothing follows the command.
    it('types NOTHING at Codex after the command — its trust prompt is the user\'s', () => {
      const write = vi.fn()
      launchAgents([{ id: 't1', agentCommand: 'codex' }], { write })

      vi.advanceTimersByTime(60_000)
      expect(write.mock.calls).toEqual([['t1', '\r'], ['t1', 'codex\r']])
      expect(write).not.toHaveBeenCalledWith('t1', '1\r')
    })

    it('sends no trust reply for an agent that does not prompt', () => {
      const write = vi.fn()
      launchAgents([{ id: 't1', agentCommand: 'gemini' }], { write })

      vi.advanceTimersByTime(SLOW_DISMISS_MS)
      // Only the flush newline and the command itself — no trust answer.
      expect(write.mock.calls).toEqual([['t1', '\r'], ['t1', 'gemini\r']])
    })

    it('launches every agent terminal and skips the plain shells', () => {
      const write = vi.fn()
      launchAgents(
        [
          { id: 'shell', agentCommand: undefined },
          { id: 'a1', agentCommand: 'claude' },
          { id: 'a2', agentCommand: 'codex' },
        ],
        { write },
      )

      vi.advanceTimersByTime(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write).toHaveBeenCalledWith('a1', 'claude\r')
      expect(write).toHaveBeenCalledWith('a2', 'codex\r')
      expect(write).not.toHaveBeenCalledWith('shell', expect.anything())
    })

    it('settles after the normal dismiss delay', () => {
      const onSettled = vi.fn()
      launchAgents([{ id: 't1', agentCommand: 'claude' }], { write: vi.fn(), onSettled })

      vi.advanceTimersByTime(DISMISS_MS - 1)
      expect(onSettled).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1)
      expect(onSettled).toHaveBeenCalledOnce()
    })

    it('waits longer to settle when a slow agent is in the batch', () => {
      const onSettled = vi.fn()
      launchAgents(
        [{ id: 't1', agentCommand: 'claude' }, { id: 't2', agentCommand: 'gemini' }],
        { write: vi.fn(), onSettled },
      )

      vi.advanceTimersByTime(DISMISS_MS)
      expect(onSettled).not.toHaveBeenCalled()

      vi.advanceTimersByTime(SLOW_DISMISS_MS - DISMISS_MS)
      expect(onSettled).toHaveBeenCalledOnce()
    })

    it('waits longer to settle for the Antigravity CLI (agy) too: Gemini is agy now', () => {
      const onSettled = vi.fn()
      launchAgents([{ id: 't1', agentCommand: 'agy' }], { write: vi.fn(), onSettled })

      vi.advanceTimersByTime(DISMISS_MS)
      expect(onSettled).not.toHaveBeenCalled()

      vi.advanceTimersByTime(SLOW_DISMISS_MS - DISMISS_MS)
      expect(onSettled).toHaveBeenCalledOnce()
    })

    it('settles immediately and writes nothing when no target has an agent', () => {
      const write = vi.fn()
      const onSettled = vi.fn()
      launchAgents([{ id: 't1' }, { id: 't2' }], { write, onSettled })

      expect(onSettled).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(SLOW_DISMISS_MS)
      expect(write).not.toHaveBeenCalled()
    })

    it('tolerates an empty target list', () => {
      expect(() => launchAgents([], {})).not.toThrow()
    })

    describe('on an account (a restored workspace, the Welcome screen, the palette)', () => {
      const bridge = () => ({
        launchAccount: vi.fn(async (_agent: string, id: string | null) => ({ success: true, data: { accountId: id ?? 'acc_pref' } })),
        launchLine: vi.fn(async (req: { command: string; accountId: string | null }) => ({
          success: true, data: { line: `unset X && ${req.command}`, accountId: req.accountId, explicit: true, ...(req.command === 'claude' ? { sessionId: 's-1' } : {}) },
        })),
      })

      it("names each target's account, trusts its folder there, and types main's line on it", async () => {
        const write = vi.fn()
        const trustClaudeWorkspace = vi.fn().mockResolvedValue(undefined)
        const onLaunched = vi.fn()
        const accounts = bridge()
        launchAgents(
          [
            { id: 't1', agentCommand: 'claude', cwd: 'C:/repo', shellType: 'gitbash', agentAccountId: 'acc_b' },
            { id: 't2', agentCommand: 'codex', shellType: 'powershell' },
          ],
          { write, trustClaudeWorkspace, accounts: accounts as never, onLaunched },
        )
        await vi.advanceTimersByTimeAsync(0)
        expect(accounts.launchAccount.mock.calls).toEqual([['claude', 'acc_b'], ['codex', null]])
        expect(trustClaudeWorkspace).toHaveBeenCalledExactlyOnceWith('C:/repo', 'acc_b')
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        expect(accounts.launchLine.mock.calls).toEqual([
          [{ terminalId: 't1', agent: 'claude', shellType: 'gitbash', command: 'claude', accountId: 'acc_b' }],
          [{ terminalId: 't2', agent: 'codex', shellType: 'powershell', command: 'codex', accountId: 'acc_pref' }],
        ])
        expect(write).toHaveBeenCalledWith('t1', 'unset X && claude\r')
        expect(write).toHaveBeenCalledWith('t2', 'unset X && codex\r')
        expect(onLaunched).toHaveBeenCalledWith('t1', { agentAccountId: 'acc_b', agentSessionId: 's-1' })
        expect(onLaunched).toHaveBeenCalledWith('t2', { agentAccountId: 'acc_pref' })
      })

      it("records the account on the store's terminal by default, and types nothing for a refused line", async () => {
        const { useTerminalStore } = await import('../../src/renderer/src/store/terminalStore')
        useTerminalStore.setState({ terminals: [{ id: 'r1', name: 'a', color: '', shellType: 'bash', cwd: '/', fontSize: 1, theme: '', fontFamily: '', agentCommand: 'claude' }] })
        useTerminalStore.getState().setMemoryNotice(null)
        const write = vi.fn()
        const accounts = bridge()
        launchAgents([{ id: 'r1', agentCommand: 'claude', shellType: 'bash' }], { write, accounts: accounts as never })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        expect(useTerminalStore.getState().terminals[0]).toEqual(expect.objectContaining({ agentAccountId: 'acc_pref', agentSessionId: 's-1' }))

        accounts.launchLine.mockResolvedValueOnce({ success: false, error: 'no' } as never)
        write.mockClear()
        launchAgents([{ id: 'r1', agentCommand: 'codex' }], { write, accounts: accounts as never })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        expect(write.mock.calls).toEqual([['r1', '\r']])
        expect(accounts.launchLine).toHaveBeenLastCalledWith(expect.objectContaining({ shellType: '' }))
        expect(useTerminalStore.getState().memoryNotice).toBe("⚠️ Termpolis didn't start Codex: no")
      })

      it('records nothing for an agent with no accounts, whose line is the bare command', async () => {
        const write = vi.fn()
        const onLaunched = vi.fn()
        const accounts = {
          launchAccount: vi.fn(async () => ({ success: true, data: { accountId: null } })),
          launchLine: vi.fn(async () => ({ success: true, data: { line: 'agy', accountId: null, explicit: false } })),
        }
        launchAgents([{ id: 't1', agentCommand: 'agy' }], { write, accounts: accounts as never, onLaunched })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        expect(write).toHaveBeenLastCalledWith('t1', 'agy\r')
        expect(onLaunched).not.toHaveBeenCalled()
      })

      it('trusts through the preload bridge with the account when none is injected', async () => {
        const claudeTrustWorkspace = vi.fn().mockResolvedValue({ success: true })
        ;(window as any).termpolis = { writeToTerminal: vi.fn(), claudeTrustWorkspace }
        launchAgents([{ id: 't1', agentCommand: 'claude', cwd: 'C:/repo' }], { accounts: bridge() as never })
        await vi.advanceTimersByTimeAsync(0)
        expect(claudeTrustWorkspace).toHaveBeenCalledWith('C:/repo', 'acc_pref')
      })
    })

    it('falls back to the preload bridge when no writer is injected', () => {
      const writeToTerminal = vi.fn()
      ;(window as any).termpolis = { writeToTerminal }

      launchAgents([{ id: 't1', agentCommand: 'claude' }])
      vi.advanceTimersByTime(SHELL_SETTLE_MS + COMMAND_DELAY_MS)

      expect(writeToTerminal).toHaveBeenCalledWith('t1', 'claude\r')
    })
  })

  // HOLD-C R8 H8-7 (e), Windows soak 46323573837: an agent typed before the console's reading at its prompt came back (or ahead of the
  // prompt, as typeahead) had no baseline, and every announce got 409. A Windows launch now types it only once main says the reading is in.
  describe('a Windows launch waits for the console baseline before it types its agent', () => {
    const pendingOf = (id: string) => useTerminalStore.getState().terminals.find((t) => t.id === id)?.agentLaunchPending
    beforeEach(() => {
      useTerminalStore.setState({ terminals: [{ id: 'w1', name: 'a', color: '', shellType: 'powershell', cwd: 'C:/', fontSize: 1, theme: '', fontFamily: '', agentCommand: 'claude' }] })
    })
    const stallOf = (id: string) => useLaunchStalls.getState().stalls[id]
    const failedOf = (id: string) => useTerminalStore.getState().terminals.find((t) => t.id === id)?.agentLaunchFailed
    afterEach(() => {
      __setPlatformForTests(null)
      delete (window as never as { termpolis?: unknown }).termpolis
      dismissLaunch('w1')
      useLaunchStalls.setState({ stalls: {} })
      useTerminalStore.setState({ terminals: [] })
    })

    it('typing ahead of the prompt: the flush waits for the baseline at the shell\'s first prompt, and the agent for the one at the prompt the flush drew, pending meanwhile (the Windows soak of 46357186073)', async () => {
      const answers: Array<(v: unknown) => void> = []
      const baselineReady = vi.fn(() => new Promise((r) => { answers.push(r) }))
      const write = vi.fn()
      launchAgents([{ id: 'w1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null, baselineReady })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS + 5000)
      expect(write.mock.calls).toEqual([])
      expect(baselineReady).toHaveBeenCalledExactlyOnceWith('w1')
      expect(pendingOf('w1')).toBe(true)
      answers[0]({ success: true, data: 'ready' })
      await vi.advanceTimersByTimeAsync(0)
      expect(write.mock.calls).toEqual([['w1', '\r']])
      await vi.advanceTimersByTimeAsync(COMMAND_DELAY_MS + 5000)
      expect(write.mock.calls).toEqual([['w1', '\r']])
      expect(baselineReady).toHaveBeenCalledTimes(2)
      expect(baselineReady).toHaveBeenLastCalledWith('w1')
      expect(pendingOf('w1')).toBe(true)
      answers[1]({ success: true, data: 'ready' })
      await vi.advanceTimersByTimeAsync(0)
      expect(write.mock.calls).toEqual([['w1', '\r'], ['w1', 'claude\r']])
      expect(pendingOf('w1')).toBe(false)
    })

    // The lead's ruling of 2026-11-30, inverting the test that pinned "still types the agent when the wait answers not ready": main's
    // cap is no reading, and typing then is the typing-ahead bug on a slow machine. Nothing is typed; the pane's card offers Try again.
    it.each([
      ['answers its cap', () => Promise.resolve({ success: true, data: 'timeout' })],
      ['answers a boolean, not one of main\'s answers', () => Promise.resolve({ success: true, data: true })],
      ['fails', () => Promise.resolve({ success: false, error: 'x' })],
      ['rejects', () => Promise.reject(new Error('ipc gone'))],
      ['throws', () => { throw new Error('no bridge') }],
    ])('types NOTHING when the wait %s: the card shows, the launch stays pending, and Dismiss leaves it a plain shell marked failed', async (_why, baselineReady) => {
      const write = vi.fn()
      launchAgents([{ id: 'w1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null, baselineReady })
      // Main's cap is asked again for LAUNCH_PATIENCE_MS (2.0 rc.10), never typing; the card that it didn't start comes after.
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS + LAUNCH_PATIENCE_MS + 60_000)
      expect(write.mock.calls).toEqual([])
      expect(stallOf('w1')).toEqual({ agent: 'Claude Code', waiting: false })
      expect(pendingOf('w1')).toBe(true)
      dismissLaunch('w1')
      await vi.advanceTimersByTimeAsync(0)
      expect(stallOf('w1')).toBeUndefined()
      expect(failedOf('w1')).toBe(true)
      expect(pendingOf('w1')).toBe(false)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(write.mock.calls).toEqual([])
    })

    it('Try again after the cap: a second cap shows the card again with nothing typed, and main\'s ready types the flush, then the line', async () => {
      let answer = 'timeout'
      const baselineReady = vi.fn(() => Promise.resolve({ success: true, data: answer }))
      const write = vi.fn()
      launchAgents([{ id: 'w1', agentCommand: 'codex --yolo', shellType: 'powershell' }], { write, accounts: null, baselineReady })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
      // Within the patience the cap is asked again by itself, the card saying the agent is starting; nothing is typed.
      expect(stallOf('w1')).toEqual({ agent: 'OpenAI Codex', waiting: true, starting: true })
      await vi.advanceTimersByTimeAsync(LAUNCH_PATIENCE_MS + LAUNCH_REASK_MS)
      expect(stallOf('w1')).toEqual({ agent: 'OpenAI Codex', waiting: false })
      const asked = baselineReady.mock.calls.length
      await vi.advanceTimersByTimeAsync(60_000)
      expect(baselineReady).toHaveBeenCalledTimes(asked) // past the patience: only Try again asks again
      expect(write.mock.calls).toEqual([])
      retryLaunch('w1')
      expect(stallOf('w1')).toEqual({ agent: 'OpenAI Codex', waiting: true })
      retryLaunch('w1') // pressed again while it waits: no second ask
      await vi.advanceTimersByTimeAsync(0)
      expect(baselineReady).toHaveBeenCalledTimes(asked + 1)
      expect(stallOf('w1')).toEqual({ agent: 'OpenAI Codex', waiting: true })
      answer = 'ready'
      await vi.advanceTimersByTimeAsync(LAUNCH_REASK_MS)
      expect(write.mock.calls).toEqual([['w1', '\r']])
      expect(stallOf('w1')).toBeUndefined()
      // The line's own wait hits the cap too: the starting card, then the card, the line not typed, until Try again finds the
      // flush's prompt read.
      answer = 'timeout'
      await vi.advanceTimersByTimeAsync(COMMAND_DELAY_MS)
      expect(stallOf('w1')).toEqual({ agent: 'OpenAI Codex', waiting: true, starting: true })
      await vi.advanceTimersByTimeAsync(LAUNCH_PATIENCE_MS + LAUNCH_REASK_MS)
      expect(stallOf('w1')).toEqual({ agent: 'OpenAI Codex', waiting: false })
      expect(write.mock.calls).toEqual([['w1', '\r']])
      expect(pendingOf('w1')).toBe(true)
      answer = 'ready'
      retryLaunch('w1')
      await vi.advanceTimersByTimeAsync(0)
      expect(write.mock.calls).toEqual([['w1', '\r'], ['w1', 'codex --yolo\r']])
      expect(stallOf('w1')).toBeUndefined()
      expect(pendingOf('w1')).toBe(false)
      expect(failedOf('w1')).toBe(false)
    })

    it('main\'s word that the terminal is gone ends the launch with no card; a terminal closed while the card shows ends it too', async () => {
      const write = vi.fn()
      launchAgents([{ id: 'w1', agentCommand: 'agy', shellType: 'powershell' }], { write, accounts: null, baselineReady: () => Promise.resolve({ success: true, data: 'gone' }) })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write.mock.calls).toEqual([])
      expect(useLaunchStalls.getState().stalls).toEqual({})
      expect(failedOf('w1')).toBe(true)
      useTerminalStore.setState({ terminals: [{ id: 'w1', name: 'a', color: '', shellType: 'powershell', cwd: 'C:/', fontSize: 1, theme: '', fontFamily: '', agentCommand: 'agy' }] })
      const ask = vi.fn().mockResolvedValue({ success: true, data: 'timeout' })
      launchAgents([{ id: 'w1', agentCommand: 'agy', shellType: 'powershell' }], { write, accounts: null, baselineReady: ask })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
      expect(stallOf('w1')).toEqual({ agent: 'Gemini / Antigravity CLI', waiting: true, starting: true })
      useTerminalStore.setState({ terminals: [] })
      await vi.advanceTimersByTimeAsync(0)
      expect(stallOf('w1')).toBeUndefined()
      retryLaunch('w1') // nothing held any more
      await vi.advanceTimersByTimeAsync(60_000)
      expect(ask).toHaveBeenCalledTimes(1)
      expect(write.mock.calls).toEqual([])
    })

    it('waits on the preload by default on Windows, and on nothing elsewhere', async () => {
      const terminalBaselineReady = vi.fn(async () => ({ success: true, data: 'ready' }))
      ;(window as never as { termpolis: unknown }).termpolis = { writeToTerminal: vi.fn(), claudeTrustWorkspace: vi.fn(), terminalBaselineReady }
      __setPlatformForTests('win32')
      const write = vi.fn()
      launchAgents([{ id: 'w1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(terminalBaselineReady.mock.calls).toEqual([['w1'], ['w1']])
      expect(write).toHaveBeenLastCalledWith('w1', 'claude\r')
      // A preload without it: no reading can come, so nothing is typed and the card shows.
      ;(window as never as { termpolis: unknown }).termpolis = { writeToTerminal: vi.fn(), claudeTrustWorkspace: vi.fn() }
      const bare = vi.fn()
      launchAgents([{ id: 'w1', agentCommand: 'codex', shellType: 'powershell' }], { write: bare, accounts: null })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(bare).not.toHaveBeenCalled()
      expect(stallOf('w1')).toEqual({ agent: 'OpenAI Codex', waiting: false })
      dismissLaunch('w1')
      terminalBaselineReady.mockClear()
      for (const platform of ['linux', 'darwin', '']) {
        __setPlatformForTests(platform)
        ;(window as never as { termpolis: unknown }).termpolis = { writeToTerminal: vi.fn(), claudeTrustWorkspace: vi.fn(), terminalBaselineReady }
        const w = vi.fn()
        launchAgents([{ id: 'w1', agentCommand: 'codex', shellType: 'bash' }], { write: w, accounts: null })
        vi.advanceTimersByTime(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        expect(w).toHaveBeenLastCalledWith('w1', 'codex\r')
      }
      expect(terminalBaselineReady).not.toHaveBeenCalled()
    })
  })

  describe('default models (Settings › General › Default Models)', () => {
    const CATALOG = {
      claude: { provider: 'claude', models: [], source: 'builtin', fetchedAt: 0 },
      codex: { provider: 'codex', models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }], source: 'cli', fetchedAt: 1 },
      gemini: { provider: 'gemini', models: [{ id: 'gemini-3.8-flash-high', label: 'Flash' }], source: 'cli', fetchedAt: 1 },
    }
    beforeEach(() => {
      localStorage.clear()
      ;(window as any).termpolis = { getModelCatalog: vi.fn(async () => ({ success: true, data: CATALOG })) }
      useTerminalStore.getState().setMemoryNotice(null)
    })
    const typed = (write: ReturnType<typeof vi.fn>): string[] => write.mock.calls.map(c => c[1] as string).filter(d => d !== '\r')

    it('starts each agent on its own saved default', async () => {
      setAgentModelDefault('claude', 'haiku')
      setAgentModelDefault('codex', 'gpt-5.5')
      setAgentModelDefault('gemini', 'gemini-3.8-flash-high')
      const write = vi.fn()
      launchAgents([{ id: 'a', agentCommand: 'claude' }, { id: 'b', agentCommand: 'codex' }, { id: 'c', agentCommand: 'agy' }], { write })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(typed(write)).toEqual(['claude --model haiku\r', 'codex --model gpt-5.5\r', 'agy --model gemini-3.8-flash-high\r'])
    })

    it('adds nothing when no default is saved, and makes no catalog call', async () => {
      const write = vi.fn()
      launchAgents([{ id: 'a', agentCommand: 'codex' }], { write })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(typed(write)).toEqual(['codex\r'])
      expect((window as any).termpolis.getModelCatalog).not.toHaveBeenCalled()
    })

    it('leaves a restored command that already names its model, or resumes a session, alone', async () => {
      setAgentModelDefault('claude', 'haiku')
      const write = vi.fn()
      launchAgents([{ id: 'a', agentCommand: 'claude --model opus' }, { id: 'b', agentCommand: 'claude --resume abc' }], { write })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(typed(write)).toEqual(['claude --model opus\r', 'claude --resume abc\r'])
    })

    it('does not type a model flag after a plain shell', async () => {
      setAgentModelDefault('claude', 'haiku')
      const write = vi.fn()
      launchAgents([{ id: 'shell' }, { id: 'a', agentCommand: 'claude' }], { write })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write).not.toHaveBeenCalledWith('shell', expect.anything())
    })

    it('drops a default the agent no longer lists and says so through the injected notifier', async () => {
      setAgentModelDefault('codex', 'gpt-5.3-codex')
      const write = vi.fn()
      const notify = vi.fn()
      launchAgents([{ id: 'a', agentCommand: 'codex' }], { write, notify })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(typed(write)).toEqual(['codex\r'])
      expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Codex no longer offers your default model "gpt-5\.3-codex"/))
    })

    it("says so in the app's notice bar when no notifier is injected", async () => {
      setAgentModelDefault('gemini', 'gemini-9')
      launchAgents([{ id: 'a', agentCommand: 'agy' }], { write: vi.fn() })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(useTerminalStore.getState().memoryNotice).toMatch(/Antigravity CLI no longer offers your default model "gemini-9"/)
    })
  })

  // MODELS-R2-2: the same defaults on the account-aware path (Welcome, the palette, workspace restore, "New terminal on
  // <account>"). Main builds the line the shell is typed, around the command the renderer hands it, so the default has to be
  // IN that command: nothing else carries it onto an account launch.
  describe('default models on an account launch (MODELS-R2-2)', () => {
    const CATALOG = {
      claude: { provider: 'claude', models: [], source: 'builtin', fetchedAt: 0 },
      codex: { provider: 'codex', models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }], source: 'cli', fetchedAt: 1 },
      gemini: { provider: 'gemini', models: [{ id: 'gemini-3.8-flash-high', label: 'Flash' }], source: 'cli', fetchedAt: 1 },
    }
    const bridge = () => ({
      launchAccount: vi.fn(async (_agent: string, id: string | null) => ({ success: true, data: { accountId: id ?? 'acc_pref' } })),
      launchLine: vi.fn(async (req: { command: string; accountId: string | null }) => ({
        success: true, data: { line: `unset X && ${req.command}`, accountId: req.accountId, explicit: true },
      })),
    })
    const typedLines = (write: ReturnType<typeof vi.fn>): string[] => write.mock.calls.map((c) => c[1] as string).filter((d) => d !== '\r')
    beforeEach(() => {
      localStorage.clear()
      ;(window as any).termpolis = { getModelCatalog: vi.fn(async () => ({ success: true, data: CATALOG })) }
      useTerminalStore.getState().setMemoryNotice(null)
    })

    it('hands main the command with the saved default, and types the line main built from it', async () => {
      setAgentModelDefault('claude', 'haiku')
      setAgentModelDefault('codex', 'gpt-5.5')
      setAgentModelDefault('gemini', 'gemini-3.8-flash-high')
      const write = vi.fn()
      const accounts = bridge()
      launchAgents([
        { id: 'a', agentCommand: 'claude', shellType: 'bash', agentAccountId: 'acc_b' },
        { id: 'b', agentCommand: 'codex', shellType: 'bash' },
        { id: 'c', agentCommand: 'agy', shellType: 'bash' },
      ], { write, accounts: accounts as never })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(accounts.launchLine.mock.calls.map((c) => c[0].command)).toEqual(['claude --model haiku', 'codex --model gpt-5.5', 'agy --model gemini-3.8-flash-high'])
      expect(typedLines(write)).toEqual(['unset X && claude --model haiku\r', 'unset X && codex --model gpt-5.5\r', 'unset X && agy --model gemini-3.8-flash-high\r'])
    })

    it('leaves a command that already names its model, or resumes a session, as it is', async () => {
      setAgentModelDefault('claude', 'haiku')
      const write = vi.fn()
      const accounts = bridge()
      launchAgents([
        { id: 'a', agentCommand: 'claude --model opus', shellType: 'bash', agentAccountId: 'acc_b' },
        { id: 'b', agentCommand: 'claude --resume abc', shellType: 'bash', agentAccountId: 'acc_b' },
      ], { write, accounts: accounts as never })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(accounts.launchLine.mock.calls.map((c) => c[0].command)).toEqual(['claude --model opus', 'claude --resume abc'])
    })

    it('drops a saved default the agent no longer lists, and says so, on an account launch too', async () => {
      setAgentModelDefault('gemini', 'gemini-9')
      const write = vi.fn()
      const accounts = bridge()
      launchAgents([{ id: 'c', agentCommand: 'agy', shellType: 'bash' }], { write, accounts: accounts as never })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(accounts.launchLine.mock.calls.map((c) => c[0].command)).toEqual(['agy'])
      expect(useTerminalStore.getState().memoryNotice).toMatch(/Antigravity CLI no longer offers your default model "gemini-9"/)
    })
  })

  // The launch gate in useAutoPrimer takes agentCommand as proof of a launch, and every caller
  // records it before this types it: until the command is in, the terminal holds only its shell.
  describe('the agent launch pending flag', () => {
    const seed = (id: string, agentCommand: string): void =>
      useTerminalStore.setState({ terminals: [{ id, name: 'a', color: '', shellType: 'bash', cwd: '/', fontSize: 1, theme: '', fontFamily: '', agentCommand }] })
    const pendingOf = (id: string): boolean | undefined => useTerminalStore.getState().terminals.find((t) => t.id === id)?.agentLaunchPending
    const failedOf = (id: string): boolean | undefined => useTerminalStore.getState().terminals.find((t) => t.id === id)?.agentLaunchFailed
    afterEach(() => useTerminalStore.setState({ terminals: [] }))

    it('is set until the bare command is typed, and cleared once it is', () => {
      seed('p1', 'codex')
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'codex' }], { write, accounts: null })
      expect(pendingOf('p1')).toBe(true)
      vi.advanceTimersByTime(SHELL_SETTLE_MS)
      expect(pendingOf('p1')).toBe(true) // the flush newline is not the command
      vi.advanceTimersByTime(COMMAND_DELAY_MS)
      expect(write).toHaveBeenLastCalledWith('p1', 'codex\r')
      expect(pendingOf('p1')).toBe(false)
    })

    it("is cleared once main's line is typed on an account, and when the line is refused", async () => {
      seed('p2', 'codex')
      const write = vi.fn()
      const accounts = {
        launchAccount: vi.fn(async () => ({ success: true, data: { accountId: 'acc' } })),
        launchLine: vi.fn(async () => ({ success: true, data: { line: 'X=1 codex', accountId: 'acc', explicit: true } })),
      }
      launchAgents([{ id: 'p2', agentCommand: 'codex' }], { write, accounts: accounts as never, onLaunched: vi.fn() })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
      expect(pendingOf('p2')).toBe(true)
      await vi.advanceTimersByTimeAsync(COMMAND_DELAY_MS)
      expect(write).toHaveBeenLastCalledWith('p2', 'X=1 codex\r')
      expect(pendingOf('p2')).toBe(false)

      expect(failedOf('p2')).toBe(false)

      accounts.launchLine.mockResolvedValueOnce({ success: false, error: 'no' } as never)
      launchAgents([{ id: 'p2', agentCommand: 'codex' }], { write, accounts: accounts as never, onRefused: vi.fn() })
      expect(pendingOf('p2')).toBe(true)
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(pendingOf('p2')).toBe(false)
      expect(failedOf('p2')).toBe(true) // a plain shell: kept unprimed
    })

    it('marks the launch failed when typing the bare command throws, and pending again on a relaunch', () => {
      seed('p3', 'codex')
      const write = vi.fn((_id: string, data: string) => { if (data.startsWith('codex')) throw new Error('gone') })
      launchAgents([{ id: 'p3', agentCommand: 'codex' }], { write, accounts: null })
      vi.advanceTimersByTime(SHELL_SETTLE_MS)
      expect(() => vi.advanceTimersByTime(COMMAND_DELAY_MS)).toThrow('gone')
      expect(pendingOf('p3')).toBe(false)
      expect(failedOf('p3')).toBe(true)
      launchAgents([{ id: 'p3', agentCommand: 'codex' }], { write: vi.fn(), accounts: null })
      expect(pendingOf('p3')).toBe(true)
      expect(failedOf('p3')).toBe(false)
    })

    it('marks the launch failed when building the account line rejects', async () => {
      seed('p4', 'codex')
      const write = vi.fn()
      const accounts = {
        launchAccount: vi.fn(async () => ({ success: true, data: { accountId: 'acc' } })),
        launchLine: vi.fn(async () => { throw new Error('ipc gone') }),
      }
      const swallow = (e: unknown): void => { if (!(e instanceof Error) || e.message !== 'ipc gone') throw e }
      process.on('unhandledRejection', swallow)
      try {
        launchAgents([{ id: 'p4', agentCommand: 'codex' }], { write, accounts: accounts as never })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        await Promise.resolve()
      } finally {
        process.off('unhandledRejection', swallow)
      }
      expect(write).not.toHaveBeenCalledWith('p4', expect.stringContaining('codex'))
      expect(pendingOf('p4')).toBe(false)
      expect(failedOf('p4')).toBe(true)
    })
  })
  // PowerShell on macOS and Linux starts slowly, and what is typed before its line editor is up is
  // echoed by the terminal and then read again without its Enter: the agent's line sat unsent at
  // the prompt, and the memory pointer was pasted onto it (the macOS soak of 2026-11-23, a restored
  // workspace). Its shell integration reports each prompt (OSC 9;9), so the launch waits for the
  // first one before it types anything.
  describe('a PowerShell that is still starting, off Windows', () => {
    const PROMPT = '\x1b]9;9;/Users/me/repo\x07PS /Users/me/repo> '
    const reads = (...outputs: string[]) => {
      let at = 0
      return vi.fn(async (_id: string) => ({ success: true, data: { output: outputs[Math.min(at++, outputs.length - 1)], nextOffset: 0 } }))
    }
    const bridge = (readTerminalBuffer: unknown) => {
      ;(window as never as { termpolis: unknown }).termpolis = { writeToTerminal: vi.fn(), claudeTrustWorkspace: vi.fn(), readTerminalBuffer }
    }
    const pendingOf = (id: string) => useTerminalStore.getState().terminals.find((t) => t.id === id)?.agentLaunchPending

    beforeEach(() => {
      __setPlatformForTests('darwin')
      useTerminalStore.setState({ terminals: [{ id: 'p1', name: 'a', color: '', shellType: 'powershell', cwd: '/', fontSize: 1, theme: '', fontFamily: '', agentCommand: 'claude' }] })
    })
    afterEach(() => {
      __setPlatformForTests(null)
      delete (window as never as { termpolis?: unknown }).termpolis
    })

    it('types nothing, the flush included, until its shell has printed its first prompt', async () => {
      const read = reads('', '', PROMPT)
      bridge(read)
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })

      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
      expect(read).toHaveBeenCalledTimes(1)
      expect(read).toHaveBeenCalledWith('p1')
      await vi.advanceTimersByTimeAsync(PROMPT_POLL_MS)
      expect(read).toHaveBeenCalledTimes(2)
      expect(write).not.toHaveBeenCalled()
      // The launch gate stays shut meanwhile: the terminal holds only its shell.
      expect(pendingOf('p1')).toBe(true)

      await vi.advanceTimersByTimeAsync(PROMPT_POLL_MS)
      expect(write.mock.calls).toEqual([['p1', '\r']])
      await vi.advanceTimersByTimeAsync(COMMAND_DELAY_MS)
      expect(write.mock.calls).toEqual([['p1', '\r'], ['p1', 'claude\r']])
      expect(pendingOf('p1')).toBe(false)
    })

    it('types on the timer as before once its prompt is already there', async () => {
      bridge(reads(PROMPT))
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
      expect(write.mock.calls).toEqual([['p1', '\r']])
      await vi.advanceTimersByTimeAsync(COMMAND_DELAY_MS)
      expect(write).toHaveBeenLastCalledWith('p1', 'claude\r')
    })

    it('finds the report after whatever the profile printed first', async () => {
      bridge(reads('Loading personal and system profiles took 812ms.\r\n\x1b]9;9;/x\x07PS /x> '))
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'codex', shellType: 'powershell' }], { write, accounts: null })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write.mock.calls).toEqual([['p1', '\r'], ['p1', 'codex\r']])
    })

    it('types it anyway once PROMPT_WAIT_MS has gone by with no prompt reported (the integration off)', async () => {
      const read = reads('')
      bridge(read)
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
      await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MS - 1)
      expect(write).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(PROMPT_POLL_MS)
      expect(write.mock.calls).toEqual([['p1', '\r']])
      await vi.advanceTimersByTimeAsync(COMMAND_DELAY_MS)
      expect(write).toHaveBeenLastCalledWith('p1', 'claude\r')
      const looks = read.mock.calls.length
      await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MS)
      expect(read).toHaveBeenCalledTimes(looks) // it stops looking
    })

    it.each([
      ['the read fails', vi.fn(async () => ({ success: false, error: 'gone' }))],
      ['the read rejects', vi.fn(async () => { throw new Error('ipc gone') })],
      ['the read answers nothing', vi.fn(async () => undefined)],
    ])('types on the timer as before when %s', async (_why, read) => {
      bridge(read)
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write.mock.calls).toEqual([['p1', '\r'], ['p1', 'claude\r']])
    })

    it('types on the timer as before on a preload without the buffer read', async () => {
      bridge(undefined)
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write.mock.calls).toEqual([['p1', '\r'], ['p1', 'claude\r']])
    })

    it('waits only for the PowerShell terminal: the others in the launch go on the timer', async () => {
      const read = reads('')
      bridge(read)
      const write = vi.fn()
      launchAgents(
        [
          { id: 'p1', agentCommand: 'claude', shellType: 'powershell' },
          { id: 'z1', agentCommand: 'codex', shellType: 'zsh' },
        ],
        { write, accounts: null },
      )
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write.mock.calls).toEqual([['z1', '\r'], ['z1', 'codex\r']])
      expect(read.mock.calls.every((c) => c[0] === 'p1')).toBe(true)
    })

    // Windows' console keeps what is typed before PowerShell reads it, with its Enter, so its launch does not read for the prompt; on
    // Windows it waits only on main's console baseline (HOLD-C R8 H8-7), here answering ready at once.
    it.each([['win32'], ['']])('does not wait on platform %j', async (platform) => {
      __setPlatformForTests(platform)
      const read = reads('')
      bridge(read)
      const bridged = (window as never as { termpolis: Record<string, unknown> }).termpolis
      bridged.terminalBaselineReady = vi.fn(async () => ({ success: true, data: 'ready' }))
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
      expect(write.mock.calls).toEqual([['p1', '\r'], ['p1', 'claude\r']])
      expect(read).not.toHaveBeenCalled()
    })

    describe('a terminal closed or replaced while its launch waits', () => {
      const p1 = { id: 'p1', name: 'a', color: '', shellType: 'powershell' as const, cwd: '/', fontSize: 1, theme: '', fontFamily: '', agentCommand: 'claude' }
      const close = () => useTerminalStore.setState({ terminals: [] })
      const reopen = () => useTerminalStore.setState({ terminals: [{ ...p1 }] })

      it('types nothing, and stops looking, once the terminal is closed before its prompt came', async () => {
        const read = reads('')
        bridge(read)
        const write = vi.fn()
        launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
        close()
        await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MS + COMMAND_DELAY_MS)
        expect(write).not.toHaveBeenCalled()
        expect(read).toHaveBeenCalledTimes(1)
      })

      it('types nothing at a new shell that comes back under the same id', async () => {
        const read = reads('', PROMPT)
        bridge(read)
        const write = vi.fn()
        launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
        close()
        reopen()
        await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MS + COMMAND_DELAY_MS)
        expect(write).not.toHaveBeenCalled()
      })

      it('types nothing when it is closed during the shell settle, before the first look', async () => {
        const read = reads(PROMPT)
        bridge(read)
        const write = vi.fn()
        launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
        close()
        reopen()
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        expect(write).not.toHaveBeenCalled()
        expect(read).not.toHaveBeenCalled()
      })

      it('types nothing when it is closed while its output is being read', async () => {
        const read = vi.fn(async () => {
          close()
          return { success: true, data: { output: PROMPT, nextOffset: 0 } }
        })
        bridge(read)
        const write = vi.fn()
        launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        expect(write).not.toHaveBeenCalled()
      })

      it('sends the flush but not the command when it is closed between the two', async () => {
        bridge(reads(PROMPT))
        const write = vi.fn()
        launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
        expect(write.mock.calls).toEqual([['p1', '\r']])
        close()
        reopen()
        await vi.advanceTimersByTimeAsync(COMMAND_DELAY_MS)
        expect(write.mock.calls).toEqual([['p1', '\r']])
      })

      it('waits for a terminal added to the store after the launch began, and launches it', async () => {
        close()
        bridge(reads('', PROMPT))
        const write = vi.fn()
        launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
        reopen()
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + PROMPT_POLL_MS + COMMAND_DELAY_MS)
        expect(write.mock.calls).toEqual([['p1', '\r'], ['p1', 'claude\r']])
      })

      it('types nothing at a terminal added after the launch began and closed before its prompt', async () => {
        close()
        bridge(reads(''))
        const write = vi.fn()
        launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
        reopen()
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
        close()
        await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MS + COMMAND_DELAY_MS)
        expect(write).not.toHaveBeenCalled()
      })

      it('stops watching the store once its launch is done', async () => {
        bridge(reads(PROMPT))
        const write = vi.fn()
        launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
        await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS + COMMAND_DELAY_MS)
        expect(write).toHaveBeenLastCalledWith('p1', 'claude\r')
        const before = write.mock.calls.length
        close()
        reopen()
        await vi.advanceTimersByTimeAsync(PROMPT_WAIT_MS)
        expect(write).toHaveBeenCalledTimes(before)
      })
    })

    it('waits on Linux as on macOS', async () => {
      __setPlatformForTests('linux')
      bridge(reads('', PROMPT))
      const write = vi.fn()
      launchAgents([{ id: 'p1', agentCommand: 'claude', shellType: 'powershell' }], { write, accounts: null })
      await vi.advanceTimersByTimeAsync(SHELL_SETTLE_MS)
      expect(write).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(PROMPT_POLL_MS + COMMAND_DELAY_MS)
      expect(write.mock.calls).toEqual([['p1', '\r'], ['p1', 'claude\r']])
    })
  })
})
