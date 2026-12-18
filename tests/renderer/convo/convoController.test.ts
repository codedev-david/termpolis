import { describe, it, expect, vi } from 'vitest'
import { createConvo, DIDNT_CATCH, ANSWER_FAILED, MIC_FAILED, type ConvoPorts, type Brain } from '../../../src/renderer/src/lib/convo/convoController'
import { BARGE_IN_BUDGET_MS, BARGE_IN_FRAME_MS } from '../../../src/renderer/src/lib/convo/bargeIn'
import { POINT_FIRST } from '../../../src/renderer/src/lib/convo/resolveDeictic'
import type { Voice } from '../../../src/renderer/src/lib/convo/voiceAdapter'
import type { ConvoPhase } from '../../../src/renderer/src/lib/convo/convoMachine'
import type { WorldDoc } from '../../../src/shared/world/types'

/** A made-up world to talk in: a fake clock, a fake voice that records when it was stopped, a brain we answer by hand. */
function rig(over: Partial<ConvoPorts> = {}, voiceSpeaks = true) {
  let clock = 0
  const timers: { fn: () => void; at: number; id: number }[] = []
  let nid = 0
  const speakers = new Set<(s: boolean) => void>()
  let speaking = false
  const log: string[] = []
  const stoppedAt: number[] = []
  const voice: Voice = {
    speak: vi.fn((t: string) => { log.push('speak:' + t); if (voiceSpeaks) { speaking = true; speakers.forEach((c) => c(true)) } }),
    stop: vi.fn(() => { stoppedAt.push(clock); if (speaking) { speaking = false; speakers.forEach((c) => c(false)) } }),
    onSpeakingChange: (cb) => { speakers.add(cb); return () => speakers.delete(cb) }
  }
  const pending: { q: string; ctx: { selection: string[] }; ok: (a: { text: string }) => void; no: () => void }[] = []
  const brain: Brain = {
    answer: vi.fn((q, ctx) => new Promise((ok, no) => { pending.push({ q, ctx, ok, no }) })),
    cancel: vi.fn()
  }
  let onLevel: (l: number) => void = () => undefined
  let onErr: (m: string) => void = () => undefined
  const monitor = { start: vi.fn((l, e) => { onLevel = l; onErr = e }), stop: vi.fn() }
  const capture = { start: vi.fn(), stop: vi.fn(), cancel: vi.fn() }
  const phases: ConvoPhase[] = []
  const notices: (string | null)[] = []
  const ports: ConvoPorts = {
    voice, brain, capture, monitor,
    selection: () => [], doc: () => null,
    now: () => clock,
    setTimer: (fn, ms) => { const t = { fn, at: clock + ms, id: ++nid }; timers.push(t); return t.id },
    clearTimer: (h) => { const i = timers.findIndex((t) => t.id === h); if (i >= 0) timers.splice(i, 1) },
    onPhase: (p) => phases.push(p),
    onNotice: (t) => notices.push(t),
    ...over
  }
  const convo = createConvo(ports)
  /** Feeds a level every 30 ms for `ms` of the made-up clock. */
  const levels = (level: number, ms: number): void => {
    for (let t = 0; t < ms; t += 30) { clock += 30; fire(); onLevel(level) }
  }
  const fire = (): void => { for (const t of [...timers]) if (t.at <= clock) { timers.splice(timers.indexOf(t), 1); t.fn() } }
  const advance = (ms: number): void => { clock += ms; fire() }
  const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  return { convo, voice, brain, monitor, capture, phases, notices, pending, levels, advance, flush, log, stoppedAt, speakers, now: () => clock, fireErr: (m: string) => onErr(m), setClock: (n: number) => { clock = n }, timers: () => timers.length }
}

/** Starts, speaks a question, and lets the end-of-turn detector end it. */
function ask(r: ReturnType<typeof rig>, text = 'what is auth'): void {
  r.convo.start()
  r.levels(0.01, 100)
  r.levels(0.9, 1000)
  r.levels(0.01, 1200)
  r.convo.heard(text)
}

describe('convo, by voice', () => {
  it('starts: mic open, phase listening, capture started, nothing else', () => {
    const r = rig()
    r.convo.start()
    expect(r.convo.phase()).toBe('listening')
    expect(r.monitor.start).toHaveBeenCalledTimes(1)
    expect(r.capture.start).toHaveBeenCalledTimes(1)
    expect(r.phases).toEqual(['listening'])
    r.convo.start()
    expect(r.monitor.start).toHaveBeenCalledTimes(1)
  })

  it('the person stops talking: the turn ends by itself, with no button, then the answer is read and it listens again', async () => {
    const r = rig()
    ask(r)
    expect(r.convo.phase()).toBe('thinking')
    expect(r.capture.stop).toHaveBeenCalledTimes(1)
    expect(r.brain.answer).toHaveBeenCalledWith('what is auth', { selection: [] })
    r.pending[0].ok({ text: 'It is the auth service.' })
    await r.flush()
    expect(r.convo.phase()).toBe('speaking')
    expect(r.log).toEqual(['speak:It is the auth service.'])
    // The reading ends by itself: hands-free, so it listens again.
    r.voice.stop()
    expect(r.convo.phase()).toBe('listening')
    expect(r.capture.start).toHaveBeenCalledTimes(2)
    expect(r.monitor.stop).not.toHaveBeenCalled()
  })

  it('nobody speaks: it gives up on its own and closes the mic', () => {
    const r = rig()
    r.convo.start()
    r.levels(0.01, 9000)
    expect(r.convo.phase()).toBe('idle')
    expect(r.monitor.stop).toHaveBeenCalled()
    expect(r.capture.cancel).toHaveBeenCalled()
  })

  it('the listening timer is a backstop when no levels arrive', () => {
    const r = rig()
    r.convo.start()
    r.advance(70000)
    expect(r.convo.phase()).toBe('idle')
  })

  it('nothing usable heard: says so and goes idle; a quiet failure says nothing', () => {
    const a = rig()
    ask(a, '   ')
    expect(a.convo.phase()).toBe('idle')
    expect(a.notices).toContain(DIDNT_CATCH)
    const b = rig()
    b.convo.start(); b.levels(0.9, 1000); b.levels(0.01, 1200)
    b.convo.heard(null, true)
    expect(b.convo.phase()).toBe('idle')
    expect(b.notices).not.toContain(DIDNT_CATCH)
  })

  it('heard() outside a thinking turn waiting for text does nothing', () => {
    const r = rig()
    r.convo.heard('hello')
    expect(r.brain.answer).not.toHaveBeenCalled()
    ask(r)
    r.convo.heard('again')
    expect(r.brain.answer).toHaveBeenCalledTimes(1)
  })

  it('a failed answer says so and goes idle', async () => {
    const r = rig()
    ask(r)
    r.pending[0].no()
    await r.flush()
    expect(r.convo.phase()).toBe('idle')
    expect(r.notices).toContain(ANSWER_FAILED)
    expect(r.monitor.stop).toHaveBeenCalled()
  })

  it('an answer with no voice to read it ends the turn in idle', async () => {
    const r = rig({}, false)
    ask(r)
    r.pending[0].ok({ text: 'Shown only.' })
    await r.flush()
    expect(r.convo.phase()).toBe('idle')
  })

  it('the mic failing to open ends the conversation with a plain sentence', () => {
    const r = rig()
    r.convo.start()
    r.fireErr('denied')
    expect(r.convo.phase()).toBe('idle')
    expect(r.notices).toContain(MIC_FAILED)
  })

  it('an answer that arrives after the off switch is dropped', async () => {
    const r = rig()
    ask(r)
    r.convo.stop()
    expect(r.convo.phase()).toBe('idle')
    r.pending[0].ok({ text: 'late' })
    await r.flush()
    expect(r.voice.speak).not.toHaveBeenCalled()
    expect(r.convo.phase()).toBe('idle')
    expect(r.brain.cancel).toHaveBeenCalled()
  })

  it('a failure that arrives after the off switch changes nothing', async () => {
    const r = rig()
    ask(r)
    r.convo.stop()
    r.pending[0].no()
    await r.flush()
    expect(r.notices).not.toContain(ANSWER_FAILED)
  })

  it('thinking too long times out', () => {
    const r = rig()
    ask(r)
    r.advance(121000)
    expect(r.convo.phase()).toBe('idle')
  })
})

describe('barge-in', () => {
  async function speaking() {
    const r = rig()
    ask(r)
    r.pending[0].ok({ text: 'A long answer that goes on.' })
    await r.flush()
    expect(r.convo.phase()).toBe('speaking')
    return r
  }

  it('speech stops within 150 ms of the person talking, and the next question is taken', async () => {
    const r = await speaking()
    r.levels(0.01, 300)
    const first = r.now() + BARGE_IN_FRAME_MS
    r.levels(0.9, 150)
    expect(r.convo.phase()).toBe('listening')
    expect(r.stoppedAt.length).toBeGreaterThan(0)
    // The first loud frame is at `first`; speech must have stopped no later than first + budget.
    expect(r.stoppedAt[0] - first).toBeLessThanOrEqual(BARGE_IN_BUDGET_MS - BARGE_IN_FRAME_MS)
    expect(r.capture.start).toHaveBeenCalledTimes(2)
    // And the new question is taken.
    r.levels(0.9, 600); r.levels(0.01, 1200)
    expect(r.convo.phase()).toBe('thinking')
    r.convo.heard('and what about billing')
    expect(r.brain.answer).toHaveBeenLastCalledWith('and what about billing', { selection: [] })
  })

  it('the room\'s own noise or a single click does not interrupt', async () => {
    const r = await speaking()
    r.levels(0.3, 600)
    r.levels(0.9, 30)
    r.levels(0.01, 300)
    expect(r.convo.phase()).toBe('speaking')
    expect(r.voice.stop).not.toHaveBeenCalled()
  })

  it('talking over the wait drops the old question and listens', async () => {
    const r = rig()
    ask(r)
    expect(r.convo.phase()).toBe('thinking')
    // the monitor is still open while thinking, but levels only matter in listening/speaking: a typed question or barge via send
    r.convo.typed('new one')
    expect(r.brain.cancel).toHaveBeenCalled()
    expect(r.brain.answer).toHaveBeenCalledTimes(2)
    r.pending[0].ok({ text: 'old answer' })
    r.pending[1].ok({ text: 'new answer' })
    await r.flush()
    expect(r.log).toEqual(['speak:new answer'])
  })

  it('a new reading over a typed question during speech stops the old one', async () => {
    const r = await speaking()
    r.convo.typed('actually, billing?')
    expect(r.voice.stop).toHaveBeenCalled()
    expect(r.convo.phase()).toBe('thinking')
  })

  it('a reading that never ends is cut off by the speaking timeout', async () => {
    const r = await speaking()
    r.advance(301000)
    expect(r.convo.phase()).toBe('idle')
    expect(r.voice.stop).toHaveBeenCalled()
  })
})

describe('convo, by typing', () => {
  it('a typed question never opens the mic and ends in idle', async () => {
    const r = rig()
    r.convo.typed('what is auth')
    expect(r.convo.phase()).toBe('thinking')
    expect(r.monitor.start).not.toHaveBeenCalled()
    expect(r.capture.start).not.toHaveBeenCalled()
    r.pending[0].ok({ text: 'Auth.' })
    await r.flush()
    expect(r.convo.phase()).toBe('speaking')
    r.voice.stop()
    expect(r.convo.phase()).toBe('idle')
    expect(r.monitor.start).not.toHaveBeenCalled()
  })
  it('blank text is ignored', () => {
    const r = rig()
    r.convo.typed('   ')
    expect(r.convo.phase()).toBe('idle')
    expect(r.brain.answer).not.toHaveBeenCalled()
  })
  it('typing while listening takes over from the voice question', () => {
    const r = rig()
    r.convo.start()
    r.convo.typed('typed instead')
    expect(r.capture.cancel).toHaveBeenCalled()
    expect(r.brain.answer).toHaveBeenCalledWith('typed instead', { selection: [] })
  })
})

describe('point and ask', () => {
  const doc = { buildings: [{ id: 'b1', name: 'Auth service' }], externals: [], districts: [], edges: [] } as unknown as WorldDoc
  it('"what is this?" resolves to the selected building', async () => {
    const r = rig({ selection: () => ['b1'], doc: () => doc })
    ask(r, 'What is this?')
    expect(r.brain.answer).toHaveBeenCalledWith('What is "Auth service"?', { selection: ['b1'] })
  })
  it('with nothing selected it says to point first and does not ask the brain', async () => {
    const r = rig()
    ask(r, 'What is this?')
    await r.flush()
    expect(r.brain.answer).not.toHaveBeenCalled()
    expect(r.log).toEqual(['speak:' + POINT_FIRST])
  })
})

describe('off switch and dispose', () => {
  it('stop closes everything and clears the notice', () => {
    const r = rig()
    r.convo.start()
    r.convo.stop()
    expect(r.convo.phase()).toBe('idle')
    expect(r.monitor.stop).toHaveBeenCalled()
    expect(r.notices[r.notices.length - 1]).toBeNull()
    expect(r.timers()).toBe(0)
  })
  it('stop when already idle is harmless', () => {
    const r = rig()
    r.convo.stop()
    expect(r.convo.phase()).toBe('idle')
  })
  it('dispose stops a running conversation, then ignores everything', () => {
    const r = rig()
    r.convo.start()
    r.convo.dispose()
    expect(r.monitor.stop).toHaveBeenCalled()
    r.convo.start()
    expect(r.convo.phase()).toBe('idle')
    r.convo.dispose()
    expect(r.speakers.size).toBe(0)
  })
  it('dispose when idle only unsubscribes', () => {
    const r = rig()
    r.convo.dispose()
    expect(r.speakers.size).toBe(0)
    expect(r.monitor.stop).not.toHaveBeenCalled()
  })
})
