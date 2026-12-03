// AUTORELAY (1.63.6) red first: why 0 of 9 real relays ever started a fresh session.
//
// The fake below is not a guess. It replays what the real Claude Code CLI (2.1.335, driven through a real
// ConPTY the way relay.ts drives it, 2026-12-03) did with Ctrl+C:
//   - during a turn (Stop hooks still running): 1st press interrupts the turn, 2nd prints
//     "Press Ctrl-C again to exit", 3rd exits. Also with text typed in the box or a prompt queued.
//   - at an idle prompt: 1st press prints the hint, 2nd exits.
//   - with background work running (a background shell or agent): the press that would exit opens
//     "Background work is running … 1. Exit and stop tasks 2. Stay" instead, and Claude never exits.
//     Esc on that dialog picks Stay and gives the session back unchanged.
// 8 of the 9 real relays (David's transcripts, 2026-11-17..30) asked for the handoff while background
// work was open, so the presses stopped at that dialog: no exit, no launch line, only the id left.
//
// The second mechanism is the id itself. Claude draws its reply and then, with a cursor jump and no
// space, the spinner word on another row. Read as text, the id runs into "Bloviating…", and the id
// pattern's closing \b never matches: 2 of 6 real captures. The relay then waits 2 minutes and gives
// up with the id on screen and nothing quit.
import { describe, it, expect, beforeEach } from 'vitest'
import { requestHandoff, launchFromHandoff, type RelayIO } from '../../src/renderer/src/lib/relay'
import { terminalRelaunchIo } from '../../src/renderer/src/lib/modelRelaunch'

const ID = 'mem-1790000000000-1-abcdef'
const TICKET = { nonce: 'f'.repeat(32), family: 'posix' as const }
const CTRL_C = '\x03'
const ESC = '\x1b'

/** Claude Code's Ctrl+C / Esc behaviour as observed in the real PTY captures above. */
function fakeClaude(opts: { turnRunning: boolean; backgroundWork: boolean }) {
  const s = { turnRunning: opts.turnRunning, hint: false, dialog: false, exited: false, typedIntoClaude: '', shellLines: [] as string[] }
  let t = 0
  const writes: string[] = []
  const io: RelayIO & { backgroundWork?: () => Promise<boolean | null> } = {
    write: (d) => {
      writes.push(d)
      if (s.exited) { s.shellLines.push(d); return }
      if (d === CTRL_C) {
        if (s.dialog) return
        if (s.turnRunning) { s.turnRunning = false; s.hint = false; return }
        if (!s.hint) { s.hint = true; return }
        if (opts.backgroundWork) { s.dialog = true; return }
        s.exited = true
        return
      }
      if (d === ESC) { if (s.dialog) { s.dialog = false; s.hint = false } return }
      s.typedIntoClaude += d
    },
    sleep: async (ms) => { t += ms },
    now: () => t,
    shellAlone: async () => s.exited,
    // What Termpolis can know from Claude's own transcript: background launches without a completion.
    backgroundWork: async () => opts.backgroundWork,
  }
  return { io, s, writes }
}

describe('AUTORELAY red: the quit lands on the "Background work is running" dialog', () => {
  it('reproduces the field failure on 1.63.5: no exit, no launch line, only the id left', async () => {
    const { io, s, writes } = fakeClaude({ turnRunning: true, backgroundWork: true })
    const res = await launchFromHandoff(io, ID, null, null, 'claude', TICKET)
    expect(res.started).toBe(false)
    expect(s.exited).toBe(false)
    expect(s.shellLines).toEqual([])
    expect(writes.some((w) => w.includes(TICKET.nonce) || w.includes('claude '))).toBe(false)
  })

  it('with background work open, the relay presses nothing at all (the old session is untouched)', async () => {
    const { io, writes } = fakeClaude({ turnRunning: false, backgroundWork: true })
    const res = await launchFromHandoff(io, ID, null, null, 'claude', TICKET)
    expect(res.started).toBe(false)
    expect(writes).toEqual([])
    if (!res.started) expect(res.reason).toMatch(/background work/i)
  })

  it('a quit that still meets the dialog is answered with Stay (Esc), and the session is given back', async () => {
    // Background work that Termpolis could not see coming (it started after the check).
    const { io, s } = fakeClaude({ turnRunning: false, backgroundWork: true })
    io.backgroundWork = async () => false
    const res = await launchFromHandoff(io, ID, null, null, 'claude', TICKET)
    expect(res.started).toBe(false)
    expect(s.dialog).toBe(false)
    expect(s.exited).toBe(false)
    expect(s.typedIntoClaude).toBe('')
  })

  it('keeps the quit method that works: presses during the turn tail still exit, then the line is typed', async () => {
    const { io, s } = fakeClaude({ turnRunning: true, backgroundWork: false })
    const res = await launchFromHandoff(io, ID, null, null, 'claude', TICKET)
    expect(res).toEqual({ started: true, id: ID })
    expect(s.exited).toBe(true)
    expect(s.typedIntoClaude).toBe('')
    expect(s.shellLines.some((l) => l.startsWith(`TERMPOLIS_RELAY_NONCE=${TICKET.nonce} claude "Carry on from the handoff note`))).toBe(true)
  })
})

describe('AUTORELAY red: the id runs into the spinner word', () => {
  // Bytes from a real capture (Claude Code 2.1.335): the reply row, then a cursor jump to the spinner row.
  const CAPTURE =
    '\x1b[?25l\x1b[m\x1b[38;2;255;255;255m\x1b[10;1H●\x1b[m\x1b[1C' + ID +
    '\x1b[35;3H\x1b[?25h\x1b[?25l\x1b[38;2;223;134;102m\x1b[32;3HBloviating…\x1b[38;2;153;153;153m\x1b[36C7\x1b[38;2;178;178;178m\x1b[10Cthinking'

  beforeEach(() => {
    ;(window as unknown as { termpolis: unknown }).termpolis = {
      readTerminalBuffer: async (_id: string, mark?: number) =>
        ({ success: true, data: mark === undefined ? { nextOffset: 0, output: '', missed: 0 } : { nextOffset: CAPTURE.length, output: CAPTURE, missed: 0 } }),
    }
  })

  it('finds the handoff id that Claude printed, through Termpolis own output reader', async () => {
    const base = terminalRelaunchIo('t1')
    let t = 0
    const res = await requestHandoff({ ...base, write: () => {}, sleep: async (ms) => { t += ms }, now: () => t })
    expect(res).toEqual({ started: true, id: ID })
  })
})
