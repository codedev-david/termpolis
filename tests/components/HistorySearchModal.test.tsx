import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { HISTORY_ROWS, HistorySearchModal } from '../../src/renderer/src/components/HistorySearch/HistorySearchModal'

const mockResults = [
  { terminalId: 't1', terminalName: 'Terminal 1', command: 'git status', timestamp: Date.now() },
]

describe('HistorySearchModal', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'termpolis', {
      value: {
        searchHistory: vi.fn().mockResolvedValue({ success: true, data: mockResults }),
        // Native clipboard (Electron IPC) — copy routes here, not navigator.clipboard.
        clipboardWriteText: vi.fn().mockResolvedValue({ success: true }),
      },
      writable: true,
    })
  })

  it('shows search results matching query', async () => {
    render(<HistorySearchModal onClose={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'git' } })
    await waitFor(() => expect(screen.getByText('git status')).toBeInTheDocument(), { timeout: 500 })
  })

  it('calls onClose when Escape is pressed', () => {
    const onClose = vi.fn()
    render(<HistorySearchModal onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('copies command to clipboard and closes when a result is clicked', async () => {
    const onClose = vi.fn()
    render(<HistorySearchModal onClose={onClose} />)
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'git' } })
    await waitFor(() => expect(screen.getByText('git status')).toBeInTheDocument(), { timeout: 500 })
    fireEvent.click(screen.getByText('git status'))
    expect((window as any).termpolis.clipboardWriteText).toHaveBeenCalledWith('git status')
    expect(onClose).toHaveBeenCalled()
  })

  it('a letter that matches thousands of commands draws the newest few hundred and says how many there are', async () => {
    const many = Array.from({ length: 8685 }, (_, i) => ({ terminalId: 't1', terminalName: 'Terminal 1', command: `echo ${i}`, timestamp: Date.now() - i }))
    ;(window as any).termpolis.searchHistory.mockResolvedValue({ success: true, data: many })
    render(<HistorySearchModal onClose={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'e' } })
    await waitFor(() => expect(screen.getByText('echo 0')).toBeInTheDocument(), { timeout: 2000 })
    expect(screen.getAllByRole('button')).toHaveLength(HISTORY_ROWS)
    expect(screen.getByText(/newest 200 of 8685 matches/)).toBeInTheDocument()
  })

  it('shows no results message for unmatched query', async () => {
    ;(window as any).termpolis.searchHistory.mockResolvedValue({ success: true, data: [] })
    render(<HistorySearchModal onClose={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'zzz_no_match' } })
    await waitFor(() => expect(screen.getByText(/No results/)).toBeInTheDocument(), { timeout: 500 })
  })
})
