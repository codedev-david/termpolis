// DSN R6 (D6-1a): one writer. A world host's notes writes go to main as intents and come back as answers; main makes every
// write in its one queue, and settles at start-up whatever a crash left pending (D6-3). signoff-decisions.md, "DSN R6".
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { minimal } from '../renderer/world/helpers'
import {
  annotationClient, answerAnnotationIntent, createAnnotationStore, PENDING_KEY, withAnnotations, type AnnotationAnswer, type AnnotationIntent,
  type AnnotationStore,
} from '../../src/main/world/annotations'
import { createWorldStore, WORLD_READ_FAILED, WORLD_SAVE_FAILED, WorldReadError } from '../../src/main/world/worldStore'
import { validateWorld } from '../../src/shared/world/validate'
import type { Claim, WorldDoc } from '../../src/shared/world/types'

const person = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })
const SAVE_FAILED = { ok: false, error: { message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' } }
const NOT_ONE = { ok: false, error: { message: 'annotation intent is not one main makes', name: 'Error' } }

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'world-annot-intent-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})
const annotationsFile = (key: string): string => join(dir, 'world', 'annotations', `${createHash('sha256').update(key).digest('hex')}.json`)
const design = (): WorldDoc => ({ ...minimal(), projectKey: 'design:x' }) as WorldDoc
/** A store whose every write rejects with `err`, its reads the real store's. */
const failing = (err: unknown): AnnotationStore => {
  const real = createAnnotationStore(dir)
  const reject = async (): Promise<never> => { throw err }
  return { ...real, add: reject, copyRenamed: reject }
}

describe('answerAnnotationIntent: main makes a host\'s write and answers', () => {
  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['an array', []],
    ['no key', { op: 'add', id: 'o1', itemId: 'b1', claim: person('x') }],
    ['an empty key', { op: 'add', id: 'o1', key: '', itemId: 'b1', claim: person('x') }],
    ["a design's key (its designer writes it, in main)", { op: 'add', id: 'o1', key: 'design:x', itemId: 'b1', claim: person('x') }],
    ['an add with no part', { op: 'add', id: 'o1', key: 'k', claim: person('x') }],
    ['a copy whose renames are not a record', { op: 'copyRenamed', id: 'o1', key: 'k', renames: ['a'] }],
    ['a copy renaming to something not text', { op: 'copyRenamed', id: 'o1', key: 'k', renames: { a: 1 } }],
    ['an op main does not make', { op: 'transact', id: 'o1', key: 'k' }],
    ['an intent whose op id is empty', { op: 'add', id: '', key: 'k', itemId: 'b1', claim: person('x') }],
    ['an intent whose op id is not text', { op: 'copyRenamed', id: 7, key: 'k', renames: { a: 'b' } }],
  ])('refuses %s, writing nothing', async (_, raw) => {
    expect(await answerAnnotationIntent(createAnnotationStore(dir), raw)).toEqual(NOT_ONE)
    expect(await readFile(annotationsFile('k')).then(() => true, () => false)).toBe(false)
  })

  it('DSN R9 (D9-2): makes an intent with no op id (op ids come from main; a rename copy carries none), and answers a read with its snapshot', async () => {
    const store = createAnnotationStore(dir)
    expect(await answerAnnotationIntent(store, { op: 'add', key: 'k', itemId: 'b1', claim: person('x') })).toEqual({ ok: true })
    expect(await answerAnnotationIntent(store, { op: 'copyRenamed', key: 'k', renames: { b1: 'b2' } })).toEqual({ ok: true })
    expect(await answerAnnotationIntent(store, { op: 'list', key: 'k' })).toEqual({ ok: true, value: { byItem: { b2: [person('x')] }, migrated: false } })
    // A read of a design's notes is main's too; a missing that is not a record is left out.
    expect(await answerAnnotationIntent(store, { op: 'list', key: 'design:x', missing: { p: [person('y')] } })).toEqual({ ok: true, value: { byItem: { p: [person('y')] }, migrated: false } })
    expect(await answerAnnotationIntent(store, { op: 'list', key: 'k', missing: 7 })).toEqual({ ok: true, value: { byItem: { b2: [person('x')] }, migrated: false } })
  })

  it('with no store in main, answers the save-failed words and writes nothing (fail closed)', async () => {
    expect(await answerAnnotationIntent(undefined, { op: 'add', id: 'o1', key: 'k', itemId: 'b1', claim: person('x') })).toEqual(SAVE_FAILED)
  })

  it('makes an add and a copy, then answers ok', async () => {
    const store = createAnnotationStore(dir)
    expect(await answerAnnotationIntent(store, { op: 'add', id: 'o1', key: 'k', itemId: 'a', claim: person('x') })).toEqual({ ok: true })
    expect(await answerAnnotationIntent(store, { op: 'copyRenamed', id: 'o2', key: 'k', renames: { a: 'b' } })).toEqual({ ok: true })
    expect(await store.list('k')).toEqual({ b: [person('x')] })
  })

  it('a read failure keeps its code and words', async () => {
    const answer = await answerAnnotationIntent(failing(new WorldReadError('ANNOTATIONS_READ_FAILED')), { op: 'add', id: 'o1', key: 'k', itemId: 'b1', claim: person('x') })
    expect(answer).toEqual({ ok: false, error: { message: WORLD_READ_FAILED, name: 'WorldReadError', code: 'ANNOTATIONS_READ_FAILED' } })
  })

  it("a failure on the disk goes out as the save-failed words, no path, and the log gets the error", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const disk = Object.assign(new Error("EIO: i/o error, rename 'C:\\Users\\someone\\x.json'"), { code: 'EIO', syscall: 'rename' })
    expect(await answerAnnotationIntent(failing(disk), { op: 'copyRenamed', id: 'o1', key: 'k', renames: { a: 'b' } })).toEqual(SAVE_FAILED)
    expect(warn).toHaveBeenCalledWith('[annotations] a write failed:', disk)
    // Something thrown that is no Error at all is the save's failure too.
    expect(await answerAnnotationIntent(failing('odd'), { op: 'add', id: 'o2', key: 'k', itemId: 'b1', claim: person('x') })).toEqual(SAVE_FAILED)
  })

  it("the store's own words (a note it refuses) go back as they are", async () => {
    const answer = await answerAnnotationIntent(createAnnotationStore(dir), { op: 'add', id: 'o1', key: 'k', itemId: 'b1', claim: { text: 'x' } })
    expect(answer.ok).toBe(false)
    const refused = await createAnnotationStore(dir).add('k', 'b1', { text: 'x' } as Claim).then(() => null, (e: Error) => ({ message: e.message, name: e.name }))
    expect(refused).not.toBeNull()
    expect((answer as Extract<AnnotationAnswer, { ok: false }>).error).toEqual(refused)
  })
})

describe('annotationClient: a host asks main for every read and every write (D6-1a, D9-4)', () => {
  it('asks main for each read and sends each write as an intent, resolving on ok', async () => {
    const real = createAnnotationStore(dir)
    await real.add('k', 'b1', person('there'))
    const asked: AnnotationIntent[] = []
    const client = annotationClient(async (intent) => {
      asked.push(intent)
      return intent.op === 'list' ? answerAnnotationIntent(real, intent) : { ok: true }
    })
    expect(await client.list('k')).toEqual({ b1: [person('there')] })
    expect(await client.listStrict('k', { b1: [person('missing')] })).toEqual({ byItem: { b1: [person('there'), person('missing')] }, migrated: false })
    expect(asked).toEqual([{ op: 'list', key: 'k' }, { op: 'list', key: 'k', missing: { b1: [person('missing')] } }])
    asked.length = 0
    await client.add('k', 'b2', person('asked'))
    await client.copyRenamed('k', { b1: 'b3' })
    // D9-2: an op id is main's (nextAnnotationOp), so a write with none carries none.
    expect(asked).toEqual([
      { op: 'add', key: 'k', itemId: 'b2', claim: person('asked') },
      { op: 'copyRenamed', key: 'k', renames: { b1: 'b3' } }
    ])
    await client.add('k', 'b2', person('mine'), { op: 'chosen' })
    await client.copyRenamed('k', { b1: 'b4' }, { op: 'chosen2' })
    expect(asked.slice(2).map((a) => 'id' in a ? a.id : undefined)).toEqual(['chosen', 'chosen2'])
    // The client wrote nothing itself, and a read with notes missing from the store only shows them (DSN R5 T3).
    expect(await real.list('k')).toEqual({ b1: [person('there')] })
  })

  it('a read main answers with no value reads as no notes; a refused read rejects listStrict and shows nothing in list', async () => {
    const empty = annotationClient(async () => ({ ok: true }))
    expect(await empty.listStrict('k')).toEqual({ byItem: {}, migrated: false })
    const failing = annotationClient(async () => ({ ok: false, error: { message: 'x', name: 'WorldReadError', code: 'ANNOTATIONS_READ_FAILED' } }))
    await expect(failing.listStrict('k')).rejects.toMatchObject({ code: 'ANNOTATIONS_READ_FAILED' })
    expect(await failing.list('k')).toEqual({})
  })

  it('a copy that renames nothing asks nothing', async () => {
    const ask = vi.fn(async (): Promise<AnnotationAnswer> => ({ ok: true }))
    await annotationClient(ask).copyRenamed('k', {})
    expect(ask).not.toHaveBeenCalled()
  })

  it.each(['WORLD_READ_FAILED', 'ANNOTATIONS_READ_FAILED', 'SOURCES_READ_FAILED'] as const)('an answer with the read code %s rejects as that WorldReadError', async (code) => {
    const client = annotationClient(async () => ({ ok: false, error: { message: 'anything', name: 'Whatever', code } }))
    const err = await client.add('k', 'b1', person('x')).then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(WorldReadError)
    expect(err).toMatchObject({ code, message: new WorldReadError(code).message })
  })

  it("an answer's words, name and code come back as the error; a missing name reads as Error, a missing code as none", async () => {
    const answer = (error: Record<string, unknown>) => annotationClient(async () => ({ ok: false, error } as AnnotationAnswer)).add('k', 'b1', person('x')).then(() => null, (e: Error & { code?: string }) => e)
    expect(await answer({ message: 'No part with that id.', name: 'RangeError', code: 'NO_PART' })).toMatchObject({ message: 'No part with that id.', name: 'RangeError', code: 'NO_PART' })
    const plain = await answer({ message: 'refused', name: '' })
    expect(plain).toMatchObject({ message: 'refused', name: 'Error' })
    expect(plain && 'code' in plain).toBe(false)
    expect(await answer({ message: 'refused', name: 7 })).toMatchObject({ name: 'Error' })
  })

  it('a malformed answer (no words) is the save failing', async () => {
    for (const error of [undefined, {}, { message: '' }, { message: 5, name: 'X' }]) {
      const err = await annotationClient(async () => ({ ok: false, error } as unknown as AnnotationAnswer)).add('k', 'b1', person('x')).then(() => null, (e: Error & { code?: string }) => e)
      expect(err).toMatchObject({ message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' })
    }
  })

  it("a host has no transaction, no design's move and no start-up settling: those are main's", async () => {
    const asked: AnnotationIntent[] = []
    const client = annotationClient(async (intent) => {
      asked.push(intent)
      return { ok: true }
    })
    await expect(client.transact('k', async () => 1)).rejects.toThrow('annotations: only main writes this')
    await expect(client.addMissing('design:k', {})).rejects.toThrow('annotations: only main writes this')
    // DSN R10 (D10-2): a project world's old notes are moved by main, asked for by the host.
    await client.addMissing('k', { b1: [person('old')] })
    expect(asked).toEqual([{ op: 'import', key: 'k', byItem: { b1: [person('old')] } }])
    await expect(client.recover()).rejects.toThrow('annotations: only main writes this')
    await expect(client.settleOp('k', 'o1')).rejects.toThrow('annotations: only main writes this')
    // Its reads of a design and its notes together run at once (a host holds no queue).
    expect(await client.reading('k', async () => 5)).toBe(5)
  })

  it("end to end: a client's add answered by main's writer lands once, and main's refusal of a design's key reaches the host", async () => {
    const main = createAnnotationStore(dir)
    const client = annotationClient((intent) => answerAnnotationIntent(main, JSON.parse(JSON.stringify(intent))))
    await client.add('k', 'b1', person('through main'))
    expect(await client.list('k')).toEqual({ b1: [person('through main')] })
    await expect(client.add('design:x', 'b1', person('no'))).rejects.toThrow('annotation intent is not one main makes')
  })
})

describe("recover: start-up settles every file's pending adds by what its design records (D6-3)", () => {
  /** A design transaction whose add stays pending in the file: its take-back's write fails, as a crash would leave it. */
  const leavePending = async (): Promise<void> => {
    let failWrites = false
    const annotations = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (failWrites) throw Object.assign(new Error('disk'), { code: 'EIO', syscall: 'rename' })
        await write(file, text)
      }
    })
    const store = withAnnotations(createWorldStore(dir), annotations)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await store.transact!('design:x', async (tx) => {
      await annotations.add('design:x', 'b1', person('mine'), { tx })
      failWrites = true
    })
    expect(JSON.parse(await readFile(annotationsFile('design:x'), 'utf8'))[PENDING_KEY]).toHaveLength(1)
  }

  it('an add its design never recorded is taken back from the file at start-up', async () => {
    await createWorldStore(dir).save(design())
    await leavePending()
    await createAnnotationStore(dir).recover()
    const file = JSON.parse(await readFile(annotationsFile('design:x'), 'utf8')) as Record<string, unknown>
    expect(file[PENDING_KEY]).toBeUndefined()
    expect(file.b1).toBeUndefined()
  })

  it('an add its design did record is made final at start-up', async () => {
    await createWorldStore(dir).save(design())
    await leavePending()
    // The design as a crash after its save left it: it records the pending op.
    const pending = JSON.parse(await readFile(annotationsFile('design:x'), 'utf8'))[PENDING_KEY] as { op: string }[]
    await createWorldStore(dir).save({ ...design(), annotationOps: [pending[0].op] })
    await createAnnotationStore(dir).recover()
    const file = JSON.parse(await readFile(annotationsFile('design:x'), 'utf8')) as Record<string, unknown>
    expect(file[PENDING_KEY]).toBeUndefined()
    expect(await createAnnotationStore(dir).list('design:x')).toEqual({ b1: [person('mine')] })
  })

  it('no folder, files of other names, a file with nothing pending: nothing to do and nothing written', async () => {
    await createAnnotationStore(dir).recover()
    await createAnnotationStore(dir).add('k', 'b1', person('kept'))
    const before = await readFile(annotationsFile('k'), 'utf8')
    await writeFile(join(dir, 'world', 'annotations', 'notes.txt'), 'other')
    await createAnnotationStore(dir).recover()
    expect(await readFile(annotationsFile('k'), 'utf8')).toBe(before)
  })

  it('a pending entry naming another key than its file is left for that key, never settled here', async () => {
    await createAnnotationStore(dir).add('k', 'b1', person('kept'))
    const file = JSON.parse(await readFile(annotationsFile('k'), 'utf8')) as Record<string, unknown>
    file[PENDING_KEY] = [{ op: 'o1', key: 'design:elsewhere', itemId: 'b1', evicted: [] }]
    await writeFile(annotationsFile('k'), JSON.stringify(file))
    const before = await readFile(annotationsFile('k'), 'utf8')
    await createAnnotationStore(dir).recover()
    expect(await readFile(annotationsFile('k'), 'utf8')).toBe(before)
  })

  it('a file that cannot be read is logged and the next file still settled', async () => {
    await createWorldStore(dir).save(design())
    await leavePending()
    await mkdir(join(dir, 'world', 'annotations', `${'0'.repeat(64)}.json`))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await createAnnotationStore(dir).recover()
    expect(warn.mock.calls.some(([m]) => String(m).includes("a world's pending notes could not be settled at start-up"))).toBe(true)
    expect(JSON.parse(await readFile(annotationsFile('design:x'), 'utf8'))[PENDING_KEY]).toBeUndefined()
  })
})

describe('annotationOps on a design file', () => {
  it('keeps a list of op ids and drops a malformed one', () => {
    const docOf = (annotationOps: unknown): WorldDoc => {
      const r = validateWorld({ ...design(), annotationOps })
      if (!r.ok) throw new Error(r.errors.join('; '))
      return r.doc
    }
    expect(docOf(['a', 'b']).annotationOps).toEqual(['a', 'b'])
    for (const bad of ['a', [1], [null], {}]) expect('annotationOps' in docOf(bad)).toBe(false)
  })

  it("a design's load shows no op ids: they are the store's business", async () => {
    const annotations = createAnnotationStore(dir)
    await createWorldStore(dir).save({ ...design(), annotationOps: ['o1'] })
    const loaded = (await withAnnotations(createWorldStore(dir), annotations).load('design:x')) as WorldDoc
    expect('annotationOps' in loaded).toBe(false)
  })
})
