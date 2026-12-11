import { describe, it, expect, vi, afterAll } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { execFile, execFileSync } from 'child_process'
import { promisify } from 'node:util'
import { graphKeyForRoot, graphSnapshot, reindexRepoGraph } from '../../src/main/codeGraph'
import { snapshotFromFiles } from '../../src/main/world/fileSnapshot'
import { noteTyping, whenTypingQuiet } from '../../src/main/typingQuiet'
import { confinedReader } from '../../src/main/world/folderSafety'
import {
  isIndexableCodeFile,
  chunkCode,
  ingestCode,
  discoverRepoFiles,
  runCodeIngest,
  repoListingNotes,
  type CodeChunk,
  type CodeIngestDeps,
  type CodeIngestMemory,
} from '../../src/main/codeIngest'

describe('isIndexableCodeFile', () => {
  it('indexes normal source files', () => {
    expect(isIndexableCodeFile('src/main/index.ts')).toBe(true)
    expect(isIndexableCodeFile('/abs/path/foo.py')).toBe(true)
  })

  it('skips secret files (reuses the sensitive-file denylist)', () => {
    expect(isIndexableCodeFile('.env')).toBe(false)
    expect(isIndexableCodeFile('/home/u/.ssh/id_rsa')).toBe(false)
    expect(isIndexableCodeFile('secrets/server.pem')).toBe(false)
  })

  it('skips binaries, minified bundles, and lockfiles', () => {
    expect(isIndexableCodeFile('assets/icon.png')).toBe(false)
    expect(isIndexableCodeFile('dist/app.min.js')).toBe(false)
    expect(isIndexableCodeFile('package-lock.json')).toBe(false)
  })

  it('rejects empty / non-string', () => {
    expect(isIndexableCodeFile('')).toBe(false)
    expect(isIndexableCodeFile(undefined as unknown as string)).toBe(false)
  })
})

describe('chunkCode', () => {
  it('splits into line-windows prefixed with path:lines', () => {
    const content = Array.from({ length: 130 }, (_, i) => `line ${i + 1}`).join('\n')
    const chunks = chunkCode('a/b.ts', content, { maxLines: 50 })
    expect(chunks.length).toBe(3) // 130 → 50 / 50 / 30
    expect(chunks[0].text.startsWith('a/b.ts:1-50\n')).toBe(true)
    expect(chunks[0].startLine).toBe(1)
    expect(chunks[0].endLine).toBe(50)
    expect(chunks[2].endLine).toBe(130)
    expect(chunks[0].hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('skips blank windows and returns [] for empty/oversized', () => {
    expect(chunkCode('f.ts', '')).toEqual([])
    expect(chunkCode('f.ts', '\n\n\n', { maxLines: 2 })).toEqual([])
    expect(chunkCode('f.ts', 'x'.repeat(1000), { maxFileBytes: 100 })).toEqual([])
  })

  it('produces stable, content-derived hashes', () => {
    const a = chunkCode('f.ts', 'const x=1\nconst y=2')[0].hash
    const b = chunkCode('f.ts', 'const x=1\nconst y=2')[0].hash
    const c = chunkCode('f.ts', 'const x=9\nconst y=2')[0].hash
    expect(a).toBe(b)
    expect(c).not.toBe(a)
  })
})

describe('ingestCode', () => {
  const ts = 'export const a = 1\nexport const b = 2'

  it('writes new chunks, skips sensitive/binary files, and dedups', async () => {
    const seen = new Set<string>()
    const written: CodeChunk[] = []
    const deps: CodeIngestDeps = {
      listFiles: async () => ['src/a.ts', '.env', 'logo.png', 'src/b.ts'],
      readFile: async () => ts,
      hasHash: (h) => seen.has(h),
      write: async (c) => { seen.add(c.hash); written.push(c) },
      chunkOptions: { maxLines: 100 },
    }
    const s1 = await ingestCode(deps)
    expect(s1.filesScanned).toBe(2) // a.ts + b.ts
    expect(s1.filesSkipped).toBe(2) // .env + logo.png
    expect(s1.chunksWritten).toBe(2) // same content, different path → distinct hashes

    const s2 = await ingestCode(deps) // idempotent re-run
    expect(s2.chunksWritten).toBe(0)
    expect(s2.chunksSkipped).toBe(2)
  })

  it('after a prune, re-asks the store: a chunk the prune left (or a failing prune) is skipped, the rest rewritten', async () => {
    const file = Array.from({ length: 6 }, (_, i) => `export const v${i} = ${i}`).join('\n')
    const written: CodeChunk[] = []
    const kept = new Set<string>()
    let asks = 0
    const deps: CodeIngestDeps = {
      listFiles: async () => ['src/a.ts'],
      readFile: async () => file,
      // First ask: nothing known (the file changed). After the prune: the store still holds the first chunk.
      hasHashes: (hashes) => (++asks === 1 ? [] : hashes.filter((h) => kept.has(h))),
      write: async (c) => { written.push(c) },
      prunePath: async () => { throw new Error('store busy') },
      chunkOptions: { maxLines: 2 },
    }
    const chunks = chunkCode('src/a.ts', file, { maxLines: 2 })
    kept.add(chunks[0].hash)
    const s = await ingestCode(deps)
    expect(asks).toBe(2)
    expect(s.chunksSkipped).toBe(1)
    expect(s.chunksWritten).toBe(chunks.length - 1)
    expect(written.map((c) => c.hash)).toEqual(chunks.slice(1).map((c) => c.hash))
  })

  it('returns zeroed stats when listFiles throws', async () => {
    const s = await ingestCode({
      listFiles: async () => { throw new Error('no git') },
      readFile: async () => '',
      hasHash: () => false,
      write: async () => {},
    })
    expect(s).toEqual({ filesScanned: 0, filesSkipped: 0, chunksWritten: 0, chunksSkipped: 0, truncated: false })
  })

  it('tolerates a readFile error and a write error', async () => {
    const deps: CodeIngestDeps = {
      listFiles: async () => ['ok.ts', 'bad.ts'],
      readFile: async (fp) => { if (fp === 'bad.ts') throw new Error('read'); return ts },
      hasHash: () => false,
      write: async () => { throw new Error('write') },
    }
    const s = await ingestCode(deps)
    expect(s.filesScanned).toBe(1) // only ok.ts read successfully
    expect(s.chunksWritten).toBe(0) // write throws
  })

  it('yields to the event loop between embeds so a bulk index cannot freeze the UI', async () => {
    const yieldSpy = vi.fn(async () => {})
    // 5 short files → 5 chunks → 5 writes → 5 yields (yieldEvery defaults to 1).
    const deps: CodeIngestDeps = {
      listFiles: async () => ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'],
      readFile: async () => 'export const x = 1',
      hasHash: () => false,
      write: async () => {},
      yield: yieldSpy,
      chunkOptions: { maxLines: 100 },
    }
    const s = await ingestCode(deps)
    expect(s.chunksWritten).toBe(5)
    expect(yieldSpy).toHaveBeenCalledTimes(5)
  })

  it('honors yieldEvery (one breather per N writes)', async () => {
    const yieldSpy = vi.fn(async () => {})
    const deps: CodeIngestDeps = {
      listFiles: async () => ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'],
      readFile: async () => 'export const x = 1',
      hasHash: () => false,
      write: async () => {},
      yield: yieldSpy,
      yieldEvery: 2,
      chunkOptions: { maxLines: 100 },
    }
    const s = await ingestCode(deps)
    expect(s.chunksWritten).toBe(5)
    expect(yieldSpy).toHaveBeenCalledTimes(2) // writes 2 and 4
  })

  it('stops at maxChunks and reports truncated (backlog for the next pass)', async () => {
    const written: CodeChunk[] = []
    const deps: CodeIngestDeps = {
      listFiles: async () => ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'],
      readFile: async () => 'export const x = 1',
      hasHash: () => false,
      write: async (c) => { written.push(c) },
      maxChunks: 3,
      chunkOptions: { maxLines: 100 },
    }
    const s = await ingestCode(deps)
    expect(s.chunksWritten).toBe(3)
    expect(s.truncated).toBe(true)
    expect(written).toHaveLength(3) // it really stopped — didn't embed the rest
  })

  it('default real yield path completes without an injected yield', async () => {
    const deps: CodeIngestDeps = {
      listFiles: async () => ['a.ts'],
      readFile: async () => 'export const x = 1',
      hasHash: () => false,
      write: async () => {},
    }
    const s = await ingestCode(deps) // exercises the setImmediate default
    expect(s.chunksWritten).toBe(1)
    expect(s.truncated).toBe(false)
  })
})

// OF-25: the index a terminal starts when it opens in a repo landed its embeds on the user's first keystrokes (DIAG-FIX2:
// in every red copy 5-8 code writes ran inside the typing burst). The pause (the app wires sweepPause: the governor, then
// typing quiet) is awaited before each file's membership step and before each write.
describe('ingestCode pause (OF-25)', () => {
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r)) }

  it('(a) while the pause is pending (the user is typing), no hash lookup, prune or write starts', async () => {
    const gates: Array<() => void> = []
    const log: string[] = []
    const run = ingestCode({
      listFiles: async () => ['a.ts', 'b.ts'],
      readFile: async () => 'export const x = 1\nexport const y = 2\nexport const z = 3',
      hasHashes: (hs) => { log.push('lookup'); return [] },
      prunePath: () => { log.push('prune') },
      write: async () => { log.push('write') },
      chunkOptions: { maxLines: 2 }, // two chunks a file
      yield: async () => {},
      pause: () => new Promise<void>((r) => { log.push('pause'); gates.push(r) }),
    })
    // Each pause is let go only after the test has checked that nothing started behind it.
    const expected = [
      'pause', 'lookup', 'prune', 'lookup', // a.ts membership step (new file: prune, then re-ask)
      'pause', 'write', 'pause', 'write', // its two chunks
      'pause', 'lookup', 'prune', 'lookup',
      'pause', 'write', 'pause', 'write',
    ]
    for (let i = 0; i < 6; i++) { // 2 files x (one membership step + two writes)
      await settle()
      expect(log[log.length - 1]).toBe('pause') // held: nothing started behind the pending pause
      expect(gates).toHaveLength(i + 1)
      gates[i]()
    }
    await settle()
    expect(log).toEqual(expected)
    const s = await run
    expect(s.chunksWritten).toBe(4)
  })

  it('(b) under nonstop typing the 2 s cap keeps it going: one membership step and one chunk per capped pause, never stalled', async () => {
    let clock = 1_000_000
    const sleep = async (ms: number): Promise<void> => {
      clock += ms
      noteTyping(clock) // a key arrives at every moment: never quiet
    }
    noteTyping(clock)
    const writes: number[] = []
    const lookups: number[] = []
    try {
      const s = await ingestCode({
        listFiles: async () => ['a.ts', 'b.ts', 'c.ts'],
        readFile: async (f) => (f === 'c.ts' ? 'export const x = 1\nexport const y = 2\nexport const z = 3' : 'export const x = 1'),
        hasHashes: () => { lookups.push(clock); return [] },
        prunePath: () => {},
        write: async () => { writes.push(clock) },
        chunkOptions: { maxLines: 1 }, // c.ts is three chunks
        yield: async () => {},
        pause: () => whenTypingQuiet({ now: () => clock, sleep }),
      })
      expect(s.chunksWritten).toBe(5) // every chunk written: the cap never lets typing stall it
      const t0 = 1_000_000
      // a.ts: lookup at 2 s, write at 4 s; b.ts: 6 s, 8 s; c.ts: lookup 10 s, writes 12, 14, 16 s.
      expect(lookups.map((t) => t - t0)).toEqual([2000, 2000, 6000, 6000, 10000, 10000]) // re-ask follows the lookup at once
      expect(writes.map((t) => t - t0)).toEqual([4000, 8000, 12000, 14000, 16000])
    } finally {
      noteTyping(Number.NEGATIVE_INFINITY)
    }
  })

  it('a pause that throws fails open: the step goes ahead', async () => {
    const s = await ingestCode({
      listFiles: async () => ['a.ts'],
      readFile: async () => 'export const x = 1',
      hasHashes: () => [],
      write: async () => {},
      yield: async () => {},
      pause: async () => { throw new Error('gate broke') },
    })
    expect(s.chunksWritten).toBe(1)
  })

  it('runCodeIngest hands the memory pause through to the sweep', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-pause-'))
    try {
      git(root, 'init', '-q')
      write(root, 'a.ts')
      git(root, 'add', '-A')
      const pause = vi.fn(async () => {})
      const s = await runCodeIngest({ hasHashes: () => [], write: async () => {}, pause }, { repoRoot: root })
      expect(s.chunksWritten).toBe(1)
      expect(pause).toHaveBeenCalledTimes(2) // the membership step and the one write
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

// Fixture git runs with no global or system config, so a developer's hooks path, templates or commit template never run.
const gitConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cfg-'))
fs.writeFileSync(path.join(gitConfigDir, 'empty'), '')
const hermeticEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(gitConfigDir, 'empty'), GIT_CONFIG_NOSYSTEM: '1' }
afterAll(() => fs.rmSync(gitConfigDir, { recursive: true, force: true }))
const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'ignore', env: hermeticEnv })
}
const write = (root: string, rel: string, text = 'export const x = 1\n'): void => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}
const relTo = (root: string, files: string[]): string[] => files.map((f) => path.relative(root, f).split(path.sep).join('/')).sort()

describe('discoverRepoFiles + runCodeIngest (real git)', () => {
  it('lists git-tracked files of this repo', async () => {
    const files = await discoverRepoFiles(process.cwd())
    expect(files.length).toBeGreaterThan(0)
    expect(files.some((f) => f.endsWith('package.json'))).toBe(true)
  })

  it('returns [] for empty root and a non-repo dir', async () => {
    expect(await discoverRepoFiles('')).toEqual([])
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'not-a-repo-'))
    try {
      expect(await discoverRepoFiles(tmp)).toEqual([])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('lists untracked files the ignore files allow, and names outside ASCII as written', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-'))
    try {
      git(root, 'init', '-q')
      fs.writeFileSync(path.join(root, '.gitignore'), 'skipped/\n')
      fs.writeFileSync(path.join(root, 'tracked.ts'), 'export const a = 1\n')
      git(root, 'add', '-A')
      fs.writeFileSync(path.join(root, 'new.ts'), 'export const b = 1\n')
      fs.writeFileSync(path.join(root, 'café.ts'), 'export const c = 1\n')
      fs.mkdirSync(path.join(root, 'skipped'))
      fs.writeFileSync(path.join(root, 'skipped', 'x.ts'), 'export const d = 1\n')
      const rel = (await discoverRepoFiles(root)).map((f) => path.relative(root, f).split(path.sep).join('/')).sort()
      expect(rel).toEqual(['.gitignore', 'café.ts', 'new.ts', 'tracked.ts'])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('recurses into submodules: their files are listed, the submodule folder itself is not', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-sub-'))
    try {
      const lib = path.join(base, 'lib')
      fs.mkdirSync(lib)
      git(lib, 'init', '-q')
      fs.writeFileSync(path.join(lib, 'util.ts'), 'export const u = 1\n')
      git(lib, 'add', '-A')
      git(lib, 'commit', '-q', '-m', 'lib')
      const root = path.join(base, 'app')
      fs.mkdirSync(root)
      git(root, 'init', '-q')
      fs.writeFileSync(path.join(root, 'main.ts'), 'export const m = 1\n')
      git(root, 'submodule', 'add', '-q', lib, 'libs/shared')
      const rel = (await discoverRepoFiles(root)).map((f) => path.relative(root, f).split(path.sep).join('/')).sort()
      expect(rel).toEqual(['.gitmodules', 'libs/shared/util.ts', 'main.ts'])
      // The submodule joins the nested list the file watcher keeps, so an edit inside it refreshes the map.
      expect(repoListingNotes(root)?.nested).toEqual(['libs/shared'])
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it('never lists or ingests untracked dependency folders and virtual environments the ignore files miss', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-vendored-'))
    try {
      git(root, 'init', '-q')
      // A root-only rule: the workspace package's own node_modules is not covered.
      write(root, '.gitignore', '/node_modules\n')
      write(root, 'src/app.ts')
      git(root, 'add', '-A')
      write(root, 'packages/x/node_modules/dep/index.js', 'export const DEPENDENCY_CODE = 1\n')
      write(root, 'packages/x/index.ts')
      // An older python -m venv writes no .gitignore inside.
      write(root, '.venv/pyvenv.cfg', 'home = /usr/bin\n')
      write(root, '.venv/lib/site.py', 'VENV_CODE = 1\n')
      write(root, 'env/pyvenv.cfg', 'home = /usr/bin\n')
      write(root, 'env/lib/other.py', 'VENV_CODE = 2\n')
      write(root, '.tox/py311/lib/t.py', 'VENV_CODE = 3\n')
      expect(relTo(root, await discoverRepoFiles(root))).toEqual(['.gitignore', 'packages/x/index.ts', 'src/app.ts'])

      const writes: string[] = []
      await runCodeIngest({ hasHash: () => false, write: async (i) => { writes.push(i.content); return undefined } }, { repoRoot: root })
      expect(writes.length).toBeGreaterThan(0)
      expect(writes.some((w) => w.includes('DEPENDENCY_CODE') || w.includes('VENV_CODE'))).toBe(false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('WP4a #63: never lists or ingests a committed dependency folder or virtual environment; committed build output stays', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-committed-'))
    try {
      git(root, 'init', '-q')
      write(root, 'src/app.ts')
      write(root, 'node_modules/dep/index.js', 'export const DEPENDENCY_CODE = 1\n')
      write(root, 'packages/x/node_modules/lib/index.js', 'export const DEPENDENCY_CODE = 2\n')
      write(root, 'py/pyvenv.cfg', 'home = /usr/bin\n')
      write(root, 'py/lib/site.py', 'VENV_CODE = 1\n')
      write(root, 'web/jquery.min.js', 'var DEPENDENCY_CODE = 3\n')
      write(root, 'build/linux/after-install.sh', 'echo BUILD_RESOURCE\n')
      // Third-party code and a generated report, committed: not the project's own (review m3).
      write(root, 'vendor/lib/v.go', 'package lib // DEPENDENCY_CODE 4\n')
      write(root, 'coverage/lcov-report/sorter.js', 'var DEPENDENCY_CODE = 5\n')
      git(root, 'add', '-A', '-f')
      git(root, 'commit', '-q', '-m', 'committed')
      expect(relTo(root, await discoverRepoFiles(root))).toEqual(['build/linux/after-install.sh', 'src/app.ts'])

      const writes: string[] = []
      await runCodeIngest({ hasHash: () => false, write: async (i) => { writes.push(i.content); return undefined } }, { repoRoot: root })
      expect(writes.some((w) => w.includes('BUILD_RESOURCE'))).toBe(true)
      expect(writes.some((w) => w.includes('DEPENDENCY_CODE') || w.includes('VENV_CODE'))).toBe(false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  // W2-1 (F09): a nested repository git refuses is walked, and its .gitignore is read inside the folder listed: linked to
  // the outer repository's own it applies, linked to a file outside the folder it does not (real links, where possible).
  it('W2-1: walks a nested repository git refuses by a .gitignore read inside the folder listed', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-refused-'))
    try {
      const root = path.join(base, 'app')
      fs.mkdirSync(root)
      git(root, 'init', '-q')
      write(root, 'src/app.ts')
      // The outer repository's own ignore rules name no gen/ folder: only the nested walk's .gitignore can leave it out.
      write(root, '.gitignore', 'dist/\n')
      write(root, 'rules/gen.gitignore', 'gen/\n')
      git(root, 'add', '-A')
      // A repository of its own that git lists as one entry and then cannot read (its index is garbage), so it is walked.
      fs.mkdirSync(path.join(root, 'refused'))
      git(path.join(root, 'refused'), 'init', '-q')
      fs.writeFileSync(path.join(root, 'refused', '.git', 'index'), 'garbage\n')
      write(root, 'refused/src/r.ts')
      write(root, 'refused/gen/g.ts')
      write(root, 'refused/.gitignore', 'gen/\n')
      const kept = ['.gitignore', 'refused/.gitignore', 'refused/src/r.ts', 'rules/gen.gitignore', 'src/app.ts']
      expect(relTo(root, await discoverRepoFiles(root))).toEqual(kept)
      fs.rmSync(path.join(root, 'refused', '.gitignore'))
      try {
        fs.symlinkSync(path.join(root, 'rules', 'gen.gitignore'), path.join(root, 'refused', '.gitignore'), 'file')
      } catch {
        return // Windows without developer mode cannot make file links; worldRootIgnore.test.ts injects them
      }
      // The walk lists no link itself; the rules of the one it reads still apply.
      const linked = kept.filter((f) => f !== 'refused/.gitignore')
      expect(relTo(root, await discoverRepoFiles(root))).toEqual(linked)
      fs.rmSync(path.join(root, 'refused', '.gitignore'))
      write(base, 'outside.gitignore', 'gen/\n')
      fs.symlinkSync(path.join(base, 'outside.gitignore'), path.join(root, 'refused', '.gitignore'), 'file')
      expect(relTo(root, await discoverRepoFiles(root))).toEqual(['.gitignore', 'refused/gen/g.ts', 'refused/src/r.ts', 'rules/gen.gitignore', 'src/app.ts'])
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  // WP6 fix round 3, R3-4: a worktree's own `.git` is a file pointing into its main repository's `.git/worktrees`, outside
  // the folder. W2-1 reads a nested repository's `.git` file only inside the folder; the folder's own `.git` file is git's
  // to read, so a worktree opened as the folder (beside its repository, or inside it) maps the files git lists there.
  it('R3-4: a git worktree opened as the folder maps the files git lists there, for the code index and the world alike', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'discover-worktree-')))
    try {
      const main = path.join(base, 'main')
      fs.mkdirSync(main)
      git(main, 'init', '-q')
      write(main, 'src/app.ts')
      write(main, 'lib/b.ts')
      write(main, '.gitignore', 'dist/\n')
      git(main, 'add', '-A')
      git(main, 'commit', '-qm', 'init')
      for (const [wt, branch] of [[path.join(base, 'beside'), 'beside'], [path.join(main, '.wt', 'inside'), 'inside']] as const) {
        git(main, 'worktree', 'add', '-q', '-b', branch, wt)
        write(wt, 'src/new.ts') // untracked, allowed
        write(wt, 'dist/out.ts') // untracked, ignored
        const dotGit = fs.readFileSync(path.join(wt, '.git'), 'utf8')
        expect(dotGit).toMatch(/^gitdir: .*[\\/]\.git[\\/]worktrees[\\/]/)
        const expected = ['.gitignore', 'lib/b.ts', 'src/app.ts', 'src/new.ts']
        expect(relTo(wt, await discoverRepoFiles(wt))).toEqual(expected)
        // The world reads as its default reader does (fileSnapshot.ts): through confinedReader, bound by the worktree.
        const world = await snapshotFromFiles(wt, { read: confinedReader(wt, (p) => fs.promises.readFile(p, 'utf8')) })
        expect(world.files).toEqual(['lib/b.ts', 'src/app.ts', 'src/new.ts'])
      }
      // The repository itself still leaves its nested worktree out.
      expect(relTo(main, await discoverRepoFiles(main))).toEqual(['.gitignore', 'lib/b.ts', 'src/app.ts'])
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it('lists a nested repository that is not a submodule with its own git, under the same rules', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-nested-'))
    try {
      git(root, 'init', '-q')
      write(root, 'src/app.ts')
      git(root, 'add', '-A')
      const sdk = path.join(root, 'tools', 'sdk')
      fs.mkdirSync(sdk, { recursive: true })
      git(sdk, 'init', '-q')
      write(sdk, 'index.ts')
      git(sdk, 'add', '-A')
      git(sdk, 'commit', '-q', '-m', 'sdk')
      write(sdk, 'new.ts')
      write(sdk, 'node_modules/dep/index.js')
      expect(relTo(root, await discoverRepoFiles(root))).toEqual(['src/app.ts', 'tools/sdk/index.ts', 'tools/sdk/new.ts'])
      expect(repoListingNotes(root)).toEqual({ nestedCapped: false, unreadable: [], nested: ['tools/sdk'] })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('never maps or ingests a worktree of this same repository twice: .worktrees, .claude/worktrees, or any other name', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-worktrees-'))
    try {
      git(root, 'init', '-q')
      write(root, 'src/app.ts', 'export const ONLY_ONCE = 1\n')
      git(root, 'add', '-A')
      git(root, 'commit', '-q', '-m', 'app')
      // No .gitignore names them: the skip list catches the first two, the worktree check (a .git file into this
      // repository's own git folder) the third.
      git(root, 'worktree', 'add', '-q', '-b', 'a', '.worktrees/x')
      git(root, 'worktree', 'add', '-q', '-b', 'b', '.claude/worktrees/y')
      git(root, 'worktree', 'add', '-q', '-b', 'c', 'wt/feat')
      write(root, 'wt/feat/src/extra.ts')
      expect(relTo(root, await discoverRepoFiles(root))).toEqual(['src/app.ts'])
      expect(repoListingNotes(root)?.nested).toEqual([])
      const writes: string[] = []
      await runCodeIngest({ hasHash: () => false, write: async (i) => { writes.push(i.content); return undefined } }, { repoRoot: root })
      expect(writes.filter((w) => w.includes('ONLY_ONCE'))).toHaveLength(1)
      // The world host's listing (the same shared code, its own git spawns) maps it once too.
      expect((await snapshotFromFiles(root, { read: (p) => fs.promises.readFile(p, 'utf8') })).files).toEqual(['src/app.ts'])
      // A .git file that cannot be read is left to git, which still knows the worktree.
      const realRead = fs.promises.readFile
      const spy = vi.spyOn(fs.promises, 'readFile').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) =>
        String(p).endsWith('.git') ? Promise.reject(new Error('unreadable')) : (realRead as (...a: unknown[]) => Promise<unknown>)(p, ...rest)) as typeof fs.promises.readFile)
      try {
        expect(relTo(root, await discoverRepoFiles(root))).toEqual(['src/app.ts'])
        expect(spy.mock.calls.some((c) => String(c[0]).endsWith('.git'))).toBe(true)
      } finally {
        spy.mockRestore()
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('still maps a separate repository checked out with a .git file pointing elsewhere (a submodule-style gitdir)', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-gitfile-'))
    try {
      const root = path.join(base, 'app')
      fs.mkdirSync(root)
      git(root, 'init', '-q')
      write(root, 'src/app.ts')
      git(root, 'add', '-A')
      git(root, 'commit', '-q', '-m', 'app')
      git(root, 'init', '-q', '--separate-git-dir', path.join(base, 'lib-git'), 'lib')
      expect(fs.statSync(path.join(root, 'lib', '.git')).isFile()).toBe(true)
      write(root, 'lib/util.ts')
      git(path.join(root, 'lib'), 'add', '-A')
      git(path.join(root, 'lib'), 'commit', '-q', '-m', 'lib')
      expect(relTo(root, await discoverRepoFiles(root))).toEqual(['lib/util.ts', 'src/app.ts'])
      expect(repoListingNotes(root)?.nested).toEqual(['lib'])
      expect((await snapshotFromFiles(root, { read: (p) => fs.promises.readFile(p, 'utf8') })).files).toEqual(['lib/util.ts', 'src/app.ts'])
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it('finds a submodule from the repository top when the folder mapped is a subfolder', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'discover-subfolder-'))
    try {
      const lib = path.join(base, 'lib')
      fs.mkdirSync(lib)
      git(lib, 'init', '-q')
      write(lib, 'util.ts')
      git(lib, 'add', '-A')
      git(lib, 'commit', '-q', '-m', 'lib')
      const root = path.join(base, 'app')
      fs.mkdirSync(root)
      git(root, 'init', '-q')
      write(root, 'services/a.ts')
      git(root, 'submodule', 'add', '-q', lib, 'services/vendor-lib')
      const services = path.join(root, 'services')
      expect(relTo(services, await discoverRepoFiles(services))).toEqual(['a.ts', 'vendor-lib/util.ts'])
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it('indexes a tiny git repo end-to-end and never indexes .env', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-ingest-'))
    try {
      git(root, 'init', '-q')
      fs.writeFileSync(path.join(root, 'a.ts'), 'export const x = 1\n')
      fs.writeFileSync(path.join(root, '.env'), 'SECRET=abc\n') // must be skipped
      git(root, 'add', '-A')

      const seen = new Set<string>()
      const writes: Parameters<CodeIngestMemory['write']>[0][] = []
      const memory: CodeIngestMemory = {
        hasHash: (h) => seen.has(h),
        write: async (i) => { seen.add(i.hash); writes.push(i); return undefined },
      }
      const stats = await runCodeIngest(memory, { repoRoot: root })
      expect(stats.chunksWritten).toBeGreaterThan(0)
      expect(writes.every((w) => w.source === 'code' && w.agentId === 'code-index')).toBe(true)
      expect(writes.some((w) => w.content.includes('SECRET=abc'))).toBe(false) // .env never embedded
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('never indexes a tracked source symlink outside the repository', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'code-ingest-link-'))
    try {
      const root = path.join(dir, 'repo')
      await fs.promises.mkdir(root)
      await fs.promises.writeFile(path.join(dir, 'outside.ts'), 'export function outsideOnly() { return 2 }')
      await fs.promises.writeFile(path.join(root, 'inside.ts'), 'export function insideOnly() { return 1 }')
      await fs.promises.symlink(path.join(dir, 'outside.ts'), path.join(root, 'link.ts'))
      const git = promisify(execFile)
      await git('git', ['init', '-q'], { cwd: root })
      await git('git', ['add', '--', 'inside.ts', 'link.ts'], { cwd: root })

      const writes: string[] = []
      await runCodeIngest({ write: async ({ content }) => { writes.push(content) } }, { repoRoot: root })
      expect(writes.join('\n')).toContain('insideOnly')
      expect(writes.join('\n')).not.toContain('outsideOnly')
      await reindexRepoGraph(root)
      expect(graphSnapshot(graphKeyForRoot(root), root).files).toEqual(['inside.ts'])
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true })
    }
  })

  it('tags code chunks with the repo project slug', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-ingest-proj-'))
    try {
      git(root, 'init', '-q')
      fs.writeFileSync(path.join(root, 'a.ts'), 'export const x = 1\n')
      git(root, 'add', '-A')

      const writes: Parameters<CodeIngestMemory['write']>[0][] = []
      const memory: CodeIngestMemory = {
        hasHash: () => false,
        write: async (i) => { writes.push(i); return undefined },
      }
      await runCodeIngest(memory, { repoRoot: root })
      expect(writes.length).toBeGreaterThan(0)
      expect(writes.every((w) => w.project === root)).toBe(true) // raw repoRoot at the adapter; the store normalizes to a slug
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
