// TERMQUERY gate 5: the pane's swallowQueries drops only the replies xterm generates. What the user does reaches the pty
// exactly as it did before: typing, paste (bracketed), focus in and out, and mouse reports.
//
// Two REAL browser xterms (the pane's), opened in jsdom, side by side: one as at base, one with swallowQueries on its
// parser as TerminalPane.tsx registers it. Each gets the same output and the same user actions, and what each sends
// toward the pty (onData) is compared. The program has turned on SGR mouse reports (1000 + 1006), focus reports (1004)
// and bracketed paste (2004): every report a user action can make is live. (The pane's separate mouse-DECSET swallow,
// mouseMode.ts, predates the change and is not part of either.)
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { swallowQueries } from '../../src/shared/terminalQueries'

const E = '\x1b'
const ST = `${E}\\`
const MODES = `${E}[?1000h${E}[?1006h${E}[?1004h${E}[?2004h`
/** Every query the model answers, as one program would write them: device, status, cursor, mode, setting, colour. */
const QUERIES = `${E}[c${E}[>c${E}[5n${E}[6n${E}[?6n${E}[?2004$p${E}[4$p${E}P$qm${ST}${E}]10;?${ST}${E}]11;?\x07${E}]4;1;?${ST}`

interface Side { term: Terminal; sent: string[] }
const opened: Terminal[] = []

const realMatchMedia = (window as { matchMedia?: unknown }).matchMedia

beforeAll(() => {
  // xterm's open() asks for matchMedia, which jsdom does not have.
  ;(window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  })
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} })
})

afterAll(() => {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = realMatchMedia
  vi.unstubAllGlobals()
})

afterEach(() => {
  while (opened.length) opened.pop()!.dispose()
  document.body.innerHTML = ''
})

function side(swallow: boolean): Side {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  term.open(el)
  if (swallow) swallowQueries(term.parser, (seq) => { term.write(seq) })
  const sent: string[] = []
  term.onData((d) => { sent.push(d) })
  opened.push(term)
  return { term, sent }
}

const write = (t: Terminal, d: string): Promise<void> => new Promise((resolve) => { t.write(d, resolve) })

interface MouseCore { coreMouseService: { triggerMouseEvent(e: { col: number; row: number; button: number; action: number; ctrl: boolean; alt: boolean; shift: boolean }): boolean } }
const core = (t: Terminal): MouseCore => (t as unknown as { _core: MouseCore })._core

/** What a user does at the pane, in the order a session might: each through the path the pane's DOM events take. */
function userActs(t: Terminal): void {
  const area = t.textarea!
  area.dispatchEvent(new FocusEvent('focus'))
  t.input('ls -la\r', true)
  t.paste('one\ntwo')
  // A left click at column 5, row 3 (0-based), and its release: what MouseService hands on from a mousedown/mouseup.
  core(t).coreMouseService.triggerMouseEvent({ col: 4, row: 2, button: 0, action: 1, ctrl: false, alt: false, shift: false })
  core(t).coreMouseService.triggerMouseEvent({ col: 4, row: 2, button: 0, action: 0, ctrl: false, alt: false, shift: false })
  area.dispatchEvent(new FocusEvent('blur'))
}

const USER = [
  `${E}[I`,
  'ls -la\r',
  `${E}[200~one\rtwo${E}[201~`,
  `${E}[<0;5;3M`,
  `${E}[<0;5;3m`,
  `${E}[O`,
]

describe('swallowQueries leaves the user\'s input alone', () => {
  it('with every report mode on, the two xterms are in the same modes and send the same for every user action', async () => {
    const base = side(false)
    const pane = side(true)
    await write(base.term, MODES)
    await write(pane.term, MODES)
    expect(pane.term.modes).toEqual(base.term.modes)
    expect(pane.term.modes).toMatchObject({ mouseTrackingMode: 'vt200', sendFocusMode: true, bracketedPasteMode: true })
    // Turning focus reports on reports the focus state at once (xterm's _reportFocus): a pane's, not a query's.
    expect(pane.sent).toEqual(base.sent)
    const from = base.sent.length
    userActs(base.term)
    userActs(pane.term)
    expect(base.sent.slice(from)).toEqual(USER)
    expect(pane.sent.slice(from)).toEqual(USER)
  })

  it('the queries get replies only from the xterm without the swallow; user actions around them still go through', async () => {
    const base = side(false)
    const pane = side(true)
    await write(base.term, MODES)
    await write(pane.term, MODES)
    const b0 = base.sent.length
    const p0 = pane.sent.length

    await write(base.term, QUERIES)
    await write(pane.term, QUERIES)
    const replies = base.sent.slice(b0)
    // Every query had its reply at base: device, status, cursor, mode, setting, colours.
    expect(replies.join('')).toContain(`${E}[?1;2c`)
    expect(replies.join('')).toContain(`${E}[1;1R`)
    expect(replies.join('')).toContain(`${E}[?2004;1$y`)
    expect(replies.join('')).toContain(`${E}]11;rgb:`)
    expect(replies.length).toBeGreaterThanOrEqual(11)
    expect(pane.sent.slice(p0)).toEqual([])

    // Queries and user actions interleaved: the pane sends exactly the user's part, in order.
    userActs(base.term)
    userActs(pane.term)
    await write(base.term, QUERIES)
    await write(pane.term, QUERIES)
    userActs(base.term)
    userActs(pane.term)
    expect(pane.sent.slice(p0)).toEqual([...USER, ...USER])
    const baseUser = base.sent.slice(b0 + replies.length)
    expect(baseUser.slice(0, USER.length)).toEqual(USER)
    expect(baseUser.slice(-USER.length)).toEqual(USER)
    expect(pane.term.modes).toEqual(base.term.modes)
  })
})
