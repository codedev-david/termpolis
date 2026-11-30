import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WORLD_OPEN_SLOW_MS, createWorldLoader, insideAsar, loadWorldView, worldAttemptUrl, worldChunkSources,
  worldHangApplies, worldOpenEvidence, type AskedLoad, type WorldModule,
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
    now: () => 0,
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
      ['file:///C:/Program%20Files/Termpolis/resources/app.asar/out/renderer/assets/lumopolis-world.js?attempt=1'],
      ['file:///C:/Program%20Files/Termpolis/resources/app.asar/out/renderer/assets/lumopolis-world.js?attempt=2'],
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
    // Only a folder named app.asar counts, not a name that merely contains it.
    expect(insideAsar('file:///home/me/webapp.asar-notes/termpolis/out/renderer/index.html')).toBe(false)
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
    expect(loadWorldView.asked()).toEqual([{ n: 0, at: expect.any(Number), held: false, settled: { at: expect.any(Number), ok: true } }])
    const fresh = await worldChunkSources.fresh(worldAttemptUrl(worldChunkSources.base, worldChunkSources.dev, 1))
    expect(typeof fresh.WorldView).toBe('function')
  })
})

describe('the loader\'s record of what it asked for', () => {
  it('records each import with its attempt and time, and when it settled and how', async () => {
    let clock = 100
    const zero = deferred<WorldModule>()
    const one = deferred<WorldModule>()
    const load = createWorldLoader(sources({ first: () => zero.promise, fresh: () => one.promise, now: () => clock }))
    void load().catch(() => {})
    expect(load.asked()).toEqual([{ n: 0, at: 100, held: false }])
    clock = 10_200
    void load()
    clock = 10_250
    zero.reject(new Error('chunk unavailable'))
    await flush()
    clock = 10_300
    one.resolve({ WorldView: WorldB })
    await flush()
    expect(load.asked()).toEqual([
      { n: 0, at: 100, held: false, settled: { at: 10_250, ok: false } },
      { n: 1, at: 10_200, held: false, settled: { at: 10_300, ok: true } },
    ])
    await load()
    expect(load.asked()).toHaveLength(2)
  })

  it('marks the load the hang switch holds, and still records when its import settled', async () => {
    let clock = 5
    const zero = deferred<WorldModule>()
    const load = createWorldLoader(sources({ first: () => zero.promise, hang: () => true, now: () => clock }))
    void load()
    clock = 40
    zero.resolve({ WorldView: WorldA })
    await flush()
    expect(load.asked()).toEqual([{ n: 0, at: 5, held: true, settled: { at: 40, ok: true } }])
  })

  it('hands out a copy, so a reader cannot change the record', () => {
    const load = createWorldLoader(sources({ first: () => new Promise<WorldModule>(() => {}) }))
    void load()
    ;(load.asked() as AskedLoad[]).length = 0
    expect(load.asked()).toHaveLength(1)
  })
})

describe('worldOpenEvidence', () => {
  it('names each import by attempt and file, when it was asked, and whether it settled', () => {
    const asked: AskedLoad[] = [
      { n: 0, at: 800.4, held: false, settled: { at: 845.6, ok: false } },
      { n: 1, at: 10_900, held: false, settled: { at: 10_950.2, ok: true } },
      { n: 2, at: 21_000, held: false },
    ]
    expect(worldOpenEvidence(10_000.4, asked, 31_003)).toBe(
      '[lumopolis] still opening after 10000 ms; world chunk: '
      + 'attempt 0 (lumopolis-world.js) asked 30203 ms ago, failed after 45 ms; '
      + 'attempt 1 (lumopolis-world.js?attempt=1) asked 20103 ms ago, loaded in 50 ms; '
      + `attempt 2 (lumopolis-world.js?attempt=2) asked 10003 ms ago, not settled; document ${document.readyState}`,
    )
  })

  it('says so when the loader has asked for nothing', () => {
    expect(worldOpenEvidence(12_345.6, [], 0)).toBe(
      `[lumopolis] still opening after 12346 ms; world chunk: nothing asked; document ${document.readyState}`,
    )
  })

  it('says a load is held only when the hang switch held it', () => {
    expect(worldOpenEvidence(10_000, [{ n: 0, at: 0, held: true, settled: { at: 30, ok: true } }], 10_000))
      .toContain('attempt 0 (lumopolis-world.js) asked 10000 ms ago, loaded in 30 ms, held by the e2e hang switch;')
  })

  it('never names the hang switch when the switch is off, or ignored inside app.asar, and never a path', async () => {
    const asarHref = 'file:///C:/Program%20Files/Termpolis/resources/app.asar/out/renderer/index.html'
    for (const hang of [() => false, () => worldHangApplies(true, asarHref)]) {
      const zero = deferred<WorldModule>()
      const load = createWorldLoader(sources({ first: () => zero.promise, fresh: () => new Promise<WorldModule>(() => {}), hang }))
      void load()
      zero.resolve({ WorldView: WorldA })
      await flush()
      const pending = createWorldLoader(sources({ first: () => new Promise<WorldModule>(() => {}), fresh: () => new Promise<WorldModule>(() => {}), hang }))
      void pending()
      void pending()
      for (const line of [worldOpenEvidence(10_000, load.asked(), 10_000), worldOpenEvidence(10_000, pending.asked(), 10_000)]) {
        expect(line).not.toMatch(/hang|held/)
        expect(line).not.toMatch(/[\\/]|file:|Program/)
      }
    }
  })
})
