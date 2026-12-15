// bash, zsh and fish with Termpolis's integration, for real: the generated files on disk, the shell started on a REAL
// node-pty exactly as terminalManager starts it (its args and env from shellIntegration.ts), a scratch HOME whose own
// start-up files record that they ran. Asserts the OSC 7 after `cd /tmp`, the lumopolis sequence, its refusals and
// its usage line, that the person's own prompt hook still runs, that zsh leaves ZDOTDIR as it found it, and (HOLD-C R5)
// that each shell's prompt marks reach main's filter verified, at the end of each prompt.
//
// Runs where the shell is on PATH. On the macOS and Linux CI runners the workflow installs zsh and fish, and a missing shell
// (or a node-pty that will not load) FAILS there rather than skipping: no silent false green. Every skip logs why.
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import {
  detectShellKind,
  integrationArgs,
  integrationEnv,
  integrationFile,
  integrationFileSet,
  LUMOPOLIS_USAGE,
  PROMPT_NONCE_CHARS,
  PROMPT_NONCE_ENV,
  PROMPT_MARK_HEAD,
  BASH_LOGIN_ENV,
  createPromptMarkFilter,
} from '../../src/main/shellIntegration'
import type { PromptState } from '../../src/main/shellIntegration'
import { lineEntered, promptRule } from '../../src/main/switchGate'
import { LUMOPOLIS_NONCE_ENV } from '../../src/shared/world/lumopolisCommand'
import { gateOn, promptMarksEndToEnd, promptNonce, viewOf } from './_promptMarkRoundTrip'
import type { MarkCommands } from './_promptMarkRoundTrip'

interface Pty { onData(cb: (d: string) => void): void; write(s: string): void; kill(): void }
const require = createRequire(import.meta.url)
let pty: { spawn: (file: string, args: string[], opts: Record<string, unknown>) => Pty } | null = null
let ptyError = ''
try {
  pty = require('node-pty')
} catch (e) {
  ptyError = `node-pty did not load: ${(e as Error).message}`
}

const NONCE = '0123456789abcdef0123456789abcdef'
const CI_POSIX = !!process.env.CI && process.platform !== 'win32'
const roots: string[] = []
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** The shell's path, found by looking in each PATH folder (no process is started to ask). */
function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir && existsSync(join(dir, name))) return join(dir, name)
  }
  return null
}

function skipReason(shell: string, path: string | null): string | null {
  if (process.platform === 'win32') return `this file runs ${shell} on macOS and Linux only`
  if (!pty) return ptyError
  if (!path) return `${shell} is not on PATH`
  return null
}

/** fish's own "man-page completions are already generated" state: its first prompt runs `fish_update_completions` unless this folder
 *  exists, which starts a detached python job over every man page that outlives the shell. These tests do not exercise it, and every
 *  one has a fresh HOME, so each spawn would leave one such job loading the runner. */
function markFishCompletionsGenerated(env: Record<string, string>): void {
  const cache = env.XDG_CACHE_HOME || (env.HOME ? join(env.HOME, '.cache') : '')
  if (cache) mkdirSync(join(cache, 'fish', 'generated_completions'), { recursive: true })
}

/** A shell on a real pty, with what it printed so far; answers each of fish's terminal queries, whole or cut across reads, once, so it never waits on one. */
function start(file: string, args: string[], env: Record<string, string>, cwd: string, size = { cols: 200, rows: 50 }): { out: () => string; write: (s: string) => void; kill: () => void } {
  if (/(^|[\\/])fish(\.exe)?$/.test(file)) markFishCompletionsGenerated(env)
  const p = pty!.spawn(file, args, { name: 'xterm-256color', ...size, cwd, env })
  let out = ''
  // fish blocks its first and every later prompt on the reply to its Primary Device Attributes query (10 s, then it gives up),
  // so a query the pty cut across two reads must still be answered, once: scan from just before the new text, past what was answered.
  let answeredTo = 0
  p.onData((d) => {
    const before = out.length
    out += d
    const re = /\x1b\[0?c/g
    re.lastIndex = Math.max(answeredTo, before - 3)
    for (let m = re.exec(out); m; m = re.exec(out)) {
      answeredTo = m.index + m[0].length
      p.write('\x1b[?62;22c')
    }
  })
  return { out: () => out, write: (s) => p.write(s), kill: () => { try { p.kill() } catch { /* already gone */ } } }
}

async function waitFor(get: () => string, re: RegExp, what: string, ms = 20_000): Promise<string> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const m = get().match(re)
    if (m) return m[0]
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`no ${what} within ${ms} ms; the terminal showed:\n${JSON.stringify(get().slice(-3000))}`)
}

/**
 * Termpolis's data folder in each run: a plain one, and one with a space and a non-ASCII letter in it, as macOS's
 * userData ("~/Library/Application Support/Termpolis") has a space and a person's own name may be in any script.
 */
const DATA_DIRS = ['data', 'Application Support/Termpolis üß']

/** Termpolis's files for this shell, written where terminalSpawnPrep writes them (here: a scratch data folder). */
function writeIntegration(root: string, shell: 'zsh' | 'fish', dataDir: string): string {
  const file = integrationFile(detectShellKind(shell))!
  const main = join(root, dataDir, file.name)
  // Each in its own folder, as terminalManager makes them: fish's vendor_conf.d file is not beside the integration file.
  for (const f of integrationFileSet(file, main)) {
    mkdirSync(join(f.path, '..'), { recursive: true })
    writeFileSync(f.path, f.content, 'utf8')
  }
  return main
}

/** A shell started as terminalManager.spawnTerminal starts it: its integration file (and the files beside it) written to a data folder,
 *  `--login` for zsh, bash's login read by its rcfile instead (BASH_LOGIN_ENV), and the prompt nonce, if any, in PROMPT_NONCE_ENV. */
function asTerminalManager(shell: 'bash' | 'zsh' | 'fish' | 'pwsh', root: string, env0: Record<string, string>, nonce: string | null): { args: string[]; env: Record<string, string> } {
  const kind = detectShellKind(shell)
  const file = integrationFile(kind)!
  const script = join(root, 'data', file.name)
  for (const f of integrationFileSet(file, script)) {
    mkdirSync(join(f.path, '..'), { recursive: true })
    writeFileSync(f.path, f.content, 'utf8')
  }
  const env = {
    ...env0,
    ...integrationEnv(kind, env0, script, nonce),
    ...(nonce !== null ? { [PROMPT_NONCE_ENV]: nonce } : {}),
    ...(kind === 'bash' ? { [BASH_LOGIN_ENV]: '1' } : {}),
  }
  return { args: [...(kind === 'zsh' ? ['--login'] : []), ...integrationArgs(kind, script)], env }
}

const OSC7_TMP = /\x1b\]7;file:\/\/[^\x07/]*\/(private\/)?tmp\x07/
const LUMO_TMP = new RegExp(`\\x1b\\]7377;lumopolis;${NONCE};/(private/)?tmp/\\.\\x07`)

/** Types each command and checks what came back after it, the same for both shells. */
async function exercise(sh: ReturnType<typeof start>, belDir: string | null, spacedDir: string): Promise<void> {
  const after = (cmd: string): (() => string) => { const at = sh.out().length; sh.write(`${cmd}\r`); return () => sh.out().slice(at) }

  const cd = after('cd /tmp')
  await waitFor(cd, OSC7_TMP, 'OSC 7 for /tmp after cd')

  const here = after('lumopolis')
  await waitFor(here, LUMO_TMP, 'the lumopolis sequence for /tmp')

  const nope = after('lumopolis no_such_folder_zz')
  await waitFor(nope, /lumopolis: no such folder: no_such_folder_zz/, 'the no-such-folder line')
  // Only the lumopolis sequence is ruled out: zsh's prompt report also prints the ready mark (\x1b]7377;ready), #29.
  expect(nope()).not.toContain('\x1b]7377;lumopolis')

  const help = after('lumopolis -h')
  await waitFor(help, new RegExp(LUMOPOLIS_USAGE.replace(/[[\]]/g, '\\$&')), 'the usage line')
  expect(help()).not.toContain('\x1b]7377;lumopolis')

  // A folder with a space and a non-ASCII letter in its name travels whole, as one argument.
  const spaced = after('lumopolis "$TP_SPACED_DIR"')
  await waitFor(spaced, new RegExp(`\\x1b\\]7377;lumopolis;${NONCE};${escapeRe(spacedDir)}\\x07`), 'the lumopolis sequence for a folder with a space')

  if (belDir) {
    // A real folder whose name holds a BEL: refused, because the BEL would end the sequence early.
    const bel = after('lumopolis "$TP_BEL_DIR"')
    await waitFor(bel, /lumopolis: no such folder: [^\r\n]*a\x07b/, 'the refusal of a folder with a BEL in its name')
    expect(bel()).not.toContain('\x1b]7377;lumopolis')
  }
}

const escapeRe = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')

/** A real folder with a space and a non-ASCII letter in its name, for `lumopolis "<folder>"`. */
function spacedFolder(root: string): string {
  const d = join(root, 'my folder é')
  mkdirSync(d)
  return d
}

function belFolder(root: string): string | null {
  const d = join(root, 'a\x07b')
  try { mkdirSync(d); return d } catch (e) {
    console.log(`[shellIntegrationSpawn] this file system refuses a BEL in a folder name (${(e as Error).message}); that one check is skipped`)
    return null
  }
}

function baseEnv(home: string, belDir: string | null, spacedDir: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    [LUMOPOLIS_NONCE_ENV]: NONCE,
    TP_SPACED_DIR: spacedDir,
    ...(belDir ? { TP_BEL_DIR: belDir } : {}),
  }
}

const zshPath = process.platform === 'win32' ? null : onPath('zsh')
const zshSkip = skipReason('zsh', zshPath)
if (zshSkip) console.log(`[shellIntegrationSpawn] zsh skipped: ${zshSkip}`)

describe('zsh, started for real with the integration', () => {
  if (CI_POSIX) {
    it('zsh and node-pty are on this CI runner (a missing one fails here, never skips)', () => {
      expect(pty, ptyError).toBeTruthy()
      expect(zshPath, 'the workflow installs zsh on the macOS and Linux runners').toBeTruthy()
      // For the log: the runner's own fpath folders that compinit calls insecure (see the person's .zshenv below).
      const audit = execFileSync(zshPath!, ['-fc', 'autoload -Uz compaudit; compaudit 2>&1; true'], { encoding: 'utf8' })
      console.log(`[shellIntegrationSpawn] compaudit on this runner: ${audit.trim() || 'nothing insecure'}`)
    })
  }

  const cases = [
    { withOwnZdotdir: false, dataDir: DATA_DIRS[0] },
    { withOwnZdotdir: true, dataDir: DATA_DIRS[0] },
    // The ß of this one is UTF-8 C3 9F, a byte zsh 5.9 drops from $ZDOTDIR as it opens .zshenv (see ZSH_ZSHENV).
    { withOwnZdotdir: false, dataDir: DATA_DIRS[1] },
    { withOwnZdotdir: true, dataDir: DATA_DIRS[1] },
    // No UTF-8 locale: .zshenv finds its own folder through prompt expansion (%x), which then prints ß as \M-C\M-^_
    // unless print_eight_bit is on (see ZSH_ZSHENV). The start-up files and what is left set are checked here; the
    // folder-name round trips of exercise() are the UTF-8 cases' job.
    { withOwnZdotdir: true, dataDir: DATA_DIRS[1], lang: 'C' },
  ]
  for (const { withOwnZdotdir, dataDir, lang } of cases) {
    it.skipIf(!!zshSkip)(`runs the person's four files in order, then OSC 7 and lumopolis (${withOwnZdotdir ? 'their own ZDOTDIR' : 'no ZDOTDIR'}; data folder "${dataDir}"${lang ? `; LANG=${lang}` : ''})`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'tp-zsh-'))
      roots.push(root)
      const home = join(root, 'home')
      const userDir = withOwnZdotdir ? join(home, 'zd') : home
      mkdirSync(userDir, { recursive: true })
      const log = join(home, 'order.log')
      for (const f of ['.zshenv', '.zprofile', '.zshrc', '.zlogin']) {
        writeFileSync(join(userDir, f), `print -r -- "${f.slice(1)}:\${ZDOTDIR-none}" >> "$HOME/order.log"\n`)
      }
      // Ubuntu's /etc/zsh/zshrc runs compinit, which stops at a y/n question when a folder in the runner's fpath is
      // group or world writable (the GitHub Ubuntu image has one). That is the machine, not Termpolis: a plain zsh with
      // no Termpolis files asks the same, and compaudit checks only fpath, never ZDOTDIR or HOME. Ubuntu's documented
      // opt-out, set in the person's own .zshenv, keeps the run unattended; it does not skip anything Termpolis does.
      writeFileSync(join(userDir, '.zshenv'), 'skip_global_compinit=1\n', { flag: 'a' })
      // The person's own precmd, which Termpolis's hook must sit beside, not replace.
      writeFileSync(join(userDir, '.zshrc'), "precmd() { builtin printf 'USERPRECMD' }\n", { flag: 'a' })
      // Aliases of the person's own, named like the built-ins lumopolis calls. zsh defines lumopolis after their .zshrc,
      // so these would expand inside it unless each call goes through `builtin`.
      writeFileSync(join(userDir, '.zshrc'), "alias printf='builtin print -rn -- ALIASED;' local='builtin print -rn -- ALIASED;' return='builtin print -rn -- ALIASED;'\n", { flag: 'a' })
      const belDir = belFolder(root)
      const spacedDir = spacedFolder(root)
      const script = writeIntegration(root, 'zsh', dataDir)
      const env0 = { ...baseEnv(home, belDir, spacedDir), ...(withOwnZdotdir ? { ZDOTDIR: userDir } : {}), ...(lang ? { LANG: lang } : {}) }
      const env = { ...env0, ...integrationEnv('zsh', env0, script) }
      // As terminalManager: --login (getShellArgs, for a path ending in zsh), then the integration's own args (none).
      const sh = start(zshPath!, ['--login', ...integrationArgs('zsh', script)], env, root)
      try {
        await waitFor(sh.out, /\x1b\]7;file:\/\//, 'the first prompt (its OSC 7)')
        // #29: Termpolis's .zshrc ran to its end, and says so with the ready mark beside the report.
        await waitFor(sh.out, /\x1b\]7377;ready\x07/, 'the ready mark (#29)')
        const seen = withOwnZdotdir ? userDir : 'none'
        expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([`zshenv:${seen}`, `zprofile:${seen}`, `zshrc:${seen}`, `zlogin:${seen}`])

        if (!lang) {
          const cd = sh.out().length
          await exercise(sh, belDir, spacedDir)
          expect(sh.out().slice(cd)).toContain('USERPRECMD')
        }
        expect(sh.out()).not.toContain('ALIASED')

        const at = sh.out().length
        sh.write('print -r -- "ZD=[${ZDOTDIR-unset}] V=[${__termpolis_zdotdir-gone}] U=[${TERMPOLIS_USER_ZDOTDIR-gone}] D=[${TERMPOLIS_ZSH_DIR-gone}]"\r')
        await waitFor(() => sh.out().slice(at), new RegExp(`ZD=\\[${withOwnZdotdir ? escapeRe(userDir) : 'unset'}\\] V=\\[gone\\] U=\\[gone\\] D=\\[gone\\]`), "ZDOTDIR as the person had it, and nothing of Termpolis's left set")

        // History stays the person's (macOS's /etc/zshrc sets HISTFILE from ZDOTDIR while it is still Termpolis's).
        const h = sh.out().length
        sh.write('print -r -- "H=[${HISTFILE-}]"\r')
        const hist = await waitFor(() => sh.out().slice(h), /H=\[[^$\]\r\n]*\]/, 'the HISTFILE line')
        expect(hist).not.toContain('termpolis-zsh')
      } finally { sh.kill() }
    }, 60_000)
  }
})

const fishPath = process.platform === 'win32' ? null : onPath('fish')
const fishSkip = skipReason('fish', fishPath)
if (fishSkip) console.log(`[shellIntegrationSpawn] fish skipped: ${fishSkip}`)

describe('fish, started for real with the integration', () => {
  if (CI_POSIX) {
    it('fish and node-pty are on this CI runner (a missing one fails here, never skips)', () => {
      expect(pty, ptyError).toBeTruthy()
      expect(fishPath, 'the workflow installs fish on the macOS and Linux runners').toBeTruthy()
    })
  }

  for (const dataDir of DATA_DIRS) it.skipIf(!!fishSkip)(`runs the person's config.fish first, then OSC 7 and lumopolis beside their own prompt handler (data folder "${dataDir}")`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-fish-'))
    roots.push(root)
    const home = join(root, 'home')
    const conf = join(home, '.config', 'fish')
    mkdirSync(conf, { recursive: true })
    writeFileSync(join(conf, 'config.fish'), [
      'set -g fish_greeting',
      'echo config >> $HOME/order.log',
      // Defined by the person: Termpolis's must not replace it, and must still define its own beside it.
      'function user_prompt_hook --on-event fish_prompt',
      "    printf 'USERPROMPT'",
      'end',
      // #45. Functions of theirs named after the builtins the integration calls (fish 3.7 lets these two be shadowed).
      // They pass through, and record only the integration's own calls: a record means a builtin was not called as one.
      'function contains',
      '    if builtin test (count $argv) -ge 4; and builtin test "$argv[3]" = -h; and builtin test "$argv[4]" = --help',
      '        echo contains >> $HOME/shadowed.log',
      '    end',
      '    builtin contains $argv',
      'end',
      'function functions',
      '    if builtin test "$argv[1]" = -q; and builtin test "$argv[2]" = lumopolis',
      '        echo functions >> $HOME/shadowed.log',
      '    end',
      '    builtin functions $argv',
      'end',
      '',
    ].join('\n'))
    const belDir = belFolder(root)
    const spacedDir = spacedFolder(root)
    const script = writeIntegration(root, 'fish', dataDir)
    const env0 = { ...baseEnv(home, belDir, spacedDir), XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share') }
    const env = { ...env0, ...integrationEnv('fish', env0, script) }
    const args = integrationArgs('fish', script)
    expect(args[0]).toBe('--init-command')
    const sh = start(fishPath!, args, env, root)
    try {
      await waitFor(sh.out, /\x1b\]7;file:\/\//, 'the first prompt (its OSC 7)')
      expect(readFileSync(join(home, 'order.log'), 'utf8').trim()).toBe('config')
      const cd = sh.out().length
      await exercise(sh, belDir, spacedDir)
      expect(sh.out().slice(cd)).toContain('USERPROMPT')
      expect(existsSync(join(home, 'shadowed.log')) ? readFileSync(join(home, 'shadowed.log'), 'utf8') : '').toBe('')
    } finally { sh.kill() }
  }, 60_000)

  // HOLD-C R8 option (b): fish prints no buffer mark, so the switch refuses its autosuggestion as 'after-cursor-fish', whose card says to
  // turn them off with `set -g fish_autosuggestion_enabled 0` (the lead's copy). That this fish has the variable, and that it does so.
  it.skipIf(!!fishSkip)('its autosuggestions go with `set -g fish_autosuggestion_enabled 0`, as the after-cursor-fish card says', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-fish-sugg-'))
    roots.push(root)
    const home = join(root, 'home')
    const conf = join(home, '.config', 'fish')
    const data = join(home, '.local', 'share', 'fish')
    mkdirSync(conf, { recursive: true })
    mkdirSync(data, { recursive: true })
    writeFileSync(join(conf, 'config.fish'), 'set -g fish_greeting\n')
    writeFileSync(join(data, 'fish_history'), '- cmd: echo seeded-fish-history-line\n  when: 1700000000\n')
    const script = writeIntegration(root, 'fish', 'data')
    const env0 = { ...baseEnv(home, belFolder(root), spacedFolder(root)), XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share') }
    const env = { ...env0, ...integrationEnv('fish', env0, script) }
    const sh = start(fishPath!, integrationArgs('fish', script), env, root)
    const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    try {
      await waitFor(sh.out, /\x1b\]7;file:\/\//, 'the first prompt (its OSC 7)')
      await pause(800)
      // On: the rest of the history's line is drawn after what was typed.
      let at = sh.out().length
      sh.write('echo seeded')
      await waitFor(() => sh.out().slice(at), /history-line/, 'the suggestion from the history (autosuggestions on)')
      sh.write('\x03')
      await pause(800)
      at = sh.out().length
      sh.write('set -g fish_autosuggestion_enabled 0\r')
      await waitFor(() => sh.out().slice(at), /\x1b\]7;file:\/\//, 'the prompt after the set')
      await pause(800)
      // Off: the same keys draw no suggestion.
      at = sh.out().length
      sh.write('echo seeded')
      await waitFor(() => sh.out().slice(at), /seeded/, 'the typed text')
      await pause(2000)
      expect(sh.out().slice(at), 'fish still drew the suggestion with fish_autosuggestion_enabled 0').not.toMatch(/history-line/)
    } finally { sh.kill() }
  }, 60_000)
})

const bashPath = process.platform === 'win32' ? null : onPath('bash')
const bashSkip = skipReason('bash', bashPath)
if (bashSkip) console.log(`[shellIntegrationSpawn] bash skipped: ${bashSkip}`)

// bash's integration travels in its environment alone (PROMPT_COMMAND and the exported lumopolis function), so it has
// no file in the data folder; the space and the non-ASCII letter go in its HOME and working folder instead.
describe('bash, started for real with the integration', () => {
  if (CI_POSIX) {
    it('bash and node-pty are on this CI runner (a missing one fails here, never skips)', () => {
      expect(pty, ptyError).toBeTruthy()
      expect(bashPath).toBeTruthy()
    })
  }

  it.skipIf(!!bashSkip)("runs the person's .bash_profile, then OSC 7 and lumopolis, with a function of theirs named local", async () => {
    const root = mkdtempSync(join(tmpdir(), `tp bash ${'ü'}-`))
    roots.push(root)
    const home = join(root, 'home dir')
    mkdirSync(home)
    writeFileSync(join(home, '.bash_profile'), 'echo profile >> "$HOME/order.log"\n')
    const belDir = belFolder(root)
    const spacedDir = spacedFolder(root)
    const env0 = baseEnv(home, belDir, spacedDir)
    // As terminalManager: bash's --login (getShellArgs) read by its rcfile instead (HOLD-C R8 H8-5).
    const { args, env } = asTerminalManager('bash', root, env0, null)
    const sh = start(bashPath!, args, env, root)
    try {
      await waitFor(sh.out, /\x1b\]7;file:\/\//, 'the first prompt (its OSC 7)')
      expect(readFileSync(join(home, 'order.log'), 'utf8').trim()).toBe('profile')
      await exercise(sh, belDir, spacedDir)
      // A function of the person's own, named like a built-in lumopolis calls: bash looks functions up before
      // built-ins when it runs one, so only `builtin local` keeps it out. It also reaches the system's own prompt
      // hooks (Ubuntu's systemd OSC 3008 script calls local), so only lumopolis's own output is checked, in a file.
      const hijacked = sh.out().length
      sh.write(`local() { builtin printf 'FNHIJACK'; }; lumopolis "$TP_SPACED_DIR" > "$HOME/lp.out" 2>&1; unset -f local; echo LP-$((40+2))\r`)
      await waitFor(() => sh.out().slice(hijacked), /LP-42/, 'lumopolis run with a function named local defined')
      expect(readFileSync(join(home, 'lp.out'), 'utf8')).toBe(`\x1b]7377;lumopolis;${NONCE};${spacedDir}\x07`)

      // An alias or a function of the person's named printf (a .bashrc can have either): the folder report before each
      // prompt still arrives, so the globe, the git dot and the file tree follow the shell. Each one is defined on the line
      // that changes folder; PROMPT_COMMAND is read after that line, with the alias or function in place.
      for (const [hijack, undo, dir] of [
        [`alias printf='builtin echo PFALIAS'`, 'unalias printf', home],
        [`printf() { builtin echo PFHIJACK; }`, 'unset -f printf', spacedDir],
      ] as const) {
        const at = sh.out().length
        sh.write(`${hijack}; cd "${dir}"\r`)
        await waitFor(() => sh.out().slice(at), new RegExp(`\\x1b\\]7;file://[^\\x07]*${escapeRe(dir)}\\x07`), `the folder report with "${hijack}" defined`)
        sh.write(`${undo}\r`)
      }
    } finally { sh.kill() }
  }, 60_000)
})

// HOLD-C R5 (Opus R5 6c), R6: from the spawn to main's mark filter, as terminalManager starts each shell, with the prompt nonce in
// PROMPT_NONCE_ENV beside the integration. The switch gate types into a shell only with its prompt current: here, a real shell's marks
// arrive verified, the gate's rule holds at each settled prompt with what was typed at it, an accepted mark arrives as each line is
// taken (bash 4.4+, zsh, fish), a forged mark is void, and the nonce has left the environment of what the shell runs.
const SIZE = { cols: 200, rows: 50 }

/** Whether this bash has PS0 (4.4 and later), where the integration prints its accepted mark: macOS's own bash is 3.2. */
function bashHooked(path: string): boolean {
  const [major, minor] = execFileSync(path, ['-c', 'echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}"'], { encoding: 'utf8' }).trim().split(' ').map(Number)
  return major > 4 || (major === 4 && minor >= 4)
}

/** Lines a shell takes as not done (H7-2), each with what finishes it: a loop, a quote and a heredoc. fish has no heredoc and no PS2: an
 *  open block stands for the heredoc, and its Enter binding prints the continuation mark. */
const CONTINUATIONS = {
  posix: [{ open: 'for x in 1; do', close: ': ; done' }, { open: "echo 'R7", close: "'" }, { open: 'cat <<R7EOF', close: 'R7EOF' }],
  fish: [{ open: 'for x in 1', close: 'end' }, { open: "echo 'R7", close: "'" }, { open: 'begin; echo R7', close: 'end' }],
}

/** `open` with spaces after its first word, `width` characters long: typed after a prompt `cols - width` wide, it fills the row exactly,
 *  so the continuation prompt comes after a full row (Codex R5 :52). */
const fill = (open: string, width: number): string => open.replace(' ', ' '.repeat(width - open.length + 1))

describe('the prompt mark, from a real shell to main\'s filter (Opus R5 6c, HOLD-C R6, R7)', () => {
  const POSIX_MARKS: MarkCommands = {
    say: 'echo R5-"ok"',
    said: 'R5-ok',
    forge: `printf '\\033]7378;%s\\007\\n' ${'e'.repeat(PROMPT_NONCE_CHARS)}`,
    // H7-4: a real child prints its whole environment, the prompts exported first (fish has none), and the nonce is in none of it.
    envCheck: `export PS1 PS2; env; printenv ${PROMPT_NONCE_ENV}; echo R5-"end"`,
    envDone: 'R5-end',
    continuations: CONTINUATIONS.posix,
  }
  const FISH_MARKS: MarkCommands = { ...POSIX_MARKS, envCheck: `env; printenv ${PROMPT_NONCE_ENV}; echo R5-"end"`, continuations: CONTINUATIONS.fish }
  /** The narrow pane for the continuations after a full row: a two-column prompt ("$ "), each line filling the rest of the row. */
  const NARROW = { cols: 40, rows: 20 }
  const narrowMarks = (cont: Array<{ open: string; close: string }>): MarkCommands =>
    ({ say: 'echo R7-"ok"', said: 'R7-ok', continuations: cont.map((c) => ({ ...c, open: fill(c.open, NARROW.cols - 2) })) })

  it.skipIf(!!bashSkip)('bash', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-mark-bash-'))
    roots.push(root)
    const home = join(root, 'home')
    mkdirSync(home)
    const env0 = baseEnv(home, null, spacedFolder(root))
    const nonce = promptNonce()
    const { args, env } = asTerminalManager('bash', root, env0, nonce)
    const sh = start(bashPath!, args, env, root)
    try { await promptMarksEndToEnd(sh, nonce, POSIX_MARKS, { size: SIZE, hooked: bashHooked(bashPath!) }) } finally { sh.kill() }
  }, 60_000)

  // HOLD-C R8 HC-8: macOS's own /bin/bash is 3.2, whatever bash is first on PATH. Its prompt and its PS2 carry no mark (bash 3.2's
  // readline miscounts a wrapped prompt's invisible bytes), the plain mark is printed ahead of the prompt, and the gate types nothing.
  const macBash = process.platform === 'darwin' && existsSync('/bin/bash') ? '/bin/bash' : null
  it.skipIf(!!bashSkip || !macBash)('macOS /bin/bash 3.2: plain marks, no mark in its prompts, and the gate refuses every key', async () => {
    expect(bashHooked(macBash!), '/bin/bash on macOS is older than 4.4').toBe(false)
    const root = mkdtempSync(join(tmpdir(), 'tp-mark-bash32-'))
    roots.push(root)
    const home = join(root, 'home')
    mkdirSync(home)
    writeFileSync(join(home, '.bash_profile'), "PS1='$ '\nPS2='> '\n")
    const env0 = baseEnv(home, null, spacedFolder(root))
    const nonce = promptNonce()
    const { args, env } = asTerminalManager('bash', root, env0, nonce)
    const sh = start(macBash!, args, env, root)
    try {
      await promptMarksEndToEnd(sh, nonce, POSIX_MARKS, { size: SIZE, hooked: false })
      // The prompts themselves, printed: no 7378 in either.
      const at = sh.out().length
      sh.write(`printf '<%s|%s>\\n' "$PS1" "$PS2"\r`)
      for (const t0 = Date.now(); !/<[^\n]*\|[^\n]*>\r?\n/.test(sh.out().slice(at));) {
        if (Date.now() - t0 > 20_000) throw new Error(`no prompts printed: ${JSON.stringify(sh.out().slice(at))}`)
        await new Promise((r) => setTimeout(r, 50))
      }
      const printed = /<([^\n]*)\|([^\n]*)>\r?\n/.exec(sh.out().slice(at))!
      expect(printed[1]).toBe('$ ')
      expect(printed[2]).toBe('> ')
    } finally { sh.kill() }
  }, 60_000)

  // The R5 regression on macOS: a prompt longer than the pane, and a line typed at it that wraps again. Where the terminal's own wrap
  // joins the rows, the screen from the mark to the cursor is one logical line and the rule holds; where readline breaks the row with a
  // line feed (bash 3.2 does), the rows are not joined by a real wrap and the rule refuses (Opus R6 L3): nothing is typed on a guess.
  // With the line entered and running the rule refuses either way. bash before 4.4 prints no accepted mark, so the gate types nothing into
  // it at all (HOLD-C R8 HC-8): its every key is refused, 'no-hook', at the first prompt.
  // The keys go through the gate and its write log is asserted (H7-7); the running line waits on `read`, which the test answers, never a
  // fixed sleep.
  it.skipIf(!!bashSkip)('bash: a long prompt and a long line, wrapped on a narrow pane (the screen rule)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-mark-wrap-'))
    roots.push(root)
    const home = join(root, 'home')
    mkdirSync(home)
    writeFileSync(join(home, '.bash_profile'), `PS1='${'p'.repeat(57)} \\$ '\n`)
    const env0 = baseEnv(home, null, spacedFolder(root))
    const nonce = promptNonce()
    const { args, env } = asTerminalManager('bash', root, env0, nonce)
    const size = { cols: 40, rows: 20 }
    const sh = start(bashPath!, args, env, root, size)
    try {
      const filter = createPromptMarkFilter(nonce)
      let fed = 0
      let shown = ''
      const state = (): PromptState => {
        shown += filter.push(sh.out().slice(fed))
        fed = sh.out().length
        return filter.state()
      }
      const full = viewOf(() => (state(), shown), size, state)
      const both = (draft: string): Array<string | null> => [promptRule(full, 't', 0, draft)]
      const until = async (ok: () => boolean, what: string): Promise<void> => {
        // Each look reads what has arrived first, so `shown` is current (as _promptMarkRoundTrip.ts's until).
        for (const t0 = Date.now(); (state(), !ok());) {
          if (Date.now() - t0 > 20_000) throw new Error(`no ${what}; the terminal showed:\n${JSON.stringify(sh.out().slice(-3000))}`)
          await new Promise((r) => setTimeout(r, 50))
        }
      }
      /** Until the output has not grown for `ms`. */
      const quiet = async (ms: number): Promise<void> => {
        for (let n = sh.out().length, t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 50))) {
          if (sh.out().length !== n) { n = sh.out().length; t = Date.now() }
        }
      }
      const { gate, log } = gateOn(sh, full)
      await until(() => state().marks > 0, 'the first prompt')
      await quiet(500)
      if (!bashHooked(bashPath!)) {
        // bash before 4.4 (HOLD-C R8 HC-8): a plain mark ahead of the long prompt, which readline draws as it will; the gate refuses.
        expect(state().hooked).toBe(false)
        expect(both('')).toEqual(['no-hook'])
        expect(await gate.write('shell', 'echo R7')).toBe(false)
        expect(gate.lastRefusal).toBe('no-hook')
        expect(log).toEqual([])
        return
      }
      await until(() => both('').every((r) => r === null), 'the first prompt, the rule holding')
      const line = `echo ${'x'.repeat(30)} R6-"wr"; read R6v; echo R6-"done" "$R6v"`
      expect(await gate.write('shell', line), `the gate typing the line (refused: ${gate.lastRefusal})`).toBe(true)
      expect(log).toEqual([line])
      await quiet(500)
      state()
      // How readline joined the rows of the typed line: by the terminal's own wrap, or by a line feed of its own.
      const lineFed = shown.slice(shown.lastIndexOf(PROMPT_MARK_HEAD)).includes('\n')
      expect(both(line), `the rule on the typed line (rows joined by ${lineFed ? 'line feeds' : 'the terminal\'s wrap'})`)
        .toEqual(lineFed ? ['screen-mismatch'] : [null])
      expect(lineEntered(full, 't')).toBe(lineFed)
      // A line that is not what was typed: refused.
      expect(both(line + 'z')).toEqual(['screen-mismatch'])
      const at = state().marks
      if (lineFed) {
        expect(await gate.write('shell', '\r')).toBe(false)
        expect(gate.lastRefusal).toBe('screen-mismatch')
        expect(log).toEqual([line])
        sh.write('\r') // entered by the test itself, to see the rule while it runs
      } else {
        expect(await gate.write('shell', '\r'), `the gate entering the line (refused: ${gate.lastRefusal})`).toBe(true)
        expect(log).toEqual([line, '\r'])
      }
      await until(() => shown.includes(`${'x'.repeat(30)} R6-wr`), 'the line running')
      await quiet(300)
      expect(state().marks).toBe(at)
      expect(promptRule(full, 't', 0, '')).toBe('accepted-after-prompt')
      expect(lineEntered(full, 't')).toBe(true)
      // `read` waits for a line: the gate sends it nothing.
      const sent = [...log]
      expect(await gate.write('shell', 'R7\r')).toBe(false)
      expect(gate.lastRefusal).toBe('accepted-after-prompt')
      expect(log).toEqual(sent)
      sh.write('R6ans\r')
      await until(() => state().marks > at && shown.includes('R6-done R6ans'), 'the next prompt')
      await until(() => both('').every((r) => r === null), 'the rule holding again')
    } finally { sh.kill() }
  }, 60_000)

  it.skipIf(!!zshSkip)('zsh', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-mark-zsh-'))
    roots.push(root)
    const home = join(root, 'home')
    mkdirSync(home)
    // As above: Ubuntu's compinit question is the runner's, not Termpolis's.
    writeFileSync(join(home, '.zshenv'), 'skip_global_compinit=1\n')
    const script = writeIntegration(root, 'zsh', DATA_DIRS[0])
    const env0 = baseEnv(home, null, spacedFolder(root))
    const nonce = promptNonce()
    const env = { ...env0, ...integrationEnv('zsh', env0, script, nonce), [PROMPT_NONCE_ENV]: nonce }
    const sh = start(zshPath!, ['--login', ...integrationArgs('zsh', script)], env, root)
    try { await promptMarksEndToEnd(sh, nonce, POSIX_MARKS, { size: SIZE, hooked: true }) } finally { sh.kill() }
  }, 60_000)

  it.skipIf(!!fishSkip)('fish', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-mark-fish-'))
    roots.push(root)
    const home = join(root, 'home')
    const conf = join(home, '.config', 'fish')
    mkdirSync(conf, { recursive: true })
    writeFileSync(join(conf, 'config.fish'), 'set -g fish_greeting\n')
    const script = writeIntegration(root, 'fish', DATA_DIRS[0])
    const env0 = { ...baseEnv(home, null, spacedFolder(root)), XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share') }
    const nonce = promptNonce()
    const env = { ...env0, ...integrationEnv('fish', env0, script, nonce), [PROMPT_NONCE_ENV]: nonce }
    const sh = start(fishPath!, integrationArgs('fish', script), env, root)
    try { await promptMarksEndToEnd(sh, nonce, FISH_MARKS, { size: SIZE, hooked: true }) } finally { sh.kill() }
  }, 60_000)

  // H7-2, after a full row: each not-done line fills the row to its last column, so the continuation prompt starts the next row, where
  // a screen alone could take it for the line wrapping. The continuation mark says it is not; every shell key is refused there.
  it.skipIf(!!bashSkip)('bash: a loop, a quote and a heredoc after a full row (continuation marks)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-cont-bash-'))
    roots.push(root)
    const home = join(root, 'home')
    mkdirSync(home)
    writeFileSync(join(home, '.bash_profile'), "PS1='$ '\n")
    const env0 = baseEnv(home, null, spacedFolder(root))
    const nonce = promptNonce()
    const { args, env } = asTerminalManager('bash', root, env0, nonce)
    const sh = start(bashPath!, args, env, root, NARROW)
    try { await promptMarksEndToEnd(sh, nonce, narrowMarks(CONTINUATIONS.posix), { size: NARROW, hooked: bashHooked(bashPath!) }) } finally { sh.kill() }
  }, 90_000)

  it.skipIf(!!zshSkip)('zsh: a loop, a quote and a heredoc after a full row (continuation marks)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-cont-zsh-'))
    roots.push(root)
    const home = join(root, 'home')
    mkdirSync(home)
    writeFileSync(join(home, '.zshenv'), 'skip_global_compinit=1\n')
    writeFileSync(join(home, '.zshrc'), "PROMPT='$ '\nRPROMPT=''\n")
    const script = writeIntegration(root, 'zsh', DATA_DIRS[0])
    const env0 = baseEnv(home, null, spacedFolder(root))
    const nonce = promptNonce()
    const env = { ...env0, ...integrationEnv('zsh', env0, script, nonce), [PROMPT_NONCE_ENV]: nonce }
    const sh = start(zshPath!, ['--login', ...integrationArgs('zsh', script)], env, root, NARROW)
    try { await promptMarksEndToEnd(sh, nonce, narrowMarks(CONTINUATIONS.posix), { size: NARROW, hooked: true }) } finally { sh.kill() }
  }, 90_000)

  it.skipIf(!!fishSkip)('fish: a loop, a quote and a block after a full row (continuation marks)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tp-cont-fish-'))
    roots.push(root)
    const home = join(root, 'home')
    const conf = join(home, '.config', 'fish')
    mkdirSync(conf, { recursive: true })
    writeFileSync(join(conf, 'config.fish'), "set -g fish_greeting\nfunction fish_prompt; printf '$ '; end\n")
    const script = writeIntegration(root, 'fish', DATA_DIRS[0])
    const env0 = { ...baseEnv(home, null, spacedFolder(root)), XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share') }
    const nonce = promptNonce()
    const env = { ...env0, ...integrationEnv('fish', env0, script, nonce), [PROMPT_NONCE_ENV]: nonce }
    const sh = start(fishPath!, integrationArgs('fish', script), env, root, NARROW)
    try { await promptMarksEndToEnd(sh, nonce, narrowMarks(CONTINUATIONS.fish), { size: NARROW, hooked: true }) } finally { sh.kill() }
  }, 90_000)
})

// HOLD-C R8 H8-5: the prompt nonce leaves the environment before any startup file of the person's runs, so no program one starts (a
// child of .bashrc, of config.fish, of a PowerShell profile) ever has it. Each shell is started as terminalManager starts it, with a
// home of startup files that each run a real child (`env`) writing the environment it was given; none of them holds the nonce.
const pwshPath = process.platform === 'win32' ? null : onPath('pwsh')
const pwshSkip = skipReason('pwsh', pwshPath)
if (pwshSkip) console.log(`[shellIntegrationSpawn] pwsh skipped: ${pwshSkip}`)

describe('startup-child leak (HOLD-C R8 H8-5): no child of a startup file has the prompt nonce', () => {
  if (CI_POSIX) {
    it('pwsh is on this CI runner (a missing one fails here, never skips)', () => {
      expect(pwshPath).toBeTruthy()
    })
  }

  async function noLeak(shell: 'bash' | 'zsh' | 'fish' | 'pwsh', path: string, files: Record<string, (out: string) => string>, xdg: boolean): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), `tp-leak-${shell}-`))
    roots.push(root)
    const home = join(root, 'home')
    const config = join(home, '.config')
    const outs: string[] = []
    for (const [rel, body] of Object.entries(files)) {
      const at = join(home, rel)
      mkdirSync(join(at, '..'), { recursive: true })
      const out = join(home, `${rel.replace(/[\\/.]/g, '_')}.env`)
      outs.push(out)
      writeFileSync(at, body(out), 'utf8')
    }
    const env0 = { ...baseEnv(home, null, spacedFolder(root)), ...(xdg ? { XDG_CONFIG_HOME: config } : {}) }
    const nonce = promptNonce()
    const { args, env } = asTerminalManager(shell, root, env0, nonce)
    const sh = start(path, args, env, root)
    try {
      // The shell's first prompt mark, under this terminal's nonce: every startup file has run by then.
      await waitFor(sh.out, new RegExp(`\\x1b\\]7378;${nonce}`), 'the first prompt mark')
      for (const out of outs) {
        const t0 = Date.now()
        while (!existsSync(out) && Date.now() - t0 < 20_000) await new Promise((r) => setTimeout(r, 50))
        const seen = readFileSync(out, 'utf8')
        // The child ran, with the environment the startup file had.
        expect(seen, out).toContain(`HOME=${home}`)
        expect(seen, out).not.toContain(nonce)
        // Not set in it: no line of `env` names it. Its name alone is in PROMPT_COMMAND's own text (`builtin unset ...`), which is no leak.
        expect(seen, out).not.toMatch(new RegExp(`^${PROMPT_NONCE_ENV}=`, 'm'))
      }
    } finally { sh.kill() }
  }

  it.skipIf(!!bashSkip)('bash: /etc/profile aside, .bash_profile and the .bashrc it reads', async () => {
    await noLeak('bash', bashPath!, {
      '.bash_profile': (o) => `env > '${o}'\n. "$HOME/.bashrc"\n`,
      '.bashrc': (o) => `env > '${o}'\n`,
    }, false)
  }, 60_000)

  it.skipIf(!!zshSkip)('zsh: .zshenv, .zprofile, .zshrc and .zlogin', async () => {
    await noLeak('zsh', zshPath!, Object.fromEntries(['.zshenv', '.zprofile', '.zshrc', '.zlogin'].map((f) => [f, (o: string) =>
      // As above: Ubuntu's compinit question is the runner's, not Termpolis's.
      `${f === '.zshenv' ? 'skip_global_compinit=1\n' : ''}env > '${o}'\n`])), false)
  }, 60_000)

  it.skipIf(!!fishSkip)('fish: config.fish', async () => {
    await noLeak('fish', fishPath!, { '.config/fish/config.fish': (o) => `env > '${o}'\n` }, false)
  }, 60_000)
  // Not covered (a residual of H8-5, which names config.fish): fish reads the person's own conf.d snippets before any vendor_conf.d
  // file, so a program one of those starts still has the nonce.

  it.skipIf(!!pwshSkip)('pwsh: both of the person\'s profiles (XDG_CONFIG_HOME)', async () => {
    await noLeak('pwsh', pwshPath!, {
      '.config/powershell/profile.ps1': (o) => `& env | Out-File -Encoding utf8 '${o}'\n`,
      '.config/powershell/Microsoft.PowerShell_profile.ps1': (o) => `& env | Out-File -Encoding utf8 '${o}'\n`,
    }, true)
  }, 60_000)
})
