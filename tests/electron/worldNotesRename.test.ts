// NOTESRENAME (D4, signoff-decisions.md 2026-11-28): a single-file building whose file is renamed or moved is the same
// building. Its notes, hand-set names and position follow it to the new id, through the same renames map (idMigration.ts
// idRenames, renameDoc, copyAnnotations) a partly renamed building already used. The pairing uses git's rename list when
// the previous compile's commit is known (renamedSince), else the exact content hash the stage cache keeps for each file.
// The notes are a real annotation store on disk, as the world host wires it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphSnapshot } from '../../src/main/codeGraph'
import { compileWorldStaged, type CompileDeps } from '../../src/main/world/compile'
import { MAX_DETECT_FILE_CHARS } from '../../src/main/world/detectors'
import { createAnnotationStore } from '../../src/main/world/annotations'
import type { StageCache } from '../../src/main/world/stageCache'
import type { Claim, WorldDoc } from '../../src/shared/world/types'
import { validateWorld } from '../../src/shared/world/validate'

const ROOT = '/repo'
const KEY = 'notes-rename'
const SHA = 'a'.repeat(40)
const note = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })
const code = (name: string): string => `export const ${name} = ${name.length}\n`

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'tp-notes-rename-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const BASE: Record<string, string> = {
  'src/api/server.ts': code('server'),
  'src/api/router.ts': code('router'),
  'src/util/foo.ts': code('foo'),
  'lib/x.ts': code('x'),
  'lib/y.ts': code('y')
}

interface Run { doc: WorldDoc; cache: StageCache; reads: string[] }

function snapOf(files: Record<string, string>): GraphSnapshot {
  return { root: ROOT, files: Object.keys(files).sort(), symbols: [], callEdges: [], fileImports: {} }
}

async function compile(files: Record<string, string>, from: Run | null, over: Partial<CompileDeps> = {}, changed?: string[], head = SHA): Promise<Run> {
  const reads: string[] = []
  const store = createAnnotationStore(dir)
  const deps: CompileDeps = {
    readFile: async (p) => {
      reads.push(p.slice(ROOT.length + 1))
      const rel = p.slice(ROOT.length + 1)
      return Object.hasOwn(files, rel) ? files[rel] : null
    },
    glob: async () => [],
    label: { llm: null, cache: { get: async () => null, set: async () => undefined }, excerpt: async () => '' },
    now: () => 1,
    annotations: () => store.list(KEY),
    copyAnnotations: (renames) => store.copyRenamed(KEY, renames),
    ...over
  }
  const r = await compileWorldStaged(
    { snap: snapOf(files), projectKey: KEY, head: { head, dirty: false }, previous: from?.doc ?? null, cache: from?.cache ?? null, ...(changed ? { changed } : {}) },
    deps
  )
  const v = validateWorld(r.doc)
  expect(v.ok ? [] : v.errors).toEqual([])
  return { ...r, reads }
}

const ids = (r: Run): string[] => r.doc.buildings.map((b) => b.id).sort()
const building = (r: Run, id: string) => r.doc.buildings.find((b) => b.id === id)
const without = (files: Record<string, string>, gone: string, came?: [string, string]): Record<string, string> => {
  const { [gone]: _gone, ...rest } = files
  return came ? { ...rest, [came[0]]: came[1] } : rest
}

/** The world compiled once, a note on `b-src-util-foo` and a hand-set position, and the compile after the rename. */
async function renamed(next: Record<string, string>, over: Partial<CompileDeps> = {}, head = SHA, changed?: string[]): Promise<{ first: Run; second: Run }> {
  const first = await compile(BASE, null)
  expect(ids(first)).toContain('b-src-util-foo')
  await createAnnotationStore(dir).add(KEY, 'b-src-util-foo', note('the foo helper is load-bearing'))
  // A hand-set position, nudged a little inside its district (a layout keeps one only while it stays near the district).
  const at = first.doc.layout.positions['b-src-util-foo']
  first.doc.layout.positions['b-src-util-foo'] = [at[0] + 0.5, at[1], at[2] + 0.5]
  const second = await compile(next, first, over, changed, head)
  return { first, second }
}
const NUDGED = (r: Run): number[] => r.doc.layout.positions['b-src-util-foo']
const notesOf = async (id: string): Promise<string[]> => ((await createAnnotationStore(dir).list(KEY))[id] ?? []).map((c) => c.text)

describe('a single-file building whose file is renamed keeps its notes (the exact content hash, no git)', () => {
  it('moves the notes, the position and the name to the new id, once, and reads only the new file', async () => {
    const copy = vi.fn(async (_r: Record<string, string>) => undefined)
    const store = createAnnotationStore(dir)
    const next = without(BASE, 'src/util/foo.ts', ['src/util/bar.ts', BASE['src/util/foo.ts']])
    const { first, second } = await renamed(next, { copyAnnotations: async (r) => { await copy(r); await store.copyRenamed(KEY, r) } }, SHA, ['src/util/foo.ts', 'src/util/bar.ts'])
    expect(ids(second)).toContain('b-src-util-bar')
    expect(ids(second)).not.toContain('b-src-util-foo')
    expect(copy).toHaveBeenCalledTimes(1)
    expect(copy).toHaveBeenCalledWith({ 'b-src-util-foo': 'b-src-util-bar' })
    expect(second.doc.layout.positions['b-src-util-bar']).toEqual(NUDGED(first))
    expect(await notesOf('b-src-util-bar')).toEqual(['the foo helper is load-bearing'])
    expect(building(second, 'b-src-util-bar')?.claims.map((c) => c.text)).toContain('the foo helper is load-bearing')
    // Cost: the file that appeared is the only source read; the one that vanished is never read, and no other is.
    expect(second.reads).toEqual(['src/util/bar.ts'])
  })

  it('also finds it when the compile reads every file (no watcher list)', async () => {
    const next = without(BASE, 'src/util/foo.ts', ['src/util/bar.ts', BASE['src/util/foo.ts']])
    const { first, second } = await renamed(next)
    expect(await notesOf('b-src-util-bar')).toEqual(['the foo helper is load-bearing'])
    expect(building(second, 'b-src-util-bar')?.claims.map((c) => c.text)).toContain('the foo helper is load-bearing')
  })

  it('follows a move into another district', async () => {
    const next = without(BASE, 'src/util/foo.ts', ['src/api/foo.ts', BASE['src/util/foo.ts']])
    const { second } = await renamed(next)
    expect(ids(second)).toContain('b-src-api-foo')
    expect(await notesOf('b-src-api-foo')).toEqual(['the foo helper is load-bearing'])
  })

  it('is told apart by the file text as read: a CRLF file renamed unchanged pairs, the same file saved with LF line ends is an edit', async () => {
    const crlf = { ...BASE, 'src/util/foo.ts': 'export const foo = 3\r\nexport const more = 4\r\n' }
    const first = await compile(crlf, null)
    await createAnnotationStore(dir).add(KEY, 'b-src-util-foo', note('crlf note'))
    const same = await compile(without(crlf, 'src/util/foo.ts', ['src/util/bar.ts', crlf['src/util/foo.ts']]), first)
    expect(await notesOf('b-src-util-bar')).toEqual(['crlf note'])
    expect(building(same, 'b-src-util-bar')?.claims.map((c) => c.text)).toContain('crlf note')
    // Line ends changed with the rename (git's autocrlf, an editor): no longer the same text, so nothing is paired.
    const edited = await compile(without(crlf, 'src/util/foo.ts', ['src/util/baz.ts', 'export const foo = 3\nexport const more = 4\n']), first)
    expect(await notesOf('b-src-util-baz')).toEqual([])
    expect(building(edited, 'b-src-util-baz')?.claims.map((c) => c.text) ?? []).not.toContain('crlf note')
  })

  it('stays unpaired when the file was edited as well (documented: no fuzzy matching without git), and the note is not lost from the store', async () => {
    const next = without(BASE, 'src/util/foo.ts', ['src/util/bar.ts', `${BASE['src/util/foo.ts']}export const added = 1\n`])
    const { first, second } = await renamed(next)
    expect(ids(second)).toContain('b-src-util-bar')
    expect(second.doc.layout.positions['b-src-util-bar']).not.toEqual(NUDGED(first))
    expect(await notesOf('b-src-util-bar')).toEqual([])
    expect(await notesOf('b-src-util-foo')).toEqual(['the foo helper is load-bearing'])
  })

  it('two identical files tie: renaming one of two copies pairs nothing', async () => {
    const dup = { ...BASE, 'src/util/foo2.ts': BASE['src/util/foo.ts'] }
    const first = await compile(dup, null)
    await createAnnotationStore(dir).add(KEY, 'b-src-util-foo', note('which copy?'))
    const next = without(dup, 'src/util/foo.ts', ['src/util/bar.ts', dup['src/util/foo.ts']])
    const second = await compile(next, first)
    expect(await notesOf('b-src-util-bar')).toEqual([])
    expect(building(second, 'b-src-util-bar')?.claims.map((c) => c.text) ?? []).not.toContain('which copy?')
  })

  it('an empty or an oversized file is never paired by its text', async () => {
    for (const text of ['', 'x'.repeat(MAX_DETECT_FILE_CHARS + 1)]) {
      const files = { ...BASE, 'src/util/foo.ts': text }
      const first = await compile(files, null)
      await createAnnotationStore(dir).add(KEY, 'b-src-util-foo', note(`for ${text.length}`))
      await compile(without(files, 'src/util/foo.ts', ['src/util/bar.ts', text]), first)
      expect(await notesOf('b-src-util-bar')).toEqual([])
    }
  })

  it('a case-only rename keeps the building and its notes', async () => {
    const next = without(BASE, 'src/util/foo.ts', ['Src/Util/Foo.ts', BASE['src/util/foo.ts']])
    const { first, second } = await renamed(next)
    expect(building(second, 'b-src-util-foo')?.members).toEqual(['Src/Util/Foo.ts'])
    expect(second.doc.layout.positions['b-src-util-foo']).toEqual(NUDGED(first))
    expect(building(second, 'b-src-util-foo')?.claims.map((c) => c.text)).toContain('the foo helper is load-bearing')
  })

  it('renaming one file of a building of several keeps the notes by the majority rule, with or without a detected move', async () => {
    // A building of several files (files of one folder sharing their leading name word are one building).
    const multi = { ...BASE, 'src/api/userList.ts': code('userList'), 'src/api/userEdit.ts': code('userEdit'), 'src/api/userView.ts': code('userView') }
    const results: string[][] = []
    for (const over of [{}, { renamedSince: async () => [['src/api/userView.ts', 'src/api/userShow.ts']] as Array<[string, string]> }]) {
      rmSync(dir, { recursive: true, force: true })
      dir = mkdtempSync(join(tmpdir(), 'tp-notes-rename-'))
      const first = await compile(multi, null)
      const owner = first.doc.buildings.find((b) => b.members.includes('src/api/userView.ts'))!
      expect(owner.members.length).toBeGreaterThan(1)
      await createAnnotationStore(dir).add(KEY, owner.id, note('the api'))
      const second = await compile(without(multi, 'src/api/userView.ts', ['src/api/userShow.ts', multi['src/api/userView.ts']]), first, over)
      const now = second.doc.buildings.find((b) => b.members.includes('src/api/userShow.ts'))!
      results.push([owner.id, now.id, ...(await notesOf(now.id))])
    }
    expect(results[0]).toEqual(results[1])
    expect(results[0][2]).toBe('the api')
  })
})

describe('git first: the rename list from the commit the previous compile was made at', () => {
  const edited = `${BASE['src/util/foo.ts']}export const added = 1\n`

  it('pairs a rename with an edit that the hash cannot see, and asks git with the previous commit', async () => {
    const ask = vi.fn(async (_head: string): Promise<Array<[string, string]> | null> => [['src/util/foo.ts', 'src/util/bar.ts']])
    const { first, second } = await renamed(without(BASE, 'src/util/foo.ts', ['src/util/bar.ts', edited]), { renamedSince: ask })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith(SHA)
    expect(second.doc.layout.positions['b-src-util-bar']).toEqual(NUDGED(first))
    expect(await notesOf('b-src-util-bar')).toEqual(['the foo helper is load-bearing'])
  })

  it('is not asked when no file vanished or no file appeared, or when the previous commit is unknown', async () => {
    const ask = vi.fn(async (_head: string): Promise<Array<[string, string]> | null> => [])
    const first = await compile(BASE, null)
    await compile({ ...BASE, 'src/util/new.ts': code('new') }, first, { renamedSince: ask })
    await compile(without(BASE, 'src/util/foo.ts'), first, { renamedSince: ask })
    const unknown = await compile(BASE, null, {}, undefined, '')
    await compile(without(BASE, 'src/util/foo.ts', ['src/util/bar.ts', edited]), unknown, { renamedSince: ask })
    expect(ask).not.toHaveBeenCalled()
  })

  it('a failed git answer (null, or a rejection) falls back to the hash and never fails the compile', async () => {
    for (const renamedSince of [async () => null, async () => { throw new Error('git gone') }]) {
      const next = without(BASE, 'src/util/foo.ts', ['src/util/bar.ts', BASE['src/util/foo.ts']])
      const first = await compile(BASE, null)
      await createAnnotationStore(dir).add(KEY, 'b-src-util-foo', note('kept'))
      await compile(next, first, { renamedSince })
      expect(await notesOf('b-src-util-bar')).toEqual(['kept'])
    }
  })
})
