// "Hey Lumo", the page's half: opens the microphone, cuts what it hears into 80 ms frames of 16 kHz 16-bit audio and
// hands each to `send` (main's gate), and closes it again. A frame lives in memory for the moment it takes to cut and send;
// nothing is stored, recorded or shown (no MediaRecorder, no file, no storage), and only `send` ever sees it.
// The microphone is opened ONLY by `open()`, which the caller calls only while the setting is on and a world is in view.

import { WAKE_FRAME } from './wakeFrames'

export interface WakeCaptureDeps {
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>
  createContext?: (sampleRate: number) => AudioContext
  send: (frame: Int16Array) => void
  /** The microphone went away by itself (unplugged, taken by the system): it is closed, and nothing is heard any more. */
  onLost?: () => void
}

export interface WakeCapture {
  /** Opens the microphone. Resolves true when it is open, false when it could not be (denied, no device). */
  open(): Promise<boolean>
  /** Closes it: the tracks are stopped and the audio context closed. Safe to call at any time. */
  close(): void
  isOpen(): boolean
}

/** Cuts a stream of float samples (any block size, at `rate`) into 1280-sample Int16 frames at 16 kHz. */
export function createFrameCutter(rate: number, onFrame: (f: Int16Array) => void): (block: Float32Array) => void {
  const step = rate / 16000
  /** Where the next 16 kHz sample falls, in input samples counted from the start of the next block. */
  let pos = 0
  let out = new Int16Array(WAKE_FRAME)
  let n = 0
  return (block) => {
    while (pos < block.length) {
      const i = Math.floor(pos)
      const a = block[i]
      // Linear between neighbours; at a block's last sample the value holds (an error far below the noise).
      const v = i + 1 < block.length ? a + (block[i + 1] - a) * (pos - i) : a
      out[n++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)))
      if (n === WAKE_FRAME) {
        const f = out
        out = new Int16Array(WAKE_FRAME)
        n = 0
        onFrame(f)
      }
      pos += step
    }
    pos -= block.length
  }
}

export function createWakeCapture(d: WakeCaptureDeps): WakeCapture {
  const gum = d.getUserMedia ?? ((c) => navigator.mediaDevices.getUserMedia(c))
  const makeCtx = d.createContext ?? ((rate) => new AudioContext({ sampleRate: rate }))
  let live: { stream: MediaStream; ctx: AudioContext; node: ScriptProcessorNode } | null = null
  /** Moves on with every open and close, so a microphone that arrives after a close is let go at once. */
  let gen = 0
  const close = (): void => {
    gen++
    const l = live
    live = null
    if (!l) return
    l.node.onaudioprocess = null
    try { l.node.disconnect() } catch { /* already apart */ }
    l.stream.getTracks().forEach((t) => t.stop())
    void l.ctx.close().catch(() => undefined)
  }
  return {
    async open() {
      if (live) return true
      const mine = ++gen
      let stream: MediaStream
      try {
        // Echo cancellation ON: Lumo's own voice is cancelled out of what the mic hears, so it does not wake itself or barge in on its own answer.
        // Automatic gain OFF: it pumps the level up in quiet rooms, which pushes room noise toward the loudness the head was trained on; the head hears the
        // level the mic gives. Noise suppression stays on (the models were trained with noise added, and it lowers hiss).
        stream = await gum({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 } })
      } catch {
        return false
      }
      if (gen !== mine) { stream.getTracks().forEach((t) => t.stop()); return false }
      let ctx: AudioContext | undefined
      try {
        ctx = makeCtx(16000)
        const src = ctx.createMediaStreamSource(stream)
        const node = ctx.createScriptProcessor(2048, 1, 1)
        const cut = createFrameCutter(ctx.sampleRate, d.send)
        node.onaudioprocess = (e) => {
          cut(e.inputBuffer.getChannelData(0))
          // Never exact silence (this is -180 dB, far below hearing): after 30 seconds of that a Mac ran the listening at a quarter speed, and the phrase
          // was not heard again.
          e.outputBuffer.getChannelData(0)[0] = 1e-9
        }
        src.connect(node)
        // A script processor only runs when it is connected on; its own output is as good as silence, so nothing is heard.
        node.connect(ctx.destination)
        live = { stream, ctx, node }
        stream.getTracks().forEach((t) => { t.onended = () => { if (gen === mine) { close(); d.onLost?.() } } })
        return true
      } catch {
        stream.getTracks().forEach((t) => t.stop())
        void ctx?.close().catch(() => undefined)
        return false
      }
    },
    close,
    isOpen: () => live !== null,
  }
}
