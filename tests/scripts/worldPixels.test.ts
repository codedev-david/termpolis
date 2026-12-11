import { describe, it, expect } from 'vitest'
import { PNG } from 'pngjs'
import {
  BACKGROUND_CAP, BACKGROUND_MIN, CORNER_MAX_LEVELS,
  exclusionMask, backgroundNearCorners, cornerVerdict, cornerBackground, cornerPatchPixels, excludedShare,
  type Backdrop, type CornerBackground,
} from '../../e2e/worldPixels'

// The geometry-excluded corner check (look spec §5.3 item 4, the 12-03 amendment): the painted test reads the
// background only where the frame's geometry leaves the canvas empty, and a corner with too little of it free is a
// failure that says so, never a pass.

const none: Backdrop = { lines: [], discs: [], boxes: [], all: false }
const at = (mask: Uint8Array, w: number, x: number, y: number): number => mask[y * w + x]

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

describe('exclusionMask', () => {
  it('takes nothing with no geometry, and everything when something covers the canvas whole', () => {
    expect(excludedShare(exclusionMask(20, 10, none, 1, 0))).toBe(0)
    expect(excludedShare(exclusionMask(20, 10, { ...none, all: true }, 1, 0))).toBe(1)
  })

  it('takes every pixel a box touches, grown by the margin, in shot pixels (scale)', () => {
    const m = exclusionMask(20, 20, { ...none, boxes: [[5, 5, 7, 7]] }, 1, 0)
    // Pixel 4's square [4, 5] touches the box's edge at 5; pixel 7's square [7, 8] touches its edge at 7.
    expect(at(m, 20, 4, 4)).toBe(1)
    expect(at(m, 20, 7, 7)).toBe(1)
    expect(at(m, 20, 3, 5)).toBe(0)
    expect(at(m, 20, 8, 5)).toBe(0)
    const grown = exclusionMask(20, 20, { ...none, boxes: [[5, 5, 7, 7]] }, 1, 1)
    expect(at(grown, 20, 3, 5)).toBe(1)
    expect(at(grown, 20, 8, 5)).toBe(1)
    expect(at(grown, 20, 2, 5)).toBe(0)
    const scaled = exclusionMask(20, 20, { ...none, boxes: [[5, 5, 7, 7]] }, 2, 0)
    expect(at(scaled, 20, 14, 14)).toBe(1)
    expect(at(scaled, 20, 15, 10)).toBe(0)
  })

  it('takes a box of no width (a point seen edge on)', () => {
    const m = exclusionMask(10, 10, { ...none, boxes: [[5, 5, 5, 5]] }, 1, 0)
    expect(at(m, 10, 4, 4)).toBe(1)
    expect(at(m, 10, 5, 5)).toBe(1)
    expect(at(m, 10, 6, 5)).toBe(0)
  })

  it('takes the pixels within a line margin plus half their diagonal, end caps included', () => {
    const m = exclusionMask(40, 20, { ...none, lines: [[5, 10, 30, 10]] }, 1, 2)
    // Centres within 2 + √½ of the segment: rows 7..12 (centres 7.5..12.5 are at most 2.5 away).
    expect(at(m, 40, 15, 7)).toBe(1)
    expect(at(m, 40, 15, 12)).toBe(1)
    expect(at(m, 40, 15, 6)).toBe(0)
    expect(at(m, 40, 15, 13)).toBe(0)
    // The cap: the pixel left of the start, centre 2.5 from it, is in; one more out is not.
    expect(at(m, 40, 2, 9)).toBe(1)
    expect(at(m, 40, 1, 9)).toBe(0)
    // A slanted line covers its own pixels and not those far off it.
    const d = exclusionMask(30, 30, { ...none, lines: [[0, 0, 30, 30]] }, 1, 0)
    for (let i = 0; i < 30; i++) expect(at(d, 30, i, i)).toBe(1)
    expect(at(d, 30, 20, 5)).toBe(0)
  })

  it('takes the pixels within a disc radius plus the margin plus half their diagonal', () => {
    const m = exclusionMask(40, 40, { ...none, discs: [[20, 20, 3]] }, 1, 1)
    expect(at(m, 40, 20, 20)).toBe(1)
    expect(at(m, 40, 24, 19)).toBe(1)
    expect(at(m, 40, 25, 20)).toBe(0)
    expect(at(m, 40, 23, 23)).toBe(0)
  })
})

describe('backgroundNearCorners', () => {
  it('picks the cap nearest free pixels of each quadrant, the corner pixel first, in the corners order', () => {
    const w = 40, h = 30
    const picks = backgroundNearCorners(w, h, exclusionMask(w, h, none, 1, 0))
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
    const mask = exclusionMask(w, h, { ...none, boxes: [[0, 0, 19, 14]] }, 1, 0)
    const [tl, tr] = backgroundNearCorners(w, h, mask)
    expect(tl.pixels).toHaveLength(0)
    expect(tl.available).toBe(0)
    for (const [x, y] of tr.pixels) expect(mask[y * w + x]).toBe(0)
    expect(tr.pixels.length).toBe(BACKGROUND_CAP)
  })

  it('counts what a nearly covered quadrant leaves free', () => {
    const w = 40, h = 30
    // Everything but a 3 x 3 patch at the very corner of the top-left quadrant.
    const mask = exclusionMask(w, h, { ...none, boxes: [[4, 0, 40, 30], [0, 4, 40, 30]] }, 1, 0)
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

  it('fails, and says it cannot judge, a corner with too few free background pixels', () => {
    const v = cornerVerdict(corner(BACKGROUND_MIN - 1, 0), theme, 'top left at 480x270')
    expect(v).toMatchObject({ judged: false, pass: false })
    expect(v.why).toContain('top left at 480x270 cannot be judged')
    expect(cornerVerdict(corner(0, 0), theme, 'x')).toMatchObject({ judged: false, pass: false })
  })

  it('passes a judged corner within CORNER_MAX_LEVELS and fails one past it', () => {
    expect(cornerVerdict(corner(BACKGROUND_MIN, CORNER_MAX_LEVELS), theme, 'x')).toMatchObject({ judged: true, pass: true })
    expect(cornerVerdict(corner(BACKGROUND_CAP, CORNER_MAX_LEVELS + 1), theme, 'x')).toMatchObject({ judged: true, pass: false })
  })
})

describe('cornerBackground', () => {
  const bg: [number, number, number] = [10, 12, 20]
  const lit: [number, number, number] = [120, 200, 255]
  const verdicts = (buf: Buffer, b: Backdrop, css: number): boolean[] =>
    cornerBackground(buf, b, css, 1, bg).corners.map((c, i) => cornerVerdict(c, bg, `corner ${i}`).pass)

  it('passes a clean background', () => {
    expect(verdicts(png(64, 48, bg), none, 64)).toEqual([true, true, true, true])
  })

  it('FAILS a corner artefact the geometry does not reach (the check is not blinded by the exclusion)', () => {
    // A lit 3 x 3 smudge in the bottom-right corner, and geometry that covers only the middle of the shot.
    const buf = png(64, 48, bg, (set) => { for (let y = 45; y < 48; y++) for (let x = 61; x < 64; x++) set(x, y, lit) })
    const r = cornerBackground(buf, { ...none, boxes: [[20, 15, 44, 33]] }, 64, 1, bg)
    expect(r.corners[3].worst).toMatchObject({ x: 63, y: 47, levels: 235 })
    expect(verdicts(buf, { ...none, boxes: [[20, 15, 44, 33]] }, 64)).toEqual([true, true, true, false])
  })

  it('does not read the pixels the geometry covers', () => {
    // The same smudge drawn by a star the backdrop names: covered, so never read.
    const buf = png(64, 48, bg, (set) => { for (let y = 45; y < 48; y++) for (let x = 61; x < 64; x++) set(x, y, lit) })
    expect(verdicts(buf, { ...none, discs: [[62, 46, 2]] }, 64)).toEqual([true, true, true, true])
  })

  it('maps the backdrop from CSS pixels to the shot (a 2x shot)', () => {
    const buf = png(128, 96, bg, (set) => { for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) set(x, y, lit) })
    // A 3 x 3 CSS box over the smudge's 6 x 6 shot pixels excludes it at scale 2.
    expect(verdicts(buf, { ...none, boxes: [[0, 0, 3, 3]] }, 64)[0]).toBe(true)
    expect(verdicts(buf, none, 64)[0]).toBe(false)
  })

  it('reports the share the geometry excludes', () => {
    expect(cornerBackground(png(10, 10, bg), { ...none, all: true }, 10, 0, bg).excluded).toBe(1)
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
