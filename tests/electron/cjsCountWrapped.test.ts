// FLAKES R12 item 4 ruling 2a, case D (wip, never lands): the proposed coverage-only loader wrapper. Node's CJS loader
// still resolves, caches and calls the module, but the probe's source is compiled under a file:// filename so V8 reports
// a file:// url. probe-d.cjs is loaded ONLY by createRequire, hit() called 7 times.
import Module, { createRequire } from 'node:module'
import vm from 'node:vm'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
const require_ = createRequire(import.meta.url)
type Compile = (this: { exports: unknown }, content: string, filename: string) => unknown
const proto = Module.prototype as unknown as { _compile: Compile }
const original = proto._compile
const PROBE_DIR = `${path.sep}cjs-count-probe${path.sep}`
beforeAll(() => {
  proto._compile = function (this: { exports: unknown }, content: string, filename: string) {
    if (!filename.includes(PROBE_DIR)) return original.call(this, content, filename)
    const source = content.replace(/^#!.*/, (line) => ' '.repeat(line.length))
    const fn = vm.compileFunction(source, ['exports', 'require', 'module', '__filename', '__dirname'], {
      filename: pathToFileURL(filename).href,
    })
    return fn.call(this.exports, this.exports, createRequire(filename), this, filename, path.dirname(filename))
  }
})
afterAll(() => { proto._compile = original })
describe('cjs count probe D: createRequire under the file:// wrapper', () => {
  it('calls hit 7 times through createRequire', () => {
    const m = require_('../../src/cjs-count-probe/probe-d.cjs') as { hit: (n: number) => number }
    let sum = 0
    for (let i = 0; i < 7; i++) sum += m.hit(i)
    expect(sum).toBe(42)
  })
})
