// Paces a compile's progress on its way to the page (TYPEFLAKE), one run at a time (FLAKES R1, FR-1).
//
// A compile's reads post progress in twentieths of a point, up to 700 a pass, so the bar keeps moving on a big
// folder read slowly. On a project read in half a second that is some 1,400 events a second, and each one was an
// IPC to the page and a render of the whole world pane, while a person types on a machine with nothing to spare
// (macOS CI: three cores, the compile on one, GPU drawing in software). The page shows one bar; ten moves a second
// is all it can use. So: a lane's first event, a new stage and the end (100) go at once; within a stage, at most
// one event an interval, and the latest one at the interval's end, so the bar never stops short of where it got to.
//
// Each run (a compile, a relayout, a clone the page asked for) owns its lane, and its progress carries the run's id from
// where the host made it (FLAKES R2, FX-1): an event goes to its own run's lane only, while that run is open, and is
// dropped once the run has settled or when no run of that id was begun here. Nothing is given to a run by its project.
// The run's settling, the project's removal, its updated message and stop each drop its lane: what it held is thrown
// away and its timer cleared, before the caller sends the settle or updated message, so no progress of a run reaches
// the page after the run has settled. Progress no run claims (a watcher's recompile, a background refresh) has a lane
// of its project, which a new run of the project drops too.
//
// FLAKES R3 (FR3-1): progress no run claims shows only while no run of its project is open, so it never moves the bar
// of a run the page waits on, and a run's lane is the only one of its project that can hold anything while it is open:
// its end leaves nothing of the project's to go after it (Opus L4). A run begun with the page's ask (its own number
// for the call it waits on) carries the ask on every event it sends, so the page shows that call's run and no other.
//
// FLAKES R4 (FR4-1, Opus L3): a page that opens on a project while a run of it is open asks for that run (openRun) and
// shows its progress by its id. Such a run, once it ends, sends one last event with `done`, so that page lets go of it.
import type { WorldProgressEvent } from '../../shared/world/types'

export const PROGRESS_PACE_MS = 100

/** Whose progress a run is: its folder (empty for a clone, which has none yet) and its project key. */
export interface ProgressOwner {
  root: string
  key: string
  /** The page's number for the call that began the run, carried on each of its events (FR3-1). */
  ask?: number
}

export interface ProgressPacer {
  push: (e: WorldProgressEvent) => void
  /** Opens a run: drops the project's lane with no run and returns the run's id, which its progress carries. */
  begin: (owner: ProgressOwner) => number
  /** Closes a run (it settled): drops its lane. A run ended twice, or never begun, does nothing. */
  end: (run: number) => void
  /** The newest open run of the project, for a page that opens on it, or null (FR4-1): its end sends `done`. */
  openRun: (owner: ProgressOwner) => number | null
  /** The page's ask for an open run, carried on the run's updated messages too (FR4-1); none for a run settled. */
  askOf: (run: number) => number | undefined
  /** Drops the project's lanes (its updated message, its removal). */
  drop: (key: string, root?: string) => void
  stop: () => void
}

interface Lane extends ProgressOwner {
  stage: string
  at: number
  pending: WorldProgressEvent | null
  timer: ReturnType<typeof setTimeout> | null
}

// An empty folder or key names nothing: a clone has no folder yet, a bare name no key.
const same = (a: ProgressOwner, b: ProgressOwner): boolean => (a.root !== '' && a.root === b.root) || (a.key !== '' && a.key === b.key)

export function paceProgress(send: (e: WorldProgressEvent) => void, ms = PROGRESS_PACE_MS): ProgressPacer {
  let seq = 0
  const runs: Array<ProgressOwner & { id: number; attached?: true }> = []
  /** Whether a run of this project (by folder or key) is open. */
  const open = (owner: ProgressOwner): boolean => runs.some((r) => same(r, owner))
  // A run's lane is `r<id>`; progress no run claims has `k<project key>`.
  const lanes = new Map<string, Lane>()
  const close = (id: string): void => {
    const lane = lanes.get(id)
    if (!lane) return
    if (lane.timer) clearTimeout(lane.timer)
    lanes.delete(id)
  }
  const dropOwned = (owner: ProgressOwner, unclaimedOnly = false): void => {
    for (const [id, lane] of [...lanes]) if ((!unclaimedOnly || id.startsWith('k')) && same(lane, owner)) close(id)
  }
  const flush = (lane: Lane): void => {
    lane.timer = null
    // Only ever set with a pending event, and closing the lane clears it, so there is always one to send.
    const e = lane.pending as WorldProgressEvent
    lane.pending = null
    lane.at = Date.now()
    send(e)
  }
  return {
    push: (pushed) => {
      // Only a run's end says it is over, with its number (end, below): progress pushed saying so is no run's end, and is
      // dropped, so every done the page hears names its run (FLAKES R10, lead: the pane's done handler goes on it).
      if (pushed.done !== undefined) return
      const now = Date.now()
      // A run's progress is its own run's only, while that run is open; progress of no run is its project's.
      const run = pushed.run === undefined ? undefined : runs.find((r) => r.id === pushed.run)
      if (pushed.run !== undefined && !run) return
      // Progress of no run, while a run of its project is open, is not that run's: dropped (FR3-1, Opus L4).
      if (!run && open({ root: pushed.root, key: pushed.projectKey })) return
      const e = run?.ask !== undefined ? { ...pushed, ask: run.ask } : pushed
      const id = run ? `r${run.id}` : `k${e.projectKey}`
      const lane = lanes.get(id)
      if (!lane) {
        lanes.set(id, { ...(run ? { root: run.root, key: run.key } : { root: e.root, key: e.projectKey }), stage: e.stage, at: now, pending: null, timer: null })
        send(e)
        return
      }
      if (lane.stage !== e.stage || e.pct >= 100 || now - lane.at >= ms) {
        if (lane.timer) clearTimeout(lane.timer)
        lane.timer = null
        lane.pending = null
        lane.stage = e.stage
        lane.at = now
        send(e)
        return
      }
      lane.pending = e
      if (!lane.timer) lane.timer = setTimeout(() => flush(lane), ms - (now - lane.at))
    },
    begin: (owner) => {
      dropOwned(owner, true)
      runs.push({ ...owner, id: ++seq })
      return seq
    },
    end: (run) => {
      const i = runs.findIndex((r) => r.id === run)
      const ended = i >= 0 ? runs.splice(i, 1)[0] : undefined
      close(`r${run}`)
      // A page that opened on the run hears it is over, after anything the run held was dropped (FR4-1).
      if (ended?.attached) send({ root: ended.root, projectKey: ended.key, stage: '', pct: 100, run, ...(ended.ask !== undefined ? { ask: ended.ask } : {}), done: true })
    },
    openRun: (owner) => {
      for (let i = runs.length - 1; i >= 0; i--) {
        const r = runs[i]
        if (!same(r, owner)) continue
        r.attached = true
        return r.id
      }
      return null
    },
    askOf: (run) => runs.find((r) => r.id === run)?.ask,
    drop: (key, root = '') => {
      dropOwned({ root, key })
    },
    stop: () => {
      for (const id of [...lanes.keys()]) close(id)
      runs.length = 0
    }
  }
}
