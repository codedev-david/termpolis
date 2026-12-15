// Privacy audit B3: removing a world deletes what Termpolis stored for it, and nothing outside <userData>/world.
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
      await forgetWorldData(ud, key, { kind: 'folder', root: project })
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
    await forgetWorldData(ud, 'git-key', { kind: 'git', url: 'https://example.com/r.git', root: clone })
    expect(await exists(clone)).toBe(false)
    expect(await exists(otherClone)).toBe(true)

    const design = await put(join(world, worldFileName('design:d1')))
    const work = await put(join(world, 'designs', 'd1', 'draft.json'))
    const otherWork = await put(join(world, 'designs', 'd2', 'draft.json'))
    await forgetWorldData(ud, 'design:d1', { kind: 'design', id: 'd1', title: 'Shop' })
    expect(await exists(design)).toBe(false)
    expect(await exists(join(world, 'designs', 'd1'))).toBe(false)
    expect(await exists(work)).toBe(false)
    expect(await exists(otherWork)).toBe(true)
  })

  it('never deletes a path outside the world folder, nor the world folder itself, and says so', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'tp-forget-outside-'))
    try {
      const file = await put(join(outside, 'keep.txt'), 'k')
      for (const root of [outside, ud, world, join(world, '..', 'elsewhere'), join(world, 'designs', '..', '..', 'x')]) {
        await expect(forgetWorldData(ud, 'k1', { kind: 'git', url: 'https://example.com/r.git', root })).rejects.toThrow(/outside the world folder/)
      }
      await expect(forgetWorldData(ud, 'design:d9', { kind: 'design', id: '../../escape', title: 't' })).rejects.toThrow(/outside the world folder/)
      expect(await exists(file)).toBe(true)
      expect(await exists(world)).toBe(true)
      expect(await exists(join(world, 'label-cache'))).toBe(true)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('never follows a link inside the world folder out of it (checked on the real path)', async () => {
    const clone = join(world, 'repos', 'linked')
    const rmSpy = vi.fn(async () => undefined)
    const realpath = vi.fn(async (p: string) => (p === clone ? join(ud, '..', 'victim') : p))
    await expect(
      forgetWorldData(ud, 'k2', { kind: 'git', url: 'https://example.com/r.git', root: clone }, { realpath, rm: rmSpy })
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
    await expect(forgetWorldData(ud, key, undefined, { rm: rmSeam })).rejects.toThrow(/EBUSY: held/)
    expect(await exists(map)).toBe(true)
    expect(await exists(notes)).toBe(false)
    const failure = vi.fn(async () => {
      throw 'plain'
    })
    await expect(forgetWorldData(ud, key, undefined, { rm: failure })).rejects.toThrow(/\(plain\)/)
  })

  it('a world with nothing stored, or no world folder at all, deletes nothing and does not fail', async () => {
    await forgetWorldData(ud, 'never-saved', undefined)
    expect((await readdir(world)).sort()).toEqual(['annotations', 'label-cache'])
    const empty = await mkdtemp(join(tmpdir(), 'tp-forget-empty-'))
    try {
      await forgetWorldData(empty, 'k4', { kind: 'project', root: 'C:/p' })
      expect(await readdir(empty)).toEqual([])
    } finally {
      await rm(empty, { recursive: true, force: true })
    }
  })
})
