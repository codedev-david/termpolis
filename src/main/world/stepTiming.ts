// Step timing for a main-process handler, for e2e runs only. Like every TERMPOLIS_TEST_* hook it is inert
// outside a test run (NODE_ENV=test and TERMPOLIS_TEST_TIMING=1), so an env var on a user's machine
// never makes the app log.

export interface StepTimer {
  /** Ends the step that began at the last mark (or at the start): `name` is how long it took. */
  mark(name: string): void
  /** Writes the line: `[timing] <label> <step>=<ms>ms ... total=<ms>ms`. Writes nothing when no step was marked. */
  done(): void
}

const NOOP: StepTimer = { mark() {}, done() {} }

/**
 * A timer for the steps of `label`, or a no-op unless this is a test run that asked for timing. `now` and `write`
 * are parameters for the unit test; the app passes neither (performance.now, console.log).
 */
export function stepTimer(
  label: string,
  env: Record<string, string | undefined>,
  now: () => number = () => performance.now(),
  write: (line: string) => void = (line) => console.log(line),
): StepTimer {
  if (env.NODE_ENV !== 'test' || env.TERMPOLIS_TEST_TIMING !== '1') return NOOP
  const start = now()
  let last = start
  const steps: string[] = []
  return {
    mark(name) {
      const at = now()
      steps.push(`${name}=${Math.round(at - last)}ms`)
      last = at
    },
    done() {
      if (steps.length === 0) return
      write(`[timing] ${label} ${steps.join(' ')} total=${Math.round(last - start)}ms`)
    },
  }
}
