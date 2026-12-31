// The conversation inside the ask bar: Talk, the end of a question heard by silence, the answer read aloud by the
// conversation, a typed question during it, Esc, the window being hidden, and "Hey Lumo" starting it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react'
import { minimal } from './helpers'
import { createHandController, type HandControllerDeps, type WorkerLike } from '../../../src/renderer/src/lib/hand/handController'
import type { GestureEvent, Recognizer, RecognizerState } from '../../../src/renderer/src/lib/hand/recognizer'

const vm = vi.hoisted(() => ({
  status: 'idle' as string,
  sink: null as ((t: string) => void) | null,
  start: vi.fn(), stop: vi.fn(), cancel: vi.fn(),
}))
vi.mock('../../../src/renderer/src/hooks/useVoiceInput', () => ({
  useVoiceInput: (...args: unknown[]) => {
    vm.sink = (args[2] as { onTranscript: (t: string) => void }).onTranscript
    return { status: vm.status, errorMsg: null, toggle: vi.fn(), start: vm.start, stop: vm.stop, cancel: vm.cancel, notice: null }
  }
}))
const mon = vi.hoisted(() => ({ onLevel: null as null | ((l: number) => void), stops: 0 }))
vi.mock('../../../src/renderer/src/lib/convo/levelMonitor', () => ({
  createLevelMonitor: () => ({ start: (a: (l: number) => void) => { mon.onLevel = a }, stop: () => { mon.stops++ } })
}))
const say = vi.hoisted(() => ({ spoken: [] as string[], stops: 0 }))
vi.mock('../../../src/renderer/src/lib/convo/voiceAdapter', async (orig) => ({
  ...(await orig<object>()),
  createSpeechVoice: () => ({ speak: (t: string) => { say.spoken.push(t) }, stop: () => { say.stops++ }, onSpeakingChange: () => () => undefined })
}))
const wake = vi.hoisted(() => ({ opens: 0, closes: 0 }))
vi.mock('../../../src/renderer/src/lib/convo/wakeCapture', () => ({
  createWakeCapture: () => ({ open: () => { wake.opens++; return Promise.resolve(true) }, close: () => { wake.closes++ }, isOpen: () => true })
}))
import { WorldAsk } from '../../../src/renderer/src/components/World/WorldAsk'
import type { AskRequest, AskResult } from '../../../src/shared/world/types'

const okRes = (askId: string, text: string) => ({
  success: true as const,
  data: { askId, ok: true, answer: { text, sentences: [{ text, actions: [0], sep: '' }], actions: [{ type: 'reset' }], evidence: [], dropped: 0, unsupported: [], uncited: false }, summary: 's', cited: {} } as AskResult
})
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) })
const voice = { supported: true, listening: false, toggle: vi.fn(), start: vi.fn(), stop: vi.fn() }
const viewer = (sel: string[] = ['b1']) => ({ getSelection: vi.fn(() => sel), cameraRegion: vi.fn(() => sel), play: vi.fn(async () => undefined), cancelActions: vi.fn(), apply: vi.fn(async () => undefined) })

function speakThenFallSilent(): void {
  let t = 5000
  // The capture is turning what it heard into text by the time the silence ends the question.
  vm.status = 'transcribing'
  const spy = vi.spyOn(performance, 'now')
  for (let i = 0; i < 15; i++) { t += 30; spy.mockReturnValue(t); act(() => mon.onLevel?.(0.8)) }
  for (let i = 0; i < 40; i++) { t += 30; spy.mockReturnValue(t); act(() => mon.onLevel?.(0)) }
  spy.mockRestore()
}

let ask: ReturnType<typeof vi.fn>
let shown: ((v: boolean) => void) | null
const shownCbs = new Set<(v: boolean) => void>()
let detected: (() => void) | null
let wakeOn: boolean
beforeEach(() => {
  vm.status = 'idle'; vm.sink = null
  vm.start.mockClear(); vm.stop.mockClear(); vm.cancel.mockClear()
  mon.onLevel = null; mon.stops = 0; say.spoken = []; say.stops = 0; wake.opens = 0; wake.closes = 0
  shownCbs.clear(); shown = (v) => shownCbs.forEach((f) => f(v)); detected = null; wakeOn = false
  ask = vi.fn(async (req: AskRequest) => okRes(req.askId, 'It is the auth service.'))
  ;(window as any).termpolis = {
    worldAsk: ask, worldAskCancel: vi.fn(async () => ({ success: true, data: true })),
    worldSettingsGet: vi.fn(async () => ({ success: true, data: { worldWakeWord: wakeOn, worldSpeakAnswers: false } })),
    wakeFrame: vi.fn(), wakeStop: vi.fn(),
    onWakeDetected: (cb: () => void) => { detected = cb; return () => { detected = null } },
  }
  ;(window as any).windowControls = { onShown: (cb: (v: boolean) => void) => { shownCbs.add(cb); return () => { shownCbs.delete(cb) } } }
})
afterEach(() => { cleanup(); delete (window as any).termpolis; delete (window as any).windowControls })

const renderAsk = async (v = viewer(), extra: Record<string, unknown> = {}) => {
  const link = { onEscape: vi.fn(), setBusy: vi.fn() }
  const r = render(<WorldAsk viewer={v as never} doc={minimal()} root="r" voice={voice} link={link as never} {...extra} />)
  await settle()
  return { ...r, link, v, esc: (): boolean => (link.onEscape.mock.calls.at(-1)![0] as () => boolean)() }
}
const talk = () => screen.getByTestId('world-ask-talk')

describe('WorldAsk conversation', () => {
  it('has a Talk button that starts a hands-free conversation with a visible state and a Stop', async () => {
    await renderAsk()
    expect(talk()).toHaveAttribute('aria-label', 'Talk with Lumopolis')
    fireEvent.click(talk())
    expect(screen.getByTestId('convo-state')).toHaveAttribute('data-phase', 'listening')
    expect(vm.start).toHaveBeenCalledTimes(1)
    expect(talk()).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(screen.getByTestId('convo-bar')).getByRole('button', { name: 'Stop the conversation' }))
    expect(screen.queryByTestId('convo-state')).toBeNull()
    expect(vm.cancel).toHaveBeenCalled()
  })
  it('no Talk button when voice is unsupported', async () => {
    await renderAsk(viewer(), { voice: { ...voice, supported: false } })
    expect(screen.queryByTestId('world-ask-talk')).toBeNull()
  })
  it('end of the question by silence, the answer asked through the ask flow and read aloud by the conversation, then it listens on', async () => {
    await renderAsk()
    fireEvent.click(talk())
    speakThenFallSilent()
    expect(screen.getByTestId('convo-state')).toHaveAttribute('data-phase', 'thinking')
    expect(vm.stop).toHaveBeenCalledTimes(1)
    await act(async () => { vm.sink?.('what is auth') })
    await settle()
    expect(ask.mock.calls[0][0]).toMatchObject({ question: 'what is auth', selection: ['b1'] })
    expect(say.spoken).toEqual(['It is the auth service.'])
  })
  it('"what is this?" with a selection asks about the selected building', async () => {
    await renderAsk(viewer(['b1']))
    fireEvent.click(talk())
    speakThenFallSilent()
    await act(async () => { vm.sink?.('what is this') })
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[0][0].selection).toEqual(['b1'])
  })
  it('"what is this?" is about the part a hand pinched: the pinch is the click the map selects with', async () => {
    // The map: a canvas whose click picks the part under it, as the viewer's own click handler does; getSelection says what it picked.
    const canvas = document.createElement('canvas')
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect
    let picked: string[] = []
    canvas.addEventListener('click', (e) => { picked = e.clientX === 100 && e.clientY === 25 ? ['b-pinched'] : ['b-elsewhere'] })
    const worker = { postMessage: vi.fn((m: { type: string }) => { if (m.type === 'init') queueMicrotask(() => worker.onmessage?.({ data: { type: 'ready', delegate: 'CPU' } })) }), terminate: vi.fn(), onmessage: null, onerror: null } as unknown as WorkerLike
    const pinch = { events: [{ type: 'select', x: 0.5, y: 0.25 } as GestureEvent], state: { paused: false, exploded: false, op: null, cursor: null, dwell: 0, hands: [] } as unknown as RecognizerState }
    const deps: HandControllerDeps = {
      grant: async () => ({ ok: true as const }),
      getStream: async () => ({ getTracks: () => [{ stop: vi.fn() }] }),
      makeWorker: () => worker,
      makeVideo: () => ({ srcObject: null, readyState: 4, currentTime: 0, videoWidth: 640, videoHeight: 480, play: async () => undefined, pause: vi.fn() }),
      toBitmap: async () => ({ close: vi.fn() }),
      nextFrame: () => () => undefined,
      now: () => 1000,
      move: vi.fn(), reset: vi.fn(),
      canvas: () => canvas,
      recognizer: { update: () => pinch, reset: vi.fn(), config: {}, setExploded: vi.fn() } as unknown as Recognizer,
      onUi: vi.fn(),
    }
    const hand = createHandController(deps)
    await hand.start()
    worker.onmessage?.({ data: { type: 'hands', t: 5, hands: [], ms: 12 } })
    hand.stop()
    expect(picked).toEqual(['b-pinched'])
    await renderAsk({ ...viewer(), getSelection: vi.fn(() => picked) } as never)
    fireEvent.click(talk())
    speakThenFallSilent()
    await act(async () => { vm.sink?.('what is this') })
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[0][0].selection).toEqual(['b-pinched'])
  })
  it('"what is this?" with nothing selected asks the person to point first and sends nothing', async () => {
    await renderAsk(viewer([]))
    fireEvent.click(talk())
    speakThenFallSilent()
    await act(async () => { vm.sink?.('what is this') })
    await settle()
    expect(ask).not.toHaveBeenCalled()
    expect(say.spoken.length).toBe(1)
  })
  it('a typed question during a conversation is that conversation\'s next question', async () => {
    await renderAsk()
    fireEvent.click(talk())
    const input = screen.getByPlaceholderText('Ask about this project…') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'what is auth' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(say.spoken).toEqual(['It is the auth service.'])
    expect(input.value).toBe('')
  })
  it('nothing heard: the conversation says so in words', async () => {
    const { rerender, link } = await renderAsk()
    fireEvent.click(talk())
    speakThenFallSilent()
    expect(screen.getByTestId('convo-state')).toHaveAttribute('data-phase', 'thinking')
    vm.status = 'idle'
    rerender(<WorldAsk viewer={viewer() as never} doc={minimal()} root="r" voice={voice} link={link as never} />)
    await settle()
    expect(ask).not.toHaveBeenCalled()
    expect(screen.getByTestId('convo-notice')).toHaveTextContent(/didn't catch/)
  })
  it('Esc ends the conversation and closes its microphone', async () => {
    const { esc } = await renderAsk()
    fireEvent.click(talk())
    let used = false
    act(() => { used = esc() })
    expect(used).toBe(true)
    expect(screen.queryByTestId('convo-state')).toBeNull()
    expect(mon.stops).toBeGreaterThan(0)
  })
  it('the window being hidden ends it', async () => {
    await renderAsk()
    fireEvent.click(talk())
    act(() => shown?.(true))
    expect(screen.getByTestId('convo-state')).toBeInTheDocument()
    act(() => shown?.(false))
    expect(screen.queryByTestId('convo-state')).toBeNull()
  })
  it('the page being hidden ends it', async () => {
    await renderAsk()
    fireEvent.click(talk())
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    expect(screen.queryByTestId('convo-state')).toBeNull()
  })
  it('the pane giving way to Settings ends it, and closes the wake microphone until the pane is back', async () => {
    wakeOn = true
    const v = viewer()
    const { rerender, link } = await renderAsk(v)
    expect(wake.opens).toBe(1)
    const at = (hidden: boolean) => rerender(<WorldAsk viewer={v as never} doc={minimal()} root="r" voice={voice} link={link as never} hidden={hidden} />)
    fireEvent.click(talk())
    expect(screen.getByTestId('convo-state')).toBeInTheDocument()
    at(true)
    await settle()
    expect(screen.queryByTestId('convo-state')).toBeNull()
    expect(screen.queryByTestId('wake-light')).toBeNull()
    expect(wake.opens).toBe(1)
    at(false)
    await settle()
    expect(wake.opens).toBe(2)
    expect(screen.getByTestId('wake-light')).toBeInTheDocument()
  })
  it('the world being busy follows the conversation', async () => {
    const { link } = await renderAsk()
    fireEvent.click(talk())
    expect(link.setBusy.mock.calls.at(-1)![0]).toBe(true)
  })
  it('Talk pressed again while a conversation runs ends it', async () => {
    await renderAsk()
    fireEvent.click(talk())
    expect(screen.getByTestId('convo-state')).toBeInTheDocument()
    fireEvent.click(talk())
    expect(screen.queryByTestId('convo-state')).toBeNull()
  })
  it('a typed question too long to ask is refused in words', async () => {
    await renderAsk()
    fireEvent.click(talk())
    const input = screen.getByPlaceholderText('Ask about this project…') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'x'.repeat(4001) } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    expect(ask).not.toHaveBeenCalled()
    expect(screen.getByTestId('convo-notice')).toBeInTheDocument()
  })
  it('a map that cannot say what is selected is the same as nothing selected', async () => {
    const v = viewer(); delete (v as { getSelection?: unknown }).getSelection
    await renderAsk(v)
    fireEvent.click(talk())
    speakThenFallSilent()
    await act(async () => { vm.sink?.('what is this') })
    await settle()
    expect(ask).not.toHaveBeenCalled()
    expect(say.spoken.length).toBe(1)
  })
  it('a question that fails to answer is told so in words and the conversation goes on', async () => {
    ask.mockImplementationOnce(async () => ({ success: false, error: 'offline' }))
    await renderAsk()
    fireEvent.click(talk())
    const input = screen.getByPlaceholderText('Ask about this project…') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'what is auth' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('convo-notice')).toBeInTheDocument()
  })
  it('with Speak answers on, an answer the conversation reads is not read a second time', async () => {
    ;(window as any).termpolis.worldSettingsGet = vi.fn(async () => ({ success: true, data: { worldWakeWord: false, worldSpeakAnswers: true } }))
    await renderAsk()
    fireEvent.click(talk())
    const input = screen.getByPlaceholderText('Ask about this project…') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'what is auth' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    expect(say.spoken).toEqual(['It is the auth service.'])
  })
  it('Hey Lumo: with the setting off the wake microphone is never opened and no light shows', async () => {
    await renderAsk()
    expect(wake.opens).toBe(0)
    expect(screen.queryByTestId('wake-light')).toBeNull()
  })
  it('Hey Lumo: with the setting on the light shows, and hearing it starts a conversation', async () => {
    wakeOn = true
    await renderAsk()
    await settle()
    expect(wake.opens).toBe(1)
    expect(screen.getByTestId('wake-light')).toHaveTextContent('Listening for Hey Lumo')
    act(() => detected?.())
    await settle()
    expect(screen.getByTestId('convo-state')).toHaveAttribute('data-phase', 'listening')
    // The wake microphone closes while the conversation has its own.
    expect(wake.closes).toBeGreaterThan(0)
    expect(screen.queryByTestId('wake-light')).toBeNull()
  })
  it.each(['hears nothing', 'is stopped'])('a typed question is still answered when "Hey Lumo" starts a conversation meanwhile that %s', async (how) => {
    wakeOn = true
    let land: (r: unknown) => void = () => undefined
    ask = vi.fn(() => new Promise((r) => { land = r }))
    ;(window as any).termpolis.worldAsk = ask
    await renderAsk()
    const input = screen.getByPlaceholderText('Ask about this project…') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'what is auth' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    act(() => detected?.())
    await settle()
    expect(screen.getByTestId('convo-state')).toHaveAttribute('data-phase', 'listening')
    if (how === 'hears nothing') {
      const spy = vi.spyOn(performance, 'now')
      for (let t = 5000; t < 15000; t += 100) { spy.mockReturnValue(t); act(() => mon.onLevel?.(0)) }
      spy.mockRestore()
    } else {
      fireEvent.click(within(screen.getByTestId('convo-bar')).getByRole('button', { name: 'Stop the conversation' }))
    }
    expect(screen.queryByTestId('convo-state')).toBeNull()
    expect((window as any).termpolis.worldAskCancel).not.toHaveBeenCalled()
    expect(screen.getByTestId('world-ask-thinking')).toBeInTheDocument()
    await act(async () => { land(okRes((ask.mock.calls[0][0] as AskRequest).askId, 'It is the auth service.')) })
    await settle()
    expect(screen.queryByTestId('world-ask-thinking')).toBeNull()
    expect(screen.getAllByText(/It is the auth service\./).length).toBeGreaterThan(0)
  })
  it('a question the conversation itself asked is put away when it is stopped', async () => {
    ask = vi.fn(() => new Promise(() => undefined))
    ;(window as any).termpolis.worldAsk = ask
    await renderAsk()
    fireEvent.click(talk())
    speakThenFallSilent()
    await act(async () => { vm.sink?.('what is auth') })
    await settle()
    fireEvent.click(within(screen.getByTestId('convo-bar')).getByRole('button', { name: 'Stop the conversation' }))
    expect((window as any).termpolis.worldAskCancel).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('world-ask-thinking')).toBeNull()
  })
  it('a viewer-less bar never opens the wake microphone', async () => {
    wakeOn = true
    render(<WorldAsk viewer={null} root="r" voice={voice} />)
    await settle()
    expect(wake.opens).toBe(0)
  })
})
