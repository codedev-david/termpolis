// Saving a code graph (graphSave, 1.63.5, brought to main in WP6 r7i), through the codeGraph API only, so this file runs
// unchanged before the fix (where every test but the "pin:" ones fails) and after it. On main a graph loads only once
// its paths are confined to its folder (WP6 W4-1), so the project here is a real folder and a load is awaited
// (codeGraphReady) before its graph is read.
//
// Before 1.63.5 every save of a graph wrote one temp name, `<graph>.tmp`, and two saves at once could each write part
// of it: the file left behind parsed and loaded, a graph that was never in memory. Here fs.promises is wrapped so the
// two saves meet the same way every time, on every OS.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initCodeGraph,
  reindexFile,
  indexFileContent,
  persistCodeGraph,
  buildCodeGraph,
  codeGraphStats,
  codeGraphReady,
  graphKeyForRoot,
  _resetCodeGraphForTests,
} from '../../src/main/codeGraph'

/** The project: a real folder, so a load keeps its graph (its paths are confined to it). */
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-save-gs-'))
const FILE = path.join(ROOT, 'gs.ts')
fs.writeFileSync(FILE, '')
const key = graphKeyForRoot(ROOT)
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }))

/** gs.ts pushed down by `k` lines: every symbol's startLine moves by k, and for 1 <= k <= 8 the graph text keeps its
 *  length, so a file made of two saves' chunks still parses (as the real splice did). */
const N = 1000
const src = (k: number): string =>
  '\n'.repeat(1000 + k) + Array.from({ length: N }, (_, j) => `export function g${String(j).padStart(4, '0')}() { return ${j % 10} }`).join('\n') + '\n'
/** The `k` a saved graph was made from: every symbol's startLine - index - 1001, or null if they disagree (a mix). */
function savedK(file: string): number | null {
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { symbols: Array<{ startLine: number }> }
  const ks = new Set(data.symbols.map((s, j) => s.startLine - j - 1001))
  return ks.size === 1 ? [...ks][0] : null
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const realWriteFile = fs.promises.writeFile.bind(fs.promises)
const realRename = fs.promises.rename.bind(fs.promises)

let dir: string
let target: string
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-save-'))
  _resetCodeGraphForTests()
  initCodeGraph(dir)
  await reindexFile(FILE, src(0), key) // the graph's file exists before each test's saves
  const names = fs.readdirSync(dir).filter((n) => /^code-graph-[0-9a-f]{16}\.json$/.test(n))
  expect(names).toHaveLength(1)
  target = path.join(dir, names[0])
})
afterEach(() => {
  vi.restoreAllMocks()
  _resetCodeGraphForTests()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** The files in `dir` a save left that are not the graph itself. */
const leftovers = (): string[] => fs.readdirSync(dir).filter((n) => n !== path.basename(target))

/** Holds the first writeFile until `release` (or 2 s), and counts the writes. */
function holdFirstWrite(): { release: () => void; writes: () => number } {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  let calls = 0
  vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
    if (++calls === 1) await Promise.race([held, sleep(2_000)])
    return realWriteFile(file, data)
  })
  return { release, writes: () => calls }
}

describe('two saves of one graph at once', () => {
  it('pin: never leave a file made of both, when they meet chunk by chunk', async () => {
    // Each writeFile writes 64 KiB at a time at its own offsets. The first writer of a path stops after its first
    // chunk until another writer of the same path has finished (or 300 ms pass, when no other writer comes), which is
    // the interleaving the 1.63.x splice run found on macOS and Windows.
    const CHUNK = 64 * 1024
    const writers = new Map<string, number>()
    const finished = new Map<string, Array<() => void>>()
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
      const p = String(file)
      const buf = Buffer.from(String(data))
      const first = (writers.get(p) ?? 0) === 0
      writers.set(p, (writers.get(p) ?? 0) + 1)
      const anotherDone = new Promise<void>((resolve) => finished.set(p, [...(finished.get(p) ?? []), resolve]))
      const h = await fs.promises.open(p, 'w')
      try {
        for (let at = 0; at < buf.length; at += CHUNK) {
          await h.write(buf, at, Math.min(CHUNK, buf.length - at), at)
          if (first && at === 0) await Promise.race([anotherDone, sleep(300)])
        }
      } finally {
        await h.close()
        writers.set(p, (writers.get(p) ?? 1) - 1)
        for (const done of finished.get(p) ?? []) done()
        finished.set(p, [])
      }
    })
    const one = reindexFile(FILE, src(1), key)
    const two = reindexFile(FILE, src(2), key)
    await Promise.all([one, two])
    expect(fs.statSync(target).size).toBeGreaterThan(2 * CHUNK) // the graph spans several chunks
    expect(savedK(target)).toBe(2) // one whole save, the newest; a mix is null
    _resetCodeGraphForTests()
    initCodeGraph(dir) // what the app does at its next start
    await codeGraphReady()
    expect(codeGraphStats(key).symbols).toBe(N)
    expect(leftovers()).toEqual([])
  })

  it('pin: write a temp file of their own each, named <graph>.<pid>.<n>.tmp', async () => {
    const written: string[] = []
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
      written.push(String(file))
      return realWriteFile(file, data)
    })
    await Promise.all([reindexFile(FILE, src(1), key), reindexFile(FILE, src(2), key), reindexFile(FILE, src(3), key)])
    expect(written.length).toBeGreaterThanOrEqual(2)
    expect(new Set(written).size).toBe(written.length)
    const pid = String(process.pid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    for (const w of written) expect(path.basename(w)).toMatch(new RegExp(`^${path.basename(target).replace(/\./g, '\\.')}\\.${pid}\\.\\d+\\.tmp$`))
    expect(savedK(target)).toBe(3)
  })

  it('pin: leave the newest graph, when the older save would finish later', async () => {
    // The first save's write is held until the second save has settled (or 300 ms pass, when the second waits for
    // the first): the older text must never be the last one installed.
    let secondSettled!: () => void
    const settled = new Promise<void>((resolve) => (secondSettled = resolve))
    let calls = 0
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
      if (++calls === 1) await Promise.race([settled, sleep(300)])
      return realWriteFile(file, data)
    })
    const one = reindexFile(FILE, src(1), key)
    const two = reindexFile(FILE, src(2), key).finally(() => secondSettled())
    await Promise.all([one, two])
    expect(savedK(target)).toBe(2)
    expect(leftovers()).toEqual([])
  })

  it('five saves queued while one runs make two writes: the running one and the newest', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const written: string[] = []
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
      written.push(String(file))
      if (written.length === 1) await Promise.race([held, sleep(2_000)])
      return realWriteFile(file, data)
    })
    const saves = [1, 2, 3, 4, 5, 6].map((k) => reindexFile(FILE, src(k), key))
    release()
    const results = await Promise.all(saves)
    expect(results).toEqual(Array(6).fill(N)) // every caller's save settled
    expect(written).toHaveLength(2)
    expect(savedK(target)).toBe(6)
    expect(leftovers()).toEqual([])
  })
})

describe('a save that waits through a reload of the graphs', () => {
  it('of any file writes the newest text it was given, once (saveGraphFile)', async () => {
    // Imported here, not at the top: before 1.63.5 there is no graphSave, and only this test fails for it.
    const { saveGraphFile } = await import('../../src/main/graphSave')
    const file = path.join(dir, 'queued.json')
    const { release, writes } = holdFirstWrite()
    const saves = [saveGraphFile(file, () => 'a'), saveGraphFile(file, () => 'b'), saveGraphFile(file, () => 'c')]
    release()
    expect(await Promise.all(saves)).toEqual([{ ok: true }, { ok: true }, { ok: true }])
    expect(writes()).toBe(2) // 'a', under way, and the newest of those that waited
    expect(fs.readFileSync(file, 'utf8')).toBe('c')
  })

  it('pin: writes the reloaded graph (a Memory import), never the one from before the reload', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-save-import-'))
    try {
      initCodeGraph(other)
      await reindexFile(FILE, src(5), key)
      const imported = fs.readFileSync(path.join(other, path.basename(target)), 'utf8')
      initCodeGraph(dir)
      const { release } = holdFirstWrite()
      const one = reindexFile(FILE, src(1), key) // under way, held
      const two = reindexFile(FILE, src(2), key) // waits behind it
      fs.writeFileSync(target, imported) // the import puts its graph in place, and the graphs are loaded again
      initCodeGraph(dir)
      await codeGraphReady() // the reloaded graph is in place (confined) before the waiting save's turn
      release()
      await Promise.all([one, two])
      expect(savedK(target)).toBe(5) // the file is the graph in memory
      expect(codeGraphStats(key).symbols).toBe(N)
      expect(leftovers()).toEqual([])
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
    }
  })

  it('writes nothing for a graph the reload dropped', async () => {
    const { release, writes } = holdFirstWrite()
    const one = reindexFile(FILE, src(1), key)
    const two = reindexFile(FILE, src(2), key)
    await vi.waitFor(() => { expect(writes()).toBe(1) }) // the first is writing, the second waits for it
    fs.rmSync(target)
    initCodeGraph(dir) // the reload finds no graph of this project
    release()
    await Promise.all([one, two])
    expect(writes()).toBe(1) // only the save under way at the reload
    expect(savedK(target)).toBe(1)
  })
})

describe('a save that fails', () => {
  it('reaches the caller with its code, leaves no temp file, and logs the code once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('cross-device link'), { code: 'EXDEV' }))
    expect(await persistCodeGraph(key)).toEqual({ ok: false, code: 'EXDEV' })
    expect(leftovers()).toEqual([])
    const lines = warn.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('EXDEV'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(path.basename(target))
  })

  it('logs a second failure with the same code no more, and still returns it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(fs.promises, 'writeFile').mockRejectedValue(Object.assign(new Error('no space'), { code: 'ENOSPC' }))
    expect(await persistCodeGraph(key)).toEqual({ ok: false, code: 'ENOSPC' })
    expect(await persistCodeGraph(key)).toEqual({ ok: false, code: 'ENOSPC' })
    expect(warn.mock.calls.filter((c) => c.join(' ').includes('ENOSPC'))).toHaveLength(1)
    expect(leftovers()).toEqual([])
  })

  it('is a graph that cannot be made into text (RangeError), and the next save still runs', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(JSON, 'stringify').mockImplementationOnce(() => {
      throw new RangeError('Invalid string length')
    })
    expect(await persistCodeGraph(key)).toEqual({ ok: false, code: 'RangeError' })
    expect(await persistCodeGraph(key)).toEqual({ ok: true })
    expect(leftovers()).toEqual([])
    expect(savedK(target)).toBe(0)
  })

  it('still returns its code when its temp file cannot be removed either', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('i/o'), { code: 'EIO' }))
    const rm = vi.spyOn(fs.promises, 'rm').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    expect(await persistCodeGraph(key)).toEqual({ ok: false, code: 'EIO' })
    expect(rm).toHaveBeenCalledTimes(1)
    expect(savedK(target)).toBe(0)
  })

  it('is named ERROR when what was thrown has no code and is not an Error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce('no code')
    expect(await persistCodeGraph(key)).toEqual({ ok: false, code: 'ERROR' })
    expect(leftovers()).toEqual([])
  })

  it('puts its code in the stats of the build that made it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('read-only'), { code: 'EROFS' }))
    const stats = await buildCodeGraph({ listFiles: async () => [FILE], readFile: async () => src(1) }, key)
    expect(stats).toMatchObject({ symbols: N, saveError: 'EROFS' })
  })

  it('pin: a build whose save works has no saveError', async () => {
    const stats = await buildCodeGraph({ listFiles: async () => [FILE], readFile: async () => src(1) }, key)
    expect(stats.symbols).toBe(N)
    expect('saveError' in stats).toBe(false)
  })
})

describe('a rename a reader holds for a moment', () => {
  const busy = (code: string): Error => Object.assign(new Error(code), { code })

  it('is tried again: EBUSY twice, then it works', async () => {
    let calls = 0
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (++calls <= 2) throw busy('EBUSY')
      return realRename(from, to)
    })
    await reindexFile(FILE, src(1), key)
    expect(calls).toBe(3)
    expect(savedK(target)).toBe(1)
    expect(leftovers()).toEqual([])
  })

  for (const code of ['EPERM', 'EACCES']) {
    it(`is given up after 5 tries when ${code} never clears, and says so`, async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValue(busy(code))
      expect(await persistCodeGraph(key)).toEqual({ ok: false, code })
      expect(rename).toHaveBeenCalledTimes(5)
      expect(leftovers()).toEqual([])
      expect(savedK(target)).toBe(0) // the last good save stays
    })
  }

  it('is not tried again for an error a retry cannot fix (ENOENT)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValue(busy('ENOENT'))
    expect(await persistCodeGraph(key)).toEqual({ ok: false, code: 'ENOENT' })
    expect(rename).toHaveBeenCalledTimes(1)
  })
})

describe('at startup', () => {
  /** Waits until `files` are gone (the load's removal of temp files may run after it returns). */
  const gone = (files: string[]): Promise<void> => vi.waitFor(() => expect(files.filter((f) => fs.existsSync(f))).toEqual([]))

  it("old temp files saves of other processes left are removed; this process's, newer ones and other files are kept", async () => {
    const base = path.basename(target)
    const old = new Date('2001-01-01T00:00:00Z')
    const stale = [`${base}.tmp`, `${base}.123.4.tmp`, 'code-graph.json.tmp', 'code-graph.json.99.1.tmp']
    const kept = [`${base}.${process.pid}.77.tmp`, `${base}.${process.pid + 5}.1.tmp`, 'other.tmp', `${base}.bak`, 'code-graph-zz.json.tmp']
    for (const n of [...stale, ...kept]) fs.writeFileSync(path.join(dir, n), '{')
    for (const n of [...stale, 'other.tmp', `${base}.bak`, 'code-graph-zz.json.tmp']) fs.utimesSync(path.join(dir, n), old, old)
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    await codeGraphReady()
    await gone(stale.map((n) => path.join(dir, n)))
    expect(leftovers().sort()).toEqual([...kept].sort())
    expect(codeGraphStats(key).symbols).toBe(N)
  })

  it("a save under way keeps its temp file through a load, however old the file's time reads (r7i)", async () => {
    // A save is held after its write and before its rename, and its temp file's time is set to an hour before this
    // process started: a clock stepped back makes a save's own temp file look older than the process. A load then (a
    // Memory import) must not take it for one a crash left: it is this process's (its pid), and its rename installs it.
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let wrote!: (file: string) => void
    const written = new Promise<string>((resolve) => (wrote = resolve))
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
      await realWriteFile(file, data)
      wrote(String(file))
      await Promise.race([held, sleep(10_000)])
    })
    indexFileContent(FILE, src(1), key)
    const save = persistCodeGraph(key)
    const tmp = await written
    const before = new Date(performance.timeOrigin - 3_600_000)
    fs.utimesSync(tmp, before, before)
    const foreign = `${target}.${process.pid + 1}.1.tmp` // another process's, as old: the load removes it
    fs.writeFileSync(foreign, '{')
    fs.utimesSync(foreign, before, before)
    initCodeGraph(dir)
    await codeGraphReady()
    await gone([foreign])
    release()
    expect(await save).toEqual({ ok: true })
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    await codeGraphReady()
    expect({ k: savedK(target), symbols: codeGraphStats(key).symbols, leftovers: leftovers() }).toEqual({ k: 1, symbols: N, leftovers: [] })
  })

  it("pin: at load, another process's old temp file is removed and this process's own is kept, however old", async () => {
    const before = new Date(performance.timeOrigin - 3_600_000)
    const foreign = `${target}.${process.pid + 1}.2.tmp`
    const own = `${target}.${process.pid}.9.tmp`
    for (const f of [foreign, own]) {
      fs.writeFileSync(f, '{')
      fs.utimesSync(f, before, before)
    }
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    await codeGraphReady()
    await gone([foreign])
    expect(leftovers()).toEqual([path.basename(own)])
  })

  it("pin: another process's temp file is removed at load only once it is older than ten minutes (r7i)", async () => {
    // Ten minutes (ORPHAN_TMP_AGE_MS) is longer than any save takes: a temp file younger than that may be a save of
    // another Termpolis using this folder, still under way.
    const now = Date.now()
    const young = `${target}.${process.pid + 1}.5.tmp` // 9 minutes old: kept
    const aged = `${target}.${process.pid + 1}.6.tmp` // 11 minutes old: removed
    for (const [f, ms] of [[young, 9 * 60_000], [aged, 11 * 60_000]] as const) {
      fs.writeFileSync(f, '{')
      fs.utimesSync(f, (now - ms) / 1000, (now - ms) / 1000)
    }
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    await codeGraphReady()
    await gone([aged])
    expect(leftovers()).toEqual([path.basename(young)])
  })

  it('a temp file from before 1.63.5 (<graph>.tmp, no pid) is removed at load once it is old', async () => {
    const before = new Date(performance.timeOrigin - 3_600_000)
    const legacy = `${target}.tmp`
    fs.writeFileSync(legacy, '{"symbols": [')
    fs.utimesSync(legacy, before, before)
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    await codeGraphReady()
    await gone([legacy])
    expect(leftovers()).toEqual([])
  })

  it('pin: graphs load as before next to temp files', async () => {
    fs.writeFileSync(path.join(dir, `${path.basename(target)}.tmp`), '{"symbols": [') // a half-written temp
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    await codeGraphReady()
    expect(codeGraphStats(key).symbols).toBe(N)
  })
})
