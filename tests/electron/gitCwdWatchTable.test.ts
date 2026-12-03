// createCwdWatchTable (src/main/gitWatcher.ts): what main keeps per cwd between git:watch and git:unwatch.
//
// The renderer sends one watch and one unwatch per cwd per mount. A pane that remounts while main is still
// resolving its first watch sends watch, unwatch, watch back to back, and two windows on one cwd send two
// watches. Every one of them must be counted and applied in the order it arrived, or a ref is left that nobody
// removes (the repository's handles stay open for the life of the app) or one window takes the other's events.

import { describe, it, expect, vi } from 'vitest'
import { createCwdWatchTable, createOnceLog } from '../../src/main/gitWatcher'

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const microtasks = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function table(resolveRoot: (cwd: string) => Promise<string | null>) {
  const registry = { add: vi.fn(), remove: vi.fn() }
  const resolve = vi.fn(resolveRoot)
  const log = vi.fn()
  return { t: createCwdWatchTable({ resolveRoot: resolve, registry, log }), registry, resolve, log }
}

describe('createCwdWatchTable', () => {
  it('resolves a cwd to its root once and holds one registry ref for it', async () => {
    const { t, registry, resolve } = table(async () => '/repo')
    expect(await t.watch('/repo/src')).toBe('/repo')
    expect(resolve).toHaveBeenCalledWith('/repo/src')
    expect(registry.add.mock.calls).toEqual([['/repo']])
    expect(await t.unwatch('/repo/src')).toBe('/repo')
    expect(registry.remove.mock.calls).toEqual([['/repo']])
  })

  it('counts every watch of one cwd: the root is removed only when the last unwatch arrives', async () => {
    const { t, registry, resolve } = table(async () => '/repo')
    await t.watch('/c')
    expect(await t.watch('/c'), 'the second watch answers with the root it shares').toBe('/repo')
    expect(resolve, 'asked once').toHaveBeenCalledTimes(1)
    expect(registry.add, 'one registry ref per cwd').toHaveBeenCalledTimes(1)
    expect(await t.unwatch('/c')).toBe('/repo')
    expect(registry.remove).not.toHaveBeenCalled()
    expect(await t.unwatch('/c')).toBe('/repo')
    expect(registry.remove.mock.calls).toEqual([['/repo']])
    expect(await t.unwatch('/c'), 'nothing left to give back').toBeNull()
    expect(registry.remove).toHaveBeenCalledTimes(1)
  })

  it('a watch still resolving, its unwatch, then the next watch: one ref, removed by the last unwatch', async () => {
    const root = deferred<string | null>()
    const { t, registry } = table(() => root.promise)
    const first = t.watch('/c')
    const gone = t.unwatch('/c')
    const again = t.watch('/c')
    await microtasks()
    expect(registry.add, 'nothing applied before the first answer').not.toHaveBeenCalled()
    root.resolve('/repo')
    expect(await Promise.all([first, gone, again])).toEqual(['/repo', '/repo', '/repo'])
    expect(registry.add).toHaveBeenCalledTimes(2)
    expect(registry.remove).toHaveBeenCalledTimes(1)
    await t.unwatch('/c')
    expect(registry.remove).toHaveBeenCalledTimes(2)
    expect(await t.unwatch('/c')).toBeNull()
  })

  it('an unwatch queued behind a watch that is still resolving its SECOND answer waits for it', async () => {
    // The first watch finds no repository, so the second asks again; an unwatch sent meanwhile must wait for
    // that second answer, not run as soon as the first op is done.
    const answers = [deferred<string | null>(), deferred<string | null>()]
    let n = 0
    const { t, registry } = table(() => answers[n++].promise)
    const w1 = t.watch('/c')
    const w2 = t.watch('/c')
    answers[0].resolve(null)
    await microtasks()
    expect(n, 'the second watch is resolving').toBe(2)
    const u = t.unwatch('/c')
    answers[1].resolve('/repo')
    expect(await Promise.all([w1, w2, u])).toEqual([null, '/repo', '/repo'])
    expect(registry.add.mock.calls).toEqual([['/repo']])
    expect(registry.remove.mock.calls).toEqual([['/repo']])
  })

  it('one cwd waiting on its answer does not hold up another cwd', async () => {
    const slow = deferred<string | null>()
    const { t, registry } = table((cwd) => (cwd === '/slow' ? slow.promise : Promise.resolve('/fast')))
    const s = t.watch('/slow')
    expect(await t.watch('/quick')).toBe('/fast')
    expect(registry.add.mock.calls).toEqual([['/fast']])
    slow.resolve('/slow-root')
    expect(await s).toBe('/slow-root')
  })

  it('two cwds in one repository hold two registry refs', async () => {
    const { t, registry } = table(async () => '/repo')
    await t.watch('/repo/a')
    await t.watch('/repo/b')
    expect(registry.add).toHaveBeenCalledTimes(2)
    await t.unwatch('/repo/a')
    expect(registry.remove).toHaveBeenCalledTimes(1)
  })

  it('a cwd outside any repository holds nothing, and its unwatch removes nothing', async () => {
    const { t, registry } = table(async () => null)
    expect(await t.watch('/tmp')).toBeNull()
    expect(registry.add).not.toHaveBeenCalled()
    expect(await t.unwatch('/tmp')).toBeNull()
    expect(registry.remove).not.toHaveBeenCalled()
  })

  it('a failed resolve holds nothing, and the next request for that cwd still runs', async () => {
    let fail = true
    const { t, registry } = table(async () => { if (fail) throw new Error('not a git repository'); return '/repo' })
    expect(await t.watch('/c')).toBeNull()
    expect(registry.add).not.toHaveBeenCalled()
    fail = false
    expect(await t.watch('/c')).toBe('/repo')
    expect(registry.add.mock.calls).toEqual([['/repo']])
  })

  it('a registry that throws on add answers null and holds nothing: the next request for the cwd still runs', async () => {
    const { t, registry, log } = table(async () => '/repo')
    registry.add.mockImplementationOnce(() => { throw new Error('boom') })
    expect(await t.watch('/c')).toBeNull()
    expect(log.mock.calls, 'the failure is reported').toEqual([['git watch: add /repo failed (boom)']])
    expect(await t.unwatch('/c'), 'the failed watch holds nothing').toBeNull()
    expect(registry.remove).not.toHaveBeenCalled()
    expect(await t.watch('/c')).toBe('/repo')
    // the same cause again is not a second line
    registry.add.mockImplementationOnce(() => { throw new Error('boom') })
    expect(await t.watch('/d')).toBeNull()
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('a log that throws itself does not turn a handled registry failure into a rejected request', async () => {
    const registry = { add: vi.fn(() => { throw new Error('boom') }), remove: vi.fn() }
    const t = createCwdWatchTable({ resolveRoot: async () => '/repo', registry, log: () => { throw new Error('no console') } })
    expect(await t.watch('/c')).toBeNull()
  })

  it('a registry that throws on remove still lets the cwd go: unwatch answers, and the next watch holds it afresh', async () => {
    const { t, registry, log } = table(async () => '/repo')
    await t.watch('/c')
    registry.remove.mockImplementationOnce(() => { throw new Error('boom') })
    expect(await t.unwatch('/c')).toBe('/repo')
    expect(log.mock.calls, 'the failure is reported').toEqual([['git watch: remove /repo failed (boom)']])
    expect(await t.unwatch('/c'), 'nothing is held any more').toBeNull()
    expect(await t.watch('/c')).toBe('/repo')
    expect(registry.add).toHaveBeenCalledTimes(2)
  })

  it('a registry that throws something other than an Error is reported in its own words', async () => {
    const { t, registry, log } = table(async () => '/repo')
    registry.add.mockImplementationOnce(() => { throw 'busy' })
    expect(await t.watch('/c')).toBeNull()
    expect(log.mock.calls).toEqual([['git watch: add /repo failed (busy)']])
  })

  it('a reason that cannot be put into words is reported as a fixed text, and the request settles as it would unlogged', async () => {
    // String() throws on an object with no prototype, and reading this Error's message throws: neither may turn a
    // handled failure into a rejected request, and the cwd's next request still runs.
    const { t, registry, log } = table(async () => '/repo')
    await t.watch('/c')
    registry.remove.mockImplementationOnce(() => { throw Object.create(null) })
    expect(await t.unwatch('/c'), 'answers the root, as with any remove failure').toBe('/repo')
    expect(log.mock.calls).toEqual([['git watch: remove /repo failed ([unprintable reason])']])
    const unreadable = new Error('x')
    Object.defineProperty(unreadable, 'message', { get() { throw new Error('no message') } })
    registry.add.mockImplementationOnce(() => { throw unreadable })
    expect(await t.watch('/c'), 'answers null and holds nothing, as with any add failure').toBeNull()
    expect(log.mock.calls[1]).toEqual(['git watch: add /repo failed ([unprintable reason])'])
    expect(await t.watch('/c'), 'the next request ran').toBe('/repo')
    expect(registry.add).toHaveBeenCalledTimes(3)
  })

  it('an empty cwd is not watched at all', async () => {
    const { t, registry, resolve } = table(async () => '/repo')
    expect(await t.watch('')).toBeNull()
    expect(resolve).not.toHaveBeenCalled()
    expect(registry.add).not.toHaveBeenCalled()
  })

  it('an unwatch for a cwd never watched gives back nothing', async () => {
    const { t, registry } = table(async () => '/repo')
    expect(await t.unwatch('/never')).toBeNull()
    expect(registry.remove).not.toHaveBeenCalled()
  })
})

describe('createOnceLog', () => {
  it('says each distinct thing once, and after 64 distinct things starts over, so a cause is heard again', () => {
    const log = vi.fn()
    const once = createOnceLog(log)
    once('a', 'A')
    once('a', 'A')
    expect(log, 'a repeat is not a second line').toHaveBeenCalledTimes(1)
    for (let i = 1; i < 64; i++) once(`k${i}`, `K${i}`) // 64 distinct keys so far, 'a' among them
    once('a', 'A')
    expect(log, 'still remembered at 64').toHaveBeenCalledTimes(64)
    once('k64', 'K64') // the 65th distinct key: it starts over
    expect(log).toHaveBeenCalledTimes(65)
    once('a', 'A')
    expect(log, 'forgotten, so heard again').toHaveBeenCalledTimes(66)
    expect(log.mock.calls[65]).toEqual(['A'])
  })

  it('a missing log says nothing and throws nothing', () => {
    expect(() => createOnceLog(undefined)('a', 'A')).not.toThrow()
  })
})
