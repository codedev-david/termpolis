import { expect } from 'vitest'
import { screen } from '@testing-library/react'
import type { WorldDoc, WorldProgressEvent, WorldUpdatedEvent } from '../../../src/shared/world/types'

/**
 * FLAKES R10 (brief item 9): what main has going, as the pane's bridge saw it, so neverBlank decides from the calls and
 * pushes themselves, never from what a test says. A compile or re-layout counts while its call is unanswered; a run counts
 * from main's attach answer, its progress, or a world or first map it pushed, until its done or its failure. Each worldGet
 * is numbered as it is sent (`sent`) and kept in `out` until it is answered; `endedAt` holds how many were sent when a
 * run's end was heard, so a fetch sent after that end is told apart from one sent before it.
 */
export interface Going { compiles: number; live: Set<number>; ended: Set<number>; sent: number; out: Set<number>; endedAt: Map<number, number> }
const fresh = (): Going => ({ compiles: 0, live: new Set(), ended: new Set(), sent: 0, out: new Set(), endedAt: new Map() })
let current = fresh()
/** What the newest bridge saw going (a test may clear it, to show neverBlank refuses what is over). */
export const going = (): Going => current
/** Each test starts with nothing going, render-only ones included. */
export const resetGoing = (): void => { current = fresh() }

const heardProgress = (g: Going, e: WorldProgressEvent): void => {
  if (e.run === undefined) return
  if (e.done === true) { g.live.delete(e.run); g.ended.add(e.run); g.endedAt.set(e.run, g.sent) } else if (!g.ended.has(e.run)) g.live.add(e.run)
}
const heardUpdated = (g: Going, e: WorldUpdatedEvent): void => {
  if (e.run === undefined) return
  if (typeof e.error === 'string') { g.live.delete(e.run); g.ended.add(e.run); g.endedAt.set(e.run, g.sent) } else if (!g.ended.has(e.run)) g.live.add(e.run)
}

/** window.termpolis as the pane sees it: the test's vi.fns, unchanged, with what main has going tracked on the way. */
export function watched<T extends object>(api: T): T {
  const g = fresh()
  current = g
  return new Proxy(api, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver) as unknown
      if (typeof v !== 'function') return v
      const fn = v as (...a: unknown[]) => unknown
      if (key === 'worldCompile' || key === 'worldRelayout') {
        return (...a: unknown[]) => {
          const p = fn(...a)
          if (p instanceof Promise) { g.compiles++; const done = (): void => { g.compiles-- }; p.then(done, done) }
          return p
        }
      }
      if (key === 'worldGet') {
        return (...a: unknown[]) => {
          const p = fn(...a)
          if (p instanceof Promise) { const id = ++g.sent; g.out.add(id); const done = (): void => { g.out.delete(id) }; p.then(done, done) }
          return p
        }
      }
      if (key === 'worldAttach') {
        return (...a: unknown[]) => {
          const p = fn(...a)
          if (p instanceof Promise) {
            p.then((r: unknown) => {
              const res = r as { success?: boolean; data?: unknown } | undefined
              if (res?.success === true && typeof res.data === 'number' && !g.ended.has(res.data)) g.live.add(res.data)
            }, () => undefined)
          }
          return p
        }
      }
      if (key === 'onWorldProgress') return (cb: (e: WorldProgressEvent) => void) => fn((e: WorldProgressEvent) => { heardProgress(g, e); cb(e) })
      if (key === 'onWorldUpdated') return (cb: (e: WorldUpdatedEvent) => void) => fn((e: WorldUpdatedEvent) => { heardUpdated(g, e); cb(e) })
      return v
    },
  })
}

/**
 * FLAKES R9 (Codex R8 LOW, Opus R8 N3), made real in R10 (brief item 9): the pane is never blank, nor left on what is over.
 * Once its opening fetch is answered, one of these holds: a world shown with no error page over it; the mapping bar while
 * a compile the pane asked for is unanswered or a run main has going is live (`going`, from the bridge); or a failure said
 * with its Try again (for a folder with nothing to map, its way out). A first map shown is fine only while the run it
 * names is live, or a compile is out, or that run's end was heard and a fetch sent after it is still unanswered (the
 * pane cannot act on the end before main's answer to it, FLAKES R10); the bar with neither is a stale mapping flag: both fail, as does "Opening
 * Lumopolis…" (F8-1). `lastLoad` is the world the viewer was last given.
 */
export function neverBlankFor(lastLoad: () => unknown): void {
  const g = current
  const goes = g.compiles > 0 || g.live.size > 0
  expect(screen.queryByTestId('world-loading')).toBeNull()
  // The error page is for a pane with nothing to show: a world under it (its Export, or a first map's notice) is covered.
  if (screen.queryByTestId('world-empty') !== null) {
    expect(screen.queryByTestId('world-export') ?? screen.queryByText(/Still reading the files/), 'a world under the error page').toBeNull()
  }
  if (screen.queryByTestId('world-failure') !== null) {
    const retry = screen.queryByTestId('world-retry')
    if (retry !== null) expect(retry.textContent, 'a Try again that says something else').toBe('Try again')
    else expect(screen.queryByTestId('world-choose-folder'), 'a failure with no way out').not.toBeNull()
    return
  }
  if (screen.queryByTestId('world-empty') !== null) {
    expect(screen.queryByTestId('world-mapping'), 'an empty pane with no bar').not.toBeNull()
    expect(goes, 'the bar shows with no run going').toBe(true)
    return
  }
  const shown = lastLoad() as (WorldDoc & { mapRun?: number }) | undefined
  expect(shown, 'no world shown').toBeDefined()
  // A first map says so, and only its notice tells: the viewer keeps one doc and the next as one load when they share
  // generatedAt, so its last load may be a first map under the complete world shown (R9's addfde19, undone by f7bd4cc8
  // and restored in R10), and the run it names is that load's.
  if (screen.queryByText(/Still reading the files/) !== null) {
    const run = shown?.mapRun
    const answering = typeof run === 'number' && g.ended.has(run) && [...g.out].some((id) => id > (g.endedAt.get(run) ?? Infinity))
    expect(g.compiles > 0 || (typeof run === 'number' && g.live.has(run)) || answering, 'a first map shows with no run going and no failure said').toBe(true)
  }
}
