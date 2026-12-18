import { describe, it, expect } from 'vitest'
import { convoNext, CONVO_PHASES, CONVO_EVENT_TYPES, CONVO_TIMEOUTS, CONVO_LABELS, micOpenIn, type ConvoEvent, type ConvoPhase } from '../../../src/renderer/src/lib/convo/convoMachine'

const events: ConvoEvent[] = [
  { type: 'START' }, { type: 'TYPED' }, { type: 'SPEECH_END' },
  { type: 'ANSWER', spoken: true }, { type: 'ANSWER', spoken: false }, { type: 'ANSWER_FAILED' },
  { type: 'SPOKEN_DONE', handsFree: true }, { type: 'SPOKEN_DONE', handsFree: false },
  { type: 'BARGE_IN' }, { type: 'TIMEOUT' }, { type: 'STOP' }
]
const key = (e: ConvoEvent): string => (e.type === 'ANSWER' ? `ANSWER(${e.spoken})` : e.type === 'SPOKEN_DONE' ? `SPOKEN_DONE(${e.handsFree})` : e.type)

// The whole table, written out: any move not listed here must leave the phase as it was (STOP always goes idle).
const moves: Record<ConvoPhase, Record<string, ConvoPhase>> = {
  idle: { START: 'listening', TYPED: 'thinking' },
  listening: { SPEECH_END: 'thinking', TYPED: 'thinking', TIMEOUT: 'idle' },
  thinking: { 'ANSWER(true)': 'speaking', 'ANSWER(false)': 'idle', ANSWER_FAILED: 'idle', TIMEOUT: 'idle', BARGE_IN: 'listening', TYPED: 'thinking' },
  speaking: { 'SPOKEN_DONE(true)': 'listening', 'SPOKEN_DONE(false)': 'idle', BARGE_IN: 'listening', TYPED: 'thinking', TIMEOUT: 'idle', ANSWER_FAILED: 'idle' }
}

describe('convoNext, every phase against every event', () => {
  it('lists every phase and event type', () => {
    expect(CONVO_PHASES).toEqual(['idle', 'listening', 'thinking', 'speaking'])
    expect(new Set(events.map((e) => e.type))).toEqual(new Set(CONVO_EVENT_TYPES))
  })
  for (const phase of CONVO_PHASES) {
    for (const ev of events) {
      const want: ConvoPhase = ev.type === 'STOP' ? 'idle' : (moves[phase][key(ev)] ?? phase)
      it(`${phase} + ${key(ev)} -> ${want}`, () => {
        expect(convoNext(phase, ev)).toBe(want)
      })
    }
  }
  it('STOP is the hard off switch from anywhere', () => {
    for (const p of CONVO_PHASES) expect(convoNext(p, { type: 'STOP' })).toBe('idle')
  })
  it('a spoken-answer loop by voice comes round to listening again', () => {
    let p: ConvoPhase = 'idle'
    for (const ev of [{ type: 'START' }, { type: 'SPEECH_END' }, { type: 'ANSWER', spoken: true }, { type: 'SPOKEN_DONE', handsFree: true }] as ConvoEvent[]) p = convoNext(p, ev)
    expect(p).toBe('listening')
  })
  it('a typed question never opens the mic: it ends in idle', () => {
    let p: ConvoPhase = 'idle'
    const seen: ConvoPhase[] = []
    for (const ev of [{ type: 'TYPED' }, { type: 'ANSWER', spoken: true }, { type: 'SPOKEN_DONE', handsFree: false }] as ConvoEvent[]) { p = convoNext(p, ev); seen.push(p) }
    expect(seen).toEqual(['thinking', 'speaking', 'idle'])
  })
})

describe('convo timeouts, labels and the mic light', () => {
  it('idle waits for nothing and every other phase has a limit', () => {
    expect(CONVO_TIMEOUTS.idle).toBe(0)
    for (const p of CONVO_PHASES.filter((x) => x !== 'idle')) expect(CONVO_TIMEOUTS[p]).toBeGreaterThan(0)
  })
  it('names each active phase in plain words, and idle in none', () => {
    expect(CONVO_LABELS.idle).toBe('')
    expect(CONVO_LABELS.listening).toBe('Listening')
    expect(CONVO_LABELS.speaking).toContain('Talk to interrupt')
  })
  it('the mic is open only while listening and speaking', () => {
    expect(CONVO_PHASES.filter(micOpenIn)).toEqual(['listening', 'speaking'])
  })
})
