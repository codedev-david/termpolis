// NOTESRENAME (D4): which files of the previous world moved to which new paths. Git's own rename list is asked first (when
// the previous compile's commit is a real commit id), then an exact content hash of the files that vanished and appeared.
import { describe, expect, it, vi } from 'vitest'
import { movedFiles, type GitRenames, type MovedInput } from '../../src/main/world/renameDetect'

const SHA = 'a'.repeat(40)

/** A compile's input: `before`/`after` are the file lists, `hashes` names each file's content (two files share a hash when they
 *  share a content), and git is whatever the test hands in. */
function run(over: Partial<MovedInput> & { hashes?: Record<string, string | null> } = {}): Promise<Record<string, string>> {
  const { hashes = {}, ...rest } = over
  return movedFiles({
    before: ['a.ts', 'keep.ts'],
    after: ['b.ts', 'keep.ts'],
    head: SHA,
    hashBefore: (f) => hashes[f],
    hashAfter: (f) => hashes[f],
    ...rest
  }).then((m) => Object.fromEntries(m))
}
/** What git lists: `[old, new, score]`, the score (git's R<nnn>) 100 unless a test gives one. */
const git = (pairs: Array<[string, string, number?]> | null): GitRenames & ReturnType<typeof vi.fn> =>
  vi.fn(async () => (pairs === null ? null : pairs.map(([a, b, n]) => [a, b, n ?? 100] as const))) as never

describe('movedFiles: git first', () => {
  it('takes the pairs git lists whose old path vanished and whose new path appeared, and asks with the previous commit', async () => {
    const ask = git([['a.ts', 'b.ts']])
    expect(await run({ gitRenames: ask })).toEqual({ 'a.ts': 'b.ts' })
    expect(ask).toHaveBeenCalledWith(SHA)
  })

  it('ignores a pair whose old path is still there or whose new path was already there (a copy, or a file git saw differently)', async () => {
    const ask = git([['keep.ts', 'b.ts'], ['a.ts', 'keep.ts']])
    expect(await run({ gitRenames: ask })).toEqual({})
  })

  it('keeps the map one to one when git lists a path twice (the first pair wins)', async () => {
    const two = { before: ['a.ts', 'c.ts'], after: ['b.ts', 'd.ts'] }
    expect(await run({ ...two, gitRenames: git([['a.ts', 'b.ts'], ['a.ts', 'd.ts']]) })).toEqual({ 'a.ts': 'b.ts' })
    expect(await run({ ...two, gitRenames: git([['a.ts', 'b.ts'], ['c.ts', 'b.ts']]) })).toEqual({ 'a.ts': 'b.ts' })
  })

  it('does not ask git for a head that is not a commit id (unknown, a ref name, an option), or when nothing vanished or appeared', async () => {
    const ask = git([['a.ts', 'b.ts']])
    for (const head of ['', 'abc123', 'HEAD', '--output=x', `${SHA}\n`, 'g'.repeat(40)]) expect(await run({ head, gitRenames: ask })).toEqual({})
    expect(await run({ before: ['a.ts'], after: ['a.ts', 'n.ts'], gitRenames: ask })).toEqual({})
    expect(await run({ before: ['a.ts', 'z.ts'], after: ['a.ts'], gitRenames: ask })).toEqual({})
    expect(ask).not.toHaveBeenCalled()
    // A sha-256 repository's ids are 64 digits, and a capital letter is a digit too.
    expect(await run({ head: 'F'.repeat(64), gitRenames: ask })).toEqual({ 'a.ts': 'b.ts' })
  })

  it('falls back to the hash when git has no answer (not a repository, no git, a failed run) or throws', async () => {
    const hashes = { 'a.ts': 'h1', 'b.ts': 'h1' }
    expect(await run({ hashes, gitRenames: git(null) })).toEqual({ 'a.ts': 'b.ts' })
    expect(await run({ hashes, gitRenames: vi.fn(async () => { throw new Error('git gone') }) })).toEqual({ 'a.ts': 'b.ts' })
    expect(await run({ hashes, gitRenames: git([]) })).toEqual({ 'a.ts': 'b.ts' })
  })

  it('a file git paired is not paired again by the hash', async () => {
    const hashes = { 'a.ts': 'h1', 'x.ts': 'h1', 'c.ts': 'h2', 'd.ts': 'h2' }
    // git says a -> d; c and d share a hash, but d is taken, so c stays unpaired; x (same text as a) is not a's partner now.
    const got = await run({ before: ['a.ts', 'c.ts'], after: ['d.ts', 'x.ts'], hashes, gitRenames: git([['a.ts', 'd.ts']]) })
    expect(got).toEqual({ 'a.ts': 'd.ts' })
  })
})

describe('movedFiles: git pairs obey the hash path\'s safety rules and a similarity floor', () => {
  it('never pairs an empty or an oversized file by git (their hash says nothing), whichever side', async () => {
    const ask = git([['a.ts', 'b.ts']])
    expect(await run({ gitRenames: ask, hashes: { 'a.ts': null, 'b.ts': null } })).toEqual({})
    expect(await run({ gitRenames: ask, hashes: { 'a.ts': null, 'b.ts': 'h1' } })).toEqual({})
    expect(await run({ gitRenames: ask, hashes: { 'a.ts': 'h1', 'b.ts': null } })).toEqual({})
  })

  it('two identical sources and one new file: git picks one, the pair is no evidence and stays unpaired', async () => {
    const hashes = { 'a.ts': 'h1', 'c.ts': 'h1', 'b.ts': 'h1' }
    const two = { before: ['a.ts', 'c.ts'], after: ['b.ts'], hashes }
    expect(await run({ ...two, gitRenames: git([['a.ts', 'b.ts']]) })).toEqual({})
    expect(await run({ ...two, gitRenames: git([['c.ts', 'b.ts']]) })).toEqual({})
    // The same on the new side: one source, two identical new files.
    expect(await run({ before: ['a.ts'], after: ['b.ts', 'b2.ts'], hashes: { ...hashes, 'b2.ts': 'h1' }, gitRenames: git([['a.ts', 'b.ts']]) })).toEqual({})
    // A copy that stayed counts as well (the hash is held by a file that did not move).
    expect(await run({ before: ['a.ts', 'keep.ts'], after: ['b.ts', 'keep.ts'], hashes: { ...hashes, 'keep.ts': 'h1' }, gitRenames: git([['a.ts', 'b.ts']]) })).toEqual({})
  })

  it('one source, one new file, the same content: git\'s pair stands (the unique case)', async () => {
    expect(await run({ hashes: { 'a.ts': 'h1', 'b.ts': 'h1' }, gitRenames: git([['a.ts', 'b.ts']]) })).toEqual({ 'a.ts': 'b.ts' })
  })

  it('a pair whose content differs (a rename with an edit) needs git\'s similarity at or above the floor of 70', async () => {
    const hashes = { 'a.ts': 'h1', 'b.ts': 'h2' }
    expect(await run({ hashes, gitRenames: git([['a.ts', 'b.ts', 69]]) })).toEqual({})
    expect(await run({ hashes, gitRenames: git([['a.ts', 'b.ts', 70]]) })).toEqual({ 'a.ts': 'b.ts' })
    expect(await run({ hashes, gitRenames: git([['a.ts', 'b.ts', 100]]) })).toEqual({ 'a.ts': 'b.ts' })
  })

  it('the same floor holds when a side has no hash (not read): the score alone decides', async () => {
    expect(await run({ gitRenames: git([['a.ts', 'b.ts', 69]]) })).toEqual({})
    expect(await run({ gitRenames: git([['a.ts', 'b.ts', 70]]) })).toEqual({ 'a.ts': 'b.ts' })
    expect(await run({ hashes: { 'a.ts': 'h1' }, gitRenames: git([['a.ts', 'b.ts', 69]]) })).toEqual({})
    expect(await run({ hashes: { 'b.ts': 'h1' }, gitRenames: git([['a.ts', 'b.ts', 69]]) })).toEqual({})
  })

  it('a rejected git pair leaves both files free for the hash path', async () => {
    const hashes = { 'a.ts': 'h1', 'b.ts': 'h1' }
    // Git says a -> b at 10 percent: the hashes are equal and unique, so the pair is accepted on the text, not the score.
    expect(await run({ hashes, gitRenames: git([['a.ts', 'b.ts', 10]]) })).toEqual({ 'a.ts': 'b.ts' })
  })
})

describe('movedFiles: a capped file list', () => {
  const hashes = { 'a.ts': 'h1', 'b.ts': 'h1' }
  it('turns the hash pass off (a file past the cap has no hash, so "unique" proves nothing); git pairs still stand', async () => {
    expect(await run({ hashes, capped: true })).toEqual({})
    expect(await run({ hashes, capped: false })).toEqual({ 'a.ts': 'b.ts' })
    expect(await run({ hashes })).toEqual({ 'a.ts': 'b.ts' })
    expect(await run({ hashes: { 'a.ts': 'h1', 'b.ts': 'h2' }, capped: true, gitRenames: git([['a.ts', 'b.ts', 90]]) })).toEqual({ 'a.ts': 'b.ts' })
  })
  it('a git pair over a capped list still honours the floor and the empty-file rule', async () => {
    expect(await run({ capped: true, gitRenames: git([['a.ts', 'b.ts', 69]]) })).toEqual({})
    expect(await run({ capped: true, hashes: { 'a.ts': null }, gitRenames: git([['a.ts', 'b.ts']]) })).toEqual({})
  })
})

describe('movedFiles: the exact content hash', () => {
  it('pairs one vanished file with one appeared file of the same content, with no git at all', async () => {
    expect(await run({ hashes: { 'a.ts': 'h1', 'b.ts': 'h1' } })).toEqual({ 'a.ts': 'b.ts' })
  })

  it('pairs nothing when the content differs (a rename with an edit is a new file: documented)', async () => {
    expect(await run({ hashes: { 'a.ts': 'h1', 'b.ts': 'h2' } })).toEqual({})
  })

  it('pairs nothing when a file has no hash on either side (past the read cap, oversized, empty, or never read)', async () => {
    expect(await run({ hashes: { 'b.ts': 'h1' } })).toEqual({})
    expect(await run({ hashes: { 'a.ts': 'h1' } })).toEqual({})
  })

  it('two identical files that vanished, or two that appeared, tie and stay unpaired', async () => {
    const same = { 'a.ts': 'h1', 'a2.ts': 'h1', 'b.ts': 'h1', 'b2.ts': 'h1' }
    expect(await run({ before: ['a.ts', 'a2.ts'], after: ['b.ts'], hashes: same })).toEqual({})
    expect(await run({ before: ['a.ts'], after: ['b.ts', 'b2.ts'], hashes: same })).toEqual({})
    expect(await run({ before: ['a.ts', 'a2.ts'], after: ['b.ts', 'b2.ts'], hashes: same })).toEqual({})
  })

  it('a content a file that stayed also holds is no evidence of a rename (a copy, or a boilerplate file), on either side', async () => {
    const hashes = { 'a.ts': 'h1', 'b.ts': 'h1', 'keep.ts': 'h1' }
    expect(await run({ hashes })).toEqual({})
    // The old side: a second old file of the same content that is still there; the new side: the same on b's side.
    expect(await run({ before: ['a.ts', 'keep.ts'], after: ['b.ts'], hashes })).toEqual({})
    expect(await run({ before: ['a.ts'], after: ['b.ts', 'keep.ts'], hashes })).toEqual({})
  })

  it('every pair is one to one: three renames at once each find their own', async () => {
    const hashes = { 'a.ts': '1', 'b.ts': '2', 'c.ts': '3', 'x.ts': '1', 'y.ts': '2', 'z.ts': '3' }
    expect(await run({ before: ['a.ts', 'b.ts', 'c.ts'], after: ['x.ts', 'y.ts', 'z.ts'], hashes })).toEqual({ 'a.ts': 'x.ts', 'b.ts': 'y.ts', 'c.ts': 'z.ts' })
  })

  it('reads the two sides from their own lookups (the old hash from the old compile, the new one from this)', async () => {
    const m = await movedFiles({
      before: ['a.ts'], after: ['b.ts'], head: '',
      hashBefore: (f) => (f === 'a.ts' ? 'h' : undefined),
      hashAfter: (f) => (f === 'b.ts' ? 'h' : undefined)
    })
    expect(Object.fromEntries(m)).toEqual({ 'a.ts': 'b.ts' })
  })
})
