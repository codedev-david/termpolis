import { describe, it, expect } from 'vitest'
import { createBargeIn, BARGE_IN_BUDGET_MS, BARGE_IN_FRAME_MS, DEFAULT_BARGE_IN } from '../../../src/renderer/src/lib/convo/bargeIn'

describe('bargeIn detector', () => {
  it('fires on the third speech-like frame in a row, inside the 150 ms budget', () => {
    const d = createBargeIn()
    const fired: number[] = []
    // Frames are 30 ms apart; the person's first word is at t = 0 (the first frame that holds it).
    for (let i = 0; i < 6; i++) if (d.push(0.9)) fired.push(i * BARGE_IN_FRAME_MS)
    expect(fired[0]).toBe((DEFAULT_BARGE_IN.frames - 1) * BARGE_IN_FRAME_MS)
    expect(fired[0] + BARGE_IN_FRAME_MS).toBeLessThanOrEqual(BARGE_IN_BUDGET_MS)
  })
  it('one loud frame (a door) or two in a row does not', () => {
    const d = createBargeIn()
    expect([d.push(0.9), d.push(0.01), d.push(0.9), d.push(0.9), d.push(0.01)]).toEqual([false, false, false, false, false])
  })
  it('the speaker\'s own quiet echo does not', () => {
    const d = createBargeIn()
    for (let i = 0; i < 100; i++) expect(d.push(0.35)).toBe(false)
  })
  it('options set the frame count', () => {
    const d = createBargeIn({ frames: 1 })
    expect(d.push(0.9)).toBe(true)
  })
})
