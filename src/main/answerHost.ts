// The answer host (TERMQUERY): the models that answer the queries of terminals whose pty lives in main (every terminal on
// Linux and macOS; on Windows, one opened while the pty host is off or gone). On Windows the models of terminals in the
// pty host live there instead (ptyHost.ts). One model per spawn (terminalAnswerer.ts), keyed by main's handle.
//
// Not on main's thread: a model parses every byte its terminal writes, and on main a flood in one terminal would cost
// every other terminal's typing that parse. Here it costs only this process. Each model's parse yields in slices, so a
// cursor query from one terminal is not stuck behind another's flood.
//
// Constraints, as the other hosts: plain data on the wire; it never forks; a model that throws loses its terminal's
// answers, never the host. Its answers go back to main, which writes them to the pty (answerHostClient.ts).
import type { AnswerPalette } from '../shared/terminalQueries'
import type { TerminalAnswerer, TerminalAnswererOptions } from './terminalAnswerer'

export type AnswerHostRequest =
  /** seed: output from before this model (a restarted host's), parsed for state and answered never. */
  | { kind: 'open'; key: number; cols: number; rows: number; palette?: AnswerPalette; seed?: string }
  /** Output, in order: [key, data] pairs, batched by main. */
  | { kind: 'data'; items: Array<[number, string]> }
  | { kind: 'resize'; key: number; cols: number; rows: number }
  | { kind: 'palette'; key: number; palette: AnswerPalette }
  | { kind: 'app-mouse'; allow: boolean }
  | { kind: 'close'; key: number }

export type AnswerHostReply =
  | { kind: 'ready' }
  | { kind: 'answer'; key: number; data: string }

export type AnswererFactory = (opts: TerminalAnswererOptions) => TerminalAnswerer

const validSize = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0

export function createAnswerHostHandler(factory: AnswererFactory, post: (reply: AnswerHostReply) => void): {
  handle(msg: AnswerHostRequest): void
  /** Resolves once every model has parsed (and answered) all it was fed. */
  flushed(): Promise<void>
  readonly size: number
} {
  const models = new Map<number, TerminalAnswerer>()
  let appMouse = false

  const handle = (msg: AnswerHostRequest): void => {
    if (!msg || typeof msg !== 'object') return
    switch (msg.kind) {
      case 'open': {
        if (typeof msg.key !== 'number') return
        models.get(msg.key)?.dispose()
        models.delete(msg.key)
        const key = msg.key
        let m: TerminalAnswerer
        try {
          m = factory({
            cols: validSize(msg.cols) ? msg.cols : 80,
            rows: validSize(msg.rows) ? msg.rows : 24,
            appMouse,
            ...(msg.palette ? { palette: msg.palette } : {}),
            write: (data) => post({ kind: 'answer', key, data }),
          })
        } catch (e) {
          console.error('[answer host] could not make a model; this terminal goes unanswered:', e)
          return
        }
        models.set(key, m)
        if (typeof msg.seed === 'string' && msg.seed) m.seed(msg.seed)
        return
      }
      case 'data':
        if (!Array.isArray(msg.items)) return
        for (const item of msg.items) {
          if (!Array.isArray(item) || typeof item[1] !== 'string') continue
          models.get(item[0])?.feed(item[1])
        }
        return
      case 'resize':
        models.get(msg.key)?.resize(msg.cols, msg.rows)
        return
      case 'palette':
        models.get(msg.key)?.setPalette(msg.palette)
        return
      case 'app-mouse':
        appMouse = msg.allow === true
        for (const m of models.values()) m.setAppMouse(appMouse)
        return
      case 'close':
        models.get(msg.key)?.dispose()
        models.delete(msg.key)
        return
    }
  }

  const flushed = async (): Promise<void> => {
    await Promise.all([...models.values()].map((m) => m.flushed()))
  }

  return { handle, flushed, get size() { return models.size } }
}

interface ParentPortLike {
  on(event: 'message', cb: (e: { data: AnswerHostRequest }) => void): void
  postMessage(msg: AnswerHostReply): void
}

// `process.parentPort` exists ONLY in the forked utilityProcess, so importing this module from main or a test is inert.
const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort

/* c8 ignore start */
if (parentPort) {
  // On the typing path of every shell that asks for the cursor on each key (PowerShell's line editor on Linux and
  // macOS): above the shells it serves, as the pty host is (hostPriority.ts; TERMPOLIS_NO_HOST_PRIORITY turns it off).
  void import('./hostPriority').then((m) => m.raiseHostPriority({ host: 'answer' }), () => {})
  process.on('unhandledRejection', (reason) => {
    console.error('[answer host] unhandled rejection:', reason)
    process.exit(1)
  })
  void import('./terminalAnswerer').then((mod) => {
    const host = createAnswerHostHandler(mod.createTerminalAnswerer, (r) => parentPort.postMessage(r))
    parentPort.on('message', (e) => host.handle(e?.data))
    parentPort.postMessage({ kind: 'ready' })
  }, (err) => {
    console.error('[answer host] the answerer did not load:', err)
    process.exit(1)
  })
}
/* c8 ignore stop */
