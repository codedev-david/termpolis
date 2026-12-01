// DSN R6 (D6-3): settling a design's pending adds writes the record of notes copied away BEFORE the notes file, so a
// failure between the two leaves the add pending and hidden, never final and shown on the part it was copied away from.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { minimal } from '../renderer/world/helpers'
import { createAnnotationStore, MOVED_SUFFIX, PENDING_KEY, withAnnotations } from '../../src/main/world/annotations'
import { createWorldStore, worldFileName } from '../../src/main/world/worldStore'
import type { Claim, WorldDoc } from '../../src/shared/world/types'

// A rename onto a path ending in `refuseTo` fails with EIO (not a code the rename retries). `gate`: the next read of a path
// ending in its `suffix` says it `arrived`, then waits for `open` before it reads (one read only). `failRead`: the next read
// of a path ending so fails with EIO (one read only).
interface Gate { suffix: string; arrived: () => void; open: Promise<void> }
const faults = vi.hoisted(() => ({ refuseTo: '', gate: null as Gate | null, failRead: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    readFile: async (...a: Parameters<typeof real.readFile>) => {
      if (faults.failRead && String(a[0]).endsWith(faults.failRead)) {
        faults.failRead = ''
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }
      const g = faults.gate
      if (g && String(a[0]).endsWith(g.suffix)) {
        faults.gate = null
        g.arrived()
        await g.open
      }
      return real.readFile(...a)
    },
    rename: async (...a: Parameters<typeof real.rename>) => {
      if (faults.refuseTo && String(a[1]).endsWith(faults.refuseTo)) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return real.rename(...a)
    }
  }
})

const sha = (key: string): string => createHash('sha256').update(key).digest('hex')
const person = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'world-annot-settle-'))
})
afterEach(async () => {
  faults.refuseTo = ''
  faults.gate = null
  faults.failRead = ''
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

describe('D6-3: the record of copied-away notes is written before the settled notes file', () => {
  it('a take-back whose record write fails leaves the add pending and hidden, and the next transaction settles it so', async () => {
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    const annotations = createAnnotationStore(dir)
    await annotations.add('design:x', 'a', person('X'))
    await annotations.add('design:x', 'a', person('Y'))
    await annotations.copyRenamed('design:x', { a: 'b' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const store = withAnnotations(createWorldStore(dir), annotations)
    // A design transaction whose add of X on `a` is never recorded by a save: it is taken back when the transaction ends.
    await store.transact!('design:x', async (tx) => {
      await annotations.add('design:x', 'a', person('X'), { tx })
      faults.refuseTo = MOVED_SUFFIX
    })
    expect(warn).toHaveBeenCalled()
    faults.refuseTo = ''
    // X stays hidden on `a`, where the rename copied it away from, and shows once, on `b`.
    expect(await annotations.list('design:x')).toEqual({ b: [person('X'), person('Y')] })
    await annotations.add('design:x', 'c', person('Z'))
    expect(await annotations.list('design:x')).toEqual({ b: [person('X'), person('Y')], c: [person('Z')] })
  })

  it("DSN R9 (D9-4): a reader started while a design's transaction runs reads in the queue after it, so a note the transaction made final shows, and one it took back does not", async () => {
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    const annotations = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), annotations)
    const base = { ...minimal(), projectKey: 'design:x' } as WorldDoc
    // Started outside the transaction, so the reader is one outside it (inside, it would read the transaction's notes).
    let startReading: () => void = () => undefined
    const reading = new Promise<void>((r) => { startReading = r }).then(() => annotations.list('design:x'))
    let read = false
    void reading.then(() => { read = true })
    await store.transact!('design:x', async (tx) => {
      await annotations.add('design:x', 'b1', person('P1'), { tx })
      await store.save({ ...base, title: 'one' }, { tx })
      // P2 is never recorded by a save: the transaction's end takes it back.
      await annotations.add('design:x', 'b2', person('P2'), { tx })
      startReading()
      await new Promise((r) => setTimeout(r, 50))
      // The reader waits for the queue the transaction holds: it has read nothing, pending or not.
      expect(read).toBe(false)
    })
    expect(await reading).toEqual({ b1: [person('P1')] })
  })

  it('a save that landed keeps its adds final when the design cannot be read back as the transaction ends', async () => {
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    const annotations = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), annotations)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await store.transact!('design:x', async (tx) => {
      await annotations.add('design:x', 'b1', person('P1'), { tx })
      await store.save({ ...minimal(), projectKey: 'design:x', title: 'one' } as WorldDoc, { tx })
      faults.failRead = worldFileName('design:x')
    })
    expect(faults.failRead).toBe('') // the read back did fail
    expect(await annotations.list('design:x')).toEqual({ b1: [person('P1')] })
    expect(JSON.parse(await readFile(join(dir, 'world', 'annotations', `${sha('design:x')}.json`), 'utf8'))[PENDING_KEY]).toBeUndefined()
  })

  it("a save whose design lands but reports a failure keeps its adds final, as the design on disk records them", async () => {
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    const annotations = createAnnotationStore(dir)
    let landsThenFails = false
    const worlds = createWorldStore(dir, {
      rename: async (from, to) => {
        await rename(from, to)
        if (landsThenFails) {
          landsThenFails = false
          throw Object.assign(new Error('EIO'), { code: 'EIO' })
        }
      }
    })
    const store = withAnnotations(worlds, annotations)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(store.transact!('design:x', async (tx) => {
      await annotations.add('design:x', 'b1', person('P1'), { tx })
      landsThenFails = true
      await store.save({ ...minimal(), projectKey: 'design:x', title: 'one' } as WorldDoc, { tx })
    })).rejects.toThrow()
    expect(JSON.parse(await readFile(join(dir, 'world', worldFileName('design:x')), 'utf8')).title).toBe('one')
    expect(await annotations.list('design:x')).toEqual({ b1: [person('P1')] })
  })

  it('a design transaction whose work fails takes its adds back as it ends, leaving nothing pending in the file', async () => {
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    const annotations = createAnnotationStore(dir)
    await annotations.add('design:x', 'b1', person('kept'))
    const store = withAnnotations(createWorldStore(dir), annotations)
    await expect(store.transact!('design:x', async (tx) => {
      await annotations.add('design:x', 'b1', person('P1'), { tx })
      throw new Error('the work failed')
    })).rejects.toThrow('the work failed')
    const file = JSON.parse(await readFile(join(dir, 'world', 'annotations', `${sha('design:x')}.json`), 'utf8')) as Record<string, unknown>
    expect(file[PENDING_KEY]).toBeUndefined()
    expect((file.b1 as Claim[]).map((c) => c.text)).toEqual(['kept'])
    expect(await annotations.list('design:x')).toEqual({ b1: [person('kept')] })
  })

  it("a save records only its own transaction's op ids: an op list the caller's doc carries is never written", async () => {
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    const store = withAnnotations(createWorldStore(dir), createAnnotationStore(dir))
    await store.save({ ...minimal(), projectKey: 'design:x', title: 'stale', annotationOps: ['an op of another save'] } as WorldDoc)
    const saved = JSON.parse(await readFile(join(dir, 'world', worldFileName('design:x')), 'utf8')) as WorldDoc
    expect(saved.title).toBe('stale')
    expect(saved.annotationOps).toBeUndefined()
  })
})

describe('D6-3: pending adds the file or the design does not explain', () => {
  const notesFile = (key: string): string => join(dir, 'world', 'annotations', `${sha(key)}.json`)
  const stored = (text: string, op: string): Claim & { op: string } => ({ ...person(text), op })
  const writeNotes = async (key: string, body: Record<string, unknown>): Promise<void> => {
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    await writeFile(notesFile(key), JSON.stringify(body), 'utf8')
  }
  const notesOnDisk = async (key: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(notesFile(key), 'utf8')) as Record<string, unknown>

  it('a pending entry of another shape is dropped, so the note it names is final and shown', async () => {
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    await writeNotes('design:x', { b1: [stored('X', 'o1')], [PENDING_KEY]: [{ op: 'o1', key: 'design:x', itemId: 'b1' }, 'junk', null] })
    expect(await createAnnotationStore(dir).list('design:x')).toEqual({ b1: [person('X')] })
  })

  it("a pending add on a key that is not a design's (a file edited by hand) has no design to record it, and is taken back", async () => {
    await writeNotes('p1', { b1: [stored('X', 'o1'), stored('Y', 'o2')], [PENDING_KEY]: [{ op: 'o2', key: 'p1', itemId: 'b1', evicted: [] }] })
    const annotations = createAnnotationStore(dir)
    expect(await annotations.list('p1')).toEqual({ b1: [person('X')] })
    await annotations.recover()
    expect((await notesOnDisk('p1'))[PENDING_KEY]).toBeUndefined()
    expect(await annotations.list('p1')).toEqual({ b1: [person('X')] })
  })

  it('a pending add of a design never saved is hidden, and taken back by the next transaction', async () => {
    await writeNotes('design:x', { b1: [stored('X', 'o1')], [PENDING_KEY]: [{ op: 'o1', key: 'design:x', itemId: 'b1', evicted: [] }] })
    const annotations = createAnnotationStore(dir)
    expect(await annotations.list('design:x')).toEqual({})
    await annotations.transact('design:x', async () => undefined)
    expect((await notesOnDisk('design:x'))[PENDING_KEY]).toBeUndefined()
    expect(await annotations.list('design:x')).toEqual({})
  })

  it('a design file that is not a world hides its pending adds from readers and refuses a transaction, settling nothing', async () => {
    await mkdir(join(dir, 'world'), { recursive: true })
    await writeFile(join(dir, 'world', worldFileName('design:x')), JSON.stringify({ not: 'a world' }), 'utf8')
    await writeNotes('design:x', { b1: [stored('X', 'o1')], [PENDING_KEY]: [{ op: 'o1', key: 'design:x', itemId: 'b1', evicted: [] }] })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const annotations = createAnnotationStore(dir)
    expect(await annotations.list('design:x')).toEqual({})
    await expect(annotations.transact('design:x', async () => 'ran')).rejects.toMatchObject({ code: 'WORLD_READ_FAILED' })
    expect(warn).toHaveBeenCalledWith('[world annotations] a design is not a world, so its pending notes stay pending')
    expect((await notesOnDisk('design:x'))[PENDING_KEY]).toHaveLength(1)
  })

  it('a note added again where it was copied away from, whose record write fails, is taken back hidden there, the record unchanged', async () => {
    // DSN R9 (D9-1): the add stages the prior files in the notes file, then writes the record, which fails; so does the
    // put-back of the record, the fault still set. The change stays staged (never committed, so never shown) until the
    // next write on the file puts it back.
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    const annotations = createAnnotationStore(dir)
    await annotations.add('design:x', 'a', person('X'))
    await annotations.add('design:x', 'a', person('Y'))
    await annotations.copyRenamed('design:x', { a: 'b' })
    const record = await readFile(`${notesFile('design:x')}${MOVED_SUFFIX}`, 'utf8')
    await annotations.transact('design:x', async (tx) => {
      faults.refuseTo = MOVED_SUFFIX
      await expect(annotations.add('design:x', 'a', person('X'), { tx })).rejects.toThrow()
      faults.refuseTo = ''
    })
    expect(await readFile(`${notesFile('design:x')}${MOVED_SUFFIX}`, 'utf8')).toBe(record)
    expect(await annotations.list('design:x')).toEqual({ b: [person('X'), person('Y')] })
    await annotations.add('design:x', 'c', person('Z'))
    expect(await readFile(`${notesFile('design:x')}${MOVED_SUFFIX}`, 'utf8')).toBe(record)
    expect((await notesOnDisk('design:x'))[PENDING_KEY]).toBeUndefined()
    expect((await notesOnDisk('design:x'))['#staged']).toBeUndefined()
    expect(await annotations.list('design:x')).toEqual({ b: [person('X'), person('Y')], c: [person('Z')] })
  })

  it('a transaction whose pending entries are gone from the file when it ends (restored from a copy) has nothing to settle', async () => {
    await createWorldStore(dir).save({ ...minimal(), projectKey: 'design:x' } as WorldDoc)
    const annotations = createAnnotationStore(dir)
    const restored = JSON.stringify({ b1: [stored('R', 'r1')] })
    await annotations.transact('design:x', async (tx) => {
      await annotations.add('design:x', 'b1', person('P1'), { tx })
      await writeFile(notesFile('design:x'), restored, 'utf8')
    })
    expect(await readFile(notesFile('design:x'), 'utf8')).toBe(restored)
  })

  it('a read failure with no code is never taken for a missing file: the strict read rejects, the lenient one shows nothing', async () => {
    const annotations = createAnnotationStore(dir, { readFile: async () => { throw new Error('no code at all') } })
    await expect(annotations.listStrict('p1')).rejects.toThrow()
    expect(await annotations.list('p1')).toEqual({})
  })

  it('a copy over a notes file that cannot be read rejects (it reads in its transaction, DSN R7 D7-3), copying and writing nothing', async () => {
    const annotations = createAnnotationStore(dir, { readFile: async () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) } })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(annotations.copyRenamed('p1', { a: 'b' })).rejects.toMatchObject({ code: 'ANNOTATIONS_READ_FAILED' })
    await expect(readFile(notesFile('p1'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
