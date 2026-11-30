/**
 * How the app loads Lumopolis's code, the World chunk (the engine and Three.js), and loads it again.
 *
 * OF-3: on a macOS runner the import of the World chunk once stayed pending for a minute, and the pane
 * stayed on "Opening Lumopolis…". Chromium keeps a pending import in the page's module map, so asking
 * for the same address again only waits on the same load. A real second attempt asks for the chunk at a
 * new address, `lumopolis-world.js?attempt=N`: the chunk evaluates afresh there and shares every module
 * it imports with the page. That is why the chunk has one fixed name (worldChunkName.ts).
 *
 * The first load that opens is the one every later load uses; a load that fails is not kept.
 *
 * The loader keeps its own record of each import it asked for, which the slow pane's log line reads: Electron
 * gives a page loaded from file:// no Resource Timing entries at all, so the page cannot see its own requests.
 */
import type { WorldView } from './WorldView'
import { WORLD_CHUNK, WORLD_RETRY } from './worldChunkName'
import { hangsWorldLoad } from '../../lib/testAgents'

/** How long the pane waits on a load before it says the load is slow and offers Try again. */
export const WORLD_OPEN_SLOW_MS = 10000

export interface WorldModule {
  WorldView: typeof WorldView
}

export interface WorldChunkSources {
  /** The import the bundler sees, which makes the World chunk. */
  first: () => Promise<WorldModule>
  /** An import of an address the bundler never sees. */
  fresh: (url: string) => Promise<WorldModule>
  /** The address a retry's is resolved against: this module's, which is the entry chunk once built. */
  base: string
  dev: boolean
  /** E2E only: hold the first load forever, as the runner did. */
  hang: () => boolean
  /** The page's clock. */
  now: () => number
}

/** One import the loader asked for. */
export interface AskedLoad {
  /** The attempt: 0 is the bundler's own import, N the retry's `?attempt=N`. */
  n: number
  /** When it was asked, in the page's clock. */
  at: number
  /** When the import settled, and whether it loaded. */
  settled?: { at: number; ok: boolean }
  /** E2E only: the hang switch holds this load back from the pane. */
  held: boolean
}

export type WorldLoader = (() => Promise<{ default: typeof WorldView }>) & {
  /** Each import asked for so far, oldest first. */
  asked: () => readonly AskedLoad[]
}

/** Where attempt `n` asks for the World chunk: next to the entry chunk, or the dev server's module. */
export function worldAttemptUrl(base: string, dev: boolean, n: number): string {
  return new URL((dev ? './index.ts?attempt=' : WORLD_RETRY) + n, base).href
}

export function createWorldLoader(s: WorldChunkSources): WorldLoader {
  let opened: Promise<WorldModule> | undefined
  let attempts = 0
  const asked: AskedLoad[] = []
  const toDefault = (m: WorldModule): { default: typeof WorldView } => ({ default: m.WorldView })
  const load = (): Promise<{ default: typeof WorldView }> => {
    if (opened) return opened.then(toDefault)
    const n = attempts++
    const record: AskedLoad = { n, at: s.now(), held: false }
    asked.push(record)
    let loading = n === 0 ? s.first() : s.fresh(worldAttemptUrl(s.base, s.dev, n))
    loading.then(() => { record.settled = { at: s.now(), ok: true } }, () => { record.settled = { at: s.now(), ok: false } })
    if (n === 0 && s.hang()) {
      record.held = true
      loading = new Promise<WorldModule>(() => {})
    }
    loading.then((m) => { if (!opened) opened = Promise.resolve(m) }, () => {})
    return loading.then(toDefault)
  }
  return Object.assign(load, { asked: () => asked.slice() })
}

/** Whether a page address is inside a packaged app's app.asar. */
export function insideAsar(href: string): boolean {
  return /[\\/]app\.asar[\\/]/.test(href)
}

/** The e2e hang switch applies only to an unpacked build: a packaged app ignores it. */
export function worldHangApplies(flag: boolean, href: string): boolean {
  return flag && !insideAsar(href)
}

export const worldChunkSources: WorldChunkSources = {
  first: () => import('./index'),
  fresh: (url) => import(/* @vite-ignore */ url),
  base: import.meta.url,
  dev: import.meta.env.DEV,
  hang: () => worldHangApplies(hangsWorldLoad(), location.href),
  now: () => performance.now(),
}

/** The app's loader for the Lumopolis pane (WorldPaneBoundary's `load`). */
export const loadWorldView = createWorldLoader(worldChunkSources)

const ms = (n: number): string => `${Math.round(n)} ms`

/** An asked import by its file name and attempt only: never a path, which would put the user's folders in the log. */
function describeAsked(a: AskedLoad, now: number): string {
  const file = a.n === 0 ? WORLD_CHUNK : `${WORLD_CHUNK}?attempt=${a.n}`
  const state = !a.settled ? 'not settled' : a.settled.ok ? `loaded in ${ms(a.settled.at - a.at)}` : `failed after ${ms(a.settled.at - a.at)}`
  return `attempt ${a.n} (${file}) asked ${ms(now - a.at)} ago, ${state}${a.held ? ', held by the e2e hang switch' : ''}`
}

/**
 * The app-log line for a load still pending at the wait's end: how long it waited, each import the loader asked
 * for (its attempt, when, and whether it settled), and how far the page itself got.
 */
export function worldOpenEvidence(elapsed: number, asked: readonly AskedLoad[], now: number): string {
  const chunk = asked.length === 0 ? 'nothing asked' : asked.map((a) => describeAsked(a, now)).join('; ')
  return `[lumopolis] still opening after ${ms(elapsed)}; world chunk: ${chunk}; document ${document.readyState}`
}
