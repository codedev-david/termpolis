import { describe, it, expect } from 'vitest'
import { PNG } from 'pngjs'
import {
  BACKGROUND_CAP, BACKGROUND_MIN, CORNER_MAX_LEVELS, COVER_DILATE_PX,
  coverageBuffer, coverageMask, maskPng, backgroundNearCorners, cornerVerdict, cornerBackground, cornerPatchPixels, excludedShare,
  BACKDROP_SENTINEL, hexRgb, pixelsOf,
  type Coverage, type CornerBackground,
} from '../../e2e/worldPixels'

// The exact-mask corner check (look spec §5.3 item 4; LEAD ruling 12-11 (1), replacing the hull boxes): the painted
// test reads the background only where the frame's own draw (the world probe's coverage(): the scene drawn over black
// and over white) leaves the canvas empty, mapped to the shot and dilated, and a corner with too little of it free is a
// failure that says so, never a pass; a corner with none free is reported for LEAD.

const at = (mask: Uint8Array, w: number, x: number, y: number): number => mask[y * w + x]

/** coverage()'s encoding of a `bw` x `bh` buffer with `covered` pixels ([x, y], y from the top): base64 of one bit a
 *  pixel, pixel i = y * bw + x at bit (i & 7) of byte (i >> 3). */
const coverage = (bw: number, bh: number, covered: Array<[number, number]>, css: [number, number] = [bw, bh]): Coverage => {
  const bytes = new Uint8Array(Math.ceil((bw * bh) / 8))
  for (const [x, y] of covered) { const i = y * bw + x; bytes[i >> 3] |= 1 << (i & 7) }
  return { css, buffer: [bw, bh], bits: Buffer.from(bytes).toString('base64') }
}
/** Every pixel of the boxes [x0, y0, x1, y1] (inclusive). */
const boxes = (...bs: Array<[number, number, number, number]>): Array<[number, number]> => {
  const out: Array<[number, number]> = []
  for (const [x0, y0, x1, y1] of bs) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push([x, y])
  return out
}
/** A `w` x `h` mask with the boxes' pixels covered. */
const boxMask = (w: number, h: number, ...bs: Array<[number, number, number, number]>): Uint8Array => {
  const m = new Uint8Array(w * h)
  for (const [x, y] of boxes(...bs)) if (x < w && y < h) m[y * w + x] = 1
  return m
}

/** A `w` x `h` PNG of `bg`, with `paint` applied to it. */
const png = (w: number, h: number, bg: [number, number, number], paint: (set: (x: number, y: number, rgb: [number, number, number]) => void) => void = () => {}): Buffer => {
  const p = new PNG({ width: w, height: h })
  const set = (x: number, y: number, [r, g, b]: [number, number, number]): void => {
    const i = (y * w + x) * 4
    p.data[i] = r; p.data[i + 1] = g; p.data[i + 2] = b; p.data[i + 3] = 255
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) set(x, y, bg)
  paint(set)
  return PNG.sync.write(p)
}

describe('coverageBuffer', () => {
  it('decodes one bit a pixel, the top row first, the lowest bit first', () => {
    const c = coverage(5, 3, [[0, 0], [4, 0], [2, 1], [4, 2]])
    const b = coverageBuffer(c)
    expect(b).toHaveLength(15)
    expect([...b]).toEqual([1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1])
  })

  it('refuses bits that do not fit the buffer (a short or long read is never a mask)', () => {
    expect(() => coverageBuffer({ css: [4, 4], buffer: [4, 4], bits: Buffer.from([0]).toString('base64') })).toThrow(/2 bytes/)
    expect(() => coverageBuffer({ css: [4, 4], buffer: [4, 4], bits: Buffer.from([0, 0, 0]).toString('base64') })).toThrow(/2 bytes/)
  })
})

describe('coverageMask', () => {
  it('is dilated by COVER_DILATE_PX, 2 px', () => {
    expect(COVER_DILATE_PX).toBe(2)
  })

  it('covers a shot pixel when a buffer pixel within one of its footprint is covered (the stretch), at one to one', () => {
    const m = coverageMask(12, 12, coverage(12, 12, [[5, 5]]), 0)
    for (let y = 3; y <= 7; y++) {
      for (let x = 3; x <= 7; x++) expect(at(m, 12, x, y), `${x},${y}`).toBe(x >= 4 && x <= 6 && y >= 4 && y <= 6 ? 1 : 0)
    }
    expect(excludedShare(m)).toBeCloseTo(9 / 144)
  })

  it('maps a buffer smaller than the shot by its footprint (a 10 x 10 buffer stretched to 20 x 20)', () => {
    const m = coverageMask(20, 20, coverage(10, 10, [[5, 5]], [20, 20]), 0)
    // Shot x reads buffer floor((x + 0.5) / 2) +- 1: buffer 5 reaches shot 8..13.
    for (let x = 0; x < 20; x++) expect(at(m, 20, x, 10), `x ${x}`).toBe(x >= 8 && x <= 13 ? 1 : 0)
    for (let y = 0; y < 20; y++) expect(at(m, 20, 10, y), `y ${y}`).toBe(y >= 8 && y <= 13 ? 1 : 0)
  })

  it('dilates by a disc: within the radius of a covered pixel is covered, past it is free', () => {
    const m = coverageMask(20, 20, coverage(20, 20, [[10, 10]]), 2)
    // The footprint takes 9..11 square; the disc of 2 round it: 7..13 along the axes, (13, 11) at 2 from (11, 11),
    // (12, 12) at 1.41, (13, 12) and (12, 13) at 2.24 (free), (7, 7) at 2.83 (free).
    expect(at(m, 20, 7, 10)).toBe(1)
    expect(at(m, 20, 13, 10)).toBe(1)
    expect(at(m, 20, 6, 10)).toBe(0)
    expect(at(m, 20, 14, 10)).toBe(0)
    expect(at(m, 20, 13, 11)).toBe(1)
    expect(at(m, 20, 11, 13)).toBe(1)
    expect(at(m, 20, 12, 12)).toBe(1)
    expect(at(m, 20, 13, 12)).toBe(0)
    expect(at(m, 20, 12, 13)).toBe(0)
    expect(at(m, 20, 7, 7)).toBe(0)
  })

  it('covers nothing when nothing is drawn, and every pixel when everything is', () => {
    expect(excludedShare(coverageMask(16, 9, coverage(8, 5, [], [16, 9])))).toBe(0)
    expect(excludedShare(coverageMask(16, 9, coverage(8, 5, boxes([0, 0, 7, 4]), [16, 9])))).toBe(1)
  })
})

describe('maskPng', () => {
  it('draws covered pixels white and free ones black, opaque', () => {
    const p = PNG.sync.read(maskPng(boxMask(3, 2, [1, 0, 1, 0]), 3, 2))
    expect([p.width, p.height]).toEqual([3, 2])
    expect([...p.data.subarray(0, 12)]).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255])
  })
})

describe('backgroundNearCorners', () => {
  it('picks the cap nearest free pixels of each quadrant, the corner pixel first, in the corners order', () => {
    const w = 40, h = 30
    const picks = backgroundNearCorners(w, h, new Uint8Array(w * h))
    expect(picks.map((p) => p.pixels[0])).toEqual([[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]])
    for (const p of picks) {
      expect(p.pixels).toHaveLength(BACKGROUND_CAP)
      expect(p.available).toBe((w / 2) * (h / 2))
    }
    // Nearest first: no picked pixel is farther than the farthest, and every unpicked pixel is at least that far.
    const tl = picks[0]
    const picked = new Set(tl.pixels.map(([x, y]) => `${x},${y}`))
    for (let y = 0; y < h / 2; y++) {
      for (let x = 0; x < w / 2; x++) {
        if (!picked.has(`${x},${y}`)) expect(Math.hypot(x, y)).toBeGreaterThanOrEqual(tl.farthest)
      }
    }
  })

  it('never picks a covered pixel, and finds none in a covered quadrant', () => {
    const w = 40, h = 30
    const mask = boxMask(w, h, [0, 0, 19, 14])
    const [tl, tr] = backgroundNearCorners(w, h, mask)
    expect(tl.pixels).toHaveLength(0)
    expect(tl.available).toBe(0)
    for (const [x, y] of tr.pixels) expect(mask[y * w + x]).toBe(0)
    expect(tr.pixels.length).toBe(BACKGROUND_CAP)
  })

  it('counts what a nearly covered quadrant leaves free', () => {
    const w = 40, h = 30
    // Everything but a 3 x 3 patch at the very corner of the top-left quadrant.
    const mask = boxMask(w, h, [3, 0, 39, 29], [0, 3, 39, 29])
    const [tl] = backgroundNearCorners(w, h, mask)
    expect(tl.available).toBe(9)
    expect(tl.pixels).toHaveLength(9)
  })
})

describe('cornerVerdict', () => {
  const theme = [10, 12, 20]
  const corner = (count: number, levels: number): CornerBackground => ({
    count, available: count, farthest: 5, worst: count ? { x: 0, y: 0, rgb: [10 + levels, 12, 20], levels } : null,
  })

  it('fails, and says it cannot judge, a corner with too few free background pixels (1 to 15)', () => {
    const v = cornerVerdict(corner(BACKGROUND_MIN - 1, 0), theme, 'top left at 480x270')
    expect(v).toMatchObject({ judged: false, pass: false, report: false })
    expect(v.why).toContain('top left at 480x270 cannot be judged')
    expect(cornerVerdict(corner(1, 0), theme, 'x')).toMatchObject({ judged: false, pass: false, report: false })
  })

  it('reports for LEAD, neither failing nor passing, a corner with no pixel free in its quadrant (ruling 12-11 (1))', () => {
    const v = cornerVerdict(corner(0, 0), theme, 'corner 2 at 3840x2160')
    expect(v).toMatchObject({ judged: false, report: true })
    expect(v.why).toContain('corner 2 at 3840x2160: no background pixel free in its quadrant under the exact mask')
  })

  it('passes a judged corner within CORNER_MAX_LEVELS and fails one past it', () => {
    expect(cornerVerdict(corner(BACKGROUND_MIN, CORNER_MAX_LEVELS), theme, 'x')).toMatchObject({ judged: true, pass: true, report: false })
    expect(cornerVerdict(corner(BACKGROUND_CAP, CORNER_MAX_LEVELS + 1), theme, 'x')).toMatchObject({ judged: true, pass: false, report: false })
  })
})

describe('cornerBackground', () => {
  const bg: [number, number, number] = [10, 12, 20]
  const lit: [number, number, number] = [120, 200, 255]
  const verdicts = (buf: Buffer, mask: Uint8Array): boolean[] =>
    cornerBackground(buf, mask, bg).corners.map((c, i) => cornerVerdict(c, bg, `corner ${i}`).pass)

  it('passes a clean background', () => {
    expect(verdicts(png(64, 48, bg), new Uint8Array(64 * 48))).toEqual([true, true, true, true])
  })

  it('FAILS a corner artefact the frame does not draw on (the check is not blinded by the mask)', () => {
    // A lit 3 x 3 smudge in the bottom-right corner (an artefact of a later pass), and a draw over the middle only.
    const buf = png(64, 48, bg, (set) => { for (let y = 45; y < 48; y++) for (let x = 61; x < 64; x++) set(x, y, lit) })
    const mask = coverageMask(64, 48, coverage(32, 24, boxes([10, 8, 22, 16]), [64, 48]))
    const r = cornerBackground(buf, mask, bg)
    expect(r.corners[3].worst).toMatchObject({ x: 63, y: 47, levels: 235 })
    expect(verdicts(buf, mask)).toEqual([true, true, true, false])
  })

  it('does not read the pixels the frame draws on', () => {
    // The same smudge where the scene draws (a star there): covered, so never read.
    const buf = png(64, 48, bg, (set) => { for (let y = 45; y < 48; y++) for (let x = 61; x < 64; x++) set(x, y, lit) })
    const mask = coverageMask(64, 48, coverage(32, 24, [[31, 23]], [64, 48]))
    expect(verdicts(buf, mask)).toEqual([true, true, true, true])
    expect(cornerBackground(buf, mask, bg).corners[3].worst?.levels).toBe(0)
  })

  it('refuses a mask of another size than the shot', () => {
    expect(() => cornerBackground(png(8, 8, bg), new Uint8Array(63), bg)).toThrow(/8x8/)
  })

  it('reports the share the mask covers', () => {
    expect(cornerBackground(png(10, 10, bg), new Uint8Array(100).fill(1), bg).excluded).toBe(1)
    expect(cornerBackground(png(10, 10, bg), new Uint8Array(100), bg).excluded).toBe(0)
  })
})

describe('cornerPatchPixels', () => {
  it('returns every pixel of each corner patch, in the corners order', () => {
    const buf = png(20, 10, [0, 0, 0], (set) => { set(19, 9, [255, 1, 2]); set(0, 9, [3, 4, 5]) })
    const patches = cornerPatchPixels(buf, 4)
    expect(patches.map((p) => p.length)).toEqual([16, 16, 16, 16])
    expect(patches[3][15]).toEqual([255, 1, 2])
    expect(patches[2][12]).toEqual([3, 4, 5])
  })
})

// LEAD ruling 12-11 (P1): 'showing through' is judged against a sentinel backdrop put behind the canvas for the painted
// shots, a colour no drawn pixel can equal, never the theme's own background (which the scene can draw: macOS
// 48800056085, one drawn pixel exactly #010409).
describe('pixelsOf', () => {
  it('counts every pixel of exactly one colour, the first few at [x, y] in reading order', () => {
    const buf = png(6, 4, [0, 0, 0], (set) => { set(5, 0, [255, 0, 255]); set(1, 2, [255, 0, 255]); set(2, 2, [255, 0, 255]); set(3, 3, [255, 0, 255]) })
    expect(pixelsOf(buf, [255, 0, 255], 3)).toEqual({ count: 4, at: [[5, 0], [1, 2], [2, 2]] })
  })
  it('does not count a pixel one level off in any channel', () => {
    const buf = png(3, 1, [0, 0, 0], (set) => { set(0, 0, [254, 0, 255]); set(1, 0, [255, 1, 255]); set(2, 0, [255, 0, 254]) })
    expect(pixelsOf(buf, [255, 0, 255])).toEqual({ count: 0, at: [] })
  })
  it('the sentinel is #ff00ff, pure magenta', () => {
    expect(BACKDROP_SENTINEL).toBe('#ff00ff')
    expect(hexRgb(BACKDROP_SENTINEL)).toEqual([255, 0, 255])
  })
})
