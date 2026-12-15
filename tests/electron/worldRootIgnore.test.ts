import { describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { foldsCaseAt, parseRootIgnore, readGitIgnore, readRootIgnore } from '../../src/main/world/rootIgnore'

describe('rootIgnore: the plain patterns of a walked folder\'s own .gitignore', () => {
  it('a name or glob with no slash matches at any depth, files and folders alike', () => {
    const ig = parseRootIgnore('# a comment\n\n*.log\ngenerated\ntmp?.ts   \n')
    expect(ig('app.log', false)).toBe(true)
    expect(ig('src/deep/app.log', false)).toBe(true)
    expect(ig('generated', true)).toBe(true)
    expect(ig('src/generated', true)).toBe(true)
    expect(ig('src/generated', false)).toBe(true)
    expect(ig('src/tmp1.ts', false)).toBe(true)
    expect(ig('src/tmp12.ts', false)).toBe(false)
    expect(ig('src/app.ts', false)).toBe(false)
    // A comment line is not a pattern.
    expect(ig('# a comment', false)).toBe(false)
  })

  it('a trailing slash matches folders only', () => {
    const ig = parseRootIgnore('cache/\n')
    expect(ig('cache', true)).toBe(true)
    expect(ig('src/cache', true)).toBe(true)
    expect(ig('cache', false)).toBe(false)
  })

  it('a leading or inner slash anchors the pattern to the folder', () => {
    const ig = parseRootIgnore('/root-only.ts\nsrc/gen\n/build/\n')
    expect(ig('root-only.ts', false)).toBe(true)
    expect(ig('sub/root-only.ts', false)).toBe(false)
    expect(ig('src/gen', true)).toBe(true)
    expect(ig('pkg/src/gen', true)).toBe(false)
    expect(ig('build', true)).toBe(true)
    expect(ig('pkg/build', true)).toBe(false)
  })

  it('** is any number of folders: a leading **/ floats the rest, a trailing /** is everything inside the folder (not the folder), an inner /**/ is zero or more folders, a lone ** is everything', () => {
    const ig = parseRootIgnore('**/fixtures/big\nlogs/**\na/**/b\n')
    expect(ig('fixtures/big', true)).toBe(true)
    expect(ig('a/b/fixtures/big', false)).toBe(true)
    expect(ig('a/fixtures', true)).toBe(false)
    expect(ig('logs', true)).toBe(false)
    expect(ig('logs/app.log', false)).toBe(true)
    expect(ig('logs/deep', true)).toBe(true)
    expect(ig('a/logs/app.log', false)).toBe(false)
    expect(ig('a/b', false)).toBe(true)
    expect(ig('a/x/y/b', true)).toBe(true)
    expect(ig('a/xb', false)).toBe(false)
    const every = parseRootIgnore('**\n')
    expect(every('x', false)).toBe(true)
    expect(every('d/e/f', true)).toBe(true)
    expect(parseRootIgnore('**/**/tmp\n')('a/tmp', true)).toBe(true)
  })

  // HOLD-B #87 (WP1 F3): a file name may hold a line break on Linux and macOS, and git still matches it.
  it('** matches names that hold a line break, as git does', () => {
    const ig = parseRootIgnore('src/**\n**/x.ts\nout/**/y\n')
    for (const name of ['src/a\nb.ts', 'src/a\rb.ts', 'src/a b.ts', 'src/a b.ts']) expect(ig(name, false), JSON.stringify(name)).toBe(true)
    expect(ig('src/new\nfolder/a.ts', false)).toBe(true)
    expect(ig('line\nbreak/x.ts', false)).toBe(true)
    expect(ig('out/a\nb/y', false)).toBe(true)
    expect(parseRootIgnore('**\n')('a\nb', false)).toBe(true)
    expect(ig('elsewhere/a\nb.ts', false)).toBe(false)
  })

  it('a leading ! re-includes what an earlier line left out; the last line that matches decides, as in git', () => {
    const top = parseRootIgnore('/*\n!/src\n!package.json\n')
    expect(top('src', true)).toBe(false)
    expect(top('lib', true)).toBe(true)
    expect(top('package.json', false)).toBe(false)
    expect(top('README.md', false)).toBe(true)
    const only = parseRootIgnore('*\n!*/\n!*.ts\n')
    expect(only('src', true)).toBe(false)
    expect(only('a.ts', false)).toBe(false)
    expect(only('src/deep/b.ts', false)).toBe(false)
    expect(only('a.md', false)).toBe(true)
    expect(only('src/b.md', false)).toBe(true)
    // Order matters: a later exclusion wins over an earlier re-inclusion.
    expect(parseRootIgnore('*.log\n!keep.log\n*.log\n')('keep.log', false)).toBe(true)
    expect(parseRootIgnore('*.log\n!keep.log\n')('keep.log', false)).toBe(false)
    // A lone ! is no pattern.
    expect(parseRootIgnore('!\n')('a', false)).toBe(false)
  })

  it('leaves out a pattern with an empty part', () => {
    expect(parseRootIgnore('a//b\n')('a/b', true)).toBe(false)
    // Regex characters in a name are literal.
    expect(parseRootIgnore('a+b.(x)\n')('a+b.(x)', false)).toBe(true)
  })

  it('reads character classes and backslash escapes as git does, never dropping the line (privacy audit B2)', () => {
    const ig = parseRootIgnore('[ab].js\n\\#lit.py\n\\!bang.ts\nkey[0-9].pem\nv[!x].md\nw[^x].md\nn[[:digit:]].log\n[]]z\nq[\\]]r\nsp\\ \nd[a-].txt\n')
    expect(ig('a.js', false)).toBe(true)
    expect(ig('src/b.js', false)).toBe(true)
    expect(ig('c.js', false)).toBe(false)
    expect(ig('#lit.py', false)).toBe(true)
    expect(ig('!bang.ts', false)).toBe(true)
    expect(ig('key7.pem', false)).toBe(true)
    expect(ig('keyx.pem', false)).toBe(false)
    expect(ig('va.md', false)).toBe(true)
    expect(ig('vx.md', false)).toBe(false)
    expect(ig('wa.md', false)).toBe(true)
    expect(ig('wx.md', false)).toBe(false)
    expect(ig('n5.log', false)).toBe(true)
    expect(ig('nx.log', false)).toBe(false)
    expect(ig(']z', false)).toBe(true)
    expect(ig('q]r', false)).toBe(true)
    // An escaped trailing space stays part of the name; an unescaped one is trimmed.
    expect(ig('sp ', false)).toBe(true)
    expect(ig('sp', false)).toBe(false)
    expect(ig('d-.txt', false)).toBe(true)
    expect(ig('da.txt', false)).toBe(true)
    // A range whose end is escaped.
    expect(parseRootIgnore('u[a-\\c].x\n')('ub.x', false)).toBe(true)
    expect(parseRootIgnore('u[a-\\c].x\n')('ud.x', false)).toBe(false)
    // A class never matches the folder separator, negated or not.
    expect(parseRootIgnore('/a[/]b\n/a[!x]b\n/a[[:punct:]]b\n')('a/b', false)).toBe(false)
    // Case follows foldCase, as for any other pattern.
    expect(parseRootIgnore('[a-c].md\n', { foldCase: true })('B.md', false)).toBe(true)
    expect(parseRootIgnore('[a-c].md\n')('B.md', false)).toBe(false)
  })

  it('a run of stars inside one part reads as one star: it never crosses a /', () => {
    const ig = parseRootIgnore('a***b.txt\n')
    expect(ig('ab.txt', false)).toBe(true)
    expect(ig('axxb.txt', false)).toBe(true)
    expect(ig('a/b.txt', false)).toBe(false)
  })

  it('a bracket git could not read fails closed: it matches any run within its part (privacy audit B2)', () => {
    for (const line of ['secret[s', 'secret[[:nope:]]', 'secret[[:digit', 'secret[\\', 'secret[a-\\']) {
      const ig = parseRootIgnore(`${line}\n`)
      expect(ig('secrets', true), line).toBe(true)
      expect(ig('secret', false), line).toBe(true)
      expect(ig('other', false), line).toBe(false)
    }
    // A lone trailing backslash is kept as a literal (no file name holds one on Windows; elsewhere it is exact).
    expect(parseRootIgnore('x\\\n')('x\\', false)).toBe(true)
  })

  it('an empty file ignores nothing', () => {
    expect(parseRootIgnore('')('a.ts', false)).toBe(false)
  })

  it('reads the folder\'s own .gitignore; none, or one it cannot read, is undefined', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'root-ignore-'))
    try {
      expect(await readRootIgnore(dir)).toBeUndefined()
      fs.writeFileSync(path.join(dir, '.gitignore'), 'out-of-here/\r\n')
      const ig = await readRootIgnore(dir)
      expect(ig?.('out-of-here', true)).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // WP5, WP1 F1: git matches ignoring case when core.ignorecase is on, which it sets on a file system that folds case.
  it('matches ignoring case only when asked to', () => {
    const exact = parseRootIgnore('Build/\n*.LOG\n')
    expect(exact('build', true)).toBe(false)
    expect(exact('a.log', false)).toBe(false)
    expect(exact('Build', true)).toBe(true)
    const folded = parseRootIgnore('Build/\n*.LOG\n', { foldCase: true })
    expect(folded('build', true)).toBe(true)
    expect(folded('src/a.log', false)).toBe(true)
    expect(parseRootIgnore('*.log\n!Keep.log\n', { foldCase: true })('keep.LOG', false)).toBe(false)
  })

  it('asks the folder\'s file system whether it folds case, as git does: the .gitignore under another case is the same file', async () => {
    const ids = (map: Record<string, { dev: bigint | number; ino: bigint | number }>) =>
      async (p: string) => {
        const id = map[path.basename(p)]
        if (!id) throw new Error('ENOENT')
        return id
      }
    expect(await foldsCaseAt('/r', ids({ '.gitignore': { dev: 1n, ino: 9n }, '.GITIGNORE': { dev: 1n, ino: 9n } }))).toBe(true)
    expect(await foldsCaseAt('/r', ids({ '.gitignore': { dev: 1n, ino: 9n }, '.GITIGNORE': { dev: 1n, ino: 8n } }))).toBe(false)
    expect(await foldsCaseAt('/r', ids({ '.gitignore': { dev: 1n, ino: 9n }, '.GITIGNORE': { dev: 2n, ino: 9n } }))).toBe(false)
    expect(await foldsCaseAt('/r', ids({ '.gitignore': { dev: 1n, ino: 9n } }))).toBe(false)
    // No file ids (0), or no .gitignore at all: the platform decides (Windows and macOS fold case).
    const byPlatform = process.platform === 'win32' || process.platform === 'darwin'
    expect(await foldsCaseAt('/r', ids({ '.gitignore': { dev: 1, ino: 0 } }))).toBe(byPlatform)
    expect(await foldsCaseAt('/r', ids({}))).toBe(byPlatform)
  })

  // WP6 fix round 2, W2-1 (F09): the .gitignore is read as a source file is, so one linked to a file outside the folder
  // applies none of that file's rules; one linked to a file inside the folder (or the outer project) still applies.
  it('W2-1: a .gitignore whose real path leaves the folder is not read, one inside it (or inside `within`) is', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'root-ignore-link-'))
    try {
      const root = path.join(dir, 'repo')
      fs.mkdirSync(path.join(root, 'nested'), { recursive: true })
      fs.writeFileSync(path.join(root, '.gitignore'), 'secret-rules/\n')
      fs.writeFileSync(path.join(root, 'nested', '.gitignore'), 'nested-rules/\n')
      const outside = path.join(dir, 'elsewhere', '.gitignore')
      const linkedOut = async (p: string): Promise<string> => (p.endsWith('.gitignore') ? outside : p)
      expect(await readRootIgnore(root, { real: linkedOut })).toBeUndefined()
      expect((await readRootIgnore(root, { real: async (p) => p }))?.('secret-rules', true)).toBe(true)
      // A nested folder's .gitignore linked to the outer project's: inside the project, so it applies.
      const toOuter = async (p: string): Promise<string> => (p === path.join(root, 'nested', '.gitignore') ? path.join(root, '.gitignore') : p)
      expect(await readRootIgnore(path.join(root, 'nested'), { real: toOuter })).toBeUndefined()
      const outer = await readRootIgnore(path.join(root, 'nested'), { real: toOuter, within: root })
      expect(outer?.('secret-rules', true)).toBe(true)
      expect(outer?.('nested-rules', true)).toBe(false)
      // A real link on disk, where this machine can make one.
      fs.mkdirSync(path.dirname(outside))
      fs.writeFileSync(outside, 'src/\n')
      fs.rmSync(path.join(root, '.gitignore'))
      let linked = true
      try {
        fs.symlinkSync(outside, path.join(root, '.gitignore'), 'file')
      } catch {
        linked = false // Windows without developer mode cannot make file links; the injected cases cover it
      }
      if (linked) expect(await readRootIgnore(root)).toBeUndefined()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads a real folder\'s case rule into its matcher', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'root-ignore-case-'))
    try {
      fs.writeFileSync(path.join(dir, '.gitignore'), 'Dist/\n')
      const folds = await foldsCaseAt(dir)
      expect(folds).toBe(fs.existsSync(path.join(dir, '.GITIGNORE')))
      expect((await readRootIgnore(dir))?.('dist', true)).toBe(folds)
      const same = async () => ({ dev: 1n, ino: 5n })
      expect((await readRootIgnore(dir, { fileId: same }))?.('dist', true)).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('readGitIgnore: what git itself ignores (privacy audit B2)', () => {
  const ls = (out: string) => async (args: string[]) => (args[0] === 'rev-parse' ? 'true\n' : out)
  it('an ignored folder covers everything under it; an ignored file only itself; a tracked or unlisted path is not ignored', async () => {
    const ig = await readGitIgnore(ls('build/\0a/b/\0a/gen.md\0odd name\nx.md\0'), '/r', () => {})
    expect(ig).not.toBeNull()
    expect(ig!('build', true)).toBe(true)
    expect(ig!('build/x/y.md', false)).toBe(true)
    expect(ig!('a/b', true)).toBe(true)
    expect(ig!('a/b/c.md', false)).toBe(true)
    expect(ig!('a/gen.md', false)).toBe(true)
    expect(ig!('odd name\nx.md', false)).toBe(true)
    expect(ig!('a', true)).toBe(false)
    expect(ig!('a/ok.md', false)).toBe(false)
    expect(ig!('build', false)).toBe(false)
    expect(ig!('a/gen.md', true)).toBe(false)
    expect(ig!('/x', false)).toBe(false)
  })
  it('asks git with argv only: rev-parse, then ls-files of ignored untracked paths, -z', async () => {
    const calls: string[][] = []
    await readGitIgnore(async (args, cwd) => { calls.push([cwd, ...args]); return args[0] === 'rev-parse' ? 'true' : '' }, '/r', () => {})
    expect(calls).toEqual([
      ['/r', 'rev-parse', '--is-inside-work-tree'],
      ['/r', 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']
    ])
  })
  it('null, unlogged, outside a work tree (not a repository, or inside .git)', async () => {
    const log = vi.fn()
    const notRepo = Object.assign(new Error('Command failed: git rev-parse'), { stderr: 'fatal: not a git repository (or any of the parent directories): .git' })
    expect(await readGitIgnore(() => Promise.reject(notRepo), '/r', log)).toBeNull()
    expect(await readGitIgnore(async () => 'false\n', '/r', log)).toBeNull()
    expect(log).not.toHaveBeenCalled()
  })
  it('null, and logged, when git fails: missing, or ls-files refused', async () => {
    const log = vi.fn()
    expect(await readGitIgnore(() => Promise.reject(new Error('spawn git ENOENT')), '/r', log)).toBeNull()
    expect(await readGitIgnore(() => Promise.reject('plain'), '/r', log)).toBeNull()
    expect(await readGitIgnore(() => Promise.reject(null), '/r', log)).toBeNull()
    expect(await readGitIgnore(async (args) => { if (args[0] === 'rev-parse') return 'true'; throw new Error('maxBuffer exceeded') }, '/r', log)).toBeNull()
    expect(log).toHaveBeenCalledTimes(4)
    expect(String(log.mock.calls[3][0])).toContain('maxBuffer exceeded')
  })
  it('logs with console.warn by default', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await readGitIgnore(() => Promise.reject(new Error('timeout')), '/r')).toBeNull()
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})
