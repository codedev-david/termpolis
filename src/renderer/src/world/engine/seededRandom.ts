/**
 * Seeded random numbers for the map's decoration: the stars, the dust, a part's fog and a line's packets. A seed gives
 * the same numbers on every open, so the picture depends only on what is drawn, never on how many Math.random calls
 * the page made before the map was built.
 */

/** Numbers in [0, 1) (mulberry32): the same seed, the same sequence. */
export function seededRandom(seed: number): () => number {
  let a = seed | 0
  return (): number => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A seed from a name (32-bit FNV-1a): each part's decoration from its own id, so a part added or gone moves no other's. */
export function seedOf(name: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}
