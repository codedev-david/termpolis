// HOLD-C R8 (the lead's ruling of 2026-11-30): the shared wait a Windows launch makes before it types. Only main's 'ready' types;
// its cap (or any answer that is not one of main's) types nothing and holds the launch at the card, whose Try again asks again.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BASELINE_CAP_SECONDS, LAUNCH_PATIENCE_MS, LAUNCH_REASK_MS, agentLabel, baselineAnswer, dismissLaunch, retryLaunch, untilBaseline,
  useLaunchStalls,
} from '../../src/renderer/src/lib/launchStall'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import { readFileSync } from 'fs'
import { join } from 'path'

const READY = { success: true, data: 'ready' }
const TIMEOUT = { success: true, data: 'timeout' }
const GONE = { success: true, data: 'gone' }
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const stallOf = (id: string) => useLaunchStalls.getState().stalls[id]
const term = (id: string) => ({ id, name: id, color: '', shellType: 'powershell', cwd: 'C:/', fontSize: 1, theme: '', fontFamily: '' })

afterEach(() => {
  for (const id of Object.keys(useLaunchStalls.getState().stalls)) dismissLaunch(id)
  useLaunchStalls.setState({ stalls: {} })
  useTerminalStore.setState({ terminals: [] })
})

describe('baselineAnswer', () => {
  it.each([
    [READY, 'ready'], [GONE, 'gone'], [TIMEOUT, 'timeout'],
    [{ success: true, data: true }, 'timeout'], [{ success: true, data: false }, 'timeout'], [{ success: true }, 'timeout'],
    [{ success: false, data: 'ready' }, 'timeout'], [{ success: 'true', data: 'ready' }, 'timeout'], [{ data: 'ready' }, 'timeout'],
    [null, 'timeout'], [undefined, 'timeout'], ['ready', 'timeout'], [true, 'timeout'], [0, 'timeout'],
  ] as const)('%j is %s', (response, answer) => {
    expect(baselineAnswer(response)).toBe(answer)
  })
})

describe('agentLabel', () => {
  it.each([
    ['claude', 'Claude Code'], ['  claude --continue', 'Claude Code'], ['codex --yolo', 'OpenAI Codex'], ['agy', 'Gemini / Antigravity CLI'],
    ['gemini -m x', 'Gemini / Antigravity CLI'], ['aider --x', 'aider'], ['', 'The agent'], ['   ', 'The agent'], [undefined, 'The agent'],
    ['claudette', 'claudette'],
  ] as const)('%j is %s', (command, label) => {
    expect(agentLabel(command)).toBe(label)
  })
})

describe('the card\'s seconds are main\'s cap', () => {
  it('matches BASELINE_WAIT_MS in terminalManager.ts', () => {
    const src = readFileSync(join(__dirname, '../../src/main/terminalManager.ts'), 'utf8')
    const ms = /export const BASELINE_WAIT_MS = ([\d_]+)/.exec(src)?.[1]
    expect(Number(ms?.replace(/_/g, ''))).toBe(BASELINE_CAP_SECONDS * 1000)
  })
})

describe('untilBaseline', () => {
  it('true on ready, with no card and no stall call; the ask gets the terminal id', async () => {
    const ask = vi.fn().mockResolvedValue(READY)
    const onStall = vi.fn()
    await expect(untilBaseline('s1', 'Claude Code', ask, onStall)).resolves.toBe(true)
    expect(ask).toHaveBeenCalledWith('s1')
    expect(ask).toHaveBeenCalledTimes(1)
    expect(onStall).not.toHaveBeenCalled()
    expect(useLaunchStalls.getState().stalls).toEqual({})
  })

  it('false on gone, quietly: no card', async () => {
    const onStall = vi.fn()
    await expect(untilBaseline('s1', 'Claude Code', () => Promise.resolve(GONE), onStall)).resolves.toBe(false)
    expect(onStall).not.toHaveBeenCalled()
    expect(useLaunchStalls.getState().stalls).toEqual({})
  })

  it.each([
    ['its cap', () => Promise.resolve(TIMEOUT)],
    ['a rejection', () => Promise.reject(new Error('ipc'))],
    ['a throw', () => { throw new Error('no bridge') }],
    ['no answer at all (no bridge)', () => undefined],
    ['a boolean', () => Promise.resolve({ success: true, data: true })],
  ] as const)('on %s: the card shows, onStall runs, nothing resolves, and no second ask comes by itself', async (_why, fn) => {
    const ask = vi.fn(fn)
    const onStall = vi.fn()
    let result: boolean | null = null
    void untilBaseline('s1', 'OpenAI Codex', ask, onStall, 0).then((r) => { result = r })
    await flush()
    expect(stallOf('s1')).toEqual({ agent: 'OpenAI Codex', waiting: false })
    expect(onStall).toHaveBeenCalledTimes(1)
    expect(result).toBeNull()
    await flush()
    await new Promise((r) => setTimeout(r, 20))
    expect(ask).toHaveBeenCalledTimes(1)
    expect(result).toBeNull()
    dismissLaunch('s1')
    await flush()
    expect(result).toBe(false)
    expect(stallOf('s1')).toBeUndefined()
  })

  it('Try again shows waiting and asks once, even pressed twice; a second timeout shows the card again; then ready resolves true', async () => {
    const answers: Array<(v: unknown) => void> = []
    const ask = vi.fn(() => new Promise((r) => { answers.push(r) }))
    const onStall = vi.fn()
    let result: boolean | null = null
    void untilBaseline('s1', 'Claude Code', ask, onStall, 0).then((r) => { result = r })
    await flush()
    answers[0](TIMEOUT)
    await flush()
    expect(stallOf('s1')).toEqual({ agent: 'Claude Code', waiting: false })
    retryLaunch('s1')
    expect(stallOf('s1')).toEqual({ agent: 'Claude Code', waiting: true })
    retryLaunch('s1')
    await flush()
    expect(ask).toHaveBeenCalledTimes(2)
    answers[1](TIMEOUT)
    await flush()
    expect(stallOf('s1')).toEqual({ agent: 'Claude Code', waiting: false })
    expect(onStall).toHaveBeenCalledTimes(2)
    expect(result).toBeNull()
    retryLaunch('s1')
    await flush()
    expect(ask).toHaveBeenCalledTimes(3)
    answers[2](READY)
    await flush()
    expect(result).toBe(true)
    expect(stallOf('s1')).toBeUndefined()
    // Settled: the buttons do nothing now.
    retryLaunch('s1')
    dismissLaunch('s1')
    await flush()
    expect(ask).toHaveBeenCalledTimes(3)
  })

  it('Try again that main answers gone ends it false, quietly', async () => {
    const ask = vi.fn().mockResolvedValueOnce(TIMEOUT).mockResolvedValueOnce(GONE)
    let result: boolean | null = null
    void untilBaseline('s1', 'Claude Code', ask, undefined, 0).then((r) => { result = r })
    await flush()
    expect(stallOf('s1')).toBeDefined()
    retryLaunch('s1')
    await flush()
    expect(result).toBe(false)
    expect(stallOf('s1')).toBeUndefined()
  })

  it('Dismiss while Try again waits resolves false at once, and the late answer is ignored', async () => {
    const answers: Array<(v: unknown) => void> = []
    const ask = vi.fn(() => new Promise((r) => { answers.push(r) }))
    let result: boolean | null = null
    void untilBaseline('s1', 'Claude Code', ask, undefined, 0).then((r) => { result = r })
    await flush()
    answers[0](TIMEOUT)
    await flush()
    retryLaunch('s1')
    await flush()
    dismissLaunch('s1')
    await flush()
    expect(result).toBe(false)
    expect(stallOf('s1')).toBeUndefined()
    answers[1](READY)
    await flush()
    expect(result).toBe(false)
    expect(stallOf('s1')).toBeUndefined()
  })

  it('the terminal leaving the store ends it false; a store change that keeps it does not; nor does a terminal never in the store', async () => {
    useTerminalStore.setState({ terminals: [term('s1'), term('s2')] })
    let result: boolean | null = null
    void untilBaseline('s1', 'Claude Code', () => Promise.resolve(TIMEOUT), undefined, 0).then((r) => { result = r })
    await flush()
    useTerminalStore.setState({ terminals: [term('s1')] })
    await flush()
    expect(result).toBeNull()
    expect(stallOf('s1')).toBeDefined()
    useTerminalStore.setState({ terminals: [] })
    await flush()
    expect(result).toBe(false)
    expect(stallOf('s1')).toBeUndefined()
    // A terminal not yet in the store (the launch made it before the store saw it) waits for it to come, then go.
    let late: boolean | null = null
    void untilBaseline('s3', 'Claude Code', () => Promise.resolve(TIMEOUT), undefined, 0).then((r) => { late = r })
    await flush()
    useTerminalStore.setState({ terminals: [term('s2')] })
    await flush()
    expect(late).toBeNull()
    useTerminalStore.setState({ terminals: [term('s3')] })
    await flush()
    expect(late).toBeNull()
    useTerminalStore.setState({ terminals: [] })
    await flush()
    expect(late).toBe(false)
  })

  it('a second launch held in the same terminal owns the card; the first one ending leaves it', async () => {
    let first: boolean | null = null
    void untilBaseline('s1', 'Claude Code', () => Promise.resolve(TIMEOUT), undefined, 0).then((r) => { first = r })
    await flush()
    let second: boolean | null = null
    const ask = vi.fn().mockResolvedValueOnce(TIMEOUT).mockResolvedValueOnce(READY)
    void untilBaseline('s1', 'OpenAI Codex', ask, undefined, 0).then((r) => { second = r })
    await flush()
    expect(stallOf('s1')).toEqual({ agent: 'OpenAI Codex', waiting: false })
    retryLaunch('s1')
    await flush()
    expect(second).toBe(true)
    expect(first).toBeNull()
    expect(stallOf('s1')).toBeUndefined()
  })

  // HOLD-C R8 backfill (launchStall.ts :61, the handle built after attempt): the card's own buttons act on its launch, from the first
  // card on. Try again asks main again for this terminal and shows it waiting; Dismiss from the card shown again takes it down and ends
  // the launch, and asks nothing more.
  it("the card's Try again asks main again for its terminal, and its Dismiss clears the card and ends the launch false", async () => {
    const answers: Array<(v: unknown) => void> = []
    const ask = vi.fn((_id: string) => new Promise((r) => { answers.push(r) }))
    const onStall = vi.fn()
    let result: boolean | null = null
    void untilBaseline('s4', 'Claude Code', ask, onStall, 0).then((r) => { result = r })
    await flush()
    answers[0](TIMEOUT)
    await flush()
    expect(stallOf('s4')).toEqual({ agent: 'Claude Code', waiting: false })
    retryLaunch('s4')
    expect(stallOf('s4')).toEqual({ agent: 'Claude Code', waiting: true })
    await flush()
    expect(ask.mock.calls).toEqual([['s4'], ['s4']])
    answers[1](TIMEOUT)
    await flush()
    expect(stallOf('s4')).toEqual({ agent: 'Claude Code', waiting: false })
    expect(onStall).toHaveBeenCalledTimes(2)
    dismissLaunch('s4')
    expect(stallOf('s4')).toBeUndefined()
    await flush()
    expect(result).toBe(false)
    retryLaunch('s4')
    await flush()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(stallOf('s4')).toBeUndefined()
  })

  it('the buttons for a terminal with nothing held do nothing', () => {
    expect(() => { retryLaunch('none'); dismissLaunch('none') }).not.toThrow()
    expect(useLaunchStalls.getState().stalls).toEqual({})
  })
})

// 2.0 rc.10 (David's 2.0.0 run of 2026-12-19, a managed laptop holding each Termpolis.exe start): main's cap within the patience is
// asked again by itself, the card saying the agent is starting; only a cap after it says the agent didn't start. Only 'ready' types.
describe('untilBaseline: patience on a slow machine', () => {
  afterEach(() => { vi.useRealTimers() })

  it('caps within the patience ask again by themselves, with the starting card and one onStall, and ready then resolves true', async () => {
    vi.useFakeTimers()
    const ask = vi.fn().mockResolvedValueOnce(TIMEOUT).mockResolvedValueOnce(TIMEOUT).mockResolvedValueOnce(READY)
    const onStall = vi.fn()
    let result: boolean | null = null
    void untilBaseline('p1', 'Claude Code', ask, onStall).then((r) => { result = r })
    await flush()
    expect(stallOf('p1')).toEqual({ agent: 'Claude Code', waiting: true, starting: true })
    expect(onStall).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(LAUNCH_REASK_MS - 1)
    expect(ask).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(ask).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(LAUNCH_REASK_MS)
    await flush()
    expect(ask).toHaveBeenCalledTimes(3)
    expect(result).toBe(true)
    expect(onStall).toHaveBeenCalledTimes(1)
    expect(stallOf('p1')).toBeUndefined()
  })

  it('a cap past the patience shows the card that the agent didn\'t start, and asks nothing more by itself', async () => {
    vi.useFakeTimers()
    const ask = vi.fn().mockResolvedValue(TIMEOUT)
    const onStall = vi.fn()
    let result: boolean | null = null
    void untilBaseline('p2', 'OpenAI Codex', ask, onStall).then((r) => { result = r })
    await flush()
    await vi.advanceTimersByTimeAsync(LAUNCH_PATIENCE_MS + LAUNCH_REASK_MS)
    await flush()
    expect(stallOf('p2')).toEqual({ agent: 'OpenAI Codex', waiting: false })
    expect(onStall).toHaveBeenCalledTimes(2)
    const asked = ask.mock.calls.length
    await vi.advanceTimersByTimeAsync(LAUNCH_PATIENCE_MS)
    expect(ask).toHaveBeenCalledTimes(asked)
    expect(result).toBeNull()
    // Try again starts a new patience: its caps keep the card waiting and ask again.
    retryLaunch('p2')
    await flush()
    expect(stallOf('p2')).toEqual({ agent: 'OpenAI Codex', waiting: true })
    await vi.advanceTimersByTimeAsync(LAUNCH_REASK_MS)
    await flush()
    expect(ask).toHaveBeenCalledTimes(asked + 2)
    expect(stallOf('p2')).toEqual({ agent: 'OpenAI Codex', waiting: true })
  })

  it('an answer that is not main\'s cap (an error) goes to the card at once, within the patience', async () => {
    const ask = vi.fn(() => Promise.reject(new Error('ipc')))
    void untilBaseline('p3', 'Claude Code', ask)
    await flush()
    expect(stallOf('p3')).toEqual({ agent: 'Claude Code', waiting: false })
    await new Promise((r) => setTimeout(r, LAUNCH_REASK_MS + 20))
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('Cancel on the starting card ends it false, and its pending ask never goes', async () => {
    vi.useFakeTimers()
    const ask = vi.fn().mockResolvedValue(TIMEOUT)
    let result: boolean | null = null
    void untilBaseline('p4', 'Claude Code', ask).then((r) => { result = r })
    await flush()
    expect(stallOf('p4')?.starting).toBe(true)
    dismissLaunch('p4')
    await flush()
    expect(result).toBe(false)
    await vi.advanceTimersByTimeAsync(LAUNCH_REASK_MS * 3)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(stallOf('p4')).toBeUndefined()
  })

  it('a second launch in the same terminal takes the card; the first asks nothing more and ignores a late ready', async () => {
    vi.useFakeTimers()
    const answers: Array<(v: unknown) => void> = []
    const first = vi.fn(() => new Promise((r) => { answers.push(r) }))
    let firstResult: boolean | null = null
    void untilBaseline('p5', 'Claude Code', first).then((r) => { firstResult = r })
    await flush()
    answers[0](TIMEOUT)
    await flush()
    expect(stallOf('p5')?.agent).toBe('Claude Code')
    void untilBaseline('p5', 'OpenAI Codex', () => Promise.resolve(TIMEOUT), undefined, 0)
    await flush()
    expect(stallOf('p5')).toEqual({ agent: 'OpenAI Codex', waiting: false })
    await vi.advanceTimersByTimeAsync(LAUNCH_REASK_MS * 3)
    expect(first).toHaveBeenCalledTimes(1)
    expect(firstResult).toBeNull()
  })

  it('the patience covers a held shell and console helper (at least 74 s)', () => {
    expect(LAUNCH_PATIENCE_MS).toBeGreaterThanOrEqual(74_000)
    expect(BASELINE_CAP_SECONDS * 1000).toBeLessThan(LAUNCH_PATIENCE_MS)
  })
})
