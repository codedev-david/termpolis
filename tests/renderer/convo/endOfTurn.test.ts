import { describe, it, expect } from 'vitest'
import { createEndOfTurn, DEFAULT_END_OF_TURN } from '../../../src/renderer/src/lib/convo/endOfTurn'

/** Runs levels every 50 ms from t=0 and returns the first signal with its time. */
function run(levels: number[], opts = {}): { sig: string; at: number } {
  const e = createEndOfTurn(opts)
  for (let i = 0; i < levels.length; i++) {
    const s = e.push(levels[i], i * 50)
    if (s !== 'none') return { sig: s, at: i * 50 }
  }
  return { sig: 'none', at: -1 }
}
const speech = (ms: number): number[] => new Array(ms / 50).fill(0.8)
const quiet = (ms: number): number[] => new Array(ms / 50).fill(0.01)

describe('endOfTurn', () => {
  it('ends a turn 900 ms after the person stops, with no button', () => {
    const r = run([...quiet(300), ...speech(1500), ...quiet(2000)])
    expect(r.sig).toBe('end')
    const lastSpeech = 300 + 1500 - 50
    expect(r.at - lastSpeech).toBeGreaterThanOrEqual(DEFAULT_END_OF_TURN.silenceMs)
    expect(r.at - lastSpeech).toBeLessThan(DEFAULT_END_OF_TURN.silenceMs + 100)
  })
  it('a short pause inside a sentence does not end it', () => {
    expect(run([...speech(1000), ...quiet(500), ...speech(1000), ...quiet(300)]).sig).toBe('none')
  })
  it('a click shorter than the minimum is not a question', () => {
    const r = run([...speech(100), ...quiet(9000)])
    expect(r.sig).toBe('no-speech')
    expect(r.at).toBeGreaterThanOrEqual(DEFAULT_END_OF_TURN.noSpeechMs)
  })
  it('gives up when nothing is said', () => {
    expect(run(quiet(9000)).sig).toBe('no-speech')
  })
  it('a turn longer than the maximum ends as too long', () => {
    expect(run(speech(3000), { maxMs: 2000 }).sig).toBe('too-long')
    expect(run(quiet(3000), { maxMs: 2000, noSpeechMs: 99999 }).sig).toBe('no-speech')
  })
  it('a signal comes once; after it everything is none, and heardSpeech says what was heard', () => {
    const e = createEndOfTurn()
    let t = 0
    for (; t < 1000; t += 50) e.push(0.8, t)
    expect(e.heardSpeech()).toBe(true)
    let ended = 0
    for (; t < 4000; t += 50) if (e.push(0.01, t) === 'end') ended++
    expect(ended).toBe(1)
    expect(e.push(0.8, t)).toBe('none')
  })
  it('a clock that goes backwards adds no speech', () => {
    const e = createEndOfTurn()
    e.push(0.8, 1000)
    e.push(0.8, 900)
    expect(e.heardSpeech()).toBe(false)
  })
})
