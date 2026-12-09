import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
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

  describe('stays inside the window (1.65.0)', () => {
    const rectAt = (top: number, right: number) => ({
      top, left: right - 150, right, bottom: top + 20, width: 150, height: 20, x: right - 150, y: top, toJSON: () => {},
    })
    const sized = (h: number, w: number) => {
      const hs = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(h)
      const ws = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(w)
      return () => { hs.mockRestore(); ws.mockRestore() }
    }
    const view = (h: number, w: number) => {
      vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(h)
      vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(w)
    }
    afterEach(() => { vi.restoreAllMocks() })

    it('a row near the bottom lifts the popover so its bottom edge stays on screen', () => {
      view(600, 1200)
      const restore = sized(420, 288)
      const anchorEl = document.createElement('div')
      anchorEl.getBoundingClientRect = vi.fn(() => rectAt(500, 200))
      const { container } = render(<TabPopover {...props} anchorEl={anchorEl} />)
      const popover = container.firstChild as HTMLElement
      expect(popover.style.top).toBe('172px') // 600 - 420 - 8
      expect(popover.style.left).toBe('204px')
      restore()
    })

    it('a popover taller than the window starts at the top edge and scrolls inside itself', () => {
      view(300, 1200)
      const restore = sized(420, 288)
      const anchorEl = document.createElement('div')
      anchorEl.getBoundingClientRect = vi.fn(() => rectAt(200, 200))
      const { container } = render(<TabPopover {...props} anchorEl={anchorEl} />)
      const popover = container.firstChild as HTMLElement
      expect(popover.style.top).toBe('8px')
      expect(popover.style.maxHeight).toBe('calc(100vh - 16px)')
      expect(popover.style.overflowY).toBe('auto')
      restore()
    })

    it('a row at the right edge keeps the popover inside the window', () => {
      view(800, 400)
      const restore = sized(300, 288)
      const anchorEl = document.createElement('div')
      anchorEl.getBoundingClientRect = vi.fn(() => rectAt(100, 380))
      const { container } = render(<TabPopover {...props} anchorEl={anchorEl} />)
      expect((container.firstChild as HTMLElement).style.left).toBe('104px') // 400 - 288 - 8
      restore()
    })

    it('follows the row after a Move, and re-places itself when the window is resized', () => {
      view(800, 1200)
      const restore = sized(300, 288)
      let top = 100
      const anchorEl = document.createElement('div')
      anchorEl.getBoundingClientRect = vi.fn(() => rectAt(top, 200))
      const position = { index: 2, count: 4, onMove: vi.fn() }
      const { container, rerender } = render(<TabPopover {...props} anchorEl={anchorEl} position={position} />)
      const popover = container.firstChild as HTMLElement
      expect(popover.style.top).toBe('100px')
      top = 70
      rerender(<TabPopover {...props} anchorEl={anchorEl} position={{ ...position, index: 1 }} />)
      expect(popover.style.top).toBe('70px')
      top = 40
      vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(320)
      act(() => { window.dispatchEvent(new Event('resize')) })
      expect(popover.style.top).toBe('12px') // 320 - 300 - 8
      restore()
    })

    it('stops listening for resizes once closed', () => {
      const remove = vi.spyOn(window, 'removeEventListener')
      const anchorEl = document.createElement('div')
      anchorEl.getBoundingClientRect = vi.fn(() => rectAt(100, 200))
      const { unmount } = render(<TabPopover {...props} anchorEl={anchorEl} />)
      unmount()
      expect(remove).toHaveBeenCalledWith('resize', expect.any(Function))
    })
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
