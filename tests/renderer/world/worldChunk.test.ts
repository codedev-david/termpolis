import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WORLD_OPEN_SLOW_MS, createWorldLoader, insideAsar, loadWorldView, worldAttemptUrl, worldChunkSources,
  worldHangApplies, worldOpenEvidence, type WorldModule,
} from '../../../src/renderer/src/components/World/worldChunk'
import { WORLD_CHUNK } from '../../../src/renderer/src/components/World/worldChunkName'

const PACKAGED_ENTRY = 'file:///C:/Program%20Files/Termpolis/resources/app.asar/out/renderer/assets/index-abc123.js'
const DEV_SOURCE = 'http://localhost:5173/src/components/World/worldChunk.ts'

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

const WorldA = (() => null) as unknown as WorldModule['WorldView']
const WorldB = (() => null) as unknown as WorldModule['WorldView']

function sources(over: Partial<Parameters<typeof createWorldLoader>[0]> = {}) {
  return {
    first: vi.fn(async (): Promise<WorldModule> => ({ WorldView: WorldA })),
    fresh: vi.fn(async (_url: string): Promise<WorldModule> => ({ WorldView: WorldB })),
    base: PACKAGED_ENTRY,
    dev: false,
    hang: () => false,
    ...over,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  delete (globalThis as { termpolisTestFlags?: unknown }).termpolisTestFlags
})

describe('the World chunk', () => {
  it('has one fixed name, which the retry asks for next to the entry chunk', () => {
    expect(WORLD_CHUNK).toBe('lumopolis-world.js')
    expect(worldAttemptUrl(PACKAGED_ENTRY, false, 1))
      .toBe('file:///C:/Program%20Files/Termpolis/resources/app.asar/out/renderer/assets/lumopolis-world.js?attempt=1')
    expect(worldAttemptUrl('file:///home/r/repo/out/renderer/assets/index-x.js', false, 3))
      .toBe('file:///home/r/repo/out/renderer/assets/lumopolis-world.js?attempt=3')
  })

  it('in development the retry asks the dev server for the module again', () => {
    expect(worldAttemptUrl(DEV_SOURCE, true, 2)).toBe('http://localhost:5173/src/components/World/index.ts?attempt=2')
  })

  it('waits ten seconds before a load counts as slow', () => {
    expect(WORLD_OPEN_SLOW_MS).toBe(10_000)
  })
})

describe('createWorldLoader', () => {
  it('loads the first time through the import the bundler sees', async () => {
    const s = sources()
    const load = createWorldLoader(s)
    await expect(load()).resolves.toEqual({ default: WorldA })
    expect(s.first).toHaveBeenCalledOnce()
    expect(s.fresh).not.toHaveBeenCalled()
  })

  it('makes each later load a fresh attempt at a new address while none has opened', async () => {
    const s = sources({ first: vi.fn(() => new Promise<WorldModule>(() => {})), fresh: vi.fn(() => new Promise<WorldModule>(() => {})) })
    const load = createWorldLoader(s)
    void load()
    void load()
    void load()
    expect(s.first).toHaveBeenCalledOnce()
    expect(s.fresh.mock.calls).toEqual([
      [worldAttemptUrl(PACKAGED_ENTRY, false, 1)],
      [worldAttemptUrl(PACKAGED_ENTRY, false, 2)],
    ])
  })

  it('builds the dev address in development', () => {
    const s = sources({ dev: true, base: DEV_SOURCE, first: vi.fn(() => new Promise<WorldModule>(() => {})) })
    const load = createWorldLoader(s)
    void load()
    void load()
    expect(s.fresh).toHaveBeenCalledWith('http://localhost:5173/src/components/World/index.ts?attempt=1')
  })

  it('once one load has opened, later loads use that module and import nothing', async () => {
    const s = sources()
    const load = createWorldLoader(s)
    await load()
    await expect(load()).resolves.toEqual({ default: WorldA })
    await expect(load()).resolves.toEqual({ default: WorldA })
    expect(s.first).toHaveBeenCalledOnce()
    expect(s.fresh).not.toHaveBeenCalled()
  })

  it('a later attempt that opens first is the one later loads use', async () => {
    const zero = deferred<WorldModule>()
    const s = sources({ first: vi.fn(() => zero.promise) })
    const load = createWorldLoader(s)
    void load()
    await expect(load()).resolves.toEqual({ default: WorldB })
    zero.resolve({ WorldView: WorldA })
    await flush()
    await expect(load()).resolves.toEqual({ default: WorldB })
    expect(s.fresh).toHaveBeenCalledOnce()
  })

  it('a failed load is not kept: the next load is a fresh attempt', async () => {
    const s = sources({ first: vi.fn(async () => { throw new Error('chunk unavailable') }) })
    const load = createWorldLoader(s)
    await expect(load()).rejects.toThrow('chunk unavailable')
    await expect(load()).resolves.toEqual({ default: WorldB })
    expect(s.fresh).toHaveBeenCalledWith(worldAttemptUrl(PACKAGED_ENTRY, false, 1))
  })

  it('under the e2e hang switch the first load starts but never settles, and is never used', async () => {
    const s = sources({ hang: () => true })
    const load = createWorldLoader(s)
    let settled = false
    void load().then(() => { settled = true }, () => { settled = true })
    await flush()
    expect(s.first).toHaveBeenCalledOnce()
    expect(settled).toBe(false)
    await expect(load()).resolves.toEqual({ default: WorldB })
    expect(s.fresh).toHaveBeenCalledWith(worldAttemptUrl(PACKAGED_ENTRY, false, 1))
  })

  it('the hang switch holds only the first load', async () => {
    const hang = vi.fn(() => true)
    const s = sources({ hang })
    const load = createWorldLoader(s)
    void load()
    await expect(load()).resolves.toEqual({ default: WorldB })
    await expect(load()).resolves.toEqual({ default: WorldB })
  })

  it('a hung first load that fails later is swallowed, not left unhandled', async () => {
    const zero = deferred<WorldModule>()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const load = createWorldLoader(sources({ first: () => zero.promise, hang: () => true }))
      void load()
      zero.reject(new Error('late'))
      await new Promise((r) => setTimeout(r, 0))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('the hang switch in a packaged app', () => {
  it('knows a page inside app.asar', () => {
    expect(insideAsar('file:///C:/Program%20Files/Termpolis/resources/app.asar/out/renderer/index.html')).toBe(true)
    expect(insideAsar('file:///Applications/Termpolis.app/Contents/Resources/app.asar/out/renderer/index.html')).toBe(true)
    expect(insideAsar('file:///C:\\Termpolis\\resources\\app.asar\\out\\renderer\\index.html')).toBe(true)
    expect(insideAsar('file:///home/runner/work/termpolis/out/renderer/index.html')).toBe(false)
    expect(insideAsar('http://localhost:5173/')).toBe(false)
  })

  it('is ignored by a packaged app even when switched on', () => {
    expect(worldHangApplies(true, 'file:///opt/Termpolis/resources/app.asar/out/renderer/index.html')).toBe(false)
    expect(worldHangApplies(true, 'file:///home/runner/work/termpolis/out/renderer/index.html')).toBe(true)
    expect(worldHangApplies(false, 'file:///home/runner/work/termpolis/out/renderer/index.html')).toBe(false)
  })

  it('the app reads the switch off the preload bridge and the page address', () => {
    expect(worldChunkSources.hang()).toBe(false)
    ;(globalThis as { termpolisTestFlags?: unknown }).termpolisTestFlags = { worldHang: true }
    // The unit tests run on an http page, never inside app.asar.
    expect(worldChunkSources.hang()).toBe(true)
  })
})

describe('the app loader', () => {
  it('opens the real World module, and a fresh attempt evaluates it at its own address', async () => {
    const { WorldView } = await import('../../../src/renderer/src/components/World/WorldView')
    await expect(loadWorldView()).resolves.toEqual({ default: WorldView })
    const fresh = await worldChunkSources.fresh(worldAttemptUrl(worldChunkSources.base, worldChunkSources.dev, 1))
    expect(typeof fresh.WorldView).toBe('function')
  })
})

describe('worldOpenEvidence', () => {
  const entry = (name: string, startTime: number, responseEnd: number, extra: Record<string, unknown> = {}) =>
    ({ name, startTime, responseEnd, duration: responseEnd - startTime, transferSize: 0, responseStatus: 200, ...extra })

  it('says how long it waited, what became of the chunk, and how far the page got', () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      entry('file:///x/out/renderer/assets/index-abc.js', 10.2, 40.7),
      entry('file:///x/out/renderer/assets/lumopolis-world.js', 812.4, 845.6, { transferSize: 300 }),
      entry('file:///x/out/renderer/assets/lumopolis-world.js?attempt=1', 10900, 10950),
    ] as unknown as PerformanceEntryList)
    expect(worldOpenEvidence(10_000.4)).toBe(
      `[lumopolis] still opening after 10000 ms; world chunk: lumopolis-world.js start 812 ms end 846 ms (33 ms, 300 bytes, status 200), `
      + `lumopolis-world.js?attempt=1 start 10900 ms end 10950 ms (50 ms, 0 bytes, status 200) (2 of 3 resources timed); document ${document.readyState}`,
    )
    expect(performance.getEntriesByType).toHaveBeenCalledWith('resource')
  })

  it('says so when the chunk has no resource entry', () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([entry('file:///x/assets/index-abc.js', 1, 2)] as unknown as PerformanceEntryList)
    expect(worldOpenEvidence(12_345.6)).toBe(
      `[lumopolis] still opening after 12346 ms; world chunk: no resource entry (0 of 1 resources timed); document ${document.readyState}`,
    )
  })

  it('an entry without a status says so', () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      entry('file:///x/assets/lumopolis-world.js', 1, 2, { responseStatus: undefined }),
    ] as unknown as PerformanceEntryList)
    expect(worldOpenEvidence(1)).toContain('lumopolis-world.js start 1 ms end 2 ms (1 ms, 0 bytes, status none)')
  })
})
