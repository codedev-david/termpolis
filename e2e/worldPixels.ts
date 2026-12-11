// The pixel metrics the Lumopolis e2e specs measure a screenshot of the map's canvas by (moved out of
// world-visual.spec.ts, thresholds unchanged; look plan Task 0). Metrics, never golden images.
import { PNG } from 'pngjs'

/**
 * Thresholds, from luminance Y = 0.2126 R + 0.7152 G + 0.0722 B (0 to 255) over the canvas with the
 * labels and panels hidden. The background is the canvas's most common Y; a pixel is "lit" when its
 * Y is LIT_MARGIN above it, and the mean is taken over the background's Y, so the lighter Blueprint
 * and Glass backgrounds never pass on their colour alone. A pixel is "white" when its darkest
 * channel is at least WHITE_MIN: saturated white, what a bloomed-out fog cloud or a knot of
 * lines turns into.
 *
 * Measured locally (SwiftShader, 1280x800 window), mean over background / lit / white. The first column was
 * measured under Neon (#03050a), the theme Holotable replaced; it has not been measured again under Holotable:
 *
 *   | case                         | neon (now holotable)     | blueprint                | glass                    |
 *   |------------------------------|--------------------------|--------------------------|--------------------------|
 *   | small, after fix round 1     | 11.6 / 8.23 % / 0.000 %  | 12.4 / 11.32 % / 0.000 % | 7.6 / 4.89 % / 0.004 %   |
 *   | big, after fix round 1       | 35.4 / 32.31 % / 0.000 % | 33.3 / 32.28 % / 0.000 % | 20.4 / 14.08 % / 0.002 % |
 *   | big, first pass (whited out) | 29.1 / 24.1 % / -        | 32.8 / 35.9 % / -        | 16.2 / 12.9 % / -        |
 *   | big, before Task 7 (fogged)  | 0.7 / 0.2 % / -          |                          |                          |
 *
 * The approved prototype's page measures 10.5 / 5.8 % (labels and panels included).
 * The floors sit under the dimmest fixed case and over the fogged one; the white cap sits over the
 * fixed cases and under the first pass's whiteout.
 */
export const LIT_MARGIN = 32
export const MIN_MEAN_OVER_BACKGROUND = 3.5
export const MIN_LIT_FRACTION = 0.01
export const WHITE_MIN = 235
export const MAX_WHITE_FRACTION = 0.005
/** How far, in levels of any channel, a corner of the canvas may lie from the theme's background (look spec §5.3). */
export const CORNER_MAX_LEVELS = 8

export interface PngMetrics {
  /** Mean luminance over the whole shot. */
  mean: number
  /** The share of pixels lit: LIT_MARGIN over the background's luminance. */
  lit: number
  /** The share of pixels saturated white (WHITE_MIN). */
  white: number
  /** The background's luminance: the shot's most common one. */
  bgY: number
}

/** Mean luminance, lit and white fractions of a PNG shot, against its own background (its most common luminance). */
export function pngMetrics(buf: Buffer): PngMetrics {
  const png = PNG.sync.read(buf)
  const n = png.width * png.height
  const ys = new Float32Array(n)
  const hist = new Array<number>(256).fill(0)
  let sum = 0
  let white = 0
  for (let p = 0; p < n; p++) {
    const i = p * 4
    if (Math.min(png.data[i], png.data[i + 1], png.data[i + 2]) >= WHITE_MIN) white++
    const y = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2]
    ys[p] = y
    sum += y
    hist[Math.round(y)]++
  }
  const bgY = hist.indexOf(Math.max(...hist))
  let lit = 0
  for (const y of ys) if (y > bgY + LIT_MARGIN) lit++
  return { mean: sum / n, lit: lit / n, white: white / n, bgY }
}

/** The share of a PNG shot's pixels brighter than luminance `y`: how much of it is drawn over a background a margin under `y`. */
export function brighterThan(buf: Buffer, y: number): number {
  const png = PNG.sync.read(buf)
  const n = png.width * png.height
  let over = 0
  for (let p = 0; p < n; p++) {
    const i = p * 4
    if (0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2] > y) over++
  }
  return over / n
}

/**
 * The colour of each `size` x `size` corner patch of a PNG shot, top left, top right, bottom left, bottom right: each
 * channel's median over the patch, so a star that lands in a corner does not move it.
 */
export function cornerPatches(buf: Buffer, size = 8): Array<[number, number, number]> {
  const png = PNG.sync.read(buf)
  const s = Math.min(size, png.width, png.height)
  const at = (x0: number, y0: number): [number, number, number] => {
    const ch: number[][] = [[], [], []]
    for (let y = y0; y < y0 + s; y++) {
      for (let x = x0; x < x0 + s; x++) {
        const i = (y * png.width + x) * 4
        for (let c = 0; c < 3; c++) ch[c].push(png.data[i + c])
      }
    }
    const median = (v: number[]): number => v.sort((a, b) => a - b)[v.length >> 1]
    return [median(ch[0]), median(ch[1]), median(ch[2])]
  }
  return [at(0, 0), at(png.width - s, 0), at(0, png.height - s), at(png.width - s, png.height - s)]
}

/** A CSS colour '#rrggbb' (as themes.ts writes them) as [r, g, b]. */
export function hexRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`)
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
}

/**
 * A theme background as the 3D map draws it: the clear colour goes through the High tier's OutputPass, so ACESFilmic tone
 * mapping (exposure 1) and the sRGB encoding apply to it as to everything else in the frame. This mirrors three 0.160's
 * `ACESFilmicToneMapping` (tonemapping_pars_fragment) and its sRGB transfer, in bytes. Holotable's #010409 draws as
 * rgb(0, 0, 0): 9 levels from the theme colour (the old Neon's #03050a drew as rgb(0, 0, 1)), so the corners are held to
 * this, not to the raw colour.
 */
export function drawnBackground(hex: string, exposure = 1): [number, number, number] {
  const lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const enc = (l: number): number => {
    const v = Math.min(1, Math.max(0, l))
    return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055))
  }
  const IN = [[0.59719, 0.35458, 0.04823], [0.076, 0.90834, 0.01566], [0.0284, 0.13383, 0.83777]]
  const OUT = [[1.60475, -0.53108, -0.07367], [-0.10208, 1.10813, -0.00605], [-0.00327, -0.07276, 1.07602]]
  const mul = (m: number[][], v: number[]): number[] => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
  const fit = (v: number): number => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081)
  const c = hexRgb(hex).map((b) => (lin(b / 255) * exposure) / 0.6)
  const out = mul(OUT, mul(IN, c).map(fit)).map(enc)
  return [out[0], out[1], out[2]]
}

/** The most any channel of `a` lies from `b`'s. */
export const levelsApart = (a: readonly number[], b: readonly number[]): number => Math.max(...a.map((v, i) => Math.abs(v - b[i])))

/** A box on a shot, [left, top, right, bottom] in its pixels (right and bottom exclusive). */
export type PixelBox = readonly [number, number, number, number]

/** What changed between two shots of the same view, inside a box and outside it. */
export interface BoxChange {
  /** The share of the box's pixels that changed visibly (any channel more than CORNER_MAX_LEVELS). */
  inside: number
  /** The share of the pixels outside the box that changed visibly. */
  outside: number
  /** The mean luminance inside the box, in `a`, then in `b`. */
  meanA: number
  meanB: number
}

/**
 * How two shots of the same view, the same size, differ inside `box` (clamped to the shot) and outside it: the Flat
 * check holds a district's looks to change its own box and to leave the rest of the canvas as it was.
 */
export function boxChange(a: Buffer, b: Buffer, box: PixelBox): BoxChange {
  const pa = PNG.sync.read(a)
  const pb = PNG.sync.read(b)
  if (pa.width !== pb.width || pa.height !== pb.height) throw new Error(`shots differ in size: ${pa.width}x${pa.height} and ${pb.width}x${pb.height}`)
  const [l, t, r, bt] = [Math.max(0, Math.floor(box[0])), Math.max(0, Math.floor(box[1])), Math.min(pa.width, Math.ceil(box[2])), Math.min(pa.height, Math.ceil(box[3]))]
  if (r <= l || bt <= t) throw new Error(`the box ${box.join(',')} misses the ${pa.width}x${pa.height} shot`)
  let inN = 0, inChanged = 0, outChanged = 0, sumA = 0, sumB = 0
  const y = (d: Buffer, i: number): number => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]
  for (let py = 0; py < pa.height; py++) {
    for (let px = 0; px < pa.width; px++) {
      const i = (py * pa.width + px) * 4
      const changed = Math.max(Math.abs(pa.data[i] - pb.data[i]), Math.abs(pa.data[i + 1] - pb.data[i + 1]), Math.abs(pa.data[i + 2] - pb.data[i + 2])) > CORNER_MAX_LEVELS
      if (px >= l && px < r && py >= t && py < bt) {
        inN++
        if (changed) inChanged++
        sumA += y(pa.data, i)
        sumB += y(pb.data, i)
      } else if (changed) outChanged++
    }
  }
  const outN = pa.width * pa.height - inN
  return { inside: inChanged / inN, outside: outN === 0 ? 0 : outChanged / outN, meanA: sumA / inN, meanB: sumB / inN }
}

/** At most this many background pixels are checked near each corner (look spec §5.3 item 4, OPENDIFF ruling). */
export const BACKGROUND_CAP = 64
/** Fewer background pixels than this near a corner and the corner cannot be judged: a failure, never a pass. */
export const BACKGROUND_MIN = 16

/**
 * What a frame's geometry covers on the canvas, in CSS pixels of the canvas (the world probe's backdrop()): line
 * segments [x1, y1, x2, y2] (the ground grid), discs [cx, cy, r] (each star's and each drawn dust point's square, at
 * the held dust phase) and boxes [x0, y0, x1, y1] (the city's layers). `all`: something covers the canvas whole (a box
 * that reaches behind the camera).
 */
export interface Backdrop {
  lines: Array<[number, number, number, number]>
  discs: Array<[number, number, number]>
  boxes: Array<[number, number, number, number]>
  all: boolean
}

/**
 * The pixels of a `width` x `height` shot that the geometry may touch (1) and those it leaves empty (0). `scale` is
 * the shot's pixels per CSS pixel, `margin` how far past a shape its pixels may still be lit, in CSS pixels (a drawing
 * buffer smaller than the page is stretched to it, which spreads each edge). A pixel counts as touched when its centre
 * lies within a line's margin plus half its diagonal (√½), within a disc's radius plus the margin plus √½, or when its
 * square touches a box grown by the margin: any pixel a shape reaches is out.
 */
export function exclusionMask(width: number, height: number, b: Backdrop, scale: number, margin: number): Uint8Array {
  const mask = new Uint8Array(width * height)
  if (b.all) return mask.fill(1)
  const cover = Math.SQRT1_2
  const span = (y: number, lo: number, hi: number): void => {
    // Pixel x is in when its centre x + 0.5 is in [lo, hi].
    const x0 = Math.max(0, Math.ceil(lo - 0.5))
    const x1 = Math.min(width - 1, Math.floor(hi - 0.5))
    if (x0 <= x1) mask.fill(1, y * width + x0, y * width + x1 + 1)
  }
  /** Where the disc (cx, cy, r) meets the row of centres yc, or null. */
  const discAt = (cx: number, cy: number, r: number, yc: number): [number, number] | null => {
    const dy = yc - cy
    if (Math.abs(dy) > r) return null
    const w = Math.sqrt(r * r - dy * dy)
    return [cx - w, cx + w]
  }
  for (const [cx0, cy0, r0] of b.discs) {
    const cx = cx0 * scale, cy = cy0 * scale, r = (r0 + margin) * scale + cover
    for (let y = Math.max(0, Math.floor(cy - r - 0.5)); y <= Math.min(height - 1, Math.ceil(cy + r - 0.5)); y++) {
      const at = discAt(cx, cy, r, y + 0.5)
      if (at) span(y, at[0], at[1])
    }
  }
  for (const [ax0, ay0, bx0, by0] of b.lines) {
    const ax = ax0 * scale, ay = ay0 * scale, bx = bx0 * scale, by = by0 * scale
    const r = margin * scale + cover
    const len = Math.hypot(bx - ax, by - ay)
    // The capsule: the two end discs and the rectangle between them (convex, so each row meets it in one interval).
    const quad: Array<[number, number]> = []
    if (len > 0) {
      const nx = (-(by - ay) / len) * r, ny = ((bx - ax) / len) * r
      quad.push([ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny])
    }
    for (let y = Math.max(0, Math.floor(Math.min(ay, by) - r - 0.5)); y <= Math.min(height - 1, Math.ceil(Math.max(ay, by) + r - 0.5)); y++) {
      const yc = y + 0.5
      let lo = Infinity, hi = -Infinity
      for (const at of [discAt(ax, ay, r, yc), discAt(bx, by, r, yc)]) {
        if (at) { lo = Math.min(lo, at[0]); hi = Math.max(hi, at[1]) }
      }
      for (let i = 0; i < quad.length; i++) {
        const [px, py] = quad[i], [qx, qy] = quad[(i + 1) % quad.length]
        if ((yc < py && yc < qy) || (yc > py && yc > qy)) continue
        if (py === qy) { lo = Math.min(lo, px, qx); hi = Math.max(hi, px, qx); continue }
        const x = px + ((yc - py) / (qy - py)) * (qx - px)
        lo = Math.min(lo, x); hi = Math.max(hi, x)
      }
      if (lo <= hi) span(y, lo, hi)
    }
  }
  for (const [x0c, y0c, x1c, y1c] of b.boxes) {
    const x0 = (Math.min(x0c, x1c) - margin) * scale, x1 = (Math.max(x0c, x1c) + margin) * scale
    const y0 = (Math.min(y0c, y1c) - margin) * scale, y1 = (Math.max(y0c, y1c) + margin) * scale
    // Pixel x (its square [x, x + 1]) is in when it touches [x0, x1], edges included: a box of no width still takes them.
    const xa = Math.max(0, Math.ceil(x0 - 1)), xb = Math.min(width - 1, Math.floor(x1))
    const ya = Math.max(0, Math.ceil(y0 - 1)), yb = Math.min(height - 1, Math.floor(y1))
    if (xa <= xb) for (let y = ya; y <= yb; y++) mask.fill(1, y * width + xa, y * width + xb + 1)
  }
  return mask
}

/**
 * The background pixels found near one corner: [x, y] nearest first, how far the farthest is from the corner, and how
 * many pixels of the corner's quadrant the geometry leaves empty (`available`, before the cap).
 */
export interface CornerPick {
  pixels: Array<[number, number]>
  farthest: number
  available: number
}

/**
 * The pixels the geometry leaves empty (mask 0) nearest each corner of a `width` x `height` shot, up to `cap` each, in
 * the corners' order (top left, top right, bottom left, bottom right). Each corner searches its own quadrant (W/2 x H/2)
 * outward, nearest first by distance from the corner pixel (ties: the row, then the column, nearer the corner first).
 */
export function backgroundNearCorners(width: number, height: number, mask: Uint8Array, cap = BACKGROUND_CAP): CornerPick[] {
  const qw = Math.floor(width / 2), qh = Math.floor(height / 2)
  const corners: Array<[boolean, boolean]> = [[false, false], [true, false], [false, true], [true, true]]
  return corners.map(([right, bottom]) => {
    const found: Array<{ d: number; dx: number; dy: number }> = []
    const kth = (): number => [...found].sort((a, b) => a.d - b.d)[cap - 1].d
    const shells = Math.max(qw, qh)
    for (let k = 0; k < shells; k++) {
      // Shell k: the pixels k from the corner along x or y and no farther along the other (its row, then its column).
      const look = (dx: number, dy: number): void => {
        const x = right ? width - 1 - dx : dx, y = bottom ? height - 1 - dy : dy
        if (mask[y * width + x] === 0) found.push({ d: Math.hypot(dx, dy), dx, dy })
      }
      if (k < qh) for (let dx = 0; dx <= Math.min(k, qw - 1); dx++) look(dx, k)
      if (k < qw) for (let dy = 0; dy <= Math.min(k - 1, qh - 1); dy++) look(k, dy)
      // Every pixel left is at least k + 1 away: once the cap-th nearest is nearer, the search is done.
      if (found.length >= cap && kth() < k + 1) break
    }
    found.sort((a, b) => a.d - b.d || a.dy - b.dy || a.dx - b.dx)
    const pick = found.slice(0, cap)
    let available = 0
    for (let dy = 0; dy < qh; dy++) {
      const y = bottom ? height - 1 - dy : dy
      for (let dx = 0; dx < qw; dx++) if (mask[y * width + (right ? width - 1 - dx : dx)] === 0) available++
    }
    return {
      pixels: pick.map(({ dx, dy }) => [right ? width - 1 - dx : dx, bottom ? height - 1 - dy : dy] as [number, number]),
      farthest: pick.length ? pick[pick.length - 1].d : 0,
      available,
    }
  })
}

/**
 * One corner's verdict: the pixels checked, the free pixels of its quadrant before the cap, the farthest checked one's
 * distance, and the worst one, `levels` from the background.
 */
export interface CornerBackground {
  count: number
  available: number
  farthest: number
  worst: { x: number; y: number; rgb: [number, number, number]; levels: number } | null
}

/**
 * The painted check's verdict on one corner (OPENDIFF condition 5): judged and passing when at least BACKGROUND_MIN
 * background pixels lie free near it and the worst is within CORNER_MAX_LEVELS of the drawn background (`theme`).
 * Fewer free pixels and the corner CANNOT BE JUDGED: an explicit failure that says so, never a pass, never a skip, and
 * never a read of pixels the geometry covers (the 480 px pane at 5120x2880 is such a frame: the grid and the dust alone
 * cover all four quadrants). `where` names the corner and the size in the message.
 */
export interface CornerVerdict { judged: boolean; pass: boolean; why: string }
export function cornerVerdict(c: CornerBackground, theme: readonly number[], where: string): CornerVerdict {
  if (c.count < BACKGROUND_MIN) {
    return { judged: false, pass: false, why: `${where} cannot be judged: ${c.count} background pixels free near it (${c.available} in its quadrant), fewer than ${BACKGROUND_MIN}; the geometry covers it, and covered pixels are never read` }
  }
  const w = c.worst!
  const pass = w.levels <= CORNER_MAX_LEVELS
  return { judged: true, pass, why: `${where}: ${c.count} background pixels, worst ${w.levels} levels from the drawn background ${theme.join(',')} (rgb ${w.rgb.join(',')} at ${w.x},${w.y}; at most ${CORNER_MAX_LEVELS})` }
}

/** The share of a mask's pixels the geometry takes. */
export const excludedShare = (mask: Uint8Array): number => (mask.length ? mask.reduce((n, v) => n + v, 0) / mask.length : 0)

/**
 * The background near each corner of a PNG shot, read where the frame's geometry (`backdrop`, CSS pixels of a canvas
 * `cssWidth` wide) leaves it empty: up to BACKGROUND_CAP pixels nearest each corner, each one's distance in levels from
 * `theme` (the drawn background), and the share of the shot the geometry excludes. The caller holds each corner to
 * count >= BACKGROUND_MIN and worst <= CORNER_MAX_LEVELS.
 */
export function cornerBackground(buf: Buffer, backdrop: Backdrop, cssWidth: number, margin: number, theme: readonly number[]): { excluded: number; corners: CornerBackground[] } {
  const png = PNG.sync.read(buf)
  const mask = exclusionMask(png.width, png.height, backdrop, png.width / cssWidth, margin)
  const corners = backgroundNearCorners(png.width, png.height, mask).map(({ pixels, farthest, available }) => {
    let worst: CornerBackground['worst'] = null
    for (const [x, y] of pixels) {
      const i = (y * png.width + x) * 4
      const rgb: [number, number, number] = [png.data[i], png.data[i + 1], png.data[i + 2]]
      const levels = levelsApart(rgb, theme)
      if (worst === null || levels > worst.levels) worst = { x, y, rgb, levels }
    }
    return { count: pixels.length, available, farthest, worst }
  })
  return { excluded: excludedShare(mask), corners }
}

/**
 * Every pixel of each `size` x `size` corner patch of a PNG shot (top left, top right, bottom left, bottom right), for
 * the patch checks that hold for each pixel: none saturated white, none the page's own backdrop showing through.
 */
export function cornerPatchPixels(buf: Buffer, size = 8): Array<Array<[number, number, number]>> {
  const png = PNG.sync.read(buf)
  const s = Math.min(size, png.width, png.height)
  const at = (x0: number, y0: number): Array<[number, number, number]> => {
    const out: Array<[number, number, number]> = []
    for (let y = y0; y < y0 + s; y++) {
      for (let x = x0; x < x0 + s; x++) {
        const i = (y * png.width + x) * 4
        out.push([png.data[i], png.data[i + 1], png.data[i + 2]])
      }
    }
    return out
  }
  return [at(0, 0), at(png.width - s, 0), at(0, png.height - s), at(png.width - s, png.height - s)]
}
