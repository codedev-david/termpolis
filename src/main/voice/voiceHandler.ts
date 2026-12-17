// The voice host's brain: loads the Piper model once, then turns text into speech piece by piece and posts each
// piece's audio as soon as it is made. Everything outside (the onnxruntime module, the files, the way messages go
// out) is passed in, so this runs under test with a stand-in model. The thin process entry (voiceHost.ts) wires it up.

import { isReadable, normalizeText } from '../../shared/voice/normalize'
import { parseCmuDict, phonemeIds, sentenceToIpa, splitSentences, type PronDict } from '../../shared/voice/g2p'
import { splitPieces } from '../../shared/voice/pieces'
import { VOICE_SPEAKER, type VoiceHostIn, type VoiceHostOut, type VoiceInit, type VoiceName } from '../../shared/voice/protocol'

interface TensorLike { data: ArrayLike<number> }
export interface SessionLike { run(feeds: Record<string, unknown>): Promise<Record<string, TensorLike>> }
export interface OrtLike {
  InferenceSession: { create(path: string, options: Record<string, unknown>): Promise<SessionLike> }
  Tensor: new (type: string, data: unknown, dims: number[]) => unknown
}
export interface VoiceHandlerDeps {
  loadOrt(): Promise<OrtLike>
  readText(path: string): Promise<string>
  post(message: VoiceHostOut): void
}

interface VoiceConfig {
  audio?: { sample_rate?: number }
  inference?: { noise_scale?: number; length_scale?: number; noise_w?: number }
  phoneme_id_map?: Record<string, number[]>
}

/** Float samples (-1..1) as 16-bit PCM, clipped. */
export function toInt16(samples: ArrayLike<number>): Int16Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

export interface VoiceHandler { handle(message: VoiceHostIn): Promise<void> }

export function createVoiceHandler(deps: VoiceHandlerDeps): VoiceHandler {
  let session: SessionLike | null = null
  let ort: OrtLike | null = null
  let dict: PronDict = new Map()
  let idMap: Record<string, number[]> = {}
  let scales: [number, number, number] = [0.667, 1, 0.8]
  let sampleRate = 22050
  /** The request being spoken; a stop or a newer request changes it, and the old loop sees that and ends without a word. */
  let current = 0

  const init = async (m: VoiceInit): Promise<void> => {
    try {
      ort = await deps.loadOrt()
      const config = JSON.parse(await deps.readText(m.configPath)) as VoiceConfig
      if (!config.phoneme_id_map) throw new Error('The voice file has no sound table.')
      idMap = config.phoneme_id_map
      sampleRate = config.audio?.sample_rate ?? 22050
      const inf = config.inference ?? {}
      scales = [inf.noise_scale ?? 0.667, inf.length_scale ?? 1, inf.noise_w ?? 0.8]
      dict = parseCmuDict(await deps.readText(m.dictPath))
      session = await ort.InferenceSession.create(m.modelPath, {
        intraOpNumThreads: m.threads,
        interOpNumThreads: 1,
        graphOptimizationLevel: 'all',
        executionProviders: ['cpu'],
      })
      deps.post({ type: 'ready', sampleRate })
    } catch (e) {
      session = null
      deps.post({ type: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  const synth = async (ids: number[], voice: VoiceName): Promise<Int16Array> => {
    const o = ort as OrtLike
    const feeds = {
      input: new o.Tensor('int64', BigInt64Array.from(ids.map((n) => BigInt(n))), [1, ids.length]),
      input_lengths: new o.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new o.Tensor('float32', new Float32Array(scales), [3]),
      sid: new o.Tensor('int64', BigInt64Array.from([BigInt(VOICE_SPEAKER[voice])]), [1]),
    }
    const out = await (session as SessionLike).run(feeds)
    return toInt16(out.output.data)
  }

  const speak = async (id: number, text: string, voice: VoiceName): Promise<void> => {
    if (!session) {
      deps.post({ type: 'error', id, message: 'The voice is not ready.' })
      return
    }
    const plain = normalizeText(text)
    if (!isReadable(text) || !/[A-Za-z]/.test(plain)) {
      deps.post({ type: 'error', id, message: 'This voice cannot read this text.' })
      return
    }
    current = id
    try {
      const pieces = splitPieces(plain)
      let seq = 0
      for (const piece of pieces) {
        if (current !== id) return
        const ids = phonemeIds(splitSentences(piece).map((s) => sentenceToIpa(s, dict)), idMap)
        const pcm = await synth(ids, voice)
        if (current !== id) return
        deps.post({ type: 'audio', id, seq: seq++, pcm, sampleRate })
      }
      if (current === id) deps.post({ type: 'done', id })
    } catch (e) {
      if (current === id) deps.post({ type: 'error', id, message: e instanceof Error ? e.message : String(e) })
    }
  }

  return {
    async handle(m: VoiceHostIn): Promise<void> {
      if (!m || typeof m !== 'object') return
      if (m.type === 'init') await init(m)
      else if (m.type === 'speak') await speak(m.id, m.text, m.voice)
      else if (m.type === 'stop') {
        if (m.id === undefined || m.id === current) current = 0
      }
    },
  }
}
