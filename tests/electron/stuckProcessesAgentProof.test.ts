// Settings ▸ Processes finds stray agent processes, fast, and Kill ends them: real processes on a real runner (1.64.5).
//
// Three stand-ins for a headless Claude Code, Codex and Gemini CLI (node running a script inside each one's npm
// package, with its headless flag) are started by a starter that exits at once, so each one's parent is gone, the way
// an agent left behind by a closed terminal or a crashed app is. Each starts two children of its own: one burning
// about a third of a core and one holding ~300 MB. Next to them runs a heavy process that is no agent at all, started
// the same way with the same two children.
//
// The real scan (WMI on Windows, ps/pgrep elsewhere) must then:
//   * finish well inside its 60-second ceiling (the time is logged per system);
//   * list exactly the three agent stand-ins, each with its whole tree and what ending it frees (memory and CPU),
//     marked significant;
//   * leave out the heavy non-agent process, which the scan never even asks the system about;
// and Kill must end each agent's whole tree, and refuse the non-agent process even when its pid is handed to it.
//
// The scan is the process discovery endpoint security logs, so this runs only on a GitHub Actions runner whose step
// opted in (TERMPOLIS_AGENT_PROOF=1, test.yml, Windows, macOS and Ubuntu), never on a developer's machine. Their age is
// made by moving the scan's clock forward ten minutes (the `now` seam), not by waiting: an orphan younger than five
// minutes may just be a parent's normal exit racing its child's.

import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  AGENT_PGREP_PATTERN,
  NOT_AGENT_KILL_REFUSED,
  SCAN_CEILING_MS,
  classifyStuckProcesses,
  killStuckProcesses,
  scanStuckProcesses,
} from '../../src/main/stuckProcesses'

const onRunner = process.env.GITHUB_ACTIONS === 'true' && process.env.TERMPOLIS_AGENT_PROOF === '1'
const MB = 1024 * 1024

/** The stand-ins: where each agent's npm package keeps its entry script, and its headless arguments. */
const AGENTS = [
  { kind: 'claude', script: ['@anthropic-ai', 'claude-code', 'cli.js'], args: ['-p', 'termpolis proof'] },
  { kind: 'codex', script: ['@openai', 'codex', 'bin', 'codex.js'], args: ['exec', 'termpolis proof'] },
  { kind: 'gemini', script: ['@google', 'gemini-cli', 'dist', 'index.js'], args: ['-p', 'termpolis proof'] },
] as const

/** Whether this process runs in a systemd service unit (the unified cgroup line ends in `<name>.service`). */
function inServiceUnit(): boolean {
  try {
    const line = readFileSync('/proc/self/cgroup', 'utf8').split(String.fromCharCode(10)).find((l) => l.startsWith('0::')) ?? ''
    const unit = line.slice(line.lastIndexOf('/') + 1)
    return unit.endsWith('.service') && !/^user@\d+\.service$/.test(unit)
  } catch {
    return false
  }
}

/** Starts its arguments detached, prints the pid, and exits: what it started has lost its parent. */
const START_JS = `const c = require('child_process').spawn(process.execPath, process.argv.slice(2), { detached: true, stdio: 'ignore', windowsHide: true })
c.unref()
console.log(c.pid)
`
/** The process a stand-in (or the non-agent one) runs: two children, then it waits. Ready once the 300 MB is held. */
const PARENT_JS = `const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const work = process.env.TP_PROOF_WORK
const burn = spawn(process.execPath, [path.join(work, 'burn.js')], { stdio: 'ignore', windowsHide: true })
const hog = spawn(process.execPath, [path.join(work, 'hog.js')], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
hog.stdout.once('data', () => fs.writeFileSync(path.join(work, process.env.TP_PROOF_TAG + '.json'), JSON.stringify({ pid: process.pid, burn: burn.pid, hog: hog.pid })))
setInterval(() => {}, 1e9)
`
/** About a third of one core: busy 30 ms of every 100, so four of them never starve a small runner. */
const BURN_JS = `const tick = () => { const end = Date.now() + 30; while (Date.now() < end) {} setTimeout(tick, 70) }
tick()
`
/** ~300 MB of random bytes (random, so macOS cannot compress the pages away), touched now and then. */
const HOG_JS = `const b = require('crypto').randomFillSync(Buffer.allocUnsafe(300 * 1024 * 1024))
process.stdout.write('ready\\n')
setInterval(() => { b[Math.floor(Math.random() * b.length)]++ }, 500)
`

type Family = { pid: number; burn: number; hog: number }

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.runIf(onRunner)(`Settings ▸ Processes finds and ends stray agents on a real ${process.platform} runner (1.64.5)`, () => {
  it('lists exactly the stray Claude, Codex and Gemini trees in seconds, never the heavy non-agent one, and Kill ends each tree', async () => {
    // The work folder sits in the checkout: no part of its path may look like an agent, or the non-agent process
    // would be one (macOS' temp folder is random letters, which could spell "mcp").
    const work = path.join(process.cwd(), `tmp-stray-proof-${process.pid}`)
    expect(new RegExp(AGENT_PGREP_PATTERN, 'i').test(work)).toBe(false)
    mkdirSync(work, { recursive: true })
    // The repo is ESM; these stand-ins are CommonJS scripts under it, so say so for everything in this folder.
    writeFileSync(path.join(work, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(path.join(work, 'start.cjs'), START_JS)
    writeFileSync(path.join(work, 'burn.js'), BURN_JS)
    writeFileSync(path.join(work, 'hog.js'), HOG_JS)
    mkdirSync(path.join(work, 'app'), { recursive: true })
    writeFileSync(path.join(work, 'app', 'server.js'), PARENT_JS)
    const families = new Map<string, Family>()
    const everyPid = (): number[] => [...families.values()].flatMap((f) => [f.pid, f.burn, f.hog])
    const start = async (tag: string, args: string[]): Promise<void> => {
      const env = { ...process.env, TP_PROOF_WORK: work, TP_PROOF_TAG: tag }
      let bin = process.execPath
      let argv = [path.join(work, 'start.cjs'), ...args]
      if (process.platform === 'linux' && inServiceUnit()) {
        // A hosted runner runs every step inside a systemd service unit, and a process keeps its unit when its parent
        // dies, so the scan rightly reads these orphans as a service's jobs and leaves them alone. A closed terminal
        // leaves its orphans in a session scope instead, and a transient scope of their own is the same thing; the
        // starter drops back to this user, so Kill can end them.
        bin = 'sudo'
        argv = ['-n', 'systemd-run', '--scope', '--quiet', '--collect', `--uid=${process.getuid?.() ?? 0}`, `--gid=${process.getgid?.() ?? 0}`, '--', 'env', `TP_PROOF_WORK=${work}`, `TP_PROOF_TAG=${tag}`, process.execPath, ...argv]
      }
      await promisify(execFile)(bin, argv, { env, windowsHide: true })
      const file = path.join(work, `${tag}.json`)
      for (let i = 0; i < 300 && !existsSync(file); i++) await sleep(100)
      expect(existsSync(file), `${tag} never got its 300 MB`).toBe(true)
      families.set(tag, JSON.parse(readFileSync(file, 'utf8')) as Family)
    }
    try {
      for (const a of AGENTS) {
        const script = path.join(work, 'node_modules', ...a.script)
        mkdirSync(path.dirname(script), { recursive: true })
        writeFileSync(script, PARENT_JS)
        await start(a.kind, [script, ...a.args])
      }
      await start('heavy', [path.join(work, 'app', 'server.js')])
      const heavy = families.get('heavy') as Family
      // Let the starters' exits settle and the burners show up in a CPU sample.
      await sleep(1_500)

      if (process.platform === 'linux') {
        // What the scan decides from, for the log: each stand-in's parent and its cgroup line.
        const nl = String.fromCharCode(10)
        const rows = [...families.entries()].map(([kind, f]) => {
          try {
            const ppid = Number(readFileSync(`/proc/${f.pid}/stat`, 'utf8').split(') ')[1].split(' ')[1])
            const parent = readFileSync(`/proc/${ppid}/comm`, 'utf8').trim()
            const cg = readFileSync(`/proc/${f.pid}/cgroup`, 'utf8').split(nl)[0]
            return `${kind}: pid ${f.pid} ppid ${ppid} (${parent}) ${cg}`
          } catch (e) {
            return `${kind}: ${String(e)}`
          }
        })
        console.log(`[agent-proof] linux parents: ${rows.join(' | ')}`)
      }
      const at = () => Date.now() + 10 * 60_000
      const started = Date.now()
      const scan = await scanStuckProcesses({ now: at })
      const ms = Date.now() - started
      const listed = scan.processes.map((p) => ({ pid: p.pid, name: p.name, agent: p.agent, owner: p.owner, treeSize: p.treeSize, memMB: Math.round(p.memBytes / MB), cpuPercent: p.cpuPercent, significant: p.significant }))
      console.log(`[agent-proof] ${process.platform}: scan of ${scan.totalProcesses} processes in ${(ms / 1000).toFixed(1)} s; listed ${JSON.stringify(listed)}; warnings ${JSON.stringify(scan.warnings)}; families ${JSON.stringify(Object.fromEntries(families))}`)
      expect(ms).toBeLessThan(30_000)
      expect(ms).toBeLessThan(SCAN_CEILING_MS)
      expect(scan.cutShort).toBeUndefined()
      expect(scan.incomplete).toBeUndefined()
      expect(scan.basic).toBeUndefined()
      // Exactly the three stand-ins, each with its two children, and nothing of the non-agent process.
      expect(scan.processes.map((p) => p.pid).sort((x, y) => x - y)).toEqual(AGENTS.map((a) => (families.get(a.kind) as Family).pid).sort((x, y) => x - y))
      for (const a of AGENTS) {
        const row = scan.processes.find((p) => p.pid === (families.get(a.kind) as Family).pid)
        expect(row).toMatchObject({ category: 'agent', agent: a.kind, owner: 'orphaned', significant: true })
        // The agent and its two children; Windows adds a console host to each child that it starts.
        expect(row?.treeSize).toBeGreaterThanOrEqual(3)
        expect(row?.memBytes).toBeGreaterThanOrEqual(250 * MB)
        expect(row?.cpuPercent).toBeGreaterThanOrEqual(5)
      }
      // The non-agent process is never part of the scan at all: its pid is not even counted.
      expect(JSON.stringify(scan.processes)).not.toContain('server.js')

      // Kill, handed the three agents and the non-agent process: the agents' trees end, the other is refused.
      const created = (await classifyStuckProcesses({ seedPids: [heavy.pid], cpuSampleMs: 0, now: at })).cls.created
      const result = await killStuckProcesses(
        [
          ...scan.processes.map((p) => ({ pid: p.pid, created: p.created })),
          { pid: heavy.pid, created: created.get(heavy.pid) ?? 0 },
        ],
        { scan: { now: at } },
      )
      console.log(`[agent-proof] ${process.platform}: kill ${JSON.stringify(result)}`)
      const agentPids = AGENTS.flatMap((a) => {
        const f = families.get(a.kind) as Family
        return [f.pid, f.burn, f.hog]
      })
      expect(result.failed).toEqual([])
      // Everything of the agents' trees ends: the three stand-ins and their children (and, on Windows, their console hosts).
      expect(result.killed).toEqual(expect.arrayContaining(agentPids))
      expect(result.killed).not.toContain(heavy.pid)
      expect(result.skipped).toHaveLength(1)
      expect(result.skipped[0].pid).toBe(heavy.pid)
      // Windows lists the non-agent orphan as a row the page never shows; elsewhere a bare node orphan is no row.
      expect([NOT_AGENT_KILL_REFUSED, 'still running but no longer listed']).toContain(result.skipped[0].reason)
      for (let i = 0; i < 50 && agentPids.some(alive); i++) await sleep(100)
      expect(agentPids.filter(alive)).toEqual([])
      expect([heavy.pid, heavy.burn, heavy.hog].every(alive)).toBe(true)
    } finally {
      // Whatever failed above, nothing outlives the test.
      for (const pid of everyPid()) {
        try {
          if (pid > 0) process.kill(pid, 'SIGKILL')
        } catch {
          // Already ended.
        }
      }
      await sleep(500)
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }, 180_000)
})

describe.skipIf(onRunner)('Settings ▸ Processes finds and ends stray agents on a real runner (1.64.5), elsewhere', () => {
  it('does not scan this machine', () => {
    expect(onRunner).toBe(false)
  })
})
