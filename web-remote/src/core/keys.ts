/** What goes to the desktop for typed and pasted text. */

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'

/** Every control character that is not a line break or a tab: C0 (which includes
 *  ESC, so no escape sequence survives), DEL and C1 (0x80-0x9f, which some
 *  terminals read as the one-byte form of an escape sequence). Line breaks are
 *  handled before this runs. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g

/** Pasted text, as a terminal wants it. Several lines go as a bracketed paste so
 *  a raw-mode program reads them as one block rather than as that many Enter
 *  presses (the same reason the phone and the desktop wrap them). One line goes
 *  as it is. Line breaks become CR, which is what Enter sends. No Enter is added
 *  at the end: pasting is not submitting.
 *
 *  Pasted text comes from a page or a document the person did not write, so it is
 *  cleaned first: ESC and every other control character except a line break and a
 *  tab is dropped. Without that, a pasted ESC [ 2 0 1 ~ would end the bracketed
 *  paste early and the rest would arrive as typed commands. Nothing that survives
 *  can be an escape sequence, so the end marker cannot be rebuilt either. */
export function pasteData(text: string): string {
  const body = text.replace(/\r\n|\r|\n/g, '\n').replace(CONTROL_CHARS, '').replace(/\n/g, '\r')
  return body.includes('\r') ? PASTE_START + body + PASTE_END : body
}

/** Splits `text` into pieces of at most `max` UTF-16 units without cutting a
 *  surrogate pair in two. */
export function splitForWire(text: string, max: number): string[] {
  const pieces: string[] = []
  let at = 0
  while (at < text.length) {
    let end = Math.min(text.length, at + max)
    if (end < text.length && end > at + 1) {
      const code = text.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    pieces.push(text.slice(at, end))
    at = end
  }
  return pieces
}

export interface KeyBatcherDeps {
  send(text: string): void
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
}

/** The relay cuts a client that sends more than 20 frames a second (burst 40),
 *  and that cut is final. Every key press is its own write on the wire, so keys
 *  are gathered: the first goes out at once, anything typed inside the next
 *  interval waits and leaves together. At 60 ms that is under 17 frames a second
 *  however fast the keys come, and a long paste leaves one piece per interval. */
export const SEND_INTERVAL_MS = 60
export const MAX_PIECE_CHARS = 8000

export class KeyBatcher {
  private pending = ''
  private lastSent = Number.NEGATIVE_INFINITY
  private timer: unknown = null

  constructor(private readonly deps: KeyBatcherDeps) {}

  push(data: string): void {
    this.pending += data
    this.pump()
  }

  /** Drops whatever is waiting (the connection went away: the person must retype). */
  clear(): void {
    this.pending = ''
    if (this.timer !== null) this.deps.clearTimer(this.timer)
    this.timer = null
  }

  private pump(): void {
    if (this.timer !== null || this.pending === '') return
    const wait = this.lastSent + SEND_INTERVAL_MS - this.deps.now()
    if (wait > 0) {
      this.schedule(wait)
      return
    }
    const piece = splitForWire(this.pending, MAX_PIECE_CHARS)[0] as string
    this.pending = this.pending.slice(piece.length)
    this.lastSent = this.deps.now()
    this.deps.send(piece)
    if (this.pending !== '') this.schedule(SEND_INTERVAL_MS)
  }

  private schedule(ms: number): void {
    this.timer = this.deps.setTimer(() => {
      this.timer = null
      this.pump()
    }, ms)
  }
}
