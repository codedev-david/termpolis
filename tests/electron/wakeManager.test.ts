import { describe, it, expect, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { createWakeWord, frameOf, WAKE_BACKLOG_FRAMES, WAKE_MAX_FAILURES, WAKE_RETRY_MS, WAKE_STEADY_MS, type WakeWorkerHandle, type WakeWorkerMessage, type WakeState } from '../../src/main/wakeManager'

function handle() {
  let msg: (m: WakeWorkerMessage) => void = () => undefined
  let gone: () => void = () => undefined
  const h: WakeWorkerHandle = { post: vi.fn(), onMessage: (cb) => { msg = cb }, onGone: (cb) => { gone = cb }, terminate: vi.fn() }
  return { h, say: (m: WakeWorkerMessage) => msg(m), die: () => gone() }
}
const frame = (): Int16Array => new Int16Array(1280)

function rig(on = true) {
  const state = { on, now: 0 }
  const hs: ReturnType<typeof handle>[] = []
  const states: WakeState[] = []
  const spawn = vi.fn(() => { const x = handle(); hs.push(x); return x.h })
  const onDetected = vi.fn()
  const w = createWakeWord({ enabled: () => state.on, spawn, onDetected, onState: (s) => states.push(s), now: () => state.now })
  return { w, state, hs, states, spawn, onDetected }
}

describe('frameOf', () => {
  it('takes exactly 1280 Int16 samples, as a copy', () => {
    const f = frame(); f[0] = 5
    const g = frameOf(f)!
    expect(g).not.toBe(f); expect(g[0]).toBe(5)
  })
  it('takes the same bytes as another view or an ArrayBuffer', () => {
    expect(frameOf(new Uint8Array(2560))).toHaveLength(1280)
    expect(frameOf(new ArrayBuffer(2560))).toHaveLength(1280)
  })
  it('refuses anything else', () => {
    for (const x of [null, undefined, 'x', 5, {}, new Int16Array(10), new Uint8Array(10), new ArrayBuffer(10), []]) expect(frameOf(x)).toBeNull()
  })
})

describe('the wake gate', () => {
  it('with the setting off a frame is dropped: no worker is spawned, no model loaded', () => {
    const r = rig(false)
    for (let i = 0; i < 50; i++) expect(r.w.feed(frame())).toBe(false)
    expect(r.spawn).not.toHaveBeenCalled()
    expect(r.w.state()).toBe('off')
  })
  it('with the setting on, the first frame starts the worker and goes to it', () => {
    const r = rig()
    expect(r.w.feed(frame())).toBe(true)
    expect(r.spawn).toHaveBeenCalledTimes(1)
    expect(r.hs[0].h.post).toHaveBeenCalledTimes(1)
    expect(r.w.state()).toBe('starting')
    r.w.feed(frame())
    expect(r.spawn).toHaveBeenCalledTimes(1)
    r.hs[0].say({ type: 'ready' })
    expect(r.w.state()).toBe('listening')
    expect(r.states).toEqual(['starting', 'listening'])
  })
  it('turning the setting off mid-stream shuts the worker down on the next frame', () => {
    const r = rig()
    r.w.feed(frame())
    r.state.on = false
    expect(r.w.feed(frame())).toBe(false)
    expect(r.hs[0].h.terminate).toHaveBeenCalled()
    expect(r.w.state()).toBe('off')
    expect(r.hs[0].h.post).toHaveBeenCalledTimes(1)
  })
  it('a detection is passed on only while the setting is on', () => {
    const r = rig()
    r.w.feed(frame())
    r.hs[0].say({ type: 'detected', score: 0.9 })
    expect(r.onDetected).toHaveBeenCalledTimes(1)
    r.state.on = false
    r.hs[0].say({ type: 'detected', score: 0.9 })
    expect(r.onDetected).toHaveBeenCalledTimes(1)
  })
  it('a bad frame is dropped before any worker starts', () => {
    const r = rig()
    expect(r.w.feed(new Int16Array(7))).toBe(false)
    expect(r.spawn).not.toHaveBeenCalled()
  })
  it('a worker that cannot start, says it failed or goes away is started again after a wait, and works again', () => {
    const r = rig()
    r.spawn.mockReturnValueOnce(null)
    expect(r.w.feed(frame())).toBe(false)
    expect(r.w.state()).toBe('starting')
    r.state.now += WAKE_RETRY_MS - 1
    expect(r.w.feed(frame())).toBe(false)
    expect(r.spawn).toHaveBeenCalledTimes(1)
    r.state.now += 1
    expect(r.w.feed(frame())).toBe(true)
    r.hs[0].say({ type: 'failed' })
    expect(r.hs[0].h.terminate).toHaveBeenCalled()
    expect(r.w.feed(frame())).toBe(false)
    r.state.now += WAKE_RETRY_MS
    expect(r.w.feed(frame())).toBe(true)
    r.hs[1].say({ type: 'ready' })
    expect(r.w.state()).toBe('listening')
    expect(r.states).toEqual(['starting', 'listening'])
  })
  it('one that keeps failing is unavailable and stays quiet', () => {
    const r = rig()
    for (let i = 0; i < WAKE_MAX_FAILURES; i++) {
      expect(r.w.state()).not.toBe('unavailable')
      r.w.feed(frame())
      r.hs[i].say({ type: 'ready' })
      r.hs[i].die()
      r.state.now += WAKE_RETRY_MS
    }
    expect(r.w.state()).toBe('unavailable')
    expect(r.w.feed(frame())).toBe(false)
    expect(r.spawn).toHaveBeenCalledTimes(WAKE_MAX_FAILURES)
    r.w.stop()
    expect(r.w.state()).toBe('unavailable')
  })
  it('one that ran well for a while starts the count again', () => {
    const r = rig()
    for (let i = 0; i < WAKE_MAX_FAILURES * 3; i++) {
      r.w.feed(frame())
      r.state.now += WAKE_STEADY_MS
      r.hs[i].die()
      r.state.now += WAKE_RETRY_MS
    }
    expect(r.w.state()).toBe('starting')
  })
  it('the setting turned off during the wait is off, not starting', () => {
    const r = rig()
    r.w.feed(frame()); r.hs[0].die()
    r.state.on = false
    r.w.feed(frame())
    expect(r.w.state()).toBe('off')
  })
  it('the old worker\'s words after a stop are ignored', () => {
    const q = rig()
    q.w.feed(frame()); q.w.stop()
    q.hs[0].say({ type: 'ready' }); q.hs[0].die()
    expect(q.w.state()).toBe('off')
  })
  it('stop() ends the worker and a later frame starts a new one; a terminate that throws is ignored', () => {
    const r = rig()
    r.w.feed(frame())
    ;(r.hs[0].h.terminate as ReturnType<typeof vi.fn>).mockImplementation(() => { throw new Error('gone') })
    expect(() => r.w.stop()).not.toThrow()
    r.w.stop()
    r.w.feed(frame())
    expect(r.spawn).toHaveBeenCalledTimes(2)
  })
  it('works with no state listener', () => {
    const w = createWakeWord({ enabled: () => true, spawn: () => handle().h, onDetected: () => undefined })
    expect(w.feed(frame())).toBe(true)
  })
})

describe('a detector slower than the microphone', () => {
  const feed = (r: ReturnType<typeof rig>, n: number): number => { let took = 0; for (let i = 0; i < n; i++) if (r.w.feed(frame())) took++; return took }

  it('never holds more than WAKE_BACKLOG_FRAMES, however long it is stalled', () => {
    const r = rig()
    expect(feed(r, WAKE_BACKLOG_FRAMES * 40)).toBe(WAKE_BACKLOG_FRAMES)
    expect(r.hs[0].h.post).toHaveBeenCalledTimes(WAKE_BACKLOG_FRAMES)
    expect(r.spawn).toHaveBeenCalledTimes(1)
  })
  it('once full it catches up first, then hears an unbroken stretch again', () => {
    const r = rig()
    feed(r, WAKE_BACKLOG_FRAMES + 5)
    for (let i = 1; i < WAKE_BACKLOG_FRAMES; i++) r.hs[0].say({ type: 'done' })
    expect(r.w.feed(frame())).toBe(false)
    r.hs[0].say({ type: 'done' })
    expect(feed(r, 10)).toBe(10)
  })
  it('one that keeps up drops nothing', () => {
    const r = rig()
    for (let i = 0; i < WAKE_BACKLOG_FRAMES * 4; i++) { expect(r.w.feed(frame())).toBe(true); r.hs[0].say({ type: 'done' }) }
  })
  it('a new worker starts with nothing waiting', () => {
    const r = rig()
    feed(r, WAKE_BACKLOG_FRAMES + 1)
    r.w.stop()
    expect(r.w.feed(frame())).toBe(true)
    expect(r.spawn).toHaveBeenCalledTimes(2)
  })
})

describe('privacy: nothing is written', () => {
  it('no wake-word source file touches the disk, the network, storage or a recorder', () => {
    const mainFiles = ['wakeIpc', 'wakeManager', 'wakePipeline', 'wakeWorker', 'screenLock'].map((n) => path.resolve(__dirname, `../../src/main/${n}.ts`))
    const dirs = [path.resolve(__dirname, '../../src/renderer/src/lib/convo')]
    const banned = /writeFile|appendFile|createWriteStream|fs\.write|MediaRecorder|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|net\.request|createWriteStream/
    const files = [...mainFiles, ...dirs.flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.ts')).map((f) => path.join(d, f)))]
    expect(files.length).toBeGreaterThan(10)
    for (const f of files) {
      const code = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
      expect(banned.test(code), f).toBe(false)
    }
  })
})
