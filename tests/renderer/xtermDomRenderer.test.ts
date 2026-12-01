import { describe, it, expect, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { restoreDomRenderer } from '../../src/renderer/src/lib/xtermDomRenderer'

/** A terminal with xterm 5.5's render internals: a render service holding `current`, and a DOM renderer to make. */
function fakeTerm(current: unknown, opts: { disposed?: boolean; noCreate?: boolean; noService?: boolean } = {}) {
  const dom = { kind: 'dom' }
  const service = {
    _renderer: { value: current },
    setRenderer: vi.fn((r: unknown) => { service._renderer.value = r }),
    handleResize: vi.fn(),
  }
  const createRenderer = vi.fn(() => dom)
  const term = {
    cols: 91,
    rows: 27,
    _core: {
      _isDisposed: opts.disposed ?? false,
      ...(opts.noCreate ? {} : { _createRenderer: createRenderer }),
      ...(opts.noService ? {} : { _renderService: service }),
    },
  } as unknown as Terminal
  return { term, service, createRenderer, dom }
}

describe('restoreDomRenderer', () => {
  it('puts the DOM renderer back, sized to the terminal, when the addon left its own disposed renderer in place', () => {
    const gpu = { kind: 'webgl' }
    const { term, service, createRenderer, dom } = fakeTerm(gpu)
    restoreDomRenderer(term, gpu)
    expect(createRenderer).toHaveBeenCalledTimes(1)
    expect(service.setRenderer).toHaveBeenCalledWith(dom)
    expect(service.handleResize).toHaveBeenCalledWith(91, 27)
    expect(service._renderer.value).toBe(dom)
  })

  it('leaves a renderer the addon already replaced', () => {
    const { term, service, createRenderer } = fakeTerm({ kind: 'dom, put back by the addon' })
    restoreDomRenderer(term, { kind: 'webgl' })
    expect(createRenderer).not.toHaveBeenCalled()
    expect(service.setRenderer).not.toHaveBeenCalled()
    expect(service.handleResize).not.toHaveBeenCalled()
  })

  it('does nothing for a terminal already disposed', () => {
    const gpu = { kind: 'webgl' }
    const { term, service, createRenderer } = fakeTerm(gpu, { disposed: true })
    restoreDomRenderer(term, gpu)
    expect(createRenderer).not.toHaveBeenCalled()
    expect(service.setRenderer).not.toHaveBeenCalled()
  })

  it('does nothing without the GPU renderer to compare, even when the service holds nothing', () => {
    const { term, service, createRenderer } = fakeTerm(undefined)
    restoreDomRenderer(term, undefined)
    expect(createRenderer).not.toHaveBeenCalled()
    expect(service.setRenderer).not.toHaveBeenCalled()
  })

  it('does nothing when the internals are not there to read', () => {
    const gpu = { kind: 'webgl' }
    expect(() => restoreDomRenderer({ cols: 1, rows: 1 } as unknown as Terminal, gpu)).not.toThrow()
    const noService = fakeTerm(gpu, { noService: true })
    restoreDomRenderer(noService.term, gpu)
    expect(noService.createRenderer).not.toHaveBeenCalled()
    const noCreate = fakeTerm(gpu, { noCreate: true })
    restoreDomRenderer(noCreate.term, gpu)
    expect(noCreate.service.setRenderer).not.toHaveBeenCalled()
  })
})
