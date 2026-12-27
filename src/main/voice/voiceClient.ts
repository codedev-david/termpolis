// Main's side of the natural voice: starts the voice host when it is wanted, keeps its state, sends it text and passes
// its audio on to the window. The host takes a few seconds to load (and the endpoint holds a new process start for
// about ten more on a managed laptop), so it is started ahead (`warm`) and stopped when not wanted (`release`), and a
// request made before it is ready is refused at once: the window then reads that answer with the system voice.
//
// The way a host is started is passed in (`spawn`), so this runs under test with a stand-in. No electron import.

import { IDLE, type VoiceEvent, type VoiceHostIn, type VoiceHostOut, type VoiceName, type VoiceState, type VoiceStatus } from '../../shared/voice/protocol'
import type { VoiceFiles } from './voiceFiles'

export interface VoiceTransport {
  postMessage(msg: VoiceHostIn): void
  onMessage(cb: (m: VoiceHostOut) => void): void
  onExit(cb: (code: number) => void): void
  kill(): void
}

export interface VoiceClientDeps {
  spawn(): VoiceTransport
  files(): Promise<VoiceFiles | null>
  emit(event: VoiceEvent): void
  /** Threads the model may use (asked when a host starts). */
  threads(): number
  /** How long a start may take before the voice is given up on (the endpoint's hold plus the model's load). */
  startTimeoutMs: number
  /** How long a voice nobody uses keeps its process (about 600 MB). The window starts it again when a question is asked. */
  idleMs: number
}

export const NOT_INSTALLED = 'The natural voice is not part of this install.'
export const START_FAILED = 'The natural voice could not start.'
/** A host that dies this many times in a row is not started again until the app restarts. */
export const MAX_FAILURES = 3
export const VOICE_IDLE_MS = 600_000

export interface VoiceClient {
  status(): VoiceStatus
  /** Starts the host if it is not running; resolves when it is ready or has failed. */
  warm(): Promise<VoiceStatus>
  /** False when the voice is not ready (the caller reads with the system voice). */
  speak(id: number, text: string, voice: VoiceName): boolean
  /** Stops the request (the one asked for, or whatever is speaking); the host drops it and the window hears no more of it. */
  stop(id?: number): void
  /** Ends the host (the window closed, or the setting went off); a later `warm` starts it again. */
  release(): void
}

export function createVoiceClient(deps: VoiceClientDeps): VoiceClient {
  let state: VoiceState = 'off'
  let reason: string | undefined
  let host: VoiceTransport | null = null
  let starting: Promise<VoiceStatus> | null = null
  let failures = 0
  /** The request the window is waiting on; audio for any other id is stale (stopped or replaced) and is dropped. */
  let active = 0

  const status = (): VoiceStatus => (reason ? { state, reason } : { state })
  const set = (next: VoiceState, why?: string): void => {
    if (state === next && reason === why) return
    state = next
    reason = why
    deps.emit({ type: 'state', state, ...(why ? { reason: why } : {}) })
  }

  let idle: ReturnType<typeof setTimeout> | null = null
  const clearIdle = (): void => { if (idle) { clearTimeout(idle); idle = null } }
  /** Starts the idle time (again), unless something is being read out: its end does. */
  const armIdle = (): void => {
    clearIdle()
    if (active || state !== 'ready') return
    idle = setTimeout(() => {
      const t = host
      host = null
      set('off', IDLE)
      try { t?.kill() } catch { /* already gone */ }
    }, deps.idleMs)
    // An idle timer must never keep the app open.
    ;(idle as { unref?: () => void }).unref?.()
  }

  const drop = (t: VoiceTransport): void => {
    if (host === t) host = null
    try { t.kill() } catch { /* already gone */ }
  }

  /** Ends a start that is in flight without counting it a failure (the voice was released while it loaded). */
  let cancelStart: (() => void) | null = null

  const start = (): Promise<VoiceStatus> => new Promise<VoiceStatus>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    cancelStart = () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      starting = null
      cancelStart = null
      resolve(status())
    }
    const finish = (next: VoiceState, why?: string): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      starting = null
      cancelStart = null
      if (next === 'unavailable') {
        failures++
        if (host) drop(host)
      } else if (next === 'ready') failures = 0
      set(next, why)
      armIdle()
      resolve(status())
    }
    void deps.files().then((files) => {
      if (settled) return
      if (!files) { finish('unavailable', NOT_INSTALLED); return }
      let t: VoiceTransport
      try { t = deps.spawn() } catch { finish('unavailable', START_FAILED); return }
      host = t
      timer = setTimeout(() => finish('unavailable', START_FAILED), deps.startTimeoutMs)
      t.onMessage((m) => {
        if (host !== t || !m) return
        if (m.type === 'ready') finish('ready')
        else if (m.type === 'error' && m.id === undefined) {
          if (state === 'starting') finish('unavailable', m.message)
        } else if (m.type === 'audio') {
          if (m.id === active) deps.emit({ type: 'audio', id: m.id, seq: m.seq, pcm: m.pcm, sampleRate: m.sampleRate })
        } else if (m.type === 'done') {
          if (m.id === active) { active = 0; armIdle(); deps.emit({ type: 'done', id: m.id }) }
        } else if (m.type === 'error' && m.id !== undefined) {
          if (m.id === active) { active = 0; armIdle(); deps.emit({ type: 'error', id: m.id, message: m.message }) }
        }
      })
      t.onExit(() => {
        if (host !== t) return
        host = null
        clearIdle()
        const wasActive = active
        active = 0
        if (wasActive) deps.emit({ type: 'error', id: wasActive, message: 'The voice stopped.' })
        if (state === 'starting') finish('unavailable', START_FAILED)
        else set('off')
      })
      t.postMessage({ type: 'init', modelPath: files.modelPath, configPath: files.configPath, dictPath: files.dictPath, threads: deps.threads() })
    }, () => finish('unavailable', START_FAILED))
  })

  return {
    status,
    warm(): Promise<VoiceStatus> {
      if (starting) return starting
      armIdle()
      // Missing files do not come back by asking again; a start that failed or timed out is tried again, a few times.
      if (state === 'ready' || (state === 'unavailable' && (reason === NOT_INSTALLED || failures >= MAX_FAILURES))) return Promise.resolve(status())
      set('starting')
      starting = start()
      return starting
    },
    speak(id: number, text: string, voice: VoiceName): boolean {
      if (state !== 'ready' || !host) return false
      active = id
      clearIdle()
      host.postMessage({ type: 'speak', id, text, voice })
      return true
    },
    stop(id?: number): void {
      if (id !== undefined && id !== active) return
      active = 0
      armIdle()
      if (host && state === 'ready') host.postMessage({ type: 'stop', ...(id !== undefined ? { id } : {}) })
    },
    release(): void {
      active = 0
      clearIdle()
      const t = host
      host = null
      if (t) try { t.kill() } catch { /* already gone */ }
      if (state === 'ready' || state === 'starting') set('off')
      cancelStart?.()
    },
  }
}
