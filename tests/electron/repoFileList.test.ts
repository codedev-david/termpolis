import { describe, expect, it, vi } from 'vitest'
import {
  IGNORED_DIRS,
  MAP_FILE_CAP,
  NESTED_DEPTH,
  SKIP_DIRS,
  commonDirArgs,
  skipsDir,
  isIgnoredPath,
  inSkippedPath,
  inTrackedSkipPath,
  OWN_OUTPUT_DIRS,
  listRepo,
  lsFilesArgs,
  lsSubmoduleArgs,
  mergeListings,
  parseLsFiles,
  parseTaggedListing,
  toplevelArgs,
  unquoteGitPath
} from '../../src/main/repoFileList'
import * as repoFileList from '../../src/main/repoFileList'
import { WATCH_IGNORED_DIRS } from '../../src/main/watchGuard'
import { safetyFlags } from '../../src/main/world/gitLogin'

describe('repoFileList: the git file listing every map reads', () => {
  it('lists tracked and untracked files, tagged, unquoted and NUL separated, honouring the ignore files', () => {
    const safe = safetyFlags(false)
    expect(lsFilesArgs('/r', false)).toEqual([...safe, '-c', 'core.quotepath=false', '-C', '/r', 'ls-files', '-z', '-t', '--cached', '--others', '--exclude-standard'])
    // --recurse-submodules works only with --cached, so the submodules' files come from a second listing.
    expect(lsSubmoduleArgs('/r', false)).toEqual([...safe, '-c', 'core.quotepath=false', '-C', '/r', 'ls-files', '-z', '--cached', '--recurse-submodules'])
    expect(toplevelArgs('/r/sub', false)).toEqual([...safe, '-C', '/r/sub', 'rev-parse', '--show-toplevel'])
    expect(commonDirArgs('/r/wt', false)).toEqual([...safe, '-C', '/r/wt', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  })

  it('every argument builder carries the safety flags (no fsmonitor program, no hooks, no file transport, no symlinks), on every platform', () => {
    const builders = Object.entries(repoFileList).filter(([name, v]) => name.endsWith('Args') && typeof v === 'function') as [string, (root: string, isWindows?: boolean, head?: string) => string[]][]
    expect(builders.map(([name]) => name).sort()).toEqual(['commonDirArgs', 'lsFilesArgs', 'lsSubmoduleArgs', 'renamedArgs', 'toplevelArgs'])
    for (const [name, build] of builders) {
      for (const isWindows of [false, true]) {
        const args = build('/r', isWindows, 'c'.repeat(40))
        expect(args.slice(0, 10), `${name} on ${isWindows ? 'Windows' : 'POSIX'}`).toEqual(safetyFlags(isWindows))
        for (const flag of ['core.fsmonitor=false', 'protocol.file.allow=never', 'core.symlinks=false', 'core.longpaths=true']) expect(args, `${name}: ${flag}`).toContain(flag)
        expect(args).toContain(isWindows ? 'core.hooksPath=NUL' : 'core.hooksPath=/dev/null')
      }
      // With no platform named, the builder asks the one it runs on.
      const head = 'c'.repeat(40)
      expect(build('/r', undefined, head)).toEqual(build('/r', process.platform === 'win32', head))
    }
  })

  it('parses -z output: names with spaces, quotes, newlines and non-ASCII letters arrive as written', () => {
    expect(parseLsFiles('src/a.ts\0src/my file.ts\0src/a"b.ts\0src/new\nline.ts\0src/café.ts\0src/日本/データ.ts\0src/😀.ts\0').names).toEqual([
      'src/a.ts',
      'src/my file.ts',
      'src/a"b.ts',
      'src/new\nline.ts',
      'src/café.ts',
      'src/日本/データ.ts',
      'src/😀.ts'
    ])
  })

  it('parses plain output, one name a line, undoing git C quoting (octal UTF-8 bytes and escapes)', () => {
    const out = [
      'src/a.ts',
      '"src/caf\\303\\251.ts"',
      '"src/\\346\\227\\245\\346\\234\\254/x.ts"',
      '"src/\\360\\237\\230\\200.ts"',
      '"src/a\\"b.ts"',
      '"src/new\\nline.ts"',
      '"src/tab\\there.ts"',
      '"src/back\\\\slash.ts"',
      '"src/\\a\\b\\f\\r\\v.ts"',
      '"src/odd\\q.ts"',
      'src/ spaced .ts',
      '',
      ''
    ].join('\n')
    expect(parseLsFiles(out).names).toEqual([
      'src/a.ts',
      'src/café.ts',
      'src/日本/x.ts',
      'src/😀.ts',
      'src/a"b.ts',
      'src/new\nline.ts',
      'src/tab\there.ts',
      'src/back\\slash.ts',
      'src/\x07\b\f\r\v.ts',
      'src/oddq.ts',
      'src/ spaced .ts'
    ])
    // Windows line ends from a plain listing are not part of the name.
    expect(parseLsFiles('a.ts\r\nb.ts\r\n').names).toEqual(['a.ts', 'b.ts'])
  })

  it('sets apart names that are not valid UTF-8 (they decode with U+FFFD, so no read would find them), and drops duplicates', () => {
    expect(parseLsFiles('a.ts\0a.ts\0b�.ts\0c�.ts\0')).toEqual({ names: ['a.ts'], unreadable: ['b�.ts', 'c�.ts'] })
    expect(parseLsFiles('"b\\377.ts"\na.ts\n')).toEqual({ names: ['a.ts'], unreadable: ['b�.ts'] })
    // A name that really holds U+FFFD reads the same and is set apart the same way.
    expect(parseLsFiles('src/real-�.ts\0').unreadable).toEqual(['src/real-�.ts'])
    expect(parseLsFiles('')).toEqual({ names: [], unreadable: [] })
  })

  it('parses a tagged listing: H (and other states) tracked, ? untracked, a trailing slash a nested repository', () => {
    const out = ['? b.ts', '? nested/', '? sub/inner/', '? x�.ts', 'H a.ts', 'S skip.ts', 'H y�.ts', 'H a.ts', ''].join('\0')
    expect(parseTaggedListing(out)).toEqual({
      tracked: ['a.ts', 'skip.ts'],
      untracked: ['b.ts', 'nested/', 'sub/inner/'],
      unreadableTracked: ['y�.ts'],
      unreadableUntracked: ['x�.ts']
    })
    // Plain (test) output works too.
    expect(parseTaggedListing('H "caf\\303\\251.ts"\n? b.ts\n')).toEqual({ tracked: ['café.ts'], untracked: ['b.ts'], unreadableTracked: [], unreadableUntracked: [] })
  })

  it('unquotes only a quoted name', () => {
    expect(unquoteGitPath('plain.ts')).toBe('plain.ts')
    expect(unquoteGitPath('"')).toBe('"')
    expect(unquoteGitPath('"x.ts"')).toBe('x.ts')
    // A trailing lone backslash stays.
    expect(unquoteGitPath('"x\\"')).toBe('x\\')
  })

  it('merges the submodule listing: its files join, the gitlink entry for the submodule folder goes', () => {
    const own = ['.gitmodules', 'libs/shared', 'src/main.ts', 'src/new.ts']
    const recursed = ['.gitmodules', 'libs/shared/lib/util.ts', 'libs/shared/lib/more.ts', 'src/main.ts']
    expect(mergeListings(own, recursed)).toEqual(['.gitmodules', 'libs/shared/lib/more.ts', 'libs/shared/lib/util.ts', 'src/main.ts', 'src/new.ts'])
    // No submodule listing: the own listing as it was, sorted.
    expect(mergeListings(['b.ts', 'a.ts'], [])).toEqual(['a.ts', 'b.ts'])
  })
})

describe('repoFileList: folders no map reads', () => {
  it('the ignored folders and suffixes: generated or third-party code no world shows', () => {
    expect([...IGNORED_DIRS].sort()).toEqual(['.next', '.venv', '__pycache__', 'bower_components', 'build', 'coverage', 'dist', 'node_modules', 'out', 'target', 'vendor', 'venv'])
    expect(isIgnoredPath('node_modules/x/index.js')).toBe(true)
    expect(isIgnoredPath('packages/a/node_modules/x/index.js')).toBe(true)
    expect(isIgnoredPath('src/app.min.js')).toBe(true)
    expect(isIgnoredPath('src/app.min.css')).toBe(true)
    expect(isIgnoredPath('src/app.bundle.js')).toBe(true)
    expect(isIgnoredPath('src/build.ts')).toBe(false)
    // Only folders count: a file named like an ignored folder stays.
    expect(isIgnoredPath('src/vendor')).toBe(false)
  })

  it('the skip folders: the ignored ones plus version control, tox environments and .NET build output', () => {
    for (const d of IGNORED_DIRS) expect(SKIP_DIRS.has(d)).toBe(true)
    for (const d of ['.git', '.hg', '.svn', '.tox', 'obj']) expect(SKIP_DIRS.has(d)).toBe(true)
    expect(SKIP_DIRS.has('bin')).toBe(false)
    expect(SKIP_DIRS.has('env')).toBe(false)
    expect(inSkippedPath('.tox/py311/lib/x.py')).toBe(true)
    expect(inSkippedPath('app/obj/Debug/x.cs')).toBe(true)
    expect(inSkippedPath('packages/x/node_modules/')).toBe(true)
    expect(inSkippedPath('src/app.bundle.js')).toBe(true)
    expect(inSkippedPath('src/obj.ts')).toBe(false)
    expect(inSkippedPath('bin/run.sh')).toBe(false)
  })

  it('WP4a #63: a tracked file is dropped in every skip folder but the build-output names a project also gives its own folders', () => {
    // Not vendor (third-party code) nor coverage (generated reports): the rule's own reason (review m3).
    expect([...OWN_OUTPUT_DIRS].sort()).toEqual(['build', 'dist', 'obj', 'out', 'target'])
    expect(inTrackedSkipPath('vendor/lib/v.go')).toBe(true)
    expect(inTrackedSkipPath('coverage/report.ts')).toBe(true)
    for (const d of OWN_OUTPUT_DIRS) expect(SKIP_DIRS.has(d), d).toBe(true)
    for (const d of SKIP_DIRS) expect(inTrackedSkipPath(`a/${d}/x.ts`), d).toBe(!OWN_OUTPUT_DIRS.has(d))
    expect(inTrackedSkipPath('.claude/worktrees/x/a.ts')).toBe(true)
    expect(inTrackedSkipPath('.claude/worktrees/x/')).toBe(true)
    expect(inTrackedSkipPath('worktrees/x/a.ts')).toBe(false)
    expect(inTrackedSkipPath('build/vendor.min.js')).toBe(true)
    expect(inTrackedSkipPath('build/node_modules/x.js')).toBe(true)
    expect(inTrackedSkipPath('node_modules')).toBe(false)
    expect(inTrackedSkipPath('node_modules/')).toBe(true)
    expect(inTrackedSkipPath('src/a.ts')).toBe(false)
  })

  it('the skip folders hold every folder name the file watcher skips: nested checkouts, caches, IDE files', () => {
    for (const d of WATCH_IGNORED_DIRS) expect(SKIP_DIRS.has(d), d).toBe(true)
    expect(inSkippedPath('.worktrees/feat/src/a.ts')).toBe(true)
    expect(inSkippedPath('.worktrees/feat/')).toBe(true)
    expect(inSkippedPath('web/.svelte-kit/out.js')).toBe(true)
  })

  it('.claude/worktrees (where Claude Code puts its worktrees) counts as one skip folder, at any depth', () => {
    expect(skipsDir('worktrees', '.claude')).toBe(true)
    expect(skipsDir('worktrees', 'src')).toBe(false)
    expect(skipsDir('worktrees', undefined)).toBe(false)
    expect(skipsDir('.worktrees', undefined)).toBe(true)
    expect(skipsDir('src', undefined)).toBe(false)
    expect(inSkippedPath('.claude/worktrees/x/')).toBe(true)
    expect(inSkippedPath('.claude/worktrees/x/src/a.ts')).toBe(true)
    expect(inSkippedPath('apps/web/.claude/worktrees/x/a.ts')).toBe(true)
    expect(inSkippedPath('.claude/settings.json')).toBe(false)
    expect(inSkippedPath('worktrees/x/a.ts')).toBe(false)
    expect(inSkippedPath('.claude/notes/worktrees/a.ts')).toBe(false)
  })
})

/** A fake git: answers by the -C folder and the listing kind; null is a refusal. */
function fakeGit(answers: Record<string, string | null>) {
  return vi.fn(async (args: string[]): Promise<string | null> => {
    const dir = args[args.indexOf('-C') + 1]
    const kind = args.includes('--recurse-submodules') ? 'sub' : args.includes('--git-common-dir') ? 'common' : args.includes('rev-parse') ? 'top' : 'ls'
    const key = `${kind} ${dir}`
    if (!(key in answers)) throw new Error(`unexpected git ${key}`)
    return answers[key]
  })
}
const z = (...entries: string[]): string => entries.map((e) => `${e}\0`).join('')
const existsIn = (paths: string[]) => async (p: string): Promise<boolean> => paths.includes(p)

describe('repoFileList: listRepo, the whole listing of a repository', () => {
  it('is null when git refuses the folder', async () => {
    expect(await listRepo('/r', { git: fakeGit({ 'ls /r': null }), exists: existsIn(['/r/.git']) })).toBeNull()
  })

  it('keeps a drive or file-system root as it is (no trailing separator to trim)', async () => {
    expect(await listRepo('C:\\', { git: fakeGit({ 'ls C:\\': null }), exists: existsIn([]) })).toBeNull()
    expect(await listRepo('/', { git: fakeGit({ 'ls /': null }), exists: existsIn([]) })).toBeNull()
  })

  it('lists tracked and untracked files, sorted, and keeps a tracked file in a build-output folder (the code index reads what was committed)', async () => {
    const git = fakeGit({ 'ls /r': z('? b.ts', 'H a.ts', 'H build/gen.ts') })
    expect(await listRepo('/r/', { git, exists: existsIn(['/r/.git']) })).toEqual({ files: ['a.ts', 'b.ts', 'build/gen.ts'], unreadable: [], nestedCapped: false, nested: [] })
  })

  it('WP4a #63: drops committed dependency, environment, cache, version-control and worktree files; keeps committed build output', async () => {
    const git = fakeGit({
      'ls /r': z(
        'H src/a.ts',
        'H node_modules/dep/index.js',
        'H packages/x/node_modules/lib/index.js',
        'H bower_components/b/b.js',
        'H .venv/lib/site.py',
        'H __pycache__/a.cpython-311.pyc',
        'H env/pyvenv.cfg',
        'H env/lib/y.py',
        'H src/env/config.ts',
        'H .tox/py/x.py',
        'H .gradle/8.0/x.kt',
        'H web/.next/server.js',
        'H .worktrees/feat/a.ts',
        'H .claude/worktrees/y/a.ts',
        'H .claude/settings.json',
        'H web/jquery.min.js',
        'H src/app.bundle.js',
        'H build/linux/after-install.sh',
        'H out/main.js',
        'H dist/index.js',
        'H vendor/lib/v.go',
        'H target/gen.rs',
        'H app/obj/x.cs',
        'H coverage/report.ts',
        'H node_modules/x�.js',
        'H src/q�.ts'
      )
    })
    expect(await listRepo('/r', { git, exists: existsIn(['/r/.git']) })).toEqual({
      files: ['.claude/settings.json', 'app/obj/x.cs', 'build/linux/after-install.sh', 'dist/index.js', 'out/main.js', 'src/a.ts', 'src/env/config.ts', 'target/gen.rs'],
      unreadable: ['src/q�.ts'],
      nestedCapped: false, nested: []
    })
  })

  it('WP4a #63: a committed dependency folder does not come back through the submodule listing, nor is a submodule inside one followed', async () => {
    const git = fakeGit({
      'ls /r': z('H .gitmodules', 'H libs/shared', 'H node_modules/dep', 'H node_modules/top.js', 'H vendor/mod', 'H src/a.ts', 'H node_modules/n�.js'),
      'sub /r': z(
        '.gitmodules', 'libs/shared/x.ts', 'libs/shared/node_modules/d/i.js', 'node_modules/dep/i.js', 'node_modules/top.js',
        'vendor/mod/m.go', 'src/a.ts', 'node_modules/n�.js', 'libs/shared/node_modules/w�.js', 'libs/shared/w�.ts'
      )
    })
    expect(await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/.gitmodules']) })).toEqual({
      files: ['.gitmodules', 'libs/shared/x.ts', 'src/a.ts'],
      unreadable: ['libs/shared/w�.ts'],
      nestedCapped: false, nested: ['libs/shared']
    })
  })

  it('a virtual environment a submodule commits is told by its pyvenv.cfg, whatever its folder is called (review m5)', async () => {
    const git = fakeGit({
      'ls /r': z('H .gitmodules', 'H libs/shared', 'H src/a.ts'),
      'sub /r': z(
        '.gitmodules', 'src/a.ts', 'libs/shared/x.py', 'libs/shared/py311/pyvenv.cfg', 'libs/shared/py311/lib/site.py',
        'libs/shared/py311/lib/w�.py', 'libs/shared/env/config.py'
      )
    })
    expect(await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/.gitmodules']) })).toEqual({
      files: ['.gitmodules', 'libs/shared/env/config.py', 'libs/shared/x.py', 'src/a.ts'],
      unreadable: [],
      nestedCapped: false, nested: ['libs/shared']
    })
  })

  it('drops untracked files in skip folders and virtual environments before anything reads them', async () => {
    const git = fakeGit({
      'ls /r': z(
        'H src/a.ts',
        '? src/b.ts',
        '? packages/x/node_modules/lib/index.js',
        '? .venv/lib/site.py',
        '? .tox/py/x.py',
        '? app/obj/Debug/x.cs',
        '? env/pyvenv.cfg',
        '? env/lib/y.py',
        '? tools/py/pyvenv.cfg',
        '? tools/py/lib/z.py',
        '? src/env/config.ts',
        '? dist/app.bundle.js',
        '? src/app.bundle.js',
        '? node_modules/x�.js',
        '? src/q�.ts'
      )
    })
    expect(await listRepo('/r', { git, exists: existsIn(['/r/.git']) })).toEqual({
      files: ['src/a.ts', 'src/b.ts', 'src/env/config.ts'],
      unreadable: ['src/q�.ts'],
      nestedCapped: false, nested: []
    })
  })

  it('recurses into submodules declared at the root; the recursed listing replaces the tracked half, unreadable names included', async () => {
    const git = fakeGit({
      'ls /r': z('H .gitmodules', 'H libs/shared', 'H src/a.ts', 'H t�.ts', '? src/new.ts'),
      'sub /r': z('.gitmodules', 'libs/shared/x.ts', 'libs/shared/w�.ts', 'src/a.ts', 't�.ts')
    })
    expect(await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/.gitmodules']) })).toEqual({
      files: ['.gitmodules', 'libs/shared/x.ts', 'src/a.ts', 'src/new.ts'],
      unreadable: ['libs/shared/w�.ts', 't�.ts'],
      nestedCapped: false, nested: ['libs/shared']
    })
  })

  it('keeps the own listing when the submodule listing fails', async () => {
    const git = fakeGit({ 'ls /r': z('H .gitmodules', 'H libs/shared', 'H src/a.ts', 'H t�.ts'), 'sub /r': null })
    expect(await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/.gitmodules']) })).toEqual({
      files: ['.gitmodules', 'libs/shared', 'src/a.ts'],
      unreadable: ['t�.ts'],
      nestedCapped: false, nested: []
    })
  })

  it('finds submodules from the repository top when the folder is a subfolder of the repository', async () => {
    const git = fakeGit({
      'ls /r/services': z('H a.ts', 'H lib'),
      'top /r/services': '/r\n',
      'sub /r/services': z('a.ts', 'lib/x.ts')
    })
    expect(await listRepo('/r/services', { git, exists: existsIn(['/r/.gitmodules']) })).toEqual({ files: ['a.ts', 'lib/x.ts'], unreadable: [], nestedCapped: false, nested: ['lib'] })
  })

  it('a subfolder of a repository without submodules runs no submodule listing; nor does a failed top lookup', async () => {
    const git = fakeGit({ 'ls /r/services': z('H a.ts'), 'top /r/services': '/r\n' })
    expect(await listRepo('/r/services', { git, exists: existsIn([]) })).toEqual({ files: ['a.ts'], unreadable: [], nestedCapped: false, nested: [] })
    const refused = fakeGit({ 'ls /r/services': z('H a.ts'), 'top /r/services': null })
    expect(await listRepo('/r/services', { git: refused, exists: existsIn([]) })).toEqual({ files: ['a.ts'], unreadable: [], nestedCapped: false, nested: [] })
  })

  it('lists a nested repository (not a submodule) with its own listing, under the same rules, to the nesting limit', async () => {
    const git = fakeGit({
      'ls /r': z('H src/a.ts', '? tools/sdk/', '? notrepo/', '? node_modules/dep/', '? refused/'),
      'ls /r/tools/sdk': z('H index.ts', '? new.ts', '? node_modules/x.js', '? deeper/', '? n�.ts'),
      'ls /r/tools/sdk/deeper': z('H d.ts', '? d2/'),
      'ls /r/tools/sdk/deeper/d2': z('H e.ts', '? d3/'),
      'ls /r/refused': null
    })
    const exists = existsIn(['/r/.git', '/r/tools/sdk/.git', '/r/tools/sdk/deeper/.git', '/r/tools/sdk/deeper/d2/.git', '/r/tools/sdk/deeper/d2/d3/.git', '/r/refused/.git'])
    expect(NESTED_DEPTH).toBe(3)
    expect(await listRepo('/r', { git, exists })).toEqual({
      files: ['src/a.ts', 'tools/sdk/deeper/d.ts', 'tools/sdk/deeper/d2/e.ts', 'tools/sdk/index.ts', 'tools/sdk/new.ts'],
      unreadable: ['tools/sdk/n�.ts'],
      nestedCapped: false,
      nested: ['tools/sdk', 'tools/sdk/deeper', 'tools/sdk/deeper/d2']
    })
    // The dependency folder's repository is never listed, nor one past the limit.
    expect(git.mock.calls.map((c) => c[0][c[0].indexOf('-C') + 1])).not.toContain('/r/node_modules/dep')
    expect(git.mock.calls.map((c) => c[0][c[0].indexOf('-C') + 1])).not.toContain('/r/tools/sdk/deeper/d2/d3')
  })

  it('nested repositories share one file cap; the root repository is not cut', async () => {
    const many = (n: number, pre: string): string[] => Array.from({ length: n }, (_, i) => `H ${pre}${String(i).padStart(6, '0')}.ts`)
    const git = fakeGit({
      'ls /r': z(...many(5, 'root'), '? a/', '? b/'),
      'ls /r/a': z(...many(MAP_FILE_CAP - 2, 'f')),
      'ls /r/b': z(...many(5, 'g'))
    })
    const got = await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/a/.git', '/r/b/.git']) })
    expect(got?.nestedCapped).toBe(true)
    expect(got?.files.length).toBe(5 + MAP_FILE_CAP)
    expect(got?.files.filter((f) => f.startsWith('b/'))).toEqual(['b/g000000.ts', 'b/g000001.ts'])
  })

  it('a nested repository its caller skips is never listed, so it spends none of the shared cap (review M-2)', async () => {
    const many = (n: number, pre: string): string[] => Array.from({ length: n }, (_, i) => `H ${pre}${String(i).padStart(6, '0')}.ts`)
    const git = fakeGit({
      'ls /r': z(...many(2, 'root'), '? .superpowers/x/', '? .tools/', '? b/'),
      'ls /r/b': z(...many(5, 'g'), '? .inner/'),
      'ls /r/b/.inner': z('H i.ts')
    })
    // The caller is asked about each nested folder by its path from the top, as a folder entry.
    const asked: string[] = []
    const skipNested = (rel: string): boolean => {
      asked.push(rel)
      return rel.startsWith('.')
    }
    const exists = existsIn(['/r/.git', '/r/.superpowers/x/.git', '/r/.tools/.git', '/r/b/.git', '/r/b/.inner/.git'])
    const got = await listRepo('/r', { git, exists, skipNested })
    expect(got?.nestedCapped).toBe(false)
    expect(got?.files).toEqual(['b/.inner/i.ts', 'b/g000000.ts', 'b/g000001.ts', 'b/g000002.ts', 'b/g000003.ts', 'b/g000004.ts', 'root000000.ts', 'root000001.ts'])
    expect(got?.nested).toEqual(['b', 'b/.inner'])
    expect(asked).toEqual(['.superpowers/x/', '.tools/', 'b/', 'b/.inner/'])
    expect(git.mock.calls.map((c) => c[0][c[0].indexOf('-C') + 1])).toEqual(['/r', '/r/b', '/r/b/.inner'])
  })

  it('runs every git with the safety flags: the listing, the submodule listing, the top lookup and the nested listings', async () => {
    const git = fakeGit({
      'ls /r/services': z('H a.ts', '? sdk/'),
      'top /r/services': '/r\n',
      'sub /r/services': z('a.ts'),
      'ls /r/services/sdk': z('H b.ts')
    })
    await listRepo('/r/services', { git, exists: existsIn(['/r/.gitmodules', '/r/services/sdk/.git']), platform: 'win32' })
    expect(git).toHaveBeenCalledTimes(4)
    for (const [args] of git.mock.calls) expect(args.slice(0, 10)).toEqual(safetyFlags(true))
  })

  it('never lists a nested checkout of this same repository (a worktree: its .git is a file into our own git), but lists a separate repository checked out with a .git file', async () => {
    const git = fakeGit({
      'ls /r': z('H src/a.ts', '? wt/feat/', '? libs/ext/', '? .worktrees/x/', '? .claude/worktrees/y/', '? odd/'),
      'common /r': '/r/.git\n',
      'common /r/wt/feat': '/r/.git\n',
      'common /r/libs/ext': '/elsewhere/ext.git\n',
      'common /r/odd': null,
      'ls /r/libs/ext': z('H e.ts'),
      'ls /r/odd': z('H o.ts')
    })
    const has = ['/r/.git', '/r/wt/feat/.git', '/r/libs/ext/.git', '/r/.worktrees/x/.git', '/r/.claude/worktrees/y/.git', '/r/odd/.git']
    const isFile = existsIn(['/r/wt/feat/.git', '/r/libs/ext/.git', '/r/odd/.git'])
    expect(await listRepo('/r', { git, exists: existsIn(has), isFile, platform: 'linux' })).toEqual({
      files: ['libs/ext/e.ts', 'odd/o.ts', 'src/a.ts'],
      unreadable: [],
      nestedCapped: false,
      nested: ['libs/ext', 'odd']
    })
    const asked = git.mock.calls.map((c) => c[0][c[0].indexOf('-C') + 1])
    // The skip folders are never asked about at all; our own git's folder is asked once; the worktree is never listed.
    expect(asked).not.toContain('/r/.worktrees/x')
    expect(asked).not.toContain('/r/.claude/worktrees/y')
    expect(asked.filter((d) => d === '/r')).toHaveLength(2)
    expect(git.mock.calls.some((c) => c[0].includes('ls-files') && c[0].includes('/r/wt/feat'))).toBe(false)
  })

  it('compares git folders by the platform: case folded on Windows and macOS, as written on Linux', async () => {
    const answers = { 'ls /r': z('H a.ts', '? wt/'), 'common /r': 'C:/Repo/.git\n', 'common /r/wt': 'c:/repo/.GIT/\n', 'ls /r/wt': z('H b.ts') }
    const deps = (platform: NodeJS.Platform) => ({ git: fakeGit(answers), exists: existsIn(['/r/.git', '/r/wt/.git']), isFile: existsIn(['/r/wt/.git']), platform })
    expect((await listRepo('/r', deps('win32')))?.files).toEqual(['a.ts'])
    expect((await listRepo('/r', deps('darwin')))?.files).toEqual(['a.ts'])
    expect((await listRepo('/r', deps('linux')))?.files).toEqual(['a.ts', 'wt/b.ts'])
  })

  it('compares a worktree inside a nested repository with that repository as well', async () => {
    const git = fakeGit({
      'ls /r': z('H a.ts', '? sdk/'),
      'ls /r/sdk': z('H s.ts', '? wt/'),
      'common /r/sdk/wt': '/r/sdk/.git\n',
      'common /r': '/r/.git\n',
      'common /r/sdk': '/r/sdk/.git\n'
    })
    const got = await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/sdk/.git', '/r/sdk/wt/.git']), isFile: existsIn(['/r/sdk/wt/.git']), platform: 'linux' })
    expect(got?.files).toEqual(['a.ts', 'sdk/s.ts'])
    expect(got?.nested).toEqual(['sdk'])
  })

  it('a submodule inside a nested repository joins the nested list under its path; one not checked out (no files of its own) does not', async () => {
    const git = fakeGit({
      'ls /r': z('H a.ts', 'H .gitmodules', 'H empty', '? sdk/'),
      'sub /r': z('.gitmodules', 'a.ts'),
      'ls /r/sdk': z('H .gitmodules', 'H s.ts', 'H third/lib'),
      'sub /r/sdk': z('.gitmodules', 's.ts', 'third/lib/v.ts')
    })
    const got = await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/.gitmodules', '/r/sdk/.git', '/r/sdk/.gitmodules']) })
    expect(got?.files).toEqual(['.gitmodules', 'a.ts', 'empty', 'sdk/.gitmodules', 'sdk/s.ts', 'sdk/third/lib/v.ts'])
    expect(got?.nested).toEqual(['sdk', 'sdk/third/lib'])
  })

  describe('a worktree is told apart without git as well (fails closed)', () => {
    // A worktree's .git file names its git folder: <the repository's .git>/worktrees/<name>.
    const texts = (files: Record<string, string>) => async (p: string): Promise<string | null> => (p in files ? files[p] : null)

    it('git refuses rev-parse: a .git file pointing into the root repository\'s .git/worktrees is still skipped, absolute or relative', async () => {
      const git = fakeGit({
        'ls /r': z('H a.ts', '? wt/', '? rel/', '? other/'),
        'common /r/other': null,
        'common /r': null,
        'ls /r/other': z('H o.ts')
      })
      const readText = texts({
        '/r/wt/.git': 'gitdir: /r/.git/worktrees/wt\n',
        '/r/rel/.git': 'gitdir: ../.git/worktrees/rel\r\n',
        '/r/other/.git': 'gitdir: /elsewhere/.git/worktrees/other\n'
      })
      const exists = existsIn(['/r/.git', '/r/wt/.git', '/r/rel/.git', '/r/other/.git'])
      const isFile = existsIn(['/r/wt/.git', '/r/rel/.git', '/r/other/.git'])
      const got = await listRepo('/r', { git, exists, isFile, readText, platform: 'linux' })
      expect(got?.files).toEqual(['a.ts', 'other/o.ts'])
      expect(got?.nested).toEqual(['other'])
      // The match needs no git at all.
      const asked = git.mock.calls.map((c) => c[0][c[0].indexOf('-C') + 1])
      expect(asked).not.toContain('/r/wt')
      expect(asked).not.toContain('/r/rel')
    })

    it('a git too old for --path-format echoes it back: that answer (more than one line, or not absolute) is no answer, and the .git file decides', async () => {
      const git = fakeGit({
        'ls /r': z('H a.ts', '? wt/', '? sep/'),
        'common /r/sep': '--path-format=absolute\n.git\n',
        'common /r': '.git\n',
        'ls /r/sep': z('H s.ts')
      })
      const readText = texts({ '/r/wt/.git': 'gitdir: /r/.git/worktrees/wt\n', '/r/sep/.git': 'gitdir: /r/sep.git\n' })
      const got = await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/wt/.git', '/r/sep/.git']), isFile: existsIn(['/r/wt/.git', '/r/sep/.git']), readText, platform: 'linux' })
      expect(got?.files).toEqual(['a.ts', 'sep/s.ts'])
      // An old git's answer never matches another old answer: both are no answer.
      expect(got?.nested).toEqual(['sep'])
    })

    it('compares the .git file by the platform: Windows paths, case folded, backslashes and all', async () => {
      const git = fakeGit({ 'ls C:/R': z('H a.ts', '? wt/'), 'common C:/R/wt': null, 'common C:/R': null, 'ls C:/R/wt': z('H w.ts') })
      const deps = (platform: NodeJS.Platform) => ({
        git,
        exists: existsIn(['C:/R/.git', 'C:/R/wt/.git']),
        isFile: existsIn(['C:/R/wt/.git']),
        readText: texts({ 'C:/R/wt/.git': 'gitdir: c:\\r\\.git\\worktrees\\wt\n' }),
        platform
      })
      expect((await listRepo('C:/R', deps('win32')))?.files).toEqual(['a.ts'])
      expect((await listRepo('C:/R', deps('linux')))?.files).toEqual(['a.ts', 'wt/w.ts'])
    })

    it('a .git file with no gitdir line, or one that cannot be read, is left to git', async () => {
      const git = fakeGit({ 'ls /r': z('H a.ts', '? a/', '? b/'), 'common /r/a': null, 'common /r/b': null, 'ls /r/a': z('H x.ts'), 'ls /r/b': z('H y.ts') })
      const got = await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/a/.git', '/r/b/.git']), isFile: existsIn(['/r/a/.git', '/r/b/.git']), readText: texts({ '/r/a/.git': 'not a pointer\n' }), platform: 'linux' })
      expect(got?.files).toEqual(['a.ts', 'a/x.ts', 'b/y.ts'])
    })
  })

  it('walks a nested repository git refuses as a plain folder, under the shared cap; without a walk it is left out', async () => {
    const answers = { 'ls /r': z('H a.ts', '? refused/', '? sdk/'), 'ls /r/refused': null, 'ls /r/sdk': z('H s.ts') }
    const walk = vi.fn(async () => ({ files: ['w.ts', 'deep/x.ts'], unreadable: ['q\uFFFD.ts'], capped: false }))
    const exists = existsIn(['/r/.git', '/r/refused/.git', '/r/sdk/.git'])
    expect(await listRepo('/r', { git: fakeGit(answers), exists, walk })).toEqual({
      files: ['a.ts', 'refused/deep/x.ts', 'refused/w.ts', 'sdk/s.ts'],
      unreadable: ['refused/q\uFFFD.ts'],
      nestedCapped: false,
      nested: ['refused', 'sdk']
    })
    expect(walk).toHaveBeenCalledWith('/r/refused', MAP_FILE_CAP)
    expect(await listRepo('/r', { git: fakeGit(answers), exists })).toEqual({ files: ['a.ts', 'sdk/s.ts'], unreadable: [], nestedCapped: false, nested: ['sdk'] })
  })

  it('a walked nested repository spends the shared budget, and a capped walk says the nested repositories were cut', async () => {
    const many = (n: number, pre: string): string[] => Array.from({ length: n }, (_, i) => `H ${pre}${String(i).padStart(6, '0')}.ts`)
    const git = fakeGit({ 'ls /r': z('H a.ts', '? a/', '? b/'), 'ls /r/a': z(...many(MAP_FILE_CAP - 2, 'f')), 'ls /r/b': null })
    const walk = vi.fn(async (_dir: string, cap: number) => ({ files: ['x.ts', 'y.ts', 'z.ts'].slice(0, cap), unreadable: [], capped: true }))
    const got = await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/a/.git', '/r/b/.git']), walk })
    expect(walk).toHaveBeenCalledWith('/r/b', 2)
    expect(got?.nestedCapped).toBe(true)
    expect(got?.files.length).toBe(1 + MAP_FILE_CAP)
  })

  it('starts no git for a nested repository once the shared budget is spent, and says the nested repositories were cut', async () => {
    const many = (n: number, pre: string): string[] => Array.from({ length: n }, (_, i) => `H ${pre}${String(i).padStart(6, '0')}.ts`)
    const git = fakeGit({ 'ls /r': z('H a.ts', '? a/', '? b/', '? c/'), 'ls /r/a': z(...many(MAP_FILE_CAP, 'f')) })
    const walk = vi.fn(async () => ({ files: [], unreadable: [], capped: false }))
    const got = await listRepo('/r', { git, exists: existsIn(['/r/.git', '/r/a/.git', '/r/b/.git', '/r/c/.git']), walk })
    expect(got?.nestedCapped).toBe(true)
    expect(got?.nested).toEqual(['a'])
    expect(git).toHaveBeenCalledTimes(2)
    expect(walk).not.toHaveBeenCalled()
  })

  it('a budget spent exactly, with only worktrees of the repository after it, cuts nothing: no note, and no more git', async () => {
    const many = (n: number, pre: string): string[] => Array.from({ length: n }, (_, i) => `H ${pre}${String(i).padStart(6, '0')}.ts`)
    const git = fakeGit({ 'ls /r': z('H a.ts', '? a/', '? wt1/', '? wt2/', '? notrepo/'), 'ls /r/a': z(...many(MAP_FILE_CAP, 'f')) })
    const readText = async (p: string): Promise<string | null> => (p.startsWith('/r/wt') ? `gitdir: /r/.git/worktrees/${p.split('/')[2]}\n` : null)
    const got = await listRepo('/r', {
      git,
      exists: existsIn(['/r/.git', '/r/a/.git', '/r/wt1/.git', '/r/wt2/.git']),
      isFile: existsIn(['/r/wt1/.git', '/r/wt2/.git']),
      readText,
      platform: 'linux'
    })
    expect(got?.nestedCapped).toBe(false)
    expect(got?.files.length).toBe(1 + MAP_FILE_CAP)
    expect(git).toHaveBeenCalledTimes(2)
    // A real repository after the spent budget is still cut, worktree or not before it.
    const more = fakeGit({ 'ls /r': z('H a.ts', '? a/', '? wt1/', '? z/'), 'ls /r/a': z(...many(MAP_FILE_CAP, 'f')) })
    const cut = await listRepo('/r', {
      git: more,
      exists: existsIn(['/r/.git', '/r/a/.git', '/r/wt1/.git', '/r/z/.git']),
      isFile: existsIn(['/r/wt1/.git']),
      readText,
      platform: 'linux'
    })
    expect(cut?.nestedCapped).toBe(true)
    expect(more).toHaveBeenCalledTimes(2)
  })

  it('keeps at most the cap of unreadable names', async () => {
    const bad = Array.from({ length: MAP_FILE_CAP + 3 }, (_, i) => `H x${i}�.ts`)
    const got = await listRepo('/r', { git: fakeGit({ 'ls /r': z(...bad) }), exists: existsIn(['/r/.git']) })
    expect(got?.unreadable.length).toBe(MAP_FILE_CAP)
  })
})
