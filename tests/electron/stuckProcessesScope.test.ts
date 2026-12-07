/**
 * Settings ▸ Processes, 1.64.5: a scan always ends within SCAN_CEILING_MS, asks the OS only about Claude Code, Codex
 * and Gemini CLI process families (never the whole machine), and lists only STRAY agent processes, the ones that use
 * significant memory or CPU first.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  agentSeedFilter,
  classifyProcesses,
  killStuckProcesses,
  parseWindowsProcesses,
  scanStuckProcesses,
  stuckScanOf,
  takeProcessSnapshot,
  windowsScanScript,
  AGENT_PGREP_PATTERN,
  CEILING_WARNING,
  IMPACT_CPU_PERCENT,
  IMPACT_MEM_BYTES,
  ROW_LIST_MARKER,
  SCAN_CEILING_MS,
  SIDE_TIMEOUT_MS,
  type ProcRecord,
  type ProcSnapshot,
  type StuckRunner,
} from '../../src/main/stuckProcesses'
import { SCAN_CEILING_MS as PANEL_CEILING_MS, SCAN_WATCHDOG_MS } from '../../src/renderer/src/lib/processFormat'
import type { ProcOutcome } from '../../src/main/procClient'
import type { ProcOptions } from '../../src/main/procHost'

const NOW = Date.UTC(2026, 8, 25, 12)
const MIN = 60_000
const MB = 1024 * 1024
const SELF = 100
const GB = String.raw`C:\Program Files\Git\usr\bin`
const PORTS_UNKNOWN = 'Could not read which processes are listening on ports, so nothing was marked stuck.'
const MSYS_UNKNOWN = 'Could not confirm which Git Bash processes lost their parent, so none of those were marked orphaned.'
const ENV = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' }

type Call = { bin: string; args: string[]; opts?: ProcOptions; signal?: AbortSignal }
const isList = (bin: string): boolean => bin.toLowerCase().endsWith('powershell.exe')
const never = (): Promise<ProcOutcome> => new Promise<ProcOutcome>(() => {})

function rowsOut(rows: object[]): string {
  return `${JSON.stringify(rows)}\r\nTERMPOLIS-END {"end":${rows.length},"e":0}\r\n`
}

const WIN_BASE = [
  { i: 10, p: 5, n: 'explorer.exe', c: 'C:\\Windows\\Explorer.EXE', t: NOW - 600 * MIN, x: 1 },
  { i: SELF, p: 10, n: 'Termpolis.exe', c: 'Termpolis.exe', t: NOW - 120 * MIN, x: 1 },
]

/** Settles `p` while fake time moves `ms` forward. */
async function within<T>(p: Promise<T>, ms: number): Promise<{ done: boolean; value?: T; error?: unknown }> {
  const out: { done: boolean; value?: T; error?: unknown } = { done: false }
  p.then(
    (v) => Object.assign(out, { done: true, value: v }),
    (e) => Object.assign(out, { done: true, error: e }),
  )
  await vi.advanceTimersByTimeAsync(ms)
  return out
}

describe('a scan always ends within SCAN_CEILING_MS (1.64.5)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is one minute, the same minute the panel waits on before its own watchdog', () => {
    expect(SCAN_CEILING_MS).toBe(60_000)
    expect(PANEL_CEILING_MS).toBe(SCAN_CEILING_MS)
    expect(SCAN_WATCHDOG_MS).toBeGreaterThan(SCAN_CEILING_MS)
  })

  it('Windows: a PowerShell and a netstat that never answer end at the ceiling with an error that says to try again', async () => {
    vi.useFakeTimers({ now: NOW })
    const calls: Call[] = []
    const runner: StuckRunner = (bin, args, opts, signal) => {
      calls.push({ bin, args, opts, signal })
      return never()
    }
    const r = await within(scanStuckProcesses({ platform: 'win32', env: ENV, selfPid: SELF, runner }), SCAN_CEILING_MS)
    expect(r.done).toBe(true)
    expect(String(r.error)).toMatch(/60-second limit.*Press Scan to try again/)
    // Every command was given a deadline inside the ceiling and a signal, and the signal was used to end it.
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const c of calls) {
      expect(c.opts?.timeout).toBeGreaterThan(0)
      expect(c.opts?.timeout).toBeLessThanOrEqual(SCAN_CEILING_MS)
      expect(c.signal?.aborted).toBe(true)
    }
  })

  it('POSIX: a pgrep that never answers ends at the ceiling too', async () => {
    vi.useFakeTimers({ now: NOW })
    for (const platform of ['linux', 'darwin'] as const) {
      const r = await within(scanStuckProcesses({ platform, selfPid: SELF, runner: () => never() }), SCAN_CEILING_MS)
      expect(r.done).toBe(true)
      expect(String(r.error)).toMatch(/60-second limit.*Press Scan to try again/)
    }
  })

  it('the proc host exiting mid-call reads as a failed scan, never a hang', async () => {
    const runner: StuckRunner = async () => {
      throw new Error('The proc host exited (code 3)')
    }
    await expect(scanStuckProcesses({ platform: 'win32', env: ENV, selfPid: SELF, runner })).rejects.toThrow(
      'Could not list processes: The proc host exited (code 3)',
    )
    await expect(scanStuckProcesses({ platform: 'linux', selfPid: SELF, runner })).rejects.toThrow('The proc host exited (code 3)')
  })

  it('a netstat that never answers costs at most SIDE_TIMEOUT_MS and only the port table', async () => {
    vi.useFakeTimers({ now: NOW })
    const list = rowsOut(WIN_BASE)
    const runner: StuckRunner = async (bin) => (isList(bin) ? { stdout: list, stderr: '' } : never())
    const r = await within(takeProcessSnapshot({ platform: 'win32', env: ENV, selfPid: SELF, runner }), SIDE_TIMEOUT_MS + 2_000)
    expect(r.done).toBe(true)
    expect((r.value as ProcSnapshot).listening).toBeNull()
    expect((r.value as ProcSnapshot).warnings).toEqual([PORTS_UNKNOWN])
  })

  it("a Git Bash ps.exe that never answers costs at most SIDE_TIMEOUT_MS and only the Git Bash parents", async () => {
    vi.useFakeTimers({ now: NOW })
    const list = rowsOut([...WIN_BASE, { i: 302, p: 301, n: 'bash.exe', c: `"${GB}\\bash.exe" -c claude-statusline`, t: NOW - 20 * MIN, x: 1 }])
    const runner: StuckRunner = async (bin) => (isList(bin) ? { stdout: list, stderr: '' } : bin.endsWith('ps.exe') ? never() : { stdout: '', stderr: '' })
    const r = await within(takeProcessSnapshot({ platform: 'win32', env: ENV, selfPid: SELF, runner }), SIDE_TIMEOUT_MS + 2_000)
    expect(r.done).toBe(true)
    expect((r.value as ProcSnapshot).warnings).toEqual([MSYS_UNKNOWN])
  })

  it('a list that answers late keeps what it found and says the scan stopped at the ceiling', async () => {
    vi.useFakeTimers({ now: NOW })
    const list = rowsOut([...WIN_BASE, { i: 302, p: 301, n: 'bash.exe', c: `"${GB}\\bash.exe" -c claude-statusline`, t: NOW - 20 * MIN, x: 1 }])
    const runner: StuckRunner = (bin) =>
      isList(bin)
        ? new Promise((resolve) => setTimeout(() => resolve({ stdout: list, stderr: '' }), 50_000))
        : bin.endsWith('ps.exe')
          ? never()
          : Promise.resolve({ stdout: '', stderr: '' })
    const r = await within(scanStuckProcesses({ platform: 'win32', env: ENV, selfPid: SELF, runner }), SCAN_CEILING_MS)
    expect(r.done).toBe(true)
    expect(r.value).toMatchObject({ cutShort: true })
    expect((r.value as { warnings: string[] }).warnings).toContain(CEILING_WARNING)
  })
})

describe('the query is scoped to agent process families at the source (1.64.5)', () => {
  it('Windows: WMI is asked only for Termpolis itself and agent names and command lines', () => {
    expect(agentSeedFilter(SELF)).toBe(
      `ProcessId=${SELF} OR Name LIKE 'claude%' OR Name LIKE 'codex%' OR Name LIKE 'gemini%' OR Name LIKE 'agy%' OR ` +
        "CommandLine LIKE '%claude%' OR CommandLine LIKE '%codex%' OR CommandLine LIKE '%gemini%' OR CommandLine LIKE '%mcp%' OR " +
        "CommandLine LIKE '%modelcontextprotocol%'",
    )
    const s = windowsScanScript(0, SELF)
    // Inside a PowerShell single-quoted string, a quote is doubled.
    expect(s).toContain(`'${agentSeedFilter(SELF).replace(/'/g, "''")}'`)
    expect(s).toContain('Get-CimInstance Win32_Process -Filter')
    // Never an unfiltered sweep of every process on the machine.
    expect(s).not.toMatch(/Get-CimInstance Win32_Process(?! -Filter)/)
    expect(s).not.toMatch(/Get-WmiObject|Win32_PerfFormatted/)
    const gp = [...s.matchAll(/Get-Process\b(.{0,7})/g)].map((m) => m[1])
    expect(gp.length).toBeGreaterThan(0)
    for (const tail of gp) expect(tail).toMatch(/^ -(Id|Name) /)
    // Families: children by parent pid, parents by pid.
    expect(s).toContain("'ParentProcessId=' + ")
    expect(s).toContain("'ProcessId=' + ")
    // CPU over a short interval.
    expect(s).toContain('Start-Sleep -Milliseconds 1500')
    expect(s).not.toContain('"')
  })

  it('Windows: a kill re-check asks for its targets by pid only, with no CPU sample', async () => {
    const calls: Call[] = []
    const runner: StuckRunner = async (bin, args) => {
      calls.push({ bin, args })
      return { stdout: isList(bin) ? rowsOut(WIN_BASE) : '', stderr: '' }
    }
    const out = await killStuckProcesses([{ pid: 777, created: NOW }], {
      platform: 'win32',
      kill: () => {
        throw new Error('nothing may be ended')
      },
      scan: { platform: 'win32', env: ENV, selfPid: SELF, runner },
    })
    expect(out.skipped).toEqual([{ pid: 777, reason: 'already exited' }])
    const script = calls.find((c) => isList(c.bin))?.args[3] ?? ''
    expect(agentSeedFilter(SELF, [777])).toBe(`ProcessId=${SELF} OR ProcessId=777`)
    expect(script).toContain(`'ProcessId=${SELF} OR ProcessId=777'`)
    expect(script).not.toContain('LIKE')
    expect(script).not.toContain('Start-Sleep -Milliseconds')
  })

  it('reads CPU% from the two samples PowerShell took (q: 100 ns ticks over w ms)', () => {
    const out = parseWindowsProcesses(
      [ROW_LIST_MARKER, JSON.stringify({ i: 5, p: 1, n: 'node.exe', q: 15_000_000, w: 1500 }), JSON.stringify({ i: 6, p: 1, n: 'node.exe' })].join('\n'),
    )
    expect(out.map((p) => p.cpuPercent)).toEqual([100, undefined])
  })

  describe('POSIX', () => {
    type Row = { pid: number; ppid: number; rss: number; comm: string; args: string; etime?: string }
    const TABLE: Row[] = [
      { pid: 1, ppid: 0, rss: 1000, comm: 'systemd', args: '/sbin/init' },
      { pid: SELF, ppid: 1, rss: 1000, comm: 'termpolis', args: '/opt/Termpolis/termpolis' },
      // An orphaned Claude MCP server and the heavy child it left behind.
      { pid: 200, ppid: 1, rss: 50 * 1024, comm: 'node', args: 'node /home/u/.claude/mcp/server.js' },
      { pid: 201, ppid: 200, rss: 300 * 1024, comm: 'node', args: 'node worker.js' },
      // Heavy, but nothing to do with an agent.
      { pid: 300, ppid: 1, rss: 900 * 1024, comm: 'node', args: 'node server.js --port 3000' },
      { pid: 400, ppid: 1, rss: 2000 * 1024, comm: 'chrome', args: '/opt/google/chrome/chrome' },
      { pid: 500, ppid: 1, rss: 2000 * 1024, comm: 'code', args: '/usr/share/code/code' },
      // An orphaned git: a row the classifier lists as leftover, but not an agent's.
      { pid: 310, ppid: 1, rss: 400 * 1024, comm: 'git', args: 'git fetch origin' },
    ]

    /** A fake OS that answers pgrep and `ps -p` from TABLE, and fails anything that would list every process. */
    function posixOs(calls: Call[], clock: () => number): StuckRunner {
      return async (bin, args) => {
        calls.push({ bin, args })
        if (bin.endsWith('pgrep')) {
          let hits: Row[]
          if (args[0] === '-P') {
            const parents = new Set(args[1].split(',').map(Number))
            hits = TABLE.filter((r) => parents.has(r.ppid))
          } else {
            expect(args.slice(0, 2)).toEqual(['-f', '-i'])
            const re = new RegExp(args[2], 'i')
            hits = TABLE.filter((r) => re.test(r.args))
          }
          return hits.length
            ? { stdout: hits.map((r) => `${r.pid}\n`).join(''), stderr: '' }
            : { stdout: '', stderr: '', error: { message: 'exit 1', code: 1 } }
        }
        if (bin.endsWith('ps')) {
          expect(args).not.toContain('-A')
          expect(args).not.toContain('-e')
          const want = new Set(args[args.indexOf('-p') + 1].split(',').map(Number))
          const rows = TABLE.filter((r) => want.has(r.pid))
          const fmt = args[args.indexOf('-o') + 1]
          if (fmt === 'pid=,args=') return { stdout: rows.map((r) => `${r.pid} ${r.args}`).join('\n'), stderr: '' }
          if (fmt === 'pid=,time=') return { stdout: rows.map((r) => `${r.pid} 0:0${r.pid === 201 && clock() > NOW ? '3.00' : '1.00'}`).join('\n'), stderr: '' }
          return { stdout: rows.map((r) => `${r.pid} ${r.ppid} 1000 S ${r.etime ?? '01:00:00'} 00:01 ${r.rss} ${r.comm}`).join('\n'), stderr: '' }
        }
        if (bin === '/bin/launchctl') return { stdout: '', stderr: '' }
        return { stdout: '', stderr: '' }
      }
    }

    it('seeds from pgrep on agent command lines, then reads only those families by pid', async () => {
      for (const platform of ['linux', 'darwin'] as const) {
        const calls: Call[] = []
        let clock = NOW
        const out = await takeProcessSnapshot({
          platform,
          selfPid: SELF,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms
          },
          readFile: async (file) => {
            const m = /^\/proc\/(\d+)\/stat$/.exec(file)
            if (!m) return '0::/user.slice'
            // utime+stime: 201 burns 150 ticks (1.5 s) over the 1.5 s sample, the others nothing.
            const ticks = Number(m[1]) === 201 && clock > NOW ? 250 : 100
            return `${m[1]} (node) S 1 1 1 0 -1 0 0 0 0 0 ${ticks} 0 0 0 20 0 1 0`
          },
          runner: posixOs(calls, () => clock),
        })
        expect(calls[0].bin).toMatch(/pgrep$/)
        expect(calls[0].args).toEqual(['-f', '-i', AGENT_PGREP_PATTERN])
        const asked = calls.filter((c) => c.bin.endsWith('ps')).flatMap((c) => c.args[c.args.indexOf('-p') + 1].split(',').map(Number))
        expect(asked).not.toContain(300)
        expect(asked).not.toContain(400)
        expect(asked).not.toContain(500)
        expect(out.procs.map((p) => p.pid).sort((a, b) => a - b)).toEqual([1, SELF, 200, 201])
        const cpu = new Map(out.procs.map((p) => [p.pid, p.cpuPercent]))
        expect(cpu.get(201)).toBeCloseTo(platform === 'linux' ? 100 : 133.3, 0)
        expect(cpu.get(200)).toBe(0)
      }
    })

    it('scans to a list with only the agent orphan, and none of the heavy non-agent processes', async () => {
      let clock = NOW
      const scan = await scanStuckProcesses({
        platform: 'linux',
        selfPid: SELF,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms
        },
        readFile: async () => '0::/user.slice',
        runner: posixOs([], () => clock),
      })
      expect(scan.processes.map((p) => p.pid)).toEqual([200])
      expect(scan.processes[0]).toMatchObject({ owner: 'orphaned', significant: true, memBytes: 350 * MB, treeSize: 2 })
    })

    it('Kill ends the whole agent tree, and refuses a heavy non-agent orphan even when its pid is asked for', async () => {
      const ended: number[] = []
      let clock = NOW
      const dead = new Set<number>()
      const runner = posixOs([], () => clock)
      const out = await killStuckProcesses(
        [
          { pid: 200, created: NOW - 60 * MIN },
          { pid: 310, created: NOW - 60 * MIN },
        ],
        {
          platform: 'linux',
          kill: (pid, sig) => {
            if (sig !== 'SIGTERM') return
            ended.push(pid)
            dead.add(pid)
          },
          alive: (pid) => !dead.has(pid),
          wait: async () => {},
          scan: {
            platform: 'linux',
            selfPid: SELF,
            now: () => clock,
            sleep: async (ms) => {
              clock += ms
            },
            readFile: async () => '0::/user.slice',
            runner,
          },
        },
      )
      expect(out.skipped).toEqual([{ pid: 310, reason: 'not an agent process' }])
      expect(ended.sort((a, b) => a - b)).toEqual([200, 201])
      expect(out.killed.sort((a, b) => a - b)).toEqual([200, 201])
    })
  })
})

describe('only stray agent processes are listed, the ones that free the most first (1.64.5)', () => {
  function proc(pid: number, over: Partial<ProcRecord> = {}): ProcRecord {
    return { pid, ppid: 0, name: 'node', cmd: '', created: NOW - 90 * MIN, cpuSec: 0, memBytes: 0, suspended: false, scope: 1, ...over }
  }
  const CLAUDE = 'node C:\\Users\\Dev\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js'
  const procs: ProcRecord[] = [
    proc(10, { name: 'explorer', ppid: 5, cmd: 'C:\\Windows\\Explorer.EXE', created: NOW - 600 * MIN }),
    proc(SELF, { name: 'termpolis', ppid: 10, cmd: 'Termpolis.exe', created: NOW - 120 * MIN }),
    // A headless Claude whose parent is gone, holding 300 MB.
    proc(200, { ppid: 199, cmd: `${CLAUDE} -p fix the bug`, memBytes: 300 * MB, cpuPercent: 0 }),
    // A small orphaned MCP server from a Claude session.
    proc(210, { ppid: 209, cmd: 'node C:\\Users\\Dev\\.claude\\mcp\\server.js', memBytes: 20 * MB, cpuPercent: 0.5 }),
    // A Codex MCP server spinning a core.
    proc(240, { ppid: 239, cmd: 'node C:\\tools\\codex\\mcp.js', memBytes: 10 * MB, cpuPercent: 40 }),
    // Heavy orphans that are not agents: never listed.
    proc(220, { ppid: 219, cmd: 'node C:\\work\\app\\server.js', memBytes: 900 * MB, cpuPercent: 80 }),
    proc(230, { name: 'chrome', ppid: 229, cmd: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"', memBytes: 2000 * MB }),
    proc(231, { name: 'code', ppid: 229, cmd: '"C:\\Users\\Dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe"', memBytes: 2000 * MB }),
    // A heavy headless Claude that Termpolis itself runs: not stray.
    proc(250, { ppid: SELF, cmd: `${CLAUDE} -p review`, memBytes: 500 * MB, created: NOW - 60 * MIN }),
  ]
  const snap: ProcSnapshot = { procs, listening: new Map(), takenAt: NOW, platform: 'win32', warnings: [], msysParents: new Map() }

  it('lists the stray agent rows with what ending each frees, significant first, then by impact', () => {
    const scan = stuckScanOf(snap, classifyProcesses(snap, { selfPid: SELF, homeDir: 'C:\\Users\\Dev' }))
    expect(scan.processes.map((p) => [p.pid, p.significant, p.cpuPercent])).toEqual([
      [240, true, 40],
      [200, true, 0],
      [210, false, 0.5],
    ])
    expect(scan.processes.every((p) => p.owner === 'orphaned')).toBe(true)
  })

  it('thresholds: 200 MB of memory or 5% of one core', () => {
    expect(IMPACT_MEM_BYTES).toBe(200 * MB)
    expect(IMPACT_CPU_PERCENT).toBe(5)
  })
})
