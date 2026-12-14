// A terminal's screen rebuilt from its raw output, as text.
//
// Swarm workers are TUIs (Claude Code, Codex, agy), and on Windows their output reaches Termpolis
// through ConPTY, which sends a screen's CHANGES: a cursor move to each cell that changed and the
// new glyphs there, `ESC[1C` over a cell that stayed the same, an erase where text went away. Read
// as a stream, that text is wrong twice over (GitHub #36). Words lose their spaces, so
// "bypass ESC[1C permissions" reads as "bypasspermissions". And what was erased is still there:
// Codex's "esc to interrupt" stays in the stream after the turn that drew it has ended, and Claude
// Code's spinner leaves one glyph per frame. Replaying the output into a grid of cells gives what
// the screen shows now, which is the question every reader of a worker's terminal is asking.
//
// Deliberately small: the sequences ConPTY and these TUIs send (cursor moves, erases, inserts and
// deletes, scrolling and scroll regions, the alternate screen, the window title), and nothing else.
// No colours, no modes beyond autowrap. Synchronous and dependency-free, so the renderer's swarm
// bridge and the main process's MCP server can both use it. @xterm/headless is exact, but it parses
// asynchronously and is CommonJS, which the ESM bundles can't import by name (electron.vite.config.ts);
// the tests check this model against it on real captures.

export interface ScreenSize {
  cols: number
  rows: number
}

/** A terminal Termpolis never showed: swarm workers run hidden, at the size they were spawned at
 *  (terminalManager.ts). */
export const DEFAULT_SCREEN: ScreenSize = { cols: 80, rows: 24 }

/** How many rows scrolled off the top are kept for takeScrolledOff, at most. */
const SCROLLED_OFF_MAX = 1000
/** The largest CSI parameter: every count is bounded by the screen, and it is far beyond one. */
const MAX_PARAM = 65535

const GROUND = 0
const ESCAPE = 1
/** ESC followed by an intermediate byte, e.g. `ESC ( B`: a charset, ignored to its final byte. */
const ESCAPE_INTERMEDIATE = 2
const CSI = 3
const OSC = 4
/** DCS, SOS, PM, APC: skipped to their string terminator. */
const STRING = 5

// Cell widths as xterm.js's default (Unicode 6) tables give them, so a replay lays a row out the
// way Termpolis's own terminals do. Ranges are [first, last] code points.
const ZERO_WIDTH: ReadonlyArray<readonly [number, number]> = [
  [0x0300, 0x036f], [0x0483, 0x0489], [0x0591, 0x05bd], [0x0610, 0x061a], [0x064b, 0x065f],
  [0x0e31, 0x0e31], [0x0e34, 0x0e3a], [0x1ab0, 0x1aff], [0x1dc0, 0x1dff], [0x200b, 0x200f],
  [0x2028, 0x202e], [0x2060, 0x2064], [0x20d0, 0x20ff], [0xfe00, 0xfe0f], [0xfe20, 0xfe2f],
  [0xfeff, 0xfeff], [0xe0100, 0xe01ef],
]
const WIDE: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3040, 0xa4cf], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x2fffd], [0x30000, 0x3fffd],
]

function inRanges(cp: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  for (const [lo, hi] of ranges) {
    if (cp < lo) return false
    if (cp <= hi) return true
  }
  return false
}

function cellWidth(cp: number): 0 | 1 | 2 {
  if (cp < 0x300) return 1
  if (inRanges(cp, ZERO_WIDTH)) return 0
  return inRanges(cp, WIDE) ? 2 : 1
}

/** The cells a row of text takes on screen: a wide glyph two, a combining mark none. */
export function cellsOf(text: string): number {
  let n = 0
  for (const ch of text) n += cellWidth(ch.codePointAt(0) as number)
  return n
}

/** A wide glyph's second cell. */
const CONTINUATION = ''

interface Cursor {
  x: number
  y: number
}

/** The main screen or the alternate one. Each keeps its own scroll region and saved cursor, as
 *  xterm's do; the cursor itself is shared, carried across a switch. */
interface ScreenBuffer {
  grid: Row[]
  top: number
  bottom: number
  saved: Cursor
}

/** A row of cells. `wrapped`, as xterm's isWrapped: the row was reached by an autowrap from the one above, and no line feed has come
 *  into it since, nor an erase from its first cell. `reached`: reached by an autowrap, the row above filled to its last column by
 *  printing, and no line feed into it since; an erase leaves it (promptLine's `soft`, HOLD-C R8 ruling 3). Both travel with the row
 *  as the screen scrolls. */
type Row = string[] & { wrapped?: boolean; reached?: boolean }

/** Where the shell's verified prompt mark was drawn (HOLD-C R6): the row counted from the start of the main screen's output (rows
 *  scrolled off it included), and the column, `cols` where a wrap was pending (what follows starts the next row). */
interface MarkCell {
  row: number
  x: number
}

export interface ScreenOptions {
  /** The body every verified prompt mark's OSC starts with (shellIntegration.ts PROMPT_MARK_HEAD without its ESC ]): the screen records
   *  where the latest one was drawn, as it parses it, for promptLine. */
  mark?: string
}

/** What lies from the latest verified prompt mark to the cursor (promptLine). */
export interface PromptLine {
  /** The cells from the mark to the cursor, rows joined, untrimmed. */
  text: string
  /** One logical line: the cursor at or after the mark, and every row break between them a wrap. */
  oneLine: boolean
  /** The line with a soft wrap taken as a wrap: a row break after a row filled to its last column, where the cursor passed that
   *  column by printing (an autowrap reached the next row) and no line feed has come into the next row since. Every break from the line's
   *  start to the cursor is a wrap or a soft wrap, and the cells from the cursor to the end of the line so joined are blank. zsh's margin
   *  redraw (a space that wraps, a carriage return, an erase from the first cell) clears xterm's wrap flag and leaves a soft wrap; the
   *  gate takes it for its draft alone, the joined text exactly the draft (HOLD-C R8 ruling 3). */
  soft: boolean
  /** One logical line with soft wraps taken as wraps: every break from the line's start to the cursor a wrap or a soft wrap (`soft`'s
   *  first condition alone), whatever is after the cursor. What lineEntered reads: zsh's margin redraw is no line entered. */
  joined: boolean
  /** The cells from the cursor to the end of its logical line (rows joined across wraps only), trailing blanks trimmed: text right of the
   *  cursor (HOLD-C R7 H7-1 (c)). */
  after: string
}

export class TerminalScreen {
  readonly cols: number
  readonly rows: number
  /** The last window title the output set (OSC 0 or 2). Claude Code and Codex put a spinner in it
   *  while they work. */
  title = ''

  private main: ScreenBuffer
  private alt: ScreenBuffer
  private inAlt = false
  private x = 0
  private y = 0
  /** At the last column after printing there: the next glyph goes to the next row first. */
  private wrapPending = false
  private autowrap = true
  private scrolledOff: string[] = []

  private state = GROUND
  private seq = ''
  private readonly markPrefix: string | undefined
  /** The latest verified prompt mark's cell; null for none, or one a change of the screen around it has lost. Null whenever the
   *  alternate screen is up: entering it clears the mark, and a mark printed on it is none. */
  private markCell: MarkCell | null = null
  /** Rows scrolled off the top of the whole main screen. */
  private scrolled = 0

  constructor(size: ScreenSize = DEFAULT_SCREEN, opts: ScreenOptions = {}) {
    this.cols = Math.max(1, Math.floor(size.cols))
    this.rows = Math.max(1, Math.floor(size.rows))
    this.main = this.newBuffer()
    this.alt = this.newBuffer()
    this.markPrefix = opts.mark
  }

  /** Feeds output in; it may stop anywhere, mid-sequence included. */
  write(data: string): void {
    for (const ch of data) {
      const cp = ch.codePointAt(0)!
      switch (this.state) {
        case GROUND:
          this.ground(ch, cp)
          break
        case ESCAPE:
          this.escape(ch, cp)
          break
        case ESCAPE_INTERMEDIATE:
          if (cp >= 0x30 && cp <= 0x7e) this.state = GROUND
          else if (cp === 0x1b) this.state = ESCAPE
          break
        case CSI:
          if (cp >= 0x40 && cp <= 0x7e) {
            this.state = GROUND
            this.csi(this.seq, ch)
          } else if (cp === 0x1b) this.state = ESCAPE
          else if (cp === 0x18 || cp === 0x1a) this.state = GROUND
          // A C0 control inside a sequence is carried out, and the sequence goes on.
          else if (cp < 0x20) this.ground(ch, cp)
          else this.seq += ch
          break
        case OSC:
          if (cp === 0x07) this.endOsc()
          else if (cp === 0x1b) {
            // ESC \ ends it; any other ESC abandons it for a new sequence. Either way ESCAPE reads on.
            this.endOsc()
            this.state = ESCAPE
          } else this.seq += ch
          break
        default: // STRING
          if (cp === 0x1b) this.state = ESCAPE
          else if (cp === 0x18 || cp === 0x1a) this.state = GROUND
      }
    }
  }

  /** The visible rows, top to bottom, trailing spaces trimmed. */
  lines(): string[] {
    return this.grid().map(rowText)
  }

  /** Rows that scrolled off the top of the main screen since the last call, oldest first. Final:
   *  nothing can be drawn over them any more. */
  takeScrolledOff(): string[] {
    const off = this.scrolledOff
    this.scrolledOff = []
    return off
  }

  /** Each visible row's wrap flag, top to bottom, as xterm's isWrapped. */
  wrappedRows(): boolean[] {
    return this.grid().map((r) => r.wrapped === true)
  }

  /** What lies from the latest verified prompt mark to the cursor (HOLD-C R6 H6-3): null where no mark was seen (or the screen was
   *  made without its prefix), the alternate screen is up, the mark has scrolled off, or a wipe, a reset, inserted or deleted lines or a
   *  scroll of a region or downward has lost its place.
   *
   *  `head`, the prompt's last line as the mark carries it (ConPTY, HOLD-C R8 H8-4): ConPTY passes the mark through ahead of the text it
   *  paints, so the prompt is drawn at the mark's cell or at the start of a row after it. The line is then read from the first of those
   *  places (the mark's cell, then each row after it that no autowrap reached, up to the cursor's) whose cells to the cursor start with
   *  `head`; none: an empty line that is not one logical line, which no rule accepts. A prompt drawn again below its mark (a repaint, a
   *  second prompt with no mark of its own) is found first at the old one and is not one line. */
  promptLine(head = ''): PromptLine | null {
    const mark = this.markCell
    if (!mark) return null
    const top = mark.row - this.scrolled
    if (top < 0) return null
    const none: PromptLine = { text: '', oneLine: false, soft: false, joined: false, after: '' }
    const endX = this.wrapPending ? this.cols : this.x
    if (this.y < top || (this.y === top && endX < mark.x)) return none
    const grid = this.main.grid
    const from = (row: number, x: number): PromptLine => {
      let text = ''
      let oneLine = true
      let joined = true
      for (let r = row; r <= this.y; r++) {
        if (r > row && !this.wraps(r)) {
          oneLine = false
          if (!this.softWraps(r)) joined = false
        }
        text += grid[r].slice(r === row ? x : 0, r === this.y ? endX : this.cols).join('')
      }
      const soft = joined && this.afterCursor((r) => this.wraps(r) || this.softWraps(r)) === ''
      return { text, oneLine, soft, joined, after: this.afterCursor((r) => this.wraps(r)) }
    }
    const atMark = from(top, mark.x)
    if (head === '' || atMark.text.startsWith(head)) return atMark
    for (let r = top + 1; r <= this.y; r++) {
      if (this.wraps(r)) continue
      const line = from(r, 0)
      if (line.text.startsWith(head)) return line
    }
    // The mark can also come AFTER the prompt's text: ConPTY passes the mark through at once and paints the text in its own frame, so
    // on a loaded machine the prompt is already drawn when the mark lands, and the mark's cell is the prompt's end (on the row of
    // its last line, the cursor right behind it on an empty line). The line starts where `head` ends at the mark: the cells before the
    // mark are exactly `head`. Tried last, so a mark that precedes its prompt reads as before and a prompt drawn again below an old
    // mark is not read as one line; across rows it stays not one logical line (`from` counts every non-wrapped row break).
    const w = cellsOf(head) // cells, not code points: a wide glyph takes two, a combining mark none
    if (mark.x >= w) {
      const before = from(top, mark.x - w)
      if (before.text.startsWith(head)) return before
    }
    return none
  }

  /** The cells from the cursor to the end of its logical line, rows joined where `joins` says a row continues the one above, trailing
   *  blanks trimmed. */
  private afterCursor(joins: (r: number) => boolean): string {
    const grid = this.main.grid
    let after = grid[this.y].slice(this.wrapPending ? this.cols : this.x).join('')
    for (let r = this.y + 1; r < this.rows && joins(r); r++) after += grid[r].join('')
    return after.trimEnd()
  }

  /** Whether row `r` continues the one above: reached by a real autowrap, with no line feed into it since (HOLD-C R7 H7-1 (d), Opus R6
   *  L3). A row above that is merely full does not join them: a hard line break after a full row is a new line (readline 5's line feed
   *  where a row fills breaks the line here, and the switch refuses). An index (ESC D) or next line (ESC E) into the row is a line feed
   *  too: xterm keeps its wrap flag (wrappedRows), the gate does not join (the row's reached flag, which they clear). */
  private wraps(r: number): boolean {
    const row = this.main.grid[r]
    return row.wrapped === true && row.reached === true
  }

  /** Whether the break above row `r` is a soft wrap (HOLD-C R8 ruling 3): the row above filled to its last column, the cursor passed it
   *  by printing (an autowrap reached row `r`), and no line feed has come into row `r` since; an erase in it leaves that so. */
  private softWraps(r: number): boolean {
    return this.main.grid[r].reached === true
  }

  private get buf(): ScreenBuffer {
    return this.inAlt ? this.alt : this.main
  }

  private grid(): Row[] {
    return this.buf.grid
  }

  private newBuffer(): ScreenBuffer {
    return { grid: this.blankGrid(), top: 0, bottom: this.rows - 1, saved: { x: 0, y: 0 } }
  }

  private blankRow(): Row {
    return new Array<string>(this.cols).fill(' ')
  }

  private blankGrid(): Row[] {
    return Array.from({ length: this.rows }, () => this.blankRow())
  }

  private ground(ch: string, cp: number): void {
    if (cp >= 0x20 && cp !== 0x7f && (cp < 0x80 || cp > 0x9f)) {
      this.print(ch, cp)
      return
    }
    switch (cp) {
      case 0x1b:
        this.state = ESCAPE
        break
      case 0x0d:
        this.x = 0
        this.wrapPending = false
        break
      case 0x0a:
      case 0x0b:
      case 0x0c:
        this.lineFeed()
        // As xterm: a line feed into a row clears its wrap flag (a scroll's new row has none); and its reached flag (a soft wrap).
        this.grid()[this.y].wrapped = false
        this.grid()[this.y].reached = false
        break
      case 0x08:
        this.x = Math.max(0, this.x - 1)
        this.wrapPending = false
        break
      case 0x09:
        this.x = Math.min(this.cols - 1, (Math.floor(this.x / 8) + 1) * 8)
        this.wrapPending = false
        break
      // BEL, the other C0 controls, DEL and the C1 controls do nothing on screen.
    }
  }

  private escape(ch: string, cp: number): void {
    this.state = GROUND
    switch (ch) {
      case '[':
        this.state = CSI
        this.seq = ''
        break
      case ']':
        this.state = OSC
        this.seq = ''
        break
      case 'P':
      case 'X':
      case '^':
      case '_':
        this.state = STRING
        break
      case '7':
        this.buf.saved = { x: this.x, y: this.y }
        break
      case '8':
        this.moveTo(this.buf.saved.x, this.buf.saved.y)
        break
      // An index or next line is a line feed into the row: it clears the reached flag (a soft wrap; xterm's flag is its own).
      case 'D':
        this.lineFeed()
        this.grid()[this.y].reached = false
        break
      case 'E':
        this.x = 0
        this.lineFeed()
        this.grid()[this.y].reached = false
        break
      case 'M':
        this.wrapPending = false
        if (this.y === this.buf.top) this.scrollDown(1)
        else this.y = Math.max(0, this.y - 1)
        break
      case 'c':
        this.reset()
        break
      default:
        if (cp >= 0x20 && cp <= 0x2f) this.state = ESCAPE_INTERMEDIATE
        else if (cp === 0x1b) this.state = ESCAPE
      // `\` (string terminator), `=`, `>` and the rest change nothing on screen.
    }
  }

  private endOsc(): void {
    this.state = GROUND
    if (this.markPrefix !== undefined && this.seq.startsWith(this.markPrefix)) {
      this.markCell = this.inAlt ? null : { row: this.scrolled + this.y, x: this.wrapPending ? this.cols : this.x }
    }
    const sep = this.seq.indexOf(';')
    const id = sep < 0 ? this.seq : this.seq.slice(0, sep)
    if (id === '0' || id === '2') this.title = sep < 0 ? '' : this.seq.slice(sep + 1)
  }

  private print(ch: string, cp: number): void {
    const width = cellWidth(cp)
    const grid = this.grid()
    // A combining mark joins the glyph before it; at the start of a row it takes a cell of its own.
    const joins = width === 0 && (this.wrapPending || this.x > 0)
    if (joins) {
      grid[this.y][this.wrapPending ? this.x : this.x - 1] += ch
      return
    }
    if (this.wrapPending || (width === 2 && this.x === this.cols - 1)) {
      if (this.autowrap) {
        this.x = 0
        this.lineFeed()
        grid[this.y].wrapped = true
        grid[this.y].reached = true
      }
      this.wrapPending = false
    }
    const row = grid[this.y]
    this.clearWideAt(row, this.x)
    row[this.x] = ch
    if (width === 2 && this.x + 1 < this.cols) {
      this.clearWideAt(row, this.x + 1)
      row[this.x + 1] = CONTINUATION
    }
    this.x += Math.max(1, width)
    if (this.x >= this.cols) {
      this.x = this.cols - 1
      this.wrapPending = true
    }
  }

  /** Writing over half of a wide glyph blanks its other half. */
  private clearWideAt(row: string[], x: number): void {
    if (row[x] === CONTINUATION && x > 0) row[x - 1] = ' '
    if (x + 1 < this.cols && row[x + 1] === CONTINUATION) row[x + 1] = ' '
  }

  private lineFeed(): void {
    this.wrapPending = false
    if (this.y === this.buf.bottom) this.scrollUp(1)
    else if (this.y < this.rows - 1) this.y++
  }

  private scrollUp(n: number): void {
    const grid = this.grid()
    // The whole main screen scrolling moves the mark's row up with the rest; a region's scroll moves only some rows.
    if (!this.inAlt) {
      if (this.buf.top === 0 && this.buf.bottom === this.rows - 1) this.scrolled += n
      else this.markCell = null
    }
    for (let i = 0; i < n; i++) {
      const [gone] = grid.splice(this.buf.top, 1)
      if (this.buf.top === 0 && !this.inAlt) {
        this.scrolledOff.push(rowText(gone))
        if (this.scrolledOff.length > SCROLLED_OFF_MAX) this.scrolledOff.shift()
      }
      grid.splice(this.buf.bottom, 0, this.blankRow())
    }
  }

  private scrollDown(n: number): void {
    const grid = this.grid()
    this.markCell = null
    for (let i = 0; i < n; i++) {
      grid.splice(this.buf.bottom, 1)
      grid.splice(this.buf.top, 0, this.blankRow())
    }
  }

  private moveTo(x: number, y: number): void {
    this.x = Math.min(Math.max(0, x), this.cols - 1)
    this.y = Math.min(Math.max(0, y), this.rows - 1)
    this.wrapPending = false
  }

  private reset(): void {
    this.main = this.newBuffer()
    this.alt = this.newBuffer()
    this.inAlt = false
    this.autowrap = true
    this.title = ''
    this.markCell = null
    this.moveTo(0, 0)
  }

  private csi(body: string, final: string): void {
    const prefix = body[0] === '?' || body[0] === '>' || body[0] === '<' || body[0] === '=' ? body[0] : ''
    const rest = prefix ? body.slice(1) : body
    // Intermediate bytes (` q`, `!p`, `$p`...) make it a sequence this model has no use for.
    if (/[ -/]/.test(rest)) return
    // Capped as xterm.js caps them: no screen needs more, and a count is never a loop's length.
    const params = rest === '' ? [] : rest.split(';').map((p) => {
      const n = parseInt(p, 10)
      return Number.isFinite(n) ? Math.min(n, MAX_PARAM) : 0
    })
    if (prefix === '?') {
      if (final === 'h' || final === 'l') this.privateModes(params, final === 'h')
      return
    }
    if (prefix) return // kitty keyboard, modifyOtherKeys, device attributes
    const n = Math.max(1, params[0] || 0)
    const grid = this.grid()
    switch (final) {
      case 'A':
        this.moveTo(this.x, this.y >= this.buf.top ? Math.max(this.buf.top, this.y - n) : this.y - n)
        break
      case 'B':
      case 'e':
        this.moveTo(this.x, this.y <= this.buf.bottom ? Math.min(this.buf.bottom, this.y + n) : this.y + n)
        break
      case 'C':
      case 'a':
        this.moveTo(this.x + n, this.y)
        break
      case 'D':
        this.moveTo(this.x - n, this.y)
        break
      case 'E':
        this.moveTo(0, Math.min(this.buf.bottom, this.y + n))
        break
      case 'F':
        this.moveTo(0, Math.max(this.buf.top, this.y - n))
        break
      case 'G':
      case '`':
        this.moveTo(n - 1, this.y)
        break
      case 'H':
      case 'f':
        this.moveTo(Math.max(1, params[1] || 0) - 1, n - 1)
        break
      case 'd':
        this.moveTo(this.x, n - 1)
        break
      // A row has fewer tab stops than columns, so the cursor is at the margin by then.
      case 'I':
        for (let i = 0; i < Math.min(n, this.cols); i++) this.moveTo((Math.floor(this.x / 8) + 1) * 8, this.y)
        break
      case 'Z':
        for (let i = 0; i < Math.min(n, this.cols); i++) this.moveTo((Math.ceil(this.x / 8) - 1) * 8, this.y)
        break
      case 'J':
        this.eraseInDisplay(params[0] || 0)
        break
      case 'K':
        this.eraseInLine(grid[this.y], params[0] || 0)
        break
      case 'X':
        for (let x = this.x; x < Math.min(this.cols, this.x + n); x++) grid[this.y][x] = ' '
        break
      case '@': {
        const row = grid[this.y]
        row.splice(this.x, 0, ...new Array<string>(Math.min(n, this.cols - this.x)).fill(' '))
        row.length = this.cols
        break
      }
      case 'P': {
        const row = grid[this.y]
        row.splice(this.x, Math.min(n, this.cols - this.x))
        while (row.length < this.cols) row.push(' ')
        break
      }
      case 'L':
        this.insertLines(n)
        break
      case 'M':
        this.deleteLines(n)
        break
      case 'S':
        this.scrollUp(Math.min(n, this.buf.bottom - this.buf.top + 1))
        break
      case 'T':
        // Extra parameters (xterm's old mouse highlight tracking) are ignored, as xterm.js does.
        this.scrollDown(Math.min(n, this.buf.bottom - this.buf.top + 1))
        break
      case 'r': {
        const top = Math.max(1, params[0] || 1) - 1
        const bottom = Math.min(this.rows, params[1] || this.rows) - 1
        // A region with no rows in it is ignored altogether, the cursor homing included.
        if (top < bottom) {
          this.buf.top = top
          this.buf.bottom = bottom
          this.moveTo(0, 0)
        }
        break
      }
      // Parameters are ignored, as xterm.js does (it has no left and right margins).
      case 's':
        this.buf.saved = { x: this.x, y: this.y }
        break
      case 'u':
        this.moveTo(this.buf.saved.x, this.buf.saved.y)
        break
      // SGR (m) and the reports and window operations change nothing on screen.
    }
  }

  private privateModes(params: number[], on: boolean): void {
    for (const mode of params) {
      if (mode === 7) this.autowrap = on
      else if (mode === 47 || mode === 1047 || mode === 1049) {
        // As xterm: 1049 saves the cursor in the buffer it leaves and restores it from the main
        // one, whether or not the switch happens; entering the alternate screen clears it.
        if (on) {
          if (mode === 1049) this.buf.saved = { x: this.x, y: this.y }
          if (!this.inAlt) {
            this.alt.grid = this.blankGrid()
            this.inAlt = true
            this.markCell = null
          }
        } else {
          this.inAlt = false
          if (mode === 1049) this.moveTo(this.buf.saved.x, this.buf.saved.y)
        }
      }
    }
  }

  private eraseInLine(row: Row, mode: number): void {
    const [from, to] = mode === 0 ? [this.x, this.cols] : mode === 1 ? [0, this.x + 1] : [0, this.cols]
    for (let x = from; x < to; x++) row[x] = ' '
    // As xterm: erasing a row from its first cell clears its wrap flag.
    if (from === 0 && mode !== 1) row.wrapped = false
  }

  private eraseInDisplay(mode: number): void {
    const grid = this.grid()
    if (mode === 0) {
      this.eraseInLine(grid[this.y], 0)
      for (let y = this.y + 1; y < this.rows; y++) grid[y] = this.blankRow()
    } else if (mode === 1) {
      this.markCell = null
      this.eraseInLine(grid[this.y], 1)
      for (let y = 0; y < this.y; y++) grid[y] = this.blankRow()
    } else if (mode === 2) {
      this.markCell = null
      for (let y = 0; y < this.rows; y++) grid[y] = this.blankRow()
    }
    // 3 clears the scrollback, which this model doesn't keep; the screen stays as it is.
  }

  private insertLines(n: number): void {
    if (this.y < this.buf.top || this.y > this.buf.bottom) return
    this.markCell = null
    const grid = this.grid()
    for (let i = 0; i < Math.min(n, this.buf.bottom - this.y + 1); i++) {
      grid.splice(this.buf.bottom, 1)
      grid.splice(this.y, 0, this.blankRow())
    }
    this.x = 0
  }

  private deleteLines(n: number): void {
    if (this.y < this.buf.top || this.y > this.buf.bottom) return
    this.markCell = null
    const grid = this.grid()
    for (let i = 0; i < Math.min(n, this.buf.bottom - this.y + 1); i++) {
      grid.splice(this.y, 1)
      grid.splice(this.buf.bottom, 0, this.blankRow())
    }
    this.x = 0
  }
}

function rowText(row: string[]): string {
  return row.join('').trimEnd()
}

/** A guess at the size to replay a stream at, for a reader that can't get the PTY's: big enough for
 *  every cell its absolute cursor moves address, and never smaller than a hidden terminal
 *  (DEFAULT_SCREEN). It is right for a worker that was never shown, which stays that size. For any
 *  other terminal the size must come from the PTY: Claude Code and agy draw their bottom rows with
 *  relative moves, so the stream may never address them, and ConPTY sends a resize only as a
 *  report (`ESC[8;rows;cols t`) that a full window has long evicted. */
export function screenSizeOf(raw: string): ScreenSize {
  const reach = cursorExtentOf(raw)
  return { cols: Math.max(DEFAULT_SCREEN.cols, reach.cols), rows: Math.max(DEFAULT_SCREEN.rows, reach.rows) }
}

/** The furthest cell a stream's absolute cursor moves address, with no floor: 0 by 0 for none. */
export function cursorExtentOf(raw: string): ScreenSize {
  let cols = 0
  let rows = 0
  const cup = /\x1b\[(\d+)(?:;(\d+))?[Hf]/g
  let m: RegExpExecArray | null
  while ((m = cup.exec(raw)) !== null) {
    rows = Math.max(rows, Math.min(500, Number(m[1])))
    if (m[2]) cols = Math.max(cols, Math.min(1000, Number(m[2])))
  }
  return { cols, rows }
}

/** The size the last resize a stream reports was to, or null: ConPTY tells the terminal of one as
 *  `ESC[8;rows;cols t`, and that is all of a resize a stream on Windows shows. */
export function resizeReportOf(raw: string): ScreenSize | null {
  const report = /\x1b\[8;(\d+);(\d+)t/g
  let last: ScreenSize | null = null
  let m: RegExpExecArray | null
  while ((m = report.exec(raw)) !== null) {
    const rows = Math.min(500, Number(m[1]))
    const cols = Math.min(1000, Number(m[2]))
    if (rows > 0 && cols > 0) last = { cols, rows }
  }
  return last
}

/** Raw output replayed into a fresh screen. The output may begin anywhere, as Termpolis's rolling
 *  buffer does once it is full: absolute cursor moves put every row a TUI redraws back in place. */
export function screenOf(raw: string, size: ScreenSize = screenSizeOf(raw)): TerminalScreen {
  const screen = new TerminalScreen(size)
  screen.write(raw)
  return screen
}

/** A read of all the output main holds for a terminal (`terminal:read-buffer` from its start),
 *  which comes with what replaying it needs: the size it was drawn for, the modes the output before
 *  it left set, and how much of its start finishes a sequence cut in half. */
export interface ReplayRead {
  output: string
  cols?: number
  rows?: number
  preamble?: string
  skip?: number
  /** The screen main keeps for a terminal an agent runs in (terminalOutputBuffer.ts watchScreen), as its
   *  whole output has drawn it. The window above holds only the last 32 KB, and an agent that paints its
   *  input box once, as Claude Code 2.1.316 does, has none in it after a minute of work. */
  screen?: { lines: string[]; title: string }
}

/** The screen a replay read shows, drawn as the terminal drew it. */
export function screenOfReplay(read: ReplayRead): TerminalScreen {
  const output = read.skip ? read.output.slice(read.skip) : read.output
  const size = read.cols && read.rows ? { cols: read.cols, rows: read.rows } : screenSizeOf(output)
  return screenOf((read.preamble ?? '') + output, size)
}

/** What a replay read shows: the screen main kept for the terminal when the read carries it, else the
 *  window drawn as the terminal drew it (screenOfReplay). Its rows and its window title. */
export function viewOfReplay(read: ReplayRead): { lines: string[]; title: string } {
  if (read.screen) return read.screen
  const screen = screenOfReplay(read)
  return { lines: screen.lines(), title: screen.title }
}
