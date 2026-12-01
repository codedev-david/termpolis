// TERMQUERY: the renderer tells main what each terminal's model answers a colour or mouse-mode query with: the
// terminal's own theme, and the app's mouse setting. Only on change: a palette sent again would undo a colour the
// program set for itself.
import { describe, it, expect, vi } from 'vitest'
import { syncTerminalAnswers } from '../../src/renderer/src/lib/terminalAnswerSync'
import { getTheme, THEME_IDS } from '../../src/renderer/src/themes/terminalThemes'
import { resolvePalette } from '../../src/shared/terminalQueries'

interface Slice { terminals: Array<{ id: string; theme: string }>; allowAppMouseControl: boolean }

function fakeStore(initial: Slice) {
  let state = initial
  const subs = new Set<(s: Slice) => void>()
  return {
    getState: () => state,
    subscribe: (cb: (s: Slice) => void) => { subs.add(cb); return () => { subs.delete(cb) } },
    set(next: Partial<Slice>) { state = { ...state, ...next }; for (const cb of subs) cb(state) },
    subs,
  }
}

const api = () => ({ setTerminalAnswerPalette: vi.fn(), setTerminalAnswerAppMouse: vi.fn() })

describe('syncTerminalAnswers', () => {
  it('sends each terminal\'s palette and the mouse setting at start', () => {
    const a = api()
    const store = fakeStore({ terminals: [{ id: 't1', theme: 'dark' }, { id: 't2', theme: 'no-such-theme' }], allowAppMouseControl: false })
    syncTerminalAnswers(a, store)
    expect(a.setTerminalAnswerPalette.mock.calls).toEqual([
      ['t1', resolvePalette(getTheme('dark'))],
      ['t2', resolvePalette(getTheme('no-such-theme'))],
    ])
    expect(a.setTerminalAnswerAppMouse.mock.calls).toEqual([[false]])
  })

  it('sends again only what changed: a new terminal, a new theme, a removed terminal (null), the mouse setting', () => {
    const a = api()
    const store = fakeStore({ terminals: [{ id: 't1', theme: 'dark' }], allowAppMouseControl: false })
    const stop = syncTerminalAnswers(a, store)
    a.setTerminalAnswerPalette.mockClear()
    a.setTerminalAnswerAppMouse.mockClear()

    store.set({ terminals: [{ id: 't1', theme: 'dark' }] }) // nothing that matters changed
    expect(a.setTerminalAnswerPalette).not.toHaveBeenCalled()
    expect(a.setTerminalAnswerAppMouse).not.toHaveBeenCalled()

    const other = THEME_IDS.find((id) => id !== 'dark')!
    store.set({ terminals: [{ id: 't1', theme: other }, { id: 't2', theme: 'dark' }] })
    expect(a.setTerminalAnswerPalette.mock.calls).toEqual([
      ['t1', resolvePalette(getTheme(other))],
      ['t2', resolvePalette(getTheme('dark'))],
    ])
    a.setTerminalAnswerPalette.mockClear()

    store.set({ terminals: [{ id: 't2', theme: 'dark' }], allowAppMouseControl: true })
    expect(a.setTerminalAnswerPalette.mock.calls).toEqual([['t1', null]])
    expect(a.setTerminalAnswerAppMouse.mock.calls).toEqual([[true]])

    // a terminal that comes back is sent again
    store.set({ terminals: [{ id: 't1', theme: 'dark' }, { id: 't2', theme: 'dark' }] })
    expect(a.setTerminalAnswerPalette.mock.calls.at(-1)).toEqual(['t1', resolvePalette(getTheme('dark'))])

    stop()
    expect(store.subs.size).toBe(0)
  })

  it('does nothing without the api (an old preload, a test window)', () => {
    const store = fakeStore({ terminals: [{ id: 't1', theme: 'dark' }], allowAppMouseControl: false })
    expect(() => syncTerminalAnswers(undefined, store)()).not.toThrow()
    expect(() => syncTerminalAnswers({ setTerminalAnswerPalette: vi.fn() } as never, store)()).not.toThrow()
    expect(() => syncTerminalAnswers({ setTerminalAnswerAppMouse: vi.fn() } as never, store)()).not.toThrow()
    expect(store.subs.size).toBe(0)
  })

  it('defaults to window.termpolis and the terminal store', () => {
    const a = api()
    ;(window as unknown as { termpolis?: unknown }).termpolis = a
    try {
      const stop = syncTerminalAnswers()
      expect(a.setTerminalAnswerAppMouse).toHaveBeenCalledTimes(1)
      stop()
    } finally {
      delete (window as unknown as { termpolis?: unknown }).termpolis
    }
  })
})
