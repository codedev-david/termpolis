// answerFallback — main's fallback for the answer host (src/main/answerFallback.ts): the host's own handler over
// in-process models (code loaded with main, models made on first use), every paced piece waiting for a round.
import { describe, it, expect, vi, afterAll } from 'vitest'
import type { AnswerHostReply } from '../../src/main/answerHost'

const pace = vi.hoisted(() => ({ calls: [] as boolean[] }))
vi.mock('../../src/main/answerPace', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/answerPace')>()
  return { ...real, setPaceYieldAlways: (on: boolean) => { pace.calls.push(on); real.setPaceYieldAlways(on) } }
})

const { inProcessAnswers } = await import('../../src/main/answerFallback')
const { setPaceYieldAlways } = await import('../../src/main/answerPace')

afterAll(() => { setPaceYieldAlways(false) })

describe('inProcessAnswers', () => {
  it('makes a handler whose models answer in main, and turns on yield-always pacing first', async () => {
    const replies: AnswerHostReply[] = []
    expect(pace.calls).toEqual([])
    const h = await inProcessAnswers((r) => replies.push(r))
    expect(pace.calls).toEqual([true])
    h.handle({ kind: 'open', key: 7, cols: 80, rows: 24 })
    h.handle({ kind: 'data', items: [[7, 'ab\x1b[6n\x1b[c']] })
    await h.flushed()
    expect(replies).toEqual([
      { kind: 'answer', key: 7, data: '\x1b[1;3R' },
      { kind: 'answer', key: 7, data: '\x1b[?1;2c' },
    ])
    expect(h.size).toBe(1)
    h.handle({ kind: 'close', key: 7 })
    expect(h.size).toBe(0)
  })
})
