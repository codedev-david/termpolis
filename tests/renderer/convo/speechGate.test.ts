import { describe, it, expect } from 'vitest'
import { createSpeechGate } from '../../../src/renderer/src/lib/convo/speechGate'

describe('speechGate', () => {
  it('a quiet room is not speech and a loud level is', () => {
    const g = createSpeechGate()
    expect(g.push(0.05)).toBe(false)
    expect(g.push(0.9)).toBe(true)
  })
  it('clamps levels below 0, above 1 and not-a-number', () => {
    const g = createSpeechGate()
    expect(g.push(-1)).toBe(false)
    expect(g.push(5)).toBe(true)
    expect(g.push(Number.NaN)).toBe(false)
  })
  it('the floor rises slowly with a louder room and speech does not move it', () => {
    const g = createSpeechGate()
    const f0 = g.floor()
    for (let i = 0; i < 100; i++) g.push(0.25)
    expect(g.floor()).toBeGreaterThan(f0)
    const f1 = g.floor()
    g.push(0.95)
    expect(g.floor()).toBe(f1)
  })
  it('the floor falls quickly when the room goes quiet', () => {
    const g = createSpeechGate()
    for (let i = 0; i < 200; i++) g.push(0.25)
    const high = g.floor()
    for (let i = 0; i < 10; i++) g.push(0)
    expect(g.floor()).toBeLessThan(high / 2)
  })
  it('takes options', () => {
    const g = createSpeechGate({ minLevel: 0.8 })
    expect(g.push(0.7)).toBe(false)
    expect(g.push(0.85)).toBe(true)
  })
})
