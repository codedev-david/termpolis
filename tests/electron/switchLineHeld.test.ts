// 1.63.4: a switch types at the shell's prompt only where the line there is proven empty. shellLine.ts keeps the last write anything
// but the switch made to each terminal; accountSwitch.ts lineHeld reads it with what the shell printed after it.
import { describe, it, expect, beforeEach } from 'vitest'
import { LINE_HELD_WHY, lineHeld, type SwitchIO } from '../../src/main/accountSwitch'
import { focusOnly, forgetForeignWrites, lastForeignWrite, noteForeignWrite, setLineOutputEnd, writeEnds } from '../../src/main/shellLine'

const E = '\x1b'
const REPORT = `${E}]7;file://host/tmp${E}\\`
const PS_REPORT = `${E}]9;9;C:\\Users\\me${E}\\`

/** A terminal whose whole output is `out` (offsets are indices into it), whose last write is `w`. */
function io(out: string, w: { at: number; enter: boolean } | null | 'absent'): SwitchIO {
  return {
    output: () => (out ? { raw: out, end: out.length } : null),
    outputFrom: (_id, from) => out.slice(from),
    end: () => out.length,
    size: () => ({ cols: 80, rows: 24 }),
    write: () => undefined,
    sleep: async () => undefined,
    now: () => 0,
    ...(w === 'absent' ? {} : { lastWrite: () => w }),
  }
}

describe('lineHeld: whether the shell\'s line may hold text the switch did not type', () => {
  const before = 'PS C:\\> '

  it('is held where nothing says what was written to the line', () => {
    expect(lineHeld(io(before, 'absent'), 't', true)).toBe(true)
  })

  it('is clear where nothing has written to the line since the shell started', () => {
    expect(lineHeld(io(before, null), 't', true)).toBe(false)
  })

  it('is held where the last write had no Enter after it, whatever the shell printed since', () => {
    expect(lineHeld(io(`${before}git com${PS_REPORT}PS C:\\> `, { at: before.length, enter: false }), 't', true)).toBe(true)
    expect(lineHeld(io(`$ git com`, { at: 2, enter: false }), 't', false)).toBe(true)
  })

  it('is clear where the last write went to the agent\'s box, at or before the switch typed the agent\'s exit into it', () => {
    const out = `${before}claude${'x'.repeat(40)}`
    expect(lineHeld(io(out, { at: 20, enter: false }), 't', true, 20)).toBe(false)
    expect(lineHeld(io(out, { at: 19, enter: false }), 't', true, 20)).toBe(false)
    // A write after it went to whatever read keys then: the shell, maybe.
    expect(lineHeld(io(out, { at: 21, enter: false }), 't', true, 20)).toBe(true)
  })

  it('is held after an Enter that no prompt report followed, for a shell that reports', () => {
    expect(lineHeld(io(`${before}dir\r\n`, { at: before.length, enter: true }), 't', true)).toBe(true)
  })

  it('is clear after an Enter that a prompt report and a prompt followed', () => {
    const out = `${before}dir\r\n file\r\n${PS_REPORT}PS C:\\> `
    expect(lineHeld(io(out, { at: before.length, enter: true }), 't', true)).toBe(false)
    const bash = `${REPORT}$ ls\r\nfile\r\n${REPORT}$ `
    expect(lineHeld(io(bash, { at: REPORT.length + 2, enter: true }), 't', true)).toBe(false)
  })

  it('is held after an Enter that nothing followed, for a shell that reports none, and clear once a prompt did', () => {
    expect(lineHeld(io('$ ls', { at: 4, enter: true }), 't', false)).toBe(true)
    expect(lineHeld(io('$ ls\r\nfile\r\n$ ', { at: 4, enter: true }), 't', false)).toBe(false)
  })

  it('is held where the screen has no row left to read', () => {
    expect(lineHeld(io(`${PS_REPORT}`, { at: 0, enter: true }), 't', true)).toBe(true)
  })

  // An Enter is no proof: an open quote, an open block or a trailing backslash leaves the shell reading more of the command, and
  // the next line typed would join it. A shell that reports prints no report for its continuation prompt; one typed ahead after a
  // report echoes behind it, so the last row decides.
  it.each([
    ['bash/zsh PS2', '> '],
    ['zsh dquote', 'dquote> '],
    ['zsh quote', 'quote> '],
    ['zsh cmdsubst dquote', 'cmdsubst dquote> '],
    ['PowerShell', '>> '],
    ['cmd', 'More? '],
  ])('is held at a continuation prompt (%s)', (_name, row) => {
    expect(lineHeld(io(`$ echo "a\r\n${row}`, { at: 9, enter: true }), 't', false)).toBe(true)
    expect(lineHeld(io(`${REPORT}$ echo "a\r\n${REPORT}$ \r\n${row}`, { at: REPORT.length + 9, enter: true }), 't', true)).toBe(true)
  })

  it.each([['PowerShell', 'PS C:\\> '], ['cmd', 'C:\\Users\\me>'], ['bash', 'me@host:~$ '], ['zsh', 'host% ']])(
    'is clear at an ordinary prompt (%s)', (_name, row) => {
      expect(lineHeld(io(`x\r\n${row}`, { at: 1, enter: true }), 't', false)).toBe(false)
    })

  it('says why in words the refusal card shows', () => {
    expect(LINE_HELD_WHY).toMatch(/typed nothing/)
  })
})

describe('shellLine: the last write to each terminal but a switch\'s', () => {
  let end = 0
  beforeEach(() => {
    end = 0
    setLineOutputEnd(() => end)
    forgetForeignWrites('a')
  })

  it('has no record for a terminal nothing wrote to', () => {
    expect(lastForeignWrite('a')).toBeNull()
  })

  it('stamps each write with where the output ended, and whether it ended in an Enter or a Ctrl+C', () => {
    end = 10
    noteForeignWrite('a', 'git com')
    expect(lastForeignWrite('a')).toEqual({ at: 10, enter: false })
    end = 12
    noteForeignWrite('a', 'mit\r')
    expect(lastForeignWrite('a')).toEqual({ at: 12, enter: true })
    noteForeignWrite('a', 'ls\n')
    expect(lastForeignWrite('a')).toEqual({ at: 12, enter: true })
    noteForeignWrite('a', 'half\u0003')
    expect(lastForeignWrite('a')).toEqual({ at: 12, enter: true })
    // An Enter in the middle of a paste ends nothing that follows it.
    noteForeignWrite('a', 'ls\rgit com')
    expect(lastForeignWrite('a')).toEqual({ at: 12, enter: false })
  })

  it('leaves out an empty write, a terminal\'s answer to a query and a focus report', () => {
    noteForeignWrite('a', 'x\r')
    noteForeignWrite('a', '')
    noteForeignWrite('a', `${E}[12;1R`)
    noteForeignWrite('a', 42 as unknown as string)
    // Clicking the account menu takes focus from the pane: on Windows (ConPTY asks for them) xterm writes a focus report.
    noteForeignWrite('a', `${E}[O`)
    noteForeignWrite('a', `${E}[I${E}[O`)
    expect(lastForeignWrite('a')).toEqual({ at: 0, enter: true })
    // Text with a focus report in it is the user's.
    noteForeignWrite('a', `${E}[Igit com`)
    expect(lastForeignWrite('a')).toEqual({ at: 0, enter: false })
  })

  // Focus-only means exactly that: a write made of focus reports and nothing else, in any number. Anything with them is input.
  it.each([
    ['a focus report, then a character', `${E}[Ox`, false],
    ['a character, then a focus report', `x${E}[I`, false],
    ['a focus report, then an Enter', `${E}[O\r`, true],
    ['an ESC [ with no letter (cut off by the next write)', `${E}[`, false],
    ['the letter that ended it, alone', 'O', false],
    ['a focus report with more after its ESC [', `${E}[OI`, false],
  ])('records a write with anything but focus reports in it: %s', (_name, data, enter) => {
    noteForeignWrite('a', 'x\r')
    noteForeignWrite('a', data)
    expect(lastForeignWrite('a')).toEqual({ at: 0, enter })
  })

  it('leaves the record as it was for focus reports alone, in any number', () => {
    noteForeignWrite('a', 'x\r')
    for (const data of [`${E}[O`, `${E}[I`, `${E}[O${E}[I`, `${E}[I${E}[O${E}[I${E}[O`]) noteForeignWrite('a', data)
    expect(lastForeignWrite('a')).toEqual({ at: 0, enter: true })
  })

  it('holds the line where an ESC [ cut off from its letter by the next write came last: neither part is a focus report', () => {
    end = 5
    noteForeignWrite('a', 'x\r')
    end = 9
    noteForeignWrite('a', `${E}[`)
    noteForeignWrite('a', 'O')
    expect(lastForeignWrite('a')).toEqual({ at: 9, enter: false })
  })

  it('says what a write does to the line: nothing, text left on it, or an Enter', () => {
    expect(writeEnds('')).toBeNull()
    expect(writeEnds(`${E}[O`)).toBeNull()
    expect(writeEnds(`${E}[?1;2c`)).toBeNull()
    expect(writeEnds('ls')).toBe(false)
    expect(writeEnds('ls\r')).toBe(true)
  })

  // OF-6: what a launch's wait for its prompt leaves uncounted (terminalManager.ts noteTerminalWritten). Only nothing and focus reports
  // alone: anything that can reach the shell's line needs a new prompt after it. Answer-shaped writes count: none reaches the two
  // counting places since TERMQUERY (pinned by terminalManagerAnswers, ptyHostAnswers and TerminalPane's swallow test), so there one is
  // a key or a paste.
  it('focusOnly: only nothing and focus reports alone are left uncounted; every write that can reach the line is counted', () => {
    expect(focusOnly('')).toBe(true)
    expect(focusOnly(`${E}[I`)).toBe(true)
    expect(focusOnly(`${E}[O`)).toBe(true)
    expect(focusOnly(`${E}[O${E}[I${E}[O`)).toBe(true)
    // A report with text in the same chunk, either side.
    expect(focusOnly(`${E}[Ols`)).toBe(false)
    expect(focusOnly(`x${E}[I`)).toBe(false)
    // An ESC [ cut off from its letter, or a letter alone.
    expect(focusOnly(`${E}[`)).toBe(false)
    expect(focusOnly('O')).toBe(false)
    // The launch's own Enter, and a key.
    expect(focusOnly('\r')).toBe(false)
    expect(focusOnly('\x03')).toBe(false)
    // A bracketed paste.
    expect(focusOnly(`${E}[200~echo hi${E}[201~`)).toBe(false)
    // Answer-shaped: Shift+F3 (xterm sends ESC [ 1 ; 2 R, a cursor report's shape), a device answer, an OSC colour reply; alone and
    // with text. writeEnds calls the first no input; here they count.
    expect(writeEnds(`${E}[1;2R`)).toBeNull()
    expect(focusOnly(`${E}[1;2R`)).toBe(false)
    expect(focusOnly(`${E}[?1;2c`)).toBe(false)
    expect(focusOnly(`${E}]11;rgb:0000/0000/0000${E}\\`)).toBe(false)
    expect(focusOnly(`${E}[1;12Rls`)).toBe(false)
    expect(focusOnly(`${E}[O${E}[1;2R`)).toBe(false)
    // Not a string: counted, whatever it is.
    expect(focusOnly(undefined)).toBe(false)
    expect(focusOnly(null)).toBe(false)
    expect(focusOnly(42)).toBe(false)
    expect(focusOnly([`${E}[O`])).toBe(false)
  })

  it('stamps 0 where the output\'s end can\'t be read: any output is after it', () => {
    setLineOutputEnd(() => { throw new Error('gone') })
    noteForeignWrite('a', 'x')
    expect(lastForeignWrite('a')).toEqual({ at: 0, enter: false })
  })

  it('forgets a terminal, and keeps each terminal\'s apart', () => {
    noteForeignWrite('a', 'x')
    noteForeignWrite('b', 'y\r')
    forgetForeignWrites('a')
    expect(lastForeignWrite('a')).toBeNull()
    expect(lastForeignWrite('b')).toEqual({ at: 0, enter: true })
    forgetForeignWrites('b')
  })
})
