import type { KeyValueStore } from './kv'

const KEY = 'unlock-guard'
/** The longest anyone is asked to wait between two tries. */
export const MAX_DELAY_MS = 5 * 60_000
/** Failures stop counting here; past it the wait is the maximum anyway. */
const MAX_COUNTED = 30

/** How long to wait after the n-th wrong passphrase in a row: 1 s, 2 s, 4 s ...
 *  doubling, capped at five minutes. */
export function delayAfterFailures(failures: number): number {
  if (failures < 1) return 0
  return Math.min(MAX_DELAY_MS, 1000 * 2 ** (failures - 1))
}

interface GuardState {
  failures: number
  until: number
}

function parse(raw: string | null): GuardState {
  if (raw === null) return { failures: 0, until: 0 }
  try {
    const value = JSON.parse(raw) as Partial<GuardState> | null
    if (
      value !== null &&
      typeof value === 'object' &&
      Number.isInteger(value.failures) &&
      Number.isFinite(value.until)
    ) {
      return {
        failures: Math.min(MAX_COUNTED, Math.max(0, value.failures as number)),
        until: value.until as number,
      }
    }
  } catch {
    // Unreadable counts as no history; the next failure writes a fresh one.
  }
  return { failures: 0, until: 0 }
}

/** Slows down guessing the passphrase through THIS page.
 *
 *  The count is kept beside the vault in the same browser storage, so it is not
 *  a defence against someone who copies the vault file and works offline: that
 *  is the job of the Argon2id cost in `vault.ts`. It is what stops the page
 *  itself being used as a guessing machine, and it survives a reload. */
export class UnlockGuard {
  constructor(
    private readonly store: KeyValueStore,
    private readonly now: () => number,
  ) {}

  /** Milliseconds until the next try is allowed; 0 means go ahead. */
  async remaining(): Promise<number> {
    const state = parse(await this.store.get(KEY))
    return Math.max(0, state.until - this.now())
  }

  /** Records a wrong passphrase and returns how long the page now makes the
   *  person wait. */
  async fail(): Promise<number> {
    const state = parse(await this.store.get(KEY))
    const failures = Math.min(MAX_COUNTED, state.failures + 1)
    const delay = delayAfterFailures(failures)
    await this.store.set(KEY, JSON.stringify({ failures, until: this.now() + delay }))
    return delay
  }

  /** The right passphrase: forget the history. */
  async succeed(): Promise<void> {
    await this.store.delete(KEY)
  }
}
