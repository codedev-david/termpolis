// scripts/checkWorldBrainBundle.cjs: the on-page AI runtime must be one classic inline script (no "</script", "<!--",
// "import(", "import.meta", no module worker), define TermpolisBrain, carry the patched wasm loader, name no asset by
// URL (apart from wllama's compat-mode CDN string) and stay under its size bound.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error -- untyped CJS script
import { checkBrainBundle, main, MAX_BYTES } from '../../scripts/checkWorldBrainBundle.cjs'

const GOOD = 'globalThis.TermpolisBrain=1;const t=globalThis.__tpWasmBytes;new Worker(u);'
const dirs: string[] = []
function dist(text: string | null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-brain-check-'))
  dirs.push(dir)
  if (text !== null) fs.writeFileSync(path.join(dir, 'world-brain.js'), text)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('checkBrainBundle', () => {
  it('passes a clean script, with the compat CDN string wllama carries', () => {
    expect(checkBrainBundle(dist(GOOD))).toEqual([])
    expect(checkBrainBundle(dist(`${GOOD}const c="https://cdn.jsdelivr.net/npm/@wllama/wllama-compat@4.1.0/wasm/wllama.wasm";`))).toEqual([])
  })

  it.each([
    ['</script>', /ends the inline|"<\/script"/],
    ['</SCRIPT', /"<\/script"/],
    ['<!--', /"<!--"/],
    ['import(x)', /"import\("/],
    ['import.meta.url', /"import\.meta"/],
    ['new Worker(u,{type:"module"})', /module worker/],
    ["new Worker(u,{ type : 'module' })", /module worker/],
  ])('fails on %s', (bad, why) => {
    const problems = checkBrainBundle(dist(GOOD + bad))
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.join('\n')).toMatch(why)
  })

  it('fails when the global or the patched loader is missing', () => {
    expect(checkBrainBundle(dist('globalThis.__tpWasmBytes'))).toEqual([expect.stringContaining('does not define TermpolisBrain')])
    expect(checkBrainBundle(dist('globalThis.TermpolisBrain=1'))).toEqual([expect.stringContaining('lacks the patched wasm loader')])
  })

  it('fails on any other asset URL, and a different CDN wasm', () => {
    expect(checkBrainBundle(dist(`${GOOD}const f="https://example.com/a.wasm";`))).toEqual([expect.stringContaining('names a font or asset by an http(s) URL')])
    expect(checkBrainBundle(dist(`${GOOD}const f="https://fonts.googleapis.com/css";`))).toEqual([expect.stringContaining('loads a web font')])
  })

  it('fails when over the size bound, or when the script is missing', () => {
    expect(checkBrainBundle(dist(GOOD + ' '.repeat(MAX_BYTES)))).toEqual([expect.stringContaining('over the')])
    expect(checkBrainBundle(dist(GOOD + '  '), GOOD.length + 1)).toEqual([expect.stringContaining('over the')])
    expect(checkBrainBundle(dist(null))).toEqual([expect.stringContaining('world-brain.js is missing')])
  })
})

describe('main', () => {
  it('returns 0 and says the script is fine', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(main(dist(GOOD))).toBe(0)
    expect(log.mock.calls[0][0]).toContain('is fine')
  })

  it('returns 1 and prints each problem', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(main(dist('import.meta; import(x)'))).toBe(1)
    expect(err.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('checks the repo\'s dist-world by default (missing here unless built)', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const code = main()
    expect([0, 1]).toContain(code)
    expect(err.mock.calls.length + log.mock.calls.length).toBeGreaterThan(0)
  })
})
