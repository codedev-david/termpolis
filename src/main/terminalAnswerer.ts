// One model per spawn that answers the terminal's queries (TERMQUERY; the list and why: src/shared/terminalQueries.ts).
//
// A headless xterm, fed every byte the pty writes, answers exactly what the pane's browser xterm answered before, with
// the same bytes: DA1, DA2, DSR, DECXCPR, DECRQM, DECRQSS from xterm's own InputHandler, and the OSC 4/10/11/12 colour
// reports the browser Terminal adds (_handleColorEvent), from the terminal's theme. It is fed whether or not a pane is
// mounted, and only live output ever reaches it, so a pane replaying history can no longer answer anything twice.
//
// Ordering: xterm parses writes in order and answers while parsing, so an answer follows the output before its query.
// A resize is queued behind the output already fed (`write('', cb)`), so a query is answered at the size the program
// saw when it asked.
//
// This runs where the pty is read: the ptyHost on Windows, the answer host for a pty in main. Never on main's thread:
// a flood in one terminal would otherwise cost every other terminal its parse time.

import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { type AnswerPalette, type Rgb, colorReply, isAnswerPalette, resolvePalette, swallowsMouseDecset } from '../shared/terminalQueries'

export interface TerminalAnswerer {
  /** Live pty output, in order. */
  feed(data: string): void
  /** Output from before this model (a restarted host's reseed): parsed for state, answers nothing. */
  seed(data: string): void
  resize(cols: number, rows: number): void
  setPalette(palette: AnswerPalette): void
  setAppMouse(allow: boolean): void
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

interface ColorEvent { type: number; index: number; color?: [number, number, number] }
interface InputHandlerLike { onColor(cb: (events: ColorEvent[]) => void): { dispose(): void } }

export function createTerminalAnswerer(opts: TerminalAnswererOptions): TerminalAnswerer {
  const term = new Terminal({
    cols: validSize(opts.cols) ? opts.cols : 80,
    rows: validSize(opts.rows) ? opts.rows : 24,
    scrollback: 0,
    allowProposedApi: true,
  })
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  live++
  let disposed = false
  let muted = false
  let appMouse = opts.appMouse === true
  let theme: AnswerPalette = isAnswerPalette(opts.palette) ? opts.palette : resolvePalette(null)
  // What the program set with OSC 4/10/11/12 over the theme, as the pane's xterm keeps it until a theme change.
  const overrides = new Map<number, Rgb>()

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
  core._inputHandler.onColor((events) => {
    for (const ev of events) {
      if (ev.type === REPORT) {
        const c = colorOf(ev.index)
        if (c) send(colorReply(identOf(ev.index), c))
      } else if (ev.type === SET && ev.color) {
        overrides.set(ev.index, [ev.color[0], ev.color[1], ev.color[2]])
      } else if (ev.type === RESTORE) {
        if (ev.index === undefined) {
          for (const k of [...overrides.keys()]) if (k < 256) overrides.delete(k)
        } else {
          overrides.delete(ev.index)
        }
      }
    }
  })

  return {
    feed(data) {
      if (disposed || !data) return
      term.write(data)
    },
    seed(data) {
      if (disposed || !data) return
      term.write('', () => { muted = true })
      term.write(data, () => { muted = false })
    },
    resize(cols, rows) {
      if (disposed || !validSize(cols) || !validSize(rows)) return
      term.write('', () => { if (!disposed) term.resize(cols, rows) })
    },
    setPalette(palette) {
      if (disposed || !isAnswerPalette(palette)) return
      // Applied in stream order, like a theme change reaching the pane between two writes.
      term.write('', () => {
        theme = palette
        overrides.clear()
      })
    },
    setAppMouse(allow) {
      if (disposed) return
      term.write('', () => { appMouse = allow === true })
    },
    flushed() {
      if (disposed) return Promise.resolve()
      return new Promise((resolve) => term.write('', () => resolve()))
    },
    dispose() {
      if (disposed) return
      disposed = true
      live--
      term.dispose()
    },
  }
}
