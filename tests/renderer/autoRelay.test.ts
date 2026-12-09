// AUTORELAY (1.63.6): the automatic fresh session, step by step, and every way it can fail. The rule under every
// failure: before the quit, nothing is pressed and the old session keeps running; after it, Go back resumes it.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  runAutoRelay, runGoBack, startAutoRelay, startGoBack, cancelAutoRelay, noteRelayKey, relayViewOf, subscribeRelayViews,
  clearRelayView, relayRunning, noteRemoteInput, listenRemoteInput, REMOTE_QUIET_MS, resetAutoRelayForTests, autoRelayOn, setAutoRelayOn, isUserKey, relayWatchingLate, checkRelayWatch, endRelayWatch,
  WATCH_FIRST_MS, WATCH_EVERY_MS,
  COUNTDOWN_S, CLEAN_POLL_MS, OFFER_WAIT_MS, MAX_WRITES, MAX_SWITCH_TRIES, TYPING_QUIET_MS, RECEIPT_WAIT_MS, RECEIPT_POLL_MS, AUTO_RELAY_KEY,
  DIALOG_BOUND_MS, DIALOG_BOUND_TEXT, DIALOG_TEXT, sessionMark, AGENT_STOPPED_TEXT, workingFresh, workingFreshText,
  type AutoRelayDeps, type GoBackDeps, type RelayView, type RelayResume, type RelayApi,
} from '../../src/renderer/src/lib/autoRelay'
import { HANDOFF_PROMPT, type RelayResult } from '../../src/renderer/src/lib/relay'
import { RELAY_FIRST_PROMPT } from '../../src/shared/relayLaunch'
import type { RelayProbe, RelayReceipt, RelayPrepareResult, RelayWriteResult } from '../../src/renderer/src/types'

const ID = 'mem-1790000000000-1-abcdef'
const ID2 = 'mem-1790000000001-2-fedcba'
const OLD = '0b0e0f2a-1c2d-4e5f-8a9b-0c1d2e3f4a5b'
const NONCE = 'n0nce'.repeat(5) + 'ab'
const LINE = `TERMPOLIS_RELAY_NONCE=${NONCE} claude "${RELAY_FIRST_PROMPT}"\r`
const T0 = 1_000_000_000
const CLEAN: RelayProbe = { known: true, sessionId: OLD, context: 150_000, turnEnded: true, queued: 0, live: [], busy: false, firstCalls: [], lastCalls: [] }
const MID_TURN: RelayProbe = { ...CLEAN, turnEnded: false, busy: true }
const PASTE = (p: string) => `\x1b[200~${p}\x1b[201~`

/** A pane with Claude in it: a clock that moves with every sleep, the handoff id once it is asked for, an exit on the
 *  second Ctrl+C, and main's relay API. Tests change `probe`, `key`, `draft` and the hooks as the run goes.
 *  GOBACKRACE: main's busy probe also carries `notedAt` (main's clock when a SessionStart hook last pointed the pane at
 *  its transcript) and `at` (main's clock now); this rig's main clock is `t`. Once a resume line is typed, the old
 *  session comes up `startMs` later (null: never): its SessionStart points main at `startSid`, stamps `notedAt`, and,
 *  if `startAlive`, Claude runs in the pane (the shell is no longer alone). */
function rig() {
  const r = {
    t: T0,
    writes: [] as string[],
    views: [] as RelayView[],
    key: 0,
    draft: '',
    cancelled: false,
    presses: 0,
    probe: CLEAN as RelayProbe | null | 'throw',
    onSleep: (_t: number) => {},
    onWrite: (_d: string) => {},
    writingAt: null as number | null,
    notedAt: null as number | null,
    startMs: 0 as number | null,
    startSid: OLD,
    startAlive: true,
    resumeTypedAt: null as number | null,
    started: false,
    tick: () => {},
    api: {
      relayReady: vi.fn(async (_a?: string, _t?: string): Promise<{ ok: true } | { ok: false; reason: 'not-connected' | 'no-hook' | 'not-watching' }> => ({ ok: true })),
      relayBusy: vi.fn(async (_tid: string): Promise<RelayProbe> => {
        if (r.probe === 'throw') throw new Error('ipc gone')
        return (r.probe === null ? null : { ...r.probe, notedAt: r.notedAt, at: r.t }) as RelayProbe
      }),
      relayPrepare: vi.fn(async (_tid: string, _id: string, _old: string | null, _at: number): Promise<RelayPrepareResult> => ({ ok: true, nonce: NONCE, marker: 'END' })),
      // 1.64.1: main writes the note in the background and ends by preparing it, so this write ends in relayPrepare too.
      relayWrite: vi.fn(async (tid: string, old: string, at: number): Promise<RelayWriteResult> => {
        const p = await r.api.relayPrepare(tid, ID, old, at)
        return p.ok ? { ...p, memoryId: ID } : p
      }),
      relayReceipt: vi.fn(async (_tid: string, _n: string): Promise<RelayReceipt> => ({ state: 'begun', sessionId: 'new' })),
      relayCancel: vi.fn(async (_tid: string, _why: string): Promise<void> => undefined),
      relayKeep: vi.fn(async (_tid: string, _n: string): Promise<boolean> => true),
    },
  }
  r.tick = () => {
    if (r.started || r.resumeTypedAt === null || r.startMs === null || r.t < r.resumeTypedAt + r.startMs) return
    r.started = true
    r.probe = { ...CLEAN, sessionId: r.startSid }
    r.notedAt = r.t
    if (r.startAlive) r.presses = 0
  }
  const io = {
    write: (d: string) => { r.writes.push(d); if (d === '\x03') r.presses++; if (d.includes('--resume')) r.resumeTypedAt = r.t; r.onWrite(d) },
    sleep: async (ms: number) => { r.t += ms; r.onSleep(r.t); r.tick() },
    now: () => r.t,
    outputMark: async () => 0,
    outputSince: async (): Promise<string | null> => '',
    shellAlone: async () => r.presses >= 2,
  }
  const hold = vi.fn(async (fn: (write: (d: string) => void) => Promise<RelayResult>): Promise<RelayResult | { refused: string }> => fn(io.write))
  const deps = (over: Partial<AutoRelayDeps> = {}): AutoRelayDeps => ({
    terminalId: 't1', accountId: 'personal', family: 'posix', api: r.api, io, hold, model: null, catalog: null, launchCommand: 'claude',
    keyAt: () => r.key, draft: () => r.draft, cancelled: () => r.cancelled,
    view: (v) => { r.views.push(v); if (v.phase === 'writing') r.writingAt = r.t },
    countdown: true, ...over,
  })
  return { r, io, hold, deps }
}

const phases = (vs: RelayView[]) => vs.map((v) => v.phase)
/** One API call of the session, at main's clock `n`. */
const call = (n: number) => ({ at: n, context: 150_000, input: 10, cacheRead: 0, cacheWrite: 0, output: n })
const last = (vs: RelayView[]) => vs[vs.length - 1]
const quitKeys = (ws: string[]) => ws.filter((w) => w === '\x03' || w === '\x1b')

beforeEach(() => resetAutoRelayForTests())

describe('runAutoRelay: the whole relay', () => {
  it('waits for a clean point, counts down 10 s, asks for the note, quits, launches with the nonce and verifies the receipt', async () => {
    const { r, deps } = rig()
    expect(await runAutoRelay(deps())).toBe('done')
    expect(phases(r.views)).toEqual([...Array(COUNTDOWN_S).fill('countdown'), 'writing', 'switching', 'verifying', 'done'])
    expect(r.views.slice(0, COUNTDOWN_S).map((v) => (v as { secondsLeft: number }).secondsLeft)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
    // Nothing is typed before the quit (1.64.1): the note is written in the background.
    expect(r.writes).toEqual(['\x03', '\x03', LINE])
    expect(r.writes.join('')).not.toContain(HANDOFF_PROMPT)
    expect(r.api.relayWrite).toHaveBeenCalledWith('t1', OLD, r.writingAt)
    // This pane's readiness: the profile's hook, and main following this pane's transcript (T4 run 6).
    expect(r.api.relayReady.mock.calls).toEqual([['personal', 't1']])
    expect(r.api.relayPrepare).toHaveBeenCalledWith('t1', ID, OLD, r.writingAt)
    expect(r.api.relayReceipt).toHaveBeenCalledWith('t1', NONCE)
    expect(r.api.relayCancel).not.toHaveBeenCalled()
    expect(last(r.views)).toEqual({ phase: 'done', resume: { id: ID, oldSessionId: OLD, askedAt: r.writingAt } })
  })

  it('carries the model and the launch flags, and types the PowerShell form in a PowerShell pane', async () => {
    const { r, deps } = rig()
    expect(await runAutoRelay(deps({ family: 'powershell', model: 'sonnet', launchCommand: 'claude --permission-mode plan --model opus' }))).toBe('done')
    expect(r.writes.at(-1)).toBe(`$env:TERMPOLIS_RELAY_NONCE='${NONCE}'; claude --permission-mode plan --model sonnet "${RELAY_FIRST_PROMPT}"; Remove-Item Env:TERMPOLIS_RELAY_NONCE -ErrorAction SilentlyContinue\r`)
  })

  it('Retry (no countdown) goes straight from the clean point to the note', async () => {
    const { r, deps } = rig()
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(phases(r.views)).toEqual(['writing', 'switching', 'verifying', 'done'])
  })
})

describe('runAutoRelay: not ready (nothing is typed, the badge says why)', () => {
  it('an older Termpolis without the relay API, or a shell the line cannot be typed into', async () => {
    for (const missing of ['relayReady', 'relayBusy', 'relayPrepare', 'relayWrite', 'relayReceipt', 'relayCancel'] as const) {
      const { r, deps } = rig()
      const api = { ...r.api, [missing]: undefined }
      expect(await runAutoRelay(deps({ api }))).toBe('not-ready')
      expect(last(r.views)).toEqual({ phase: 'not-ready', reason: expect.stringContaining('no automatic fresh session') })
      expect(r.writes).toEqual([])
    }
    const { r, deps } = rig()
    expect(await runAutoRelay(deps({ family: null }))).toBe('not-ready')
    expect(last(r.views)).toEqual({ phase: 'not-ready', reason: expect.stringContaining('kind of shell') })
    expect(r.api.relayReady).not.toHaveBeenCalled()
  })

  it('no memory hook in the profile, the account not connected, or the check failing', async () => {
    const cases: Array<[() => Promise<never> | Promise<{ ok: false; reason: 'not-connected' | 'no-hook' | 'not-watching' }>, RegExp]> = [
      [async () => ({ ok: false, reason: 'no-hook' }), /memory hook isn't in this Claude profile/],
      [async () => ({ ok: false, reason: 'not-watching' }), /can't see this Claude session's transcript/],
      [async () => ({ ok: false, reason: 'not-connected' }), /isn't connected to Termpolis/],
      [async () => { throw new Error('ipc') }, /couldn't check this Claude profile/],
    ]
    for (const [answer, text] of cases) {
      const { r, deps } = rig()
      r.api.relayReady.mockImplementation(answer as never)
      expect(await runAutoRelay(deps())).toBe('not-ready')
      expect(last(r.views)).toEqual({ phase: 'not-ready', reason: expect.stringMatching(text) })
      expect(r.writes).toEqual([])
      expect(r.api.relayBusy).not.toHaveBeenCalled()
    }
  })
})

describe('runAutoRelay: the clean point (unknown counts as busy)', () => {
  const cases: Array<[string, (r: ReturnType<typeof rig>['r']) => void, RegExp]> = [
    ['transcript unknown', (r) => { r.probe = { ...CLEAN, known: false } }, /can read this session's state/],
    ['no session id', (r) => { r.probe = { ...CLEAN, sessionId: null } }, /can read this session's state/],
    ['probe failing', (r) => { r.probe = 'throw' }, /can read this session's state/],
    ['probe answering nothing', (r) => { r.probe = null }, /can read this session's state/],
    ['background work', (r) => { r.probe = { ...CLEAN, live: [{ id: 'b1', kind: 'shell' }] } }, /background work to finish/],
    ['queued messages', (r) => { r.probe = { ...CLEAN, queued: 2 } }, /messages queued/],
    ['mid-turn', (r) => { r.probe = MID_TURN }, /finish its turn/],
    ['a turn not yet ended though nothing reads busy', (r) => { r.probe = { ...CLEAN, turnEnded: false } }, /finish its turn/],
    ['turn ended but still busy', (r) => { r.probe = { ...CLEAN, busy: true } }, /finish its turn/],
    ['an unsent line', (r) => { r.draft = 'half a thought' }, /while you type/],
    ['a key just now', (r) => { r.key = T0 - 1_000 }, /while you type/],
  ]
  for (const [name, make, why] of cases) {
    it(`waits on ${name}, says so, then goes on once it clears`, async () => {
      const { r, deps } = rig()
      make(r)
      let polls = 0
      r.onSleep = () => { if (++polls === 2) { r.probe = CLEAN; r.draft = '' } }
      expect(await runAutoRelay(deps())).toBe('done')
      expect(r.views[0]).toEqual({ phase: 'waiting', why: expect.stringMatching(why) })
      expect(r.api.relayWrite).toHaveBeenCalledTimes(1)
    })
  }

  it('a draft of control characters alone is not typing', async () => {
    const { r, deps } = rig()
    r.draft = '\x03\t '
    expect(await runAutoRelay(deps())).toBe('done')
    expect(r.views[0].phase).toBe('countdown')
  })

  it('gives up quietly after the offer wait with nothing typed', async () => {
    const { r, deps } = rig()
    r.probe = { ...CLEAN, live: [{ id: 'b1', kind: 'agent' }] }
    expect(await runAutoRelay(deps())).toBe('cancelled')
    expect(r.t - T0).toBeGreaterThanOrEqual(OFFER_WAIT_MS)
    expect(r.t - T0).toBeLessThan(OFFER_WAIT_MS + 10_000)
    expect(r.writes).toEqual([])
  })

  it('a session that is no longer clean when the countdown ends goes back to waiting and counts down again', async () => {
    const { r, deps } = rig()
    let s = 0
    r.onSleep = () => { s++; if (s === COUNTDOWN_S) r.probe = MID_TURN; if (s === COUNTDOWN_S + 1) r.probe = CLEAN }
    expect(await runAutoRelay(deps())).toBe('done')
    const ph = phases(r.views)
    expect(ph.slice(COUNTDOWN_S, COUNTDOWN_S + 1)).toEqual(['waiting'])
    expect(ph.filter((p) => p === 'countdown')).toHaveLength(2 * COUNTDOWN_S)
  })
})

describe('runAutoRelay: Not now ends it, a key only defers it (1.64.3), with nothing typed', () => {
  it('Not now while waiting', async () => {
    const { r, deps } = rig()
    r.probe = MID_TURN
    r.onSleep = () => { r.cancelled = true }
    expect(await runAutoRelay(deps())).toBe('cancelled')
    // at the next poll, not at the end of the offer wait
    expect(r.t - T0).toBe(CLEAN_POLL_MS)
    expect(r.writes).toEqual([])
  })

  it('Not now during the countdown', async () => {
    const { r, deps } = rig()
    let s = 0
    r.onSleep = () => { if (++s === 4) r.cancelled = true }
    expect(await runAutoRelay(deps())).toBe('cancelled')
    expect(r.writes).toEqual([])
    expect(r.api.relayPrepare).not.toHaveBeenCalled()
  })

  it('a key during the countdown sends it back to waiting; it counts down again once the user is away', async () => {
    const { r, deps } = rig()
    let s = 0
    r.onSleep = () => { if (++s === 4) r.key = r.t }
    expect(await runAutoRelay(deps())).toBe('done')
    const ph = phases(r.views)
    expect(ph.slice(4, 5)).toEqual(['waiting'])
    expect((r.views[4] as { why: string }).why).toMatch(/while you type/)
    expect(ph.filter((p) => p === 'countdown')).toHaveLength(4 + COUNTDOWN_S)
    expect(r.api.relayWrite).toHaveBeenCalledTimes(1)
    expect(r.api.relayCancel).not.toHaveBeenCalled()
  })

  it('a closed pane ends a waiting relay quietly', async () => {
    const { r, deps } = rig()
    r.probe = MID_TURN
    let open = true
    r.onSleep = () => { open = false }
    expect(await runAutoRelay(deps({ alive: () => open }))).toBe('cancelled')
    expect(r.writes).toEqual([])
    expect(r.api.relayWrite).not.toHaveBeenCalled()
  })

  it('another session started in the pane ends it: this relay was for the old one', async () => {
    const { r, deps } = rig()
    let s = 0
    // A key in the countdown sends it back to waiting; meanwhile the user starts another session.
    r.onSleep = () => { if (++s === 2) { r.key = r.t; r.probe = { ...CLEAN, sessionId: 'other' } } }
    expect(await runAutoRelay(deps())).toBe('cancelled')
    expect(r.writes).toEqual([])
    expect(r.api.relayWrite).not.toHaveBeenCalled()
  })
})

describe('runAutoRelay: the note (before the quit: nothing pressed, this session keeps running)', () => {
  it('main writes the note in the background: nothing is typed into the pane, and the note id comes from main', async () => {
    const { r, deps } = rig()
    r.api.relayWrite.mockImplementation(async () => ({ ok: true, nonce: NONCE, marker: 'END', memoryId: ID2 }))
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.writes.some((w) => w.startsWith('\x1b[200~'))).toBe(false)
    expect(last(r.views)).toEqual({ phase: 'done', resume: { id: ID2, oldSessionId: OLD, askedAt: r.writingAt } })
  })

  it('a key while the note is written does not stop the write; the switch waits until the user is away', async () => {
    const { r, deps } = rig()
    let done: ((v: RelayWriteResult) => void) | null = null
    r.api.relayWrite.mockImplementation(() => new Promise<RelayWriteResult>((res) => { done = res }))
    let s = 0
    let keyAt = 0
    r.onSleep = () => {
      s++
      if (s === 3) { r.key = r.t; keyAt = r.t }
      if (s === 5 && done) { done({ ok: true, nonce: NONCE, marker: 'END', memoryId: ID }); done = null }
    }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.api.relayWrite).toHaveBeenCalledTimes(1)
    expect(r.api.relayCancel).not.toHaveBeenCalled()
    expect(phases(r.views)).toContain('waiting')
    // The quit came only once the user had been away for the quiet time.
    expect(r.writes.indexOf('\x03')).toBeGreaterThanOrEqual(0)
    expect(r.t - keyAt).toBeGreaterThanOrEqual(TYPING_QUIET_MS)
  })

  it('a draft typed while the note is written holds the switch until it is sent or cleared, with the same note', async () => {
    const { r, deps } = rig()
    let s = 0
    r.api.relayWrite.mockImplementation(async (tid: string, old: string, at: number) => {
      r.draft = 'hi'
      const p = await r.api.relayPrepare(tid, ID, old, at)
      return p.ok ? { ...p, memoryId: ID } : p
    })
    r.onSleep = () => { if (++s === 3) r.draft = '' }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.api.relayWrite).toHaveBeenCalledTimes(1)
    expect(r.api.relayCancel).not.toHaveBeenCalled()
  })

  it('a closed pane while the note is written stops the write', async () => {
    const { r, deps } = rig()
    r.api.relayWrite.mockImplementation(() => new Promise<RelayWriteResult>(() => {}))
    let open = true
    r.onSleep = () => { open = false }
    expect(await runAutoRelay(deps({ countdown: false, alive: () => open }))).toBe('cancelled')
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'not-now')
    expect(r.writes).toEqual([])
  })

  it('Not now while the note is written stops the write and cancels quietly', async () => {
    const { r, deps } = rig()
    r.api.relayWrite.mockImplementation(() => new Promise<RelayWriteResult>(() => {}))
    r.onSleep = () => { r.cancelled = true }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('cancelled')
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'not-now')
    expect(r.writes).toEqual([])
  })

  it('a slow write (a long session) is waited for, not timed out by the renderer', async () => {
    const { r, deps } = rig()
    let done: ((v: RelayWriteResult) => void) | null = null
    r.api.relayWrite.mockImplementation(() => new Promise<RelayWriteResult>((res) => { done = res }))
    r.onSleep = () => { if (r.writingAt !== null && r.t - r.writingAt >= 120_000 && done) { done({ ok: true, nonce: NONCE, marker: 'END', memoryId: ID }); done = null } }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
  })

  const writeRefusals: Array<[RelayWriteResult, RegExp]> = [
    [{ ok: false, reason: 'fork-failed' }, /couldn't write the handoff note in the background/],
    [{ ok: false, reason: 'no-writer' }, /can't write the handoff note in the background/],
    [{ ok: false, reason: 'not-watching' }, /lost track of this Claude session/],
    [{ ok: false, reason: 'cancelled' }, /handoff was stopped/],
    [{ ok: false, reason: 'too-long' }, /too long/],
  ]
  for (const [answer, text] of writeRefusals) {
    it(`the background write fails (${answer.ok ? '' : answer.reason}): nothing typed, nothing quit, Retry offered`, async () => {
      const { r, deps } = rig()
      r.api.relayWrite.mockImplementation(async () => answer)
      expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
      expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(text), resume: null, from: 'relay' })
      expect((last(r.views) as { reason: string }).reason).toContain('nothing was quit; this session keeps running')
      expect(r.writes).toEqual([])
    })
  }

  const refusals: Array<[RelayPrepareResult | 'throw', RegExp]> = [
    [{ ok: false, reason: 'no-note' }, /couldn't find the handoff note/],
    [{ ok: false, reason: 'old-note' }, /older note/],
    [{ ok: false, reason: 'memory-unavailable' }, /memory wasn't available/],
    [{ ok: false, reason: 'empty' }, /was empty/],
    [{ ok: false, reason: 'bad-terminal' }, /for this terminal/],
    [{ ok: false, reason: 'unwritable' }, /couldn't save the handoff/],
    ['throw', /couldn't prepare the handoff/],
  ]
  for (const [answer, text] of refusals) {
    it(`main refuses the note (${answer === 'throw' ? 'IPC fails' : answer.ok ? '' : answer.reason})`, async () => {
      const { r, deps } = rig()
      r.api.relayPrepare.mockImplementation(async () => { if (answer === 'throw') throw new Error('ipc'); return answer })
      expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
      expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(text), resume: null, from: 'relay' })
      expect((last(r.views) as { reason: string }).reason).toContain('nothing was quit; this session keeps running')
      expect(quitKeys(r.writes)).toEqual([])
    })
  }
})

describe('runAutoRelay: after the note, before the quit (1.64.3: back to waiting, the note kept while current)', () => {
  it('Claude busy after the note, then idle where the note left it: the same note, nothing pressed meanwhile', async () => {
    const { r, deps } = rig()
    let quitsWhileBusy = -1
    r.api.relayPrepare.mockImplementation(async () => { r.probe = MID_TURN; return { ok: true, nonce: NONCE, marker: 'END' } })
    r.onSleep = () => { if (r.probe === MID_TURN && last(r.views).phase === 'waiting') { quitsWhileBusy = quitKeys(r.writes).length; r.probe = CLEAN } }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(quitsWhileBusy).toBe(0)
    expect(r.api.relayWrite).toHaveBeenCalledTimes(1)
    expect(r.api.relayCancel).not.toHaveBeenCalled()
    // The pending note is kept alive in main while the relay waits.
    expect(r.api.relayKeep).toHaveBeenCalledWith('t1', NONCE)
  })

  it('the session moved on after the note (a new turn): the old note is dropped and a current one written', async () => {
    const { r, deps } = rig()
    let n = 0
    r.api.relayPrepare.mockImplementation(async () => { if (++n === 1) r.probe = { ...CLEAN, context: 160_000, lastCalls: [call(1)] }; return { ok: true, nonce: NONCE, marker: 'END' } })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.api.relayWrite).toHaveBeenCalledTimes(2)
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'stale')
  })

  it(`a session that keeps moving on is written for at most ${MAX_WRITES} times, then stands down quietly (RELAYFIX B3)`, async () => {
    const { r, deps } = rig()
    let n = 0
    r.api.relayPrepare.mockImplementation(async () => { r.probe = { ...CLEAN, lastCalls: [call(++n)] }; return { ok: true, nonce: NONCE, marker: 'END' } })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('cancelled')
    expect(r.api.relayWrite).toHaveBeenCalledTimes(MAX_WRITES)
    expect(r.views.some((v) => v.phase === 'failed')).toBe(false)
    expect(r.api.relayCancel.mock.calls).toEqual(Array(MAX_WRITES).fill(['t1', 'stale']))
    expect(quitKeys(r.writes)).toEqual([])
  })

  it('a note main no longer holds (past its life) is written again', async () => {
    const { r, deps } = rig()
    r.api.relayKeep.mockImplementation(async () => false)
    let n = 0
    r.api.relayPrepare.mockImplementation(async () => { if (++n === 1) r.probe = MID_TURN; return { ok: true, nonce: NONCE, marker: 'END' } })
    // Idle again once the relay has gone back to waiting (and found its note gone from main).
    r.onSleep = () => { if (r.probe === MID_TURN && last(r.views).phase === 'waiting') r.probe = CLEAN }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'expired')
    expect(r.api.relayWrite).toHaveBeenCalledTimes(2)
  })

  it('the user starts typing after the note: it waits until they are away, then switches on the same note', async () => {
    const { r, deps } = rig()
    let n = 0
    r.api.relayPrepare.mockImplementation(async () => { if (++n === 1) r.draft = 'wait'; return { ok: true, nonce: NONCE, marker: 'END' } })
    let s = 0
    r.onSleep = () => { if (r.draft && ++s === 3) r.draft = '' }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.views.some((v) => v.phase === 'waiting' && /while you type/.test(v.why))).toBe(true)
    expect(r.api.relayWrite).toHaveBeenCalledTimes(1)
    expect(r.api.relayCancel).not.toHaveBeenCalled()
  })

  it('Not now while it waits after the note drops the note', async () => {
    const { r, deps } = rig()
    r.api.relayPrepare.mockImplementation(async () => { r.probe = MID_TURN; return { ok: true, nonce: NONCE, marker: 'END' } })
    r.onSleep = () => { if (r.probe === MID_TURN) r.cancelled = true }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('cancelled')
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'not-now')
    expect(quitKeys(r.writes)).toEqual([])
  })
})

describe('runAutoRelay: the quit and launch', () => {
  it('the terminal is held by another relaunch: refused, pending dropped, nothing pressed', async () => {
    const { r, hold, deps } = rig()
    hold.mockImplementation(async () => ({ refused: 'a model switch is running' }))
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'refused')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/didn't start the fresh session: a model switch is running\. This session keeps running/), resume: null, from: 'relay' })
    expect(quitKeys(r.writes)).toEqual([])
  })

  it('the hold throws partway', async () => {
    const { r, hold, deps } = rig()
    hold.mockImplementation(async () => { throw new Error('ipc') })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'failed')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/failed partway; this session keeps running/), resume: null, from: 'relay' })
  })

  // 1.64.3: work or a key at the last moment sends a new relay back to waiting, with nothing pressed and the note kept.
  const lastMoment: Array<[string, (r: ReturnType<typeof rig>['r']) => void]> = [
    ['background work', (r) => { r.probe = { ...CLEAN, live: [{ id: 'x', kind: 'shell' }], busy: true } }],
    ['a key', (r) => { r.key = r.t }],
    ['the transcript turning unreadable', (r) => { r.probe = { ...CLEAN, known: false } }],
  ]
  for (const [name, act] of lastMoment) {
    it(`${name} at the last moment: nothing pressed, back to waiting, then the switch on the same note`, async () => {
      const { r, io, hold, deps } = rig()
      let n = 0
      let pressedFirst = -1
      hold.mockImplementation(async (fn) => {
        if (++n === 1) act(r)
        const out = await fn(io.write)
        if (n === 1) { pressedFirst = quitKeys(r.writes).length; r.probe = CLEAN }
        return out
      })
      expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
      expect(pressedFirst).toBe(0)
      expect(hold).toHaveBeenCalledTimes(2)
      expect(r.api.relayWrite).toHaveBeenCalledTimes(1)
      expect(r.api.relayCancel).not.toHaveBeenCalled()
    })
  }

  it(`work that shows up at every try: after ${MAX_SWITCH_TRIES} tries it stands down quietly, nothing pressed, the note dropped (RELAYFIX B4)`, async () => {
    const { r, hold, deps } = rig()
    hold.mockImplementation(async (fn) => {
      r.probe = { ...CLEAN, live: [{ id: 'x', kind: 'shell' }], busy: true }
      const out = await fn((d) => r.writes.push(d))
      r.probe = CLEAN
      return out
    })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('cancelled')
    expect(hold).toHaveBeenCalledTimes(MAX_SWITCH_TRIES)
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'busy')
    expect(r.views.some((v) => v.phase === 'failed')).toBe(false)
    expect(quitKeys(r.writes)).toEqual([])
    expect(r.writes).not.toContain(LINE)
  })

  it('Claude does not quit: Esc, nothing typed after it', async () => {
    const { r, io, deps } = rig()
    io.shellAlone = async () => false
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(quitKeys(r.writes)).toEqual(['\x03', '\x03', '\x03', '\x1b'])
    expect(r.writes).not.toContain(LINE)
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'not-quit')
  })
})

describe('runAutoRelay: the receipt (after the quit: Go back and Retry offered)', () => {
  const waits: Array<[RelayReceipt['state'], RegExp]> = [
    ['waiting', /didn't ask for the handoff note/],
    ['delivered', /didn't start on it/],
  ]
  for (const [state, text] of waits) {
    it(`no begun turn within the wait (stuck at ${state})`, async () => {
      const { r, deps } = rig()
      r.api.relayReceipt.mockImplementation(async () => ({ state, sessionId: 'new' }) as RelayReceipt)
      expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
      expect(r.api.relayReceipt.mock.calls.length).toBeGreaterThanOrEqual(RECEIPT_WAIT_MS / 1_000 - 1)
      expect(r.api.relayCancel).toHaveBeenCalledWith('t1', `receipt-${state}`)
      expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(text), resume: { id: ID, oldSessionId: OLD, askedAt: r.writingAt }, from: 'relay' })
      expect((last(r.views) as { reason: string }).reason).toContain('Go back resumes the old session')
    })
  }

  it('main lost the relay: stops at once', async () => {
    const { r, deps } = rig()
    r.api.relayReceipt.mockImplementation(async () => ({ state: 'unknown' }))
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(r.api.relayReceipt).toHaveBeenCalledTimes(1)
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'receipt-unknown')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/lost track/), resume: expect.objectContaining({ oldSessionId: OLD }), from: 'relay' })
  })

  it('a receipt read that fails keeps the last state and keeps polling', async () => {
    const { r, deps } = rig()
    r.api.relayReceipt
      .mockImplementationOnce(async () => ({ state: 'claimed', sessionId: 'new' }))
      .mockImplementationOnce(async () => { throw new Error('ipc') })
      .mockImplementationOnce(async () => ({ state: 'begun', sessionId: 'new' }))
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.api.relayReceipt).toHaveBeenCalledTimes(3)
  })
})

describe('runAutoRelay: Retry after the quit, from the same note', () => {
  const resume: RelayResume = { id: ID, oldSessionId: OLD, askedAt: T0 - 5_000 }

  it('asks Claude for nothing, prepares the same note again and launches', async () => {
    const { r, deps } = rig()
    expect(await runAutoRelay(deps({ countdown: false, resume }))).toBe('done')
    expect(r.writes.some((w) => w.startsWith('\x1b[200~'))).toBe(false)
    expect(r.api.relayPrepare).toHaveBeenCalledWith('t1', ID, OLD, resume.askedAt)
    expect(r.writes.at(-1)).toBe(LINE)
    expect(last(r.views)).toEqual({ phase: 'done', resume })
    // The old session was quit: only the profile is asked, not whether this pane's transcript is followed.
    expect(r.api.relayReady.mock.calls).toEqual([['personal']])
  })

  it('a pane that cannot read its output since the launch: the screen is unknown, so the receipt alone decides', async () => {
    const { r, io, deps } = rig()
    r.api.relayReceipt
      .mockImplementationOnce(async () => ({ state: 'waiting' }))
      .mockImplementationOnce(async () => ({ state: 'delivered', sessionId: 'new' }))
    expect(await runAutoRelay(deps({ countdown: false, resume, io: { ...io, outputSince: undefined } }))).toBe('done')
    expect(r.api.relayReceipt).toHaveBeenCalledTimes(3)
    expect(r.views.filter((v) => v.phase === 'verifying')).toEqual([{ phase: 'verifying', id: ID }])
    expect(last(r.views)).toEqual({ phase: 'done', resume })
  })

  it('keeps Go back on every failure, and never asks for a shorter note', async () => {
    const a = rig()
    a.r.api.relayPrepare.mockImplementation(async () => ({ ok: false, reason: 'too-long' }))
    expect(await runAutoRelay(a.deps({ countdown: false, resume }))).toBe('failed')
    expect(a.r.api.relayPrepare).toHaveBeenCalledTimes(1)
    expect(last(a.r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/wasn't started again/), resume, from: 'relay' })

    const b = rig()
    b.r.probe = MID_TURN
    expect(await runAutoRelay(b.deps({ countdown: false, resume }))).toBe('failed')
    expect(b.r.views.some((v) => v.phase === 'waiting')).toBe(true)
    expect(last(b.r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/^Claude was still busy, so nothing was quit; the fresh session keeps running/), resume, from: 'relay' })

    const c = rig()
    c.hold.mockImplementation(async () => ({ refused: 'held' }))
    expect(await runAutoRelay(c.deps({ countdown: false, resume }))).toBe('failed')
    expect(last(c.r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/The fresh session keeps running/), resume, from: 'relay' })

    const d = rig()
    d.hold.mockImplementation(async () => { throw new Error('x') })
    expect(await runAutoRelay(d.deps({ countdown: false, resume }))).toBe('failed')
    expect(last(d.r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/the fresh session keeps running/), resume, from: 'relay' })

    const e = rig()
    e.io.shellAlone = async () => false
    expect(await runAutoRelay(e.deps({ countdown: false, resume }))).toBe('failed')
    expect(last(e.r.views)).toEqual({ phase: 'failed', reason: expect.any(String), resume, from: 'relay' })

    const f = rig()
    f.r.draft = 'x'
    expect(await runAutoRelay(f.deps({ countdown: false, resume }))).toBe('failed')
    expect(last(f.r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/started typing.*the fresh session keeps running/), resume, from: 'relay' })
  })
})

describe('runGoBack', () => {
  const resume: RelayResume = { id: ID, oldSessionId: OLD, askedAt: T0 }
  const goDeps = (x: ReturnType<typeof rig>, over: Partial<GoBackDeps> = {}): GoBackDeps => ({
    terminalId: 't1', api: x.r.api, io: x.io, hold: x.hold, model: null, catalog: null, launchCommand: 'claude --verbose',
    keyAt: () => x.r.key, draft: () => x.r.draft, view: (v: RelayView) => x.r.views.push(v), ...over,
  })

  it('quits the fresh session and resumes the old one', async () => {
    const x = rig()
    expect(await runGoBack(goDeps(x), resume)).toBe('back')
    // GOBACKRACE: after the line, it waits to see the old session start before it says so.
    expect(x.r.views).toEqual([{ phase: 'going-back' }, { phase: 'going-back', waiting: true }, { phase: 'back' }])
    expect(x.r.writes).toEqual(['\x03', '\x03', `claude --verbose --resume ${OLD}\r`])
  })

  it('on the model the relay used', async () => {
    const x = rig()
    expect(await runGoBack(goDeps(x, { model: 'sonnet' }), resume)).toBe('back')
    expect(x.r.writes.at(-1)).toBe(`claude --verbose --model sonnet --resume ${OLD}\r`)
  })

  it('busy, typing, unknown, held or failing: nothing typed, and Go back is offered again', async () => {
    const setups: Array<(x: ReturnType<typeof rig>) => void> = [
      (x) => { x.r.probe = { ...CLEAN, busy: true } },
      (x) => { x.r.probe = { ...CLEAN, known: false } },
      (x) => { x.hold.mockImplementation(async (fn) => { x.r.key = x.r.t; return fn(x.io.write) }) },
      (x) => { x.hold.mockImplementation(async (fn) => { x.r.draft = 'y'; return fn(x.io.write) }) },
      (x) => { x.hold.mockImplementation(async () => ({ refused: 'held' })) },
      (x) => { x.hold.mockImplementation(async () => { throw new Error('x') }) },
    ]
    for (const setup of setups) {
      const x = rig()
      setup(x)
      expect(await runGoBack(goDeps(x), resume)).toBe('failed')
      expect(last(x.r.views)).toEqual({ phase: 'failed', reason: expect.any(String), resume, from: 'go-back' })
      expect(x.r.writes.some((w) => w.includes('--resume'))).toBe(false)
    }
  })

  /** GOBACKRACE: the fresh session runs in the pane (main follows its transcript). The old one, once its resume line is
   *  typed, takes `startMs` to come up (the rig's tick): then its SessionStart points main at the old transcript, main
   *  stamps notedAt on its own clock, and Claude runs. "back" needs all three: the old id, a stamp later than main's
   *  clock when the line was typed, and a shell that is no longer alone. */
  const freshPane = (x: ReturnType<typeof rig>, startMs: number | null) => {
    x.r.probe = { ...CLEAN, sessionId: 'fresh' }
    x.r.notedAt = T0 - 60_000
    x.r.startMs = startMs
  }
  const UNCONFIRMED = `Termpolis typed "claude --verbose --resume ${OLD}" but couldn't confirm the old session started. If the terminal shows its prompt, type that line; if Claude is asking a question, answer it.`
  const unconfirmed = { phase: 'failed', from: 'go-back', resume: null, reason: UNCONFIRMED }

  it('GOBACKRACE: "back" only once the old session is seen started (its hook and a running Claude); until then it says it is waiting', async () => {
    const x = rig()
    freshPane(x, 3_000)
    let backAt: number | null = null
    const out = await runGoBack(goDeps(x, { view: (v: RelayView) => { x.r.views.push(v); if (v.phase === 'back') backAt = x.r.t } }), resume)
    expect(out).toBe('back')
    expect(x.r.writes).toEqual(['\x03', '\x03', `claude --verbose --resume ${OLD}\r`])
    expect(x.r.resumeTypedAt).not.toBeNull()
    expect(backAt).not.toBeNull()
    expect(backAt! - x.r.resumeTypedAt!).toBeGreaterThanOrEqual(3_000)
    expect(x.r.views).toEqual([{ phase: 'going-back' }, { phase: 'going-back', waiting: true }, { phase: 'back' }])
  })

  it('GOBACKRACE: the old session never shows up: "unconfirmed", a plain failure that says what to type, after the whole bound, never "back"', async () => {
    const x = rig()
    freshPane(x, null)
    expect(await runGoBack(goDeps(x), resume)).toBe('unconfirmed')
    expect(phases(x.r.views)).not.toContain('back')
    expect(x.r.views).toContainEqual({ phase: 'going-back', waiting: true })
    expect(last(x.r.views)).toEqual(unconfirmed)
    expect(x.r.t - x.r.resumeTypedAt!).toBeGreaterThanOrEqual(RECEIPT_WAIT_MS)
    expect(x.r.t - x.r.resumeTypedAt!).toBeLessThanOrEqual(RECEIPT_WAIT_MS + RECEIPT_POLL_MS)
  })

  it('GOBACKRACE: a pane that already showed the old session: its start is told apart by the new stamp, so "back" once it is seen', async () => {
    const x = rig()
    x.r.notedAt = T0 - 60_000
    x.r.startMs = 2_000
    expect(await runGoBack(goDeps(x), resume)).toBe('back')
    expect(x.r.views).toEqual([{ phase: 'going-back' }, { phase: 'going-back', waiting: true }, { phase: 'back' }])
  })

  it('GOBACKRACE: a pane that already showed the old session and never sees it start (an old stamp only): "unconfirmed", never "back"', async () => {
    const x = rig()
    x.r.notedAt = T0 - 60_000
    x.r.startMs = null
    expect(await runGoBack(goDeps(x), resume)).toBe('unconfirmed')
    expect(phases(x.r.views)).not.toContain('back')
    expect(last(x.r.views)).toEqual(unconfirmed)
  })

  it('GOBACKRACE: the old session\'s hook ran but Claude is not running in the pane (the shell is alone): "unconfirmed"', async () => {
    const x = rig()
    freshPane(x, 1_000)
    x.r.startAlive = false
    expect(await runGoBack(goDeps(x), resume)).toBe('unconfirmed')
    expect(x.r.started).toBe(true)
    expect(last(x.r.views)).toEqual(unconfirmed)
  })

  it('GOBACKRACE: a session that is not the old one starts in the pane: "unconfirmed"', async () => {
    const x = rig()
    freshPane(x, 1_000)
    x.r.startSid = 'someone-else'
    expect(await runGoBack(goDeps(x), resume)).toBe('unconfirmed')
    expect(x.r.started).toBe(true)
    expect(last(x.r.views)).toEqual(unconfirmed)
  })

  it('GOBACKRACE: main can\'t be asked for its clock once the fresh session is quit: the line is still typed, and the outcome is "unconfirmed"', async () => {
    const x = rig()
    freshPane(x, 1_000)
    const real = x.r.api.relayBusy.getMockImplementation()!
    x.r.api.relayBusy.mockImplementation(async (tid: string) => {
      if (x.r.presses >= 2 && x.r.resumeTypedAt === null) throw new Error('ipc gone')
      return real(tid)
    })
    expect(await runGoBack(goDeps(x), resume)).toBe('unconfirmed')
    expect(x.r.writes).toEqual(['\x03', '\x03', `claude --verbose --resume ${OLD}\r`])
    expect(last(x.r.views)).toEqual(unconfirmed)
  })

  /** Claude runs in the pane again once the line is typed (the shell is no longer alone), whatever its hook did. */
  const claudeAfterLine = (x: ReturnType<typeof rig>) => { x.io.shellAlone = async () => x.r.resumeTypedAt === null && x.r.presses >= 2 }

  it('GOBACKRACE: Claude comes up in a pane that already showed the old session, but its SessionStart never arrives: the old stamp is not its start, so "unconfirmed"', async () => {
    const x = rig()
    x.r.notedAt = T0 - 60_000
    x.r.startMs = null
    claudeAfterLine(x)
    expect(await runGoBack(goDeps(x), resume)).toBe('unconfirmed')
    expect(x.r.writes).toEqual(['\x03', '\x03', `claude --verbose --resume ${OLD}\r`])
    expect(phases(x.r.views)).not.toContain('back')
    expect(last(x.r.views)).toEqual(unconfirmed)
  })

  it('GOBACKRACE: a start main stamped at the very instant its clock was read for the line is not the line\'s: "unconfirmed"', async () => {
    const x = rig()
    x.r.startMs = null
    claudeAfterLine(x)
    const real = x.r.api.relayBusy.getMockImplementation()!
    x.r.api.relayBusy.mockImplementation(async (tid: string) => {
      if (x.r.presses >= 2 && x.r.resumeTypedAt === null) x.r.notedAt = x.r.t
      return real(tid)
    })
    expect(await runGoBack(goDeps(x), resume)).toBe('unconfirmed')
    // the stamp and the clock read share one instant of main's clock, the instant the line was typed
    expect(x.r.notedAt).toBe(x.r.resumeTypedAt)
    expect(phases(x.r.views)).not.toContain('back')
    expect(last(x.r.views)).toEqual(unconfirmed)
  })

  it('GOBACKRACE: the old session\'s hook ran but the pane can\'t say whether Claude runs (the OS query fails): "unconfirmed"', async () => {
    const x = rig()
    freshPane(x, 1_000)
    x.io.shellAlone = async () => {
      if (x.r.resumeTypedAt !== null) throw new Error('query failed')
      return x.r.presses >= 2
    }
    expect(await runGoBack(goDeps(x), resume)).toBe('unconfirmed')
    expect(x.r.started).toBe(true)
    expect(last(x.r.views)).toEqual(unconfirmed)
  })

  it('without the busy probe, the state is unknown and nothing is pressed', async () => {
    const x = rig()
    expect(await runGoBack(goDeps(x, { api: { ...x.r.api, relayBusy: undefined } }), resume)).toBe('failed')
    expect(x.r.writes).toEqual([])
  })
})

describe('the terminal store', () => {
  const storeDeps = (x: ReturnType<typeof rig>) => {
    const { keyAt: _k, cancelled: _c, view: _v, ...rest } = x.deps({ countdown: true })
    return rest
  }

  it('runs one relay per terminal, publishes its views to subscribers, and keeps the last one', async () => {
    const x = rig()
    const seen: Array<RelayView | null> = []
    const off = subscribeRelayViews(() => seen.push(relayViewOf('t1')))
    let during: unknown[] = []
    x.r.onSleep = () => { if (during.length === 0) during = [relayRunning('t1'), startAutoRelay(storeDeps(x))] }
    expect(await startAutoRelay(storeDeps(x))).toBe('done')
    expect(during[0]).toBe(true)
    expect(await during[1]).toBe('running')
    expect(relayRunning('t1')).toBe(false)
    expect(relayViewOf('t1')).toEqual(expect.objectContaining({ phase: 'done' }))
    expect(seen.filter((v) => v?.phase === 'countdown')).toHaveLength(COUNTDOWN_S)
    off()
    clearRelayView('t1')
    expect(relayViewOf('t1')).toBeNull()
    expect(seen.at(-1)?.phase).toBe('done')
  })

  it('Not now cancels the run and clears its badge', async () => {
    const x = rig()
    let s = 0
    x.r.onSleep = () => { if (++s === 3) cancelAutoRelay('t1') }
    expect(await startAutoRelay(storeDeps(x))).toBe('cancelled')
    expect(relayViewOf('t1')).toBeNull()
    expect(x.r.writes).toEqual([])
  })

  it('a key noted in the pane during the countdown only defers the run (1.64.3)', async () => {
    const x = rig()
    let s = 0
    x.r.onSleep = () => { if (++s === 3) noteRelayKey('t1', x.r.t) }
    expect(await startAutoRelay(storeDeps(x))).toBe('done')
    expect(relayViewOf('t1')).toEqual(expect.objectContaining({ phase: 'done' }))
  })

  it('a key noted just now holds the run in waiting; Not now with no run does nothing', async () => {
    const x = rig()
    const seen: Array<RelayView | null> = []
    subscribeRelayViews(() => seen.push(relayViewOf('t1')))
    noteRelayKey('t1', T0)
    cancelAutoRelay('t1')
    x.r.onSleep = () => { if (x.r.t - T0 > 6_000) cancelAutoRelay('t1') }
    expect(await startAutoRelay(storeDeps(x))).toBe('cancelled')
    expect(seen[0]).toEqual({ phase: 'waiting', why: expect.stringContaining('type') })
    expect(x.r.writes).toEqual([])
    noteRelayKey('t2')
    expect(relayRunning('t2')).toBe(false)
  })

  it('× does not clear a running relay', async () => {
    const x = rig()
    let afterClear: RelayView | null | undefined
    x.r.onSleep = () => { if (afterClear === undefined) { clearRelayView('t1'); afterClear = relayViewOf('t1') } }
    await startAutoRelay(storeDeps(x))
    expect(afterClear).toEqual({ phase: 'countdown', secondsLeft: COUNTDOWN_S })
    expect(relayViewOf('t1')?.phase).toBe('done')
  })

  it('× clears a view the run ended on at once, even before that run has returned', async () => {
    // A listener that presses × the moment the view reaches `phase`, while the run still holds the terminal.
    const closeOn = (phase: RelayView['phase']) => {
      const seen = { running: undefined as boolean | undefined, after: undefined as RelayView | null | undefined }
      const off = subscribeRelayViews(() => {
        if (seen.running !== undefined || relayViewOf('t1')?.phase !== phase) return
        seen.running = relayRunning('t1')
        clearRelayView('t1')
        seen.after = relayViewOf('t1')
      })
      return { seen, off }
    }
    const x = rig()
    const { relayReady: _r, ...noReady } = x.deps().api
    const notReady = closeOn('not-ready')
    expect(await startAutoRelay({ ...storeDeps(x), api: noReady })).toBe('not-ready')
    notReady.off()
    expect(notReady.seen).toEqual({ running: true, after: null })

    const done = closeOn('done')
    expect(await startAutoRelay(storeDeps(rig()))).toBe('done')
    done.off()
    expect(done.seen).toEqual({ running: true, after: null })

    const y = rig()
    y.hold.mockImplementation(async () => ({ refused: 'held' }))
    const failed = closeOn('failed')
    expect(await startAutoRelay(storeDeps(y))).toBe('failed')
    failed.off()
    expect(failed.seen).toEqual({ running: true, after: null })

    const z = rig()
    const { countdown: _c, family: _f, accountId: _a, resume: _re, ...rest } = storeDeps(z)
    const back = closeOn('back')
    expect(await startGoBack(rest, { id: ID, oldSessionId: OLD, askedAt: T0 })).toBe('back')
    back.off()
    expect(back.seen).toEqual({ running: true, after: null })
    expect(relayViewOf('t1')).toBeNull()
  })

  it('Go back runs through the store, once per terminal', async () => {
    const x = rig()
    const resume: RelayResume = { id: ID, oldSessionId: OLD, askedAt: T0 }
    const { countdown: _c, family: _f, accountId: _a, resume: _r, ...rest } = storeDeps(x)
    let second: Promise<unknown> | null = null
    x.r.onSleep = () => { second ??= startGoBack(rest, resume) }
    expect(await startGoBack(rest, resume)).toBe('back')
    expect(await second).toBe('running')
    expect(relayViewOf('t1')).toEqual({ phase: 'back' })
  })
})

describe('the setting and the key filter', () => {
  it('Automatic fresh session is on unless turned off', () => {
    localStorage.removeItem(AUTO_RELAY_KEY)
    expect(autoRelayOn()).toBe(true)
    setAutoRelayOn(false)
    expect(localStorage.getItem(AUTO_RELAY_KEY)).toBe('off')
    expect(autoRelayOn()).toBe(false)
    setAutoRelayOn(true)
    expect(autoRelayOn()).toBe(true)
  })

  it('storage that throws reads as on and is never fatal', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    try {
      expect(autoRelayOn()).toBe(true)
      expect(() => setAutoRelayOn(false)).not.toThrow()
    } finally {
      get.mockRestore(); set.mockRestore()
    }
  })

  it('keys and pastes count; focus reports, terminal query replies and mouse reports do not', () => {
    for (const k of ['a', '\r', '\x7f', '\x03', '\x1b', '\x1b[A', '\x1b[200~text\x1b[201~', 'hello']) expect(isUserKey(k)).toBe(true)
    for (const k of ['', '\x1b[I', '\x1b[O', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[12;40R', '\x1b[0n', '\x1b[<0;10;5M', '\x1b[<35;1;1m', '\x1b[M !!']) expect(isUserKey(k)).toBe(false)
  })
})

// ── RELAYDIALOG: a question from Claude Code in the new session ─────────────────────────────────

/** One of Claude Code's select dialogs as the relay's reader gives it, and the prompt box it leaves once answered. */
const DIALOG = '\n Try the new fullscreen renderer?\n\n ❯ 1. Yes, try it\n   2. Not now\n\n Enter to confirm · Esc to cancel\n'
const PLAIN = `\n Welcome back\n${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}\n  ⏵⏵ bypass permissions on\n`
const BEGUN: RelayReceipt = { state: 'begun', sessionId: 'new' }
const STATES = ['waiting', 'claimed', 'delivered'] as const
const receiptOf = (state: (typeof STATES)[number]): RelayReceipt => (state === 'waiting' ? { state } : { state, sessionId: 'new' })
/** Before SessionStart: the question is on screen from the first look. After: it is drawn 5 s on (T4 run 3's order). */
const ORDERS = [['before', 0], ['after', 5_000]] as const

type Screen = string | null | 'throw'

/**
 * The rig, with the new session drawn: `screen` and `receipt` say what the pane shows and what the new transcript says,
 * by the time since the launch line was typed. Each line that starts Claude starts a session that two Ctrl+C exit
 * (unless `stuck`), `exited` is the user leaving it, and the late watch's polls wait for `poll()`. `log` has the
 * keys, lines and dropped notes in order.
 */
function dialogRig(o: { screen?: (since: number) => Screen; receipt?: (since: number) => RelayReceipt } = {}) {
  const x = rig()
  const { r } = x
  const d = {
    screen: o.screen ?? ((): Screen => DIALOG),
    receipt: o.receipt ?? ((): RelayReceipt => ({ state: 'waiting' })),
    launchAt: null as number | null,
    launches: 0,
    stuck: false,
    exited: false,
    marks: [] as Array<number | null>,
    parked: [] as Array<() => void>,
    log: [] as string[],
  }
  const keep = vi.fn(async (_t: string, _n: string): Promise<boolean> => true)
  const api = { ...r.api, relayKeep: keep }
  r.api.relayCancel.mockImplementation(async (_t: string, why: string) => { d.log.push(`cancel:${why}`) })
  r.api.relayReceipt.mockImplementation(async () => (d.launchAt === null ? { state: 'waiting' } : d.receipt(r.t - d.launchAt)))
  r.onWrite = (w) => {
    d.log.push(w === '\x03' ? 'C-c' : w)
    if (w.endsWith('\r') && w.includes('claude')) {
      r.presses = 0
      if (w === LINE) { d.launchAt = r.t; d.launches++ }
    }
  }
  const io = {
    ...x.io,
    outputMark: async (): Promise<number | null> => 0,
    sleep: async (ms: number) => {
      r.t += ms
      r.onSleep(r.t)
      r.tick()
      // Only the late watch sleeps CLEAN_POLL_MS here (the pane is clean throughout).
      if (ms === CLEAN_POLL_MS) await new Promise<void>((res) => { d.parked.push(res) })
    },
    outputSince: async (mark: number | null): Promise<string | null> => {
      // The handoff id is read from the old session's output; once a session is launched, its screen.
      if (d.launchAt === null) return x.io.outputSince()
      d.marks.push(mark)
      const s = d.screen(r.t - d.launchAt)
      if (s === 'throw') throw new Error('gone')
      return s
    },
    shellAlone: async () => d.exited || (!d.stuck && r.presses >= 2),
  }
  const deps = (over: Partial<AutoRelayDeps> = {}): AutoRelayDeps => x.deps({ api, io, countdown: false, ...over })
  const store = (over: Partial<AutoRelayDeps> = {}) => {
    const { keyAt: _k, cancelled: _c, view: _v, ...rest } = deps(over)
    return rest
  }
  /** One poll of every parked late watch. */
  const poll = async (): Promise<void> => {
    for (const f of d.parked.splice(0)) f()
    await new Promise((res) => setTimeout(res, 0))
  }
  const resumeOf = (): RelayResume => ({ id: ID, oldSessionId: OLD, askedAt: r.writingAt!, nonce: NONCE })
  return { ...x, d, api, keep, io, deps, store, poll, resumeOf }
}

const reasonOf = (v: RelayView | null | undefined): string => (v as { reason: string }).reason
// A relay that ends done hands over a resume without a nonce: main holds nothing for the new session once it has the note.
const plain = ({ nonce: _n, ...r }: RelayResume): RelayResume => r
const RETRY_TAIL = `. Go back resumes the old session; Retry starts a fresh one from the same note (${ID}).`

describe('runAutoRelay: a question from Claude Code in the new session (RELAYDIALOG)', () => {
  const ANSWER = 95_000
  for (const state of STATES) {
    for (const [order, from] of ORDERS) {
      it(`drawn ${order} SessionStart (receipt ${state}): the wait pauses past ${RECEIPT_WAIT_MS / 1_000} s, the note is kept, and the answer at +95 s lets the session start on it`, async () => {
        const x = dialogRig({
          screen: (s) => (s >= from && s < ANSWER ? DIALOG : PLAIN),
          receipt: (s) => (s < ANSWER + 2_000 ? receiptOf(state) : BEGUN),
        })
        const late = vi.fn()
        expect(await runAutoRelay(x.deps({ late }))).toBe('done')
        expect(x.r.views.slice(x.r.views.findIndex((v) => v.phase === 'verifying'))).toEqual([
          { phase: 'verifying', id: ID },
          { phase: 'verifying', id: ID, question: true },
          { phase: 'verifying', id: ID },
          { phase: 'done', resume: plain(x.resumeOf()) },
        ])
        expect(x.r.t - x.d.launchAt!).toBeGreaterThanOrEqual(ANSWER + 2_000)
        expect(x.keep).toHaveBeenCalledWith('t1', NONCE)
        expect(x.keep.mock.calls.length).toBeGreaterThanOrEqual((ANSWER - from) / RECEIPT_POLL_MS - 2)
        expect(x.r.api.relayCancel).not.toHaveBeenCalled()
        expect(late).not.toHaveBeenCalled()
        // Nothing is typed into the question, or after the launch line.
        expect(x.r.writes.slice(x.r.writes.indexOf(LINE))).toEqual([LINE])
      })

      it(`drawn ${order} SessionStart (receipt ${state}), never answered: after ${DIALOG_BOUND_MS / 60_000} min it fails naming the question, keeps the note for a late answer, and offers Go back and Retry`, async () => {
        const x = dialogRig({ screen: (s) => (s >= from ? DIALOG : PLAIN), receipt: () => receiptOf(state) })
        const late = vi.fn()
        expect(await runAutoRelay(x.deps({ late }))).toBe('failed')
        const took = x.r.t - x.d.launchAt!
        expect(took).toBeGreaterThanOrEqual(from + DIALOG_BOUND_MS)
        expect(took).toBeLessThan(from + DIALOG_BOUND_MS + 5_000)
        expect(last(x.r.views)).toEqual({ phase: 'failed', reason: `${DIALOG_BOUND_TEXT}${RETRY_TAIL}`, resume: x.resumeOf(), from: 'relay' })
        expect(x.r.api.relayCancel).not.toHaveBeenCalled()
        expect(late).toHaveBeenCalledWith(NONCE, x.resumeOf())
        expect(x.keep.mock.calls.length).toBeGreaterThanOrEqual(DIALOG_BOUND_MS / RECEIPT_POLL_MS - 5)
        expect(x.r.writes.slice(x.r.writes.indexOf(LINE))).toEqual([LINE])
      })
    }
  }

  it("the bound is per question: one answered at 8 min and another drawn 30 s later gets its own 10 min", async () => {
    const x = dialogRig({ screen: (s) => (s < 480_000 || s >= 510_000 ? DIALOG : PLAIN) })
    expect(await runAutoRelay(x.deps({ late: vi.fn() }))).toBe('failed')
    expect(x.r.t - x.d.launchAt!).toBeGreaterThanOrEqual(510_000 + DIALOG_BOUND_MS)
    expect(reasonOf(last(x.r.views))).toBe(`${DIALOG_BOUND_TEXT}${RETRY_TAIL}`)
  })

  it('answered, then no receipt within 90 s: the failure names the question, never the hook, and the note stays', async () => {
    const x = dialogRig({ screen: (s) => (s < 20_000 ? DIALOG : PLAIN) })
    const late = vi.fn()
    expect(await runAutoRelay(x.deps({ late }))).toBe('failed')
    const took = x.r.t - x.d.launchAt!
    expect(took).toBeGreaterThanOrEqual(20_000 + RECEIPT_WAIT_MS)
    expect(took).toBeLessThan(20_000 + RECEIPT_WAIT_MS + 3_000)
    expect(reasonOf(last(x.r.views))).toBe(`${DIALOG_TEXT}${RETRY_TAIL}`)
    expect(reasonOf(last(x.r.views))).not.toMatch(/hook/)
    expect(x.r.api.relayCancel).not.toHaveBeenCalled()
    expect(late).toHaveBeenCalledWith(NONCE, x.resumeOf())
  })

  it('main loses the relay during a question: it stops at once, drops the note and watches for nothing', async () => {
    const x = dialogRig({ receipt: (s) => (s < 30_000 ? { state: 'waiting' } : { state: 'unknown' }) })
    const late = vi.fn()
    expect(await runAutoRelay(x.deps({ late }))).toBe('failed')
    expect(x.r.t - x.d.launchAt!).toBeLessThan(32_000)
    expect(reasonOf(last(x.r.views))).toMatch(/lost track/)
    expect(x.r.api.relayCancel).toHaveBeenCalledWith('t1', 'receipt-unknown')
    expect(late).not.toHaveBeenCalled()
  })

  it('a screen that cannot be read keeps the last judgement: a question stays a question', async () => {
    const x = dialogRig({
      screen: (s) => (s < 5_000 ? DIALOG : s < 120_000 ? (s % 2_000 < 1_000 ? null : 'throw') : PLAIN),
      receipt: (s) => (s < 122_000 ? { state: 'waiting' } : BEGUN),
    })
    expect(await runAutoRelay(x.deps({ late: vi.fn() }))).toBe('done')
    expect(x.r.views.filter((v) => v.phase === 'verifying')).toEqual([
      { phase: 'verifying', id: ID }, { phase: 'verifying', id: ID, question: true }, { phase: 'verifying', id: ID },
    ])
  })

  it('a screen never read is no question: the plain 90 s wait, the hook named, the note dropped', async () => {
    for (const unreadable of ['screen', 'mark'] as const) {
      const x = dialogRig({ screen: () => (unreadable === 'screen' ? null : DIALOG) })
      // No mark after the quit: the new session's screen can't be told apart from the old one's, so it isn't read.
      if (unreadable === 'mark') x.io.outputMark = async () => (x.r.presses >= 2 ? null : 0)
      const late = vi.fn()
      expect(await runAutoRelay(x.deps({ late }))).toBe('failed')
      expect(x.r.t - x.d.launchAt!).toBeLessThan(RECEIPT_WAIT_MS + 2_000)
      expect(reasonOf(last(x.r.views))).toMatch(/memory hook didn't run/)
      expect(x.r.api.relayCancel).toHaveBeenCalledWith('t1', 'receipt-waiting')
      expect(late).not.toHaveBeenCalled()
      expect(x.r.views.some((v) => v.phase === 'verifying' && v.question)).toBe(false)
      if (unreadable === 'mark') expect(x.d.marks).toEqual([])
    }
  })

  it("the screen is read from where the output stood after the quit, just before the line was typed", async () => {
    const x = dialogRig({ screen: (s) => (s < 10_000 ? DIALOG : PLAIN), receipt: (s) => (s < 12_000 ? { state: 'waiting' } : BEGUN) })
    x.io.outputMark = async () => x.r.writes.length
    expect(await runAutoRelay(x.deps({ late: vi.fn() }))).toBe('done')
    const at = x.r.writes.indexOf(LINE)
    expect(at).toBeGreaterThan(0)
    expect(new Set(x.d.marks)).toEqual(new Set([at]))
  })
})

describe('the late watch (RELAYDIALOG): a relay that failed on an unanswered question', () => {
  /** A relay run through the store to the bound: failed, its note kept, the late watch on. */
  async function failedOnQuestion() {
    const x = dialogRig()
    const lateDone = vi.fn()
    expect(await startAutoRelay({ ...x.store(), lateDone })).toBe('failed')
    expect(reasonOf(relayViewOf('t1'))).toBe(`${DIALOG_BOUND_TEXT}${RETRY_TAIL}`)
    expect(relayWatchingLate('t1')).toBe(true)
    // The store keeps its own views; the resume is the one the failed badge offers.
    const resume = (relayViewOf('t1') as { resume: RelayResume }).resume
    expect(resume).toEqual({ id: ID, oldSessionId: OLD, askedAt: expect.any(Number), nonce: NONCE })
    return { ...x, lateDone, resume }
  }
  const goBackDeps = (x: ReturnType<typeof dialogRig>) => {
    const { countdown: _c, family: _f, accountId: _a, resume: _r, late: _l, quitDone: _q, ...rest } = x.store()
    return rest
  }

  it('each poll keeps the note; the late answer shows done and hands the pane its new session, typing nothing; × does not end it', async () => {
    const x = await failedOnQuestion()
    clearRelayView('t1')
    const keeps = x.keep.mock.calls.length
    await x.poll()
    await x.poll()
    expect(x.keep.mock.calls.length).toBe(keeps + 2)
    expect(x.lateDone).not.toHaveBeenCalled()
    const writes = x.r.writes.length
    x.d.receipt = () => BEGUN
    await x.poll()
    expect(relayViewOf('t1')).toEqual({ phase: 'done', resume: x.resume })
    expect(x.lateDone).toHaveBeenCalledTimes(1)
    expect(relayWatchingLate('t1')).toBe(false)
    expect(x.d.parked).toEqual([])
    expect(x.r.writes.length).toBe(writes)
    expect(x.r.api.relayCancel).not.toHaveBeenCalled()
  })

  it('the new session exits: its note is dropped and the watch ends', async () => {
    const x = await failedOnQuestion()
    x.d.exited = true
    await x.poll()
    expect(x.r.api.relayCancel).toHaveBeenCalledWith('t1', 'fresh-exited')
    expect(relayWatchingLate('t1')).toBe(false)
    expect(x.d.parked).toEqual([])
    expect(relayViewOf('t1')?.phase).toBe('failed')
  })

  it('main has lost the relay (a Termpolis restart, the note gone): the watch ends quietly', async () => {
    const x = await failedOnQuestion()
    x.d.receipt = () => ({ state: 'unknown' })
    await x.poll()
    expect(relayWatchingLate('t1')).toBe(false)
    expect(x.d.parked).toEqual([])
    expect(x.r.api.relayCancel).not.toHaveBeenCalled()
    expect(x.lateDone).not.toHaveBeenCalled()
  })

  it('a new relay on the terminal ends the watch, so two never run on one pane', async () => {
    const x = await failedOnQuestion()
    let during: boolean | undefined
    x.r.onSleep = () => { during ??= relayWatchingLate('t1') }
    // The new relay fails on a question of its own, and starts its own watch.
    expect(await startAutoRelay({ ...x.store(), lateDone: vi.fn() })).toBe('failed')
    expect(during).toBe(false)
    expect(x.d.launches).toBe(2)
    expect(relayWatchingLate('t1')).toBe(true)
    const keeps = x.keep.mock.calls.length
    await x.poll()
    expect(x.keep.mock.calls.length).toBe(keeps + 1)
    expect(x.d.parked).toHaveLength(1)
  })

  it('Retry quits the waiting session first (no turn yet, so no background work), drops its note once Claude has exited, then launches from the same note with nothing pressed again', async () => {
    const x = await failedOnQuestion()
    // The busy probe can't tell; the receipt says the first turn hasn't begun.
    x.r.probe = { ...CLEAN, known: false }
    x.d.receipt = (s) => (x.d.launches < 2 || s < 3_000 ? { state: 'waiting' } : BEGUN)
    x.d.log.length = 0
    expect(await startAutoRelay(x.store({ resume: x.resume }))).toBe('done')
    expect(x.d.log).toEqual(['C-c', 'C-c', 'cancel:retry', LINE])
    expect(x.r.api.relayPrepare).toHaveBeenCalledTimes(2)
    expect(x.r.api.relayPrepare).toHaveBeenLastCalledWith('t1', ID, OLD, x.resume.askedAt)
    expect(relayViewOf('t1')).toEqual({ phase: 'done', resume: plain(x.resume) })
    expect(relayWatchingLate('t1')).toBe(false)
  })

  it("Retry when the waiting session won't quit: no line typed, the note kept, the watch goes on", async () => {
    const x = await failedOnQuestion()
    x.d.stuck = true
    expect(await startAutoRelay(x.store({ resume: x.resume }))).toBe('failed')
    expect(relayViewOf('t1')).toEqual({ phase: 'failed', reason: `The new session wasn't quit (it didn't quit), so Retry typed nothing. Answer its question, or try Retry or Go back again (${ID}).`, resume: x.resume, from: 'relay' })
    expect(x.r.writes.filter((w) => w === LINE)).toHaveLength(1)
    expect(x.r.api.relayPrepare).toHaveBeenCalledTimes(1)
    expect(x.r.api.relayCancel).not.toHaveBeenCalled()
    expect(relayWatchingLate('t1')).toBe(true)
    x.d.receipt = () => BEGUN
    await x.poll()
    expect(relayViewOf('t1')).toEqual({ phase: 'done', resume: x.resume })
  })

  it('Go back quits the waiting session (no turn yet, so no background work), resumes the old one, and drops the note only after', async () => {
    const x = await failedOnQuestion()
    x.r.probe = { ...CLEAN, known: false }
    x.d.log.length = 0
    expect(await startGoBack(goBackDeps(x), x.resume)).toBe('back')
    expect(x.d.log).toEqual(['C-c', 'C-c', `claude --resume ${OLD}\r`, 'cancel:go-back'])
    expect(relayWatchingLate('t1')).toBe(false)
    expect(relayViewOf('t1')).toEqual({ phase: 'back' })
  })

  it('GOBACKRACE (Q1): Go back whose old session is never seen started, after a verified quit: "unconfirmed", the note dropped as for "back", and the watch never restarts', async () => {
    const x = await failedOnQuestion()
    x.r.probe = { ...CLEAN, known: false }
    x.r.startMs = null
    x.d.log.length = 0
    expect(await startGoBack(goBackDeps(x), x.resume)).toBe('unconfirmed')
    expect(x.d.log).toEqual(['C-c', 'C-c', `claude --resume ${OLD}\r`, 'cancel:go-back'])
    expect(x.r.api.relayCancel).toHaveBeenCalledWith('t1', 'go-back')
    expect(relayWatchingLate('t1')).toBe(false)
    expect(relayViewOf('t1')).toEqual({ phase: 'failed', from: 'go-back', resume: null, reason: expect.stringContaining(`"claude --resume ${OLD}"`) })
    // A restarted watch would keep the note on its next poll and park again; none does.
    const keeps = x.keep.mock.calls.length
    await x.poll()
    await x.poll()
    expect(x.d.parked).toEqual([])
    expect(x.keep.mock.calls.length).toBe(keeps)
    expect(x.lateDone).not.toHaveBeenCalled()
  })

  it("Go back when the waiting session won't quit: the note kept, the watch goes on", async () => {
    const x = await failedOnQuestion()
    x.d.stuck = true
    expect(await startGoBack(goBackDeps(x), x.resume)).toBe('failed')
    expect(relayViewOf('t1')).toEqual(expect.objectContaining({ phase: 'failed', from: 'go-back' }))
    expect(x.r.writes.some((w) => w.includes('--resume'))).toBe(false)
    expect(x.r.api.relayCancel).not.toHaveBeenCalled()
    expect(relayWatchingLate('t1')).toBe(true)
  })

  // The Retry's quit, over a late watch: what counts as background work in the waiting session, and each way the quit
  // can fail. Every failure types nothing, drops nothing and keeps the watch on.
  const busyText = (why: string): string => `The new session wasn't quit (${why}), so Retry typed nothing. Answer its question, or try Retry or Go back again (${ID}).`
  async function retryRefused(x: Awaited<ReturnType<typeof failedOnQuestion>>, why: string, over: Partial<AutoRelayDeps> = {}) {
    x.d.log.length = 0
    expect(await startAutoRelay(x.store({ resume: x.resume, ...over }))).toBe('failed')
    expect(relayViewOf('t1')).toEqual({ phase: 'failed', reason: busyText(why), resume: x.resume, from: 'relay' })
    expect(x.d.log).toEqual([])
    expect(x.r.api.relayPrepare).toHaveBeenCalledTimes(1)
    expect(relayWatchingLate('t1')).toBe(true)
  }

  it('Retry while the user has typed into the waiting session (a draft, or a key since the Retry began): busy, nothing pressed', async () => {
    const x = await failedOnQuestion()
    x.r.draft = 'my answer'
    await retryRefused(x, 'it has background work running')
    x.r.draft = ''
    x.hold.mockImplementationOnce(async (fn) => { noteRelayKey('t1', 5); return fn(x.io.write) })
    await retryRefused(x, 'it has background work running')
    x.hold.mockImplementationOnce(async (fn) => { noteRelayKey('t1', 6); return fn(x.io.write) })
    await retryRefused(x, 'it has background work running')
  })

  it('Retry once the waiting session has begun a turn: main\'s busy probe decides, and an unknown or missing probe is busy', async () => {
    for (const [probe, why] of [[{ ...CLEAN, busy: true }, 'it has background work running'], [{ ...CLEAN, known: false }, 'it has background work running'], ['throw', 'it has background work running']] as const) {
      resetAutoRelayForTests()
      const x = await failedOnQuestion()
      x.d.receipt = () => BEGUN
      x.r.probe = probe
      await retryRefused(x, why)
    }
    resetAutoRelayForTests()
    const y = await failedOnQuestion()
    y.d.receipt = () => BEGUN
    const asked = y.r.api.relayBusy.mock.calls.length
    await retryRefused(y, 'it has background work running', { api: { ...y.api, relayBusy: undefined } })
    expect(y.r.api.relayBusy.mock.calls.length).toBe(asked)
  })

  it('Retry once the waiting session has begun a turn and main says it is idle: quits it, drops its note, and launches', async () => {
    const x = await failedOnQuestion()
    x.d.receipt = () => BEGUN
    x.r.probe = { ...CLEAN, busy: false }
    x.d.log.length = 0
    expect(await startAutoRelay(x.store({ resume: x.resume }))).toBe('done')
    expect(x.d.log).toEqual(['C-c', 'C-c', 'cancel:retry', LINE])
    expect(x.r.api.relayBusy).toHaveBeenCalledWith('t1')
    expect(relayViewOf('t1')).toEqual({ phase: 'done', resume: plain(x.resume) })
    expect(relayWatchingLate('t1')).toBe(false)
  })

  it('RELAYFIX A6: Retry once the fresh session has done work: nothing pressed, the note kept, the watch goes on', async () => {
    const x = await failedOnQuestion()
    x.d.receipt = () => BEGUN
    x.r.probe = { ...CLEAN, sessionId: 'fresh', busy: false, lastCalls: [call(1)] }
    x.d.log.length = 0
    expect(await startAutoRelay(x.store({ resume: x.resume }))).toBe('failed')
    expect(x.d.log).toEqual([])
    expect(relayViewOf('t1')).toEqual({ phase: 'failed', reason: workingFreshText(ID, true), resume: x.resume, from: 'relay' })
    expect(relayWatchingLate('t1')).toBe(true)
  })

  it('Retry whose quit fails partway, or that Termpolis refuses: nothing typed, the note kept, the watch goes on', async () => {
    const x = await failedOnQuestion()
    x.hold.mockImplementationOnce(async () => { throw new Error('the terminal went away') })
    await retryRefused(x, 'quitting it failed partway')
    x.hold.mockImplementationOnce(async () => ({ refused: 'another relay holds this terminal' }))
    await retryRefused(x, "Termpolis didn't quit it: another relay holds this terminal")
    x.d.receipt = () => BEGUN
    await x.poll()
    expect(relayViewOf('t1')).toEqual({ phase: 'done', resume: x.resume })
    expect(x.lateDone).toHaveBeenCalledTimes(1)
  })

  it('Go back over a late watch with no cancel call in the API: resumes the old session and ends the watch', async () => {
    const x = await failedOnQuestion()
    x.r.probe = { ...CLEAN, known: false }
    x.d.log.length = 0
    expect(await startGoBack({ ...goBackDeps(x), api: { ...x.api, relayCancel: undefined } }, x.resume)).toBe('back')
    expect(x.d.log).toEqual(['C-c', 'C-c', `claude --resume ${OLD}\r`])
    expect(relayWatchingLate('t1')).toBe(false)
    expect(relayViewOf('t1')).toEqual({ phase: 'back' })
  })

  it('a watch stopped (Go back) while its receipt read is out does nothing with the late answer', async () => {
    const x = await failedOnQuestion()
    let answer!: (r: RelayReceipt) => void
    x.r.api.relayReceipt.mockImplementationOnce(() => new Promise<RelayReceipt>((res) => { answer = res }))
    await x.poll()
    expect(answer).toBeDefined()
    x.r.probe = { ...CLEAN, known: false }
    expect(await startGoBack(goBackDeps(x), x.resume)).toBe('back')
    answer(BEGUN)
    await new Promise((res) => setTimeout(res, 0))
    expect(relayViewOf('t1')).toEqual({ phase: 'back' })
    expect(x.lateDone).not.toHaveBeenCalled()
    expect(relayWatchingLate('t1')).toBe(false)
  })

  it('a watch stopped (Go back) while it asks whether the session exited drops nothing for it', async () => {
    const x = await failedOnQuestion()
    const real = x.io.shellAlone
    let alone!: (v: boolean) => void
    x.io.shellAlone = () => new Promise<boolean>((res) => { alone = res; x.io.shellAlone = real })
    await x.poll()
    expect(alone).toBeDefined()
    x.r.probe = { ...CLEAN, known: false }
    x.d.log.length = 0
    expect(await startGoBack(goBackDeps(x), x.resume)).toBe('back')
    alone(true)
    await new Promise((res) => setTimeout(res, 0))
    expect(x.d.log).toEqual(['C-c', 'C-c', `claude --resume ${OLD}\r`, 'cancel:go-back'])
    expect(relayWatchingLate('t1')).toBe(false)
  })

  it('a watch whose pane cannot tell whether its shell is alone keeps watching and drops nothing', async () => {
    const x = await failedOnQuestion()
    ;(x.io as { shellAlone?: unknown }).shellAlone = undefined
    x.d.exited = true
    const keeps = x.keep.mock.calls.length
    await x.poll()
    await x.poll()
    expect(x.keep.mock.calls.length).toBe(keeps + 2)
    expect(relayWatchingLate('t1')).toBe(true)
    expect(x.r.api.relayCancel).not.toHaveBeenCalled()
    x.d.receipt = () => BEGUN
    await x.poll()
    expect(relayViewOf('t1')).toEqual({ phase: 'done', resume: x.resume })
  })
})

// T4 run 6: a Claude pane whose transcript main does not follow can never relay, and the badge says so in plain words
// before any trigger, instead of the relay staying silent. Only for that reason: a profile that was never connected
// is the user's choice, and its reason shows when a relay is asked for.
describe('checkRelayWatch: a Claude pane Termpolis cannot follow says so', () => {
  const NOT_WATCHING = { ok: false as const, reason: 'not-watching' as const }
  const TEXT = /can't see this Claude session's transcript/
  const watchApi = (answer: () => Promise<unknown>) => ({ relayWatch: vi.fn(async (_a: string | undefined, _t: string) => answer()) })

  it('checks a minute after the pane starts, then every 30 s', () => {
    expect(WATCH_FIRST_MS).toBe(60_000)
    expect(WATCH_EVERY_MS).toBe(30_000)
  })

  it('shows why on the badge, asking for this pane, and clears it once Termpolis follows the pane', async () => {
    let a: unknown = NOT_WATCHING
    const api = watchApi(async () => a)
    await checkRelayWatch('t1', 'personal', api as RelayApi)
    expect(api.relayWatch.mock.calls).toEqual([['personal', 't1']])
    expect(relayViewOf('t1')).toEqual({ phase: 'not-ready', reason: expect.stringMatching(TEXT) })
    expect(relayViewOf('t2')).toBeNull()
    a = { ok: true }
    await checkRelayWatch('t1', 'personal', api as RelayApi)
    expect(relayViewOf('t1')).toBeNull()
  })

  it('says nothing for a profile not connected or without the hook, when the check fails, or on an older Termpolis', async () => {
    for (const answer of [async () => ({ ok: false, reason: 'no-hook' }), async () => ({ ok: false, reason: 'not-connected' }), async () => { throw new Error('ipc') }, async () => null]) {
      await checkRelayWatch('t1', undefined, watchApi(answer) as RelayApi)
      expect(relayViewOf('t1')).toBeNull()
    }
    await checkRelayWatch('t1', undefined, {})
    expect(relayViewOf('t1')).toBeNull()
  })

  it('closed with its x, it stays closed until the pane is followed; a later loss shows it again', async () => {
    let a: unknown = NOT_WATCHING
    const api = watchApi(async () => a) as RelayApi
    await checkRelayWatch('t1', undefined, api)
    clearRelayView('t1')
    expect(relayViewOf('t1')).toBeNull()
    await checkRelayWatch('t1', undefined, api)
    expect(relayViewOf('t1')).toBeNull()
    a = { ok: true }
    await checkRelayWatch('t1', undefined, api)
    a = NOT_WATCHING
    await checkRelayWatch('t1', undefined, api)
    expect(relayViewOf('t1')).toEqual({ phase: 'not-ready', reason: expect.stringMatching(TEXT) })
  })

  it("never covers a relay's own badge, never clears it, and checks nothing while a relay runs", async () => {
    const x = rig()
    const { relayReady: _ready, ...noReady } = x.r.api
    const { keyAt: _k2, cancelled: _c2, view: _v2, ...d } = x.deps()
    expect(await startAutoRelay({ ...d, api: noReady })).toBe('not-ready')
    const own = relayViewOf('t1')
    let a: unknown = NOT_WATCHING
    const api = watchApi(async () => a)
    await checkRelayWatch('t1', undefined, api as RelayApi)
    expect(relayViewOf('t1')).toBe(own)
    a = { ok: true }
    await checkRelayWatch('t1', undefined, api as RelayApi)
    expect(relayViewOf('t1')).toBe(own)
    // A run in progress: not asked at all.
    const y = rig()
    let during: Promise<void> | null = null
    y.r.onSleep = () => { if (!during) during = checkRelayWatch('t1', undefined, api as RelayApi) }
    const { keyAt: _k3, cancelled: _c3, view: _v3, ...e } = y.deps()
    api.relayWatch.mockClear()
    expect(await startAutoRelay(e)).toBe('done')
    await during
    expect(api.relayWatch).not.toHaveBeenCalled()
  })

  it('Claude leaving the pane takes its notice away, never another view, and a later Claude is asked afresh', async () => {
    const api = watchApi(async () => NOT_WATCHING) as RelayApi
    await checkRelayWatch('t1', undefined, api)
    clearRelayView('t1')
    endRelayWatch('t1')
    // Closed before Claude left: a new Claude in the pane shows it again.
    await checkRelayWatch('t1', undefined, api)
    expect(relayViewOf('t1')).toEqual({ phase: 'not-ready', reason: expect.stringMatching(TEXT) })
    endRelayWatch('t1')
    expect(relayViewOf('t1')).toBeNull()
    // A relay's own view stays.
    const x = rig()
    const { relayReady: _ready, ...noReady } = x.r.api
    const { keyAt: _k, cancelled: _c, view: _v, ...d } = x.deps()
    await startAutoRelay({ ...d, api: noReady })
    const own = relayViewOf('t1')
    endRelayWatch('t1')
    expect(relayViewOf('t1')).toBe(own)
  })

  it("a notice a relay's own view replaced: a later answer does not clear that view", async () => {
    let a: unknown = NOT_WATCHING
    const api = watchApi(async () => a) as RelayApi
    await checkRelayWatch('t1', undefined, api)
    expect(relayViewOf('t1')).toEqual({ phase: 'not-ready', reason: expect.stringMatching(TEXT) })
    const x = rig()
    const { relayReady: _ready, ...noReady } = x.r.api
    const { keyAt: _k, cancelled: _c, view: _v, ...d } = x.deps()
    expect(await startAutoRelay({ ...d, api: noReady })).toBe('not-ready')
    const own = relayViewOf('t1')
    expect(own).toEqual({ phase: 'not-ready', reason: 'This version of Termpolis has no automatic fresh session.' })
    a = { ok: true }
    await checkRelayWatch('t1', undefined, api)
    expect(relayViewOf('t1')).toBe(own)
    a = NOT_WATCHING
    await checkRelayWatch('t1', undefined, api)
    expect(relayViewOf('t1')).toBe(own)
  })

  it("a notice a relay's own view replaced: Claude leaving does not clear that view", async () => {
    const api = watchApi(async () => NOT_WATCHING) as RelayApi
    await checkRelayWatch('t1', undefined, api)
    expect(relayViewOf('t1')).toEqual({ phase: 'not-ready', reason: expect.stringMatching(TEXT) })
    const x = rig()
    const { relayReady: _ready, ...noReady } = x.r.api
    const { keyAt: _k, cancelled: _c, view: _v, ...d } = x.deps()
    expect(await startAutoRelay({ ...d, api: noReady })).toBe('not-ready')
    const own = relayViewOf('t1')
    expect(own).toEqual({ phase: 'not-ready', reason: 'This version of Termpolis has no automatic fresh session.' })
    endRelayWatch('t1')
    expect(relayViewOf('t1')).toBe(own)
  })

  it('a relay that starts while the check is asked: the answer shows nothing', async () => {
    let answer!: (v: unknown) => void
    const api = { relayWatch: vi.fn(() => new Promise((res) => { answer = res })) } as unknown as RelayApi
    const checking = checkRelayWatch('t1', undefined, api)
    const x = rig()
    let go!: (v: { ok: false; reason: 'no-hook' }) => void
    x.r.api.relayReady.mockImplementation(() => new Promise((res) => { go = res }))
    const { keyAt: _k, cancelled: _c, view: _v, ...d } = x.deps()
    const run = startAutoRelay(d)
    expect(relayRunning('t1')).toBe(true)
    answer(NOT_WATCHING)
    await checking
    expect(relayViewOf('t1')).toBeNull()
    go({ ok: false, reason: 'no-hook' })
    expect(await run).toBe('not-ready')
  })
})

describe('PHONE1645: input from the phone counts as the user being there', () => {
  it('phone input during the countdown defers the relay like a key, and the note is written only after the phone has been quiet', async () => {
    const { r, deps } = rig()
    let s = 0
    r.onSleep = (t) => { if (++s === 3) noteRemoteInput('t1', t) }
    const phoneAt = { t: 0 }
    r.api.relayWrite.mockImplementation(async (tid: string, old: string, at: number) => {
      phoneAt.t = at
      const p = await r.api.relayPrepare(tid, ID, old, at)
      return p.ok ? { ...p, memoryId: ID } : p
    })
    expect(await runAutoRelay(deps({ countdown: true }))).toBe('done')
    expect(phases(r.views)).toContain('waiting')
    expect(r.views.some((v) => v.phase === 'waiting' && /phone/.test((v as { why: string }).why))).toBe(true)
    // Nothing was asked before the phone had been quiet for REMOTE_QUIET_MS.
    expect(phoneAt.t - (T0 + 3_000)).toBeGreaterThanOrEqual(REMOTE_QUIET_MS)
  })

  it('phone input while the note is written holds the quit until the phone is quiet', async () => {
    const { r, deps } = rig()
    let done: ((v: RelayWriteResult) => void) | null = null
    r.api.relayWrite.mockImplementation(() => new Promise<RelayWriteResult>((res) => { done = res }))
    let s = 0
    let at = 0
    r.onSleep = (t) => {
      s++
      if (s === 3) { noteRemoteInput('t1', t); at = t }
      if (s === 5 && done) { done({ ok: true, nonce: NONCE, marker: 'END', memoryId: ID }); done = null }
    }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    const firstQuit = r.writes.indexOf('')
    expect(firstQuit).toBeGreaterThanOrEqual(0)
    expect(r.t - at).toBeGreaterThanOrEqual(REMOTE_QUIET_MS)
  })

  it('a relay started while the phone is driving does not touch the session until the phone has been quiet for the window', async () => {
    const { r, deps } = rig()
    noteRemoteInput('t1', T0 - 1_000)
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.writes[0]).toBe('')
    expect(r.t - (T0 - 1_000)).toBeGreaterThanOrEqual(REMOTE_QUIET_MS)
  })

  it('listenRemoteInput feeds the window phone events in, and copes with a preload that has none', async () => {
    expect(listenRemoteInput(undefined)()).toBeUndefined()
    expect(listenRemoteInput({})()).toBeUndefined()
    let fire: ((id: string) => void) | null = null
    const off = vi.fn()
    const stop = listenRemoteInput({ onRemoteInput: (cb) => { fire = cb; return off } })
    const { r, deps } = rig()
    r.t = Date.now()
    fire!('t1')
    r.onSleep = () => { r.cancelled = true }
    await runAutoRelay(deps({ countdown: false }))
    expect(r.views.some((v) => v.phase === 'waiting' && /phone/.test((v as { why: string }).why))).toBe(true)
    expect(r.writes).toEqual([])
    stop()
    expect(off).toHaveBeenCalled()
  })

  it('the window is ten minutes', () => {
    expect(REMOTE_QUIET_MS).toBe(10 * 60_000)
  })
})

describe('RELAYFIX B5: a compaction alone leaves the note current', () => {
  it('sessionMark: the context shrinking by a compaction changes nothing; a new call does', () => {
    const before = { ...CLEAN, lastCalls: [call(1)] }
    expect(sessionMark({ ...before, context: 40_000 })).toBe(sessionMark(before))
    expect(sessionMark({ ...before, lastCalls: [call(1), call(2)] })).not.toBe(sessionMark(before))
    expect(sessionMark({ ...before, sessionId: 'other' })).not.toBe(sessionMark(before))
  })

  it('a compaction between the write and the switch: the note is used, not written again', async () => {
    const { r, deps } = rig()
    r.probe = { ...CLEAN, lastCalls: [call(1)] }
    r.api.relayPrepare.mockImplementation(async () => { r.probe = { ...CLEAN, context: 40_000, lastCalls: [call(1)] }; return { ok: true, nonce: NONCE, marker: 'END' } })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.api.relayWrite).toHaveBeenCalledTimes(1)
    expect(r.api.relayCancel).not.toHaveBeenCalled()
  })
})

describe('RELAYFIX A4: the relay\'s own Ctrl+C ended a background agent', () => {
  it('stops at once, nothing more pressed, nothing typed, and says so plainly', async () => {
    const { r, io, deps } = rig()
    io.shellAlone = async () => false
    r.probe = { ...CLEAN, agentsKilled: 0 }
    r.onWrite = (d) => { if (d === '\x03') r.probe = { ...CLEAN, agentsKilled: 1 } }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(quitKeys(r.writes)).toEqual(['\x03'])
    expect(r.writes).not.toContain(LINE)
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'agent-stopped')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: AGENT_STOPPED_TEXT, resume: null, from: 'relay' })
  })

  it('an agent stopped before the relay pressed anything is not the relay\'s doing', async () => {
    const { r, deps } = rig()
    r.probe = { ...CLEAN, agentsKilled: 2 }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
  })
})

describe('RELAYFIX A6: a fresh session that is already working is never quit', () => {
  const resume: RelayResume = { id: ID, oldSessionId: OLD, askedAt: T0 - 5_000, nonce: NONCE }

  it('Retry over it presses nothing, prepares nothing, and says its next message brings the note', async () => {
    const { r, deps } = rig()
    r.probe = { ...CLEAN, sessionId: 'fresh', firstCalls: [call(1)], lastCalls: [call(1)] }
    expect(await runAutoRelay(deps({ countdown: false, resume }))).toBe('failed')
    expect(r.writes).toEqual([])
    expect(r.api.relayPrepare).not.toHaveBeenCalled()
    expect(r.api.relayCancel).not.toHaveBeenCalled()
    expect(last(r.views)).toEqual({ phase: 'failed', reason: workingFreshText(ID, true), resume, from: 'relay' })
    expect(workingFreshText(ID, true)).toContain(ID)
  })

  it('when main no longer holds the note, it says how to get it from memory', async () => {
    const { r, deps } = rig()
    r.api.relayKeep.mockImplementation(async () => false)
    r.probe = { ...CLEAN, sessionId: 'fresh', lastCalls: [call(1)] }
    expect(await runAutoRelay(deps({ countdown: false, resume }))).toBe('failed')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: workingFreshText(ID, false), resume, from: 'relay' })
  })

  it('review: a fresh session that starts work while Retry waits for its turn to end is still never quit (checked before every press)', async () => {
    const { r, deps } = rig()
    // No calls when Retry starts; the first call is in the transcript by the time the key would be pressed.
    r.probe = { ...CLEAN, sessionId: 'fresh' }
    r.api.relayPrepare.mockImplementationOnce(async () => {
      r.probe = { ...CLEAN, sessionId: 'fresh', lastCalls: [call(1)] }
      return { ok: true, nonce: NONCE, marker: 'END' }
    })
    expect(await runAutoRelay(deps({ countdown: false, resume }))).toBe('failed')
    expect(r.writes).toEqual([])
    expect(r.api.relayCancel.mock.calls).toEqual([['t1', 'not-quit']])
    expect(last(r.views)).toEqual({ phase: 'failed', reason: workingFreshText(ID, false), resume: { id: ID, oldSessionId: OLD, askedAt: T0 - 5_000 }, from: 'relay' })
  })

  it('a fresh session with no calls yet, or the old session back, is relaunched as before', () => {
    expect(workingFresh({ ...CLEAN, sessionId: 'fresh' }, OLD)).toBe(false)
    expect(workingFresh({ ...CLEAN, lastCalls: [call(1)] }, OLD)).toBe(false)
    expect(workingFresh(null, OLD)).toBe(false)
    expect(workingFresh({ ...CLEAN, sessionId: 'fresh', lastCalls: [call(1)] }, OLD)).toBe(true)
  })

  it('a receipt stuck at claimed keeps the relay: the late watch, not a cancel', async () => {
    const { r, deps } = rig()
    const late = vi.fn()
    r.api.relayReceipt.mockImplementation(async () => ({ state: 'claimed', sessionId: 'new' }) as RelayReceipt)
    expect(await runAutoRelay(deps({ countdown: false, late }))).toBe('failed')
    expect(r.api.relayCancel).not.toHaveBeenCalled()
    const kept = { id: ID, oldSessionId: OLD, askedAt: r.writingAt, nonce: NONCE }
    expect(late).toHaveBeenCalledWith(NONCE, kept)
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/next message there brings it in.*Go back resumes the old session/), resume: kept, from: 'relay' })
  })
})

describe('RELAYFIX A4 and B5: the marks and the stop notes, in the shapes a probe can have', () => {
  it('sessionMark: no probe, no session id, no call time and no calls at all each give a stable mark', () => {
    expect(sessionMark(null)).toBe('')
    expect(sessionMark({ ...CLEAN, sessionId: null, lastCalls: [{ context: 1, input: 2, cacheRead: 0, cacheWrite: 0, output: 3 } as never] })).toBe('|:3:2')
    expect(sessionMark({ ...CLEAN, lastCalls: undefined as never })).toBe(`${OLD}|`)
  })

  it('Retry over a saved note whose Ctrl+C stopped an agent: stops at once and keeps the note for the next Retry', async () => {
    const { r, io, deps } = rig()
    io.shellAlone = async () => false
    r.probe = { ...CLEAN, agentsKilled: 0 }
    r.onWrite = (d) => { if (d === '\x03') r.probe = { ...CLEAN, agentsKilled: 1 } }
    const resume: RelayResume = { id: ID, oldSessionId: OLD, askedAt: T0 - 5_000, nonce: NONCE }
    expect(await runAutoRelay(deps({ countdown: false, resume }))).toBe('failed')
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'agent-stopped')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: AGENT_STOPPED_TEXT, resume: expect.objectContaining({ id: ID, oldSessionId: OLD }), from: 'relay' })
  })
})
