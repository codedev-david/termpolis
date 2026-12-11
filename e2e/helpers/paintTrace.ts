// When a key's echo is on the screen (OF-41): the frame that shows it, from a Chromium trace. The page times each key
// from its keydown to the frame where xterm drew its echo (the terminal's onRender, inside that frame's
// requestAnimationFrame) and names that span in the trace (keyMeasure), so the browser puts both ends on the trace's
// clock; no number of the page's is put on the trace's clock. The compositor reports every frame it made
// (PipelineReporter, with its stages: the main thread's commit, the pending tree's activation once its raster is done,
// the frame's submission and its presentation). A key is painted when the first frame submitted after the drawn frame's
// commit has activated is presented: a raster that holds the activation holds the key's paint. Tried on made-up traces
// in tests/scripts/paintTrace.test.ts.
import type { TraceEvent } from './dragTrace'

/** What the painted time needs traced: the page's measures and the compositor's frame reports, nothing else. */
export const PAINT_TRACE = ['blink.user_timing', 'disabled-by-default-devtools.timeline.frame']

/** The name of key `i`'s span, keydown to the frame its echo was drawn in, under the run's own marker. */
export const keyMeasure = (marker: string, i: number): string => `${marker}:key:${i}`

/** A frame the compositor reported: its state, its begin and end (the presentation, for one presented) and its stages. */
export type Frame = { lth: number; state: string; b: number; e: number; stages: Map<string, { b: number; e: number }> }

const PRESENTED = new Set(['STATE_PRESENTED_ALL', 'STATE_PRESENTED_PARTIAL'])
const idOf = (e: TraceEvent): string => e.id2?.local ?? e.id2?.global ?? e.id ?? ''
type Reported = TraceEvent & { args?: { frame_reporter?: { state?: string; layer_tree_host_id?: number } } }

/** The frames process `pid` reported: each PipelineReporter's begin paired with its end (the same id, the first end at
 *  or after it), and each stage of that id inside them put in the one it lies in. */
export function framesOf(events: TraceEvent[], pid: number): Frame[] {
  const mine = events.filter((e) => e.pid === pid && e.cat.includes('devtools.timeline.frame') && (e.ph === 'b' || e.ph === 'e'))
  const byId = new Map<string, Reported[]>()
  for (const e of mine) {
    const k = idOf(e)
    const list = byId.get(k) ?? []
    list.push(e)
    byId.set(k, list)
  }
  const frames: Frame[] = []
  for (const list of byId.values()) {
    const ends = list.filter((e) => e.name === 'PipelineReporter' && e.ph === 'e').sort((p, q) => p.ts - q.ts)
    const taken = new Set<TraceEvent>()
    const own: Frame[] = []
    for (const b of list.filter((e) => e.name === 'PipelineReporter' && e.ph === 'b').sort((p, q) => p.ts - q.ts)) {
      const e = ends.find((x) => !taken.has(x) && x.ts >= b.ts)
      if (!e) continue
      taken.add(e)
      const r = b.args?.frame_reporter
      own.push({ lth: r?.layer_tree_host_id ?? -1, state: r?.state ?? '', b: b.ts, e: e.ts, stages: new Map() })
    }
    // A stage's begin lies in [b, e) of its frame, its end in (b, e]: frames of one id never overlap, but one may begin
    // where the one before it ended.
    const open = new Map<string, number>()
    for (const s of list.filter((x) => x.name !== 'PipelineReporter').sort((p, q) => p.ts - q.ts || (p.ph === 'e' ? -1 : 1))) {
      const f = own.find((x) => (s.ph === 'b' ? s.ts >= x.b && s.ts < x.e : s.ts > x.b && s.ts <= x.e)) ?? own.find((x) => s.ts >= x.b && s.ts <= x.e)
      if (!f) continue
      const k = `${f.b}|${s.name}`
      if (s.ph === 'b') open.set(k, s.ts)
      else if (open.has(k) && !f.stages.has(s.name)) f.stages.set(s.name, { b: open.get(k) as number, e: s.ts })
    }
    frames.push(...own)
  }
  return frames.sort((p, q) => p.b - q.b)
}

/** When a frame drawn at `drawn` (trace clock) leaves the renderer and when it is on the screen, on one layer tree's
 *  frames: the first commit at or after it is the drawn frame's; once that commit has activated (its raster done), the
 *  first frame submitted after it carries it: `submitted` when its submission ends, `presented` when the display shows
 *  it. Undefined when the trace holds no such commit, activation or presented frame. */
function paintedOn(frames: Frame[], drawn: number): { submitted: number; presented: number } | undefined {
  let commit: Frame | undefined
  for (const f of frames) {
    const c = f.stages.get('Commit')
    if (c && c.b >= drawn && (!commit || c.b < (commit.stages.get('Commit') as { b: number }).b)) commit = f
  }
  const activated = commit && (commit.stages.get('Activation') ?? commit.stages.get('EndCommitToActivation'))?.e
  if (activated === undefined) return undefined
  let shown: { submitted: number; presented: number } | undefined
  for (const f of frames) {
    const submit = f.stages.get('EndActivateToSubmitCompositorFrame')
    if (PRESENTED.has(f.state) && submit && submit.b >= activated && (!shown || submit.e < shown.submitted)) shown = { submitted: submit.e, presented: f.e }
  }
  return shown
}

/** Per key, from its keydown (ms): `drawn`, the frame its echo was drawn in, as the page named it; `submitted`, that
 *  frame leaving the renderer for the display (after any raster it waited on); `painted`, the display presenting it.
 *  Null when the trace does not show it. The page's process is the one that holds the measures. Of the layer trees
 *  that process reported, the latest counts: never one too early. */
export type Painted = { painted: Array<number | null>; submitted: Array<number | null>; drawn: Array<number | null>; frames: number; pid: number | null; named: number }
export function paintedKeys(events: TraceEvent[], marker: string, keys: number): Painted {
  const spans: Array<{ pid: number; b: number; e: number } | null> = []
  for (let i = 0; i < keys; i++) {
    const name = keyMeasure(marker, i)
    const xs = events.filter((e) => e.name === name && e.cat.includes('blink.user_timing'))
    if (xs.length === 1 && xs[0].ph === 'X' && typeof xs[0].dur === 'number') { spans.push({ pid: xs[0].pid, b: xs[0].ts, e: xs[0].ts + xs[0].dur }); continue }
    const b = xs.find((e) => e.ph === 'b')
    const e = b && xs.find((x) => x.ph === 'e' && x.pid === b.pid && idOf(x) === idOf(b) && x.ts >= b.ts)
    spans.push(b && e && xs.length === 2 ? { pid: b.pid, b: b.ts, e: e.ts } : null)
  }
  const pid = spans.find((s) => s)?.pid ?? null
  const frames = pid === null ? [] : framesOf(events, pid)
  const trees = [...new Set(frames.map((f) => f.lth))].map((lth) => frames.filter((f) => f.lth === lth))
  const ms = (us: number): number => Math.round(us / 100) / 10
  const shown = spans.map((s) => {
    if (!s || s.pid !== pid) return null
    const on = trees.map((t) => paintedOn(t, s.e)).filter((t): t is { submitted: number; presented: number } => t !== undefined)
    return on.length ? { submitted: ms(Math.max(...on.map((t) => t.submitted)) - s.b), painted: ms(Math.max(...on.map((t) => t.presented)) - s.b) } : null
  })
  return {
    painted: shown.map((x) => x?.painted ?? null), submitted: shown.map((x) => x?.submitted ?? null),
    drawn: spans.map((s) => (s && s.pid === pid ? ms(s.e - s.b) : null)), frames: frames.length, pid, named: spans.filter((s) => s).length,
  }
}
