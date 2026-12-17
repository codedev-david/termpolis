/*
 * Synthetic MediaPipe-style hand landmarks (21 points) for driving the hand recognizer without a camera
 * (ported from the Lumopolis gesture spike). A small 3D hand: palm facing the camera, fingers up, each finger a
 * 3-segment chain that curls toward the camera. Output is normalised image coordinates in the person's (mirrored) view.
 *
 * makeHand({ cx, cy, size, roll, pitch, curl:[i,m,r,p], thumb, gap, aspect })
 *   cx, cy  palm centre (0..1), size = palm length in frame heights, roll/pitch radians,
 *   curl 0 straight .. 1 fist, thumb 0 open .. 1 tucked, gap = thumb-index tip distance in palm
 *   units (set it for a pinch / near pinch; leave undefined for a free thumb).
 */
import type { Frame } from '../../src/renderer/src/lib/hand/recognizer'

type V3 = [number, number, number]
export interface HandParams {
  cx?: number; cy?: number; size?: number; roll?: number; pitch?: number
  curl?: number[]; thumb?: number; gap?: number | null; aspect?: number
}
export interface Seg { dur: number; a: HandParams | null; b?: HandParams; ease?: 'linear' | 'smooth' }
export interface SeqSpec { fps?: number; aspect?: number; noise?: number; seed?: number; dropRate?: number; tracks: Seg[][] }

const D = Math.PI / 180
const MCP: V3[] = [[-0.32, -0.95, 0], [0, -1.0, 0], [0.28, -0.95, 0], [0.52, -0.85, 0]]
const SEG = [[0.45, 0.27, 0.22], [0.5, 0.3, 0.24], [0.46, 0.28, 0.22], [0.36, 0.22, 0.2]]
const SPREAD = [-0.12, -0.02, 0.07, 0.18]
const FLEX = [85 * D, 100 * D, 70 * D]
const THUMB_OPEN: V3[] = [[-0.3, -0.2, 0], [-0.55, -0.42, 0], [-0.72, -0.62, 0], [-0.86, -0.8, 0]]
const THUMB_TUCK: V3[] = [[-0.3, -0.2, -0.05], [-0.45, -0.45, -0.15], [-0.35, -0.6, -0.22], [-0.12, -0.64, -0.25]]

const lerp = (a: number, b: number, k: number): number => a + (b - a) * k
const lerp3 = (a: V3, b: V3, k: number): V3 => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)]

function finger(k: number, c: number): V3[] {
  const [mx, my] = MCP[k]
  const s = SPREAD[k] * (1 - c)
  const up = [Math.sin(s), -Math.cos(s)]
  const pts: V3[] = [[mx, my, 0]]
  let A = 0
  let p: V3 = pts[0]
  for (let j = 0; j < 3; j++) {
    A += FLEX[j] * c
    const dir = [up[0] * Math.cos(A), up[1] * Math.cos(A), -Math.sin(A)]
    p = [p[0] + dir[0] * SEG[k][j], p[1] + dir[1] * SEG[k][j], p[2] + dir[2] * SEG[k][j]]
    pts.push(p)
  }
  return pts // mcp, pip, dip, tip
}

export function makeHand(o: HandParams): Array<{ x: number; y: number; z: number }> {
  const curl = o.curl || [0, 0, 0, 0]
  const local: V3[] = new Array(21)
  local[0] = [0, 0, 0]
  const fingers: V3[][] = []
  for (let k = 0; k < 4; k++) {
    const pts = finger(k, curl[k])
    fingers.push(pts)
    for (let j = 0; j < 4; j++) local[5 + k * 4 + j] = pts[j]
  }
  const th = o.thumb || 0
  let thumb: V3[] = THUMB_OPEN.map((p, i) => lerp3(p, THUMB_TUCK[i], th))
  if (o.gap !== undefined && o.gap !== null) {
    const tip = fingers[0][3]
    // Place the thumb tip `gap` palm units from the index tip, on the thumb side.
    const away = [-0.75, 0.66]
    const target: V3 = [tip[0] + away[0] * o.gap, tip[1] + away[1] * o.gap, tip[2]]
    const mcp = thumb[1]
    const mid = lerp3(mcp, target, 0.55)
    thumb = [thumb[0], mcp, [mid[0] - 0.06, mid[1], mid[2]], target]
  }
  for (let j = 0; j < 4; j++) local[1 + j] = thumb[j]

  // Palm centre in local units (the same five points the recognizer uses).
  let pcx = 0, pcy = 0
  for (const i of [0, 5, 9, 13, 17]) { pcx += local[i][0] / 5; pcy += local[i][1] / 5 }
  const size = o.size || 0.16, roll = o.roll || 0, pitch = o.pitch || 0, aspect = o.aspect || 4 / 3
  const cx = o.cx as number, cy = o.cy as number
  const cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch), sp = Math.sin(pitch)
  return local.map(([x0, y0, z0]) => {
    const x = x0 - pcx, y = y0 - pcy
    const y2 = y * cp - z0 * sp, z2 = y * sp + z0 * cp // pitch: tilt the top of the hand away
    const x3 = x * cr - y2 * sr, y3 = x * sr + y2 * cr // roll in the image plane
    return { x: (cx * aspect + x3 * size) / aspect, y: cy + y3 * size, z: z2 * size / aspect }
  })
}

// Deterministic RNG + gaussian noise.
export function rng(seed: number): { u: () => number; g: () => number } {
  let a = seed >>> 0
  const u = (): number => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { u, g: () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u()) }
}

export const POSES: Record<string, HandParams> = {
  open: { curl: [0, 0, 0, 0], thumb: 0 },
  point: { curl: [0, 1, 1, 1], thumb: 0.8 },
  fist: { curl: [1, 1, 1, 1], thumb: 1 },
  pinch: { curl: [0.3, 0.25, 0.3, 0.35], thumb: 0, gap: 0.08 },
  relaxed: { curl: [0.45, 0.5, 0.55, 0.6], thumb: 0.3 },
}

function interp(a: HandParams, b: HandParams, k: number): HandParams {
  const o: Record<string, unknown> = {}
  const ar = a as Record<string, unknown>, br = b as Record<string, unknown>
  for (const key of Object.keys(ar)) {
    const va = ar[key]
    const vb = key in br ? br[key] : va
    if (Array.isArray(va)) o[key] = va.map((v: number, i: number) => lerp(v, (vb as number[])[i], k))
    else if (typeof va === 'number' && typeof vb === 'number') o[key] = lerp(va, vb, k)
    else o[key] = k < 0.5 ? va : vb
  }
  for (const key of Object.keys(br)) if (!(key in o)) o[key] = k >= 0.5 ? br[key] : undefined
  return o as HandParams
}
const smooth = (k: number): number => k * k * (3 - 2 * k)

/*
 * sequence({ fps, aspect, noise, seed, dropRate, tracks: [[seg...], [seg...]] })
 * seg = { dur: ms, a: params|null, b: params (optional end state, eased), ease: 'linear'|'smooth' }
 * Each track is one hand; null `a` = hand absent for that segment.
 */
export function sequence(spec: SeqSpec): Frame[] {
  const fps = spec.fps || 30, aspect = spec.aspect || 4 / 3, noise = spec.noise || 0
  const R = rng(spec.seed || 1)
  const total = Math.max(...spec.tracks.map((tr) => tr.reduce((s, g) => s + g.dur, 0)))
  const frames: Frame[] = []
  for (let t = 0; t <= total; t += 1000 / fps) {
    const hands: Array<{ landmarks: Array<{ x: number; y: number; z: number }> }> = []
    for (const tr of spec.tracks) {
      let acc = 0
      let seg: Seg | null = null
      let k = 0
      for (const g of tr) {
        if (t < acc + g.dur) { seg = g; k = (t - acc) / g.dur; break }
        acc += g.dur
      }
      if (!seg || !seg.a) continue
      if (spec.dropRate && R.u() < spec.dropRate) continue // the tracker missed this frame
      const p = seg.b ? interp(seg.a, seg.b, seg.ease === 'linear' ? k : smooth(k)) : seg.a
      const lm = makeHand({ aspect, ...p })
      if (noise) for (const q of lm) { q.x += R.g() * noise / aspect; q.y += R.g() * noise; q.z += R.g() * noise * 0.5 }
      hands.push({ landmarks: lm })
    }
    frames.push({ t: Math.round(t * 10) / 10, aspect, hands })
  }
  return frames
}

export const pose = (name: string, extra?: HandParams): HandParams => ({ ...POSES[name], ...extra })
