// The questions a program asks its terminal, and who answers them (TERMQUERY, Lumopolis 5).
//
// A program in a terminal can ask the terminal things: where the cursor is (DSR 6), what kind of terminal it is (DA1,
// DA2), whether a mode is on (DECRQM), a setting (DECRQSS), a colour (OSC 4/10/11/12 with `?`). PowerShell's line
// editor on Linux and macOS asks for the cursor on every key, and waits for the answer.
//
// The pane's xterm used to answer. A terminal with no pane (a hidden swarm worker, the conductor, every terminal while
// Settings is open) got no answer at all, and a pane re-parsing old output on mount answered questions asked long ago,
// into whatever ran in the terminal now.
//
// Now one model per spawn answers, in the process that reads the pty (ptyHost.ts on Windows, answerHost.ts for a pty
// in main), from every byte the pty wrote, pane or no pane. The pane answers nothing: it swallows every query below.
// The list is pinned against xterm's own reply sites (tests/shared/terminalQueries.test.ts): an xterm that learns to
// answer something new fails that test until it is listed here.

/** A CSI or DCS handler identifier, as xterm's parser takes it. */
export interface QueryId {
  prefix?: string
  intermediates?: string
  final: string
}

export interface QuerySpec {
  name: string
  id: QueryId
  /** The xterm InputHandler method that answers it (what the pin test matches). */
  method: string
}

/** CSI queries xterm answers, all of which the model answers and the pane swallows. */
export const ANSWERED_CSI: readonly QuerySpec[] = [
  { name: 'DA1', id: { final: 'c' }, method: 'sendDeviceAttributesPrimary' },
  { name: 'DA2', id: { prefix: '>', final: 'c' }, method: 'sendDeviceAttributesSecondary' },
  { name: 'DSR', id: { final: 'n' }, method: 'deviceStatus' },
  { name: 'DECXCPR', id: { prefix: '?', final: 'n' }, method: 'deviceStatusPrivate' },
  { name: 'DECRQM', id: { intermediates: '$', final: 'p' }, method: 'requestMode' },
  { name: 'DECRQM private', id: { prefix: '?', intermediates: '$', final: 'p' }, method: 'requestMode' },
]

/** DCS queries: DECRQSS. */
export const ANSWERED_DCS: readonly QuerySpec[] = [
  { name: 'DECRQSS', id: { intermediates: '$', final: 'q' }, method: 'requestStatusString' },
]

/** OSC colour idents whose `?` slots are queries. A set in the same sequence is not a query: the pane still applies it. */
export const ANSWERED_OSC_COLORS: readonly number[] = [4, 10, 11, 12]

/**
 * xterm's other reply sites, and why neither the model nor the pane answers through them in their place:
 *  - windowOptions / _reportWindowsOptions (XTWINOPS 14t, 16t, 18t): only with the `windowOptions` option, which
 *    neither the pane (terminalOptions.ts) nor the model sets, so nobody answers. The pin test checks both stay off.
 *  - _reportFocus, _handleTextAreaFocus, _handleTextAreaBlur: focus is the pane's to report (a terminal with no pane
 *    has none). The pane drops the focus-out a replayed ?1004h provokes (TerminalPane.tsx, FOCUS_OUT).
 *  - user input (keys, paste, mouse): `triggerDataEvent(data, true)`, typed, not answered.
 */
export const NOT_ANSWERED_BY_MODEL: readonly string[] = [
  'windowOptions', '_reportWindowsOptions', '_reportFocus', '_handleTextAreaFocus', '_handleTextAreaBlur',
]

/** The browser Terminal method that answers the OSC colour queries (what the pin test matches). */
export const COLOR_REPLY_METHOD = '_handleColorEvent'

/** DEC private modes 1000-1003: the mouse trackers the pane swallows unless the user lets apps have the mouse
 *  (renderer/src/lib/mouseMode.ts MOUSE_TRACKING_MODES, which a test keeps equal to this). */
export const MOUSE_TRACKERS: readonly number[] = [1000, 1001, 1002, 1003]

const leading = (p: number | number[]): number => (typeof p === 'number' ? p : p[0])

/** Whether the pane swallows this `CSI ? … h` whole (TerminalPane.tsx): any tracker in it, with app mouse control off.
 *  The model swallows the same, so its DECRQM answers say what the pane's xterm would. */
export function swallowsMouseDecset(params: (number | number[])[], allowAppMouse: boolean): boolean {
  return !allowAppMouse && params.some((p) => MOUSE_TRACKERS.includes(leading(p)))
}

/** What an OSC colour sequence does in the pane once its queries are taken out: null when it asks nothing (xterm
 *  handles it as usual), else the sequences that apply its sets alone (none for a pure query). */
export function oscColorSets(ident: number, data: string): string[] | null {
  const slots = data.split(';')
  if (!slots.includes('?')) return null
  const out: string[] = []
  if (ident === 4) {
    // index;spec pairs (xterm's setOrReportIndexedColor).
    const sets: string[] = []
    for (let i = 0; i + 1 < slots.length; i += 2) {
      if (slots[i + 1] !== '?') sets.push(`${slots[i]};${slots[i + 1]}`)
    }
    if (sets.length > 0) out.push(`\x1b]4;${sets.join(';')}\x1b\\`)
    return out
  }
  // 10, 11, 12: each further slot is the next special colour, up to the cursor (xterm's _setOrReportSpecialColor).
  for (let i = 0; i < slots.length && ident + i <= 12; i++) {
    if (slots[i] !== '?') out.push(`\x1b]${ident + i};${slots[i]}\x1b\\`)
  }
  return out
}

export interface Disposable { dispose(): void }

/** The parts of xterm's parser API the pane's swallow uses. */
export interface QueryParser {
  registerCsiHandler(id: QueryId, cb: (params: (number | number[])[]) => boolean): Disposable
  registerDcsHandler(id: QueryId, cb: (data: string, params: (number | number[])[]) => boolean): Disposable
  registerOscHandler(ident: number, cb: (data: string) => boolean): Disposable
}

/**
 * The pane's side: every query above is swallowed, live or replayed, so the pane's xterm never answers one.
 * `apply` writes back a colour set that shared a sequence with a query (rare: `OSC 4;1;?;2;#fff`), so the pane still
 * shows it.
 */
export function swallowQueries(parser: QueryParser, apply: (seq: string) => void): Disposable[] {
  const out: Disposable[] = []
  for (const q of ANSWERED_CSI) out.push(parser.registerCsiHandler(q.id, () => true))
  for (const q of ANSWERED_DCS) out.push(parser.registerDcsHandler(q.id, () => true))
  for (const ident of ANSWERED_OSC_COLORS) {
    out.push(parser.registerOscHandler(ident, (data) => {
      const sets = oscColorSets(ident, data)
      if (sets === null) return false
      for (const s of sets) apply(s)
      return true
    }))
  }
  return out
}

// --- Colours -------------------------------------------------------------------------------------------------------

export type Rgb = [number, number, number]

/** The colours a terminal's xterm reports: what browser xterm's theme service holds for its theme. */
export interface AnswerPalette {
  foreground: Rgb
  background: Rgb
  cursor: Rgb
  /** 256 entries. */
  ansi: Rgb[]
}

/** The theme fields the palette reads (xterm's ITheme, the parts that are colours a query can ask for). */
export interface PaletteTheme {
  foreground?: string
  background?: string
  cursor?: string
  black?: string
  red?: string
  green?: string
  yellow?: string
  blue?: string
  magenta?: string
  cyan?: string
  white?: string
  brightBlack?: string
  brightRed?: string
  brightGreen?: string
  brightYellow?: string
  brightBlue?: string
  brightMagenta?: string
  brightCyan?: string
  brightWhite?: string
  extendedAnsi?: string[]
}

const ANSI_NAMES = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const

/** xterm 5.5's defaults (browser/services/ThemeService.ts). */
const DEFAULT_FG: Rgb = [0xff, 0xff, 0xff]
const DEFAULT_BG: Rgb = [0, 0, 0]
const DEFAULT_CURSOR: Rgb = [0xff, 0xff, 0xff]
const DEFAULT_16: Rgb[] = [
  '2e3436', 'cc0000', '4e9a06', 'c4a000', '3465a4', '75507b', '06989a', 'd3d7cf',
  '555753', 'ef2929', '8ae234', 'fce94f', '729fcf', 'ad7fa8', '34e2e2', 'eeeeec',
].map((h) => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)] as Rgb)

export function defaultAnsi(): Rgb[] {
  const out = DEFAULT_16.map((c) => [...c] as Rgb)
  const v = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff]
  for (let i = 0; i < 216; i++) out.push([v[((i / 36) % 6) | 0], v[((i / 6) % 6) | 0], v[i % 6]])
  for (let i = 0; i < 24; i++) {
    const c = 8 + i * 10
    out.push([c, c, c])
  }
  return out
}

/** A `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` colour (every Termpolis theme's form; a test keeps them so), else null. */
export function parseHexColor(s: string | undefined): Rgb | null {
  if (typeof s !== 'string') return null
  const m = /^#([0-9a-f]+)$/i.exec(s.trim())
  if (!m) return null
  const h = m[1]
  if (h.length === 3 || h.length === 4) return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16)) as Rgb
  if (h.length === 6 || h.length === 8) return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb
  return null
}

/** The palette browser xterm builds from `theme` (ThemeService.setTheme): each colour, or xterm's default for it. */
export function resolvePalette(theme: PaletteTheme | null | undefined): AnswerPalette {
  const t = theme ?? {}
  const ansi = defaultAnsi()
  ANSI_NAMES.forEach((name, i) => { ansi[i] = parseHexColor(t[name]) ?? ansi[i] })
  if (Array.isArray(t.extendedAnsi)) {
    const n = Math.min(240, t.extendedAnsi.length)
    for (let i = 0; i < n; i++) ansi[16 + i] = parseHexColor(t.extendedAnsi[i]) ?? ansi[16 + i]
  }
  return {
    foreground: parseHexColor(t.foreground) ?? [...DEFAULT_FG] as Rgb,
    background: parseHexColor(t.background) ?? [...DEFAULT_BG] as Rgb,
    cursor: parseHexColor(t.cursor) ?? [...DEFAULT_CURSOR] as Rgb,
    ansi,
  }
}

/** Whether `p` is a palette as resolvePalette makes one (it crosses two process boundaries). */
export function isAnswerPalette(p: unknown): p is AnswerPalette {
  const rgb = (c: unknown): boolean =>
    Array.isArray(c) && c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)
  if (!p || typeof p !== 'object') return false
  const o = p as Record<string, unknown>
  return rgb(o.foreground) && rgb(o.background) && rgb(o.cursor) && Array.isArray(o.ansi) && o.ansi.length === 256 && o.ansi.every(rgb)
}

const hex4 = (n: number): string => {
  const s = n.toString(16).padStart(2, '0')
  return s + s
}

/** Browser xterm's answer to a colour query (Terminal._handleColorEvent): `ident` is 10, 11, 12 or `4;<index>`. */
export function colorReply(ident: string, c: Rgb): string {
  return `\x1b]${ident};rgb:${hex4(c[0])}/${hex4(c[1])}/${hex4(c[2])}\x1b\\`
}

/** The renderer's channels to main for what the models answer with (preload sends, index.ts receives). */
export const TERMINAL_ANSWERS_IPC = {
  /** { id, palette: AnswerPalette | null }: a terminal's theme colours; null once the terminal is gone. */
  palette: 'terminal:answer-palette',
  /** boolean: the app's "programs may use the mouse" setting. */
  appMouse: 'terminal:answer-app-mouse',
} as const
