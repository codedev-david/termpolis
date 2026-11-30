import { describe, it, expect } from 'vitest'
import type { WorldReply } from '../../../src/shared/world/types'
import { EndedRuns, judge, next, type GateState, type Reply, type Verdict } from '../../../src/renderer/src/components/World/replyGate'
import { minimal } from './helpers'

// FLAKES R10: the one gate every worldGet reply goes through (replyGate.ts). Its rules one by one, then every ordering of
// the replies a pane can get while it opens, against the invariants they must keep.

const W = (generatedAt: number): WorldReply => ({ ...minimal(), generatedAt }) as WorldReply
const M = (mapRun: number, generatedAt = 30): WorldReply => ({ ...minimal(), provisional: true, mapRun, generatedAt })
const state = (over: Partial<GateState> = {}): GateState => ({
  gen: 1, root: '/repo', applied: 0, shown: null, taken: null, error: null, failSeq: 0, busy: false, held: null, waiting: false, mapping: false,
  ended: () => false, ...over,
})
const reply = (over: Partial<Reply> = {}): Reply => ({
  source: 'watcher', gen: 1, root: '/repo', seq: 1, got: null, from: null, own: false, adopted: false, banner: false, statusOnly: false, ...over,
})
const step = (s: GateState, r: Reply): GateState => next(s, judge(s, r))
const kept = (v: Verdict): Exclude<Verdict, { drop: true }> => {
  expect(v.drop).toBe(false)
  return v as Exclude<Verdict, { drop: true }>
}
const endedOf = (...runs: number[]) => (run: number): boolean => runs.includes(run)

describe('replyGate: the visit', () => {
  it('drops a reply of another opening of the world, or of another folder', () => {
    const s = state({ gen: 2 })
    expect(judge(s, reply({ gen: 1, seq: 5, got: W(45) }))).toEqual({ drop: true })
    expect(judge(s, reply({ gen: 2, root: '/other', seq: 5, got: W(45) }))).toEqual({ drop: true })
    for (const source of ['opening', 'failure', 'complete', 'held'] as const) {
      expect(judge(state({ gen: 2, shown: M(3) }), reply({ source, gen: 1, seq: 9, got: W(45), error: 'x' }))).toEqual({ drop: true })
    }
  })

  it('a held reply of an older visit is dropped when it is let go (lead note 4)', () => {
    const held = reply({ gen: 1, seq: 2, got: W(45) })
    expect(judge(state({ gen: 2, applied: 2 }), { ...held, source: 'held' })).toEqual({ drop: true })
  })
})

describe('replyGate: the watermark', () => {
  it('rises to the newest reply applied and never falls; a reply sent before it is dropped', () => {
    let s = state()
    s = step(s, reply({ seq: 3, got: W(43) }))
    expect(s.applied).toBe(3)
    expect(judge(s, reply({ seq: 2, got: W(42) }))).toEqual({ drop: true })
    s = step(s, reply({ seq: 2, got: W(42) }))
    expect(s.applied).toBe(3)
    expect(s.shown).toMatchObject({ generatedAt: 43 })
  })

  it('a reply that shows nothing raises nothing (a push fetch that found no world)', () => {
    const s = state({ applied: 1, shown: W(41) })
    expect(judge(s, reply({ seq: 4, got: null }))).toEqual({ drop: true })
  })
})

describe('replyGate: the owning run', () => {
  it("a push's first map of a run the pane heard end is dropped", () => {
    expect(judge(state({ ended: endedOf(2) }), reply({ seq: 2, got: M(2), from: 2 }))).toEqual({ drop: true })
    expect(kept(judge(state({ ended: endedOf(2) }), reply({ seq: 2, got: M(3), from: 2 }))).put).toMatchObject({ mapRun: 3 })
  })

  it("the opening's first map of an ended run is no map: the pane maps with its own compile (Codex R9 HIGH2)", () => {
    const v = kept(judge(state({ ended: endedOf(2) }), reply({ source: 'opening', seq: 1, got: M(2) })))
    expect(v.compile).toBe(true)
    expect(v.put).toBeUndefined()
  })

  it("a failure's fetch answering a first map of an ended run counts as no map", () => {
    const v = kept(judge(state({ shown: M(2), applied: 1, ended: endedOf(2) }), reply({ source: 'failure', seq: 2, got: M(2), from: 2, error: 'Run 2 failed' })))
    expect(v.put).toBeNull()
    expect(v.error).toBe('Run 2 failed')
    // ...and so it does while the pane's own first compile goes: the pane maps on with no map, never the dead run's.
    const mapping = kept(judge(state({ mapping: true, waiting: true, ended: endedOf(2) }), reply({ source: 'failure', seq: 3, got: M(2), from: 2, error: 'Run 2 failed' })))
    expect(mapping.put).toBeNull()
    expect(mapping.error).toBeUndefined()
  })

  it("another run's first map a push brings is taken for that run, and the pane's own run's is no other run's (FR6-1, F8-2)", () => {
    const s = step(state(), reply({ seq: 1, got: M(3), from: 3 }))
    expect(s.shown).toMatchObject({ provisional: true, mapRun: 3 })
    expect(s.taken).toBe(3)
    expect(s.applied).toBe(1)
    const own = step({ ...s, taken: 3 }, reply({ seq: 2, got: M(4, 31), from: 4, own: true }))
    expect(own.shown).toMatchObject({ mapRun: 4 })
    expect(own.taken).toBeNull()
  })
})

describe('replyGate: the opening', () => {
  it("is dropped when older than a failure the pane applied, world, null or failure alike (Codex R9 HIGH1, N-3)", () => {
    const s = state({ applied: 3, error: 'Run 2 failed', failSeq: 3 })
    expect(judge(s, reply({ source: 'opening', seq: 1, got: W(45) }))).toEqual({ drop: true })
    expect(judge(s, reply({ source: 'opening', seq: 1, got: null }))).toEqual({ drop: true })
    expect(judge(s, reply({ source: 'opening', seq: 1, failed: 'The world process stopped' }))).toEqual({ drop: true })
  })

  it("F9-3: its full world still replaces a first map shown since, while that map's run is live and no failure is said", () => {
    const s = state({ applied: 2, shown: M(3) })
    const v = kept(judge(s, reply({ source: 'opening', seq: 1, got: W(46) })))
    expect(v.put).toMatchObject({ generatedAt: 46 })
    expect(v.advance).toBe(2)
    expect(judge({ ...s, ended: endedOf(3) }, reply({ source: 'opening', seq: 1, got: W(46) }))).toEqual({ drop: true })
    expect(judge({ ...s, error: 'x', failSeq: 2 }, reply({ source: 'opening', seq: 1, got: W(46) }))).toEqual({ drop: true })
    expect(judge(s, reply({ source: 'opening', seq: 1, got: M(4) }))).toEqual({ drop: true })
  })

  it('its current failure, or a rejection, is said, over a first map as its banner (N-3)', () => {
    const v = kept(judge(state({ shown: M(3) }), reply({ source: 'opening', seq: 1, failed: 'the call failed' })))
    expect(v).toMatchObject({ error: 'the call failed', failSeq: 1, advance: 1 })
    expect(v.put).toBeUndefined()
  })

  it('a current first map never replaces a full world', () => {
    expect(judge(state({ shown: W(40) }), reply({ source: 'opening', seq: 1, got: M(3) }))).toEqual({ drop: true })
  })

  it("its first map of a run going is shown, no run taken for it: the pane follows that run with an attach (FLAKES R10)", () => {
    const v = kept(judge(state(), reply({ source: 'opening', seq: 1, got: M(3) })))
    expect(v.taken).toBeUndefined()
    const s = next(state(), v)
    expect(s.shown).toMatchObject({ provisional: true, mapRun: 3 })
    expect(s.taken).toBeNull()
    expect(s.applied).toBe(1)
  })

  // The pane never hands the gate such an opening (every ordering below pins that it comes first, with no failure said and
  // no first map shown): this is the guard that keeps the gate to it, so a change that breaks it never misapplies one.
  it("a current opening handed to the gate after a failure said or over a first map is dropped, never applied over them (FLAKES R10, lead pin)", () => {
    const failed = state({ error: 'no source files found', failSeq: 4 })
    for (const got of [W(44), M(3), null]) {
      const v = judge(failed, reply({ source: 'opening', seq: 5, got }))
      expect(v).toEqual({ drop: true })
      expect(next(failed, v)).toBe(failed)
    }
    const mapped = state({ shown: M(3), taken: 3 })
    for (const got of [W(44), M(4), null]) expect(judge(mapped, reply({ source: 'opening', seq: 1, got }))).toEqual({ drop: true })
  })
})

describe('replyGate: a full world shown', () => {
  it('is replaced only by a newer full world', () => {
    const s = state({ applied: 2, shown: W(42) })
    expect(judge(s, reply({ seq: 3, got: M(5), from: 5 }))).toEqual({ drop: true })
    expect(judge(s, reply({ seq: 3, got: null }))).toEqual({ drop: true })
    expect(kept(judge(s, reply({ seq: 3, got: W(43) }))).put).toMatchObject({ generatedAt: 43 })
  })
})

describe('replyGate: a failure said', () => {
  it('is taken off only by a reply sent after it', () => {
    const s = state({ applied: 3, shown: W(42), error: 'Run 7 failed', failSeq: 3 })
    expect(kept(judge(s, reply({ seq: 4, got: W(43) }))).error).toBeNull()
    expect(kept(judge({ ...s, applied: 2 }, reply({ seq: 2, got: W(43) }))).error).toBeUndefined()
  })

  it("a failure of the run the pane follows is the banner over the newer world its fetch brought (Opus R9 I-1)", () => {
    const v = kept(judge(state({ applied: 1, shown: W(40) }), reply({ source: 'failure', seq: 2, got: W(41), from: 7, own: true, banner: true, error: 'Its compile failed' })))
    expect(v).toMatchObject({ put: { generatedAt: 41 }, error: 'Its compile failed', failSeq: 2 })
  })

  it("while the pane's own first compile goes, another run's failure leaves it mapping, error unsaid (Codex R9 HIGH2)", () => {
    const v = kept(judge(state({ mapping: true, waiting: true }), reply({ source: 'failure', seq: 3, got: null, from: 2, error: 'Run 2 failed' })))
    expect(v.put).toBeNull()
    expect(v.error).toBeUndefined()
    expect(v.stopMapping).toBeUndefined()
  })

  it("a failure with no world is said at its fetch's own number, below one the pane's own failure recorded ahead of it (FLAKES R10)", () => {
    // The pane's own compile failed with fetches 4 to 6 out (ownFailed records it at 6, the newest sent); run 2's failure
    // fetch (4) then answers: that failure is the one said now, at 4, so the watcher's world fetched at 5 takes it off.
    let s = state({ applied: 3, error: 'no source files found', failSeq: 6 })
    s = step(s, reply({ source: 'failure', seq: 4, got: null, from: 2, error: 'Run 2 failed' }))
    expect(s).toMatchObject({ error: 'Run 2 failed', failSeq: 4, applied: 4 })
    s = step(s, reply({ seq: 5, got: W(45) }))
    expect(s).toMatchObject({ shown: { generatedAt: 45 }, error: null })
  })

  it("only the run whose first map the pane took takes it off (FR6-1)", () => {
    const s = state({ shown: M(5), taken: 5, applied: 1 })
    expect(judge(s, reply({ source: 'failure', seq: 2, got: null, from: 2, error: 'Run 2 failed' }))).toEqual({ drop: true })
    expect(kept(judge(s, reply({ source: 'failure', seq: 2, got: null, from: 5, error: 'Run 5 failed' })))).toMatchObject({ put: null, error: 'Run 5 failed', stopMapping: true })
  })
})

describe('replyGate: held while an answer plays', () => {
  it('a world is held, raising the watermark, and judged again as itself when let go', () => {
    let s = state({ busy: true, shown: W(40), applied: 1 })
    const v = kept(judge(s, reply({ seq: 2, got: W(41) })))
    expect(v.hold).toMatchObject({ seq: 2 })
    expect(v.put).toBeUndefined()
    s = { ...next(s, v), busy: false }
    expect(s.applied).toBe(2)
    expect(kept(judge(s, { ...(s.held as Reply), source: 'held' })).put).toMatchObject({ generatedAt: 41 })
  })

  it("a status-only world loads at once while an answer plays, unless a world is held: then it waits behind it", () => {
    const s = state({ busy: true, shown: W(40), applied: 1 })
    expect(kept(judge(s, reply({ seq: 2, got: W(40), statusOnly: true })))).toMatchObject({ put: { generatedAt: 40 } })
    const held = step(s, reply({ seq: 2, got: W(41) }))
    expect(held.held).toMatchObject({ seq: 2 })
    const v = kept(judge(held, reply({ seq: 3, got: W(41), statusOnly: true })))
    expect(v.put).toBeUndefined()
    expect(v.hold).toMatchObject({ seq: 3, statusOnly: true })
  })

  it("a world of another run fetched while the pane waited, held, still loads when let go after the pane's own run ended (FR5-1)", () => {
    let s = state({ busy: true, waiting: true, shown: W(40), applied: 1 })
    s = step(s, reply({ seq: 2, got: W(41), from: 3, adopted: true })) // held while the answer plays
    expect(s.held).toMatchObject({ seq: 2, adopted: true })
    s = { ...s, busy: false, waiting: false } // the pane's own run ended, then the answer did
    expect(kept(judge(s, { ...(s.held as Reply), source: 'held' })).put).toMatchObject({ generatedAt: 41 })
    // ...while the same reply, not held, is dropped once the pane waits on nothing (its own answer is what it shows).
    expect(judge(s, reply({ seq: 3, got: W(41), from: 3, adopted: true }))).toEqual({ drop: true })
  })

  it('a held world older than a failure applied since stays held off; a failure that brought a newer world shows it, with its banner', () => {
    let s = state({ busy: true, shown: W(40), applied: 1 })
    s = step(s, reply({ seq: 2, got: W(41) })) // held
    s = step(s, reply({ source: 'failure', seq: 3, got: W(41), from: 7, own: true, banner: true, error: 'Its compile failed' }))
    expect(s.error).toBe('Its compile failed')
    expect(s.held).toMatchObject({ seq: 3 })
    s = { ...s, busy: false }
    const v = kept(judge(s, { ...(s.held as Reply), source: 'held' }))
    expect(v.put).toMatchObject({ generatedAt: 41 })
    expect(v.error).toBeUndefined()
    // ...and a held reply older than what was applied since is dropped.
    expect(judge({ ...s, applied: 4 }, { ...(s.held as Reply), source: 'held' })).toEqual({ drop: true })
  })
})

describe('replyGate: whenComplete', () => {
  it('loads a newer full world over a first map only', () => {
    expect(kept(judge(state({ shown: M(3), applied: 1 }), reply({ source: 'complete', seq: 2, got: W(46) }))).put).toMatchObject({ generatedAt: 46 })
    expect(judge(state({ shown: W(45), applied: 1 }), reply({ source: 'complete', seq: 2, got: W(46) }))).toEqual({ drop: true })
    expect(judge(state({ shown: M(3), applied: 1 }), reply({ source: 'complete', seq: 2, got: M(3) }))).toEqual({ drop: true })
    expect(judge(state({ shown: M(3), applied: 3 }), reply({ source: 'complete', seq: 2, got: W(46) }))).toEqual({ drop: true })
    expect(judge(state({ gen: 2, shown: M(3), applied: 1 }), reply({ source: 'complete', gen: 1, seq: 2, got: W(46) }))).toEqual({ drop: true })
  })

  it("keeps a failure said at its own number: the pane's own compile failed while its fetch was out (FLAKES R10)", () => {
    // The pane shows run 3's first map, taken, while its own compile goes; an answer's tour fetched at 4, and the compile
    // failed before that fetch answered: WorldView's ownFailed records the failure at the newest number sent, 4.
    const s = state({ shown: M(3), taken: 3, applied: 2, error: 'no source files found', failSeq: 4 })
    const v = kept(judge(s, reply({ source: 'complete', seq: 4, got: W(46) })))
    expect(v.put).toMatchObject({ generatedAt: 46 })
    expect(v.error).toBeUndefined()
    expect(next(s, v).error).toBe('no source files found')
    // ...and one sent after the failure takes it off.
    expect(kept(judge(s, reply({ source: 'complete', seq: 5, got: W(46) }))).error).toBeNull()
  })
})

describe('replyGate: EndedRuns (the bound)', () => {
  it('fifty unrelated runs that end with nothing out are none of them kept', () => {
    const e = new EndedRuns()
    for (let run = 100; run < 150; run++) e.end(run)
    expect(e.size).toBe(0)
    expect(e.has(100)).toBe(false)
  })

  it('an end heard while a request is out is kept until every request sent before it is answered', () => {
    const e = new EndedRuns()
    e.send(1)
    e.end(7)
    e.send(2) // sent after the end: answered from main's state after it, so it never names run 7
    expect(e.has(7)).toBe(true)
    e.settle(1)
    expect(e.has(7)).toBe(false)
    expect(e.size).toBe(0)
    e.settle(2)
  })

  it('attachEvicted: run 7 and twenty more end while the attach is out; run 7 is still known when it answers, and none after', () => {
    const e = new EndedRuns()
    e.send(1)
    e.end(7)
    for (let run = 100; run < 120; run++) e.end(run)
    expect(e.has(7)).toBe(true)
    e.settle(1)
    expect(e.size).toBe(0)
  })

  it('an end heard with only the request it followed out is kept while that request is out, whatever else is answered', () => {
    const e = new EndedRuns()
    e.send(1)
    e.end(7) // heard after request 1 was sent: its answer may name run 7
    e.send(2)
    e.settle(2)
    expect(e.has(7)).toBe(true)
    e.settle(1)
    expect(e.has(7)).toBe(false)
  })

  it('an end is let go only once the oldest request sent before it is answered', () => {
    const e = new EndedRuns()
    e.send(1)
    e.send(2)
    e.end(7)
    e.settle(2)
    expect(e.has(7)).toBe(true)
    e.settle(1)
    expect(e.has(7)).toBe(false)
  })
})

// Every ordering of the replies a pane opening on /repo gets, for each answer of its opening fetch. Sent before any is
// answered, in this order: the opening (1), a watcher's world W45 (2), then run 2's failure is heard (run 2 is over from
// here on) and its fetch sent (3), which finds no map. An answer plays from the start (busy). The events, in every order:
// the opening answered, the watcher's answered, the failure's answered, the answer ending (a held reply let go), Ask's
// whenComplete (sent and answered then: W46, newest), and Try again (a new opening, never answered).
type Opening = 'world' | 'map' | 'deadMap' | 'none' | 'fails' | 'rejects'
type Ev = 'opening' | 'watcher' | 'failure' | 'release' | 'complete' | 'retry'
const OPENINGS: Opening[] = ['world', 'map', 'deadMap', 'none', 'fails', 'rejects']
const EVENTS: Ev[] = ['opening', 'watcher', 'failure', 'release', 'complete', 'retry']
const perms = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])))
const at = (d: WorldReply | null): number => d?.generatedAt ?? -1
const isMap = (d: WorldReply | null): boolean => d?.provisional === true

let currents = 0
function play(open: Opening, order: Ev[]): void {
  const ended = new EndedRuns()
  let n = 0
  const send = (): number => { const q = ++n; ended.send(q); return q }
  let s = state({ busy: true, ended: (run) => ended.has(run) })
  const first = send()
  const watched = send()
  ended.end(2)
  const failing = send()
  const openingReply = reply({
    source: 'opening', seq: first,
    ...(open === 'fails' ? { failed: 'The world process stopped' } : open === 'rejects' ? { failed: 'the call failed' }
      : { got: open === 'world' ? W(44) : open === 'map' ? M(3) : open === 'deadMap' ? M(2) : null }),
  })
  const answers: Record<'opening' | 'watcher' | 'failure', Reply> = {
    opening: openingReply,
    watcher: reply({ seq: watched, got: W(45) }),
    failure: reply({ source: 'failure', seq: failing, got: null, from: 2, error: 'Run 2 failed' }),
  }
  const where = `${open}: ${order.join(' > ')}`
  for (const ev of order) {
    const before = s
    let r: Reply | null = null
    if (ev === 'opening' || ev === 'watcher' || ev === 'failure') {
      r = answers[ev]
      // The opening comes first: answered current, it finds no failure said and no first map shown (FLAKES R10, lead pin:
      // the opening's clears check went on it).
      if (ev === 'opening' && r.gen === s.gen && r.seq >= s.applied) {
        currents++
        expect(s.failSeq === 0 && s.error === null && !isMap(s.shown), `${where}: a current opening after a failure or a first map`).toBe(true)
      }
      const v = judge(s, r)
      s = next(s, v)
      // The opening answered with no compile to start follows the project's run: main answers the attach with run 3,
      // the live run whose first map it showed, else with none.
      if (ev === 'opening' && r.failed === undefined && !(v.drop === false && v.compile) && r.gen === s.gen) {
        const a = send()
        if (open === 'map' && !ended.has(3)) s = { ...s, waiting: true }
        ended.settle(a)
      }
      ended.settle(r.seq)
    } else if (ev === 'release') {
      const held = s.held
      s = { ...s, busy: false, held: null }
      if (held !== null) { r = { ...held, source: 'held' }; s = next(s, judge(s, r)) }
    } else if (ev === 'complete') {
      if (isMap(s.shown)) {
        r = reply({ source: 'complete', gen: s.gen, seq: send(), got: W(46) })
        s = next(s, judge(s, r))
        ended.settle(r.seq)
      }
    } else {
      s = { ...s, gen: s.gen + 1, shown: null, taken: null, error: null, waiting: false, mapping: false }
      send()
    }
    // 1. The watermark never falls.
    expect(s.applied, `${where}: the watermark fell at ${ev}`).toBeGreaterThanOrEqual(before.applied)
    // 2. No step shows the map of a run that is over (run 2 is over from the start).
    if (s.shown !== before.shown && isMap(s.shown)) expect((s.shown as { mapRun: number }).mapRun, `${where}: a dead run's map shown at ${ev}`).not.toBe(2)
    if (s.gen !== before.gen) continue
    // 3. A full world is replaced only by a newer full world.
    if (before.shown !== null && !isMap(before.shown) && s.shown !== before.shown) {
      expect(s.shown !== null && !isMap(s.shown) && at(s.shown) > at(before.shown), `${where}: a full world replaced by an older or no world at ${ev}`).toBe(true)
    }
    // 4. A failure said is never taken off by a reply sent before it.
    if (before.error !== null && s.error === null) expect(r?.seq ?? -1, `${where}: an older reply took the failure off at ${ev}`).toBeGreaterThan(before.failSeq)
  }
}

describe('replyGate: every ordering keeps the invariants', () => {
  for (const open of OPENINGS) {
    it(`the opening ${open}: all ${perms(EVENTS).length} orderings`, () => {
      const all = perms(EVENTS)
      expect(all).toHaveLength(720)
      currents = 0
      for (const order of all) play(open, order)
      // The opening is answered current in every ordering that answers it before any other reply and before Try again.
      expect(currents).toBeGreaterThan(0)
    })
  }
})
