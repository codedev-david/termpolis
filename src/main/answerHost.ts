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
import type { AnswererSnapshot, TerminalAnswerer, TerminalAnswererOptions } from './terminalAnswerer'
import { tq, tqNow, tqStart } from './tqDiag'

/** What a terminal's model was given after its last snapshot, in order: output, a resize, a palette, an app-mouse
 *  change. */
export type JournalEntry =
  | { t: 'd'; s: string }
  | { t: 'r'; cols: number; rows: number }
  | { t: 'p'; palette: AnswerPalette }
  | { t: 'm'; allow: boolean }

export type AnswerHostRequest =
  /** A model for a terminal. A restarted host's is rebuilt, answering nothing, from `restore` (the last snapshot) and
   *  then `replay` (all since), or, when main no longer holds all since its last snapshot, from `seed` (the output it
   *  does hold). `at` is where the model's counts start. */
  | {
    kind: 'open'; key: number; cols: number; rows: number; palette?: AnswerPalette; appMouse?: boolean
    at?: { offset: number; ops: number }; restore?: AnswererSnapshot; replay?: JournalEntry[]; seed?: string
  }
  /** Output, in order: [key, data] pairs, batched by main. */
  | { kind: 'data'; items: Array<[number, string]> }
  | { kind: 'resize'; key: number; cols: number; rows: number }
  | { kind: 'palette'; key: number; palette: AnswerPalette }
  | { kind: 'app-mouse'; allow: boolean }
  /** The model's state at the first point, at or after everything sent before this, where its parser is between
   *  sequences. */
  | { kind: 'snapshot'; key: number; mark: number }
  | { kind: 'close'; key: number }

export type AnswerHostReply =
  | { kind: 'ready' }
  | { kind: 'answer'; key: number; data: string }
  /** null: the state could not be read. */
  | { kind: 'snapshot'; key: number; mark: number; snap: AnswererSnapshot | null }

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
        // Out of the map before it goes, so a snapshot it still owed is answered by no one (see 'snapshot').
        const old = models.get(msg.key)
        models.delete(msg.key)
        old?.dispose()
        const key = msg.key
        let m: TerminalAnswerer
        try {
          m = factory({
            cols: validSize(msg.cols) ? msg.cols : 80,
            rows: validSize(msg.rows) ? msg.rows : 24,
            appMouse: typeof msg.appMouse === 'boolean' ? msg.appMouse : appMouse,
            ...(msg.palette ? { palette: msg.palette } : {}),
            ...(msg.at ? { at: msg.at } : {}),
            ...(msg.restore ? { restore: msg.restore } : {}),
            write: (data) => post({ kind: 'answer', key, data }),
          })
        } catch (e) {
          console.error('[answer host] could not make a model; this terminal goes unanswered:', e)
          return
        }
        models.set(key, m)
        if (typeof msg.seed === 'string' && msg.seed) m.seed(msg.seed)
        if (Array.isArray(msg.replay)) {
          for (const e of msg.replay) {
            if (!e || typeof e !== 'object') continue
            if (e.t === 'd') { if (typeof e.s === 'string') m.seed(e.s) }
            else if (e.t === 'r') m.resize(e.cols, e.rows)
            else if (e.t === 'p') m.setPalette(e.palette)
            else if (e.t === 'm') m.setAppMouse(e.allow === true)
          }
        }
        return
      }
      case 'data': {
        if (!Array.isArray(msg.items)) return
        const th = tqNow()
        let nb = 0
        for (const item of msg.items) {
          if (!Array.isArray(item) || typeof item[1] !== 'string') continue
          nb += item[1].length
          models.get(item[0])?.feed(item[1])
        }
        tq('hdata', tqNow() - th, nb)
        return
      }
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
      case 'snapshot': {
        const m = models.get(msg.key)
        if (!m) return
        const { key, mark } = msg
        // Only from the model still open under its key: a closed or replaced one's (null, from its dispose) goes nowhere.
        m.snapshot((snap) => { if (models.get(key) === m) post({ kind: 'snapshot', key, mark, snap }) })
        return
      }
      case 'close': {
        const m = models.get(msg.key)
        models.delete(msg.key)
        m?.dispose()
        return
      }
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
  tqStart('host')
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
