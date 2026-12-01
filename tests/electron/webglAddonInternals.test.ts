// TerminalPane reads two of xterm's WebGL addon internals (webglInternals): the renderer's canvas, to hear a lost
// context at once rather than after the addon's own 3 s wait, and its GL context, to free it on release rather than
// leave it to garbage collection while it holds one of Chromium's 16 slots. Neither is public API. An upgrade that
// renames them would leave both silently undone (the reads are optional), so these pin the names in the build the
// app bundles, and the version they were read from.
import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

const dir = path.join(process.cwd(), 'node_modules', '@xterm', 'addon-webgl')
const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version: string; module: string }
const repo = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
const built = fs.readFileSync(path.join(dir, pkg.module), 'utf8')

describe("xterm's WebGL addon internals TerminalPane reads", () => {
  it('pin: the addon is 0.19.0, pinned exactly, and bundled from its ES module build', () => {
    expect(pkg.version).toBe('0.19.0')
    expect(repo.dependencies?.['@xterm/addon-webgl'] ?? repo.devDependencies?.['@xterm/addon-webgl']).toBe('0.19.0')
    expect(pkg.module).toBe('lib/addon-webgl.mjs')
  })

  it('pin: the addon keeps its renderer on _renderer, set as the addon is loaded', () => {
    expect(built).toContain('this._renderer=this._register(new ')
  })

  it("pin: the addon's dispose reads xterm 6's _core._store, which xterm 5.5 has not got, so restoreDomRenderer puts the DOM renderer back", () => {
    expect(built).toContain('this._terminal._core._store._isDisposed')
    const xterm = fs.readFileSync(path.join(process.cwd(), 'node_modules', '@xterm', 'xterm', 'lib', 'xterm.js'), 'utf8')
    expect(xterm).not.toContain('_store')
    expect(xterm).toContain('_createRenderer(){return')
    expect(xterm).toContain('setRenderer(e){this._renderer.value=e')
    expect(xterm).toContain('_renderer=this.register(new h.MutableDisposable)')
  })

  it('pin: the renderer draws on _canvas, its WebGL2 context is _gl, and its own lost listener waits 3 s', () => {
    expect(built).toContain('this._canvas=this._coreBrowserService.mainDocument.createElement("canvas")')
    expect(built).toContain('this._gl=this._canvas.getContext("webgl2"')
    expect(built).toMatch(/this\._canvas,"webglcontextlost",[\s\S]{0,400}\},3e3\)/)
  })
})
