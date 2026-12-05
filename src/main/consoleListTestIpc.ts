import type { IpcMain } from 'electron'
import { ok, err } from './ipcResult'
import { terminalConsoleList } from './terminalManager'

/**
 * E2E only (SHELLFLAKE :425): the raw console list of one terminal's shell, read fresh, for e2e/compaction-reprime.spec.ts's
 * shellAlone tests. shellAlone answers only true or false, and a "not alone" can be a program that lived for a moment
 * (a transient pid) rather than the one the test started; with the pids the test can wait for a new one that is still
 * there on a second read, and record every other it sees.
 *
 * Inert test infrastructure: the channel exists only when BOTH NODE_ENV is 'test' AND TERMPOLIS_TEST_CONSOLE_LIST is '1',
 * the two the e2e launch sets, so no installed Termpolis ever has it (the preload exposes it on the same two). It reads
 * through the same console-list call shellAlone uses (pids only: no image names, no command lines, no process listing).
 */
export const CONSOLE_LIST_TEST_CHANNEL = 'test:console-list'
export const CONSOLE_LIST_TEST_SWITCH = 'TERMPOLIS_TEST_CONSOLE_LIST'

/** Whether this run may have the channel: a test run that asks for it, never otherwise. */
export function consoleListTestEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === 'test' && env[CONSOLE_LIST_TEST_SWITCH] === '1'
}

/** The console list of terminal `id`'s shell, and how many of those pids are the shell's own; null for no such terminal. */
export type ConsoleListReader = (id: string) => Promise<{ list: number[] | null; own: number | null } | null>

/** Registers the channel when the run may have it; returns whether it did. `read` defaults to terminalManager's, looked up
 *  when called, so a test's mock of terminalManager needs no export for it. */
export function registerConsoleListTestIpc(
  ipc: Pick<IpcMain, 'handle'>,
  env: NodeJS.ProcessEnv,
  read: ConsoleListReader = (id) => terminalConsoleList(id),
): boolean {
  if (!consoleListTestEnabled(env)) return false
  ipc.handle(CONSOLE_LIST_TEST_CHANNEL, async (_e: unknown, { id }: { id?: unknown } = {}) => {
    if (typeof id !== 'string' || !id) return err('Invalid terminal id')
    return ok(await read(id).catch(() => null))
  })
  return true
}
