// The natural voice, window side: asks the voice host (through main) to speak, plays the audio it sends back as one
// gapless line (each piece is scheduled to start the moment the last one ends), and stops at once when told to.
//
// This is the surface other features use to talk out loud:
//   isNaturalVoiceReady()       true when the voice has loaded and can speak now, or was put away unused and will be back
//   prepare()                   starts the voice ahead of the first answer (a few seconds); resolves true when ready
//   speak(text, { voice, onEnd })  Promise<boolean>: true once the first words are playing; false when the natural voice
//                               cannot (not installed, not ready, broke, too slow) so the caller reads with the system
//                               voice. A false after your own stop(), or after a newer speak() replaced this one, is not a
//                               failure: check that you are still the one speaking. `onEnd` runs once when words that
//                               began have finished or been stopped.
//   stop()                      silence, synchronously: sources stop inside this call (well under 150 ms); main is told after
//   isSpeaking() / onSpeakingChange(cb)   true from the moment speak() is called until the last sound has played
//   release()                   ends the voice's process (the world closed, or "Speak answers" went off)
// A new speak() while one is playing replaces it (barge-in): the old speech stops, then the new one starts.
//
// `createNaturalVoice` takes its window API and audio context as arguments so it runs under test with fakes.

import { IDLE, type VoiceEvent, type VoiceState } from '../../../../shared/voice/protocol'

export interface NaturalVoiceApi {
  voiceStatus(): Promise<{ success: boolean; data?: { state: VoiceState } }>
  voiceWarm(): Promise<{ success: boolean; data?: { state: VoiceState } }>
  voiceSpeak(id: number, text: string, voice?: 'female' | 'male'): Promise<{ success: boolean; data?: boolean }>
  voiceStop(id?: number): Promise<unknown>
  voiceRelease(): Promise<unknown>
  onVoiceEvent(cb: (e: VoiceEvent) => void): () => void
}

/** The parts of the Web Audio API this uses. */
export interface AudioContextLike {
  readonly currentTime: number
  readonly state: string
  readonly destination: unknown
  resume(): Promise<void>
  createBuffer(channels: number, length: number, sampleRate: number): { duration: number; getChannelData(c: number): Float32Array }
  createBufferSource(): {
    buffer: unknown
    onended: (() => void) | null
    connect(node: unknown): void
    disconnect(): void
    start(when: number): void
    stop(): void
  }
}

export interface NaturalVoiceDeps {
  api(): NaturalVoiceApi | undefined
  context(): AudioContextLike | null
  /** How long to wait for the first words before giving up on the natural voice (ms). */
  firstAudioTimeoutMs?: number
}

export interface SpeakOptions {
  voice?: 'female' | 'male'
  /** Runs once when the words that began have finished or been stopped (never when speak() returned false). */
  onEnd?: () => void
}

export interface NaturalVoice {
  isNaturalVoiceReady(): boolean
  prepare(): Promise<boolean>
  speak(text: string, options?: SpeakOptions): Promise<boolean>
  stop(): void
  isSpeaking(): boolean
  onSpeakingChange(cb: (speaking: boolean) => void): () => void
  release(): void
}

/** A first piece takes ~1 s on a quiet computer and a few on a busy one; past this the system voice reads instead. */
export const FIRST_AUDIO_TIMEOUT_MS = 12000
/** Lead time before the first piece starts, so scheduling never lands in the past. */
const START_LEAD_S = 0.03

export function createNaturalVoice(deps: NaturalVoiceDeps): NaturalVoice {
  const timeoutMs = deps.firstAudioTimeoutMs ?? FIRST_AUDIO_TIMEOUT_MS

  let state: VoiceState = 'off'
  /** Main put the voice away because nobody used it: it can still be had, so `speak` starts it again and waits. */
  let resting = false
  /** Whether this window asked the voice to start (so release has something to end). */
  let warmed = false
  let nextId = 0
  /** The speech in progress (0: none). Events for any other id are late and ignored. */
  let current = 0
  let speaking = false
  /** Whether the first words have played: only then does `onEnd` run. */
  let started = false
  let doneSeen = false
  let nextStart = 0
  let sources: Array<ReturnType<AudioContextLike['createBufferSource']>> = []
  let firstAudio: ((ok: boolean) => void) | null = null
  let firstTimer: ReturnType<typeof setTimeout> | null = null
  let onEnd: (() => void) | undefined
  let unsubscribe: (() => void) | null = null
  const listeners = new Set<(s: boolean) => void>()

  const setSpeaking = (next: boolean): void => {
    if (speaking === next) return
    speaking = next
    for (const l of [...listeners]) l(next)
  }

  const settleFirst = (ok: boolean): void => {
    if (firstTimer !== null) { clearTimeout(firstTimer); firstTimer = null }
    const f = firstAudio
    firstAudio = null
    f?.(ok)
  }

  const silence = (): void => {
    for (const s of sources) {
      s.onended = null
      try { s.stop() } catch { /* never started, or already over */ }
      try { s.disconnect() } catch { /* already disconnected */ }
    }
    sources = []
    nextStart = 0
  }

  /** The speech is over (played out, stopped or broken): `speaking` clears, and `onEnd` runs if words had begun. */
  const endSpeech = (): void => {
    const cb = onEnd
    const had = started
    current = 0
    doneSeen = false
    started = false
    onEnd = undefined
    setSpeaking(false)
    if (had) cb?.()
  }

  const finishIfDrained = (): void => {
    if (doneSeen && sources.length === 0) endSpeech()
  }

  const play = (e: Extract<VoiceEvent, { type: 'audio' }>): void => {
    const ctx = deps.context()
    if (!ctx) return
    const buf = ctx.createBuffer(1, e.pcm.length, e.sampleRate)
    const ch = buf.getChannelData(0)
    for (let i = 0; i < e.pcm.length; i++) ch[i] = e.pcm[i] / 32768
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.connect(ctx.destination)
    const at = Math.max(ctx.currentTime + START_LEAD_S, nextStart)
    nextStart = at + buf.duration
    src.onended = () => {
      sources = sources.filter((s) => s !== src)
      try { src.disconnect() } catch { /* already disconnected */ }
      finishIfDrained()
    }
    sources.push(src)
    src.start(at)
    started = true
    settleFirst(true)
  }

  const onEvent = (e: VoiceEvent): void => {
    if (e.type === 'state') {
      state = e.state
      if (state === 'off') resting = e.reason === IDLE
      else if (state !== 'starting') resting = false
      return
    }
    if (e.id !== current) return
    if (e.type === 'audio') play(e)
    else if (e.type === 'done') { doneSeen = true; finishIfDrained() }
    else {
      // An error: before any words it hands the answer to the system voice; after, the speech ends where it is.
      settleFirst(false)
      doneSeen = true
      finishIfDrained()
    }
  }

  const listen = (): boolean => {
    if (unsubscribe) return true
    const api = deps.api()
    if (!api) return false
    unsubscribe = api.onVoiceEvent(onEvent)
    return true
  }

  const stop = (): void => {
    const id = current
    const was = speaking
    silence()
    settleFirst(false)
    endSpeech()
    if (id && was) void Promise.resolve(deps.api()?.voiceStop(id)).catch(() => {})
  }

  const prepare = async (): Promise<boolean> => {
    const api = deps.api()
    if (!api || !listen()) return false
    warmed = true
    try {
      const r = await api.voiceWarm()
      state = r.success && r.data ? r.data.state : 'unavailable'
    } catch {
      state = 'unavailable'
    }
    resting = false
    // Released while it started: main has ended it, whatever its answer says.
    if (!warmed) state = 'off'
    return state === 'ready'
  }

  const speak = async (text: string, options?: SpeakOptions): Promise<boolean> => {
    stop()
    const api = deps.api()
    const ctx = deps.context()
    if (!api || !ctx || !(state === 'ready' || resting) || !listen()) return false
    const id = ++nextId
    current = id
    if (state !== 'ready') {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs) })
      const back = await Promise.race([prepare(), late])
      clearTimeout(timer)
      if (current !== id) return false
      if (!back) { current = 0; return false }
    }
    onEnd = options?.onEnd
    setSpeaking(true)
    const first = new Promise<boolean>((resolve) => {
      firstAudio = resolve
      firstTimer = setTimeout(() => { if (current === id) settleFirst(false) }, timeoutMs)
    })
    /** The natural voice did not speak: quiet, `speaking` clear, and no onEnd (the caller reads another way). */
    const fail = (): boolean => {
      if (current === id) {
        onEnd = undefined
        silence()
        endSpeech()
        void Promise.resolve(api.voiceStop(id)).catch(() => {})
      }
      return false
    }
    try {
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {})
      const r = await api.voiceSpeak(id, text, options?.voice)
      if (current !== id) return false
      if (!r.success || r.data !== true) {
        // Main says the voice is not ready (its process went away): ask again next time through prepare().
        if (r.success) state = 'off'
        settleFirst(false)
        return fail()
      }
    } catch {
      settleFirst(false)
      return fail()
    }
    return (await first) ? true : fail()
  }

  return {
    isNaturalVoiceReady: () => state === 'ready' || resting,
    prepare,
    speak,
    stop,
    isSpeaking: () => speaking,
    onSpeakingChange(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    release() {
      stop()
      state = 'off'
      resting = false
      if (warmed) {
        warmed = false
        void Promise.resolve(deps.api()?.voiceRelease()).catch(() => {})
      }
    },
  }
}

let shared: NaturalVoice | null = null
let sharedContext: AudioContextLike | null = null

/** The window's one natural voice, on the real preload API and an audio context made on first use. */
export function naturalVoice(): NaturalVoice {
  if (!shared) {
    shared = createNaturalVoice({
      // Only a window that has the voice calls (a build or a test window without them just has no natural voice).
      api: () => {
        const api = typeof window !== 'undefined' ? (window as unknown as { termpolis?: Partial<NaturalVoiceApi> }).termpolis : undefined
        return api && typeof api.voiceSpeak === 'function' && typeof api.onVoiceEvent === 'function' ? (api as NaturalVoiceApi) : undefined
      },
      context: () => {
        if (sharedContext) return sharedContext
        const Ctor = typeof window !== 'undefined'
          ? (window as unknown as { AudioContext?: new (o?: unknown) => AudioContextLike }).AudioContext
          : undefined
        if (!Ctor) return null
        try { sharedContext = new Ctor({ latencyHint: 'interactive' }) } catch { sharedContext = null }
        return sharedContext
      },
    })
  }
  return shared
}
