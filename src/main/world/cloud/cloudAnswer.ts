// What both clouds' readers share: what a reader is, how the CLI's output is taken apart, and how gaps are kept. Output of an
// unexpected shape is skipped, never trusted.
import { MAX_CLOUD_GROUPS, type CloudChoices, type CloudId, type CloudPlace, type CloudProblem, type CloudSnapshot } from '../../../shared/world/cloud'
import { CloudError, type CloudCommand, type CloudRunner } from './cloudRun'

export interface CloudReader {
  id: CloudId
  /** The list on the turn-on screen. */
  commands: () => { command: string; why: string }[]
  /** Throws unless the closed list accepts every name of the place. */
  check: (place: CloudPlace) => void
  choices: (account?: string, region?: string, signal?: AbortSignal) => Promise<CloudChoices>
  /** Only listing the services themselves can fail the whole: anything else that fails, or that has more than is read, is
   *  noted in `problems` and the rest is shown. */
  read: (place: CloudPlace, now: () => number, signal?: AbortSignal) => Promise<CloudSnapshot>
}

const MAX_NAME = 200
export type Rec = Record<string, unknown>
export const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
export const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : [])
export const str = (v: unknown, max = MAX_NAME): string => (typeof v === 'string' ? v.slice(0, max) : '')
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)
export const time = (v: unknown): number | undefined => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : undefined }
export const byName = (a: { name: string }, z: { name: string }): number => (a.name < z.name ? -1 : a.name > z.name ? 1 : 0)

export function checkGroups(groups: readonly string[]): void {
  if (groups.length === 0 || groups.length > MAX_CLOUD_GROUPS) throw new Error(`Choose one to ${MAX_CLOUD_GROUPS} resource groups`)
}

/** Runs commands whose failure leaves a gap, not a failure of the whole. A cancel still stops everything. */
export function gapKeeper<C extends CloudCommand>(cloud: CloudRunner<C>, signal?: AbortSignal) {
  const problems = new Map<string, CloudProblem>()
  const note = (part: C['id'], kind: string): void => { problems.set(`${part} ${kind}`, { part, kind }) }
  const gap = (part: C['id'], e: unknown): null => {
    if (e instanceof CloudError && e.kind === 'cancelled') throw e
    note(part, e instanceof CloudError ? e.kind : 'failed')
    return null
  }
  /** `make` builds the command from names the cloud gave: one the list refuses is a gap too. */
  const ask = async (part: C['id'], make: () => C): Promise<unknown> => {
    try { return await cloud.run(make(), signal) } catch (e) { return gap(part, e) }
  }
  /** The items of a `{more, items}` answer. */
  const itemsOf = (part: C['id'], out: unknown): unknown[] => {
    if (!isRec(out)) return []
    if (out.more === true) note(part, 'more')
    return Array.isArray(out.items) ? out.items : []
  }
  const items = async (part: C['id'], make: () => C): Promise<Rec[]> => recs(itemsOf(part, await ask(part, make)))
  return { note, gap, ask, itemsOf, items, problems: (): CloudProblem[] => [...problems.values()] }
}
