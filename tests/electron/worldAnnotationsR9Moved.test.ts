// @vitest-environment node
// DSN R9, Codex round 6 Medium annotations.ts:471/:1240 and Opus R9 L4 (D9-4): a .moved sidecar that cannot be read is an
// error, never "empty". Adoption defers the alias rather than copying a note the sidecar hides.
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { adoptAnnotationAliases, createAnnotationStore } from '../../src/main/world/annotations'

const fault = vi.hoisted(() => ({ path: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    readFile: (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === fault.path) return Promise.reject(Object.assign(Error('locked'), { code: 'EBUSY' }))
      return fs.readFile(...args)
    }
  }
})

it('Codex R6 Medium :471/:1240, Opus L4 (D9-4): adoption defers an alias whose moved sidecar cannot be read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r9-moved-'))
  const store = createAnnotationStore(dir)
  try {
    await store.add('alias', 'before', { text: 'note', state: 'observed', evidence: [{ kind: 'person', ref: 'review' }] })
    await store.copyRenamed('alias', { before: 'after' })
    fault.path = join(dir, 'world', 'annotations', createHash('sha256').update('alias').digest('hex') + '.json.moved')
    let t = 0
    expect(await adoptAnnotationAliases(dir, 'target', ['alias'], { sleep: async () => {}, now: () => t })).toEqual([])
    fault.path = ''
    expect((await store.list('alias')).before).toBeUndefined()
    expect((await store.list('target')).before).toBeUndefined()
    // The alias was deferred, not dropped: once the sidecar reads again (and its back-off has passed), adoption carries the
    // visible note across.
    t = 61_000
    expect(await adoptAnnotationAliases(dir, 'target', ['alias'], { sleep: async () => {}, now: () => t })).toEqual(['alias'])
    expect((await store.list('target')).after?.map((c) => c.text)).toEqual(['note'])
  } finally {
    fault.path = ''
    await rm(dir, { recursive: true, force: true })
  }
})

it('Opus R9 L4 (D9-4): a list whose moved sidecar cannot be read fails after its retries rather than showing hidden notes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsn-r9-moved-'))
  const store = createAnnotationStore(dir, { sleep: async () => {} })
  try {
    await store.add('alias', 'before', { text: 'note', state: 'observed', evidence: [{ kind: 'person', ref: 'review' }] })
    await store.copyRenamed('alias', { before: 'after' })
    fault.path = join(dir, 'world', 'annotations', createHash('sha256').update('alias').digest('hex') + '.json.moved')
    await expect(store.listStrict('alias')).rejects.toMatchObject({ code: 'ANNOTATIONS_READ_FAILED' })
    // list, which shows nothing rather than failing, shows nothing: never the note the record hides.
    expect(await store.list('alias')).toEqual({})
  } finally {
    fault.path = ''
    await rm(dir, { recursive: true, force: true })
  }
})
