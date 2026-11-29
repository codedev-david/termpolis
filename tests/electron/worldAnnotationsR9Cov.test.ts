// @vitest-environment node
// DSN R9 (D9-1, D9-2, D9-3, D9-6): the paths a fault or a rare file reaches. An intent whose commit cannot be read back is
// in doubt until the next transaction on its file reads it; another session's op id is refused unless its file says
// applied; the record of keys to adopt as found (missing, unreadable, garbage, holding the keys already); a key of an
// earlier round in the record of moved notes; a read's handle and a nested transaction that outlived its root; a change a
// stop left staged, settled at start-up; and adoption over a new key's own notes, a backup that cannot be made, and a
// record that cannot be written.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  ADOPT_PENDING_SUFFIX,
  adoptAnnotationAliases,
  answerAnnotationIntent,
  createAnnotationStore,
  MAX_ANNOTATIONS_PER_ITEM,
  MOVED_SUFFIX,
  nextAnnotationOp,
  pendingAdoptionKeys,
  recordAdoptionIntent,
  STAGED_KEY,
  trackedAnnotationOps,
  type AnnotationStoreDeps
} from '../../src/main/world/annotations'
import type { Claim } from '../../src/shared/world/types'

const claim = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'person', ref: 'review' }] })
const fileOf = (dir: string, key = 'project'): string => join(dir, 'world', 'annotations', createHash('sha256').update(key).digest('hex') + '.json')
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r9c-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const texts = (byItem: Record<string, Claim[]>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(byItem).map(([id, list]) => [id, list.map((c) => c.text)]))
const diskFull = (): Error => Object.assign(Error('disk full'), { code: 'ENOSPC' })
const unreadable = (): Error => Object.assign(Error('i/o error'), { code: 'EIO' })

describe('DSN R9 (D9-2): an intent whose commit cannot be read back', () => {
  for (const mode of ['before', 'after'] as const) {
    for (const via of ['settleOp', 'the next add'] as const) {
      it(`is in doubt until ${via} reads its file: a write failing ${mode} it landed`, () => sandbox(async (dir) => {
        let blind = false
        let writes = 0
        const deps: AnnotationStoreDeps = {
          readFile: async (file, enc) => {
            if (blind && file === fileOf(dir)) throw unreadable()
            return readFile(file, enc)
          },
          writeFileAtomic: async (file, text, write) => {
            const first = ++writes === 1
            if (first && mode === 'before') {
              blind = true
              throw diskFull()
            }
            await write(file, text)
            if (first) {
              blind = true
              throw diskFull()
            }
          }
        }
        const a = createAnnotationStore(dir, deps)
        const op = nextAnnotationOp()
        await expect(a.add('project', 'part', claim('new'), { op })).rejects.toMatchObject({ code: 'ENOSPC' })
        blind = false
        if (via === 'the next add') {
          const held = trackedAnnotationOps()
          await a.add('project', 'other', claim('later'))
          // That add's transaction read the file and settled the doubt: the session holds no doubt for the op any more.
          expect(trackedAnnotationOps()).toBeLessThan(held)
        }
        const landed = mode === 'after'
        expect(await a.settleOp('project', op)).toBe(landed ? 'applied' : 'refused')
        const want = { ...(landed ? { part: ['new'] } : {}), ...(via === 'the next add' ? { other: ['later'] } : {}) }
        expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(want)
        // A replay of the op is answered as it settled, and changes nothing.
        expect(await answerAnnotationIntent(a, { op: 'add', id: op, key: 'project', itemId: 'part', claim: claim('new') })).toMatchObject({ ok: landed })
        expect(texts(await createAnnotationStore(dir).list('project'))).toEqual(want)
      }))
    }
  }

  it("another session's op id is refused, by settleOp and by a replay, unless its file says applied", () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const other = '00000000-0000-4000-8000-000000000000:5'
    expect(await answerAnnotationIntent(a, { op: 'add', id: other, key: 'project', itemId: 'part', claim: claim('x') })).toMatchObject({ ok: false })
    expect(await a.settleOp('project', other)).toBe('refused')
    expect(await a.list('project')).toEqual({})
  }))
})

describe('DSN R9 (D9-6): the record of keys to adopt, written before the recent list changes', () => {
  const recordOf = (dir: string, key = 'project'): string => fileOf(dir, key) + ADOPT_PENDING_SUFFIX

  it('is added to as found: none, garbage, holding the keys already, holding others', () => sandbox(async (dir) => {
    expect(await recordAdoptionIntent(dir, 'project', ['', 'project'])).toBe(true)
    await mkdir(join(dir, 'world', 'annotations'), { recursive: true })
    await writeFile(recordOf(dir), 'not json')
    expect(await recordAdoptionIntent(dir, 'project', ['a', 'a'])).toBe(true)
    expect(await pendingAdoptionKeys(dir, 'project')).toEqual(['a'])
    const held = await readFile(recordOf(dir), 'utf8')
    expect(await recordAdoptionIntent(dir, 'project', ['a'])).toBe(true)
    expect(await readFile(recordOf(dir), 'utf8')).toBe(held)
    expect(await recordAdoptionIntent(dir, 'project', ['b', 'a'])).toBe(true)
    expect(await pendingAdoptionKeys(dir, 'project')).toEqual(['a', 'b'])
  }))

  it('resolves false, writing nothing, when the record cannot be read', () => sandbox(async (dir) => {
    const deps: AnnotationStoreDeps = {
      readFile: async (file, enc) => {
        if (file === recordOf(dir)) throw unreadable()
        return readFile(file, enc)
      }
    }
    expect(await recordAdoptionIntent(dir, 'project', ['a'], deps)).toBe(false)
    expect(await pendingAdoptionKeys(dir, 'project')).toEqual([])
  }))

  it('resolves false before main holds the single-instance lock', () => sandbox(async (dir) => {
    vi.resetModules()
    try {
      const fresh = await import('../../src/main/world/annotations')
      expect(await fresh.recordAdoptionIntent(dir, 'project', ['a'])).toBe(false)
      expect(await pendingAdoptionKeys(dir, 'project')).toEqual([])
    } finally {
      vi.resetModules()
    }
  }))

  it("leaves the older key's recent-list line where it is when the record cannot be written", () => sandbox(async (dir) => {
    const { adoptWorldAliases } = await import('../../src/main/world/worldAdoption')
    const source = { kind: 'folder' as const, root: '/Work/Project' }
    const entries = new Map([['alias', { key: 'alias', source, title: 'Project', lastOpened: 1 }]])
    const remove = vi.fn(async (key: string) => { entries.delete(key) })
    const deps = {
      store: { load: async () => null, save: async () => {} },
      hasWorld: async () => true,
      registry: { list: async () => [...entries.values()], upsert: vi.fn(), remove },
      keyOf: () => 'project',
      annotationsDir: dir
    } as unknown as Parameters<typeof adoptWorldAliases>[2]
    // A folder where the record belongs: it cannot be read, so it cannot be written to.
    await mkdir(recordOf(dir), { recursive: true })
    expect(await adoptWorldAliases('project', ['alias'], deps)).toEqual({ entries: [], aliases: ['alias'] })
    expect(remove).not.toHaveBeenCalled()
    expect([...entries.keys()]).toEqual(['alias'])
  }))
})

describe('DSN R9 (D9-1, D9-3): records, handles and a staged change', () => {
  it('a key of an earlier round in the record of moved notes is not an id', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('project', 'from', claim('note'))
    await a.copyRenamed('project', { from: 'to' })
    const record = fileOf(dir) + '.moved'
    const moved = JSON.parse(await readFile(record, 'utf8')) as Record<string, string[]>
    await writeFile(record, JSON.stringify({ ...moved, '#copies': moved.from }))
    expect(texts(await a.list('project'))).toEqual({ to: ['note'] })
  }))

  it("a read's handle asked to write, or for leave to, says READ_ONLY", () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await expect(a.reading('project', async (h) => h.check())).rejects.toMatchObject({ code: 'READ_ONLY' })
    await expect(a.reading('project', async (h) => h.write(async () => { await writeFile(join(dir, 'never'), 'x') }))).rejects.toMatchObject({ code: 'READ_ONLY' })
    await expect(readFile(join(dir, 'never'))).rejects.toMatchObject({ code: 'ENOENT' })
  }))

  it("a nested transaction that outlived its root leaves its design's pending adds to the next transaction", () => sandbox(async (dir) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const a = createAnnotationStore(dir)
      let release!: () => void
      const held = new Promise<void>((r) => { release = r })
      let added!: () => void
      const landed = new Promise<void>((r) => { added = r })
      let nested: Promise<void> = Promise.resolve()
      await a.transact('A', async (tx) => {
        nested = a.transact('design:B', async (h) => {
          await a.add('design:B', 'p', claim('pending'), { tx: h })
          added()
          await held
        }, tx)
        await landed
      })
      release()
      await nested
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("a transaction's pending notes could not be settled now"))
      expect(JSON.parse(await readFile(fileOf(dir, 'design:B'), 'utf8'))['#pending']).toHaveLength(1)
      // The next transaction takes it back: the design never recorded it.
      await a.transact('design:B', async () => undefined)
      expect(JSON.parse(await readFile(fileOf(dir, 'design:B'), 'utf8'))['#pending']).toBeUndefined()
      expect(await a.list('design:B')).toEqual({})
    } finally {
      warn.mockRestore()
    }
  }))

  it("a design's pending add taken back keeps the intents applied before it", () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const op = nextAnnotationOp()
    await a.add('design:x', 'a', claim('intent'), { op })
    await a.transact('design:x', async (tx) => {
      await a.add('design:x', 'a', claim('not saved'), { tx })
    })
    expect(texts(await a.list('design:x'))).toEqual({ a: ['intent'] })
    expect(JSON.parse(await readFile(fileOf(dir, 'design:x'), 'utf8'))['#applied']).toEqual([op])
    expect(await a.settleOp('design:x', op)).toBe('applied')
  }))

  it('start-up puts back a change a stop left staged', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('project', 'from', claim('note'))
    await a.copyRenamed('project', { from: 'to' })
    const full = Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, i) => 'original-' + i)
    for (const t of full) await a.add('project', 'from', claim(t))
    let n = 0
    const dying: AnnotationStoreDeps['writeFileAtomic'] = async (file, text, write) => {
      if (++n >= 2) throw diskFull()
      await write(file, text)
    }
    await expect(createAnnotationStore(dir, { writeFileAtomic: dying }).add('project', 'from', claim('note'))).rejects.toBeTruthy()
    expect(JSON.parse(await readFile(fileOf(dir), 'utf8'))['#staged']).toMatchObject({ key: 'project' })
    await createAnnotationStore(dir).recover()
    expect(JSON.parse(await readFile(fileOf(dir), 'utf8'))['#staged']).toBeUndefined()
    expect(texts(await a.list('project'))).toEqual({ from: full, to: ['note'] })
  }))
})

describe("DSN R9 (D9-6): adoption over the new key's own file", () => {
  it("merges the older key's notes after the new key's own, as the record asks", () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('alias', 'part', claim('old note'))
    await a.add('project', 'part', claim('own note'))
    await a.add('project', 'mine', claim('mine'))
    expect(await recordAdoptionIntent(dir, 'project', ['alias'])).toBe(true)
    expect(await adoptAnnotationAliases(dir, 'project', ['alias'], { now: () => 0 })).toEqual(['alias'])
    expect(texts(await a.list('project'))).toEqual({ part: ['old note', 'own note'], mine: ['mine'] })
    expect(await pendingAdoptionKeys(dir, 'project')).toEqual([])
  }))

  it("holds the merge, keeping the key to try again, when the new key's notes cannot be backed up", () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('alias', 'part', claim('old note'))
    expect(await recordAdoptionIntent(dir, 'project', ['alias'])).toBe(true)
    // The new key's file is one this version would back up before writing over it (a claim it cannot read), and the backup
    // cannot be made: the file read through the seam, a folder on the disk.
    await mkdir(fileOf(dir), { recursive: true })
    const newer = JSON.stringify({ own: [claim('own'), { text: 1 }] })
    const deps: AnnotationStoreDeps = {
      now: () => 0,
      readFile: async (file, enc) => (file === fileOf(dir) ? newer : readFile(file, enc))
    }
    expect(await adoptAnnotationAliases(dir, 'project', ['alias'], deps)).toEqual([])
    expect(await pendingAdoptionKeys(dir, 'project')).toEqual(['alias'])
    const record = JSON.parse(await readFile(fileOf(dir) + ADOPT_PENDING_SUFFIX, 'utf8')) as Array<{ key: string; tries: number }>
    expect(record).toMatchObject([{ key: 'alias', tries: 1 }])
  }))

  it('adopts nothing on a first adoption whose record of keys to try again cannot be written', () => sandbox(async (dir) => {
    await createAnnotationStore(dir).add('old', 'api', claim('kept'))
    // A folder where the older key's notes file belongs: it cannot be read, so the key is to be tried again.
    await rm(fileOf(dir, 'old'))
    await mkdir(fileOf(dir, 'old'))
    const deps: AnnotationStoreDeps = {
      now: () => 0,
      writeFileAtomic: async (file, text, write) => {
        if (file.endsWith(ADOPT_PENDING_SUFFIX)) throw diskFull()
        await write(file, text)
      }
    }
    expect(await adoptAnnotationAliases(dir, 'new', ['old'], deps)).toEqual([])
    expect(await pendingAdoptionKeys(dir, 'new')).toEqual([])
    await expect(readFile(fileOf(dir, 'new'))).rejects.toMatchObject({ code: 'ENOENT' })
  }))
})

describe('DSN R9 (D9-2, D9-3): what each guard alone decides', () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const race = <T>(p: Promise<T>, ms: number): Promise<T | 'blocked'> => Promise.race([p, sleep(ms).then(() => 'blocked' as const)])
  const gate = (): { held: Promise<void>; release: () => void; started: Promise<void>; start: () => void } => {
    let release!: () => void
    let start!: () => void
    const held = new Promise<void>((r) => { release = r })
    const started = new Promise<void>((r) => { start = r })
    return { held, release, started, start }
  }

  it('an op id of ours never applied is refused with no read of its file (the file cannot be read)', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir, {
      readFile: async (file, enc) => {
        if (file === fileOf(dir)) throw unreadable()
        return readFile(file, enc)
      }
    })
    expect(await a.settleOp('project', nextAnnotationOp())).toBe('refused')
  }))

  it('an op of ours whose change failed with nothing landed is refused for good: a replay of it writes nothing', () => sandbox(async (dir) => {
    let full = true
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (full) throw diskFull()
        await write(file, text)
      }
    })
    const op = nextAnnotationOp()
    await expect(a.add('project', 'part', claim('x'), { op })).rejects.toMatchObject({ code: 'ENOSPC' })
    full = false
    await expect(a.add('project', 'part', claim('x'), { op })).rejects.toMatchObject({ code: 'WORLD_SAVE_FAILED' })
    expect(await a.list('project')).toEqual({})
  }))

  it('an op of no session that settleOp could not answer is refused from then on: an add under it writes nothing', () => sandbox(async (dir) => {
    let blind = true
    const a = createAnnotationStore(dir, {
      readFile: async (file, enc) => {
        if (blind && file === fileOf(dir)) throw unreadable()
        return readFile(file, enc)
      }
    })
    const op = 'dsn-r9c-no-session-op'
    await expect(a.settleOp('project', op)).rejects.toThrow()
    blind = false
    await expect(a.add('project', 'part', claim('x'), { op })).rejects.toMatchObject({ code: 'WORLD_SAVE_FAILED' })
    expect(await a.list('project')).toEqual({})
  }))

  it('a removal a failed change puts back asks its handle right before the file goes: a call that ended removes nothing', () => sandbox(async (dir) => {
    let failFinal = false
    const g = gate()
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (failFinal && file === fileOf(dir) && !text.includes(STAGED_KEY)) throw diskFull()
        await write(file, text)
      },
      removeFile: async (_file, remove) => {
        g.start()
        await g.held
        await remove()
      }
    })
    await a.add('project', 'from', claim('note'))
    failFinal = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let copy: Promise<void> = Promise.resolve()
      const done = a.transact('project', async (tx) => {
        copy = a.copyRenamed('project', { from: 'to' }, { tx })
        await g.started
      })
      // The removal of the record (the change wrote it, so putting the change back removes it) has started; the function
      // that handed its handle settles before it touches the disk.
      await g.started
      await sleep(20)
      g.release()
      await expect(copy).rejects.toMatchObject({ code: 'ENOSPC' })
      await done
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be put back now'))
    } finally {
      g.release()
      warn.mockRestore()
    }
    // The record stays, as the removal was refused; the next write puts the change back whole.
    expect(await readFile(fileOf(dir) + MOVED_SUFFIX, 'utf8')).not.toBe('')
    failFinal = false
    await a.add('project', 'other', claim('later'))
    expect(texts(await a.list('project'))).toEqual({ from: ['note'], other: ['later'] })
    await expect(readFile(fileOf(dir) + MOVED_SUFFIX)).rejects.toMatchObject({ code: 'ENOENT' })
  }))

  it('a call waiting its turn on a handle whose function settled runs nothing: a read rejects TX_ENDED', () => sandbox(async (dir) => {
    const g = gate()
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (text.includes('slow')) {
          g.start()
          await g.held
        }
        await write(file, text)
      }
    })
    await a.add('project', 'part', claim('first'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let slow: Promise<void> = Promise.resolve()
      let read: Promise<unknown> = Promise.resolve()
      const done = a.transact('project', async (tx) => {
        slow = a.add('project', 'part', claim('slow'), { tx })
        read = a.listStrict('project', undefined, tx)
        await g.started
      })
      await g.started
      await sleep(20)
      g.release()
      await expect(slow).rejects.toMatchObject({ code: 'TX_ENDED' })
      await expect(read).rejects.toMatchObject({ code: 'TX_ENDED' })
      await done.catch(() => undefined)
    } finally {
      g.release()
      warn.mockRestore()
    }
    expect(texts(await a.list('project'))).toEqual({ part: ['first'] })
  }))

  it("a transaction's end waits for a write of its own still landing: the queue moves on only after it", () => sandbox(async (dir) => {
    const g = gate()
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        await write(file, text)
        if (text.includes('slow')) {
          g.start()
          await g.held
        }
      }
    })
    let slow: Promise<void> = Promise.resolve()
    try {
      const done = a.transact('project', async (tx) => {
        slow = a.add('project', 'part', claim('slow'), { tx })
        await g.started
      })
      await g.started
      expect(await race(done, 300)).toBe('blocked')
      g.release()
      await done
      await slow
    } finally {
      g.release()
    }
    expect(texts(await a.list('project'))).toEqual({ part: ['slow'] })
  }))
})
