import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { LumopolisSettings, SETTINGS_CHANGE_FAILED, SETTINGS_LOAD_FAILED } from '../../src/renderer/src/components/SettingsPane/LumopolisSettings'
import { FRAME_RATE_EVENT, WAKE_WORD_EVENT } from '../../src/renderer/src/components/World/worldOpen'
import { HAND_CONTROL_EVENT, HAND_PRIVACY_COPY } from '../../src/renderer/src/lib/hand/handEvents'
import { WAKE_EXPLAIN, WAKE_MIC_BLOCKED } from '../../src/renderer/src/lib/convo/wakePermission'

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)) })
const toggle = () => screen.getByTestId('settings-world-labelling-toggle')

function api(over: Record<string, unknown>) {
  ;(window as any).termpolis = { ...over }
}

afterEach(() => { delete (window as any).termpolis })

describe('LumopolisSettings', () => {
  it('explains the cost', () => {
    api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })) })
    render(<LumopolisSettings />)
    expect(screen.getByText(/Lumopolis shows an estimate after each one/)).toBeInTheDocument()
    expect(screen.getByText('Describing parts and asking questions use tokens on your own agent account. Lumopolis shows an estimate after each one.')).toBeInTheDocument()
  })

  it('shows the stored setting and names the cost', async () => {
    api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: false } })) })
    render(<LumopolisSettings />)
    // Honest about the model: labelling runs on the cheapest model of the agent chosen below.
    expect(screen.getByText(/Describe parts with AI \(uses your agent's cheapest model\)/)).toBeInTheDocument()
    expect(toggle()).toHaveAttribute('aria-checked', 'true') // ON until main answers
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
  })

  it('keeps ON when the read fails, is refused, or the bridge has no such call', async () => {
    api({ worldSettingsGet: vi.fn(async () => ({ success: false, error: 'boom' })) })
    const a = render(<LumopolisSettings />)
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    a.unmount()

    api({ worldSettingsGet: vi.fn(async () => { throw new Error('ipc down') }) })
    const b = render(<LumopolisSettings />)
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    b.unmount()

    api({})
    render(<LumopolisSettings />)
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    // Clicking with no bridge call flips the switch locally and does not throw.
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
  })

  it('ignores a read that lands after unmount', async () => {
    let resolve!: (v: unknown) => void
    api({ worldSettingsGet: vi.fn(() => new Promise(r => { resolve = r })) })
    const view = render(<LumopolisSettings />)
    view.unmount()
    resolve({ success: true, data: { worldLabelling: false } })
    await settle()
    expect(screen.queryByTestId('settings-world-labelling-toggle')).toBeNull()
  })

  it('a read that fails after unmount shows nothing', async () => {
    let reject!: (e: unknown) => void
    api({ worldSettingsGet: vi.fn(() => new Promise((_r, j) => { reject = j })) })
    const view = render(<LumopolisSettings />)
    view.unmount()
    reject(new Error('ipc down'))
    await settle()
    expect(screen.queryByTestId('lumopolis-settings-load-failed')).toBeNull()
  })

  it('writes the flip, and takes the value main stored', async () => {
    const set = vi.fn(async () => ({ success: true, data: { worldLabelling: false } }))
    api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })), worldSettingsSet: set })
    render(<LumopolisSettings />)
    await settle()
    fireEvent.click(toggle())
    expect(set).toHaveBeenCalledWith({ worldLabelling: false })
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
  })

  it('puts the old value back when the write is refused or fails', async () => {
    const set = vi.fn()
      .mockResolvedValueOnce({ success: false, error: 'disk full' })
      .mockRejectedValueOnce(new Error('ipc down'))
    api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })), worldSettingsSet: set })
    render(<LumopolisSettings />)
    await settle()
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(toggle())
    await settle()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    expect(set).toHaveBeenCalledTimes(2)
  })

  describe('read answers aloud', () => {
    const speakToggle = () => screen.getByTestId('settings-world-speak-toggle')

    it('is off until main says otherwise, and shows the stored value', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldSpeakAnswers: true } })) })
      render(<LumopolisSettings />)
      expect(screen.getByText(/Read Lumopolis answers aloud/)).toBeInTheDocument()
      expect(speakToggle()).toHaveAttribute('aria-checked', 'false')
      await settle()
      expect(speakToggle()).toHaveAttribute('aria-checked', 'true')
    })

    it('treats anything but a literal true as off', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })) })
      render(<LumopolisSettings />)
      await settle()
      expect(speakToggle()).toHaveAttribute('aria-checked', 'false')
    })

    it('writes only its own field, and takes the value main stored', async () => {
      const set = vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldSpeakAnswers: true } }))
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldSpeakAnswers: false } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(speakToggle())
      expect(set).toHaveBeenCalledWith({ worldSpeakAnswers: true })
      expect(speakToggle()).toHaveAttribute('aria-checked', 'true')
      await settle()
      expect(speakToggle()).toHaveAttribute('aria-checked', 'true')
    })

    it('puts the old value back when the write is refused, fails or has no bridge', async () => {
      const set = vi.fn()
        .mockResolvedValueOnce({ success: false, error: 'disk full' })
        .mockRejectedValueOnce(new Error('ipc down'))
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldSpeakAnswers: false } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(speakToggle())
      await settle()
      expect(speakToggle()).toHaveAttribute('aria-checked', 'false')
      fireEvent.click(speakToggle())
      await settle()
      expect(speakToggle()).toHaveAttribute('aria-checked', 'false')
    })

    it('flips locally when the bridge has no write call', async () => {
      api({})
      render(<LumopolisSettings />)
      fireEvent.click(speakToggle())
      expect(speakToggle()).toHaveAttribute('aria-checked', 'true')
    })
  })

  describe('read CI results with GitHub CLI', () => {
    const ciToggle = () => screen.getByTestId('settings-world-ci-toggle')

    it('is labelled, says it runs the gh command, and is on until main says otherwise', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldCiResults: false } })) })
      render(<LumopolisSettings />)
      expect(screen.getByText('Read CI results with GitHub CLI')).toBeInTheDocument()
      const copy = screen.getByTestId('lumopolis-ci-settings').textContent
      expect(copy).toContain('runs the gh command')
      expect(copy).toContain('On by default')
      expect(copy).toContain('never runs gh')
      expect(ciToggle()).toHaveAttribute('aria-checked', 'true')
      await settle()
      expect(ciToggle()).toHaveAttribute('aria-checked', 'false')
    })

    it('stays on when main sends no CI field', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })) })
      render(<LumopolisSettings />)
      await settle()
      expect(ciToggle()).toHaveAttribute('aria-checked', 'true')
    })

    it('writes only its own field and takes the stored value; a refused or failed write puts it back', async () => {
      const set = vi.fn()
        .mockResolvedValueOnce({ success: true, data: { worldLabelling: true, worldCiResults: true } })
        .mockResolvedValueOnce({ success: false, error: 'disk full' })
        .mockRejectedValueOnce(new Error('ipc down'))
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldCiResults: false } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(ciToggle())
      expect(set).toHaveBeenLastCalledWith({ worldCiResults: true })
      await settle()
      expect(ciToggle()).toHaveAttribute('aria-checked', 'true')
      fireEvent.click(ciToggle())
      await settle()
      expect(ciToggle()).toHaveAttribute('aria-checked', 'true')
      fireEvent.click(ciToggle())
      await settle()
      expect(ciToggle()).toHaveAttribute('aria-checked', 'true')
    })

    it('flips locally when the bridge has no write call', async () => {
      api({})
      render(<LumopolisSettings />)
      fireEvent.click(ciToggle())
      expect(ciToggle()).toHaveAttribute('aria-checked', 'false')
    })
  })

  // M4: a failed read or change says so in Lumopolis's own words, beside what failed; main's answer is never shown raw.
  describe('failures', () => {
    const failed = (row: string) => screen.getByTestId(row).querySelector('[data-testid="lumopolis-settings-failed"]')

    it('words', () => {
      expect(SETTINGS_LOAD_FAILED).toBe("Lumopolis couldn't load its settings. Try again.")
      expect(SETTINGS_CHANGE_FAILED).toBe("Lumopolis couldn't change that setting. Try again.")
    })

    it('a read that is refused or throws says the settings did not load, and Try again reads them again', async () => {
      const get = vi.fn()
        .mockResolvedValueOnce({ success: false, error: 'settings patch required' })
        .mockRejectedValueOnce(new Error('ipc down'))
        .mockResolvedValueOnce({ success: true, data: { worldLabelling: false } })
      api({ worldSettingsGet: get })
      render(<LumopolisSettings />)
      expect(screen.queryByTestId('lumopolis-settings-load-failed')).toBeNull()
      await settle()
      const line = screen.getByTestId('lumopolis-settings-load-failed')
      expect(line).toHaveAttribute('role', 'alert')
      expect(line).toHaveTextContent(/^Lumopolis couldn't load its settings\. Try again\.Try again$/)
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(screen.queryByTestId('lumopolis-settings-load-failed')).toBeNull()
      await settle()
      expect(screen.getByTestId('lumopolis-settings-load-failed')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await settle()
      expect(screen.queryByTestId('lumopolis-settings-load-failed')).toBeNull()
      expect(toggle()).toHaveAttribute('aria-checked', 'false')
      expect(get).toHaveBeenCalledTimes(3)
    })

    it('a change that is refused, answers oddly or throws says so beside that setting alone, until a change goes through', async () => {
      const set = vi.fn()
        .mockResolvedValueOnce({ success: false, error: 'settings patch required' })
        .mockRejectedValueOnce(new Error('ipc down'))
        .mockResolvedValueOnce({ success: true, data: { worldLabelling: true, worldAgent: 'llama' } })
        .mockResolvedValueOnce({ success: false, error: 'x' })
        .mockResolvedValueOnce({ success: true, data: { worldLabelling: true, worldCiResults: false } })
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      expect(screen.queryAllByTestId('lumopolis-settings-failed')).toHaveLength(0)
      fireEvent.click(toggle())
      await settle()
      expect(failed('lumopolis-settings')).toHaveTextContent(/^Lumopolis couldn't change that setting\. Try again\.$/)
      expect(failed('lumopolis-settings')).toHaveAttribute('role', 'alert')
      expect(screen.queryAllByTestId('lumopolis-settings-failed')).toHaveLength(1)
      fireEvent.click(screen.getByTestId('settings-world-speak-toggle'))
      await settle()
      expect(failed('lumopolis-settings')).toBeNull()
      expect(failed('lumopolis-speak-settings')).toHaveTextContent(SETTINGS_CHANGE_FAILED)
      fireEvent.change(screen.getByTestId('settings-world-agent'), { target: { value: 'codex' } })
      await settle()
      expect(failed('lumopolis-agent-settings')).toHaveTextContent(SETTINGS_CHANGE_FAILED)
      fireEvent.click(screen.getByTestId('settings-world-ci-toggle'))
      await settle()
      expect(failed('lumopolis-ci-settings')).toHaveTextContent(SETTINGS_CHANGE_FAILED)
      expect(screen.queryAllByTestId('lumopolis-settings-failed')).toHaveLength(1)
      // A change that goes through clears the line.
      fireEvent.click(screen.getByTestId('settings-world-ci-toggle'))
      expect(screen.queryAllByTestId('lumopolis-settings-failed')).toHaveLength(0)
      await settle()
      expect(screen.queryAllByTestId('lumopolis-settings-failed')).toHaveLength(0)
      expect(screen.queryByText(/patch required/)).toBeNull()
    })
  })

  describe('show frame rate (look plan Task 1)', () => {
    const rateToggle = () => screen.getByTestId('settings-world-frame-rate-toggle')
    const heard = (): boolean[] => {
      const got: boolean[] = []
      window.addEventListener(FRAME_RATE_EVENT, (e) => got.push((e as CustomEvent<boolean>).detail))
      return got
    }

    it('is labelled, off until main says otherwise, and only a literal true turns it on', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, showFrameRate: true } })) })
      const a = render(<LumopolisSettings />)
      expect(screen.getByText('Show frame rate')).toBeInTheDocument()
      expect(rateToggle()).toHaveAttribute('aria-label', 'Show frame rate')
      expect(rateToggle()).toHaveAttribute('aria-checked', 'false')
      await settle()
      expect(rateToggle()).toHaveAttribute('aria-checked', 'true')
      a.unmount()
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, showFrameRate: 'yes' } })) })
      render(<LumopolisSettings />)
      await settle()
      expect(rateToggle()).toHaveAttribute('aria-checked', 'false')
    })

    it('writes only its own field, takes the value main stored, and tells an open map', async () => {
      const got = heard()
      const set = vi.fn(async () => ({ success: true, data: { worldLabelling: true, showFrameRate: true } }))
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(rateToggle())
      expect(set).toHaveBeenCalledWith({ showFrameRate: true })
      expect(rateToggle()).toHaveAttribute('aria-checked', 'true')
      await settle()
      expect(rateToggle()).toHaveAttribute('aria-checked', 'true')
      expect(got).toEqual([true, true])
    })

    it('puts the old value back, and tells the map, when the write is refused or fails', async () => {
      const got = heard()
      const set = vi.fn()
        .mockResolvedValueOnce({ success: false, error: 'disk full' })
        .mockRejectedValueOnce(new Error('ipc down'))
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, showFrameRate: false } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(rateToggle())
      await settle()
      expect(rateToggle()).toHaveAttribute('aria-checked', 'false')
      const line = screen.getByTestId('lumopolis-frame-rate-settings').querySelector('[data-testid="lumopolis-settings-failed"]')
      expect(line).toHaveTextContent(SETTINGS_CHANGE_FAILED)
      fireEvent.click(rateToggle())
      await settle()
      expect(rateToggle()).toHaveAttribute('aria-checked', 'false')
      expect(got).toEqual([true, false, true, false])
    })

    it('flips locally when the bridge has no write call', async () => {
      api({})
      render(<LumopolisSettings />)
      fireEvent.click(rateToggle())
      expect(rateToggle()).toHaveAttribute('aria-checked', 'true')
    })
  })

  describe('hand control', () => {
    const handToggle = () => screen.getByTestId('settings-world-hand-toggle')
    const heard = (): unknown[] => {
      const got: unknown[] = []
      window.addEventListener(HAND_CONTROL_EVENT, (e) => got.push((e as CustomEvent).detail))
      return got
    }

    it('is a labelled switch, off by default, with the privacy words exactly', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })) })
      render(<LumopolisSettings />)
      expect(handToggle()).toHaveAttribute('role', 'switch')
      expect(handToggle()).toHaveAttribute('aria-label', 'Hand control')
      expect(handToggle()).toHaveAttribute('aria-checked', 'false')
      expect(screen.getByTestId('lumopolis-hand-privacy').textContent).toBe(HAND_PRIVACY_COPY)
      expect(HAND_PRIVACY_COPY).toBe('Hand control uses your camera to track your hand on this computer. Video is never recorded, stored or sent anywhere.')
      await settle()
      expect(handToggle()).toHaveAttribute('aria-checked', 'false')
    })

    it('only a stored literal true shows it on', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, handControl: true } })) })
      const a = render(<LumopolisSettings />)
      await settle()
      expect(handToggle()).toHaveAttribute('aria-checked', 'true')
      a.unmount()
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, handControl: 'yes' } })) })
      render(<LumopolisSettings />)
      await settle()
      expect(handToggle()).toHaveAttribute('aria-checked', 'false')
    })

    it('writes only its own field, takes what main stored, and tells an open map', async () => {
      const got = heard()
      const set = vi.fn(async () => ({ success: true, data: { worldLabelling: true, handControl: true } }))
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(handToggle())
      expect(set).toHaveBeenCalledWith({ handControl: true })
      await settle()
      expect(handToggle()).toHaveAttribute('aria-checked', 'true')
      expect(got).toEqual([true, true])
    })

    it('puts the old value back, and tells the map, when the write is refused', async () => {
      const got = heard()
      const set = vi.fn().mockResolvedValueOnce({ success: false, error: 'disk full' })
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, handControl: false } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(handToggle())
      await settle()
      expect(handToggle()).toHaveAttribute('aria-checked', 'false')
      expect(screen.getByTestId('lumopolis-hand-settings').querySelector('[data-testid="lumopolis-settings-failed"]')).toHaveTextContent(SETTINGS_CHANGE_FAILED)
      expect(got).toEqual([true, false])
    })
  })

  describe('your agent', () => {
    const pick = () => screen.getByTestId('settings-world-agent') as HTMLSelectElement
    const note = () => screen.queryByTestId('lumopolis-gemini-note')

    it('offers Claude Code, Codex and Gemini CLI, defaults to Claude, shows the stored agent', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldAgent: 'codex' } })) })
      render(<LumopolisSettings />)
      expect(Array.from(pick().options).map((o) => o.textContent)).toEqual(['Claude Code', 'Codex', 'Gemini CLI'])
      expect(pick().value).toBe('claude')
      await settle()
      expect(pick().value).toBe('codex')
      expect(note()).toBeNull()
    })

    it('ignores an unknown stored agent', async () => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldAgent: 'llama' } })) })
      render(<LumopolisSettings />)
      await settle()
      expect(pick().value).toBe('claude')
    })

    it('saves worldAgent and shows the Gemini note only for Gemini', async () => {
      const set = vi.fn(async (p: { worldAgent: string }) => ({ success: true, data: { worldLabelling: true, worldAgent: p.worldAgent } }))
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldAgent: 'claude' } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      fireEvent.change(pick(), { target: { value: 'gemini' } })
      expect(set).toHaveBeenCalledWith({ worldAgent: 'gemini' })
      await settle()
      expect(pick().value).toBe('gemini')
      expect(note()).toHaveTextContent('Gemini: not compressed (no proxy route)')
      fireEvent.change(pick(), { target: { value: 'codex' } })
      await settle()
      expect(note()).toBeNull()
    })

    it('puts the old agent back when the write is refused, answers oddly, fails or has no bridge', async () => {
      const set = vi.fn()
        .mockResolvedValueOnce({ success: false, error: 'disk full' })
        .mockResolvedValueOnce({ success: true, data: { worldLabelling: true, worldAgent: 'llama' } })
        .mockRejectedValueOnce(new Error('ipc down'))
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldAgent: 'claude' } })), worldSettingsSet: set })
      render(<LumopolisSettings />)
      await settle()
      for (let i = 0; i < 3; i++) {
        fireEvent.change(pick(), { target: { value: 'codex' } })
        expect(pick().value).toBe('codex')
        await settle()
        expect(pick().value).toBe('claude')
      }
    })

    it('flips locally without a bridge call, and ignores a value that is no agent', async () => {
      api({})
      render(<LumopolisSettings />)
      fireEvent.change(pick(), { target: { value: 'codex' } })
      expect(pick().value).toBe('codex')
      fireEvent.change(pick(), { target: { value: 'nonsense' } })
      expect(pick().value).toBe('codex')
    })
  })

  describe('Hey Lumo', () => {
    const wakeToggle = () => screen.getByTestId('settings-world-wake-toggle')
    const allowMic = (ok: boolean) => {
      const stop = vi.fn()
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: vi.fn(async () => { if (!ok) throw new Error('NotAllowedError'); return { getTracks: () => [{ stop }] } }) }
      })
      return { stop, gum: (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>) }
    }
    const base = (wake: boolean | undefined, set: ReturnType<typeof vi.fn> = vi.fn(async (p: any) => ({ success: true, data: { worldLabelling: true, ...p } }))) => {
      api({ worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldWakeWord: wake } })), worldSettingsSet: set })
      return set
    }
    afterEach(() => { delete (navigator as any).mediaDevices })

    it('is OFF by default, and reads the stored value (only a literal true is on)', async () => {
      base(undefined)
      const a = render(<LumopolisSettings />)
      await settle()
      expect(wakeToggle()).toHaveAttribute('aria-checked', 'false')
      a.unmount()
      base(true)
      render(<LumopolisSettings />)
      await settle()
      expect(wakeToggle()).toHaveAttribute('aria-checked', 'true')
    })
    it('turning it on first explains it, in plain words, and asks nothing of the system yet', async () => {
      const set = base(false); const { gum } = allowMic(true)
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(wakeToggle())
      for (const line of WAKE_EXPLAIN) expect(screen.getByText(line)).toBeInTheDocument()
      expect(WAKE_EXPLAIN.join(' ')).toMatch(/never saved and never sent/)
      expect(WAKE_EXPLAIN.join(' ')).toMatch(/Settings, Voice/)
      expect(gum).not.toHaveBeenCalled()
      expect(set).not.toHaveBeenCalled()
      expect(wakeToggle()).toHaveAttribute('aria-checked', 'false')
    })
    it('Not now closes the explanation and changes nothing; the toggle also closes it', async () => {
      const set = base(false)
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(wakeToggle())
      fireEvent.click(screen.getByTestId('lumopolis-wake-not-now'))
      expect(screen.queryByTestId('lumopolis-wake-explain')).toBeNull()
      fireEvent.click(wakeToggle())
      fireEvent.click(wakeToggle())
      expect(screen.queryByTestId('lumopolis-wake-explain')).toBeNull()
      expect(set).not.toHaveBeenCalled()
    })
    it('Allow: the system is asked once, the test stream is let go at once, and the setting is stored and announced', async () => {
      const set = base(false); const { gum, stop } = allowMic(true)
      const heard: boolean[] = []
      const on = (e: Event): void => { heard.push((e as CustomEvent<boolean>).detail) }
      window.addEventListener(WAKE_WORD_EVENT, on)
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(wakeToggle())
      fireEvent.click(screen.getByTestId('lumopolis-wake-allow'))
      await settle()
      expect(gum).toHaveBeenCalledTimes(1)
      expect(stop).toHaveBeenCalledTimes(1)
      expect(set).toHaveBeenCalledWith({ worldWakeWord: true })
      expect(wakeToggle()).toHaveAttribute('aria-checked', 'true')
      expect(screen.queryByTestId('lumopolis-wake-explain')).toBeNull()
      expect(new Set(heard)).toEqual(new Set([true]))
      window.removeEventListener(WAKE_WORD_EVENT, on)
    })
    it('a refused microphone leaves it off and says how to allow it', async () => {
      const set = base(false); allowMic(false)
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(wakeToggle())
      fireEvent.click(screen.getByTestId('lumopolis-wake-allow'))
      await settle()
      expect(screen.getByTestId('lumopolis-wake-blocked')).toHaveTextContent(WAKE_MIC_BLOCKED)
      expect(set).not.toHaveBeenCalled()
      expect(wakeToggle()).toHaveAttribute('aria-checked', 'false')
    })
    it('turning it off needs no question: stored, announced, and the toggle is off', async () => {
      const set = base(true)
      const heard: boolean[] = []
      const on = (e: Event): void => { heard.push((e as CustomEvent<boolean>).detail) }
      window.addEventListener(WAKE_WORD_EVENT, on)
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(wakeToggle())
      await settle()
      expect(set).toHaveBeenCalledWith({ worldWakeWord: false })
      expect(wakeToggle()).toHaveAttribute('aria-checked', 'false')
      expect(new Set(heard)).toEqual(new Set([false]))
      window.removeEventListener(WAKE_WORD_EVENT, on)
    })
    it('a change that does not go through is put back, with the plain line', async () => {
      base(true, vi.fn(async () => ({ success: false, error: 'x' })))
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(wakeToggle())
      await settle()
      expect(wakeToggle()).toHaveAttribute('aria-checked', 'true')
      expect(screen.getByText(SETTINGS_CHANGE_FAILED)).toBeInTheDocument()
    })
    it('turning on, when the store then refuses, goes back to off', async () => {
      base(false, vi.fn(async () => ({ success: false, error: 'x' }))); allowMic(true)
      render(<LumopolisSettings />)
      await settle()
      fireEvent.click(wakeToggle())
      fireEvent.click(screen.getByTestId('lumopolis-wake-allow'))
      await settle()
      expect(wakeToggle()).toHaveAttribute('aria-checked', 'false')
    })
  })
})
