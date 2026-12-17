import { describe, it, expect, vi, beforeEach } from 'vitest'
import { openTerminalLink } from '../../src/renderer/src/lib/terminalLinks'

const click = (init: MouseEventInit): MouseEvent => new MouseEvent('click', init)

describe('openTerminalLink', () => {
  const openExternal = vi.fn()

  beforeEach(() => {
    openExternal.mockReset().mockResolvedValue({ success: true })
    ;(window as any).termpolis = { openExternal }
  })

  it('hands the address to the main process on Ctrl+click', () => {
    openTerminalLink(click({ ctrlKey: true }), 'https://termpolis.com/docs')
    expect(openExternal).toHaveBeenCalledWith('https://termpolis.com/docs')
  })

  it('does the same on Cmd+click', () => {
    openTerminalLink(click({ metaKey: true }), 'http://localhost:5173/')
    expect(openExternal).toHaveBeenCalledWith('http://localhost:5173/')
  })

  it('does nothing on a plain click or a Shift/Alt click', () => {
    openTerminalLink(click({}), 'https://termpolis.com')
    openTerminalLink(click({ shiftKey: true }), 'https://termpolis.com')
    openTerminalLink(click({ altKey: true }), 'https://termpolis.com')
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('swallows a rejected hand-off (a refused address or no browser)', async () => {
    openExternal.mockRejectedValue(new Error('no browser'))
    expect(() => openTerminalLink(click({ ctrlKey: true }), 'https://termpolis.com')).not.toThrow()
    await new Promise((r) => setTimeout(r, 0)) // an unhandled rejection would fail the run here
  })
})
