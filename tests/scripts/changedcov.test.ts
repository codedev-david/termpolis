// @vitest-environment node
// .github/scripts/changedcov.cjs, run as packages run it: a real git repo, base and head commits, and a coverage json
// whose keys are absolute paths in this OS's own form (backslashes on Windows).
import { execFileSync, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const script = path.resolve(process.cwd(), '.github/scripts/changedcov.cjs')
let repo = ''
const sha: Record<string, string> = {}

const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
    { cwd: repo, encoding: 'utf8' }).trim()
function commit(name: string, files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true })
    fs.writeFileSync(path.join(repo, f), text)
  }
  git('add', '-A')
  git('commit', '-q', '-m', name)
  sha[name] = git('rev-parse', 'HEAD')
}

// head adds lines 3-5 of src/a.ts: a statement on 3, a function on 4, an if with two arms on 5.
const loc = (line: number) => ({ start: { line, column: 0 }, end: { line, column: 1 } })
function cov(arms: [number, number]): string {
  const p = path.join(repo, 'cov.json')
  fs.writeFileSync(p, JSON.stringify({
    [path.join(repo, 'src', 'a.ts')]: {
      path: path.join(repo, 'src', 'a.ts'),
      statementMap: { 0: loc(3) }, s: { 0: 1 },
      fnMap: { 0: { name: 'f', decl: loc(4), loc: loc(4) } }, f: { 0: 1 },
      branchMap: { 0: { type: 'if', loc: loc(5), locations: [loc(5), loc(5)] } }, b: { 0: arms },
    },
  }))
  return p
}
function run(...args: string[]): { code: number | null; out: string } {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'changedcov-'))
  git('init', '-q')
  commit('base', { 'src/a.ts': 'const x = 1\nexport { x }\n' })
  commit('head', { 'src/a.ts': 'const x = 1\nexport { x }\nconst y = 2\nfunction f() {}\nif (y) f()\n' })
  commit('types', { 'src/t.ts': 'export interface T { a: number }\n' })
}, 60_000)
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }))

describe('changedcov.cjs', () => {
  it('a branch arm on an added line that never ran fails, naming file:line', () => {
    const r = run(cov([1, 0]), sha.base, sha.head)
    expect(r.code).toBe(1)
    expect(r.out).toContain('branch src/a.ts:5 if arm 1')
    expect(r.out).toContain('checked 4, missed 1')
  })

  it('every added statement, function and arm run: passes', () => {
    const r = run(cov([1, 1]), sha.base, sha.head)
    expect({ code: r.code, pass: r.out.includes('checked 4, missed 0') && r.out.includes('PASS') }).toEqual({ code: 0, pass: true })
  })

  it('an empty diff checks nothing, and that fails', () => {
    const r = run(cov([1, 1]), sha.head, sha.head)
    expect(r.code).toBe(1)
    expect(r.out).toContain('FAIL: nothing was checked')
  })

  it('a changed file with no coverage entry fails, unless --types-only names it', () => {
    const r = run(cov([1, 1]), sha.base, sha.types)
    expect(r.code).toBe(1)
    expect(r.out).toContain('NO COVERAGE ENTRY src/t.ts (1 added lines)')
    const t = run(cov([1, 1]), sha.base, sha.types, '--types-only', 'src/t.ts')
    expect(t.code).toBe(0)
    expect(t.out).toContain('types only, no coverage entry: src/t.ts')
  })
})
