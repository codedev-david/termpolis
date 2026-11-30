// scripts/checkWorldExportBundle.cjs: the exported page's runtime must be one classic inline script, so it may
// not hold "</script" (any case), "import(" or "import.meta", must stay under its size bound, and no .wasm may sit
// beside it. It carries the Holotable shaders (the HOLO_SLAB marker) and names no font or asset by an http(s) URL.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error -- untyped CJS script
import { assetProblems, checkBundle, main, MARKER, MAX_BYTES } from '../../scripts/checkWorldExportBundle.cjs'

/** What the built script carries of the Holotable shaders: the slab shader's head (themes.ts, section 4). */
const MARK = 'var h="#define HOLO_SLAB 1";'
const dirs: string[] = []
/** dist-world with `text` as world-export.js, after the shaders' marker unless `bare`. */
function dist(text: string | null, extra: string[] = [], bare = false): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-export-check-'))
  dirs.push(dir)
  if (text !== null) fs.writeFileSync(path.join(dir, 'world-export.js'), bare ? text : MARK + text)
  for (const name of extra) fs.writeFileSync(path.join(dir, name), 'x')
  return dir
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('checkBundle', () => {
  it('passes clean text', () => {
    expect(checkBundle(dist('(function(){var a="<\\/script>";console.log(a)})();'))).toEqual([])
  })

  it.each([
    ['</SCRIPT', 'x="</SCRIPT>"', '</script'],
    ['</script', 'x="</script>"', '</script'],
    ['import(', 'await import(n)', 'import('],
    ['import.meta', 'var u=import.meta.url', 'import.meta'],
    ['<!--', 'x="<!--<script>"', '<!--'],
  ])('fails on %s', (_, text, word) => {
    const problems = checkBundle(dist(text))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`"${word}"`)
  })

  it('fails when the script is over its size bound', () => {
    const base = MARK.length
    expect(checkBundle(dist('x'.repeat(11)), base + 10)).toEqual([`world-export.js is ${base + 11} bytes, over the ${base + 10}-byte bound`])
    expect(checkBundle(dist('x'.repeat(10)), base + 10)).toEqual([])
    expect(MAX_BYTES).toBeGreaterThan(100_000)
  })

  it('fails when a .wasm file sits beside the script', () => {
    const problems = checkBundle(dist('ok', ['ort-wasm-simd-threaded.wasm', 'world-viewer.js']))
    expect(problems).toEqual(['ort-wasm-simd-threaded.wasm was emitted beside the script: the page carries the wasm itself'])
  })

  it('fails when a .wasm file sits in a folder under dist-world (Vite puts assets in assets/)', () => {
    const dir = dist('ok')
    fs.mkdirSync(path.join(dir, 'assets', 'deep'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'assets', 'deep', 'ort-wasm-simd-threaded.wasm'), 'x')
    fs.writeFileSync(path.join(dir, 'assets', 'world.css'), 'x')
    expect(checkBundle(dir)).toEqual([`${path.join('assets', 'deep', 'ort-wasm-simd-threaded.wasm')} was emitted beside the script: the page carries the wasm itself`])
  })

  it('fails when the script is missing', () => {
    expect(checkBundle(dist(null))[0]).toContain('world-export.js is missing')
  })

  it('fails when the script lacks the Holotable shaders (the HOLO_SLAB marker), as an export of an older engine would', () => {
    expect(MARKER).toBe('HOLO_SLAB')
    expect(checkBundle(dist('(function(){})();', [], true))).toEqual(['world-export.js lacks the HOLO_SLAB marker: the Holotable shaders are not in it'])
    expect(checkBundle(dist('(function(){})();'))).toEqual([])
  })

  it.each([
    ['a web font stylesheet', 'l.href="https://fonts.googleapis.com/css2?family=Inter"', 'loads a web font'],
    ['a web font file', 'u="https://fonts.gstatic.com/s/inter/v12/a.woff2"', 'loads a web font'],
    ['a CSS url() to an http address', 's.textContent="@font-face{src:url(http://cdn.example.test/f)}"', 'a CSS url()'],
    ['a font by URL', 'f="https://cdn.example.test/fonts/display.ttf"', 'names a font or asset'],
    ['a decoder by URL', 'd="https://cdn.example.test/draco/decoder.wasm"', 'names a font or asset'],
    ['a texture by URL, with a query', "t='http://cdn.example.test/tex/floor.png?v=2'", 'names a font or asset'],
    ['a model by URL', 'm=`https://cdn.example.test/city.glb`', 'names a font or asset'],
  ])('fails on %s: the page can fetch nothing, so it would draw without it', (_, text, why) => {
    const problems = checkBundle(dist(text))
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.some((p: string) => p.startsWith('world-export.js ') && p.includes(why))).toBe(true)
  })

  it('passes the namespace, documentation and link URLs the bundle carries (Three.js, the page\'s own link)', () => {
    const text = ['http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg', 'https://discourse.threejs.org/t/updates-to-lighting-in-three-js-r155/53733.', 'https://termpolis.com', 'https://web.dev/cross-origin-isolation-guide/', 'http://www.blackpawn.com/texts/pointinpoly/default.html']
      .map((u) => `"${u}"`).join(';')
    expect(checkBundle(dist(text))).toEqual([])
    expect(assetProblems('x.js', text)).toEqual([])
  })
})

describe('main', () => {
  it('returns 0 and says the script is fine', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(main(dist('ok'))).toBe(0)
    expect(log.mock.calls[0][0]).toContain('is fine')
  })

  it('returns 1 and prints each problem', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(main(dist('import.meta; import(x)'))).toBe(1)
    expect(err).toHaveBeenCalledTimes(2)
  })
})
