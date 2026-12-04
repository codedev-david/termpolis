// codeWatch under the storm guard (src/main/codeWatch.ts + watchGuard.ts): what a re-index is and is
// not asked to do. The 100,000-event runs are in watcherFlood.test.ts; these are the single-case
// behaviours, each on counters: re-index calls, the files named in each, timers armed.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { watchRepo, fsBackedWatchDeps, SHED_MASS_FILES, type WatchDeps } from '../../src/main/codeWatch'
import { setWatchGatesPaused, SHED_WATCH_CAP_MS, SHED_WATCH_MASS_CAP_MS } from '../../src/main/watchGuard'
import { reindexWatchedChange } from '../../src/main/codeGraph'
import { repoListingNotes } from '../../src/main/codeIngest'
import os from 'os'
import path from 'path'

type Listener = (event: string, filename: string | null) => void

function harness(over: Partial<WatchDeps> = {}) {
  let listener: Listener = () => {}
  const timers = new Map<number, () => void>()
  let seq = 0
  const closed = { n: 0 }
  const deps: WatchDeps = {
    watch: (_dir, l) => { listener = l; return { close: () => { closed.n++ } } },
    reindex: vi.fn(),
    setTimer: (fn) => { const id = ++seq; timers.set(id, fn); return id },
    clearTimer: (t) => { timers.delete(t as number) },
    probeNested: async () => false,
    ...over,
  }
  return {
    deps,
    closed,
    emit: (n: string | null) => listener('change', n),
    raw: (e: string, n: string | null) => listener(e, n),
    flush: () => { const fns = [...timers.values()]; timers.clear(); for (const fn of fns) fn() },
    get armed() { return timers.size },
    get armedTotal() { return seq },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  setWatchGatesPaused(false)
})

describe('codeWatch storm guard', () => {
  it('a mass change (more than 2048 distinct files in one window) asks for a re-sweep instead of naming them', () => {
    const h = harness()
    watchRepo('/repo', h.deps)
    for (let i = 0; i < 2048; i++) h.emit(`src/gen/f${i}.ts`)
    h.flush()
    expect(h.deps.reindex).toHaveBeenLastCalledWith('/repo', expect.any(Array))
    expect((h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls[0][1]).toHaveLength(2048)
    for (let i = 0; i < 2049; i++) h.emit(`src/gen/g${i}.ts`)
    h.flush()
    expect((h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls[1][1]).toEqual([]) // "everything may have changed"
    // The next window is an ordinary one again: the overflow flag does not stick.
    h.emit('src/a.ts')
    h.flush()
    expect((h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls[2][1]).toEqual(['src/a.ts'])
  })

  it('an overflow (a storm closed an OS watch and it is back) makes the next run a full re-sweep: no names, and it does not stick', () => {
    const h = harness()
    watchRepo('/repo', h.deps)
    h.emit('src/a.ts')
    h.raw('overflow', 'src')
    h.flush()
    const calls = (h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual(['/repo', []]) // "everything may have changed": the whole repo is re-swept
    h.emit('src/b.ts')
    h.flush()
    expect(calls[1]).toEqual(['/repo', ['src/b.ts']]) // the next window is an ordinary one again
    h.raw('overflow', null) // a bare one (the root watch's) is the same
    h.flush()
    expect(calls[2]).toEqual(['/repo', []])
  })

  it('arms ONE timer however many events arrive in the window', () => {
    const h = harness()
    watchRepo('/repo', h.deps)
    for (let i = 0; i < 5000; i++) h.emit(`src/f${i % 50}.ts`)
    expect(h.armedTotal).toBe(1)
    expect(h.armed).toBe(1)
  })

  it.each([
    'Pods/Alamofire/Source.swift', '.turbo/cache/x.ts', 'node_modules/x/index.js', '.worktrees/wt1/src/a.ts',
    '.WORKTREES\\wt1\\src\\a.ts', '.claude/worktrees/x/src/a.ts', 'dist/a.js', '.git/hooks/x.js',
  ])('ignores %s: nothing is armed and nothing is re-indexed', (name) => {
    const h = harness()
    watchRepo('/repo', h.deps)
    h.emit(name)
    expect(h.armedTotal).toBe(0)
    h.flush()
    expect(h.deps.reindex).not.toHaveBeenCalled()
  })

  it('learns a nested repository from a .git event and stops indexing what happens inside it', () => {
    const h = harness()
    watchRepo('/repo', h.deps)
    h.emit('vendor/lib/.git/index') // not source, but it teaches the filter
    h.emit('vendor/lib/src/a.ts')
    h.flush()
    expect(h.deps.reindex).not.toHaveBeenCalled()
    h.emit('src/a.ts')
    h.flush()
    expect(h.deps.reindex).toHaveBeenCalledWith('/repo', ['src/a.ts'])
  })

  it('keeps indexing inside the nested repositories the last listing mapped, as it does the root\'s own files', async () => {
    let kept: string[] = []
    const nestedKept = vi.fn(() => kept)
    const h = harness({ nestedKept })
    watchRepo('/repo', h.deps)
    // Before the first listing lands, a nested repository's edits stay out; learning it asks for one re-sweep (below).
    h.emit('vendor/lib/.git/index')
    h.emit('vendor/lib/src/a.ts')
    h.flush()
    expect(h.deps.reindex).toHaveBeenCalledTimes(1)
    expect(h.deps.reindex).toHaveBeenLastCalledWith('/repo', [])
    // The listing maps vendor/lib: the next run picks that up, and its edits refresh the map.
    kept = ['vendor/lib']
    h.emit('src/root.ts')
    h.flush()
    expect(h.deps.reindex).toHaveBeenLastCalledWith('/repo', ['src/root.ts'])
    h.emit('vendor/lib/src/a.ts')
    h.flush()
    expect(h.deps.reindex).toHaveBeenLastCalledWith('/repo', ['vendor/lib/src/a.ts'])
    // A repository learned later is checked against the listing the moment it is learned.
    kept = ['vendor/lib', 'tools/sdk']
    h.emit('tools/sdk/.git/HEAD')
    h.emit('tools/sdk/x.ts')
    h.flush()
    expect(h.deps.reindex).toHaveBeenLastCalledWith('/repo', ['tools/sdk/x.ts'])
    // One the listing no longer maps (it was cut at the cap, say) drops out again.
    kept = ['tools/sdk']
    h.emit('src/root.ts')
    h.flush()
    const before = (h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls.length
    h.emit('vendor/lib/src/a.ts')
    h.flush()
    expect((h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before)
    // The listing is asked again on every run (a map lookup; it is only re-applied when it changed).
    const asked = nestedKept.mock.calls.length
    h.emit('src/root.ts')
    h.flush()
    expect(nestedKept.mock.calls.length).toBeGreaterThan(asked)
  })

  it('a nested repository the last listing does not map (a fresh clone) asks for one full re-sweep, which relists; the list is read again once it lands, so the first edit inside counts', async () => {
    let kept: string[] = []
    let land: () => void = () => {}
    const reindex = vi.fn((_root: string, files: string[]) =>
      files.length === 0 ? new Promise<void>((done) => { land = () => { kept = ['vendor/new']; done() } }) : undefined)
    const h = harness({ nestedKept: () => kept, reindex })
    watchRepo('/repo', h.deps)
    h.emit('vendor/new/.git/HEAD')
    h.flush()
    expect(reindex).toHaveBeenCalledTimes(1)
    expect(reindex).toHaveBeenLastCalledWith('/repo', [])
    // The re-sweep's listing maps the new repository; the watcher reads that the moment the run is done, with no
    // edit outside it needed first.
    land()
    await new Promise((r) => setImmediate(r))
    h.flush()
    h.emit('vendor/new/src/a.ts')
    h.flush()
    expect(reindex).toHaveBeenLastCalledWith('/repo', ['vendor/new/src/a.ts'])
    // Asked once per repository: one learned again, or one the listing leaves out on purpose, re-sweeps no more.
    h.emit('ignored/repo/.git/HEAD')
    h.flush()
    expect(reindex).toHaveBeenCalledTimes(3)
    expect(reindex).toHaveBeenLastCalledWith('/repo', [])
    land()
    await new Promise((r) => setImmediate(r))
    h.flush()
    h.raw('rename', 'ignored/repo') // forgotten, then learned again
    h.emit('ignored/repo/.git/index')
    h.flush()
    expect(reindex).toHaveBeenCalledTimes(3)
  })

  // HOLD-B #87 (WP1 F2): git never lists a folder its .gitignore covers, so a nested repository there never reaches the
  // listing, and the re-sweep it asks for maps nothing. A .cache/ of 40 clones asked for 40 full re-sweeps of a big repository.
  it('stops asking for re-sweeps once three of them mapped nothing new; one that mapped its repository does not count', async () => {
    let kept: string[] = []
    const reindex = vi.fn(() => undefined)
    const h = harness({ nestedKept: () => kept, reindex })
    watchRepo('/repo', h.deps)
    const fulls = (): number => reindex.mock.calls.filter((c) => (c as unknown[])[1] && ((c as unknown[])[1] as string[]).length === 0).length
    const learn = (dir: string): void => { h.emit(`${dir}/.git/HEAD`); h.flush() }
    learn('.cache/a')
    learn('.cache/b')
    expect(fulls()).toBe(2)
    // A fresh clone the listing maps: its re-sweep is not wasted.
    reindex.mockImplementationOnce(() => { kept = ['vendor/new']; return undefined })
    learn('vendor/new')
    expect(fulls()).toBe(3)
    learn('.cache/c') // the third that maps nothing
    expect(fulls()).toBe(4)
    for (const d of ['.cache/d', '.cache/e', 'vendor/later']) learn(d)
    expect(fulls()).toBe(4)
    // What the listing keeps is still indexed file by file.
    h.emit('vendor/new/src/a.ts')
    h.flush()
    expect(reindex).toHaveBeenLastCalledWith('/repo', ['vendor/new/src/a.ts'])
  })

  it('a re-sweep that fails is not counted as one that mapped nothing', async () => {
    const reindex = vi.fn(() => Promise.reject(new Error('index busy')))
    const h = harness({ nestedKept: () => [], reindex })
    watchRepo('/repo', h.deps)
    for (const d of ['.cache/a', '.cache/b', '.cache/c', '.cache/d']) {
      h.emit(`${d}/.git/HEAD`)
      h.flush()
      await new Promise((r) => setImmediate(r))
    }
    expect(reindex).toHaveBeenCalledTimes(4)
  })

  // holdb-codex-review: a re-sweep whose listing fails (the root unavailable: a drive gone, a network share down) resolves
  // with the graph it had, and listed nothing. It is not one that mapped nothing either. Through the real re-index path.
  it('a re-sweep whose listing fails (an unavailable root) resolves, and is not counted as one that mapped nothing', async () => {
    const root = path.join(os.tmpdir(), `termpolis-gone-${process.pid}-${Date.now()}`)
    const runs: Promise<unknown>[] = []
    const reindex = vi.fn((r: string, files: string[]) => {
      const run = reindexWatchedChange(r, files, async () => '')
      runs.push(run)
      return run
    })
    const h = harness({ nestedKept: () => repoListingNotes(root)?.nested ?? [], listed: () => repoListingNotes(root), reindex })
    watchRepo(root, h.deps)
    for (const d of ['.cache/a', '.cache/b', '.cache/c', '.cache/d']) {
      h.emit(`${d}/.git/HEAD`)
      h.flush()
      await Promise.all(runs)
      await new Promise((r) => setImmediate(r))
    }
    expect(repoListingNotes(root)).toBeNull()
    expect(reindex).toHaveBeenCalledTimes(4)
  }, 60_000)

  it('a re-sweep that listed the repository and mapped nothing it asked for is counted', () => {
    let listing = { n: 0 }
    const reindex = vi.fn(() => { listing = { n: listing.n + 1 }; return undefined })
    const h = harness({ nestedKept: () => [], listed: () => listing, reindex })
    watchRepo('/repo', h.deps)
    for (const d of ['.cache/a', '.cache/b', '.cache/c', '.cache/d']) { h.emit(`${d}/.git/HEAD`); h.flush() }
    expect(reindex).toHaveBeenCalledTimes(3)
  })

  it('compares a learned repository with the listing by the platform: case folded on Windows and macOS, as written on Linux', () => {
    const real = process.platform
    for (const [platform, sweeps] of [['linux', 1], ['win32', 0], ['darwin', 0]] as const) {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      try {
        const h = harness({ nestedKept: () => ['vendor/new'] })
        watchRepo('/repo', h.deps)
        h.emit('Vendor/New/.git/HEAD')
        h.flush()
        expect((h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls.length, platform).toBe(sweeps)
      } finally {
        Object.defineProperty(process, 'platform', { value: real, configurable: true })
      }
    }
  })

  it('a nested repository learned with no listing to keep it asks for no re-sweep', () => {
    const h = harness()
    watchRepo('/repo', h.deps)
    h.emit('vendor/new/.git/HEAD')
    h.flush()
    expect(h.deps.reindex).not.toHaveBeenCalled()
  })

  it('a nestedKept that throws is the same as none', () => {
    const h = harness({ nestedKept: () => { throw new Error('boom') } })
    watchRepo('/repo', h.deps)
    h.emit('vendor/lib/.git/index')
    h.emit('vendor/lib/src/a.ts')
    h.emit('src/a.ts')
    h.flush()
    expect(h.deps.reindex).toHaveBeenCalledWith('/repo', ['src/a.ts'])
  })

  it('learns a nested repository from the disk (async probe) with the default probe too', async () => {
    const probe = vi.fn(async (abs: string) => abs.replace(/\\/g, '/').endsWith('/vendor/lib'))
    const h = harness({ probeNested: probe })
    watchRepo('/repo', h.deps)
    h.emit('vendor/lib/src/first.ts')
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    h.flush()
    expect(h.deps.reindex).toHaveBeenCalledTimes(1) // the one event that taught us got through
    h.emit('vendor/lib/src/second.ts')
    h.flush()
    expect(h.deps.reindex).toHaveBeenCalledTimes(1)
  })

  it('a re-index that rejects is swallowed and does not stop the next one', async () => {
    const reindex = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined)
    const h = harness({ reindex })
    watchRepo('/repo', h.deps)
    h.emit('a.ts')
    h.flush()
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    h.emit('b.ts')
    h.flush()
    expect(reindex).toHaveBeenCalledTimes(2)
  })

  it('does not start a second re-index while the first is still running', async () => {
    let finish!: () => void
    const reindex = vi.fn(() => new Promise<void>((r) => { finish = r }))
    const h = harness({ reindex })
    watchRepo('/repo', h.deps)
    h.emit('a.ts')
    h.flush()
    h.emit('b.ts')
    h.flush() // would start a second one, if the gate let it
    expect(reindex).toHaveBeenCalledTimes(1)
    finish()
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    h.flush()
    expect(reindex).toHaveBeenCalledTimes(2)
    expect(reindex).toHaveBeenLastCalledWith('/repo', ['b.ts'])
  })

  it('the governor can pause it: nothing is re-indexed while paused, and ONE re-index names everything on resume', () => {
    const h = harness()
    watchRepo('/repo', h.deps)
    h.emit('src/a.ts') // a window is open
    setWatchGatesPaused(true)
    expect(h.armed).toBe(0) // the pending timer was cancelled
    for (let i = 0; i < 1000; i++) h.emit(`src/f${i % 20}.ts`)
    expect(h.armedTotal).toBe(1) // nothing was armed while paused
    h.flush()
    expect(h.deps.reindex).not.toHaveBeenCalled()
    setWatchGatesPaused(false)
    h.flush()
    expect(h.deps.reindex).toHaveBeenCalledTimes(1)
    // src/a.ts (before the pause) + src/f0..f19 (during it): every name, none lost, none repeated.
    expect((h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls[0][1]).toHaveLength(21)
  })

  it('close() stops the OS watch, cancels the pending timer, and ignores an event that arrives late', () => {
    const h = harness()
    const w = watchRepo('/repo', h.deps)
    h.emit('a.ts')
    expect(h.armed).toBe(1)
    w.close()
    expect(h.armed).toBe(0)
    expect(h.closed.n).toBe(1)
    h.emit('b.ts') // fs.watch can deliver one that was already queued
    expect(h.armed).toBe(0)
    h.flush()
    expect(h.deps.reindex).not.toHaveBeenCalled()
  })

  it('a handle that throws on close does not stop close()', () => {
    const h = harness({ watch: () => ({ close: () => { throw new Error('already closed') } }) })
    expect(() => watchRepo('/repo', h.deps).close()).not.toThrow()
  })
})

describe('fsBackedWatchDeps', () => {
  it('carries the probe through and logs a flood to the in-app log (console.warn)', () => {
    const probe = async (): Promise<boolean> => false
    const deps = fsBackedWatchDeps((() => ({ close() {} })) as never, vi.fn(), probe)
    expect(deps.probeNested).toBe(probe)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    deps.log?.('[watch] flood on x')
    expect(warn).toHaveBeenCalledWith('[watch] flood on x')
  })

  it('scoped: opens the root NON-recursively (the directories below are subscribed one by one), and closes it', () => {
    const opened: Array<{ dir: string; recursive?: boolean; close: ReturnType<typeof vi.fn> }> = []
    const fsWatchFn = vi.fn((dir: string, o: { recursive?: boolean }) => {
      const rec = { dir, recursive: o.recursive, close: vi.fn() }
      opened.push(rec)
      return rec
    })
    const deps = fsBackedWatchDeps(fsWatchFn as never, vi.fn(), undefined, true)
    const handle = deps.watch('/repo', vi.fn())
    expect(opened[0]).toMatchObject({ dir: '/repo', recursive: false })
    handle.close()
    expect(opened[0].close).toHaveBeenCalled()
  })

  it('scoped: a root it cannot list falls back to ONE recursive watch and says so in the app log (console.warn)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const opened: Array<{ recursive?: boolean }> = []
    const fsWatchFn = vi.fn((_dir: string, o: { recursive?: boolean }) => { opened.push({ recursive: o.recursive }); return { close() {} } })
    const handle = fsBackedWatchDeps(fsWatchFn as never, vi.fn(), undefined, true).watch('/definitely/not/here/' + process.pid, vi.fn())
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringMatching(/could not list it; watching it recursively instead/)), { timeout: 15_000, interval: 25 })
    expect(opened.map((o) => o.recursive)).toEqual([false, true])
    handle.close()
  })

  it('unscoped (the default): ONE recursive watch of the root, exactly as before', () => {
    const fsWatchFn = vi.fn(() => ({ close() {} }))
    const deps = fsBackedWatchDeps(fsWatchFn as never, vi.fn())
    deps.watch('/repo', vi.fn())
    expect(fsWatchFn).toHaveBeenCalledWith('/repo', { recursive: true }, expect.any(Function))
  })
})

describe('codeWatch under SHED (SRCSTALL): the kind of change decides how long SHED may hold it', () => {
  const CAPS = { capMs: SHED_WATCH_CAP_MS, massCapMs: SHED_WATCH_MASS_CAP_MS }
  /** The harness on a hand-set clock, recording every timer's length. */
  function shedHarness(over: Partial<WatchDeps> = {}) {
    let t = 0
    const waits: number[] = []
    const h = harness({ now: () => t, ...over })
    const set = h.deps.setTimer
    h.deps.setTimer = (fn, ms) => { waits.push(ms); return set(fn, ms) }
    return { h, waits, at: (ms: number) => { t = ms } }
  }
  const calls = (h: ReturnType<typeof harness>) => (h.deps.reindex as ReturnType<typeof vi.fn>).mock.calls

  it('a saved source file is held at most CAP, then re-indexed by name', () => {
    const { h, waits, at } = shedHarness()
    watchRepo('/repo', h.deps)
    setWatchGatesPaused(true, CAPS)
    h.emit('src/a.ts')
    expect(waits).toEqual([3000])
    at(3000)
    h.flush()
    expect(calls(h)).toEqual([['/repo', ['src/a.ts']]])
    expect(h.armed).toBe(0)
  })

  it(`up to ${32} files are a change (CAP); one more (a checkout) is a mass change, held up to MASS_CAP from its first file`, () => {
    const a = shedHarness()
    watchRepo('/repo', a.h.deps)
    setWatchGatesPaused(true, CAPS)
    for (let i = 0; i < 32; i++) a.h.emit(`src/f${i}.ts`)
    a.at(3000)
    a.h.flush()
    expect(calls(a.h)).toHaveLength(1)
    expect(calls(a.h)[0][1]).toHaveLength(32)
    setWatchGatesPaused(false)

    const b = shedHarness()
    watchRepo('/repo', b.h.deps)
    setWatchGatesPaused(true, CAPS)
    for (let i = 0; i < 33; i++) b.h.emit(`src/f${i}.ts`)
    expect(b.waits).toEqual([3000]) // armed as a change at the first file
    b.at(3000)
    b.h.flush()
    expect(calls(b.h)).toHaveLength(0)
    expect(b.waits).toEqual([3000, 27_000]) // a mass change now: 30 s from the first file
    b.at(30_000)
    b.h.flush()
    expect(calls(b.h)).toHaveLength(1)
    expect(calls(b.h)[0][1]).toHaveLength(33)
    expect(SHED_MASS_FILES).toBe(32)
  })

  it('a nested repository learned during SHED (it asks for a re-sweep) is a mass change', () => {
    const { h, waits, at } = shedHarness({ nestedKept: () => [] })
    watchRepo('/repo', h.deps)
    setWatchGatesPaused(true, CAPS)
    h.emit('vendor/lib/.git/index')
    expect(waits).toEqual([30_000])
    at(30_000)
    h.flush()
    expect(calls(h)).toEqual([['/repo', []]])
  })

  it('an overflow (a storm closed the OS watch) stays held until SHED ends, even with a change already armed; then one full re-sweep, and it does not stick', () => {
    const { h, waits, at } = shedHarness()
    watchRepo('/repo', h.deps)
    setWatchGatesPaused(true, CAPS)
    h.raw('overflow', null)
    expect(waits).toEqual([])
    setWatchGatesPaused(false)
    h.flush()
    expect(calls(h)).toEqual([['/repo', []]])

    setWatchGatesPaused(true, CAPS)
    at(10_000)
    h.emit('src/a.ts')
    h.raw('overflow', 'src')
    at(13_000)
    h.flush() // the armed cap comes due: the overflow defers it
    expect(calls(h)).toHaveLength(1)
    setWatchGatesPaused(false)
    h.flush()
    expect(calls(h)[1]).toEqual(['/repo', []])

    setWatchGatesPaused(true, CAPS)
    at(20_000)
    const n = waits.length
    h.emit('src/b.ts')
    expect(waits.slice(n)).toEqual([3000]) // the flag went with the run
  })
})
