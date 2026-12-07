// 1.64.2: every piece of Claude Code's screen text Termpolis's relay depends on, in one table, with the Claude Code
// version it was last proven against by the real-Claude suite (tests/manual/relay-real.test.ts, `npm run test:real-relay`).
// When a Claude Code release changes its screen, this file is the one place to update. The suite warns when the
// installed Claude Code is newer than CLAUDE_CODE_VERIFIED: run it before each Termpolis release and bump the version.
export const CLAUDE_CODE_VERIFIED = '2.1.337'

/** Claude's answer to a first Ctrl+C at its prompt: a second press within ~800 ms exits. Word gaps may be drawn as
 *  cursor moves, which leave no space once the escapes are stripped (hence \s*). */
export const QUIT_HINT = /press\s*ctrl[-+]?\s*c\s*again\s*to\s*exit/i
/** The line Claude prints as it exits: proof of the exit where the OS cannot tell. */
export const EXIT_BANNER = /resume\s*this\s*session\s*with/i
/** Claude's dialog when Ctrl+C would stop background work. */
export const BACKGROUND_DIALOG = /Background work is running/i
/** Claude's input box is up: the "? for shortcuts" hint, or (with a status line set, which replaces the hint in 2.1.337)
 *  the box's top rule straight above its ❯ prompt. The trust screen's ❯ options sit under text, not a rule. */
export const UI_READY = /for shortcuts|[─━]{20,}\s*\n\s*❯/i
/** First-run screens the real-Claude suite answers with Enter (once each). */
export const FIRST_RUN_SCREENS: ReadonlyArray<readonly [string, RegExp]> = [
  ['theme', /Choose the text style/i],
  ['trust', /Quick safety check|Is this a project you created/i],
]
/** The trust screen's highlighted option is the one that trusts the folder. 2.1.337 highlights "No, exit" first when
 *  the folder declares hooks, so a blind Enter there quits Claude: the suite moves down until this shows. */
export const TRUST_ACCEPT_SELECTED = /\u276f\s*(?:\d+\.\s*)?Yes\b/
/** Sign-in screens: never answered by anything automatic (an Enter on the login picker starts a browser sign-in). */
export const SIGN_IN_SCREEN = /Select login method|Opening browser to sign in|Logged in as|Login successful/i

/** -1, 0 or 1 as a dotted version a is older than, equal to or newer than b (non-numeric parts count as 0). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}

/** The version in `claude --version` output ("2.1.337 (Claude Code)"), or null. */
export function claudeVersionOf(out: string): string | null {
  const m = /(\d+\.\d+\.\d+)/.exec(out)
  return m ? m[1] : null
}
