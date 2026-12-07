// @vitest-environment node
// MANUAL proof (REAL_RELAY=1): the automatic relay's handoff against the REAL Claude Code CLI, through a REAL PTY.
// codedev profile only (CLAUDE_CONFIG_DIR=~/.claude-codedev). Per run:
//   1. a real Claude session is built in a PowerShell pane; it is given a code word;
//   2. the production writer (writeHandoff over createSecondOpinionDeliver + deliverWithDeadline, the same argv and
//      deliver the app uses) asks the session for its note. Checked: nothing is typed into the pane during the fork
//      and the session's transcript does not grow;
//   3. the production quitClaude quits that Claude and returns 'exited', with the OS answer null AND false (false is
//      the 12-06 failure: a leftover process keeps the console busy);
//   4. the same pane starts a new Claude and it comes up.
// NOT covered here: the note's delivery into the new session through the memory hook. That needs the live app.
// The pane is read through @xterm/headless, the same engine the renderer uses, so screen text keeps its spaces.
import { describe, it, expect } from 'vitest'
import * as pty from 'node-pty'
import { Terminal } from '@xterm/headless'
import { randomUUID } from 'crypto'
import { mkdtempSync, readdirSync, existsSync, writeFileSync, statSync, mkdirSync, readFileSync, appendFileSync } from 'fs'
import { spawnSync } from 'child_process'
import { tmpdir, homedir } from 'os'
import { join } from 'path'
import { quitClaude, type RelayIO } from '../../src/renderer/src/lib/relay'
import { writeHandoff, forkArgs, forkEnv, FORK_SETTINGS, FORK_TIMEOUT_MS, HANDOFF_NOTE_PROMPT } from '../../src/main/relayWrite'
import { deliverWithDeadline } from '../../src/main/secondOpinion'
import { createSecondOpinionDeliver } from '../../src/main/secondOpinionDeliver'
import { CLAUDE_CODE_VERIFIED, FIRST_RUN_SCREENS, SIGN_IN_SCREEN, TRUST_ACCEPT_SELECTED, UI_READY, EXIT_BANNER, claudeVersionOf, compareVersions } from '../../src/shared/claudeScreenMarkers'

const CONFIG = join(homedir(), '.claude-codedev')
const run = process.env.REAL_RELAY === '1' || process.env.npm_lifecycle_event === 'test:real-relay' ? describe : describe.skip
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const CODE = 'PELICAN-42'
const OSC = /\x1b\][^\x07]*\x07/g
const CSI = /\x1b\[[0-9;?<>]*[A-Za-z]/g

/** The screen as the renderer shows it: the whole buffer replayed through a headless xterm, cached by length. */
function makeScreen(read: () => string): () => Promise<string> {
  let key = -1
  let text = ''
  return async () => {
    const data = read()
    if (data.length === key) return text
    const term = new Terminal({ cols: 140, rows: 40, scrollback: 20000, allowProposedApi: true })
    await new Promise<void>((r) => term.write(data, r))
    const b = term.buffer.active
    const lines: string[] = []
    for (let i = 0; i < b.length; i += 1) lines.push(b.getLine(i)?.translateToString(true) ?? '')
    term.dispose()
    key = data.length
    text = lines.join('\n')
    return text
  }
}

function findTranscript(id: string): string | null {
  const root = join(CONFIG, 'projects')
  for (const d of readdirSync(root)) { const f = join(root, d, `${id}.jsonl`); if (existsSync(f)) return f }
  return null
}

function pane(cwd: string) {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TERMPOLIS_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT)/.test(k)) env[k] = v
  env.CLAUDE_CONFIG_DIR = CONFIG
  const t = pty.spawn('powershell.exe', ['-NoLogo', '-NoProfile'], { cols: 140, rows: 40, cwd, env, useConpty: true })
  let buf = ''
  const writes: string[] = []
  t.onData((d) => { buf += d })
  const write = (d: string): void => { writes.push(d); t.write(d) }
  const screen = makeScreen(() => buf)
  const answeredAt = new Map<string, number>()
  let downs = 0
  // Waits until `re` shows `count` times on the screen (with `after`: in the text below the last `after` match, or the
  // whole screen once that is gone, as Claude clears the screen when it starts). The first-run screens are answered
  // with Enter. A sign-in screen is never answered: an Enter on the login picker starts a browser sign-in on the profile.
  const waitFor = async (re: RegExp, ms: number, count = 1, after?: RegExp): Promise<boolean> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const s = await screen()
      if (SIGN_IN_SCREEN.test(s)) throw new Error('Claude asks to sign in on this profile: stopped, nothing answered')
      const marks = after ? [...s.matchAll(new RegExp(after.source, 'gi'))] : []
      const last = marks[marks.length - 1]
      const hay = last ? s.slice(last.index + last[0].length) : s
      if ((hay.match(new RegExp(re.source, 'gi')) ?? []).length >= count) return true
      // Only what is drawn now (the last lines), so a dialog left in the scrollback is not answered again. A screen
      // still up 8 s after its Enter (the key landed before the dialog took input) is answered again.
      const now = s.split('\n').filter((l) => l.trim()).slice(-16).join('\n')
      for (const [name, rx] of FIRST_RUN_SCREENS) {
        if (!rx.test(now) || Date.now() - (answeredAt.get(name) ?? 0) < 8000) continue
        // The trust screen: Enter only on the option that trusts the folder (a blind Enter can pick "No, exit").
        if (name === 'trust' && !TRUST_ACCEPT_SELECTED.test(now)) {
          if (downs >= 6) throw new Error(`the trust screen shows no "Yes" option to pick:\n${now}`)
          downs += 1
          write('\x1b[B')
          await sleep(700)
          break
        }
        answeredAt.set(name, Date.now())
        write('\r')
        await sleep(2500)
        break
      }
      await sleep(400)
    }
    // What the screen showed when the wait gave up: the evidence for a changed Claude Code screen.
    const tail = (await screen()).split('\n').filter((l) => l.trim()).slice(-30).join('\n')
    console.log(`waitFor ${re} timed out after ${ms} ms; screen tail:\n${tail}`)
    // The characters exactly (a look-alike space or rule char reads the same in the dump above).
    const raw = await screen()
    const at = raw.indexOf('❯')
    if (at >= 0) console.log(`around the prompt: ${JSON.stringify([...raw.slice(Math.max(0, at - 12), at + 4)].map((c) => c.codePointAt(0)!.toString(16)))}`)
    return false
  }
  const io = (alone: boolean | null): RelayIO => ({
    write,
    sleep,
    outputMark: async () => buf.length,
    outputSince: async () => screen(),
    shellAlone: async () => alone,
    backgroundWork: async () => false,
  })
  return {
    write, writes, waitFor, io, screen,
    len: () => buf.length,
    raw: () => buf,
    end: async () => { try { write('\x03'); await sleep(800); write('\x03'); await sleep(1500) } catch { /* gone */ } t.kill() },
  }
}

/** The production writer's run: the same argv and deliver as the app, with the fork's environment. */
function productionRun(sid: string, transcript: string, cwd: string) {
  const settings = join(cwd, 'fork-settings.json')
  writeFileSync(settings, FORK_SETTINGS)
  const forkEnvBase: NodeJS.ProcessEnv = { ...process.env }
  for (const [k, v] of Object.entries(forkEnv(transcript, homedir()))) { if (v === undefined) delete forkEnvBase[k]; else forkEnvBase[k] = v }
  const { deliver } = createSecondOpinionDeliver({ tempDir: () => cwd, env: () => forkEnvBase })
  return async (prompt: string): Promise<string> => {
    const r = await deliverWithDeadline(deliver, 'claude', forkArgs(sid, null, settings), prompt, FORK_TIMEOUT_MS, undefined, { cwd })
    if (r.code !== 0 && !r.stdout.trim()) throw new Error(`fork exited ${r.code}: ${(r.stderr ?? '').slice(0, 300)}`)
    return r.stdout
  }
}

/** A project hook in the pane's folder that logs the session id of every Claude session that runs it. The fork runs
 *  with disableAllHooks, so the log must only ever name the pane's sessions: another id is the fork running hooks. */
function hookLog(cwd: string): () => string[] {
  const log = join(cwd, 'hooks.log').replace(/\\/g, '/')
  const script = join(cwd, 'hook.cjs').replace(/\\/g, '/')
  writeFileSync(script, `const fs=require('fs');let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{let id='?';try{id=JSON.parse(d).session_id||'?'}catch{};fs.appendFileSync(${JSON.stringify(log)},id+'\\n')})\n`)
  mkdirSync(join(cwd, '.claude'), { recursive: true })
  const hook = [{ hooks: [{ type: 'command', command: `node "${script}"` }] }]
  writeFileSync(join(cwd, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook } }))
  return () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : [])
}

/** Each run's evidence (version, handoff time and size, hook log, quit) goes to the console and to
 *  <tmp>/termpolis-relay-real.log, since vitest keeps a passing test's console to itself. */
const EVIDENCE = join(tmpdir(), 'termpolis-relay-real.log')
function evidence(...parts: unknown[]): void {
  const line = parts.map(String).join(' ')
  console.log(line)
  appendFileSync(EVIDENCE, `${new Date().toISOString()} ${line}\n`)
}

run('REAL Claude: the handoff is written behind the scenes and the relay restarts cleanly', () => {
  it('the installed Claude Code is the one this suite was proven against (or newer: then this run proves it)', () => {
    const r = spawnSync('claude --version', { shell: true, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: CONFIG } })
    const v = claudeVersionOf(`${r.stdout ?? ''}`)
    evidence(`Claude Code ${v ?? 'unknown'} (verified: ${CLAUDE_CODE_VERIFIED})`)
    expect(v, 'claude --version').toBeTruthy()
    if (v && compareVersions(v, CLAUDE_CODE_VERIFIED) > 0) {
      console.warn(`Claude Code ${v} is newer than ${CLAUDE_CODE_VERIFIED}: if this suite passes, set CLAUDE_CODE_VERIFIED to ${v} in src/shared/claudeScreenMarkers.ts`)
    }
  })
  for (const alone of [null, false] as const) {
    it(`background note, real quit, new session (OS answer: ${String(alone)})`, async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'relay-real-'))
      const sid = randomUUID()
      const hooks = hookLog(cwd)
      const p = pane(cwd)
      try {
        expect(await p.waitFor(/PS [A-Z]:\\/, 60_000), 'PowerShell prompt').toBe(true)
        await sleep(1000)
        // The shell can drop a line typed while it is still starting: type it again until its echo shows.
        let echoed = false
        for (let i = 0; i < 3 && !echoed; i += 1) {
          p.write(`claude --session-id ${sid} --effort low\r`)
          echoed = await p.waitFor(/claude --session-id/, 15_000)
          if (!echoed) { p.write('\x03'); await sleep(800) }
        }
        expect(echoed, 'command echoed').toBe(true)
        expect(await p.waitFor(UI_READY, 150_000), 'Claude UI up').toBe(true)

        p.write(`\x1b[200~The code word for this project is ${CODE}. Reply with only the code word, nothing else.\x1b[201~`)
        await sleep(800); p.write('\r')
        expect(await p.waitFor(new RegExp(CODE), 150_000, 2), 'Claude answered with the code word').toBe(true)
        await sleep(3000)
        const transcript = findTranscript(sid)
        expect(transcript, 'transcript written').toBeTruthy()
        const tr = transcript as string

        // 2. the background handoff: nothing typed, pane and transcript untouched
        const typedBefore = p.writes.length
        const sizeBefore = statSync(tr).size
        const screenBefore = await p.screen()
        const t0 = Date.now()
        const w = await writeHandoff(productionRun(sid, tr, cwd))
        evidence(`handoff: ${Date.now() - t0} ms`, w.ok ? `note ${w.note.length} chars, forks ${w.forks}` : JSON.stringify(w))
        expect(w.ok, JSON.stringify(w)).toBe(true)
        if (w.ok) expect(w.note).toMatch(new RegExp(CODE))
        expect(p.writes.length, 'nothing typed during the handoff').toBe(typedBefore)
        expect(statSync(tr).size, 'session transcript untouched').toBe(sizeBefore)
        const screenAfter = await p.screen()
        expect(screenAfter).not.toMatch(/handoff|mem-\d|Termpolis is starting a fresh session/i)
        // The pane's conversation is still there (the screen's length is no measure: Claude's idle screen rotates its
        // "Try …" tip and redraws its status line by itself).
        const codeSeen = (t: string): number => (t.match(new RegExp(CODE, 'g')) ?? []).length
        expect(codeSeen(screenAfter), 'the conversation is still on screen').toBeGreaterThanOrEqual(Math.min(2, codeSeen(screenBefore)))
        // the fork ran no hooks (disableAllHooks honoured), and the hook does run for the pane's own session
        const ids = hooks()
        evidence(`hook log: ${ids.join(', ')}`)
        expect(ids, 'the project hook ran for the pane session').toContain(sid)
        expect(ids.filter((i) => i !== sid), 'no hook ran for the fork').toEqual([])
        // the fork saved no transcript (--no-session-persistence honoured)
        if (w.ok) {
          const project = join(tr, '..')
          const strays = readdirSync(project).filter((f) => f.endsWith('.jsonl') && f !== `${sid}.jsonl`)
          expect(strays, 'the fork saved no transcript').toEqual([])
        }

        // 3. the real quit
        const q0 = Date.now()
        const quit = await quitClaude(p.io(alone))
        evidence(`quit (OS ${String(alone)}): ${quit} in ${Date.now() - q0} ms`)
        expect(quit).toBe('exited')
        expect(await p.screen()).toMatch(/Resume this session with/i)

        // 4. a new Claude in the same pane
        const sid2 = randomUUID()
        let started = false
        for (let i = 0; i < 3 && !started; i += 1) {
          // An input box below the old session's exit line (the old box sits above it), or anywhere once the new
          // Claude has cleared the screen.
          p.write(`claude --session-id ${sid2} --effort low\r`)
          started = await p.waitFor(UI_READY, 150_000, 1, EXIT_BANNER)
          if (!started) { p.write('\x03'); await sleep(800) }
        }
        expect(started, 'new session up in the same pane').toBe(true)
      } finally { await p.end() }
    }, 900_000)
  }
})
