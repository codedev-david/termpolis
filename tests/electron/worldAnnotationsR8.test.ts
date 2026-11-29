// @vitest-environment node
// DSN R8: Codex's round 5 probes (designer-round5.test.ts, all four) and Opus R8's findings 1 to 6, each by name, as tests of
// what the rulings ("DSN R8", D8-1 to D8-3) say must hold. Each was red on 47b7b411 (R7).
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { adoptAnnotationAliases, answerAnnotationIntent, createAnnotationStore, MAX_ANNOTATIONS_PER_ITEM, PENDING_KEY, pendingAdoptionKeys, REFUSED_KEY, SELF_WAIT_MS } from '../../src/main/world/annotations'
import type { StoreTx } from '../../src/main/world/worldStore'
import type { Claim } from '../../src/shared/world/types'

const note = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'person', ref: 'probe' }] })
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })
const hash = (k: string): string => createHash('sha256').update(k).digest('hex')
const notesFile = (dir: string, k: string): string => join(dir, 'world', 'annotations', `${hash(k)}.json`)
const texts = (list: Claim[] | undefined): string[] => (list ?? []).map((c) => c.text)
const exists = async (file: string): Promise<boolean> => readFile(file).then(() => true, () => false)
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r8-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const race = <T>(p: Promise<T>, ms: number): Promise<T | 'blocked'> => Promise.race([p, sleep(ms).then(() => 'blocked' as const)])

describe('DSN R8: Codex round 5 probes', () => {
  it('R5-1 (D8-1): two writes with the same handle run one at a time, the second reading what the first left: both notes land', () => sandbox(async (dir) => {
    let writes = 0
    // The first write is slow: run side by side, the second would read the file before it and write over it.
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (++writes === 1) await sleep(60)
        await write(file, text)
      }
    })
    await a.transact('project', (tx) => Promise.all([a.add('project', 'api', note('one'), { tx }), a.add('project', 'api', note('two'), { tx })]))
    expect(texts((await a.list('project')).api)).toEqual(['one', 'two'])
  }))

  it('R5-2 (D8-1): a transaction ends when its function settles: a nested task waiting for fresh queued work never pins the queue', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    let entered!: () => void
    const inside = new Promise<void>((r) => { entered = r })
    let nested: Promise<unknown> = Promise.resolve()
    const outer = a.transact('project', async (tx) => {
      nested = a.transact('project', async () => {
        entered()
        await a.add('unrelated', 'api', note('queued'))
      }, tx).catch((e: unknown) => e)
    })
    await inside
    expect(await race(outer.then(() => 'finished'), 1000)).toBe('finished')
    await nested
    expect(texts((await a.list('unrelated')).api)).toEqual(['queued'])
  }))

  it('R5-3 (D8-2): a project annotation whose note is durably applied answers success though the world save after it fails', () => sandbox(async (dir) => {
    const { createWorldHost } = await import('../../src/main/world/worldHost')
    const { createWorldStore } = await import('../../src/main/world/worldStore')
    const doc = JSON.parse(await readFile('tests/shared/fixtures/world.min.json', 'utf8'))
    const raw = createWorldStore(dir)
    await raw.save(doc)
    const a = createAnnotationStore(dir)
    const messages: unknown[] = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const host = createWorldHost((m) => messages.push(m), {
        createStore: () => ({ ...raw, save: async () => { throw Error('save failed') } }),
        createAnnotations: () => a
      })
      await host.handle({ kind: 'init', userDataPath: dir })
      await host.handle({ kind: 'call', id: 1, fn: 'annotate', args: [doc.projectKey, doc.buildings[0].id, note('durable'), 'op'] })
      const answer = messages.find((m) => (m as { id?: number }).id === 1) as { ok: boolean; result: { buildings: Array<{ id: string; claims: Claim[] }> } }
      expect(answer).toMatchObject({ kind: 'result', id: 1, ok: true })
      expect(texts(answer.result.buildings[0].claims)).toContain('durable')
      expect(await a.settleOp(doc.projectKey, 'op')).toBe('applied')
      expect((await a.list(doc.projectKey))[doc.buildings[0].id]).toEqual([note('durable')])
      expect(warn.mock.calls.some((c) => String(c.join(' ')).includes('save failed'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  }))

  it('R5-4 (D8-3): adopting a crashed alias before recovery never takes its uncommitted rename copy', () => sandbox(async (dir) => {
    const normal = createAnnotationStore(dir)
    await normal.add('alias', 'old', note('source'))
    const crashed = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        await write(file, text)
        throw Error('stopped after notes rename')
      }
    })
    await expect(crashed.copyRenamed('alias', { old: 'new' })).rejects.toThrow('stopped')
    expect((await normal.list('alias')).new).toBeUndefined()
    expect(await adoptAnnotationAliases(dir, 'target', ['alias'])).toEqual(['alias'])
    await normal.recover()
    expect((await normal.list('target')).new).toBeUndefined()
    expect((await normal.list('target')).old).toEqual([note('source')])
    expect(JSON.parse(await readFile(notesFile(dir, 'target'), 'utf8')).new).toBeUndefined()
  }))
})

describe('DSN R8: Opus R8 findings', () => {
  it('Opus R8-1 (D8-3): notes hidden under a reused id use no copy room: a rename onto it copies what it shows', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    for (let i = 1; i <= MAX_ANNOTATIONS_PER_ITEM; i++) await a.add('k', 'a', note(`a${i}`))
    await a.copyRenamed('k', { a: 'b' })
    for (let i = 1; i <= 3; i++) await a.add('k', 'x', note(`x${i}`))
    await a.copyRenamed('k', { x: 'a' })
    const shown = await a.list('k')
    expect(texts(shown.a)).toEqual(['x1', 'x2', 'x3'])
    expect(shown.x).toBeUndefined()
    expect(shown.b).toHaveLength(MAX_ANNOTATIONS_PER_ITEM)
  }))

  it('Opus R8-1 (D8-3): an add counts only the notes shown toward the cap, and never evicts a hidden note for a shown one', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    for (let i = 1; i <= MAX_ANNOTATIONS_PER_ITEM; i++) await a.add('k', 'a', note(`a${i}`))
    await a.copyRenamed('k', { a: 'b' })
    for (let i = 1; i <= MAX_ANNOTATIONS_PER_ITEM + 1; i++) await a.add('k', 'a', note(`n${i}`))
    expect(texts((await a.list('k')).a)).toEqual(Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, i) => `n${i + 2}`))
    // The file keeps the hidden notes under the old id (an older build shows them there).
    const file = JSON.parse(await readFile(notesFile(dir, 'k'), 'utf8')) as Record<string, Array<{ text: string }>>
    expect(file.a.filter((c) => c.text.startsWith('a'))).toHaveLength(MAX_ANNOTATIONS_PER_ITEM)
  }))

  it('Opus R8-2 (D8-2): a project annotation whose notes cannot be listed again after the add answers success with the note', () => sandbox(async (dir) => {
    const { createWorldHost } = await import('../../src/main/world/worldHost')
    const { createWorldStore } = await import('../../src/main/world/worldStore')
    const doc = JSON.parse(await readFile('tests/shared/fixtures/world.min.json', 'utf8'))
    const raw = createWorldStore(dir)
    await raw.save(doc)
    const real = createAnnotationStore(dir)
    let added = false
    const a = {
      ...real,
      add: async (...args: Parameters<typeof real.add>) => { await real.add(...args); added = true },
      list: async (key: string) => { if (added) throw Error('list locked'); return real.list(key) }
    }
    const messages: unknown[] = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const host = createWorldHost((m) => messages.push(m), { createStore: () => raw, createAnnotations: () => a })
      await host.handle({ kind: 'init', userDataPath: dir })
      const id = doc.buildings[0].id
      await host.handle({ kind: 'call', id: 1, fn: 'annotate', args: [doc.projectKey, id, note('listed'), 'op2'] })
      const answer = messages.find((m) => (m as { id?: number }).id === 1) as { ok: boolean; result: { generatedAt: number; buildings: Array<{ id: string; claims: Claim[] }> } }
      expect(answer).toMatchObject({ kind: 'result', id: 1, ok: true })
      expect(texts(answer.result.buildings[0].claims)).toContain('listed')
      expect(answer.result.generatedAt).toBeGreaterThan(doc.generatedAt)
      expect(warn.mock.calls.some((c) => String(c.join(' ')).includes('list locked'))).toBe(true)
      expect((await real.list(doc.projectKey))[id]).toEqual([note('listed')])
    } finally {
      warn.mockRestore()
    }
  }))

  it('Opus R8-4 (D8-3): a reader reads the record once, so a copy that commits meanwhile still shows its note somewhere', () => sandbox(async (dir) => {
    const seed = createAnnotationStore(dir)
    await seed.add('k', 'old', note('kept'))
    // The copy commits (its record lists the op) but its entry is not settled: the write after the record fails.
    let failing = false
    const copier = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (failing) throw Error('settle write failed')
        await write(file, text)
        if (text.includes(PENDING_KEY)) failing = true
      }
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await copier.copyRenamed('k', { old: 'new' })
    } finally {
      warn.mockRestore()
    }
    const record = `${notesFile(dir, 'k')}.moved`
    const committed = await readFile(record, 'utf8')
    await rm(record)
    // The reader's read of the record comes just before the commit: it finds none, and the commit lands right after.
    let recordReads = 0
    const reader = createAnnotationStore(dir, {
      readFile: async (file, enc) => {
        if (file.endsWith('.moved') && ++recordReads === 1) {
          await writeFile(record, committed, 'utf8')
          throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
        }
        return readFile(file, enc)
      }
    })
    const shown = await reader.list('k')
    expect(Object.values(shown).flat().map((c) => c.text)).toContain('kept')
    expect(recordReads).toBe(1)
  }))

  it('Opus R8-5 (D8-1): a handle used after its transaction ended rejects TX_ENDED, writes nothing and is logged', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    let kept: StoreTx | undefined
    await a.transact('k', async (tx) => { kept = tx })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await expect(a.add('k', 'b1', note('late'), { tx: kept })).rejects.toMatchObject({ code: 'TX_ENDED' })
      await expect(a.transact('k', async () => 'ran', kept)).rejects.toMatchObject({ code: 'TX_ENDED' })
      await expect(a.listStrict('k', undefined, kept)).rejects.toMatchObject({ code: 'TX_ENDED' })
      expect(warn.mock.calls.some((c) => String(c[0]).includes('ended'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
    expect(await exists(notesFile(dir, 'k'))).toBe(false)
  }))

  it('Opus R8-5 (D8-1): work handed the handle that never settles does not wedge the folder: the transaction ends with its function', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const done = a.transact('k', async (tx) => {
      void a.transact('k', () => new Promise<void>(() => undefined), tx)
      void a.transact('k2', () => new Promise<void>(() => undefined), tx)
      return 'done'
    })
    expect(await race(done, 1000)).toBe('done')
    expect(await race(a.add('k', 'b1', note('after')).then(() => 'added'), 1000)).toBe('added')
  }))

  it('Opus R8-5 (D8-1): two writes on another file through one handle run one at a time: both notes land', () => sandbox(async (dir) => {
    let writes = 0
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (++writes === 1) await sleep(60)
        await write(file, text)
      }
    })
    await a.transact('project', (tx) => Promise.all([a.add('other', 'b1', note('one'), { tx }), a.add('other', 'b1', note('two'), { tx })]))
    expect(texts((await a.list('other')).b1)).toEqual(['one', 'two'])
  }))

  it('Opus R8-5 (D8-1): awaiting a write without the handle inside its transaction is reported by the dev assertion', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let unstick!: () => void
    const unstuck = new Promise<void>((r) => { unstick = r })
    try {
      const outer = a.transact('k', async () => {
        // A programming error: this add queues behind the transaction it is awaited in. The race only lets the test end.
        await Promise.race([a.add('k', 'b1', note('waits on itself')), unstuck])
      })
      await vi.waitFor(() => expect(error.mock.calls.some((c) => String(c[0]).includes('without its handle'))).toBe(true), { timeout: 4000 })
      unstick()
      await outer
    } finally {
      error.mockRestore()
    }
  }))

  it('Opus R8-3 (D8-2): an op whose fence cannot be written stays fenced: its late intent is refused, writes nothing, and the next write fences it', () => sandbox(async (dir) => {
    let failRefusal = 2
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (text.includes(REFUSED_KEY) && failRefusal-- > 0) throw Object.assign(new Error('disk full'), { code: 'ENOSPC', syscall: 'write' })
        await write(file, text)
      }
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await expect(a.settleOp('k', 'lost')).rejects.toThrow()
      // The late intent arrives: its transaction's begin cannot write the fence either, so nothing is written.
      expect(await answerAnnotationIntent(a, { op: 'add', id: 'lost', key: 'k', itemId: 'b1', claim: note('late') })).toMatchObject({ ok: false })
      expect(await a.list('k')).toEqual({})
      // Again, once the disk takes writes: the begin writes the fence, and the intent is refused.
      expect(await answerAnnotationIntent(a, { op: 'add', id: 'lost', key: 'k', itemId: 'b1', claim: note('late') })).toMatchObject({ ok: false, error: { code: 'WORLD_SAVE_FAILED' } })
      expect(await a.list('k')).toEqual({})
      expect(JSON.parse(await readFile(notesFile(dir, 'k'), 'utf8'))[REFUSED_KEY]).toEqual(['lost'])
      expect(await a.settleOp('k', 'lost')).toBe('refused')
    } finally {
      warn.mockRestore()
    }
  }))

  it('Opus R8-3 (D8-2): an op fenced and not yet written down is written by the next transaction on its file, whatever it does', () => sandbox(async (dir) => {
    let failRefusal = 1
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (text.includes(REFUSED_KEY) && failRefusal-- > 0) throw new Error('held')
        await write(file, text)
      }
    })
    await expect(a.settleOp('k', 'lost')).rejects.toThrow('held')
    await a.add('k', 'b1', note('unrelated'))
    const file = JSON.parse(await readFile(notesFile(dir, 'k'), 'utf8'))
    expect(file[REFUSED_KEY]).toEqual(['lost'])
    expect(texts(file.b1)).toEqual(['unrelated'])
  }))

  it('Opus R8-6 (D8-3): adoption settles the alias file\'s pending copy first: one that landed is adopted and the entry leaves the alias file', () => sandbox(async (dir) => {
    const seed = createAnnotationStore(dir)
    await seed.add('alias', 'old', note('source'))
    let failing = false
    const copier = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (failing) throw Error('settle write failed')
        await write(file, text)
        if (text.includes(PENDING_KEY)) failing = true
      }
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await copier.copyRenamed('alias', { old: 'new' })
    } finally {
      warn.mockRestore()
    }
    expect(JSON.parse(await readFile(notesFile(dir, 'alias'), 'utf8'))[PENDING_KEY]).toHaveLength(1)
    expect(await adoptAnnotationAliases(dir, 'target', ['alias'])).toEqual(['alias'])
    expect(JSON.parse(await readFile(notesFile(dir, 'alias'), 'utf8'))[PENDING_KEY]).toBeUndefined()
    const target = await seed.list('target')
    expect(target.new).toEqual([note('source')])
    expect(target.old).toBeUndefined()
    // Only what shows is copied: the note the rename hid under the old id stays in the alias file alone.
    expect(JSON.parse(await readFile(notesFile(dir, 'target'), 'utf8')).old).toBeUndefined()
  }))
})

describe('DSN R8: the edges of the rulings', () => {
  const selfWait = async (dir: string, env: string): Promise<boolean> => {
    const was = process.env.NODE_ENV
    process.env.NODE_ENV = env
    const a = createAnnotationStore(dir)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let unstick!: () => void
    const unstuck = new Promise<void>((r) => { unstick = r })
    try {
      const outer = a.transact('k', async () => {
        await Promise.race([a.add('k', 'b1', note('waits on itself')), unstuck])
      })
      await sleep(SELF_WAIT_MS + 300)
      unstick()
      await outer
      return error.mock.calls.some((c) => String(c[0]).includes('without its handle'))
    } finally {
      error.mockRestore()
      process.env.NODE_ENV = was
    }
  }

  it('D8-1: the dev assertion runs in a development build too, and never in a production build', () => sandbox(async (dir) => {
    expect(await selfWait(dir, 'development')).toBe(true)
    expect(await selfWait(dir, 'production')).toBe(false)
  }))

  it('D8-1: a write without the handle still waiting once its transaction ended (behind another write) is not reported', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (text.includes('slow next')) await sleep(SELF_WAIT_MS + 300)
        await write(file, text)
      }
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      let next: Promise<void> = Promise.resolve()
      let after: Promise<void> = Promise.resolve()
      await a.transact('k', async () => {
        // Queued while the transaction runs: first another caller's slow write, then this one's write without the handle,
        // not awaited. The transaction ends at once; the write then waits behind the slow one, past the assertion's wait.
        next = a.add('k', 'b1', note('slow next'))
        after = a.add('k', 'b1', note('after'))
      }).then(async () => { await sleep(0) })
      await next
      await after
      expect(error).not.toHaveBeenCalled()
      expect(texts((await a.list('k')).b1)).toEqual(['slow next', 'after'])
    } finally {
      error.mockRestore()
    }
  }))

  it('D8-2: settleOp, like every write, is refused before main arms the store', () => sandbox(async (dir) => {
    vi.resetModules()
    try {
      const fresh = await import('../../src/main/world/annotations')
      await expect(fresh.createAnnotationStore(dir).settleOp('k', 'op')).rejects.toMatchObject({ code: 'WORLD_SAVE_FAILED' })
      expect(await exists(notesFile(dir, 'k'))).toBe(false)
    } finally {
      vi.resetModules()
    }
  }))

  it('D8-3: an older key whose file cannot be opened as a transaction is copied from nowhere and kept to try again', () => sandbox(async (dir) => {
    await createAnnotationStore(dir).add('old', 'api', note('kept'))
    const oldFile = notesFile(dir, 'old')
    await rm(oldFile)
    // A folder where the notes file belongs: it cannot be read, so the older key is not adopted now.
    await mkdir(oldFile)
    expect(await adoptAnnotationAliases(dir, 'new', ['old'])).toEqual([])
    expect(await exists(notesFile(dir, 'new'))).toBe(false)
    expect(await pendingAdoptionKeys(dir, 'new')).toEqual(['old'])
  }))
})

describe('DSN R8: what each guard alone decides', () => {
  it('D8-2: an op fenced while a nested transaction that outlived its root is still fencing the same file stays fenced, and is written down', () => sandbox(async (dir) => {
    // op1 is fenced and written down as refused, but the write reports a failure, so it stays fenced in memory.
    const failing = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        await write(file, text)
        if (text.includes(REFUSED_KEY)) throw Error('reported failed after the rename')
      }
    })
    await expect(failing.settleOp('B', 'op1')).rejects.toThrow('reported failed')
    expect(JSON.parse(await readFile(notesFile(dir, 'B'), 'utf8'))[REFUSED_KEY]).toEqual(['op1'])
    // Reads of B's file are counted; two of them are held: the nested begin's fence read and settleOp's first read.
    let reads = 0
    const gates = new Map<number, { reached: () => void, at: Promise<void>, open: () => void, opened: Promise<void> }>()
    for (const n of [2, 3]) {
      let reached!: () => void
      let open!: () => void
      const at = new Promise<void>((r) => { reached = r })
      const opened = new Promise<void>((r) => { open = r })
      gates.set(n, { reached, at, open, opened })
    }
    const a = createAnnotationStore(dir, {
      readFile: async (file, enc) => {
        if (file === notesFile(dir, 'B')) {
          const gate = gates.get(++reads)
          if (gate !== undefined) {
            gate.reached()
            await gate.opened
          }
        }
        return readFile(file, enc)
      }
    })
    let nested: Promise<void> = Promise.resolve()
    await a.transact('A', async (tx) => {
      nested = a.transact('B', async () => undefined, tx)
      await gates.get(2)!.at // the nested begin is reading B for its fence (op1 only)
    })
    // The root ended, so the queue moves on: settleOp fences op2 on B in its turn, then reads B.
    const answer = a.settleOp('B', 'op2')
    await gates.get(3)!.at
    gates.get(2)!.open() // the nested fence finds op1 written down and lets it go; op2, added meanwhile, is kept
    await nested
    gates.get(3)!.open()
    expect(await answer).toBe('refused')
    expect(JSON.parse(await readFile(notesFile(dir, 'B'), 'utf8'))[REFUSED_KEY]).toEqual(['op1', 'op2'])
  }))

  it('D8-3: a pending copy whose record cannot be read is settled by no one: the write rejects and leaves the entry pending', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('k', 'old', note('kept'))
    const crashed = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        await write(file, text)
        throw Error('stopped after notes rename')
      }
    })
    await expect(crashed.copyRenamed('k', { old: 'new' })).rejects.toThrow('stopped')
    const unreadable = createAnnotationStore(dir, {
      readFile: async (file, enc) => {
        if (file.endsWith('.moved')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
        return readFile(file, enc)
      }
    })
    await expect(unreadable.add('k', 'b1', note('blocked'))).rejects.toBeTruthy()
    expect(JSON.parse(await readFile(notesFile(dir, 'k'), 'utf8'))[PENDING_KEY]).toHaveLength(1)
    await a.add('k', 'b1', note('after'))
    const shown = await a.list('k')
    expect(texts(shown.old)).toEqual(['kept'])
    expect(shown.new).toBeUndefined()
    expect(texts(shown.b1)).toEqual(['after'])
    expect(JSON.parse(await readFile(notesFile(dir, 'k'), 'utf8'))[PENDING_KEY]).toBeUndefined()
  }))

  it('D8-1: a handle whose function settled rejects at once, not behind a call of its own still landing', () => sandbox(async (dir) => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let landing!: () => void
    const started = new Promise<void>((r) => { landing = r })
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (text.includes('slow')) {
          landing()
          await held
        }
        await write(file, text)
      }
    })
    let kept: StoreTx | undefined
    let slow: Promise<void> = Promise.resolve()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const done = a.transact('k', async (tx) => {
        kept = tx
        slow = a.add('k', 'b1', note('slow'), { tx })
        await started
      })
      // The function settled (it returns once the slow write is landing); that write still lands, so the transaction is
      // still ending. Waiting on the write itself, not on a fixed time, holds under any load.
      await started
      await sleep(10)
      expect(await race(a.add('k', 'b1', note('late'), { tx: kept }).catch((e: unknown) => e), 300)).toMatchObject({ code: 'TX_ENDED' })
      release()
      await done
      await slow
    } finally {
      release()
      warn.mockRestore()
    }
    expect(texts((await a.list('k')).b1)).toEqual(['slow'])
  }))

  it('D8-1: a handle of a transaction on another folder stands for nothing here: the call runs as any call without one', () => sandbox(async (dir) => {
    const other = await mkdtemp(join(tmpdir(), 'dsn-r8-other-'))
    try {
      const a = createAnnotationStore(dir)
      const b = createAnnotationStore(other)
      let kept: StoreTx | undefined
      await a.transact('k', async (tx) => { kept = tx })
      await b.add('k', 'b1', note('here'), { tx: kept })
      expect(await b.reading('k', async () => 'read', kept)).toBe('read')
      expect(texts((await b.list('k')).b1)).toEqual(['here'])
    } finally {
      await rm(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }))

  it('D8-1: a strict read through an ended handle rejects TX_ENDED for another key of the folder too', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('k2', 'b1', note('there'))
    let kept: StoreTx | undefined
    await a.transact('k', async (tx) => { kept = tx })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await expect(a.listStrict('k2', undefined, kept)).rejects.toMatchObject({ code: 'TX_ENDED' })
    } finally {
      warn.mockRestore()
    }
  }))

  it('D8-1: a strict read through the handle waits on its chain for the add handed it before, and sees that add', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        if (text.includes('first')) await sleep(60)
        await write(file, text)
      }
    })
    await a.transact('k', async (tx) => {
      const first = a.add('k', 'b1', note('first'), { tx })
      const seen = await a.listStrict('k', undefined, tx)
      expect(texts(seen.byItem.b1)).toEqual(['first'])
      await first
    })
  }))

  it('D8-3: a rename copy taken back keeps the notes hidden under an id beside the ones it shows (each capped apart)', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    for (let i = 1; i <= MAX_ANNOTATIONS_PER_ITEM; i++) await a.add('k', 'a', note(`a${i}`))
    await a.copyRenamed('k', { a: 'b' })
    for (let i = 1; i <= MAX_ANNOTATIONS_PER_ITEM; i++) await a.add('k', 'a', note(`n${i}`))
    await a.add('k', 'z', note('z1'))
    // A copy whose notes file is written (its entry pending) but whose record never is: the next transaction takes it back.
    const crashed = createAnnotationStore(dir, {
      writeFileAtomic: async (file, text, write) => {
        await write(file, text)
        throw Error('stopped after notes rename')
      }
    })
    await expect(crashed.copyRenamed('k', { z: 'y' })).rejects.toThrow('stopped')
    await a.add('k', 'other', note('next'))
    const file = JSON.parse(await readFile(notesFile(dir, 'k'), 'utf8')) as Record<string, Array<{ text: string }>>
    expect(file[PENDING_KEY]).toBeUndefined()
    expect(file.a.filter((c) => c.text.startsWith('a'))).toHaveLength(MAX_ANNOTATIONS_PER_ITEM)
    const shown = await a.list('k')
    expect(texts(shown.a)).toEqual(Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, i) => `n${i + 1}`))
    expect(shown.y).toBeUndefined()
    expect(texts(shown.z)).toEqual(['z1'])
  }))
})
