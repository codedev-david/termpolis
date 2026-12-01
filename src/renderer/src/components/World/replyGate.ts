// FLAKES R10: the one gate every answer of worldGet goes through before it touches what the pane shows: the opening
// fetch, the fetch a push starts (for a watcher's world, a run's first map or a run's failure), Ask's whenComplete, a reply
// held while an answer plays, and a call that rejected. It is pure: it judges a reply against the pane's state and says
// what to apply, so the orderings of those replies can be enumerated against stated invariants (replyGate.test.ts) rather
// than chased one at a time.
//
// It decides from three things the reply carries:
//   - the visit (`gen`, `root`): a reply sent for another opening of the world, or another world, is dropped;
//   - the request number (`seq`), one per-pane counter taken as each request is sent: a reply sent before the newest the pane
//     applied is older than what it shows, and is dropped (the watermark, `applied`, only rises);
//   - the run that owns a first map (`mapRun`, from main): a first map of a run the pane heard end is that dead run's.
// What it holds, in the order a reply meets them:
//   1. A reply of another visit is dropped.
//   2. A first map of an ended run shows nothing: a push's is dropped; the opening's and a failure's count as no map.
//   3. A reply older than the watermark is dropped. One exception: the opening's full world over a first map whose run is
//      still live, while no failure is said (a saved world is more than any first map, F9-3).
//   4. A full world shown is replaced only by a newer full world: a first map or no map never replaces it.
//   5. A failure said is taken off only by a reply sent after it (`failSeq`). A failure of a run the pane follows (its
//      banner) stands (FLAKES R11, F11-1): heard with its push, it is said however late its fetch answers, its world
//      dropped when stale, and only a reply sent after it that supersedes it takes it off. A reply supersedes by what it
//      carries, applied or not: one of a run the pane waits on that brings a full world, or that run's own failure. A
//      fetch that found no world, a first map, and every reply of a run the pane does not wait on supersede nothing. So
//      what the pane ends on never hangs on the order the answers come in.
//   6. While an answer plays (`busy`) a world that would stop its tour is held, and judged again when it is let go, as
//      the reply it was: of an older visit, or older than the watermark by then, it is dropped.
import type { WorldReply } from '../../../../shared/world/types'

export type ReplySource = 'opening' | 'watcher' | 'failure' | 'complete' | 'held'

/** One answer of worldGet, with what the pane knew when it sent the request (or, for a push, when it heard it). */
export interface Reply {
  source: ReplySource
  /** The visit it was sent for: the world's opening it belongs to, and the folder. */
  gen: number
  root: string
  /** Its number on the pane's one counter, taken as it was sent. */
  seq: number
  /** What main answered: null for no world, and for a failed or rejected call of a push. */
  got: WorldReply | null
  /** The opening only: its own failure (main answered one, or the call rejected). */
  failed?: string
  /** A failure's fetch only: the failure main pushed. */
  error?: string
  /** The run of the push that asked for it (main's id), if it named one. */
  from: number | null
  /** The push is of a run the pane waits on (its own ask, or a run it attached to). */
  own: boolean
  /** The push is of a run the pane does not wait on, fetched while it waits, to show what main draws (FR5-1). */
  adopted: boolean
  /** A failure's fetch: the run is one the pane attached to and follows, so its failure is the banner over a world (F9-2). */
  banner: boolean
  /** The push only restyles the world shown (CI's status): it loads at once unless a world is held. */
  statusOnly: boolean
}

/** What of the pane the gate decides on. */
export interface GateState {
  gen: number
  root: string | null
  /** The watermark: the newest request number whose reply the pane applied. */
  applied: number
  shown: WorldReply | null
  /** The run whose first map the pane shows when another run drew it (mapRunRef): only that run moves it (FR6-1). */
  taken: number | null
  error: string | null
  /** The request number at which the failure said was recorded. */
  failSeq: number
  /** The failure said is a followed run's (its banner): only a reply of a run the pane waits on takes it off (F11-1). */
  stands: boolean
  /** The newest reply judged that supersedes: of a run the pane waits on, with a full world or that run's failure. */
  ownSeq: number
  /** An answer is playing: a world that would stop its tour waits. */
  busy: boolean
  held: Reply | null
  /** The pane waits on a run, and on its own first compile (which mapping shows). */
  waiting: boolean
  mapping: boolean
  /** The pane heard this run end. */
  ended: (run: number) => boolean
}

/** What to apply. Fields left out leave that part of the pane as it is. */
export type Verdict =
  | { drop: true }
  | {
    drop: false
    /** The new watermark: never below the old one. */
    advance: number
    put?: WorldReply | null
    taken?: number | null
    error?: string | null
    failSeq?: number
    /** The failure said (`error`) is a followed run's, and stands (F11-1). */
    stands?: true
    /** The reply supersedes the standing failures sent before it (F11-1): its number. */
    ownSeq?: number
    /** A reply to hold until the answer is over (null lets one held go: a newer world was put). */
    hold?: Reply | null
    /** The opening found no map: the pane maps the project with a compile of its own. */
    compile?: true
    /** The pane's own first compile no longer shows (its bar goes): the failure is said instead. */
    stopMapping?: true
  }

const DROP: Verdict = { drop: true }

const isMap = (d: WorldReply | null | undefined): boolean => d?.provisional === true
const isWorld = (d: WorldReply | null | undefined): d is WorldReply => d !== null && d !== undefined && d.provisional !== true
/** A first map of a run the pane heard end is that dead run's: it counts as no map. */
const live = (s: GateState, d: WorldReply | null): WorldReply | null => (d !== null && d.provisional === true && s.ended(d.mapRun) ? null : d)

/**
 * A reply supersedes a followed run's failure sent before it by what it carries, whether or not the pane shows it (FLAKES
 * R11, F11-1, lead): it is of a run the pane waits on and brings a full world, or that run's own failure. Not a fetch that
 * found no world, nor a first map.
 */
const supersedes = (r: Reply): boolean => r.own && (r.source === 'failure' || isWorld(r.got))

/** A reply judged against the pane: what to apply, or drop. */
export function judge(s: GateState, r: Reply): Verdict {
  if (r.gen !== s.gen || r.root !== s.root) return DROP
  const v = judged(s, r)
  if (!supersedes(r)) return v
  // A reply that supersedes does so whether the display applies it or not: a standing failure sent before it is taken off
  // (unless the reply says its own), and none heard before it is said after it.
  const base: Exclude<Verdict, { drop: true }> = v.drop ? { drop: false, advance: s.applied } : v
  const off = s.stands && r.seq > s.failSeq && base.error === undefined
  return { ...base, ownSeq: r.seq, ...(off ? { error: null } : {}) }
}

function judged(s: GateState, r: Reply): Verdict {
  const advance = Math.max(s.applied, r.seq)
  const stale = r.seq < s.applied
  // A failure is taken off only by a reply sent after it; one that stands, only by one that supersedes it.
  const clears = r.seq > s.failSeq && (!s.stands || supersedes(r))
  if (r.source === 'opening') return opening(s, r, stale, advance)
  if (r.source === 'complete') {
    // The complete world an answer's tour waits for: only over a first map, and only a full world.
    if (stale || !isMap(s.shown) || !isWorld(r.got)) return DROP
    return { drop: false, advance, put: r.got, taken: null, hold: null, ...(clears ? { error: null } : {}) }
  }
  // The pane's own run ended while this was fetched: its answer is what the pane shows, unless the pane still shows the
  // first map of the run that pushed it (FR6-1). A held reply was past this when it was held.
  if (r.source !== 'held' && r.adopted && !s.waiting && s.taken !== r.from) return DROP
  // A followed run's failure the pane heard is said however late its fetch answers, unless a reply sent after it that
  // supersedes it was judged first, shown or not (FLAKES R11, F11-1).
  const superseded = r.source === 'failure' && r.banner && s.ownSeq > r.seq
  if (stale) {
    // Stale, its world is dropped (what the pane shows is newer) and its failure said as a current one is.
    if (r.source === 'failure' && r.banner && !superseded) return failure(s, { ...r, got: null }, advance, false)
    return DROP
  }
  // Superseded, it is only the world its fetch brought.
  if (superseded) return world(s, r, r.got, advance, clears)
  if (r.source === 'failure') return failure(s, r, advance, clears)
  return world(s, r, r.got, advance, clears)
}

/** A failure said at its fetch's number: a followed run's stands (F11-1). */
const said = (r: Reply, failed: string): { error: string; failSeq: number; stands?: true } => ({
  error: failed, failSeq: r.seq, ...(r.banner ? { stands: true as const } : {}),
})

function opening(s: GateState, r: Reply, stale: boolean, advance: number): Verdict {
  if (r.failed !== undefined) {
    // A stale failure is older than what the pane shows; a current one is said over a first map, as its banner (N-3).
    if (stale) return DROP
    return { drop: false, advance, error: r.failed, failSeq: r.seq }
  }
  const got = live(s, r.got)
  if (stale) {
    // F9-3: a saved world is more than any first map, while that map's run goes on and no failure is said.
    const shown = s.shown
    if (isWorld(got) && shown !== null && shown.provisional === true && !s.ended(shown.mapRun) && s.error === null) {
      return { drop: false, advance, put: got, taken: null }
    }
    return DROP
  }
  // A current opening that brings a world, a first map or none is the first reply of its visit the pane applies (below):
  // no failure of the visit is said yet (its failSeq is the visit's 0) and no first map is shown. One handed to the gate
  // after either is dropped, never applied over what the pane says and shows (FLAKES R10, lead: the invariant the
  // opening's clears check went on, pinned).
  if (s.failSeq !== 0 || isMap(s.shown)) return DROP
  if (got === null) return { drop: false, advance, compile: true }
  if (isWorld(s.shown) && isMap(got)) return DROP
  // A current opening is the first reply of its visit the pane applies: any other was sent after it (the visit's numbers
  // come from one counter), and applied it would make this one stale. So no failure of the visit is said yet (its failSeq
  // is the visit's 0) and no first map is shown (only a reply the gate applied puts one; the guard above holds the gate
  // to it): what it brings clears (FLAKES R10, the clears check here was dead code, its other arm never reached).
  return { drop: false, advance, put: got, ...(isMap(got) ? {} : { taken: null }), error: null }
}

function failure(s: GateState, r: Reply, advance: number, clears: boolean): Verdict {
  const failed = r.error as string
  const got = live(s, r.got)
  // The failure of a run the pane attached to is the banner over the world it shows, with its Try again (F9-2), over the
  // newer world the fetch brought, if it brought one (Opus R9 I-1): over the run's first map too, a full world the fetch
  // brought is shown under it, never in its place (FLAKES R11, F11-1: a heard failure of a followed run is said). That
  // holds over a first map the pane took from the run it then followed (F8-2) too: its world is not said in place of
  // the failure (FLAKES R11b, lead ruling on g-fail-banner-taken).
  if (r.banner && (isWorld(s.shown) || isWorld(got))) {
    const put = isWorld(got) ? world(s, r, got, advance, false) : null
    const base = put !== null && put.drop === false ? put : { drop: false as const, advance }
    return { ...base, ...said(r, failed) }
  }
  if (isWorld(s.shown) || isWorld(got)) return world(s, r, got, advance, clears)
  // A first map the pane took from another run goes only with that run (FR6-1).
  if (s.taken !== null && s.taken !== r.from) return DROP
  // Another run's map went with it while the pane's own first compile still goes: the pane maps on, with what main shows
  // now (FR5-1), whether or not it was waiting when it heard the push (Codex R9 HIGH2).
  if (!r.own && s.mapping) return { drop: false, advance, put: got, taken: null }
  // A failure of a run the pane does not wait on never replaces one that stands: its map goes, the failure stays (F11-1).
  if (!r.own && s.stands) return { drop: false, advance, put: null, taken: null }
  return { drop: false, advance, put: null, taken: null, ...said(r, failed), stopMapping: true }
}

/** A world or first map a push (or a held reply let go) brought. */
function world(s: GateState, r: Reply, got: WorldReply | null, advance: number, clears: boolean): Verdict {
  if (got === null) return DROP
  if (got.provisional === true && s.ended(got.mapRun)) return DROP
  const shown = s.shown
  // A full world shown is newer than any first map (FR6-2).
  if (isMap(got) && isWorld(shown)) return DROP
  const statusOnly = r.statusOnly && shown !== null
  // Loading a world stops the answer's tour: it waits, unless it is a first map, or a status-only world with none held.
  if (r.source !== 'held' && s.busy && !isMap(shown) && (!statusOnly || s.held !== null)) return { drop: false, advance, hold: { ...r, got } }
  // Another run's first map is that run's (only its failure takes it off); the pane's own run's map is no other run's,
  // unless the run taken before draws it again (F8-2).
  const taken = isMap(got) ? (!r.own || r.from === s.taken ? r.from : null) : null
  return { drop: false, advance, put: got, taken, ...(clears && !(isMap(got) && isMap(shown)) ? { error: null } : {}) }
}

/** The pane after a verdict (the same steps WorldView's apply takes, on its refs). */
export function next(s: GateState, v: Verdict): GateState {
  if (v.drop) return s
  const out: GateState = { ...s, applied: Math.max(s.applied, v.advance) }
  if (v.put !== undefined) {
    out.shown = v.put
    out.taken = isMap(v.put) ? (v.taken === undefined ? s.taken : v.taken) : null
  }
  if (v.error !== undefined) { out.error = v.error; out.stands = v.error !== null && v.stands === true }
  if (v.failSeq !== undefined) out.failSeq = v.failSeq
  if (v.ownSeq !== undefined) out.ownSeq = Math.max(s.ownSeq, v.ownSeq)
  if (v.hold !== undefined) out.held = v.hold
  if (v.compile) { out.mapping = true; out.waiting = true }
  if (v.stopMapping) out.mapping = false
  return out
}

/**
 * The runs the pane heard end, kept only while a request that may name one is out: a worldGet or an attach sent before the
 * end was heard. One sent after it is answered from main's state after the run ended, so it never names that run. With
 * nothing out, an end is not kept at all, and each is let go once every request sent before it is answered, so the record
 * never grows with the runs of the project that end (FLAKES R10, from R9's F9-4).
 */
export class EndedRuns {
  private readonly out = new Set<number>()
  private readonly heard = new Map<number, number>()
  private top = 0
  /** A request numbered `seq` is sent. */
  send(seq: number): void {
    this.out.add(seq)
    this.top = Math.max(this.top, seq)
  }
  /** Main said run `run` is over. */
  end(run: number): void {
    if (this.out.size > 0) this.heard.set(run, this.top)
  }
  has(run: number): boolean {
    return this.heard.has(run)
  }
  /** The request numbered `seq` is answered (after its answer was judged): ends no request still out was sent before go. */
  settle(seq: number): void {
    this.out.delete(seq)
    let low = Infinity
    for (const q of this.out) low = Math.min(low, q)
    for (const [run, at] of this.heard) if (at < low) this.heard.delete(run)
  }
  /** How many ends are kept (the bound's witness). */
  get size(): number {
    return this.heard.size
  }
}
