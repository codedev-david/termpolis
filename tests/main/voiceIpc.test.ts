import { describe, it, expect, vi } from 'vitest'
import { BAD_SPEAK_MESSAGE, registerVoiceIpc } from '../../src/main/voice/ipc'
import type { VoiceClient } from '../../src/main/voice/voiceClient'

function setup() {
  const handlers = new Map<string, (e: unknown, a?: unknown) => unknown>()
  const client: VoiceClient = {
    status: vi.fn(() => ({ state: 'off' as const })),
    warm: vi.fn(async () => ({ state: 'ready' as const })),
    speak: vi.fn(() => true),
    stop: vi.fn(),
    release: vi.fn(),
  }
  registerVoiceIpc({ handle: (c, l) => { handlers.set(c, l) } }, client)
  return { client, call: (c: string, a?: unknown) => handlers.get(c)!({}, a) }
}

describe('voice IPC', () => {
  it('returns the status and warms the voice', async () => {
    const { call, client } = setup()
    expect(call('voice:status')).toEqual({ success: true, data: { state: 'off' } })
    expect(await call('voice:warm')).toEqual({ success: true, data: { state: 'ready' } })
    expect(client.warm).toHaveBeenCalled()
  })
  it('speaks a checked request and refuses a bad one', () => {
    const { call, client } = setup()
    expect(call('voice:speak', { id: 2, text: 'Hi there', voice: 'male' })).toEqual({ success: true, data: true })
    expect(client.speak).toHaveBeenCalledWith(2, 'Hi there', 'male')
    expect(call('voice:speak', { id: 0, text: '' })).toEqual({ success: false, error: BAD_SPEAK_MESSAGE })
    expect(call('voice:speak', null)).toEqual({ success: false, error: BAD_SPEAK_MESSAGE })
  })
  it('stops by id, or everything when the id is missing or not a whole number', () => {
    const { call, client } = setup()
    call('voice:stop', { id: 5 })
    call('voice:stop', { id: 1.5 })
    call('voice:stop', { id: 'x' })
    call('voice:stop', null)
    call('voice:stop')
    expect((client.stop as ReturnType<typeof vi.fn>).mock.calls).toEqual([[5], [undefined], [undefined], [undefined], [undefined]])
  })
  it('releases', () => {
    const { call, client } = setup()
    expect(call('voice:release')).toEqual({ success: true, data: true })
    expect(client.release).toHaveBeenCalled()
  })
})
