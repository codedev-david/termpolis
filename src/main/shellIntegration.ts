/**
 * Teaching each shell to announce where it is.
 *
 * The git mark needs the directory a terminal is CURRENTLY in, not the one it was
 * launched in. On Linux and macOS that is already answerable — terminalManager reads
 * /proc/<pid>/cwd or asks lsof. On Windows there is no supported way to read a live
 * child's working directory without cooperation from the shell itself, so before this
 * module the mark was frozen at the launch directory for the life of the terminal:
 * `cd` into a repo and nothing happened.
 *
 * The fix is the same one every serious terminal uses (VS Code, Windows Terminal,
 * iTerm2): have the shell emit an escape sequence containing its directory every time
 * it draws a prompt. Two sequences are in use in the wild and we emit whichever suits
 * the shell:
 *
 *   OSC 7   ESC ] 7 ; file://<host>/<path> BEL     the cross-platform standard
 *   OSC 9;9 ESC ] 9 ; 9 ; <path> BEL               ConEmu/Windows Terminal, raw path
 *
 * Both are invisible to the user: a terminal that understands them consumes them, and
 * this app registers handlers for both. Nothing is echoed into the visible buffer.
 *
 * Design constraints that shaped every choice below:
 *
 *  - NEVER break the user's prompt. A broken prompt is a broken terminal, which is far
 *    worse than a git mark that does not update. So we WRAP the existing prompt rather
 *    than replace it, and every wrapper swallows its own errors.
 *  - Never modify anything on disk that the user owns. No writes to .bashrc, $PROFILE
 *    or the registry. Integration lives entirely in the spawned process's argv and env
 *    and dies with it.
 *  - Be switchable off. TERMPOLIS_DISABLE_SHELL_INTEGRATION=1 restores the exact old
 *    spawn, because an escape hatch you can describe over the phone is worth more than
 *    any amount of confidence in the happy path.
 *
 * zsh and fish cannot take a prompt hook from the environment, so theirs comes from files in Termpolis's
 * own data folder (never the user's): a ZDOTDIR of four start-up files for zsh that run the user's own
 * files first, and one file fish sources with --init-command after config.fish.
 *
 * The same integration also gives every one of these shells a `lumopolis` command: it prints one
 * private OSC 7377 sequence (src/shared/world/lumopolisCommand.ts) that opens the Lumopolis pane on a
 * folder. Each version checks the folder exists with the shell's own built-ins, prints
 * `lumopolis: no such folder: <path>` when it does not, and starts no process and touches no network.
 *
 * Pure and injectable so every shell dialect is testable on any platform.
 */

import { LUMOPOLIS_NONCE_ENV } from '../shared/world/lumopolisCommand'

/**
 * The prompt mark (HOLD-C R4, H4-3): what tells the account switch that the line at the terminal's foot is this terminal's own shell at
 * its prompt, and not a program in it that prints a prompt report (a nested shell, an agent, `cat` of a captured log). Each integrated
 * shell is started with a nonce in PROMPT_NONCE_ENV, which its integration reads once and takes out of its environment, so no program it
 * starts after that inherits it, and prints back after its cwd report at every prompt as `ESC ] 7378 ; <nonce> BEL`. Main rewrites that
 * mark, as the output arrives, to PROMPT_MARK, of the same length (the renderer's offsets match main's), and every other 7378 sequence to
 * 7379, so a mark in the output buffer is one this terminal's shell printed: nothing else knows the nonce, and nothing can print
 * PROMPT_MARK itself (its letters are no nonce's).
 *
 * HOLD-C R6, R7: after the nonce a mark may carry a suffix. `;H` is a prompt mark from a shell that prints accepted marks, and `;H;<tail>`
 * the same with the last line of the prompt it ends, as drawn (PowerShell, Git Bash: under ConPTY the mark passes ahead of the text it
 * paints, so the switch reads the prompt's line off the screen against it, H7-1). `;C` is an accepted mark, printed as the shell takes a
 * line; `;2` a continuation mark, printed at the end of the shell's continuation prompt (bash's PS2, zsh's PROMPT2, fish's open line,
 * H7-2). Whether a line was entered is read from these marks or from the drawn screen, never from line feeds: readline wraps long lines.
 * bash before 4.4 (macOS's own /bin/bash) prints only a plain prompt mark, ahead of its prompt (R8 HC-8): the switch types nothing into it.
 *
 * HOLD-C R8 (zsh-autosuggestions, the lead's option (b)): `;B;<cursor>;<length>` is a buffer mark, which zsh's line-pre-redraw hook
 * prints before each redraw of the line being edited: ZLE's own CURSOR and ${#BUFFER}, in characters. It is what tells the switch that
 * text drawn after the cursor (a suggestion's POSTDISPLAY, a right prompt) is none of the line. Its nonce is exposed exactly as the
 * accepted mark's is: printed to the terminal by a builtin printf from the unexported shell variable, read by main's filter alone, which
 * rewrites it before any of it is kept or drawn (BUF_MARK_HEAD); never on the screen, in the history or in a child's environment (the
 * hook's text names the variable, not its value). It changes no state and is heard by no onMark.
 *
 * cmd has none (H7-3): it gets no shell keys, ever, and its integration keeps the folder report and the git dot alone. Its PROMPT is in
 * the environment of every program it runs, so a nonce in it would be no secret.
 */
export const PROMPT_NONCE_ENV = 'TERMPOLIS_PROMPT_NONCE'
/** The OSC number the mark is printed under, and the one any other use of it is rewritten to. */
const MARK_OSC = '\x1b]7378;'
const VOID_OSC = '\x1b]7379;'
/** The nonce's length: 16 random bytes, in hex. */
export const PROMPT_NONCE_CHARS = 32
/** A verified prompt mark's text up to its end, which both of its endings share: what a mark is looked for by. */
export const PROMPT_MARK_HEAD = MARK_OSC + 'v'.repeat(PROMPT_NONCE_CHARS)
/** A verified prompt mark, as main's buffer holds it. */
export const PROMPT_MARK = PROMPT_MARK_HEAD + '\x07'
/** The same, ended by ST, as cmd's PROMPT prints it (a cmd prompt has no BEL), kept the length it came in (HOLD-C R5 H5-2). */
export const PROMPT_MARK_ST = PROMPT_MARK_HEAD + '\x1b\\'
/** A verified accepted mark's text up to its suffix (HOLD-C R6 H6-1, H6-3): the shell printed `<nonce>;C` as it took a line the user
 *  entered (PowerShell's PSConsoleHostReadLine returning, bash's PS0, zsh's preexec, fish's fish_preexec). Its letters are no nonce's
 *  and differ from a prompt mark's. */
export const ACCEPT_MARK_HEAD = MARK_OSC + 'c'.repeat(PROMPT_NONCE_CHARS)
/** A verified accepted mark, as main's buffer holds it. */
export const ACCEPT_MARK = ACCEPT_MARK_HEAD + ';C\x07'
/** A verified prompt mark from a shell whose integration prints an accepted mark for each line it takes (`<nonce>;H`). */
export const HOOKED_MARK = PROMPT_MARK_HEAD + ';H\x07'
/** A verified continuation mark's text up to its suffix (HOLD-C R7 H7-2): the shell printed `<nonce>;2` at the end of its continuation
 *  prompt (an open loop, quote or heredoc), so the line typed at its prompt is not done. Its letters are no nonce's. */
export const CONT_MARK_HEAD = MARK_OSC + 'q'.repeat(PROMPT_NONCE_CHARS)
/** A verified continuation mark, as main's buffer holds it. */
export const CONT_MARK = CONT_MARK_HEAD + ';2\x07'
/** A verified buffer mark's text up to its suffix (HOLD-C R8): zsh printed `<nonce>;B;<cursor>;<length>` before a redraw of its line.
 *  Its letters are no nonce's. */
export const BUF_MARK_HEAD = MARK_OSC + 'b'.repeat(PROMPT_NONCE_CHARS)
/** A buffer mark's suffix: the cursor and the line's length, each up to six digits. */
const BUF_SUFFIX = /^;B;\d{1,6};\d{1,6}$/
/** The chord the switch sends to ask PSReadLine for its line (HOLD-C R8, the key-handler slice): the integration binds it to a handler
 *  that reports the line's cursor and length as a buffer mark and changes nothing in it. No PSReadLine binds it by default and no keyboard
 *  layout types it; Termpolis binds it only where the person has bound nothing to it. */
export const BUFFER_CHORD = 'Ctrl+Alt+Shift+F12'
/** The same chord as a PTY carries it (xterm's encoding: F12, modifier 8 = 1 + Shift + Alt + Ctrl). On every OS and edit mode the
 *  real-PTY chord rows cover, bound or not, it leaves the line byte for byte as it was (tests/electron/accountsChooserE2eMock.test.ts):
 *  Windows PowerShell 5.1 with PSReadLine 2.0.0 and 2.4.5 and pwsh 7 on Windows, pwsh 7 on Linux and macOS, Emacs and Vi mode (runs
 *  46723527479 and 46725479412). */
export const BUFFER_CHORD_KEYS = '\x1b[24;8~'
/** BUFFER_CHORD's parts, lower case and sorted, as the integration compares a bound key's. */
const BUFFER_CHORD_PARTS = BUFFER_CHORD.toLowerCase().split('+').sort().join('+')
/** The start of one, cut short. */
const BUF_SUFFIX_OPEN = /^;B(;\d{0,6}(;\d{0,6})?)?$/
/** The shells whose integration prints the mark at the end of each prompt (HOLD-C R5 H5-2): an unknown shell has no integration, and cmd
 *  none that counts (R7 H7-3). */
export const nonceShell = (kind: ShellKind): boolean => kind !== 'unknown' && kind !== 'cmd'

/** A control character: none is in a mark's tail. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/

/** The longest mark held across chunks while it may still be one (a mark can carry the last line of its prompt). */
const MARK_HOLD_MAX = 4096

/** A verified prompt mark found in the output: where, its length, whether its shell prints accepted marks (`;H`), whether its line
 *  reader answers BUFFER_CHORD with a buffer mark (`;HB`, PowerShell's, HOLD-C R8 key-handler slice), and the last line of the prompt it
 *  ends, as the shell drew it (`;H;<tail>` or `;HB;<tail>`, HOLD-C R7 H7-1), null where the mark carries none. */
export interface FoundMark {
  at: number
  len: number
  hooked: boolean
  buffer: boolean
  tail: string | null
}

/** Where the latest verified prompt mark in `raw` is, its length and what it says; null for none. */
export function lastPromptMark(raw: string): FoundMark | null {
  const at = raw.lastIndexOf(PROMPT_MARK_HEAD)
  if (at < 0) return null
  let i = at + PROMPT_MARK_HEAD.length
  let hooked = false
  let buffer = false
  let tail: string | null = null
  if (raw.startsWith(';H', i)) {
    hooked = true
    i += 2
    if (raw[i] === 'B') {
      buffer = true
      i++
    }
    if (raw[i] === ';') {
      const bel = raw.indexOf('\x07', i)
      const st = raw.indexOf('\x1b\\', i)
      const end = bel < 0 ? st : st < 0 ? bel : Math.min(bel, st)
      if (end >= 0) {
        tail = raw.slice(i + 1, end)
        i = end
      }
    }
  }
  const len = i - at + (raw[i] === '\x07' ? 1 : raw.startsWith('\x1b\\', i) ? 2 : 0)
  return { at, len, hooked, buffer, tail }
}

/** The latest verified buffer mark in `raw` (HOLD-C R8): where, and the cursor and the line's length it says; null for none. */
export interface BufferMark { at: number; cursor: number; length: number }
export function lastBufferMark(raw: string): BufferMark | null {
  const at = raw.lastIndexOf(BUF_MARK_HEAD)
  if (at < 0) return null
  const from = at + BUF_MARK_HEAD.length
  const m = /^;B;(\d{1,6});(\d{1,6})(?:\x07|\x1b\\)/.exec(raw.slice(from, from + 18))
  return m ? { at, cursor: Number(m[1]), length: Number(m[2]) } : null
}

/** Whether `raw` holds a verified prompt mark. */
export const hasPromptMark = (raw: string): boolean => raw.includes(PROMPT_MARK_HEAD)

/** Whether `raw` holds a verified accepted mark at or after `from`: a line the shell took after the prompt there (H6-1, H6-3). */
export const acceptedAfter = (raw: string, from: number): boolean => raw.includes(ACCEPT_MARK_HEAD, from)

/** Whether the latest of the verified accepted and continuation marks at or after `from` is a continuation mark: the shell is at its
 *  continuation prompt, the line typed at the prompt there not done (HOLD-C R7 H7-2). */
export function continuationAfter(raw: string, from: number): boolean {
  const cont = raw.lastIndexOf(CONT_MARK_HEAD)
  return cont >= from && cont > raw.lastIndexOf(ACCEPT_MARK_HEAD)
}

export interface PromptMarkFilter {
  /** The chunk with each mark checked, all but a tail that may be the start of one, which is held for the next chunk. */
  push(chunk: string): string
  /** What is held, with a 7378 in it voided: the output's end. */
  flush(): string
  /** How many verified prompt marks the shell has printed, whether it took a line after the latest (an accepted mark after it, HOLD-C
   *  R6: never a line feed), whether that prompt's shell prints accepted marks, and whether the shell is at its continuation prompt (a
   *  continuation mark after the latest prompt mark and after any accepted mark, R7 H7-2). */
  state(): PromptState
}

export interface PromptState { marks: number; entered: boolean; hooked: boolean; continuation: boolean }

type MarkKind = { kind: 'prompt'; hooked: boolean } | { kind: 'accepted' } | { kind: 'continuation' } | { kind: 'buffer' }

/** Which verified mark the shell printed, as createPromptMarkFilter's onMark hears it (never a buffer mark). */
export type PromptMarkKind = Exclude<MarkKind['kind'], 'buffer'>

/** What a mark's body (between `ESC ] 7378 ;` and its end) is under `nonce`: a prompt mark (plain, hooked, or hooked with its prompt's
 *  last line), an accepted mark, a continuation mark, or nothing (void). */
function markKind(body: string, nonce: string | null): MarkKind | null {
  if (nonce === null || !body.startsWith(nonce)) return null
  const s = body.slice(nonce.length)
  if (s === '') return { kind: 'prompt', hooked: false }
  if (s === ';H' || s === ';HB' || (tailed(s) && !CONTROL.test(s.slice(s.indexOf(';', 1) + 1)))) return { kind: 'prompt', hooked: true }
  if (s === ';C') return { kind: 'accepted' }
  if (s === ';2') return { kind: 'continuation' }
  if (BUF_SUFFIX.test(s)) return { kind: 'buffer' }
  return null
}

/** Whether a hooked prompt mark's suffix carries its prompt's last line: `;H;<tail>`, or `;HB;<tail>`. */
const tailed = (s: string): boolean => s.startsWith(';H;') || s.startsWith(';HB;')

/** Whether an unended body may still become a mark's: a start of the nonce, or the nonce and a start of a suffix. */
function mayBeMark(body: string, nonce: string): boolean {
  if (body.length <= nonce.length) return nonce.startsWith(body)
  if (!body.startsWith(nonce)) return false
  const s = body.slice(nonce.length)
  if (s.length <= 2) return ';H'.startsWith(s) || ';C'.startsWith(s) || ';2'.startsWith(s) || ';B'.startsWith(s)
  return s === ';HB' || (tailed(s) && !CONTROL.test(s.slice(s.indexOf(';', 1) + 1))) || BUF_SUFFIX_OPEN.test(s)
}

/** Checks the prompt marks in a terminal's output against its shell's `nonce` (null: a shell given none, whose every mark is void). Each
 *  verified mark is rewritten to the same length (PROMPT_MARK_HEAD, ACCEPT_MARK_HEAD or CONT_MARK_HEAD and its suffix), every other
 *  7378 to 7379. `onMark` hears each verified prompt mark, and each accepted or continuation mark after the first prompt mark, as it
 *  is read (HOLD-C R8: the agent proof's prompts and accepted lines, agentProof.ts). */
export function createPromptMarkFilter(nonce: string | null, onMark?: (kind: PromptMarkKind) => void): PromptMarkFilter {
  let held = ''
  const state: PromptState = { marks: 0, entered: false, hooked: false, continuation: false }
  const check = (text: string, end: boolean): string => {
    let out = ''
    let from = 0
    for (;;) {
      const at = text.indexOf(MARK_OSC, from)
      if (at < 0) break
      out += text.slice(from, at)
      const bodyAt = at + MARK_OSC.length
      // The mark's end: BEL, or ST (ESC \). Any other ESC abandons it.
      let stop = bodyAt
      while (stop < text.length && text[stop] !== '\x07' && text[stop] !== '\x1b') stop++
      const body = text.slice(bodyAt, stop)
      const open = stop >= text.length - (text[stop] === '\x1b' ? 1 : 0)
      // A mark cut at the chunk's end: held whole, to be read with what follows.
      if (open && !end && nonce !== null && text.length - at <= MARK_HOLD_MAX && mayBeMark(body, nonce)) {
        held = text.slice(at)
        return out
      }
      const term = open ? null : text[stop] === '\x07' ? '\x07' : text[stop + 1] === '\\' ? '\x1b\\' : null
      const mark = term === null ? null : markKind(body, nonce)
      if (term === null || mark === null) {
        out += VOID_OSC
        from = bodyAt
        continue
      }
      if (mark.kind === 'accepted') {
        out += ACCEPT_MARK_HEAD + ';C' + term
        if (state.marks > 0) {
          state.entered = true
          state.continuation = false
          onMark?.('accepted')
        }
      } else if (mark.kind === 'buffer') {
        // The line's cursor and length (HOLD-C R8): kept for the gate to read, no state changed, heard by no onMark.
        out += BUF_MARK_HEAD + body.slice(PROMPT_NONCE_CHARS) + term
      } else if (mark.kind === 'continuation') {
        out += CONT_MARK_HEAD + ';2' + term
        if (state.marks > 0) {
          state.continuation = true
          onMark?.('continuation')
        }
      } else {
        out += PROMPT_MARK_HEAD + body.slice(PROMPT_NONCE_CHARS) + term
        state.marks++
        state.entered = false
        state.continuation = false
        state.hooked = mark.hooked
        onMark?.('prompt')
      }
      from = stop + term.length
    }
    // The start of the mark's opening itself, cut at the end ("ESC ] 73"): held as well.
    const tail = end ? 0 : openingTail(text.slice(from))
    held = text.slice(text.length - tail)
    return out + text.slice(from, text.length - tail)
  }
  return {
    push: (chunk) => check(held + chunk, false),
    flush: () => check(held, true),
    state: () => ({ ...state }),
  }
}

/** How many of `text`'s last characters are the start of MARK_OSC, cut short. */
function openingTail(text: string): number {
  for (let n = Math.min(MARK_OSC.length - 1, text.length); n > 0; n--) if (MARK_OSC.startsWith(text.slice(text.length - n))) return n
  return 0
}

export type ShellKind = 'powershell' | 'pwsh' | 'cmd' | 'bash' | 'zsh' | 'fish' | 'unknown'

/** Set inside every integrated shell: lets a nested shell skip re-wrapping. */
export const INTEGRATION_MARKER = 'TERMPOLIS_SHELL_INTEGRATION'

/** The user's escape hatch. Any truthy value restores the pre-integration spawn. */
export const DISABLE_FLAG = 'TERMPOLIS_DISABLE_SHELL_INTEGRATION'

/** What `lumopolis -h` prints, in every shell. No parentheses or apostrophes: cmd and the quoting stay simple. */
export const LUMOPOLIS_USAGE = 'usage: lumopolis [folder] - maps a folder in Lumopolis, this one by default'

/**
 * Which shell is this executable? Matched on the basename so it works for
 * `C:\Program Files\Git\bin\bash.exe`, `/usr/bin/zsh` and a bare `pwsh` alike.
 */
export function detectShellKind(executable: string): ShellKind {
  if (!executable) return 'unknown'
  const parts = executable.replace(/\\/g, '/').split('/') // never empty: split gives at least one part
  const base = parts[parts.length - 1].toLowerCase()
  const stem = base.replace(/\.exe$/, '')
  switch (stem) {
    case 'powershell': return 'powershell'
    case 'pwsh': return 'pwsh'
    case 'cmd': return 'cmd'
    case 'bash': case 'sh': return 'bash'
    case 'zsh': return 'zsh'
    case 'fish': return 'fish'
    default: return 'unknown'
  }
}

/**
 * The PowerShell prompt wrapper, dot-sourced at startup.
 *
 * PowerShell is started with -NoProfile, and this runs the user's four $PROFILE files itself once it has taken the prompt mark's
 * nonce out of the environment (HOLD-C R8 H8-5), then wraps whatever prompt they ended up with rather than fighting it. Re-entrant by
 * design: a nested PowerShell inside an integrated one must not wrap twice, or every
 * prompt would emit the sequence N times.
 *
 * `(Get-Location).ProviderPath` rather than `$PWD`: inside a PSDrive (or a UNC-mapped
 * location) $PWD is a provider path like `HKLM:\Software` that no filesystem call can
 * open, while ProviderPath is the real one. If the current location has no filesystem
 * path at all it comes back empty and we simply say nothing that prompt.
 */
export const POWERSHELL_INTEGRATION_SCRIPT = `# Termpolis shell integration — reports the working directory to the app.
# Loaded with -NoProfile -NoExit -Command, and runs the profiles itself; safe to dot-source twice.
if (-not $global:__termpolis_wrapped) {
  $global:__termpolis_wrapped = $true
  # The prompt mark's nonce in script scope (HOLD-C R7 H7-4): a variable no program PowerShell starts can read, out of the environment.
  $script:__termpolis_pn = $env:${PROMPT_NONCE_ENV}
  Remove-Item Env:${PROMPT_NONCE_ENV} -ErrorAction SilentlyContinue
  # The person's four profiles, in PowerShell's own order (HOLD-C R8 H8-5): it was started with -NoProfile, so none ran with the nonce
  # in the environment. Dot-sourced here, in the global scope, each error printed as PowerShell prints a profile's.
  foreach ($__termpolis_profile in @($PROFILE.AllUsersAllHosts, $PROFILE.AllUsersCurrentHost, $PROFILE.CurrentUserAllHosts, $PROFILE.CurrentUserCurrentHost)) {
    if ($__termpolis_profile -and (Test-Path -LiteralPath $__termpolis_profile -PathType Leaf)) {
      try { . $__termpolis_profile } catch { [Console]::Error.WriteLine("$_") }
    }
  }
  Remove-Variable __termpolis_profile -ErrorAction SilentlyContinue
  $global:__termpolis_inner_prompt = $function:prompt
  function global:prompt {
    $rendered = ''
    try {
      if ($global:__termpolis_inner_prompt) { $rendered = & $global:__termpolis_inner_prompt }
    } catch { $rendered = '' }
    if ([string]::IsNullOrEmpty($rendered)) { $rendered = "PS $($ExecutionContext.SessionState.Path.CurrentLocation)> " }
    try {
      $tp = (Get-Location).ProviderPath
      if ($tp) { [Console]::Write("$([char]27)]9;9;$tp$([char]7)") }
    } catch { }
    # The prompt mark ends the prompt (HOLD-C R5): after it only the line being typed. ";H" while the line reader below is ours, so each
    # line it takes prints an accepted mark (HOLD-C R6 H6-1), and after it the prompt's last line as it is drawn (R7 H7-1), its escape
    # sequences and control characters taken out: ConPTY passes the mark ahead of the text it paints, so the switch reads the line off
    # the screen against it. None when that is longer than 1000 characters.
    $h = ''
    if ("\${function:PSConsoleHostReadLine}".Contains('__termpolis_inner_readline')) {
      $h = ';H'
      # ";HB" while the buffer chord is still the handler below's (HOLD-C R8 key-handler slice): the switch sends it only then.
      if ($global:__termpolis_bk) {
        $en = $global:Error.Count
        try { if ((__termpolis_chord_owner) -eq 'TermpolisBuffer') { $h = ';HB' } } catch { }
        while ($global:Error.Count -gt $en) { $global:Error.RemoveAt(0) }
      }
      try {
        $t = "$rendered".Split([char]10)[-1] -replace '\\x1b\\][^\\x07\\x1b]*(\\x07|\\x1b\\\\)', '' -replace '\\x1b\\[[0-?]*[ -/]*[@-~]', '' -replace '[\\x00-\\x1f\\x7f-\\x9f]', ''
        if ($t.Length -le 1000) { $h = "$h;$t" }
      } catch { }
    }
    return "$rendered$([char]27)]7378;$script:__termpolis_pn$h$([char]7)"
  }
  # The accepted mark (HOLD-C R6 H6-1), as VS Code's integration does: PSReadLine's line reader wrapped, so a line it returns is announced
  # before PowerShell runs it. Without PSReadLine there is none, and the prompt mark carries no ";H".
  if (Test-Path Function:\\PSConsoleHostReadLine) {
    $global:__termpolis_inner_readline = \${function:PSConsoleHostReadLine}
    function global:PSConsoleHostReadLine {
      $line = & $global:__termpolis_inner_readline
      [Console]::Write("$([char]27)]7378;$script:__termpolis_pn;C$([char]7)")
      $line
    }
  }
  # The buffer report (HOLD-C R8, the key-handler slice). PSReadLine 2.2 and later draws a prediction after the cursor that nothing on
  # the screen tells from the line, so the switch asks PSReadLine itself: a handler on a chord no one presses writes the line's cursor
  # and length as a buffer mark, under the prompt's nonce, and changes nothing in the line. Bound only where PowerShell runs in full
  # language, PSReadLine is loaded and nothing is bound to the chord already (the person's binding is never replaced); the prompt mark
  # says ";HB" only while the chord is still this handler's. It adds nothing to $Error and runs no program ($LASTEXITCODE stays).
  $global:__termpolis_bk = $false
  $__termpolis_en = $global:Error.Count
  try {
    if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage' -and (Test-Path Function:\\PSConsoleHostReadLine) -and
        (Get-Command Set-PSReadLineKeyHandler -ErrorAction Ignore) -and (Get-Command Get-PSReadLineKeyHandler -ErrorAction Ignore)) {
      # Which handler the chord is bound to ($null: none), its key's parts compared in any order and any case.
      function global:__termpolis_chord_owner {
        foreach ($k in @(Get-PSReadLineKeyHandler -Bound -ErrorAction Ignore)) {
          if (((("$($k.Key)".ToLowerInvariant().Split('+')) | Sort-Object) -join '+') -eq '${BUFFER_CHORD_PARTS}') { return "$($k.Function)" }
        }
        return $null
      }
      if ($null -eq (__termpolis_chord_owner)) {
        Set-PSReadLineKeyHandler -Chord '${BUFFER_CHORD}' -BriefDescription TermpolisBuffer -Description 'Termpolis: reports the line''s cursor and length' -ScriptBlock {
          $l = $null
          $c = $null
          [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$l, [ref]$c)
          [Console]::Write("$([char]27)]7378;$script:__termpolis_pn;B;$c;$($l.Length)$([char]7)")
        }
        $global:__termpolis_bk = (__termpolis_chord_owner) -eq 'TermpolisBuffer'
      }
    }
  } catch { $global:__termpolis_bk = $false }
  while ($global:Error.Count -gt $__termpolis_en) { $global:Error.RemoveAt(0) }
  Remove-Variable __termpolis_en -ErrorAction SilentlyContinue
  # lumopolis [folder]: opens the Lumopolis pane on a folder (this one by default). A lumopolis of the
  # person's own, from their profile, is left alone.
  if (-not (Test-Path Function:\\lumopolis)) {
    function global:lumopolis {
      param([string]$Path = '.', [Alias('h')][switch]$Help)
      if ($Help -or $Path -eq '--help') { Write-Host '${LUMOPOLIS_USAGE}'; return }
      $full = $null
      try { $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path) } catch { }
      if (-not $full -or -not [System.IO.Directory]::Exists($full)) {
        Write-Host "lumopolis: no such folder: $Path"
        return
      }
      [Console]::Write("$([char]27)]7377;lumopolis;$env:${LUMOPOLIS_NONCE_ENV};$full$([char]7)")
    }
  }
}
`

/** Set by terminalManager beside bash's rcfile where bash would have been started with --login, which ignores an rcfile: the rcfile
 *  then reads the login files itself (HOLD-C R8 H8-5). */
export const BASH_LOGIN_ENV = 'TERMPOLIS_BASH_LOGIN'

// What bash's PROMPT_COMMAND runs at each prompt: the folder report, then the marks (integrationEnv says where it goes).
// `builtin printf`: an alias or function of the person's named printf (a .bashrc can have either) is never run in
// its place, which would stop the report and leave the globe, the git dot and the file tree on an old folder.
// The prompt mark's nonce (H4-3) is taken by the rcfile (BASH_RCFILE) before any startup file of the person's runs (R8 H8-5),
// never here: a bash started without the rcfile has none to print. At every prompt it is out of the environment again and its
// variable unexported (allexport would export it).
const BASH_REPORT = `builtin unset ${PROMPT_NONCE_ENV}; builtin export -n __termpolis_pn 2>/dev/null; ` +
  `builtin printf '\\033]7;file://%s%s\\007' "\${HOSTNAME:-}" "$PWD"`
// The prompt mark (HOLD-C R5) ends PS1, which names the nonce's variable and not the nonce: put back at every prompt, after the
// person's own command, which may set PS1 (a prompt theme). What follows the nonce is in __termpolis_ht, worked out at each prompt.
// bash 4.4 and later print PS0 as they take a line to run it: the accepted mark (HOLD-C R6 H6-3), put back at the end of PS0 at
// every prompt like the prompt mark, which then says ";H". PS0 is no readline prompt, so it has no \[ \]. bash before 4.4 has no
// PS0, and gets none of these marks (see the mark below).
// The continuation mark (R7 H7-2) ends PS2 the same way: bash prints PS2 for a line that is not done (an open loop, quote or
// heredoc). Under ConPTY (Git Bash, MSYS2, Cygwin) the prompt mark also carries the prompt's last line as drawn (R7 H7-1):
// ConPTY passes the mark ahead of the text it paints, so the switch reads the line off the screen against it. That is PS1's last
// line through ${..@P} with its \[ \] parts taken out (eval, so bash 3.2 never parses @P); none when a control character is left
// in it or it is longer than 1000 characters.
const BASH_MARK_TAIL = `__termpolis_t="\${PS1%"$__termpolis_ps"}"; __termpolis_t="\${__termpolis_t##*$'\\n'}"; __termpolis_t="\${__termpolis_t##*\\\\n}"; ` +
  `eval '__termpolis_t="\${__termpolis_t@P}"'; ` +
  `while [[ $__termpolis_t == *$'\\001'*$'\\002'* ]]; do __termpolis_r="\${__termpolis_t#*$'\\001'}"; ` +
  `__termpolis_t="\${__termpolis_t%%$'\\001'*}\${__termpolis_r#*$'\\002'}"; done; ` +
  `if [[ $__termpolis_t != *[[:cntrl:]]* ]] && (( \${#__termpolis_t} <= 1000 )); then __termpolis_ht=";H;$__termpolis_t"; fi`
// bash before 4.4 (macOS's own /bin/bash is 3.2) gets none of these marks in its prompts (HOLD-C R8 HC-8): its readline miscounts
// a prompt's invisible characters past the first row of a wrapped prompt and draws the cursor too far right. It prints a plain
// prompt mark from PROMPT_COMMAND instead, before the prompt is drawn, which says no ";H": the switch types nothing into it.
const BASH_MARK = `__termpolis_ht=''; if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then __termpolis_ht=';H'; ` +
  `__termpolis_ps='\\[\\e]7378;\${__termpolis_pn}\${__termpolis_ht}\\a\\]'; __termpolis_p2='\\[\\e]7378;\${__termpolis_pn};2\\a\\]'; ` +
  `__termpolis_p0='\\e]7378;\${__termpolis_pn};C\\a'; ` +
  `case "\${PS0-}" in *"$__termpolis_p0") ;; *) PS0="\${PS0-}$__termpolis_p0";; esac; ` +
  `case "$PS1" in *"$__termpolis_ps") ;; *) PS1="$PS1$__termpolis_ps";; esac; ` +
  `case "\${PS2-}" in *"$__termpolis_p2") ;; *) PS2="\${PS2-}$__termpolis_p2";; esac; ` +
  `case "\${OSTYPE-}" in msys*|cygwin*) ${BASH_MARK_TAIL};; esac; ` +
  `else builtin printf '\\033]7378;%s\\007' "\${__termpolis_pn-}"; fi`

/**
 * bash's rcfile (--rcfile), which bash reads in place of ~/.bashrc (HOLD-C R8 H8-5): it takes the prompt mark's nonce out of the
 * environment into a variable that is never exported before any file of the person's runs, so nothing their startup files start can
 * read it, then reads the files bash would have: as a login shell (BASH_LOGIN_ENV) /etc/profile and the first of ~/.bash_profile,
 * ~/.bash_login and ~/.profile, otherwise ~/.bashrc.
 *
 * The folder report and the marks are PROMPT_COMMAND's, which those files may have set outright (a prompt function, starship) or added
 * to: the shell then printed no mark and an agent launch waited minutes for one (2.0.0-rc.10). So unless it still ends in
 * what Termpolis put there, the report and the marks go on its end: last, because their command may set PS1 outright and reads the $?
 * of the line before it. Twice in one prompt changes nothing (a mark already there is left). On a line of its own, so theirs may end
 * in ; or a comment. bash 5.1 and later run every element of an array, older ones only the first. A PROMPT_COMMAND they made readonly
 * stays theirs, and a launch there types without the marks (terminalManager.ts typeAnyway).
 */
export const BASH_RCFILE = `# Termpolis shell integration for bash, written by Termpolis on each run.
__termpolis_pn="\${${PROMPT_NONCE_ENV}-}"; builtin unset ${PROMPT_NONCE_ENV}; builtin export -n __termpolis_pn 2>/dev/null
__termpolis_pc="\${PROMPT_COMMAND-}"
if [ -n "\${${BASH_LOGIN_ENV}-}" ]; then
  builtin unset ${BASH_LOGIN_ENV}
  if [ -r /etc/profile ]; then builtin source /etc/profile; fi
  if [ -r ~/.bash_profile ]; then builtin source ~/.bash_profile
  elif [ -r ~/.bash_login ]; then builtin source ~/.bash_login
  elif [ -r ~/.profile ]; then builtin source ~/.profile
  fi
elif [ -r ~/.bashrc ]; then
  builtin source ~/.bashrc
fi
__termpolis_hook='${`${BASH_REPORT}; ${BASH_MARK}`.replace(/'/g, `'\\''`)}'
if [[ "\${PROMPT_COMMAND-}" != *"$__termpolis_pc" || -n "\${PROMPT_COMMAND[1]-}" ]]; then
  if [[ -n "\${PROMPT_COMMAND[1]-}" ]] && (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
    { PROMPT_COMMAND+=("$__termpolis_hook"); } 2>/dev/null
  else
    { PROMPT_COMMAND="\${PROMPT_COMMAND-}"$'\\n'"$__termpolis_hook"; } 2>/dev/null
  fi
fi
builtin unset __termpolis_pc __termpolis_hook
builtin true
`

/**
 * The body of `lumopolis` for bash and zsh, which share it. Built-ins only: local, [, case, [[, printf, return, each
 * that can be a function or alias name called through `builtin` (zsh defines this after the person's .zshrc, so an
 * alias of theirs named printf would otherwise expand inside it; case and [[ are reserved words).
 * `-h` prints the usage. A relative folder is made absolute against $PWD; a drive with a separator after it
 * (C:\x, C:/x) counts as absolute under Git Bash, while C:foo (relative to the drive) does not. A folder whose
 * name holds a BEL would end the sequence early, so it is refused like a missing one.
 */
const POSIX_LUMOPOLIS_BODY =
  `builtin local p="\${1:-.}"; ` +
  `if builtin [ "$p" = -h ] || builtin [ "$p" = --help ]; then builtin printf '%s\\n' '${LUMOPOLIS_USAGE}'; builtin return 0; fi; ` +
  `case "$p" in /*|[A-Za-z]:[\\\\/]*) ;; *) p="$PWD/$p" ;; esac; ` +
  `if [[ "$p" == *$'\\a'* || ! -d "$p" ]]; then builtin printf 'lumopolis: no such folder: %s\\n' "\${1:-.}" >&2; builtin return 1; fi; ` +
  `builtin printf '\\033]7377;lumopolis;%s;%s\\007' "$${LUMOPOLIS_NONCE_ENV}" "$p"; `

/**
 * bash's `lumopolis`, handed over as an exported function: bash defines every `BASH_FUNC_<name>%%`
 * variable whose value starts with `() {` before it reads any startup file. Not PROMPT_COMMAND, which a
 * .bashrc commonly sets outright; a lumopolis the person defines in their own files simply replaces this one.
 */
export const BASH_FUNCTION_ENV = 'BASH_FUNC_lumopolis%%'
export const BASH_LUMOPOLIS_FUNCTION = `() { ${POSIX_LUMOPOLIS_BODY}}`

/** zsh's `lumopolis`: the same body, defined by name in Termpolis's .zshrc. */
export const ZSH_LUMOPOLIS_FUNCTION = `function lumopolis { ${POSIX_LUMOPOLIS_BODY}}`

/** Where cmd finds its doskey macro file: a quoted path, so a profile folder with spaces or & in it is safe. */
export const CMD_MACROS_ENV = 'TERMPOLIS_LUMOPOLIS_MACROS'

const CMD_PRINT = `<nul set /p "=\x1b]7377;lumopolis;%${LUMOPOLIS_NONCE_ENV}%;`
const CMD_NO_SUCH = 'echo lumopolis: no such folder: %~I'

/**
 * cmd's `lumopolis`, a doskey macro (cmd has no functions). Two commands, $T between them:
 *  1. keep the raw arguments, quotes and all, in __termpolis_lumo (the leading space keeps it set when there are none);
 *  2. clear it and, in the same line (cmd expands %...% before running any of it), read it with its quotes stripped.
 * `for /f` over a quoted string takes the whole text as one folder, with no wildcard expansion, and `tokens=*` drops
 * the leading space. Its %I expands after cmd has parsed the line, so a folder named "x (86)" or "a & b" cannot break
 * the if/else. The inner `for /f "delims=*?"` finds a wildcard: its first piece is then not the whole. No argument
 * means the current folder (%CD%). `if exist "<folder>\"` is true only for a folder, and `set /p` with no input prints
 * the sequence with no newline. All built-ins; @ keeps cmd from echoing them. cmd draws one more prompt for the
 * second command; nothing is left set afterwards.
 */
export const CMD_LUMOPOLIS_MACROS =
  `lumopolis=@set __termpolis_lumo= $*$T@set __termpolis_lumo=& ` +
  `for /f "tokens=*" %I in ("%__termpolis_lumo:"=%") do @for /f "delims=*?" %J in ("x%~I") do ` +
  `@if "%~I"=="" (${CMD_PRINT}%CD%\x07") ` +
  `else if "%~I"=="-h" (echo ${LUMOPOLIS_USAGE}) ` +
  `else if "%~I"=="--help" (echo ${LUMOPOLIS_USAGE}) ` +
  `else if not "%J"=="x%~I" (${CMD_NO_SUCH}) ` +
  `else if exist "%~fI\\" (${CMD_PRINT}%~fI\x07") ` +
  `else ${CMD_NO_SUCH}\r\n`

/** Where Termpolis passes a ZDOTDIR of the person's own to its zsh start-up files. */
export const ZSH_USER_ZDOTDIR_ENV = 'TERMPOLIS_USER_ZDOTDIR'

// The pieces of Termpolis's zsh start-up files. zsh reads $ZDOTDIR/.zshenv, then .zprofile (login shells), .zshrc
// (interactive) and .zlogin (login), and looks ZDOTDIR up again before each. Each file of ours puts the person's
// ZDOTDIR back (or none: $HOME), runs their file of the same name at the top level, as zsh would, then, when zsh will
// read another file, points ZDOTDIR at ours again. `builtin` everywhere, so a function or alias of the person's named
// source, unset or printf changes nothing.
const ZSH_RESTORE = 'if [[ -n "${__termpolis_user_zdotdir-}" ]]; then ZDOTDIR="$__termpolis_user_zdotdir"; else builtin unset ZDOTDIR; fi'
const zshSource = (file: string): string => `if [[ -r "\${ZDOTDIR:-$HOME}/${file}" ]]; then builtin source "\${ZDOTDIR:-$HOME}/${file}"; fi`
const ZSH_HANDBACK = '__termpolis_user_zdotdir="${ZDOTDIR-}"; ZDOTDIR="$__termpolis_zdotdir"'
const ZSH_DONE = 'builtin unset __termpolis_zdotdir __termpolis_user_zdotdir'
const ZSH_HEADER = '# Termpolis shell integration for zsh, written by Termpolis on each run. It runs your own file first.\n'

/**
 * .zshenv remembers Termpolis's folder as the folder of this very file (`%x`, the file zsh is running), never as
 * $ZDOTDIR: zsh 5.9 rewrites ZDOTDIR's stored value in place as it opens $ZDOTDIR/.zshenv (getsparam_u in sourcehome),
 * so a folder with a letter whose UTF-8 has a byte in zsh's meta range (ß, č, П) reads back with that byte gone, and
 * every hand-back would then point at no folder; %x keeps it whole. Under a locale that is not UTF-8 (LANG unset, C,
 * POSIX) prompt expansion prints those bytes as \M-C\M-^_ unless print_eight_bit is on, so it is on for that one line
 * and goes back as the person had it. (The folder used to travel again in TERMPOLIS_ZSH_DIR, which stayed set in the
 * terminal whenever a system zshenv pointed ZDOTDIR elsewhere and none of these files ran.)
 */
const ZSH_OWN_FOLDER = '__termpolis_zdotdir="${${(%):-%x}:h}"'
export const ZSH_ZSHENV = ZSH_HEADER +
  // The prompt mark's nonce, out of the environment before the person's files start anything (H4-3).
  `__termpolis_pn="\${${PROMPT_NONCE_ENV}-}"; builtin unset ${PROMPT_NONCE_ENV}; builtin typeset +x __termpolis_pn\n` +
  `if [[ -o printeightbit ]]; then ${ZSH_OWN_FOLDER}; else builtin setopt printeightbit; ${ZSH_OWN_FOLDER}; builtin unsetopt printeightbit; fi\n` +
  `__termpolis_user_zdotdir="\${${ZSH_USER_ZDOTDIR_ENV}-}"\n` +
  `builtin unset ${ZSH_USER_ZDOTDIR_ENV}\n` +
  `${ZSH_RESTORE}\n` +
  `${zshSource('.zshenv')}\n` +
  // A shell that reads nothing more (a script; start-up files switched off) keeps the person's ZDOTDIR.
  `if [[ -o rcs ]] && [[ -o interactive || -o login ]]; then ${ZSH_HANDBACK}; else ${ZSH_DONE}; fi\n` +
  'builtin true\n'

export const ZSH_ZPROFILE = ZSH_HEADER + `${ZSH_RESTORE}\n${zshSource('.zprofile')}\n${ZSH_HANDBACK}\nbuiltin true\n`

/**
 * After the person's .zshrc: a precmd hook that reports the folder with the same OSC 7 as bash, added with
 * add-zsh-hook (or appended to precmd_functions where that is missing) so oh-my-zsh, powerlevel10k and starship keep
 * their own; and `lumopolis`, unless the person has one.
 */
export const ZSH_ZSHRC = ZSH_HEADER +
  `${ZSH_RESTORE}\n` +
  // macOS's /etc/zshrc runs just before this file and sets HISTFILE from ZDOTDIR, which is still ours then.
  'if [[ "${HISTFILE-}" == "$__termpolis_zdotdir/.zsh_history" ]]; then HISTFILE="${ZDOTDIR:-$HOME}/.zsh_history"; fi\n' +
  `${zshSource('.zshrc')}\n` +
  `if [[ -o login ]]; then ${ZSH_HANDBACK}; else ${ZSH_DONE}; fi\n` +
  // With the report, the ready mark (LUMOPOLIS_READY_SEQUENCE): this file ran, so lumopolis is defined (#29). At every
  // prompt, so a mark cut between two chunks of output is seen at the next one.
  // The prompt mark (HOLD-C R5) ends the prompt itself: put back at the end of PS1 at every prompt, after a theme's own hook set it. The
  // continuation mark (R7 H7-2) ends PS2 (PROMPT2) the same way. Each names the nonce's variable, never its value, which prompt_subst
  // reads as the prompt is drawn (H7-4): a PS1 the person exports carries no nonce.
  `function __termpolis_report_cwd { builtin printf '\\033]7;file://%s%s\\007\\033]7377;ready\\007' "\${HOST-}" "$PWD"; builtin setopt prompt_subst; ` +
  `builtin local __termpolis_m=$'%{\\e]7378;''\${__termpolis_pn-}'$';H\\a%}'; PS1="\${PS1%"$__termpolis_m"}$__termpolis_m"; ` +
  `builtin local __termpolis_m2=$'%{\\e]7378;''\${__termpolis_pn-}'$';2\\a%}'; PS2="\${PS2%"$__termpolis_m2"}$__termpolis_m2"; }\n` +
  // The accepted mark (HOLD-C R6 H6-3): preexec runs as zsh takes a line to run it, so the prompt mark above says ";H".
  `function __termpolis_accepted { builtin printf '\\033]7378;%s;C\\007' "\${__termpolis_pn-}"; }\n` +
  'builtin autoload -Uz add-zsh-hook\n' +
  'if ! add-zsh-hook precmd __termpolis_report_cwd 2>/dev/null; then precmd_functions+=(__termpolis_report_cwd); fi\n' +
  'if ! add-zsh-hook preexec __termpolis_accepted 2>/dev/null; then preexec_functions+=(__termpolis_accepted); fi\n' +
  // The buffer mark (HOLD-C R8, option (b)): before each redraw of the line, ZLE's cursor and the line's length, so text drawn after the
  // cursor that is no part of the line (zsh-autosuggestions' POSTDISPLAY, a right prompt) is told from text that is. A builtin printf
  // only: no fork, no command substitution. Added with add-zle-hook-widget (zsh 5.3 and later), so a line-pre-redraw widget of the
  // person's or a plugin's still runs; its name starts zle- so zsh-autosuggestions wraps no widget around it. Where any of that is
  // missing there is no buffer mark, and the switch refuses text after the cursor as before.
  `function __termpolis_buffer { builtin printf '\\033]7378;%s;B;%d;%d\\007' "\${__termpolis_pn-}" "$CURSOR" "\${#BUFFER}"; }\n` +
  // HOLD-C R8 P1 (the lead's ruling): precmd prints the same mark saying the line is empty, `;B;0;0`, before each new prompt, so the
  // switch reads zsh's own word on the line even where a theme draws the prompt again after the last key (powerlevel10k's async
  // reset-prompt) and no redraw mark follows. Added only where the buffer mark's widget was, so a zsh without it prints neither.
  `function __termpolis_line_empty { builtin printf '\\033]7378;%s;B;0;0\\007' "\${__termpolis_pn-}"; }\n` +
  'if [[ -n ${__termpolis_pn-} ]] && builtin autoload -Uz add-zle-hook-widget 2>/dev/null; then ' +
  'builtin zle -N zle-termpolis-buffer __termpolis_buffer 2>/dev/null && add-zle-hook-widget line-pre-redraw zle-termpolis-buffer 2>/dev/null' +
  ' && { add-zsh-hook precmd __termpolis_line_empty 2>/dev/null || precmd_functions+=(__termpolis_line_empty); }; fi\n' +
  `if ! builtin typeset -f lumopolis >/dev/null 2>&1; then ${ZSH_LUMOPOLIS_FUNCTION}; fi\n` +
  'builtin true\n'

export const ZSH_ZLOGIN = ZSH_HEADER + `${ZSH_RESTORE}\n${zshSource('.zlogin')}\n${ZSH_DONE}\nbuiltin true\n`

/**
 * fish's integration, sourced with --init-command, which fish runs after config.fish and before the first prompt. The
 * fish_prompt event reports the folder with the same OSC 7 as bash (\e and \a are ESC and BEL to fish's printf).
 * `lumopolis` is defined unless the person has one, with the same checks as bash's. config.fish has run by then, so a
 * function of theirs named after a builtin (contains, functions, printf, source; fish 3.7 refuses set, test, string and
 * return as function names, other releases may not) would run in place of it: every builtin here goes through `builtin` (#45).
 */
export const FISH_INTEGRATION_SCRIPT = `# Termpolis shell integration for fish, written by Termpolis on each run.
if not builtin set -q __termpolis_wrapped
    builtin set -g __termpolis_wrapped 1
    # The prompt mark's nonce was taken out of the environment, into a global that is never exported, by FISH_VENDOR_SCRIPT before
    # config.fish ran (HOLD-C R8 H8-5). A fish that never ran that file has none: its marks are void, and the environment's copy goes.
    if not builtin set -q __termpolis_pn
        builtin set -gu __termpolis_pn ''
    end
    builtin set -e ${PROMPT_NONCE_ENV}
    function __termpolis_report_cwd --on-event fish_prompt
        builtin printf '\\e]7;file://%s%s\\a' "$hostname" "$PWD"
    end
    # The continuation mark (HOLD-C R7 H7-2): fish has no PS2, so Enter goes through __termpolis_execute, which prints the mark when the
    # line is not done (an open block or quote: commandline --is-valid says 2) before fish takes Enter as it would. Bound again at each
    # prompt in the default and insert modes, where Enter is still fish's own execute or not bound yet (the first prompt can come before
    # fish's own bindings), never over a binding of the person's.
    function __termpolis_execute
        builtin commandline --is-valid 2>/dev/null
        if builtin test $status -eq 2
            builtin printf '\\e]7378;%s;2\\a' "$__termpolis_pn"
        end
        builtin commandline -f execute
    end
    function __termpolis_bind_enter --on-event fish_prompt
        for m in default insert
            builtin set -l b (builtin bind -M $m \\r 2>/dev/null)
            if builtin test -z "$b"; or builtin string match -qr -- '\\sexecute$' "$b"
                builtin bind -M $m \\r __termpolis_execute
            end
        end
    end
    # The prompt mark (HOLD-C R5) ends the prompt: the person's prompt, then the mark.
    if builtin functions -q fish_prompt
        builtin functions -c fish_prompt __termpolis_user_prompt
    end
    function fish_prompt
        if builtin functions -q __termpolis_user_prompt
            __termpolis_user_prompt
        end
        builtin printf '\\e]7378;%s;H\\a' "$__termpolis_pn"
    end
    # The accepted mark (HOLD-C R6 H6-3): fish_preexec fires as fish takes a line to run it.
    function __termpolis_accepted --on-event fish_preexec
        builtin printf '\\e]7378;%s;C\\a' "$__termpolis_pn"
    end
    if not builtin functions -q lumopolis
        function lumopolis --description 'Map a folder in Lumopolis'
            builtin set -l arg .
            if builtin set -q argv[1]; and builtin test -n "$argv[1]"
                builtin set arg $argv[1]
            end
            if builtin contains -- $arg -h --help
                builtin printf '%s\\n' '${LUMOPOLIS_USAGE}'
                builtin return 0
            end
            builtin set -l p $arg
            if not builtin string match -qr -- '^(/|[A-Za-z]:[/\\x5c])' $p
                builtin set p "$PWD/$p"
            end
            if builtin string match -q -- '*'\\a'*' $p; or not builtin test -d $p
                builtin printf 'lumopolis: no such folder: %s\\n' $arg >&2
                builtin return 1
            end
            builtin printf '\\e]7377;lumopolis;%s;%s\\a' "$${LUMOPOLIS_NONCE_ENV}" $p
        end
    end
end
`

/** Where fish finds FISH_VENDOR_SCRIPT, beside its integration file: XDG_DATA_DIRS names FISH_DATA_DIR, whose fish/vendor_conf.d
 *  fish reads before config.fish. */
export const FISH_DATA_DIR = 'termpolis-fish'
export const FISH_VENDOR_FILE = `${FISH_DATA_DIR}/fish/vendor_conf.d/termpolis-prompt-nonce.fish`

/** The XDG_DATA_DIRS fish was to inherit, put back by FISH_VENDOR_SCRIPT; absent where it had none. */
export const FISH_XDG_ENV = 'TERMPOLIS_FISH_XDG_DATA_DIRS'

/** What XDG_DATA_DIRS means where it is not set (the XDG base directory spec), kept after Termpolis's folder so fish still reads the
 *  vendor_conf.d of what is installed. */
export const XDG_DATA_DIRS_DEFAULT = '/usr/local/share:/usr/share'

/**
 * fish's vendor_conf.d file (HOLD-C R8 H8-5): fish reads it before config.fish (after the conf.d snippets of the person's and the
 * system's own), so the prompt mark's nonce leaves the environment, into a global that is never exported, before config.fish starts
 * anything. It also puts back the XDG_DATA_DIRS that brought fish here, so no program the terminal runs sees Termpolis's folder in it.
 */
export const FISH_VENDOR_SCRIPT = `# Termpolis shell integration for fish, written by Termpolis on each run.
if not builtin set -q __termpolis_pn
    builtin set -gu __termpolis_pn "$${PROMPT_NONCE_ENV}"
end
builtin set -e ${PROMPT_NONCE_ENV}
if builtin set -q ${FISH_XDG_ENV}
    builtin set -gx XDG_DATA_DIRS "$${FISH_XDG_ENV}"
    builtin set -e ${FISH_XDG_ENV}
else
    builtin set -e XDG_DATA_DIRS
end
`

/** A file a shell's integration reads at start-up, kept in Termpolis's own data folder; siblings go beside it. */
export interface IntegrationFile { name: string; content: string; siblings?: IntegrationFile[] }

export const INTEGRATION_FILES = {
  powershell: { name: 'termpolis-shell-integration.ps1', content: POWERSHELL_INTEGRATION_SCRIPT },
  cmd: { name: 'termpolis-lumopolis.doskey', content: CMD_LUMOPOLIS_MACROS },
  zsh: {
    name: 'termpolis-zsh/.zshenv',
    content: ZSH_ZSHENV,
    siblings: [
      { name: '.zprofile', content: ZSH_ZPROFILE },
      { name: '.zshrc', content: ZSH_ZSHRC },
      { name: '.zlogin', content: ZSH_ZLOGIN },
    ],
  },
  fish: {
    name: 'termpolis-integration.fish',
    content: FISH_INTEGRATION_SCRIPT,
    siblings: [{ name: FISH_VENDOR_FILE, content: FISH_VENDOR_SCRIPT }],
  },
  bash: { name: 'termpolis-bash.rc', content: BASH_RCFILE },
} satisfies Record<string, IntegrationFile>

/** Every file to put on disk for `file` once its own path is known: itself, then each sibling in the same folder. */
export function integrationFileSet(file: IntegrationFile, path: string): Array<{ path: string; content: string }> {
  const dir = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  return [{ path, content: file.content }, ...(file.siblings ?? []).map((s) => ({ path: dir + s.name, content: s.content }))]
}

/** The file this shell's integration needs on disk, or null when it travels in argv and env alone. */
export function integrationFile(kind: ShellKind): IntegrationFile | null {
  if (kind === 'powershell' || kind === 'pwsh') return INTEGRATION_FILES.powershell
  if (kind === 'cmd') return INTEGRATION_FILES.cmd
  if (kind === 'zsh') return INTEGRATION_FILES.zsh
  if (kind === 'fish') return INTEGRATION_FILES.fish
  if (kind === 'bash') return INTEGRATION_FILES.bash
  return null
}

/** A Windows path (zsh or fish under MSYS2 or Cygwin) with forward slashes, which those shells read; others as given. */
const unixish = (p: string): string => (/^[A-Za-z]:\\/.test(p) ? p.replace(/\\/g, '/') : p)

/**
 * Extra argv for shells whose integration cannot be delivered through the environment.
 *
 * PowerShell has no environment hook equivalent to PROMPT_COMMAND, so the wrapper has to
 * be dot-sourced from the command line. `-NoExit` keeps the session interactive afterwards —
 * without it the shell would run the script and exit, which would close the terminal the
 * instant it opened.
 *
 * cmd loads its `lumopolis` macro with `/k doskey /macrofile=...`, then stays interactive.
 * The path travels in CMD_MACROS_ENV, which cmd expands itself: node-pty would escape the
 * quotes a path with spaces needs if they were in argv.
 *
 * fish sources its file with --init-command, which fish runs after config.fish, so the person's own setup
 * comes first. (Its nonce is taken earlier, by a vendor_conf.d file that XDG_DATA_DIRS leads it to and that puts
 * XDG_DATA_DIRS back: integrationEnv.)
 *
 * bash reads its rcfile (BASH_RCFILE) in place of ~/.bashrc, and the PowerShell family is started with -NoProfile
 * and reads the profiles from its file (HOLD-C R8 H8-5), so each takes its nonce before any startup file of the
 * person's runs.
 *
 * Returns [] for every other shell, so the caller can concatenate unconditionally.
 */
export function integrationArgs(kind: ShellKind, scriptPath: string | null): string[] {
  if (!scriptPath) return []
  if (kind === 'cmd') return ['/k', 'doskey', `/macrofile=%${CMD_MACROS_ENV}%`]
  if (kind === 'bash') return ['--rcfile', unixish(scriptPath)]
  if (kind === 'fish') {
    // A fish single-quoted string: backslash and quote are the only escapes.
    const quoted = unixish(scriptPath).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    return ['--init-command', `builtin source '${quoted}'`]
  }
  if (kind !== 'powershell' && kind !== 'pwsh') return []
  // Single quotes are PowerShell's literal string; a quote inside a path is escaped by
  // doubling it. Paths under a user profile can contain almost anything.
  const quoted = scriptPath.replace(/'/g, "''")
  return ['-NoProfile', '-NoExit', '-Command', `. '${quoted}'`]
}

/**
 * How a shell of `kind` started with its own arguments `shellArgs` is given its integration file at `scriptPath` (null: none): the
 * arguments it is spawned with, and whether bash's rcfile reads the login files itself (`login`: BASH_LOGIN_ENV goes in its
 * environment). bash reads an rcfile only when it is no login shell, so where it would have been one, --login comes out. The one
 * place a shell's start is built: Termpolis's terminals (terminalManager.ts) and the real-shell tests' harness both call it.
 */
export function integrationLaunch(kind: ShellKind, shellArgs: string[], scriptPath: string | null): { args: string[]; login: boolean } {
  const login = kind === 'bash' && scriptPath !== null && shellArgs.includes('--login')
  const own = login ? shellArgs.filter((a) => a !== '--login') : shellArgs
  const added = integrationArgs(kind, scriptPath)
  // bash reads its long options only ahead of its first short one (`--noprofile -i --rcfile f` stops at "--: invalid option"), so its
  // rcfile goes first. Every other shell's integration goes last: PowerShell's -Command and cmd's /k take the rest of the line.
  return { args: kind === 'bash' ? [...added, ...own] : [...own, ...added], login }
}

/**
 * Environment additions that make a shell report its directory.
 *
 * `existing` is the environment the child will otherwise inherit; it is read, never
 * mutated, so an existing PROMPT/PROMPT_COMMAND can be preserved and chained rather
 * than clobbered. Losing someone's customised prompt to gain a git mark is not a
 * trade this app gets to make on their behalf.
 *
 * `scriptPath` is the shell's integration file (integrationFile), where it has one. The nonce is not used here: no shell's environment
 * carries it but in PROMPT_NONCE_ENV, which terminalManager sets beside these and the shell reads once and takes out (HOLD-C R7 H7-4);
 * cmd gets none (H7-3). The parameter stays so callers keep one call shape.
 */
export function integrationEnv(
  kind: ShellKind,
  existing: Record<string, string | undefined> = {},
  scriptPath: string | null = null,
  _nonce: string | null = null,
): Record<string, string> {
  const out: Record<string, string> = {}

  switch (kind) {
    case 'bash': {
      // bash evaluates PROMPT_COMMAND before drawing each prompt, and honours one
      // inherited from the environment. $PWD is MSYS-shaped under Git Bash
      // (/c/Users/...); the renderer's path normalizer converts it.
      //
      // BEL terminates the sequence instead of ST purely to keep the escaping legible:
      // ST is ESC-backslash, which would need four levels of backslash by the time it
      // reaches printf through a JS string and an env var.
      const prior = existing.PROMPT_COMMAND
      // Ours first: if the user's own command errors or exits non-zero, the report has
      // already been written.
      out.PROMPT_COMMAND = prior ? `${BASH_REPORT}; ${prior}; ${BASH_MARK}` : `${BASH_REPORT}; ${BASH_MARK}`
      out[BASH_FUNCTION_ENV] = BASH_LUMOPOLIS_FUNCTION
      break
    }
    case 'cmd': {
      // cmd has no prompt hook, but PROMPT itself is expanded fresh each time it is
      // drawn: $e is ESC, $p the current directory, $g '>'. So the sequence can simply
      // be prefixed to whatever prompt string they already use.
      const prior = existing.PROMPT && existing.PROMPT.trim() ? existing.PROMPT : '$p$g'
      // The prompt's start and end (OSC 133 A and B) around it, ended by ST: a cmd prompt has no BEL. No prompt mark (HOLD-C R7 H7-3):
      // PROMPT is in the environment of every program cmd runs, so a nonce in it would be theirs to read, and cmd has no hook for a line
      // taken. cmd gets no shell keys; this keeps the folder report and the git dot.
      out.PROMPT = `$e]133;A$e\\$e]9;9;$p$e\\${prior}$e]133;B$e\\`
      if (scriptPath) out[CMD_MACROS_ENV] = `"${scriptPath}"`
      break
    }
    case 'zsh': {
      // zsh reads its start-up files from $ZDOTDIR: point it at Termpolis's folder of four files (INTEGRATION_FILES.zsh),
      // which run the person's own files first. A ZDOTDIR of their own travels beside it and is put back before their
      // .zshrc runs. Nothing is added when the files could not be written: zsh then starts as it always did.
      if (!scriptPath) break
      const file = unixish(scriptPath)
      const dir = file.slice(0, Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')))
      out.ZDOTDIR = dir
      const theirs = existing.ZDOTDIR
      if (theirs && theirs !== dir) out[ZSH_USER_ZDOTDIR_ENV] = theirs
      break
    }
    case 'fish': {
      // fish's own file travels in argv (integrationArgs). XDG_DATA_DIRS leads fish to its vendor_conf.d file (FISH_VENDOR_SCRIPT), which
      // takes the nonce and puts XDG_DATA_DIRS back as it was (FISH_XDG_ENV). Not for a Windows path: MSYS2's and Cygwin's fish would not
      // read it in a list, and terminalManager gives such a fish no nonce.
      if (!scriptPath || /^[A-Za-z]:[\\/]/.test(scriptPath)) break
      const dir = scriptPath.slice(0, scriptPath.lastIndexOf('/') + 1) + FISH_DATA_DIR
      const theirs = existing.XDG_DATA_DIRS
      out.XDG_DATA_DIRS = `${dir}:${theirs || XDG_DATA_DIRS_DEFAULT}`
      if (theirs !== undefined) out[FISH_XDG_ENV] = theirs
      break
    }
    default:
      break
  }

  if (Object.keys(out).length > 0) out[INTEGRATION_MARKER] = '1'
  return out
}

/** How a shell Termpolis started was given `lumopolis` (#29): 'defined' when it has it from what it was started with,
 *  'reports' when only its ready mark can say (zsh: a system zshenv that sets ZDOTDIR keeps Termpolis's .zshrc from
 *  running), 'none' when it was given nothing. */
export type LumopolisWay = 'defined' | 'reports' | 'none'

/** bash has it from its environment; the PowerShell family, cmd and fish from the file they are started with; zsh from
 *  the .zshrc in Termpolis's ZDOTDIR, if that runs. Without its file a shell has none, and any other program has none. */
export function lumopolisWay(kind: ShellKind, scriptPath: string | null): LumopolisWay {
  if (kind === 'bash') return 'defined'
  if (kind === 'unknown' || scriptPath === null) return 'none'
  return kind === 'zsh' ? 'reports' : 'defined'
}

/** Has the user switched integration off? */
export function integrationDisabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = env[DISABLE_FLAG]
  return !!v && v !== '0' && v.toLowerCase() !== 'false'
}

/**
 * Does this shell need a file on disk before it can be integrated?
 * The PowerShell family (its prompt wrapper), cmd (its doskey macro), zsh (its ZDOTDIR), fish (its sourced file) and bash
 * (its rcfile, HOLD-C R8 H8-5); unknown shells have none.
 */
export function needsScriptFile(kind: ShellKind): boolean {
  return integrationFile(kind) !== null
}
