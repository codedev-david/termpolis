// The cloud layer's IPC (docs/superpowers/specs/2026-12-30-cloud-layer-design.md). Nothing here runs by itself: every
// command follows a press in the window, and none runs while the layer is off.
//   world:cloud-info    { root }                          → ok(CloudInfo)
//   world:cloud-on      { on }                            → ok(boolean)   (off also stops what runs and forgets every snapshot)
//   world:cloud-choices { subscription? }                 → ok(CloudChoices)
//   world:cloud-refresh { root, subscription?, groups? }  → ok(CloudSnapshot)  (where: as last time when left out)
//   world:cloud-cancel  { root }                          → ok(boolean)   (true when a refresh ran)
// Snapshots are held in memory only. Failures are answered in the words below, never the CLI's own.
import { err, ok } from '../../ipcResult'
import { MAX_CLOUD_GROUPS, type CloudInfo, type CloudSnapshot } from '../../../shared/world/cloud'
import type { WorldIpcMain } from '../ipc'
import type { CloudPlace, WorldSettingsStore } from '../worldSettings'
import { azResources, describeCommands } from './azCommands'
import { readChoices, readCloud } from './azRead'
import { CloudError, type CloudErrorKind, type AzRunner } from './azRun'

export const CLOUD_WORDS: Record<CloudErrorKind | 'off' | 'where', string> = {
  off: 'The cloud layer is off.',
  where: `Choose a subscription and one to ${MAX_CLOUD_GROUPS} resource groups.`,
  'not-installed': 'Lumopolis could not find the Azure CLI on this computer.',
  'signed-out': 'The Azure CLI is signed out. Sign in with "az login" in a terminal, then try again.',
  'no-access': 'Your Azure account may not read this. It needs the Reader role on the resource group.',
  'not-found': 'Azure could not find that subscription or resource group.',
  busy: 'Azure is answering too many requests right now. Try again in a minute.',
  timeout: 'Azure took too long to answer. Try again.',
  cancelled: 'Stopped.',
  'too-much': 'There is more here than Lumopolis can read at once. Choose fewer resource groups.',
  'bad-output': 'Lumopolis could not read what the Azure CLI answered.',
  failed: 'The Azure CLI could not answer. Try again.',
}
const MAX_SNAPSHOTS = 8

export interface CloudIpcDeps {
  az: AzRunner
  settings: Pick<WorldSettingsStore, 'get' | 'ready' | 'set'>
  /** The project key of a folder. */
  keyOf: (root: string) => string
  now: () => number
}

const fieldsOf = (args: unknown): Record<string, unknown> => (args && typeof args === 'object' ? (args as Record<string, unknown>) : {})
const failed = (e: unknown): ReturnType<typeof err> => err(CLOUD_WORDS[e instanceof CloudError ? e.kind : 'failed'])

/** A place whose every name the command list accepts, or null. */
function placeOf(subscription: unknown, groups: unknown): CloudPlace | null {
  if (typeof subscription !== 'string' || !Array.isArray(groups) || groups.length === 0 || groups.length > MAX_CLOUD_GROUPS) return null
  try {
    for (const g of groups) azResources(subscription, g as string)
    return { subscription, groups: [...new Set(groups as string[])] }
  } catch { return null }
}

/** Answers what was last read for a project: what a question about it carries. */
export function registerWorldCloudIpc(ipc: WorldIpcMain, deps: CloudIpcDeps): (root: string) => CloudSnapshot | null {
  const { az, settings, now } = deps
  const snapshots = new Map<string, CloudSnapshot>()
  const running = new Map<string, AbortController>()
  const isOn = async (): Promise<boolean> => { await settings.ready(); return settings.get().worldCloud }
  const keyOf = (args: unknown): string | null => { const r = fieldsOf(args).root; return typeof r === 'string' && r.trim() !== '' ? deps.keyOf(r) : null }

  ipc.handle('world:cloud-info', async (_e, args) => {
    const key = keyOf(args)
    if (key === null) return err('root required')
    const on = await isOn()
    const info: CloudInfo = { on, commands: describeCommands().map(({ command, why }) => ({ command, why })), place: new Map(Object.entries(settings.get().cloudPlaces)).get(key) ?? null, snapshot: snapshots.get(key) ?? null, busy: running.has(key) }
    return ok(info)
  })

  ipc.handle('world:cloud-on', async (_e, args) => {
    const { on } = fieldsOf(args)
    if (typeof on !== 'boolean') return err('on required')
    await settings.ready()
    settings.set({ worldCloud: on })
    if (!on) {
      for (const c of running.values()) c.abort()
      running.clear()
      snapshots.clear()
    }
    return ok(on)
  })

  ipc.handle('world:cloud-choices', async (_e, args) => {
    if (!(await isOn())) return err(CLOUD_WORDS.off)
    const { subscription } = fieldsOf(args)
    try { return ok(await readChoices(az, typeof subscription === 'string' ? subscription : undefined)) } catch (e) { return failed(e) }
  })

  ipc.handle('world:cloud-refresh', async (_e, args) => {
    const key = keyOf(args)
    if (key === null) return err('root required')
    if (!(await isOn())) return err(CLOUD_WORDS.off)
    const { subscription, groups } = fieldsOf(args)
    const places = settings.get().cloudPlaces
    const known = new Map(Object.entries(places)).get(key)
    const place = subscription === undefined && groups === undefined ? known && placeOf(known.subscription, known.groups) : placeOf(subscription, groups)
    if (!place) return err(CLOUD_WORDS.where)
    settings.set({ cloudPlaces: { ...places, [key]: place } })
    running.get(key)?.abort()
    const mine = new AbortController()
    running.set(key, mine)
    try {
      const snap = await readCloud(az, place, now, mine.signal)
      // Turned off, stopped or started again while the last answers came in: they are not kept.
      if (mine.signal.aborted) return err(CLOUD_WORDS.cancelled)
      snapshots.delete(key)
      snapshots.set(key, snap)
      if (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value as string)
      return ok(snap)
    } catch (e) {
      return mine.signal.aborted ? err(CLOUD_WORDS.cancelled) : failed(e)
    } finally {
      if (running.get(key) === mine) running.delete(key)
    }
  })

  ipc.handle('world:cloud-cancel', (_e, args) => {
    const key = keyOf(args)
    const run = key === null ? undefined : running.get(key)
    run?.abort()
    return ok(run !== undefined)
  })

  return (root) => snapshots.get(deps.keyOf(root)) ?? null
}
