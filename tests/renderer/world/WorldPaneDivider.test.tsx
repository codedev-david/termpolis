import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { WorldPaneDivider } from '../../../src/renderer/src/components/World/WorldPaneDivider'

describe('WorldPaneDivider', () => {
  it('is a 4 px vertical separator', () => {
    render(<WorldPaneDivider onDrag={vi.fn()} width={500} min={360} max={700} />)
    const sep = screen.getByRole('separator')
    expect(sep).toHaveAttribute('aria-orientation', 'vertical')
    expect(sep).toHaveStyle({ width: '4px' })
    expect(sep).toHaveAttribute('aria-valuenow', '500')
    expect(sep).toHaveAttribute('aria-valuemin', '360')
    expect(sep).toHaveAttribute('aria-valuemax', '700')
  })

  it('removes its window listeners when it unmounts mid-drag, and not twice after a release', () => {
    const onDrag = vi.fn()
    const remove = vi.spyOn(window, 'removeEventListener')
    const { unmount } = render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 500 })
    unmount()
    expect(remove).toHaveBeenCalledWith('mousemove', expect.anything())
    expect(remove).toHaveBeenCalledWith('mouseup', expect.anything())
    fireEvent.mouseMove(window, { clientX: 100 })
    expect(onDrag).not.toHaveBeenCalled()
    remove.mockClear()
    const again = render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    fireEvent.mouseDown(screen.getAllByRole('separator')[0], { clientX: 500 })
    fireEvent.mouseUp(window)
    remove.mockClear()
    again.unmount()
    expect(remove).not.toHaveBeenCalled()
    remove.mockRestore()
  })

  it('reports each mouse move as the distance since the last, until the button is released', () => {
    const onDrag = vi.fn()
    render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 500 })
    fireEvent.mouseMove(window, { clientX: 450, buttons: 1 })
    fireEvent.mouseMove(window, { clientX: 460, buttons: 1 })
    expect(onDrag.mock.calls).toEqual([[-50], [10]])
    fireEvent.mouseUp(window)
    fireEvent.mouseMove(window, { clientX: 300, buttons: 1 })
    expect(onDrag).toHaveBeenCalledTimes(2)
  })

  // The button can go up where the page never hears it (another window after an alt-tab, or the window hidden mid-drag):
  // the drag ends on the first move with no button held, on the window's blur and on the page going hidden, and a move
  // after any of them moves nothing.
  it('a move with no button held ends the drag and moves nothing', () => {
    const onDrag = vi.fn()
    const remove = vi.spyOn(window, 'removeEventListener')
    render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 500, buttons: 1 })
    fireEvent.mouseMove(window, { clientX: 480, buttons: 1 })
    fireEvent.mouseMove(window, { clientX: 300, buttons: 0 })
    fireEvent.mouseMove(window, { clientX: 250, buttons: 1 })
    expect(onDrag.mock.calls).toEqual([[-20]])
    expect(remove).toHaveBeenCalledWith('mousemove', expect.anything())
    remove.mockRestore()
  })

  it('a window blur mid-drag ends the drag', () => {
    const onDrag = vi.fn()
    render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 500, buttons: 1 })
    fireEvent.blur(window)
    fireEvent.mouseMove(window, { clientX: 300, buttons: 1 })
    expect(onDrag).not.toHaveBeenCalled()
  })

  it('the page going hidden mid-drag ends the drag, and its going visible does not', () => {
    const onDrag = vi.fn()
    let vis = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis })
    render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 500, buttons: 1 })
    vis = 'visible'
    fireEvent(document, new Event('visibilitychange'))
    fireEvent.mouseMove(window, { clientX: 490, buttons: 1 })
    vis = 'hidden'
    fireEvent(document, new Event('visibilitychange'))
    fireEvent.mouseMove(window, { clientX: 300, buttons: 1 })
    expect(onDrag.mock.calls).toEqual([[-10]])
    delete (document as unknown as { visibilityState?: string }).visibilityState
  })

  it('pin: a release ends the drag once, whichever exit comes after it', () => {
    const onDrag = vi.fn()
    const remove = vi.spyOn(window, 'removeEventListener')
    const { unmount } = render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 500, buttons: 1 })
    fireEvent.mouseUp(window)
    const n = remove.mock.calls.length
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    fireEvent.blur(window)
    fireEvent(document, new Event('visibilitychange'))
    fireEvent.mouseMove(window, { clientX: 300, buttons: 0 })
    unmount()
    delete (document as unknown as { visibilityState?: string }).visibilityState
    expect(remove.mock.calls.length).toBe(n)
    expect(onDrag).not.toHaveBeenCalled()
    remove.mockRestore()
  })

  it('moves 24 px per ArrowLeft and ArrowRight, and ignores other keys', () => {
    const onDrag = vi.fn()
    render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    const sep = screen.getByRole('separator')
    fireEvent.keyDown(sep, { key: 'ArrowLeft' })
    fireEvent.keyDown(sep, { key: 'ArrowRight' })
    fireEvent.keyDown(sep, { key: 'ArrowUp' })
    expect(onDrag.mock.calls).toEqual([[-24], [24]])
  })
})
