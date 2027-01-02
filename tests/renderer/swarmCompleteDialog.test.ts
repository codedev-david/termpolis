import { beforeEach, describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useSwarmCompleteDialog } from '../../src/renderer/src/lib/swarmCompleteDialog'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'

// Before 1.60.0, closing the swarm-complete dialog cleared the completion summary, and with it the
// dashboard's Review tab. Now closing only hides the dialog for that summary.
describe('useSwarmCompleteDialog', () => {
  const first = { message: 'SWARM COMPLETE: one', tasks: [] }
  const second = { message: 'SWARM COMPLETE: two', tasks: [] }
  const set = (summary: typeof first | null): void => act(() => useTerminalStore.getState().setSwarmCompletionSummary(summary))
  beforeEach(() => set(null))

  it('is closed with no summary, and closing it then does nothing', () => {
    const { result } = renderHook(() => useSwarmCompleteDialog())
    expect(result.current.open).toBe(false)
    act(() => result.current.hide())
    expect(useTerminalStore.getState().swarmCompletionSummary).toBeNull()
  })

  it('opens for a summary and stays hidden for it once closed, without needing the summary cleared', () => {
    set(first)
    const { result } = renderHook(() => useSwarmCompleteDialog())
    expect(result.current.open).toBe(true)
    act(() => result.current.hide())
    expect(result.current.open).toBe(false)
    expect(useTerminalStore.getState().swarmCompletionSummary).toMatchObject(first)
  })

  it('stays closed when the page is loaded again: the summary that is noted says so', () => {
    set(first)
    const { result, unmount } = renderHook(() => useSwarmCompleteDialog())
    act(() => result.current.hide())
    unmount()
    set(structuredClone(useTerminalStore.getState().swarmCompletionSummary))
    expect(renderHook(() => useSwarmCompleteDialog()).result.current.open).toBe(false)
  })

  it('opens again for the next completion', () => {
    set(first)
    const { result } = renderHook(() => useSwarmCompleteDialog())
    act(() => result.current.hide())
    set(null) // the next swarm starts: the summary is cleared
    expect(result.current.open).toBe(false)
    set(second) // and finishes
    expect(result.current.open).toBe(true)
  })
})
