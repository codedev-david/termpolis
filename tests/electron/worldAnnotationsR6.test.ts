// DSN R6: one writer, op ids and pending claims (signoff-decisions.md, "DSN R6" D6-0 to D6-6). Each Codex round 3 probe
// (designer-round3.test.ts :28 :50 :62 :78 :99) and the Opus R6-1 probe is a named test here.
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rename as fsRename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAnnotationStore, withAnnotations, type AnnotationStore } from '../../src/main/world/annotations'
import { createDesigner, DESIGN_SAVE_FAILED, DesignFailure, layoutPlacer } from '../../src/main/world/designer'
import { createWorldStore, WORLD_READ_FAILED, worldFileName, type WorldStore, type WorldStoreDeps } from '../../src/main/world/worldStore'
import { applyDesignPatch, emptyDesignDoc } from '../../src/shared/world/designPatch'
import type { Claim, WorldDoc } from '../../src/shared/world/types'

const KEY = 'design:probe'
const note = (n: number): Claim => ({ text: `note ${n}`, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })
const texts = (list: Claim[] | undefined): string[] => (list ?? []).map((c) => c.text)
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'designer-correctness-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const designFile = (): string => join(dir, 'world', worldFileName(KEY))
const annotationsFile = (): string => join(dir, 'world', 'annotations', `${createHash('sha256').update(KEY).digest('hex')}.json`)
const design = (generatedAt = 1): WorldDoc => applyDesignPatch(emptyDesignDoc(KEY, generatedAt), [
  { op: 'addDistrict', id: 'core', name: 'Core' },
  { op: 'addBuilding', id: 'api', districtId: 'core', name: 'Orders API' }
], layoutPlacer).doc
const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined)

/** A world store whose rename of the design file runs `hook` first (the design save's last step). */
const hooked = (hook: (from: string, to: string) => Promise<void>): WorldStoreDeps => ({
  rename: async (from, to) => {
    if (String(to) === designFile()) await hook(String(from), String(to))
    return fsRename(from, to)
  }
})

const designerOn = (store: WorldStore, annotations: AnnotationStore) => createDesigner({
  store, annotations, registry: {} as never, exec: {} as never, execDeps: {} as never, agent: () => 'claude',
  runEnv: async () => ({ env: {} }), designsDir: dir, newId: () => 'probe'
})

/** A fresh process's view: new stores on the same folder, nothing kept in memory. */
const restarted = (): { store: WorldStore; annotations: AnnotationStore } => {
  const annotations = createAnnotationStore(dir)
  return { store: withAnnotations(createWorldStore(dir), annotations), annotations }
}
const apiNotes = async (): Promise<string[]> => {
  const doc = (await restarted().store.load(KEY)) as WorldDoc
  return texts(doc.buildings.find((b) => b.id === 'api')!.claims)
}

describe('DSN R6, Codex round 3 probes', () => {
  it('Codex R3 :28: a writer paused just before its rename never lands over a save acknowledged after it (one writer, one queue)', async () => {
    const plain = createAnnotationStore(dir)
    await withAnnotations(createWorldStore(dir), plain).save(design(1))
    let bDone!: () => void
    const bFinished = new Promise<void>((r) => { bDone = r })
    let entered!: () => void
    const inRename = new Promise<void>((r) => { entered = r })
    // A: its design save stops at the rename, after every check, until B's save is acknowledged (or half a second).
    const aAnn = createAnnotationStore(dir)
    const a = withAnnotations(createWorldStore(dir, hooked(async () => {
      entered()
      await Promise.race([bFinished, sleep(500)])
    })), aAnn)
    // B: a writer whose clock is a minute ahead, so a lock A holds looks abandoned to it.
    const bAnn = createAnnotationStore(dir, { now: () => Date.now() + 60_000 })
    const b = withAnnotations(createWorldStore(dir, { now: () => Date.now() + 60_000 }), bAnn)
    const aSaved = a.save(design(1000))
    await inRename
    const bSaved = b.save(design(2000)).then(() => 'acknowledged', () => 'failed').finally(bDone)
    await aSaved
    expect(await bSaved).toBe('acknowledged')
    // B was acknowledged, so its save is what the disk holds: A's paused rename never lands over it.
    expect((JSON.parse(await readFile(designFile(), 'utf8')) as WorldDoc).generatedAt).toBe(2000)
  })

  it('Codex R3 :50: a claim stored in a transaction whose design save never records it is not shown after a restart', async () => {
    const a = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), a)
    await store.save(design())
    await store.transact!(KEY, async () => {
      await a.add(KEY, 'api', note(1))
    })
    expect(await apiNotes()).not.toContain('note 1')
  })

  it('Codex R3 :50 (crash): a process killed after the claim write and before the design save shows nothing of it on restart, and the next write rolls it back', async () => {
    const a = createAnnotationStore(dir)
    let atCrash = ''
    const store = withAnnotations(createWorldStore(dir, hooked(async () => {
      // The process dies here: the disk keeps what it holds at this moment.
      atCrash = await readFile(annotationsFile(), 'utf8')
      throw Object.assign(new Error('killed'), { code: 'EIO' })
    })), a)
    await withAnnotations(createWorldStore(dir), createAnnotationStore(dir)).save(design())
    const designer = designerOn(store, a)
    await expect(designer.annotate(KEY, 'api', note(1))).rejects.toBeInstanceOf(DesignFailure)
    // As the disk was when the process died: the claim stored, the design not saved.
    await writeFile(annotationsFile(), atCrash, 'utf8')
    expect(await apiNotes()).not.toContain('note 1')
    // The next transaction (or start-up) rolls it back for good.
    const next = restarted()
    await next.store.save((await next.store.load(KEY)) as WorldDoc)
    expect(JSON.stringify(JSON.parse(await readFile(annotationsFile(), 'utf8')))).not.toContain('note 1')
  })

  it('Codex R3 :62: a 21st note whose design save fails puts back the note the cap took (20 notes, note 0 kept, note 20 gone)', async () => {
    quiet()
    const a = createAnnotationStore(dir)
    let fail = false
    const store = withAnnotations(createWorldStore(dir, hooked(async () => {
      if (fail) throw Object.assign(new Error('disk'), { code: 'EIO' })
    })), a)
    await store.save(design())
    for (let n = 0; n < 20; n++) await a.add(KEY, 'api', note(n))
    fail = true
    const err = await designerOn(store, a).annotate(KEY, 'api', note(20)).then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(DesignFailure)
    expect((err as Error).message).toBe(DESIGN_SAVE_FAILED)
    const shown = await apiNotes()
    expect(shown).toHaveLength(20)
    expect(shown).toContain('note 0')
    expect(shown).not.toContain('note 20')
  })

  it('Codex R3 :78: a failed annotate takes back only its own op; the same note acknowledged by another writer meanwhile stays', async () => {
    quiet()
    let bDone!: () => void
    const bFinished = new Promise<void>((r) => { bDone = r })
    let first = true
    let entered!: () => void
    const inRename = new Promise<void>((r) => { entered = r })
    const a = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir, hooked(async () => {
      if (first) {
        first = false
        entered()
        await Promise.race([bFinished, sleep(500)])
        throw Object.assign(new Error('disk'), { code: 'EIO' })
      }
    })), a)
    await withAnnotations(createWorldStore(dir), createAnnotationStore(dir)).save(design())
    const annotate = designerOn(store, a).annotate(KEY, 'api', note(7)).then(() => 'ok', () => 'failed')
    await inRename
    // Another writer (a clock a minute ahead: A's lock looks abandoned to it) adds the very same note, acknowledged.
    const b = createAnnotationStore(dir, { now: () => Date.now() + 60_000 })
    const bAdded = b.add(KEY, 'api', note(7)).then(() => 'acknowledged', () => 'failed').finally(bDone)
    expect(await annotate).toBe('failed')
    expect(await bAdded).toBe('acknowledged')
    expect(await apiNotes()).toEqual(['note 7'])
  })

  it('Codex R3 :99 (by design, D6-5): a plain load of a malformed project world moves it aside, as a derived world; a design never is', async () => {
    quiet()
    const store = createWorldStore(dir)
    const projectFile = join(dir, 'world', worldFileName('C:/repo'))
    await store.save({ ...design(), projectKey: 'C:/repo' })
    await writeFile(projectFile, '{not json', 'utf8')
    expect(await store.load('C:/repo')).toBeNull()
    expect((await readdir(join(dir, 'world'))).some((f) => f.includes('.bad'))).toBe(true)
    await store.save(design())
    await writeFile(designFile(), '{not json', 'utf8')
    await expect(createWorldStore(dir).load(KEY)).rejects.toMatchObject({ code: 'WORLD_READ_FAILED' })
    expect(await readFile(designFile(), 'utf8')).toBe('{not json')
  })
})

describe('DSN R6, Opus R6-1: a write on a design that does not read fails with the read words and moves nothing', () => {
  for (const text of ['{not json', '{"hello":1}']) {
    it(`annotate, propose and a save's transaction on a design holding ${text} answer WORLD_READ_FAILED and leave the file as it is (Opus R6-1)`, async () => {
      quiet()
      await withAnnotations(createWorldStore(dir), createAnnotationStore(dir)).save(design())
      await writeFile(designFile(), text, 'utf8')
      const { store, annotations } = restarted()
      const designer = designerOn(store, annotations)
      const words = async (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: Error) => e.message)
      expect(await words(designer.annotate(KEY, 'api', note(1)))).toBe(WORLD_READ_FAILED)
      expect(await words(designer.propose({ key: KEY }, [{ op: 'rename', id: 'api', name: 'Renamed' }]))).toBe(WORLD_READ_FAILED)
      await expect(store.transact!(KEY, async () => 'ran')).rejects.toMatchObject({ code: 'WORLD_READ_FAILED' })
      expect(await readFile(designFile(), 'utf8')).toBe(text)
      expect((await readdir(join(dir, 'world'))).filter((f) => f.includes('.bad'))).toEqual([])
      await expect(readFile(annotationsFile(), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    })
  }
})

describe('DSN R6, D6-2 and D6-3: op ids and pending claims', () => {
  it('a rollback by op id restores the replaced service names, not a snapshot', async () => {
    quiet()
    const a = createAnnotationStore(dir)
    let fail = false
    const store = withAnnotations(createWorldStore(dir, hooked(async () => {
      if (fail) throw Object.assign(new Error('disk'), { code: 'EIO' })
    })), a)
    await store.save(design())
    const designer = designerOn(store, a)
    const names = (list: string[]): Claim => ({ text: `Runtime names: ${list.join(', ')}`, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })
    await designer.annotate(KEY, 'api', names(['orders']))
    fail = true
    await expect(designer.annotate(KEY, 'api', names(['billing']))).rejects.toBeInstanceOf(DesignFailure)
    const doc = (await restarted().store.load(KEY)) as WorldDoc
    expect(doc.runtimeNames.api).toEqual(['orders'])
  })

  it('a pending claim whose op the design records is finalized at the next transaction, and shown before it', async () => {
    const a = createAnnotationStore(dir)
    let atCrash = ''
    let crash = false
    const store = withAnnotations(createWorldStore(dir), a)
    await store.save(design())
    // The process dies just after the design's rename, before the claim is finalized.
    const orig = a.transact.bind(a)
    const spy = { ...a, transact: <T>(key: string, work: Parameters<AnnotationStore['transact']>[1]) => orig(key, async (tx) => {
      const out = await work(tx) as T
      if (crash) atCrash = await readFile(annotationsFile(), 'utf8')
      return out
    }) } as AnnotationStore
    const crashing = withAnnotations(createWorldStore(dir), spy)
    crash = true
    await designerOn(crashing, spy).annotate(KEY, 'api', note(3))
    expect(atCrash).toContain('#pending')
    await writeFile(annotationsFile(), atCrash, 'utf8')
    expect(await apiNotes()).toEqual(['note 3'])
    const next = restarted()
    await next.annotations.recover()
    const file = await readFile(annotationsFile(), 'utf8')
    expect(file).not.toContain('#pending')
    expect(await apiNotes()).toEqual(['note 3'])
  })

  it('start-up recovery rolls back a pending claim whose op the design does not record, restoring what it evicted', async () => {
    const a = createAnnotationStore(dir)
    const store = withAnnotations(createWorldStore(dir), a)
    await store.save(design())
    for (let n = 0; n < 20; n++) await a.add(KEY, 'api', note(n))
    let atCrash = ''
    await store.transact!(KEY, async () => {
      await a.add(KEY, 'api', note(20))
      atCrash = await readFile(annotationsFile(), 'utf8')
    })
    await writeFile(annotationsFile(), atCrash, 'utf8')
    const shown = await apiNotes()
    expect(shown).toContain('note 0')
    expect(shown).not.toContain('note 20')
    await restarted().annotations.recover()
    const after = await readFile(annotationsFile(), 'utf8')
    expect(after).not.toContain('#pending')
    expect(after).not.toContain('note 20')
    expect(await apiNotes()).toEqual(Array.from({ length: 20 }, (_, n) => `note ${n}`))
  })
})
