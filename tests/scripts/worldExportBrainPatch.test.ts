// @vitest-environment node
// vite.world.config.ts brainWasmPatch: the brain pass turns wllama's module worker into a classic one (a blob: module
// worker is refused under the page's CSP) and makes its wasm loader take the bytes the page holds (the CSP forbids
// the fetch). It touches only wllama's ESM file and fails the build when either text is not there exactly once.
import { describe, expect, it } from 'vitest'
import { brainWasmPatch } from '../../vite.world.config'

const WLLAMA_ID = '/repo/node_modules/@wllama/wllama/esm/index.js'
const WORKER = 'new Worker(workerURL, { type: "module" })'
const FETCH = 'const url = this.resources.wasmPath;'
type Transform = (code: string, id: string) => { code: string; map: null } | null
const transform = brainWasmPatch().transform as unknown as Transform

describe('brainWasmPatch', () => {
  it('leaves every other module alone, even one holding the same text', () => {
    expect(transform(`${WORKER};${FETCH}`, '/repo/src/world-export/brain/entry.ts')).toBeNull()
    expect(transform(`${WORKER};${FETCH}`, '/repo/node_modules/@wllama/wllama/esm/index.min.js')).toBeNull()
    expect(transform(`${WORKER};${FETCH}`, '/repo/node_modules/other/wllama/esm/index.js')).toBeNull()
  })

  it.each([WLLAMA_ID, `${WLLAMA_ID}?v=1`, 'C:\\repo\\node_modules\\@wllama\\wllama\\esm\\index.js'])('patches both places in %s', (id) => {
    const out = transform(`a();return ${WORKER};b();${FETCH}c()`, id)!
    expect(out.map).toBeNull()
    expect(out.code).toContain('return new Worker(workerURL);')
    expect(out.code).not.toContain('type: "module"')
    expect(out.code).toContain(`${FETCH} const tpBytes = globalThis.__tpWasmBytes; if (tpBytes) return yield WebAssembly.compile(tpBytes);c()`)
  })

  it.each([
    ['no worker', FETCH],
    ['two workers', `${WORKER};${WORKER};${FETCH}`],
    ['no loader', WORKER],
    ['two loaders', `${WORKER};${FETCH};${FETCH}`],
  ])('fails the build when wllama holds %s', (_, code) => {
    expect(() => transform(code, WLLAMA_ID)).toThrow(/expected exactly one .* @wllama\/wllama changed, update brainWasmPatch/)
  })
})
