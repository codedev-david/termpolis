// TerminalPane reads two of xterm's WebGL addon internals (webglInternals): the renderer's canvas, to hear a lost
// context at once rather than after the addon's own 3 s wait, and its GL context, to free it on release rather than
// leave it to garbage collection while it holds one of Chromium's 16 slots. Neither is public API. An upgrade that
// renames them would leave both silently undone (the reads are optional), so these pin the names in the build the
// app bundles, and the version they were read from.
//
// The addons must also be the ones released with the core. @xterm/addon-webgl 0.19.0 came from xterm 6's commit and
// declares no peer, so it installed beside xterm 5.5 without a warning; its dispose reads xterm 6's _core._store,
// threw on 5.5 before it put the DOM renderer back, and every pane that gave its context up drew nothing.
import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

type Pkg = { version: string; main?: string; module?: string; peerDependencies?: Record<string, string> }
const modules = path.join(process.cwd(), 'node_modules', '@xterm')
const readPkg = (name: string): Pkg => JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8')) as Pkg
const repo = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
const declared = (name: string): string | undefined => repo.dependencies?.[`@xterm/${name}`] ?? repo.devDependencies?.[`@xterm/${name}`]
const pkg = readPkg('addon-webgl')
const built = fs.readFileSync(path.join(modules, 'addon-webgl', pkg.main ?? ''), 'utf8')
const xterm = fs.readFileSync(path.join(modules, 'xterm', 'lib', 'xterm.js'), 'utf8')

// Each addon the app loads, at the release cut with xterm 5.5.0 (2024-04-05, gitHead 9ba6c00a).
const RELEASED_WITH_5_5: Record<string, string> = {
  'addon-fit': '0.10.0',
  'addon-search': '0.15.0',
  'addon-unicode11': '0.8.0',
  'addon-web-links': '0.11.0',
  'addon-webgl': '0.18.0',
}

describe("xterm's WebGL addon internals TerminalPane reads", () => {
  it('the core is xterm 5.5.0 and every addon is the one released with it, pinned exactly, with its peer on xterm 5', () => {
    expect(readPkg('xterm').version).toBe('5.5.0')
    expect(declared('xterm')).toBe('5.5.0')
    for (const [name, version] of Object.entries(RELEASED_WITH_5_5)) {
      expect(readPkg(name).version, name).toBe(version)
      expect(declared(name), name).toBe(version)
      expect(readPkg(name).peerDependencies, name).toEqual({ '@xterm/xterm': '^5.0.0' })
    }
  })

  it('the WebGL addon is bundled from its UMD build, the only one 0.18.0 ships', () => {
    expect(pkg.main).toBe('lib/addon-webgl.js')
    expect(pkg.module).toBeUndefined()
  })

  it('the addon keeps its renderer on _renderer, set as the addon is loaded', () => {
    expect(built).toContain('this._renderer=this.register(new ')
  })

  it("the addon's dispose puts xterm 5.5's DOM renderer back, and reads nothing xterm 5.5 has not got", () => {
    expect(built).toContain('const t=this._terminal._core._renderService;t.setRenderer(this._terminal._core._createRenderer()),t.handleResize(e.cols,e.rows)')
    expect(built).not.toContain('_store')
    expect(xterm).not.toContain('_store')
    expect(xterm).toContain('_createRenderer(){return')
    expect(xterm).toContain('setRenderer(e){this._renderer.value=e')
  })

  it('pin: the renderer draws on _canvas, its WebGL2 context is _gl, and its own lost listener waits 3 s', () => {
    expect(built).toContain('this._canvas=this._coreBrowserService.mainDocument.createElement("canvas")')
    expect(built).toContain('this._gl=this._canvas.getContext("webgl2"')
    expect(built).toMatch(/this\._canvas,"webglcontextlost",[\s\S]{0,400}?,3e3\)/)
  })
})
