// BB11: embedding worker_thread. Two halves live here:
//
//  • WORKER side (when run AS a worker): keep one warm ORT session and embed a single
//    text per message ({id, text} → {id, vec}). Loading happens in-process WITHIN this
//    worker — its localEmbedder module has no worker spawner set, so embedText takes the
//    in-process path (no recursion). Any failure posts a null vec; the main side then
//    falls back to its OWN in-process embedder, then keyword.
//
//  • MAIN side (createWorkerTransport / resolveWorkerPath): lazily spawn the worker and
//    proxy single-text embeds over it. The app wires this via setWorkerSpawner; it is
//    INTEGRATION code (a real worker_thread + ORT) and is exercised in the running app,
//    not in the unit suite — the testable spawn/timeout/fallback orchestration lives in
//    localEmbedder.ts behind the injectable transport. Excluded from coverage.
import { parentPort, Worker } from 'worker_threads'
import { fileURLToPath } from 'url'
import { embedText, type WorkerTransport } from './localEmbedder'
import { of25Wrap, of25Stamps, of25Span, of25Now } from './of25Stamp'
import { of25SelfTid } from './of25Tasks'

// ── Worker side ──────────────────────────────────────────────────────────────
// `parentPort` is null in the main process, so importing this module there is a no-op.
parentPort?.on('message', async (msg: { id: number; text: string }) => {
  let vec: number[] | null = null
  try { vec = await of25Wrap('worker:embed', () => embedText(msg?.text ?? '')) } catch { vec = null }
  // OF25-D0 (never lands): this worker's tid and its own spans (its globalThis is not the host's), with every reply.
  parentPort?.postMessage({ id: msg?.id, vec, of25: { tid: of25SelfTid(), stamps: of25Stamps() } })
})

// ── Main side ────────────────────────────────────────────────────────────────
/** The bundled worker entry, next to the main `index.js` (a second electron-vite input). */
export function resolveWorkerPath(): string {
  return fileURLToPath(new URL('./embedWorker.js', import.meta.url))
}

/** Spawn the embedding worker and proxy single-text embeds over it. The app passes this
 *  (or `() => createWorkerTransport()`) to setWorkerSpawner; a spawn/runtime failure is
 *  surfaced as a null/rejected embed so localEmbedder falls back to in-process. */
export function createWorkerTransport(workerPath: string = resolveWorkerPath()): WorkerTransport {
  const worker = new Worker(workerPath)
  let nextId = 0
  const pending = new Map<number, (v: number[] | null) => void>()
  worker.on('message', (m: { id: number; vec: number[] | null; of25?: { tid: number; stamps: [string, number, number][] } }) => {
    if (m.of25) (globalThis as unknown as { __of25worker?: unknown }).__of25worker = m.of25
    const resolve = pending.get(m.id)
    if (resolve) { pending.delete(m.id); resolve(m.vec) }
  })
  // A message posted to a thread that has exited is dropped without a word, so once it is gone every embed answers null at
  // once rather than waiting out its timeout.
  let dead = false
  const failAll = (): void => { dead = true; for (const resolve of pending.values()) resolve(null); pending.clear() }
  worker.on('error', failAll)
  worker.on('exit', failAll)
  return {
    embed: (text: string) => new Promise<number[] | null>((resolve) => {
      if (dead) { resolve(null); return }
      const id = nextId++
      pending.set(id, resolve)
      worker.postMessage({ id, text })
    }),
    dispose: () => {
      // OF25-REPROOF2 (never lands): the kill, from terminate to the thread's exit event
      const killAt = of25Now()
      // OF25-FINAL (never lands): this process's CPU (every thread, the killed one included) from the kill to the thread's
      // exit, then over the next 250 ms and up to 1 s, as worker:killCpu:<phase>:<cpu ms> spans. The memory host is idle in
      // the burst, so this is the killed worker's tail on every OS (Linux also has the per-thread ticks).
      const cpu0 = process.cpuUsage()
      const cpuMs = (from: NodeJS.CpuUsage): number => { const d = process.cpuUsage(from); return Math.round((d.user + d.system) / 1000) }
      worker.once('exit', () => {
        const exitAt = of25Now()
        of25Span('worker:kill->exit', killAt, exitAt)
        of25Span(`worker:killCpu:toExit:${cpuMs(cpu0)}`, killAt, exitAt)
        const cpu1 = process.cpuUsage()
        setTimeout(() => {
          const at250 = of25Now()
          of25Span(`worker:killCpu:exit+250:${cpuMs(cpu1)}`, exitAt, at250)
          const cpu2 = process.cpuUsage()
          setTimeout(() => of25Span(`worker:killCpu:250..1000:${cpuMs(cpu2)}`, at250, of25Now()), 750).unref?.()
        }, 250).unref?.()
      })
      try { void worker.terminate() } catch { /* already gone */ }
    },
  }
}
