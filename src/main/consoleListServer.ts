// The proc host's console-list helper, kept started (Windows; SHELLFLAKE OF-6 root fix).
//
// shellAlone reads a terminal's console with a shipped script run as Node (termpolis-console-list.cjs). Run once per ask,
// every ask paid Termpolis's own cold start as Node and the load of node-pty's native module, in the below-normal proc
// host and beside the git runs it does: 1.4 to 6.2 s from spawn to exit in a 24-launch soak (median 3.2 s), and a run
// that passes CONSOLE_LIST_TIMEOUT_MS is killed and its answer is "cannot tell", which held agent launches at "the
// shell wasn't ready". Here the helper is started before it is needed and asked over its stdin, so an ask costs the
// native call alone.
//
// Runs ONLY in the proc host that serves console asks (procHost.handleProcMessage, for an exec request marked
// `consoleList`; procRouteOf sends those, and only those, to it). Main imports this
// module through procHost but never calls it: with the host down, procClient runs the request itself, as the one-shot.
//
// Two ways to keep it (the P0 probe picks the default):
//  - 'persistent': one helper answers every ask. node-pty's call starts with FreeConsole and throws when that fails;
//    a helper that has answered once has no console of its own left, and a Windows that refuses FreeConsole then fails
//    every later ask. So the first such failure switches this host to 'spare' for good, and that ask is answered once.
//  - 'spare': each helper answers one ask and is let go; the next is started at once, ready for the next ask.
// After CRASH_LIMIT failures in CRASH_WINDOW_MS (a helper that dies, never gets ready, or runs out of time), each ask
// runs the one-shot helper as before ('oneshot', logged once). Between failures, the next start waits a backoff, and an
// ask in that wait runs the one-shot. One ask at a time goes to a helper; the others queue. Each ask still has the
// request's timeout (CONSOLE_LIST_TIMEOUT_MS), counted from its arrival in the host, so a queued ask never outlasts
// procClient's limit for it.

import { spawn as nodeSpawn, type ChildProcess } from 'child_process'
import type { ProcOptions } from './procHost'
import { cpus } from 'os'
import { performance } from 'perf_hooks'

export type ConsoleListMode = 'persistent' | 'spare' | 'oneshot'

/** The mode a host starts in: from the P0 probe on a Windows runner (see the ledger). */
export const CONSOLE_LIST_DEFAULT_MODE: Exclude<ConsoleListMode, 'oneshot'> = 'persistent'
/** Set in the helper's environment to run it kept started (the script's serve mode). */
export const CONSOLE_LIST_SERVE_ENV = 'TERMPOLIS_CONSOLE_LIST_SERVE'
/** The waits before starting a helper again after the 1st, 2nd and later failure in a row. */
export const CONSOLE_LIST_BACKOFF_MS = [250, 1_000, 4_000] as const
export const CONSOLE_LIST_CRASH_LIMIT = 3
export const CONSOLE_LIST_CRASH_WINDOW_MS = 60_000
/** A helper that has not said it is ready this long after its start is ended and counted as a failure. */
export const CONSOLE_LIST_READY_MAX_MS = 20_000

/** What an ask settles with: runExec's shape, so shellAlone reads it as it read the one-shot's. */
export interface ConsoleListOutcome { stdout: string; stderr: string; error?: Error & { killed?: boolean; signal?: string } }

export interface ConsoleListServerDeps {
  spawn?: (bin: string, args: string[], opts: SpawnOpts) => ChildProcess
  /** Today's helper, run once for one ask (runExec). */
  oneShot: (bin: string, args: string[], opts: ProcOptions) => Promise<ConsoleListOutcome>
  now?: () => number
  log?: (msg: string) => void
  mode?: Exclude<ConsoleListMode, 'oneshot'>
  /** OF6E-DIAG arm A (never for main): the helper's flush line for an answer, when it arrives. */
  of6OnW?: (w: Record<string, number>) => void
  /** OF6F-DIAG (never for main): each kept helper spawned, with the time just before its spawn call. */
  of6OnSpawn?: (child: ChildProcess, s0: number) => void
}

interface Helper {
  child: ChildProcess
  key: string
  startedAt: number
  ready: boolean
  /** Settled when the helper says it is ready (true) or goes (false). */
  readyP: Promise<boolean>
  answered: number
  /** Let go by this server (stdin ended or killed): its exit is no failure. */
  released: boolean
  gone: boolean
  lines: Map<number, (line: { error?: string; self?: number; list?: unknown }, arr?: number, pre?: number) => void>
  onGone: Set<() => void>
}

interface Ask { bin: string; args: string[]; opts: ProcOptions; deadline: number; resolve: (o: ConsoleListOutcome) => void; t?: Record<string, number> }

const failed = (message: string, extra: { killed?: boolean; signal?: string } = {}): ConsoleListOutcome =>
  ({ stdout: '', stderr: '', error: Object.assign(new Error(message), extra) })

export interface ConsoleListServer {
  /** An exec request for the one-shot helper: args [script, pid, node-pty lib]. */
  ask(bin: string, args: string[], opts: ProcOptions): Promise<ConsoleListOutcome>
  /** Starts a helper ahead of the first ask (primeShellAlone); settles when it is ready or cannot be. */
  prime(bin: string, args: string[], opts: ProcOptions): Promise<boolean>
  mode(): ConsoleListMode
  /** The helper's pid, or null (tests and diagnostics). */
  helperPid(): number | null
  dispose(): void
}

type SpawnOpts = { env?: NodeJS.ProcessEnv; windowsHide: boolean; stdio: ['pipe', 'pipe', 'ignore'] }

/** The helper, started kept running. Only in the proc host: main never makes a console-list server. */
function spawnKeptHelper(bin: string, args: string[], opts: SpawnOpts): ChildProcess {
  return nodeSpawn(bin, args, opts)
}

export function createConsoleListServer(deps: ConsoleListServerDeps): ConsoleListServer {
  const spawnFn = deps.spawn ?? spawnKeptHelper
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((m: string) => console.warn(m))
  let mode: ConsoleListMode = deps.mode ?? CONSOLE_LIST_DEFAULT_MODE
  let helper: Helper | null = null
  let seq = 0
  const failures: number[] = []
  let inARow = 0
  let nextStartAt = 0
  const queue: Ask[] = []
  let busy = false
  let disposed = false

  // One kept helper per program, script and node-pty folder; an ask for another starts another.
  const keyOf = (bin: string, args: string[]): string => JSON.stringify([bin, args[0], args[2]])

  function fail(): void {
    const t = now()
    failures.push(t)
    while (failures.length > 0 && t - failures[0] > CONSOLE_LIST_CRASH_WINDOW_MS) failures.shift()
    inARow++
    nextStartAt = t + CONSOLE_LIST_BACKOFF_MS[Math.min(inARow, CONSOLE_LIST_BACKOFF_MS.length) - 1]
    if (failures.length >= CONSOLE_LIST_CRASH_LIMIT && mode !== 'oneshot') {
      mode = 'oneshot'
      // Logged once: mode never leaves 'oneshot'.
      log(`[console list] the kept helper failed ${failures.length} times in ${CONSOLE_LIST_CRASH_WINDOW_MS / 1000} s; each ask now runs the helper once`)
    }
  }

  function release(h: Helper, kill = false): void {
    h.released = true
    if (helper === h) helper = null
    try { if (kill) h.child.kill(); else h.child.stdin?.end() } catch { /* already gone */ }
  }

  function start(bin: string, args: string[], opts: ProcOptions): Helper | null {
    if (disposed || mode === 'oneshot' || now() < nextStartAt) return null
    let child: ChildProcess
    const of6s0 = Date.now()
    try {
      child = spawnFn(bin, [args[0], args[2]], { env: { ...(opts.env ?? process.env), [CONSOLE_LIST_SERVE_ENV]: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      fail()
      return null
    }
    deps.of6OnSpawn?.(child, of6s0)
    let readyRes!: (v: boolean) => void
    const h: Helper = {
      child, key: keyOf(bin, args), startedAt: now(), ready: false, answered: 0, released: false, gone: false,
      readyP: new Promise<boolean>((r) => { readyRes = r }), lines: new Map(), onGone: new Set(),
    }
    // Cleared when it is ready and when it goes, so it fires only for a helper still starting.
    const readyTimer = setTimeout(() => { fail(); release(h, true) }, CONSOLE_LIST_READY_MAX_MS)
    readyTimer.unref?.()
    let buf = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      const arr = Date.now()
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const raw = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let line: { ready?: boolean; seq?: number; error?: string; self?: number; list?: unknown }
        const pre = Date.now()
        try { line = JSON.parse(raw) } catch { continue }
        const wl = line as unknown as Record<string, number>
        if (wl.w === 1 && typeof wl.seq === 'number') {
          deps.of6OnW?.({ seq: wl.seq, hw: wl.hw, wl0: wl.wl0, wl1: wl.wl1, wq: wl.wq, pt: wl.pt, tk: wl.tk, warr: arr, wpre: pre })
          continue
        }
        if (line.ready === true && !h.ready) {
          h.ready = true
          clearTimeout(readyTimer)
          readyRes(true)
        } else if (typeof line.seq === 'number') {
          const cb = h.lines.get(line.seq)
          h.lines.delete(line.seq)
          cb?.(line, arr, pre)
        }
      }
    })
    child.stdin?.on('error', () => undefined)
    const gone = (): void => {
      if (h.gone) return
      h.gone = true
      clearTimeout(readyTimer)
      if (helper === h) helper = null
      // An exit this server did not ask for is a failure: a crash, a close of the console it was reading, a kill.
      if (!h.released) fail()
      readyRes(false)
      for (const cb of h.onGone) cb()
    }
    child.on('exit', gone)
    child.on('error', gone)
    helper = h
    return h
  }

  /** The helper for this request: the running one, or one started now; null when none may start. */
  function helperFor(bin: string, args: string[], opts: ProcOptions): Helper | null {
    const key = keyOf(bin, args)
    if (helper && helper.key !== key) release(helper)
    return helper ?? start(bin, args, opts)
  }

  async function serve(a: Ask): Promise<ConsoleListOutcome> {
    const pid = Number(a.args[1])
    const timeout = a.opts.timeout ?? 5_000
    // OF6C-DIAG (never for main): serve = taken off the queue, ready = helper ready, written = line written, answer = its line read back.
    const dt: Record<string, number> = (a.t = { serve: Date.now() })
    const h = helperFor(a.bin, a.args, a.opts)
    if (!h) return deps.oneShot(a.bin, a.args, a.opts)
    const t0 = now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const outOfTime = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), Math.max(0, a.deadline - t0)) })
    try {
      // A helper still starting is waited for within the ask's own time; it is not ended for being slow to start
      // (CONSOLE_LIST_READY_MAX_MS ends it), so the next ask finds it ready.
      const ready = await Promise.race([h.readyP, outOfTime])
      if (ready === 'timeout') return failed(`console list timed out after ${timeout} ms`, { killed: true, signal: 'SIGTERM' })
      if (!ready) return failed('console-list helper exited before it was ready')
      const id = ++seq
      dt.seq = id
      // OF6E-DIAG arm A: host loop (ELU), host process CPU and whole-machine CPU over [written, answer]; no timer is armed.
      let of6s0: { e: ReturnType<typeof performance.eventLoopUtilization>; c: NodeJS.CpuUsage; s: { idle: number; tot: number; n: number } } | undefined
      let onGone!: () => void
      dt.ready = Date.now()
      const answer = new Promise<{ error?: string; self?: number; list?: unknown } | 'gone'>((r) => {
        h.lines.set(id, (line, arr, pre) => {
          dt.answer = Date.now()
          if (arr !== undefined) { dt.arr = arr; dt.pre = pre as number }
          const l = line as unknown as { hr?: number; hd?: number }
          if (l.hr !== undefined) { dt.hr = l.hr; dt.hd = l.hd as number }
          if (of6s0) {
            try {
              const e = performance.eventLoopUtilization(of6s0.e)
              const c = process.cpuUsage(of6s0.c)
              const s = of6Sys()
              dt.eidle = Math.round(e.idle)
              dt.eact = Math.round(e.active)
              dt.hcpu = Math.round((c.user + c.system) / 1000)
              const ct = process.cpuUsage()
              dt.hcpuT = Math.round((ct.user + ct.system) / 1000) // (a) A/B: this host's total CPU since it started, ms
              const tot = s.tot - of6s0.s.tot
              dt.sysbusy = tot > 0 ? Math.round(1000 * (1 - (s.idle - of6s0.s.idle) / tot)) : -1
              dt.syswin = Math.round(tot / Math.max(1, s.n))
              dt.sysn = s.n
            } catch { dt.snaperr = 1 }
            dt.snapc = Date.now() - dt.answer
          }
          r(line)
        })
        onGone = () => r('gone')
        h.onGone.add(onGone)
      })
      // OF6E-DIAG arm A: the window's start snapshot is taken BEFORE the write, so its cost lands in ready->written, not in the helper time.
      const of6c0 = Date.now()
      try { of6s0 = { e: performance.eventLoopUtilization(), c: process.cpuUsage(), s: of6Sys() } } catch { dt.snaperr = 1 }
      dt.snap0 = Date.now() - of6c0
      try {
        h.child.stdin!.write(`${id} ${pid}\n`)
        dt.written = Date.now()
      } catch {
        h.lines.delete(id)
        h.onGone.delete(onGone)
        release(h, true)
        fail()
        return failed('console-list helper could not be asked')
      }
      const got = await Promise.race([answer, outOfTime])
      h.lines.delete(id)
      h.onGone.delete(onGone)
      if (got === 'timeout') {
        // Killed as the one-shot was at its timeout; the next ask starts another.
        release(h, true)
        fail()
        return failed(`console list timed out after ${now() - t0} ms`, { killed: true, signal: 'SIGTERM' })
      }
      if (got === 'gone') return failed('console-list helper exited with the ask in flight')
      inARow = 0
      if (got.error !== undefined) {
        if (/FreeConsole failed/.test(got.error) && h.answered > 0 && mode === 'persistent') {
          // This Windows will not let a helper read a second console: one ask per helper from now on.
          mode = 'spare'
          // Logged once: mode never goes back to 'persistent'.
          log('[console list] a kept helper cannot read a second console here (FreeConsole failed); one helper per ask from now on')
          release(h)
          prestart(a)
          return deps.oneShot(a.bin, a.args, a.opts)
        }
        h.answered++
        if (mode === 'spare') { release(h); prestart(a) }
        return failed(got.error)
      }
      h.answered++
      if (mode === 'spare') { release(h); prestart(a) }
      return { stdout: JSON.stringify({ self: got.self, list: got.list }), stderr: '' }
    } finally {
      clearTimeout(timer)
    }
  }

  /** 'spare': the next helper starts as soon as this one is let go, so the next ask finds it ready. */
  function prestart(a: Ask): void {
    if (mode === 'spare' && !helper) start(a.bin, a.args, a.opts)
  }

  function pump(): void {
    if (busy || queue.length === 0) return
    busy = true
    const a = queue.shift()!
    void serve(a).then((o) => a.resolve(a.t ? Object.assign(o, { t: a.t }) : o), (e) => a.resolve(failed(String((e as Error)?.message ?? e)))).finally(() => {
      busy = false
      pump()
    })
  }

  return {
    ask(bin, args, opts) {
      if (disposed) return deps.oneShot(bin, args, opts)
      return new Promise<ConsoleListOutcome>((resolve) => {
        queue.push({ bin, args, opts, deadline: now() + (opts.timeout ?? 5_000), resolve })
        pump()
      })
    },
    async prime(bin, args, opts) {
      const h = helperFor(bin, args, opts)
      return h ? h.readyP : false
    },
    mode: () => mode,
    helperPid: () => helper?.child.pid ?? null,
    dispose() {
      disposed = true
      if (helper) release(helper)
    },
  }
}

/** OF6E-DIAG arm A (never for main): summed CPU times over every logical CPU (ms). */
function of6Sys(): { idle: number; tot: number; n: number } {
  const cs = cpus()
  let idle = 0
  let tot = 0
  for (const c of cs) {
    const t = c.times
    idle += t.idle
    tot += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, tot, n: cs.length }
}
