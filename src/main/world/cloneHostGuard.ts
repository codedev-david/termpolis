// S4 (signoff-decisions.md, "Do in 2.0"): a renderer-started clone or update runs git with this computer's login
// (its git sign-in helper, and over ssh the ssh agent's keys). Before that reaches a host on this computer or a
// private network, main asks the person in its own dialog: a host that is, or resolves to, loopback, RFC 1918,
// link-local, CGNAT, ULA or `.local` (egressGuard isPrivateAddress). Both the host as written and every address it
// resolves to are checked, so a public name pointed at 10.x does not get round it.
//
// Every run is checked, whatever its login mode: over ssh even a no-login run offers the ssh agent's keys, and one
// check on the one path is simpler than telling the modes apart. The renderer has no say: the question and the
// answer stay in main, and a yes is remembered (for that host, until the app quits) only when the person gave it.
//
// Residual: git resolves the name again itself, a moment later, so a host that answers a public address here and a
// private one to git (DNS rebinding with a short TTL) is not stopped by this check alone, and a proxy git uses
// resolves the name on its own side. Nothing here pins git to the addresses checked.
import { stripUrlUserinfo } from '../../shared/world/gitUrl'
import { isPrivateAddress } from '../egressGuard'
import { CANCELLED_MESSAGE } from './gitSource'

/** What a clone the person declined at the host question says (shown in the clone dialog). */
export const HOST_DECLINED_MESSAGE = "Lumopolis didn't clone that repository, because you chose Cancel."
/** How long the name lookup may take before the host counts as one Lumopolis couldn't check. */
export const LOOKUP_TIMEOUT_MS = 5000
/** The longest host the dialog shows. */
const MAX_HOST_SHOWN = 200

export type HostAction = 'clone' | 'update'
/** `private`: the host is, or resolves to, a private address. `unresolved`: Lumopolis couldn't tell where it points. */
export interface HostAsk {
  host: string
  action: HostAction
  why: 'private' | 'unresolved'
}

export interface CloneHostGuardDeps {
  /** Every address the host resolves to (the app: dns.promises.lookup(host, { all: true })). */
  lookup(host: string): Promise<Array<{ address: string }>>
  /** Asks the person; true only for an explicit yes. */
  confirm(ask: HostAsk): Promise<boolean>
  /** Test hook: the lookup's time limit (default LOOKUP_TIMEOUT_MS). */
  timeoutMs?: number
}

export interface CloneHostGuard {
  /** Whether git may run for `url`: true for a public host, or once the person said yes. */
  allow(url: string, action: HostAction): Promise<boolean>
}

/** The host of an https, ssh or `git@` URL, lower case, without login, port or brackets; null when there is none. */
export function cloneHostOf(url: string): string | null {
  const m = /^(?:https|ssh):\/\/(?:[^\s/?#]*@)?(\[[^\]\s]*\]|[^\s/?#:]*)/i.exec(url) ?? /^git@(\[[^\]\s]*\]|[^\s/:]*)/.exec(url)
  if (!m) return null
  const host = m[1].startsWith('[') ? m[1].slice(1, -1) : m[1]
  return host === '' ? null : host.toLowerCase()
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('lookup timed out')), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })

export function createCloneHostGuard(deps: CloneHostGuardDeps): CloneHostGuard {
  const confirmed = new Set<string>()
  const timeoutMs = deps.timeoutMs ?? LOOKUP_TIMEOUT_MS

  /** Why the person must be asked about `host`, or null when it is public as written and as resolved. */
  const reasonFor = async (host: string): Promise<HostAsk['why'] | null> => {
    if (isPrivateAddress(host)) return 'private'
    let found: Array<{ address: string }>
    try {
      found = await withTimeout(deps.lookup(host), timeoutMs)
    } catch {
      return 'unresolved'
    }
    if (!Array.isArray(found) || found.length === 0) return 'unresolved'
    // Any one private address is enough: git may connect to any of them. Something that is not an address is not public.
    return found.some((a) => typeof a?.address !== 'string' || isPrivateAddress(a.address)) ? 'private' : null
  }

  return {
    async allow(url, action) {
      const host = cloneHostOf(url)
      if (host !== null && confirmed.has(host)) return true
      const why = host === null ? 'unresolved' : await reasonFor(host)
      if (why === null) return true
      const shown = (host ?? stripUrlUserinfo(url)).slice(0, MAX_HOST_SHOWN)
      let yes = false
      try {
        yes = (await deps.confirm({ host: shown, action, why })) === true
      } catch {
        yes = false
      }
      if (yes && host !== null) confirmed.add(host)
      return yes
    }
  }
}

/** The plain question: the host, why it is asked, and Cancel (first, the default) or Clone / Update. */
export function hostAskBox(ask: HostAsk): {
  type: 'warning'
  title: string
  message: string
  detail: string
  buttons: string[]
  defaultId: number
  cancelId: number
  noLink: boolean
} {
  const verb = ask.action === 'clone' ? 'Clone' : 'Update'
  const where =
    ask.why === 'private' ? `${ask.host} is on this computer or on a private network.` : `Lumopolis couldn't check where ${ask.host} points.`
  return {
    type: 'warning',
    title: 'Lumopolis',
    message: `${verb} from ${ask.host}?`,
    detail: `${where} Git would use this computer's git sign-in and ssh keys there. Choose ${verb} only if you meant this address.`,
    buttons: ['Cancel', verb],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
}

/** The confirm, as main's message box on the owning window. No window (or a closed one) is a Cancel. */
export function dialogConfirm<W extends { isDestroyed(): boolean }>(
  show: (win: W, box: ReturnType<typeof hostAskBox>) => Promise<{ response: number }>,
  win: () => W | null
): (ask: HostAsk) => Promise<boolean> {
  return async (ask) => {
    const w = win()
    if (!w || w.isDestroyed()) return false
    return (await show(w, hostAskBox(ask))).response === 1
  }
}

/**
 * `run` behind the host question. A declined clone answers HOST_DECLINED_MESSAGE; a declined update answers as a
 * stopped run (CANCELLED_MESSAGE), so the saved copy stays and the world opens without an error over it.
 */
export function guardSource<A extends unknown[], R>(
  guard: CloneHostGuard,
  action: HostAction,
  run: (url: string, ...rest: A) => Promise<R>
): (url: string, ...rest: A) => Promise<R | { ok: false; error: string }> {
  return async (url, ...rest) =>
    (await guard.allow(url, action)) ? run(url, ...rest) : { ok: false, error: action === 'clone' ? HOST_DECLINED_MESSAGE : CANCELLED_MESSAGE }
}
