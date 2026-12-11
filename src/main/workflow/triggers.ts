// triggers.ts â€” the automatic side of the Workflow Orchestrator.
//
// The engine itself only ever runs from one entry point (`startRun` in ipc.ts).
// This supervisor is the thing that calls it for you: it watches the projects
// the app has open, arms every workflow whose trigger isn't `manual`, and fires
// them when their condition is met.
//
//   schedule  â€” 5-field cron, evaluated on a ticker; a persisted `lastFiredAt`
//               lets a run that was due while the app was closed catch up at
//               launch instead of being silently dropped.
//   gitCommit â€” polls the local branch sha (post-commit: the commit has already
//               landed when this fires; it is NOT a blocking pre-commit gate).
//   gitPush   â€” polls the remote-tracking sha, which only advances on a push.
//   fileWatch â€” recursive fs.watch on the project, ignore-list + prefix filter
//               + debounce.
//
// Everything external is injected so the whole thing is testable without a
// clock, a filesystem, or a git repo.

import { of25Wrap } from '../of25Stamp' // OF32-DIAG (never lands)
import { join } from 'path'
import { readFileSync } from 'fs'
import { forEachBufferLine } from '../fileLines'
import type { Workflow, WorkflowScope } from '../../renderer/src/types'
import { workflowsDir, globalWorkflowsDir, listWorkflowsFull, listWorkflowsFullAsync, type FsLike, type AsyncListFs } from './workflowStore'
import { parseCron, dueSince, MAX_CATCHUP_MS, type CronFields } from './cron'
import { createIgnoreFilter, createRunGate, WATCH_MIN_INTERVAL_MS, type IgnoreFilter, type RunGate } from '../watchGuard'
import { TRIGGER_SKIP_NAMES } from '../scopedWatch'
import { asAsync, gitDirOfAsync, resolveRefAsync, targetRefAsync, type AsyncFsLike } from '../gitRefs'
import { offMainFiles } from '../offMainFiles'

export interface WatchHandle {
  close(): void
}

export interface TriggerDeps {
  fs: FsLike
  /** How the tick reads git refs: on the thread pool. The app passes the real one (gitRefs.nodeAsyncFs); without it the
   *  synchronous `fs` above answers (an older fake, a test), one microtask later, with the same answers. */
  fsAsync?: AsyncFsLike
  /** Byte reader for packed-refs. Defaults to node's fs; tests back it with
   *  their fake filesystem so no real repo is needed. */
  readBytes?: (p: string) => Uint8Array
  /** Recursive directory watch. Mirrors fs.watch(dir, {recursive:true}, cb). */
  watch(dir: string, listener: (event: string, filename: string | null) => void): WatchHandle
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(t: unknown): void
  now(): number
  /** Workspace-trust gate â€” an untrusted project never auto-runs anything. */
  isTrusted(cwd: string): boolean
  /** Start a run. Returns a promise when the caller has one, so the supervisor
   *  can hold the in-flight guard until the run actually finishes. `scope` says
   *  which store the definition lives in; the run still happens in `cwd`. */
  fire(cwd: string, workflowId: string, reason: string, scope?: WorkflowScope): unknown
  /** Root of the global store (`app.getPath('userData')`). When set, every
   *  watched project ALSO arms the global workflows — per project, so catch-up
   *  and the re-fire cooldown stay independent per (project, workflow). */
  globalDir?: string
  log?: (msg: string) => void
  tickMs?: number
  defaultDebounceMs?: number
  /** Async: is this directory a nested repository (own .git) or a link? Defaults to lstat + stat. */
  probeNested?: (absDir: string) => Promise<boolean>
  /** v1.54.5: how arming a project lists its workflows and loads its state, on the thread pool. The sidebar registers the
   *  ACTIVE terminal's project on every `cd` and every tab switch, so arming must not be a run of synchronous opens on
   *  the thread that echoes the user's typing. With it, `rearm` (and so `watchProject`) is asynchronous and coalesced
   *  per project (one running, at most one more queued). Without it the synchronous `fs` arms, as before (tests, and
   *  the kill switch TERMPOLIS_SYNC_WORKFLOW_LIST=1). */
  listFs?: AsyncListFs
}

/** Dirs whose churn must never fire a fileWatch workflow. `.termpolis` is the
 *  load-bearing one: run history and this supervisor's own state file live
 *  there, so without it a fileWatch workflow retriggers itself forever. */
// The shared rule (watchGuard.ts) already drops node_modules, .git, .worktrees, nested repositories,
// dist, out, build, target, .venv, .next, coverage and the usual tool caches; these are this
// supervisor's own on top of it (`.termpolis` is the one that matters: see above).
const EXTRA_IGNORED = TRIGGER_SKIP_NAMES
/** More distinct names than this in one window and the supervisor stops remembering them: a path
 *  filter can no longer be answered exactly, so every fileWatch workflow runs (never a silent miss). */
const MAX_PENDING_NAMES = 256

const DEFAULT_TICK_MS = 15_000
const DEFAULT_DEBOUNCE_MS = 2_000
/** Floor between two automatic runs of the same workflow. Absorbs a burst of
 *  file events and stops a workflow that edits its own project from spinning. */
const MIN_REFIRE_MS = 3_000

const STATE_FILE = '.triggers.json'

interface TriggerState {
  lastFiredAt?: number
  /** Last observed sha for a git trigger. Absent = not yet seeded. */
  sha?: string
  /** Which ref that sha came from. A change of ref NAME is a branch switch, not
   *  a commit â€” we reseed instead of firing. */
  ref?: string
}
type ProjectState = Record<string, TriggerState>

interface Armed {
  workflow: Workflow
  cron?: CronFields
  catchUp: boolean
}

interface Project {
  cwd: string
  armed: Map<string, Armed>
  watcher: WatchHandle | null
  /** Paces the file events (watchGuard.ts); exists exactly while `watcher` does. */
  gate: RunGate | null
  filter: IgnoreFilter | null
  /** File names seen since the last run, so the run matches every one of them against each
   *  workflow's path filter (not just whichever event happened to come last). */
  pendingNames: Set<string>
  pendingOverflow: boolean
  state: ProjectState
  stateDirty: boolean
  /** The asynchronous arm (listFs) in flight for this project, and whether another was asked for meanwhile. */
  rearming: Promise<void> | null
  rearmAgain: boolean
  /** The asynchronous arm loads the persisted state from disk once; after that the memory copy is the truth (the
   *  flush is asynchronous, so the disk can lag it). */
  stateLoaded: boolean
  /** True once we've logged "untrusted, skipping" â€” keeps the log from
   *  repeating every tick for a project the user simply hasn't trusted. */
  warnedUntrusted: boolean
}

// â”€â”€ git plumbing (read-only, no child processes) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/** Resolve the real git dir for a working tree. `.git` is usually a directory
 *  but is a FILE containing `gitdir: <path>` inside a worktree or submodule. */
export function gitDirOf(cwd: string, fs: FsLike): string | null {
  const dotGit = join(cwd, '.git')
  if (!fs.existsSync(dotGit)) return null
  try {
    // A directory read as utf8 throws (EISDIR); that's the common, happy path.
    const text = fs.readFileSync(dotGit, 'utf8')
    const m = /^gitdir:\s*(.+)$/m.exec(text)
    if (!m) return dotGit
    const p = m[1].trim()
    return /^([A-Za-z]:[\\/]|[\\/])/.test(p) ? p : join(cwd, p)
  } catch {
    return dotGit
  }
}

/** The symbolic ref HEAD points at (e.g. `refs/heads/main`), or null when HEAD
 *  is detached or unreadable. */
export function headRef(gitDir: string, fs: FsLike): string | null {
  try {
    const head = fs.readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
    const m = /^ref:\s*(.+)$/.exec(head)
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}

/** Read a file as raw bytes. Injectable so tests can back it with a fake fs. */
export type ReadBytes = (p: string) => Uint8Array
const nodeReadBytes: ReadBytes = (p) => readFileSync(p)

/**
 * Resolve a ref to a sha: loose ref file first, then packed-refs.
 *
 * packed-refs is walked BY BYTES (forEachBufferLine) rather than
 * decoded whole and line-split â€” see the v1.27.4 crash guard in
 * tests/electron/noWholeFileJsonlRead.test.ts. A loose ref is a single 41-byte
 * line, so it stays on the plain string read.
 */
export function resolveRef(gitDir: string, ref: string, fs: FsLike, readBytes: ReadBytes = nodeReadBytes): string | null {
  const loose = join(gitDir, ...ref.split('/'))
  if (fs.existsSync(loose)) {
    try {
      const raw = fs.readFileSync(loose, 'utf8').trim()
      // A loose ref can itself be symbolic (rare, but legal).
      const sym = /^ref:\s*(.+)$/.exec(raw)
      if (sym) return resolveRef(gitDir, sym[1].trim(), fs, readBytes)
      if (/^[0-9a-f]{7,64}$/i.test(raw)) return raw
    } catch {
      /* fall through to packed-refs */
    }
  }
  const packed = join(gitDir, 'packed-refs')
  if (!fs.existsSync(packed)) return null
  try {
    let found: string | null = null
    forEachBufferLine(Buffer.from(readBytes(packed)), (line) => {
      const t = line.trim()
      if (!t || t.startsWith('#') || t.startsWith('^')) return
      const sp = t.indexOf(' ')
      if (sp > 0 && t.slice(sp + 1).trim() === ref) {
        found = t.slice(0, sp)
        return false // stop scanning
      }
    })
    if (found) return found
  } catch {
    /* unreadable packed-refs â€” treat as unresolved */
  }
  return null
}

// v1.54.5: the event-loop governor (SHED) pauses the git-ref checks of every supervisor's tick, and nothing else: the
// file watches pause through watchGuard's gates, cron never pauses. Registered as 'workflowTriggers.git' in
// shedRegistrations.ts.
let gitChecksPaused = false
export function setTriggerGitChecksPaused(paused: boolean): void {
  gitChecksPaused = paused
}

/** The ref a git trigger should follow, given its config. Returns null when the
 *  project isn't a repo or the ref can't be determined yet (e.g. a remote branch
 *  that has never been pushed). */
export function targetRef(wf: Workflow, gitDir: string, fs: FsLike): string | null {
  const cfg = wf.trigger.config ?? {}
  const branch = (cfg.branch ?? '').trim()
  if (wf.trigger.type === 'gitCommit') {
    return branch ? `refs/heads/${branch}` : headRef(gitDir, fs)
  }
  const remote = (cfg.remote ?? '').trim() || 'origin'
  const short = branch || (headRef(gitDir, fs) ?? '').replace(/^refs\/heads\//, '')
  return short ? `refs/remotes/${remote}/${short}` : null
}

// â”€â”€ supervisor â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export class TriggerSupervisor {
  private readonly d: TriggerDeps
  private readonly projects = new Map<string, Project>()
  private readonly inFlight = new Set<string>()
  private ticker: unknown = null
  private running = false

  private readonly readBytes: ReadBytes

  constructor(deps: TriggerDeps) {
    this.d = deps
    this.readBytes = deps.readBytes ?? nodeReadBytes
  }

  get tickMs(): number {
    return this.d.tickMs ?? DEFAULT_TICK_MS
  }

  /** Number of workflows currently armed across all watched projects. */
  get armedCount(): number {
    let n = 0
    for (const p of this.projects.values()) n += p.armed.size
    return n
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.scheduleTick()
  }

  stop(): void {
    this.running = false
    if (this.ticker !== null) this.d.clearTimer(this.ticker)
    this.ticker = null
    for (const p of this.projects.values()) this.teardown(p)
    this.projects.clear()
  }

  private scheduleTick(): void {
    if (!this.running) return
    this.ticker = this.d.setTimer(() => {
      this.ticker = null
      // A throw here would kill the ticker and silently stop every trigger in
      // the app, so the whole pass is guarded and we always re-arm. The pass reads git on the thread pool, so the next
      // tick is armed when it has finished: two never overlap.
      let pass: Promise<void>
      try { pass = Promise.resolve(of25Wrap('lt13:triggers', () => this.tick())) } catch (e) { pass = Promise.reject(e) }
      void pass
        .catch((e) => { this.log(`tick failed: ${(e as Error)?.message}`) })
        .finally(() => { this.scheduleTick() })
    }, this.tickMs)
  }

  /** Register a project directory. Idempotent â€” re-registering just re-arms. */
  watchProject(cwd: string): void {
    if (!cwd) return
    if (!this.projects.has(cwd)) {
      this.projects.set(cwd, {
        cwd,
        armed: new Map(),
        watcher: null,
        gate: null,
        filter: null,
        pendingNames: new Set(),
        pendingOverflow: false,
        state: {},
        stateDirty: false,
        rearming: null,
        rearmAgain: false,
        stateLoaded: false,
        warnedUntrusted: false,
      })
    }
    this.rearm(cwd)
  }

  unwatchProject(cwd: string): void {
    const p = this.projects.get(cwd)
    if (!p) return
    this.teardown(p)
    this.projects.delete(cwd)
  }

  private teardown(p: Project): void {
    try {
      p.watcher?.close()
    } catch {
      /* a watcher that already died is fine */
    }
    p.watcher = null
    p.gate?.dispose()
    p.gate = null
    p.filter?.close()
    p.filter = null
    p.pendingNames.clear()
    p.pendingOverflow = false
  }

  /** Re-arm every watched project. A GLOBAL workflow is armed in all of them,
   *  so saving one has to touch more than the project you saved it from. */
  rearmAll(): void {
    for (const cwd of [...this.projects.keys()]) this.rearm(cwd)
  }

  /** Re-read a project's workflows from disk and arm the non-manual ones. With `listFs` the reading happens on the
   *  thread pool and the arming follows it (see whenArmed). */
  rearm(cwd: string): void {
    const p = this.projects.get(cwd)
    if (!p) return
    if (this.d.listFs) {
      void this.rearmOffMain(p)
      return
    }
    let workflows: Workflow[] = []
    try {
      workflows = listWorkflowsFull(workflowsDir(cwd), this.d.fs, 'project')
    } catch (e) {
      this.log(`could not list workflows in ${cwd}: ${(e as Error)?.message}`)
      return
    }
    // Global workflows arm in EVERY watched project. Their trigger state is
    // keyed per project, so the same nightly cron fires once per repo you have
    // open rather than once globally — which is what "reusable" has to mean for
    // a workflow whose whole point is to act on the project it runs in.
    if (this.d.globalDir) {
      try {
        workflows = [...workflows, ...listWorkflowsFull(globalWorkflowsDir(this.d.globalDir), this.d.fs, 'global')]
      } catch (e) {
        this.log(`could not list global workflows: ${(e as Error)?.message}`)
      }
    }
    p.state = this.loadState(cwd)
    this.arm(p, workflows, (wf) => this.seedGit(p, wf))
  }

  /** Settles when the project's asynchronous arm (if any) has finished. Tests, and nothing on a hot path. */
  whenArmed(cwd: string): Promise<void> {
    return this.projects.get(cwd)?.rearming ?? Promise.resolve()
  }

  private rearmOffMain(p: Project): Promise<void> {
    if (p.rearming) {
      // A `cd` storm or a run of tab switches: one arm runs, one more follows it, the rest fold into that one.
      p.rearmAgain = true
      return p.rearming
    }
    const run = async (): Promise<void> => {
      try {
        do {
          p.rearmAgain = false
          try {
            await this.rearmOnceOffMain(p)
          } catch (e) {
            this.log(`could not arm ${p.cwd}: ${(e as Error)?.message}`)
          }
        } while (p.rearmAgain && this.projects.get(p.cwd) === p)
      } finally {
        p.rearming = null
      }
    }
    p.rearming = run()
    return p.rearming
  }

  private async rearmOnceOffMain(p: Project): Promise<void> {
    const lfs = this.d.listFs as AsyncListFs
    let workflows: Workflow[] = []
    try {
      workflows = await listWorkflowsFullAsync(workflowsDir(p.cwd), lfs, 'project')
    } catch (e) {
      this.log(`could not list workflows in ${p.cwd}: ${(e as Error)?.message}`)
      return
    }
    if (this.d.globalDir) {
      try {
        workflows = [...workflows, ...(await listWorkflowsFullAsync(globalWorkflowsDir(this.d.globalDir), lfs, 'global'))]
      } catch (e) {
        this.log(`could not list global workflows: ${(e as Error)?.message}`)
      }
    }
    if (!p.stateLoaded) {
      const loaded = await this.loadStateAsync(p.cwd, lfs)
      if (this.projects.get(p.cwd) !== p) return
      // Anything the tick or a run recorded while the file was being read is newer than the file.
      if (!p.stateLoaded) p.state = { ...loaded, ...p.state }
      p.stateLoaded = true
    }
    // The git seeds, read on the thread pool before arming (seedGit's synchronous reads, answered in advance).
    const seeds = new Map<string, { sha: string; ref: string }>()
    const gfs = this.asyncFs()
    for (const wf of workflows) {
      const type = wf.trigger?.type
      if (type !== 'gitCommit' && type !== 'gitPush') continue
      if (p.state[wf.id]?.sha !== undefined) continue
      const gitDir = await gitDirOfAsync(p.cwd, gfs)
      if (!gitDir) break
      const ref = await targetRefAsync(type, wf.trigger.config ?? {}, gitDir, gfs)
      if (!ref) continue
      const sha = await resolveRefAsync(gitDir, ref, gfs)
      if (sha) seeds.set(wf.id, { sha, ref })
    }
    if (this.projects.get(p.cwd) !== p) return // unwatched (or stopped) while reading
    this.arm(p, workflows, (wf) => {
      const seed = seeds.get(wf.id)
      const st = (p.state[wf.id] ??= {})
      if (!seed || st.sha !== undefined) return
      st.sha = seed.sha
      st.ref = seed.ref
      p.stateDirty = true
    })
  }

  private async loadStateAsync(cwd: string, lfs: AsyncListFs): Promise<ProjectState> {
    const f = this.stateFile(cwd)
    try {
      if (!(await lfs.exists(f))) return {}
      const parsed = JSON.parse(await lfs.readText(f))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ProjectState) : {}
    } catch {
      return {}
    }
  }

  /** Arm the non-manual workflows of `p` (pure: every read it needs was made before), then watch and flush. */
  private arm(p: Project, workflows: Workflow[], seed: (wf: Workflow) => void): void {
    p.armed.clear()

    for (const wf of workflows) {
      const type = wf.trigger?.type
      if (!type || type === 'manual') continue
      const cfg = wf.trigger.config ?? {}
      if (type === 'schedule') {
        const cron = parseCron(cfg.cron ?? '')
        if (!cron) {
          this.log(`workflow "${wf.name}" has an invalid cron (${JSON.stringify(cfg.cron ?? '')}) â€” not armed`)
          continue
        }
        // Seed on first arm so a cron that matched a minute ago doesn't fire
        // the instant you save the workflow.
        const st = (p.state[wf.id] ??= {})
        if (st.lastFiredAt === undefined) {
          st.lastFiredAt = this.d.now()
          p.stateDirty = true
        }
        p.armed.set(wf.id, { workflow: wf, cron, catchUp: cfg.catchUp !== '0' })
        continue
      }
      if (type === 'gitCommit' || type === 'gitPush') {
        p.armed.set(wf.id, { workflow: wf, catchUp: false })
        seed(wf)
        continue
      }
      if (type === 'fileWatch') {
        p.armed.set(wf.id, { workflow: wf, catchUp: false })
      }
    }

    this.syncWatcher(p)
    this.flushState(p)
  }

  /** Record the current sha for a git trigger without firing. Called on every
   *  arm, so a workflow only ever fires on a transition observed while armed. */
  private seedGit(p: Project, wf: Workflow): void {
    const st = (p.state[wf.id] ??= {})
    if (st.sha !== undefined) return
    const gitDir = gitDirOf(p.cwd, this.d.fs)
    if (!gitDir) return
    const ref = targetRef(wf, gitDir, this.d.fs)
    if (!ref) return
    const sha = resolveRef(gitDir, ref, this.d.fs, this.readBytes)
    if (!sha) return
    st.sha = sha
    st.ref = ref
    p.stateDirty = true
  }

  /** One watcher per project, shared by every fileWatch workflow in it. */
  private syncWatcher(p: Project): void {
    const wants = [...p.armed.values()].some(a => a.workflow.trigger.type === 'fileWatch')
    if (wants && !p.watcher) {
      p.filter = createIgnoreFilter({ root: p.cwd, names: EXTRA_IGNORED, probeNested: this.d.probeNested })
      p.gate = createRunGate({
        mode: 'trailing',
        // The longest debounce any armed fileWatch workflow asked for, but never under the shared
        // once-per-window floor: a burst becomes one run, not one per event. A caller that injects a
        // shorter default debounce (tests only) lowers the floor to it.
        windowMs: () => Math.max(Math.min(WATCH_MIN_INTERVAL_MS, this.d.defaultDebounceMs ?? WATCH_MIN_INTERVAL_MS), this.fileWatchDebounceMs(p)),
        setTimer: (fn, ms) => this.d.setTimer(fn, ms),
        clearTimer: (t) => this.d.clearTimer(t),
        now: this.d.now,
        label: `fileWatch ${p.cwd}`,
        log: (m) => this.log(m),
        run: () => this.runFileWatch(p),
      })
      try {
        p.watcher = this.d.watch(p.cwd, (ev, filename) => this.onFileEvent(p, filename, ev))
      } catch (e) {
        this.log(`could not watch ${p.cwd}: ${(e as Error)?.message}`)
        p.watcher = null
        p.gate.dispose()
        p.gate = null
        p.filter.close()
        p.filter = null
      }
    } else if (!wants && p.watcher) {
      this.teardown(p)
    }
  }

  /** The longest debounce among the project's armed fileWatch workflows (their own `debounceMs`, else
   *  the default), or 0 when none is armed. */
  private fileWatchDebounceMs(p: Project): number {
    return Math.max(
      ...[...p.armed.values()]
        .filter(a => a.workflow.trigger.type === 'fileWatch')
        .map(a => Number(a.workflow.trigger.config?.debounceMs) || (this.d.defaultDebounceMs ?? DEFAULT_DEBOUNCE_MS)),
      0,
    )
  }

  private onFileEvent(p: Project, filename: string | null, event?: string): void {
    if (!p.gate || !p.filter) return
    if (event === 'overflow') {
      // A storm closed an OS watch (shedWatch.ts) and it is back: files changed that were never heard.
      p.pendingOverflow = true
      p.gate.note()
      return
    }
    if (!filename) return
    const name = String(filename)
    if (p.filter.shouldIgnore(name, event)) return
    if (p.pendingNames.size < MAX_PENDING_NAMES) p.pendingNames.add(name)
    else p.pendingOverflow = true
    p.gate.note()
  }

  /** The gate's run: match every file name seen since the last one against each armed fileWatch
   *  workflow. Runs at most once per window and never twice at once (the gate), so a burst of
   *  thousands of events is one pass here. */
  private runFileWatch(p: Project): void {
    const names = [...p.pendingNames]
    const overflow = p.pendingOverflow
    p.pendingNames.clear()
    p.pendingOverflow = false
    for (const a of p.armed.values()) {
      if (a.workflow.trigger.type !== 'fileWatch') continue
      const hit = overflow ? '(many files)' : names.find(n => this.pathMatches(a.workflow, n))
      if (hit === undefined) continue
      this.fire(p, a.workflow, `file change: ${hit}`)
    }
  }

  /** `paths` is a comma-separated list of path prefixes, matched against the
   *  project-relative path with separators normalized. Empty = whole project. */
  private pathMatches(wf: Workflow, filename: string): boolean {
    const raw = (wf.trigger.config?.paths ?? '').trim()
    if (!raw) return true
    const norm = filename.replace(/\\/g, '/')
    return raw
      .split(',')
      .map(s => s.trim().replace(/\\/g, '/').replace(/^\.\//, ''))
      .filter(Boolean)
      .some(prefix => norm === prefix || norm.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`) || norm.startsWith(prefix))
  }

  /** One evaluation pass over every armed schedule and git trigger. */
  async tick(): Promise<void> {
    const now = this.d.now()
    for (const p of [...this.projects.values()]) {
      for (const a of [...p.armed.values()]) {
        // A project closed, or a workflow disarmed, while an earlier read was awaiting the disk.
        if (this.projects.get(p.cwd) !== p || p.armed.get(a.workflow.id) !== a) continue
        const type = a.workflow.trigger.type
        if (type === 'schedule') this.checkSchedule(p, a, now)
        // SHED skips only the git check (the sha is remembered, so a commit made meanwhile fires on the first calm
        // tick). Never cron: a non-catch-up schedule looks back only 3 ticks, so a skipped tick would drop its slot.
        else if ((type === 'gitCommit' || type === 'gitPush') && !gitChecksPaused) await this.checkGit(p, a)
      }
      this.flushState(p)
    }
  }

  private asyncFs(): AsyncFsLike {
    return this.d.fsAsync ?? asAsync(this.d.fs, this.readBytes)
  }

  private checkSchedule(p: Project, a: Armed, now: number): void {
    if (!a.cron) return
    const st = (p.state[a.workflow.id] ??= {})
    const last = st.lastFiredAt ?? now
    // Without catch-up we only look back far enough to cover the tick we may
    // have just missed; with it, a run due while the app was closed still fires.
    const lookback = a.catchUp ? MAX_CATCHUP_MS : this.tickMs * 3
    if (!dueSince(a.cron, last, now, lookback)) return
    this.fire(p, a.workflow, `schedule: ${a.workflow.trigger.config?.cron ?? ''}`)
  }

  private async checkGit(p: Project, a: Armed): Promise<void> {
    const wf = a.workflow
    const fs = this.asyncFs()
    const gitDir = await gitDirOfAsync(p.cwd, fs)
    if (!gitDir) return
    const ref = await targetRefAsync(wf.trigger.type, wf.trigger.config ?? {}, gitDir, fs)
    if (!ref) return
    const sha = await resolveRefAsync(gitDir, ref, fs)
    if (!sha) return
    // The project was closed, or this workflow disarmed, while the refs were being read.
    if (this.projects.get(p.cwd) !== p || p.armed.get(wf.id) !== a) return
    const st = (p.state[wf.id] ??= {})
    // Unseeded, or the ref itself changed (branch switch / checkout): adopt the
    // new position silently. Only movement OF THE SAME ref is a commit/push.
    if (st.sha === undefined || st.ref !== ref) {
      st.sha = sha
      st.ref = ref
      p.stateDirty = true
      return
    }
    if (st.sha === sha) return
    const what = wf.trigger.type === 'gitCommit' ? 'commit' : 'push'
    // Only adopt the new sha once the run actually started. If the workspace is
    // untrusted, a previous run is still going, or we're inside the refire
    // cooldown, the sha stays put and the next tick retries â€” a commit made
    // during a run is deferred, never dropped.
    if (this.fire(p, wf, `${what} on ${ref} â†’ ${sha.slice(0, 8)}`)) {
      st.sha = sha
      st.ref = ref
      p.stateDirty = true
    }
  }

  /**
   * Attempt a run. Returns false when the run was NOT started â€” the caller uses
   * that to leave its trigger state untouched so the same commit/push is retried
   * on the next tick instead of being silently swallowed.
   */
  private fire(p: Project, wf: Workflow, reason: string): boolean {
    const key = `${p.cwd}::${wf.id}`
    if (this.inFlight.has(key)) return false
    if (!this.d.isTrusted(p.cwd)) {
      if (!p.warnedUntrusted) {
        p.warnedUntrusted = true
        this.log(`${p.cwd} is not a trusted workspace â€” automatic runs are held`)
      }
      return false
    }
    p.warnedUntrusted = false
    const now = this.d.now()
    const st = (p.state[wf.id] ??= {})
    if (st.lastFiredAt !== undefined && now - st.lastFiredAt < MIN_REFIRE_MS) return false
    this.inFlight.add(key)
    this.log(`firing "${wf.name}" (${reason})`)
    let result: unknown
    try {
      result = this.d.fire(p.cwd, wf.id, reason, wf.scope)
    } catch (e) {
      this.inFlight.delete(key)
      this.log(`run of "${wf.name}" failed to start: ${(e as Error)?.message}`)
      return false
    }
    st.lastFiredAt = now
    p.stateDirty = true
    this.flushState(p)
    // Hold the guard until the run settles when `fire` gave us a promise;
    // otherwise release immediately and let MIN_REFIRE_MS do the throttling.
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      ;(result as Promise<unknown>).then(
        () => this.inFlight.delete(key),
        () => this.inFlight.delete(key),
      )
    } else {
      this.inFlight.delete(key)
    }
    return true
  }

  // â”€â”€ state persistence â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private stateFile(cwd: string): string {
    return join(workflowsDir(cwd), STATE_FILE)
  }

  private loadState(cwd: string): ProjectState {
    const f = this.stateFile(cwd)
    try {
      if (!this.d.fs.existsSync(f)) return {}
      const parsed = JSON.parse(this.d.fs.readFileSync(f, 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ProjectState) : {}
    } catch {
      // A corrupt state file must not wedge triggers â€” start clean. The seeding
      // path then re-adopts current shas without firing.
      return {}
    }
  }

  private flushState(p: Project): void {
    if (!p.stateDirty) return
    p.stateDirty = false
    try {
      const file = this.stateFile(p.cwd)
      const text = JSON.stringify(p.state, null, 2)
      // The app writes it on the thread pool (offMainFiles makes the folder too); a fake fs, as before.
      if (this.d.fsAsync) {
        void offMainFiles.write(file, text).catch((e) => { this.log(`could not persist trigger state for ${p.cwd}: ${(e as Error)?.message}`) })
      } else {
        const dir = workflowsDir(p.cwd)
        if (!this.d.fs.existsSync(dir)) this.d.fs.mkdirSync(dir, { recursive: true })
        this.d.fs.writeFileSync(file, text)
      }
    } catch (e) {
      this.log(`could not persist trigger state for ${p.cwd}: ${(e as Error)?.message}`)
    }
  }

  private log(msg: string): void {
    this.d.log?.(`[workflow-trigger] ${msg}`)
  }
}
