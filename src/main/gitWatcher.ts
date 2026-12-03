// Watch the repo instead of asking it every three seconds.
//
// The Changes rail polled `git:changes` every 3 s — three git processes — and the dot polled every
// 5 s, per repo, forever, whether or not a single byte had changed. That is the wrong shape for the
// question. "Has this repo changed?" is something the filesystem already knows and will tell you.
//
// So the poll becomes a SAFETY NET rather than the mechanism: the watcher pushes an invalidation the
// moment anything moves, and a slow poll (15 s) covers the cases a watcher cannot see — a network
// share, a platform where recursive watching is unavailable, an inotify limit already exhausted by
// something else on the box. Missing an event then costs you a stale rail for a few seconds instead
// of a rail that is wrong until you click something.
//
// Two things are watched per repo:
//   1. `.git` — index (staging), HEAD (checkout), refs (commit, fetch, merge). These are the events
//      that change the answer the MOST, and they are cheap: one small directory tree.
//   2. the working tree — the ordinary case of editing a file. Recursive, which on Windows is one
//      ReadDirectoryChangesW handle and on macOS one FSEvents stream.
//
// Throttled with a LEADING edge on purpose. Debouncing (trailing only) would mean every save waits
// the full window before the UI moves, which is the sluggishness we are trying to remove. Firing
// first and then collapsing the rest of the burst gives an instant repaint on the keystroke that
// saved, and one more at the end of a `npm install`-sized storm rather than ten thousand.
//
// The window is a second rather than the 400 ms this first shipped with. The leading edge is what
// makes the UI feel instant, so widening the window costs nothing there — it only decides how
// often a SUSTAINED storm is allowed to re-ask, and each re-ask is three git processes per repo.
//
// STORM GUARD (watchGuard.ts). The window above paces an ordinary storm; it does not know what the
// events are ABOUT. David's repo roots hold `.worktrees/` where agent swarms edit thousands of files
// and run git constantly, and none of that can change THIS repo's status. So the working-tree watch
// drops events inside nested worktrees and nested repositories (git submodules are the one exception:
// a dirty submodule IS part of the parent's status), the `.git` watch drops `worktrees/` (the other
// checkouts' private HEAD and index), and one shared limiter holds the repaint to once per window,
// and, when more than 200 events/s arrive for 3 s, to one repaint per back-off (4 s .. 60 s). A ref
// that moves in `.git` (a commit, a checkout) is the answer changing, not noise, so it does not wait
// out a flood's back-off: it repaints as soon as the window since the last repaint allows.
//
// GIVING A ROOT BACK (GITUNWATCH). On macOS every directory watch is an FSEvents path, and closing one blocks
// the calling thread while libuv rebuilds the process-wide stream over every path still watched: one
// fseventsd round trip per close. Closing a root's handles inside git:unwatch held the main loop 10-36 ms
// per pane remount. So the last remove PARKS the root for a grace period with its handles open (a remount
// sends unwatch then watch, and the add takes the root back with no OS call at all), and when the grace
// ends its handles are closed ONE PER EVENT-LOOP TURN, across every root being released. A parked or
// released root delivers nothing. closeAll (quit) still closes everything at once.

/** What a watch hands back: an fs.FSWatcher, or a scoped watch (scopedWatch.ts). */
export interface WatchHandle {
  close(): void
  /** Stop delivering at once and hand back one closer per OS handle, for the caller to run on separate turns
   *  (scopedWatch.ts). A handle without it is one OS handle: its close() is its one closer. */
  detach?(): Array<() => void>
}
import { promises as fsp } from 'fs'
import { createIgnoreFilter, createRunGate, isIgnoredWatchPath, type IgnoreFilter, type RunGate } from './watchGuard'

export type WatchFn = (
  path: string,
  opts: { recursive?: boolean; persistent?: boolean },
  listener: (event: string, filename: string | Buffer | null) => void,
) => WatchHandle

export interface GitWatcherDeps {
  watch: WatchFn
  /** Called at most once per throttle window per root, with the root that changed. */
  onChange: (root: string) => void
  /** Injected in tests; real callers get the global timers. */
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void
  throttleMs?: number
  /** Clock for the flood meter. Defaults to Date.now. */
  now?: () => number
  /** One line when a flood starts and one when it is over. */
  log?: (msg: string) => void
  /** Async: is this directory a nested repository (own .git) or a link? Defaults to lstat + stat. */
  probeNested?: (absDir: string) => Promise<boolean>
  /** Async: the submodule paths (relative to the root) declared in `.gitmodules`. A submodule is a
   *  nested repository whose edits DO show in the parent's status, so it stays watched. */
  readSubmodulePaths?: (root: string) => Promise<string[]>
  /** How long a root no one watches keeps its handles open, in case it is watched again. Default 2 s. */
  releaseGraceMs?: number
  /** Run `fn` on a later event-loop turn: each OS close of a released root gets a turn of its own. Default: setImmediate. */
  yieldTurn?: (fn: () => void) => void
}

export const DEFAULT_THROTTLE_MS = 1000
export const DEFAULT_RELEASE_GRACE_MS = 2000

/** Paths whose churn says nothing about the repo's git status but can produce thousands of events a
 *  second: dependency and build folders, `.git` (it has its own dedicated watcher, and letting the
 *  recursive tree watcher see it as well would double every event), and nested worktrees. The rule is
 *  shared with every other watcher (watchGuard.ts). */
export function isIgnoredPath(filename: string): boolean {
  return isIgnoredWatchPath(filename)
}

/** The `.git` watcher is the amplifier in this design: every event it passes costs three git
 *  processes, and git rewrites far more of `.git` than the status answer depends on. Loose objects
 *  and packs (`objects/`), the reflog (`logs/`) and every `*.lock` are noise — a lock file is
 *  created and then RENAMED onto its target, so the target fires on its own — and so is `worktrees/`,
 *  where every OTHER checkout of this repo keeps its own HEAD, index and logs and rewrites them on
 *  every `git add` and `git status` it runs. A change that really moves the needle always lands on
 *  `index`, `HEAD`, `refs/**`, `packed-refs` or a MERGE/REBASE head, none of which are dropped here. */
export function isIgnoredGitPath(filename: string): boolean {
  const p = filename.replace(/\\/g, '/')
  return (
    p.endsWith('.lock') ||
    p === 'objects' || p.startsWith('objects/') ||
    p === 'logs' || p.startsWith('logs/') ||
    p === 'worktrees' || p.startsWith('worktrees/')
  )
}

interface RepoWatch {
  /** 0: parked (in its grace period) or released. Either way it delivers nothing. */
  refs: number
  watchers: WatchHandle[]
  gate: RunGate
  filter: IgnoreFilter
  /** The grace timer while parked. */
  grace: ReturnType<typeof setTimeout> | null
}

export interface GitWatcherRegistry {
  /** Ref-counted: the Nth caller to watch a root does not open an (N)th set of handles. */
  add(root: string): void
  remove(root: string): void
  closeAll(): void
  watchedRoots(): string[]
  /** True when at least one real handle was opened for this root — false means the platform or the
   *  box refused, and the caller is relying on the slow poll alone. */
  isWatching(root: string): boolean
}

/** The `path = ...` lines of a `.gitmodules` file (LF or CRLF). Bounded: a file this big is not a real one. */
async function readGitmodulePaths(root: string): Promise<string[]> {
  try {
    const text = await fsp.readFile(joinPath(root, '.gitmodules'), 'utf8')
    if (text.length > 256 * 1024) return []
    const out: string[] = []
    for (const m of text.matchAll(/^[ \t]*path[ \t]*=[ \t]*(.+?)[ \t\r]*$/gm)) out.push(m[1])
    return out
  } catch {
    return [] // no .gitmodules: nearly every repo
  }
}

/** A log that says each distinct thing once: a failure that repeats on every call is one line, not a flood.
 *  Bounded: after 64 distinct lines it starts over, so a long session still hears about a cause again. */
export function createOnceLog(log: ((msg: string) => void) | undefined): (key: string, msg: string) => void {
  const seen = new Set<string>()
  return (key, msg) => {
    if (seen.has(key)) return
    if (seen.size >= 64) seen.clear()
    seen.add(key)
    try { log?.(msg) } catch { /* a log that throws must not turn a handled failure into an unhandled one */ }
  }
}

/** A failure's reason in words. Total: a value that cannot be put into words (String() throws on it, or reading its
 *  message does) reads as a fixed text, so reporting a failure can never change the outcome of what failed. */
const reasonOf = (e: unknown): string => {
  try { return String(e instanceof Error ? e.message : e) } catch { return '[unprintable reason]' }
}

export function createGitWatcherRegistry(deps: GitWatcherDeps): GitWatcherRegistry {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t))
  const throttleMs = deps.throttleMs ?? DEFAULT_THROTTLE_MS
  const readSubmodules = deps.readSubmodulePaths ?? readGitmodulePaths
  const graceMs = deps.releaseGraceMs ?? DEFAULT_RELEASE_GRACE_MS
  const yieldTurn = deps.yieldTurn ?? ((fn) => { setImmediate(fn) })
  const repos = new Map<string, RepoWatch>()
  /** One closer per OS handle of every released root, run one per turn. */
  const closing: Array<() => void> = []
  let turnQueued = false
  const warnOnce = createOnceLog(deps.log)

  function fire(root: string): void {
    try { deps.onChange(root) } catch { /* a listener must not take the watcher down */ }
  }

  function makeGate(root: string): RunGate {
    return createRunGate({
      mode: 'leading',
      windowMs: throttleMs,
      setTimer,
      clearTimer: (t) => clearTimer(t as ReturnType<typeof setTimeout>),
      now: deps.now,
      label: `git ${root}`,
      log: deps.log,
      run: () => fire(root),
    })
  }

  function runQuietly(close: () => void): void {
    try { close() } catch { /* already closed, or its directory is gone */ }
  }

  function closeNext(): void {
    turnQueued = false
    const next = closing.shift()
    if (next) runQuietly(next)
    queueTurn()
  }

  function queueTurn(): void {
    if (turnQueued || closing.length === 0) return
    turnQueued = true
    yieldTurn(closeNext)
  }

  function release(root: string, w: RepoWatch): void {
    w.grace = null
    repos.delete(root)
    w.filter.close()
    for (const h of w.watchers) closing.push(...(h.detach?.() ?? [() => h.close()]))
    queueTurn()
  }

  function open(
    w: RepoWatch,
    target: string,
    recursive: boolean,
    ignore: (name: string, event: string) => boolean,
    priority: boolean,
  ): WatchHandle | null {
    try {
      // persistent:false — a file watcher must never be the reason the process stays alive.
      return deps.watch(target, { recursive, persistent: false }, (event, filename) => {
        if (w.refs === 0) return // parked or released: nobody is listening
        if (filename) {
          const name = typeof filename === 'string' ? filename : filename.toString()
          if (ignore(name, event)) return
        }
        w.gate.note({ priority })
      })
    } catch {
      // ENOSPC (inotify limit), ENOENT (not a repo), EPERM, or a platform without recursive watch.
      // All of them mean the same thing here: this repo falls back to the slow poll. Not an error.
      return null
    }
  }

  return {
    add(root) {
      const existing = repos.get(root)
      if (existing) {
        if (existing.refs === 0) {
          // Parked: take it back as it is, handles and all. Its gate was disposed when it was parked.
          clearTimer(existing.grace!)
          existing.grace = null
          existing.gate = makeGate(root)
        }
        existing.refs++
        return
      }
      const filter = createIgnoreFilter({ root, probeNested: deps.probeNested })
      const w: RepoWatch = { refs: 1, watchers: [], gate: makeGate(root), filter, grace: null }
      // `.git` events are the low-volume ones that say the answer changed: they get priority.
      const gitDir = open(w, joinPath(root, '.git'), true, isIgnoredGitPath, true)
      if (gitDir) w.watchers.push(gitDir)
      const tree = open(w, root, true, (name, event) => filter.shouldIgnore(name, event), false)
      if (tree) w.watchers.push(tree)
      repos.set(root, w)
      // Submodules stay watched. Asked once, async, and only matters once a nested repo is learned. The root is
      // registered by now, so nothing below may throw out of add: a ref the caller never got would never go.
      try {
        void readSubmodules(root).then(
          (paths) => { if (repos.get(root)?.filter === filter) filter.setKeep(paths) },
          () => { /* no list: every nested repository is ignored */ },
        )
      } catch { /* no list: every nested repository is ignored */ }
    },
    remove(root) {
      const w = repos.get(root)
      if (!w || w.refs === 0) return
      w.refs--
      if (w.refs > 0) return
      // Park: no event is delivered from now on (its pending throttle window goes with the gate), and no OS
      // handle is closed on this turn.
      w.gate.dispose()
      try {
        w.grace = setTimer(() => release(root, w), graceMs)
      } catch (e) {
        // No timer, no grace: let it go now (still one OS close per turn), never leave it parked for good.
        warnOnce(`grace:${reasonOf(e)}`, `git watch: no grace timer for ${root} (${reasonOf(e)}); released at once`)
        release(root, w)
      }
    },
    closeAll() {
      // Quit: everything at once, each handle exactly once (closers already queued run here, not later).
      for (const w of repos.values()) {
        if (w.grace !== null) clearTimer(w.grace)
        w.grace = null
        w.refs = 0
        w.gate.dispose()
        w.filter.close()
        for (const h of w.watchers) runQuietly(() => h.close())
      }
      repos.clear()
      for (const close of closing.splice(0)) runQuietly(close)
    },
    watchedRoots() { return [...repos].filter(([, w]) => w.refs > 0).map(([root]) => root) },
    isWatching(root) {
      const w = repos.get(root)
      return w !== undefined && w.refs > 0 && w.watchers.length > 0
    },
  }
}

/** What main keeps per cwd a panel asked to watch (git:watch / git:unwatch). */
export interface CwdWatchTable {
  /** Resolve `cwd` to its repository root and hold one ref on that root's watch. Null: not a repository. */
  watch(cwd: string): Promise<string | null>
  /** Give back one ref taken by watch(cwd). Null: nothing was held for it. */
  unwatch(cwd: string): Promise<string | null>
}

/**
 * The renderer sends one git:watch and one git:unwatch per cwd per mount, and a pane that remounts while its
 * first watch is still resolving sends watch, unwatch, watch back to back. Each cwd's requests therefore run
 * one after another, in the order they arrived (an unwatch waits for the watch before it to resolve), and each
 * is counted: two windows on one cwd hold two refs. Without the order, the unwatch finds nothing yet, the
 * second watch adds a second ref, and the repository's handles are never closed.
 */
export function createCwdWatchTable(deps: {
  resolveRoot: (cwd: string) => Promise<string | null>
  registry: Pick<GitWatcherRegistry, 'add' | 'remove'>
  /** Where a registry failure is reported: once per cause (createOnceLog). */
  log?: (msg: string) => void
}): CwdWatchTable {
  const held = new Map<string, { refs: number; root: string }>()
  const warnOnce = createOnceLog(deps.log)
  const failed = (op: string, root: string, e: unknown): void =>
    warnOnce(`${op}:${reasonOf(e)}`, `git watch: ${op} ${root} failed (${reasonOf(e)})`)
  const tails = new Map<string, Promise<void>>()

  function inOrder<T>(cwd: string, op: () => Promise<T> | T): Promise<T> {
    const run = (tails.get(cwd) ?? Promise.resolve()).then(op)
    const tail = Promise.allSettled([run]).then(() => undefined) // settles either way: one failure never stops the cwd's queue
    tails.set(cwd, tail)
    void tail.then(() => { if (tails.get(cwd) === tail) tails.delete(cwd) })
    return run
  }

  return {
    watch(cwd) {
      if (!cwd) return Promise.resolve(null)
      return inOrder(cwd, async () => {
        const cur = held.get(cwd)
        if (cur) { cur.refs++; return cur.root }
        let root: string | null
        try { root = await deps.resolveRoot(cwd) } catch { root = null }
        if (!root) return null
        try { deps.registry.add(root) } catch (e) { failed('add', root, e); return null } // nothing held
        held.set(cwd, { refs: 1, root })
        return root
      })
    },
    unwatch(cwd) {
      return inOrder(cwd, () => {
        const cur = held.get(cwd)
        if (!cur) return null
        cur.refs--
        if (cur.refs === 0) {
          held.delete(cwd)
          try { deps.registry.remove(cur.root) } catch (e) { failed('remove', cur.root, e) } // let go either way
        }
        return cur.root
      })
    },
  }
}

/** Deliberately not `path.join`: the root is already absolute and in the platform's own spelling,
 *  so a child is only appended to it, in the separator it already uses. */
function joinPath(root: string, child: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return root.endsWith(sep) ? root + child : root + sep + child
}
