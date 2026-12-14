import { describe, it, expect } from 'vitest'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { TerminalScreen, screenOf, screenOfReplay, screenSizeOf, cursorExtentOf, resizeReportOf, viewOfReplay, DEFAULT_SCREEN } from '../../src/shared/terminalScreen'
import fixtures from '../fixtures/agentScreens.json'

const E = '\x1b'

/** The rows @xterm/headless shows after the same output: the emulator the app itself renders with. */
async function xtermRows(raw: string, cols = 80, rows = 24): Promise<string[]> {
  const term = new HeadlessTerminal({ cols, rows, allowProposedApi: true, scrollback: 0 })
  await new Promise<void>((resolve) => term.write(raw, resolve))
  const buf = term.buffer.active
  const out: string[] = []
  for (let i = 0; i < rows; i++) out.push((buf.getLine(buf.viewportY + i)?.translateToString(true) ?? '').trimEnd())
  term.dispose()
  return out
}

const screens: Array<[string, string]> = []
for (const agent of ['claude', 'codex', 'agy'] as const) {
  for (const [moment, raw] of Object.entries(fixtures[agent] as Record<string, string>)) screens.push([`${agent} ${moment}`, raw])
}

describe('TerminalScreen against @xterm/headless', () => {
  // Real ConPTY output of Claude Code, Codex and agy (tests/fixtures/agentScreens.json): from the
  // start of a session, and windows that begin mid-stream, as a full output buffer does.
  it.each(screens)('draws the real %s screen as xterm does', async (_name, raw) => {
    expect(screenOf(raw, DEFAULT_SCREEN).lines()).toEqual(await xtermRows(raw))
  })

  it.each([
    ['wide glyphs, and one that no longer fits the row', `ab界c\r\n${'x'.repeat(79)}界d`],
    ['a combining mark and writing over half of a wide glyph', `é 漢字${E}[1;5Hz${E}[2;1H漢${E}[2;2Hy`],
    ['autowrap at the last column, and with it off', `${'w'.repeat(80)}next${E}[3;1H${E}[?7l${'n'.repeat(85)}`],
    ['a scroll region with line feeds, IND and RI', `${E}[5;10r${E}[10;1Hone\n\ntwo${E}D${E}[5;1H${E}Mthree${E}[r`],
    ['inserted, deleted and erased cells and lines', `abcdefgh${E}[1;3H${E}[2@${E}[1;6H${E}[3P${E}[2;1Hrow2${E}[2;1H${E}[L${E}[4;1Hrow4${E}[3;1H${E}[M${E}[1;2H${E}[3X`],
    ['erase in line and display, each way', `l1 one\r\nl2 two\r\nl3 three${E}[2;4H${E}[1K${E}[1;3H${E}[K${E}[3;5H${E}[1J${E}[3;7H${E}[0J`],
    ['scrolling up and down by CSI S and T', `top\r\nmid\r\nlow${E}[2S${E}[1T${E}[24;1Hbottom`],
    ['relative moves, CHA, VPA, CNL, CPL, HPA, HPR, VPR and tabs', `${E}[5;5Hx${E}[2Ay${E}[3Bz${E}[4Cw${E}[2Dv${E}[10Gu${E}[7dt${E}[2Es${E}[Fr${E}[20\`q${E}[2ap${E}[2eo\tn${E}[2Im${E}[Zl`],
    ['the alternate screen and back', `main text${E}[?1049halt text${E}[2;1Hmore${E}[?1049l after`],
    ['saved and restored cursors, both spellings', `${E}[3;3H${E}7${E}[10;10Ha${E}8b${E}[5;5H${E}[sc${E}[12;12H${E}[ud`],
    ['a full reset, OSC, DCS and charset sequences, and cancelled CSIs', `gone${E}cfresh${E}]0;title${E}\\${E}P1;2|data${E}\\${E}(B${E}[2${E}[3;1Hx${E}[2\x18y${E}[1;1\x1az`],
    ['private, DEC and intermediate sequences it ignores', `${E}[?25l${E}[>4;2m${E}[<1u${E}[?u${E}[0 q${E}[?2026hshown${E}[?2026l${E}[!p${E}[c${E}[6n end`],
    ['a scroll down with extra parameters', `ab${E}[5;5Tcd`],
    ['backspace, NEL, and RI below the top row', `abc\x08\x08X${E}Enext${E}[5;1H${E}Mup`],
    ['a sequence abandoned for another, and a string cancelled', `${E}(${E}[2;2Ha${E}${E}[3;3Hb${E}Pdata\x18c${E}]0;t\x07`],
    ['a combining mark after the last column, and code points past every range', `${'x'.repeat(80)}́${E}[3;1H\u{e0061}\u{2fa1d}ok`],
    ['an empty parameter, and erasing a whole line', `${E}[;5Hq${E}[2;1Habc${E}[2Kd`],
    ['moving up or down from outside the scroll region', `${E}[5;10r${E}[2;1H${E}[Aa${E}[20;1H${E}[Bb${E}[22;3H${E}[3eZ`],
    ['inserting and deleting lines outside the scroll region', `${E}[3;5r${E}[1;1Hrow1${E}[L${E}[M${E}[10;1Hrow10${E}[2L${E}[2M${E}[4;1Hin${E}[L${E}[r`],
    ['C0 controls inside a CSI, which run', `ab${E}[\r1Cc${E}[2\n;3Hz${E}[5\x07;5Hv`],
    ['a saved cursor with parameters, and charsets with intermediates', `${E}[3;3H${E}[1s${E}[9;9H${E}[1uq${E}( Bx${E}%Gy`],
    ['a combining mark at the start of a row', `ab\ŕc`],
    ['a line feed at the bottom row, under the scroll region', `${E}[1;5r${E}[24;1Hx\ny${E}[r`],
    ['47 and 1049, switching or not, and their saved cursors', `main${E}[?47h${E}[5;5Halt${E}[?47lZ${E}[?1049l${E}[?1049h${E}[?1049hq${E}[?1049lr`],
    ['a scroll region and a saved cursor on each screen', `${E}[3;6r${E}[2;2H${E}7${E}[?1049h${E}[8;8H${E}7${E}[1;4r${E}[4;1H\n\nalt${E}8A${E}[?1049l${E}8B\n${E}[6;1H\n\nm`],
    ['erasing the scrollback only', `abc${E}[3Jd`],
    // systemd 257's 80-systemd-osc-context.sh (Fedora, Ubuntu): an OSC 3008 ended by ST, between the echoed line and the prompt mark
    // and before the line's own output (david-linux, bash 5.3).
    ['an OSC 3008 ended by ST between a line and its output', `p $ ${E}]7378;n;H\x07echo x\r\n${E}[?2004l\r${E}]3008;start=7da4;type=command;cwd=/tmp${E}\\${E}]7378;n;C\x07x\r\n`],
    ['cursor moves far past every edge', `${E}[999;999Hz${E}[0;0Ha${E}[99Ab${E}[99Bc${E}[99Dd${E}[2;99rx${E}[5;3ry`],
    ['tab counts past the last stop, both ways', `ab${E}[300Ix${E}[2;5H${E}[300Zy${E}[3;9H${E}[2Zw`],
  ])('matches xterm on %s', async (_name, raw) => {
    expect(screenOf(raw, DEFAULT_SCREEN).lines()).toEqual(await xtermRows(raw))
  })
})

describe('TerminalScreen', () => {
  it('reads a ConPTY repaint as the screen shows it, not as the stream spells it', () => {
    // Claude Code's footer, as ConPTY sends it: cursor-forwards for the spaces, then an erase.
    const raw = `${E}[21;3H⏵⏵${E}[1Cbypass${E}[1Cpermissions${E}[1Con${E}[1C·${E}[1Cesc${E}[1Cto${E}[1Cinterrupt${E}[21;49H${E}[K`
    expect(screenOf(raw).lines()[20]).toBe('  ⏵⏵ bypass permissions on · esc to interrupt'.slice(0, 48).trimEnd())
  })

  it('keeps the parser state across writes that split a sequence', () => {
    const screen = new TerminalScreen()
    for (const piece of [`${E}`, '[2', ';', '5H', 'ab', `${E}]0;sp`, 'lit', '\x07', `${E}[1`, 'C', 'c']) screen.write(piece)
    expect(screen.lines()[1]).toBe('    ab c')
    expect(screen.title).toBe('split')
  })

  it('keeps the last window title, from OSC 0 or 2, and ignores the icon name', () => {
    const screen = screenOf(`${E}]0;✳ Claude Code\x07${E}]1;icon\x07${E}]2;◐ Claude Code${E}\\`)
    expect(screen.title).toBe('◐ Claude Code')
    expect(screenOf(`${E}]0\x07`).title).toBe('')
  })

  it('hands over the rows that scroll off the top of the main screen, once, and none from the alternate one', () => {
    const screen = new TerminalScreen({ cols: 20, rows: 3 })
    screen.write('one\r\ntwo\r\nthree\r\nfour\r\nfive')
    expect(screen.takeScrolledOff()).toEqual(['one', 'two'])
    expect(screen.takeScrolledOff()).toEqual([])
    screen.write(`${E}[?1049h\r\na\r\nb\r\nc\r\nd${E}[?1049l`)
    expect(screen.takeScrolledOff()).toEqual([])
    // A scroll region that doesn't start at the top scrolls nothing off the screen.
    screen.write(`${E}[2;3r${E}[3;1H\r\nx\r\ny`)
    expect(screen.takeScrolledOff()).toEqual([])
  })

  it('keeps at most the last thousand rows that scrolled off', () => {
    const screen = new TerminalScreen({ cols: 10, rows: 2 })
    screen.write(Array.from({ length: 1205 }, (_, i) => `r${i}`).join('\r\n'))
    const off = screen.takeScrolledOff()
    expect(off).toHaveLength(1000)
    // r1203 and r1204 are still on the screen.
    expect(off[off.length - 1]).toBe('r1202')
  })

  it('moves a tab count no screen needs at once: CHT and CBT stop at the margin', () => {
    // A worker's raw output reaches this from a file cat'ed to a shell, and the bridge and submit
    // replay it every few seconds: a count that steps tab stops one by one froze the thread.
    const started = Date.now()
    expect(screenOf(`${E}[2147483647Iz`).lines()[0]).toBe(`${' '.repeat(79)}z`)
    expect(screenOf(`${E}[1;50H${E}[2147483647Zz`).lines()[0]).toBe('z')
    // A count parseInt reads as 1e20, and every other counted sequence with one.
    expect(screenOf(`${E}[99999999999999999999Iz`).lines()[0]).toBe(`${' '.repeat(79)}z`)
    expect(screenOf(`ab${E}[99999999999999999999@${E}[99999999999999999999X${E}[99999999999999999999Lc`).lines()[0]).toBe('c')
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('clamps a nonsense size to one cell', () => {
    const screen = new TerminalScreen({ cols: 0, rows: -3 })
    screen.write('xyz')
    expect(screen.lines()).toEqual(['z'])
  })
})

describe('screenOfReplay', () => {
  it('replays a read of all main holds as the terminal drew it: its size, its modes, past a cut sequence', () => {
    // 10 columns: "0123456789ab" wraps after the 10th. The window opens with the rest of a cut
    // sequence ("2;1H"), and the evicted output before it had turned autowrap off.
    const wraps = screenOfReplay({ output: '2;1H0123456789ab', skip: 4, cols: 10, rows: 3 })
    expect(wraps.lines()).toEqual(['0123456789', 'ab', ''])
    const unwrapped = screenOfReplay({ output: '2;1H0123456789ab', skip: 4, preamble: `${E}[?7l`, cols: 10, rows: 3 })
    expect(unwrapped.lines()).toEqual(['012345678b', '', ''])
  })

  it('without a size, takes the one its output reaches', () => {
    expect(screenOfReplay({ output: `${E}[30;100Hx` }).lines()).toHaveLength(30)
  })
})

describe('viewOfReplay', () => {
  it('is the screen main kept when the read carries one: the window it came with has lost the box (F-R2-2)', () => {
    const kept = { lines: ['reply', '─'.repeat(10), '> ', '─'.repeat(10)], title: 'claude' }
    expect(viewOfReplay({ output: 'only the last words', cols: 10, rows: 4, screen: kept })).toBe(kept)
  })

  it('is the window drawn as the terminal drew it when it carries none', () => {
    const view = viewOfReplay({ output: `${E}]0;title\x07${E}[2;1Hrow two`, cols: 10, rows: 3 })
    expect(view).toEqual({ lines: ['', 'row two', ''], title: 'title' })
  })
})

describe('screenSizeOf', () => {
  it('is a hidden terminal\'s 80x24 when the stream never addresses past it', () => {
    expect(screenSizeOf(`${E}[24;80Hx${E}[3Hy`)).toEqual({ cols: 80, rows: 24 })
    expect(screenSizeOf('plain output')).toEqual(DEFAULT_SCREEN)
  })

  it('grows to the furthest cell a resized terminal\'s repaint addresses', () => {
    expect(screenSizeOf(`${E}[30;1H${E}[12;121f`)).toEqual({ cols: 121, rows: 30 })
  })

  it('caps an absurd position', () => {
    expect(screenSizeOf(`${E}[99999;99999H`)).toEqual({ cols: 1000, rows: 500 })
  })
})

describe('cursorExtentOf', () => {
  it('is the furthest cell addressed, however small, and 0 by 0 for none', () => {
    expect(cursorExtentOf(`${E}[20;60Hx${E}[3Hy`)).toEqual({ cols: 60, rows: 20 })
    expect(cursorExtentOf('plain output')).toEqual({ cols: 0, rows: 0 })
    expect(cursorExtentOf(`${E}[99999;99999H`)).toEqual({ cols: 1000, rows: 500 })
  })
})

describe('resizeReportOf', () => {
  it("is the size of ConPTY's last resize report, or null", () => {
    expect(resizeReportOf(`a${E}[8;40;160tb${E}[8;20;60tc`)).toEqual({ cols: 60, rows: 20 })
    expect(resizeReportOf(`${E}[18;40;160t${E}[8;0;0t`)).toBeNull()
    expect(resizeReportOf(`${E}[8;99999;99999t`)).toEqual({ cols: 1000, rows: 500 })
  })
})

// HOLD-C R6 (H6-2, H6-3): the screen rule. The screen records where the shell's verified prompt mark was drawn, as it parses it, and
// says what lies from there to the cursor and whether it is one logical line (every row break between them a wrap); and the cursor's
// own logical line, joined across wraps.
describe('the prompt mark\'s cell and logical lines (HOLD-C R6)', () => {
  const MARK = `${E}]7378;${'v'.repeat(32)}\x07`
  const HOOKED = `${E}]7378;${'v'.repeat(32)};H\x07`
  const marked = (raw: string, cols = 20, rows = 6): TerminalScreen => {
    const s = new TerminalScreen({ cols, rows }, { mark: `7378;${'v'.repeat(32)}` })
    s.write(raw)
    return s
  }

  it('no mark seen, or no mark prefix given: no prompt line', () => {
    expect(marked('$ abc').promptLine()).toBeNull()
    const plain = new TerminalScreen({ cols: 20, rows: 6 })
    plain.write(`$ ${MARK}abc`)
    expect(plain.promptLine()).toBeNull()
  })

  it('the text from the mark to the cursor, on one row', () => {
    expect(marked(`user@host:~$ ${MARK}claude`).promptLine()).toEqual({ text: 'claude', oneLine: true, soft: true, joined: true, after: '' })
    expect(marked(`$ ${HOOKED}`).promptLine()).toEqual({ text: '', oneLine: true, soft: true, joined: true, after: '' })
    // An accepted mark ('c' nonce letters) or another 7378 is no prompt mark.
    expect(marked(`$ ${E}]7378;${'c'.repeat(32)};C\x07x`).promptLine()).toBeNull()
    expect(marked(`$ ${E}]7379;${'v'.repeat(32)}\x07x`).promptLine()).toBeNull()
  })

  it('the latest mark counts; a backspace and an erase take text back', () => {
    expect(marked(`$ ${MARK}old\r\n$ ${MARK}ne\b \bw`).promptLine()).toEqual({ text: 'nw', oneLine: true, soft: true, joined: true, after: '' })
    expect(marked(`$ ${MARK}abcdef${E}[3D${E}[K`).promptLine()).toEqual({ text: 'abc', oneLine: true, soft: true, joined: true, after: '' })
  })

  it('a line typed past the last column wraps: one logical line, its text joined', () => {
    // 20 columns: "$ " then 25 letters, the row filled and autowrapped.
    expect(marked(`$ ${MARK}${'a'.repeat(18)}bcdefgh`).promptLine()).toEqual({ text: 'a'.repeat(18) + 'bcdefgh', oneLine: true, soft: true, joined: true, after: '' })
    // The prompt itself wraps (bash 3.2's long prompt): the mark is on the second row.
    expect(marked(`${'p'.repeat(25)}$ ${MARK}claude`).promptLine()).toEqual({ text: 'claude', oneLine: true, soft: true, joined: true, after: '' })
  })

  it('rows join only through a real autowrap (HOLD-C R7 H7-1 (d), Opus R6 L3): a line feed after a full row is a new line', () => {
    // The letters fill the row; a line feed then moves down. xterm clears isWrapped on it, and so does the gate: not one logical line,
    // so a key there is refused (screen-mismatch), never written on a guess that readline moved into its own row.
    expect(marked(`$ ${MARK}${'a'.repeat(18)}\r\nbc`).promptLine()!.oneLine).toBe(false)
    // A space written with the wrap pending autowraps (readline's " \r"): that is a real wrap, and the text is joined.
    expect(marked(`$ ${MARK}${'a'.repeat(18)} \rbc`).promptLine()).toEqual({ text: 'a'.repeat(18) + 'bc', oneLine: true, soft: true, joined: true, after: '' })
  })

  it('zsh\'s margin redraw (HOLD-C R8 ruling 3): not one logical line, as xterm reads it, but every break after a row filled to its last column', async () => {
    // 20 columns: "$ " and 18 letters fill the row; ZLE writes a space (the autowrap), "\r", an erase from the first cell, the next
    // letter, "\r" and the letter again. xterm clears the new row's isWrapped on that erase (wrappedRows follows it): two rows, as
    // before, and `soft` says the break follows a row the cursor passed by printing, the soft wrap the gate takes only for its draft.
    const raw = `$ ${MARK}${'a'.repeat(18)} \r${E}[Kb\rbcd`
    expect(marked(raw).promptLine()).toEqual({ text: 'a'.repeat(18) + 'bcd', oneLine: false, soft: true, joined: true, after: '' })
    expect(marked(raw).wrappedRows()).toEqual([false, false, false, false, false, false])
    expect(await xtermRows(raw, 20, 6)).toEqual(['$ ' + 'a'.repeat(18), 'bcd', '', '', '', ''])
    // Twice over, the row after it too; and a real wrap beside a redrawn one.
    const two = `$ ${MARK}${'a'.repeat(18)} \r${E}[Kb\r${'b'.repeat(20)} \r${E}[Kc\rcd`
    expect(marked(two).promptLine()).toEqual({ text: 'a'.repeat(18) + 'b'.repeat(20) + 'cd', oneLine: false, soft: true, joined: true, after: '' })
    const mixed = `$ ${MARK}${'a'.repeat(18)} \r${E}[Kb\r${'b'.repeat(20)}cd`
    expect(marked(mixed).promptLine()).toEqual({ text: 'a'.repeat(18) + 'b'.repeat(20) + 'cd', oneLine: false, soft: true, joined: true, after: '' })
    // Not soft: a line feed into the row, with or without the redraw; a row the autowrap never reached (a break before the last
    // column, by a line feed or by a cursor move); an index (ESC D) or next line (ESC E) into the wrapped row, a line feed too.
    const notFilled = [
      `$ ${MARK}${'a'.repeat(18)} \r${E}[Kb\rbcd${E}[1A\n`,
      `$ ${MARK}${'a'.repeat(18)}\r\n${E}[Kb\rbcd`,
      `$ ${MARK}ab\r\n${E}[2;1H${E}[Kbcd`,
      `$ ${MARK}ab${E}[2;1Hbcd`,
      `$ ${MARK}${'a'.repeat(17)}${E}[2;1Hbcd`,
      `$ ${MARK}${'a'.repeat(18)}bcd${E}[1A${E}D`,
      `$ ${MARK}${'a'.repeat(18)}bcd${E}[1A${E}E${E}[3C`,
      // A redrawn break after one that is not soft: every break must be.
      `$ ${MARK}ab${E}[2;1H${'b'.repeat(20)} \r${E}[Kc\rcd`,
    ]
    for (const r of notFilled) expect(marked(r).promptLine(), JSON.stringify(r)).toMatchObject({ oneLine: false, soft: false, joined: false })
    // Text after the cursor on the line joined through a soft wrap: not soft, though xterm's line (`after`) ends at the cursor; still one
    // line joined so (`joined`, what lineEntered reads). The cursor back at the end of the full row (its last cell printed again), "bcd"
    // on the redrawn row below; and back on the redrawn row itself.
    expect(marked(`${raw}${E}[1A${E}[20Ga`).promptLine()).toEqual({ text: 'a'.repeat(18), oneLine: true, soft: false, joined: true, after: '' })
    expect(marked(`${raw}${E}[2D`).promptLine()).toEqual({ text: 'a'.repeat(18) + 'b', oneLine: false, soft: false, joined: true, after: 'cd' })
    // A real wrap below the cursor joins as before: one logical line, `after` the text, not soft.
    expect(marked(`$ ${MARK}${'a'.repeat(18)}bcd${E}[1A${E}[20Ga`).promptLine()).toEqual({ text: 'a'.repeat(18), oneLine: true, soft: false, joined: true, after: 'bcd' })
  })

  it('a line feed after a row that is not full is a line entered: not one logical line', () => {
    expect(marked(`$ ${MARK}claude\r\nWelcome`).promptLine()).toEqual({ text: 'claude' + ' '.repeat(12) + 'Welcome', oneLine: false, soft: false, joined: false, after: '' })
    // bash 3.2's long prompt wrapped, a line entered at it: the break after the typed text is a line feed.
    expect(marked(`${'p'.repeat(25)}$ ${MARK}ls\r\nx`).promptLine()!.oneLine).toBe(false)
  })

  it('the cursor before the mark, or moved above it: not one line', () => {
    expect(marked(`$ ${MARK}abc\r`).promptLine()!.oneLine).toBe(false)
    expect(marked(`\r\n$ ${MARK}abc${E}[1;1H`).promptLine()!.oneLine).toBe(false)
  })

  it('a mark drawn with a wrap pending (the prompt filling its row) starts on the next row', () => {
    expect(marked(`${'p'.repeat(20)}${MARK}ab`).promptLine()).toEqual({ text: 'ab', oneLine: true, soft: true, joined: true, after: '' })
    expect(marked(`${'p'.repeat(20)}${MARK}`).promptLine()).toEqual({ text: '', oneLine: true, soft: true, joined: true, after: '' })
  })

  it('a cursor with a wrap pending is after the last column', () => {
    expect(marked(`$ ${MARK}${'a'.repeat(18)}`).promptLine()).toEqual({ text: 'a'.repeat(18), oneLine: true, soft: true, joined: true, after: '' })
  })

  it('scrolling keeps the mark\'s place, until it scrolls off the screen', () => {
    expect(marked(`${'x\r\n'.repeat(5)}$ ${MARK}${'a'.repeat(18)}bc`, 20, 6).promptLine()).toEqual({ text: 'a'.repeat(18) + 'bc', oneLine: true, soft: true, joined: true, after: '' })
    expect(marked(`$ ${MARK}ls\r\n${'x\r\n'.repeat(5)}`, 20, 6).promptLine()).toBeNull()
    // A full-screen scroll (CSI S) moves it up with the rest.
    expect(marked(`\r\n\r\n$ ${MARK}ab${E}[1S`).promptLine()).toEqual({ text: 'ab' + ' '.repeat(20), oneLine: false, soft: false, joined: false, after: '' })
  })

  it('the alternate screen, a wipe, a reset, inserted or deleted lines or a region scroll lose the mark', () => {
    expect(marked(`$ ${MARK}vim${E}[?1049h`).promptLine()).toBeNull()
    expect(marked(`$ ${MARK}vim${E}[?1049h${E}[?1049l`).promptLine()).toBeNull()
    // A mark printed on the alternate screen is none, there or back on the main one.
    expect(marked(`${E}[?1049h$ ${MARK}x`).promptLine()).toBeNull()
    expect(marked(`${E}[?1049h$ ${MARK}x${E}[?1049l`).promptLine()).toBeNull()
    expect(marked(`$ ${MARK}x${E}[2J`).promptLine()).toBeNull()
    expect(marked(`$ ${MARK}x${E}[1J`).promptLine()).toBeNull()
    expect(marked(`$ ${MARK}x${E}c`).promptLine()).toBeNull()
    expect(marked(`$ ${MARK}x${E}[L`).promptLine()).toBeNull()
    expect(marked(`$ ${MARK}x${E}[M`).promptLine()).toBeNull()
    expect(marked(`$ ${MARK}x${E}[T`).promptLine()).toBeNull()
    // A reverse index above the top of the screen scrolls down; elsewhere it only moves the cursor up.
    expect(marked(`\r\n$ ${MARK}x${E}M`).promptLine()).not.toBeNull()
    expect(marked(`$ ${MARK}x${E}M`).promptLine()).toBeNull()
    expect(marked(`$ ${MARK}x${E}[2;4r${E}[4;1H\n`).promptLine()).toBeNull()
    // An erase below the cursor keeps it.
    expect(marked(`$ ${MARK}x${E}[J`).promptLine()).toEqual({ text: 'x', oneLine: true, soft: true, joined: true, after: '' })
  })

  it('wrap flags follow xterm\'s isWrapped: set by an autowrap, cleared by a line feed into the row, carried by a scroll', async () => {
    const raws = [
      `${'a'.repeat(25)}\r\nb`,
      `${'a'.repeat(45)}`,
      `${'a'.repeat(20)}\r\nb`,
      `${'a'.repeat(25)}${E}[1;1H\n${E}[2;1Hz`,
      `${'x\r\n'.repeat(4)}${'a'.repeat(50)}`,
      // An erase from a row's first cell clears its flag (to its end, the whole row, or below); one before the cursor, or from a
      // later cell, keeps it.
      `${'a'.repeat(25)}\r${E}[K`,
      `${'a'.repeat(25)}\r${E}[2K`,
      `${'a'.repeat(25)}\r${E}[J`,
      `${'a'.repeat(25)}\r${E}[1K`,
      `${'a'.repeat(25)}${E}[3G${E}[K`,
      // zsh's margin redraw after a row filled to its last column (ZLE, seen on macOS and Ubuntu): a space that wraps, a carriage return
      // and an erase from the first cell. xterm clears the new row's flag, and wrappedRows with it; the gate's join keeps the line one
      // (promptLine, HOLD-C R8 ruling 3).
      `${'a'.repeat(20)} ${E}[K`,
    ]
    for (const raw of raws) {
      const term = new HeadlessTerminal({ cols: 20, rows: 6, allowProposedApi: true, scrollback: 0 })
      await new Promise<void>((resolve) => term.write(raw, resolve))
      const want: boolean[] = []
      for (let i = 0; i < 6; i++) want.push(term.buffer.active.getLine(term.buffer.active.viewportY + i)?.isWrapped ?? false)
      term.dispose()
      const s = new TerminalScreen({ cols: 20, rows: 6 })
      s.write(raw)
      expect(s.wrappedRows(), JSON.stringify(raw)).toEqual(want)
    }
  })
})
// HOLD-C R8 H8-4: under ConPTY the mark passes through ahead of the prompt text ConPTY paints, so the line is read from the mark's cell or
// from the start of a row after it, whichever first begins with the prompt's last line as the mark carries it (`head`).
describe('promptLine(head): the line read where the prompt was drawn (HOLD-C R8 H8-4)', () => {
  const NONCE = 'v'.repeat(32)
  const T = (tail: string): string => `${E}]7378;${NONCE};H;${tail}\x07`
  const HEAD = 'PS C:\\r> '
  const marked = (raw: string, cols = 20, rows = 6): TerminalScreen => {
    const s = new TerminalScreen({ cols, rows }, { mark: `7378;${NONCE}` })
    s.write(raw)
    return s
  }

  it('the prompt painted after the mark at its own cell: read from the mark', () => {
    expect(marked(`${T(HEAD)}${HEAD}ls`).promptLine(HEAD)).toEqual({ text: `${HEAD}ls`, oneLine: true, soft: true, joined: true, after: '' })
    // No head asked for (Unix): the mark's cell, as before.
    expect(marked(`${HEAD}${T(HEAD)}ls`).promptLine()).toEqual({ text: 'ls', oneLine: true, soft: true, joined: true, after: '' })
  })

  it('conpty-hard-row: the mark at the end of a row, the prompt painted from the start of the next by a cursor move, is one line', () => {
    // ConPTY moves the cursor (no autowrap) to the next row and paints the prompt there: read from that row's start.
    expect(marked(`out${T(HEAD)}${E}[2;1H${HEAD}ls`).promptLine(HEAD)).toEqual({ text: `${HEAD}ls`, oneLine: true, soft: true, joined: true, after: '' })
    // Several rows on: the first row after the mark that starts with the head.
    expect(marked(`${T(HEAD)}${E}[3;1H${HEAD}`).promptLine(HEAD)).toEqual({ text: HEAD, oneLine: true, soft: true, joined: true, after: '' })
    // The line itself wrapping: still one logical line.
    expect(marked(`out${T(HEAD)}${E}[2;1H${HEAD}${'a'.repeat(15)}`).promptLine(HEAD)).toEqual({ text: HEAD + 'a'.repeat(15), oneLine: true, soft: true, joined: true, after: '' })
  })

  // ConPTY passes the mark through at once and paints the text in its own frame: on a loaded machine the prompt is drawn before the
  // mark lands (the Windows flake of an exited agent's prompt read as 'screen-mismatch' for ever). The cells right before the mark's
  // cell are then exactly the head, and the line starts there.
  it('the prompt already painted when the mark lands: the cells before the mark are the head, and the line starts there', () => {
    const one = (text: string) => ({ text, oneLine: true, soft: true, joined: true, after: '' })
    expect(marked(`${HEAD}${T(HEAD)}`).promptLine(HEAD)).toEqual(one(HEAD))
    expect(marked(`${HEAD}${T(HEAD)}ls`).promptLine(HEAD)).toEqual(one(`${HEAD}ls`))
    // A prompt whose last line follows other rows (a two-row prompt), the mark after its last row.
    expect(marked(`user@host ~\r\n${HEAD}${T(HEAD)}ls`).promptLine(HEAD)).toEqual(one(`${HEAD}ls`))
    // Not the head before the mark: no such place (the old reading), whatever follows.
    const none = { text: '', oneLine: false, soft: false, joined: false, after: '' }
    expect(marked(`${'z'.repeat(HEAD.length)}${T(HEAD)}ls`).promptLine(HEAD)).toEqual(none)
    // The prompt on a row above the mark's: two rows are not one logical line.
    expect(marked(`${HEAD}\r\n    ${T(HEAD)}ls`).promptLine(HEAD)!.oneLine).toBe(false)
    // The mark that precedes its prompt still reads where it always did.
    expect(marked(`${T(HEAD)}${HEAD}ls`).promptLine(HEAD)).toEqual(one(`${HEAD}ls`))
  })

  it('the prompt painted before its mark counts cells, not code points: a wide glyph or a combining mark in the head', () => {
    const one = (text: string) => ({ text, oneLine: true, soft: true, joined: true, after: '' })
    const wide = 'PS C:\\\u4e2d> '
    const combining = 'cafe\u0301> '
    expect(marked(`${wide}${T(wide)}`).promptLine(wide)).toEqual(one(wide))
    expect(marked(`${combining}${T(combining)}ls`).promptLine(combining)).toEqual(one(`${combining}ls`))
  })

  it('no place the head starts, or the prompt drawn twice below its mark: not one line, which no rule accepts', () => {
    const none = { text: '', oneLine: false, soft: false, joined: false, after: '' }
    expect(marked(`${T(HEAD)}${E}[2;1Hsomething else`).promptLine(HEAD)).toEqual(none)
    // A repaint (a second prompt, no mark of its own) below the first: found first at the old one, and two rows are not one line.
    expect(marked(`${T(HEAD)}${HEAD}\r\n${HEAD}ls`).promptLine(HEAD)!.oneLine).toBe(false)
    // The head at the start of a row an autowrap reached is not a place the prompt starts.
    const wrapped = marked(`${T(HEAD)}${'x'.repeat(20)}${HEAD}`).promptLine(HEAD)
    expect(wrapped).toEqual(none)
  })

  // The two contracts switchGate.ts promptRule leans on (HOLD-C R8 equivalents gate-10 and b-12), held over seeded screens: a line read
  // as one logical line starts with the head asked for, and a line whose rows join, soft wraps and all, to nothing after the cursor has
  // nothing after the cursor (afterCursor over soft wraps extends the one over autowraps alone, so it is never the shorter).
  it('contracts over seeded screens: a oneLine line starts with its head; soft means nothing after the cursor', () => {
    let seed = 0x5eed
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return (seed >>> 8) % n
    }
    const HEADS = ['', HEAD, 'PS> ', '$ ']
    const parts: Array<() => string> = [
      () => T(HEADS[rnd(HEADS.length)]), () => HEAD, () => 'PS> ls', () => 'a'.repeat(1 + rnd(25)), () => ' ', () => '\r\n', () => '\r',
      () => `${E}[${1 + rnd(6)};${1 + rnd(20)}H`, () => `${E}[${1 + rnd(5)}D`, () => `${E}[${1 + rnd(5)}C`, () => `${E}[K`, () => `${E}[J`,
      () => `${E}[1A`, () => '\b', () => `${E}[2m --resume${E}[0m${E}[9D`, () => `${' '.repeat(rnd(4))}${E}[K`,
      // A line run past its row and erased from the start of the row it wrapped to (zsh's margin redraw): rows joined by a soft wrap only.
      () => `${'a'.repeat(31 + rnd(10))}\r${E}[K`,
    ]
    const seen = { oneLineHead: 0, soft: 0, after: 0, softRows: 0 }
    for (let i = 0; i < 3000; i++) {
      let raw = T(HEADS[rnd(HEADS.length)])
      for (let k = 1 + rnd(12); k > 0; k--) raw += parts[rnd(parts.length)]()
      const screen = marked(raw, 10 + rnd(21), 6)
      for (const head of HEADS) {
        const line = screen.promptLine(head)
        if (!line) continue
        if (line.oneLine) {
          expect(line.text.startsWith(head), JSON.stringify({ raw, head })).toBe(true)
          if (head !== '') seen.oneLineHead++
        }
        if (line.soft) {
          expect(line.after, JSON.stringify({ raw, head })).toBe('')
          seen.soft++
          if (!line.oneLine) seen.softRows++
        }
        if (line.after !== '') seen.after++
      }
    }
    // The screens reach every case the contracts speak of: a head found, soft lines over rows, text after the cursor.
    expect(seen.oneLineHead).toBeGreaterThan(50)
    expect(seen.soft).toBeGreaterThan(50)
    expect(seen.after).toBeGreaterThan(50)
    expect(seen.softRows).toBeGreaterThan(0)
  })
})
