// Main's side of the git watch host (watchHost.ts). It stands where the git watcher registry stood: the cwd table
// (createCwdWatchTable) calls add(root) and remove(root) on it, in the order it applies them, and it posts each to
// the host. Nothing here opens or closes an OS watch: on macOS each close rebuilds the process's FSEvents stream on
// the thread that closes it, and main is the thread that echoes every keystroke.
//
// Main is the source of truth for which roots are held: `refs` counts them as the table gives and takes them back.
// The host is told about each change, and its registry keeps the same counts.
//
// Start. The host is forked on the first add, not at app start (a session with no repository never starts it).
// Until it says ready, what main sends waits here, in order, and goes as soon as it does: first the governor's pause
// if one is on, then every add and remove in the order they came.
//
// A host that exits. Its watches are gone with it; main keeps its counts. It is forked again at once (if any root is
// held, otherwise on the next add), and the new host is given every held root again (add, once per ref) before what
// came in the meantime. When it is ready, main tells the renderer every held root may have changed: an edit made
// while no host was watching would otherwise not be seen until the renderer's 15 s poll. A root held when the host
// exited that is let go before the new host is ready and taken back after it (a pane whose cwd changes spelling, a
// remount) missed that ready, so it is told the same once its add reaches the new host (OF-30B). More than RESTART_BUDGET
// exits within RESTART_WINDOW_MS and it is not forked again: the renderer's poll still sees every change, only
// later. There is no fallback in main: running the registry here is what the host exists to stop.
//
// Quit. shutdown() stops any further start, asks the host to close its watches and kills it. Main never waits on it.
import type { WatchHostReply, WatchHostRequest } from './watchHost'

export interface WatchHostTransport {
  postMessage(msg: WatchHostRequest): void
  onMessage(cb: (msg: WatchHostReply) => void): void
  onExit(cb: (code: number) => void): void
  /** Kills this transport's own child (killUtility). */
  kill(): void
}

/** Exits tolerated within RESTART_WINDOW_MS; one more and the host is not started again. */
export const RESTART_BUDGET = 5
export const RESTART_WINDOW_MS = 60_000

export interface WatchClientDeps {
  /** Forks a host. May throw: that counts as an exit. */
  spawn(): WatchHostTransport
  /** A held root changed (or may have, after a restart). */
  onChange(root: string): void
  log?(msg: string): void
  now?(): number
}

export interface WatchHostStats {
  /** Hosts forked, and hosts that exited (or failed to fork). */
  spawns: number
  exits: number
  /** True once the restart budget is spent, or after shutdown(): no host is started again. */
  stopped: boolean
  up: boolean
  /** Wall-clock ms (deps.now) of the first add, of the first change delivered, of the last fork and its ready. */
  firstAddAt: number | null
  firstChangeAt: number | null
  lastSpawnAt: number | null
  lastReadyAt: number | null
  /** What the last host said when ready: ms from its process start, and its resident set (bytes). */
  bootMs: number | null
  rss: number | null
}

export interface WatchClient {
  add(root: string): void
  remove(root: string): void
  /** The governor's SHED pause, forwarded to the host's run gates (and replayed to a new host). */
  setGatesPaused(paused: boolean, opts?: { staggerMs?: number; capMs?: number; massCapMs?: number }): void
  shutdown(): void
  stats(): WatchHostStats
  /** Tests only: the host's record (null without a host or a recorder). */
  probe(): Promise<unknown>
  /** Tests only: kill this client's own host (as a crash would end it). False when none is running. */
  killForTest(): boolean
}

export function createWatchClient(deps: WatchClientDeps): WatchClient {
  const now = deps.now ?? Date.now
  const log = (msg: string): void => { try { deps.log?.(msg) } catch { /* a log that throws changes nothing */ } }
  const refs = new Map<string, number>()
  let host: WatchHostTransport | null = null
  let up = false
  /** What goes to the host when it is ready, in order. */
  let pending: WatchHostRequest[] = []
  let gatesPaused = false
  /** The SHED caps the pause carried (SRCSTALL), replayed with it to a new host. */
  let gatesCaps: { capMs?: number; massCapMs?: number } = {}
  let stopped = false
  let resync = false
  /** Roots held when a host exited that have not been told since: each is told once its add reaches a ready host. */
  const missed = new Set<string>()
  const exitTimes: number[] = []
  const probes = new Map<number, (v: unknown) => void>()
  let probeId = 0
  const st: WatchHostStats = {
    spawns: 0, exits: 0, stopped: false, up: false,
    firstAddAt: null, firstChangeAt: null, lastSpawnAt: null, lastReadyAt: null, bootMs: null, rss: null,
  }

  function settleProbes(): void {
    for (const resolve of probes.values()) resolve(null)
    probes.clear()
  }

  function start(): void {
    if (host || stopped) return
    let next: WatchHostTransport
    try {
      next = deps.spawn()
    } catch (e) {
      log(`git watch host: start failed (${e instanceof Error ? e.message : String(e)})`)
      exited(null)
      return
    }
    host = next
    up = false
    st.spawns++
    st.lastSpawnAt = now()
    next.onMessage((m) => { if (host === next) receive(next, m) })
    next.onExit((code) => { if (host === next) exited(code) })
  }

  /** The host `code` (null: the fork itself failed) is gone. */
  function exited(code: number | null): void {
    host = null
    up = false
    st.up = false
    st.exits++
    settleProbes()
    if (stopped) return
    const t = now()
    exitTimes.push(t)
    while (exitTimes.length > 0 && t - exitTimes[0] > RESTART_WINDOW_MS) exitTimes.shift()
    if (exitTimes.length > RESTART_BUDGET) {
      stopped = true
      st.stopped = true
      pending = []
      log(`git watch host: exited ${exitTimes.length} times within ${RESTART_WINDOW_MS / 1000} s; not started again (repositories are still polled)`)
      return
    }
    if (code !== null) log(`git watch host: exited (code ${code}); starting it again`)
    // What was waiting for the dead host is already in the counts: the new one is given the counts instead.
    pending = []
    for (const [root, n] of refs) {
      missed.add(root)
      for (let i = 0; i < n; i++) pending.push({ kind: 'add', root })
    }
    resync = true
    if (refs.size > 0) start()
  }

  function receive(from: WatchHostTransport, m: WatchHostReply): void {
    if (!m || typeof m !== 'object') return
    switch (m.kind) {
      case 'ready': {
        if (up) return
        up = true
        st.up = true
        st.lastReadyAt = now()
        st.bootMs = typeof m.bootMs === 'number' ? m.bootMs : null
        st.rss = typeof m.rss === 'number' ? m.rss : null
        const out: WatchHostRequest[] = gatesPaused ? [{ kind: 'gates', paused: true, ...gatesCaps }] : []
        out.push(...pending)
        pending = []
        for (const msg of out) {
          try { from.postMessage(msg) } catch { /* it died: its exit gives the next host the counts */ }
        }
        if (resync) {
          resync = false
          for (const root of [...refs.keys()]) { missed.delete(root); deliver(root) }
        }
        return
      }
      case 'changed':
        if (typeof m.root === 'string') deliver(m.root)
        return
      case 'log':
        if (typeof m.msg === 'string') log(m.msg)
        return
      case 'probe': {
        const resolve = probes.get(m.id)
        if (resolve) { probes.delete(m.id); resolve(m.data) }
        return
      }
      default:
    }
  }

  function deliver(root: string): void {
    if (st.firstChangeAt === null) st.firstChangeAt = now()
    try { deps.onChange(root) } catch (e) { log(`git watch: change handler failed (${e instanceof Error ? e.message : String(e)})`) }
  }

  function send(msg: WatchHostRequest): void {
    if (stopped) return
    if (host && up) {
      try { host.postMessage(msg) } catch { /* it died: its exit gives the next host the counts */ }
      return
    }
    pending.push(msg)
    start()
  }

  return {
    add(root) {
      if (st.firstAddAt === null) st.firstAddAt = now()
      refs.set(root, (refs.get(root) ?? 0) + 1)
      send({ kind: 'add', root })
      // Taken back after the ready that told the others: told now that a host watches it again.
      if (host && up && missed.delete(root)) deliver(root)
    },
    remove(root) {
      const n = refs.get(root)
      if (!n) return
      if (n === 1) refs.delete(root)
      else refs.set(root, n - 1)
      send({ kind: 'remove', root })
    },
    setGatesPaused(paused, opts = {}) {
      gatesPaused = paused
      gatesCaps = {}
      if (paused && typeof opts.capMs === 'number') gatesCaps.capMs = opts.capMs
      if (paused && typeof opts.massCapMs === 'number') gatesCaps.massCapMs = opts.massCapMs
      // Not sent to a host that is not ready: its ready sends the state as it is then.
      if (host && up && !stopped) {
        try { host.postMessage({ kind: 'gates', paused, staggerMs: opts.staggerMs, ...gatesCaps }) } catch { /* see send */ }
      }
    },
    shutdown() {
      stopped = true
      st.stopped = true
      pending = []
      const h = host
      host = null
      up = false
      st.up = false
      settleProbes()
      if (!h) return
      try { h.postMessage({ kind: 'closeAll' }) } catch { /* already gone */ }
      try { h.kill() } catch { /* already gone */ }
    },
    stats: () => ({ ...st }),
    probe() {
      if (!host || !up) return Promise.resolve(null)
      const id = ++probeId
      const h = host
      return new Promise((resolve) => {
        probes.set(id, resolve)
        try { h.postMessage({ kind: 'probe', id }) } catch { probes.delete(id); resolve(null) }
      })
    },
    killForTest() {
      if (!host) return false
      try { host.kill() } catch { return false }
      return true
    },
  }
}
