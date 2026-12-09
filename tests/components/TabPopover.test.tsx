import React from 'react'
import { act, render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { TabPopover } from '../../src/renderer/src/components/TabPopover/TabPopover'

describe('TabPopover', () => {
  const props = {
    name: 'My Terminal',
    color: '#4FC3F7',
    fontSize: 14,
    theme: 'dark',
    fontFamily: 'Consolas, "Courier New", monospace',
    onSave: vi.fn(),
    onClose: vi.fn(),
  }

  it('shows current name in input', () => {
    render(<TabPopover {...props} />)
    expect(screen.getByDisplayValue('My Terminal')).toBeInTheDocument()
  })

  it('calls onSave with updated name and color', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New Name' } })
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'New Name', color: '#4FC3F7' }))
  })

  it('calls onClose when Cancel clicked', () => {
    const onClose = vi.fn()
    render(<TabPopover {...props} onClose={onClose} />)
    fireEvent.click(screen.getByText('Cancel'))
    expect(onClose).toHaveBeenCalled()
  })

  it('renders font size stepper with current value', () => {
    render(<TabPopover {...props} />)
    const fontSizeInput = screen.getByRole('spinbutton', { name: /font size/i })
    expect(fontSizeInput).toBeInTheDocument()
    expect((fontSizeInput as HTMLInputElement).value).toBe('14')
  })

  it('increments font size when + is clicked', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    fireEvent.click(screen.getByText('+'))
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ fontSize: 15 }))
  })

  it('decrements font size when − is clicked', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    fireEvent.click(screen.getByText('−'))
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ fontSize: 13 }))
  })

  it('clamps font size to minimum 8', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} fontSize={8} onSave={onSave} />)
    fireEvent.click(screen.getByText('−'))
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ fontSize: 8 }))
  })

  it('clamps font size to maximum 32', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} fontSize={32} onSave={onSave} />)
    fireEvent.click(screen.getByText('+'))
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ fontSize: 32 }))
  })

  it('renders theme pills for all themes', () => {
    render(<TabPopover {...props} />)
    expect(screen.getByText('Dark')).toBeInTheDocument()
    expect(screen.getByText('Light')).toBeInTheDocument()
    expect(screen.getByText('Monokai')).toBeInTheDocument()
    expect(screen.getByText('Dracula')).toBeInTheDocument()
    expect(screen.getByText('Nord')).toBeInTheDocument()
  })

  it('saves updated theme when a theme pill is clicked', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    fireEvent.click(screen.getByText('Monokai'))
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: 'monokai' }))
  })

  it('renders font family dropdown', () => {
    render(<TabPopover {...props} />)
    const select = screen.getByRole('combobox', { name: /font family/i })
    expect(select).toBeInTheDocument()
  })

  it('saves updated font family when changed', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    const select = screen.getByRole('combobox', { name: /font family/i })
    fireEvent.change(select, { target: { value: 'JetBrains Mono, monospace' } })
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ fontFamily: 'JetBrains Mono, monospace' }))
  })

  it('saves all fields together on Save', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByText('Dracula'))
    fireEvent.click(screen.getByText('+'))
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith({
      name: 'Renamed',
      color: '#4FC3F7',
      fontSize: 15,
      theme: 'dracula',
      fontFamily: 'Consolas, "Courier New", monospace',
    })
  })

  it('positions popover based on anchorEl', () => {
    const anchorEl = document.createElement('div')
    anchorEl.getBoundingClientRect = vi.fn(() => ({
      top: 100, left: 50, right: 200, bottom: 120, width: 150, height: 20, x: 50, y: 100, toJSON: () => {},
    }))
    const { container } = render(<TabPopover {...props} anchorEl={anchorEl} />)
    const popover = container.firstChild as HTMLElement
    expect(popover.style.top).toBe('100px')
    expect(popover.style.left).toBe('204px')
  })

  it('stays inside a narrow window on the right, and is put back inside when the window is resized', () => {
    const el = document.createElement('div')
    el.getBoundingClientRect = vi.fn(() => ({ top: 100, left: 50, right: 200, bottom: 120, width: 150, height: 20, x: 50, y: 100, toJSON: () => {} }))
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, left: 0, right: 288, bottom: 300, width: 288, height: 300, x: 0, y: 0, toJSON: () => {} })
    const w = window.innerWidth
    const h = window.innerHeight
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 })
      const view = render(<TabPopover {...props} anchorEl={el} />)
      const popover = view.container.firstChild as HTMLElement
      expect(popover.style.left).toBe('204px')
      expect(popover.style.top).toBe('100px')
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 350 })
      act(() => { window.dispatchEvent(new Event('resize')) })
      expect(popover.style.left).toBe('104px') // 400 - 288 - 8
      expect(popover.style.top).toBe('42px') // 350 - 300 - 8
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 200 }) // narrower than the popover
      act(() => { window.dispatchEvent(new Event('resize')) })
      expect(popover.style.left).toBe('8px')
      const remove = vi.spyOn(window, 'removeEventListener')
      view.unmount()
      expect(remove).toHaveBeenCalledWith('resize', expect.any(Function))
      remove.mockRestore()
    } finally {
      box.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: w })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: h })
    }
  })

  it('stays inside the window: a low anchor lifts it, a short window pins it to the top margin and it scrolls', () => {
    const anchorAt = (top: number): HTMLElement => {
      const el = document.createElement('div')
      el.getBoundingClientRect = vi.fn(() => ({ top, left: 50, right: 200, bottom: top + 20, width: 150, height: 20, x: 50, y: top, toJSON: () => {} }))
      return el
    }
    const height = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, left: 0, right: 0, bottom: 300, width: 288, height: 300, x: 0, y: 0, toJSON: () => {} })
    const innerHeight = window.innerHeight
    try {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 })
      const low = render(<TabPopover {...props} anchorEl={anchorAt(700)} />)
      const popover = low.container.firstChild as HTMLElement
      expect(popover.style.top).toBe('460px') // 768 - 300 - 8
      expect(popover.style.maxHeight).toBe('calc(100vh - 16px)')
      expect(popover.style.overflowY).toBe('auto')
      low.unmount()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 200 })
      const short = render(<TabPopover {...props} anchorEl={anchorAt(150)} />)
      expect((short.container.firstChild as HTMLElement).style.top).toBe('8px')
    } finally {
      height.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: innerHeight })
    }
  })

  it('follows the row after a Move (1.65.0)', () => {
    let top = 100
    const el = document.createElement('div')
    el.getBoundingClientRect = vi.fn(() => ({ top, left: 50, right: 200, bottom: top + 20, width: 150, height: 20, x: 50, y: top, toJSON: () => {} }))
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, left: 0, right: 288, bottom: 300, width: 288, height: 300, x: 0, y: 0, toJSON: () => {} })
    const innerHeight = window.innerHeight
    try {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
      const position = { index: 2, count: 4, onMove: vi.fn() }
      const { container, rerender } = render(<TabPopover {...props} anchorEl={el} position={position} />)
      const popover = container.firstChild as HTMLElement
      expect(popover.style.top).toBe('100px')
      top = 70
      rerender(<TabPopover {...props} anchorEl={el} position={{ ...position, index: 1 }} />)
      expect(popover.style.top).toBe('70px')
    } finally {
      box.mockRestore()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: innerHeight })
    }
  })

  it('clicking outside closes popover', () => {
    const onClose = vi.fn()
    render(<TabPopover {...props} onClose={onClose} />)
    fireEvent.mouseDown(document)
    expect(onClose).toHaveBeenCalled()
  })

  it('clicking inside does not close popover', () => {
    const onClose = vi.fn()
    const { container } = render(<TabPopover {...props} onClose={onClose} />)
    fireEvent.mouseDown(container.firstChild as HTMLElement)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('changing font size via input field works', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    const fontSizeInput = screen.getByRole('spinbutton', { name: /font size/i })
    fireEvent.change(fontSizeInput, { target: { value: '20' } })
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ fontSize: 20 }))
  })

  it('clicking a color swatch updates the color', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    // Click the first swatch (#22D3EE)
    fireEvent.click(screen.getByLabelText('#22D3EE'))
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ color: '#22D3EE' }))
  })

  it('saves original name when trimmed name is empty', () => {
    const onSave = vi.fn()
    render(<TabPopover {...props} onSave={onSave} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } })
    fireEvent.click(screen.getByText('Save'))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'My Terminal' }))
  })
})
