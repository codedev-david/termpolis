// An answer as pieces the voice says one after another. The first piece is one short sentence, so the first word
// comes quickly; later pieces are longer, because the voice makes sound faster than it plays and the next piece is
// ready before the last one ends. Pure.

import { splitSentences } from './g2p'

/** The longest piece, in characters: the voice runs out of steam past this, and a long one delays the next. */
export const FIRST_PIECE_MAX = 110
export const PIECE_LIMITS: readonly number[] = [160, 220]

/** Cuts a sentence that is longer than `max` at a comma, colon or semicolon, else at a space, else hard. */
function cutLong(sentence: string, max: number): string[] {
  const out: string[] = []
  let rest = sentence
  while (rest.length > max) {
    const window = rest.slice(0, max)
    let at = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '))
    if (at < max / 3) at = window.lastIndexOf(' ')
    if (at < 1) at = max
    else at += 1
    out.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  if (rest) out.push(rest)
  return out
}

/** Normalised text as pieces: [one short sentence][up to 160 chars][up to 220 chars]... Empty text gives none. */
export function splitPieces(text: string): string[] {
  const sentences = splitSentences(text)
  const pieces: string[] = []
  let current = ''
  const limit = (): number => (pieces.length === 0 ? FIRST_PIECE_MAX : PIECE_LIMITS[Math.min(pieces.length - 1, PIECE_LIMITS.length - 1)])
  for (const s of sentences) {
    for (const part of cutLong(s, limit())) {
      if (current && (pieces.length === 0 || current.length + 1 + part.length > limit())) {
        pieces.push(current)
        current = part
      } else {
        current = current ? current + ' ' + part : part
      }
    }
  }
  if (current) pieces.push(current)
  return pieces
}
