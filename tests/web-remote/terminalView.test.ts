import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import type { RemoteClient } from '../../web-remote/src/core/remoteClient'
import { mountTerminal } from '../../web-remote/src/ui/terminalView'

// Real xterm, opened in jsdom, which has neither of these.
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false, addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined,
  }))
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('the browser terminal', () => {
  // With a selection, Ctrl+C is left to the browser as a copy, and never reaches the computer.
  it('a click followed by a narrower window does not count as selected text', async () => {
    const opened = vi.spyOn(Terminal.prototype, 'open')
    const client = {
      buffer: () => ({ snapshot: () => '', text: '' }),
      onOutput: () => () => undefined,
      write: async () => undefined,
    } as unknown as RemoteClient
    const view = mountTerminal({ client, terminalId: 't1', onError: () => undefined, onSent: () => undefined })
    document.body.append(view.element)
    const term = opened.mock.contexts[0] as Terminal
    // xterm measures itself in a timer it sets while opening, and that must not run on a closed terminal.
    await new Promise((done) => setTimeout(done, 20))

    const model = (term as unknown as { _core: { _selectionService: { _model: { selectionStart?: [number, number] } } } })
      ._core._selectionService._model
    model.selectionStart = [36, 0]
    term.resize(30, 24)

    expect(term.hasSelection()).toBe(false)
    view.dispose()
  })
})
