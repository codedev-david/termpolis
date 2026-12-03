// gitWatcher: giving a repository's watch back without blocking the main process (GITUNWATCH).
//
// On macOS every directory watch is an FSEvents path, and closing one blocks the calling thread while libuv
// rebuilds the process-wide stream over every path still watched (one fseventsd round trip per close). The
// registry used to close every handle of a root inside git:unwatch, so a pane remount (split/unsplit) held
// the main loop for 10-36 ms. Now:
//   - the last remove PARKS the root for a grace period with its handles open, and an add in that time takes
//     it back with nothing closed or reopened (a remount costs no OS call at all);
//   - when the grace ends, its handles are closed ONE PER EVENT-LOOP TURN, across every root being released;
//   - a root that is parked or being released delivers no event and runs no git work;
//   - closeAll (quit) still closes everything at once, each handle exactly once.
// Timers and turns are injected: nothing here waits on a clock.

import { describe, it, expect, vi } from 'vitest'
import { createGitWatcherRegistry, createCwdWatchTable, type GitWatcherDeps, type WatchHandle } from '../../src/main/gitWatcher'

type Listener = (event: string, filename: string | Buffer | null) => void
interface Opened { path: string; listener: Listener; closed: number; handle: WatchHandle }

function rig(opts: { throwOnClose?: (path: string) => boolean; extra?: Partial<GitWatcherDeps> } = {}) {
  const opened: Opened[] = []
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean; ran: boolean }> = []
  const turns: Array<() => void> = []
  const onChange = vi.fn()
  const watch = vi.fn((path: string, _o: unknown, listener: Listener): WatchHandle => {
    const rec: Opened = {
      path, listener, closed: 0,
      handle: {
        close: () => {
          rec.closed++
          if (opts.throwOnClose?.(path)) throw new Error('ENOENT: the directory is gone')
        },
      },
    }
    opened.push(rec)
    return rec.handle
  })
  const setTimer = vi.fn((fn: () => void, ms: number) => {
    timers.push({ fn, ms, cleared: false, ran: false })
    return timers.length as unknown as ReturnType<typeof setTimeout>
  })
  const clearTimer = vi.fn((t: unknown) => { timers[(t as number) - 1].cleared = true })
  const deps: GitWatcherDeps & Record<string, unknown> = {
    watch: watch as unknown as GitWatcherDeps['watch'],
    onChange,
    setTimer: setTimer as unknown as GitWatcherDeps['setTimer'],
    clearTimer: clearTimer as unknown as GitWatcherDeps['clearTimer'],
    throttleMs: 400,
    yieldTurn: (fn: () => void) => { turns.push(fn) },
    ...opts.extra,
  }
  const reg = createGitWatcherRegistry(deps)
  return {
    reg, watch, opened, timers, turns, onChange, setTimer, clearTimer,
    of: (root: string) => opened.filter((o) => o.path === root || o.path === `${root}/.git`),
    closes: () => opened.reduce((n, o) => n + o.closed, 0),
    /** The grace timers the registry set (the throttle uses 400 ms). */
    graces: () => timers.filter((t) => t.ms !== 400),
    fireGraces: () => { for (const t of timers) if (t.ms !== 400 && !t.cleared && !t.ran) { t.ran = true; t.fn() } },
    /** Run one event-loop turn's worth of queued work. */
    turn: () => { const fn = turns.shift(); fn?.() },
    drain: () => { let n = 0; while (turns.length && n++ < 1000) turns.shift()!() },
  }
}

describe('releasing a root off the main loop (GITUNWATCH)', () => {
  it('the last remove closes NO OS handle on the calling turn', () => {
    const r = rig()
    r.reg.add('/repo')
    expect(r.opened).toHaveLength(2)
    r.reg.remove('/repo')
    expect(r.opened.map((o) => o.closed)).toEqual([0, 0])
  })

  it('parks for a 2 s grace, then closes ONE handle per event-loop turn, each exactly once', () => {
    const r = rig()
    r.reg.add('/repo')
    r.reg.remove('/repo')
    expect(r.graces().map((t) => t.ms), 'one grace timer of 2 s').toEqual([2000])
    expect(r.reg.watchedRoots(), 'a parked root is not watched').toEqual([])
    r.drain()
    expect(r.closes(), 'nothing closes before the grace ends').toBe(0)
    r.fireGraces()
    expect(r.closes(), 'the grace callback itself closes nothing').toBe(0)
    r.turn()
    expect(r.closes()).toBe(1)
    r.turn()
    expect(r.closes()).toBe(2)
    r.drain()
    expect(r.opened.map((o) => o.closed)).toEqual([1, 1])
  })

  it('an add during the grace takes the root back: nothing closed, nothing reopened, and events flow again', () => {
    const r = rig()
    r.reg.add('/repo')
    r.reg.remove('/repo')
    r.reg.add('/repo')
    expect(r.graces()[0].cleared, 'the grace is cancelled').toBe(true)
    expect(r.opened, 'no second set of handles').toHaveLength(2)
    expect(r.reg.watchedRoots()).toEqual(['/repo'])
    expect(r.reg.isWatching('/repo')).toBe(true)
    r.fireGraces(); r.drain()
    expect(r.closes()).toBe(0)
    r.opened[1].listener('change', 'src/a.ts')
    expect(r.onChange.mock.calls).toEqual([['/repo']])
    // ... and the revived root is released like any other when its last ref goes
    r.reg.remove('/repo')
    r.fireGraces(); r.drain()
    expect(r.opened.map((o) => o.closed)).toEqual([1, 1])
  })

  it('a parked root delivers no event and runs no git work, and its open throttle window is cancelled', () => {
    const r = rig()
    r.reg.add('/repo')
    r.opened[1].listener('change', 'src/a.ts')
    expect(r.onChange).toHaveBeenCalledTimes(1)
    r.opened[1].listener('change', 'src/b.ts') // a trailing fire is now pending
    const throttle = r.timers.find((t) => t.ms === 400)!
    r.reg.remove('/repo')
    expect(throttle.cleared, 'the pending trailing fire is cancelled').toBe(true)
    for (const o of r.opened) o.listener('change', 'index')
    r.opened[1].listener('rename', null)
    for (const t of r.timers) if (t.ms === 400 && !t.cleared) t.fn()
    expect(r.onChange).toHaveBeenCalledTimes(1)
    r.fireGraces()
    for (const o of r.opened) o.listener('change', 'HEAD') // released, handles not all closed yet
    expect(r.onChange).toHaveBeenCalledTimes(1)
  })

  it('a parked root asks the disk nothing: an event below a new directory starts no nested-repository probe', async () => {
    const probeNested = vi.fn(async () => false)
    const r = rig({ extra: { probeNested } })
    r.reg.add('/repo')
    r.opened[1].listener('change', 'live/a.ts')
    await Promise.resolve()
    expect(probeNested, 'a watched root does probe (the check below is not vacuous)').toHaveBeenCalledTimes(1)
    r.reg.remove('/repo')
    r.opened[1].listener('rename', 'parked/a.ts')
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(probeNested).toHaveBeenCalledTimes(1)
  })

  it('an add while the old handles are still being closed opens a FRESH watch; the old ones still close once', () => {
    const r = rig()
    r.reg.add('/repo')
    const old = [...r.opened]
    r.reg.remove('/repo')
    r.fireGraces()
    r.turn()
    expect(r.closes()).toBe(1)
    r.reg.add('/repo')
    expect(r.opened, 'a new set, not the half-closed one').toHaveLength(4)
    const fresh = r.opened.slice(2)
    for (const o of old) o.listener('change', 'src/x.ts')
    expect(r.onChange, 'the half-closed watch is dead').not.toHaveBeenCalled()
    fresh[1].listener('change', 'src/x.ts')
    expect(r.onChange.mock.calls).toEqual([['/repo']])
    r.drain()
    expect(old.map((o) => o.closed)).toEqual([1, 1])
    expect(fresh.map((o) => o.closed)).toEqual([0, 0])
    expect(r.reg.watchedRoots()).toEqual(['/repo'])
  })

  it('the release is GLOBAL: one OS close per turn across every root being released', () => {
    const r = rig()
    r.reg.add('/a'); r.reg.add('/b'); r.reg.add('/c')
    r.reg.remove('/a'); r.reg.remove('/b'); r.reg.remove('/c')
    r.fireGraces()
    const seen: number[] = []
    while (r.turns.length) { r.turn(); seen.push(r.closes()) }
    expect(seen).toEqual([1, 2, 3, 4, 5, 6])
    expect(r.opened.every((o) => o.closed === 1)).toBe(true)
  })

  it('a handle that throws on close (its cwd vanished while parked) is closed once and the release goes on', () => {
    const r = rig({ throwOnClose: (p) => p === '/gone/.git' })
    r.reg.add('/gone')
    r.reg.remove('/gone')
    r.fireGraces()
    expect(() => r.drain()).not.toThrow()
    expect(r.opened.map((o) => o.closed)).toEqual([1, 1])
  })

  it('a handle that can detach is released one OS handle per turn, and its own close() is never called', () => {
    const r = rig()
    const parts: number[] = [0, 0, 0]
    const close = vi.fn()
    r.watch.mockImplementationOnce(() => ({
      close,
      detach: () => parts.map((_, i) => () => { parts[i]++ }),
    }) as WatchHandle)
    r.reg.add('/scoped')
    r.reg.remove('/scoped')
    r.fireGraces()
    r.turn()
    expect(parts.reduce((a, b) => a + b)).toBe(1)
    r.drain()
    expect(parts).toEqual([1, 1, 1])
    expect(close).not.toHaveBeenCalled()
    expect(r.opened[0].closed, 'the other handle is closed too').toBe(1)
  })

  it('closeAll (quit) closes every handle at once, each exactly once: watched, parked and half-released alike', () => {
    const r = rig()
    r.reg.add('/live'); r.reg.add('/live')
    r.reg.add('/parked'); r.reg.remove('/parked')
    r.reg.add('/half'); r.reg.remove('/half')
    const halfGrace = r.graces()[1]
    halfGrace.ran = true; halfGrace.fn()
    r.turn()
    expect(r.closes()).toBe(1)
    r.reg.closeAll()
    expect(r.opened.map((o) => o.closed), 'all six closed on this turn').toEqual([1, 1, 1, 1, 1, 1])
    expect(r.graces()[0].cleared, 'the parked grace is cancelled').toBe(true)
    expect(r.reg.watchedRoots()).toEqual([])
    r.fireGraces(); r.drain()
    expect(r.opened.map((o) => o.closed), 'nothing closed twice afterwards').toEqual([1, 1, 1, 1, 1, 1])
  })

  it('a root added again after its release finished is opened fresh and released again on its own', () => {
    const r = rig()
    r.reg.add('/repo'); r.reg.remove('/repo'); r.fireGraces(); r.drain()
    r.reg.add('/repo')
    expect(r.opened).toHaveLength(4)
    r.reg.remove('/repo'); r.fireGraces(); r.drain()
    expect(r.opened.map((o) => o.closed)).toEqual([1, 1, 1, 1])
  })

  it('a remove for a root that is already parked does nothing', () => {
    const r = rig()
    r.reg.add('/repo')
    r.reg.remove('/repo')
    r.reg.remove('/repo')
    expect(r.graces()).toHaveLength(1)
    r.fireGraces(); r.drain()
    expect(r.opened.map((o) => o.closed)).toEqual([1, 1])
  })

  it('a grace timer that cannot be set releases the root at once: logged once, each handle closed once, a re-add gets events', () => {
    const log = vi.fn()
    let id = 0
    const setTimer = (_fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      if (ms !== 400) throw new Error('no timers left')
      return ++id as unknown as ReturnType<typeof setTimeout>
    }
    const r = rig({ extra: { setTimer, clearTimer: () => {}, log } })
    r.reg.add('/repo'); r.reg.add('/other')
    expect(() => r.reg.remove('/repo')).not.toThrow()
    expect(r.closes(), 'still nothing closed on the calling turn').toBe(0)
    expect(r.reg.watchedRoots()).toEqual(['/other'])
    r.drain()
    expect(r.of('/repo').map((o) => o.closed), 'each handle closed exactly once').toEqual([1, 1])
    r.reg.remove('/other'); r.drain()
    expect(log.mock.calls, 'one line for the one cause').toEqual([[expect.stringMatching(/no grace timer for \/repo \(no timers left\)/)]])
    r.reg.add('/repo')
    const fresh = r.of('/repo').slice(2)
    expect(fresh, 'a fresh watch').toHaveLength(2)
    fresh[1].listener('change', 'src/a.ts')
    expect(r.onChange.mock.calls).toEqual([['/repo']])
    expect(r.opened.filter((o) => o.closed > 1)).toEqual([])
  })

  it('a submodule list that throws at once does not fail add: the root is watched, and released normally', () => {
    const r = rig({ extra: { readSubmodulePaths: () => { throw new Error('bad .gitmodules') } } })
    expect(() => r.reg.add('/repo')).not.toThrow()
    expect(r.reg.isWatching('/repo')).toBe(true)
    r.reg.remove('/repo'); r.fireGraces(); r.drain()
    expect(r.opened.map((o) => o.closed)).toEqual([1, 1])
    expect(r.reg.watchedRoots()).toEqual([])
  })

  it('through the cwd table: a failed grace timer still closes every handle once, and the cwd watched again gets events', async () => {
    const log = vi.fn()
    let failTimer = true
    const setTimer = (_fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      if (ms !== 400 && failTimer) { failTimer = false; throw new Error('no timers left') }
      return 1 as unknown as ReturnType<typeof setTimeout>
    }
    const r = rig({ extra: { setTimer, clearTimer: () => {}, log } })
    const t = createCwdWatchTable({ resolveRoot: async () => '/repo', registry: r.reg, log })
    expect(await t.watch('/repo/src')).toBe('/repo')
    expect(await t.unwatch('/repo/src')).toBe('/repo')
    r.drain()
    expect(r.opened.map((o) => o.closed)).toEqual([1, 1])
    expect(log).toHaveBeenCalledTimes(1)
    expect(await t.watch('/repo/src')).toBe('/repo')
    expect(r.opened).toHaveLength(4)
    r.opened[3].listener('change', 'src/a.ts')
    expect(r.onChange.mock.calls).toEqual([['/repo']])
  })

  it('defaults: a 2 s grace on the real timers, then one close per setImmediate turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate'] })
    try {
      const opened: Array<{ closed: number }> = []
      const reg = createGitWatcherRegistry({
        watch: () => { const rec = { closed: 0 }; opened.push(rec); return { close: () => { rec.closed++ } } },
        onChange: () => {},
      })
      reg.add('/repo')
      reg.remove('/repo')
      vi.advanceTimersByTime(1999)
      expect(opened.map((o) => o.closed)).toEqual([0, 0])
      vi.advanceTimersByTime(1)
      expect(opened.map((o) => o.closed), 'the grace callback closes nothing').toEqual([0, 0])
      vi.advanceTimersToNextTimer()
      expect(opened.map((o) => o.closed)).toEqual([1, 0])
      vi.advanceTimersToNextTimer()
      expect(opened.map((o) => o.closed)).toEqual([1, 1])
      expect(vi.getTimerCount(), 'nothing left scheduled').toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
