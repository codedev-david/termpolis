import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { minimal } from './helpers'

const nv = vi.hoisted(() => ({
  ready: true,
  speak: vi.fn(),
  stop: vi.fn(),
  prepare: vi.fn(),
  release: vi.fn(),
}))
vi.mock('../../../src/renderer/src/lib/voice/naturalVoice', () => ({
  naturalVoice: () => ({
    isNaturalVoiceReady: () => nv.ready,
    speak: nv.speak,
    stop: nv.stop,
    prepare: nv.prepare,
    release: nv.release,
  }),
}))
vi.mock('../../../src/renderer/src/hooks/useVoiceInput', () => ({
  useVoiceInput: () => ({ status: 'idle', errorMsg: null, toggle: vi.fn(), start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), notice: null }),
}))
import { WorldAsk } from '../../../src/renderer/src/components/World/WorldAsk'
import type { AskRequest, AskResult } from '../../../src/shared/world/types'

const okRes = (askId: string, text: string) => ({
  success: true as const,
  data: {
    askId, ok: true, answer: { text, sentences: [{ text, actions: [0], sep: '' }], actions: [{ type: 'reset' }], evidence: [], dropped: 0, unsupported: [], uncited: false },
    summary: 's', cited: {},
  } as unknown as AskResult,
})
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)) })
const viewer = () => ({ getSelection: vi.fn(() => ['b1']), cameraRegion: vi.fn(() => ['b1']), play: vi.fn(async () => undefined), cancelActions: vi.fn(), apply: vi.fn(async () => undefined) })
const input = () => screen.getByPlaceholderText('Ask about this project…') as HTMLInputElement
const speech = { speak: vi.fn(), cancel: vi.fn() }
let settingsGet: ReturnType<typeof vi.fn>

function makeLink() {
  let esc: (() => boolean) | null = null
  const link = { onEscape: vi.fn((fn: (() => boolean) | null) => { esc = fn }), setBusy: vi.fn() }
  return { link, esc: (): boolean => (esc as () => boolean)(), lastBusy: (): unknown => link.setBusy.mock.calls[link.setBusy.mock.calls.length - 1][0] }
}

async function ask(root: ReturnType<typeof render>, q: string) {
  fireEvent.change(input(), { target: { value: q } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  await settle()
  return root
}
async function open(extra: Record<string, unknown> = {}) {
  const view = render(<WorldAsk viewer={viewer() as never} doc={minimal()} root="r" {...extra} />)
  await settle()
  return view
}

beforeEach(() => {
  nv.ready = true
  nv.speak.mockReset(); nv.stop.mockReset(); nv.prepare.mockReset(); nv.release.mockReset()
  nv.speak.mockResolvedValue(true)
  nv.prepare.mockResolvedValue(true)
  speech.speak.mockReset(); speech.cancel.mockReset()
  settingsGet = vi.fn(async () => ({ success: true, data: { worldLabelling: true, worldSpeakAnswers: true } }))
  ;(window as any).termpolis = {
    worldAsk: vi.fn(async (req: AskRequest) => okRes(req.askId, 'Memory lives in SQLite [E1] always.')),
    worldAskCancel: vi.fn(async () => ({ success: true, data: true })),
    worldSettingsGet: settingsGet,
  }
  Object.defineProperty(window, 'speechSynthesis', { value: speech, configurable: true, writable: true })
  ;(window as any).SpeechSynthesisUtterance = class { text: string; constructor(t: string) { this.text = t } }
})
afterEach(() => {
  cleanup()
  delete (window as any).termpolis
  delete (window as any).speechSynthesis
  delete (window as any).SpeechSynthesisUtterance
})

describe('WorldAsk with the natural voice', () => {
  it('a question asked gets the natural voice going again, unless answers are not read aloud', async () => {
    const view = await open()
    const before = nv.prepare.mock.calls.length
    await ask(view, 'Where is memory?')
    expect(nv.prepare).toHaveBeenCalledTimes(before + 1)
    cleanup()
    settingsGet.mockResolvedValue({ success: true, data: { worldLabelling: true, worldSpeakAnswers: false } })
    nv.prepare.mockClear()
    await ask(await open(), 'Where is memory?')
    expect(nv.prepare).not.toHaveBeenCalled()
  })
  it('starts the natural voice when "Speak answers" is on, and not when it is off', async () => {
    await open()
    expect(nv.prepare).toHaveBeenCalledTimes(1)
    cleanup()
    nv.prepare.mockClear()
    settingsGet.mockResolvedValue({ success: true, data: { worldSpeakAnswers: false } })
    await open()
    expect(nv.prepare).not.toHaveBeenCalled()
  })

  it('reads the answer with the natural voice, not the system voice, and clears busy when the words end', async () => {
    const l = makeLink()
    const view = await open({ link: l.link })
    await ask(view, 'q')
    expect(nv.speak).toHaveBeenCalledTimes(1)
    expect(nv.speak.mock.calls[0][0]).toBe('Memory lives in SQLite always.')
    expect(speech.speak).not.toHaveBeenCalled()
    expect(l.lastBusy()).toBe(true)
    act(() => { nv.speak.mock.calls[0][1].onEnd() })
    expect(l.lastBusy()).toBe(false)
  })

  it('an end from an older reading changes nothing', async () => {
    const l = makeLink()
    const view = await open({ link: l.link })
    await ask(view, 'q')
    const firstEnd = nv.speak.mock.calls[0][1].onEnd as () => void
    await ask(view, 'second')
    expect(nv.speak).toHaveBeenCalledTimes(2)
    act(() => { firstEnd() })
    expect(l.lastBusy()).toBe(true)
  })

  it('Esc hushes both voices', async () => {
    const l = makeLink()
    const view = await open({ link: l.link })
    await ask(view, 'q')
    nv.stop.mockClear(); speech.cancel.mockClear()
    act(() => { l.esc() })
    expect(nv.stop).toHaveBeenCalled()
    expect(speech.cancel).toHaveBeenCalled()
  })

  it('reads with the system voice when the natural voice could not start', async () => {
    nv.speak.mockResolvedValue(false)
    const view = await open()
    await ask(view, 'q')
    expect(speech.speak).toHaveBeenCalledTimes(1)
    expect(speech.speak.mock.calls[0][0].text).toBe('Memory lives in SQLite always.')
  })

  it('with no system voice either, a natural voice that cannot start leaves nothing speaking', async () => {
    nv.speak.mockResolvedValue(false)
    delete (window as any).speechSynthesis
    const l = makeLink()
    const view = await open({ link: l.link })
    await ask(view, 'q')
    expect(l.lastBusy()).toBe(false)
  })

  it('a reading that was hushed while the natural voice was starting does not fall back to the system voice', async () => {
    let finish!: (ok: boolean) => void
    nv.speak.mockImplementation(() => new Promise<boolean>((r) => { finish = r }))
    const l = makeLink()
    const view = await open({ link: l.link })
    await ask(view, 'q')
    act(() => { l.esc() })
    await act(async () => { finish(false); await Promise.resolve() })
    expect(speech.speak).not.toHaveBeenCalled()
  })

  it('reads with the system voice when the natural voice is not ready yet', async () => {
    nv.ready = false
    const view = await open()
    await ask(view, 'q')
    expect(nv.speak).not.toHaveBeenCalled()
    expect(speech.speak).toHaveBeenCalledTimes(1)
  })

  it('with no voice of either kind, nothing is spoken and nothing throws', async () => {
    nv.ready = false
    delete (window as any).speechSynthesis
    const view = await open()
    await ask(view, 'q')
    expect(nv.speak).not.toHaveBeenCalled()
  })

  it('closing the pane lets go of the natural voice', async () => {
    const view = await open()
    view.unmount()
    expect(nv.stop).toHaveBeenCalled()
    expect(nv.release).toHaveBeenCalledTimes(1)
  })
})
