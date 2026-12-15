// Privacy audit B3: removing a world deletes what Termpolis stored for it, and nothing outside <userData>/world.
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetWorldData } from '../../src/main/world/forgetWorld'
import { worldFileName } from '../../src/main/world/worldStore'

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false)
const notesOf = (key: string): string => `${createHash('sha256').update(key).digest('hex')}.json`
const STAMP = '2026-12-15T10-00-00-000Z'

let ud: string
let world: string
beforeEach(async () => {
  ud = await mkdtemp(join(tmpdir(), 'tp-forget-'))
  world = join(ud, 'world')
  await mkdir(join(world, 'annotations'), { recursive: true })
  await mkdir(join(world, 'label-cache'), { recursive: true })
})
afterEach(async () => {
  await rm(ud, { recursive: true, force: true })
})

async function put(p: string, text = '{}'): Promise<string> {
  await mkdir(join(p, '..'), { recursive: true })
  await writeFile(p, text)
  return p
}

describe('forgetWorldData (privacy audit B3)', () => {
  it('deletes the map, its stage cache, their broken copies and the notes of a folder world, and nothing else', async () => {
    const key = 'c:/work/shop'
    const other = 'c:/work/other'
    const name = worldFileName(key)
    const project = await mkdtemp(join(tmpdir(), 'tp-forget-project-'))
    try {
      const own = [
        await put(join(world, name)),
        await put(join(world, `${name}.stages.json`)),
        await put(join(world, `${name}.bad`)),
        await put(join(world, `${name}.${STAMP}-1.bad`)),
        await put(join(world, `${name}.stages.json.${STAMP}-2.bad`)),
        await put(join(world, 'annotations', notesOf(key))),
        await put(join(world, 'annotations', `${notesOf(key)}.moved`)),
        await put(join(world, 'annotations', `${notesOf(key)}.${STAMP}-1.bad`)),
      ]
      const kept = [
        await put(join(world, worldFileName(other))),
        await put(join(world, 'annotations', notesOf(other))),
        await put(join(world, 'label-cache', 'ab12.json')),
        await put(join(world, 'sources.json')),
        // A name that only starts like this world's map is another file, not one of its backups.
        await put(join(world, `${name}.x.json`)),
        await put(join(project, 'README.md')),
      ]
      await forgetWorldData(ud, key, { kind: 'folder', root: project }, [{ key: other, source: { kind: 'folder', root: 'c:/work/other' } }])
      for (const p of own) expect(await exists(p), p).toBe(false)
      for (const p of kept) expect(await exists(p), p).toBe(true)
    } finally {
      await rm(project, { recursive: true, force: true })
    }
  })

  it('deletes the clone of a cloned repository and the working folder of a design', async () => {
    const clone = join(world, 'repos', 'abcdef0123456789')
    await put(join(clone, 'src', 'a.ts'), 'x')
    const otherClone = await put(join(world, 'repos', '0000000000000000', 'b.ts'), 'y')
    await forgetWorldData(ud, 'git-key', { kind: 'git', url: 'https://example.com/r.git', root: clone }, [])
    expect(await exists(clone)).toBe(false)
    expect(await exists(otherClone)).toBe(true)

    const design = await put(join(world, worldFileName('design:d1')))
    const work = await put(join(world, 'designs', 'd1', 'draft.json'))
    const otherWork = await put(join(world, 'designs', 'd2', 'draft.json'))
    await forgetWorldData(ud, 'design:d1', { kind: 'design', id: 'd1', title: 'Shop' }, [])
    expect(await exists(design)).toBe(false)
    expect(await exists(join(world, 'designs', 'd1'))).toBe(false)
    expect(await exists(work)).toBe(false)
    expect(await exists(otherWork)).toBe(true)
  })

  it('never deletes a clone folder that is not strictly inside world/repos: skipped and logged (review of B3)', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'tp-forget-outside-'))
    try {
      const file = await put(join(outside, 'keep.txt'), 'k')
      const cache = await put(join(world, 'label-cache', 'ab12.json'))
      const notes = await put(join(world, 'annotations', notesOf('other')))
      const design = await put(join(world, 'designs', 'd1', 'draft.json'))
      const roots = [outside, ud, world, join(world, 'repos'), join(world, 'label-cache'), join(world, 'annotations'), join(world, 'designs', 'd1'),
        join(world, '..', 'elsewhere'), join(world, 'repos', '..', 'label-cache'), join(world, 'designs', '..', '..', 'x')]
      for (const root of roots) {
        const log = vi.fn()
        const rmSpy = vi.fn(async () => undefined)
        await forgetWorldData(ud, 'k1', { kind: 'git', url: 'https://example.com/r.git', root }, [], { log, rm: rmSpy })
        expect(log, root).toHaveBeenCalledWith(expect.stringContaining('skipped deleting the clone of k1'))
        expect(rmSpy, root).not.toHaveBeenCalledWith(root, expect.anything())
      }
      for (const p of [file, cache, notes, design]) expect(await exists(p), p).toBe(true)
      expect(await exists(world)).toBe(true)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('never deletes a design folder whose id is not a plain name or does not match its key: skipped and logged (review of B3)', async () => {
    const shared = [
      await put(join(world, 'designs', 'd1', 'draft.json')),
      await put(join(world, 'repos', 'abc', 'a.ts')),
      await put(join(world, 'annotations', notesOf('other'))),
      await put(join(world, 'label-cache', 'ab12.json')),
    ]
    const cases: [string, string][] = [['design:', ''], ['design:.', '.'], ['design:..', '..'], ['design:../repos', '../repos'],
      ['design:../annotations', '../annotations'], ['design:../../escape', '../../escape'], ['design:a/b', 'a/b'], ['design:a.b', 'a.b'],
      ['design:d2', 'd1'], ['c:/work/shop', 'd1']]
    for (const [key, id] of cases) {
      const log = vi.fn()
      const rmSpy = vi.fn(async () => undefined)
      await forgetWorldData(ud, key, { kind: 'design', id, title: 't' }, [], { log, rm: rmSpy })
      expect(log, key).toHaveBeenCalledWith(expect.stringContaining('skipped deleting the design'))
      // Only this world's own files go: one directly in world (its map) or in annotations (its notes), never a shared folder.
      for (const [p] of rmSpy.mock.calls as unknown as [string][]) {
        const parent = dirname(p)
        expect(parent === world ? !['designs', 'repos', 'label-cache', 'annotations'].includes(basename(p)) : parent === join(world, 'annotations'), `${key}: ${p}`).toBe(true)
      }
    }
    for (const p of shared) expect(await exists(p), p).toBe(true)
  })

  it('keeps a map file another registered world maps to, and a clone or design another world uses (review of B3)', async () => {
    // worldFileName maps lossily: these two keys share one map file.
    const a = 'c:/a b'
    const b = 'c:/a_b'
    expect(worldFileName(a)).toBe(worldFileName(b))
    const map = await put(join(world, worldFileName(a)))
    const stages = await put(join(world, `${worldFileName(a)}.stages.json`))
    const notesA = await put(join(world, 'annotations', notesOf(a)))
    const log = vi.fn()
    await forgetWorldData(ud, a, { kind: 'folder', root: 'c:/a b' }, [{ key: a, source: { kind: 'folder', root: 'c:/a b' } }, { key: b, source: { kind: 'folder', root: 'c:/a_b' } }], { log })
    expect(await exists(map)).toBe(true)
    expect(await exists(stages)).toBe(true)
    expect(await exists(notesA)).toBe(false)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('another world in the list maps to the same file'))
    // With the other world gone too, the map goes (an entry whose key names no map file shares none).
    await forgetWorldData(ud, a, undefined, [{ key: a, source: { kind: 'folder', root: 'c:/a b' } }, { key: '..', source: { kind: 'folder', root: 'c:/z' } }])
    expect(await exists(map)).toBe(false)

    const clone = join(world, 'repos', 'abc')
    await put(join(clone, 'a.ts'))
    const git = { kind: 'git' as const, url: 'https://example.com/r.git', root: clone }
    await forgetWorldData(ud, 'g1', git, [{ key: 'g2', source: { ...git, ref: 'main' } }], { log })
    expect(await exists(clone)).toBe(true)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('kept the clone of g1'))
    await put(join(world, 'designs', 'd1', 'draft.json'))
    await forgetWorldData(ud, 'design:d1', { kind: 'design', id: 'd1', title: 't' }, [{ key: 'design:d1', source: { kind: 'design', id: 'd1', title: 't' } }, { key: 'x', source: { kind: 'design', id: 'd1', title: 'copy' } }], { log })
    expect(await exists(join(world, 'designs', 'd1'))).toBe(true)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('kept the design of design:d1'))
  })

  it('logs with console.warn by default', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await forgetWorldData(ud, 'k1', { kind: 'git', url: 'https://example.com/r.git', root: world }, [])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped deleting the clone of k1'))
    } finally {
      warn.mockRestore()
    }
  })

  it('never follows a link inside the world folder out of it (checked on the real path)', async () => {
    const clone = join(world, 'repos', 'linked')
    const rmSpy = vi.fn(async () => undefined)
    const realpath = vi.fn(async (p: string) => (p === clone ? join(ud, '..', 'victim') : p))
    await expect(
      forgetWorldData(ud, 'k2', { kind: 'git', url: 'https://example.com/r.git', root: clone }, [], { realpath, rm: rmSpy })
    ).rejects.toThrow(/outside the world folder/)
    expect(rmSpy).not.toHaveBeenCalledWith(clone, expect.anything())
    // The map and notes paths, which do not resolve outside, were still removed.
    expect(rmSpy).toHaveBeenCalledWith(join(world, worldFileName('k2')), { recursive: true, force: true, maxRetries: 3 })
  })

  it('tries every path when one cannot be deleted, then reports the ones that failed', async () => {
    const key = 'k3'
    const map = await put(join(world, worldFileName(key)))
    const notes = await put(join(world, 'annotations', notesOf(key)))
    const real = (p: string, o: { recursive: boolean; force: boolean; maxRetries: number }): Promise<void> => rm(p, o)
    const rmSeam = vi.fn(async (p: string, o: { recursive: boolean; force: boolean; maxRetries: number }) => {
      if (p === map) throw new Error('EBUSY: held')
      await real(p, o)
    })
    await expect(forgetWorldData(ud, key, undefined, [], { rm: rmSeam })).rejects.toThrow(/EBUSY: held/)
    expect(await exists(map)).toBe(true)
    expect(await exists(notes)).toBe(false)
    const failure = vi.fn(async () => {
      throw 'plain'
    })
    await expect(forgetWorldData(ud, key, undefined, [], { rm: failure })).rejects.toThrow(/\(plain\)/)
  })

  it('a world with nothing stored, or no world folder at all, deletes nothing and does not fail', async () => {
    await forgetWorldData(ud, 'never-saved', undefined, [])
    expect((await readdir(world)).sort()).toEqual(['annotations', 'label-cache'])
    const empty = await mkdtemp(join(tmpdir(), 'tp-forget-empty-'))
    try {
      await forgetWorldData(empty, 'k4', { kind: 'project', root: 'C:/p' }, [])
      expect(await readdir(empty)).toEqual([])
    } finally {
      await rm(empty, { recursive: true, force: true })
    }
  })
})
