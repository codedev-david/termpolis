import type { OutputChunk } from './wire'

/** What the desktop sends for a terminal is NOT a raw byte stream: it is the
 *  screen's text already flattened, with colour and style kept as SGR escape
 *  sequences, newline-separated, plus markers where output was lost and
 *  "replace from here" edits where the desktop redrew a line (a status line that
 *  ticks in place) instead of adding to it. The phone renders that into a
 *  scrolling list. xterm.js is a real terminal emulator, so this module keeps the
 *  same model as the phone and turns it into two operations the view can apply:
 *  write more text, or clear and write the whole thing again.
 *
 *  There is no cursor addressing and no alternate screen in this text. Keeping it
 *  that way, rather than pretending to be a TTY, is deliberate: it is the same
 *  stream the phone shows, so what the two clients display cannot drift apart. */

export const MAX_OUTPUT_CHARS = 200_000

/** A rewrite as a change to what is already on screen: go back `rewind` line
 *  breaks from the end of the old text (to the start of the line the change
 *  begins on), erase from there down, and write `text`. Each line the desktop
 *  sends opens and closes its own colour runs, so starting at a line start needs
 *  no colour state from above it. */
export interface TailEdit {
  rewind: number
  text: string
}

/** `text` on a rewrite is the whole held text, for a view that has to start over;
 *  `tail` is the same change as an edit of the end, or null when it starts on the
 *  first line held and only starting over will do. */
export type OutputOp = { kind: 'append'; text: string } | { kind: 'rewrite'; text: string; tail: TailEdit | null }

function countNewlines(text: string): number {
  let n = 0
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n += 1
  return n
}

/** Newlines for a terminal emulator: a bare LF moves down without returning, so
 *  every LF needs a CR in front of it. `afterCr` says the previous piece ended in
 *  a CR, so a LF at the start of this one already has its partner. */
export function toCrlf(text: string, afterCr: boolean): string {
  if (text === '') return ''
  const lead = afterCr && text.charCodeAt(0) === 10 ? 1 : 0
  return text.slice(0, lead) + text.slice(lead).replace(/\r?\n/g, '\r\n')
}

/** One terminal's output as the page holds it. */
export class OutputBuffer {
  private held = ''
  private heldEnd = 0
  private afterCr = false

  /** The plain held text (before newline conversion), for tests and copy-all. */
  get text(): string {
    return this.held
  }

  clear(): void {
    this.held = ''
    this.heldEnd = 0
    this.afterCr = false
  }

  /** Folds one chunk in and says what to do to the emulator. */
  apply(c: OutputChunk): OutputOp {
    // The marker rides on the first piece of a split chunk only, so adding it
    // whenever it is present shows the gap exactly once.
    const gap = c.missed > 0 && c.marker !== null ? c.marker : ''
    if (c.replaceFrom === null) {
      const added = gap + c.chunk
      const op: OutputOp = { kind: 'append', text: toCrlf(added, this.afterCr) }
      if (added !== '') this.afterCr = added.endsWith('\r')
      this.held = this.cap(this.held + added)
      this.heldEnd += c.missed + c.chunk.length
      return op
    }
    // `replaceFrom` is an offset in the desktop's stream. The same position sits
    // `heldEnd - replaceFrom` characters back from the end of this copy.
    const old = this.held
    const keep = Math.min(old.length, Math.max(0, old.length - (this.heldEnd - c.replaceFrom)))
    const replaced = old.slice(0, keep) + gap + c.chunk
    this.held = this.cap(replaced)
    this.heldEnd = c.replaceFrom + c.chunk.length
    this.afterCr = this.held.endsWith('\r')
    const lineStart = keep === 0 ? 0 : old.lastIndexOf('\n', keep - 1) + 1
    const tail =
      lineStart === 0 || replaced.length > MAX_OUTPUT_CHARS
        ? null
        : { rewind: countNewlines(old.slice(lineStart)), text: toCrlf(replaced.slice(lineStart), false) }
    return { kind: 'rewrite', text: toCrlf(this.held, false), tail }
  }

  /** The whole held text, ready to write into a fresh emulator. */
  snapshot(): string {
    return toCrlf(this.held, false)
  }

  private cap(text: string): string {
    return text.length > MAX_OUTPUT_CHARS ? text.slice(text.length - MAX_OUTPUT_CHARS) : text
  }
}

/** The part of an emulator's buffer `tailEditWrite` reads. */
export interface RowBuffer {
  baseY: number
  cursorY: number
  getLine(y: number): { isWrapped: boolean } | undefined
}

/** What to write to an emulator to apply `tail` where it stands: move to the
 *  start of the line `tail.rewind` breaks above the cursor, erase from there down,
 *  and write the new text. Rows are found from the emulator's own wrapping, so the
 *  page's width need not match the desktop's. Null when that line is no longer in
 *  the viewport (the cursor cannot reach it) and the view has to start over. Only
 *  right once everything written before has been parsed. */
export function tailEditWrite(buf: RowBuffer, tail: TailEdit): string | null {
  let row = buf.baseY + buf.cursorY
  let left = tail.rewind
  for (;;) {
    const line = buf.getLine(row)
    if (line === undefined) return null
    if (!line.isWrapped) {
      if (left === 0) break
      left -= 1
    }
    row -= 1
  }
  const viewRow = row - buf.baseY
  return viewRow < 0 ? null : `\x1b[0m\x1b[${viewRow + 1};1H\x1b[J${tail.text}`
}
