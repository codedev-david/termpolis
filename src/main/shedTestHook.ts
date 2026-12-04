// The forced-SHED e2e hook (SRCSTALL). An e2e that measures typing or a file change while the event-loop governor sheds
// cannot stall the loop to get there (the stall is what it measures), so in a test run it may put the governor's
// registry into SHED directly. Like every TERMPOLIS_TEST_* hook it is inert unless NODE_ENV=test and the env var is
// exactly '1', and it is inert in a packaged build whatever the env says.
import { shedRegistry } from './loopGovernor'

/** Set to '1' (with NODE_ENV=test, in an unpackaged app) to install the hook. */
export const FORCE_SHED_ENV = 'TERMPOLIS_TEST_FORCE_SHED'
/** The main-process global an e2e calls through app.evaluate: globalThis.__termpolisTestForceShed(true | false). */
export const FORCE_SHED_GLOBAL = '__termpolisTestForceShed'

/** Installs the hook on `target` when allowed; returns whether it did. `setShed` is the registry's, and SHED is on
 *  only for exactly `true`. */
export function installForceShedHook(
  env: Record<string, string | undefined>,
  packaged: boolean,
  target: Record<string, unknown>,
  setShed: (on: boolean) => boolean,
): boolean {
  if (packaged || env.NODE_ENV !== 'test' || env[FORCE_SHED_ENV] !== '1') return false
  target[FORCE_SHED_GLOBAL] = (on: unknown): boolean => setShed(on === true)
  return true
}

/** index.ts's entry: the hook bound to the governor's process registry. Bound here, so index.ts imports from
 *  ./loopGovernor only the installer and the SHED wait (the footprint governorWiring.test.ts pins). */
export function installForceShed(env: Record<string, string | undefined>, packaged: boolean, target: Record<string, unknown>): boolean {
  return installForceShedHook(env, packaged, target, (on) => shedRegistry.setShed(on))
}
