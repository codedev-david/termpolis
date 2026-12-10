// @vitest-environment node
// DSN R12 (Codex R11, Opus R12): each finding by what it must do. A folder is one identity only where its file system makes
// it one (D12-1); a project save replaces only the snapshot whose notes it moved (D12-2); one note validator at every door,
// an import's included (D12-3); a write that can replay takes an op id this session issued, and what the session tracks of
// refusals and pending adds is bounded (D12-4); a compiled save refused to keep notes from before is told to the pane (N12-1).
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  answerAnnotationIntent, createAnnotationStore, nextAnnotationOp, trackedAnnotationOps, withAnnotations,
  type AnnotationStoreDeps
} from '../../src/main/world/annotations'
import { createWorldStore, worldFileName, type StoreTx, type WorldStore } from '../../src/main/world/worldStore'
import { createWorldGatewayTransport, type WorldGatewayClient } from '../../src/main/world/worldGatewayTransport'
import { createWorldHost } from '../../src/main/world/worldHost'
import type { WorldHostResponse } from '../../src/main/world/worldHost'
import { minimal } from '../renderer/world/helpers'
import type { Claim, WorldDoc } from '../../src/shared/world/types'

type Annotations = typeof import('../../src/main/world/annotations')

const agent = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'transcriptStep', ref: 'session-1:4' }] })
const seen: Claim = { text: 'Seen in code', state: 'observed', evidence: [{ kind: 'file', ref: 'src/a.ts' }] }
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r12-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const world = (): WorldDoc => JSON.parse(JSON.stringify(minimal())) as WorldDoc
/** The pane's words for a save refused to keep a world's notes from before, as the lead approved them (DSN R12 sign-off). */
const APPROVED_NOTICE = "Your notes from an earlier version couldn't be moved yet, so the new map wasn't saved, to keep them safe. Lumopolis will try again the next time this world changes."
const texts = (list: Claim[] | undefined): string[] | undefined => list?.map((c) => c.text)
const diskFull = (): Error => Object.assign(Error('disk full'), { code: 'ENOSPC' })
const unreadable = (): Error => Object.assign(Error('i/o error'), { code: 'EIO' })
/** Deps whose writes fail, landing first (`lands`) or not, and whose reads of a file so written fail until `blind` clears. */
const failingWrites = (lands: boolean): { deps: AnnotationStoreDeps; blind: Set<string> } => {
  const blind = new Set<string>()
  const deps: AnnotationStoreDeps = {
    readFile: async (file, enc) => {
      if (blind.has(file)) throw unreadable()
      return readFile(file, enc)
    },
    writeFileAtomic: async (file, text, write) => {
      if (lands) await write(file, text)
      blind.add(file)
      throw diskFull()
    }
  }
  return { deps, blind }
}
/** The world with its first building's claims replaced by `notes`: a project snapshot saved before D10-2 held notes so. */
const withNotes = (doc: WorldDoc, id: string, notes: Claim[]): WorldDoc => ({ ...doc, buildings: doc.buildings.map((b) => (b.id === id ? { ...b, claims: notes } : b)) })
/** What the store holds of the part and what the snapshot on disk still carries for it, together. */
const keptOf = async (dir: string, notes: ReturnType<typeof createAnnotationStore>, key: string, id: string): Promise<{ held: string[]; file: string[] }> => ({
  held: texts((await notes.listStrict(key)).byItem[id]) ?? [],
  file: texts((await createWorldStore(dir).load(key))?.buildings.find((b) => b.id === id)?.claims) ?? []
})

/** Runs `run` with a fresh annotations module whose process says it is on `platform` (its writes armed, as main arms them). */
async function onPlatform(platform: NodeJS.Platform, run: (fresh: Annotations) => Promise<void>): Promise<void> {
  const was = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
  vi.resetModules()
  Object.defineProperty(process, 'platform', { value: platform })
  try {
    ;(await import('../../src/main/world/annotationWrites')).armAnnotationWrites()
    await run(await import('../../src/main/world/annotations'))
  } finally {
    Object.defineProperty(process, 'platform', was)
    vi.resetModules()
  }
}

/** Two folders whose names differ only in case, on a file system that keeps case: neither takes the other's transaction
 *  handle, nor settles the other's doubt. */
async function staysTwo(mod: Annotations, upper: string, lower: string): Promise<void> {
  await mkdir(upper, { recursive: true })
  await mkdir(lower, { recursive: true })
  const a = mod.createAnnotationStore(upper)
  const b = mod.createAnnotationStore(lower)
  await b.add('project', 'part', agent('in lower'))
  let ended: StoreTx | undefined
  await a.transact('project', async (tx) => {
    ended = tx
  })
  // A's ended handle is no handle of b's: b's read handed it runs in b's queue, and shows b's notes.
  expect(texts((await b.listStrict('project', undefined, ended)).byItem.part)).toEqual(['in lower'])
  // A doubt on a's file stays until a transaction on a's file reads it: b's on its own file leaves it.
  const { deps, blind } = failingWrites(true)
  await expect(mod.createAnnotationStore(upper, deps).add('project', 'part', agent('in upper'), { op: mod.nextAnnotationOp() })).rejects.toMatchObject({ code: 'ENOSPC' })
  blind.clear()
  const held = mod.trackedAnnotationOps()
  await b.add('project', 'other', agent('later'))
  expect(mod.trackedAnnotationOps()).toBe(held)
  await a.add('project', 'other', agent('later'))
  expect(mod.trackedAnnotationOps()).toBeLessThan(held)
  expect(texts((await a.listStrict('project')).byItem.part)).toEqual(['in upper'])
}

describe('DSN R12 (D12-1, Codex R11 HIGH, Opus R12 nit 5): a folder is one identity only where its file system makes it one', () => {
  // The fresh module is told it runs on macOS, whose default volume ignores case: the identity must still come from the
  // disk, where on Linux the two folders are two.
  it.runIf(process.platform === 'linux')('on Linux two folders differing only in case stay two', () => onPlatform('darwin', (fresh) =>
    sandbox((dir) => staysTwo(fresh, join(dir, 'Repo'), join(dir, 'repo'))))
  , 60_000)

  it.runIf(process.platform === 'win32')('on a Windows folder that keeps case, two folders differing only in case stay two', async (ctx) => {
    await sandbox(async (dir) => {
      const keeps = join(dir, 'keeps-case')
      await mkdir(keeps)
      try {
        execFileSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', keeps, 'enable'], { stdio: 'ignore' })
        await mkdir(join(keeps, 'Repo'))
        await mkdir(join(keeps, 'repo'))
      } catch {
        ctx.skip()
        return
      }
      await staysTwo(await import('../../src/main/world/annotations'), join(keeps, 'Repo'), join(keeps, 'repo'))
    })
  }, 60_000)
})

describe('DSN R12 (D12-2, Codex R11 MED): a project save replaces only the snapshot whose notes it moved', () => {
  it('a same-version snapshot with notes, installed after the move read the one before, is moved too, never written over', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    await createWorldStore(dir).save(withNotes(doc, id, [agent('legacy')]))
    const notes = createAnnotationStore(dir)
    let installed = false
    const late = { ...notes, addMissing: async (key: string, byItem: Record<string, Claim[]>, tx?: StoreTx): Promise<void> => {
      await notes.addMissing(key, byItem, tx)
      if (installed) return
      installed = true
      await createWorldStore(dir).save(withNotes(doc, id, [agent('late')]))
    } }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const store = withAnnotations(createWorldStore(dir), late)
      const loaded = (await store.load(doc.projectKey)) as WorldDoc
      expect(installed).toBe(true)
      await store.save(loaded).catch(() => undefined)
      const { held, file } = await keptOf(dir, notes, doc.projectKey, id)
      expect(held).toContain('legacy')
      expect([...held, ...file]).toContain('late')
    } finally {
      warn.mockRestore()
    }
  }))

  it('a snapshot with notes, installed after a load found none, is moved too, never written over', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    await createWorldStore(dir).save(withNotes(doc, id, []))
    const notes = createAnnotationStore(dir)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const store = withAnnotations(createWorldStore(dir), notes)
      const loaded = (await store.load(doc.projectKey)) as WorldDoc
      await createWorldStore(dir).save(withNotes(doc, id, [agent('late')]))
      await store.save(loaded).catch(() => undefined)
      const { held, file } = await keptOf(dir, notes, doc.projectKey, id)
      expect([...held, ...file]).toContain('late')
    } finally {
      warn.mockRestore()
    }
  }))

  it("a snapshot note of a compiled claim's shape, spaced, is no note: it never blocks the move of the others, nor the save", () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    await createWorldStore(dir).save(withNotes(doc, id, [agent('legacy'), { ...seen, text: ' Seen in code ' }]))
    const notes = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), notes)
    const loaded = (await store.load(doc.projectKey)) as WorldDoc
    await store.save(loaded)
    expect(await keptOf(dir, notes, doc.projectKey, id)).toEqual({ held: ['legacy'], file: [] })
  }))

  it('a save that finds such a snapshot moves its notes, saves again, and lands', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    await createWorldStore(dir).save(withNotes(doc, id, []))
    const notes = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), notes)
    const loaded = (await store.load(doc.projectKey)) as WorldDoc
    await createWorldStore(dir).save(withNotes(doc, id, [agent('late')]))
    await store.save(loaded)
    expect(await keptOf(dir, notes, doc.projectKey, id)).toEqual({ held: ['late'], file: [] })
  }))

  it('a save inside a transaction finds such a snapshot too: it reads it in that transaction, moves its notes, and lands', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    await createWorldStore(dir).save(withNotes(doc, id, []))
    const notes = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), notes)
    const loaded = (await store.load(doc.projectKey)) as WorldDoc
    await createWorldStore(dir).save(withNotes(doc, id, [agent('late')]))
    await store.transact!(doc.projectKey, (tx) => store.save(loaded, { tx }))
    expect(await keptOf(dir, notes, doc.projectKey, id)).toEqual({ held: ['late'], file: [] })
  }))

  it('a save whose snapshot is gone when it looks again saves again with nothing to move, and lands', () => sandbox(async (dir) => {
    const doc = world()
    const real = createWorldStore(dir)
    let changed = false
    const inner: WorldStore = {
      ...real,
      save: async (d, o) => {
        if (!changed) { changed = true; throw Object.assign(new Error('changed'), { code: 'SNAPSHOT_CHANGED' }) }
        return real.save(d, o)
      },
      load: async () => null
    }
    await withAnnotations(inner, createAnnotationStore(dir)).save(doc)
    expect(changed).toBe(true)
    expect((await real.load(doc.projectKey))?.projectKey).toBe(doc.projectKey)
  }))

  it('a snapshot of the size and modified time the load saw is still read before the save replaces it', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    const file = join(dir, 'world', worldFileName(doc.projectKey))
    const at = new Date(1_700_000_000_000)
    await createWorldStore(dir).save(withNotes(doc, id, [agent('legacy')]))
    await utimes(file, at, at)
    const before = await stat(file)
    const notes = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), notes)
    const loaded = (await store.load(doc.projectKey)) as WorldDoc
    // Another note of the same length, given the same modified time: the size and time this store saw, other notes.
    await createWorldStore(dir).save(withNotes(doc, id, [agent('latest')]))
    await utimes(file, at, at)
    const after = await stat(file)
    expect([after.size, after.mtimeMs]).toEqual([before.size, before.mtimeMs])
    await store.save(loaded)
    const kept = await keptOf(dir, notes, doc.projectKey, id)
    expect({ ...kept, held: [...kept.held].sort() }).toEqual({ held: ['latest', 'legacy'], file: [] })
  }))

  it('a move that adds nothing to a marked key writes nothing', () => sandbox(async (dir) => {
    let writes = 0
    const notes = createAnnotationStore(dir, { writeFileAtomic: async (file, text, write) => { writes++; await write(file, text) } })
    await notes.addMissing('p1', { b1: [agent('legacy')] })
    const marked = writes
    expect(marked).toBeGreaterThan(0)
    await notes.addMissing('p1', { b1: [agent('legacy')] })
    await notes.addMissing('p1', {})
    expect(writes).toBe(marked)
    expect(await notes.listStrict('p1')).toMatchObject({ migrated: true, byItem: { b1: [{ text: 'legacy' }] } })
  }))

  it('remembers the notes of its newest 8 moved snapshots: an older one that comes back is moved again', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    const notes = createAnnotationStore(dir)
    const asked: string[] = []
    const counted = { ...notes, addMissing: async (key: string, byItem: Record<string, Claim[]>, tx?: StoreTx): Promise<void> => {
      asked.push(...(texts(byItem[id]) ?? []))
      await notes.addMissing(key, byItem, tx)
    } }
    const store = withAnnotations(createWorldStore(dir), counted)
    const put = async (n: number): Promise<void> => {
      await createWorldStore(dir).save(withNotes(doc, id, [agent(`note ${n}`)]))
      await store.load(doc.projectKey)
    }
    for (let n = 0; n <= 8; n++) await put(n)
    // Notes 1 to 8 are the newest 8: note 1 is not moved again, note 0 is.
    await put(1)
    await put(0)
    expect(asked).toEqual(['note 0', 'note 1', 'note 2', 'note 3', 'note 4', 'note 5', 'note 6', 'note 7', 'note 8', 'note 0'])
  }))
})

describe("DSN R12 (Opus R12 nit 1): a move of a snapshot's notes that keeps failing", () => {
  it('is logged once until one succeeds, and again when a later one fails', () => sandbox(async (dir) => {
    const doc = world()
    const id = doc.buildings[0].id
    await createWorldStore(dir).save(withNotes(doc, id, [agent('legacy')]))
    const notes = createAnnotationStore(dir)
    let fail = true
    const flaky = { ...notes, addMissing: async (key: string, byItem: Record<string, Claim[]>, tx?: StoreTx): Promise<void> => {
      if (fail) throw new Error('disk full')
      await notes.addMissing(key, byItem, tx)
    } }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const logged = (): number => warn.mock.calls.filter((c) => String(c[0]).includes('could not be moved into the store')).length
    try {
      const store = withAnnotations(createWorldStore(dir), flaky)
      await store.load(doc.projectKey)
      const loaded = (await store.load(doc.projectKey)) as WorldDoc
      // The words the lead approved for the pane (DSN R12 sign-off), carried by the refusal the host shows.
      await expect(store.save(loaded)).rejects.toMatchObject({ code: 'NOTES_NOT_MOVED', message: APPROVED_NOTICE })
      expect(logged()).toBe(1)
      fail = false
      await store.load(doc.projectKey)
      expect(texts((await notes.listStrict(doc.projectKey)).byItem[id])).toEqual(['legacy'])
      await createWorldStore(dir).save(withNotes(doc, id, [agent('late')]))
      fail = true
      await store.load(doc.projectKey)
      expect(logged()).toBe(2)
    } finally {
      warn.mockRestore()
    }
  }))
})

describe('DSN R12 (D12-3, Codex R11 MED, Opus R12 nit 2): one note validator at every door', () => {
  it('the store refuses a compiled claim\'s shape however it is spaced, and a blank note, writing nothing', () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    await expect(store.add('p1', 'b1', { ...seen, text: '  Seen in code ' })).rejects.toThrow(/what the compiler writes/)
    await expect(store.add('p1', 'b1', { ...seen, text: '   ' })).rejects.toThrow('annotation needs text, a state and evidence')
    expect((await store.listStrict('p1')).byItem.b1).toBeUndefined()
  }))

  it('the gateway and the store agree: a failed-test claim citing a report is a note at both, a spaced "Seen in code" at neither', () => sandbox(async (dir) => {
    const annotate = vi.fn(async (_key: string, _id: string, _claim: Claim) => ({}) as WorldDoc)
    const client = { read: vi.fn(), hasWorld: vi.fn(async () => true), annotate } as unknown as WorldGatewayClient
    const transport = createWorldGatewayTransport(client, () => process.cwd(), async () => true)
    const failed = { text: '2 of 3 linked tests failed', evidence: [{ kind: 'test', ref: 'src/auth.ts', excerpt: 'from a test report' }] }
    await transport.callTool('world_annotate', { cwd: '/repos/app', id: 'b:auth', ...failed })
    expect(annotate).toHaveBeenCalledTimes(1)
    const store = createAnnotationStore(dir)
    await expect(store.add('p1', 'b1', annotate.mock.calls[0][2])).resolves.toBeUndefined()
    expect(texts((await store.listStrict('p1')).byItem.b1)).toEqual(['2 of 3 linked tests failed'])
    await expect(transport.callTool('world_annotate', { cwd: '/repos/app', id: 'b:auth', text: ' Seen in code ', evidence: [{ kind: 'file', ref: 'src/auth.ts' }] }))
      .rejects.toThrow(/what the compiler writes/)
    await expect(store.add('p1', 'b1', { ...seen, text: ' Seen in code ' })).rejects.toThrow(/what the compiler writes/)
    expect(annotate).toHaveBeenCalledTimes(1)
  }))

  it('an import carrying a compiled claim\'s shape is refused whole and leaves the key unmarked; a clean one moves and marks', () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    expect(await answerAnnotationIntent(store, { op: 'import', key: 'p1', byItem: { b1: [agent('mine'), seen] } })).toMatchObject({ ok: false })
    const before = await store.listStrict('p1')
    expect(before.migrated).toBe(false)
    expect(before.byItem.b1).toBeUndefined()
    expect(await answerAnnotationIntent(store, { op: 'import', key: 'p1', byItem: { b1: [agent('mine')] } })).toMatchObject({ ok: true })
    const after = await store.listStrict('p1')
    expect(after.migrated).toBe(true)
    expect(texts(after.byItem.b1)).toEqual(['mine'])
  }))

  it('a design file\'s note of a compiled claim\'s shape is not moved into the store', () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    await store.addMissing('design:d1', { b1: [agent('kept'), seen, { ...seen, text: 'Seen in code ' }] })
    const listed = await store.listStrict('design:d1')
    expect(listed.migrated).toBe(true)
    expect(texts(listed.byItem.b1)).toEqual(['kept'])
  }))
})

describe('DSN R12 (D12-4, Codex R11 MED, Opus R12 nit 4): a write that can replay takes an op id this session issued', () => {
  it('an id of no session\'s sequence is refused, writing nothing; settling one answers from its file and tracks nothing', () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    const before = trackedAnnotationOps()
    await expect(store.add('p1', 'b1', agent('x'), { op: 'literal' })).rejects.toMatchObject({ code: 'WORLD_SAVE_FAILED' })
    await expect(store.copyRenamed('p1', { b1: 'b2' }, { op: 'literal' })).rejects.toMatchObject({ code: 'WORLD_SAVE_FAILED' })
    expect(await answerAnnotationIntent(store, { op: 'add', id: 'literal', key: 'p1', itemId: 'b1', claim: agent('x') })).toMatchObject({ ok: false })
    expect((await store.listStrict('p1')).byItem.b1).toBeUndefined()
    for (let i = 0; i < 300; i++) expect(await store.settleOp('p1', `literal-${i}`)).toBe('refused')
    expect(trackedAnnotationOps()).toBe(before)
  }), 120_000)

  it('a write that failed before landing, pushed out of the 256 ops held in doubt, never replays as open', () => sandbox(async (dir) => {
    const { deps, blind } = failingWrites(false)
    const a = createAnnotationStore(dir, deps)
    const ops = ['pre-landing']
    await expect(a.add('k0', 'part', agent('new'), { op: ops[0] })).rejects.toBeDefined()
    for (let i = 1; i <= 300; i++) {
      const op = nextAnnotationOp()
      ops.push(op)
      await expect(a.add(`k${i}`, 'part', agent('new'), { op })).rejects.toMatchObject({ code: 'ENOSPC' })
    }
    blind.clear()
    const b = createAnnotationStore(dir)
    // The oldest (pushed out first), one pushed out after it, and the newest (still held): none wrote, none is written now.
    for (const i of [0, 1, 300]) {
      expect(await answerAnnotationIntent(b, { op: 'add', id: ops[i], key: `k${i}`, itemId: 'part', claim: agent('new') }), `op ${i}`).toMatchObject({ ok: false })
      expect((await b.listStrict(`k${i}`)).byItem.part, `op ${i}`).toBeUndefined()
    }
  }), 120_000)

  it('holds at most 256 of a design transaction\'s pending adds, and none once it ends', () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    const before = trackedAnnotationOps()
    let most = 0
    await store.transact('design:d1', async (tx) => {
      for (let i = 0; i < 300; i++) {
        await store.add('design:d1', `b${i}`, agent(`n${i}`), { op: nextAnnotationOp(), tx })
        most = Math.max(most, trackedAnnotationOps() - before)
      }
    })
    expect(most).toBeLessThanOrEqual(256)
    expect(trackedAnnotationOps()).toBe(before)
  }), 120_000)
})

describe('DSN R12 (Opus R12 nit 1): a compiled save refused to keep a world\'s notes from before', () => {
  it('is told to the pane as a notice with the world\'s key', async () => {
    const out: WorldHostResponse[] = []
    const refusing: WorldStore = {
      load: async () => null,
      save: async () => { throw Object.assign(new Error('notes kept'), { code: 'NOTES_NOT_MOVED' }) },
      labelCache: { get: async () => null, set: async () => undefined }
    }
    const host: ReturnType<typeof createWorldHost> = createWorldHost((m) => {
      if (m.kind === 'annotations') {
        const value = m.intent.op === 'list' ? { byItem: {}, migrated: false } : undefined
        void Promise.resolve().then(() => host.handle({ kind: 'annotations-result', id: m.id, answer: { ok: true, value } }))
        return
      }
      out.push(m)
    }, { createStore: () => refusing, runsTimeoutMs: 5, compile: async (input) => ({ ...world(), projectKey: input.projectKey }) })
    await host.handle({ kind: 'init', userDataPath: '/ud', labelling: false })
    await host.handle({ kind: 'call', id: 1, fn: 'compile', args: ['k1', { root: '/repo', files: ['src/a.ts'], symbols: [], callEdges: [], fileImports: {} }, { head: 'h1', dirty: false }] })
    await vi.waitFor(() => expect(out.some((m) => m.kind === 'result')).toBe(true))
    expect(out).toContainEqual({ kind: 'updated', projectKey: 'k1', notice: 'notes kept' })
    expect(out.find((m) => m.kind === 'result')).toMatchObject({ kind: 'result', id: 1, ok: false })
  })
})
