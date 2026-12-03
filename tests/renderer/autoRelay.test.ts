// AUTORELAY (1.63.6): the automatic fresh session, step by step, and every way it can fail. The rule under every
// failure: before the quit, nothing is pressed and the old session keeps running; after it, Go back resumes it.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  runAutoRelay, runGoBack, startAutoRelay, startGoBack, cancelAutoRelay, noteRelayKey, relayViewOf, subscribeRelayViews,
  clearRelayView, relayRunning, resetAutoRelayForTests, autoRelayOn, setAutoRelayOn, isUserKey,
  COUNTDOWN_S, CLEAN_POLL_MS, OFFER_WAIT_MS, SETTLE_WAIT_MS, RECEIPT_WAIT_MS, AUTO_RELAY_KEY,
  type AutoRelayDeps, type GoBackDeps, type RelayView, type RelayResume,
} from '../../src/renderer/src/lib/autoRelay'
import { HANDOFF_PROMPT, SHORTEN_PROMPT, type RelayResult } from '../../src/renderer/src/lib/relay'
import { RELAY_FIRST_PROMPT } from '../../src/shared/relayLaunch'
import type { RelayProbe, RelayReceipt, RelayPrepareResult } from '../../src/renderer/src/types'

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
 *  second Ctrl+C, and main's relay API. Tests change `probe`, `key`, `draft` and the hooks as the run goes. */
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
    api: {
      relayReady: vi.fn(async (_a?: string): Promise<{ ok: true } | { ok: false; reason: 'not-connected' | 'no-hook' }> => ({ ok: true })),
      relayBusy: vi.fn(async (_tid: string): Promise<RelayProbe> => {
        if (r.probe === 'throw') throw new Error('ipc gone')
        return r.probe as RelayProbe
      }),
      relayPrepare: vi.fn(async (_tid: string, _id: string, _old: string | null, _at: number): Promise<RelayPrepareResult> => ({ ok: true, nonce: NONCE, marker: 'END' })),
      relayReceipt: vi.fn(async (_tid: string, _n: string): Promise<RelayReceipt> => ({ state: 'begun', sessionId: 'new' })),
      relayCancel: vi.fn(async (_tid: string, _why: string): Promise<void> => undefined),
    },
  }
  const io = {
    write: (d: string) => { r.writes.push(d); if (d === '\x03') r.presses++; r.onWrite(d) },
    sleep: async (ms: number) => { r.t += ms; r.onSleep(r.t) },
    now: () => r.t,
    outputMark: async () => 0,
    outputSince: async () => {
      if (r.writes.includes(PASTE(SHORTEN_PROMPT))) return `Saved. ${ID}\nSaved. ${ID2}`
      return r.writes.includes(PASTE(HANDOFF_PROMPT)) ? `Saved. ${ID}` : ''
    },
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
const last = (vs: RelayView[]) => vs[vs.length - 1]
const quitKeys = (ws: string[]) => ws.filter((w) => w === '\x03' || w === '\x1b')

beforeEach(() => resetAutoRelayForTests())

describe('runAutoRelay: the whole relay', () => {
  it('waits for a clean point, counts down 10 s, asks for the note, quits, launches with the nonce and verifies the receipt', async () => {
    const { r, deps } = rig()
    expect(await runAutoRelay(deps())).toBe('done')
    expect(phases(r.views)).toEqual([...Array(COUNTDOWN_S).fill('countdown'), 'writing', 'switching', 'verifying', 'done'])
    expect(r.views.slice(0, COUNTDOWN_S).map((v) => (v as { secondsLeft: number }).secondsLeft)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
    expect(r.writes).toEqual([PASTE(HANDOFF_PROMPT), '\r', '\x03', '\x03', LINE])
    expect(r.api.relayReady).toHaveBeenCalledWith('personal')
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
    for (const missing of ['relayReady', 'relayBusy', 'relayPrepare', 'relayReceipt', 'relayCancel'] as const) {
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
    const cases: Array<[() => Promise<never> | Promise<{ ok: false; reason: 'not-connected' | 'no-hook' }>, RegExp]> = [
      [async () => ({ ok: false, reason: 'no-hook' }), /memory hook isn't in this Claude profile/],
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
      expect(r.writes.slice(0, 1)).toEqual([PASTE(HANDOFF_PROMPT)])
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

describe('runAutoRelay: Not now and any key cancel, with nothing typed', () => {
  it('Not now while waiting', async () => {
    const { r, deps } = rig()
    r.probe = MID_TURN
    r.onSleep = () => { r.cancelled = true }
    expect(await runAutoRelay(deps())).toBe('cancelled')
    // at the next poll, not at the end of the offer wait
    expect(r.t - T0).toBe(CLEAN_POLL_MS)
    expect(r.writes).toEqual([])
  })

  it('Not now, or a key, during the countdown', async () => {
    for (const act of [(r: ReturnType<typeof rig>['r']) => { r.cancelled = true }, (r: ReturnType<typeof rig>['r']) => { r.key = r.t }]) {
      const { r, deps } = rig()
      let s = 0
      r.onSleep = () => { if (++s === 4) act(r) }
      expect(await runAutoRelay(deps())).toBe('cancelled')
      expect(r.writes).toEqual([])
      expect(r.api.relayPrepare).not.toHaveBeenCalled()
    }
  })
})

describe('runAutoRelay: the note (before the quit: nothing pressed, this session keeps running)', () => {
  it('no handoff id within the wait', async () => {
    const { r, io, deps } = rig()
    io.outputSince = async () => 'still thinking'
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringContaining('keeps running'), resume: null, from: 'relay' })
    expect(quitKeys(r.writes)).toEqual([])
    expect(r.api.relayPrepare).not.toHaveBeenCalled()
  })

  it('the user types while Claude writes the note', async () => {
    const { r, io, deps } = rig()
    io.outputSince = async () => ''
    r.onWrite = (d) => { if (d === '\r') r.key = r.t }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/started typing.*keeps running/), resume: null, from: 'relay' })
    expect(quitKeys(r.writes)).toEqual([])
  })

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

  it('a note over the limit: Claude is asked once for a shorter one, and the relay goes on with it', async () => {
    const { r, deps } = rig()
    r.api.relayPrepare.mockImplementationOnce(async () => ({ ok: false, reason: 'too-long' }))
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('done')
    expect(r.writes.filter((w) => w.startsWith('\x1b[200~'))).toEqual([PASTE(HANDOFF_PROMPT), PASTE(SHORTEN_PROMPT)])
    expect(r.api.relayPrepare.mock.calls.map((c) => c[1])).toEqual([ID, ID2])
    expect(r.api.relayPrepare.mock.calls[1][3]).toBe(r.writingAt)
  })

  it('still over the limit after one request: no relay, never cut, never asked a third time', async () => {
    const { r, deps } = rig()
    r.api.relayPrepare.mockImplementation(async () => ({ ok: false, reason: 'too-long' }))
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/too long even after/), resume: null, from: 'relay' })
    expect(r.api.relayPrepare).toHaveBeenCalledTimes(2)
    expect(quitKeys(r.writes)).toEqual([])
  })

  it('over the limit while Claude is still busy: not asked to shorten, nothing quit', async () => {
    const { r, deps } = rig()
    r.api.relayPrepare.mockImplementationOnce(async () => ({ ok: false, reason: 'too-long' }))
    r.onWrite = (d) => { if (d === '\r') r.probe = MID_TURN }
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/wasn't asked to shorten.*saved as mem-/), resume: null, from: 'relay' })
    expect(r.writes.filter((w) => w.startsWith('\x1b[200~'))).toEqual([PASTE(HANDOFF_PROMPT)])
    expect(quitKeys(r.writes)).toEqual([])
  })

  it('the request for a shorter note gets no id', async () => {
    const { r, io, deps } = rig()
    r.api.relayPrepare.mockImplementationOnce(async () => ({ ok: false, reason: 'too-long' }))
    // The output since the shorter request was asked for: no id in it.
    io.outputSince = async () => (r.writes.includes(PASTE(SHORTEN_PROMPT)) ? 'thinking' : r.writes.includes(PASTE(HANDOFF_PROMPT)) ? `Saved. ${ID}` : '')
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(r.api.relayPrepare).toHaveBeenCalledTimes(1)
    expect(quitKeys(r.writes)).toEqual([])
  })
})

describe('runAutoRelay: after the note, before the quit (the pending note is dropped, nothing pressed)', () => {
  it('Claude is still busy after writing the note', async () => {
    const { r, deps } = rig()
    r.api.relayPrepare.mockImplementation(async () => { r.probe = MID_TURN; return { ok: true, nonce: NONCE, marker: 'END' } })
    const before = r.t
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(r.t - before).toBeGreaterThanOrEqual(SETTLE_WAIT_MS)
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'not-clean')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/still busy after writing.*this session keeps running.*mem-/), resume: null, from: 'relay' })
    expect(quitKeys(r.writes)).toEqual([])
  })

  it('the user starts typing', async () => {
    const { r, deps } = rig()
    let at = 0
    r.api.relayPrepare.mockImplementation(async () => { r.draft = 'wait'; at = r.t; return { ok: true, nonce: NONCE, marker: 'END' } })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    // at once, not at the end of the settle wait
    expect(r.t).toBe(at)
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'typing')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/started typing, so nothing was quit/), resume: null, from: 'relay' })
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

  it('background work that starts at the last moment: nothing pressed, the pending note dropped', async () => {
    const { r, hold, deps } = rig()
    hold.mockImplementation(async (fn) => { r.probe = { ...CLEAN, live: [{ id: 'x', kind: 'shell' }], busy: true }; return fn((d) => r.writes.push(d)) })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(r.api.relayCancel).toHaveBeenCalledWith('t1', 'not-quit')
    expect(last(r.views)).toEqual({ phase: 'failed', reason: expect.stringMatching(/background work running.*mem-/), resume: null, from: 'relay' })
    expect(quitKeys(r.writes)).toEqual([])
  })

  it('a key at the last moment counts as busy: nothing pressed', async () => {
    const { r, hold, deps } = rig()
    hold.mockImplementation(async (fn) => { r.key = r.t; return fn((d) => r.writes.push(d)) })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(quitKeys(r.writes)).toEqual([])
    expect(r.writes).not.toContain(LINE)
  })

  it('the transcript turning unreadable at the quit counts as busy', async () => {
    const { r, hold, deps } = rig()
    hold.mockImplementation(async (fn) => { r.probe = { ...CLEAN, known: false }; return fn((d) => r.writes.push(d)) })
    expect(await runAutoRelay(deps({ countdown: false }))).toBe('failed')
    expect(quitKeys(r.writes)).toEqual([])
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
    ['claimed', /transcript doesn't show it/],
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
    expect(phases(x.r.views)).toEqual(['going-back', 'back'])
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

  it('Not now cancels the run and clears its badge; a key noted in the pane does the same', async () => {
    for (const act of [() => cancelAutoRelay('t1'), () => noteRelayKey('t1', 1)]) {
      resetAutoRelayForTests()
      const x = rig()
      let s = 0
      x.r.onSleep = () => { if (++s === 3) act() }
      expect(await startAutoRelay(storeDeps(x))).toBe('cancelled')
      expect(relayViewOf('t1')).toBeNull()
      expect(x.r.writes).toEqual([])
    }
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
