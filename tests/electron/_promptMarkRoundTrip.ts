// HOLD-C R5 (Opus R5 6c), R6: a real shell's output, from its spawn, through main's mark filter. Shared by shellIntegrationSpawn.test.ts
// (bash, zsh, fish) and shellIntegrationSpawn.win.test.ts (Windows PowerShell, cmd). The shell is started as terminalManager starts it,
// with the nonce it would be given; this checks what the switch gate relies on: each prompt's mark arrives verified, the gate's prompt
// rule (switchGate.ts promptRule) holds at each settled prompt with what was typed at it and refuses while a line runs, a shell with the
// accepted-line hook prints its accepted mark as it takes a line and never a line feed is taken for one (R6: ConPTY passes marks through
// ahead of the text it paints), a mark the nonce did not make is void, and the nonce has left the environment.
import { expect } from 'vitest'
import { ACCEPT_MARK_HEAD, PROMPT_NONCE_CHARS, createPromptMarkFilter } from '../../src/main/shellIntegration'
import type { PromptState } from '../../src/main/shellIntegration'
import { promptRule, lineEntered } from '../../src/main/switchGate'
import type { Refusal } from '../../src/main/switchGate'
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
}

export interface MarkOptions {
  /** The pty's size, which the screen is replayed at. */
  size: { cols: number; rows: number }
  /** Whether the shell's integration prints accepted marks (PowerShell with PSReadLine, bash 4.4+, zsh, fish); cmd does not. */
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
  expect(state().hooked || state().path !== null, 'the prompt mark says what the shell has (;H, or cmd\'s ;P;<folder>)').toBe(opts.hooked || process.platform === 'win32')
  await settledAtPrompt('at the first prompt')

  // Typed, not entered: the rule holds with the line as the draft. Entered: the shell takes it (an accepted mark where it has the
  // hook), and the next prompt's mark is current again.
  sh.write(cmd.say)
  await settledAtPrompt('with a line typed and not entered', cmd.say)
  const typedAt = state().marks
  const acceptedAt = accepted()
  sh.write('\r')
  await until(() => state().marks > typedAt && shown.includes(cmd.said), `"${cmd.said}" and the next prompt's mark`)
  if (opts.hooked) expect(accepted(), 'the accepted mark for the entered line').toBe(acceptedAt + 1)
  await settledAtPrompt('at the prompt after a command')

  if (cmd.reads && cmd.waits) {
    // A line typed and entered that reads one of its own: the shell took it, so no shell key goes out while it waits (H6-1).
    const at = state().marks
    sh.write(`${cmd.reads}\r`)
    await until(() => shown.slice(shown.lastIndexOf(ACCEPT_MARK_HEAD)).includes(cmd.waits!) || state().marks > at, `"${cmd.waits}"`)
    expect(state().marks, 'no prompt while it reads').toBe(at)
    expect(state().entered).toBe(true)
    expect(rule(''), 'the rule while the line reads').toBe('accepted-after-prompt')
    expect(lineEntered(view, 't')).toBe(true)
    sh.write('\r')
    await until(() => state().marks > at, 'the prompt after the read')
    await settledAtPrompt('at the prompt after the read')
  }

  if (cmd.forge) {
    // A program printing a mark with another nonce: void, and not counted.
    sh.write(`${cmd.forge}\r`)
    await until(() => shown.includes('\x1b]7379;'), 'the forged mark voided')
    await settledAtPrompt('at the prompt after a forged mark')
  }

  if (cmd.envCheck && cmd.envDone) {
    // Read once and taken out: a program the shell runs can't print it (the filtered output never holds the nonce otherwise).
    sh.write(`${cmd.envCheck}\r`)
    await until(() => shown.includes(cmd.envDone!), `"${cmd.envDone}"`)
    await settledAtPrompt('at the prompt after the environment check')
  }
  state()
  expect(shown).not.toContain(nonce)
  // Every mark counted is one the shell printed with its nonce; a forged one is not.
  expect(filter.state().marks).toBe(sh.out().split(`\x1b]7378;${nonce}`).length - 1 - (sh.out().split(`\x1b]7378;${nonce};C`).length - 1))
}
