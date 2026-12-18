import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const mon = vi.hoisted(() => ({ starts: 0, stops: 0, onLevel: null as null | ((l: number) => void), onError: null as null | ((m: string) => void) }))
vi.mock('../../../src/renderer/src/lib/convo/levelMonitor', () => ({
  createLevelMonitor: () => ({
    start: (a: (l: number) => void, b: (m: string) => void) => { mon.starts++; mon.onLevel = a; mon.onError = b },
    stop: () => { mon.stops++ }
  })
}))
const spoken = vi.hoisted(() => ({ text: [] as string[], stops: 0 }))
vi.mock('../../../src/renderer/src/lib/convo/voiceAdapter', () => ({
  createSpeechVoice: () => ({
    speak: (t: string) => { spoken.text.push(t) },
    stop: () => { spoken.stops++ },
    onSpeakingChange: () => () => undefined
  })
}))

import { useConvo } from '../../../src/renderer/src/hooks/useConvo'

/** The person speaks, then goes quiet: the end-of-turn detector ends the question and the capture is asked for its text. */
function sayAndFallSilent(): void {
  let t = 1000
  const spy = vi.spyOn(performance, 'now')
  for (let i = 0; i < 15; i++) { t += 30; spy.mockReturnValue(t); act(() => mon.onLevel?.(0.8)) }
  for (let i = 0; i < 40; i++) { t += 30; spy.mockReturnValue(t); act(() => mon.onLevel?.(0)) }
  spy.mockRestore()
}
const settle = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }) }

describe('useConvo', () => {
  const wiring = () => ({
    brain: { answer: vi.fn(() => Promise.resolve({ text: 'It is a service.' })), cancel: vi.fn() },
    capture: { start: vi.fn(), stop: vi.fn(), cancel: vi.fn() },
    selection: () => ['a'],
    doc: () => null
  })
  beforeEach(() => { mon.starts = 0; mon.stops = 0; spoken.text = []; spoken.stops = 0 })

  it('starts idle, opens the capture and the monitor on start, and shows the phase', () => {
    const w = wiring()
    const { result } = renderHook(() => useConvo(w))
    expect(result.current.phase).toBe('idle')
    expect(result.current.now()).toBe('idle')
    act(() => result.current.start())
    expect(result.current.phase).toBe('listening')
    expect(result.current.now()).toBe('listening')
    expect(w.capture.start).toHaveBeenCalledTimes(1)
    expect(mon.starts).toBe(1)
  })
  it('a heard question goes to the brain and the answer is spoken', async () => {
    const w = wiring()
    const { result } = renderHook(() => useConvo(w))
    act(() => result.current.start())
    sayAndFallSilent()
    expect(result.current.phase).toBe('thinking')
    expect(w.capture.stop).toHaveBeenCalledTimes(1)
    act(() => result.current.heard('what is auth'))
    await settle()
    expect(w.brain.answer).toHaveBeenCalledWith('what is auth', { selection: ['a'] })
    expect(spoken.text).toEqual(['It is a service.'])
  })
  it('a typed question works during a conversation', async () => {
    const w = wiring()
    const { result } = renderHook(() => useConvo(w))
    act(() => result.current.typed('what is auth'))
    await settle()
    expect(w.brain.answer).toHaveBeenCalledTimes(1)
  })
  it('shows a notice when nothing usable was heard, and Stop closes everything', () => {
    const w = wiring()
    const { result } = renderHook(() => useConvo(w))
    act(() => result.current.start())
    sayAndFallSilent()
    act(() => result.current.heard(null))
    expect(result.current.notice).toMatch(/didn't catch/)
    act(() => result.current.start())
    act(() => result.current.stop())
    expect(result.current.phase).toBe('idle')
    expect(w.capture.cancel).toHaveBeenCalled()
    expect(mon.stops).toBeGreaterThan(0)
  })
  it('an unmount ends the conversation: the microphone and the reading stop', () => {
    const w = wiring()
    const { result, unmount } = renderHook(() => useConvo(w))
    act(() => result.current.start())
    unmount()
    expect(mon.stops).toBeGreaterThan(0)
    expect(w.capture.cancel).toHaveBeenCalled()
  })
  it('the brain and capture are read at each call, so a new render\'s wiring is used', async () => {
    const first = wiring(); const second = wiring()
    const { result, rerender } = renderHook((p: { w: ReturnType<typeof wiring> }) => useConvo(p.w), { initialProps: { w: first } })
    rerender({ w: second })
    act(() => result.current.start())
    sayAndFallSilent()
    act(() => result.current.heard('what is auth'))
    await settle()
    expect(second.capture.start).toHaveBeenCalled()
    expect(second.brain.answer).toHaveBeenCalled()
    expect(first.brain.answer).not.toHaveBeenCalled()
  })
})
