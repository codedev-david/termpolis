// 1.65.1: the native launch splash's picture (src/main/launchSplashFrame.ts) must be the page's boot splash in its
// settled state, laid out with the same numbers, so the hand-over at the first paint moves nothing.
import { describe, it, expect } from 'vitest'
import {
  splashLayout, composeSplash, blit, over, erf, BG, LOADING_COLOR, STAGE_W, STAGE_H, PAD, MARK, TAG, RULE_W,
  type Bitmap,
} from '../../src/main/launchSplashFrame'

const px = (f: Bitmap, x: number, y: number): number[] => {
  const i = (y * f.width + x) * 4
  return [f.data[i], f.data[i + 1], f.data[i + 2], f.data[i + 3]]
}
const bgBGRA = [BG & 255, (BG >> 8) & 255, (BG >> 16) & 255, 255]

describe('splashLayout', () => {
  it('fits the 1920 x 1080 stage and centres the column', () => {
    const L = splashLayout(1920, 1080, 1)
    expect(L.scale).toBe(1)
    expect(L.mark.w).toBe(MARK.w)
    expect(L.tag.h).toBe(TAG.h)
    expect(L.rule.w).toBe(RULE_W)
    expect(L.rule.x + L.rule.w / 2).toBe(960)
    expect(L.mark.x + PAD + (MARK.w - 2 * PAD) / 2).toBe(960)
    expect(L.tag.x + PAD + (TAG.w - 2 * PAD) / 2).toBe(960)
    // Column: mark glyphs, rule, tag glyphs, loading line, centred vertically.
    const top = L.mark.y + PAD
    const bottom = L.loading.y + L.loading.h
    expect(top + bottom).toBeCloseTo(1080, 6)
    expect(L.rule.y).toBeGreaterThan(top + (MARK.h - 2 * PAD))
    expect(L.tag.y + PAD).toBeGreaterThan(L.rule.y + L.rule.h)
    expect(L.loading.y).toBeGreaterThan(L.tag.y + TAG.h - PAD)
    expect(L.noteBottom).toBeCloseTo(1080 * 0.88, 6)
  })

  it('scales by the narrower side; CSS px sizes follow the display scale', () => {
    const wide = splashLayout(3000, 1080, 1)
    expect(wide.scale).toBe(1)
    const tall = splashLayout(960, 2000, 1)
    expect(tall.scale).toBe(960 / STAGE_W)
    const L = splashLayout(STAGE_W * 1.5, STAGE_H * 1.5, 1.5)
    expect(L.rule.h).toBe(3)
    expect(L.loadingFontPx).toBe(23)
    expect(L.loadingSpacingPx).toBe(1)
    expect(L.noteFontPx).toBe(21)
    expect(L.noteSide).toBe(24)
    expect(L.loading.h).toBeCloseTo(15 * 1.5 * 1.5, 6)
  })
})

describe('over', () => {
  it('mixes a colour over the background like CSS opacity', () => {
    expect(over(LOADING_COLOR, 0)).toBe(BG)
    expect(over(LOADING_COLOR, 1)).toBe(LOADING_COLOR)
    expect(over(0xffffff, 0.5, 0x000000)).toBe(0x808080)
  })
})

describe('erf', () => {
  it('matches known values to 1e-6', () => {
    expect(erf(0)).toBeCloseTo(0, 6)
    expect(erf(0.5)).toBeCloseTo(0.5204999, 6)
    expect(erf(1)).toBeCloseTo(0.8427008, 6)
    expect(erf(-1)).toBeCloseTo(-0.8427008, 6)
    expect(erf(3)).toBeCloseTo(0.9999779, 6)
  })
})

describe('blit', () => {
  const frame = (): Bitmap => ({ width: 4, height: 3, data: new Uint8Array(4 * 3 * 4).fill(100) })

  it('composites premultiplied pixels over the frame and skips clear ones', () => {
    const f = frame()
    const img: Bitmap = { width: 2, height: 1, data: Uint8Array.from([0, 0, 0, 0, 40, 50, 60, 128]) }
    blit(f, img, 1, 1)
    expect(px(f, 1, 1)).toEqual([100, 100, 100, 100])
    // 40 + 100 * (255 - 128) / 255, rounded.
    const k = (v: number) => v + ((100 * 127 + 127) / 255 | 0)
    expect(px(f, 2, 1)).toEqual([k(40), k(50), k(60), 100])
    expect(px(f, 0, 0)).toEqual([100, 100, 100, 100])
  })

  it('clips at every edge', () => {
    const f = frame()
    const img: Bitmap = { width: 6, height: 5, data: new Uint8Array(6 * 5 * 4).fill(255) }
    blit(f, img, -1, -1)
    for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) expect(px(f, x, y)[0]).toBe(255)
    const g = frame()
    blit(g, { width: 2, height: 2, data: new Uint8Array(16).fill(255) }, 3, 2)
    expect(px(g, 3, 2)[0]).toBe(255)
    expect(px(g, 2, 2)[0]).toBe(100)
  })
})

describe('composeSplash', () => {
  const W = 384, H = 216

  it('is opaque, the background colour at the centre, darkened towards the corners', () => {
    const { frame, layout } = composeSplash(W, H, 1, null, null)
    expect(frame.data.length).toBe(W * H * 4)
    for (let i = 3; i < frame.data.length; i += 4) if (frame.data[i] !== 255) throw new Error(`alpha at ${i}`)
    // Away from the rule and its glow, inside 45 %: the plain background.
    expect(px(frame, W / 2, Math.floor(layout.rule.y + 40))).toEqual(bgBGRA)
    const corner = px(frame, 0, 0)
    expect(corner[2]).toBeLessThan(bgBGRA[2])
    expect(corner[0]).toBeLessThan(bgBGRA[0])
    // Symmetric by quadrant.
    expect(px(frame, W - 1, H - 1)).toEqual(corner)
    expect(px(frame, W - 1, 0)).toEqual(corner)
  })

  it('draws the rule near white in the middle, fading at the ends, with a cyan glow outside it', () => {
    const { frame, layout } = composeSplash(W, H, 1, null, null)
    const y = Math.floor(layout.rule.y + layout.rule.h / 2)
    const mid = px(frame, W / 2, y)
    expect(mid[0]).toBeGreaterThan(240)
    expect(mid[1]).toBeGreaterThan(240)
    expect(mid[2]).toBeGreaterThan(240)
    const left = Math.ceil(layout.rule.x)
    const right = Math.floor(layout.rule.x + layout.rule.w) - 1
    expect(px(frame, left, y)[1]).toBeLessThan(mid[1])
    expect(px(frame, right, y)[1]).toBeLessThan(mid[1])
    // Cyan-ish (blue and green above red) just above the rule.
    const glow = px(frame, W / 2, Math.floor(layout.rule.y) - 2)
    expect(glow[0]).toBeGreaterThan(bgBGRA[0])
    expect(glow[1]).toBeGreaterThan(glow[2])
    // Inside the rule's quarters: cyan side bluer, amber side redder.
    const q1 = px(frame, Math.floor(layout.rule.x + layout.rule.w * 0.3), y)
    const q3 = px(frame, Math.floor(layout.rule.x + layout.rule.w * 0.7), y)
    expect(q1[0]).toBeGreaterThan(q3[0])
    expect(q3[2]).toBeGreaterThan(q1[2])
  })

  it('places the mark and tag images at their layout spots', () => {
    const L = splashLayout(W, H, 1)
    const mark: Bitmap = { width: 2, height: 2, data: new Uint8Array(16).fill(255) }
    const tag: Bitmap = { width: 2, height: 2, data: Uint8Array.from([0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255]) }
    const { frame } = composeSplash(W, H, 1, mark, tag)
    expect(px(frame, Math.round(L.mark.x), Math.round(L.mark.y))).toEqual([255, 255, 255, 255])
    expect(px(frame, Math.round(L.tag.x) + 1, Math.round(L.tag.y) + 1)).toEqual([0, 0, 255, 255])
  })

  it('an odd size fills every pixel', () => {
    const { frame } = composeSplash(101, 57, 1.25, null, null)
    for (let i = 3; i < frame.data.length; i += 4) if (frame.data[i] !== 255) throw new Error(`alpha at ${i}`)
  })
})
