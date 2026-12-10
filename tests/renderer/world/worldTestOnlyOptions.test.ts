import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// The renderer's test-only option hideDistricts (RendererOptions.hideDistricts) draws a district with no plate, no slab
// outline and no ring (its slab's fill drawn), so the e2e spec can tell what they put on screen. Production never sets it: no app code names it but the
// renderer that reads it and the viewer that passes it on, and only the e2e harness turns ?hidedistrict into it.

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')
const RENDERER = 'src/renderer/src/world/engine/threeRenderer.ts'
const VIEWER = 'src/renderer/src/world/engine/createWorldViewer.ts'
const HARNESS = 'tests/e2e/fixtures/world-harness.html'

/** Every file under `dir`, relative to the repo root with forward slashes. */
function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(p))
    else out.push(path.relative(ROOT, p).split(path.sep).join('/'))
  }
  return out
}
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** The text files under `dir` (code, pages, data), whose words can be read. */
const textFiles = (dir: string): string[] => files(dir).filter((f) => /\.(ts|tsx|js|mjs|cjs|html|json|css)$/.test(f))
/** The lines of `rel` that name `word`, trimmed. */
const linesWith = (rel: string, word: string): string[] => read(rel).split('\n').filter((l) => l.includes(word)).map((l) => l.trim())

describe('the test-only hideDistricts option', () => {
  it('no app code sets it: only the renderer reads it and the viewer passes it on', () => {
    const naming = textFiles(SRC).filter((f) => read(f).includes('hideDistricts'))
    expect(naming.sort()).toEqual([VIEWER, RENDERER].sort())
    // The viewer only declares it and hands it to the renderer as it came.
    expect(linesWith(VIEWER, 'hideDistricts')).toEqual([
      '/** Test only: passed to the renderer (RendererOptions.hideDistricts). */',
      'hideDistricts?: readonly string[]',
      '...(opts.hideDistricts ? { hideDistricts: opts.hideDistricts } : {}),',
    ])
    // The renderer declares it and reads it once, into the set the plates and the slab outlines are filtered by.
    const renderer = linesWith(RENDERER, 'hideDistricts')
    expect(renderer).toContain('hideDistricts?: readonly string[]')
    expect(renderer.filter((l) => l.includes('opts.hideDistricts'))).toEqual([
      '/** The districts drawn with no plate, no slab outline and no ring (opts.hideDistricts, test only). */',
      'const hiddenDistricts = new Set(opts.hideDistricts ?? [])',
    ])
    // Its doc comment says it is test only.
    expect(read(RENDERER)).toMatch(/\/\*\*\s*\n\s*\* Test only \(the e2e harness\): the districts whose plate, slab outline and seams and proposed-colour ring are not[^]*?\*\/\s*\n\s*hideDistricts\?: readonly string\[\]/)
  })

  it('no app code reads ?hidedistrict: only the e2e harness turns it into the option', () => {
    expect(textFiles(SRC).filter((f) => read(f).includes('hidedistrict'))).toEqual([])
    const fixtures = textFiles(path.join(ROOT, 'tests/e2e')).filter((f) => read(f).includes('hidedistrict'))
    expect(fixtures).toEqual([HARNESS])
    // Every ?hidedistrict given, each a district id, and nothing when none is.
    expect(linesWith(HARNESS, "query.has('hidedistrict')")).toEqual([
      "...(query.has('hidedistrict') ? { hideDistricts: query.getAll('hidedistrict') } : {}),",
    ])
  })
})

describe('the test-only starSeed option', () => {
  it('no app code sets it: only the renderer reads it, the viewer passes it on and the e2e harness gives it', () => {
    const naming = textFiles(SRC).filter((f) => read(f).includes('starSeed'))
    expect(naming.sort()).toEqual([VIEWER, RENDERER].sort())
    expect(linesWith(VIEWER, 'starSeed')).toEqual([
      '/** Test only: passed to the renderer (RendererOptions.starSeed). */',
      'starSeed?: number',
      '...(opts.starSeed !== undefined ? { starSeed: opts.starSeed } : {}),',
    ])
    expect(linesWith(RENDERER, 'opts.starSeed')).toEqual([
      'const random = opts.starSeed === undefined ? Math.random : mulberry32(opts.starSeed) // starSeed: test only',
    ])
    expect(read(RENDERER)).toMatch(/\/\*\*\s*\n\s*\* Test only \(the e2e harness\): the stars are placed from this seed[^]*?Production never sets it[^]*?\*\/\s*\n\s*starSeed\?: number/)
    const fixtures = textFiles(path.join(ROOT, 'tests/e2e')).filter((f) => read(f).includes('starSeed'))
    expect(fixtures).toEqual([HARNESS])
    expect(linesWith(HARNESS, 'starSeed')).toEqual(['starSeed: 0x5eed,'])
  })
})

describe('the test-only recordShown option', () => {
  it('no app code sets it: only the renderer reads it, the viewer passes it on and the e2e harness gives it', () => {
    const naming = textFiles(SRC).filter((f) => read(f).includes('recordShown'))
    expect(naming.sort()).toEqual([VIEWER, RENDERER].sort())
    expect(linesWith(VIEWER, 'recordShown')).toEqual([
      '/** Test only: passed to the renderer (RendererOptions.recordShown). */',
      'recordShown?: boolean',
      '...(opts.recordShown ? { recordShown: true } : {}),',
    ])
    // The renderer reads it once, around the whole record: with it unset a frame records nothing.
    expect(linesWith(RENDERER, 'opts.recordShown')).toEqual([
      'if (opts.recordShown) {',
    ])
    expect(read(RENDERER)).toMatch(/\/\*\*\s*\n\s*\* Test only \(the e2e harness\): records the camera each presented frame[^]*?Production never sets it[^]*?\*\/\s*\n\s*recordShown\?: boolean/)
    const fixtures = textFiles(path.join(ROOT, 'tests/e2e')).filter((f) => read(f).includes('recordShown'))
    expect(fixtures).toEqual([HARNESS])
    expect(linesWith(HARNESS, 'recordShown')).toEqual(['recordShown: true,'])
  })
})

describe('the test-only arrivalHold option', () => {
  it('no app code sets it: only the renderer reads it, the viewer passes it on and the e2e harness gives it', () => {
    const naming = textFiles(SRC).filter((f) => read(f).includes('arrivalHold'))
    expect(naming.sort()).toEqual([VIEWER, RENDERER].sort())
    expect(linesWith(VIEWER, 'arrivalHold')).toEqual([
      '/** Test only: passed to the renderer (RendererOptions.arrivalHold). */',
      'arrivalHold?: number',
      '...(opts.arrivalHold !== undefined ? { arrivalHold: opts.arrivalHold } : {}),',
    ])
    // The renderer reads it in one place: the arrival's clock, which it stands still.
    expect(linesWith(RENDERER, 'opts.arrivalHold')).toEqual([
      'if (opts.arrivalHold !== undefined) return opts.arrivalHold',
    ])
    expect(read(RENDERER)).toMatch(/\/\*\*\s*\n\s*\* Test only \(the e2e harness\): the arrival stands at this many seconds in[^]*?\*\/\s*\n\s*arrivalHold\?: number/)
    const fixtures = textFiles(path.join(ROOT, 'tests/e2e')).filter((f) => read(f).includes('arrivalHold'))
    expect(fixtures).toEqual([HARNESS])
    expect(linesWith(HARNESS, 'arrivalHold')).toEqual(["...(query.get('arrive') === 'hold' ? { arrivalHold: 0.8 } : {}),"])
  })
})
