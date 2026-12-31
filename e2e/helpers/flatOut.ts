import { execFile } from 'child_process'

export interface Process { parent: number; cpu: number; name: string }
export interface Found { pid: number; ours: boolean; seconds: number; text: string }

/** The least of one processor that counts as flat out: a busy computer does not give even a program that never rests all of one. */
const SHARE = 0.6
const EVERY_MS = 10_000

/** ps's processor time so far: [[dd-]hh:]mm:ss[.cc]. */
export function seconds(time: string): number {
  const [days, rest] = time.includes('-') ? time.split('-') : ['0', time]
  return rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days) * 86_400
}

/** `ps -A -o pid=,ppid=,time=,comm=`. */
export function parsePs(out: string): Map<number, Process> {
  const all = new Map<number, Process>()
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.+)$/.exec(line)
    if (m) all.set(Number(m[1]), { parent: Number(m[2]), cpu: seconds(m[3]), name: m[4].trim().split('/').pop()! })
  }
  return all
}

/** Finds the programs outside the app that never rest, and says which of them the app started. */
export class FlatOut {
  private last = new Map<number, Process>()
  private lastAt = 0
  /** Everything the app was ever seen to have started, for a program outlives its shell; and the way to it as first seen. */
  private readonly started = new Map<number, string>()
  private readonly running = new Map<number, { from: number; cpu: number }>()
  private readonly kept = new Map<number, Found>()

  constructor(private readonly forMs = 120_000) {}

  sample(at: number, ps: string, app: number[]): void {
    const now = parsePs(ps)
    const within = new Set(app)
    for (const [pid, p] of now) {
      if (within.has(pid)) continue
      const was = this.last.get(pid)
      if (!was || p.cpu < was.cpu) {
        this.running.delete(pid)
        this.started.delete(pid)
      }
      const way = this.way(pid, now, within)
      if (way && !this.started.has(pid)) this.started.set(pid, way)
      if (!was || p.cpu < was.cpu) continue
      if ((p.cpu - was.cpu) * 1000 < SHARE * (at - this.lastAt)) { this.running.delete(pid); continue }
      const run = this.running.get(pid) ?? { from: this.lastAt, cpu: was.cpu }
      this.running.set(pid, run)
      const ms = at - run.from
      if (ms < this.forMs) continue
      const ours = this.started.get(pid)
      const share = Math.round(100_000 * (p.cpu - run.cpu) / ms)
      this.kept.set(pid, { pid, ours: ours !== undefined, seconds: Math.round(ms / 1000), text: `${ours ?? `${p.name} (${pid})`}, used ${share}% of one processor for ${Math.round(ms / 1000)} s` })
    }
    this.last = now
    this.lastAt = at
  }

  found(): Found[] {
    return [...this.kept.values()]
  }

  /** From a program up to the app; undefined when it does not lead there. */
  private way(pid: number, all: Map<number, Process>, app: Set<number>): string | undefined {
    const steps: string[] = []
    for (let p = pid; all.has(p) && steps.length < 20; p = all.get(p)!.parent) {
      steps.push(`${all.get(p)!.name} (${p})`)
      if (app.has(p)) return steps.join(', started by ')
    }
    return undefined
  }
}

/** Watches with `ps` on a CI runner that has it: a rented machine, never a person's own and never Windows. Program names only. */
export function watchFlatOut(app: () => number[]): FlatOut {
  const flat = new FlatOut()
  if (!process.env.CI || process.platform === 'win32') return flat
  let asking = false
  setInterval(() => {
    if (asking || app().length === 0) return
    asking = true
    execFile('ps', ['-A', '-o', 'pid=,ppid=,time=,comm='], { maxBuffer: 4 << 20 }, (error, out) => {
      asking = false
      if (!error) flat.sample(Date.now(), out, app())
    })
  }, EVERY_MS).unref()
  return flat
}
