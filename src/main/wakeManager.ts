// The "Hey Lumo" gate in main: the one place that decides whether a frame of microphone audio is looked at at all.
//
//   * The setting is read on EVERY frame. With it off, a frame is dropped before anything else: the worker is never
//     started, the models are never loaded, and a running worker is shut down.
//   * A frame is exactly 80 ms of 16 kHz audio. It goes to the worker and is gone; this file never keeps one, and
//     nothing in the wake-word code writes audio anywhere (tests assert it).
//   * The worker answers each frame ('done'). When it falls behind the microphone (a busy computer) at most two seconds
//     wait for it: more is dropped until it has caught up, so nothing piles up and "Hey Lumo" is never heard late.
//   * The worker says when it has heard the phrase, or that it cannot run (a model missing): both are passed on.

import { WAKE_FRAME_SAMPLES } from './wakePipeline'

/** What a worker says back. */
export type WakeWorkerMessage = { type: 'detected'; score: number } | { type: 'failed' } | { type: 'ready' } | { type: 'done' }

/** The most frames that may wait for the detector (80 ms each: two seconds). */
export const WAKE_BACKLOG_FRAMES = 25

export interface WakeWorkerHandle {
  /** One 80 ms frame; the handle owns the array from here on. */
  post(frame: Int16Array): void
  onMessage(cb: (m: WakeWorkerMessage) => void): void
  /** The worker is gone (an error or an exit), not told to stop. */
  onGone(cb: () => void): void
  terminate(): void
}

export type WakeState = 'off' | 'starting' | 'listening' | 'unavailable'

export interface WakeWordDeps {
  /** The Lumopolis "Hey Lumo" setting, read fresh each time. */
  enabled: () => boolean
  /** Starts the worker; null when it cannot be started. */
  spawn: () => WakeWorkerHandle | null
  onDetected: () => void
  onState?: (s: WakeState) => void
}

export interface WakeWord {
  /** One frame from the renderer. Returns true when it was passed on to the detector, false when dropped. */
  feed(frame: unknown): boolean
  /** The mic closed (or the setting went off): the detector forgets what it heard and the worker stops. */
  stop(): void
  state(): WakeState
}

/** The frame as Int16 samples, or null when it is not exactly one 80 ms frame. Copied: the sender's array is not kept. */
export function frameOf(raw: unknown): Int16Array | null {
  if (raw instanceof Int16Array) return raw.length === WAKE_FRAME_SAMPLES ? raw.slice() : null
  if (ArrayBuffer.isView(raw) && raw.byteLength === WAKE_FRAME_SAMPLES * 2) {
    return new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
  }
  if (raw instanceof ArrayBuffer && raw.byteLength === WAKE_FRAME_SAMPLES * 2) return new Int16Array(raw.slice(0))
  return null
}

export function createWakeWord(d: WakeWordDeps): WakeWord {
  let worker: WakeWorkerHandle | null = null
  let state: WakeState = 'off'
  let waiting = 0
  let full = false
  const set = (s: WakeState): void => {
    if (s === state) return
    state = s
    d.onState?.(s)
  }
  const stop = (): void => {
    const w = worker
    worker = null
    if (w) { try { w.terminate() } catch { /* already gone */ } }
    if (state !== 'unavailable') set('off')
  }
  return {
    feed(raw) {
      if (!d.enabled()) { if (worker) stop(); return false }
      if (state === 'unavailable') return false
      const frame = frameOf(raw)
      if (!frame) return false
      if (!worker) {
        const w = d.spawn()
        if (!w) { set('unavailable'); return false }
        worker = w
        waiting = 0
        full = false
        set('starting')
        w.onMessage((m) => {
          if (worker !== w) return
          if (m.type === 'done') { waiting--; if (waiting === 0) full = false }
          else if (m.type === 'ready') set('listening')
          else if (m.type === 'failed') { stop(); set('unavailable') }
          else if (m.type === 'detected' && d.enabled()) d.onDetected()
        })
        w.onGone(() => { if (worker === w) { worker = null; set('unavailable') } })
      }
      if (full) return false
      worker.post(frame)
      waiting++
      // Full until it is empty again, not until one leaves: the phrase needs an unbroken stretch of audio.
      full = waiting >= WAKE_BACKLOG_FRAMES
      return true
    },
    stop,
    state: () => state,
  }
}
