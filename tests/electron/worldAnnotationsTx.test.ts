// DSN R5: one transaction for every change to a design's notes, claims or names. Each Codex R2 probe and each Opus R5
// case is a named test here (signoff-decisions.md, "DSN R5").
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { minimal } from '../renderer/world/helpers'
import { adoptAnnotationAliases, createAnnotationStore, MIGRATED_KEY, PENDING_KEY, withAnnotations, type AnnotationStore } from '../../src/main/world/annotations'
import type { StoreTx } from '../../src/main/world/worldStore'
import { createWorldStore, WORLD_READ_FAILED, WorldReadError, worldFileName } from '../../src/main/world/worldStore'
import type { Claim, WorldDoc } from '../../src/shared/world/types'
import { runtimeText } from '../../src/shared/world/runtimeNames'

const person = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })
const agent = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'transcriptStep', ref: 'noted by an agent through world_annotate' }] })
const notes = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `note${from + i}`)

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'world-annot-tx-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const annotationsFile = (key = 'design:x'): string => join(dir, 'world', 'annotations', `${createHash('sha256').update(key).digest('hex')}.json`)
const worldFile = (): string => join(dir, 'world', worldFileName('design:x'))
const raw = async (): Promise<WorldDoc> => JSON.parse(await readFile(worldFile(), 'utf8')) as WorldDoc
const design = (claims: Record<string, Claim[]>, over: Partial<WorldDoc> = {}): WorldDoc => {
  const doc = { ...minimal(), projectKey: 'design:x', ...over } as WorldDoc
  doc.buildings = doc.buildings.map((b) => ({ ...b, claims: claims[b.id] ?? b.claims }))
  doc.edges = doc.edges.map((e) => ({ ...e, claims: claims[e.id] ?? e.claims }))
  return doc
}
const on = (doc: WorldDoc, id: string): string[] => [...doc.buildings, ...doc.edges].find((p) => p.id === id)!.claims.map((c) => c.text)
const exists = async (file: string): Promise<boolean> => readFile(file).then(() => true, () => false)
const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined)

describe('T3: a read never writes', () => {
  it("a load of a design from before shows the file's notes, writing no note and no mark (Codex R2 :27)", async () => {
    await createWorldStore(dir).save(design({ b1: [agent('note1')] }))
    const annotations = createAnnotationStore(dir)
    const loaded = (await withAnnotations(createWorldStore(dir), annotations).load('design:x')) as WorldDoc
    expect(on(loaded, 'b1')).toEqual(['note1'])
    expect(await exists(annotationsFile())).toBe(false)
    expect(await annotations.listStrict('design:x')).toEqual({ byItem: {}, migrated: false })
  })

  it('a newer world put in place after the load is never moved: the save that would move the notes finds it and writes no note and no mark (Codex R2 :37)', async () => {
    await createWorldStore(dir).save(design({ b1: [agent('note1')] }))
    const annotations = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), annotations)
    const loaded = (await store.load('design:x')) as WorldDoc
    const newer = JSON.stringify({ ...design({ b1: [agent('newer note')] }), version: 99 })
    await writeFile(worldFile(), newer)
    await store.save(loaded)
    expect(loaded.savedByNewer).toBe(true)
    expect(await readFile(worldFile(), 'utf8')).toBe(newer)
    expect(await exists(annotationsFile())).toBe(false)
  })

  it("an unmarked design's load shows the store's notes and the file's newest 20 the store lacks, as the move would, in memory", async () => {
    await createWorldStore(dir).save(design({ b1: notes(0, 21).map(agent), e1: [person('By hand.')] }, { runtimeNames: { b1: ['legacy'] }, runtimeHandSet: ['b1'] }))
    const annotations = createAnnotationStore(dir)
    await annotations.add('design:x', 'b2', agent('stored'))
    const before = await readFile(annotationsFile(), 'utf8')
    const loaded = (await withAnnotations(createWorldStore(dir), annotations).load('design:x')) as WorldDoc
    expect(on(loaded, 'b1')).toEqual(notes(2, 21))
    expect(on(loaded, 'b2')).toEqual(['stored'])
    expect(loaded.runtimeNames.b1).toEqual(['legacy'])
    expect(loaded.runtimeHandSet).toEqual(['b1'])
    expect(await readFile(annotationsFile(), 'utf8')).toBe(before)
  })

  it('the move happens in the first write instead, from the file as read then, and marks the key', async () => {
    await createWorldStore(dir).save(design({ b1: [agent('note1')] }))
    const annotations = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), annotations)
    const loaded = (await store.load('design:x')) as WorldDoc
    await store.save(loaded)
    expect(await annotations.listStrict('design:x')).toEqual({ byItem: { b1: [agent('note1')] }, migrated: true })
    expect(on(await raw(), 'b1')).toEqual([])
    expect(on((await withAnnotations(createWorldStore(dir), createAnnotationStore(dir)).load('design:x')) as WorldDoc, 'b1')).toEqual(['note1'])
  })
})

describe('T2: migration is computed inside the transaction, and skipped once the key is marked', () => {
  it('a delayed move of a stale batch, after another process marked the key and added note 21, resurrects nothing (Codex R2 :53)', async () => {
    await createWorldStore(dir).save(design({ b1: notes(0, 19).map(agent) }))
    // Process A reads the design before any move.
    const a = createAnnotationStore(dir)
    const storeA = withAnnotations(createWorldStore(dir), a)
    const seenByA = (await storeA.load('design:x')) as WorldDoc
    expect(on(seenByA, 'b1')).toEqual(notes(0, 19))
    // Process B moves the notes (its first write) and adds note20, evicting note0.
    const b = createAnnotationStore(dir)
    const storeB = withAnnotations(createWorldStore(dir), b)
    await storeB.save((await storeB.load('design:x')) as WorldDoc)
    await b.add('design:x', 'b1', agent('note20'))
    // A's stale batch, and A's save of what it read, move nothing more.
    await a.addMissing('design:x', { b1: notes(0, 19).map(agent) })
    await storeA.save(seenByA)
    const texts = (await a.listStrict('design:x')).byItem.b1.map((c) => c.text)
    expect(texts).toEqual(notes(1, 20))
    expect(texts).not.toContain('note0')
  })

  it('a second addMissing for a marked key is skipped, writing nothing', async () => {
    const store = createAnnotationStore(dir)
    await store.addMissing('design:x', { b1: [agent('first')] })
    const before = await readFile(annotationsFile(), 'utf8')
    await store.addMissing('design:x', { b1: [agent('second')] })
    expect(await readFile(annotationsFile(), 'utf8')).toBe(before)
    expect(await store.listStrict('design:x')).toEqual({ byItem: { b1: [agent('first')] }, migrated: true })
  })
})

describe('T5: a malformed annotations file reads as empty, and the next write keeps a backup (Opus R5-1)', () => {
  it('an add over `{not json` succeeds and keeps the bytes in a .bad backup', async () => {
    const store = createAnnotationStore(dir)
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    await writeFile(annotationsFile('k'), '{not json')
    expect(await store.listStrict('k')).toEqual({ byItem: {}, migrated: false })
    await store.add('k', 'b1', person('ok'))
    expect(await store.list('k')).toEqual({ b1: [person('ok')] })
    const backups = (await readdir(join(dir, 'world', 'annotations'))).filter((n) => n.endsWith('.bad'))
    expect(backups).toHaveLength(1)
    expect(await readFile(join(dir, 'world', 'annotations', backups[0]), 'utf8')).toBe('{not json')
  })
})

describe('T4: a store that cannot be read fails closed (Opus R5-3)', () => {
  it('a marked key, after a restart with its store held, shows no note of the file, gives the read-failure words, and a save writes no note', async () => {
    const warn = quiet()
    try {
      await createWorldStore(dir).save(design({ b1: [agent('moved')] }))
      const first = withAnnotations(createWorldStore(dir), createAnnotationStore(dir))
      await first.save((await first.load('design:x')) as WorldDoc)
      expect((await createAnnotationStore(dir).listStrict('design:x')).migrated).toBe(true)
      // An older Termpolis writes a note into the file afterwards.
      await createWorldStore(dir).save(design({ b1: [agent('moved'), agent('written by an older version')] }))
      const held = async (file: string, enc: 'utf8'): Promise<string> => {
        if (file === annotationsFile()) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
        return readFile(file, enc)
      }
      const restarted = withAnnotations(createWorldStore(dir), createAnnotationStore(dir, { readFile: held, sleep: async () => undefined }))
      const e = await restarted.load('design:x').then(() => null, (x: unknown) => x)
      expect(e).toBeInstanceOf(WorldReadError)
      expect((e as Error).message).toBe(WORLD_READ_FAILED)
      const before = await readFile(worldFile(), 'utf8')
      await expect(restarted.save(design({ b1: [agent('written by an older version')] }))).rejects.toThrow()
      expect(await readFile(worldFile(), 'utf8')).toBe(before)
    } finally {
      warn.mockRestore()
    }
  })

  it('an unmarked key whose store cannot be read gives the read-failure words too, never the file alone', async () => {
    const warn = quiet()
    try {
      await createWorldStore(dir).save(design({ b1: [agent('note1')] }))
      await mkdir(join(annotationsFile(), 'held'), { recursive: true })
      await expect(withAnnotations(createWorldStore(dir), createAnnotationStore(dir)).load('design:x')).rejects.toBeInstanceOf(WorldReadError)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('NIT R5-4: a marked key ignores the hand-set mark of a file from before', () => {
  it("names a file from before set by hand never win over the store's newer names for that part", async () => {
    await createWorldStore(dir).save(design({}, { runtimeNames: { b1: ['old-name'] }, runtimeHandSet: ['b1'] }))
    const annotations = createAnnotationStore(dir)
    await annotations.addMissing('design:x', { b1: [person(runtimeText(['old-name']))] })
    await annotations.add('design:x', 'b1', person(runtimeText(['new-name'])))
    const loaded = (await withAnnotations(createWorldStore(dir), annotations).load('design:x')) as WorldDoc
    expect(loaded.runtimeNames.b1).toEqual(['new-name'])
    expect(loaded.runtimeHandSet).toEqual(['b1'])
  })

  it('a marked file of claims only reads back its mark as set', async () => {
    const store = createAnnotationStore(dir)
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    await writeFile(annotationsFile(), JSON.stringify({ [MIGRATED_KEY]: true }))
    expect(await store.listStrict('design:x')).toEqual({ byItem: {}, migrated: true })
  })
})

describe('the move adds a service-names claim only to a part that holds none', () => {
  it("a design's names for a part the store names already are not added", async () => {
    const store = createAnnotationStore(dir)
    await store.add('design:x', 'b1', person(runtimeText(['stored'])))
    await store.addMissing('design:x', { b1: [person(runtimeText(['from the file'])), agent('a note')] })
    expect(await store.listStrict('design:x')).toEqual({ byItem: { b1: [agent('a note'), person(runtimeText(['stored']))] }, migrated: true })
  })
})

describe('D6-1a: one writer, one queue for the folder', () => {
  it('two adds at once from two stores in this process, on one key, both land: the queue runs one, then the other', async () => {
    const a = createAnnotationStore(dir)
    const b = createAnnotationStore(dir)
    await Promise.all([a.add('k', 'b1', person('from a')), b.add('k', 'b1', person('from b')), a.add('k', 'b2', person('a on b2'))])
    expect((await a.list('k')).b1.map((c) => c.text).sort()).toEqual(['from a', 'from b'])
    expect((await a.list('k')).b2).toEqual([person('a on b2')])
  })

  it('a write handed the transaction runs in it (no wait on itself), one not handed it queues behind it (D7-2), and one handed it after it ends rejects TX_ENDED, writing nothing (D8-1)', async () => {
    const store = createAnnotationStore(dir)
    let fire: () => void = () => undefined
    const go = new Promise<void>((r) => { fire = r })
    let late: Promise<unknown> = Promise.resolve()
    let unrelated: Promise<void> = Promise.resolve()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await store.transact('k', async (tx) => {
        await store.add('k', 'b1', person('inside'), { tx })
        unrelated = store.add('k', 'b1', person('unrelated'))
        late = go.then(() => store.add('k', 'b1', person('after'), { tx })).catch((e: unknown) => e)
        await new Promise<void>((r) => { setTimeout(r, 1) })
        // DSN R9 (D9-4): a read is made in the queue, so inside the transaction it goes through the handle.
        expect((await store.listStrict('k', undefined, tx)).byItem.b1.map((c) => c.text)).toEqual(['inside'])
      })
      fire()
      expect(await late).toMatchObject({ code: 'TX_ENDED' })
      await unrelated
    } finally {
      warn.mockRestore()
    }
    expect((await store.list('k')).b1.map((c) => c.text)).toEqual(['inside', 'unrelated'])
  })

  it('DSN R8 (D8-1): a transaction ends when its function settles: a write handed its handle and left running writes nothing after that', async () => {
    const store = createAnnotationStore(dir)
    let joined: Promise<unknown> = Promise.resolve()
    let unrelated: Promise<void> = Promise.resolve()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await store.transact('k', async (h) => {
        // Not awaited: the work returns while its add still reads, so the add's write comes after the end.
        joined = store.add('k', 'b1', person('joined'), { tx: h }).catch((e: unknown) => e)
        unrelated = store.add('k', 'b1', person('unrelated'))
      })
      expect(await joined).toMatchObject({ code: 'TX_ENDED' })
      await unrelated
      expect((await store.list('k')).b1.map((c) => c.text)).toEqual(['unrelated'])
      // Work on another file handed the handle and left running rejects too, and the transaction keeps its own answer.
      let bad: Promise<unknown> = Promise.resolve()
      expect(await store.transact('k', async (h) => {
        bad = store.transact('k2', async () => { throw new Error('joined on another file') }, h).catch((e: unknown) => e)
        return 'answer'
      })).toBe('answer')
      expect(await bad).toBeInstanceOf(Error)
    } finally {
      warn.mockRestore()
    }
  })

  it('a design add handed the handle of a transaction on another file is its own write, final at once, not pending on a save', async () => {
    const store = createAnnotationStore(dir)
    await store.transact('project', async (h) => {
      await store.add('design:other', 'api', person('own write'), { tx: h })
    })
    expect((await store.list('design:other')).api.map((c) => c.text)).toEqual(['own write'])
  })

  it('DSN R9 (D9-3a): a write not yet on the disk when the function settles asks its handle there and writes nothing; the end waits for it before the queue moves on', async () => {
    let started: () => void = () => undefined
    const landing = new Promise<void>((r) => { started = r })
    const order: string[] = []
    const store = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (text.includes('slow')) {
          started()
          await new Promise<void>((r) => { setTimeout(r, 80) })
        }
        await write(file, text)
        order.push(text.includes('next') ? 'next' : 'slow')
      }
    })
    let slow: Promise<unknown> = Promise.resolve()
    await store.transact('k', async (h) => {
      slow = store.add('k', 'b1', person('slow'), { tx: h }).catch((e: unknown) => e)
      await landing
    })
    // The end waited for the write (the next write queued now runs after it), which reached the disk with its handle ended.
    const next = store.add('k', 'b1', person('next'))
    expect(await slow).toMatchObject({ code: 'TX_ENDED' })
    await next
    expect(order).toEqual(['next'])
    expect((await store.list('k')).b1.map((c) => c.text)).toEqual(['next'])
  })

  it('DSN R8 (D8-1): a transaction run inside another, on another file, writes nothing once the one holding the queue ended', async () => {
    const store = createAnnotationStore(dir)
    let go: () => void = () => undefined
    const gate = new Promise<void>((r) => { go = r })
    let inner: Promise<unknown> = Promise.resolve()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await store.transact('k', async (h) => {
        inner = store.transact('k2', async (h2) => {
          await gate
          await store.add('k2', 'b1', person('too late'), { tx: h2 })
        }, h).catch((e: unknown) => e)
        // Let the inner transaction start before this one ends.
        await new Promise<void>((r) => { setTimeout(r, 10) })
      })
      go()
      expect(await inner).toMatchObject({ code: 'TX_ENDED' })
    } finally {
      warn.mockRestore()
    }
    expect(await exists(annotationsFile('k2'))).toBe(false)
  })

  it('DSN R8 (D8-1): a call still on the handle\'s chain when the function settles rejects TX_ENDED when its turn comes', async () => {
    let release: () => void = () => undefined
    const held = new Promise<void>((r) => { release = r })
    const store = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (text.includes('first')) await held
        await write(file, text)
      }
    })
    let second: Promise<unknown> = Promise.resolve()
    let first: Promise<unknown> = Promise.resolve()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const done = store.transact('k', async (h) => {
        first = store.add('k', 'b1', person('first'), { tx: h })
        second = store.add('k', 'b1', person('second'), { tx: h }).catch((e: unknown) => e)
        await new Promise<void>((r) => { setTimeout(r, 20) })
      })
      await new Promise<void>((r) => { setTimeout(r, 40) })
      release()
      await done
      // DSN R9 (D9-3a): the first write asks its handle right before the disk, after the function settled: refused too.
      await expect(first).rejects.toMatchObject({ code: 'TX_ENDED' })
      expect(await second).toMatchObject({ code: 'TX_ENDED' })
      expect(warn.mock.calls.some((c) => String(c[0]).includes('ended'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
    expect((await store.list('k')).b1).toBeUndefined()
  })

  it('DSN R8 (D8-1): a handle used after its function settled rejects TX_ENDED at once, and the next write holding the queue lands alone', async () => {
    const store = createAnnotationStore(dir)
    let kept: StoreTx | undefined
    await store.transact('k', async (tx) => { kept = tx })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await store.transact('k', async (tx) => {
        await expect(store.add('k', 'b1', person('left over'), { tx: kept })).rejects.toMatchObject({ code: 'TX_ENDED' })
        await expect(store.reading('k', async () => 'read', kept)).rejects.toMatchObject({ code: 'TX_ENDED' })
        await store.add('k', 'b1', person('holder'), { tx })
      })
    } finally {
      warn.mockRestore()
    }
    expect((await store.list('k')).b1.map((c) => c.text)).toEqual(['holder'])
  })

  it("a write handed the transaction on another key of the folder runs in it too and never waits on the queue it holds; an adoption started meanwhile waits for it (D7-2)", async () => {
    const store = createAnnotationStore(dir)
    await store.add('old', 'b3', person('older'))
    let adopted: Promise<string[]> = Promise.resolve([])
    const done = await Promise.race([
      store.transact('k', async (tx) => {
        await store.add('k', 'b1', person('on k'), { tx })
        await store.add('other', 'b2', person('on other'), { tx })
        adopted = adoptAnnotationAliases(dir, 'new', ['old'])
        await new Promise<void>((r) => { setTimeout(r, 5) })
        expect((await store.listStrict('new', undefined, tx)).byItem).toEqual({})
        return 'done'
      }),
      new Promise<string>((r) => { setTimeout(() => r('waited on itself'), 2000) })
    ])
    expect(done).toBe('done')
    expect(await adopted).toEqual(['old'])
    expect((await store.list('k')).b1).toEqual([person('on k')])
    expect((await store.list('other')).b2).toEqual([person('on other')])
    expect((await store.list('new')).b3).toEqual([person('older')])
  })

  it('a work that fails after an add on a project world leaves the add: only a design records op ids, so only its adds are pending', async () => {
    const store = createAnnotationStore(dir)
    await expect(store.transact('k', async (tx) => {
      await store.add('k', 'b1', person('mine'), { tx })
      throw new Error('the work failed')
    })).rejects.toThrow('the work failed')
    expect((await store.list('k')).b1.map((c) => c.text)).toEqual(['mine'])
    expect(JSON.parse(await readFile(annotationsFile('k'), 'utf8'))[PENDING_KEY]).toBeUndefined()
  })

  it("a design's world file that cannot be read when a write's transaction begins refuses it with the read-failure words, writing nothing (D6-4)", async () => {
    await createWorldStore(dir).save(design({ b1: [agent('note1')] }))
    await writeFile(worldFile(), '{not json')
    const annotations = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), annotations)
    await expect(store.transact!('design:x', async () => annotations.add('design:x', 'b1', person('mine')))).rejects.toMatchObject({ name: 'WorldReadError', message: WORLD_READ_FAILED })
    expect(await exists(annotationsFile())).toBe(false)
    expect(await readFile(worldFile(), 'utf8')).toBe('{not json')
  })

  it("two saves of a design in one transaction: the first save's own write does not lose the second", async () => {
    await createWorldStore(dir).save(design({}))
    const annotations = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), annotations)
    let runs = 0
    await store.transact!('design:x', async (tx) => {
      runs++
      await store.save(design({}, { title: 'first' }), { tx })
      await store.save(design({}, { title: 'second' }), { tx })
    })
    expect(runs).toBe(1)
    expect((await raw()).title).toBe('second')
  })
})

describe('D6-2, D6-3: a pending add the design never records is taken back by its op id', () => {
  /** A design transaction that runs `add` and saves nothing, so no save records its op ids. */
  const unrecorded = async (annotations: AnnotationStore, add: (tx: StoreTx) => Promise<void>): Promise<void> => {
    const store = withAnnotations(createWorldStore(dir), annotations)
    await store.transact!('design:x', async (tx) => {
      await add(tx)
    })
  }
  /** A design transaction that runs `add` and saves the design, which records its op ids. */
  const recorded = async (annotations: AnnotationStore, add: (tx: StoreTx) => Promise<void>): Promise<void> => {
    const store = withAnnotations(createWorldStore(dir), annotations)
    await store.transact!('design:x', async (tx) => {
      await add(tx)
      await store.save(design({}), { tx })
    })
  }

  it('takes back the note and the names it added and puts back what they replaced and what the cap took (the 21st note)', async () => {
    await createWorldStore(dir).save(design({}))
    const annotations = createAnnotationStore(dir)
    for (const t of notes(1, 20)) await recorded(annotations, (tx) => annotations.add('design:x', 'b1', person(t), { tx }))
    await recorded(annotations, (tx) => annotations.add('design:x', 'b1', person(runtimeText(['old'])), { tx }))
    await unrecorded(annotations, async (tx) => {
      await annotations.add('design:x', 'b1', person('note21'), { tx })
      await annotations.add('design:x', 'b1', person(runtimeText(['new'])), { tx })
      await annotations.add('design:x', 'b2', person('another'), { tx })
    })
    expect((await annotations.list('design:x')).b1.map((c) => c.text)).toEqual([...notes(1, 20), runtimeText(['old'])])
    expect((await annotations.list('design:x')).b2).toBeUndefined()
    expect(JSON.parse(await readFile(annotationsFile(), 'utf8'))[PENDING_KEY]).toBeUndefined()
  })

  it('an add of a note the part holds already adds nothing, so nothing is pending and nothing is taken back', async () => {
    await createWorldStore(dir).save(design({}))
    const annotations = createAnnotationStore(dir)
    await annotations.add('design:x', 'b1', person('once'))
    await unrecorded(annotations, (tx) => annotations.add('design:x', 'b1', person('once'), { tx }))
    expect(await annotations.list('design:x')).toEqual({ b1: [person('once')] })
  })

  it('a pending note whose claim is gone from the file already takes back nothing more', async () => {
    await createWorldStore(dir).save(design({}))
    const annotations = createAnnotationStore(dir)
    await unrecorded(annotations, async (tx) => {
      await annotations.add('design:x', 'b1', person('mine'), { tx })
      // The file rewritten without it: the claim is gone, its pending entry stays.
      const file = JSON.parse(await readFile(annotationsFile(), 'utf8')) as Record<string, unknown>
      delete file.b1
      await writeFile(annotationsFile(), JSON.stringify(file))
    })
    expect(await annotations.list('design:x')).toEqual({})
  })

  it('a note added again to the part it was copied away from is hidden there again, keeping the copy', async () => {
    await createWorldStore(dir).save(design({}))
    const annotations = createAnnotationStore(dir)
    await annotations.add('design:x', 'a', person('X'))
    await annotations.add('design:x', 'a', person('Y'))
    await annotations.copyRenamed('design:x', { a: 'b' })
    expect(await annotations.list('design:x')).toEqual({ b: [person('X'), person('Y')] })
    await unrecorded(annotations, async (tx) => {
      await annotations.add('design:x', 'a', person('X'), { tx })
      expect((await annotations.listStrict('design:x', undefined, tx)).byItem).toEqual({ a: [person('X')], b: [person('X'), person('Y')] })
    })
    expect(await annotations.list('design:x')).toEqual({ b: [person('X'), person('Y')] })
    // Hidden again, not dropped: the file keeps it under the old id, as the rename left it.
    expect((JSON.parse(await readFile(annotationsFile(), 'utf8')) as Record<string, Claim[]>).a.map((c) => c.text).sort()).toEqual(['X', 'Y'])
    // A part whose every claim was copied away: the take-back starts its record again.
    await annotations.add('design:x', 'c', person('Z'))
    await annotations.copyRenamed('design:x', { c: 'd' })
    await unrecorded(annotations, (tx) => annotations.add('design:x', 'c', person('Z'), { tx }))
    expect((await annotations.list('design:x')).c).toBeUndefined()
    expect((await annotations.list('design:x')).d).toEqual([person('Z')])
  })

  it('a take-back that cannot write is logged, never thrown: the transaction keeps its answer, and the next one settles it first', async () => {
    await createWorldStore(dir).save(design({}))
    let failWrites = false
    const annotations = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (failWrites) throw Object.assign(new Error('disk'), { code: 'EIO', syscall: 'rename' })
        await write(file, text)
      }
    })
    const warn = quiet()
    const store = withAnnotations(createWorldStore(dir), annotations)
    expect(await store.transact!('design:x', async (tx) => {
      await annotations.add('design:x', 'b1', person('mine'), { tx })
      failWrites = true
      return 'answer'
    })).toBe('answer')
    expect(warn).toHaveBeenCalled()
    // A reader outside a transaction never shows the unrecorded note, though the file still holds it pending.
    expect(await annotations.list('design:x')).toEqual({})
    expect(JSON.parse(await readFile(annotationsFile(), 'utf8'))[PENDING_KEY]).toHaveLength(1)
    failWrites = false
    await annotations.add('design:x', 'b2', person('next'))
    expect(await annotations.list('design:x')).toEqual({ b2: [person('next')] })
    expect(JSON.parse(await readFile(annotationsFile(), 'utf8'))[PENDING_KEY]).toBeUndefined()
  })
})
