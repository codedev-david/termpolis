// watchHost: the git watch host's message handler (GITUNWATCH). The host runs the same registry main ran (ref counts,
// the release grace, closes stepped one per turn, each handle closed once); these pin the protocol around it: what
// each message does, that a malformed one does nothing, that a failure is reported to main once and never thrown, and
// that a change goes back as `changed`. The watch function, timers and turns are injected; nothing is forked.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createWatchHostHandler, WATCH_RECORD_ARG, type WatchHostReply } from '../../src/main/watchHost'
import { setWatchGatesPaused, watchGatesPaused, watchGatesShedCaps, WATCH_MIN_INTERVAL_MS } from '../../src/main/watchGuard'
import type { WatchFn, WatchHandle } from '../../src/main/gitWatcher'

type Listener = (event: string, filename: string | Buffer | null) => void

function rig(opts: { watchThrows?: (path: string) => boolean; probe?: () => unknown; postThrows?: () => boolean } = {}) {
  const posted: WatchHostReply[] = []
  const opened: Array<{ path: string; listener: Listener; closed: number }> = []
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  const turns: Array<() => void> = []
  const watch = vi.fn((path: string, _o: unknown, listener: Listener): WatchHandle => {
    if (opts.watchThrows?.(path)) throw new Error('EMFILE: too many open files')
    const rec = { path, listener, closed: 0 }
    opened.push(rec)
    return { close: () => { rec.closed++ } }
  })
  const host = createWatchHostHandler({
    post: (m) => {
      if (opts.postThrows?.()) throw new Error('channel closed')
      posted.push(m)
    },
    watch: watch as unknown as WatchFn,
    probe: opts.probe,
    registry: {
      setTimer: ((fn: () => void, ms: number) => { timers.push({ fn, ms, cleared: false }); return timers.length }) as never,
      clearTimer: ((t: number) => { timers[t - 1].cleared = true }) as never,
      yieldTurn: (fn) => { turns.push(fn) },
      readSubmodulePaths: async () => [],
      probeNested: async () => false,
    },
  })
  return {
    host, posted, opened, watch, timers, turns,
    closes: () => opened.reduce((n, o) => n + o.closed, 0),
    fireTimers: () => { for (const t of [...timers]) if (!t.cleared) { t.cleared = true; t.fn() } },
    runTurns: () => { while (turns.length) turns.shift()!() },
  }
}

afterEach(() => setWatchGatesPaused(false))

describe('watchHost: the handler', () => {
  it('add opens the root and its .git; a second add of the same root opens nothing more', () => {
    const r = rig()
    r.host.handle({ kind: 'add', root: '/repo' })
    const n = r.opened.length
    expect(n).toBeGreaterThan(0)
    expect(r.opened.map((o) => o.path)).toEqual(expect.arrayContaining(['/repo']))
    r.host.handle({ kind: 'add', root: '/repo' })
    expect(r.opened.length).toBe(n)
  })

  it('a change in the tree goes back to main as `changed`, and a second inside the throttle window waits', () => {
    const r = rig()
    r.host.handle({ kind: 'add', root: '/repo' })
    const tree = r.opened.find((o) => o.path === '/repo')!
    tree.listener('change', 'src/a.ts')
    expect(r.posted.filter((m) => m.kind === 'changed')).toEqual([{ kind: 'changed', root: '/repo' }])
    tree.listener('change', 'src/b.ts')
    expect(r.posted.filter((m) => m.kind === 'changed')).toHaveLength(1)
    // The window is main's old minimum interval (at most one repaint per 2 s per repository), not a zero-length one,
    // and its end sends the change that waited.
    expect(r.timers.filter((t) => !t.cleared).map((t) => t.ms)).toEqual([WATCH_MIN_INTERVAL_MS])
    r.fireTimers()
    expect(r.posted.filter((m) => m.kind === 'changed')).toHaveLength(2)
  })

  it('remove keeps the handles through the grace, then closes each one once, one per turn; nothing at the remove', () => {
    const r = rig()
    r.host.handle({ kind: 'add', root: '/repo' })
    r.host.handle({ kind: 'remove', root: '/repo' })
    expect(r.closes()).toBe(0)
    r.fireTimers()
    expect(r.closes()).toBe(0)
    r.runTurns()
    expect(r.closes()).toBe(r.opened.length)
    expect(r.opened.every((o) => o.closed === 1)).toBe(true)
  })

  it('an add inside the grace takes the root back with nothing closed or opened', () => {
    const r = rig()
    r.host.handle({ kind: 'add', root: '/repo' })
    const n = r.opened.length
    r.host.handle({ kind: 'remove', root: '/repo' })
    r.host.handle({ kind: 'add', root: '/repo' })
    r.fireTimers()
    r.runTurns()
    expect(r.closes()).toBe(0)
    expect(r.opened.length).toBe(n)
  })

  it('closeAll closes every handle once, at once', () => {
    const r = rig()
    r.host.handle({ kind: 'add', root: '/a' })
    r.host.handle({ kind: 'add', root: '/b' })
    r.host.handle({ kind: 'closeAll' })
    expect(r.opened.length).toBeGreaterThan(0)
    expect(r.opened.every((o) => o.closed === 1)).toBe(true)
  })

  it('gates pauses and resumes this process\'s run gates', () => {
    const r = rig()
    r.host.handle({ kind: 'gates', paused: true })
    expect(watchGatesPaused()).toBe(true)
    r.host.handle({ kind: 'gates', paused: false, staggerMs: 100 })
    expect(watchGatesPaused()).toBe(false)
    r.host.handle({ kind: 'gates', paused: 'yes' })
    expect(watchGatesPaused()).toBe(false)
  })

  it('gates carries the SHED caps into this process\'s run gates; caps that are not numbers are dropped (SRCSTALL)', () => {
    expect(watchGatesShedCaps).toBeTypeOf('function')
    const r = rig()
    r.host.handle({ kind: 'gates', paused: true, capMs: 3000, massCapMs: 30_000 })
    expect(watchGatesPaused()).toBe(true)
    expect(watchGatesShedCaps()).toEqual({ capMs: 3000, massCapMs: 30_000 })
    r.host.handle({ kind: 'gates', paused: false, staggerMs: 100 })
    expect(watchGatesShedCaps()).toBeNull()
    r.host.handle({ kind: 'gates', paused: true, capMs: 'x', massCapMs: 30_000 } as never)
    expect(watchGatesPaused()).toBe(true)
    expect(watchGatesShedCaps()).toBeNull()
    r.host.handle({ kind: 'gates', paused: false })
    r.host.handle({ kind: 'gates', paused: true, capMs: 3000, massCapMs: 'y' } as never)
    expect(watchGatesShedCaps()).toEqual({ capMs: 3000, massCapMs: 3000 })
  })

  it('probe answers with what the recorder says, null without one or when it throws', () => {
    const a = rig({ probe: () => ({ watchers: 2 }) })
    a.host.handle({ kind: 'probe', id: 4 })
    a.host.handle({ kind: 'probe', id: 'x' })
    expect(a.posted).toEqual([{ kind: 'probe', id: 4, data: { watchers: 2 } }])
    const b = rig()
    b.host.handle({ kind: 'probe', id: 5 })
    expect(b.posted).toEqual([{ kind: 'probe', id: 5, data: null }])
    const c = rig({ probe: () => { throw new Error('no') } })
    c.host.handle({ kind: 'probe', id: 6 })
    expect(c.posted).toEqual([{ kind: 'probe', id: 6, data: null }])
  })

  it('a malformed message does nothing', () => {
    const r = rig()
    for (const m of [null, undefined, 7, 'add', {}, { kind: 'add' }, { kind: 'add', root: '' }, { kind: 'remove', root: 3 }, { kind: 'explode' }]) {
      expect(() => r.host.handle(m)).not.toThrow()
    }
    expect(r.watch).not.toHaveBeenCalled()
    expect(r.posted).toEqual([])
  })

  it('a remove of a root it does not hold does nothing', () => {
    const r = rig()
    r.host.handle({ kind: 'remove', root: '/never' })
    expect(r.posted).toEqual([])
  })

  it('a watch that cannot open is not an error (the renderer poll covers that repository): nothing thrown or posted', () => {
    const r = rig({ watchThrows: () => true })
    expect(() => r.host.handle({ kind: 'add', root: '/a' })).not.toThrow()
    expect(r.watch).toHaveBeenCalled()
    expect(r.posted).toEqual([])
  })

  it('a registry that throws on add or remove is reported to main as `git watch: <op> <root> failed (<reason>)`, once per reason', () => {
    const r = rig()
    const reg = r.host.registry as unknown as { add: (root: string) => void; remove: (root: string) => void }
    reg.add = () => { throw new Error('add refused') }
    reg.remove = () => { throw 'remove refused' }
    r.host.handle({ kind: 'add', root: '/x' })
    r.host.handle({ kind: 'add', root: '/y' })
    r.host.handle({ kind: 'remove', root: '/x' })
    expect(r.posted).toEqual([
      { kind: 'log', msg: 'git watch: add /x failed (add refused)' },
      { kind: 'log', msg: 'git watch: remove /x failed (remove refused)' },
    ])
  })

  it('a closeAll that throws is reported, and a reason that cannot be printed reads as a fixed text', () => {
    const r = rig()
    const reg = r.host.registry as unknown as { closeAll: () => void }
    const unprintable = { toString: () => { throw new Error('no') } }
    reg.closeAll = () => { throw unprintable }
    r.host.handle({ kind: 'closeAll' })
    expect(r.posted).toEqual([{ kind: 'log', msg: 'git watch: closeAll  failed ([unprintable reason])' }])
  })

  it('a post that throws (main is gone) is swallowed', () => {
    const r = rig({ postThrows: () => true, probe: () => 1 })
    r.host.handle({ kind: 'add', root: '/repo' })
    const tree = r.opened.find((o) => o.path === '/repo')!
    expect(() => { tree.listener('change', 'a.ts'); r.fireTimers() }).not.toThrow()
    expect(() => r.host.handle({ kind: 'probe', id: 1 })).not.toThrow()
    const reg = r.host.registry as unknown as { add: (root: string) => void }
    reg.add = () => { throw new Error('x') }
    expect(() => r.host.handle({ kind: 'add', root: '/z' })).not.toThrow()
  })

  it('the recorder flag is the one main passes', () => {
    expect(WATCH_RECORD_ARG).toBe('--termpolis-watch-record')
  })
})
