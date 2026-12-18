// The Voice port of the conversation: { speak(text), stop(), onSpeakingChange }. It reads with the natural voice (bundled,
// on this computer) when that is ready, and with the browser's speechSynthesis otherwise, exactly as the ask bar does:
// in pieces (an engine cuts a long utterance off, or never ends it) with a watchdog per piece, and a generation count so an
// end event from an older reading changes nothing.

export interface Voice {
  /** Reads `text` aloud; stops any reading before it. Does nothing when there is no voice or nothing to say. */
  speak(text: string): void
  /** Stops the reading at once. */
  stop(): void
  /** `cb(true)` as a reading starts, `cb(false)` as it ends or is stopped. Returns the unsubscribe. */
  onSpeakingChange(cb: (speaking: boolean) => void): () => void
}

/** The longest stretch read as one utterance: engines cut a long one off part way, or never end it (T6). */
export const SPOKEN_PIECE_CHARS = 220

/** The spoken line in pieces of at most SPOKEN_PIECE_CHARS: broken after a sentence where it can be, between
 *  words where it cannot, and inside a word (a path, a hash) only when the word alone is longer than a piece. */
export const speechPieces = (line: string): string[] => {
  const out: string[] = []
  let cur = ''
  const add = (piece: string): void => {
    if (cur === '') cur = piece
    else if (cur.length + 1 + piece.length <= SPOKEN_PIECE_CHARS) cur += ' ' + piece
    else { out.push(cur); cur = piece }
  }
  // A sentence ends at . ! or ? and a space, or at a CJK 。！？, which has no space after it.
  for (const sentence of line.split(/(?<=[.!?]) |(?<=[。！？])/)) {
    if (sentence.length <= SPOKEN_PIECE_CHARS) { add(sentence); continue }
    for (const word of sentence.split(' ')) {
      for (let i = 0; i < word.length;) {
        let end = Math.min(i + SPOKEN_PIECE_CHARS, word.length)
        // Never between the two halves of an emoji or a rare CJK character: the cut moves back one.
        const last = word.charCodeAt(end - 1)
        if (end < word.length && last >= 0xd800 && last <= 0xdbff) end--
        add(word.slice(i, end))
        i = end
      }
    }
  }
  if (cur !== '') out.push(cur)
  return out
}

/** A character read as a syllable or more of its own: CJK, kana, Hangul and their full-width punctuation. */
const WIDE_CHAR = /[ᄀ-ᇿ⺀-鿿가-힯豈-﫿︰-﹏＀-￯]|[\ud840-\ud87f][\udc00-\udfff]/
/** A letter, a digit or a space: anything else (a path's slash or dot, an underscore) is read out as a word. */
const PLAIN_CHAR = /[\p{L}\p{N}\s]/u

/** How long a piece may take before it is given up on (T6): the longer of two estimates, each about twice a slow pace,
 *  plus 5 s for the engine to start, which is also the floor. By words, 800 ms a word; by characters, 500 ms for a wide
 *  one, 400 ms for a symbol and 120 ms for any other, so CJK text and a run of paths, with few spaces, get their time. */
export const pieceBudget = (piece: string): number => {
  let byChars = 0
  for (const ch of piece) byChars += WIDE_CHAR.test(ch) ? 500 : PLAIN_CHAR.test(ch) ? 120 : 400
  return Math.max(piece.split(' ').length * 800, byChars) + 5000
}

/** The part of the natural voice (lib/voice/naturalVoice) this reads with. */
export interface NaturalReader {
  isNaturalVoiceReady(): boolean
  prepare(): Promise<boolean>
  speak(text: string, options: { onEnd: () => void }): Promise<boolean>
  stop(): void
}

/**
 * The speech engines as a Voice. `synth()` and `natural()` are read at each call, so a missing engine is noticed late, never
 * at import. The natural voice reads when it is ready (and is made ready for the next time when it is not); the system voice
 * reads when it is not, and when the natural one cannot read this answer.
 */
export function createSpeechVoice(
  synth: () => SpeechSynthesis | undefined = () => (typeof window === 'undefined' ? undefined : window.speechSynthesis),
  natural: () => NaturalReader | undefined = () => undefined
): Voice {
  const listeners = new Set<(s: boolean) => void>()
  let speaking = false
  /** The reading under way: a stop moves it on first, so an end event from an older reading changes nothing. */
  let gen = 0
  let watchdog: ReturnType<typeof setTimeout> | null = null
  const set = (s: boolean): void => {
    if (speaking === s) return
    speaking = s
    for (const cb of [...listeners]) cb(s)
  }
  const stop = (): void => {
    gen++
    if (watchdog !== null) clearTimeout(watchdog)
    watchdog = null
    synth()?.cancel()
    natural()?.stop()
    set(false)
  }
  return {
    stop,
    onSpeakingChange(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    speak(text) {
      const s = synth()
      const nv = natural()
      const ready = nv?.isNaturalVoiceReady() === true
      if (nv && !ready) void nv.prepare()
      if (!s && !ready) return
      const pieces = speechPieces(text)
      if (pieces.length === 0) return
      // A new reading ends the one before it quietly: the engines are told, the listeners hear one change at the end.
      if (speaking) { gen++; if (watchdog !== null) clearTimeout(watchdog); watchdog = null; s?.cancel(); nv?.stop() }
      const mine = ++gen
      /** Ends this reading, unless a newer one (or a stop) has taken over. */
      const end = (): void => { if (gen === mine) stop() }
      /** The system voice reads the pieces one after another. */
      const readWithSystem = (engine: SpeechSynthesis): void => {
        let at = -1
        const say = (i: number): void => {
          if (gen !== mine || i !== at + 1) return
          at = i
          if (watchdog !== null) clearTimeout(watchdog)
          watchdog = null
          if (i === pieces.length) { set(false); return }
          try {
            // A missing voice or a busy engine throws here; the answer then stays on show unread.
            const u = new SpeechSynthesisUtterance(pieces[i])
            u.onend = () => say(i + 1)
            u.onerror = end
            watchdog = setTimeout(end, pieceBudget(pieces[i]))
            engine.speak(u)
          } catch {
            end()
          }
        }
        say(0)
      }
      set(true)
      if (!ready) { readWithSystem(s as SpeechSynthesis); return }
      void (nv as NaturalReader).speak(text, { onEnd: () => { if (gen === mine) set(false) } }).then((ok) => {
        // Stopped or replaced while the first words were on their way: nothing more to do.
        if (ok || gen !== mine) return
        if (s) readWithSystem(s)
        else end()
      })
    }
  }
}
