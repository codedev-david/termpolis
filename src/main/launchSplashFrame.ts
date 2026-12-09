// 1.65.1: the picture the native launch splash shows (launchSplash.ts), composed on the CPU because it has to be on
// screen before the GPU is. It is the page's boot splash (src/renderer/src/lib/bootSplash.ts) in its settled state,
// laid out with the same numbers, so when the page paints underneath and the native splash goes, nothing moves:
//   - the film's 1920 x 1080 stage is fitted into the window (scale = min(W / 1920, H / 1080));
//   - a column centred in the window: the name mark, a 2 px rule with its glow, the tag line, the loading line;
//   - the background #03050b with the radial vignette (transparent to 45 %, rgba(0,0,0,.65) at the farthest corner);
//   - the "taking longer than usual" note 12 % up from the bottom.
// Pixels are BGRA, premultiplied (what nativeImage.toBitmap() gives on Windows), top-down, opaque.

export const STAGE_W = 1920
export const STAGE_H = 1080
export const PAD = 160
export const MARK = { w: 1369, h: 520 }
export const TAG = { w: 695, h: 375 }
export const RULE_W = 900
export const RULE_GAP_ABOVE = 34
export const RULE_GAP_BELOW = 30
export const LOADING_GAP_ABOVE = 48
export const BG = 0x03050b
export const LOADING_COLOR = 0xcfe3ff
export const NOTE_COLOR = 0x9fb0c8
/** The loading line pulses between .85 and .45 opacity over the background, every 1.8 s (bs-pulse). */
export const PULSE_MS = 1800
const LOADING_OPACITY_HI = 0.85
const LOADING_OPACITY_LO = 0.45
const RULE_STOPS: [number, number, number][] = [[0x5f, 0xe3, 0xff], [0xff, 0xff, 0xff], [0xff, 0xb4, 0x5a]]
const GLOW = [0x5f, 0xe3, 0xff]
/** box-shadow 0 0 18px: a Gaussian with sigma = blur / 2. */
const GLOW_BLUR = 18

export interface Rect { x: number; y: number; w: number; h: number }

export interface SplashLayout {
  scale: number
  mark: Rect
  rule: Rect
  tag: Rect
  loading: Rect
  /** Bottom edge of the note's text box; it grows up from there. */
  noteBottom: number
  noteSide: number
  loadingFontPx: number
  loadingSpacingPx: number
  noteFontPx: number
}

/** Where everything goes in a W x H (physical px) window at `dpi` (physical px per CSS px). */
export function splashLayout(W: number, H: number, dpi: number): SplashLayout {
  const s = Math.min(W / STAGE_W, H / STAGE_H)
  const markBoxW = (MARK.w - 2 * PAD) * s
  const markBoxH = (MARK.h - 2 * PAD) * s
  const tagBoxW = (TAG.w - 2 * PAD) * s
  const tagBoxH = (TAG.h - 2 * PAD) * s
  const ruleH = 2 * dpi
  const loadingH = 15 * 1.5 * dpi
  const total = markBoxH + RULE_GAP_ABOVE * s + ruleH + RULE_GAP_BELOW * s + tagBoxH + LOADING_GAP_ABOVE * s + loadingH
  const top = (H - total) / 2
  const ruleTop = top + markBoxH + RULE_GAP_ABOVE * s
  const tagTop = ruleTop + ruleH + RULE_GAP_BELOW * s
  const loadingTop = tagTop + tagBoxH + LOADING_GAP_ABOVE * s
  return {
    scale: s,
    // The images carry PAD px of empty stage around their glyphs; the boxes are the glyphs.
    mark: { x: (W - markBoxW) / 2 - PAD * s, y: top - PAD * s, w: MARK.w * s, h: MARK.h * s },
    rule: { x: (W - RULE_W * s) / 2, y: ruleTop, w: RULE_W * s, h: ruleH },
    tag: { x: (W - tagBoxW) / 2 - PAD * s, y: tagTop - PAD * s, w: TAG.w * s, h: TAG.h * s },
    loading: { x: 0, y: loadingTop, w: W, h: loadingH },
    noteBottom: H - 0.12 * H,
    noteSide: 16 * dpi,
    loadingFontPx: Math.round(15 * dpi),
    loadingSpacingPx: Math.round(0.04 * 15 * dpi),
    noteFontPx: Math.round(14 * dpi),
  }
}

/** The colour `opacity` of the way from the background to `color` (how CSS opacity over a flat background reads). */
export function over(color: number, opacity: number, bg = BG): number {
  const ch = (shift: number): number => {
    const a = (bg >> shift) & 255
    const b = (color >> shift) & 255
    return Math.round(a + (b - a) * opacity) & 255
  }
  return (ch(16) << 16) | (ch(8) << 8) | ch(0)
}

export const LOADING_COLOR_HI = over(LOADING_COLOR, LOADING_OPACITY_HI)
export const LOADING_COLOR_LO = over(LOADING_COLOR, LOADING_OPACITY_LO)

/** erf, to 1.5e-7 (Abramowitz and Stegun 7.1.26). */
export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1
  const t = 1 / (1 + 0.3275911 * Math.abs(x))
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)
  return sign * y
}

/** How much of a box [a, b] blurred by a Gaussian of `sigma` covers the point x. */
function boxBlur(x: number, a: number, b: number, sigma: number): number {
  const k = sigma * Math.SQRT2
  return 0.5 * (erf((x - a) / k) - erf((x - b) / k))
}

export interface Bitmap { width: number; height: number; data: Uint8Array }

/** Source-over of a premultiplied BGRA bitmap at (x, y), clipped to the frame. */
export function blit(frame: Bitmap, img: Bitmap, x: number, y: number): void {
  const x0 = Math.max(0, x)
  const y0 = Math.max(0, y)
  const x1 = Math.min(frame.width, x + img.width)
  const y1 = Math.min(frame.height, y + img.height)
  for (let fy = y0; fy < y1; fy++) {
    let fi = (fy * frame.width + x0) * 4
    let si = ((fy - y) * img.width + (x0 - x)) * 4
    for (let fx = x0; fx < x1; fx++, fi += 4, si += 4) {
      const a = img.data[si + 3]
      if (a === 0) continue
      const k = 255 - a
      frame.data[fi] = img.data[si] + ((frame.data[fi] * k + 127) / 255 | 0)
      frame.data[fi + 1] = img.data[si + 1] + ((frame.data[fi + 1] * k + 127) / 255 | 0)
      frame.data[fi + 2] = img.data[si + 2] + ((frame.data[fi + 2] * k + 127) / 255 | 0)
    }
  }
}

/** Paints straight (not premultiplied) colour `rgb` at coverage `alpha` over the frame's pixel i. */
function mixAt(data: Uint8Array, i: number, rgb: readonly number[], alpha: number): void {
  if (alpha <= 0) return
  const a = Math.min(1, alpha)
  data[i] = Math.round(data[i] + (rgb[2] - data[i]) * a)
  data[i + 1] = Math.round(data[i + 1] + (rgb[1] - data[i + 1]) * a)
  data[i + 2] = Math.round(data[i + 2] + (rgb[0] - data[i + 2]) * a)
}

/** The background with its vignette, filled by quadrant (the vignette is symmetric). */
function background(frame: Bitmap): void {
  const { width: W, height: H, data } = frame
  const cx = W / 2
  const cy = H / 2
  const b = BG & 255, g = (BG >> 8) & 255, r = (BG >> 16) & 255
  const halfW = Math.ceil(W / 2)
  const halfH = Math.ceil(H / 2)
  for (let y = 0; y < halfH; y++) {
    const dy = (y + 0.5 - cy) / cy
    for (let x = 0; x < halfW; x++) {
      const dx = (x + 0.5 - cx) / cx
      // ellipse farthest-corner: the closest-side ellipse scaled by sqrt 2 to reach the corners.
      const t = Math.sqrt(dx * dx + dy * dy) / Math.SQRT2
      const dark = t <= 0.45 ? 0 : 0.65 * Math.min(1, (t - 0.45) / 0.55)
      const k = 1 - dark
      const pb = Math.round(b * k), pg = Math.round(g * k), pr = Math.round(r * k)
      const xs = [x, W - 1 - x]
      const ys = [y, H - 1 - y]
      for (const yy of ys) for (const xx of xs) {
        const i = (yy * W + xx) * 4
        data[i] = pb; data[i + 1] = pg; data[i + 2] = pr; data[i + 3] = 255
      }
    }
  }
}

/** The 2 px rule: its glow outside the box, then its gradient (transparent, cyan, white, amber, transparent). */
function rule(frame: Bitmap, r: Rect, dpi: number): void {
  const { width: W, height: H, data } = frame
  const sigma = (GLOW_BLUR / 2) * dpi
  const reach = Math.ceil(sigma * 3)
  const x0 = Math.max(0, Math.floor(r.x - reach)), x1 = Math.min(W, Math.ceil(r.x + r.w + reach))
  const y0 = Math.max(0, Math.floor(r.y - reach)), y1 = Math.min(H, Math.ceil(r.y + r.h + reach))
  const gx = new Float64Array(x1 - x0)
  for (let x = x0; x < x1; x++) gx[x - x0] = boxBlur(x + 0.5, r.x, r.x + r.w, sigma)
  for (let y = y0; y < y1; y++) {
    const gy = boxBlur(y + 0.5, r.y, r.y + r.h, sigma)
    const insideY = y + 0.5 >= r.y && y + 0.5 < r.y + r.h
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4
      const insideX = x + 0.5 >= r.x && x + 0.5 < r.x + r.w
      if (insideX && insideY) {
        // The gradient, interpolated premultiplied like CSS: the ends fade in alpha, never towards black.
        const u = (x + 0.5 - r.x) / r.w * 4
        let rgb: readonly number[]
        let a = 1
        if (u < 1) { rgb = RULE_STOPS[0]; a = u } else if (u >= 3) { rgb = RULE_STOPS[2]; a = 4 - u } else {
          const seg = Math.floor(u) - 1
          const f = u - Math.floor(u)
          const p = RULE_STOPS[seg], q = RULE_STOPS[seg + 1]
          rgb = [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, p[2] + (q[2] - p[2]) * f]
        }
        mixAt(data, i, rgb, a)
      } else {
        // The shadow shows outside the border box only.
        mixAt(data, i, GLOW, gx[x - x0] * gy)
      }
    }
  }
}

/**
 * The whole picture, W x H physical px at `dpi`, with the name mark and tag line already scaled to their layout
 * sizes (premultiplied BGRA). Text is drawn natively on top: see the layout's loading and note fields.
 */
export function composeSplash(W: number, H: number, dpi: number, mark: Bitmap | null, tag: Bitmap | null): { frame: Bitmap; layout: SplashLayout } {
  const frame: Bitmap = { width: W, height: H, data: new Uint8Array(W * H * 4) }
  const layout = splashLayout(W, H, dpi)
  background(frame)
  rule(frame, layout.rule, dpi)
  if (mark) blit(frame, mark, Math.round(layout.mark.x), Math.round(layout.mark.y))
  if (tag) blit(frame, tag, Math.round(layout.tag.x), Math.round(layout.tag.y))
  return { frame, layout }
}
