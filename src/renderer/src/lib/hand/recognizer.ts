/*
 * Hand control: a PURE gesture recognizer (WP-GESTURE), ported from the Lumopolis gesture spike.
 *
 *   const rec = createRecognizer(options)
 *   const { events, state } = rec.update(frame)
 *
 * frame = { t: ms, aspect: width / height, hands: [{ landmarks: [{ x, y, z } x 21] }] }
 * Landmarks are MediaPipe-normalised image coordinates ALREADY MIRRORED to the person's view (x grows to their
 * right). No DOM, no clock, no randomness: the same frame stream always gives the same events, so it is driven by
 * synthetic landmark sequences in the tests and needs no camera.
 *
 * Units: positions are "frame heights" (x is multiplied by aspect), so one unit is the camera's frame height
 * whatever its shape. Hand-shape thresholds are ratios of the palm size.
 *
 * Design: a hand does nothing until it holds a valid pose, still, for engageMs (a hand sweeping past never
 * engages). Thresholds have hysteresis (extOn/extOff, pinchOn/pinchOff) and every pose change is debounced.
 * A fist anywhere pauses everything. One-Euro filtering smooths every landmark coordinate.
 * Depth zoom (one hand's size read as distance from the camera) is OFF by default: two-hand zoom is the default.
 */

export interface Landmark { x: number; y: number; z?: number }
export interface FrameHand { landmarks: ReadonlyArray<Landmark> }
export interface Frame { t: number; aspect?: number; hands: ReadonlyArray<FrameHand | ReadonlyArray<Landmark>> }

export type Pose = 'none' | 'open' | 'point' | 'pinch' | 'fist' | 'other'
export type OpName = 'rotate' | 'point' | 'pinch' | 'pan' | 'depthZoom' | 'zoom2' | 'spread'

export type GestureEvent =
  | { type: 'engage'; hand: number; pose: Pose }
  | { type: 'release'; hand: number; reason: string }
  | { type: 'opStart'; op: OpName }
  | { type: 'opEnd'; op: OpName }
  | { type: 'rotate'; dx: number; dy: number }
  | { type: 'pan'; dx: number; dy: number }
  | { type: 'zoom'; factor: number; source: 'depth' | 'twoHand' }
  | { type: 'select'; via: 'pinch' | 'dwell'; x: number; y: number }
  | { type: 'explode' }
  | { type: 'implode' }
  | { type: 'pause' }
  | { type: 'resume' }

export interface RecognizerConfig {
  filter: { minCutoff: number; beta: number; dCutoff: number }
  /** Ignore hands smaller than this (people in the background). */
  minPalm: number
  /** Max palm-centre jump to keep a hand's identity between frames. */
  matchDist: number
  /** A hand must hold a valid pose, still, this long before it does anything. */
  engageMs: number
  /** "Still" = palm centre slower than this (frame heights per second). */
  engageMaxSpeed: number
  /** An engaged hand's pose must persist this long to change. */
  debounceMs: number
  /** A fist must persist this long to pause (one bad frame never pauses). */
  fistMs: number
  /** Every fingertip this close to the wrist (relaxed hands sit near 1.1-1.3). */
  fistRatio: number
  /** An engaged hand in no recognised pose this long disengages. */
  idleMs: number
  /** A finger is extended when tip-wrist / mcp-wrist rises past extOn, curled below extOff. */
  extOn: number
  extOff: number
  /** Thumb-index tip gap over palm: a pinch starts below pinchOn and ends above pinchOff. */
  pinchOn: number
  pinchOff: number
  /** The open palm must travel this far before rotation starts. */
  rotateDead: number
  /** A pinch must travel this far before it pans (otherwise it may be a tap). */
  panDead: number
  /** A pinch released quicker than this, without moving, is a tap. */
  tapMaxMs: number
  tapMove: number
  /** One-hand pinch toward or away from the camera zooms (hand size as depth). OFF by default. */
  depthZoom: boolean
  /** |ln(palm / palm0)| that commits a pinch to depth zoom. */
  depthDead: number
  /** Above 1 favours depth over pan when both moved. */
  depthBias: number
  /** |ln(d / d0)| before two-hand zoom starts. */
  zoom2Dead: number
  /** The pointing cursor (screen fraction) must stay within the radius this long to select. */
  dwellMs: number
  dwellRadius: number
  /** Two open palms: pulled apart / back together. */
  spreadOn: number
  spreadOff: number
  spreadWindowMs: number
  /** The comfortable reach region of the camera frame, mapped onto the whole screen. */
  cursorBox: { x0: number; x1: number; y0: number; y1: number }
}

export type RecognizerOptions = {
  [K in keyof RecognizerConfig]?: RecognizerConfig[K] extends object ? Partial<RecognizerConfig[K]> : RecognizerConfig[K]
}

export const DEFAULTS: RecognizerConfig = {
  filter: { minCutoff: 1.4, beta: 6, dCutoff: 1.0 },
  minPalm: 0.06,
  matchDist: 0.35,
  engageMs: 250,
  engageMaxSpeed: 0.5,
  debounceMs: 70,
  fistMs: 110,
  fistRatio: 1.05,
  idleMs: 1200,
  extOn: 1.5,
  extOff: 1.3,
  pinchOn: 0.3,
  pinchOff: 0.48,
  rotateDead: 0.03,
  panDead: 0.03,
  tapMaxMs: 380,
  tapMove: 0.03,
  depthZoom: false,
  depthDead: 0.14,
  depthBias: 1.0,
  zoom2Dead: 0.1,
  dwellMs: 600,
  dwellRadius: 0.035,
  spreadOn: 0.22,
  spreadOff: 0.18,
  spreadWindowMs: 1200,
  cursorBox: { x0: 0.18, x1: 0.82, y0: 0.15, y1: 0.75 },
}

// ---------- One Euro filter (Casiez, Roussel, Vogel 2012) ----------
function alpha(cutoff: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoff)
  return 1 / (1 + tau / dt)
}

export class OneEuro {
  private x = 0
  private dx = 0
  private t: number | null = null
  constructor(private readonly minCutoff: number, private readonly beta: number, private readonly dCutoff: number) {}
  filter(x: number, tMs: number): number {
    if (this.t === null) { this.x = x; this.t = tMs; this.dx = 0; return x }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000)
    this.t = tMs
    const ad = alpha(this.dCutoff, dt)
    this.dx = ad * ((x - this.x) / dt) + (1 - ad) * this.dx
    const a = alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt)
    this.x = a * x + (1 - a) * this.x
    return this.x
  }
}

interface Pt { x: number; y: number }
interface TimedPt extends Pt { t: number }

interface Slot {
  id: number
  f: OneEuro[]
  lm: Pt3[] | null
  center: Pt
  speed: number
  lastT: number
  ext: boolean[]
  pinch: boolean
  pose: Pose
  cand: Pose
  candSince: number
  poseSince: number
  engaged: boolean
  engagedAt: number
  stillSince: number
  stillPose: Pose
  palm: number
  ratios: number[]
  gap: number
}
interface Pt3 { x: number; y: number; z: number }

interface Op {
  name: OpName
  hands: number[]
  // rotate
  anchor?: Pt | null
  last?: Pt | null
  // point
  anchorT?: number
  fired?: boolean
  progress?: number
  // pinch
  mode?: 'pending' | 'grab' | 'pan' | 'depth'
  start?: number
  startPt?: Pt
  startPalm?: number
  lastPalm?: number
  tapCursor?: TimedPt | null
  // two hands
  d0?: number
  lastD?: number | null
  hist?: Array<{ t: number; d: number }>
}

export interface HandState { id: number; pose: Pose; engaged: boolean; palm: number; landmarks: Pt3[] | null; gap: number }
export interface RecognizerState {
  paused: boolean
  exploded: boolean
  op: string | null
  cursor: Pt | null
  dwell: number
  hands: HandState[]
}

const POSES_THAT_ENGAGE: Partial<Record<Pose, boolean>> = { open: true, point: true, pinch: true }
// mcp, pip, tip
const FINGERS: ReadonlyArray<readonly [number, number, number]> = [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]]
const PALM_POINTS = [0, 5, 9, 13, 17]

function merge(a: RecognizerConfig, b: RecognizerOptions | undefined): RecognizerConfig {
  const o = { ...a, cursorBox: { ...a.cursorBox }, filter: { ...a.filter } } as RecognizerConfig
  if (!b) return o
  const bo = b as Record<string, unknown>
  const out = o as unknown as Record<string, unknown>
  for (const k of Object.keys(bo)) {
    const v = bo[k]
    if (v === undefined) continue
    const cur = out[k]
    out[k] = typeof cur === 'object' && cur !== null ? { ...(cur as object), ...(v as object) } : v
  }
  return o
}

const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y)
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))

export interface Recognizer {
  update(frame: Frame): { events: GestureEvent[]; state: RecognizerState }
  setExploded(v: boolean): void
  reset(): void
  config: RecognizerConfig
}

export function createRecognizer(options?: RecognizerOptions): Recognizer {
  const cfg = merge(DEFAULTS, options)
  let slots: Slot[] = []
  let nextId = 1
  let op: Op | null = null
  let paused = false
  let exploded = false
  let lastPoint: TimedPt | null = null
  const cursorHist: TimedPt[] = []
  let events: GestureEvent[] = []

  const emit = (e: GestureEvent): void => { events.push(e) }

  function newSlot(c: Pt, t: number): Slot {
    const f: OneEuro[] = []
    for (let i = 0; i < 63; i++) f.push(new OneEuro(cfg.filter.minCutoff, cfg.filter.beta, cfg.filter.dCutoff))
    return {
      id: nextId++, f, lm: null, center: c, speed: 0, lastT: t,
      ext: [false, false, false, false], pinch: false,
      pose: 'none', cand: 'none', candSince: t, poseSince: t,
      engaged: false, engagedAt: 0, stillSince: t, stillPose: 'none',
      palm: 0, ratios: [], gap: 0,
    }
  }

  function measure(h: Slot, raw: ReadonlyArray<Landmark>, aspect: number, t: number): void {
    // Filter every coordinate, then work in frame-height units.
    const lm: Pt3[] = new Array(21)
    for (let i = 0; i < 21; i++) {
      const p = raw[i]
      lm[i] = {
        x: h.f[i * 3].filter(p.x * aspect, t),
        y: h.f[i * 3 + 1].filter(p.y, t),
        z: h.f[i * 3 + 2].filter((p.z || 0) * aspect, t),
      }
    }
    const palm = Math.max(dist(lm[0], lm[9]), dist(lm[5], lm[17]) * 1.18)
    const c = { x: 0, y: 0 }
    for (const i of PALM_POINTS) { c.x += lm[i].x / 5; c.y += lm[i].y / 5 }
    const dt = Math.max(1e-3, (t - h.lastT) / 1000)
    if (h.lm) {
      const v = dist(c, h.center) / dt
      const a = dt / (dt + 0.08)
      h.speed = a * v + (1 - a) * h.speed
    }
    h.lm = lm; h.center = c; h.palm = palm; h.lastT = t
    // Finger extension with hysteresis.
    const ratios: number[] = []
    for (let k = 0; k < 4; k++) {
      const [m, , tip] = FINGERS[k]
      const r = dist(lm[0], lm[tip]) / Math.max(1e-6, dist(lm[0], lm[m]))
      ratios[k] = r
      if (!h.ext[k] && r > cfg.extOn) h.ext[k] = true
      else if (h.ext[k] && r < cfg.extOff) h.ext[k] = false
    }
    h.ratios = ratios
    const gap = dist(lm[4], lm[8]) / palm
    h.gap = gap
    // A pinch needs the index finger reaching out: in a fist the thumb also lies near the index.
    if (!h.pinch && gap < cfg.pinchOn && ratios[0] > 1.15) h.pinch = true
    else if (h.pinch && (gap > cfg.pinchOff || ratios[0] < 1.0)) h.pinch = false
  }

  function classify(h: Slot): Pose {
    if (h.pinch) return 'pinch'
    const [i, m, r, p] = h.ext
    if (i && m && r && p) return 'open'
    if (i && !m && !r && !p) return 'point'
    if (!i && !m && !r && !p && h.ratios.every((v) => v < cfg.fistRatio)) return 'fist'
    return 'other'
  }

  function updatePose(h: Slot, t: number): void {
    const raw = classify(h)
    if (raw !== h.cand) { h.cand = raw; h.candSince = t }
    const need = raw === 'fist' ? cfg.fistMs : (h.engaged ? cfg.debounceMs : 0)
    if (h.pose !== raw && t - h.candSince >= need) { h.pose = raw; h.poseSince = h.candSince }
  }

  function disengage(h: Slot, reason: string): void {
    if (!h.engaged) return
    h.engaged = false
    h.stillSince = Infinity
    emit({ type: 'release', hand: h.id, reason })
  }

  const sameHands = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i])

  function setOp(name: OpName | null, hands: number[], init?: Partial<Op>): Op | null {
    if (op && op.name === name && sameHands(op.hands, hands)) return op
    if (op) emit({ type: 'opEnd', op: op.name })
    op = name ? { name, hands, ...(init || {}) } : null
    if (op) emit({ type: 'opStart', op: name as OpName })
    return op
  }

  function toScreen(p: Pt): Pt {
    const b = cfg.cursorBox
    return { x: clamp01((p.x - b.x0) / (b.x1 - b.x0)), y: clamp01((p.y - b.y0) / (b.y1 - b.y0)) }
  }

  // The cursor from slightly before time t: pinching drags the index tip, so a tap uses where it pointed.
  function cursorAt(t: number): TimedPt | null {
    for (let i = cursorHist.length - 1; i >= 0; i--) if (cursorHist[i].t <= t) return cursorHist[i]
    return cursorHist[0] || lastPoint
  }

  function endPinchMaybeTap(h: Slot): void {
    if (!op || op.name !== 'pinch' || op.mode !== 'pending') return
    const heldMs = h.poseSince - (op.start as number) // pinch start to release start (debounce excluded)
    const moved = dist(h.center, op.startPt as Pt)
    if (heldMs <= cfg.tapMaxMs && moved <= cfg.tapMove && op.tapCursor) {
      emit({ type: 'select', via: 'pinch', x: op.tapCursor.x, y: op.tapCursor.y })
    }
  }

  function single(h: Slot, aspect: number, t: number): void {
    const pose = h.pose
    if (pose !== 'pinch') endPinchMaybeTap(h)
    if (pose === 'open') {
      const o = setOp('rotate', [h.id], { anchor: h.center, last: null }) as Op
      if (!o.last) {
        if (dist(h.center, o.anchor as Pt) > cfg.rotateDead) o.last = h.center
      } else {
        const dx = h.center.x - o.last.x, dy = h.center.y - o.last.y
        o.last = h.center
        if (dx || dy) emit({ type: 'rotate', dx, dy })
      }
    } else if (pose === 'point') {
      const o = setOp('point', [h.id], { anchor: null, anchorT: t, fired: false }) as Op
      const tip = (h.lm as Pt3[])[8]
      const cur = toScreen({ x: tip.x / aspect, y: tip.y })
      lastPoint = { x: cur.x, y: cur.y, t }
      cursorHist.push(lastPoint)
      while (cursorHist.length && t - cursorHist[0].t > 600) cursorHist.shift()
      if (!o.anchor || dist(cur, o.anchor) > cfg.dwellRadius) { o.anchor = cur; o.anchorT = t; o.fired = false }
      o.progress = o.fired ? 1 : clamp01((t - (o.anchorT as number)) / cfg.dwellMs)
      if (!o.fired && t - (o.anchorT as number) >= cfg.dwellMs) {
        o.fired = true
        emit({ type: 'select', via: 'dwell', x: cur.x, y: cur.y })
      }
    } else if (pose === 'pinch') {
      let o: Op | null = op && op.name === 'pinch' && op.hands[0] === h.id ? op : null
      if (!o) {
        const recent = lastPoint && h.poseSince - lastPoint.t < 400
        o = setOp('pinch', [h.id], {
          mode: 'pending', start: h.poseSince, startPt: h.center, startPalm: h.palm, last: h.center, lastPalm: h.palm,
          tapCursor: recent ? cursorAt(h.poseSince - 100) : null,
        }) as Op
      }
      if (o.mode === 'pending' || o.mode === 'grab') {
        const lateral = dist(h.center, o.startPt as Pt) / cfg.panDead
        const depth = cfg.depthZoom ? Math.abs(Math.log(h.palm / (o.startPalm as number))) / cfg.depthDead : 0
        if (lateral >= 1 || depth >= 1) {
          o.mode = depth * cfg.depthBias > lateral ? 'depth' : 'pan'
          emit({ type: 'opStart', op: o.mode === 'pan' ? 'pan' : 'depthZoom' })
          o.last = h.center; o.lastPalm = h.palm
        } else if (o.mode === 'pending' && t - (o.start as number) > cfg.tapMaxMs) {
          o.mode = 'grab'
        }
      } else if (o.mode === 'pan') {
        const last = o.last as Pt
        const dx = h.center.x - last.x, dy = h.center.y - last.y
        o.last = h.center
        if (dx || dy) emit({ type: 'pan', dx, dy })
      } else {
        const factor = h.palm / (o.lastPalm as number)
        o.lastPalm = h.palm
        if (factor !== 1) emit({ type: 'zoom', factor, source: 'depth' })
      }
    } else {
      setOp(null, [])
    }
  }

  function two(a: Slot, b: Slot, t: number): boolean {
    if (a.pose === 'pinch' && b.pose === 'pinch') {
      const d = dist(a.center, b.center)
      const o = setOp('zoom2', [a.id, b.id], { d0: d, lastD: null }) as Op
      if (!o.lastD) {
        if (Math.abs(Math.log(d / (o.d0 as number))) > cfg.zoom2Dead) o.lastD = d
      } else {
        const factor = d / o.lastD
        o.lastD = d
        if (factor !== 1) emit({ type: 'zoom', factor, source: 'twoHand' })
      }
      return true
    }
    if (a.pose === 'open' && b.pose === 'open') {
      const d = dist(a.center, b.center)
      const o = setOp('spread', [a.id, b.id], { hist: [] }) as Op
      const hist = o.hist as Array<{ t: number; d: number }>
      hist.push({ t, d })
      while (hist.length && t - hist[0].t > cfg.spreadWindowMs) hist.shift()
      let lo = Infinity, hi = -Infinity
      for (const s of hist) { lo = Math.min(lo, s.d); hi = Math.max(hi, s.d) }
      if (!exploded && d - lo >= cfg.spreadOn) { exploded = true; o.hist = [{ t, d }]; emit({ type: 'explode' }) }
      else if (exploded && hi - d >= cfg.spreadOff) { exploded = false; o.hist = [{ t, d }]; emit({ type: 'implode' }) }
      return true
    }
    return false
  }

  function update(frame: Frame): { events: GestureEvent[]; state: RecognizerState } {
    events = []
    const t = frame.t
    const aspect = frame.aspect || 4 / 3
    // 1. Match detections to slots by palm centre; drop tiny hands.
    const dets: Array<{ lm: ReadonlyArray<Landmark>; c: Pt }> = []
    for (const hd of frame.hands || []) {
      const lm = (hd as FrameHand).landmarks || (hd as ReadonlyArray<Landmark>)
      let cx = 0, cy = 0
      for (const i of PALM_POINTS) { cx += lm[i].x * aspect / 5; cy += lm[i].y / 5 }
      const palm = Math.hypot((lm[0].x - lm[9].x) * aspect, lm[0].y - lm[9].y)
      if (palm >= cfg.minPalm) dets.push({ lm, c: { x: cx, y: cy } })
    }
    const used = new Set<Slot>()
    const next: Slot[] = []
    for (const d of dets) {
      let best: Slot | null = null
      let bd = cfg.matchDist
      for (const s of slots) {
        if (used.has(s)) continue
        const dd = dist(s.center, d.c)
        if (dd < bd) { bd = dd; best = s }
      }
      const s = best || newSlot(d.c, t)
      used.add(s)
      measure(s, d.lm, aspect, t)
      next.push(s)
    }
    // 2. Hands that vanished release at once.
    for (const s of slots) {
      if (!used.has(s)) {
        disengage(s, 'lost')
        if (op && op.hands.indexOf(s.id) >= 0) setOp(null, [])
      }
    }
    slots = next

    // 3. Poses, fist = pause.
    for (const h of slots) updatePose(h, t)
    const fist = slots.some((h) => h.pose === 'fist')
    if (fist) {
      if (!paused) {
        paused = true
        setOp(null, [])
        for (const h of slots) disengage(h, 'fist')
        emit({ type: 'pause' })
      }
    } else if (paused) {
      paused = false
      emit({ type: 'resume' })
    }

    // 4. Engagement: a valid pose held still for engageMs. A hand sweeping past never engages.
    for (const h of slots) {
      if (paused) { h.stillSince = Infinity; continue }
      if (!h.engaged) {
        const valid = !!POSES_THAT_ENGAGE[h.pose] && h.speed < cfg.engageMaxSpeed
        if (!valid || h.stillPose !== h.pose) { h.stillPose = valid ? h.pose : 'none'; h.stillSince = valid ? t : Infinity }
        if (valid && t - h.stillSince >= cfg.engageMs) {
          h.engaged = true; h.engagedAt = t
          emit({ type: 'engage', hand: h.id, pose: h.pose })
        }
      } else if (h.pose === 'other' && t - h.poseSince > cfg.idleMs) {
        disengage(h, 'idle')
        if (op && op.hands.indexOf(h.id) >= 0) setOp(null, [])
      }
    }

    // 5. Arbitration: two engaged hands may form a two-hand gesture; else the first engaged hand leads.
    const eng = slots.filter((h) => h.engaged).sort((a, b) => a.engagedAt - b.engagedAt)
    if (!paused) {
      if (eng.length >= 2 && two(eng[0], eng[1], t)) { /* handled */ }
      else if (eng.length >= 2 && op && op.hands.length === 2) setOp(null, [])
      else if (eng.length >= 1) single(eng[0], aspect, t)
      else if (op) setOp(null, [])
    }

    const pointing = !!op && op.name === 'point'
    let opName: string | null = null
    if (op) {
      opName = op.name === 'pinch'
        ? ({ pending: 'pinch', grab: 'pinch', pan: 'pan', depth: 'depthZoom' } as Record<string, string>)[op.mode as string]
        : op.name
    }
    return {
      events,
      state: {
        paused, exploded,
        op: opName,
        cursor: pointing && lastPoint ? { x: lastPoint.x, y: lastPoint.y } : null,
        dwell: pointing && op ? (op.progress || 0) : 0,
        hands: slots.map((h) => ({ id: h.id, pose: h.pose, engaged: h.engaged, palm: h.palm, landmarks: h.lm, gap: h.gap })),
      },
    }
  }

  return {
    update,
    setExploded(v: boolean) { exploded = !!v },
    reset() { slots = []; op = null; paused = false; cursorHist.length = 0; lastPoint = null },
    config: cfg,
  }
}
