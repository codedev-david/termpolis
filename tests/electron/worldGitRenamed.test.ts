// NOTESRENAME (D4): git's rename list for the compile (fileSnapshot.ts gitRenamedSince, repoFileList.ts renamedArgs), and the
// stop that cuts it (worldHost.ts stoppable). The real-git test runs the real git the machine has, in a folder of its own.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { displayFlags, guardGitArgs, noTransportFlags } from '../../src/main/gitSafety'
import { safetyFlags } from '../../src/main/world/gitLogin'
import { renamedArgs } from '../../src/main/repoFileList'
import { gitRenamedSince, type CaptureFn } from '../../src/main/world/fileSnapshot'
import { stoppable, type Stop } from '../../src/main/world/worldHost'
import type { CompileDeps } from '../../src/main/world/compile'
import { contentHash } from '../../src/main/world/compile'
import { movedFiles } from '../../src/main/world/renameDetect'

const SHA = 'b'.repeat(40)
const yes = async (): Promise<boolean> => true
const bin = async (): Promise<string | null> => '/usr/bin/git'
const ran = (stdout: string, code = 0, missing = false): CaptureFn & ReturnType<typeof vi.fn> => vi.fn(async () => ({ code, stdout, missing })) as never

describe('renamedArgs', () => {
  it('starts with the safety flags and names the commit last, before the path separator', () => {
    const args = renamedArgs('/r', false, SHA)
    expect(args.slice(0, 2)).toEqual(['-c', 'protocol.file.allow=never'])
    expect(args).toContain('protocol.allow=never')
    expect(args).toContain('core.hooksPath=/dev/null')
    expect(args.slice(args.indexOf('-C'), args.indexOf('-C') + 3)).toEqual(['-C', '/r', 'diff'])
    expect(args).toEqual(expect.arrayContaining(['--cached', '-M', '--name-status', '-z', '--diff-filter=R', '--relative', '--no-ext-diff', '--no-textconv']))
    expect(args.slice(-2)).toEqual([SHA, '--'])
  })

  it('asks the platform it runs on when none is named', () => {
    expect(renamedArgs('/r', undefined, SHA)).toEqual(renamedArgs('/r', process.platform === 'win32', SHA))
  })

  it('names the Windows hooks path on Windows', () => {
    expect(renamedArgs('C:/r', true, SHA).join(' ')).not.toContain('core.hooksPath=/dev/null')
  })

  it('takes only a full commit id (40 or 64 hex digits) as the commit, so an option or a ref name never reaches git', () => {
    for (const bad of ['', 'HEAD', 'abc123', '--output=x', '-p', `${SHA}\n`, `${SHA} `, 'g'.repeat(40), 'b'.repeat(39), 'b'.repeat(41), 'b'.repeat(63)]) {
      expect(() => renamedArgs('/r', false, bad), JSON.stringify(bad)).toThrow(/commit id/)
    }
    expect(renamedArgs('/r', false, 'B'.repeat(64)).slice(-2)).toEqual(['B'.repeat(64), '--'])
    expect(renamedArgs('/r', false, SHA).slice(-2)).toEqual([SHA, '--'])
  })

  // renamedArgs does not go through guardGitArgs (gitSafety.ts): a diff is a filter-capable read there, and guardGitArgs
  // refuses one without a filter scan (and this read runs no filter: --cached compares the index with a commit, so no worktree
  // file is cleaned, and the display flags turn off textconv and external diff). So the list is built here with the very flag
  // groups guardGitArgs adds, and gitSafetyHarness.test.ts runs it against every hostile repository.
  it('carries every flag group a guarded read would: the safety flags, the transport flags, the read-only prefix and the diff display flags', () => {
    const args = renamedArgs('/r', false, SHA)
    expect(() => guardGitArgs(['-C', '/r', 'diff', '--cached', SHA], false)).toThrow(/filter/)
    for (const group of [safetyFlags(false), noTransportFlags(), displayFlags('diff')]) {
      expect(group.length).toBeGreaterThan(0)
      for (const flag of group) expect(args, flag).toContain(flag)
    }
    expect(args.slice(0, 10)).toEqual(safetyFlags(false))
    expect(args).not.toContain('--textconv')
    expect(args).not.toContain('--ext-diff')
    // The commit is named after the display flags and before the path separator, and no worktree path follows.
    expect(args.indexOf(SHA)).toBeGreaterThan(args.indexOf('--no-textconv'))
  })
})

describe('gitRenamedSince', () => {
  it('reads the old and new path of every rename git lists, by git full path with a bounded run', async () => {
    const exec = ran('R100\0src/a.ts\0src/b.ts\0R087\0x y.ts\0z/caf\u00e9.ts\0')
    expect(await gitRenamedSince('/r', SHA, exec, false, bin, yes)).toEqual([['src/a.ts', 'src/b.ts', 100], ['x y.ts', 'z/caf\u00e9.ts', 87]])
    const [cmd, args, opts] = exec.mock.calls[0] as [string, string[], { timeout: number; maxBytes: number }]
    expect(cmd).toBe('/usr/bin/git')
    expect(args).toEqual(renamedArgs('/r', false, SHA))
    expect(opts.timeout).toBeLessThanOrEqual(15_000)
    expect(opts.maxBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
  })

  it('is an empty list, not null, when git ran and saw no rename', async () => {
    expect(await gitRenamedSince('/r', SHA, ran(''), false, bin, yes)).toEqual([])
  })

  it('drops a half-written last entry', async () => {
    expect(await gitRenamedSince('/r', SHA, ran('R100\0a.ts\0b.ts\0R100\0c.ts'), false, bin, yes)).toEqual([['a.ts', 'b.ts', 100]])
  })

  it('keeps git\'s similarity as a number, and a field that is no score as 0 (below any floor)', async () => {
    expect(await gitRenamedSince('/r', SHA, ran('R060\0a\0b\0R5\0c\0d\0Rxx\0e\0f\0'), false, bin, yes)).toEqual([['a', 'b', 60], ['c', 'd', 5], ['e', 'f', 0]])
  })

  it('is null for a commit that is not a full id, and runs nothing', async () => {
    const exec = ran('R100\0a\0b\0')
    for (const bad of ['', 'HEAD', '--output=x', `${SHA}\n`]) expect(await gitRenamedSince('/r', bad, exec, false, bin, yes), JSON.stringify(bad)).toBeNull()
    expect(exec).not.toHaveBeenCalled()
  })

  it('hands the stop signal to the run, and nothing else changes', async () => {
    const exec = ran('')
    const ctl = new AbortController()
    await gitRenamedSince('/r', SHA, exec, false, bin, yes, ctl.signal)
    expect((exec.mock.calls[0] as unknown[])[2]).toEqual(expect.objectContaining({ signal: ctl.signal }))
  })

  it('is null outside a repository, with no git, with git inside the folder, when git is missing, or when it fails, and runs nothing in the first three', async () => {
    const exec = ran('R100\0a\0b\0')
    expect(await gitRenamedSince('/r', SHA, exec, false, bin, async () => false)).toBeNull()
    expect(await gitRenamedSince('/r', SHA, exec, false, async () => null, yes)).toBeNull()
    expect(await gitRenamedSince('/r', SHA, exec, false, async () => '/r/git', yes)).toBeNull()
    expect(exec).not.toHaveBeenCalled()
    expect(await gitRenamedSince('/r', SHA, ran('', 0, true), false, bin, yes)).toBeNull()
    expect(await gitRenamedSince('/r', SHA, ran('R100\0a\0b\0', 128), false, bin, yes)).toBeNull()
  })
})

describe('stoppable renamedSince', () => {
  const never = new Promise<void>(() => undefined)
  const stop = (stopped: boolean): Stop => ({ stopped: () => stopped, when: stopped ? Promise.resolve() : never, release: () => undefined })
  const base = { readFile: async () => null, glob: async () => [], label: {} as never, now: () => 0 } as CompileDeps

  it('passes the answer through while the run goes on and is null once it is stopped', async () => {
    const ask = vi.fn(async () => [['a', 'b', 100]] as Array<[string, string, number]>)
    expect(await stoppable({ ...base, renamedSince: ask }, stop(false)).renamedSince?.(SHA)).toEqual([['a', 'b', 100]])
    expect(await stoppable({ ...base, renamedSince: ask }, stop(true)).renamedSince?.(SHA)).toBeNull()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(stoppable(base, stop(false)).renamedSince).toBeUndefined()
  })

  it('aborts the git run it started when the stop comes (the child is killed, not left to its 15 s bound), and not before', async () => {
    let signal: AbortSignal | undefined
    const ask = vi.fn((_head: string, s?: AbortSignal) => { signal = s; return new Promise<null>(() => undefined) })
    let stopNow!: () => void
    const when = new Promise<void>((resolve) => (stopNow = resolve))
    let stopped = false
    const run = stoppable({ ...base, renamedSince: ask as never }, { stopped: () => stopped, when, release: () => undefined })
    const answer = run.renamedSince?.(SHA)
    expect(signal?.aborted).toBe(false)
    stopped = true
    stopNow()
    expect(await answer).toBeNull()
    expect(signal?.aborted).toBe(true)
  })
})

// The real git: a committed rename with a small edit (above git's threshold) and a staged one are found, a file moved on the
// disk only (nothing staged) is not, and a commit that is not there is null. The test is skipped, visibly, where this machine
// has no git; in CI (process.env.CI) a missing git fails the run instead, so a runner that lost git cannot pass these silently.
const haveGit = ((): boolean => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
const gitMissingInCi = Boolean(process.env.CI) && !haveGit

describe('gitRenamedSince against a real repository', () => {
  it.runIf(gitMissingInCi)('git is installed on a CI runner', () => {
    throw new Error('git is not on the PATH of this CI run: the real-git rename tests cannot run')
  })

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()
  const body = (n: string, edited = 0): string => Array.from({ length: 40 }, (_, i) => `export const ${n}${i} = ${i < edited ? `'changed ${i} to something else entirely'` : i}`).join('\n') + '\n'
  const inRepo = async <T>(run: (dir: string) => Promise<T>): Promise<T> => {
    const dir = mkdtempSync(join(tmpdir(), 'tp-git-renamed-'))
    try {
      git(dir, 'init', '-q')
      return await run(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it.skipIf(!haveGit)('finds renames since a commit, in the folder asked (relative paths), and nothing it should not', async () => {
    await inRepo(async (dir) => {
      mkdirSync(join(dir, 'src'))
      mkdirSync(join(dir, 'other'))
      writeFileSync(join(dir, 'src', 'a.ts'), body('a'))
      writeFileSync(join(dir, 'src', 'm.ts'), body('m'))
      writeFileSync(join(dir, 'src', 'k.ts'), body('k'))
      writeFileSync(join(dir, 'other', 'o.ts'), body('o'))
      git(dir, 'add', '.')
      git(dir, 'commit', '-q', '-m', 'one')
      const head = git(dir, 'rev-parse', 'HEAD')
      // A committed rename with an edit, a staged move, an unstaged move, and a rename outside src.
      git(dir, 'mv', 'src/a.ts', 'src/b.ts')
      writeFileSync(join(dir, 'src', 'b.ts'), `${body('a')}export const added = 1\n`)
      git(dir, 'add', 'src/b.ts')
      git(dir, 'mv', 'src/m.ts', 'src/n.ts')
      renameSync(join(dir, 'src', 'k.ts'), join(dir, 'src', 'k2.ts'))
      git(dir, 'mv', 'other/o.ts', 'other/p.ts')
      git(dir, 'commit', '-q', '-m', 'two', '--', 'src/b.ts', 'other/p.ts')
      const all = (await gitRenamedSince(dir, head)) ?? []
      expect(all.map(([a, b]) => [a, b])).toEqual(expect.arrayContaining([['src/a.ts', 'src/b.ts'], ['src/m.ts', 'src/n.ts'], ['other/o.ts', 'other/p.ts']]))
      expect(all).toHaveLength(3)
      expect(all.find(([a]) => a === 'src/m.ts')?.[2]).toBe(100)
      expect(((await gitRenamedSince(join(dir, 'src'), head)) ?? []).map(([a, b]) => [a, b])).toEqual([['a.ts', 'b.ts'], ['m.ts', 'n.ts']])
      expect(await gitRenamedSince(dir, 'c'.repeat(40))).toBeNull()
    })
  })

  // What movedFiles makes of git's real answer, with the files' real hashes: the similarity floor on real scores.
  it.skipIf(!haveGit)('the floor on real scores: Button -> IconButton with 1 of 40 lines edited (about R093) and a 3 line edit (about R082) pair; a 7 line edit (just under 70) and a 9 line one (about R057) do not', async () => {
    await inRepo(async (dir) => {
      mkdirSync(join(dir, 'ui'))
      // stem of the text, old path, new path, lines edited of the 40 on the way
      const rows = [
        { stem: 'btn', from: 'ui/Button.tsx', to: 'ui/IconButton.tsx', edited: 1 },
        { stem: 'card', from: 'ui/Card.tsx', to: 'ui/Panel.tsx', edited: 3 },
        { stem: 'near', from: 'ui/Menu.tsx', to: 'ui/Nav.tsx', edited: 7 },
        { stem: 'list', from: 'ui/List.tsx', to: 'ui/Table.tsx', edited: 9 }
      ]
      for (const r of rows) writeFileSync(join(dir, r.from), body(r.stem))
      git(dir, 'add', '.')
      git(dir, 'commit', '-q', '-m', 'one')
      const head = git(dir, 'rev-parse', 'HEAD')
      for (const r of rows) {
        git(dir, 'mv', r.from, r.to)
        writeFileSync(join(dir, r.to), body(r.stem, r.edited))
      }
      git(dir, 'add', '.')
      const listed = (await gitRenamedSince(dir, head)) ?? []
      const score = (to: string): number => listed.find(([, b]) => b === to)?.[2] ?? -1
      // Git lists all four (its own threshold is 50), with scores that fall on both sides of 70 (about 93, 82, 67 and 57 here).
      expect(score('ui/IconButton.tsx')).toBeGreaterThanOrEqual(90)
      expect(score('ui/Panel.tsx')).toBeGreaterThanOrEqual(75)
      expect(score('ui/Panel.tsx')).toBeLessThan(90)
      expect(score('ui/Nav.tsx')).toBeGreaterThanOrEqual(60)
      expect(score('ui/Nav.tsx')).toBeLessThan(70)
      expect(score('ui/Table.tsx')).toBeGreaterThanOrEqual(50)
      expect(score('ui/Table.tsx')).toBeLessThan(65)
      const moved = await movedFiles({
        before: rows.map((r) => r.from), after: rows.map((r) => r.to), head,
        hashBefore: (f) => contentHash(body(rows.find((r) => r.from === f)!.stem)),
        hashAfter: (f) => { const r = rows.find((x) => x.to === f)!; return contentHash(body(r.stem, r.edited)) },
        gitRenames: (h) => gitRenamedSince(dir, h)
      })
      expect(Object.fromEntries(moved)).toEqual({ 'ui/Button.tsx': 'ui/IconButton.tsx', 'ui/Card.tsx': 'ui/Panel.tsx' })
    })
  })

  it.skipIf(!haveGit)('git picks one of two identical sources for a new file, and the hash rule drops the pair; an emptied-and-renamed empty file pairs nothing', async () => {
    await inRepo(async (dir) => {
      writeFileSync(join(dir, 'a.ts'), body('same'))
      writeFileSync(join(dir, 'c.ts'), body('same'))
      writeFileSync(join(dir, 'e1.ts'), '')
      git(dir, 'add', '.')
      git(dir, 'commit', '-q', '-m', 'one')
      const head = git(dir, 'rev-parse', 'HEAD')
      git(dir, 'rm', '-q', 'a.ts', 'c.ts', 'e1.ts')
      writeFileSync(join(dir, 'b.ts'), body('same'))
      writeFileSync(join(dir, 'e2.ts'), '')
      git(dir, 'add', '.')
      const listed = (await gitRenamedSince(dir, head)) ?? []
      // Git does pair one source with b.ts; the other source is a deletion.
      expect(listed.filter(([, b]) => b === 'b.ts')).toHaveLength(1)
      const h = (f: string): string => contentHash(f.startsWith('e') ? '' : body('same'))
      const moved = await movedFiles({
        before: ['a.ts', 'c.ts', 'e1.ts'], after: ['b.ts', 'e2.ts'], head,
        hashBefore: (f) => (f.startsWith('e') ? null : h(f)), hashAfter: (f) => (f.startsWith('e') ? null : h(f)),
        gitRenames: (x) => gitRenamedSince(dir, x)
      })
      expect(Object.fromEntries(moved)).toEqual({})
    })
  })
})
