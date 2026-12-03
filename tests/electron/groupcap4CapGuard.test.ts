// GROUPCAP-4: the capacity guard of the cap repair (refine.ts), per distance class. Only the atoms of non-fixed buildings
// move, each to a non-fixed building of its own distance, and no building is made, so a class's files and its buildings
// are fixed for the solve. When a class's non-fixed buildings hold more files than cap times their count, no map brings
// its over-cap count to 0, and the repair would only trade one over-cap building for another. In such a class (G2) a
// building that starts over the cap may grow, and every other building's limit is the cap: over-cap leaves the key, and
// the repair never makes a new over-cap building. Every other class keeps the plain cap.
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { firstRepair, refineSteps, refineSync, type CapInput, type CapOptions, type CapResult } from '../../src/main/world/refine'

const CAP = 32
const OPTS: CapOptions = { cap: CAP }

interface Building { dist?: number; fixed?: boolean; atoms: number[][] }

/** One root per building (1000 + its index), one atom per entry of atoms (its files' families), every pair of atoms of
 *  the same distance linked with weight 1. */
function build(buildings: Building[]): CapInput {
  const input: CapInput = { fixed: [], kin: [], dist: [], bMin: [], adj: [], owner: [], root: [], files: [] }
  buildings.forEach((b, bi) =>
    b.atoms.forEach((fams, k) => {
      const a = input.fixed.length
      input.fixed.push(!!b.fixed)
      input.dist.push(b.dist ?? 0)
      input.root.push(1000 + bi)
      input.adj.push([])
      fams.forEach((f, j) => {
        const i = input.files.length
        input.files.push(`b${String(bi).padStart(2, '0')}/a${String(k).padStart(3, '0')}/f${String(j).padStart(3, '0')}.ts`)
        input.kin.push(f)
        input.owner.push(a)
        if (j === 0) input.bMin.push(i)
      })
    })
  )
  for (let a = 0; a < input.fixed.length; a++)
    for (let o = 0; o < input.fixed.length; o++) if (o !== a && input.dist[o] === input.dist[a]) input.adj[a].push([o, 1])
  return input
}

/** n one-file atoms in families of two from f0 on (the last family takes three when n is odd), so no atom is protected. */
const ones = (n: number, f0: number): number[][] => Array.from({ length: n }, (_, k) => [f0 + Math.min(k >> 1, (n >> 1) - 1)])

/** Files per root once the moves are applied. */
function sizes(input: CapInput, moves: readonly (readonly [number, number])[]): Map<number, number> {
  const root = input.root.slice()
  for (const [a, r] of moves) root[a] = r
  const n = new Map<number, number>()
  for (const a of input.owner) n.set(root[a], (n.get(root[a]) ?? 0) + 1)
  return n
}

/** Non-fixed buildings over the plain cap once the moves are applied: what the map shows. */
function overCap(input: CapInput, moves: readonly (readonly [number, number])[], cap = CAP): number {
  const fixedRoot = new Set(input.root.filter((_, a) => input.fixed[a]))
  return [...sizes(input, moves)].filter(([r, n]) => !fixedRoot.has(r) && n > cap).length
}

/** The slice-3 run of refineSteps, to its end. */
function sliced(input: CapInput): CapResult {
  const g = refineSteps(structuredClone(input), { ...OPTS, slice: 3 })
  let x = g.next()
  while (!x.done) x = g.next()
  return x.value
}

/** Both of the product's entry points: the first map (group.ts) and the full solve (worldHost.ts). */
const solves = (input: CapInput): [string, CapResult][] => [
  ['firstRepair', firstRepair(structuredClone(input), OPTS)],
  ['refineSync', refineSync(structuredClone(input), OPTS)]
]

// Three buildings of one class, the first over the cap: 32B-1, 32B and 32B+1 files with B = 3.
const three = (n: number): CapInput => build([{ atoms: ones(n - 47, 0) }, { atoms: ones(20, 100) }, { atoms: ones(27, 200) }])

// A holds 40 files (10 atoms of 4, one file of family 7) and B 34: P (12 files of family 5), Q (14 of family 7) and two
// fillers. 74 files > 2 x 32, so the class is guarded. The repair moves Q into A (A to 54, B to 20): A is already over the
// cap, so under G2 it may grow.
const fillA = Array.from({ length: 10 }, (_, k) => (k === 0 ? [7, 100, 100, 101] : [100 + (k % 4), 100 + (k % 4), 100 + ((k + 1) % 4), 100 + ((k + 1) % 4)]))
const P = Array<number>(12).fill(5)
const Q = Array<number>(14).fill(7)
const fb = [100, 100, 101, 101]
const grow = build([{ atoms: fillA }, { atoms: [P, Q, fb, fb] }])

// grow with A at the cap: 32 files (8 of fillA's atoms) beside B's 34, 66 > 2 x 32, guarded. Without the guard the repair
// moves Q into A (A to 46, B to 20), trading B's over-cap for A's; A is at the cap, so under G2 it may not cross it.
const atCap = build([{ atoms: fillA.slice(0, 8) }, { atoms: [P, Q, fb, fb] }])

// grow's A (46 files here) and B, and C with 18 files: 98 > 3 x 32, guarded, but C may still take files up to the cap.
const withRoom = build([
  { atoms: [...fillA, [102, 102, 103], [101, 101, 103]] },
  { atoms: [P, Q, fb, fb] },
  { atoms: Array.from({ length: 6 }, (_, k) => [100 + (k % 4), 100 + ((k + 1) % 4), 100 + ((k + 2) % 4)]) }
])

// Class 0: 50 + 40 = 90 > 64 files, guarded. Class 1: 40 + 10 = 50 <= 64, repairable. The whole map (140 > 128) would
// be guarded too, which is why the guard is per class.
const classes = build([
  { dist: 0, atoms: ones(50, 0) },
  { dist: 0, atoms: ones(40, 100) },
  { dist: 1, atoms: ones(40, 200) },
  { dist: 1, atoms: ones(10, 300) }
])

// A fixed building of 100 files beside 40 + 20 non-fixed ones of its class. Fixed files never move, so they do not count:
// 60 <= 64, the class is repairable.
const withFixed = build([{ fixed: true, atoms: ones(100, 0) }, { atoms: ones(40, 200) }, { atoms: ones(20, 300) }])

// gen1 4248 of the ls11 arms fixtures: 11 files in 3 buildings of one class (5, 1 and 5 files) at cap 3, 11 > 3 x 3, so
// guarded. Before the guard the repair moved 2 files from the first building to the second, with 0 violations.
const arms = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'refineArms.json'), 'utf8')) as { name: string; input: CapInput; opts: CapOptions }[]
const arm4248 = req(arms.find((c) => c.name === 'gen1 4248'))
const VIOL_4248_BEFORE = 0

const GROW_MOVES = [[11, 1000]]

describe('GROUPCAP-4 capacity guard, per class (groupcap4CapGuard)', () => {
  it.each([95, 96])('%i files in 3 buildings (at most 32 x 3): the repair brings every building to the cap', (n) => {
    const input = three(n)
    expect(overCap(input, [])).toBe(1)
    for (const [, r] of solves(input)) {
      expect(r.status).toBe('ok')
      expect(r.finalKey[0]).toBe(0)
      expect(overCap(input, r.moves)).toBe(0)
      expect(Math.max(...sizes(input, r.moves).values())).toBeLessThanOrEqual(CAP)
    }
  })

  it('97 files in 3 buildings (32 x 3 + 1): nothing can bring them all to the cap, so nothing moves', () => {
    const input = three(97)
    for (const [name, r] of solves(input)) {
      expect([name, r.status, r.moves]).toEqual([name, 'none', []])
      expect(r.finalKey).toEqual([0, 0, 0, 0, 0])
      // The map still shows the over-cap building as it came in.
      expect(r.over).toEqual([50])
      expect([...sizes(input, r.moves).values()]).toEqual([50, 20, 27])
    }
  })

  it('a guarded class: a building already over the cap may grow, and the over-cap count never rises', () => {
    const input = grow
    expect(overCap(input, [])).toBe(2)
    for (const [name, r] of solves(input)) {
      // Q into A clears P's rule-R violation and grows A from 40 to 54; B drops to 20, under the cap.
      expect([name, r.moves, r.viol]).toEqual([name, GROW_MOVES, 0])
      expect([req(sizes(input, r.moves).get(1000)), req(sizes(input, r.moves).get(1001))]).toEqual([54, 20])
      expect(overCap(input, r.moves)).toBeLessThanOrEqual(2)
      expect(r.finalKey[0]).toBe(0)
    }
  })

  it('a guarded class: a building at the cap may not cross it, and the over-cap count never rises', () => {
    const input = atCap
    expect(overCap(input, [])).toBe(1)
    for (const [name, r] of solves(input)) {
      // Q into A would bring B under the cap by taking A from 32 to 46: refused, so P's rule-R violation stays.
      expect([name, r.moves.filter(([, to]) => to === 1000)]).toEqual([name, []])
      expect(req(sizes(input, r.moves).get(1000))).toBe(32)
      expect(overCap(input, r.moves)).toBeLessThanOrEqual(1)
      expect([name, r.moves, r.viol]).toEqual([name, [], 1])
    }
  })

  it('a guarded class: a building under the cap still takes files up to the cap', () => {
    const input = withRoom
    for (const [name, r] of solves(input)) {
      // P (12 files) leaves B for C: C goes from 18 to 30, B from 34 to 22 (under the cap), and P's violation is gone.
      expect([name, r.moves, r.viol]).toEqual([name, [[12, 1002]], 0])
      expect(req(sizes(input, r.moves).get(1002))).toBe(30)
      expect([overCap(input, []), overCap(input, r.moves)]).toEqual([2, 1])
    }
  })

  it('the guard is per class: a guarded class stays as it is while a repairable one is repaired', () => {
    const input = classes
    for (const [name, r] of solves(input)) {
      const n = sizes(input, r.moves)
      expect([name, n.get(1000), n.get(1001)]).toEqual([name, 50, 40])
      expect([name, n.get(1002), n.get(1003)]).toEqual([name, 32, 18])
      expect(r.moves.every(([, to]) => to === 1003)).toBe(true)
    }
  })

  it('fixed buildings do not count toward their class: beside one, the class is still repaired', () => {
    const input = withFixed
    for (const [name, r] of solves(input)) {
      const n = sizes(input, r.moves)
      expect([name, n.get(1000), n.get(1001), n.get(1002)]).toEqual([name, 100, 32, 28])
      expect(r.finalKey[0]).toBe(0)
    }
  })

  it('gen1 4248, a guarded arms input: the guard fires on its class, over-cap never rises, violations no worse', () => {
    const { input, opts } = arm4248
    const cap = req(opts.cap)
    expect(overCap(input, [], cap)).toBe(2)
    for (const [name, r] of [
      ['firstRepair', firstRepair(structuredClone(input), opts)],
      ['refineSync', refineSync(structuredClone(input), opts)]
    ] as const) {
      // Two buildings over the plain cap, yet none counts in the key: each is within its limit, its starting size.
      expect([name, r.over, r.firstKey[0], r.finalKey[0]]).toEqual([name, [5, 5], 0, 0])
      expect(overCap(input, r.moves, cap)).toBeLessThanOrEqual(2)
      expect(r.viol).toBeLessThanOrEqual(VIOL_4248_BEFORE)
      for (const [root, n] of sizes(input, r.moves)) expect(n).toBeLessThanOrEqual(Math.max(cap, req(sizes(input, []).get(root))))
    }
  })

  it.each([
    ['95', three(95)],
    ['97', three(97)],
    ['grow', grow],
    ['atCap', atCap],
    ['withRoom', withRoom],
    ['classes', classes],
    ['withFixed', withFixed]
  ] as const)('%s gives the same result run in slices', (_n, input) => {
    expect(sliced(input)).toEqual(refineSync(structuredClone(input), OPTS))
  })
})

function req<T>(v: T | undefined): T {
  if (v === undefined) throw new Error('missing')
  return v
}
