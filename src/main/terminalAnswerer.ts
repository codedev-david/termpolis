import { tqAbs, tqEv, tqIv } from './tqProbe'
// One model per spawn that answers the terminal's queries (TERMQUERY; the list and why: src/shared/terminalQueries.ts).
//
// A headless xterm, fed every byte the pty writes, answers exactly what the pane's browser xterm answered before, with
// the same bytes: DA1, DA2, DSR, DECXCPR, DECRQM, DECRQSS from xterm's own InputHandler, and the OSC 4/10/11/12 colour
// reports the browser Terminal adds (_handleColorEvent), from the terminal's theme. It is fed whether or not a pane is
// mounted, and only live output ever reaches it, so a pane replaying history can no longer answer anything twice.
//
// Ordering: the model parses writes in order (in pieces, round robin with the other models of its process:
// answerPace.ts) and answers while parsing, so an answer follows the output before its query.
// A resize is queued behind the output already fed (`write('', cb)`), so a query is answered at the size the program
// saw when it asked.
//
// This runs where the pty is read: the ptyHost on Windows, the answer host for a pty in main. Never on main's thread:
// a flood in one terminal would otherwise cost every other terminal its parse time.
//
// Snapshots (the answer host's, so a restarted host can rebuild its models; answerHostClient.ts): a model counts the
// output it has parsed and the resizes, palettes and app-mouse changes it has applied, and on request hands over its
// whole state (answerSnapshot.ts) at the first point, at or after the request, where its parser is between sequences,
// with the counts at that point. A model made from a snapshot and then given what came after it answers as the original
// would have; the rebuilding and that replay answer nothing.

import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { type AnswerPalette, type Rgb, colorReply, isAnswerPalette, resolvePalette, swallowsMouseDecset } from '../shared/terminalQueries'
import { pacedWriter } from './answerPace'
import { type TermSnapshot, charsToIdle, isTermSnapshot, parserIdle, snapshotOf, snapshotPrelude, snapshotSteps } from './answerSnapshot'

/** A model's whole state at one point of its terminal's stream. */
export interface AnswererSnapshot {
  /** Output parsed up to that point (UTF-16 units, counted from the terminal's start), and the resizes, palettes and
   *  app-mouse changes applied. */
  offset: number
  ops: number
  term: TermSnapshot
  palette: AnswerPalette
  appMouse: boolean
  /** What the program set with OSC 4/10/11/12 over the palette. */
  overrides: Array<[number, Rgb]>
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0
const isRgb = (c: unknown): c is Rgb => Array.isArray(c) && c.length === 3 && c.every((v) => Number.isInteger(v))

/** A snapshot as it came over the wire, checked for shape. */
export function isAnswererSnapshot(x: unknown): x is AnswererSnapshot {
  const s = x as AnswererSnapshot
  return !!s && typeof s === 'object' && isCount(s.offset) && isCount(s.ops) && isTermSnapshot(s.term) &&
    isAnswerPalette(s.palette) && typeof s.appMouse === 'boolean' && Array.isArray(s.overrides) &&
    s.overrides.every((o) => Array.isArray(o) && Number.isInteger(o[0]) && isRgb(o[1]))
}

export interface TerminalAnswerer {
  /** Live pty output, in order. */
  feed(data: string): void
  /** Output from before this model (a restarted host's replay): parsed for state, answers nothing. Only straight after
   *  the model is made, before any snapshot is asked for. */
  seed(data: string): void
  resize(cols: number, rows: number): void
  setPalette(palette: AnswerPalette): void
  setAppMouse(allow: boolean): void
  /** The model's state at the first point, at or after everything fed so far, where its parser is between sequences.
   *  What is fed meanwhile (output, resizes, palettes, app-mouse changes, in order) waits, and output is parsed only up
   *  to that point first. null if the state could not be read. */
  snapshot(cb: (snap: AnswererSnapshot | null) => void): void
  /** Resolves once everything fed so far has been parsed (and answered). */
  flushed(): Promise<void>
  dispose(): void
}

export interface TerminalAnswererOptions {
  cols: number
  rows: number
  /** Where answers go: straight to the pty, as if typed, but never through the user's gate or recording. */
  write: (answer: string) => void
  palette?: AnswerPalette
  appMouse?: boolean
  /** Where this model's counts start: a model made in place of one that had already parsed output. */
  at?: { offset: number; ops: number }
  /** Rebuild this state first, answering nothing. Its size, palette, app-mouse setting and counts replace the above. */
  restore?: AnswererSnapshot
}

let live = 0
/** How many models are alive (the leak test counts them back to zero). */
export function liveAnswerers(): number {
  return live
}

const validSize = (n: number): boolean => Number.isInteger(n) && n > 0

/** xterm's ColorRequestType and SpecialColorIndex (common/Types.ts). */
const REPORT = 0
const SET = 1
const RESTORE = 2
const FG = 256
const BG = 257
const CURSOR = 258

/** xterm 5.5's IColorEvent (common/Types.ts): a report, a set (always with its colour: OSC 4/10/11/12 push one only once
 *  the spec parses), or a restore (no index: the 256 ansi colours). */
type ColorEvent =
  | { type: typeof REPORT; index: number }
  | { type: typeof SET; index: number; color: [number, number, number] }
  | { type: typeof RESTORE; index?: number }
interface InputHandlerLike { onColor(cb: (events: ColorEvent[]) => void): { dispose(): void } }

/** What arrives while a snapshot waits for the parser to finish a sequence, in order. */
type Held =
  | { data: string }
  | { op: () => void }
  | { snap: (s: AnswererSnapshot | null) => void }
  | { flush: () => void }
interface Gate {
  hold: Held[]
  /** A write is with the parser; the pump runs again when it is parsed. */
  busy: boolean
  /** Who gets the snapshot taken at the next point the parser is between sequences. */
  cbs: Array<(s: AnswererSnapshot | null) => void>
}

export function createTerminalAnswerer(opts: TerminalAnswererOptions): TerminalAnswerer {
  const restore = opts.restore && isAnswererSnapshot(opts.restore) ? opts.restore : undefined
  const cols = restore ? restore.term.cols : opts.cols
  const rows = restore ? restore.term.rows : opts.rows
  const term = new Terminal({
    cols: validSize(cols) ? cols : 80,
    rows: validSize(rows) ? rows : 24,
    scrollback: 0,
    allowProposedApi: true,
  })
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  live++
  let disposed = false
  let muted = false
  let appMouse = restore ? restore.appMouse : opts.appMouse === true
  let theme: AnswerPalette = restore ? restore.palette : isAnswerPalette(opts.palette) ? opts.palette : resolvePalette(null)
  // What the program set with OSC 4/10/11/12 over the theme, as the pane's xterm keeps it until a theme change.
  const overrides = new Map<number, Rgb>(restore ? restore.overrides : [])
  // Output handed to the parser and changes applied, counted from the terminal's start.
  const at = restore ?? opts.at
  let offset = at && isCount(at.offset) ? at.offset : 0
  let ops = at && isCount(at.ops) ? at.ops : 0
  let gate: Gate | null = null

  const send = (answer: string): void => {
    if (disposed || muted) return
    try { opts.write(answer) } catch { /* the pty went away mid-answer: its exit disposes this model */ }
  }
  term.onData(send)

  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => swallowsMouseDecset(params, appMouse))

  const colorOf = (index: number): Rgb => {
    const set = overrides.get(index)
    if (set) return set
    if (index === FG) return theme.foreground
    if (index === BG) return theme.background
    if (index === CURSOR) return theme.cursor
    return theme.ansi[index]
  }
  const identOf = (index: number): string =>
    index === FG ? '10' : index === BG ? '11' : index === CURSOR ? '12' : `4;${index}`
  const core = (term as unknown as { _core: { _inputHandler: InputHandlerLike } })._core
  {
    // DIAG: every parse call of this model's xterm, as a busy interval (recorded in main only, where the probe is on).
    const ih = core._inputHandler as unknown as { parse: (d: string | Uint8Array, p?: boolean) => unknown }
    const orig = ih.parse.bind(ih)
    ih.parse = (d, p) => { const t = tqAbs(); try { return orig(d, p) } finally { tqIv('parse', t) } }
  }
  // Every write goes through here: to xterm's write in pieces, round robin with the other models (answerPace.ts).
  const tw = pacedWriter((data, cb) => { term.write(data, cb) })
  core._inputHandler.onColor((events) => {
    for (const ev of events) {
      switch (ev.type) {
        case REPORT:
          // Every index xterm reports has a colour: OSC 4 takes 0-255 only, and the theme has all 256 (isAnswerPalette).
          send(colorReply(identOf(ev.index), colorOf(ev.index)))
          break
        case SET:
          overrides.set(ev.index, [ev.color[0], ev.color[1], ev.color[2]])
          break
        case RESTORE:
          if (ev.index === undefined) {
            for (const k of [...overrides.keys()]) if (k < 256) overrides.delete(k)
          } else {
            overrides.delete(ev.index)
          }
          break
      }
    }
  })

  if (restore) {
    // Muted, although nothing in it asks anything: the alternate screen if that is the active one, then the state set in.
    // Today the mute changes nothing (the prelude is '' or ESC[?1047h, neither answered, and snapshotSteps set state
    // without parsing), so the control mutant that drops it survives by design. It stays as a guard: a later prelude
    // that does draw an answer must not send it to the shell.
    // Set in steps, each its own write callback, so a large screen is put back across xterm's slices, never in one block
    // (answerSnapshot.ts, snapshotSteps); nothing is parsed between them, as all later output is written after.
    muted = true
    tw.write(snapshotPrelude(restore.term))
    const steps = snapshotSteps(term, restore.term)
    steps.forEach((step, i) => {
      tw.write('', () => {
        if (disposed) return
        const tqr = tqAbs()
        step()
        tqIv('cut', tqr)
        if (i === steps.length - 1) muted = false
      })
    })
  }

  const take = (): AnswererSnapshot | null => {
    try {
      const tqs = tqAbs()
      try { return { offset, ops, term: snapshotOf(term), palette: theme, appMouse, overrides: [...overrides] } } finally { tqIv('snap', tqs) }
    } catch (e) {
      console.error('[answers] could not take a snapshot:', e)
      return null
    }
  }

  // An op is counted when applied, whether or not it changes anything, as main counts what it sent.
  const applyOp = (fn: () => void): void => {
    ops++
    fn()
  }
  const op = (fn: () => void): void => {
    if (disposed) return
    if (gate) { gate.hold.push({ op: fn }); kick(); return }
    // Behind the output already fed, so it lands in stream order.
    tw.write('', () => { if (!disposed) applyOp(fn) })
  }
  const feed = (data: string): void => {
    if (disposed || !data) return
    if (gate) { gate.hold.push({ data }); kick(); return }
    offset += data.length
    tw.write(data)
  }
  const snapshot = (cb: (s: AnswererSnapshot | null) => void): void => {
    if (disposed) { cb(null); return }
    if (gate) { gate.hold.push({ snap: cb }); kick(); return }
    const g: Gate = { hold: [], busy: true, cbs: [cb] }
    gate = g
    tw.write('', () => { g.busy = false; pump() })
  }
  const flushed = (): Promise<void> => {
    if (disposed) return Promise.resolve()
    return new Promise((resolve) => {
      if (gate) { gate.hold.push({ flush: resolve }); kick(); return }
      tw.write('', () => resolve())
    })
  }
  const release = (g: Gate, snap: AnswererSnapshot | null): void => {
    gate = null
    for (const cb of g.cbs) cb(snap)
    for (const h of g.hold) {
      if ('data' in h) feed(h.data)
      else if ('op' in h) op(h.op)
      else if ('snap' in h) snapshot(h.snap)
      else void flushed().then(h.flush)
    }
  }
  // Runs with everything handed to the parser parsed. Gives it the held output only up to where it could next be
  // between sequences, looks again, and so on: the snapshot is taken at the first such point, never past it.
  function pump(): void {
    const g = gate
    if (!g || disposed) return
    for (;;) {
      if (parserIdle(term)) { release(g, take()); return }
      const head = g.hold[0]
      if (!head) { g.busy = false; return } // mid-sequence and nothing more yet: the next output carries on from here
      if ('data' in head) {
        const n = Math.max(1, charsToIdle(term, head.data))
        const piece = head.data.slice(0, n)
        if (n >= head.data.length) g.hold.shift()
        else head.data = head.data.slice(n)
        g.busy = true
        offset += piece.length
        tw.write(piece, pump)
        return
      }
      g.hold.shift()
      if ('op' in head) applyOp(head.op)
      else if ('snap' in head) g.cbs.push(head.snap) // asked later, still mid-sequence: the same first idle point
      else head.flush() // everything fed before it is parsed
    }
  }
  function kick(): void {
    if (gate && !gate.busy) pump()
  }

  return {
    feed,
    seed(data) {
      if (disposed || !data) return
      tw.write('', () => { muted = true })
      offset += data.length
      tw.write(data, () => { muted = false })
    },
    resize(cols, rows) {
      op(() => { if (!disposed && validSize(cols) && validSize(rows)) term.resize(cols, rows) })
    },
    setPalette(palette) {
      // Applied in stream order, like a theme change reaching the pane between two writes.
      op(() => {
        if (!isAnswerPalette(palette)) return
        theme = palette
        overrides.clear()
      })
    },
    setAppMouse(allow) {
      op(() => { appMouse = allow === true })
    },
    snapshot,
    flushed,
    dispose() {
      if (disposed) return
      disposed = true
      live--
      if (gate) {
        const cbs = gate.cbs
        gate = null
        for (const cb of cbs) cb(null)
      }
      tw.dispose()
      term.dispose()
    },
  }
}
