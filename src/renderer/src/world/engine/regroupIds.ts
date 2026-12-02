// ls11, ruling 4: a regroup must never orphan what points at a part. The building-cap post-pass moves a few files
// between buildings, so a building it empties is gone, a district may go with it, and a line drawn to either one is
// redrawn to where its end went. What the person kept (a saved view's selection, the evidence chips of an answer on
// show) still names the old ids. These helpers say where each old id went, so those can follow it.
import type { WorldDoc } from '../../../../shared/world/types'
import { regroupFollow } from './createWorldViewer'

/** Whether `d` draws a part with this id: a building, a district, an outside party or a line. */
const has = (d: WorldDoc, id: string): boolean =>
  d.buildings.some((b) => b.id === id) || d.districts.some((x) => x.id === id) || d.externals.some((x) => x.id === id) || d.edges.some((e) => e.id === id)

/** Where a line's end went: itself when `after` still draws it (a building or an outside party), else its follower. */
function endOf(before: WorldDoc, after: WorldDoc, id: string): string | null {
  if (after.buildings.some((b) => b.id === id) || after.externals.some((x) => x.id === id)) return id
  return regroupFollow(before, after, id, 'building')
}

/**
 * Where the part `id` of `before` is in `after`, a regroup of it. Itself, when `after` still has it. A building or a
 * district the regroup took away goes to the one that took most of its files (regroupFollow). A line goes to the line
 * of `after` that joins where its two ends went, the same way round, and only when `after` draws that line: a regroup
 * that put both ends in one building leaves the line nowhere. Null when nothing took it over.
 */
export function regroupTarget(before: WorldDoc, after: WorldDoc, id: string): string | null {
  if (has(after, id)) return id
  if (before.buildings.some((b) => b.id === id)) return regroupFollow(before, after, id, 'building')
  if (before.districts.some((x) => x.id === id)) return regroupFollow(before, after, id, 'district')
  const line = before.edges.find((e) => e.id === id)
  if (line === undefined) return null
  const from = endOf(before, after, line.from)
  const to = endOf(before, after, line.to)
  if (from === null || to === null) return null
  return after.edges.find((e) => e.from === from && e.to === to)?.id ?? null
}

/**
 * The ids of `before` that `after` (a regroup of it) took away, each with the part that took it over. Buildings,
 * districts and lines only: an outside party is never regrouped. An id that nothing took over is left out.
 */
export function regroupIdMap(before: WorldDoc, after: WorldDoc): Map<string, string> {
  const out = new Map<string, string>()
  const ids = [...before.buildings.map((b) => b.id), ...before.districts.map((x) => x.id), ...before.edges.map((e) => e.id)]
  for (const id of ids) {
    if (has(after, id)) continue
    const to = regroupTarget(before, after, id)
    if (to !== null) out.set(id, to)
  }
  return out
}

/**
 * Two regroups in a row as one map: an id the first moved goes on to where the second moved its target, and an id
 * only the second moved goes where the second sent it. So an answer asked two regroups ago still finds its parts.
 */
export function composeIdMaps(older: ReadonlyMap<string, string>, step: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>()
  for (const [from, to] of older) out.set(from, step.get(to) ?? to)
  for (const [from, to] of step) if (!out.has(from)) out.set(from, to)
  return out
}
