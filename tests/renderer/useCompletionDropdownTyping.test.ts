// FLAKES R3 (FR3-4): a completion the person takes, by click or by Tab, is their input, so it is sent to the terminal
// tagged as typing (window.termpolis.typeToTerminal), never as an untagged write.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { CompletionResult } from '../../src/renderer/src/completions/completionEngine'

const results: CompletionResult[] = [{ text: 'status', description: 'git status', source: 'spec' }]
vi.mock('../../src/renderer/src/completions/completionEngine', () => ({
  getCompletions: vi.fn(async () => results),
}))

import { useCompletionDropdown } from '../../src/renderer/src/hooks/useCompletionDropdown'

const writeToTerminal = vi.fn()
const typeToTerminal = vi.fn()

beforeEach(() => {
  writeToTerminal.mockClear()
  typeToTerminal.mockClear()
  ;(window as unknown as { termpolis: unknown }).termpolis = { writeToTerminal, typeToTerminal }
})

const mount = () => {
  const container = { current: document.createElement('div') }
  const buffer = { current: 'git st' }
  return renderHook(() => useCompletionDropdown('t-c', container, buffer))
}

describe('useCompletionDropdown: a completion the person takes', () => {
  it('is sent as typing when clicked', () => {
    const { result } = mount()
    act(() => { result.current.acceptSuggestion(results[0]) })
    expect(typeToTerminal).toHaveBeenCalledWith('t-c', 'atus')
    expect(writeToTerminal).not.toHaveBeenCalled()
  })

  it('is sent as typing when taken with Tab', async () => {
    const { result } = mount()
    await act(async () => { await result.current.triggerCompletions('git st') })
    let consumed = false
    act(() => { consumed = result.current.handleDropdownKeyIntercept('\t') })
    expect(consumed).toBe(true)
    await act(async () => { await Promise.resolve() })
    expect(typeToTerminal).toHaveBeenCalledWith('t-c', 'atus')
    expect(writeToTerminal).not.toHaveBeenCalled()
  })
})
