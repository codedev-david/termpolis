// @vitest-environment node
// DSN R7: Codex's round 4 probes (designer-round4.test.ts, all six) and Opus R7's findings 1 to 4, each by name, as tests of
// what the rulings ("DSN R7", D7-1 to D7-6) say must hold. Each was red on f0b6b349 (R6).
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { adoptAnnotationAliases, answerAnnotationIntent, createAnnotationStore, nextAnnotationOp, pendingAdoptionKeys, withAnnotations } from '../../src/main/world/annotations'
import { layoutPlacer } from '../../src/main/world/designer'
import { createWorldStore, type StoreTx } from '../../src/main/world/worldStore'
import { applyDesignPatch, emptyDesignDoc } from '../../src/shared/world/designPatch'
import type { Claim, WorldDoc } from '../../src/shared/world/types'
import { runtimeText } from '../../src/shared/world/runtimeNames'

/** DSN R12 (D12-4): a write that can replay carries an id main issued (nextAnnotationOp), one per use below. */
const ID = { cp1: nextAnnotationOp(), full: nextAnnotationOp(), cp: nextAnnotationOp(), dupReplay: nextAnnotationOp(), cpReplay: nextAnnotationOp(), opRetry: nextAnnotationOp() }
const note = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'person', ref: 'probe' }] })
const gate = (): { open: () => void; wait: Promise<void> } => {
  let open!: () => void
  const wait = new Promise<void>((r) => { open = r })
  return { open, wait }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })
const hash = (k: string): string => createHash('sha256').update(k).digest('hex')
const notesFile = (dir: string, k: string): string => join(dir, 'world', 'annotations', `${hash(k)}.json`)
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r7-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const designDoc = (k: string, gen = 1): WorldDoc =>
  applyDesignPatch(emptyDesignDoc(k, gen), [
    { op: 'addDistrict', id: 'core', name: 'Core' },
    { op: 'addBuilding', id: 'api', districtId: 'core', name: 'API' }
  ], layoutPlacer).doc

// D7-1's second process: a launch that never got the single-instance lock, so it never arms its writes. It tries start-up
// recovery and an add, and exits 0 only when neither wrote (the add refused).
let root = ''
let secondLaunch = ''
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsn-r7-child-'))
  secondLaunch = join(root, 'second.cjs')
  await build({
    stdin: {
      contents: `import { createAnnotationStore } from './src/main/world/annotations'
const store = createAnnotationStore(process.argv[2])
store.recover().then(() => store.add('project', 'x', { text: 'second', state: 'observed', evidence: [{ kind: 'person', ref: 'p' }] }))
  .then(() => process.exit(3), () => process.exit(0))`,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    platform: 'node', format: 'cjs', bundle: true, outfile: secondLaunch, logLevel: 'silent'
  })
}, 60_000)
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('DSN R7 (D7-3, D7-5): the rename copy and replay edges', () => {
  /** A store whose notes-file writes fail on the given calls (counted from 1); every other write lands. */
  const failing = (dir: string, fail: number[]) => {
    let n = 0
    return createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        n++
        if (fail.includes(n)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
        await write(file, text)
      }
    })
  }
  const raw = async (dir: string, k: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(notesFile(dir, k), 'utf8'))
  const warned = (warn: { mock: { calls: unknown[][] } }, words: string): boolean => warn.mock.calls.some(([m]) => String(m).includes(words))

  // DSN R9 (D9-1): a copy's commit is its last write, the notes file without the change staged. These three were the R7
  // tests of a copy entry left pending; the entry is gone, and a failure before the commit puts the files back whole.
  /** A store whose notes-file write right after a record write (a copy's commit) fails, once; every other write lands. */
  const failingCommit = (dir: string) => {
    let afterRecord = false
    let fired = false
    return createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        const commitWrite = afterRecord && !file.endsWith('.moved')
        afterRecord = file.endsWith('.moved')
        if (commitWrite && !fired) {
          fired = true
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
        }
        await write(file, text)
      }
    })
  }

  it('DSN R9 (D9-1): a copy whose commit fails is put back whole and refused; a reader whose record cannot be read shows nothing, one whose record does not parse hides nothing; the next copy lands', () => sandbox(async (dir) => {
    const k = 'project'
    const a = failingCommit(dir)
    await a.add(k, 'b1', note('n1'))
    const record = `${notesFile(dir, k)}.moved`
    // The notes file with the change staged, then the record, then the commit, which fails: both files as they were.
    await expect(a.copyRenamed(k, { b1: 'c1' }, { op: ID.cp1 })).rejects.toThrow('disk full')
    expect((await raw(dir, k))['#staged']).toBeUndefined()
    expect((await raw(dir, k)).c1).toBeUndefined()
    expect(existsSync(record)).toBe(false)
    expect(await a.list(k)).toEqual({ b1: [note('n1')] })
    expect(await a.settleOp(k, ID.cp1)).toBe('refused')
    await a.copyRenamed(k, { b1: 'c1' })
    expect(await a.list(k)).toEqual({ c1: [note('n1')] })
    // D9-4: a record that cannot be read (not a missing one) is an error, so a reader shows nothing rather than a note it hides.
    const kept = await readFile(record, 'utf8')
    const eio = createAnnotationStore(dir, {
      sleep: async () => undefined,
      readFile: async (file, enc) => {
        if (file.endsWith('.moved')) throw Object.assign(new Error('io'), { code: 'EIO' })
        return readFile(file, enc)
      }
    })
    expect(await eio.list(k)).toEqual({})
    await expect(eio.listStrict(k)).rejects.toMatchObject({ code: 'ANNOTATIONS_READ_FAILED' })
    // One that reads but does not parse, or is not an object, records nothing: every note shows.
    for (const bad of ['not json', '"text"', '[1]']) {
      await writeFile(record, bad)
      expect(await a.list(k)).toEqual({ b1: [note('n1')], c1: [note('n1')] })
    }
    await writeFile(record, kept)
    expect(await a.list(k)).toEqual({ c1: [note('n1')] })
  }))

  it("DSN R9 (D9-1): a copy whose record cannot be written and whose put-back fails too rejects with the record's error, stays staged and unseen, and the next write puts it back", () => sandbox(async (dir) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const k = 'project'
      let recordFails = false
      const a = createAnnotationStore(dir, {
        writeFileAtomic: async (file, text, write) => {
          if (recordFails && file.endsWith('.moved')) throw Object.assign(new Error('record held'), { code: 'EIO' })
          await write(file, text)
        }
      })
      await a.add(k, 'b0', note('n0'))
      await a.copyRenamed(k, { b0: 'x0' })
      await a.add(k, 'b1', note('n1'))
      // The record can be written neither for the copy nor back as it was: the change stays staged in the notes file.
      recordFails = true
      const err = await a.copyRenamed(k, { b1: 'c1' }).then(() => null, (e: Error & { code?: string }) => e)
      expect(err).toMatchObject({ message: 'record held', code: 'EIO' })
      expect(warned(warn, 'a change that failed could not be put back now')).toBe(true)
      expect((await raw(dir, k))['#staged']).toBeDefined()
      // Staged and not committed: a reader shows the files as the change found them.
      expect(await a.list(k)).toEqual({ x0: [note('n0')], b1: [note('n1')] })
      recordFails = false
      await a.add(k, 'b2', note('n2'))
      const after = await raw(dir, k)
      expect(after['#staged']).toBeUndefined()
      expect(after.c1).toBeUndefined()
      expect(await a.list(k)).toEqual({ x0: [note('n0')], b1: [note('n1')], b2: [note('n2')] })
    } finally {
      warn.mockRestore()
    }
  }))

  it('DSN R9 (D9-1): in one transaction a design add pending and a rename copy whose commit fails: the copy is put back to the file with the add pending, and the end takes the unrecorded add back', () => sandbox(async (dir) => {
    const k = 'design:p'
    const a = failingCommit(dir)
    await a.add(k, 'b1', note('n1'))
    await expect(a.transact(k, async (tx) => {
      await a.add(k, 'b2', note('mine'), { tx })
      await a.copyRenamed(k, { b1: 'c1' }, { tx })
    })).rejects.toThrow('disk full')
    expect((await raw(dir, k))['#pending']).toBeUndefined()
    expect((await raw(dir, k))['#staged']).toBeUndefined()
    expect(await a.list(k)).toEqual({ b1: [note('n1')] })
    await a.add(k, 'b3', note('n3'))
    expect(await a.list(k)).toEqual({ b1: [note('n1')], b3: [note('n3')] })
  }))

  it('a design add that showed a note copied away again, taken back at the end, hides it again under the old id', () => sandbox(async (dir) => {
    const k = 'design:m'
    const a = createAnnotationStore(dir)
    await a.add(k, 'b1', note('n1'))
    await a.copyRenamed(k, { b1: 'c1' })
    expect(await a.list(k)).toEqual({ c1: [note('n1')] })
    await a.transact(k, async (tx) => {
      await a.add(k, 'b1', note('n1'), { tx })
      expect((await a.listStrict(k, undefined, tx)).byItem.b1).toEqual([note('n1')])
    })
    expect(await a.list(k)).toEqual({ c1: [note('n1')] })
  }))

  it("a transaction's end whose own entry is no longer in the file (the file replaced under it) settles nothing and writes nothing", () => sandbox(async (dir) => {
    const k = 'design:gone'
    let writes = 0
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        writes++
        await write(file, text)
      }
    })
    const other = { op: 'other', key: k, itemId: '', evicted: [], copy: true }
    await a.transact(k, async (tx) => {
      await a.add(k, 'b1', note('mine'), { tx })
      // The file as another writer left it: this transaction's entry gone, one of another op's still pending.
      await writeFile(notesFile(dir, k), JSON.stringify({ ...(await raw(dir, k)), '#pending': [other] }))
      writes = 0
    })
    expect(writes).toBe(0)
    expect((await raw(dir, k))['#pending']).toEqual([other])
  }))

  it('an intent copy onto a full destination (only the record changes) is marked applied, so main never answers it refused', () => sandbox(async (dir) => {
    const k = 'project'
    const a = createAnnotationStore(dir)
    for (let i = 0; i < 20; i++) await a.add(k, 'c1', note(String(i)))
    await a.add(k, 'b1', note('source'))
    await a.copyRenamed(k, { b1: 'c1' }, { op: ID.full })
    expect((await a.list(k)).b1).toBeUndefined()
    expect((await raw(dir, k))['#applied']).toEqual([ID.full])
    expect(await a.settleOp(k, ID.full)).toBe('applied')
  }))

  it('an intent copy taken back after its record failed is not marked applied, so main never answers it saved', () => sandbox(async (dir) => {
    const k = 'project'
    const a = createAnnotationStore(dir)
    await a.add(k, 'b1', note('n1'))
    const record = `${notesFile(dir, k)}.moved`
    await mkdir(join(record, 'held'), { recursive: true }) // a folder where the record goes: it cannot be written
    await expect(a.copyRenamed(k, { b1: 'c1' }, { op: ID.cp })).rejects.toThrow()
    const after = await raw(dir, k)
    expect(after['#pending']).toBeUndefined()
    expect(after['#applied']).toBeUndefined()
    // D9-4: while the record cannot be read a reader shows nothing; once it can, the note under its old id.
    expect(await a.list(k)).toEqual({})
    await rm(record, { recursive: true, force: true })
    expect(await a.list(k)).toEqual({ b1: [note('n1')] })
    expect(await a.settleOp(k, ID.cp)).toBe('refused')
    // Asked again, the refusal already stored: the same answer, and nothing written.
    const once = await readFile(notesFile(dir, k), 'utf8')
    expect(await a.settleOp(k, ID.cp)).toBe('refused')
    expect(await readFile(notesFile(dir, k), 'utf8')).toBe(once)
  }))

  it("a note added again where a record with no copies listed hid it removes the record once it holds nothing", () => sandbox(async (dir) => {
    const k = 'project'
    const a = createAnnotationStore(dir)
    await a.add(k, 'b1', note('n1'))
    await a.copyRenamed(k, { b1: 'c1' })
    const record = `${notesFile(dir, k)}.moved`
    // As an older build leaves it: the hidden notes, no list of copies that landed.
    const { ['#ops']: _ops, ...hidden } = JSON.parse(await readFile(record, 'utf8')) as Record<string, unknown>
    await writeFile(record, JSON.stringify(hidden))
    await a.add(k, 'b1', note('n1'))
    expect(existsSync(record)).toBe(false)
    expect(await a.list(k)).toEqual({ b1: [note('n1')], c1: [note('n1')] })
  }))

  it("a copy never brings a second running-names claim to an id that has one", () => sandbox(async (dir) => {
    const k = 'project'
    const a = createAnnotationStore(dir)
    await a.add(k, 'b1', note(runtimeText(['a'])))
    await a.add(k, 'c1', note(runtimeText(['b'])))
    await a.copyRenamed(k, { b1: 'c1' })
    expect((await a.list(k)).c1).toEqual([note(runtimeText(['b']))])
  }))

  it('replays: an intent add of a note already there is marked applied, nothing renamed writes nothing, and a copy replayed copies nothing again', () => sandbox(async (dir) => {
    const k = 'project'
    const a = createAnnotationStore(dir)
    await a.add(k, 'b1', note('n1'))
    await a.add(k, 'b1', note('n1'), { op: ID.dupReplay })
    expect((await raw(dir, k))['#applied']).toEqual([ID.dupReplay])
    expect(await a.list(k)).toEqual({ b1: [note('n1')] })
    const before = await readFile(notesFile(dir, k), 'utf8')
    await a.copyRenamed(k, { b1: 'b1' })
    expect(await readFile(notesFile(dir, k), 'utf8')).toBe(before)
    expect(existsSync(`${notesFile(dir, k)}.moved`)).toBe(false)
    await a.copyRenamed(k, { b1: 'c1' }, { op: ID.cpReplay })
    await a.add(k, 'b1', note('n2'))
    await a.copyRenamed(k, { b1: 'c1' }, { op: ID.cpReplay })
    expect(await a.list(k)).toEqual({ c1: [note('n1')], b1: [note('n2')] })
  }))
})

describe('DSN R7: Codex round 4 probes', () => {
  it('R4-1 (D7-2): an unrelated add started during a transaction is unaffected by that transaction\'s rollback', () => sandbox(async (dir) => {
    let written!: () => void
    const wrote = new Promise<void>((r) => { written = r })
    const a = createAnnotationStore(dir, { writeFileAtomic: async (file, text, write) => { await write(file, text); written() } })
    const k = 'design:probe'
    let detached!: Promise<void>
    await expect(a.transact(k, async () => {
      // Started from a timer and from a promise during the transaction, with no handle: neither joins it.
      detached = new Promise<void>((r) => { setTimeout(r, 0) }).then(() => createAnnotationStore(dir).add(k, 'api', note('unrelated')))
      await Promise.race([wrote, sleep(300)])
      throw Error('abort outer')
    })).rejects.toThrow('abort outer')
    await expect(detached).resolves.toBeUndefined()
    expect((await a.list(k)).api).toEqual([note('unrelated')])
  }))

  it('R4-2 / Opus R7-2 (D7-3): copyRenamed waits in the queue for an earlier add and copies its note', () => sandbox(async (dir) => {
    const entered = gate()
    const release = gate()
    let held = true
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (held) {
          held = false
          entered.open()
          await release.wait
        }
        await write(file, text)
      }
    })
    const earlier = a.add('project', 'old', note('hot'))
    await entered.wait
    const copying = a.copyRenamed('project', { old: 'new' })
    const early = await Promise.race([copying.then(() => 'copied'), sleep(200).then(() => 'waiting')])
    release.open()
    await earlier
    await copying
    expect(early).toBe('waiting')
    expect((await a.list('project')).new).toEqual([note('hot')])
    // The old id keeps it in its file, hidden there (WP5 fix I2).
    expect((await a.list('project')).old).toBeUndefined()
  }))

  it('R4-3 (D7-4): a reader holding the old design never shows the newer generation\'s note', () => sandbox(async (dir) => {
    const k = 'design:probe'
    const raw = createWorldStore(dir)
    const doc = designDoc(k)
    await raw.save(doc)
    const a = createAnnotationStore(dir)
    const writer = withAnnotations(raw, a)
    const entered = gate()
    const release = gate()
    const reader = withAnnotations({ ...raw, load: async (key: string) => {
      const old = await raw.load(key)
      entered.open()
      await release.wait
      return old
    } }, a)
    const reading = reader.load(k)
    await entered.wait
    const writing = writer.transact!(k, async (tx: StoreTx) => {
      await a.add(k, 'api', note('new'), { tx })
      await writer.save({ ...doc, generatedAt: 2 }, { tx })
    })
    await Promise.race([writing, sleep(300)])
    release.open()
    const seen = await reading
    await writing
    expect(seen?.generatedAt).toBe(1)
    expect(seen?.buildings[0].claims).not.toContainEqual(note('new'))
    const after = await writer.load(k)
    expect(after?.generatedAt).toBe(2)
    expect(after?.buildings[0].claims).toContainEqual(note('new'))
  }))

  it('R4-4 (D7-5): a repeated intent is answered from its first result and never applied again, even after eviction', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const intent = { op: 'add', id: ID.opRetry, key: 'project', itemId: 'api', claim: note('retry') }
    expect(await answerAnnotationIntent(a, intent)).toEqual({ ok: true })
    for (let i = 0; i < 20; i++) await a.add('project', 'api', note(String(i)))
    expect(await answerAnnotationIntent(a, intent)).toEqual({ ok: true })
    const notes = (await a.list('project')).api
    expect(notes).not.toContainEqual(note('retry'))
    expect(notes).toEqual(Array.from({ length: 20 }, (_, i) => note(String(i))))
  }))

  it('R4-5 (D7-3): a rename copy whose record write fails is taken back and never evicts a destination note', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const k = 'project'
    for (let i = 0; i < 19; i++) await a.add(k, 'new', note(String(i)))
    await a.add(k, 'old', note('source'))
    await mkdir(join(dir, 'world', 'annotations', `${hash(k)}.json.moved`))
    await expect(a.copyRenamed(k, { old: 'new' })).rejects.toThrow()
    // D9-4: a record that cannot be read hides nothing it might hide; read once it can be.
    await rm(join(dir, 'world', 'annotations', `${hash(k)}.json.moved`), { recursive: true, force: true })
    expect((await a.list(k)).new).toEqual(Array.from({ length: 19 }, (_, i) => note(String(i))))
    expect((await a.list(k)).old).toEqual([note('source')])
    expect(JSON.parse(await readFile(notesFile(dir, k), 'utf8'))['#pending']).toBeUndefined()
    expect(JSON.parse(await readFile(notesFile(dir, k), 'utf8'))['#staged']).toBeUndefined()
  }))

  it('R4-5b (D7-3): a rename copy onto a full destination keeps every destination note; the copies past the cap stay on the old id, hidden', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const k = 'project'
    for (let i = 0; i < 20; i++) await a.add(k, 'new', note(String(i)))
    await a.add(k, 'old', note('source'))
    await a.copyRenamed(k, { old: 'new' })
    expect((await a.list(k)).new).toEqual(Array.from({ length: 20 }, (_, i) => note(String(i))))
    expect((await a.list(k)).old).toBeUndefined()
    const file = JSON.parse(await readFile(notesFile(dir, k), 'utf8')) as Record<string, Array<{ text: string }>>
    expect(file.old.map((c) => c.text)).toEqual(['source'])
  }))

  it('R4-6 / D7-1: a second launch during a live transaction never rolls back the first writer\'s acknowledged note', () => sandbox(async (dir) => {
    const k = 'design:probe'
    const a = createAnnotationStore(dir)
    const raw = createWorldStore(dir)
    const writer = withAnnotations(raw, a)
    const doc = designDoc(k)
    await raw.save(doc)
    await writer.transact!(k, async (tx: StoreTx) => {
      await a.add(k, 'api', note('victim'), { tx })
      const child = fork(secondLaunch, [dir], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      expect((await once(child, 'exit'))[0]).toBe(0)
      await writer.save({ ...doc, generatedAt: 2 }, { tx })
    })
    expect((await writer.load(k))?.generatedAt).toBe(2)
    expect((await writer.load(k))?.buildings[0].claims).toEqual([note('victim')])
    expect(existsSync(notesFile(dir, 'project'))).toBe(false)
  }), 60_000)
})

describe('DSN R7: Opus R7 findings', () => {
  it('Opus R7-1 (D7-1): before main holds the single-instance lock the store writes nothing: no recovery, no add, no adoption', () => sandbox(async (dir) => {
    const k = 'design:probe'
    // A pending add its design does not record: recovery would take it back.
    const armed = createAnnotationStore(dir)
    await createWorldStore(dir).save(designDoc(k))
    await expect(armed.transact(k, async (tx) => {
      await armed.add(k, 'api', note('pending'), { tx })
      throw new Error('crash before the save')
    })).rejects.toThrow()
    const file = notesFile(dir, k)
    // The transaction's end took it back; write a pending one by hand, as a crash would leave it.
    await writeFile(file, JSON.stringify({ api: [{ ...note('left'), op: 'op-left' }], '#pending': [{ op: 'op-left', key: k, itemId: 'api', evicted: [] }] }))
    await writeFile(join(dir, 'world', 'annotations', `${hash('old')}.json`), JSON.stringify({ api: [note('aliased')] }))
    const before = readFileSync(file, 'utf8')
    vi.resetModules()
    const fresh = await import('../../src/main/world/annotations')
    const store = fresh.createAnnotationStore(dir)
    // It reads nothing to settle and warns of nothing: a second launch is not a fault.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await store.recover()
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
    expect(readFileSync(file, 'utf8')).toBe(before)
    await expect(store.add('project', 'x', note('x'))).rejects.toMatchObject({ code: 'WORLD_SAVE_FAILED' })
    expect(existsSync(notesFile(dir, 'project'))).toBe(false)
    expect(await fresh.adoptAnnotationAliases(dir, 'new', ['old'])).toEqual([])
    expect(existsSync(notesFile(dir, 'new'))).toBe(false)
    // Once armed (main got the lock), start-up recovery settles it.
    const writes = await import('../../src/main/world/annotationWrites')
    fresh.startAnnotationWrites(store)
    expect(writes.annotationWritesArmed()).toBe(true)
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf8'))['#pending']).toBeUndefined())
    vi.resetModules()
  }))

  it('Opus R7-1 (D7-1): main arms the store only after app.requestSingleInstanceLock() succeeds, and recovers there', () => {
    const src = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8')
    expect(src).not.toMatch(/void worldDesignAnnotations\.recover\(\)/)
    const lock = src.indexOf('const gotTheLock = app.requestSingleInstanceLock()')
    const start = src.indexOf('startAnnotationWrites(worldDesignAnnotations)')
    expect(lock).toBeGreaterThan(0)
    expect(start).toBeGreaterThan(lock)
    expect(src.slice(lock, start)).toContain('} else {')
  })

  it('Opus R7-3 (D7-2): inside a transaction, work without its handle never joins it: a read sees only what is final', () => sandbox(async (dir) => {
    const k = 'design:probe'
    await createWorldStore(dir).save(designDoc(k))
    const a = createAnnotationStore(dir)
    let outside!: Promise<{ byItem: Record<string, Claim[]> }>
    let inside: Record<string, Claim[]> = {}
    await expect(a.transact(k, async (tx) => {
      await a.add(k, 'api', note('pending'), { tx })
      inside = (await a.listStrict(k, undefined, tx)).byItem
      // DSN R9 (D9-4): a read without the handle is a snapshot in the queue, so it is taken once the transaction ended.
      outside = a.listStrict(k)
      throw new Error('not saved')
    })).rejects.toThrow()
    expect(inside.api).toEqual([note('pending')])
    expect((await outside).byItem.api).toBeUndefined()
    expect((await a.list(k)).api).toBeUndefined()
  }))

  it('Opus R7-4 (D7-6): adoption reads its retry record and the older files inside the queue', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const holding = gate()
    const held = gate()
    const hold = a.transact('new', async () => {
      held.open()
      await holding.wait
    })
    await held.wait
    const adopting = adoptAnnotationAliases(dir, 'new', ['old'])
    await sleep(50)
    // Written while an earlier write holds the queue: adoption, queued after it, must see it.
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    await writeFile(join(dir, 'world', 'annotations', `${hash('old')}.json`), JSON.stringify({ api: [note('aliased')] }))
    holding.open()
    await hold
    expect(await adopting).toEqual(['old'])
    expect((await a.list('new')).api).toEqual([note('aliased')])
    expect(await pendingAdoptionKeys(dir, 'new')).toEqual([])
  }))
})
