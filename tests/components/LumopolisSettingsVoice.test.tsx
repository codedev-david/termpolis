import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'

const nv = vi.hoisted(() => ({ prepare: vi.fn(async () => true), release: vi.fn() }))
vi.mock('../../src/renderer/src/lib/voice/naturalVoice', () => ({ naturalVoice: () => nv }))
import { LumopolisSettings, VOICE_CREDIT } from '../../src/renderer/src/components/SettingsPane/LumopolisSettings'

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)) })
const speakToggle = () => screen.getByTestId('settings-world-speak-toggle')

function api(speak: boolean) {
  ;(window as any).termpolis = {
    worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldSpeakAnswers: speak } })),
    worldSettingsSet: vi.fn(async (patch: Record<string, unknown>) => ({ success: true, data: { worldLabelling: true, ...patch } })),
  }
}
afterEach(() => { delete (window as any).termpolis; nv.prepare.mockClear(); nv.release.mockClear() })

describe('LumopolisSettings: the natural voice', () => {
  it('says in plain words that the voice is on this computer, and credits it', () => {
    api(false)
    render(<LumopolisSettings />)
    expect(screen.getByText(/runs\s+on your computer, so nothing is sent anywhere and it works offline/)).toBeInTheDocument()
    expect(screen.getByTestId('lumopolis-voice-credit')).toHaveTextContent(VOICE_CREDIT)
    expect(VOICE_CREDIT).toMatch(/Piper/)
    expect(VOICE_CREDIT).toMatch(/CC BY 4\.0/)
    expect(VOICE_CREDIT).toMatch(/MIT/)
  })
  it('turning speech on starts the voice, and turning it off ends it', async () => {
    api(false)
    render(<LumopolisSettings />)
    await settle()
    fireEvent.click(speakToggle())
    await settle()
    expect(nv.prepare).toHaveBeenCalledTimes(1)
    expect(nv.release).not.toHaveBeenCalled()
    fireEvent.click(speakToggle())
    await settle()
    expect(nv.release).toHaveBeenCalledTimes(1)
  })
})
