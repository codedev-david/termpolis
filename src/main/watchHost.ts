// The git watch host (GITUNWATCH): a utilityProcess that owns every OS watch of the git registry (gitWatcher.ts), so
// none of them is opened or closed on main.
//
// Why a process of its own. On macOS every directory fs.watch is an FSEvents watch, and libuv keeps ONE event stream
// per loop for all of them (src/unix/fsevents.c). Closing one removes its path and then blocks the calling thread
// until the stream has been torn down and built again over every path still watched: one full rebuild per close, on
// the thread that closed it. Stepping the closes one per turn bounds that to one rebuild per turn, never below it
// (10.7 ms measured on main). Main is the thread that echoes every keystroke, so the closes come off it altogether.
//
// Main keeps the renderer's side: git:watch and git:unwatch, the per-cwd table that resolves a cwd to its repository
// root (createCwdWatchTable), and what a change does (drop the git cache, tell the renderer). It tells this host
// which roots it holds (add/remove, in the order the table applies them) and the host tells it which root changed.
// The registry runs here exactly as it ran in main: ref counts, the 2 s release grace, closes stepped one per turn,
// each handle closed once.
//
// The host never imports 'electron' (tests/electron/watchHostImports.test.ts): its only Electron touch is
// process.parentPort at the bottom.
import { watch as fsWatch } from 'fs'
import { createGitWatcherRegistry, createOnceLog, type GitWatcherRegistry, type WatchFn } from './gitWatcher'
import { openScopedGitWatch } from './scopedWatch'
import { setWatchGatesPaused, WATCH_MIN_INTERVAL_MS } from './watchGuard'
import { WATCH_RECORD_ARG } from './watchHostFlags'

/** Main to host. One channel, in order: the host applies adds and removes in the order main sent them. */
export type WatchHostRequest =
  | { kind: 'add'; root: string }
  | { kind: 'remove'; root: string }
  /** The event-loop governor's SHED mode reaches this process's run gates too (watchGuard.setWatchGatesPaused). */
  | { kind: 'gates'; paused: boolean; staggerMs?: number; capMs?: number; massCapMs?: number }
  /** At quit, before main kills the host. */
  | { kind: 'closeAll' }
  /** Tests only: the host's record of its watches (answered with null when the host keeps none). */
  | { kind: 'probe'; id: number }

/** Host to main. */
export type WatchHostReply =
  /** The host is listening. bootMs: from the process's start to this message; rss: its resident set then. */
  | { kind: 'ready'; bootMs: number; rss: number }
  | { kind: 'changed'; root: string }
  | { kind: 'log'; msg: string }
  | { kind: 'probe'; id: number; data: unknown }

export interface WatchHostHandlerDeps {
  post(reply: WatchHostReply): void
  /** Opens one root's watch (default: openScopedGitWatch over fs.watch, as main did). */
  watch?: WatchFn
  /** Overrides for the registry (tests: timers, grace, turns). */
  registry?: Partial<Parameters<typeof createGitWatcherRegistry>[0]>
  /** What a probe answers (tests only; the e2e recorder below). */
  probe?: () => unknown
}

export interface WatchHostHandler {
  handle(msg: unknown): void
  readonly registry: GitWatcherRegistry
}

const reasonOf = (e: unknown): string => {
  try { return String(e instanceof Error ? e.message : e) } catch { return '[unprintable reason]' }
}

export function createWatchHostHandler(deps: WatchHostHandlerDeps): WatchHostHandler {
  const log = (msg: string): void => { try { deps.post({ kind: 'log', msg }) } catch { /* main is gone */ } }
  const warnOnce = createOnceLog(log)
  const registry = createGitWatcherRegistry({
    // Scoped (scopedWatch.ts): the working tree directory by directory, .git for refs/index/HEAD only.
    watch: deps.watch ?? ((target, opts, listener) => openScopedGitWatch(fsWatch, target, opts, listener, log)),
    // At most one repaint per 2 s per repository, as in main before (each costs the renderer three git processes).
    throttleMs: WATCH_MIN_INTERVAL_MS,
    log,
    onChange: (root) => { try { deps.post({ kind: 'changed', root }) } catch { /* main is gone */ } },
    ...deps.registry,
  })
  const failed = (op: string, root: string, e: unknown): void =>
    warnOnce(`${op}:${reasonOf(e)}`, `git watch: ${op} ${root} failed (${reasonOf(e)})`)

  return {
    registry,
    handle(msg) {
      if (!msg || typeof msg !== 'object') return
      const m = msg as Partial<WatchHostRequest> & { root?: unknown; paused?: unknown; staggerMs?: unknown; id?: unknown }
      switch (m.kind) {
        case 'add':
          if (typeof m.root !== 'string' || !m.root) return
          try { registry.add(m.root) } catch (e) { failed('add', m.root, e) }
          return
        case 'remove':
          if (typeof m.root !== 'string' || !m.root) return
          try { registry.remove(m.root) } catch (e) { failed('remove', m.root, e) }
          return
        case 'gates':
          if (typeof m.paused !== 'boolean') return
          setWatchGatesPaused(m.paused, {
            ...(typeof m.staggerMs === 'number' ? { staggerMs: m.staggerMs } : {}),
            // The SHED caps (SRCSTALL); a cap that is not a number is dropped, and the gates then hold until calm.
            ...(typeof m.capMs === 'number' ? { capMs: m.capMs } : {}),
            ...(typeof m.massCapMs === 'number' ? { massCapMs: m.massCapMs } : {}),
          })
          return
        case 'closeAll':
          try { registry.closeAll() } catch (e) { failed('closeAll', '', e) }
          return
        case 'probe': {
          if (typeof m.id !== 'number') return
          let data: unknown = null
          try { data = deps.probe ? deps.probe() : null } catch { data = null }
          try { deps.post({ kind: 'probe', id: m.id, data }) } catch { /* main is gone */ }
          return
        }
        default:
      }
    },
  }
}

/** The flag main passes (only under NODE_ENV=test in an unpackaged build) to turn the e2e recorder on. */
export { WATCH_RECORD_ARG }

interface ParentPortLike {
  on(event: 'message', cb: (e: { data: unknown }) => void): void
  postMessage(msg: WatchHostReply): void
}

// `process.parentPort` exists only inside a forked utilityProcess, so importing this module from a test is inert.
// In the CHILD the payload is `e.data`; in the PARENT `child.on('message', m => ...)` receives it directly.
const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort

/* c8 ignore start */
/**
 * The e2e recorder (GITUNWATCH spec): every watch this process opens and every close, timed, and the closes summed per
 * event-loop turn. Installed only when main forked the host with WATCH_RECORD_ARG, which it does only under
 * NODE_ENV=test in an unpackaged build. It patches this process's fs.FSWatcher prototype; the product never does.
 */
function installRecorder(): () => unknown {
  const t0 = Date.now()
  const watchers: Array<{ path: string; rec: boolean; at: number; closes: number; h: object }> = []
  const closes: Array<[number, number, string]> = []
  const turns: Array<[number, number, number]> = []
  // node:fs does not export FSWatcher: take its prototype from a watch opened (and closed) for the purpose.
  const probe = fsWatch(process.cwd())
  const proto = Object.getPrototypeOf(probe) as Record<string | symbol, unknown>
  probe.close()
  type Fn = (this: object, ...a: unknown[]) => unknown
  const startKey = Object.getOwnPropertySymbols(proto).find((s) => s.description === 'kFSWatchStart' && typeof proto[s] === 'function')
  const owned = new WeakMap<object, { path: string; closes: number }>()
  if (startKey) {
    const start = proto[startKey] as Fn
    proto[startKey] = function (this: object, filename: unknown, ...rest: unknown[]) {
      const out = start.call(this, filename, ...rest)
      const w = { path: String(filename), rec: rest[1] === true, at: Date.now() - t0, closes: 0, h: this }
      owned.set(this, w)
      watchers.push(w)
      return out
    }
  }
  const turn = { ms: 0, n: 0, queued: false }
  const close = proto.close as Fn
  proto.close = function (this: object, ...a: unknown[]) {
    const mine = owned.get(this)
    const s = performance.now()
    try {
      return close.apply(this, a)
    } finally {
      const ms = performance.now() - s
      if (mine) mine.closes++
      closes.push([Date.now() - t0, ms, mine?.path ?? '?'])
      turn.ms += ms
      turn.n++
      if (!turn.queued) {
        turn.queued = true
        setImmediate(() => {
          turns.push([Date.now() - t0, turn.ms, turn.n])
          turn.ms = 0
          turn.n = 0
          turn.queued = false
        })
      }
    }
  }
  const tag = Symbol.for('termpolis.gitWatch')
  return () => ({
    attributed: startKey !== undefined,
    t0,
    pid: process.pid,
    rss: process.memoryUsage().rss,
    watchers: watchers.map((w) => ({ path: w.path, rec: w.rec, at: w.at, closes: w.closes, git: (w.h as Record<symbol, unknown>)[tag] === true })),
    closes,
    turns,
  })
}

if (parentPort) {
  // Electron 37 stopped ending a utility process on an unhandled rejection: it only warns. Main restarts this host
  // when it dies, which assumes a host in an unknown state goes away, so it still does.
  process.on('unhandledRejection', (reason) => {
    console.error('[watch host] unhandled rejection:', reason)
    process.exit(1)
  })
  const probe = process.argv.includes(WATCH_RECORD_ARG) ? installRecorder() : undefined
  const post = (m: WatchHostReply): void => parentPort.postMessage(m)
  const handler = createWatchHostHandler({ post, probe })
  parentPort.on('message', (e) => handler.handle(e?.data))
  post({ kind: 'ready', bootMs: Math.round(performance.now()), rss: process.memoryUsage().rss })
}
/* c8 ignore stop */
