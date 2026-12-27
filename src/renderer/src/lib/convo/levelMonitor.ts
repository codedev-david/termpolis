// The mic's level for the conversation: opens the microphone, reads how loud it is every 30 ms, and keeps nothing.
// Only the number leaves this file: no sample is stored, buffered beyond one analysis frame, or sent anywhere.
// The browser's echo cancellation and noise suppression are ON here (the answer's own voice reaches the mic, and the
// level must be the person's), unlike the question's capture, which wants the raw signal.
import { computeDisplayLevel } from '../voice/voicePipeline'
import type { LevelMonitor } from './convoController'
import { BARGE_IN_FRAME_MS } from './bargeIn'

export interface LevelMonitorDeps {
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>
  createContext?: () => AudioContext
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (h: unknown) => void
}

export function createLevelMonitor(deps: LevelMonitorDeps = {}): LevelMonitor {
  const gum = deps.getUserMedia ?? ((c) => navigator.mediaDevices.getUserMedia(c))
  const makeCtx = deps.createContext ?? (() => new AudioContext())
  const setT = deps.setTimer ?? ((fn, ms) => setInterval(fn, ms))
  const clearT = deps.clearTimer ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>))
  let open: { stream: MediaStream; ctx: AudioContext; timer: unknown } | null = null
  /** Moves on with every start and stop, so a mic that opens after a stop is closed again at once. */
  let gen = 0

  const close = (): void => {
    gen++
    const o = open
    open = null
    if (!o) return
    clearT(o.timer)
    o.stream.getTracks().forEach((t) => t.stop())
    void o.ctx.close().catch(() => undefined)
  }

  return {
    start(onLevel, onError) {
      close()
      const mine = gen
      void gum({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } }).then(
        (stream) => {
          if (gen !== mine) { stream.getTracks().forEach((t) => t.stop()); return }
          let ctx: AudioContext | undefined
          try {
            ctx = makeCtx()
            const analyser = ctx.createAnalyser()
            analyser.fftSize = 1024
            ctx.createMediaStreamSource(stream).connect(analyser)
            const buf = new Float32Array(analyser.fftSize)
            const timer = setT(() => {
              analyser.getFloatTimeDomainData(buf)
              let sum = 0
              for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
              onLevel(computeDisplayLevel(Math.sqrt(sum / buf.length)))
            }, BARGE_IN_FRAME_MS)
            open = { stream, ctx, timer }
          } catch {
            stream.getTracks().forEach((t) => t.stop())
            void ctx?.close().catch(() => undefined)
            onError('analyser')
          }
        },
        () => { if (gen === mine) onError('denied') }
      )
    },
    stop: close
  }
}
