import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// waitForRest reads the world probe (window.__termpolis_world), which WorldView installs only with a viewer: the 3D map.
// TERMPOLIS_E2E_WORLD_2D=1 runs e2e/world-platform.spec.ts with no WebGL, so there is no viewer and no probe, and a
// waitForRest there waits its whole timeout for "no world probe (no world drawn)" (test 9 failed so on ubuntu's
// e2e-full(1), run 48884213680). A test that runs in the 2D list must reach waitForRest only inside a WebGL branch.
const SPEC = path.resolve(__dirname, '..', '..', 'e2e', 'world-platform.spec.ts')

/** The test bodies of the spec (from `test('` to the next one), as [title, lines]. */
const tests = (): Array<[string, string[]]> => {
  const lines = fs.readFileSync(SPEC, 'utf8').split('\n')
  const starts = lines.flatMap((l, i) => (/^ {2}test\(/.test(l) ? [i] : []))
  return starts.map((s, k) => [lines[s].trim(), lines.slice(s, starts[k + 1] ?? lines.length)])
}

describe('world-platform.spec: waitForRest in a test that runs without WebGL', () => {
  it('is inside a WebGL branch (deeper than the test body, or an if (mode is webgl) line), or the test skips the 2D list', () => {
    const unguarded: string[] = []
    for (const [title, body] of tests()) {
      if (body.some((l) => /test\.skip\(mode === '2d'/.test(l))) continue
      for (const l of body) if (/\bwaitForRest\(/.test(l) && /^ {4}\S/.test(l) && !/^ {4}if \(mode === 'webgl'\) /.test(l)) unguarded.push(`${title} :: ${l.trim()}`)
    }
    expect(unguarded).toEqual([])
  })

  it('finds the tests it checks', () => {
    const all = tests()
    expect(all.length).toBeGreaterThan(8)
    expect(all.some(([, b]) => b.some((l) => /\bwaitForRest\(/.test(l)))).toBe(true)
  })
})
