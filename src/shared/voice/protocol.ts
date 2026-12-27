// The messages of the natural voice: between the app's main process and the voice host (a child process that runs
// the neural model), and from main to the window. Plain data only; nothing here runs anything.

export type VoiceName = 'female' | 'male'
/** Piper LibriTTS-high speakers the two voices use (spike, 2026-12). */
export const VOICE_SPEAKER: Record<VoiceName, number> = { female: 4, male: 3 }
/** The most text one speak request may carry; an answer is cut here (the OS voice, which has its own limit, reads longer ones). */
export const MAX_SPEAK_CHARS = 6000

/** Where the voice is: `off` not started, `starting` loading (a few seconds), `ready`, `unavailable` (files or engine missing, or it broke). */
export type VoiceState = 'off' | 'starting' | 'ready' | 'unavailable'
/** The reason that goes with 'off' when the voice was put away because nobody used it: asking for it brings it back. */
export const IDLE = 'idle'

export interface VoiceInit {
  type: 'init'
  modelPath: string
  configPath: string
  dictPath: string
  threads: number
}
export interface VoiceSpeakRequest { type: 'speak'; id: number; text: string; voice: VoiceName }
export interface VoiceStopRequest { type: 'stop'; id?: number }
export type VoiceHostIn = VoiceInit | VoiceSpeakRequest | VoiceStopRequest

export interface VoiceReady { type: 'ready'; sampleRate: number }
export interface VoiceAudio { type: 'audio'; id: number; seq: number; pcm: Int16Array; sampleRate: number }
export interface VoiceDone { type: 'done'; id: number }
export interface VoiceFault { type: 'error'; id?: number; message: string }
export type VoiceHostOut = VoiceReady | VoiceAudio | VoiceDone | VoiceFault

/** What the window hears from main. Audio is 16-bit mono PCM. */
export type VoiceEvent =
  | { type: 'state'; state: VoiceState; reason?: string }
  | { type: 'audio'; id: number; seq: number; pcm: Int16Array; sampleRate: number }
  | { type: 'done'; id: number }
  | { type: 'error'; id: number; message: string }

export interface VoiceStatus { state: VoiceState; reason?: string }

/** A speak request from the window, checked: a positive whole id, text with something to say, a known voice. Null if not. */
export function parseSpeakArgs(args: unknown): { id: number; text: string; voice: VoiceName } | null {
  if (!args || typeof args !== 'object') return null
  const a = args as Record<string, unknown>
  const id = a.id
  const text = a.text
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return null
  if (typeof text !== 'string' || !/\S/.test(text)) return null
  const voice = a.voice === 'male' ? 'male' : 'female'
  return { id, text: text.slice(0, MAX_SPEAK_CHARS), voice }
}
