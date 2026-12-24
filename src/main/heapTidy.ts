// heapTidy.ts
//
// Clean up after a job that left a lot of garbage in the main process, while the memory is still cheap to touch.
//
// V8 cleans the old part of its heap when it next needs the room. After an 88 MB conversation file that was more than three
// minutes later, with 100 MB of it still lying there; the computer had run out of memory meanwhile, the garbage was on the disk,
// and main stood still 5.6 s to read it back (Windows, 2026-12-23). At once it takes about 10 ms, and 100 ms with 226 MB in use.
import v8 from 'v8'
import vm from 'vm'

/** What a job has to leave behind to be cleaned up after. A pass over a real 60-90 MB session, mostly tool results, leaves less. */
export const TIDY_GROWTH_BYTES = 48 * 1024 * 1024

let gc: ((opts: { type: 'major'; execution: 'async' }) => unknown) | undefined

/** One full clean-up, asked of V8. The flag only makes the function reachable from a new context: nothing in the app gets a `gc`. */
export async function requestCleanUp(): Promise<void> {
  if (!gc) {
    v8.setFlagsFromString('--expose-gc')
    gc = vm.runInNewContext('gc') as typeof gc
  }
  await gc?.({ type: 'major', execution: 'async' })
}

export interface TidyDeps {
  heapUsed?: () => number
  cleanUp?: () => Promise<void>
  /** Waited for first (nobody is typing). */
  quiet?: () => Promise<unknown>
  /** The app is quitting: leave it. */
  stopped?: () => boolean
  log?: (line: string) => void
}

/** Runs `work` and cleans up after it when it left TIDY_GROWTH_BYTES or more. Its result or its error is what the caller gets. */
export async function tidyAfter<T>(work: () => Promise<T>, deps: TidyDeps = {}): Promise<T> {
  const heapUsed = deps.heapUsed ?? ((): number => process.memoryUsage().heapUsed)
  const before = heapUsed()
  const result = await work()
  try {
    const left = heapUsed()
    if (left - before >= TIDY_GROWTH_BYTES && !deps.stopped?.()) {
      await deps.quiet?.()
      const from = Date.now()
      await (deps.cleanUp ?? requestCleanUp)()
      const mb = (bytes: number): number => Math.round(bytes / 1024 / 1024)
      const log = deps.log ?? ((line: string): void => console.log(line))
      log(`[mneme] cleaned up after a large read: ${mb(left)} -> ${mb(heapUsed())} MB in ${Date.now() - from} ms`)
    }
  } catch { /* V8 does it in its own time, as before */ }
  return result
}
