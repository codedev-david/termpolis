// @vitest-environment node
// DSN R11 (Codex R8, Opus R11): each finding by what it must do. A project save over a snapshot whose notes could not be
// moved yet moves them first, or is refused (B1, HIGH :1998); a note of a compiled claim's shape is refused by the store and
// the gateway (B2, HIGH :1768); one op id never settled keeps no later result tracked, and a doubt nobody visits again is
// capped (I1, MED :459); a note still shown answers applied after its op's mark aged out (N2, MED :1586); an alias store
// made inside a transaction runs a call handed its handle in it (N3, MED :1002); a doubt is settled by a transaction on its
// file reached by another spelling of its folder (N1).
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  answerAnnotationIntent, createAnnotationStore, nextAnnotationOp, trackedAnnotationOps, withAnnotationOp, withAnnotations,
  type AnnotationStoreDeps
} from '../../src/main/world/annotations'
import { createWorldStore } from '../../src/main/world/worldStore'
import { createWorldGatewayTransport, type WorldGatewayClient } from '../../src/main/world/worldGatewayTransport'
import { minimal } from '../renderer/world/helpers'
import type { Claim, WorldDoc } from '../../src/shared/world/types'

const agent = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'transcriptStep', ref: 'session-1:4' }] })
const seen: Claim = { text: 'Seen in code', state: 'observed', evidence: [{ kind: 'file', ref: 'src/a.ts' }] }
const fileOf = (dir: string, key: string): string => join(dir, 'world', 'annotations', createHash('sha256').update(key).digest('hex') + '.json')
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r11-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const world = (): WorldDoc => JSON.parse(JSON.stringify(minimal())) as WorldDoc
const texts = (list: Claim[] | undefined): string[] | undefined => list?.map((c) => c.text)
const diskFull = (): Error => Object.assign(Error('disk full'), { code: 'ENOSPC' })
const unreadable = (): Error => Object.assign(Error('i/o error'), { code: 'EIO' })
/** Deps whose writes to the files named land and then fail, and whose reads of a file so written fail until `see` is set. */
const blindAfterWrite = (): { deps: AnnotationStoreDeps; blind: Set<string> } => {
  const blind = new Set<string>()
  const deps: AnnotationStoreDeps = {
    readFile: async (file, enc) => {
      if (blind.has(file)) throw unreadable()
      return readFile(file, enc)
    },
    writeFileAtomic: async (file, text, write) => {
      await write(file, text)
      blind.add(file)
      throw diskFull()
    }
  }
  return { deps, blind }
}
/** A legacy project snapshot on disk: its first building holds a note of its own (saved before D10-2). */
const legacyWorld = async (dir: string): Promise<{ doc: WorldDoc; id: string }> => {
  const doc = world()
  const id = doc.buildings[0].id
  await createWorldStore(dir).save({ ...doc, buildings: doc.buildings.map((b) => (b.id === id ? { ...b, claims: [agent('legacy')] } : b)) })
  return { doc, id }
}

describe('DSN R11 (Codex R8 HIGH :1998, Opus R11 B1): a save over a snapshot whose notes have not moved yet', () => {
  it('moves them first: a load whose move failed, then a save, keeps the note', () => sandbox(async (dir) => {
    const { doc, id } = await legacyWorld(dir)
    const notes = createAnnotationStore(dir)
    const failing = { ...notes, addMissing: vi.fn().mockRejectedValueOnce(new Error('disk full')).mockImplementation(notes.addMissing) }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const store = withAnnotations(createWorldStore(dir), failing)
      const loaded = (await store.load(doc.projectKey)) as WorldDoc
      expect((await notes.listStrict(doc.projectKey)).byItem[id]).toBeUndefined()
      await store.save(loaded)
      expect(texts((await notes.listStrict(doc.projectKey)).byItem[id])).toEqual(['legacy'])
      // A later launch, its own store, still shows it.
      const again = createAnnotationStore(dir)
      await withAnnotations(createWorldStore(dir), again).load(doc.projectKey)
      expect(texts((await again.listStrict(doc.projectKey)).byItem[id])).toEqual(['legacy'])
    } finally {
      warn.mockRestore()
    }
  }))

  it('is refused when they cannot move, and the snapshot keeps them for the next try', () => sandbox(async (dir) => {
    const { doc, id } = await legacyWorld(dir)
    const notes = createAnnotationStore(dir)
    const failing = { ...notes, addMissing: vi.fn().mockRejectedValue(new Error('disk full')) }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const store = withAnnotations(createWorldStore(dir), failing)
      const loaded = (await store.load(doc.projectKey)) as WorldDoc
      // DSN R12 (Opus R12 nit 1): refused with its own code, so the host tells the pane (NOTES_NOT_MOVED).
      await expect(store.save(loaded)).rejects.toMatchObject({ code: 'NOTES_NOT_MOVED' })
      const raw = (await createWorldStore(dir).load(doc.projectKey)) as WorldDoc
      expect(texts(raw.buildings.find((b) => b.id === id)?.claims)).toEqual(['legacy'])
      await withAnnotations(createWorldStore(dir), notes).save(loaded)
      expect(texts((await notes.listStrict(doc.projectKey)).byItem[id])).toEqual(['legacy'])
    } finally {
      warn.mockRestore()
    }
  }))
})

describe('DSN R11 (Codex R8 HIGH :1768, Opus R11 B2): a note of a compiled claim\'s shape', () => {
  it('is refused by the store, in its own words, and nothing is written', () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    await expect(store.add('p1', 'b1', seen)).rejects.toThrow(/what the compiler writes/)
    await expect(store.add('p1', 'b1', { ...seen, text: 'Its 3 linked tests passed', state: 'verified', evidence: [{ kind: 'test', ref: 't.spec.ts' }] })).resolves.toBeUndefined()
    expect(await answerAnnotationIntent(store, { op: 'add', id: nextAnnotationOp(), key: 'p1', itemId: 'b1', claim: seen })).toMatchObject({ ok: false })
    expect(texts((await store.listStrict('p1')).byItem.b1)).toEqual(['Its 3 linked tests passed'])
    // Malformed is still its own refusal.
    await expect(store.add('p1', 'b1', { text: 'x', state: 'observed', evidence: [] })).rejects.toThrow('annotation needs text, a state and evidence')
  }))

  it('is refused by the gateway before the store is asked', async () => {
    const annotate = vi.fn(async (_key: string, _id: string, _claim: Claim) => ({}) as WorldDoc)
    const client: WorldGatewayClient = { read: vi.fn(), hasWorld: vi.fn(async () => true), annotate } as unknown as WorldGatewayClient
    const transport = createWorldGatewayTransport(client, () => process.cwd(), async () => true)
    await expect(transport.callTool('world_annotate', { cwd: '/repos/app', id: 'b:auth', text: '  Seen in code ', evidence: [{ kind: 'file', ref: 'src/auth.ts' }] }))
      .rejects.toThrow(/what the compiler writes/)
    expect(annotate).not.toHaveBeenCalled()
    // With an excerpt it is a note: what was seen is said.
    await transport.callTool('world_annotate', { cwd: '/repos/app', id: 'b:auth', text: 'Seen in code', evidence: [{ kind: 'file', ref: 'src/auth.ts', excerpt: 'x' }] })
    expect(annotate).toHaveBeenCalledTimes(1)
  })
})

describe('DSN R11 (Codex R8 MED :459, Opus R11 I1): what the session tracks of its op ids', () => {
  it('one op id never settled keeps no later result tracked', async () => {
    const before = trackedAnnotationOps()
    nextAnnotationOp()
    for (let i = 0; i < 600; i++) await withAnnotationOp(async () => undefined)
    expect(trackedAnnotationOps()).toBeLessThanOrEqual(before + 1)
  })

  it('a commit whose read-back failed leaves its op in doubt, and later actions are not held behind it', () => sandbox(async (dir) => {
    const { deps, blind } = blindAfterWrite()
    const a = createAnnotationStore(dir, deps)
    const before = trackedAnnotationOps()
    await expect(withAnnotationOp((op) => a.add('project', 'part', agent('new'), { op }))).rejects.toMatchObject({ code: 'ENOSPC' })
    for (let i = 0; i < 600; i++) await withAnnotationOp(async () => undefined)
    expect(trackedAnnotationOps()).toBeLessThanOrEqual(before + 1)
    blind.clear()
    expect(texts((await createAnnotationStore(dir).listStrict('project')).byItem.part)).toEqual(['new'])
  }))

  it('holds at most 256 ops in doubt; one past it is answered from its file', () => sandbox(async (dir) => {
    const { deps, blind } = blindAfterWrite()
    const a = createAnnotationStore(dir, deps)
    const before = trackedAnnotationOps()
    const ops: string[] = []
    for (let i = 0; i < 300; i++) {
      const op = nextAnnotationOp()
      ops.push(op)
      await expect(a.add(`k${i}`, 'part', agent('new'), { op })).rejects.toMatchObject({ code: 'ENOSPC' })
    }
    expect(trackedAnnotationOps() - before).toBeLessThanOrEqual(256)
    blind.clear()
    const b = createAnnotationStore(dir)
    // The oldest, no longer held in doubt, and the newest, still held: each answered by its file.
    expect(await b.settleOp('k0', ops[0])).toBe('applied')
    expect(await b.settleOp('k299', ops[299])).toBe('applied')
  }), 120_000)
})

describe('DSN R11 (Codex R8 MED :1586, Opus R11 N2): an op whose note still shows', () => {
  it('answers applied after its mark aged out of the file\'s applied list', () => sandbox(async (dir) => {
    const store = createAnnotationStore(dir)
    const first = nextAnnotationOp()
    await store.add('p1', 'b1', agent('same'), { op: first })
    for (let i = 0; i < 512; i++) await store.add('p1', 'b2', agent('same'), { op: nextAnnotationOp() })
    expect(texts((await store.listStrict('p1')).byItem.b1)).toEqual(['same'])
    expect(await store.settleOp('p1', first)).toBe('applied')
    expect(await answerAnnotationIntent(store, { op: 'add', id: first, key: 'p1', itemId: 'b1', claim: agent('same') })).toMatchObject({ ok: true })
    expect(texts((await store.listStrict('p1')).byItem.b1)).toEqual(['same'])
  }), 120_000)
})

describe('DSN R11 (Codex R8 MED :1002, Opus R11 N3): an alias store made inside a transaction', () => {
  it('runs a call handed the transaction\'s handle in it, never in the queue behind it', () => sandbox(async (dir) => {
    const real = join(dir, 'real')
    const a = createAnnotationStore(real)
    await a.add('project', 'part', agent('held'))
    const alias = join(dir, 'alias')
    await symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const got = await a.transact('project', async (tx) => {
      const b = createAnnotationStore(alias)
      const blocked = new Promise<'blocked'>((r) => setTimeout(() => r('blocked'), 3000))
      return Promise.race([b.listStrict('project', undefined, tx).then((l) => texts(l.byItem.part)), blocked])
    })
    expect(got).toEqual(['held'])
  }), 30_000)
})

describe('DSN R11 (Opus R11 N1): a doubt reached by another spelling of its folder', () => {
  it.runIf(process.platform === 'win32' || process.platform === 'darwin')('is settled by the next transaction on its file', () => sandbox(async (dir) => {
    const { deps, blind } = blindAfterWrite()
    const a = createAnnotationStore(dir, deps)
    await expect(a.add('project', 'part', agent('new'), { op: nextAnnotationOp() })).rejects.toMatchObject({ code: 'ENOSPC' })
    blind.clear()
    const held = trackedAnnotationOps()
    const other = join(dirname(dir), basename(dir).toUpperCase())
    await createAnnotationStore(other).add('project', 'other', agent('later'))
    expect(trackedAnnotationOps()).toBeLessThan(held)
    expect(fileOf(dir, 'project')).not.toBe(fileOf(other, 'project'))
  }))
})
