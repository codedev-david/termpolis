// The real memory process, with one switch an e2e spec can flip: a slow digest (RELAYE2E, B2; auto-relay-slow-digest.spec.ts).
// The app runs this as its memory process through TERMPOLIS_TEST_MEMORY_HOST_PATH; it loads the built host
// (TERMPOLIS_TEST_MEMORY_REAL_HOST, out/main/memoryHost.js) unchanged, so every memory call is the real one, as in
// memory-host-lockable.mjs (whose comments say why the listener is wrapped and not added).
// While the file TERMPOLIS_TEST_MEMORY_DELAY_FILE holds a number of ms, each memorySearch answer is held back that long
// before it reaches main: the search the session-start digest is built from takes longer than the memory hook waits for it
// (5 s), the way a large store or a cold embedder makes it on a real computer. Nothing else is held: the handoff note
// (memoryNoteById) and memoryWrite answer at once. Each held answer is logged, one JSON line, to <delay file>.log.
import { readFileSync, appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const port = process.parentPort
const delayFile = process.env.TERMPOLIS_TEST_MEMORY_DELAY_FILE
const delayMs = () => {
  try {
    const n = Number(readFileSync(delayFile, 'utf8').trim())
    return Number.isInteger(n) && n > 0 ? n : 0
  } catch { return 0 }
}
const HELD = new Set(['memorySearch'])
const asked = new Map()
const on = port.on.bind(port)
port.on = (event, listener) => {
  if (event !== 'message') return on(event, listener)
  return on(event, (e) => {
    const m = e && e.data
    if (m && m.kind === 'call' && HELD.has(m.fn)) asked.set(m.id, { fn: m.fn, at: Date.now() })
    listener(e)
  })
}
const post = port.postMessage.bind(port)
port.postMessage = (msg) => {
  const call = msg && msg.kind === 'result' ? asked.get(msg.id) : undefined
  if (call === undefined) return post(msg)
  asked.delete(msg.id)
  const ms = delayFile ? delayMs() : 0
  if (!ms) return post(msg)
  const wait = Math.max(0, call.at + ms - Date.now())
  try { appendFileSync(`${delayFile}.log`, JSON.stringify({ fn: call.fn, askedAt: call.at, heldMs: wait }) + '\n') } catch { /* the log is only evidence */ }
  setTimeout(() => post(msg), wait)
}
await import(pathToFileURL(process.env.TERMPOLIS_TEST_MEMORY_REAL_HOST).href)
