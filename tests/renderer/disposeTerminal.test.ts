// @vitest-environment jsdom
// The real xterm: 5.5.0 never disposes its zoom watcher, so every closed terminal left a resize listener on the
// window and one on a media query. An upgrade that renames the field, or fixes it, shows here.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { disposeTerminal } from '../../src/renderer/src/lib/disposeTerminal'

let left = { resize: 0, media: 0 }

function countListeners(): void {
  left = { resize: 0, media: 0 }
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, ...rest: unknown[]) => {
    if (type === 'resize') left.resize++
    ;(add as (...a: unknown[]) => void)(type, ...rest)
  })
  vi.spyOn(window, 'removeEventListener').mockImplementation((type: string, ...rest: unknown[]) => {
    if (type === 'resize') left.resize--
    ;(remove as (...a: unknown[]) => void)(type, ...rest)
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: () => { left.media++ }, removeListener: () => { left.media-- } }))
}

function openTerminal(): Terminal {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const term = new Terminal({ allowProposedApi: true })
  term.open(el)
  return term
}

describe('disposeTerminal', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('leaves no listener on the window or on the media query', () => {
    countListeners()
    const term = openTerminal()
    expect(left.resize).toBeGreaterThan(0)
    expect(left.media).toBe(1)
    disposeTerminal(term)
    expect(left).toEqual({ resize: 0, media: 0 })
  })

  it('takes them off too when the terminal itself throws while closing', () => {
    countListeners()
    const term = openTerminal()
    vi.spyOn(term, 'dispose').mockImplementation(() => { throw new Error('addon teardown race') })
    expect(() => disposeTerminal(term)).not.toThrow()
    expect(left.media).toBe(0)
  })

  it('closes a terminal that was never opened', () => {
    const term = new Terminal()
    const dispose = vi.spyOn(term, 'dispose')
    disposeTerminal(term)
    expect(dispose).toHaveBeenCalledOnce()
  })
})
