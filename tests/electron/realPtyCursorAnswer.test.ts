// The real-PTY harness answers a shell's cursor queries (DSR 6, ESC [ 6 n) as xterm.js does in Termpolis's terminals, with where the
// cursor is once the output before the query is drawn. Without the answers .NET on Linux and macOS stalled a second on each key and
// PowerShell read its own input wrongly, so every pwsh row of the switch matrix there was a fixture fault (HOLD-C R8, 1.63.4). Run on a
// fake pty: what the shell printed goes in, and what the harness wrote back is read.
import { describe, it, expect } from 'vitest'
import { RealTerminal } from './_realPty'
import type { PtyModule, ShellSpec } from './_realPty'

function fakeTerminal(cols = 10, rows = 5) {
  const writes: string[] = []
  let out: (d: string) => void = () => undefined
  let exit: (e: { exitCode: number }) => void = () => undefined
  const pty: PtyModule = {
    spawn: () => ({
      pid: 0,
      onData: (cb) => { out = cb },
      onExit: (cb) => { exit = cb },
      write: (d) => { writes.push(d) },
      kill: () => undefined,
    }),
  }
  const shell: ShellSpec = { shellType: 'powershell', family: 'powershell', file: 'pwsh', args: [] }
  const t = new RealTerminal(pty, shell, { cwd: '.', env: {}, cols, rows })
  return { t, writes, print: (d: string) => out(d), exit: (code: number) => exit({ exitCode: code }) }
}

describe('pin: the real-PTY harness answers cursor queries', () => {
  it('after plain output: the cursor one past the text, 1-based', () => {
    const { t, writes, print } = fakeTerminal()
    print('abc\x1b[6n')
    expect(writes).toEqual(['\x1b[1;4R'])
    expect([t.cursorQueries, t.cursorAnswers, t.cursorQueryFault()]).toEqual([1, 1, null])
  })

  it('a query cut across two chunks (ESC [ | 6 n) is answered once, where the cursor is when it is whole', () => {
    const { t, writes, print } = fakeTerminal()
    print('ab\x1b[')
    expect(writes).toEqual([])
    print('6nxy\x1b')
    expect(writes).toEqual(['\x1b[1;3R'])
    print('[6n')
    expect(writes).toEqual(['\x1b[1;3R', '\x1b[1;5R'])
    expect([t.cursorQueries, t.cursorAnswers, t.cursorQueryFault()]).toEqual([2, 2, null])
  })

  it('after a line that wrapped: the row below, at the column the wrapped text reached', () => {
    const { t, writes, print } = fakeTerminal(10, 5)
    print('x'.repeat(12) + '\x1b[6n')
    expect(writes).toEqual(['\x1b[2;3R'])
    expect(t.cursorQueryFault()).toBeNull()
  })

  it('after the cursor was moved: where the move put it, not where the text ended', () => {
    const { t, writes, print } = fakeTerminal(10, 5)
    print('hello\r\n\x1b[4;7H\x1b[6n')
    print('abc\x1b[2D\x1b[6n')
    expect(writes).toEqual(['\x1b[4;7R', '\x1b[4;8R'])
    expect([t.cursorQueries, t.cursorAnswers]).toEqual([2, 2])
  })

  it('a query left unanswered is a FIXTURE FAULT naming both counts, and the harness writes nothing to a shell it closed', () => {
    const { t, writes, print, exit } = fakeTerminal()
    print('\x1b[6n')
    exit(0)
    t.kill()
    print('\x1b[6n')
    expect(writes).toEqual(['\x1b[1;1R'])
    expect(t.cursorQueryFault()).toBe('FIXTURE FAULT: the shell asked for its cursor position 2 times and the harness answered 1')
  })
})
