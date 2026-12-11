import { describe, expect, it } from 'vitest'
import { PAINT_TRACE, framesOf, keyMeasure, paintedKeys } from '../../e2e/helpers/paintTrace'
import type { TraceEvent } from '../../e2e/helpers/dragTrace'

// When a key's echo is on the screen (e2e/helpers/paintTrace.ts) on made-up traces. Times are in ms on the trace's
// clock; the page is process 1.
const us = (ms: number): number => Math.round(ms * 1000)
const CAT = 'cc,benchmark,disabled-by-default-devtools.timeline.frame'
type Stage = [name: string, b: number, e: number]
/** A frame the compositor reported, as the trace holds it: its begin (with its state) and end, and its stages, all under one id. */
const frame = (id: string, state: string, b: number, e: number, stages: Stage[], pid = 1, lth = 1): TraceEvent[] => [
  { name: 'PipelineReporter', cat: CAT, ph: 'b', ts: us(b), pid, tid: 7, id2: { local: id }, args: { frame_reporter: { state, layer_tree_host_id: lth } } } as TraceEvent,
  ...stages.flatMap(([name, sb, se]): TraceEvent[] => [
    { name, cat: CAT, ph: 'b', ts: us(sb), pid, tid: 7, id2: { local: id } },
    { name, cat: CAT, ph: 'e', ts: us(se), pid, tid: 7, id2: { local: id } },
  ]),
  { name: 'PipelineReporter', cat: CAT, ph: 'e', ts: us(e), pid, tid: 7, id2: { local: id } },
]
/** A main frame: its commit at `c`, activated at `a`, submitted at `s`, presented at `p`. */
const mainFrame = (id: string, c: number, a: number, s: number, p: number, state = 'STATE_PRESENTED_ALL', pid = 1, lth = 1): TraceEvent[] =>
  frame(id, state, c - 2, p, [['SendBeginMainFrameToCommit', c - 2, c], ['Commit', c, c + 0.5], ['EndCommitToActivation', c + 0.5, a - 0.2], ['Activation', a - 0.2, a], ['EndActivateToSubmitCompositorFrame', s, s + 0.3], ['SwapEndToPresentationCompositorFrame', s + 0.3, p]], pid, lth)
/** A compositor-only frame: submitted at `s`, presented at `p`. */
const implFrame = (id: string, s: number, p: number, state = 'STATE_PRESENTED_ALL'): TraceEvent[] =>
  frame(id, state, s - 1, p, [['EndActivateToSubmitCompositorFrame', s, s + 0.3], ['SwapEndToPresentationCompositorFrame', s + 0.3, p]])
let ids = 0
/** Key `i`'s span as the page names it: keydown at `down`, its echo drawn at `drawn`. */
const key = (marker: string, i: number, down: number, drawn: number, pid = 1): TraceEvent[] => {
  const id = `0x${(++ids).toString(16)}`
  return [
    { name: keyMeasure(marker, i), cat: 'blink.user_timing', ph: 'b', ts: us(down), pid, tid: 1, id },
    { name: keyMeasure(marker, i), cat: 'blink.user_timing', ph: 'e', ts: us(drawn), pid, tid: 1, id },
  ]
}

describe('paintTrace', () => {
  it('traces only the page measures and the compositor frame reports', () => {
    expect(PAINT_TRACE).toEqual(['blink.user_timing', 'disabled-by-default-devtools.timeline.frame'])
    expect(keyMeasure('m', 3)).toBe('m:key:3')
  })

  it('pairs each frame report with its own stages, though ids are reused one after another', () => {
    const fs = framesOf([...mainFrame('0x1', 10, 12, 13, 20), ...mainFrame('0x1', 30, 40, 41, 50, 'STATE_DROPPED'), ...mainFrame('0x9', 10, 12, 13, 20, undefined, 2)], 1)
    expect(fs.map((f) => [f.b, f.e, f.state])).toEqual([[us(8), us(20), 'STATE_PRESENTED_ALL'], [us(28), us(50), 'STATE_DROPPED']])
    expect(fs[0].stages.get('Activation')).toEqual({ b: us(11.8), e: us(12) })
    expect(fs[1].stages.get('Commit')).toEqual({ b: us(30), e: us(30.5) })
  })

  it('paints a key with the first presented frame submitted after its drawn frame activated', () => {
    const ev = [...key('m', 0, 100, 104), ...mainFrame('0x1', 105, 108, 109, 118), ...implFrame('0x2', 112, 125)]
    expect(paintedKeys(ev, 'm', 1)).toEqual({ painted: [18], submitted: [9.3], drawn: [4], frames: 2, pid: 1, named: 1 })
  })

  it('waits out a raster that holds the activation, past frames presented before it', () => {
    // The commit lands at 105, its raster holds the activation until 300; compositor frames presented meanwhile do not show the key.
    const ev = [...key('m', 0, 100, 104), ...mainFrame('0x1', 105, 300, 302, 316), ...implFrame('0x2', 150, 160), ...implFrame('0x3', 200, 210)]
    expect(paintedKeys(ev, 'm', 1)).toMatchObject({ painted: [216], submitted: [202.3] })
  })

  it('skips a frame that was not presented, and a commit before the key was drawn', () => {
    const ev = [...key('m', 0, 100, 104), ...mainFrame('0x1', 102, 103, 103.5, 110), ...mainFrame('0x2', 106, 108, 109, 120, 'STATE_DROPPED'), ...implFrame('0x3', 125, 135)]
    expect(paintedKeys(ev, 'm', 1)).toMatchObject({ painted: [35], submitted: [25.3] })
  })

  it('leaves a key unpainted when the trace shows no commit, activation or presented frame after it', () => {
    const noCommit = [...key('m', 0, 100, 104), ...implFrame('0x2', 112, 125)]
    expect(paintedKeys(noCommit, 'm', 1)).toMatchObject({ painted: [null], submitted: [null], drawn: [4] })
    const noShow = [...key('m', 0, 100, 104), ...mainFrame('0x1', 105, 108, 109, 118, 'STATE_DROPPED')]
    expect(paintedKeys(noShow, 'm', 1)).toMatchObject({ painted: [null], submitted: [null] })
  })

  it('leaves a key unpainted that was never named, or named twice, and counts only the named', () => {
    const ev = [...key('m', 0, 100, 104), ...key('m', 2, 120, 121), ...key('m', 2, 130, 131), ...key('other', 1, 100, 104), ...mainFrame('0x1', 105, 108, 109, 118), ...mainFrame('0x1', 132, 134, 135, 140)]
    expect(paintedKeys(ev, 'm', 3)).toEqual({ painted: [18, null, null], submitted: [9.3, null, null], drawn: [4, null, null], frames: 2, pid: 1, named: 1 })
  })

  it('reads only the page process frames, and the latest of its layer trees', () => {
    const ev = [...key('m', 0, 100, 104), ...mainFrame('0x1', 105, 108, 109, 118), ...mainFrame('0x5', 105, 106, 107, 110, undefined, 2), ...mainFrame('0x7', 105, 120, 121, 140, undefined, 1, 2)]
    expect(paintedKeys(ev, 'm', 1)).toMatchObject({ painted: [40], submitted: [21.3] })
  })

  it('reads a key named as one complete span', () => {
    const x: TraceEvent = { name: keyMeasure('m', 0), cat: 'blink.user_timing', ph: 'X', ts: us(100), dur: us(4), pid: 1, tid: 1 }
    expect(paintedKeys([x, ...mainFrame('0x1', 105, 108, 109, 118)], 'm', 1)).toMatchObject({ painted: [18], drawn: [4], named: 1 })
  })

  it('takes the first frame submitted after the activation, not the first presented', () => {
    // Two frames submitted after the activation: the later-submitted one is presented first; the key rides the earlier.
    const ev = [...key('m', 0, 100, 104), ...mainFrame('0x1', 105, 108, 109, 130), ...implFrame('0x2', 112, 125)]
    expect(paintedKeys(ev, 'm', 1)).toMatchObject({ painted: [30], submitted: [9.3] })
  })

  it('paints nothing when no key was named', () => {
    expect(paintedKeys(mainFrame('0x1', 105, 108, 109, 118), 'm', 2)).toEqual({ painted: [null, null], submitted: [null, null], drawn: [null, null], frames: 0, pid: null, named: 0 })
  })
})
