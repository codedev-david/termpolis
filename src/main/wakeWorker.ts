// "Hey Lumo": the worker_thread that runs the three nets (onnxruntime-web WASM, one thread) over the frames main sends.
// Two halves, the same shape as rerankWorker.ts:
//   * WORKER side (run AS a worker): load the three models once, then answer every 80 ms frame ('done'); say 'detected' when the
//     phrase is heard, 'failed' if a model cannot be loaded.
//   * MAIN side (createWakeWorkerHandle): spawn it and adapt it to WakeWorkerHandle.
// INTEGRATION code (a real worker_thread + ORT), exercised in the running app and by the spike's numbers, not in the
// unit suite: the arithmetic is pipeline.ts, the gate is manager.ts. Excluded from coverage, as rerankWorker.ts is.
import { parentPort, workerData, Worker } from 'worker_threads'
import { fileURLToPath } from 'url'
import * as path from 'path'
import { createWakeDetector, createWakePipeline, type WakeNets } from './wakePipeline'
import type { WakeWorkerHandle, WakeWorkerMessage } from './wakeManager'

interface Data { wakeWorker: true; modelDir: string }
interface OrtTensor { data: Float32Array }
interface OrtSession { inputNames: string[]; outputNames: string[]; run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>> }
interface OrtModule {
  env?: { wasm?: { numThreads?: number } }
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown
  InferenceSession: { create(model: string): Promise<OrtSession> }
}
// Non-literal, as localEmbedder.ts does: the bundler must not resolve this runtime-only dependency.
const ORT_WEB_MODULE: string = 'onnxruntime-web'

/** Open the three models under `dir`. Exported so the real-model test runs the very code the worker runs. */
export async function loadWakeNets(dir: string): Promise<WakeNets> {
  const ort = (await import(/* @vite-ignore */ ORT_WEB_MODULE)) as OrtModule
  if (ort.env?.wasm) ort.env.wasm.numThreads = 1
  const open = (f: string): Promise<OrtSession> => ort.InferenceSession.create(path.join(dir, f))
  const [mel, emb, cls] = await Promise.all([open('melspectrogram.onnx'), open('embedding_model.onnx'), open('hey_lumo.onnx')])
  const first = (s: OrtSession, feeds: Record<string, unknown>): Promise<Float32Array> => s.run(feeds).then((o) => o[s.outputNames[0]].data)
  return {
    mel: (x) => first(mel, { [mel.inputNames[0]]: new ort.Tensor('float32', x, [1, x.length]) }),
    embed: (x) => first(emb, { [emb.inputNames[0]]: new ort.Tensor('float32', x, [1, 76, 32, 1]) }),
    classify: async (x) => (await first(cls, { [cls.inputNames[0]]: new ort.Tensor('float32', x, [1, 16, 96]) }))[0],
  }
}

const data = workerData as Partial<Data> | null
if (parentPort && data?.wakeWorker === true) {
  const port = parentPort
  const say = (m: WakeWorkerMessage): void => port.postMessage(m)
  const pipeline = loadWakeNets(String(data.modelDir)).then(createWakePipeline)
  const detector = createWakeDetector()
  let queue: Promise<void> = pipeline.then(() => say({ type: 'ready' }), () => say({ type: 'failed' }))
  port.on('message', (frame: Int16Array) => {
    queue = queue.then(async () => {
      try {
        const score = await (await pipeline).push(frame)
        if (detector.push(score)) say({ type: 'detected', score: score ?? 0 })
      } catch { /* a failed load was already reported */ }
      say({ type: 'done' })
    })
  })
}

/** The bundled worker entry, next to index.js (an electron-vite main input). */
export function resolveWakeWorkerPath(): string {
  return fileURLToPath(new URL('./wakeWorker.js', import.meta.url))
}

/** Spawn the wake worker. Null when it cannot be started. */
export function createWakeWorkerHandle(modelDir: string, workerPath: string = resolveWakeWorkerPath()): WakeWorkerHandle | null {
  let worker: Worker
  try { worker = new Worker(workerPath, { workerData: { wakeWorker: true, modelDir } satisfies Data }) } catch { return null }
  return {
    post: (frame) => worker.postMessage(frame, [frame.buffer as ArrayBuffer]),
    onMessage: (cb) => { worker.on('message', cb) },
    onGone: (cb) => { worker.on('error', cb); worker.on('exit', cb) },
    terminate: () => { void worker.terminate() },
  }
}
