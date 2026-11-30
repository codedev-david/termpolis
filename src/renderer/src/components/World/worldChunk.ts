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
 */
import type { WorldView } from './WorldView'
import { WORLD_CHUNK } from './worldChunkName'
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
}

/** Where attempt `n` asks for the World chunk: next to the entry chunk, or the dev server's module. */
export function worldAttemptUrl(base: string, dev: boolean, n: number): string {
  return new URL((dev ? './index.ts' : './' + WORLD_CHUNK) + '?attempt=' + n, base).href
}

export function createWorldLoader(s: WorldChunkSources): () => Promise<{ default: typeof WorldView }> {
  let opened: Promise<WorldModule> | undefined
  let attempts = 0
  const toDefault = (m: WorldModule): { default: typeof WorldView } => ({ default: m.WorldView })
  return () => {
    if (opened) return opened.then(toDefault)
    const n = attempts++
    let loading: Promise<WorldModule>
    if (n === 0) {
      loading = s.first()
      if (s.hang()) {
        loading.catch(() => {})
        loading = new Promise<WorldModule>(() => {})
      }
    } else {
      loading = s.fresh(worldAttemptUrl(s.base, s.dev, n))
    }
    loading.then((m) => { if (!opened) opened = Promise.resolve(m) }, () => {})
    return loading.then(toDefault)
  }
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
}

/** The app's loader for the Lumopolis pane (WorldPaneBoundary's `load`). */
export const loadWorldView = createWorldLoader(worldChunkSources)

const ms = (n: number): string => `${Math.round(n)} ms`

/**
 * The app-log line for a load still pending at the wait's end: how long it waited, what the page's resource
 * timing says became of each request for the World chunk, and how far the page itself got.
 */
export function worldOpenEvidence(elapsed: number): string {
  const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
  const named = entries.map((e) => ({ e, file: e.name.slice(e.name.lastIndexOf('/') + 1) }))
  const world = named.filter(({ file }) => file.split('?')[0] === WORLD_CHUNK)
  const chunk = world.length === 0
    ? 'no resource entry'
    : world.map(({ e, file }) => {
      const status = (e as PerformanceResourceTiming & { responseStatus?: number }).responseStatus ?? 'none'
      return `${file} start ${ms(e.startTime)} end ${ms(e.responseEnd)} (${ms(e.duration)}, ${e.transferSize} bytes, status ${status})`
    }).join(', ')
  return `[lumopolis] still opening after ${ms(elapsed)}; world chunk: ${chunk} (${world.length} of ${entries.length} resources timed); document ${document.readyState}`
}
