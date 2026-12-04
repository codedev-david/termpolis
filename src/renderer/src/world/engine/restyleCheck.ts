// Lumopolis: whether a world drawn again can be restyled in place (threeRenderer's restyle) instead of drawn anew.
// LOOK-A2.1: a status-only world (CI's late answer) changes how parts look, never what stands where; the renderer
// recolours those parts in place, so nothing under way (a rise, a pulse, a framing's rest) is stopped by it.
//
// An allow-list, not a list of changes: only a building's look within RESTYLED, its ring and its heat may differ.
// Everything else of both scenes, fields added later included, must be deeply equal, or the world is drawn anew.
import type { Look, SceneBuilding, SceneModel } from './sceneModel'
import type { SceneText } from './threeRenderer'

/** The looks a building is recoloured between in place: each a solid, depth-writing building of the same parts. */
const RESTYLED: ReadonlySet<Look> = new Set<Look>(['solid', 'amber', 'fog'])

/** Equal values, objects with the same own keys and equal values, arrays equal element by element in order. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  const ra = a as Record<string, unknown>
  const rb = b as Record<string, unknown>
  return ka.every((k) => Object.prototype.hasOwnProperty.call(rb, k) && deepEqual(ra[k], rb[k])) // the renderer is ES2020: no Object.hasOwn
}

/** A building without what a restyle may change: its ring and heat gone, a restyled look named as one. */
function fixedOf(b: SceneBuilding): Record<string, unknown> {
  const { ring: _ring, heat: _heat, look, ...rest } = b
  return { ...rest, look: RESTYLED.has(look) ? 'restyled' : look }
}

/**
 * Whether `next` differs from `prev` only in what a restyle redraws in place: a building's look between solid,
 * amber and fog, its ring and its heat. Its text and line-label switch must be the same too.
 */
export function restylable(prev: SceneModel, next: SceneModel, prevText: SceneText, nextText: SceneText): boolean {
  if (!deepEqual(prevText, nextText)) return false
  const { buildings: pb, ...prevRest } = prev
  const { buildings: nb, ...nextRest } = next
  if (!deepEqual(prevRest, nextRest) || pb.length !== nb.length) return false
  return pb.every((b, i) => deepEqual(fixedOf(b), fixedOf(nb[i])))
}
