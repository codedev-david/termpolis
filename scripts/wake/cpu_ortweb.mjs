// Idle cost of the wake pipeline on onnxruntime-web (WASM, 1 thread): ms of CPU per 80 ms frame. Usage: node cpu_ortweb.mjs <modelDir> <ortRoot>
import { createRequire } from 'node:module'
import path from 'node:path'
const [dir, root] = process.argv.slice(2)
const require = createRequire(path.join(root, 'package.json'))
const ort = require('onnxruntime-web')
ort.env.wasm.numThreads = 1
const open = (f) => ort.InferenceSession.create(path.join(dir, f))
const [mel, emb, cls] = await Promise.all([open('melspectrogram.onnx'), open('embedding_model.onnx'), open(process.argv[4] || 'hey_lumo.onnx')])
const first = async (s, feeds) => (await s.run(feeds))[s.outputNames[0]].data
const T = (d, dims) => new ort.Tensor('float32', d, dims)
const win = new Float32Array(1760).map(() => (Math.random() - 0.5) * 2000)
const m76 = new Float32Array(76 * 32).map(() => Math.random() * 4)
const f16 = new Float32Array(16 * 96).map(() => Math.random())
for (let i = 0; i < 20; i++) { await first(mel, { [mel.inputNames[0]]: T(win, [1, 1760]) }); await first(emb, { [emb.inputNames[0]]: T(m76, [1, 76, 32, 1]) }); await first(cls, { [cls.inputNames[0]]: T(f16, [1, 16, 96]) }) }
const N = 300
const c0 = process.cpuUsage(); const t0 = performance.now()
for (let i = 0; i < N; i++) { await first(mel, { [mel.inputNames[0]]: T(win, [1, 1760]) }); await first(emb, { [emb.inputNames[0]]: T(m76, [1, 76, 32, 1]) }); await first(cls, { [cls.inputNames[0]]: T(f16, [1, 16, 96]) }) }
const wall = performance.now() - t0; const c = process.cpuUsage(c0)
const perFrameWall = wall / N, perFrameCpu = (c.user + c.system) / 1000 / N
console.log(JSON.stringify({ frames: N, wallMsPerFrame: +perFrameWall.toFixed(2), cpuMsPerFrame: +perFrameCpu.toFixed(2), onePctOfOneCore_at_80ms: +(perFrameCpu / 80 * 100).toFixed(2) }))
