// The state of an answering model (terminalAnswerer.ts), taken and put back (TERMQUERY). A restarted answer host
// rebuilds each model from its last snapshot and the output since (answerHostClient.ts), so its answers are the ones a
// model that was never killed would give.
//
// Every read and write of @xterm/headless internals the answers depend on is in this file, and nowhere else. They were
// written against SNAPSHOT_XTERM_VERSION; a test fails when another version is installed, pointing here. The seeded
// property test (tests/electron/answerSnapshot.test.ts) is the round-trip proof: a model rebuilt from a snapshot
// answers every query exactly as the original does, after any program.
//
// What a snapshot holds, and why each piece (xterm 5.5, with the options terminalAnswerer.ts sets):
//   query                         answer reads                          snapshot field
//   DA1 CSI c, DA2 CSI > c        nothing (constant)                    stateless
//   DSR 5n                        nothing (constant)                    stateless
//   DSR 6n, DECXCPR ?6n           active buffer x, y                    buffers.x/y, alt; plus everything that moves
//                                                                       the cursor later: margins, tabs, modes below,
//                                                                       the written cells with their widths and wrap
//                                                                       flags (reflow, REP, reverse-wrap BS), their
//                                                                       DECSCA protect bit (a selective erase keeps
//                                                                       them), the saved cursors, the REP join state,
//                                                                       the lines above the screen and the line limit
//                                                                       (a taller resize pulls those lines back down):
//                                                                       buffers.rows/base/disp/max
//   (none: the cells written     what a printed character becomes        charset, charsets, glevel, savedCharset; not
//   later)                                                              read by any answer, kept so the rebuilt
//                                                                       model's cells, which REP repeats, are the same
//   DECRQM 4 (IRM), 20 (LNM)      modes.insertMode, options.convertEol  insert, convertEol
//   DECRQM 2, 12 (ANSI)           nothing (constant)                    stateless
//   DECRQM ?1 ?6 ?7 ?45 ?66       decPrivateModes                       dec
//          ?1004 ?2004
//   DECRQM ?9 ?1000 ?1002 ?1003   mouse protocol                        mouseProtocol
//   DECRQM ?1006 ?1016            mouse encoding                        mouseEncoding
//   DECRQM ?12                    options.cursorBlink                   cursorBlink
//   DECRQM ?25                    isCursorHidden                        cursorHidden
//   DECRQM ?47 ?1047 ?1049        which buffer is active                alt
//   DECRQM ?3                     windowOptions.setWinLines: off here,  stateless
//                                 so always 0 (not recognized)
//   DECRQM ?8 ?67 ?1005 ?1015     nothing (constant)                    stateless
//          ?1048, others
//   DECRQSS "q (DECSCA)           the current attribute's protect bit   bg
//   DECRQSS r (DECSTBM)           scrollTop, scrollBottom               buffers.top/bottom
//   DECRQSS SP q (DECSCUSR)       options.cursorStyle, cursorBlink      cursorStyle, cursorBlink
//   DECRQSS m, "p, others         nothing (constant)                    stateless
//   OSC 4/10/11/12 ?              the theme and what the program set    not here: terminalAnswerer.ts keeps them
//                                                                       (palette, overrides) and adds them to its own
//                                                                       snapshot
//   CSI t window reports          windowOptions: all off here, so       stateless
//   (14/16/18t, 20/21t titles)    xterm answers none of them (20/21t
//                                 are not implemented at all)
// Left out, because with these options no answer reads them and no cursor move depends on them, one line each:
//   cell colours and attributes other than the protect bit, and the extended (underline) attributes: DECRQSS m always
//     answers 0m, and a cell's colour never decides where the cursor goes (trimmed lengths read the content only);
//   the window and icon titles and their stacks: never reported with windowOptions off;
//   markers, the selection and the viewport: nothing in the parser reads them.
//
// Scrollback: a snapshot carries every line a buffer holds, the scrollback up to the model's limit included, each with
// its wrap flag, where the screen starts in them (ybase, ydisp), and the limit itself (lines.maxLength). The model is
// given no scrollback (scrollback: 0 in terminalAnswerer.ts), but xterm lowers a buffer's limit on a shorter resize
// only while the buffer holds lines: the closed alternate screen keeps a taller size's limit, so once open it keeps that
// many lines, those above a shorter screen included, and a taller resize pulls them back down, moving the cursor that
// CPR reports. Reflow can also leave the screen one line past the start (ybase 1) of a full buffer.
import type { IBufferLine, Terminal } from '@xterm/headless'

/** The @xterm/headless version this file's reads and writes were written against. */
export const SNAPSHOT_XTERM_VERSION = '5.5.0'

/** A run of adjacent cells on one row: its first column, each cell's characters ('' for the right half of a wide
 *  character), each cell's width as one digit, and 1 if the cells are protected (DECSCA), else 0. */
export type CellRun = [number, string[], string, number]

/** One buffer: every line it holds (whether each continues the one above by auto-wrap, and its cells as runs; a cell
 *  that holds nothing, is one column wide and is not protected, as a fresh or erased one, is in no run), the line the
 *  screen starts at and the one shown, how many lines it may hold, its cursor, margins, tab stops and saved cursor. */
export interface BufferSnapshot {
  rows: Array<{ wrapped: boolean; runs: CellRun[] }>
  base: number
  disp: number
  max: number
  x: number
  y: number
  top: number
  bottom: number
  tabs: number[]
  savedX: number
  savedY: number
  savedFg: number
  savedBg: number
  /** The charset DECSC saved (DECRC restores it). */
  savedCharset: CharsetMap | null
}

export interface TermSnapshot {
  cols: number
  rows: number
  /** The alternate screen is the active one. */
  alt: boolean
  normal: BufferSnapshot
  altBuffer: BufferSnapshot
  dec: Record<string, boolean>
  insert: boolean
  cursorHidden: boolean
  convertEol: boolean
  cursorStyle: 'block' | 'underline' | 'bar'
  cursorBlink: boolean
  mouseProtocol: string
  mouseEncoding: string
  /** The current attribute (SGR, and DECSCA's protect bit in bg). */
  fg: number
  bg: number
  /** The parser's preceding-character state, which REP (CSI b) repeats. */
  join: number
  /** The charset printing goes through now, G0-G3, and which is shifted in (each a character map, null for ASCII). */
  charset: CharsetMap | null
  charsets: Array<CharsetMap | null>
  glevel: number
}

/** A charset: the characters it changes, to what. */
export type CharsetMap = Record<string, string>

// ---- the internals, as xterm 5.5 has them ----

interface AttrLike { fg: number; bg: number }
interface LineLike {
  isWrapped: boolean
  length: number
  setCellFromCodepoint(x: number, codepoint: number, width: number, attrs: AttrLike): void
  addCodepointToCell(x: number, codepoint: number, width: number): void
}
interface BufferLike {
  lines: { length: number; maxLength: number; get(i: number): LineLike | undefined; push(l: LineLike): void }
  getNullCell(): AttrLike
  getBlankLine(attr: AttrLike): LineLike
  x: number
  y: number
  ybase: number
  ydisp: number
  scrollTop: number
  scrollBottom: number
  /** A stop at each key: xterm 5.5 sets a stop to true and clears one by deleting its key (TBC), never to false. */
  tabs: Record<number, true>
  savedX: number
  savedY: number
  savedCurAttrData: AttrLike
  savedCharset: CharsetMap | undefined
}
interface ParserLike {
  currentState: number
  precedingJoinState: number
  _parseStack: { state: number }
  _transitions: { table: Uint8Array }
}
interface CoreLike {
  _bufferService: { buffers: { normal: BufferLike; alt: BufferLike; active: BufferLike } }
  coreService: { decPrivateModes: Record<string, boolean>; modes: { insertMode: boolean }; isCursorHidden: boolean }
  coreMouseService: { activeProtocol: string; activeEncoding: string }
  _inputHandler: {
    _curAttrData: AttrLike
    _parser: ParserLike
    _stringDecoder: { _interim: number }
    _charsetService: { charset: CharsetMap | undefined; _charsets: Array<CharsetMap | undefined>; glevel: number }
  }
}

const coreOf = (term: Terminal): CoreLike => (term as unknown as { _core: CoreLike })._core

/** xterm's ParserState.GROUND, and its transition table's layout (common/parser/Constants.ts, EscapeSequenceParser.ts). */
const GROUND = 0
const STATE_MASK = 15
const INDEX_STATE_SHIFT = 8
const NON_ASCII_PRINTABLE = 0xa0
/** BgFlags.PROTECTED (common/buffer/Constants.ts): DECSCA's bit in a cell's and the current attribute's bg. */
const PROTECTED = 0x20000000

/** Whether the parser is between sequences, with no half of a surrogate pair held: the only point a snapshot is whole. */
export function parserIdle(term: Terminal): boolean {
  const ih = coreOf(term)._inputHandler
  return ih._parser.currentState === GROUND && ih._parser._parseStack.state === 0 && ih._stringDecoder._interim === 0
}

/** How much of `data` to parse before the parser can next be idle: the length up to and including the unit that hands
 *  the parser a character taking it to ground from where it is now (by its own transition table), or the whole of
 *  `data`. Parsing that much and looking again finds the first idle point at or after where the parser is now, without
 *  parsing past it. A character the table sends to ground that xterm then sends on (ESC ending an OSC starts an escape)
 *  only makes one look early. */
export function charsToIdle(term: Terminal, data: string): number {
  const ih = coreOf(term)._inputHandler
  let state = ih._parser.currentState
  if (state === GROUND) return data.length === 0 ? 0 : 1 // idle but for a held surrogate half: one more unit settles it
  const table = ih._parser._transitions.table
  const toGround = (code: number): boolean => {
    state = table[state << INDEX_STATE_SHIFT | (code < NON_ASCII_PRINTABLE ? code : NON_ASCII_PRINTABLE)] & STATE_MASK
    return state === GROUND
  }
  // The parser sees only what xterm's decoder hands it, unit by unit: a high half not until the unit after it (held
  // across writes too), a BOM never, any other unit as it comes. Every code from 0xa0 up is one class to the table, so a
  // pair moves the parser as its high half alone does.
  let held = ih._stringDecoder._interim
  for (let i = 0; i < data.length; i++) {
    const unit = data.charCodeAt(i)
    const high = held
    held = 0
    if (high) {
      if (toGround(high) || toGround(unit)) return i + 1
    } else if (unit >= 0xd800 && unit <= 0xdbff) held = unit
    else if (unit !== 0xfeff && toGround(unit)) return i + 1
  }
  return data.length
}

const charsetOut = (c: CharsetMap | undefined): CharsetMap | null => (c ? { ...c } : null)
const charsetIn = (c: CharsetMap | null): CharsetMap | undefined => (c ? { ...c } : undefined)

function bufferOf(term: Terminal, b: BufferLike, which: 'normal' | 'alternate'): BufferSnapshot {
  const api = term.buffer[which]
  // The public view loads into xterm's own CellData, whose bg carries the protect bit.
  const cell = api.getNullCell()
  const out: BufferSnapshot['rows'] = []
  for (let y = 0; y < b.lines.length; y++) {
    const line = api.getLine(y) as IBufferLine // y is inside the buffer
    const runs: CellRun[] = []
    let run: CellRun | null = null
    for (let x = 0; x < line.length; x++) {
      line.getCell(x, cell)
      const w = cell.getWidth()
      const chars = cell.getChars()
      const p = (cell as unknown as AttrLike).bg & PROTECTED ? 1 : 0
      if (!chars && w === 1 && !p) { run = null; continue }
      if (!run || run[3] !== p) { run = [x, [], '', p]; runs.push(run) }
      run[1].push(chars)
      run[2] += String(w)
    }
    out.push({ wrapped: line.isWrapped, runs })
  }
  const tabs = Object.keys(b.tabs).map(Number)
  // Already ascending (integer keys of a plain object come back in numeric order), so the control mutant that drops
  // this survives by design; it stays in case xterm's tabs ever stop being a plain object.
  tabs.sort((a, c) => a - c)
  return {
    rows: out,
    base: b.ybase,
    disp: b.ydisp,
    max: b.lines.maxLength,
    x: b.x,
    y: b.y,
    top: b.scrollTop,
    bottom: b.scrollBottom,
    tabs,
    savedX: b.savedX,
    savedY: b.savedY,
    savedFg: b.savedCurAttrData.fg,
    savedBg: b.savedCurAttrData.bg,
    savedCharset: charsetOut(b.savedCharset),
  }
}

/** The model's state now. Call it only where parserIdle is true (between writes, in a write callback). */
export function snapshotOf(term: Terminal): TermSnapshot {
  const core = coreOf(term)
  const buffers = core._bufferService.buffers
  const ih = core._inputHandler
  const cs = ih._charsetService
  // Every one a boolean in xterm 5.5 (CoreService's DEFAULT_DEC_PRIVATE_MODES and the DECSET/DECRST handlers).
  const dec: Record<string, boolean> = { ...core.coreService.decPrivateModes }
  return {
    cols: term.cols,
    rows: term.rows,
    alt: buffers.active === buffers.alt,
    normal: bufferOf(term, buffers.normal, 'normal'),
    altBuffer: bufferOf(term, buffers.alt, 'alternate'),
    dec,
    insert: core.coreService.modes.insertMode,
    cursorHidden: core.coreService.isCursorHidden,
    convertEol: term.options.convertEol === true,
    cursorStyle: term.options.cursorStyle as TermSnapshot['cursorStyle'], // always set: xterm's default is 'block'
    cursorBlink: term.options.cursorBlink === true,
    mouseProtocol: core.coreMouseService.activeProtocol,
    mouseEncoding: core.coreMouseService.activeEncoding,
    fg: ih._curAttrData.fg,
    bg: ih._curAttrData.bg,
    join: ih._parser.precedingJoinState,
    charset: charsetOut(cs.charset),
    charsets: [0, 1, 2, 3].map((g) => charsetOut(cs._charsets[g])),
    glevel: cs.glevel,
  }
}

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)
const isRun = (u: unknown): u is CellRun =>
  Array.isArray(u) && u.length === 4 && isInt(u[0]) && u[0] >= 0 && Array.isArray(u[1]) &&
  u[1].every((c) => typeof c === 'string') && typeof u[2] === 'string' && u[2].length === u[1].length &&
  /^[0-2]*$/.test(u[2]) && (u[3] === 0 || u[3] === 1)
const isCharset = (c: unknown): c is CharsetMap | null =>
  c === null || (!!c && typeof c === 'object' && !Array.isArray(c) && Object.values(c).every((v) => typeof v === 'string'))
const isBufferSnapshot = (b: unknown): b is BufferSnapshot => {
  const s = b as BufferSnapshot
  return !!s && typeof s === 'object' && Array.isArray(s.rows) && Array.isArray(s.tabs) &&
    [s.base, s.disp, s.x, s.y, s.top, s.bottom, s.savedX, s.savedY, s.savedFg, s.savedBg].every(isInt) &&
    s.disp >= 0 && s.disp <= s.base && s.base <= s.rows.length && isInt(s.max) && s.max > 0 && s.max >= s.rows.length &&
    s.rows.every((r) => !!r && typeof r.wrapped === 'boolean' && Array.isArray(r.runs) && r.runs.every(isRun)) &&
    s.tabs.every(isInt) && isCharset(s.savedCharset)
}

/** A snapshot as it came over the wire, checked for shape. */
export function isTermSnapshot(x: unknown): x is TermSnapshot {
  const s = x as TermSnapshot
  return !!s && typeof s === 'object' && isInt(s.cols) && isInt(s.rows) && s.cols > 0 && s.rows > 0 &&
    typeof s.alt === 'boolean' && isBufferSnapshot(s.normal) && isBufferSnapshot(s.altBuffer) &&
    !!s.dec && typeof s.dec === 'object' && typeof s.insert === 'boolean' && typeof s.cursorHidden === 'boolean' &&
    typeof s.convertEol === 'boolean' && ['block', 'underline', 'bar'].includes(s.cursorStyle) &&
    typeof s.cursorBlink === 'boolean' && typeof s.mouseProtocol === 'string' && typeof s.mouseEncoding === 'string' &&
    isInt(s.fg) && isInt(s.bg) && isInt(s.join) && isCharset(s.charset) && Array.isArray(s.charsets) &&
    s.charsets.length === 4 && s.charsets.every(isCharset) && [0, 1, 2, 3].includes(s.glevel)
}

const ESC = '\x1b'

/** The output a FRESH model of the snapshot's size parses before applySnapshot: a switch to the alternate screen
 *  (?1047h: no cursor save, no clear of the main screen) if that is the active one, else nothing. */
export function snapshotPrelude(s: TermSnapshot): string {
  return s.alt ? `${ESC}[?1047h` : ''
}

/** The most cells one step of snapshotSteps sets (a step then takes a few ms at most). */
export const APPLY_STEP_CELLS = 16 * 1024

/** A buffer put back in steps: its lines first, then its rows, at most APPLY_STEP_CELLS cells a step (a row with more
 *  is a step of its own), then the rest of its state. */
function bufferSteps(term: Terminal, which: 'normal' | 'alt', s: BufferSnapshot): Array<() => void> {
  const buf = (): BufferLike => coreOf(term)._bufferService.buffers[which]
  const steps: Array<() => void> = [() => {
    const b = buf()
    // The snapshot's limit, never below the lines the buffer has (xterm's setter would keep them past it). An inactive
    // alternate buffer holds no lines (xterm fills it as it opens) and takes none. Any other keeps the lines it has and
    // grows to the snapshot's, and to a full screen from the snapshot's base, up to its limit (a buffer that full wraps
    // lines.get around, as the one the snapshot came from does).
    b.lines.maxLength = Math.max(s.max, b.lines.length)
    if (b.lines.length) {
      const n = Math.min(Math.max(s.rows.length, s.base + term.rows), b.lines.maxLength)
      while (b.lines.length < n) b.lines.push(b.getBlankLine(b.getNullCell()))
    }
  }]
  const cellsOf = (y: number): number => s.rows[y].runs.reduce((n, r) => n + r[1].length, 0)
  for (let y = 0; y < s.rows.length;) {
    const y0 = y
    let cells = cellsOf(y++)
    while (y < s.rows.length && cells + cellsOf(y) <= APPLY_STEP_CELLS) cells += cellsOf(y++)
    const y1 = y
    steps.push(() => applyRows(buf(), s, y0, y1))
  }
  steps.push(() => {
    const b = buf()
    b.ybase = s.base
    b.ydisp = s.disp
    b.x = s.x
    b.y = s.y
    b.scrollTop = s.top
    b.scrollBottom = s.bottom
    b.tabs = {}
    for (const t of s.tabs) b.tabs[t] = true
    b.savedX = s.savedX
    b.savedY = s.savedY
    b.savedCurAttrData.fg = s.savedFg
    b.savedCurAttrData.bg = s.savedBg
    b.savedCharset = charsetIn(s.savedCharset)
  })
  return steps
}

function applyRows(b: BufferLike, s: BufferSnapshot, from: number, to: number): void {
  const attr: AttrLike = { fg: 0, bg: 0 }
  for (let y = from; y < Math.min(to, b.lines.length); y++) {
    const line = b.lines.get(y) as LineLike // y is inside the buffer
    line.isWrapped = s.rows[y].wrapped
    for (const [x0, cells, widths, p] of s.rows[y].runs) {
      attr.bg = p ? PROTECTED : 0
      for (let i = 0; i < cells.length && x0 + i < line.length; i++) {
        const cps = Array.from(cells[i], (c) => c.codePointAt(0) as number)
        line.setCellFromCodepoint(x0 + i, cps.length ? cps[0] : 0, Number(widths[i]), attr)
        for (let k = 1; k < cps.length; k++) line.addCodepointToCell(x0 + i, cps[k], 0)
      }
    }
  }
}

/** The whole state, cells included, set straight into a FRESH model of its size that has parsed snapshotPrelude(s)
 *  and nothing else, in steps run in order with no output parsed between them: each sets at most APPLY_STEP_CELLS cells,
 *  so a caller that runs them as separate write callbacks (terminalAnswerer.ts) lets xterm's own 12 ms slice, and the
 *  process, come between. A snapshot holds at most 2 x rows x cols cells of the largest size the model has had (no
 *  scrollback; an alternate screen keeps a taller size's lines). */
export function snapshotSteps(term: Terminal, s: TermSnapshot): Array<() => void> {
  return [
    ...bufferSteps(term, 'normal', s.normal),
    ...bufferSteps(term, 'alt', s.altBuffer),
    () => {
      const core = coreOf(term)
      const modes = core.coreService.decPrivateModes
      for (const k of Object.keys(modes)) if (typeof s.dec[k] === 'boolean') modes[k] = s.dec[k]
      core.coreService.modes.insertMode = s.insert
      core.coreService.isCursorHidden = s.cursorHidden
      term.options.convertEol = s.convertEol
      term.options.cursorStyle = s.cursorStyle
      term.options.cursorBlink = s.cursorBlink
      try { core.coreMouseService.activeProtocol = s.mouseProtocol } catch { /* a name this xterm does not know */ }
      try { core.coreMouseService.activeEncoding = s.mouseEncoding } catch { /* likewise */ }
      const ih = core._inputHandler
      ih._curAttrData.fg = s.fg
      ih._curAttrData.bg = s.bg
      ih._parser.precedingJoinState = s.join
      ih._charsetService.charset = charsetIn(s.charset)
      ih._charsetService._charsets = s.charsets.map(charsetIn)
      ih._charsetService.glevel = s.glevel
    },
  ]
}

/** snapshotSteps, all at once. */
export function applySnapshot(term: Terminal, s: TermSnapshot): void {
  for (const step of snapshotSteps(term, s)) step()
}
