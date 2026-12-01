// The map's draw and build code never reads the page's Math.random (OPENDIFF). What the page did beforehand moved the
// stars, the dust, a part's fog and a line's packets on every open; they take seeded numbers (seededRandom.ts), and
// this check keeps a Math.random call from coming back into any file that builds or draws the world.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(__dirname, '../../..')
/** The world's draw and build code: the engine, and the pane that hosts it. */
const DIRS = ['src/renderer/src/world', 'src/renderer/src/components/World']

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

/** The code with its comments blanked (kept to the same lines), so a comment naming Math.random is not a call. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, (_c, pre: string) => pre)
}

describe('world code never reads Math.random', () => {
  it('no file that builds or draws the world calls Math.random', () => {
    const files = DIRS.flatMap((d) => sources(join(ROOT, d)))
    const names = files.map((f) => relative(ROOT, f).split('\\').join('/'))
    expect(names).toContain('src/renderer/src/world/engine/threeRenderer.ts') // the walk reached the renderer
    const calls: string[] = []
    files.forEach((f, i) => {
      code(readFileSync(f, 'utf8')).split('\n').forEach((line, n) => {
        if (/\bMath\s*(\.\s*random|\[\s*['"`]random['"`]\s*\])/.test(line)) calls.push(`${names[i]}:${n + 1}`)
      })
    })
    expect(calls).toEqual([])
  })

  it('the check sees a call, and not a comment', () => {
    expect(code('const a = 1 // Math.random\n/* Math.random */ const b = Math.random()')).toMatch(/Math\.random\(\)/)
    expect(code('// Math.random()\n/**\n * Math.random\n */')).not.toMatch(/Math/)
  })
})
