// DIAG-W4 (never lands): a step trace of one ask, for a soak that reads a red. When the environment
// variable below names a file, each call appends one line there (the wall clock, a monotonic
// millisecond count, the step). With it unset a call does nothing. It writes no console output.
import { appendFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'

export const DIAG_TRACE_ENV = 'TERMPOLIS_DIAG_TRACE'

export function dtrace(step: string): void {
  const file = process.env[DIAG_TRACE_ENV]
  if (!file) return
  try {
    appendFileSync(file, `${Date.now()} ${performance.now().toFixed(1)} ${step}\n`)
  } catch {
    /* a trace is best effort */
  }
}
