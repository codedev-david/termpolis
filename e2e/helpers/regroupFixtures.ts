// The building-cap post-pass (ls11) fixtures the e2e specs map, with a known outcome on group.ts and refine.ts as they
// are (tests/electron/ls11Fixtures.test.ts holds each to it, so a solver change that breaks one fails there first).
// Every file is a one-line module with no imports, in three folders under src; every third file of each folder sits in
// an inner folder.

/** A project of three folders of `sizes` files. */
function capProject(name: string, sizes: readonly number[]): Record<string, string> {
  const files: Record<string, string> = { 'package.json': JSON.stringify({ name, version: '1.0.0' }) }
  sizes.forEach((n, d) => {
    for (let i = 0; i < n; i++) files[`src/d${d}/${i % 3 === 0 ? 'inner/' : ''}f${i}.ts`] = `export const v${i} = ${i}\n`
  })
  return files
}

/**
 * A project whose first map the full solve changes: 121 files, d0 holding 42, d1 28 and d2 50. Found by a search over
 * generated projects (seed 14): the full solve takes three of d0's buildings away and adds three new ones; d1 and d2
 * stay as they are. The post-pass pushes it again as `regrouped`.
 */
export function regroupFiles(): Record<string, string> {
  return capProject('regroup', [42, 28, 50])
}

/**
 * A project whose first map the full solve leaves as it is: 112 files, d0 holding 44, d1 28 and d2 40. Its first map
 * needs the cap repair (four moves), and the full solve finds those same four moves, so the host marks the stage cache
 * refined and pushes nothing (worldHost.ts applyRefine, sameMoves). Found by a search over the same shape.
 */
export function sameMovesFiles(): Record<string, string> {
  return capProject('same-moves', [44, 28, 40])
}
