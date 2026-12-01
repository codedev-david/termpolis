// @vitest-environment node
// DSN R10: the changed lines no probe reaches, each by what it must do: the import intent main answers for a host, a
// legacy snapshot's repeated note and failed move, a project save over a newer world, the compiled-claim test's edges, an
// applied op beside another's pending add, a pending add a nested transaction leaves for its outer one, the backup guard
// refusing before any file call, and the queue key on a platform whose file system keeps case.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  answerAnnotationIntent, APPLIED_KEY, createAnnotationStore, isCompiledClaim, PENDING_KEY, trackedAnnotationOps, withAnnotations
} from '../../src/main/world/annotations'
import { copyAside, moveAside } from '../../src/main/world/storeFiles'
import { createWorldStore, worldFileName } from '../../src/main/world/worldStore'
import { minimal } from '../renderer/world/helpers'
import type { Claim, WorldDoc } from '../../src/shared/world/types'

const person = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })
const agent = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'transcriptStep', ref: 'session-1:4' }] })
const notesFile = (dir: string, key: string): string => join(dir, 'world', 'annotations', createHash('sha256').update(key).digest('hex') + '.json')
const onDisk = async (dir: string, key: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(notesFile(dir, key), 'utf8')) as Record<string, unknown>
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r10c-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const world = (): WorldDoc => JSON.parse(JSON.stringify(minimal())) as WorldDoc

describe('DSN R10: the changed lines, each by what it must do', () => {
  it('D10-2: main answers a host\'s import of a snapshot\'s notes by adding the missing ones, older than the store\'s own', () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    await store.add('p1', 'b1', agent('own'))
    expect(await answerAnnotationIntent(store, { op: 'import', key: 'p1', byItem: { b1: [agent('legacy'), agent('own')] } })).toEqual({ ok: true })
    expect((await store.listStrict('p1')).byItem.b1.map((c) => c.text)).toEqual(['legacy', 'own'])
  }))

  it('D10-2: an import that names an op id, or whose notes are not lists by part, is not one main makes', async () => {
    const store = createAnnotationStore(join(tmpdir(), 'dsn-r10c-never-written'))
    const refused = { ok: false, error: { message: 'annotation intent is not one main makes', name: 'Error' } }
    expect(await answerAnnotationIntent(store, { op: 'import', id: 'o1', key: 'p1', byItem: {} })).toEqual(refused)
    expect(await answerAnnotationIntent(store, { op: 'import', key: 'p1', byItem: [] })).toEqual(refused)
    expect(await answerAnnotationIntent(store, { op: 'import', key: 'p1', byItem: { b1: 'x' } })).toEqual(refused)
  })

  it('D10-2: a legacy snapshot\'s note repeated on a part moves into the store once', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    await createWorldStore(dir).save({ ...doc, buildings: doc.buildings.map((b) => (b.id === id ? { ...b, claims: [agent('twice'), agent('twice')] } : b)) })
    const notes = createAnnotationStore(dir)
    await withAnnotations(createWorldStore(dir), notes).load(doc.projectKey)
    expect((await notes.listStrict(doc.projectKey)).byItem[id].map((c) => c.text)).toEqual(['twice'])
  }))

  it('D10-2: a legacy move that fails is logged, the world still loads, and the next load moves the notes', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    await createWorldStore(dir).save({ ...doc, buildings: doc.buildings.map((b) => (b.id === id ? { ...b, claims: [agent('legacy')] } : b)) })
    const notes = createAnnotationStore(dir)
    const failing = { ...notes, addMissing: vi.fn().mockRejectedValueOnce(new Error('disk full')).mockImplementation(notes.addMissing) }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const store = withAnnotations(createWorldStore(dir), failing)
      expect(await store.load(doc.projectKey)).not.toBeNull()
      expect(warn.mock.calls.some((c) => String(c[0]).includes('could not be moved into the store'))).toBe(true)
      expect((await notes.listStrict(doc.projectKey)).byItem[id]).toBeUndefined()
      await store.load(doc.projectKey)
      expect((await notes.listStrict(doc.projectKey)).byItem[id].map((c) => c.text)).toEqual(['legacy'])
    } finally {
      warn.mockRestore()
    }
  }))

  it('D10-2: a project save over a newer Termpolis\'s world marks the caller\'s doc and leaves the file as it was', () => sandbox(async (dir) => {
    const doc = world()
    await mkdir(join(dir, 'world'), { recursive: true })
    const newer = JSON.stringify({ ...doc, version: 99 })
    await writeFile(join(dir, 'world', worldFileName(doc.projectKey)), newer)
    const out = { ...doc }
    await withAnnotations(createWorldStore(dir), createAnnotationStore(dir)).save(out)
    expect(out.savedByNewer).toBe(true)
    expect(await readFile(join(dir, 'world', worldFileName(doc.projectKey)), 'utf8')).toBe(newer)
  }))

  it('D10-2: a claim with no evidence is never a compiled one, and a failed test status is (observed, citing tests)', () => {
    expect(isCompiledClaim({ text: 'Seen in code', state: 'observed', evidence: [] })).toBe(false)
    const failed: Claim = { text: '2 of 5 linked tests failed (CI)', state: 'observed', evidence: [{ kind: 'test', ref: 't1', excerpt: 'from CI' }] }
    expect(isCompiledClaim(failed)).toBe(true)
    expect(isCompiledClaim({ ...failed, state: 'verified' })).toBe(false)
    // A test status citing a person as well is a note.
    expect(isCompiledClaim({ ...failed, evidence: [...failed.evidence, { kind: 'person', ref: 'review' }] })).toBe(false)
    // "Seen in code" is compiled only observed, citing files with no excerpt.
    const seen: Claim = { text: 'Seen in code', state: 'observed', evidence: [{ kind: 'file', ref: 'src/a.ts' }] }
    expect(isCompiledClaim(seen)).toBe(true)
    expect(isCompiledClaim({ ...seen, state: 'verified' })).toBe(false)
    expect(isCompiledClaim({ ...seen, evidence: [{ kind: 'file', ref: 'src/a.ts', excerpt: 'const a = 1' }] })).toBe(false)
    expect(isCompiledClaim({ ...seen, evidence: [...seen.evidence, { kind: 'person', ref: 'review' }] })).toBe(false)
  })

  it('D10-4: an op the file marks applied is answered applied beside another op\'s pending add, and one both marked and pending is not', () => sandbox(async (dir) => {
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    await writeFile(notesFile(dir, 'p1'), JSON.stringify({ b1: [{ ...person('X'), op: 'o1' }], [APPLIED_KEY]: ['o9', 'o1'], [PENDING_KEY]: [{ op: 'o1', key: 'p1', itemId: 'b1', evicted: [] }] }))
    const store = createAnnotationStore(dir)
    expect(await store.settleOp('p1', 'o9')).toBe('applied')
    expect(await store.settleOp('p1', 'o1')).toBe('refused')
  }))

  it("D10-4: a transaction's end leaves pending an add that is not its own (written into the file meanwhile), settling only its own", () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    await store.transact('design:x', async (tx) => {
      await store.add('design:x', 'b1', person('mine'), { tx })
      // Another writer's pending add lands in the file while this transaction runs (a file edited by hand stands in for it).
      const now = await onDisk(dir, 'design:x')
      const b1 = now.b1 as Claim[]
      await writeFile(notesFile(dir, 'design:x'), JSON.stringify({
        ...now,
        b1: [...b1, { ...person('theirs'), op: 'oF' }],
        [PENDING_KEY]: [...(now[PENDING_KEY] as unknown[]), { op: 'oF', key: 'design:x', itemId: 'b1', evicted: [] }]
      }))
    })
    // No design save recorded this transaction's add: it is taken back. The other add is not this transaction's to settle.
    expect((await onDisk(dir, 'design:x'))[PENDING_KEY]).toEqual([{ op: 'oF', key: 'design:x', itemId: 'b1', evicted: [] }])
    expect(((await onDisk(dir, 'design:x')).b1 as Claim[]).map((c) => c.text)).toEqual(['theirs'])
  }))

  it('D10-4: an op the file still shows pending when it is read for the answer is refused, though the file marks it applied', () => sandbox(async (dir) => {
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    const file = notesFile(dir, 'p1')
    // Another writer's file (a hand edit, or a Termpolis without the lock) that shows the op both applied and pending at every
    // read: the start's settling takes it back on disk, and the read for the answer still sees it pending.
    const shown = JSON.stringify({ b1: [{ ...person('X'), op: 'o1' }], [APPLIED_KEY]: ['o1'], [PENDING_KEY]: [{ op: 'o1', key: 'p1', itemId: 'b1', evicted: [] }] })
    await writeFile(file, shown)
    const store = createAnnotationStore(dir, { readFile: async (f, enc) => (f === file ? shown : readFile(f, enc)) })
    expect(await store.settleOp('p1', 'o1')).toBe('refused')
  }))

  it('D10-4: a design add taken back whose shown-again note the record still lists as copied away leaves it listed once', () => sandbox(async (dir) => {
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    const file = notesFile(dir, 'design:x')
    const away = JSON.stringify(person('away'))
    // The design records no op (it has no file), so the start of the next transaction takes oA back.
    await writeFile(file, JSON.stringify({ b1: [person('away'), { ...person('added'), op: 'oA' }], [PENDING_KEY]: [{ op: 'oA', key: 'design:x', itemId: 'b1', evicted: [], moved: away }] }))
    await writeFile(`${file}.moved`, JSON.stringify({ b1: [away] }))
    const a = createAnnotationStore(dir)
    await a.transact('design:x', async () => undefined)
    expect(JSON.parse(await readFile(`${file}.moved`, 'utf8'))).toEqual({ b1: [away] })
    expect(((await a.listStrict('design:x')).byItem.b1 ?? []).map((c) => c.text)).toEqual([])
  }))

  it('D10-4: a settling write that fails with its read-back failing too puts no op in doubt when it was asked for none', () => sandbox(async (dir) => {
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    const file = notesFile(dir, 'design:x')
    await writeFile(file, JSON.stringify({ b1: [{ ...person('added'), op: 'oA' }], [PENDING_KEY]: [{ op: 'oA', key: 'design:x', itemId: 'b1', evicted: [] }] }))
    let blind = false
    const a = createAnnotationStore(dir, {
      readFile: async (f, enc) => {
        if (blind && f === file) throw Object.assign(Error('i/o error'), { code: 'EIO' })
        return readFile(f, enc)
      },
      writeFileAtomic: async () => {
        blind = true
        throw Object.assign(Error('disk full'), { code: 'ENOSPC' })
      }
    })
    const before = trackedAnnotationOps()
    await expect(a.transact('design:x', async () => undefined)).rejects.toThrow()
    expect(trackedAnnotationOps()).toBe(before)
  }))

  it("D10-4: a call on an outer transaction's handle from work a nested one left, after it ended, runs on the outer's chain: it is not refused as waiting on itself", () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    let late: Promise<string | undefined> | undefined
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    await a.transact('k', async (tx) => {
      await a.transact('k', async () => {
        late = (async () => {
          await gate
          return tx.run?.(async () => 'ran')
        })()
      }, tx)
      // The nested transaction has ended; the work it left now calls the outer's handle, whose chain runs nothing else.
      release()
      expect(await late).toBe('ran')
    })
  }))

  it("D10-4: another session's op whose file cannot be read is not marked refused: the answer fails and its status stays the sequence's", () => sandbox(async (dir) => {
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    const file = notesFile(dir, 'p1')
    await writeFile(file, JSON.stringify({ b1: [person('X')] }))
    const a = createAnnotationStore(dir, {
      readFile: async (f, enc) => {
        if (f === file) throw Object.assign(Error('i/o error'), { code: 'EIO' })
        return readFile(f, enc)
      }
    })
    const other = '00000000-0000-4000-8000-000000000000:0'
    const before = trackedAnnotationOps()
    await expect(a.settleOp('p1', other)).rejects.toBeDefined()
    expect(trackedAnnotationOps()).toBe(before)
  }))

  it('D10-3: a backup whose guard refuses makes no file call: the copy and the move leave no backup and the file in place', () => sandbox(async (dir) => {
    const file = join(dir, 'notes.json')
    await writeFile(file, 'broken')
    const check = (): void => { throw new Error('ended') }
    expect(await copyAside(file, { now: () => 0, check })).toBe(false)
    expect(await moveAside(file, { now: () => 0, check })).toBe(false)
    expect(await readdir(dir)).toEqual(['notes.json'])
    expect(await readFile(file, 'utf8')).toBe('broken')
  }))

  it('D10-6: on a file system that keeps case the queue key is the real path as spelled, and the store reads and writes there', async () => {
    const was = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
    vi.resetModules()
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
      // A fresh module graph: its writes are armed as the test setup arms the first one's (main arms them at start-up).
      ;(await import('../../src/main/world/annotationWrites')).armAnnotationWrites()
      const fresh = await import('../../src/main/world/annotations')
      await sandbox(async (dir) => {
        const a = fresh.createAnnotationStore(dir)
        await a.add('p1', 'b1', person('kept'))
        expect((await fresh.createAnnotationStore(dir).listStrict('p1')).byItem.b1.map((c) => c.text)).toEqual(['kept'])
      })
    } finally {
      Object.defineProperty(process, 'platform', was)
      vi.resetModules()
    }
  })
})
