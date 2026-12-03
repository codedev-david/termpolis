// RED STUB (SHELLFLAKE OF-6, not for landing): the kept console-list helper's API with today's behaviour, so the red
// tests fail one by one rather than at import. Every ask runs the helper once; a prime does nothing.
import type { ProcOptions } from './procHost'

export type ConsoleListMode = 'persistent' | 'spare' | 'oneshot'
export const CONSOLE_LIST_DEFAULT_MODE: Exclude<ConsoleListMode, 'oneshot'> = 'persistent'
export const CONSOLE_LIST_SERVE_ENV = 'TERMPOLIS_CONSOLE_LIST_SERVE'
export const CONSOLE_LIST_BACKOFF_MS = [250, 1_000, 4_000] as const
export const CONSOLE_LIST_CRASH_LIMIT = 3
export const CONSOLE_LIST_CRASH_WINDOW_MS = 60_000
export const CONSOLE_LIST_READY_MAX_MS = 20_000

export interface ConsoleListOutcome { stdout: string; stderr: string; error?: Error & { killed?: boolean; signal?: string } }

export interface ConsoleListServerDeps {
  spawn?: (...a: unknown[]) => unknown
  oneShot: (bin: string, args: string[], opts: ProcOptions) => Promise<ConsoleListOutcome>
  now?: () => number
  log?: (msg: string) => void
  mode?: Exclude<ConsoleListMode, 'oneshot'>
}

export interface ConsoleListServer {
  ask(bin: string, args: string[], opts: ProcOptions): Promise<ConsoleListOutcome>
  prime(bin: string, args: string[], opts: ProcOptions): Promise<boolean>
  mode(): ConsoleListMode
  helperPid(): number | null
  dispose(): void
}

export function createConsoleListServer(deps: ConsoleListServerDeps): ConsoleListServer {
  return {
    ask: (bin, args, opts) => deps.oneShot(bin, args, opts),
    prime: async () => false,
    mode: () => 'oneshot',
    helperPid: () => null,
    dispose: () => undefined,
  }
}
