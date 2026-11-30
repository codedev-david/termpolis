// HOLD-C R5 (Opus R5 6c), R6: a real shell's output, from its spawn, through main's mark filter. Shared by shellIntegrationSpawn.test.ts
// (bash, zsh, fish) and shellIntegrationSpawn.win.test.ts (Windows PowerShell, cmd). The shell is started as terminalManager starts it,
// with the nonce it would be given; this checks what the switch gate relies on: each prompt's mark arrives verified, the gate's prompt
// rule (switchGate.ts promptRule) holds at each settled prompt with what was typed at it and refuses while a line runs, a shell with the
// accepted-line hook prints its accepted mark as it takes a line and never a line feed is taken for one (R6: ConPTY passes marks through
// ahead of the text it paints), a mark the nonce did not make is void, and the nonce has left the environment.
// R7 (H7-7): every key goes through the switch gate itself, on the real shell, and the test asserts the gate's write log (what it let
// out, and what it refused and why), never the shell's line endings; a shell at its continuation prompt (H7-2) gets nothing; no program
// the shell starts sees the nonce (H7-4), its whole environment printed.
import { expect } from 'vitest'
import { ACCEPT_MARK_HEAD, CONT_MARK_HEAD, PROMPT_MARK_HEAD, PROMPT_NONCE_CHARS, createPromptMarkFilter } from '../../src/main/shellIntegration'
import type { PromptState } from '../../src/main/shellIntegration'
import { armSwitchIO, promptRule, lineEntered, switchGate } from '../../src/main/switchGate'
import type { Refusal, SwitchGate } from '../../src/main/switchGate'
import type { SwitchIO } from '../../src/main/accountSwitch'

export interface MarkedShell { out: () => string; write: (s: string) => void }

export interface MarkCommands {
  /** A command whose output is `said`, typed with letters that differ from it (so its echo is not taken for its output). */
  say: string
  said: string
  /** A command printing a 7378 sequence with another nonce, then a line; none where the shell can't print an ESC. */
  forge?: string
  /** A command printing the nonce's environment variable, then `envDone`; none where the nonce is in the shell's prompt (cmd). */
  envCheck?: string
  envDone?: string
  /** A command that waits for a line of input, printing `waits` first (Read-Host, `read`): typed and entered, the shell took it, so
   *  the rule refuses while it waits (H6-1's typed-ahead line); the Enter after it answers it. */
  reads?: string
  waits?: string
  /** Lines that leave the shell waiting for the rest (an open loop, quote or heredoc), each with what finishes it (H7-2). */
  continuations?: Array<{ open: string; close: string }>
}

export interface MarkOptions {
  /** The pty's size, which the screen is replayed at. */
  size: { cols: number; rows: number }
  /** Whether the shell's integration prints accepted marks (PowerShell with PSReadLine, bash 4.4+, zsh, fish); bash before 4.4 does not,
   *  and the gate refuses its every key (HOLD-C R8 HC-8). */
  hooked: boolean
  /** How long each wait may take. */
  ms?: number
}

/** A nonce as terminalManager makes one (16 bytes in hex), different for each call. */
export function promptNonce(): string {
  let s = ''
  while (s.length < PROMPT_NONCE_CHARS) s += Math.floor(Math.random() * 16).toString(16)
  return s
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The switch's view of a shell's filtered output (what the gate's rule reads), at the pty's size. */
export function viewOf(shown: () => string, size: { cols: number; rows: number }, state: () => PromptState | null): SwitchIO {
  return {
    output: () => ({ raw: shown(), end: shown().length }),
    outputFrom: (_id, from) => shown().slice(from),
    end: () => shown().length,
    size: () => size,
    sleep: pause,
    now: () => Date.now(),
    promptState: state,
    conpty: process.platform === 'win32',
  }
}

/** The switch gate on a real shell (H7-7): each key it lets out goes to the pty and into `log`. The OS's word is that the shell holds the
 *  input (a test can't ask it without listing processes), so what decides each key is the gate's own rule on the shell's real output,
 *  and the quiet spell. */
export function gateOn(sh: MarkedShell, view: SwitchIO): { gate: SwitchGate; log: string[] } {
  const log: string[] = []
  const io = armSwitchIO({
    ...view,
    inputHolder: async () => ({ shell: true as const }),
    write: (_id: string, s: string) => { log.push(s); sh.write(s) },
  }) as unknown as SwitchIO
  const gate = switchGate(io, 't', { os: { known: false }, lease: { held: () => true, deadline: Infinity, wrote: 0 }, atFoot: () => true })
  return { gate, log }
}

export async function promptMarksEndToEnd(sh: MarkedShell, nonce: string, cmd: MarkCommands, opts: MarkOptions): Promise<void> {
  const ms = opts.ms ?? 30_000
  const filter = createPromptMarkFilter(nonce)
  let fed = 0
  let shown = ''
  const state = (): PromptState => {
    const out = sh.out()
    shown += filter.push(out.slice(fed))
    fed = out.length
    return filter.state()
  }
  const view = viewOf(() => (state(), shown), opts.size, state)
  const rule = (draft: string | null): Refusal | null => promptRule(view, 't', 0, draft)
  const accepted = (): number => shown.split(ACCEPT_MARK_HEAD).length - 1
  const { gate, log } = gateOn(sh, view)
  /** What the gate is expected to have let out so far: its log must equal it after every step. */
  const sent: string[] = []
  const key = async (data: string): Promise<void> => {
    expect(await gate.write('shell', data), `the gate letting out ${JSON.stringify(data)} (refused: ${gate.lastRefusal})`).toBe(true)
    sent.push(data)
    expect(log).toEqual(sent)
  }
  const refused = async (data: string, why: Refusal): Promise<void> => {
    expect(await gate.write('shell', data), `the gate refusing ${JSON.stringify(data)}`).toBe(false)
    expect(gate.lastRefusal).toBe(why)
    expect(log).toEqual(sent)
  }
  const until = async (ok: () => boolean, what: string): Promise<void> => {
    // Each look reads what has arrived first, so `shown` is current.
    for (const t0 = Date.now(); (state(), !ok());) {
      if (Date.now() - t0 > ms) throw new Error(`no ${what} within ${ms} ms; the terminal showed:\n${JSON.stringify(sh.out().slice(-3000))}`)
      await pause(50)
    }
  }
  /** Once the prompt has settled: no line taken after the latest mark, and the gate's rule holds with `draft` typed at it. */
  const settledAtPrompt = async (what: string, draft = ''): Promise<void> => {
    await until(() => rule(draft) === null, `${what}: the gate's prompt rule (last: ${rule(draft)})`)
    await pause(400)
    const tail = JSON.stringify(shown.slice(shown.lastIndexOf(']7378;') - 300))
    expect(state(), `${what}; after the latest mark: ${tail}`).toMatchObject({ entered: false })
    expect(rule(draft), `${what}; after the latest mark: ${tail}`).toBeNull()
    expect(lineEntered(view, 't'), what).toBe(false)
  }

  await until(() => state().marks > 0, 'verified prompt mark')
  expect(state().hooked, 'the prompt mark says whether the shell prints accepted marks (;H)').toBe(opts.hooked)
  if (!opts.hooked) {
    // A shell that never says when it takes a line (bash before 4.4, HOLD-C R8 HC-8): its marks are plain, printed ahead of its prompt,
    // so the gate lets out no key, the reason said, whatever the screen shows. The test types a line itself: its output and the next
    // prompt's mark arrive, still plain, with no accepted mark, and the gate still refuses.
    await pause(400)
    expect(rule(''), 'the rule at a plain mark').toBe('no-hook')
    await refused(cmd.say, 'no-hook')
    await refused('\x05\x15', 'no-hook')
    const at = state().marks
    sh.write(`${cmd.say}\r`)
    await until(() => state().marks > at && shown.includes(cmd.said), `"${cmd.said}" and the next prompt's mark`)
    await pause(400)
    expect(state()).toMatchObject({ hooked: false, entered: false })
    expect(accepted(), 'no accepted mark from a shell without the hook').toBe(0)
    // The mark is no part of the prompt: the prompt is drawn after it.
    expect(shown.slice(shown.lastIndexOf(PROMPT_MARK_HEAD) + PROMPT_MARK_HEAD.length + 1).trim(), 'the prompt, after its mark').not.toBe('')
    expect(rule(cmd.say)).toBe('no-hook')
    await refused('\r', 'no-hook')
    expect(log).toEqual([])
    state()
    expect(shown).not.toContain(nonce)
    expect(sh.out()).toContain(nonce)
    return
  }
  await settledAtPrompt('at the first prompt')

  // Typed by the gate, not entered: the rule holds with the line as the draft. Entered by the gate: the shell takes it (an accepted mark
  // where it has the hook), and the next prompt's mark is current again.
  await key(cmd.say)
  await settledAtPrompt('with a line typed and not entered', cmd.say)
  expect(gate.typed).toBe(cmd.say)
  const typedAt = state().marks
  const acceptedAt = accepted()
  await key('\r')
  await until(() => state().marks > typedAt && shown.includes(cmd.said), `"${cmd.said}" and the next prompt's mark`)
  if (opts.hooked) expect(accepted(), 'the accepted mark for the entered line').toBe(acceptedAt + 1)
  await settledAtPrompt('at the prompt after a command')

  if (cmd.reads && cmd.waits) {
    // A line typed and entered that reads one of its own: the shell took it, so no shell key goes out while it waits (H6-1).
    const at = state().marks
    await key(cmd.reads)
    await key('\r')
    await until(() => shown.slice(shown.lastIndexOf(ACCEPT_MARK_HEAD)).includes(cmd.waits!) || state().marks > at, `"${cmd.waits}"`)
    expect(state().marks, 'no prompt while it reads').toBe(at)
    expect(state().entered).toBe(true)
    expect(rule(''), 'the rule while the line reads').toBe('accepted-after-prompt')
    expect(lineEntered(view, 't')).toBe(true)
    // The gate sends the waiting line nothing; the test answers it itself.
    await refused('\r', 'accepted-after-prompt')
    sh.write('\r')
    await until(() => state().marks > at, 'the prompt after the read')
    await settledAtPrompt('at the prompt after the read')
  }

  if (cmd.forge) {
    // A program printing a mark with another nonce: void, and not counted.
    await key(cmd.forge)
    await key('\r')
    await until(() => shown.includes('\x1b]7379;'), 'the forged mark voided')
    await settledAtPrompt('at the prompt after a forged mark')
  }

  if (cmd.envCheck && cmd.envDone) {
    // Read once and taken out: a program the shell runs can't print it (the filtered output never holds the nonce otherwise).
    await key(cmd.envCheck)
    await key('\r')
    await until(() => shown.includes(cmd.envDone!), `"${cmd.envDone}"`)
    await settledAtPrompt('at the prompt after the environment check')
  }

  for (const c of cmd.continuations ?? []) {
    // A line that is not done (H7-2): the gate types and enters it at the prompt, the shell prints its continuation prompt with the
    // continuation mark, and from then every shell key is refused, a line clear included, until the line is finished.
    const at = state().marks
    const conts = shown.split(CONT_MARK_HEAD).length
    await key(c.open)
    if (await gate.write('shell', '\r')) sent.push('\r')
    else {
      // Only where the shell broke the full row with a line feed of its own (bash 3.2's readline): rows no real wrap joined, so the gate
      // refuses rather than guess (Opus R6 L3), and the test enters the line itself.
      expect(gate.lastRefusal).toBe('screen-mismatch')
      // The shell broke the full row itself, so the rows are not joined by a real autowrap (H7-1 (d)): readline with a line feed (bash
      // 3.2), or zsh's margin redraw, a space that wraps then a carriage return and an erase from the new row's first cell, which clears
      // its wrap flag as xterm's does (terminalScreen.test.ts). Refused, the test enters the line itself.
      expect(shown.slice(shown.lastIndexOf(PROMPT_MARK_HEAD)), 'the shell\'s own row break in the line').toMatch(/\n| \r\x1b\[K/)
      sh.write('\r')
    }
    expect(log).toEqual(sent)
    await until(() => shown.split(CONT_MARK_HEAD).length > conts && state().continuation, `the continuation mark after ${JSON.stringify(c.open)}`)
    expect(state().marks, 'no prompt at the continuation').toBe(at)
    expect(rule(''), 'the rule at the continuation prompt').toBe('continuation')
    expect(lineEntered(view, 't')).toBe(false)
    await refused('\x05\x15', 'continuation')
    await refused('\r', 'continuation')
    sh.write(`${c.close}\r`)
    await until(() => state().marks > at, `the prompt after ${JSON.stringify(c.close)}`)
    await settledAtPrompt(`at the prompt after ${JSON.stringify(c.open)} ${JSON.stringify(c.close)}`)
  }
  state()
  expect(shown).not.toContain(nonce)
  expect(sh.out()).toContain(nonce) // the shell's own marks carry it: the check above is no check where it never arrived
  // Every prompt mark counted is one the shell printed with its nonce; accepted, continuation and buffer marks (zsh's, HOLD-C R8 option
  // (b)) are not prompts, a forged one is nothing.
  const printed = (suffix: string): number => sh.out().split(`\x1b]7378;${nonce}${suffix}`).length - 1
  expect(filter.state().marks).toBe(printed('') - printed(';C') - printed(';2') - printed(';B'))
}
