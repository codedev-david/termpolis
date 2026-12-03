// GUARD TEST (GITUNWATCH): the git watch host's import graph stays loadable inside a utilityProcess, and main opens
// no git registry watch of its own.
//
// 1. A utilityProcess's 'electron' has no `app`, `ipcMain`, ... and the main bundle is ESM, so a named import of one
//    anywhere in watchHost's transitive graph is a link-time SyntaxError: the child dies before running a line
//    (worldHostImports.test.ts, memoryHostImportGraph.test.ts). watchHost reaches Electron only through
//    `process.parentPort`, so no value import from 'electron' at all. It must reach the registry and the scoped watch
//    (that IS the move), and never main's side (watchClient, index).
// 2. The point of the host is that no FSEvents watch of the git registry is opened or closed on main. index.ts must
//    not build the registry or open a scoped git watch itself: it holds roots through the watch client only.
import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const SRC = path.resolve(__dirname, '../../src')
const ENTRY = path.join(SRC, 'main', 'watchHost.ts')

function resolveLocal(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(fromFile), spec)
  for (const c of [`${base}.ts`, path.join(base, 'index.ts'), base.replace(/\.js$/, '.ts')]) {
    if (c.endsWith('.ts') && fs.existsSync(c)) return c
  }
  return null
}

const stripComments = (code: string): string => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

function walk(): { visited: Set<string>; electron: string[] } {
  const visited = new Set<string>()
  const electron: string[] = []
  const queue = [ENTRY]
  while (queue.length > 0) {
    const file = queue.shift() as string
    if (visited.has(file)) continue
    visited.add(file)
    const code = stripComments(fs.readFileSync(file, 'utf8'))
    const specs: { clause: string; spec: string }[] = []
    for (const m of code.matchAll(/^[ \t]*(import|export)\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/gm)) {
      specs.push({ clause: `${m[1]} ${m[2]}`, spec: m[3] })
    }
    for (const m of code.matchAll(/\b(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push({ clause: 'dynamic', spec: m[1] })
    for (const m of code.matchAll(/^[ \t]*import\s+['"]([^'"]+)['"]/gm)) specs.push({ clause: 'side-effect', spec: m[1] })
    for (const { clause, spec } of specs) {
      if (spec === 'electron' || spec.startsWith('electron/')) {
        if (!/^import\s+type\s/.test(clause)) electron.push(`${path.relative(SRC, file)}: ${clause.replace(/\s+/g, ' ')}`)
        continue
      }
      if (/^(import|export)\s+type\s/.test(clause)) continue
      const local = resolveLocal(file, spec)
      if (local) queue.push(local)
    }
  }
  return { visited, electron }
}

const rel = (files: Set<string>): string[] => [...files].map((f) => path.relative(SRC, f).replace(/\\/g, '/'))

describe('watchHost import graph', () => {
  const { visited, electron } = walk()

  it('has no value import from electron anywhere in its graph', () => {
    expect(electron).toEqual([])
  })

  it('reaches the registry and the scoped watch (the watches live there)', () => {
    expect(rel(visited)).toEqual(expect.arrayContaining(['main/gitWatcher.ts', 'main/scopedWatch.ts', 'main/watchGuard.ts']))
  })

  it("never reaches main's side", () => {
    const files = rel(visited)
    expect(files).not.toContain('main/watchClient.ts')
    expect(files).not.toContain('main/index.ts')
    expect(files).not.toContain('main/watchHostTransport.ts')
  })
})

describe('main opens no git registry watch', () => {
  const index = stripComments(fs.readFileSync(path.join(SRC, 'main', 'index.ts'), 'utf8'))

  it('index.ts builds no registry and opens no scoped git watch', () => {
    expect(index).not.toMatch(/\bcreateGitWatcherRegistry\s*\(/)
    expect(index).not.toMatch(/\bopenScopedGitWatch\s*\(/)
  })

  it('index.ts holds repositories through the watch client, forked through its transport', () => {
    expect(index).toMatch(/\bcreateWatchClient\s*\(/)
    expect(index).toMatch(/\bcreateWatchHostTransport\s*\(/)
    expect(index).toMatch(/registry:\s*gitWatchHost\b/)
  })

  it('the build has an entry for the host (out/main/watchHost.js is what the transport forks)', () => {
    const vite = fs.readFileSync(path.resolve(SRC, '..', 'electron.vite.config.ts'), 'utf8')
    expect(vite).toMatch(/watchHost:\s*resolve\(__dirname,\s*'src\/main\/watchHost\.ts'\)/)
    const transport = fs.readFileSync(path.join(SRC, 'main', 'watchHostTransport.ts'), 'utf8')
    expect(transport).toMatch(/'\.\/watchHost\.js'/)
  })

  it('the e2e seam (kill included) is exposed only to an unpackaged build the e2e launcher started (TERMPOLIS_E2E=1)', () => {
    const at = index.indexOf('__termpolisWatchHost:')
    expect(at).toBeGreaterThan(0)
    const gate = index.lastIndexOf('if (', at)
    expect(index.slice(gate, index.indexOf('{', gate))).toMatch(/!app\.isPackaged\s*&&\s*process\.env\.TERMPOLIS_E2E\s*===\s*'1'/)
    // ...inside the NODE_ENV=test block, like the other e2e seams.
    expect(index.lastIndexOf("if (process.env.NODE_ENV === 'test') {", gate)).toBeGreaterThan(0)
  })

  it("main's transport takes only types from the host module (a value import would load the host into main's bundle)", () => {
    // One import statement per match: the clause may not run into the next `import` (a lazy [\s\S]*? alone starts at
    // the file's FIRST import and spans to the host's, so it read every import above as part of the clause).
    const clauses = (file: string): string[] =>
      [...stripComments(fs.readFileSync(path.join(SRC, 'main', file), 'utf8')).matchAll(/^[ 	]*import\s+((?:(?!\bimport\b)[\s\S])*?)\s*from\s*['"]\.\/watchHost['"]/gm)].map((m) => m[1])
    for (const file of ['watchHostTransport.ts', 'watchClient.ts']) {
      const found = clauses(file)
      expect(found.length, `${file} imports the host's message types`).toBeGreaterThan(0)
      for (const c of found) expect(c, file).toMatch(/^type\s/)
    }
  })
})
