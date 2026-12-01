// @vitest-environment node
// DSN R9 (D9-1, D9-3, D9-4, D9-6), Opus R9 M1, M2, L1 and L3: a fault at each write boundary of every change, each asserting
// that what the change answered (and what settleOp says of its op) is what a fresh read shows, with no note lost; the
// order of a snapshot's reads; a call handed an enclosing call's handle; a read on another file through a handle; a stop at
// each step of alias adoption, then a restart; and a host's reads made in main's queue.
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  adoptAnnotationAliases,
  annotationClient,
  answerAnnotationIntent,
  createAnnotationStore,
  MAX_ANNOTATIONS_PER_ITEM,
  nextAnnotationOp,
  pendingAdoptionKeys,
  type AnnotationIntent,
  type AnnotationStore,
  type AnnotationStoreDeps
} from '../../src/main/world/annotations'
import type { Claim } from '../../src/shared/world/types'

const claim = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'person', ref: 'review' }] })
const fileOf = (dir: string, key = 'project'): string => join(dir, 'world', 'annotations', createHash('sha256').update(key).digest('hex') + '.json')
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r9f-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const texts = (byItem: Record<string, Claim[]>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(byItem).map(([id, list]) => [id, list.map((c) => c.text)]))
const full = Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, i) => 'original-' + i)
const diskFull = (): Error => Object.assign(Error('disk full'), { code: 'ENOSPC' })

type Mode = 'before' | 'after'
/** A write seam that counts the writes through it and fails the `k`th: before it is made, or once it landed. */
const failing = (k: number, mode: Mode, counter = { n: 0 }): AnnotationStoreDeps['writeFileAtomic'] => async (path, text, write) => {
  const n = ++counter.n
  if (n === k && mode === 'before') throw diskFull()
  await write(path, text)
  if (n === k && mode === 'after') throw diskFull()
}
/** A seam that fails the `k`th write and every one after it: the process stopped there. */
const dying = (k: number, counter = { n: 0 }): AnnotationStoreDeps['writeFileAtomic'] => async (path, text, write) => {
  if (++counter.n >= k) throw diskFull()
  await write(path, text)
}
const counting = (counter: { n: number }): AnnotationStoreDeps['writeFileAtomic'] => async (path, text, write) => {
  counter.n++
  await write(path, text)
}
/** A seam as both the write and the removal of a file: a record emptied is removed, one more write boundary. */
const seams = (seam: NonNullable<AnnotationStoreDeps['writeFileAtomic']>): AnnotationStoreDeps => ({
  writeFileAtomic: seam,
  removeFile: (path, remove) => seam(path, '', () => remove())
})

interface Scenario {
  name: string
  setup: (a: AnnotationStore) => Promise<void>
  act: (a: AnnotationStore, op: string) => Promise<void>
  before: Record<string, string[]>
  after: Record<string, string[]>
}

const scenarios: Scenario[] = [
  {
    name: 'add',
    setup: async (a) => { await a.add('project', 'kept', claim('kept')) },
    act: (a, op) => a.add('project', 'part', claim('new'), { op }),
    before: { kept: ['kept'] },
    after: { kept: ['kept'], part: ['new'] }
  },
  {
    name: 'add into a full part (an eviction)',
    setup: async (a) => { for (const t of full) await a.add('project', 'part', claim(t)) },
    act: (a, op) => a.add('project', 'part', claim('new'), { op }),
    before: { part: full },
    after: { part: [...full.slice(1), 'new'] }
  },
  {
    name: 're-add into a full part (a note moved away comes back: Opus L3)',
    setup: async (a) => {
      await a.add('project', 'from', claim('note'))
      await a.copyRenamed('project', { from: 'to' })
      for (const t of full) await a.add('project', 'from', claim(t))
    },
    act: (a, op) => a.add('project', 'from', claim('note'), { op }),
    before: { from: full, to: ['note'] },
    after: { from: [...full.slice(1), 'note'], to: ['note'] }
  },
  {
    name: 'rename',
    setup: async (a) => { await a.add('project', 'from', claim('a')) },
    act: (a, op) => a.copyRenamed('project', { from: 'to' }, { op }),
    before: { from: ['a'] },
    after: { to: ['a'] }
  }
]

describe('DSN R9 (D9-1): a fault at each write boundary', () => {
  for (const s of scenarios) {
    it(`${s.name}: the answer, settleOp and a fresh read agree, and no note is lost`, async () => {
      // The writes a clean run makes.
      const clean = { n: 0 }
      await sandbox(async (dir) => {
        await s.setup(createAnnotationStore(dir))
        await s.act(createAnnotationStore(dir, seams(counting(clean)!)), nextAnnotationOp())
        expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(s.after)
      })
      expect(clean.n).toBeGreaterThan(0)
      for (let k = 1; k <= clean.n; k++) {
        for (const mode of ['before', 'after'] as const) {
          await sandbox(async (dir) => {
            const plain = createAnnotationStore(dir)
            await s.setup(plain)
            const op = nextAnnotationOp()
            const ok = await s.act(createAnnotationStore(dir, seams(failing(k, mode)!)), op).then(() => true, () => false)
            const status = await plain.settleOp('project', op)
            const shown = texts(await createAnnotationStore(dir).list('project'))
            expect({ k, mode, ok, status, shown }).toEqual({ k, mode, ok, status: ok ? 'applied' : 'refused', shown: ok ? s.after : s.before })
            // The files say the same once a transaction has settled them, and a replay of the op changes nothing.
            await plain.transact('project', async () => undefined)
            expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(shown)
            await s.act(plain, op).catch(() => undefined)
            expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(shown)
          })
        }
      }
    }, 60_000)
  }

  it('adoption: an alias is adopted whole or deferred whole, and a later open adopts it', async () => {
    const setup = async (dir: string): Promise<void> => {
      const a = createAnnotationStore(dir)
      await a.add('alias', 'before', claim('note'))
      await a.add('alias', 'kept', claim('kept'))
      await a.copyRenamed('alias', { before: 'after' })
    }
    const adopted = { after: ['note'], kept: ['kept'] }
    const clean = { n: 0 }
    await sandbox(async (dir) => {
      await setup(dir)
      expect(await adoptAnnotationAliases(dir, 'project', ['alias'], { writeFileAtomic: counting(clean), now: () => 0 })).toEqual(['alias'])
      expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(adopted)
    })
    expect(clean.n).toBe(3)
    for (let k = 1; k <= clean.n; k++) {
      for (const mode of ['before', 'after'] as const) {
        await sandbox(async (dir) => {
          await setup(dir)
          const got = await adoptAnnotationAliases(dir, 'project', ['alias'], { writeFileAtomic: failing(k, mode), now: () => 0 })
          const shown = texts(await createAnnotationStore(dir).list('project'))
          if (got.length > 0) expect({ k, mode, got, shown }).toEqual({ k, mode, got: ['alias'], shown: adopted })
          else {
            expect({ k, mode, shown }).toEqual({ k, mode, shown: {} })
            expect(await pendingAdoptionKeys(dir, 'project')).toEqual(['alias'])
          }
          // The older key's own notes are never touched.
          expect(texts(await createAnnotationStore(dir).list('alias'))).toEqual(adopted)
          await adoptAnnotationAliases(dir, 'project', ['alias'], { now: () => 1e12 })
          expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(adopted)
        })
      }
    }
  }, 60_000)

  it('fence: settleOp on a change a failure left half written agrees with a fresh read whatever its own writes do', async () => {
    // Each run its own op id: main's record of an op's fate is one per session, whatever the folder.
    const leave = async (dir: string, op: string): Promise<void> => {
      const a = createAnnotationStore(dir)
      await a.add('project', 'from', claim('note'))
      await a.copyRenamed('project', { from: 'to' })
      for (const t of full) await a.add('project', 'from', claim(t))
      // Every write after the first fails, so the change's put-back fails too: its staged entry stays in the file.
      await expect(createAnnotationStore(dir, { writeFileAtomic: dying(2) }).add('project', 'from', claim('note'), { op })).rejects.toBeTruthy()
      expect(JSON.parse(await readFile(fileOf(dir), 'utf8'))['#staged']).toMatchObject({ op, key: 'project' })
    }
    const before = { from: full, to: ['note'] }
    for (let k = 1; k <= 2; k++) {
      for (const mode of ['before', 'after'] as const) {
        const op = `fence-op-${k}-${mode}`
        await sandbox(async (dir) => {
          await leave(dir, op)
          expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(before)
          const status = await createAnnotationStore(dir, { writeFileAtomic: failing(k, mode) }).settleOp('project', op).catch(() => 'failed')
          expect(['refused', 'failed']).toContain(status)
          expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(before)
          const plain = createAnnotationStore(dir)
          expect(await plain.settleOp('project', op)).toBe('refused')
          expect(JSON.parse(await readFile(fileOf(dir), 'utf8'))['#staged']).toBeUndefined()
          expect(await answerAnnotationIntent(plain, { op: 'add', id: op, key: 'project', itemId: 'from', claim: claim('note') })).toMatchObject({ ok: false })
          expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(before)
        })
      }
    }
  }, 60_000)
})

describe('DSN R9 (D9-4, D9-3): reads in the queue, and handles', () => {
  it('Opus R9 M1: a snapshot reads the record of moved notes first, then the notes file', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('project', 'from', claim('note'))
    await a.copyRenamed('project', { from: 'to' })
    const reads: string[] = []
    const reader = createAnnotationStore(dir, { readFile: async (path, encoding) => { reads.push(path); return readFile(path, encoding) } })
    expect(texts(await reader.list('project'))).toEqual({ to: ['note'] })
    expect(reads).toEqual([fileOf(dir) + '.moved', fileOf(dir)])
    reads.length = 0
    expect(texts((await reader.listStrict('project')).byItem)).toEqual({ to: ['note'] })
    expect(reads).toEqual([fileOf(dir) + '.moved', fileOf(dir)])
  }))

  it('Opus R9 M2 (D9-3d): a call handed an enclosing call\'s handle is refused (SELF_WAIT), and the folder is not wedged', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const within = <T>(p: Promise<T>): Promise<T> => Promise.race([p, new Promise<T>((_, reject) => { setTimeout(() => reject(Error('wedged')), 5000) })])
    const nested = a.transact('project', async (tx) => {
      await a.transact('project', async () => {
        await a.add('project', 'b', claim('x'), { tx })
      }, tx)
    })
    await expect(within(nested)).rejects.toMatchObject({ code: 'SELF_WAIT' })
    await expect(within(a.add('other', 'p', claim('y')))).resolves.toBeUndefined()
    expect(texts(await a.list('other'))).toEqual({ p: ['y'] })
    expect(await a.list('project')).toEqual({})
  }))

  it('Opus R9 L1 (D9-3b): a read on another file handed the handle runs after the write handed it before', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.transact('project', async (tx) => {
      const write = a.add('other', 'p', claim('x'), { tx })
      const read = a.listStrict('other', undefined, tx)
      await write
      expect(texts((await read).byItem)).toEqual({ p: ['x'] })
    })
  }))

  it('D9-3a: a read\'s handle writes nothing (READ_ONLY)', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await expect(a.reading('project', async (tx) => a.add('project', 'p', claim('x'), { tx }))).rejects.toMatchObject({ code: 'READ_ONLY' })
    expect(await a.list('project')).toEqual({})
  }))

  it('D9-4: a host reads through main, in its queue (list and listStrict are intents), a design\'s key included', async () => {
    const asked: AnnotationIntent[] = []
    const client = annotationClient(async (intent) => {
      asked.push(intent)
      return intent.op === 'list' ? { ok: true, value: { byItem: { p: [claim('x')] }, migrated: true } } : { ok: true }
    })
    expect(texts(await client.list('project'))).toEqual({ p: ['x'] })
    expect(await client.listStrict('design:d', { q: [claim('m')] })).toEqual({ byItem: { p: [claim('x')] }, migrated: true })
    expect(asked.map((i) => i.op)).toEqual(['list', 'list'])
    expect(asked[1]).toMatchObject({ key: 'design:d', missing: { q: [claim('m')] } })
    const failing = annotationClient(async () => ({ ok: false, error: { message: 'x', name: 'WorldReadError', code: 'ANNOTATIONS_READ_FAILED' } }))
    expect(await failing.list('project')).toEqual({})
    await expect(failing.listStrict('project')).rejects.toMatchObject({ code: 'ANNOTATIONS_READ_FAILED' })
    await sandbox(async (dir) => {
      const a = createAnnotationStore(dir)
      await a.add('design:d', 'p', claim('x'))
      expect(await answerAnnotationIntent(a, { op: 'list', key: 'design:d', missing: { q: [claim('m')] } })).toEqual({ ok: true, value: { byItem: { p: [claim('x')], q: [claim('m')] }, migrated: false } })
    })
  })
})

describe('DSN R9 (D9-6): a stop at each step of alias adoption, then a restart', () => {
  it('the notes appear under the new key', async () => {
    const source = { kind: 'folder' as const, root: '/Work/Project' }
    const { adoptWorldAliases } = await import('../../src/main/world/worldAdoption')
    const want = { part: ['old note'], y: ['gone'] }
    for (let k = 0; k <= 4; k++) {
      await sandbox(async (dir) => {
        const entries = new Map([['alias', { key: 'alias', source, title: 'Project' }]])
        const notes = createAnnotationStore(dir)
        await notes.add('alias', 'part', claim('old note'))
        await notes.add('alias', 'x', claim('gone'))
        await notes.copyRenamed('alias', { x: 'y' })
        const deps = {
          store: { load: async () => null, save: async () => {} },
          hasWorld: async () => true,
          registry: {
            list: async () => [...entries.values()],
            upsert: async () => {
              const row = { key: 'project', source, title: 'Project' }
              entries.set(row.key, row)
              return row
            },
            remove: async (key: string) => { entries.delete(key) }
          },
          keyOf: () => 'project',
          lowered: new Set(['alias']),
          annotationsDir: dir
        } as unknown as Parameters<typeof adoptWorldAliases>[2]
        const first = await adoptWorldAliases('project', ['alias'], deps)
        expect(first.aliases).toEqual(['alias'])
        // k = 0: main stops before adopting the notes; k >= 1: it stops at the kth write of their adoption.
        if (k > 0) await adoptAnnotationAliases(dir, 'project', first.aliases, { writeFileAtomic: dying(k), now: () => 0 })
        // The restart: start-up settles what was left, then the world opens again.
        const restarted = createAnnotationStore(dir)
        await restarted.recover()
        const reopened = await adoptWorldAliases('project', ['alias'], deps)
        await adoptAnnotationAliases(dir, 'project', reopened.aliases, { now: () => 1e12 })
        expect({ k, shown: texts(await restarted.list('project')) }).toEqual({ k, shown: want })
        expect(await pendingAdoptionKeys(dir, 'project')).toEqual([])
      })
    }
  }, 60_000)
})
