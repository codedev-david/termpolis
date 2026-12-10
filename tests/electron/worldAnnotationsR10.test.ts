// @vitest-environment node
// DSN R10: Codex's round 7 probes, each by name, as tests of what the ruling ("DSN R10", D10-1 to D10-9) says must hold.
// D10-3, D10-7 and D10-8's static halves are in worldAnnotationsR9Static.test.ts; D10-5's is in worldClient.test.ts.
import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ADOPT_PENDING_SUFFIX, adoptAnnotationAliases, createAnnotationStore, isCompiledClaim, mergeAnnotations,
  MAX_ANNOTATIONS_PER_ITEM, nextAnnotationOp, recordAdoptionIntent
} from '../../src/main/world/annotations'
import { createWorldStore } from '../../src/main/world/worldStore'
import { minimal } from '../renderer/world/helpers'
import type { Claim, WorldDoc } from '../../src/shared/world/types'

const claim = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'person', ref: 'review' }] })
const agent = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'transcriptStep', ref: 'session-1:4' }] })
const fileOf = (dir: string, key: string): string => join(dir, 'world', 'annotations', createHash('sha256').update(key).digest('hex') + '.json')
const file = (dir: string): string => fileOf(dir, 'project')
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r10-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const gate = (): { wait: Promise<void>, release: () => void } => {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  return { wait, release }
}
const later = (ms: number): Promise<'later'> => new Promise((r) => { setTimeout(() => r('later'), ms) })

/** An old key's note adopted into 'project', the adoption's record of keys left behind as a crash or a failed removal
 *  leaves it; then the note is evicted under the new key and its part renamed away, and adoption runs again. */
async function evictedThenReplayed(dir: string, firstDeps: Parameters<typeof adoptAnnotationAliases>[3], crash: boolean): Promise<Claim[] | undefined> {
  const a = createAnnotationStore(dir)
  await a.add('old', 'X', claim('resurrected'))
  expect(await recordAdoptionIntent(dir, 'project', ['old'])).toBe(true)
  const record = `${file(dir)}${ADOPT_PENDING_SUFFIX}`
  const text = await readFile(record, 'utf8')
  expect(await adoptAnnotationAliases(dir, 'project', ['old'], firstDeps)).toEqual(['old'])
  expect((await a.list('project')).X?.map((c) => c.text)).toEqual(['resurrected'])
  // A crash after the merged notes committed, before the record went: the record is still there.
  if (crash) await writeFile(record, text)
  for (let i = 0; i < MAX_ANNOTATIONS_PER_ITEM; i++) await a.add('project', 'X', claim('n' + i))
  expect((await a.list('project')).X?.map((c) => c.text)).not.toContain('resurrected')
  await a.copyRenamed('project', { X: 'Y' })
  await adoptAnnotationAliases(dir, 'project', ['old'])
  // The leftover record is gone once its op is found applied.
  expect(await access(record).then(() => true, () => false)).toBe(false)
  return (await a.list('project')).X
}

describe('DSN R10: Codex round 7 probes', () => {
  it('Codex R7 HIGH annotations.ts:1550 (D10-1): a crash before the adoption record is removed never brings an evicted note back', () => sandbox(async (dir) => {
    expect(await evictedThenReplayed(dir, {}, true)).toBeUndefined()
  }))

  it('Codex R7 HIGH annotations.ts:1550 (D10-1): an EPERM on the adoption record\'s removal never brings an evicted note back', () => sandbox(async (dir) => {
    const removals: string[] = []
    const deps = {
      removeFile: async (path: string, remove: () => Promise<void>) => {
        if (path.endsWith(ADOPT_PENDING_SUFFIX)) {
          removals.push(path)
          throw Object.assign(Error('held'), { code: 'EPERM' })
        }
        await remove()
      }
    }
    expect(await evictedThenReplayed(dir, deps, false)).toBeUndefined()
    // The removal went through the seam (D10-3: one primitive per file call), and failed there.
    expect(removals).toHaveLength(1)
  }))

  it('Codex R7 HIGH worldHost.ts:1348 (D10-2): a snapshot\'s agent notes are never shown: 21 on the snapshot, 20 in the store, 20 shown', () => {
    const notes = Array.from({ length: MAX_ANNOTATIONS_PER_ITEM + 1 }, (_, i) => agent('step ' + i))
    const seen: Claim = { text: 'Seen in code', state: 'observed', evidence: [{ kind: 'file', ref: 'src/a.ts:3' }] }
    const passed: Claim = { text: 'Its 2 linked tests passed (CI)', state: 'verified', evidence: [{ kind: 'test', ref: 'a.test.ts', excerpt: 'from CI' }] }
    const doc = {
      version: 1, projectKey: 'project', generatedAt: 1, layers: [], edges: [],
      buildings: [{ id: 'b1', name: 'B', layerId: 'l1', kind: 'module', members: [], claims: [seen, passed, ...notes, claim('person')] }]
    } as unknown as WorldDoc
    const merged = mergeAnnotations(doc, { b1: notes.slice(1) })
    // The compiled claims stay; every note comes from the store alone.
    expect(merged.buildings[0].claims).toEqual([seen, passed, ...notes.slice(1)])
    expect([seen, passed].every(isCompiledClaim)).toBe(true)
    // A note never passes for a compiled claim: test evidence on a note keeps no excerpt (cleanClaim).
    expect(isCompiledClaim({ ...passed, evidence: [{ kind: 'test', ref: 'a.test.ts' }] })).toBe(false)
    expect(isCompiledClaim(agent('Seen in code'))).toBe(false)
  })

  it('Codex R7 HIGH worldHost.ts:1348 (D10-2): 21 agent notes through the host, 20 kept by the store, and a reload shows exactly those 20', () => sandbox(async (dir) => {
    const { createWorldHost } = await import('../../src/main/world/worldHost')
    const { createWorldStore } = await import('../../src/main/world/worldStore')
    const doc = JSON.parse(await readFile('tests/shared/fixtures/world.min.json', 'utf8')) as WorldDoc
    await createWorldStore(dir).save(doc)
    const messages: Array<{ id?: number, ok?: boolean, result?: WorldDoc }> = []
    const host = createWorldHost((message) => { messages.push(message as typeof messages[number]) }, {
      createStore: () => createWorldStore(dir),
      createAnnotations: () => createAnnotationStore(dir)
    })
    await host.handle({ kind: 'init', userDataPath: dir })
    const id = doc.buildings[0].id
    for (let i = 0; i <= MAX_ANNOTATIONS_PER_ITEM; i++) {
      await host.handle({ kind: 'call', id: i + 1, fn: 'annotate', args: [doc.projectKey, id, agent('step ' + i), nextAnnotationOp()] })
      expect(messages.find((m) => m.id === i + 1)?.ok).toBe(true)
    }
    await host.handle({ kind: 'call', id: 100, fn: 'get', args: [doc.projectKey] })
    const shown = messages.find((m) => m.id === 100)?.result?.buildings.find((b) => b.id === id)?.claims.map((c) => c.text)
    expect(shown).toEqual(Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, i) => 'step ' + (i + 1)))
    // The snapshot holds no note: the store is their one source.
    const saved = await createWorldStore(dir).load(doc.projectKey)
    expect(saved?.buildings.find((b) => b.id === id)?.claims).toEqual([])
  }))

  it('Codex R7 HIGH worldHost.ts:1348 (D10-2): a legacy snapshot\'s notes move into the store once, older than its own, and are then left out of the snapshot', () => sandbox(async (dir) => {
    const { withAnnotations } = await import('../../src/main/world/annotations')
    const { createWorldStore } = await import('../../src/main/world/worldStore')
    const doc = JSON.parse(await readFile('tests/shared/fixtures/world.min.json', 'utf8')) as WorldDoc
    const id = doc.buildings[0].id
    const legacy = { ...doc, buildings: doc.buildings.map((b) => (b.id === id ? { ...b, claims: [agent('legacy'), claim('person in the file')] } : b)) }
    const raw = createWorldStore(dir)
    await raw.save(legacy)
    const a = createAnnotationStore(dir)
    await a.add(doc.projectKey, id, agent('stored'))
    const store = withAnnotations(createWorldStore(dir), a)
    const loaded = await store.load(doc.projectKey)
    expect((await a.listStrict(doc.projectKey)).byItem[id]?.map((c) => c.text)).toEqual(['legacy', 'stored'])
    expect((await a.listStrict(doc.projectKey)).migrated).toBe(true)
    await store.save(loaded as WorldDoc)
    expect((await raw.load(doc.projectKey))?.buildings.find((b) => b.id === id)?.claims).toEqual([])
  }))

  it('Codex R7 HIGH annotations.ts:415/:430 (D10-3): a rename retried after EBUSY never commits once the child transaction ended', () => sandbox(async (dir) => {
    const busy = gate()
    let armed = false
    const a = createAnnotationStore(dir, {
      rename: async (from: string, to: string, rename: (from: string, to: string) => Promise<void>) => {
        if (armed && to === file(dir)) {
          armed = false
          busy.release()
          throw Object.assign(Error('busy'), { code: 'EBUSY' })
        }
        await rename(from, to)
      }
    } as Parameters<typeof createAnnotationStore>[1])
    let escaped!: Promise<unknown>
    await a.transact('project', async (tx) => {
      await a.transact('project', async (child) => {
        armed = true
        escaped = a.add('project', 'item', claim('escaped'), { tx: child }).then(() => 'landed', (err: unknown) => err)
        await Promise.race([busy.wait, later(300)])
      }, tx)
      // The child ended; its add's retry comes after.
      expect(await escaped).toMatchObject({ code: 'TX_ENDED' })
    })
    expect((await a.list('project')).item).toBeUndefined()
  }))

  it('Codex R7 HIGH annotations.ts:1091/:1104/:1404 (D10-4): a design add its transaction ends without saving is never answered applied', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    // An op issued before it and still open keeps the watermark below it, so its own status is what answers.
    const open = nextAnnotationOp()
    const op = nextAnnotationOp()
    await a.transact('design:x', async (tx) => {
      await a.add('design:x', 'part', claim('never saved'), { op, tx })
    })
    expect(await a.settleOp('design:x', op).catch(() => 'refused')).toBe('refused')
    expect(await a.list('design:x')).toEqual({})
    expect(await a.settleOp('design:x', open)).toBe('refused')
  }))

  it('Codex R7 MED annotations.ts:1156 (D10-7): a world load and save handed a handle run on its chain, after a child transaction it made', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const world = createWorldStore(dir)
    const doc = (at: number): WorldDoc => ({ ...minimal(), projectKey: 'design:x', generatedAt: at })
    await world.save(doc(1))
    await a.transact('design:x', async (tx) => {
      const held = gate()
      const child = a.transact('design:x', async () => { await held.wait }, tx)
      await later(20)
      const saved = world.save(doc(2), { tx }).then(() => 'saved' as const)
      const loaded = world.load('design:x', { tx }).then((d) => d?.generatedAt)
      expect(await Promise.race([saved, loaded, later(150)])).toBe('later')
      held.release()
      await child
      expect(await saved).toBe('saved')
      // The load was handed the handle after the save, so it runs after it and reads what the save wrote.
      expect(await loaded).toBe(2)
      // Started together, a save and a load handed one handle run in the order they were made.
      const [, read] = await Promise.all([world.save(doc(3), { tx }), world.load('design:x', { tx })])
      expect(read?.generatedAt).toBe(3)
    })
    // A handle whose transaction ended runs neither.
    let ended!: Parameters<Parameters<typeof a.transact>[1]>[0]
    await a.transact('design:x', async (tx) => { ended = tx })
    await expect(world.save(doc(4), { tx: ended })).rejects.toMatchObject({ code: 'TX_ENDED' })
    await expect(world.load('design:x', { tx: ended })).rejects.toMatchObject({ code: 'TX_ENDED' })
    expect((await world.load('design:x'))?.generatedAt).toBe(3)
  }))

  it('Codex R7 MED annotations.ts:289 (D10-6): one folder by two spellings of its case shares one queue', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsn-r10-'))
    const other = join(dirname(dir), basename(dir).toUpperCase())
    try {
      // A file system that tells case apart has two folders here: nothing to share.
      if (!(await access(other).then(() => true, () => false))) return
      const a = createAnnotationStore(dir)
      const b = createAnnotationStore(other)
      const held = gate()
      const holding = a.transact('project', async () => { await held.wait })
      await later(20)
      const read = b.list('project').then(() => 'read' as const)
      expect(await Promise.race([read, later(150)])).toBe('later')
      held.release()
      await holding
      expect(await read).toBe('read')
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('Codex R7 MED annotations.ts:289 (D10-6): one folder reached through a link shares one queue, and a store\'s first calls keep their order', () => sandbox(async (dir) => {
    const real = join(dir, 'real')
    const link = join(dir, 'link')
    await createAnnotationStore(real).add('project', 'part', claim('first'))
    // A junction on Windows (no rights needed), a plain link elsewhere.
    await symlink(real, link, 'junction')
    const a = createAnnotationStore(real)
    const b = createAnnotationStore(link)
    const held = gate()
    const holding = a.transact('project', async () => { await held.wait })
    await later(20)
    const read = b.list('project').then(() => 'read' as const)
    expect(await Promise.race([read, later(150)])).toBe('later')
    held.release()
    await holding
    expect(await read).toBe('read')
    // A new store's calls, made at once before its folder's name is worked out, run in the order they were made.
    const again = join(dir, 'again')
    await symlink(real, again, 'junction')
    const c = createAnnotationStore(again)
    const order: string[] = []
    await Promise.all([
      c.add('project', 'part', claim('second')).then(() => order.push('add')),
      c.list('project').then((l) => order.push(`list ${l.part?.length}`)),
      c.add('project', 'part', claim('third')).then(() => order.push('add'))
    ])
    expect(order).toEqual(['add', 'list 2', 'add'])
    expect((await a.list('project')).part?.map((n) => n.text)).toEqual(['first', 'second', 'third'])
  }))

  it.runIf(process.platform === 'win32')('Codex R7 MED annotations.ts:289 (D10-6): a folder on a drive that is not there is named as given, and its read answers', async () => {
    let drive = ''
    for (const letter of 'ZYXWVUTSRQPONMLKJ') {
      if (!(await access(`${letter}:\\`).then(() => true, () => false))) {
        drive = letter
        break
      }
    }
    expect(drive).not.toBe('')
    const a = createAnnotationStore(`${drive}:\\nowhere`)
    await expect(a.listStrict('project')).resolves.toEqual({ byItem: {}, migrated: false })
  })

  it('Codex R7 LOW annotations.ts:781 (D10-8): an adoption caps a part by what shows under the new key, so notes copied away from it never evict an older key\'s note', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('old', 'X', claim('older'))
    for (let i = 0; i < MAX_ANNOTATIONS_PER_ITEM; i++) await a.add('project', 'X', claim('h' + i))
    // X's notes are copied to Y: kept under X in the file, hidden there by the record.
    await a.copyRenamed('project', { X: 'Y' })
    expect((await a.list('project')).X).toBeUndefined()
    // The older key is written down to adopt (the new key has a file of its own, so only a recorded key is taken).
    expect(await recordAdoptionIntent(dir, 'project', ['old'])).toBe(true)
    expect(await adoptAnnotationAliases(dir, 'project', ['old'])).toEqual(['old'])
    const shown = await a.list('project')
    expect(shown.X?.map((c) => c.text)).toEqual(['older'])
    expect(shown.Y?.map((c) => c.text)).toEqual(Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, i) => 'h' + i))
  }))
})
