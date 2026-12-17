// @vitest-environment node
// The hand recognizer (src/renderer/src/lib/hand/recognizer.ts) driven by synthetic landmark streams: 25 scenarios
// (12 that must fire, 13 near misses that must do nothing), ported from the Lumopolis gesture spike. No camera.
import { describe, expect, it } from 'vitest'
import { createRecognizer, DEFAULTS, OneEuro, type Frame, type GestureEvent, type RecognizerOptions } from '../../../src/renderer/src/lib/hand/recognizer'
import { pose as P, rng, sequence, type HandParams, type Seg } from '../../helpers/synthHands'

type Ev = GestureEvent & { t: number }
type Any = Record<string, any>

const ACTION = new Set(['rotate', 'pan', 'zoom', 'select', 'explode', 'implode'])

function runFrames(frames: Frame[], opts?: RecognizerOptions, exploded = false): { events: Ev[]; rec: ReturnType<typeof createRecognizer> } {
  const rec = createRecognizer(opts)
  if (exploded) rec.setExploded(true)
  const events: Ev[] = []
  for (const f of frames) for (const e of rec.update(f).events) events.push({ t: f.t, ...e })
  return { events, rec }
}
const of = (ev: Ev[], type: string, pred?: (e: Any) => boolean): Any[] => ev.filter((e) => e.type === type && (!pred || pred(e as Any))) as Any[]
const sum = (ev: Any[], k: string): number => ev.reduce((s, e) => s + (e[k] || 0), 0)
const prod = (ev: Any[]): number => ev.reduce((s, e) => s * e.factor, 1)
const actions = (ev: Ev[]): Ev[] => ev.filter((e) => ACTION.has(e.type))
const first = (ev: Ev[], type: string, after = 0): number | null => { const e = ev.find((x) => x.type === type && x.t >= after); return e ? e.t : null }

interface V { seed: number; noise: number; size: number; roll: number; x: number; y: number }
const H = (v: V, name: string, extra?: HandParams): HandParams => ({ cx: v.x, cy: v.y, size: v.size, roll: v.roll, ...P(name), ...extra })
const base: V = { seed: 1, noise: 0.003, size: 0.16, roll: 0.12, x: 0.45, y: 0.48 }

interface Scenario { name: string; kind: 'fire' | 'quiet'; exploded?: boolean; noiseMul?: number; opts?: RecognizerOptions; tracks: (v: V) => Seg[][]; check: (ev: Ev[]) => boolean }

const SCENARIOS: Scenario[] = [
  // ---------------- gestures that must fire ----------------
  { name: 'rotate right (open palm moves right)', kind: 'fire', tracks: (v) => [[
      { dur: 450, a: H(v, 'open') },
      { dur: 600, a: H(v, 'open'), b: H(v, 'open', { cx: v.x + 0.25 }) },
      { dur: 200, a: H(v, 'open', { cx: v.x + 0.25 }) }]],
    check: (ev) => { const r = of(ev, 'rotate'); return sum(r, 'dx') > 0.15 && Math.abs(sum(r, 'dy')) < 0.05 && actions(ev).every((e) => e.type === 'rotate') } },
  { name: 'rotate up (open palm moves up)', kind: 'fire', tracks: (v) => [[
      { dur: 450, a: H(v, 'open') },
      { dur: 600, a: H(v, 'open'), b: H(v, 'open', { cy: v.y - 0.2 }) },
      { dur: 200, a: H(v, 'open', { cy: v.y - 0.2 }) }]],
    check: (ev) => { const r = of(ev, 'rotate'); return sum(r, 'dy') < -0.12 && Math.abs(sum(r, 'dx')) < 0.05 && actions(ev).every((e) => e.type === 'rotate') } },
  { name: 'pan (pinch and drag)', kind: 'fire', tracks: (v) => [[
      { dur: 400, a: H(v, 'pinch') },
      { dur: 500, a: H(v, 'pinch') },
      { dur: 600, a: H(v, 'pinch'), b: H(v, 'pinch', { cx: v.x - 0.2, cy: v.y + 0.08 }) },
      { dur: 200, a: H(v, 'pinch', { cx: v.x - 0.2, cy: v.y + 0.08 }) }]],
    check: (ev) => { const p = of(ev, 'pan'); return sum(p, 'dx') < -0.13 && sum(p, 'dy') > 0.04 && !of(ev, 'zoom').length && !of(ev, 'select').length } },
  { name: 'select by pinch-tap while pointing', kind: 'fire', tracks: (v) => [[
      { dur: 300, a: H(v, 'point', { gap: 1.0 }) },
      { dur: 400, a: H(v, 'point', { gap: 1.0 }), b: H(v, 'point', { gap: 1.0, cx: v.x + 0.1, cy: v.y - 0.05 }) },
      { dur: 150, a: H(v, 'point', { gap: 1.0, cx: v.x + 0.1, cy: v.y - 0.05 }) },
      { dur: 90, a: H(v, 'point', { gap: 1.0, cx: v.x + 0.1, cy: v.y - 0.05 }), b: H(v, 'pinch', { gap: 0.08, cx: v.x + 0.1, cy: v.y - 0.05 }), ease: 'linear' },
      { dur: 150, a: H(v, 'pinch', { gap: 0.08, cx: v.x + 0.1, cy: v.y - 0.05 }) },
      { dur: 90, a: H(v, 'pinch', { gap: 0.08, cx: v.x + 0.1, cy: v.y - 0.05 }), b: H(v, 'point', { gap: 1.0, cx: v.x + 0.1, cy: v.y - 0.05 }), ease: 'linear' },
      { dur: 250, a: H(v, 'point', { gap: 1.0, cx: v.x + 0.1, cy: v.y - 0.05 }) }]],
    check: (ev) => { const s = of(ev, 'select'); return s.length === 1 && s[0].via === 'pinch' && !of(ev, 'pan').length } },
  { name: 'select by dwell (point and hold)', kind: 'fire', tracks: (v) => [[
      { dur: 300, a: H(v, 'point') },
      { dur: 400, a: H(v, 'point'), b: H(v, 'point', { cx: v.x - 0.12 }) },
      { dur: 1000, a: H(v, 'point', { cx: v.x - 0.12 }) }]],
    check: (ev) => { const s = of(ev, 'select'); return s.length === 1 && s[0].via === 'dwell' } },
  { name: 'zoom in, two hands pinch and pull apart', kind: 'fire', tracks: (v) => [
      [{ dur: 450, a: H(v, 'pinch', { cx: 0.4 }) }, { dur: 600, a: H(v, 'pinch', { cx: 0.4 }), b: H(v, 'pinch', { cx: 0.25 }) }, { dur: 200, a: H(v, 'pinch', { cx: 0.25 }) }],
      [{ dur: 450, a: H(v, 'pinch', { cx: 0.62, roll: -v.roll }) }, { dur: 600, a: H(v, 'pinch', { cx: 0.62, roll: -v.roll }), b: H(v, 'pinch', { cx: 0.77, roll: -v.roll }) }, { dur: 200, a: H(v, 'pinch', { cx: 0.77, roll: -v.roll }) }]],
    check: (ev) => { const z = of(ev, 'zoom', (e) => e.source === 'twoHand'); return prod(z) > 1.4 && !of(ev, 'explode').length && !of(ev, 'select').length && !of(ev, 'zoom', (e) => e.source === 'depth').length } },
  { name: 'zoom out, two hands pinch and push together', kind: 'fire', tracks: (v) => [
      [{ dur: 450, a: H(v, 'pinch', { cx: 0.25 }) }, { dur: 600, a: H(v, 'pinch', { cx: 0.25 }), b: H(v, 'pinch', { cx: 0.38 }) }, { dur: 200, a: H(v, 'pinch', { cx: 0.38 }) }],
      [{ dur: 450, a: H(v, 'pinch', { cx: 0.77, roll: -v.roll }) }, { dur: 600, a: H(v, 'pinch', { cx: 0.77, roll: -v.roll }), b: H(v, 'pinch', { cx: 0.62, roll: -v.roll }) }, { dur: 200, a: H(v, 'pinch', { cx: 0.62, roll: -v.roll }) }]],
    check: (ev) => { const z = of(ev, 'zoom'); return z.length > 0 && prod(z) < 0.75 && !of(ev, 'implode').length } },
  { name: 'zoom in, one hand pinch pulled toward camera (depth, only when switched on)', kind: 'fire', opts: { depthZoom: true }, tracks: (v) => [[
      { dur: 450, a: H(v, 'pinch', { size: v.size * 0.85 }) },
      { dur: 600, a: H(v, 'pinch', { size: v.size * 0.85 }), b: H(v, 'pinch', { size: v.size * 1.25 }) },
      { dur: 200, a: H(v, 'pinch', { size: v.size * 1.25 }) }]],
    check: (ev) => { const z = of(ev, 'zoom', (e) => e.source === 'depth'); return prod(z) > 1.2 && !of(ev, 'pan').length } },
  { name: 'explode, both open palms spread apart', kind: 'fire', tracks: (v) => [
      [{ dur: 450, a: H(v, 'open', { cx: 0.42 }) }, { dur: 450, a: H(v, 'open', { cx: 0.42 }), b: H(v, 'open', { cx: 0.24 }) }, { dur: 300, a: H(v, 'open', { cx: 0.24 }) }],
      [{ dur: 450, a: H(v, 'open', { cx: 0.6, roll: -v.roll }) }, { dur: 450, a: H(v, 'open', { cx: 0.6, roll: -v.roll }), b: H(v, 'open', { cx: 0.78, roll: -v.roll }) }, { dur: 300, a: H(v, 'open', { cx: 0.78, roll: -v.roll }) }]],
    check: (ev) => of(ev, 'explode').length === 1 && !of(ev, 'implode').length && !of(ev, 'rotate').length },
  { name: 'implode, both open palms come together', kind: 'fire', exploded: true, tracks: (v) => [
      [{ dur: 450, a: H(v, 'open', { cx: 0.24 }) }, { dur: 450, a: H(v, 'open', { cx: 0.24 }), b: H(v, 'open', { cx: 0.4 }) }, { dur: 300, a: H(v, 'open', { cx: 0.4 }) }],
      [{ dur: 450, a: H(v, 'open', { cx: 0.78, roll: -v.roll }) }, { dur: 450, a: H(v, 'open', { cx: 0.78, roll: -v.roll }), b: H(v, 'open', { cx: 0.62, roll: -v.roll }) }, { dur: 300, a: H(v, 'open', { cx: 0.62, roll: -v.roll }) }]],
    check: (ev) => of(ev, 'implode').length === 1 && !of(ev, 'explode').length },
  { name: 'pause: a fist mid-rotation stops everything', kind: 'fire', tracks: (v) => [[
      { dur: 450, a: H(v, 'open') },
      { dur: 400, a: H(v, 'open'), b: H(v, 'open', { cx: v.x + 0.15 }) },
      { dur: 120, a: H(v, 'open', { cx: v.x + 0.15 }), b: H(v, 'fist', { cx: v.x + 0.15 }), ease: 'linear' },
      { dur: 500, a: H(v, 'fist', { cx: v.x + 0.15 }), b: H(v, 'fist', { cx: v.x + 0.3 }) }]],
    check: (ev) => { const tp = first(ev, 'pause'); return tp !== null && !actions(ev).some((e) => e.t >= tp) && of(ev, 'rotate').length > 0 } },
  { name: 'release: the hand leaves view mid-rotation', kind: 'fire', tracks: (v) => [[
      { dur: 450, a: H(v, 'open') },
      { dur: 400, a: H(v, 'open'), b: H(v, 'open', { cx: v.x + 0.15 }) },
      { dur: 400, a: null }]],
    check: (ev) => { const tr = first(ev, 'release'); return tr !== null && tr <= 851 + 34 && !actions(ev).some((e) => e.t >= tr) } },

  // ---------------- near misses that must do nothing ----------------
  { name: 'open hand sweeps past the camera (0.5 s)', kind: 'quiet', tracks: (v) => [[
      { dur: 500, a: H(v, 'open', { cx: -0.05 }), b: H(v, 'open', { cx: 1.05 }), ease: 'linear' }]],
    check: (ev) => !actions(ev).length && !of(ev, 'engage').length },
  { name: 'open hand drifts past slowly (1.2 s, waving)', kind: 'quiet', tracks: (v) => [[
      { dur: 1200, a: H(v, 'open', { cx: 0.05, cy: v.y + 0.05 }), b: H(v, 'open', { cx: 0.95, cy: v.y - 0.05 }), ease: 'linear' }]],
    check: (ev) => !actions(ev).length },
  { name: 'open palm held still with tremor (3 s)', kind: 'quiet', noiseMul: 2, tracks: (v) => [[{ dur: 3000, a: H(v, 'open') }]],
    check: (ev) => !actions(ev).length },
  { name: 'relaxed half-curled hand wanders', kind: 'quiet', tracks: (v) => [[
      { dur: 1500, a: H(v, 'relaxed'), b: H(v, 'relaxed', { cx: v.x + 0.2, cy: v.y + 0.1 }) }]],
    check: (ev) => !actions(ev).length && !of(ev, 'pause').length },
  { name: 'near pinch (gap 0.40 palm) dragged', kind: 'quiet', tracks: (v) => [[
      { dur: 500, a: H(v, 'pinch', { gap: 0.4 }) },
      { dur: 700, a: H(v, 'pinch', { gap: 0.4 }), b: H(v, 'pinch', { gap: 0.4, cx: v.x + 0.2 }) }]],
    check: (ev) => !of(ev, 'pan').length && !of(ev, 'select').length && !of(ev, 'zoom').length },
  { name: 'pinch flutter at the threshold (no repeat taps)', kind: 'quiet', tracks: (v) => {
      const segs: Seg[] = [{ dur: 300, a: H(v, 'point', { gap: 1.0 }) }, { dur: 100, a: H(v, 'point', { gap: 1.0 }), b: H(v, 'pinch', { gap: 0.31 }) }]
      for (let i = 0; i < 8; i++) segs.push({ dur: 125, a: H(v, 'pinch', { gap: i % 2 ? 0.24 : 0.38 }), b: H(v, 'pinch', { gap: i % 2 ? 0.38 : 0.24 }) })
      return [segs] },
    check: (ev) => of(ev, 'select').length === 0 && !of(ev, 'pan').length },
  { name: 'pointing while sweeping slowly (no dwell)', kind: 'quiet', tracks: (v) => [[
      { dur: 300, a: H(v, 'point', { cx: 0.3 }) },
      { dur: 3000, a: H(v, 'point', { cx: 0.3 }), b: H(v, 'point', { cx: 0.6 }), ease: 'linear' }]],
    check: (ev) => !of(ev, 'select').length },
  { name: 'two open palms raised and held apart', kind: 'quiet', tracks: (v) => [
      [{ dur: 2500, a: H(v, 'open', { cx: 0.22 }) }], [{ dur: 2500, a: H(v, 'open', { cx: 0.78, roll: -v.roll }) }]],
    check: (ev) => !actions(ev).length },
  { name: 'two open palms drift apart slowly (4 s)', kind: 'quiet', tracks: (v) => [
      [{ dur: 4000, a: H(v, 'open', { cx: 0.4 }), b: H(v, 'open', { cx: 0.25 }), ease: 'linear' }],
      [{ dur: 4000, a: H(v, 'open', { cx: 0.6, roll: -v.roll }), b: H(v, 'open', { cx: 0.75, roll: -v.roll }), ease: 'linear' }]],
    check: (ev) => !of(ev, 'explode').length && !of(ev, 'rotate').length },
  { name: 'pinch-drag with hand size wobble (pan, not depth zoom)', kind: 'quiet', opts: { depthZoom: true }, tracks: (v) => [[
      { dur: 450, a: H(v, 'pinch') },
      { dur: 300, a: H(v, 'pinch'), b: H(v, 'pinch', { cx: v.x + 0.07, size: v.size * 1.05, pitch: 0.15 }) },
      { dur: 300, a: H(v, 'pinch', { cx: v.x + 0.07, size: v.size * 1.05, pitch: 0.15 }), b: H(v, 'pinch', { cx: v.x + 0.14, size: v.size * 0.95, pitch: -0.1 }) },
      { dur: 300, a: H(v, 'pinch', { cx: v.x + 0.14, size: v.size * 0.95, pitch: -0.1 }), b: H(v, 'pinch', { cx: v.x + 0.2, size: v.size }) }]],
    check: (ev) => !of(ev, 'zoom').length && of(ev, 'pan').length > 0 },
  { name: 'pinch-drag slowly with size wobble (pan, not depth zoom)', kind: 'quiet', opts: { depthZoom: true }, tracks: (v) => [[
      { dur: 450, a: H(v, 'pinch') },
      { dur: 900, a: H(v, 'pinch'), b: H(v, 'pinch', { cx: v.x + 0.06, size: v.size * 1.18, pitch: 0.25 }) },
      { dur: 600, a: H(v, 'pinch', { cx: v.x + 0.06, size: v.size * 1.18, pitch: 0.25 }) }]],
    check: (ev) => !of(ev, 'zoom').length },
  { name: 'one-frame fist glitch during rotation', kind: 'quiet', tracks: (v) => [[
      { dur: 450, a: H(v, 'open') },
      { dur: 300, a: H(v, 'open'), b: H(v, 'open', { cx: v.x + 0.1 }) },
      { dur: 34, a: H(v, 'fist', { cx: v.x + 0.1 }) },
      { dur: 300, a: H(v, 'open', { cx: v.x + 0.1 }), b: H(v, 'open', { cx: v.x + 0.2 }) }]],
    check: (ev) => !of(ev, 'pause').length },
  { name: 'tiny hand in the background gesturing', kind: 'quiet', tracks: (v) => [[
      { dur: 400, a: H(v, 'open', { size: 0.04 }) },
      { dur: 600, a: H(v, 'open', { size: 0.04 }), b: H(v, 'open', { size: 0.04, cx: v.x + 0.2 }) },
      { dur: 800, a: H(v, 'point', { size: 0.04, cx: v.x + 0.2 }) }]],
    check: (ev) => !actions(ev).length },
]

describe('hand recognizer: synthetic scenarios (seed 1, landmark noise 0.003 frame heights, 30 fps)', () => {
  it('has 12 gestures that fire and 13 near misses that stay quiet', () => {
    expect(SCENARIOS.filter((s) => s.kind === 'fire')).toHaveLength(12)
    expect(SCENARIOS.filter((s) => s.kind === 'quiet')).toHaveLength(13)
  })
  for (const sc of SCENARIOS) {
    it(`${sc.kind === 'fire' ? 'fires' : 'stays quiet'}: ${sc.name}`, () => {
      const frames = sequence({ fps: 30, noise: base.noise * (sc.noiseMul || 1), seed: base.seed, tracks: sc.tracks(base) })
      const { events } = runFrames(frames, sc.opts, !!sc.exploded)
      expect(sc.check(events), JSON.stringify(events.filter((e) => !['rotate', 'pan', 'zoom'].includes(e.type)).map((e) => `${Math.round(e.t)}:${e.type}`))).toBe(true)
    })
  }
})

describe('hand recognizer: robustness over 6 random hands (size, roll, position) per noise level', () => {
  const variation = (seed: number, noise: number): V => {
    const R = rng(seed * 7919 + 13)
    return { seed, noise, size: 0.13 + R.u() * 0.06, roll: (R.u() - 0.5) * 0.5, x: 0.4 + R.u() * 0.15, y: 0.42 + R.u() * 0.12 }
  }
  // The spike's sweep shows these are not 100% at the highest noise on every seed; the bars here are the measured floor.
  for (const sc of SCENARIOS) {
    it(`${sc.name}`, () => {
      let ok = 0
      const N = 6
      for (let s = 1; s <= N; s++) {
        const v = variation(s, 0.002)
        const frames = sequence({ fps: 30, noise: v.noise * (sc.noiseMul || 1), seed: v.seed, tracks: sc.tracks(v) })
        if (sc.check(runFrames(frames, sc.opts, !!sc.exploded).events)) ok++
      }
      expect(ok).toBeGreaterThanOrEqual(sc.kind === 'quiet' ? N - 1 : N - 2)
    })
  }
})

describe('hand recognizer: configuration and state', () => {
  const rotateFrames = (v: V = base): Frame[] => sequence({ fps: 30, noise: 0, tracks: [[
    { dur: 450, a: H(v, 'open') },
    { dur: 600, a: H(v, 'open'), b: H(v, 'open', { cx: v.x + 0.25 }) },
    { dur: 200, a: H(v, 'open', { cx: v.x + 0.25 }) }]] })

  it('depth zoom is off by default and two-hand zoom is the default zoom', () => {
    expect(DEFAULTS.depthZoom).toBe(false)
    expect(createRecognizer().config.depthZoom).toBe(false)
    const frames = sequence({ fps: 30, tracks: [[
      { dur: 450, a: H(base, 'pinch', { size: base.size * 0.85 }) },
      { dur: 600, a: H(base, 'pinch', { size: base.size * 0.85 }), b: H(base, 'pinch', { size: base.size * 1.25 }) },
      { dur: 200, a: H(base, 'pinch', { size: base.size * 1.25 }) }]] })
    expect(of(runFrames(frames).events, 'zoom')).toHaveLength(0)
    expect(of(runFrames(frames, { depthZoom: true }).events, 'zoom', (e) => e.source === 'depth').length).toBeGreaterThan(0)
  })

  it('merges options over the defaults without changing the defaults, including nested objects', () => {
    const rec = createRecognizer({ engageMs: 400, cursorBox: { x0: 0.1 }, filter: { beta: 2 }, dwellMs: undefined })
    expect(rec.config.engageMs).toBe(400)
    expect(rec.config.cursorBox).toEqual({ ...DEFAULTS.cursorBox, x0: 0.1 })
    expect(rec.config.filter).toEqual({ ...DEFAULTS.filter, beta: 2 })
    expect(rec.config.dwellMs).toBe(DEFAULTS.dwellMs)
    expect(DEFAULTS.engageMs).toBe(250)
    expect(DEFAULTS.cursorBox.x0).toBe(0.18)
  })

  it('a longer engage time delays the first rotation', () => {
    const quick = first(runFrames(rotateFrames()).events, 'rotate') as number
    const slow = first(runFrames(rotateFrames(), { engageMs: 700 }).events, 'rotate')
    expect(quick).not.toBeNull()
    expect(slow === null || slow > quick).toBe(true)
  })

  it('reports engage, the operation, the hands and the pointing cursor in its state', () => {
    const rec = createRecognizer()
    let last = rec.update({ t: 0, hands: [] })
    expect(last.state).toMatchObject({ paused: false, exploded: false, op: null, cursor: null, dwell: 0, hands: [] })
    const frames = sequence({ fps: 30, tracks: [[{ dur: 300, a: H(base, 'point') }, { dur: 300, a: H(base, 'point') }]] })
    const seen: string[] = []
    for (const f of frames) {
      const r = rec.update(f)
      if (r.state.hands.length) last = r // the last frame of the sequence has no hand in it
      for (const e of r.events) seen.push(e.type)
    }
    expect(seen).toContain('engage')
    expect(last.state.op).toBe('point')
    expect(last.state.cursor).not.toBeNull()
    expect(last.state.cursor!.x).toBeGreaterThanOrEqual(0)
    expect(last.state.cursor!.y).toBeLessThanOrEqual(1)
    expect(last.state.dwell).toBeGreaterThan(0)
    expect(last.state.hands).toHaveLength(1)
    expect(last.state.hands[0]).toMatchObject({ pose: 'point', engaged: true })
    expect(last.state.hands[0].landmarks).toHaveLength(21)
  })

  it('shows the pinch, pan and fist states, and resume after a fist', () => {
    const rec = createRecognizer()
    const ops = new Set<string | null>()
    const types: string[] = []
    const frames = sequence({ fps: 30, tracks: [[
      { dur: 700, a: H(base, 'pinch') },
      { dur: 500, a: H(base, 'pinch'), b: H(base, 'pinch', { cx: base.x - 0.2 }) },
      { dur: 300, a: H(base, 'fist', { cx: base.x - 0.2 }) },
      { dur: 700, a: H(base, 'open', { cx: base.x - 0.2 }) }]] })
    let state = rec.update({ t: -1, hands: [] }).state
    for (const f of frames) { const r = rec.update(f); state = r.state; ops.add(r.state.op); for (const e of r.events) types.push(e.type) }
    expect(ops.has('pinch') || ops.has('pan')).toBe(true)
    expect(ops.has('pan')).toBe(true)
    expect(types).toContain('pause')
    expect(types).toContain('resume')
    expect(state.paused).toBe(false)
  })

  it('reset forgets hands, the operation and a pause, but not the exploded flag set by the caller', () => {
    const rec = createRecognizer()
    for (const f of rotateFrames()) rec.update(f)
    rec.setExploded(true)
    rec.reset()
    const r = rec.update({ t: 99999, hands: [] })
    expect(r.state.hands).toEqual([])
    expect(r.state.op).toBeNull()
    expect(r.state.exploded).toBe(true)
    rec.setExploded(false)
    expect(rec.update({ t: 100000, hands: [] }).state.exploded).toBe(false)
  })

  it('accepts a hand given as a bare landmark array, a missing aspect and a missing hands list', () => {
    const rec = createRecognizer()
    const lm = H(base, 'open')
    const marks = sequence({ fps: 30, tracks: [[{ dur: 100, a: lm }]] })[0].hands[0].landmarks
    const r = rec.update({ t: 0, hands: [marks] })
    expect(r.state.hands).toHaveLength(1)
    expect(rec.update({ t: 33 } as Frame).state.hands).toHaveLength(0)
  })

  it('a frame the tracker misses releases the hand, and it must hold still to engage again', () => {
    const frames = sequence({ fps: 30, tracks: [[
      { dur: 450, a: H(base, 'open') },
      { dur: 600, a: H(base, 'open'), b: H(base, 'open', { cx: base.x + 0.25 }) },
      { dur: 200, a: H(base, 'open', { cx: base.x + 0.25 }) }]] })
    const cut = frames.map((f, i) => (i === 20 ? { ...f, hands: [] } : f))
    const { events } = runFrames(cut)
    expect(of(events, 'release', (e) => e.reason === 'lost')).toHaveLength(1)
    expect(of(events, 'engage').length).toBeGreaterThanOrEqual(1)
  })

  it('an engaged hand that holds no recognised pose lets go after the idle time', () => {
    const frames = sequence({ fps: 30, tracks: [[
      { dur: 500, a: H(base, 'open') },
      { dur: 2000, a: H(base, 'relaxed') }]] })
    const { events } = runFrames(frames)
    expect(of(events, 'release', (e) => e.reason === 'idle')).toHaveLength(1)
  })

  it('a second hand that appears while one rotates starts no zoom or explode', () => {
    const frames = sequence({ fps: 30, tracks: [
      [{ dur: 1500, a: H(base, 'open', { cx: 0.3 }) }],
      [{ dur: 500, a: null }, { dur: 1000, a: H(base, 'pinch', { cx: 0.7 }) }]] })
    const { events } = runFrames(frames)
    expect(of(events, 'zoom')).toHaveLength(0)
    expect(of(events, 'explode')).toHaveLength(0)
    expect(of(events, 'select')).toHaveLength(0)
  })

  it('a hand that vanishes mid-pinch releases and starts nothing', () => {
    const frames = sequence({ fps: 30, tracks: [[{ dur: 700, a: H(base, 'pinch') }, { dur: 300, a: null }]] })
    const { events } = runFrames(frames)
    expect(of(events, 'release', (e) => e.reason === 'lost')).toHaveLength(1)
    expect(actions(events)).toHaveLength(0)
  })

  it('a long pinch with no move becomes a grab and a later drag still pans', () => {
    const frames = sequence({ fps: 30, tracks: [[
      { dur: 1200, a: H(base, 'pinch') },
      { dur: 500, a: H(base, 'pinch'), b: H(base, 'pinch', { cx: base.x + 0.2 }) }]] })
    const { events } = runFrames(frames)
    expect(of(events, 'pan').length).toBeGreaterThan(0)
    expect(of(events, 'select')).toHaveLength(0)
  })
})

describe('OneEuro filter', () => {
  it('passes the first sample through and follows a steady signal', () => {
    const f = new OneEuro(1.4, 6, 1)
    expect(f.filter(5, 0)).toBe(5)
    let v = 0
    for (let t = 33; t < 2000; t += 33) v = f.filter(5, t)
    expect(v).toBeCloseTo(5, 5)
  })
  it('smooths jitter more than it smooths a fast move', () => {
    const jitter = new OneEuro(1.4, 6, 1)
    jitter.filter(0, 0)
    const j = jitter.filter(0.02, 33)
    expect(Math.abs(j)).toBeLessThan(0.02)
    const fast = new OneEuro(1.4, 6, 1)
    fast.filter(0, 0)
    const f = fast.filter(1, 33)
    expect(f).toBeGreaterThan(0.3)
  })
  it('does not divide by zero on two samples at the same time', () => {
    const f = new OneEuro(1.4, 6, 1)
    f.filter(1, 10)
    expect(Number.isFinite(f.filter(2, 10))).toBe(true)
  })
})
