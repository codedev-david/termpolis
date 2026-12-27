import type { ChunkQueue } from './chunkQueue'

/**
 * How much output a pane holds back while the user has text selected (1.54.5).
 *
 * Output that scrolls or trims the buffer under a selection drops it, so while a selection is active the
 * pane keeps the output instead of writing it, and writes it when the selection is gone. The hold used to
 * be one string capped at 1,000,000 chars, and the first key typed after the selection ended released ALL
 * of it, in front of that key's echo: sixteen throttle ticks of 64 KB, 0.3 to 1.6 s, plus xterm's parse.
 * The cap is now 256 KB, which the throttle drains in four ticks. The price: a very heavy burst lets go of
 * the selection sooner (the hold writes what it has when it would pass the cap). The old cap is kept for
 * the kill switch (localStorage 'termpolis.outputChunks' = '0').
 */
export const HOLD_CAP_CHARS = 4 * 65_536
export const HOLD_CAP_LEGACY_CHARS = 1_000_000

/**
 * The longest output waits behind a selection the user has stopped changing. The end of a selection is not
 * always told: a word picked by a double-click, a search hit, a select-all or a Mac's right-click stays
 * selected in xterm however far its text has scrolled away, and a drag whose text scrolled off is dropped
 * with no event. Without a limit the last of the output waited for a click or a key, and the terminal stood
 * still mid-line. Long enough to select, read and copy.
 */
export const HOLD_MAX_MS = 15_000

/**
 * Hold `data` behind a selection, or tell the caller what to write instead.
 *
 * Returns the text to write NOW, in order, or '' when everything was held. The hold never keeps more than
 * `cap` chars: a chunk that would take it past the cap lets go of what is already held first (the caller
 * writes that, ahead of anything newer), then is held itself when it fits, or goes out with it when it is
 * bigger than the cap on its own (holding it would not protect anything and would only delay it).
 */
export function holdOutput(held: ChunkQueue, data: string, cap: number): string {
  if (held.length + data.length <= cap) {
    held.push(data)
    return ''
  }
  const out = held.takeAll()
  if (data.length > cap) return out + data
  held.push(data)
  return out
}

/**
 * The 1.54.4 rule, for the kill switch: append, and once the hold is OVER the cap write all of it, the
 * chunk that took it over included, and keep nothing. (The new rule above keeps that chunk held instead,
 * so the hold never exceeds its cap.)
 */
export function holdOutputLegacy(held: ChunkQueue, data: string, cap: number): string {
  held.push(data)
  return held.length > cap ? held.takeAll() : ''
}
