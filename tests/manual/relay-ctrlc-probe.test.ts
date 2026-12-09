// @vitest-environment node
// MANUAL probe (REAL_RELAY=1), RELAYE2E 12-09: what does ONE Ctrl+C do at Claude Code's idle prompt while a background
// agent it launched is still running? Either Claude shows its "Background work is running" dialog (BACKGROUND_DIALOG,
// which relay.ts answers with Esc = Stay), or it arms the quit / kills the agent at once. The answer decides whether the
// relay's quit is safe when its own transcript count is wrong (B1).
// Real Claude Code on the codedev profile (CLAUDE_CONFIG_DIR=~/.claude-codedev), in a PowerShell pane through a real
// PTY, read through @xterm/headless. Evidence (screens before and after, transcript lines) goes to the console and to
// <tmp>/termpolis-relay-ctrlc-probe.log. Nothing here asserts the answer: it records it.
import { describe, it, expect } from 'vitest'
import * as pty from 'node-pty'
import { Terminal } from '@xterm/headless'
import { randomUUID } from 'crypto'
import { mkdtempSync, readdirSync, existsSync, readFileSync, appendFileSync } from 'fs'
import { tmpdir, homedir } from 'os'
import { join } from 'path'
import { FIRST_RUN_SCREENS, SIGN_IN_SCREEN, TRUST_ACCEPT_SELECTED, UI_READY, BACKGROUND_DIALOG, EXIT_BANNER } from '../../src/shared/claudeScreenMarkers'

const CONFIG = join(homedir(), '.claude-codedev')
const run = process.env.REAL_RELAY === '1' ? describe : describe.skip
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const LOG = join(tmpdir(), 'termpolis-relay-ctrlc-probe.log')
const evidence = (s: string): void => { console.log(s); appendFileSync(LOG, `${new Date().toISOString()} ${s}\n`) }

async function screenOf(data: string): Promise<string> {
  const term = new Terminal({ cols: 140, rows: 40, scrollback: 20000, allowProposedApi: true })
  await new Promise<void>((r) => term.write(data, r))
  const b = term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < b.length; i += 1) lines.push(b.getLine(i)?.translateToString(true) ?? '')
  term.dispose()
  return lines.join('\n')
}
const tail = (s: string, n = 18): string => s.split('\n').filter((l) => l.trim()).slice(-n).join('\n')

function findTranscript(id: string): string | null {
  const root = join(CONFIG, 'projects')
  for (const d of readdirSync(root)) { const f = join(root, d, `${id}.jsonl`); if (existsSync(f)) return f }
  return null
}
const linesOf = (f: string | null): Array<Record<string, any>> => {
  if (!f || !existsSync(f)) return []
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
}

run('REAL Claude: one Ctrl+C at the idle prompt while a background agent runs', () => {
  it('records whether Claude shows the Background work dialog or quits/kills', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'relay-ctrlc-'))
    const sid = randomUUID()
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TERMPOLIS_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT)/.test(k)) env[k] = v
    env.CLAUDE_CONFIG_DIR = CONFIG
    const t = pty.spawn('powershell.exe', ['-NoLogo', '-NoProfile'], { cols: 140, rows: 40, cwd, env, useConpty: true })
    let buf = ''
    t.onData((d) => { buf += d })
    const answered = new Map<string, number>()
    let downs = 0
    const waitFor = async (re: RegExp, ms: number): Promise<boolean> => {
      const end = Date.now() + ms
      while (Date.now() < end) {
        const s = await screenOf(buf)
        if (SIGN_IN_SCREEN.test(s)) throw new Error('Claude asks to sign in on this profile: stopped, nothing answered')
        if (re.test(s)) return true
        const now = s.split('\n').filter((l) => l.trim()).slice(-16).join('\n')
        for (const [name, rx] of FIRST_RUN_SCREENS) {
          if (!rx.test(now) || Date.now() - (answered.get(name) ?? 0) < 8000) continue
          if (name === 'trust' && !TRUST_ACCEPT_SELECTED.test(now)) { if (downs++ < 6) t.write('\x1b[B'); await sleep(700); break }
          answered.set(name, Date.now()); t.write('\r'); await sleep(2500); break
        }
        await sleep(500)
      }
      evidence(`waitFor ${re} timed out; screen tail:\n${tail(await screenOf(buf), 30)}`)
      return false
    }
    try {
      expect(await waitFor(/PS [A-Z]:\\/, 60_000), 'PowerShell prompt').toBe(true)
      await sleep(1000)
      t.write(`claude --session-id ${sid} --model sonnet --effort low\r`)
      expect(await waitFor(UI_READY, 150_000), 'Claude UI up').toBe(true)
      await sleep(1500)
      t.write('\x1b[200~Launch exactly one background agent now: call the Agent tool with run_in_background set to true, subagent_type general-purpose, description "sleeper", and prompt "Run the shell command Start-Sleep -Seconds 400 with a 600000 ms timeout, then reply SLEPT." Do not wait for it. After launching it, reply with only the word LAUNCHED and end your turn.\x1b[201~')
      await sleep(800); t.write('\r')

      // The launch is in the transcript and the turn has ended (turn_duration after the async_launched result).
      const deadline = Date.now() + 240_000
      let tr: string | null = null
      let ended = false
      while (Date.now() < deadline && !ended) {
        await sleep(2000)
        tr = tr ?? findTranscript(sid)
        const ls = linesOf(tr)
        const at = ls.findIndex((l) => l.toolUseResult?.status === 'async_launched')
        ended = at >= 0 && ls.slice(at).some((l) => l.type === 'system' && l.subtype === 'turn_duration')
      }
      const launched = linesOf(tr).find((l) => l.toolUseResult?.status === 'async_launched')
      evidence(`version ${linesOf(tr).find((l) => l.version)?.version}; launched agent ${launched?.toolUseResult?.agentId ?? 'NONE'}; turn ended ${ended}`)
      expect(launched, 'a background agent was launched').toBeTruthy()
      expect(ended, 'the turn ended after the launch').toBe(true)
      const lastDur = linesOf(tr).filter((l) => l.subtype === 'turn_duration').slice(-1)[0]
      evidence(`last turn_duration: ${JSON.stringify(lastDur ? { pendingBackgroundAgentCount: lastDur.pendingBackgroundAgentCount, durationMs: lastDur.durationMs } : null)}`)
      // Truly idle: the agent's own interim notification (if any) has been answered, the last transcript line is a
      // turn_duration, and the footer shows no "esc to interrupt" for 6 s running.
      let quietSince = 0
      const idleBy = Date.now() + 180_000
      while (Date.now() < idleBy) {
        await sleep(1000)
        const foot = tail(await screenOf(buf), 8)
        const ls = linesOf(tr)
        const last = ls[ls.length - 1]
        const idle = !/esc to interrupt/i.test(foot) && last?.type === 'system' && last?.subtype === 'turn_duration'
        quietSince = idle ? (quietSince || Date.now()) : 0
        if (quietSince && Date.now() - quietSince >= 6000) break
      }
      evidence(`idle before Ctrl+C: ${quietSince > 0}; agent still listed: ${/sleeper/.test(tail(await screenOf(buf), 8))}`)
      const before = await screenOf(buf)
      evidence(`SCREEN BEFORE Ctrl+C (idle, agent running):\n${tail(before)}`)
      const sizeBefore = linesOf(tr).length

      t.write('\x03')
      await sleep(4000)
      const later = async (): Promise<void> => { await sleep(8000); const s2 = await screenOf(buf); evidence(`12 s AFTER ONE Ctrl+C (no other key): exited=${EXIT_BANNER.test(s2)} agentListed=${/sleeper/.test(tail(s2, 8))} agentsKilledLines=${linesOf(tr).slice(sizeBefore).filter((l) => l.subtype === 'agents_killed').length}\n${tail(s2, 10)}`) }
      const after = await screenOf(buf)
      const added = linesOf(tr).slice(sizeBefore)
      const dialog = BACKGROUND_DIALOG.test(tail(after, 30))
      const exited = EXIT_BANNER.test(after)
      const hint = /again to exit/i.test(tail(after, 30))
      evidence(`SCREEN 4 s AFTER ONE Ctrl+C:\n${tail(after, 24)}`)
      evidence(`RESULT one Ctrl+C: backgroundDialog=${dialog} exited=${exited} pressAgainHint=${hint} agentsKilledLines=${added.filter((l) => l.subtype === 'agents_killed').length} newTranscriptLines=${JSON.stringify(added.map((l) => l.type + (l.subtype ? '/' + l.subtype : '') + (l.attachment?.type ? '/' + l.attachment.type : '')))}`)
      if (!dialog) await later()
      if (dialog) {
        t.write('\x1b')
        await sleep(3000)
        const stay = await screenOf(buf)
        const added2 = linesOf(tr).slice(sizeBefore)
        evidence(`AFTER Esc: backgroundDialog=${BACKGROUND_DIALOG.test(tail(stay, 12))} exited=${EXIT_BANNER.test(stay)} agentsKilledLines=${added2.filter((l) => l.subtype === 'agents_killed').length}\n${tail(stay, 12)}`)
      }
    } finally {
      try { t.write('\x03'); await sleep(800); t.write('\x03'); await sleep(800); t.write('2\r'); await sleep(1500) } catch { /* gone */ }
      t.kill()
    }
  }, 600_000)
})
