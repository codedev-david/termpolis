// FLAKES R4 (FR4-3): a failed WebGL activation leaves xterm's screen element exactly as it found it. keepChildren
// records the children and puts them back; the Codex R4 probe (webglPartialConstruction) runs it on a real xterm and a
// real WebGL addon whose activation attaches its canvases and throws before it registers their cleanup.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { WebglAddon } from '@xterm/addon-webgl'
import { keepChildren } from '../../src/renderer/src/lib/keepChildren'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('keepChildren', () => {
  it('removes every child added since the record, keeps the ones it found, and leaves one already gone alone', () => {
    const el = document.createElement('div')
    const own = [document.createElement('a'), document.createElement('b')]
    el.append(...own)
    const restore = keepChildren(el)
    const added = [document.createElement('canvas'), document.createElement('canvas')]
    el.append(...added)
    own[1].remove() // taken off by someone else meanwhile: not put back, never touched
    restore()
    expect(Array.from(el.children)).toEqual([own[0]])
    for (const c of added) expect(c.isConnected).toBe(false)
  })

  it('with no element records nothing and puts nothing back', () => {
    expect(() => keepChildren(null)()).not.toThrow()
  })
})

describe('a real WebGL addon whose activation throws (Codex R4 probe)', () => {
  it('webglPartialConstruction: no canvas is left behind once the screen is put back', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })))
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    const fault = new Error('shader compile failed')
    const real = HTMLCanvasElement.prototype.getContext
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, kind: string) {
      if (kind === 'webgl2') {
        return { getParameter: () => 4096, createShader: () => { throw fault }, createProgram: () => { throw fault } } as unknown as RenderingContext
      }
      void real
      return { createLinearGradient() {}, fillRect() {}, getImageData: () => ({ data: new Uint8Array(4) }) } as unknown as RenderingContext
    } as typeof HTMLCanvasElement.prototype.getContext)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const term = new Terminal({ allowProposedApi: true })
    try {
      term.open(host)
      const before = host.querySelectorAll('canvas').length
      const restore = keepChildren(host.querySelector('.xterm-screen'))
      const addon = new WebglAddon()
      expect(() => term.loadAddon(addon)).toThrow(fault)
      addon.dispose()
      expect(host.querySelectorAll('canvas').length).toBeGreaterThan(before) // the addon's own dispose left them
      restore()
      expect(host.querySelectorAll('canvas')).toHaveLength(before)
    } finally {
      term.dispose()
    }
  })
})
