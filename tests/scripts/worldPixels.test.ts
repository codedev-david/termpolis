import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { BACKGROUND_CAP, BACKGROUND_MIN, backgroundNearCorners, CORNER_MAX_LEVELS, cornerBackground, cornerPatchPixels, cornerVerdict, excludedShare, exclusionMask, type Backdrop, type CornerBackground } from '../../e2e/worldPixels'

// The painted check's background selection (look spec §5.3 item 4, OPENDIFF ruling P): the pixels the frame's geometry
// leaves empty nearest each corner, up to 64, fewer than 16 a failure.

const none: Backdrop = { lines: [], discs: [], boxes: [], all: false }
const at = (mask: Uint8Array, width: number, x: number, y: number): number => mask[y * width + x]
/** The pixels a mask takes, as "x,y" strings. */
const taken = (mask: Uint8Array, width: number): Set<string> => {
  const out = new Set<string>()
  mask.forEach((v, i) => { if (v) out.add(`${i % width},${Math.floor(i / width)}`) })
  return out
}
/** A tiny seeded generator, so the brute-force comparisons are the same on every run. */
const rng = (seed: number): (() => number) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed / 2147483648
}
/** How far point (px, py) lies from the segment (ax, ay)-(bx, by). */
const toSegment = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
  const vx = bx - ax, vy = by - ay
  const l2 = vx * vx + vy * vy
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2))
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy))
}

describe('exclusionMask: the pixels the geometry may touch', () => {
  it('nothing drawn leaves every pixel; a cover over the whole canvas takes every pixel', () => {
    expect(exclusionMask(10, 6, none, 1, 2).every((v) => v === 0)).toBe(true)
    expect(exclusionMask(10, 6, { ...none, all: true }, 1, 2).every((v) => v === 1)).toBe(true)
  })

  it("a line takes the pixels whose centre is within its margin plus half a pixel's diagonal, and no more (line-margin edges)", () => {
    // y = 10 from x = 10 to x = 100, margin 2: reach 2 + √½ ≈ 2.707 from the line.
    const m = exclusionMask(120, 30, { ...none, lines: [[10, 10, 100, 10]] }, 1, 2)
    // Row 7's centre (7.5) is 2.5 away: in. Row 6's (6.5) is 3.5: out. Row 12's (12.5) is 2.5: in; row 13's is 3.5: out.
    expect([6, 7, 12, 13].map((y) => at(m, 120, 50, y))).toEqual([0, 1, 1, 0])
    // Past the end: x = 102's centre (102.5, 10.5) is 2.55 from (100, 10): in; x = 103's (103.5) is 3.54: out.
    expect([at(m, 120, 102, 10), at(m, 120, 103, 10)]).toEqual([1, 0])
    // Before the start: x = 7's centre (7.5) is 2.55 from (10, 10): in; x = 6's (6.5) is 3.54: out.
    expect([at(m, 120, 7, 10), at(m, 120, 6, 10)]).toEqual([1, 0])
    // At the end disc's rim: (102, 8)'s centre (102.5, 8.5) is 2.92 from (100, 10): out; (101, 8)'s is 2.12: in.
    expect([at(m, 120, 102, 8), at(m, 120, 101, 8)]).toEqual([0, 1])
  })

  it('a line of any slope takes exactly the pixels a brute force over every centre takes', () => {
    const r = rng(7)
    for (let n = 0; n < 40; n++) {
      const seg: [number, number, number, number] = [r() * 80 - 10, r() * 60 - 10, r() * 80 - 10, r() * 60 - 10]
      if (n === 0) seg[2] = seg[0] // vertical
      if (n === 1) seg[3] = seg[1] // horizontal
      if (n === 2) { seg[2] = seg[0]; seg[3] = seg[1] } // a point
      const margin = 0.5 + r() * 3
      const m = exclusionMask(64, 48, { ...none, lines: [seg] }, 1, margin)
      for (let y = 0; y < 48; y++) {
        for (let x = 0; x < 64; x++) {
          const d = toSegment(x + 0.5, y + 0.5, ...seg)
          const reach = margin + Math.SQRT1_2
          // A centre a hair from the rim may round either way; anything clearly in or out must match.
          if (Math.abs(d - reach) < 1e-9) continue
          expect(at(m, 64, x, y), `segment ${seg.join(',')} margin ${margin}, pixel ${x},${y} at ${d}`).toBe(d < reach ? 1 : 0)
        }
      }
    }
  })

  it('scales the CSS geometry into the shot: a line, its margin and a disc at 2 shot pixels per CSS pixel', () => {
    const m = exclusionMask(80, 40, { ...none, lines: [[0, 5, 40, 5]] }, 2, 1)
    // The line at y = 10 in the shot, reach 2 + √½ ≈ 2.707: rows 7 to 12 in (centres 7.5 to 12.5), 6 and 13 out.
    expect([6, 7, 12, 13].map((y) => at(m, 80, 40, y))).toEqual([0, 1, 1, 0])
    const d = exclusionMask(80, 40, { ...none, discs: [[20, 10, 1]] }, 2, 1)
    // The disc at (40, 20), its radius and margin (1 + 1) x 2 = 4, reach 4 + √½ ≈ 4.707: (44, 20)'s centre (44.5, 20.5)
    // is 4.53 away: in; (45, 20)'s is 5.52: out; on the left (35, 20) in, (34, 20) out.
    expect([at(d, 80, 44, 20), at(d, 80, 45, 20), at(d, 80, 35, 20), at(d, 80, 34, 20)]).toEqual([1, 0, 1, 0])
  })

  it('a disc takes exactly the pixels whose centre is within its radius plus the margin plus √½', () => {
    const r = rng(11)
    for (let n = 0; n < 30; n++) {
      const disc: [number, number, number] = [r() * 70 - 5, r() * 50 - 5, r() * 6]
      const m = exclusionMask(64, 48, { ...none, discs: [disc] }, 1, 2)
      for (let y = 0; y < 48; y++) {
        for (let x = 0; x < 64; x++) {
          const d = Math.hypot(x + 0.5 - disc[0], y + 0.5 - disc[1])
          const reach = disc[2] + 2 + Math.SQRT1_2
          if (Math.abs(d - reach) < 1e-9) continue
          expect(at(m, 64, x, y), `disc ${disc.join(',')}, pixel ${x},${y}`).toBe(d < reach ? 1 : 0)
        }
      }
    }
  })

  it('a box takes every pixel whose square touches it grown by the margin, edges included, clipped to the shot', () => {
    // Grown by 2: x 8 to 22.5, y 10 to 17; the squares touching it are x 7 to 22, y 9 to 17.
    const m = exclusionMask(30, 30, { ...none, boxes: [[10, 12, 20.5, 15]] }, 1, 2)
    const want = new Set<string>()
    for (let y = 9; y <= 17; y++) for (let x = 7; x <= 22; x++) want.add(`${x},${y}`)
    expect(taken(m, 30)).toEqual(want)
    // Corners given the other way round, and a box past the shot's edges.
    expect(taken(exclusionMask(30, 30, { ...none, boxes: [[20.5, 15, 10, 12]] }, 1, 2), 30)).toEqual(want)
    expect(exclusionMask(30, 30, { ...none, boxes: [[-50, -50, 100, 100]] }, 1, 2).every((v) => v === 1)).toBe(true)
  })
})

describe('backgroundNearCorners: nearest first, up to 64, per quadrant', () => {
  /** The reference: every free pixel of the quadrant, sorted by distance from the corner, then row, then column. */
  /** The reference count: every free pixel of each quadrant. */
  const free = (width: number, height: number, mask: Uint8Array): number[] => {
    const qw = Math.floor(width / 2), qh = Math.floor(height / 2)
    return [[0, 0], [width - qw, 0], [0, height - qh], [width - qw, height - qh]].map(([x0, y0]) => {
      let n = 0
      for (let y = y0; y < y0 + qh; y++) for (let x = x0; x < x0 + qw; x++) n += mask[y * width + x] === 0 ? 1 : 0
      return n
    })
  }
  const brute = (width: number, height: number, mask: Uint8Array, cap: number): Array<Array<[number, number]>> => {
    const qw = Math.floor(width / 2), qh = Math.floor(height / 2)
    return [[false, false], [true, false], [false, true], [true, true]].map(([right, bottom]) => {
      const all: Array<{ d: number; dx: number; dy: number }> = []
      for (let dy = 0; dy < qh; dy++) {
        for (let dx = 0; dx < qw; dx++) {
          const x = right ? width - 1 - dx : dx, y = bottom ? height - 1 - dy : dy
          if (mask[y * width + x] === 0) all.push({ d: Math.hypot(dx, dy), dx, dy })
        }
      }
      all.sort((a, b) => a.d - b.d || a.dy - b.dy || a.dx - b.dx)
      return all.slice(0, cap).map(({ dx, dy }) => [right ? width - 1 - dx : dx, bottom ? height - 1 - dy : dy] as [number, number])
    })
  }

  it('with nothing drawn, the 64 pixels nearest each corner, the corner pixel first', () => {
    const picks = backgroundNearCorners(40, 30, new Uint8Array(40 * 30))
    expect(picks.map((p) => p.pixels.length)).toEqual([BACKGROUND_CAP, BACKGROUND_CAP, BACKGROUND_CAP, BACKGROUND_CAP])
    expect(picks.map((p) => p.pixels[0])).toEqual([[0, 0], [39, 0], [0, 29], [39, 29]])
    expect(picks.map((p) => p.pixels)).toEqual(brute(40, 30, new Uint8Array(40 * 30), BACKGROUND_CAP))
    expect(picks.map((p) => p.available)).toEqual([300, 300, 300, 300]) // the whole 20 x 15 quadrant, before the cap
    // The 64th nearest of an empty quadrant is (2, 8), √68 away (62 pixels are nearer; (8, 2) ties and comes after it).
    expect(picks[0].farthest).toBeCloseTo(Math.hypot(2, 8), 9)
    expect(picks[0].pixels[BACKGROUND_CAP - 1]).toEqual([2, 8])
  })

  it('under random geometry, the same pixels as a brute force over the whole quadrant', () => {
    const r = rng(3)
    for (let n = 0; n < 25; n++) {
      const b: Backdrop = {
        lines: Array.from({ length: 6 }, () => [r() * 90, r() * 70, r() * 90, r() * 70] as [number, number, number, number]),
        discs: Array.from({ length: 20 }, () => [r() * 90, r() * 70, r() * 3] as [number, number, number]),
        boxes: Array.from({ length: 2 }, () => { const x = r() * 90, y = r() * 70; return [x, y, x + r() * 30, y + r() * 30] as [number, number, number, number] }),
        all: false,
      }
      const mask = exclusionMask(90, 70, b, 1, 1 + r() * 3)
      const picks = backgroundNearCorners(90, 70, mask)
      const want = brute(90, 70, mask, BACKGROUND_CAP)
      expect(picks.map((p) => p.pixels)).toEqual(want)
      expect(picks.map((p) => p.available)).toEqual(free(90, 70, mask))
      for (const [i, p] of picks.entries()) {
        const [cx, cy] = [[0, 0], [89, 0], [0, 69], [89, 69]][i]
        const last = want[i][want[i].length - 1]
        expect(p.farthest).toBeCloseTo(last ? Math.hypot(last[0] - cx, last[1] - cy) : 0, 9)
        // No selected pixel is one the geometry touches.
        for (const [x, y] of p.pixels) expect(at(mask, 90, x, y)).toBe(0)
      }
    }
  })

  it('searches past what the geometry covers near the corner, out to the quadrant', () => {
    // A box over the top left 20 x 20 of an 80 x 60 shot (18.5 grown by the margin of 1): its pixels are found past
    // the box, still nearest first.
    const mask = exclusionMask(80, 60, { ...none, boxes: [[0, 0, 18.5, 18.5]] }, 1, 1)
    const [tl] = backgroundNearCorners(80, 60, mask)
    expect(tl.pixels.length).toBe(BACKGROUND_CAP)
    // (20, 0) and (0, 20) are both 20 away: the nearer row comes first.
    expect(tl.pixels.slice(0, 2)).toEqual([[20, 0], [0, 20]])
    expect(tl.pixels).toEqual(brute(80, 60, mask, BACKGROUND_CAP)[0])
    expect(tl.farthest).toBeGreaterThan(20)
  })

  it('a quadrant the geometry covers whole yields nothing there, and so fails the 16-pixel minimum; the other corners are unaffected', () => {
    const mask = exclusionMask(80, 60, { ...none, boxes: [[0, 0, 38.5, 28.5]] }, 1, 1)
    const picks = backgroundNearCorners(80, 60, mask)
    expect(picks[0]).toEqual({ pixels: [], farthest: 0, available: 0 })
    expect(picks[0].pixels.length).toBeLessThan(BACKGROUND_MIN)
    expect(picks.slice(1).map((p) => p.pixels.length)).toEqual([BACKGROUND_CAP, BACKGROUND_CAP, BACKGROUND_CAP])
  })

  it('a quadrant with fewer free pixels than the minimum reports just those', () => {
    // Everything but 15 pixels of the top left quadrant is covered.
    const mask = exclusionMask(80, 60, { ...none, boxes: [[0, 2, 38.5, 28.5]] }, 1, 1)
    for (let x = 0; x < 40; x++) mask[x] = x < 15 ? 0 : 1
    const [tl] = backgroundNearCorners(80, 60, mask)
    expect(tl.pixels).toEqual(Array.from({ length: 15 }, (_, x) => [x, 0]))
    expect(tl.available).toBe(15)
    expect(tl.pixels.length).toBeLessThan(BACKGROUND_MIN)
  })

  it('never reads past its own quadrant, even when the quadrant is empty and the rest is free', () => {
    const mask = new Uint8Array(80 * 60)
    for (let y = 0; y < 30; y++) mask.fill(1, y * 80, y * 80 + 40)
    expect(backgroundNearCorners(80, 60, mask)[0].pixels).toEqual([])
    expect(backgroundNearCorners(80, 60, mask)[0].available).toBe(0)
  })

  it('odd-sized, wide and tall shots: each quadrant is floor(W/2) x floor(H/2) at its own corner, counted before the cap', () => {
    const r = rng(5)
    for (const [w, h] of [[41, 31], [31, 41], [24, 70]]) {
      const mask = new Uint8Array(w * h).map(() => (r() < 0.6 ? 1 : 0))
      const picks = backgroundNearCorners(w, h, mask)
      expect(picks.map((p) => p.available)).toEqual(free(w, h, mask))
      expect(picks.map((p) => p.pixels)).toEqual(brute(w, h, mask, BACKGROUND_CAP))
    }
  })
})

describe('cornerBackground and cornerPatchPixels read a PNG shot', () => {
  /** A PNG of `width` x `height` in `bg`, with the pixels given painted. */
  const shot = (width: number, height: number, bg: [number, number, number], paint: Array<[number, number, [number, number, number]]> = []): Buffer => {
    const png = new PNG({ width, height })
    for (let p = 0; p < width * height; p++) png.data.set([...bg, 255], p * 4)
    for (const [x, y, c] of paint) png.data.set([...c, 255], (y * width + x) * 4)
    return PNG.sync.write(png)
  }

  it("holds each corner's nearest free pixels to the drawn background, and skips what the geometry covers", () => {
    // A star over the top left corner (excluded) and a bright pixel at the bottom right corner (not excluded).
    const buf = shot(60, 40, [0, 0, 1], [[1, 1, [255, 255, 255]], [59, 39, [40, 0, 1]]])
    const { excluded, corners: res } = cornerBackground(buf, { ...none, discs: [[1.5, 1.5, 1]] }, 60, 1, [0, 0, 1])
    // The disc's reach 1 + 1 + √½ round (1.5, 1.5): the pixels whose centres lie within it.
    expect(excluded).toBeCloseTo(excludedShare(exclusionMask(60, 40, { ...none, discs: [[1.5, 1.5, 1]] }, 1, 1)), 12)
    expect(excluded).toBeGreaterThan(0)
    expect(res[0].available).toBe(30 * 20 - Math.round(excluded * 60 * 40)) // the disc lies in the top left quadrant
    expect(res.slice(1).map((c) => c.available)).toEqual([600, 600, 600])
    expect(res.map((c) => c.count)).toEqual([BACKGROUND_CAP, BACKGROUND_CAP, BACKGROUND_CAP, BACKGROUND_CAP])
    expect(res[0].worst?.levels).toBe(0)
    expect(res[3].worst).toEqual({ x: 59, y: 39, rgb: [40, 0, 1], levels: 40 })
  })

  it('maps CSS geometry onto the shot by its width: a canvas 30 CSS pixels wide shot at 60 pixels', () => {
    // The line at CSS y = 2 lands on shot rows 2 to 6 (y = 4, reach 2 + √½): the bright row 4 is skipped.
    const paint: Array<[number, number, [number, number, number]]> = Array.from({ length: 60 }, (_, x) => [x, 4, [200, 200, 200]])
    const { corners: res } = cornerBackground(shot(60, 40, [0, 0, 1], paint), { ...none, lines: [[0, 2, 30, 2]] }, 30, 1, [0, 0, 1])
    expect(res[0].worst?.levels).toBe(0)
    expect(res[0].count).toBe(BACKGROUND_CAP)
  })

  it('a corner the geometry covers whole has nothing to check', () => {
    const res = cornerBackground(shot(60, 40, [0, 0, 1]), { ...none, all: true }, 60, 1, [0, 0, 1])
    expect(res).toEqual({ excluded: 1, corners: [0, 1, 2, 3].map(() => ({ count: 0, available: 0, farthest: 0, worst: null })) })
  })

  it('excludedShare: the share of the pixels taken', () => {
    expect(excludedShare(new Uint8Array([0, 1, 1, 0]))).toBe(0.5)
    expect(excludedShare(new Uint8Array(0))).toBe(0)
  })

  it('cornerPatchPixels gives every pixel of each 8 x 8 corner patch', () => {
    const buf = shot(20, 12, [0, 0, 1], [[19, 11, [250, 250, 250]], [0, 0, [3, 5, 10]]])
    const patches = cornerPatchPixels(buf)
    expect(patches.map((p) => p.length)).toEqual([64, 64, 64, 64])
    expect(patches[0][0]).toEqual([3, 5, 10])
    expect(patches[3][63]).toEqual([250, 250, 250])
    expect(patches[1].every((c) => c.join() === '0,0,1')).toBe(true)
  })
})

describe('cornerVerdict: what the painted check does with a corner it cannot judge (OPENDIFF condition 5)', () => {
  const theme = [0, 0, 1]
  const corner = (count: number, levels: number | null, available = count): CornerBackground =>
    ({ count, available, farthest: count ? 3 : 0, worst: levels === null ? null : { x: 4, y: 5, rgb: [levels, 0, 1], levels } })

  it('fewer than BACKGROUND_MIN free pixels: cannot be judged, a failure that says so (never a pass, never a skip)', () => {
    expect(BACKGROUND_MIN).toBe(16)
    for (const count of [0, 1, BACKGROUND_MIN - 1]) {
      const v = cornerVerdict(corner(count, count ? 0 : null, count * 3), theme, 'corner 2 at 5120x2880')
      expect(v.judged).toBe(false)
      expect(v.pass).toBe(false)
      expect(v.why).toBe(`corner 2 at 5120x2880 cannot be judged: ${count} background pixels free near it (${count * 3} in its quadrant), fewer than 16; the geometry covers it, and covered pixels are never read`)
    }
  })

  it('a quadrant the geometry covers whole (as cornerBackground gives it for a frame that covers all) cannot be judged', () => {
    const shot = new PNG({ width: 20, height: 12 })
    shot.data.fill(0)
    for (let i = 3; i < shot.data.length; i += 4) shot.data[i] = 255
    const { corners } = cornerBackground(PNG.sync.write(shot), { lines: [], discs: [], boxes: [], all: true }, 20, 1, theme)
    expect(corners.map((c, i) => cornerVerdict(c, theme, `corner ${i}`)).map((v) => [v.judged, v.pass])).toEqual([[false, false], [false, false], [false, false], [false, false]])
  })

  it('BACKGROUND_MIN free pixels or more are judged: within CORNER_MAX_LEVELS passes, one level past fails', () => {
    expect(CORNER_MAX_LEVELS).toBe(8)
    const at16 = cornerVerdict(corner(BACKGROUND_MIN, CORNER_MAX_LEVELS), theme, 'corner 0 at 3840x2160')
    expect(at16).toEqual({ judged: true, pass: true, why: 'corner 0 at 3840x2160: 16 background pixels, worst 8 levels from the drawn background 0,0,1 (rgb 8,0,1 at 4,5; at most 8)' })
    const past = cornerVerdict(corner(BACKGROUND_CAP, CORNER_MAX_LEVELS + 1), theme, 'corner 1')
    expect([past.judged, past.pass]).toEqual([true, false])
    expect(past.why).toContain('worst 9 levels')
    expect(cornerVerdict(corner(BACKGROUND_CAP, 0), theme, 'corner 3').pass).toBe(true)
  })
})
