// Lumopolis id migration (WP5): the id rules changed once (group.ts uniqueIds and idSlug, compile.ts externals), so a
// world compiled before the change may hold ids the new rules no longer give: `b-root` for a part named only in emoji
// or a non-Latin script, `-2`/`-3` collision suffixes, a bare `x-`, or one orb for two hosts that slug alike. What a
// person attached to those ids (notes, hand-set service names, positions, a design's matches) follows the part to its
// new id. Pure: compile.ts renames its previous doc and the listed annotations with the map, and asks the annotation
// store to rename the saved file once (annotations.ts rename). A part is only ever renamed to a part that is the same
// thing: for a building or district, the one holding most of its files (FLOORSTAB: a file added elsewhere can re-anchor
// a part, and its id moves); for an orb, the same host or agent; for a line, the same two ends.
import type { Claim, External, WorldDoc, WorldEdge } from '../../shared/world/types'
import type { Grouping } from './group'
import { edgeId } from './group'

/** An id a collision or the unicode fallback shaped (a `--` suffix, a `u` short-hash slug), or one only the old rules gave (`-2`, `root`). */
const SHAPED = /--|(^|-)u[0-9a-f]{6}(-|$)/
const OLD_SHAPED = /-\d+$|^[bd]-root(-|$)/
/** A building or district whose files are all the same moves to its new id first when either id was shaped by a collision
 *  or a fallback: the id rules renamed it, and nothing about it changed. Every other part whose id changed, a plain name
 *  with the same files among them, goes by the majority rule (pairByMost) and is labelled again (`relabel`). */
const shapedPair = (from: string, to: string): boolean => SHAPED.test(to) || SHAPED.test(from) || OLD_SHAPED.test(from)

/** The key two orbs share when they are the same orb: their kind and their host in punycode (compile.ts hostOf). */
export type OrbKey = (x: Pick<External, 'kind' | 'name'>) => string

const filesKey = (files: string[]): string => [...files].sort().join('\0')

/** Pairs each old id that vanished with the one new id that appeared and has the same key; ids with a shared key are left alone. */
function pairUp(old: Map<string, string>, now: Map<string, string>, keep: (from: string, to: string) => boolean, out: Map<string, string>): void {
  const byKey = (m: Map<string, string>, other: Map<string, string>): Map<string, string | null> => {
    const r = new Map<string, string | null>()
    for (const [id, k] of m) if (!other.has(id)) r.set(k, r.has(k) ? null : id)
    return r
  }
  const gone = byKey(old, now)
  const came = byKey(now, old)
  for (const [k, from] of gone) {
    const to = came.get(k)
    if (from !== null && to && keep(from, to)) out.set(from, to)
  }
}

/** How many of the parts in `parts` hold each file. */
function holders(parts: ReadonlyMap<string, readonly string[]>): Map<string, number> {
  const n = new Map<string, number>()
  for (const files of parts.values()) for (const f of files) n.set(f, (n.get(f) ?? 0) + 1)
  return n
}

/**
 * The majority rule (FLOORSTAB), after the exact pairs: a new part whose id the old doc did not have takes the id of the
 * old part holding most of its surviving files (its files any old part held), when that is more than half of them and
 * that old id is gone (an old part still there kept its id, and what left it is a new part). Ties between old parts are
 * impossible under this strict majority: two old ids each holding `most` files means survived >= 2*most, so
 * most*2 > survived fails and neither is taken. Do not add an old-id tie-break; it can never be reached. An old id goes
 * to one new part only, the one holding most of its files (ties: the lowest new id). A file counts for an old part only
 * when exactly one old part and one new part hold it. Each new id paired here goes in `relabel`.
 */
function pairByMost(
  old: ReadonlyMap<string, readonly string[]>,
  now: ReadonlyMap<string, readonly string[]>,
  out: Map<string, string>,
  relabel: Set<string> | undefined
): void {
  const taken = new Set(out.values())
  const oldHeld = holders(old)
  const nowHeld = holders(now)
  const owner = new Map<string, string>()
  for (const [id, files] of old) for (const f of files) if (oldHeld.get(f) === 1) owner.set(f, id)
  const claims: { from: string; to: string; count: number }[] = []
  for (const [to, files] of now) {
    if (old.has(to) || taken.has(to)) continue
    let survived = 0
    const count = new Map<string, number>()
    for (const f of files) {
      if (!oldHeld.has(f)) continue
      survived++
      const from = owner.get(f)
      if (from !== undefined && nowHeld.get(f) === 1) count.set(from, (count.get(from) ?? 0) + 1)
    }
    let best: string | undefined
    let most = 0
    // No tie-break: two old ids tied at `most` mean survived >= 2*most, which fails the strict majority test below.
    for (const [from, c] of count) if (c > most) [best, most] = [from, c]
    if (best !== undefined && most * 2 > survived && !now.has(best) && !out.has(best)) claims.push({ from: best, to, count: most })
  }
  // Each new id claims once, so two claims never share `to`.
  claims.sort((a, b) => b.count - a.count || (a.to < b.to ? -1 : 1))
  const used = new Set<string>()
  for (const c of claims) {
    if (used.has(c.from)) continue
    used.add(c.from)
    out.set(c.from, c.to)
    relabel?.add(c.to)
  }
}

/**
 * Old id → new id for every part of `previous` whose id moved: buildings and districts holding exactly the same files
 * under a shaped id (shapedPair), then the rest by the majority rule (pairByMost), orbs of the same kind and host, and
 * the lines between renamed ends. It runs on every compile, so a part a new sibling's collision renames later, or a new
 * file re-anchors, keeps what was attached to it too. Empty when nothing was renamed. The new ids of the buildings and
 * districts the majority rule paired, which the compile labels again, go in `relabel`.
 */
export function idRenames(
  previous: WorldDoc,
  g: Grouping,
  ext: { externals: readonly External[]; edges: readonly WorldEdge[] },
  orbKey: OrbKey,
  relabel?: Set<string>
): Map<string, string> {
  const out = new Map<string, string>()
  const keys = (m: ReadonlyMap<string, readonly string[]>): Map<string, string> => new Map([...m].map(([id, files]) => [id, filesKey([...files])]))
  const pairParts = (old: ReadonlyMap<string, readonly string[]>, now: ReadonlyMap<string, readonly string[]>): void => {
    const found = new Map<string, string>()
    pairUp(keys(old), keys(now), shapedPair, found)
    pairByMost(old, now, found, relabel)
    for (const [from, to] of found) out.set(from, to)
  }
  pairParts(new Map(previous.buildings.map((b) => [b.id, b.members])), new Map(g.buildings.map((b) => [b.id, b.members])))
  const districtFiles = (ds: { id: string }[], bs: { districtId: string; members: string[] }[]): Map<string, string[]> =>
    new Map(ds.map((d) => [d.id, bs.filter((b) => b.districtId === d.id).flatMap((b) => b.members)]))
  pairParts(districtFiles(previous.districts, previous.buildings), districtFiles(g.districts, g.buildings))
  pairUp(new Map(previous.externals.map((x) => [x.id, orbKey(x)])), new Map(ext.externals.map((x) => [x.id, orbKey(x)])), () => true, out)
  if (out.size === 0) return out
  const m = (id: string): string => out.get(id) ?? id
  const nowEdges = new Set([...g.edges.map((e) => edgeId(e)), ...ext.edges.map((e) => e.id)])
  const oldEdges = new Set(previous.edges.map((e) => e.id))
  const taken = new Set<string>()
  const left: WorldEdge[] = []
  for (const e of previous.edges) {
    if (nowEdges.has(e.id)) continue
    const to = edgeId({ from: m(e.from), to: m(e.to) })
    if (nowEdges.has(to) && !oldEdges.has(to)) {
      out.set(e.id, to)
      taken.add(to)
    } else left.push(e)
  }
  // A line to an orb that held two hosts (G09) goes to the orb of the host its label names: an orb's line is labelled
  // with what the code calls, so the same building and label is the same line.
  const orbs = new Set(previous.externals.map((x) => x.id))
  pairUp(
    new Map(left.filter((e) => orbs.has(e.to)).map((e) => [e.id, `${m(e.from)}\0${e.label}`])),
    new Map(ext.edges.filter((e) => !oldEdges.has(e.id) && !taken.has(e.id)).map((e) => [e.id, `${e.from}\0${e.label}`])),
    () => true,
    out
  )
  return out
}

/** `doc` with every id the map names renamed: the parts and their ends, positions, service names and the design's matches. */
export function renameDoc(doc: WorldDoc, map: ReadonlyMap<string, string>): WorldDoc {
  if (map.size === 0) return doc
  const m = (id: string): string => map.get(id) ?? id
  const keys = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).map(([k, v]) => [m(k), v]))
  return {
    ...doc,
    districts: doc.districts.map((d) => ({ ...d, id: m(d.id), members: d.members.map(m) })),
    buildings: doc.buildings.map((b) => ({ ...b, id: m(b.id), districtId: m(b.districtId) })),
    edges: doc.edges.map((e) => ({ ...e, id: m(e.id), from: m(e.from), to: m(e.to) })),
    externals: doc.externals.map((x) => ({ ...x, id: m(x.id) })),
    layout: { ...doc.layout, positions: keys(doc.layout.positions) },
    runtimeNames: keys(doc.runtimeNames),
    ...(doc.runtimeHandSet ? { runtimeHandSet: doc.runtimeHandSet.map(m) } : {}),
    layers: {
      ...doc.layers,
      plan: doc.layers.plan.map((p) => ({
        ...p,
        ...(p.reconcile
          ? {
              reconcile: {
                ...p.reconcile,
                matched: Object.fromEntries(Object.entries(p.reconcile.matched).map(([k, v]) => [k, m(v)])),
                extra: p.reconcile.extra.map(m),
                changed: p.reconcile.changed.map(m)
              }
            }
          : {}),
        ...(p.removes ? { removes: p.removes.map(m) } : {})
      }))
    }
  }
}

/**
 * Annotations with every renamed item's claims moved to its new id, after any the new id already has, a claim held
 * under both kept once (the store caps what it writes). The input is returned as is when the map names none of its ids.
 */
export function renameClaims(byItem: Record<string, Claim[]>, map: ReadonlyMap<string, string>): Record<string, Claim[]> {
  if (!Object.keys(byItem).some((id) => map.has(id))) return byItem
  const out: Record<string, Claim[]> = Object.create(null)
  for (const [id, list] of Object.entries(byItem)) {
    if (!map.has(id)) out[id] = list
  }
  for (const [id, list] of Object.entries(byItem)) {
    const to = map.get(id)
    if (to === undefined) continue
    const have = out[to] ?? []
    const seen = new Set(have.map((c) => JSON.stringify(c)))
    out[to] = [...have, ...list.filter((c) => !seen.has(JSON.stringify(c)))]
  }
  return out
}

/**
 * WP5 fix I2: annotations with every renamed item's claims also under its new id, after any the new id already has, a claim
 * held under both kept once; the old ids keep theirs, so a migration that stops part way loses nothing (the store caps what
 * it writes). The input is returned as is when no claim needs copying. `from`, when given, is what each id copies (the claims
 * the annotation store shows under it, holdb-codex-review); `byItem` is still what is copied into and kept.
 */
export function copyClaims(byItem: Record<string, Claim[]>, map: ReadonlyMap<string, string>, from: Record<string, Claim[]> = byItem): Record<string, Claim[]> {
  let out: Record<string, Claim[]> | null = null
  for (const [id, list] of Object.entries(from)) {
    const to = map.get(id)
    if (to === undefined || to === id) continue
    const have = (out ?? byItem)[to] ?? []
    const seen = new Set(have.map((c) => JSON.stringify(c)))
    const add = list.filter((c) => !seen.has(JSON.stringify(c)))
    if (add.length === 0) continue
    if (out === null) out = Object.assign(Object.create(null), byItem) as Record<string, Claim[]>
    out[to] = [...have, ...add]
  }
  return out ?? byItem
}
