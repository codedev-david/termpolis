// DRAG-RESID: the pane divider says when a drag that resizes the map's host is under way, so the map can hold a
// regrouped world back until it ends; every way the drag can end must end it, once.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { WorldPaneDivider } from '../../../src/renderer/src/components/World/WorldPaneDivider'
import { beginLayoutDrag, layoutDragging, onLayoutDragEnd } from '../../../src/renderer/src/world/engine/layoutDrag'

describe('layoutDrag', () => {
  it('is under way from begin until its end, which tells each listener once, however often it is called', () => {
    const cb = vi.fn()
    const off = onLayoutDragEnd(cb)
    expect(layoutDragging()).toBe(false)
    const end = beginLayoutDrag()
    expect(layoutDragging()).toBe(true)
    end()
    end()
    expect(layoutDragging()).toBe(false)
    expect(cb).toHaveBeenCalledTimes(1)
    off()
    beginLayoutDrag()()
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('two drags at once end when the last one does', () => {
    const cb = vi.fn()
    const off = onLayoutDragEnd(cb)
    const one = beginLayoutDrag()
    const two = beginLayoutDrag()
    one()
    expect(layoutDragging()).toBe(true)
    expect(cb).not.toHaveBeenCalled()
    two()
    expect(layoutDragging()).toBe(false)
    expect(cb).toHaveBeenCalledTimes(1)
    off()
  })

  const ends: [string, (view: ReturnType<typeof render>) => void][] = [
    ['the button let go', () => { fireEvent.mouseUp(window) }],
    ['a pointercancel', () => { fireEvent(window, new Event('pointercancel')) }],
    ['the window losing focus', () => { fireEvent.blur(window) }],
    ['the divider unmounting', (view) => { view.unmount() }],
  ]
  it.each(ends)('the divider drags from its mouse-down until %s, and then reports no more moves', (_, endIt) => {
    const cb = vi.fn()
    const off = onLayoutDragEnd(cb)
    const onDrag = vi.fn()
    const view = render(<WorldPaneDivider onDrag={onDrag} width={500} min={360} max={700} />)
    expect(layoutDragging()).toBe(false)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 500 })
    expect(layoutDragging()).toBe(true)
    endIt(view)
    expect(layoutDragging()).toBe(false)
    expect(cb).toHaveBeenCalledTimes(1)
    fireEvent.mouseMove(window, { clientX: 300 })
    expect(onDrag).not.toHaveBeenCalled()
    if (_ !== 'the divider unmounting') view.unmount()
    expect(cb).toHaveBeenCalledTimes(1)
    off()
  })

  it('the arrow keys move the divider without a drag', () => {
    render(<WorldPaneDivider onDrag={vi.fn()} width={500} min={360} max={700} />)
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowLeft' })
    expect(layoutDragging()).toBe(false)
  })
})
