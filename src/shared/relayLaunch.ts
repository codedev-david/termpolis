// AUTORELAY (1.63.6): how the relay hands its nonce to the new Claude process, per shell.
//
// The nonce goes in the new process's environment as TERMPOLIS_RELAY_NONCE, never on its command line or in a
// prompt. It is [A-Za-z0-9] only, so nothing on the line needs quoting beyond the fixed PowerShell literal.
// - posix (bash, zsh, Git Bash): `NAME=value claude …` sets it for that one command only.
// - PowerShell: `$env:NAME='value'; claude …; Remove-Item Env:NAME` sets it for the shell, then clears it when Claude
//   exits. Ctrl+C at that prompt can stop the line before the clear runs, so the variable can outlive the session.
// - cmd: `set NAME=value&& claude … & set NAME=` likewise, with the same caveat.
// A nonce left set in a shell is harmless: main hands a pending note out once (the claim is an atomic rename),
// drops it after PENDING_TTL_MS, and drops it when a newer relay starts, so a Claude started later by hand with the
// stale nonce gets nothing (relayHandoff.consumePending).

import type { ShellFamily } from './agentAccounts'

export const RELAY_NONCE_ENV = 'TERMPOLIS_RELAY_NONCE'
/**
 * The context at which a Claude session starts its fresh session: the last request's input + cache read + cache
 * write, read from the pane's own transcript at a clean turn end (main/relayMain.ts). A compaction is the other
 * trigger. One number, with no override.
 */
export const RELAY_CONTEXT_TOKENS = 120_000
/**
 * HOOKCAP: Claude Code 2.1.336 gives a session a hook's additionalContext whole only up to 10,000 UTF-16 code units
 * (Oke = 1e4); past that it gets a 2 KB preview and a file path. Measured from the CLI itself.
 */
export const HOOK_CONTEXT_CAP = 10_000
/**
 * What Termpolis injects at session start stays within this, counted in UTF-8 bytes (never fewer than the code units
 * the cap counts): the cap less 10%.
 */
export const HOOK_CONTEXT_BUDGET = 9_000
/**
 * The longest note the new session is given whole, counted in UTF-8 bytes (one per character of plain English text;
 * about 2k tokens). With the line before it, the end marker and the nonce it is under HOOK_CONTEXT_BUDGET on its own.
 */
export const RELAY_NOTE_MAX_CHARS = 8_000
/** The new session's first prompt: fixed, with no id and no quoting, so a turn starts on the note. */
export const RELAY_FIRST_PROMPT = 'Carry on from the handoff note Termpolis loaded at session start, beginning with its next step.'
const NONCE = /^[A-Za-z0-9]{16,64}$/
const CONTROL = /[\x00-\x1f\x7f]/

/** The line that starts `command` with the relay nonce in its environment, or null when it can't be typed safely. */
export function relayNonceLine(family: ShellFamily, nonce: string, command: string): string | null {
  if (!NONCE.test(nonce)) return null
  if (CONTROL.test(command)) return null
  const cmd = command.trim()
  if (!cmd) return null
  if (family === 'posix') return `${RELAY_NONCE_ENV}=${nonce} ${cmd}`
  if (family === 'powershell') return `$env:${RELAY_NONCE_ENV}='${nonce}'; ${cmd}; Remove-Item Env:${RELAY_NONCE_ENV} -ErrorAction SilentlyContinue`
  return `set ${RELAY_NONCE_ENV}=${nonce}&& ${cmd} & set ${RELAY_NONCE_ENV}=`
}
