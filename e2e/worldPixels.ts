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

/** How far past what the frame draws on a pixel may still be lit by it, in shot pixels (LEAD ruling 12-11 (1)). */
export const COVER_DILATE_PX = 2

/**
 * What the frame draws on (the world probe's coverage(), TEST ONLY): the scene drawn as the last frame drew it, with no
 * bloom or grade, once over black and once over white; a buffer pixel is covered unless it read black over black and
 * white over white. `bits`: base64 of one bit a drawing-buffer pixel, pixel i = y * buffer[0] + x (y from the top) at
 * bit (i & 7) of byte (i >> 3), 1 covered. `css`: the canvas's CSS size, `buffer`: its drawing buffer's.
 */
export interface Coverage {
  css: [number, number]
  buffer: [number, number]
  bits: string
}

/** The covered drawing-buffer pixels (1) of a coverage, one byte a pixel, the top row first. Bits that do not fit the
 *  buffer exactly throw: a short or long read is never a mask. */
export function coverageBuffer(c: Coverage): Uint8Array {
  const [bw, bh] = c.buffer
  const bytes = Buffer.from(c.bits, 'base64')
  const want = Math.ceil((bw * bh) / 8)
  if (bytes.length !== want) throw new Error(`coverage of a ${bw}x${bh} buffer must be ${want} bytes, not ${bytes.length}`)
  const out = new Uint8Array(bw * bh)
  for (let i = 0; i < out.length; i++) out[i] = (bytes[i >> 3] >> (i & 7)) & 1
  return out
}

/**
 * The pixels of a `width` x `height` shot of the canvas the frame draws on (1) and those it leaves empty (0). Shot pixel
 * x reads the buffer pixels within one of floor((x + 0.5) * bw / width) along each axis (the page stretches the buffer
 * to the canvas: the browser's filter reads the two nearest, and this takes one more each side); the result is then
 * grown by a disc of `dilate` shot pixels (the page's own scaling of the shot, COVER_DILATE_PX).
 */
export function coverageMask(width: number, height: number, c: Coverage, dilate = COVER_DILATE_PX): Uint8Array {
  const [bw, bh] = c.buffer
  const buf = coverageBuffer(c)
  const span = (n: number, of: number): Array<[number, number]> => Array.from({ length: n }, (_, i) => {
    const k = Math.floor(((i + 0.5) * of) / n)
    return [Math.max(0, k - 1), Math.min(of - 1, k + 1)] as [number, number]
  })
  const xs = span(width, bw), ys = span(height, bh)
  // Across: each buffer row, then each shot column of it (a running count of the row's covered pixels).
  const across = new Uint8Array(width * bh)
  const sum = new Int32Array(bw + 1)
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) sum[bx + 1] = sum[bx] + buf[by * bw + bx]
    for (let x = 0; x < width; x++) across[by * width + x] = sum[xs[x][1] + 1] - sum[xs[x][0]] > 0 ? 1 : 0
  }
  const foot = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    const [y0, y1] = ys[y]
    for (let x = 0; x < width; x++) {
      for (let by = y0; by <= y1; by++) if (across[by * width + x]) { foot[y * width + x] = 1; break }
    }
  }
  if (dilate <= 0) return foot
  const r = Math.floor(dilate)
  const disc: Array<[number, number]> = []
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= dilate * dilate) disc.push([dx, dy])
  const mask = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!foot[y * width + x]) continue
      for (const [dx, dy] of disc) {
        const u = x + dx, v = y + dy
        if (u >= 0 && u < width && v >= 0 && v < height) mask[v * width + u] = 1
      }
    }
  }
  return mask
}

/** A mask as a PNG: covered pixels white, free ones black (the mask shot the painted test saves for LEAD). */
export function maskPng(mask: Uint8Array, width: number, height: number): Buffer {
  const p = new PNG({ width, height })
  for (let i = 0; i < width * height; i++) {
    const v = mask[i] ? 255 : 0
    p.data[i * 4] = v; p.data[i * 4 + 1] = v; p.data[i * 4 + 2] = v; p.data[i * 4 + 3] = 255
  }
  return PNG.sync.write(p)
}

/**
 * The background pixels found near one corner: [x, y] nearest first, how far the farthest is from the corner, and how
 * many pixels of the corner's quadrant the frame leaves empty (`available`, before the cap).
 */
export interface CornerPick {
  pixels: Array<[number, number]>
  farthest: number
  available: number
}

/**
 * The pixels the frame leaves empty (mask 0) nearest each corner of a `width` x `height` shot, up to `cap` each, in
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
 * With 1 to BACKGROUND_MIN - 1 free the corner CANNOT BE JUDGED: an explicit failure that says so, never a pass, never a
 * skip, and never a read of pixels the frame draws on. With none free in its quadrant it is REPORTED (`report`), for LEAD
 * with the mask shot, neither failed nor passed (LEAD ruling 12-11 (1)). `where` names the corner and the size.
 */
export interface CornerVerdict { judged: boolean; pass: boolean; report: boolean; why: string }
export function cornerVerdict(c: CornerBackground, theme: readonly number[], where: string): CornerVerdict {
  if (c.available === 0) {
    return { judged: false, pass: false, report: true, why: `${where}: no background pixel free in its quadrant under the exact mask (the frame draws on all of it); reported with the mask shot, neither failed nor passed` }
  }
  if (c.count < BACKGROUND_MIN) {
    return { judged: false, pass: false, report: false, why: `${where} cannot be judged: ${c.count} background pixels free near it (${c.available} in its quadrant), fewer than ${BACKGROUND_MIN}; the frame draws on the rest, and covered pixels are never read` }
  }
  const w = c.worst!
  const pass = w.levels <= CORNER_MAX_LEVELS
  return { judged: true, pass, report: false, why: `${where}: ${c.count} background pixels, worst ${w.levels} levels from the drawn background ${theme.join(',')} (rgb ${w.rgb.join(',')} at ${w.x},${w.y}; at most ${CORNER_MAX_LEVELS})` }
}

/** The share of a mask's pixels the frame draws on. */
export const excludedShare = (mask: Uint8Array): number => (mask.length ? mask.reduce((n, v) => n + v, 0) / mask.length : 0)

/**
 * The background near each corner of a PNG shot, read where `mask` (coverageMask, the shot's size) leaves it free: up to
 * BACKGROUND_CAP pixels nearest each corner, each one's distance in levels from `theme` (the drawn background), and the
 * share of the shot the mask covers. The caller holds each corner to cornerVerdict.
 */
export function cornerBackground(buf: Buffer, mask: Uint8Array, theme: readonly number[]): { excluded: number; corners: CornerBackground[] } {
  const png = PNG.sync.read(buf)
  if (mask.length !== png.width * png.height) throw new Error(`the mask has ${mask.length} pixels, the ${png.width}x${png.height} shot ${png.width * png.height}`)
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
/**
 * LEAD ruling 12-11 (P1): the backdrop put behind the canvas (the canvas host's and the canvas's own CSS background) for
 * the painted shots. 'Showing through' is judged against it, never against the theme's background, which the scene can
 * draw (macOS 48800056085: one drawn pixel exactly #010409). Pure magenta: no painted-shot artifact holds it (counted
 * for the pre-registration).
 */
export const BACKDROP_SENTINEL = '#ff00ff'

/** The pixels of a PNG shot exactly `rgb`: how many, and the first `max` at [x, y] in reading order. */
export function pixelsOf(buf: Buffer, rgb: [number, number, number], max = 3): { count: number; at: Array<[number, number]> } {
  const png = PNG.sync.read(buf)
  const at: Array<[number, number]> = []
  let count = 0
  for (let p = 0; p < png.width * png.height; p++) {
    const i = p * 4
    if (png.data[i] !== rgb[0] || png.data[i + 1] !== rgb[1] || png.data[i + 2] !== rgb[2]) continue
    count++
    if (at.length < max) at.push([p % png.width, Math.floor(p / png.width)])
  }
  return { count, at }
}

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
