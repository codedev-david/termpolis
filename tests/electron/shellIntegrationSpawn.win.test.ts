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
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PROMPT_NONCE_CHARS, PROMPT_NONCE_ENV, createPromptMarkFilter, integrationArgs, integrationEnv, integrationFile } from '../../src/main/shellIntegration'
import type { PromptState } from '../../src/main/shellIntegration'
import { promptRule } from '../../src/main/switchGate'
import { promptMarksEndToEnd, promptNonce, viewOf } from './_promptMarkRoundTrip'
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
      const sh = start(powershellPath(), ['-NoProfile', ...integrationArgs('powershell', script)], envFor('powershell', script), work)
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

// HOLD-C R5 (Opus R5 6c), R6: from the spawn to main's mark filter, as terminalManager starts each shell, with the prompt nonce beside
// the integration (Windows PowerShell's in PROMPT_NONCE_ENV, which it reads once and takes out; cmd's in its PROMPT, a documented limit).
// ConPTY passes the marks through ahead of the text it paints (R5's false "entered"): the gate's rule reads accepted marks for
// PowerShell and cmd's settled screen, never a line feed, so it holds at each settled prompt and refuses while a line runs (H6-5).
const SIZE = { cols: 200, rows: 50 }

describe.runIf(process.platform === 'win32')('the prompt mark, from a real Windows shell to main\'s filter (Opus R5 6c, HOLD-C R6)', () => {
  it('Windows PowerShell: accepted marks under ConPTY, and a typed-ahead Read-Host refused', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-mark-')))
    roots.push(root)
    const file = integrationFile('powershell')!
    const script = join(root, file.name)
    writeFileSync(script, file.content, 'utf8')
    const nonce = promptNonce()
    const base = plainEnv()
    const env = { ...base, ...integrationEnv('powershell', base, script, nonce), [PROMPT_NONCE_ENV]: nonce }
    const sh = start(powershellPath(), ['-NoProfile', ...integrationArgs('powershell', script)], env, root)
    try {
      await promptMarksEndToEnd(sh, nonce, {
        say: "echo ('R5-' + 'ok')",
        said: 'R5-ok',
        reads: "Read-Host ('R6-' + 'q')",
        waits: 'R6-q',
        forge: `[Console]::Write("$([char]27)]7378;${'e'.repeat(PROMPT_NONCE_CHARS)}$([char]7)\`n")`,
        envCheck: `$env:${PROMPT_NONCE_ENV}; echo ('R5-' + 'end')`,
        envDone: 'R5-end',
      }, { size: SIZE, hooked: true })
    } finally { await sh.end() }
  }, 90_000)

  it('cmd: its own PROMPT\'s folder read off the settled screen', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-mark-')))
    roots.push(root)
    const file = integrationFile('cmd')!
    const script = join(root, file.name)
    writeFileSync(script, file.content, 'utf8')
    const nonce = promptNonce()
    const base = plainEnv()
    const env = { ...base, ...integrationEnv('cmd', base, script, nonce) }
    expect(env[PROMPT_NONCE_ENV]).toBeUndefined()
    const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
    const sh = start(cmd, integrationArgs('cmd', script), env, root)
    try {
      // cmd's echo prints no ESC, so no forged mark; and its nonce is in PROMPT, which what it runs inherits.
      await promptMarksEndToEnd(sh, nonce, { say: 'echo R5-^ok', said: 'R5-ok' }, { size: SIZE, hooked: false })
    } finally { await sh.end() }
  }, 90_000)

  it('cmd with a PROMPT of its own: no shell key (no-hook)', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-win-mark-')))
    roots.push(root)
    const file = integrationFile('cmd')!
    const script = join(root, file.name)
    writeFileSync(script, file.content, 'utf8')
    const nonce = promptNonce()
    const base = { ...plainEnv(), PROMPT: '[$P]$G' }
    const env = { ...base, ...integrationEnv('cmd', base, script, nonce) }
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
      await waitFor(() => (state(), shown), new RegExp(`\\[${escapeRe(root)}\\]>`), 'the custom prompt')
      expect(state()).toMatchObject({ entered: false, hooked: false, path: null })
      expect(state().marks).toBeGreaterThan(0)
      expect(promptRule(view, 't', 0, '')).toBe('no-hook')
    } finally { await sh.end() }
  }, 90_000)
})
