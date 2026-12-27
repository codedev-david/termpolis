// The "Hey Lumo" gate in main: the one place that decides whether a frame of microphone audio is looked at at all.
//
//   * The setting is read on EVERY frame. With it off, a frame is dropped before anything else: the worker is never
//     started, the models are never loaded, and a running worker is shut down.
//   * A frame is exactly 80 ms of 16 kHz audio. It goes to the worker and is gone; this file never keeps one, and
//     nothing in the wake-word code writes audio anywhere (tests assert it).
//   * The worker answers each frame ('done'). When it falls behind the microphone (a busy computer) at most two seconds
//     wait for it: more is dropped until it has caught up, so nothing piles up and "Hey Lumo" is never heard late.
//   * The worker says when it has heard the phrase, or that it cannot run (a model missing).
//   * One that failed or went away is started again a little later; one that keeps failing is 'unavailable' for good.

import { WAKE_FRAME_SAMPLES } from './wakePipeline'

/** What a worker says back. */
export type WakeWorkerMessage = { type: 'detected'; score: number } | { type: 'failed' } | { type: 'ready' } | { type: 'done' }

/** The most frames that may wait for the detector (80 ms each: two seconds). */
export const WAKE_BACKLOG_FRAMES = 25
/** Failures in a row before "Hey Lumo" is given up on, and the wait before each new try. */
export const WAKE_MAX_FAILURES = 3
export const WAKE_RETRY_MS = 5_000
/** A worker that ran this long was well: its end is the first failure, not one more. */
export const WAKE_STEADY_MS = 60_000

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
  now?: () => number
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
  let failures = 0
  let startedAt = 0
  let retryAt = 0
  const now = d.now ?? Date.now
  const set = (s: WakeState): void => {
    if (s === state) return
    state = s
    d.onState?.(s)
  }
  const end = (w: WakeWorkerHandle): void => { try { w.terminate() } catch { /* already gone */ } }
  const stop = (): void => {
    const w = worker
    worker = null
    if (w) end(w)
    if (state !== 'unavailable') set('off')
  }
  /** The worker could not start, or ended by itself: 'starting' until the next try, 'unavailable' after too many. */
  const failed = (): void => {
    if (now() - startedAt >= WAKE_STEADY_MS) failures = 0
    failures++
    retryAt = now() + WAKE_RETRY_MS
    set(failures >= WAKE_MAX_FAILURES ? 'unavailable' : 'starting')
  }
  return {
    feed(raw) {
      if (!d.enabled()) { stop(); return false }
      if (state === 'unavailable') return false
      const frame = frameOf(raw)
      if (!frame) return false
      if (!worker) {
        if (failures > 0 && now() < retryAt) return false
        startedAt = now()
        const w = d.spawn()
        if (!w) { failed(); return false }
        worker = w
        waiting = 0
        full = false
        set('starting')
        w.onMessage((m) => {
          if (worker !== w) return
          if (m.type === 'done') { waiting--; if (waiting === 0) full = false }
          else if (m.type === 'ready') set('listening')
          else if (m.type === 'failed') { worker = null; end(w); failed() }
          else if (m.type === 'detected' && d.enabled()) d.onDetected()
        })
        w.onGone(() => { if (worker === w) { worker = null; failed() } })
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
