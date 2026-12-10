// @vitest-environment node
// DSN R9: Codex's round 6 probes (dsn6.test.ts, all ten; the eleventh, the .moved read, is worldAnnotationsR9Moved.test.ts)
// and Opus R9's findings, each by name, as tests of what the convergence ruling ("DSN R9", D9-1 to D9-7) says must hold.
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerAnnotationIntent, createAnnotationStore, MAX_ANNOTATIONS_PER_ITEM, nextAnnotationOp, trackedAnnotationOps } from '../../src/main/world/annotations'
import type { Claim } from '../../src/shared/world/types'

const claim = (text: string): Claim => ({ text, state: 'observed', evidence: [{ kind: 'person', ref: 'review' }] })
const file = (dir: string): string => join(dir, 'world', 'annotations', createHash('sha256').update('project').digest('hex') + '.json')
const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r9-'))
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

describe('DSN R9: Codex round 6 probes', () => {
  it('Codex R6 High :1095 (D9-1): a failed moved-record write cannot leave a failed add marked applied and hidden', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('project', 'from', claim('note'))
    // Another part's copy keeps the record listing something once the re-add takes 'note' off it, so the re-add writes the
    // record (one listing nothing is removed instead: worldAnnotationsR7, 'removes the record once it holds nothing').
    await a.add('project', 'other', claim('kept'))
    await a.copyRenamed('project', { from: 'to', other: 'elsewhere' })
    const originals = Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, i) => 'original-' + i)
    for (const text of originals) await a.add('project', 'from', claim(text))
    // The record of moved notes cannot be written: the add that would show the note again fails before its commit.
    const fault = createAnnotationStore(dir, {
      writeFileAtomic: async (path, text, write) => {
        if (path.endsWith('.moved')) throw Object.assign(Error('disk full'), { code: 'ENOSPC' })
        await write(path, text)
      }
    })
    const intent = { op: 'add', id: nextAnnotationOp(), key: 'project', itemId: 'from', claim: claim('note') }
    const answer = await answerAnnotationIntent(fault, intent)
    const status = await a.settleOp('project', intent.id)
    const visible = (await a.list('project')).from?.map((c) => c.text)
    expect({ answer: answer.ok, status, visible }).toEqual({ answer: false, status: 'refused', visible: originals })
  }))

  it('Codex R6 Medium :804 (D9-4): a reader spanning copy finalization sees the note exactly once', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('project', 'from', claim('note'))
    const pending = gate(); const commit = gate(); const rereading = gate(); const resume = gate()
    const writer = createAnnotationStore(dir, {
      writeFileAtomic: async (path, text, write) => {
        await write(path, text)
        const parsed = JSON.parse(text)
        if (parsed['#staged'] || parsed['#pending']?.length) {
          pending.release()
          await commit.wait
        }
      }
    })
    let reads = 0
    const reader = createAnnotationStore(dir, {
      readFile: async (path, encoding) => {
        if (path === file(dir) && ++reads === 2) {
          rereading.release()
          await resume.wait
        }
        return readFile(path, encoding)
      }
    })
    const copy = writer.copyRenamed('project', { from: 'to' })
    await pending.wait
    const list = reader.listStrict('project')
    // Under D9-4 the reader queues behind the copy, so it never reaches a second read mid-copy: let the copy finish then.
    await Promise.race([rereading.wait, new Promise((r) => { setTimeout(r, 200) })])
    commit.release()
    try { await copy } finally { resume.release() }
    const { byItem } = await list
    expect(Object.values(byItem).flat().map((c) => c.text)).toEqual(['note'])
  }))

  it('Codex R6 (D8-3 carry): a rename back into a full destination cannot evict a visible claim', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    await a.add('project', 'target', claim('returning'))
    await a.copyRenamed('project', { target: 'source' })
    const originals = Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, i) => 'original-' + i)
    for (const text of originals) await a.add('project', 'target', claim(text))
    await a.copyRenamed('project', { source: 'target' })
    expect((await a.list('project')).target.map((c) => c.text)).toEqual(originals)
  }))

  it('Codex R6 High :183/:880 (D9-2): a delayed intent remains fenced after the refusal history rotates', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const delayed = nextAnnotationOp()
    expect(await a.settleOp('project', delayed)).toBe('refused')
    const before = trackedAnnotationOps()
    for (let i = 0; i < 10_000; i++) await a.settleOp('project', nextAnnotationOp())
    // Bounded: the refusals compact into the watermark, and none of them expires.
    expect(trackedAnnotationOps()).toBeLessThanOrEqual(before)
    expect(await answerAnnotationIntent(a, { op: 'add', id: delayed, key: 'project', itemId: 'part', claim: claim('late') })).toMatchObject({ ok: false })
    expect((await a.list('project')).part).toBeUndefined()
  }), 60_000)

  it('Codex R6 High :989/:825 (D9-3a): an escaped child cannot write after its own transaction ends while the root remains open', () => sandbox(async (dir) => {
    const paused = gate(); const resume = gate(); const rootDone = gate(); const childDone = gate()
    let hold = false
    const a = createAnnotationStore(dir, {
      readFile: async (path, encoding) => {
        if (hold && path === file(dir)) {
          hold = false
          paused.release()
          await resume.wait
        }
        return readFile(path, encoding)
      }
    })
    let escaped!: Promise<unknown>
    const root = a.transact('project', async (tx) => {
      await a.transact('project', async (child) => {
        hold = true
        escaped = a.add('project', 'item', claim('escaped'), { tx: child }).catch((err: unknown) => err)
        await Promise.race([paused.wait, new Promise((r) => { setTimeout(r, 200) })])
      }, tx)
      resume.release()
      childDone.release()
      await rootDone.wait
    })
    try {
      // The escaped add is made inside the child: it exists once the child ended.
      await childDone.wait
      expect(await escaped).toMatchObject({ code: 'TX_ENDED' })
    } finally {
      rootDone.release()
      await root
    }
    // A read is a snapshot in the queue (D9-4), so it is taken once the root ended: the escaped note is not there.
    expect((await a.list('project')).item).toBeUndefined()
  }))

  it('Codex R6 Medium worldHost.ts:1293 (D9-6): a committed project note appears on the next load after the world snapshot save fails', () => sandbox(async (dir) => {
    const { createWorldHost } = await import('../../src/main/world/worldHost')
    const { createWorldStore } = await import('../../src/main/world/worldStore')
    const doc = JSON.parse(await readFile('tests/shared/fixtures/world.min.json', 'utf8'))
    const raw = createWorldStore(dir)
    await raw.save(doc)
    const messages: Array<{ id?: number, ok?: boolean, result?: typeof doc }> = []
    const host = createWorldHost((message) => { messages.push(message as typeof messages[number]) }, {
      createStore: () => ({ ...raw, save: async () => { throw Error('snapshot save interrupted') } }),
      createAnnotations: () => createAnnotationStore(dir)
    })
    await host.handle({ kind: 'init', userDataPath: dir })
    await host.handle({ kind: 'call', id: 1, fn: 'annotate', args: [doc.projectKey, doc.buildings[0].id, claim('durable'), nextAnnotationOp()] })
    expect(messages.find((message) => message.id === 1)?.ok).toBe(true)
    await host.handle({ kind: 'call', id: 2, fn: 'get', args: [doc.projectKey] })
    const reloaded = messages.find((message) => message.id === 2)?.result
    expect(reloaded.buildings[0].claims.map((c: Claim) => c.text)).toContain('durable')
  }))

  it('Codex R6 Medium worldAdoption.ts:63/:87 (D9-6): a restart after moving a lowercased alias registry entry still adopts its notes', () => sandbox(async (dir) => {
    const { adoptWorldAliases } = await import('../../src/main/world/worldAdoption')
    const { adoptAnnotationAliases } = await import('../../src/main/world/annotations')
    const source = { kind: 'folder' as const, root: '/Work/Project' }
    const entries = new Map([['alias', { key: 'alias', source, title: 'Project' }]])
    const notes = createAnnotationStore(dir)
    await notes.add('alias', 'part', claim('old note'))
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
    expect((await adoptWorldAliases('project', ['alias'], deps)).aliases).toEqual(['alias'])
    // Main dies here, before index.ts calls adoptAnnotationAliases.
    const reopened = await adoptWorldAliases('project', ['alias'], deps)
    await adoptAnnotationAliases(dir, 'project', reopened.aliases)
    expect((await notes.list('project')).part?.map((c) => c.text)).toEqual(['old note'])
  }))

  it('Codex R6 Medium :1003 (D9-5): a hidden runtime claim cannot block migration of a visible runtime claim', () => sandbox(async (dir) => {
    const { runtimeText } = await import('../../src/shared/world/runtimeNames')
    const a = createAnnotationStore(dir)
    const old = claim(runtimeText(['old']))
    const newer = claim(runtimeText(['new']))
    await a.add('project', 'part', old)
    await a.copyRenamed('project', { part: 'other' })
    await a.addMissing('project', { part: [newer] })
    expect((await a.list('project')).part).toEqual([newer])
  }))

  it('Codex R6 Medium :1064 (D9-3b): a read through a transaction handle starts after an earlier write on the handle', () => sandbox(async (dir) => {
    const a = createAnnotationStore(dir)
    const started = gate(); const finish = gate()
    await a.transact('project', async (tx) => {
      let state = 'before'
      const write = a.transact('project', async () => {
        started.release()
        await finish.wait
        state = 'after'
      }, tx)
      await started.wait
      const read = a.reading('project', async () => state, tx)
      finish.release()
      await write
      expect(await read).toBe('after')
    })
  }))

  it('Codex R6 High :1526 (D9-3c): an escaped design save cannot overwrite the next transaction after the root ends', () => sandbox(async (dir) => {
    const { withAnnotations } = await import('../../src/main/world/annotations')
    const { createWorldStore } = await import('../../src/main/world/worldStore')
    const doc = JSON.parse(await readFile('tests/shared/fixtures/world.min.json', 'utf8'))
    doc.projectKey = 'design:probe'
    const raw = createWorldStore(dir)
    await raw.save(doc)
    const starting = gate(); const resume = gate()
    const older = doc.generatedAt + 1
    const newer = older + 1
    const wrapped = withAnnotations({
      ...raw,
      save: async (candidate, opts) => {
        if (candidate.generatedAt === older) {
          starting.release()
          await resume.wait
        }
        await raw.save(candidate, opts)
      }
    }, createAnnotationStore(dir))
    let escaped!: Promise<unknown>
    await wrapped.transact!(doc.projectKey, async (tx) => {
      escaped = wrapped.save({ ...doc, generatedAt: older }, { tx }).catch((err: unknown) => err)
      await starting.wait
    })
    try {
      await wrapped.save({ ...doc, generatedAt: newer })
    } finally {
      resume.release()
      await escaped
    }
    expect((await raw.load(doc.projectKey))?.generatedAt).toBe(newer)
  }))
})
