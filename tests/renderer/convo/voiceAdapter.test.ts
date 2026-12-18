import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createSpeechVoice, speechPieces, pieceBudget, SPOKEN_PIECE_CHARS } from '../../../src/renderer/src/lib/convo/voiceAdapter'

class Utt { onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(public text: string) {} }
function engine() {
  const spoken: Utt[] = []
  const synth = { speak: vi.fn((u: Utt) => { spoken.push(u) }), cancel: vi.fn() }
  return { synth: synth as unknown as SpeechSynthesis, spoken, cancel: synth.cancel, speak: synth.speak }
}
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('SpeechSynthesisUtterance', Utt) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('speechPieces and pieceBudget', () => {
  it('keeps a short line whole and breaks a long one after sentences, words, then inside a word', () => {
    expect(speechPieces('Hello there.')).toEqual(['Hello there.'])
    expect(speechPieces('')).toEqual([])
    const sentences = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i} of the answer.`).join(' ')
    const p = speechPieces(sentences)
    expect(p.length).toBeGreaterThan(1)
    expect(p.every((x) => x.length <= SPOKEN_PIECE_CHARS)).toBe(true)
    expect(p.join(' ')).toBe(sentences)
    const words = speechPieces('word '.repeat(100).trim())
    expect(words.every((x) => x.length <= SPOKEN_PIECE_CHARS)).toBe(true)
    const long = speechPieces('x'.repeat(500))
    expect(long.map((x) => x.length)).toEqual([220, 220, 60])
    expect(speechPieces('a。' + 'b'.repeat(10))).toEqual(['a。 ' + 'b'.repeat(10)])
  })
  it('never cuts an emoji in half', () => {
    const s = 'a'.repeat(219) + '😀' + 'b'.repeat(10)
    const p = speechPieces(s)
    expect(p[0]).toBe('a'.repeat(219))
    expect(p.join('')).toContain('😀')
  })
  it('gives longer pieces longer budgets, with a 5 s floor', () => {
    expect(pieceBudget('hi')).toBe(5800)
    expect(pieceBudget('日本語のテキスト')).toBeGreaterThan(pieceBudget('abc'))
    expect(pieceBudget('/a/b/c/d')).toBeGreaterThan(5000)
  })
})

describe('createSpeechVoice', () => {
  it('does nothing without an engine or without words', () => {
    const v = createSpeechVoice(() => undefined)
    const cb = vi.fn(); v.onSpeakingChange(cb)
    v.speak('hello'); v.stop()
    expect(cb).not.toHaveBeenCalled()
    const e = engine()
    createSpeechVoice(() => e.synth).speak('')
    expect(e.speak).not.toHaveBeenCalled()
  })
  it('speaks in pieces, reports speaking on and off, and the end event moves on', () => {
    const e = engine()
    const v = createSpeechVoice(() => e.synth)
    const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
    const text = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i} of the answer.`).join(' ')
    v.speak(text)
    expect(seen).toEqual([true])
    expect(e.spoken).toHaveLength(1)
    let i = 0
    while (e.spoken[i]) { e.spoken[i].onend?.(); i++ }
    expect(e.spoken.length).toBeGreaterThan(1)
    expect(seen).toEqual([true, false])
  })
  it('stop() is immediate, cancels the engine and reports once; an old end event changes nothing', () => {
    const e = engine(); const v = createSpeechVoice(() => e.synth)
    const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
    v.speak('Hello. ' + 'More words here. '.repeat(30))
    const u = e.spoken[0]
    v.stop()
    expect(e.cancel).toHaveBeenCalled()
    expect(seen).toEqual([true, false])
    u.onend?.()
    expect(e.spoken).toHaveLength(1)
    v.stop()
    expect(seen).toEqual([true, false])
  })
  it('a new reading replaces the one before without a blip of silence', () => {
    const e = engine(); const v = createSpeechVoice(() => e.synth)
    const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
    v.speak('First.'); v.speak('Second.')
    expect(seen).toEqual([true])
    expect(e.spoken.map((u) => u.text)).toEqual(['First.', 'Second.'])
    e.spoken[0].onend?.()
    expect(e.spoken).toHaveLength(2)
  })
  it('a watchdog ends a piece the engine never finishes; an error ends it too', () => {
    const e = engine(); const v = createSpeechVoice(() => e.synth)
    const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
    v.speak('Hello there.')
    vi.advanceTimersByTime(pieceBudget('Hello there.') + 10)
    expect(seen).toEqual([true, false])
    v.speak('Again.')
    e.spoken[1].onerror?.()
    expect(seen).toEqual([true, false, true, false])
  })
  it('an error from a reading that a newer one replaced ends nothing', () => {
    const e = engine(); const v = createSpeechVoice(() => e.synth)
    const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
    v.speak('One.')
    v.speak('Two.')
    e.spoken[0].onerror?.()
    expect(seen).toEqual([true])
  })
  it('an engine that throws ends the reading', () => {
    const e = engine(); e.speak.mockImplementation(() => { throw new Error('busy') })
    const v = createSpeechVoice(() => e.synth)
    const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
    v.speak('Hello.')
    expect(seen).toEqual([true, false])
  })
  it('unsubscribe works', () => {
    const e = engine(); const v = createSpeechVoice(() => e.synth)
    const cb = vi.fn(); const off = v.onSpeakingChange(cb); off()
    v.speak('Hi.')
    expect(cb).not.toHaveBeenCalled()
  })
  it('reads window.speechSynthesis by default', () => {
    const e = engine()
    vi.stubGlobal('speechSynthesis', e.synth)
    Object.defineProperty(window, 'speechSynthesis', { value: e.synth, configurable: true })
    createSpeechVoice().speak('Hi.')
    expect(e.speak).toHaveBeenCalled()
  })

  describe('with the natural voice', () => {
    const natural = (ready: boolean, took = true) => {
      let onEnd: (() => void) | null = null
      const n = {
        isNaturalVoiceReady: vi.fn(() => ready),
        prepare: vi.fn(async () => true),
        speak: vi.fn(async (_t: string, o: { onEnd: () => void }) => { onEnd = o.onEnd; return took }),
        stop: vi.fn(),
      }
      return { n, end: () => onEnd?.() }
    }
    it('reads with it when it is ready, and the system voice stays quiet', async () => {
      const e = engine(); const { n, end } = natural(true)
      const v = createSpeechVoice(() => e.synth, () => n)
      const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
      v.speak('Hello there.')
      await vi.advanceTimersByTimeAsync(0)
      expect(n.speak).toHaveBeenCalledWith('Hello there.', expect.anything())
      expect(e.speak).not.toHaveBeenCalled()
      expect(seen).toEqual([true])
      end()
      expect(seen).toEqual([true, false])
    })
    it('a stop stops it too; an end that comes after a newer reading changes nothing', async () => {
      const e = engine(); const { n, end } = natural(true)
      const v = createSpeechVoice(() => e.synth, () => n)
      const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
      v.speak('One.')
      await vi.advanceTimersByTimeAsync(0)
      v.speak('Two.')
      await vi.advanceTimersByTimeAsync(0)
      expect(n.stop).toHaveBeenCalled()
      end()
      v.stop()
      expect(n.stop.mock.calls.length).toBeGreaterThan(1)
      expect(seen).toEqual([true, false])
    })
    it('an end from a reading that a stop already replaced does nothing', async () => {
      const e = engine(); const first = natural(true)
      const v = createSpeechVoice(() => e.synth, () => first.n)
      const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
      v.speak('One.')
      await vi.advanceTimersByTimeAsync(0)
      v.stop()
      first.end()
      expect(seen).toEqual([true, false])
    })
    it('not ready yet: the system voice reads now and the natural one is made ready for the next time', () => {
      const e = engine(); const { n } = natural(false)
      createSpeechVoice(() => e.synth, () => n).speak('Hi.')
      expect(n.prepare).toHaveBeenCalledTimes(1)
      expect(n.speak).not.toHaveBeenCalled()
      expect(e.speak).toHaveBeenCalled()
    })
    it('ready but unable to read this answer: the system voice reads it', async () => {
      const e = engine(); const { n } = natural(true, false)
      createSpeechVoice(() => e.synth, () => n).speak('Hi.')
      await vi.advanceTimersByTimeAsync(0)
      expect(e.speak).toHaveBeenCalled()
    })
    it('ready but unable to read it, and no system voice: the reading ends', async () => {
      const { n } = natural(true, false)
      const v = createSpeechVoice(() => undefined, () => n)
      const seen: boolean[] = []; v.onSpeakingChange((s) => seen.push(s))
      v.speak('Hi.')
      await vi.advanceTimersByTimeAsync(0)
      expect(seen).toEqual([true, false])
    })
    it('stopped while its first words were on their way: the system voice does not take over', async () => {
      const e = engine(); const { n } = natural(true, false)
      const v = createSpeechVoice(() => e.synth, () => n)
      v.speak('Hi.')
      v.stop()
      await vi.advanceTimersByTimeAsync(0)
      expect(e.speak).not.toHaveBeenCalled()
    })
    it('a second reading replaces the first when only the natural voice is present', async () => {
      const { n } = natural(true)
      const v = createSpeechVoice(() => undefined, () => n)
      v.speak('One.'); await vi.advanceTimersByTimeAsync(0)
      v.speak('Two.'); await vi.advanceTimersByTimeAsync(0)
      expect(n.speak).toHaveBeenCalledTimes(2)
      expect(n.stop).toHaveBeenCalled()
    })
    it('with no window at all there is no system voice', () => {
      vi.stubGlobal('window', undefined)
      const v = createSpeechVoice()
      const cb = vi.fn(); v.onSpeakingChange(cb)
      v.speak('Hi.')
      expect(cb).not.toHaveBeenCalled()
    })
    it('neither voice present: nothing is read', () => {
      const { n } = natural(false)
      const v = createSpeechVoice(() => undefined, () => n)
      const cb = vi.fn(); v.onSpeakingChange(cb)
      v.speak('Hi.')
      expect(cb).not.toHaveBeenCalled()
    })
  })
})
