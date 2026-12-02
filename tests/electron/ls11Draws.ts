// ls11 test fixtures: this repository's own source tree (files, imports and boundaries at the commit the ls11 batches
// measured, tests/fixtures/world/ls11/mainTree.json) and the batches' removal draws. Draw k/d removes k source files
// picked by a seeded generator, exactly as the measurement harness picked them, so a test named "8/38" groups the same
// tree the ledger's numbers came from (ls11-design.md, sections 1 and 5).
import { readFileSync } from 'fs'
import { join } from 'path'
import type { GraphSnapshot } from '../../src/main/codeGraph'
import type { Boundary } from '../../src/main/world/detectors'
import type { Grouping } from '../../src/main/world/group'

interface TreeFixture {
  files: string[]
  fileImports: Record<string, string[]>
  bounds: Boundary[]
}

export const tree = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'world', 'ls11', 'mainTree.json'), 'utf8')) as TreeFixture

export const fullSnap = (): GraphSnapshot => ({ root: '', files: tree.files, symbols: [], callEdges: [], fileImports: tree.fileImports })

/** The harness's seeded generator (a 32-bit mix), so draw numbers match the ledger's. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The files draw k/d removes: k distinct source files (.ts or .tsx under src/). */
export function goneOf(k: number, d: number): Set<string> {
  const pool = tree.files.filter((f) => f.startsWith('src/') && /\.(ts|tsx)$/.test(f))
  const r = rng(k * 100003 + d)
  const gone = new Set<string>()
  while (gone.size < k) gone.add(pool[Math.floor(r() * pool.length)])
  return gone
}

/** The tree with draw k/d's files removed, with their imports and boundaries. */
export function drawOf(k: number, d: number): { snap: GraphSnapshot; bounds: Boundary[] } {
  const gone = goneOf(k, d)
  return {
    snap: {
      root: '',
      files: tree.files.filter((f) => !gone.has(f)),
      symbols: [],
      callEdges: [],
      fileImports: Object.fromEntries(Object.entries(tree.fileImports).filter(([f]) => !gone.has(f))),
    },
    bounds: tree.bounds.filter((b) => !gone.has(b.file)),
  }
}

// The nine named parts of this tree the stability bar checks (ledger :1359-1361): each part's own files, by folder or by
// a file stem in its folder.
const ownFiles = (dir: string, stem: string, folder?: string) => (m: string): boolean => {
  if (folder !== undefined && m.startsWith(folder)) return true
  const rest = m.slice(dir.length)
  return m.startsWith(dir) && !rest.includes('/') && rest.startsWith(stem) && !/^[a-z0-9]/.test(rest.slice(stem.length))
}
const OWN: Record<string, (m: string) => boolean> = {
  'src/main/memoryHost.ts': ownFiles('src/main/', 'memoryHost'),
  'src/main/headroomProxy/': ownFiles('src/main/', 'headroomProxy', 'src/main/headroomProxy/'),
  'src/main/mcpGateway/': ownFiles('src/main/', 'mcp', 'src/main/mcpGateway/'),
  'src/main/codeGraph.ts': ownFiles('src/main/', 'code'),
  'src/main/remoteBridgeSupervisor.ts': ownFiles('src/main/', 'remote'),
  'src/preload/index.ts': ownFiles('src/preload/', 'index', 'src/preload/'),
  'src/main/ptyHost.ts': ownFiles('src/main/', 'ptyHost'),
  'src/main/swarmManager.ts': ownFiles('src/main/', 'swarmManager'),
  'src/renderer/src/main.tsx': ownFiles('src/renderer/src/', 'main'),
}
/** A file's rival group: its folder and the leading word of its name. */
const groupOf = (m: string): string => {
  const slash = m.lastIndexOf('/')
  const base = m.slice(slash + 1)
  const w = /^[a-z0-9]+|^[A-Z][a-z0-9]*/.exec(base)
  return `${m.slice(0, slash + 1)}${(w ? w[0] : base).toLowerCase()}`
}
const holds = (p: string) => (m: string): boolean => (p.endsWith('/') ? m.startsWith(p) : m === p)

/** The named parts the grouping buries: the building holding most of a part must have it lead (a third or more of the
 *  building, and more than any rival group). Empty is dominance 0. */
export function buried(g: Grouping): string[] {
  const bad: string[] = []
  for (const p of Object.keys(OWN)) {
    const cnt = (b: Grouping['buildings'][number]): number => b.members.filter(holds(p)).length
    const b = [...g.buildings].sort((a, z) => cnt(z) - cnt(a)).find((x) => cnt(x) > 0)
    if (!b) continue
    const c = new Map<string, number>()
    let own = 0
    for (const m of b.members) {
      if (OWN[p](m)) own++
      else c.set(groupOf(m), (c.get(groupOf(m)) ?? 0) + 1)
    }
    const rival = Math.max(0, ...c.values())
    if (!(own * 3 >= b.members.length && own > rival)) bad.push(p)
  }
  return bad
}

const isFixed = (b: Grouping['buildings'][number]): boolean => b.growth?.start === 'process' || b.growth?.start === 'service'

/** A premise draw, as the harness counts it apart: the draw removed a fixed (process or service) building, or a part it
 *  buries sits in a fixed building. The post-pass moves plain buildings only, so neither case is its to repair. */
export function premise(full: Grouping, drawn: Grouping): boolean {
  const fixedNames = (g: Grouping): string => g.buildings.filter(isFixed).map((b) => b.name).sort().join('|')
  if (fixedNames(full) !== fixedNames(drawn)) return true
  return buried(drawn).some((p) => {
    const h = drawn.buildings.find((b) => b.members.some(holds(p)))
    return h !== undefined && isFixed(h)
  })
}

/** Lexicographic a <= b over the first n fields. */
export function keyAtMost(a: readonly number[], b: readonly number[], n = 5): boolean {
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i]
  return true
}
