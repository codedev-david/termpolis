// @vitest-environment node
//
// The prompt's hold on its terminal (mcpServer.ts holding, HOLD-C R5 H5-4): submit_prompt and the phone's message take the terminal's
// lease at their first key and keep it to their Enter, checking it right before each key. The phone's text and its Enter are two writes
// SUBMIT_SETTLE_MS apart, made by main under one hold (writeThenEnter): fused into one, Codex reads `hello\r` as a pasted burst and leaves
// it in the composer unsent.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { executeTool, submitToTerminal, writeThenEnter, SUBMIT_HOLD_MS } from '../../src/main/mcpServer'
import type { McpToolHandlers, SubmitClock, TerminalHold } from '../../src/main/mcpServer'
import { _resetSwitchLocksForTest, locks, relaunchLockReason, releaseLease, takeLease } from '../../src/main/accountSwitch'
import { RELAUNCH_HELD } from '../../src/shared/accountSwitch'

const E = '\x1b'
const RULE = '─'.repeat(80)
const frame = (rows: string[], title = ''): string => `${E}]0;${title}\x07${E}[H${E}[2J` + rows.map((r, i) => `${E}[${i + 1};1H${r}`).join('')
const idle = (inBox = ''): string => frame(['Claude Code', '', RULE, `❯ ${inBox}`, RULE, '  ⏵⏵ bypass permissions on'], '✳ Claude Code')
const busy = (): string => frame(['Claude Code', '❯ the task', '✢ Doing…', RULE, '❯ ', RULE, '  esc to interrupt'], '◐ Claude Code')

beforeEach(() => _resetSwitchLocksForTest())
afterEach(() => _resetSwitchLocksForTest())

/** A clock that only moves when it sleeps, logging each sleep. */
function fakeClock(log: string[] = []): SubmitClock & { t: number } {
  const c = { t: 0, now: () => c.t, sleep: async (ms: number) => { log.push(`sleep:${ms}`); c.t += ms } }
  return c
}

/** Handlers that log each write, with a hold of the caller's making (or none). */
function logging(log: string[], take?: (id: string, ms: number) => TerminalHold | string, extra: Partial<McpToolHandlers> = {}): McpToolHandlers {
  return {
    writeToTerminal: vi.fn((_id: string, text: string) => { log.push(`write:${JSON.stringify(text)}`) }),
    ...(take ? { takeTerminal: take } : {}),
    ...extra,
  } as unknown as McpToolHandlers
}

/** A hold that logs what is asked of it; `lost` says when it is no longer held. */
function hold(log: string[], lost: () => boolean = () => false): (id: string, ms: number) => TerminalHold {
  return (id, ms) => {
    log.push(`take:${id}:${ms}`)
    return { held: () => { log.push('held?'); return !lost() }, release: () => { log.push('release') } }
  }
}

describe('writeThenEnter', () => {
  it('writes the text, waits, then writes the Enter alone, in that order', async () => {
    const log: string[] = []
    expect(await writeThenEnter(logging(log), 't1', 'hello\r', 150, fakeClock(log))).toEqual({ success: true })
    expect(log).toEqual(['write:"hello"', 'sleep:150', 'write:"\\r"'])
  })

  it('splits only the final Enter of a bracketed multi-line paste, and a bare newline terminator too', async () => {
    const log: string[] = []
    await writeThenEnter(logging(log), 't1', `${E}[200~one\rtwo${E}[201~\r`, 150, fakeClock())
    await writeThenEnter(logging(log), 't1', 'ship it\n', 150, fakeClock())
    await writeThenEnter(logging(log), 't1', 'two\r\n', 150, fakeClock())
    expect(log).toEqual([`write:${JSON.stringify(`${E}[200~one\rtwo${E}[201~`)}`, 'write:"\\r"', 'write:"ship it"', 'write:"\\n"', 'write:"two"', 'write:"\\r\\n"'])
  })

  it('writes text with no Enter at its end, or only an Enter, as one write, with no pause and no hold', async () => {
    const log: string[] = []
    const take = vi.fn(hold(log))
    await writeThenEnter(logging(log, take), 't1', `${E}[B`, 150, fakeClock(log))
    await writeThenEnter(logging(log, take), 't1', '\r', 150, fakeClock(log))
    expect(log).toEqual([`write:${JSON.stringify(`${E}[B`)}`, 'write:"\\r"'])
    expect(take).not.toHaveBeenCalled()
  })

  it('waits at most two seconds, and never less than nothing', async () => {
    const log: string[] = []
    await writeThenEnter(logging([]), 't1', 'a\r', 60_000, fakeClock(log))
    await writeThenEnter(logging([]), 't1', 'a\r', -5, fakeClock(log))
    expect(log).toEqual(['sleep:2000', 'sleep:0'])
  })

  it('presses no Enter when the text did not go, and fails when the Enter did not', async () => {
    const log: string[] = []
    const failing = (bad: string): McpToolHandlers => ({
      writeToTerminal: (_id: string, text: string) => { if (text === bad) throw new Error('terminal is gone'); log.push(`write:${JSON.stringify(text)}`) },
    }) as unknown as McpToolHandlers
    await expect(writeThenEnter(failing('hello'), 't1', 'hello\r', 150, fakeClock(log))).rejects.toThrow('terminal is gone')
    expect(log).toEqual([])
    await expect(writeThenEnter(failing('\r'), 't1', 'hello\r', 150, fakeClock(log))).rejects.toThrow('terminal is gone')
    expect(log).toEqual(['write:"hello"', 'sleep:150'])
  })

  it('really does wait on the default clock', async () => {
    const started = Date.now()
    await writeThenEnter(logging([]), 't1', 'hello\r', 60)
    expect(Date.now() - started).toBeGreaterThanOrEqual(50)
  })

  it('holds the terminal from the text to the Enter: taken once, checked right before each write, let go after', async () => {
    const log: string[] = []
    await writeThenEnter(logging(log, hold(log)), 't1', 'hi\r', 150, fakeClock(log))
    expect(log).toEqual(['take:t1:5000', 'held?', 'write:"hi"', 'sleep:150', 'held?', 'write:"\\r"', 'release'])
  })

  it('writes nothing when the hold can\'t be had, with the words of what holds the terminal', async () => {
    const log: string[] = []
    const handlers = logging(log, () => RELAUNCH_HELD.account)
    await expect(writeThenEnter(handlers, 't1', 'hi\r', 150, fakeClock(log))).rejects.toThrow(RELAUNCH_HELD.account)
    expect(log).toEqual([])
  })

  it('presses no Enter once the hold was lost in the pause, and lets it go: the lock\'s words, or the send\'s own', async () => {
    for (const [lock, words] of [[undefined, RELAUNCH_HELD.submit], [() => RELAUNCH_HELD.worker, RELAUNCH_HELD.worker]] as const) {
      const log: string[] = []
      let lost = false
      const clock: SubmitClock = { now: () => 0, sleep: async () => { lost = true } }
      const handlers = logging(log, hold(log, () => lost), lock ? { relaunchLock: lock } : {})
      await expect(writeThenEnter(handlers, 't1', 'hi\r', 150, clock)).rejects.toThrow(words)
      expect(log).toEqual(['take:t1:5000', 'held?', 'write:"hi"', 'held?', 'release'])
    }
  })

  it('without takeTerminal, checks the relaunch lock right before each write', async () => {
    const log: string[] = []
    let locked: string | null = null
    const clock: SubmitClock = { now: () => 0, sleep: async () => { locked = RELAUNCH_HELD.account } }
    const handlers = logging(log, undefined, { relaunchLock: () => locked })
    await expect(writeThenEnter(handlers, 't1', 'hi\r', 150, clock)).rejects.toThrow(RELAUNCH_HELD.account)
    expect(log).toEqual(['write:"hi"'])
  })

  it('on the real lease: the terminal is the send\'s in the pause, and free after the Enter', async () => {
    const take = (id: string, ms: number): TerminalHold | string => {
      const now = Date.now()
      const lease = takeLease(id, 'submit', now, now + ms)
      return lease ? { held: () => lease.held(), release: () => releaseLease(lease) } : (relaunchLockReason(id, now) ?? 'held')
    }
    const seen: Array<string | null> = []
    const clock: SubmitClock = { now: () => 0, sleep: async () => { seen.push(relaunchLockReason('t1')) } }
    await writeThenEnter(logging([], take), 't1', 'hi\r', 150, clock)
    expect(seen).toEqual([RELAUNCH_HELD.submit])
    expect(locks.get('t1')).toBeUndefined()
  })
})

describe('submitToTerminal under the hold (H5-4)', () => {
  /** Claude Code at its idle box, the text echoed once typed, taken once entered. */
  function claude(log: string[], take?: (id: string, ms: number) => TerminalHold | string, extra: Partial<McpToolHandlers> = {}) {
    const typed: string[] = []
    const handlers = {
      listTerminals: () => [{ id: 't1', name: 'Claude (Build)', shellType: 'powershell', cwd: '/p' }],
      readOutput: () => (typed.includes('\r') ? busy() : idle(typed.join(''))),
      writeToTerminal: (_id: string, text: string) => { typed.push(text); log.push(`write:${JSON.stringify(text)}`) },
      ...(take ? { takeTerminal: take } : {}),
      ...extra,
    } as unknown as McpToolHandlers
    return handlers
  }

  it('takes the hold at its first key for SUBMIT_HOLD_MS, checks it before each, and lets it go once done', async () => {
    const log: string[] = []
    const res = await submitToTerminal(claude(log, hold(log)), 't1', 'go', fakeClock())
    expect(res.submitted).toBe(true)
    expect(log[0]).toBe(`take:t1:${SUBMIT_HOLD_MS}`)
    expect(log.filter((l) => l === `take:t1:${SUBMIT_HOLD_MS}`)).toHaveLength(1)
    const writes = log.flatMap((l, i) => (l.startsWith('write:') ? [i] : []))
    expect(writes.length).toBeGreaterThanOrEqual(2)
    for (const i of writes) expect(log[i - 1]).toBe('held?')
    expect(log.at(-1)).toBe('release')
    // Long enough for every clear, the echo's wait, the settle and both Enters.
    expect(SUBMIT_HOLD_MS).toBeGreaterThan(10_000)
  })

  it('a switch that took the terminal between its text and its Enter gets no Enter: the call ends with the lock\'s words', async () => {
    const log: string[] = []
    let lost = false
    let box = ''
    // The text goes in and echoes; then the switch has the terminal.
    const handlers = claude(log, hold(log, () => lost), {
      writeToTerminal: (_id: string, text: string) => { log.push(`write:${JSON.stringify(text)}`); box += text; lost = true },
      readOutput: () => idle(box),
    })
    await expect(submitToTerminal(handlers, 't1', 'go', fakeClock())).rejects.toThrow(RELAUNCH_HELD.submit)
    expect(log.filter((l) => l.startsWith('write:'))).toEqual(['write:"go"'])
    expect(log.at(-1)).toBe('release')
  })

  it('types nothing into a terminal a switch holds when it starts', async () => {
    const log: string[] = []
    await expect(submitToTerminal(claude(log, () => RELAUNCH_HELD.account), 't1', 'go', fakeClock())).rejects.toThrow(RELAUNCH_HELD.account)
    expect(log).toEqual([])
  })
})

describe('write_to_terminal while a prompt is being sent (executeTool)', () => {
  it('a submit waits behind it; a raw write is refused with its words; the phone\'s message goes through writeThenEnter', async () => {
    const log: string[] = []
    const handlers = {
      listTerminals: () => [{ id: 't1', name: 'Claude (Build)', shellType: 'powershell', cwd: '/p' }],
      readOutput: () => idle(),
      writeToTerminal: (_id: string, text: string) => { log.push(`write:${JSON.stringify(text)}`) },
      relaunchLock: () => RELAUNCH_HELD.submit,
      takeTerminal: () => RELAUNCH_HELD.submit,
    } as unknown as McpToolHandlers
    // The raw write: refused at once.
    await expect(executeTool('write_to_terminal', { terminalId: 't1', text: 'x' }, handlers)).rejects.toThrow(RELAUNCH_HELD.submit)
    // The submit gets past the lock check and waits its turn at the terminal: its first key finds the hold taken.
    await expect(executeTool('write_to_terminal', { terminalId: 't1', text: 'go', submit: true }, handlers)).rejects.toThrow(RELAUNCH_HELD.submit)
    expect(log).toEqual([])
  })

  it('enterAfterMs routes the phone\'s message through writeThenEnter, a held terminal refusing it', async () => {
    const log: string[] = []
    const free = logging(log, hold(log))
    expect(await executeTool('write_to_terminal', { terminalId: 't1', text: 'hi\r', enterAfterMs: 0 }, free)).toEqual({ success: true })
    expect(log).toEqual(['take:t1:5000', 'held?', 'write:"hi"', 'held?', 'write:"\\r"', 'release'])
    const held = logging([], undefined, { relaunchLock: () => RELAUNCH_HELD.account })
    await expect(executeTool('write_to_terminal', { terminalId: 't1', text: 'hi\r', enterAfterMs: 0 }, held)).rejects.toThrow(RELAUNCH_HELD.account)
  })

  it('enterAfterMs with no text writes the empty text as it is, with no Enter to wait for and no hold', async () => {
    const log: string[] = []
    expect(await executeTool('write_to_terminal', { terminalId: 't1', enterAfterMs: 0 }, logging(log, hold(log)))).toEqual({ success: true })
    expect(log).toEqual(['write:""'])
  })
})
