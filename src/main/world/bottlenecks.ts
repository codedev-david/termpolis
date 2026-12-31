// Where a project may be slow or badly shaped, from what a compile already holds: the calls each file makes in a loop
// (loopCalls.ts) and the imports between buildings. Code alone cannot prove either, so every finding carries the files it
// rests on and the pane says "possible". Pure; close to linear in files and links, whatever their shape.
import type { Bottleneck } from '../../shared/world/types'
import type { LoopCall } from './loopCalls'

export interface BottleneckInput {
  buildings: readonly { id: string; name: string; members: readonly string[] }[]
  /** The project files a file imports. */
  importsOf: (file: string) => readonly string[]
  loopsOf: (file: string) => readonly LoopCall[]
}

/** The most a world carries, and the most of each shape among them. */
export const MAX_BOTTLENECKS = 40
const MAX_CYCLES = 10
const MAX_HUBS = 5
/** A part is heavily depended on from this many parts, this share of the project, and this many times its middle part. */
const HUB_MIN = 8
const HUB_SHARE = 0.25
const HUB_TIMES = 3
/** The fewest steps called a long chain. */
const CHAIN_MIN = 7
/** Rings are searched for from this many parts of a knot. */
const RING_STARTS = 50
const SHOWN = 6

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Groups of parts that all reach one another (Tarjan, with its own stack), each after every group it depends on. */
function knots(ids: readonly string[], next: ReadonlyMap<string, readonly string[]>): string[][] {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const held: string[] = []
  const holds = new Set<string>()
  const out: string[][] = []
  const enter = (id: string): { id: string; at: number } => {
    index.set(id, index.size)
    low.set(id, index.size - 1)
    held.push(id)
    holds.add(id)
    return { id, at: 0 }
  }
  for (const start of ids) {
    if (index.has(start)) continue
    const work = [enter(start)]
    while (work.length > 0) {
      const top = work[work.length - 1]
      const to = (next.get(top.id) as readonly string[])[top.at++]
      if (to !== undefined) {
        if (!index.has(to)) work.push(enter(to))
        else if (holds.has(to)) low.set(top.id, Math.min(low.get(top.id) as number, index.get(to) as number))
        continue
      }
      work.pop()
      const mine = low.get(top.id) as number
      const back = work[work.length - 1]
      if (back) low.set(back.id, Math.min(low.get(back.id) as number, mine))
      if (mine !== index.get(top.id)) continue
      const knot = held.splice(held.lastIndexOf(top.id))
      for (const id of knot) holds.delete(id)
      out.push(knot.sort(cmp))
    }
  }
  return out
}

/** The shortest ring inside a knot, from the first part that has one so short. */
function shortestRing(knot: readonly string[], next: ReadonlyMap<string, readonly string[]>): string[] {
  const inside = new Set(knot)
  let best: string[] = []
  for (const start of knot.slice(0, RING_STARTS)) {
    const from = new Map<string, string>()
    const queue = [start]
    for (let i = 0; i < queue.length && !from.has(start); i++) {
      for (const to of next.get(queue[i]) as readonly string[]) {
        if (!inside.has(to) || from.has(to)) continue
        from.set(to, queue[i])
        queue.push(to)
      }
    }
    const ring: string[] = []
    for (let at = from.get(start) as string; at !== start; at = from.get(at) as string) ring.unshift(at)
    ring.unshift(start)
    if (best.length === 0 || ring.length < best.length) best = ring
    if (best.length === 2) break
  }
  return best
}

export function findBottlenecks(input: BottleneckInput): { list: Bottleneck[]; more: number } {
  const buildings = [...input.buildings].sort((a, b) => cmp(a.id, b.id))
  const ids = buildings.map((b) => b.id)
  const nameOf = new Map(buildings.map((b) => [b.id, b.name]))
  const home = new Map<string, string>()
  for (const b of buildings) for (const f of b.members) home.set(f, b.id)

  // Part to part, with the files that make the link.
  const via = new Map<string, Map<string, Set<string>>>()
  // Which parts use each file from outside.
  const users = new Map<string, Set<string>>()
  const usedBy = new Map<string, Set<string>>(ids.map((id) => [id, new Set()]))
  const loops: { kind: LoopCall['kind']; calls: number; found: Bottleneck }[] = []
  for (const b of buildings) {
    const to = new Map<string, Set<string>>()
    for (const f of [...b.members].sort(cmp)) {
      for (const target of input.importsOf(f)) {
        const other = home.get(target)
        if (other === undefined || other === b.id) continue
        to.set(other, (to.get(other) ?? new Set()).add(f))
        users.set(target, (users.get(target) ?? new Set()).add(b.id))
        usedBy.get(other)?.add(b.id)
      }
      // One finding a loop: a loop that makes five calls is one place to look at, not five.
      const byLoop = new Map<string, LoopCall[]>()
      for (const c of input.loopsOf(f)) {
        const key = `${c.kind}:${c.loopLine}`
        const same = byLoop.get(key)
        if (same) same.push(c)
        else byLoop.set(key, [c])
      }
      for (const [key, calls] of byLoop) {
        const { kind, loopLine } = calls[0]
        const names = [...new Set(calls.map((c) => c.call))]
        const shown = names.slice(0, SHOWN).join(', ') + (names.length > SHOWN ? ` and ${names.length - SHOWN} more` : '')
        const refs = new Set(calls.flatMap((c) => (c.via === undefined ? [c.line] : [c.line, c.via])))
        loops.push({
          kind,
          calls: calls.length,
          found: {
            id: `loop-call:${f}:${key}`,
            kind: 'loop-call',
            parts: [b.id],
            text:
              calls.length === 1
                ? `A ${kind} call, ${shown}, may run once for every item of the loop on line ${loopLine}.`
                : `Each item of the loop on line ${loopLine} may make up to ${calls.length} ${kind} calls: ${shown}.`,
            evidence: [...refs].slice(0, SHOWN).map((line) => ({ kind: 'file', ref: `${f}:${line}` }))
          }
        })
      }
    }
    via.set(b.id, to)
  }
  const next = new Map([...via].map(([id, to]) => [id, [...to.keys()].sort(cmp)]))
  const madeBy = (from: string, to: string): Set<string> => via.get(from)?.get(to) as Set<string>
  const link = (from: string, to: string): Bottleneck['evidence'][number] => ({ kind: 'file', ref: [...madeBy(from, to)][0] })
  const say = (parts: readonly string[]): string => {
    const shown = parts.slice(0, SHOWN).map((id) => nameOf.get(id) as string).join(', ')
    return parts.length > SHOWN ? `${shown} and ${parts.length - SHOWN} more` : shown
  }

  const groups = knots(ids, next)
  const cycles = groups
    .filter((k) => k.length > 1)
    .sort((a, b) => b.length - a.length || cmp(a[0], b[0]))
    .map((knot): Bottleneck => {
      const ring = shortestRing(knot, next)
      const rest = knot.length > ring.length ? ` ${knot.length} parts in all are tied together this way.` : ''
      const [thin] = ring.map((id, i) => ({ id, to: ring[(i + 1) % ring.length] })).map((l) => ({ ...l, n: madeBy(l.id, l.to).size })).sort((a, b) => a.n - b.n)
      const cut = ` The thinnest link is ${nameOf.get(thin.id)} to ${nameOf.get(thin.to)}, made by ${thin.n} file${thin.n === 1 ? '' : 's'}.`
      return {
        id: `cycle:${ring.join('>')}`,
        kind: 'cycle',
        parts: ring,
        text: `These parts depend on each other in a circle: ${say(ring)}.${rest}${cut}`,
        evidence: ring.map((id, i) => link(id, ring[(i + 1) % ring.length]))
      }
    })

  const counts = ids.map((id) => (usedBy.get(id) as Set<string>).size)
  const middle = [...counts].sort((a, b) => a - b)[Math.floor(counts.length / 2)] ?? 0
  const hubFrom = Math.max(HUB_MIN, (ids.length - 1) * HUB_SHARE, middle * HUB_TIMES)
  const hubs = ids
    .map((id, i) => ({ id, n: counts[i] }))
    .filter((h) => h.n >= hubFrom)
    .sort((a, b) => b.n - a.n || cmp(a.id, b.id))
    .map(({ id, n }): Bottleneck => {
      const [top] = [...users].filter(([f]) => home.get(f) === id).sort((a, b) => b[1].size - a[1].size || cmp(a[0], b[0]))
      return {
        id: `hub:${id}`,
        kind: 'hub',
        parts: [id],
        text: `${n} of the ${ids.length - 1} other parts depend on ${nameOf.get(id)}, so a change here can reach them all. Its most used file is ${top[0].slice(top[0].lastIndexOf('/') + 1)}, used by ${top[1].size} of them.`,
        evidence: [{ kind: 'file', ref: top[0] }, ...[...(usedBy.get(id) as Set<string>)].sort(cmp).slice(0, SHOWN - 1).map((from) => link(from, id))]
      }
    })

  // Longest run of groups; each group comes after the ones it depends on, so one pass does it.
  const groupOf = new Map<string, number>()
  groups.forEach((k, i) => k.forEach((id) => groupOf.set(id, i)))
  const run = groups.map(() => ({ length: 1, from: '', to: '' }))
  groups.forEach((k, i) => {
    for (const id of k) for (const to of next.get(id) as string[]) {
      const j = groupOf.get(to) as number
      if (j !== i && run[j].length + 1 > run[i].length) run[i] = { length: run[j].length + 1, from: id, to }
    }
  })
  let at = run.reduce((best, r, i) => (best < 0 || r.length > run[best].length || (r.length === run[best].length && groups[i][0] < groups[best][0]) ? i : best), -1)
  const chains: Bottleneck[] = []
  if (at >= 0 && run[at].length >= CHAIN_MIN) {
    const parts: string[] = []
    const evidence: Bottleneck['evidence'] = []
    for (; run[at].to; at = groupOf.get(run[at].to) as number) {
      parts.push(run[at].from)
      evidence.push(link(run[at].from, run[at].to))
      if (!run[groupOf.get(run[at].to) as number].to) parts.push(run[at].to)
    }
    chains.push({
      id: `chain:${parts[0]}>${parts[parts.length - 1]}`,
      kind: 'chain',
      parts,
      text: `${parts.length} parts each depend on the next, from ${nameOf.get(parts[0])} to ${nameOf.get(parts[parts.length - 1])}: a change at the end can reach the start.`,
      evidence: evidence.slice(0, SHOWN)
    })
  }

  // The shapes are few and capped, so they are never crowded out by a project full of loops.
  const shapes = [...cycles.slice(0, MAX_CYCLES), ...hubs.slice(0, MAX_HUBS), ...chains]
  // Database calls before web calls, then the loop that makes the most.
  const inOrder = loops.sort((x, y) => cmp(x.kind, y.kind) || y.calls - x.calls).map((l) => l.found)
  const list = [...inOrder.slice(0, MAX_BOTTLENECKS - shapes.length), ...shapes]
  return { list, more: loops.length + cycles.length + hubs.length + chains.length - list.length }
}
