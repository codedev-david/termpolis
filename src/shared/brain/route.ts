// A route over a world's lines (package BRAIN): the shortest way from some parts to a part, the lines it takes in
// order. Only lines the world records are ever used: a route is never invented. Pure and ES2020.
import type { WorldDoc } from '../world/types'

/** The most lines a route may have; a longer one is not shown (it is no longer "the path"). */
export const MAX_HOPS = 8
/** The most routes of the same length weighed against each other. */
const MAX_ROUTES = 400

export interface Arc { edgeId: string; from: string; to: string; weight: number }
export interface Route { nodes: string[]; edgeIds: string[] }

/** How much the world says about a line: its claims. A line it says more about wins a tie between routes of the same length. */
export const edgeWeight = (e: { how: unknown[]; why: unknown[]; claims: unknown[] }): number => e.how.length + e.why.length + e.claims.length

/** The arcs a part leaves by: each line from it, and each two-way line into it. */
export function arcsOf(doc: WorldDoc): Map<string, Arc[]> {
  const out = new Map<string, Arc[]>()
  const add = (a: Arc): void => { const list = out.get(a.from); if (list) list.push(a); else out.set(a.from, [a]) }
  for (const e of doc.edges) {
    const weight = edgeWeight(e)
    add({ edgeId: e.id, from: e.from, to: e.to, weight })
    if (e.twoWay) add({ edgeId: e.id, from: e.to, to: e.from, weight })
  }
  return out
}

/** The best route from any of `starts` to any of `goals`: the fewest lines, then the most written about, then by line ids. Null for none. */
export function bestRoute(doc: WorldDoc, starts: string[], goals: string[], maxHops: number = MAX_HOPS): Route | null {
  const goalSet = new Set(goals)
  const from = starts.filter((s) => !goalSet.has(s))
  if (from.length === 0 || goalSet.size === 0) return null
  const arcs = arcsOf(doc)
  const dist = new Map<string, number>(from.map((s) => [s, 0]))
  const prev = new Map<string, Arc[]>()
  let frontier = [...from]
  let reached = -1
  for (let d = 1; d <= maxHops && frontier.length > 0 && reached < 0; d++) {
    const next: string[] = []
    for (const n of frontier) {
      for (const a of arcs.get(n) ?? []) {
        const known = dist.get(a.to)
        if (known === undefined) { dist.set(a.to, d); prev.set(a.to, [a]); next.push(a.to) }
        else if (known === d) (prev.get(a.to) as Arc[]).push(a)
      }
    }
    frontier = next
    if (next.some((n) => goalSet.has(n))) reached = d
  }
  if (reached < 0) return null
  const found: Arc[][] = []
  const walk = (node: string, tail: Arc[]): void => {
    if (found.length >= MAX_ROUTES) return
    const d = dist.get(node) as number
    if (d === 0) { found.push(tail); return }
    for (const a of prev.get(node) ?? []) walk(a.from, [a, ...tail])
  }
  for (const [node, d] of dist) if (d === reached && goalSet.has(node)) walk(node, [])
  const score = (r: Arc[]): number => r.reduce((s, a) => s + a.weight, 0)
  const key = (r: Arc[]): string => r.map((a) => a.edgeId).join('\u0000')
  found.sort((a, b) => score(b) - score(a) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
  const best = found[0]
  return { nodes: [best[0].from, ...best.map((a) => a.to)], edgeIds: best.map((a) => a.edgeId) }
}

/** The lines that go into (`dir` 'in') or out of (`dir` 'out') a part, with the part at their other end, in the world's order. */
export function lineNeighbours(doc: WorldDoc, id: string, dir: 'in' | 'out'): { edgeId: string; other: string }[] {
  const out: { edgeId: string; other: string }[] = []
  for (const e of doc.edges) {
    if (dir === 'in') {
      if (e.to === id) out.push({ edgeId: e.id, other: e.from })
      else if (e.twoWay && e.from === id) out.push({ edgeId: e.id, other: e.to })
    } else if (e.from === id) out.push({ edgeId: e.id, other: e.to })
    else if (e.twoWay && e.to === id) out.push({ edgeId: e.id, other: e.from })
  }
  return out
}

/** The buildings no other building has a line into: where the app's work starts. All the buildings when none qualifies. */
export function sourceBuildings(doc: WorldDoc): string[] {
  const ids = new Set(doc.buildings.map((b) => b.id))
  const fed = new Set<string>()
  for (const e of doc.edges) {
    if (ids.has(e.from) && ids.has(e.to)) { fed.add(e.to); if (e.twoWay) fed.add(e.from) }
  }
  const sources = doc.buildings.map((b) => b.id).filter((id) => !fed.has(id))
  return sources.length > 0 ? sources : doc.buildings.map((b) => b.id)
}
