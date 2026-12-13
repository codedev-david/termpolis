// NOTESRENAME (D4): git's rename list for the compile (fileSnapshot.ts gitRenamedSince, repoFileList.ts renamedArgs), and the
// stop that cuts it (worldHost.ts stoppable). The real-git test runs the real git the machine has, in a folder of its own.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { renamedArgs } from '../../src/main/repoFileList'
import { gitRenamedSince, type CaptureFn } from '../../src/main/world/fileSnapshot'
import { stoppable, type Stop } from '../../src/main/world/worldHost'
import type { CompileDeps } from '../../src/main/world/compile'
import { resolveGitBin } from '../../src/main/binPath'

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

})

describe('gitRenamedSince', () => {
  it('reads the old and new path of every rename git lists, by git full path with a bounded run', async () => {
    const exec = ran('R100\0src/a.ts\0src/b.ts\0R087\0x y.ts\0z/caf\u00e9.ts\0')
    expect(await gitRenamedSince('/r', SHA, exec, false, bin, yes)).toEqual([['src/a.ts', 'src/b.ts'], ['x y.ts', 'z/caf\u00e9.ts']])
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
    expect(await gitRenamedSince('/r', SHA, ran('R100\0a.ts\0b.ts\0R100\0c.ts'), false, bin, yes)).toEqual([['a.ts', 'b.ts']])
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
    const ask = vi.fn(async () => [['a', 'b']] as Array<[string, string]>)
    expect(await stoppable({ ...base, renamedSince: ask }, stop(false)).renamedSince?.(SHA)).toEqual([['a', 'b']])
    expect(await stoppable({ ...base, renamedSince: ask }, stop(true)).renamedSince?.(SHA)).toBeNull()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(stoppable(base, stop(false)).renamedSince).toBeUndefined()
  })
})

// The real git: a committed rename with a small edit (above git's threshold) and a staged one are found, a file moved on the
// disk only (nothing staged) is not, and a commit that is not there is null.
describe('gitRenamedSince against a real repository', () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()
  const body = (n: string): string => Array.from({ length: 40 }, (_, i) => `export const ${n}${i} = ${i}`).join('\n') + '\n'

  it('finds renames since a commit, in the folder asked (relative paths), and nothing it should not', async () => {
    if ((await resolveGitBin()) === null) return
    const dir = mkdtempSync(join(tmpdir(), 'tp-git-renamed-'))
    try {
      git(dir, 'init', '-q')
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
      expect(await gitRenamedSince(dir, head)).toEqual(expect.arrayContaining([['src/a.ts', 'src/b.ts'], ['src/m.ts', 'src/n.ts'], ['other/o.ts', 'other/p.ts']]))
      expect(await gitRenamedSince(dir, head)).toHaveLength(3)
      expect(await gitRenamedSince(join(dir, 'src'), head)).toEqual([['a.ts', 'b.ts'], ['m.ts', 'n.ts']])
      expect(await gitRenamedSince(dir, 'c'.repeat(40))).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
