import { describe, it, expect, vi, afterEach } from 'vitest'
import { askMicrophonePermission, WAKE_EXPLAIN, WAKE_MIC_BLOCKED } from '../../../src/renderer/src/lib/convo/wakePermission'
import { fakeStream } from './mediaFakes'

afterEach(() => { Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true }) })

describe('wakePermission', () => {
  it('asks once and lets the mic go at once when allowed', async () => {
    const s = fakeStream()
    const gum = vi.fn(() => Promise.resolve(s.stream))
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: gum }, configurable: true })
    expect(await askMicrophonePermission()).toBe(true)
    expect(gum).toHaveBeenCalledTimes(1)
    expect(s.stopped()).toBe(2)
  })
  it('false when refused', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: () => Promise.reject(new Error('NotAllowedError')) }, configurable: true })
    expect(await askMicrophonePermission()).toBe(false)
  })
  it('the explanation says where the listening happens, that nothing is saved or sent, and that the question goes to the voice service', () => {
    const text = WAKE_EXPLAIN.join(' ')
    expect(text).toContain('on this computer')
    expect(text).toMatch(/never saved and never sent/)
    expect(text).toContain('Listening for Hey Lumo')
    expect(text).toMatch(/Settings, Voice/)
    expect(text).toMatch(/allow the microphone/)
    expect(WAKE_MIC_BLOCKED).toMatch(/privacy settings/)
  })
})
