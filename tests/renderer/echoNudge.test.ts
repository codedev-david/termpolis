// MACTYPE: the echo nudge (src/renderer/src/lib/echoNudge.ts), with the installed @xterm/xterm.
//
// xterm 5.5.0 parses a write synchronously only when it is the first write after user input: a one-shot flag
// (WriteBuffer._didUserInput, set by CoreService.onUserInput). Any other write waits behind setTimeout, which
// Blink holds until the next frame. When the echo of key 1 is written after key 2's keydown, that echo spends
// the flag key 2 set, and key 2's own echo waits for a timer. The nudge gives each real key back its one
// synchronous parse.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { createEchoNudge } from '../../src/renderer/src/lib/echoNudge'

const terms: Terminal[] = []

afterEach(() => {
  for (const t of terms.splice(0)) t.dispose()
  vi.useRealTimers()
})

/** A real xterm (not opened: parsing needs no DOM) and a nudge wired the way TerminalPane wires it. */
function rig() {
  vi.useFakeTimers()
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  terms.push(term)
  let t = 1_000
  const nudge = createEchoNudge(term, { now: () => t, isTrusted: () => true, enabled: () => true })
  term.onData((d) => nudge.data(d))
  /** A real key: the pane's key handler hands the keydown on, then xterm sends the key as user input. */
  const key = (ch: string): void => {
    nudge.keyDown(new KeyboardEvent('keydown', { key: ch }))
    term.input(ch, true)
  }
  /** The pane's live-output write. */
  const write = (chunk: string, nudged = true): ReturnType<typeof vi.fn> => {
    const cb = vi.fn()
    if (nudged) nudge.beforeWrite(chunk)
    term.write(chunk, cb)
    return cb
  }
  return { term, nudge, key, write, advance: (ms: number) => { t += ms } }
}

describe('echoNudge: the second key of an overlap is parsed at once (MACTYPE red test)', () => {
  it('CONTROL: without the nudge, echo 2 waits for a timer tick (the mechanism this fixes)', () => {
    const r = rig()
    r.key('1')
    r.key('2') // key 2 goes down before echo 1 is written
    const cb1 = r.write('1', false)
    expect(cb1).toHaveBeenCalledTimes(1) // the first write after user input: parsed synchronously
    const cb2 = r.write('2', false)
    expect(cb2).not.toHaveBeenCalled() // the flag went to echo 1: echo 2 is behind setTimeout
    vi.advanceTimersByTime(0)
    expect(cb2).toHaveBeenCalledTimes(1)
  })

  it('with the nudge, echo 2 is parsed synchronously, before any timer tick', () => {
    const r = rig()
    r.key('1')
    r.key('2')
    const cb1 = r.write('1')
    expect(cb1).toHaveBeenCalledTimes(1)
    const cb2 = r.write('2')
    expect(cb2).toHaveBeenCalledTimes(1)
  })
})
