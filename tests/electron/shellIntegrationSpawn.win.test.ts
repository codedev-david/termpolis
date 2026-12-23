// #73. Windows PowerShell and cmd with Termpolis's integration, for real, from a data folder with a space in its path
// (C:\Users\First Last\AppData\Roaming\Termpolis is what a person with a two-word name gets) and with an apostrophe.
// The generated file is written to disk, and the shell starts on a REAL node-pty (ConPTY) with the args and env
// shellIntegration.ts gives terminalManager. Asserts that the integration loaded: `lumopolis` prints its sequence for
// the shell's folder, and the prompt reports the folder. The string tests cannot show this, because the quoting has to
// survive node-pty's command line and each shell's own parsing of it.
//
// -NoProfile: the person's $PROFILE is not what is under test, and a developer's profile can be slow or print anything.
// Each shell is asked to exit, so no console process list is ever taken to kill it (kill is only the fallback).
//
// HOLD-A R4-1. node-pty 1.1.0 drains ConPTY's output on a worker thread that listens on a pipe, and ends that thread only
// in kill(): a shell that exits by itself leaves it running, and the test worker's process can then never exit by
// itself (measured: a plain node process stays up for good). kill() on a shell that is gone forks the console-list agent,
// which fails (AttachConsole failed) and holds the kill for 5 s. So each test, once its shell has exited, disposes the
// thread the way kill() does and waits until it has ended.
import { afterAll, describe, expect, it } from 'vitest'
import { createRequire } from 'module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { BASH_LOGIN_ENV, PROMPT_NONCE_CHARS, PROMPT_NONCE_ENV, createPromptMarkFilter, integrationArgs, integrationEnv, integrationFile, integrationFileSet } from '../../src/main/shellIntegration'
import type { PromptState } from '../../src/main/shellIntegration'
import { promptRule } from '../../src/main/switchGate'
import type { SwitchIO } from '../../src/main/accountSwitch'
import { gateOn, promptMarksEndToEnd, promptNonce, viewOf } from './_promptMarkRoundTrip'
import { LUMOPOLIS_NONCE_ENV } from '../../src/shared/world/lumopolisCommand'
import { powershellPath } from '../../src/main/secondOpinion'

interface Pty { onData(cb: (d: string) => void): void; onExit(cb: () => void): void; write(s: string): void; kill(): void }
/** node-pty's own thread that drains ConPTY's output (windowsPtyAgent.ts, windowsConoutConnection.ts in node-pty 1.1.0). */
interface ConoutThread { dispose(): void; _worker: { once(event: 'exit', cb: () => void): void } }
const conoutThread = (p: Pty): ConoutThread | undefined =>
  (p as unknown as { _agent?: { _conoutSocketWorker?: ConoutThread } })._agent?._conoutSocketWorker
const require = createRequire(import.meta.url)
const pty = require('node-pty') as { spawn: (file: string, args: string[], opts: Record<string, unknown>) => Pty }

const NONCE = 'fedcba9876543210fedcba9876543210'
const roots: string[] = []
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const escapeRe = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')

async function waitFor(get: () => string, re: RegExp, what: string, ms = 30_000): Promise<void> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (re.test(get())) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`no ${what} within ${ms} ms; the terminal showed:\n${JSON.stringify(get().slice(-3000))}`)
}

function start(file: string, args: string[], env: Record<string, string>, cwd: string) {
  const p = pty.spawn(file, args, { name: 'xterm-256color', cols: 200, rows: 50, cwd, env })
  let out = ''
  let exited = false
  p.onData((d) => { out += d })
  p.onExit(() => { exited = true })
  return {
    out: () => out,
    write: (s: string) => p.write(s),
    /** Asks the shell to exit and waits for it; kills it only if it will not go. Then ends node-pty's output thread
     *  and waits until it has ended, so nothing of the pty outlives the test. */
    async end(): Promise<void> {
      const thread = conoutThread(p)
      // The shape this relies on: a node-pty that moved it fails here, not by leaving the thread behind.
      expect(typeof thread?.dispose, "node-pty's ConPTY output thread").toBe('function')
      const ended = new Promise<void>((r) => thread!._worker.once('exit', r))
      if (!exited) p.write('exit\r')
      for (const t0 = Date.now(); !exited && Date.now() - t0 < 10_000;) await new Promise((r) => setTimeout(r, 50))
      if (!exited) { try { p.kill() } catch { /* already gone */ } } else thread!.dispose()
      await ended
    },
  }
}

/** Termpolis's PowerShell launch (integrationArgs) with PSReadLine's history file pointed into `root` first. PSReadLine takes its
 *  default file from the Windows known folder, not HOME, USERPROFILE or APPDATA, and saves each line as it is entered: the lines
 *  typed here would land in the runner's own file, which seeds every later PowerShell's predictions there, and switchDraftMatrix
 *  fails when that file changes (1.63.4, cca5672b). A -Command is not added to history. */
function psLaunch(script: string, root: string): string[] {
  const launch = ['-NoProfile', ...integrationArgs('powershell', script)]
  launch[launch.length - 1] = `Set-PSReadLineOption -HistorySavePath '${join(root, 'ps_history.txt').replace(/'/g, "''")}'; ${launch[launch.length - 1]}`
  return launch
}

/** The environment terminalManager would give the shell: the parent's, the integration's, and this run's nonce. */
/** This process's environment without the developer's own cmd prompt, which is not under test: what integrationEnv is given. */
function plainEnv(): Record<string, string> {
  const base: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) base[k] = v
  delete base.PROMPT
  return base
}

function envFor(kind: 'powershell' | 'cmd', script: string): Record<string, string> {
  const base = plainEnv()
  return { ...base, ...integrationEnv(kind, base, script), [LUMOPOLIS_NONCE_ENV]: NONCE }
}

const DATA_DIRS = ['First Last\\AppData\\Roaming\\Termpolis', "Ann O'Neil é\\Termpolis"]

describe.runIf(process.platform === 'win32')('Windows shells started for real with the integration in a folder with a space', () => {
  for (const dataDir of DATA_DIRS) {
    it(`Windows PowerShell dot-sources the integration from "${dataDir}"`, async () => {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-'))) // the long form: the shells report it, not 8.3
      roots.push(root)
      const file = integrationFile('powershell')!
      const dir = join(root, dataDir)
      mkdirSync(dir, { recursive: true })
      const script = join(dir, file.name)
      writeFileSync(script, file.content, 'utf8')
      const work = join(root, 'work')
      mkdirSync(work)
      const sh = start(powershellPath(), psLaunch(script, root), envFor('powershell', script), work)
      try {
        // The prompt wrapper reports the folder (OSC 9;9) only once the integration has loaded.
        await waitFor(sh.out, new RegExp(`\\x1b\\]9;9;"?${escapeRe(work)}`), "the first prompt's folder report")
        const at = sh.out().length
        sh.write('lumopolis\r')
        await waitFor(() => sh.out().slice(at), new RegExp(`\\x1b\\]7377;lumopolis;${NONCE};${escapeRe(work)}\\x07`), 'the lumopolis sequence')
        expect(sh.out()).not.toMatch(/is not recognized|CommandNotFoundException|cannot be loaded/)
      } finally { await sh.end() }
    }, 60_000)

    it(`cmd loads the lumopolis macro from "${dataDir}"`, async () => {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-'))) // the long form: the shells report it, not 8.3
      roots.push(root)
      const file = integrationFile('cmd')!
      const dir = join(root, dataDir)
      mkdirSync(dir, { recursive: true })
      const script = join(dir, file.name)
      writeFileSync(script, file.content, 'utf8')
      const work = join(root, 'work')
      mkdirSync(work)
      const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
      const sh = start(cmd, integrationArgs('cmd', script), envFor('cmd', script), work)
      try {
        await waitFor(sh.out, new RegExp(`\\x1b\\]9;9;${escapeRe(work)}`), "the first prompt's folder report")
        const at = sh.out().length
        sh.write('lumopolis\r')
        await waitFor(() => sh.out().slice(at), new RegExp(`\\x1b\\]7377;lumopolis;${NONCE};${escapeRe(work)}\\x07`), 'the lumopolis sequence')
        expect(sh.out()).not.toMatch(/is not recognized|cannot find the file/i)
      } finally { await sh.end() }
    }, 60_000)
  }
})

// HOLD-C R5 (Opus R5 6c), R6, R7: from the spawn to main's mark filter, as terminalManager starts each shell, with the prompt nonce beside
// the integration (PROMPT_NONCE_ENV, which Windows PowerShell and Git Bash read once and take out). ConPTY passes the marks through ahead
// of the text it paints (R5's false "entered"): the gate's rule reads the accepted marks and the prompt's last line the mark carries,
// never a line feed, so it holds at each settled prompt and refuses while a line runs (H6-5). Every key goes through the gate and its
// write log is asserted (H7-7). cmd gets no mark and no shell key (H7-3).
const SIZE = { cols: 200, rows: 50 }

/** Git for Windows' bash, where it is installed (the CI runners have it). */
const GIT_BASH = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')

describe.runIf(process.platform === 'win32')('the prompt mark, from a real Windows shell to main\'s filter (Opus R5 6c, HOLD-C R6, R7)', () => {
  it('Windows PowerShell: accepted marks under ConPTY, a typed-ahead Read-Host refused, and no nonce in any child\'s environment', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-mark-')))
    roots.push(root)
    const file = integrationFile('powershell')!
    const script = join(root, file.name)
    writeFileSync(script, file.content, 'utf8')
    const nonce = promptNonce()
    const base = plainEnv()
    const env = { ...base, ...integrationEnv('powershell', base, script, nonce), [PROMPT_NONCE_ENV]: nonce }
    const sh = start(powershellPath(), psLaunch(script, root), env, root)
    try {
      await promptMarksEndToEnd(sh, nonce, {
        say: "echo ('R5-' + 'ok')",
        said: 'R5-ok',
        reads: "Read-Host ('R6-' + 'q')",
        waits: 'R6-q',
        forge: `[Console]::Write("$([char]27)]7378;${'e'.repeat(PROMPT_NONCE_CHARS)}$([char]7)\`n")`,
        // H7-4: PowerShell's own environment drive, then a real child's whole environment (cmd's set), and the variable itself.
        envCheck: `Get-ChildItem env: | Out-String -Width 4096; cmd /d /c set; $env:${PROMPT_NONCE_ENV}; echo ('R5-' + 'end')`,
        envDone: 'R5-end',
      }, { size: SIZE, hooked: true })
    } finally { await sh.end() }
  }, 90_000)

  // Opus R6 M1: Git Bash under ConPTY. Its prompt mark carries the prompt's last line (R7 H7-1), its PS2 carries the continuation mark
  // (H7-2): `for x in 1; do` is typed and entered by the gate at the prompt, every key after it is refused at the continuation prompt, and
  // once `done` returns to a prompt the rule holds there again. No program it runs sees the nonce, an exported PS1 included (H7-4).
  it.runIf(existsSync(GIT_BASH))('Git Bash: the prompt line under ConPTY, a loop\'s continuation refused, and a prompt again after done', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-gitbash-')))
    roots.push(root)
    const home = join(root, 'home')
    mkdirSync(home)
    const nonce = promptNonce()
    // A scratch HOME, so the developer's own .bashrc is not what is under test.
    const base: Record<string, string> = { ...plainEnv(), HOME: home }
    delete base.PROMPT_COMMAND
    delete base.PS1
    // As terminalManager: bash's integration file on disk, its --login read by that rcfile instead (HOLD-C R8 H8-5).
    const file = integrationFile('bash')!
    const script = join(root, 'data', file.name)
    mkdirSync(join(script, '..'), { recursive: true })
    for (const f of integrationFileSet(file, script)) writeFileSync(f.path, f.content, 'utf8')
    const env = { ...base, ...integrationEnv('bash', base, script, nonce), [PROMPT_NONCE_ENV]: nonce, [BASH_LOGIN_ENV]: '1' }
    const sh = start(GIT_BASH, integrationArgs('bash', script), env, root)
    try {
      await promptMarksEndToEnd(sh, nonce, {
        say: 'echo R5-"ok"',
        said: 'R5-ok',
        forge: `printf '\\033]7378;%s\\007\\n' ${'e'.repeat(PROMPT_NONCE_CHARS)}`,
        envCheck: `export PS1 PS2; env; printenv ${PROMPT_NONCE_ENV}; echo R5-"end"`,
        envDone: 'R5-end',
        continuations: [{ open: 'for x in 1; do', close: ': ; done' }, { open: "echo 'R7", close: "'" }, { open: 'cat <<R7EOF', close: 'R7EOF' }],
      }, { size: SIZE, hooked: true })
    } finally { await sh.end() }
  }, 120_000)

  // HOLD-C R8 H8-5, startup-child leak: the nonce is out of the environment before the person's .bash_profile and the .bashrc it reads
  // run, so a child either starts (here `env`, writing what it was given) never has it.
  it.runIf(existsSync(GIT_BASH))('Git Bash: no child of .bash_profile or .bashrc has the prompt nonce (startup-child leak)', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-leak-')))
    roots.push(root)
    const home = join(root, 'home')
    mkdirSync(home)
    const outs = ['profile', 'rc'].map((n) => join(home, `${n}.env`))
    // Git Bash reads a Windows path with forward slashes.
    const sh0 = (o: string): string => o.replace(/\\/g, '/')
    writeFileSync(join(home, '.bash_profile'), `env > '${sh0(outs[0])}'\n. "$HOME/.bashrc"\n`, 'utf8')
    writeFileSync(join(home, '.bashrc'), `env > '${sh0(outs[1])}'\n`, 'utf8')
    const nonce = promptNonce()
    const base: Record<string, string> = { ...plainEnv(), HOME: home }
    delete base.PROMPT_COMMAND
    delete base.PS1
    const file = integrationFile('bash')!
    const script = join(root, 'data', file.name)
    mkdirSync(join(script, '..'), { recursive: true })
    for (const f of integrationFileSet(file, script)) writeFileSync(f.path, f.content, 'utf8')
    const env = { ...base, ...integrationEnv('bash', base, script, nonce), [PROMPT_NONCE_ENV]: nonce, [BASH_LOGIN_ENV]: '1' }
    const sh = start(GIT_BASH, integrationArgs('bash', script), env, root)
    try {
      await waitFor(sh.out, /\x1b\]7;file:\/\//, 'the first prompt (its OSC 7)')
      for (const out of outs) {
        const seen = readFileSync(out, 'utf8')
        expect(seen, out).toMatch(/^HOME=/m)
        expect(seen, out).not.toContain(nonce)
        // Not set in it: no line of `env` names it. Its name alone is in PROMPT_COMMAND's own text (`builtin unset ...`), which is no leak.
        expect(seen, out).not.toMatch(new RegExp(`^${PROMPT_NONCE_ENV}=`, 'm'))
      }
    } finally { await sh.end() }
  }, 120_000)

  // 2.0.0-rc.10: a .bashrc that sets PROMPT_COMMAND outright (a prompt function, starship) replaced Termpolis's, so the shell printed no
  // mark and an agent launch waited minutes for one. Each start-up file here takes PROMPT_COMMAND for itself; the marks, the folder
  // report and the person's own prompt and $? must all still be there.
  const OWN_PROMPT = 'custom_prompt() { local rc=$?; PS1="mine:$rc> "; }\n'
  for (const [name, rc] of [
    ['set outright', `${OWN_PROMPT}PROMPT_COMMAND=custom_prompt\n`],
    ['set outright, ending in a comment, under set -u', `${OWN_PROMPT}PROMPT_COMMAND='custom_prompt; # mine'\nset -u\n`],
    ['set to an array', `${OWN_PROMPT}PROMPT_COMMAND=(custom_prompt true)\n`],
    ['added to in front', `${OWN_PROMPT}PROMPT_COMMAND="custom_prompt; $PROMPT_COMMAND"\n`],
    ['added to behind', `${OWN_PROMPT}PROMPT_COMMAND="$PROMPT_COMMAND; custom_prompt"\n`],
  ] as const) {
    it.runIf(existsSync(GIT_BASH))(`Git Bash: the marks survive a .bashrc whose PROMPT_COMMAND is ${name}`, async () => {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-pc-')))
      roots.push(root)
      const home = join(root, 'home')
      mkdirSync(join(home, 'sub'), { recursive: true })
      writeFileSync(join(home, '.bash_profile'), '. "$HOME/.bashrc"\n', 'utf8')
      writeFileSync(join(home, '.bashrc'), rc, 'utf8')
      const nonce = promptNonce()
      const base: Record<string, string> = { ...plainEnv(), HOME: home }
      delete base.PROMPT_COMMAND
      delete base.PS1
      const file = integrationFile('bash')!
      const script = join(root, 'data', file.name)
      mkdirSync(join(script, '..'), { recursive: true })
      for (const f of integrationFileSet(file, script)) writeFileSync(f.path, f.content, 'utf8')
      const env = { ...base, ...integrationEnv('bash', base, script, nonce), [PROMPT_NONCE_ENV]: nonce, [BASH_LOGIN_ENV]: '1' }
      const sh = start(GIT_BASH, integrationArgs('bash', script), env, root)
      const filter = createPromptMarkFilter(nonce)
      let fed = 0
      let shown = ''
      const state = (): PromptState => {
        shown += filter.push(sh.out().slice(fed))
        fed = sh.out().length
        return filter.state()
      }
      const marksPast = async (n: number, what: string): Promise<void> => {
        for (const t0 = Date.now(); Date.now() - t0 < 20_000;) {
          const st = state()
          if (st.marks > n && !st.entered) return
          await new Promise((r) => setTimeout(r, 50))
        }
        throw new Error(`no ${what}; the terminal showed:\n${JSON.stringify(shown.slice(-2000))}`)
      }
      try {
        await marksPast(0, 'mark at the first prompt')
        await waitFor(() => (state(), shown), /mine:0> /, "the person's own prompt")
        expect(state().hooked).toBe(true)
        const at = state().marks
        sh.write('cd ~/sub\r')
        await marksPast(at, 'mark after cd')
        await waitFor(() => (state(), shown), /\x1b\]7;file:\/\/[^\x07]*\/home\/sub\x07/, 'the new folder report')
        const next = state().marks
        sh.write('(exit 3)\r')
        await marksPast(next, 'mark after a failed command')
        if (name !== 'added to behind') await waitFor(() => (state(), shown), /mine:3> /, "the failed command's $? in the person's prompt")
        expect(shown).not.toMatch(/syntax error|unbound variable|command not found/)
      } finally { await sh.end() }
    }, 120_000)
  }

  // H7-3: cmd has no prompt mark and no nonce: its PROMPT is in the environment of every program it runs. Its integration keeps the folder
  // report (the git dot) and the prompt's start and end; the gate refuses every key to it, shell and agent, as cmd-unsupported.
  for (const own of [null, '[$P]$G']) {
    it(`cmd${own ? ' with a PROMPT of its own' : ''}: the folder report, no mark, no nonce, and no key (cmd-unsupported)`, async () => {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-mark-')))
      roots.push(root)
      const file = integrationFile('cmd')!
      const script = join(root, file.name)
      writeFileSync(script, file.content, 'utf8')
      const nonce = promptNonce()
      const base = own ? { ...plainEnv(), PROMPT: own } : plainEnv()
      const env = { ...base, ...integrationEnv('cmd', base, script, nonce) }
      expect(env[PROMPT_NONCE_ENV]).toBeUndefined()
      expect(JSON.stringify(env)).not.toContain(nonce)
      expect(env.PROMPT).not.toContain('7378')
      const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
      const sh = start(cmd, integrationArgs('cmd', script), env, root)
      try {
        const filter = createPromptMarkFilter(nonce)
        let fed = 0
        let shown = ''
        const state = (): PromptState => {
          shown += filter.push(sh.out().slice(fed))
          fed = sh.out().length
          return filter.state()
        }
        const view = viewOf(() => (state(), shown), SIZE, state)
        await waitFor(() => (state(), shown), new RegExp(`\\x1b\\]9;9;${escapeRe(root)}`), "the prompt's folder report")
        if (own) await waitFor(() => (state(), shown), new RegExp(`\\[${escapeRe(root)}\\]>`), 'the custom prompt')
        expect(shown).toContain('\x1b]133;A')
        expect(state()).toEqual({ marks: 0, entered: false, hooked: false, continuation: false })
        expect(promptRule(view, 't', 0, '')).toBe('mark-stale')
        const { gate, log } = gateOn(sh, { ...view, shell: () => 'cmd' } as SwitchIO)
        expect(await gate.write('shell', 'echo R7')).toBe(false)
        expect(gate.lastRefusal).toBe('cmd-unsupported')
        expect(await gate.write('agent', '/exit', { since: 0 })).toBe(false)
        expect(gate.lastRefusal).toBe('cmd-unsupported')
        expect(log).toEqual([])
      } finally { await sh.end() }
    }, 90_000)
  }
})
