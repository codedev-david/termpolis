// Hand control's pane parts: the toolbar toggle, the indicator, the legend, the cursor, the plain-words error and the
// hidden tuning overlay; and the rule that anything taking the pane away ends the camera. The controller is a fake here.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HAND_LEGEND, HAND_PRIVACY_COPY } from '../../../src/renderer/src/lib/hand/handEvents'
import { IDLE_UI, type HandUi } from '../../../src/renderer/src/lib/hand/handController'

const h = vi.hoisted(() => ({
  made: [] as Array<{ onUi: (u: unknown) => void; viewer: () => unknown; host: () => unknown; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; config: Record<string, number> }>,
  ui: null as unknown,
}))
vi.mock('../../../src/renderer/src/lib/hand/handRuntime', () => ({ realHandDeps: (args: unknown) => args }))
vi.mock('../../../src/renderer/src/lib/hand/handController', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/renderer/src/lib/hand/handController')>()
  return {
    ...real,
    createHandController: (args: { onUi: (u: unknown) => void; viewer: () => unknown; host: () => unknown }) => {
      const c = { onUi: args.onUi, viewer: args.viewer, host: args.host, start: vi.fn(async () => undefined), stop: vi.fn(), config: { pinchOn: 0.3, pinchOff: 0.4, extOn: 1, extOff: 1, engageMs: 500, dwellMs: 900, rotateDead: 0.01, panDead: 0.01 } }
      h.made.push(c)
      return { start: c.start, stop: c.stop, get ui() { return h.ui }, recognizer: { config: c.config } }
    },
  }
})
import { useHandControl } from '../../../src/renderer/src/lib/hand/useHandControl'

const viewer = { gestureMove: vi.fn(), resetView: vi.fn() }
function Probe(p: { setting: boolean; viewer: typeof viewer | null; bottom?: number; brief?: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const hand = useHandControl({ setting: p.setting, viewer: p.viewer, host: ref })
  return <div ref={ref}>{hand.button}<div data-testid="over">{hand.overlay(p.bottom ?? 8, p.brief ?? false)}</div></div>
}
const ui = (over: Partial<HandUi>): HandUi => ({ ...IDLE_UI, ...over })
const last = () => h.made[h.made.length - 1]
const push = (u: HandUi) => act(() => { last().onUi(u) })

beforeEach(() => { h.made.length = 0; viewer.gestureMove.mockClear(); try { window.localStorage.removeItem('termpolis.handDebug') } catch { /* none */ } })
afterEach(() => { cleanup(); delete (window as unknown as { __handDebug?: boolean }).__handDebug })

describe('useHandControl', () => {
  it('sits where the pane puts it, never runs past the top of the map, and leaves the how-to out where there is no room for it', () => {
    const { rerender } = render(<Probe setting viewer={viewer} bottom={150} />)
    push(ui({ status: 'on' }))
    expect(screen.getByTestId('world-hand-panel').style.bottom).toBe('150px')
    expect(screen.getByTestId('world-hand-panel').style.maxHeight).toBe('calc(100% - 158px)')
    expect(screen.getByTestId('world-hand-legend')).toBeTruthy()
    rerender(<Probe setting viewer={viewer} bottom={150} brief />)
    expect(screen.queryByTestId('world-hand-legend')).toBeNull()
    expect(screen.queryByText(HAND_PRIVACY_COPY)).toBeNull()
    expect(screen.getByTestId('world-hand-state')).toBeTruthy()
    expect(screen.getByTestId('world-hand-off')).toBeTruthy()
  })
  it('has no toggle and draws nothing while Settings has hand control off, and holds no camera', () => {
    render(<Probe setting={false} viewer={viewer} />)
    expect(screen.queryByTestId('world-hand')).toBeNull()
    expect(screen.getByTestId('over').childElementCount).toBe(0)
    expect(last().start).not.toHaveBeenCalled()
  })

  it('offers an off, keyboard-reachable switch with the privacy words, and never starts by itself', () => {
    render(<Probe setting viewer={viewer} />)
    const b = screen.getByTestId('world-hand')
    expect(b.getAttribute('role')).toBe('switch')
    expect(b.getAttribute('aria-checked')).toBe('false')
    expect(b.getAttribute('title')).toBe(HAND_PRIVACY_COPY)
    expect(b.tagName).toBe('BUTTON')
    expect(last().start).not.toHaveBeenCalled()
    expect(screen.queryByTestId('world-hand-panel')).toBeNull()
  })

  it('starts on a click, shows it is starting, then shows camera on with its off button and legend', () => {
    render(<Probe setting viewer={viewer} />)
    fireEvent.click(screen.getByTestId('world-hand'))
    expect(last().start).toHaveBeenCalledTimes(1)
    h.ui = ui({ status: 'starting' }); push(h.ui as HandUi)
    expect(screen.getByTestId('world-hand').getAttribute('aria-checked')).toBe('true')
    expect(screen.getByTestId('world-hand-panel').textContent).toContain('Starting the camera')
    expect(screen.queryByTestId('world-hand-legend')).toBeNull()
    h.ui = ui({ status: 'on', delegate: 'GPU' }); push(h.ui as HandUi)
    expect(screen.getByTestId('world-hand-dot')).toBeTruthy()
    expect(screen.getByTestId('world-hand').textContent).toContain('camera on')
    expect(screen.getByTestId('world-hand-panel').textContent).toContain('Camera on')
    expect(screen.getByTestId('world-hand-legend').querySelectorAll('li')).toHaveLength(HAND_LEGEND.length)
    expect(screen.getByTestId('world-hand-panel').textContent).toContain(HAND_PRIVACY_COPY)
  })

  it('the toggle turns it off again, and so does the always-visible off button', () => {
    render(<Probe setting viewer={viewer} />)
    h.ui = ui({ status: 'on' }); push(h.ui as HandUi)
    fireEvent.click(screen.getByTestId('world-hand'))
    expect(last().stop).toHaveBeenCalled()
    last().stop.mockClear()
    fireEvent.click(screen.getByTestId('world-hand-off'))
    expect(last().stop).toHaveBeenCalledTimes(1)
    expect(last().start).not.toHaveBeenCalled()
  })

  it('says what the hand is doing in plain words', () => {
    render(<Probe setting viewer={viewer} />)
    const say = (u: Partial<HandUi>) => { h.ui = ui({ status: 'on', ...u }); push(h.ui as HandUi); return screen.getByTestId('world-hand-state').textContent }
    expect(say({ paused: true })).toContain('Paused')
    expect(say({ hands: 0 })).toContain('Hold a hand up')
    expect(say({ hands: 1, op: 'rotate' })).toContain('rotate')
    expect(say({ hands: 1, op: null })).toContain('Hold still')
  })

  it('draws the pointing cursor, and the dwell turns it amber', () => {
    render(<Probe setting viewer={viewer} />)
    h.ui = ui({ status: 'on', cursor: { x: 0.25, y: 0.5 }, dwell: 0 }); push(h.ui as HandUi)
    const c = screen.getByTestId('world-hand-cursor')
    expect(c.style.left).toBe('25%')
    expect(c.style.top).toBe('50%')
    h.ui = ui({ status: 'on', cursor: { x: 0.25, y: 0.5 }, dwell: 0.6 }); push(h.ui as HandUi)
    expect(screen.getByTestId('world-hand-cursor').style.transform).toContain('1.3')
  })

  it('shows an error as an alert with a Close button, and Close clears it', () => {
    render(<Probe setting viewer={viewer} />)
    h.ui = ui({ error: 'No camera was found. Plug one in, then try again.' }); push(h.ui as HandUi)
    expect(screen.getByRole('alert').textContent).toContain('No camera was found')
    expect(screen.getByTestId('world-hand').getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('world-hand-off').textContent).toBe('Close')
    fireEvent.click(screen.getByTestId('world-hand-off'))
    expect(last().stop).toHaveBeenCalled()
    // pressing the toggle again tries again
    fireEvent.click(screen.getByTestId('world-hand'))
    expect(last().start).toHaveBeenCalled()
  })

  it('stops the camera when the setting goes off, when the map goes, when the page is hidden or closes, and on unmount', () => {
    const { rerender, unmount } = render(<Probe setting viewer={viewer} />)
    const c = last()
    c.stop.mockClear()
    rerender(<Probe setting={false} viewer={viewer} />)
    expect(c.stop).toHaveBeenCalled()
    c.stop.mockClear()
    rerender(<Probe setting viewer={null} />)
    expect(c.stop).toHaveBeenCalled()
    c.stop.mockClear()
    rerender(<Probe setting viewer={viewer} />)
    expect(c.stop).not.toHaveBeenCalled()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(c.stop).not.toHaveBeenCalled()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(c.stop).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    c.stop.mockClear()
    window.dispatchEvent(new Event('pagehide'))
    expect(c.stop).toHaveBeenCalledTimes(1)
    c.stop.mockClear()
    unmount()
    expect(c.stop).toHaveBeenCalled()
  })

  it('stops the camera when the window is minimised, hidden or locked, which the page itself never hears of', () => {
    let shown: ((v: boolean) => void) | null = null
    const w = window as unknown as { windowControls?: unknown }
    w.windowControls = { onShown: (cb: (v: boolean) => void) => { shown = cb; return () => { shown = null } } }
    try {
      const { unmount } = render(<Probe setting viewer={viewer} />)
      const c = last()
      c.stop.mockClear()
      act(() => shown?.(true))
      expect(c.stop).not.toHaveBeenCalled()
      act(() => shown?.(false))
      expect(c.stop).toHaveBeenCalledTimes(1)
      act(() => shown?.(true))
      expect(c.start).not.toHaveBeenCalled() // the camera comes back only when the person turns it on
      unmount()
      expect(shown).toBeNull()
    } finally { delete w.windowControls }
  })

  it('gives the controller the current map and the map host', () => {
    render(<Probe setting viewer={viewer} />)
    expect(last().viewer()).toBe(viewer)
    expect(last().host()).toBeInstanceOf(HTMLElement)
  })

  it('shows the tuning overlay only behind the hidden flag, and a number writes to the recognizer live', () => {
    render(<Probe setting viewer={viewer} />)
    h.ui = ui({ status: 'on', delegate: 'GPU', fps: 19.6, trackMs: 39, poses: ['open'], landmarks: [[{ x: 0.5, y: 0.5, z: 0 }], [{ x: 0.2, y: 0.2, z: 0 }]] }); push(h.ui as HandUi)
    expect(screen.queryByTestId('world-hand-debug')).toBeNull()
    cleanup()
    h.made.length = 0
    window.localStorage.setItem('termpolis.handDebug', '1')
    render(<Probe setting viewer={viewer} />)
    push(h.ui as HandUi)
    expect(screen.getByTestId('world-hand-stats').textContent).toBe('GPU · 19.6 fps · 39 ms · open')
    expect(screen.getByTestId('world-hand-debug').querySelectorAll('circle')).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('pinchOn'), { target: { value: '0.42' } })
    expect(last().config.pinchOn).toBe(0.42)
    fireEvent.change(screen.getByLabelText('pinchOn'), { target: { value: 'abc' } })
    expect(last().config.pinchOn).toBe(0.42)
    h.ui = ui({ status: 'on' }); push(h.ui as HandUi)
    expect(screen.getByTestId('world-hand-stats').textContent).toBe('? · 0.0 fps · 0 ms · no hand')
  })
})
