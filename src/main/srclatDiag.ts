// SRCLAT-DIAG (SHELLFLAKE, never for main): stage stamps for the Build it watcher -> world refresh path, read by
// e2e/lumopolis-sources.spec.ts test 4. Gated by TERMPOLIS_SRCLAT_DIAG=1 (main and the world host read it from their own
// env; the host inherits main's). Every call site checks SRCLAT_ON first, so with the gate off nothing is allocated.
// Stamps are [epoch ms, stage, data] in a ring of 600 on globalThis.__srclat (main) or posted to main as 'srclat' (host).

export const SRCLAT_ON: boolean = typeof process !== 'undefined' && process.env?.TERMPOLIS_SRCLAT_DIAG === '1'

const RING_CAP = 600

/** Records one stamp in this process's ring. Call only behind `if (SRCLAT_ON)`. */
export function srclat(stage: string, data?: unknown, at?: number): void {
  if (!SRCLAT_ON) return
  try {
    const g = globalThis as unknown as { __srclat?: unknown[] }
    const ring = g.__srclat ?? (g.__srclat = [])
    if (ring.length >= RING_CAP) ring.shift()
    ring.push([at ?? Date.now(), stage, data ?? null])
  } catch {
    /* a diag never throws into the path it observes */
  }
}

/** A short list for a stamp: at most `n` entries, as strings. */
export function srclatList(xs: readonly unknown[] | undefined | null, n = 8): string[] {
  if (!xs) return []
  const out: string[] = []
  for (let i = 0; i < xs.length && out.length < n; i++) out.push(String(xs[i]))
  if (xs.length > n) out.push(`+${xs.length - n}`)
  return out
}

type FsWatchFn = (dir: string, opts: { recursive: boolean }, listener: (event: string, filename: string | null) => void) => { close: () => void }

/** M0: wraps the OS watch so EVERY raw event of every handle (before any filter) and every subscription is stamped. */
export function srclatWrapWatch<F extends FsWatchFn>(fsWatchFn: F): F {
  const wrapped = (dir: string, opts: { recursive: boolean }, listener: (event: string, filename: string | null) => void) => {
    srclat('M0w', { dir, r: opts?.recursive === true })
    try {
      return fsWatchFn(dir, opts, (event, filename) => {
        srclat('M0', { dir, ev: event, name: filename == null ? null : String(filename) })
        listener(event, filename)
      })
    } catch (e) {
      srclat('M0w!', { dir, msg: e instanceof Error ? e.message : String(e) })
      throw e
    }
  }
  return wrapped as unknown as F
}
