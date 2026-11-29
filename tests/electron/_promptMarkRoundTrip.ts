// HOLD-C R5 (Opus R5 6c): a real shell's output, from its spawn, through main's mark filter. Shared by shellIntegrationSpawn.test.ts
// (bash, zsh, fish) and shellIntegrationSpawn.win.test.ts (Windows PowerShell, cmd). The shell is started as terminalManager starts it,
// with the nonce it would be given; this checks what the switch gate relies on: each prompt's mark arrives verified, nothing the shell
// prints after it enters a line until a line is entered, a mark the nonce did not make is void, and the nonce has left the environment.
import { expect } from 'vitest'
import { PROMPT_NONCE_CHARS, createPromptMarkFilter } from '../../src/main/shellIntegration'
import type { PromptState } from '../../src/main/shellIntegration'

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
}

/** A nonce as terminalManager makes one (16 bytes in hex), different for each call. */
export function promptNonce(): string {
  let s = ''
  while (s.length < PROMPT_NONCE_CHARS) s += Math.floor(Math.random() * 16).toString(16)
  return s
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export async function promptMarksEndToEnd(sh: MarkedShell, nonce: string, cmd: MarkCommands, ms = 30_000): Promise<void> {
  const filter = createPromptMarkFilter(nonce, { conpty: process.platform === 'win32' })
  let fed = 0
  let shown = ''
  const state = (): PromptState => {
    const out = sh.out()
    shown += filter.push(out.slice(fed))
    fed = out.length
    return filter.state()
  }
  const until = async (ok: () => boolean, what: string): Promise<void> => {
    // Each look reads what has arrived first, so `shown` is current.
    for (const t0 = Date.now(); (state(), !ok());) {
      if (Date.now() - t0 > ms) throw new Error(`no ${what} within ${ms} ms; the terminal showed:\n${JSON.stringify(sh.out().slice(-3000))}`)
      await pause(50)
    }
  }
  /** The mark is latest once the prompt has settled: nothing printed after it entered a line. */
  const settledAtPrompt = async (what: string): Promise<void> => {
    await pause(400)
    expect(state(), `${what}; after the latest mark: ${JSON.stringify(sh.out().slice(sh.out().lastIndexOf(']7378;') - 300))}`).toMatchObject({ entered: false })
  }

  await until(() => state().marks > 0, 'verified prompt mark')
  await settledAtPrompt('at the first prompt')

  // Typed, not entered: the mark stays latest. Entered: the line counts, and the next prompt's mark is latest again.
  sh.write(cmd.say)
  await settledAtPrompt('with a line typed and not entered')
  const typedAt = state().marks
  sh.write('\r')
  await until(() => state().entered || state().marks > typedAt, 'the entered line')
  await until(() => state().marks > typedAt && shown.includes(cmd.said), `"${cmd.said}" and the next prompt's mark`)
  await settledAtPrompt('at the prompt after a command')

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
  expect(filter.state().marks).toBe(sh.out().split(`\x1b]7378;${nonce}`).length - 1)
}
