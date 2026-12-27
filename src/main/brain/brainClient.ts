// Main's side of the on-device brain: starts the brain host (a utilityProcess running the small language model) when
// a question is asked, sends it the facts to phrase, and ends it when the window closes or nobody has asked for a
// while. Nothing starts at launch. Every way it can fail (no model in this copy, a host that will not start or dies,
// an answer that takes too long) comes back as a rejection the caller turns into the plain extractive answer.
//
// The way a host is started is passed in (`spawn`), so this runs under test with a stand-in. No electron import.

import type { PhraseRequest } from '../../shared/brain/prompt'
import type { BrainHostIn, BrainHostOut, BrainState, BrainStatus } from '../../shared/brain/protocol'
import type { BrainFiles } from './brainFiles'

export interface BrainTransport {
  postMessage(msg: BrainHostIn): void
  onMessage(cb: (m: BrainHostOut) => void): void
  onExit(cb: (code: number) => void): void
  kill(): void
}

export interface BrainClientDeps {
  spawn(): BrainTransport
  files(): Promise<BrainFiles | null>
  threads(): number
  contextSize: number
  /** How long a start may take before the brain is given up on for now (the endpoint's hold plus the model's load). */
  startTimeoutMs: number
  /** How long one phrasing may take before it is given up on (the extractive answer is shown instead). */
  answerTimeoutMs: number
  /** How long a question waits for a brain that is still starting. */
  readyWaitMs: number
  /** Ends the host after this long with nothing asked. */
  idleMs: number
  maxStartFailures: number
}

export const NOT_INSTALLED = 'The on-device answerer is not part of this install.'
export const START_FAILED = 'The on-device answerer could not start.'

const named = (name: string, message: string): Error => Object.assign(new Error(message), { name })

export interface BrainClient {
  status(): BrainStatus
  /** Whether the model file is in this copy (cached after the first look that finds it). */
  installed(): Promise<boolean>
  /** Starts the host if it is not running; resolves when it is ready or has failed. */
  warm(): Promise<BrainStatus>
  /** Phrases one answer; rejects (error named BrainTimeout, BrainStopped, BrainUnavailable or BrainFault) when it cannot. */
  phrase(req: PhraseRequest): Promise<string>
  /** Gives up the phrasing in flight, if any. */
  cancel(): void
  /** Ends the host (the window closed, or the setting went off); a later `warm` starts it again. */
  release(): void
}

export function createBrainClient(deps: BrainClientDeps): BrainClient {
  let state: BrainState = 'off'
  let reason: string | undefined
  let host: BrainTransport | null = null
  let starting: Promise<BrainStatus> | null = null
  let failures = 0
  let present: boolean | null = null
  let nextId = 0
  let idle: ReturnType<typeof setTimeout> | null = null
  let cancelStart: (() => void) | null = null
  /** The phrasing waiting on the host: its id, and how to end it. */
  let pending: { id: number; settle(err: Error | null, text?: string): void } | null = null

  const status = (): BrainStatus => ({ state, ...(reason ? { reason } : {}), installed: present === true })
  const set = (next: BrainState, why?: string): void => { state = next; reason = why }

  const clearIdle = (): void => { if (idle) { clearTimeout(idle); idle = null } }
  const drop = (t: BrainTransport): void => {
    if (host === t) host = null
    try { t.kill() } catch { /* already gone */ }
  }

  const installed = async (): Promise<boolean> => {
    if (present === true) return true
    // A files lookup that throws at once (not only one that rejects) is the same answer: not installed.
    const files = await Promise.resolve().then(() => deps.files()).catch(() => null)
    present = files !== null
    return present
  }

  const release = (): void => {
    clearIdle()
    pending?.settle(named('BrainStopped', 'The on-device answerer was stopped.'))
    const t = host
    host = null
    if (t) try { t.kill() } catch { /* already gone */ }
    if (state === 'ready' || state === 'starting') set('off')
    cancelStart?.()
  }

  const armIdle = (): void => {
    clearIdle()
    idle = setTimeout(() => { idle = null; if (!pending) release() }, deps.idleMs)
    // An idle timer must never keep the app open.
    ;(idle as { unref?: () => void }).unref?.()
  }

  const start = (): Promise<BrainStatus> => new Promise<BrainStatus>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const end = (): void => {
      settled = true
      if (timer) clearTimeout(timer)
      starting = null
      cancelStart = null
    }
    cancelStart = () => { if (!settled) { end(); resolve(status()) } }
    const finish = (next: BrainState, why?: string): void => {
      if (settled) return
      end()
      if (next === 'unavailable') {
        failures++
        if (host) drop(host)
      } else if (next === 'ready') failures = 0
      set(next, why)
      // From here, not only from an answer: a host nobody asks anything would keep its 400 MB until the app quits.
      if (next === 'ready') armIdle()
      resolve(status())
    }
    void deps.files().then((files) => {
      if (settled) return
      present = files !== null
      if (!files) { finish('unavailable', NOT_INSTALLED); return }
      let t: BrainTransport
      try { t = deps.spawn() } catch { finish('unavailable', START_FAILED); return }
      host = t
      timer = setTimeout(() => finish('unavailable', START_FAILED), deps.startTimeoutMs)
      t.onMessage((m) => {
        if (host !== t || !m) return
        if (m.type === 'ready') finish('ready')
        else if (m.type === 'error' && m.id === undefined) {
          if (state === 'starting') finish('unavailable', START_FAILED)
        } else if (m.type === 'result') {
          if (pending && pending.id === m.id) pending.settle(null, m.text)
        } else if (m.type === 'error') {
          if (pending && pending.id === m.id) pending.settle(named('BrainFault', m.message))
        }
      })
      t.onExit(() => {
        if (host !== t) return
        host = null
        pending?.settle(named('BrainFault', 'The on-device answerer stopped.'))
        if (state === 'starting') finish('unavailable', START_FAILED)
        else set('off')
      })
      t.postMessage({ type: 'init', modelPath: files.modelPath, threads: deps.threads(), contextSize: deps.contextSize })
    }, () => finish('unavailable', START_FAILED))
  })

  const warm = (): Promise<BrainStatus> => {
    if (starting) return starting
    // A missing model does not come back by asking again; a start that failed or timed out is tried again, a few times.
    if (state === 'ready' || (state === 'unavailable' && (reason === NOT_INSTALLED || failures >= deps.maxStartFailures))) return Promise.resolve(status())
    set('starting')
    starting = start()
    return starting
  }

  const waitReady = async (): Promise<boolean> => {
    if (state === 'ready' && host) return true
    let timer: ReturnType<typeof setTimeout> | undefined
    const gaveUp = new Promise<BrainStatus>((resolve) => { timer = setTimeout(() => resolve(status()), deps.readyWaitMs) })
    const s = await Promise.race([warm(), gaveUp])
    clearTimeout(timer)
    return s.state === 'ready' && host !== null
  }

  return {
    status,
    installed,
    warm,
    async phrase(req: PhraseRequest): Promise<string> {
      if (!(await waitReady())) throw named('BrainUnavailable', reason ?? 'The on-device answerer is not ready.')
      const t = host
      if (!t) throw named('BrainUnavailable', 'The on-device answerer is not ready.')
      // One phrasing at a time: a second one replaces the first (the window only ever waits on the latest question).
      pending?.settle(named('BrainStopped', 'Replaced by a newer question.'))
      clearIdle()
      const id = ++nextId
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          try { t.postMessage({ type: 'cancel', id }) } catch { /* host gone */ }
          entry.settle(named('BrainTimeout', 'The on-device answerer took too long.'))
        }, deps.answerTimeoutMs)
        const entry = {
          id,
          settle(err: Error | null, text?: string): void {
            if (pending !== entry) return
            pending = null
            clearTimeout(timer)
            if (host) armIdle()
            if (err) reject(err)
            else resolve(text ?? '')
          },
        }
        pending = entry
        try { t.postMessage({ type: 'phrase', id, system: req.system, user: req.user, schema: req.schema, maxTokens: req.maxTokens }) } catch {
          entry.settle(named('BrainFault', 'The on-device answerer could not be reached.'))
        }
      })
    },
    cancel(): void {
      const p = pending
      if (!p) return
      try { host?.postMessage({ type: 'cancel', id: p.id }) } catch { /* host gone */ }
      p.settle(named('BrainStopped', 'Stopped.'))
    },
    release,
  }
}
