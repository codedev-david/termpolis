// The cloud layer's IPC (docs/superpowers/specs/2026-12-30-cloud-layer-design.md). Nothing here runs by itself: every
// command follows a press in the window, and none runs for a cloud that is off.
//   world:cloud-info    { root }                                      → ok(CloudInfo)
//   world:cloud-on      { cloud, on }                                 → ok(boolean)   (off also stops what runs and forgets every snapshot of that cloud)
//   world:cloud-choices { cloud, account?, region? }                  → ok(CloudChoices)
//   world:cloud-refresh { root, cloud?, account?, region?, groups? }  → ok(CloudSnapshot)  (where: as last time when only root is given)
//   world:cloud-cancel  { root }                                      → ok(boolean)   (true when a refresh ran)
// Snapshots are held in memory only. Failures are answered in the words below, never the CLI's own.
import { err, ok } from '../../ipcResult'
import { CLOUD_IDS, CLOUD_NAMES, MAX_CLOUD_GROUPS, isCloudId, type CloudId, type CloudInfo, type CloudPlace, type CloudSnapshot } from '../../../shared/world/cloud'
import type { WorldIpcMain } from '../ipc'
import type { WorldSettingsStore } from '../worldSettings'
import type { CloudReader } from './cloudAnswer'
import { CloudError, type CloudErrorKind } from './cloudRun'

type Words = Record<CloudErrorKind | 'off' | 'where', string>
const sharedWords = (cloud: CloudId) => ({
  off: `${CLOUD_NAMES[cloud]} is turned off in Lumopolis.`,
  busy: `${CLOUD_NAMES[cloud]} is answering too many requests right now. Try again in a minute.`,
  timeout: `${CLOUD_NAMES[cloud]} took too long to answer. Try again.`,
  cancelled: 'Stopped.',
  'bad-output': `Lumopolis could not read what the ${CLOUD_NAMES[cloud]} CLI answered.`,
  failed: `The ${CLOUD_NAMES[cloud]} CLI could not answer. Try again.`,
})
export const CLOUD_WORDS: Record<CloudId, Words> = {
  azure: {
    ...sharedWords('azure'),
    where: `Choose a subscription and one to ${MAX_CLOUD_GROUPS} resource groups.`,
    'not-installed': 'Lumopolis could not find the Azure CLI on this computer.',
    'too-old': 'The Azure CLI on this computer is too old for this. Update it, then try again.',
    'signed-out': 'The Azure CLI is signed out. Sign in with "az login" in a terminal, then try again.',
    'no-access': 'Your Azure account may not read this. It needs the Reader role on the resource group.',
    'not-found': 'Azure could not find that subscription or resource group.',
    'too-much': 'There is more here than Lumopolis can read at once. Choose fewer resource groups.',
  },
  aws: {
    ...sharedWords('aws'),
    where: `Choose a profile, a region and one to ${MAX_CLOUD_GROUPS} stacks or resource groups.`,
    'not-installed': 'Lumopolis could not find the AWS CLI on this computer. It needs version 2.',
    'too-old': 'The AWS CLI on this computer is too old for this. Update it to the newest version 2, then try again.',
    'signed-out': 'The AWS CLI is not signed in to this profile. Sign in in a terminal (with SSO: "aws sso login --profile" and the profile\'s name), then try again.',
    'no-access': 'This AWS profile may not read this. It needs a read-only role such as ViewOnlyAccess.',
    'not-found': 'AWS could not find that profile, stack or resource group.',
    'too-much': 'There is more here than Lumopolis can read at once. Choose fewer stacks or resource groups.',
  },
}
const MAX_SNAPSHOTS = 8

export interface CloudIpcDeps {
  clouds: Record<CloudId, CloudReader>
  settings: Pick<WorldSettingsStore, 'get' | 'ready' | 'set'>
  /** The project key of a folder. */
  keyOf: (root: string) => string
  now: () => number
}

const fieldsOf = (args: unknown): Record<string, unknown> => (args && typeof args === 'object' ? (args as Record<string, unknown>) : {})
const failed = (cloud: CloudId, e: unknown): ReturnType<typeof err> => err(CLOUD_WORDS[cloud][e instanceof CloudError ? e.kind : 'failed'])

/** A place whose every name the cloud's command list accepts, or null. */
function placeOf(reader: CloudReader, { account, region, groups }: Record<string, unknown>): CloudPlace | null {
  if (typeof account !== 'string' || !Array.isArray(groups) || groups.length === 0 || groups.length > MAX_CLOUD_GROUPS || !groups.every((g) => typeof g === 'string')) return null
  const place: CloudPlace = { cloud: reader.id, account, ...(typeof region === 'string' && region !== '' ? { region } : {}), groups: [...new Set(groups)] }
  try { reader.check(place); return place } catch { return null }
}

export interface WorldCloudLayer {
  /** What was last read for a project: what a question about it carries. */
  snapshotOf(root: string): CloudSnapshot | null
  /** Drops what is kept for a world that left the list: its place, its picture, and a read under way. */
  forget(key: string): Promise<void>
}
export function registerWorldCloudIpc(ipc: WorldIpcMain, deps: CloudIpcDeps): WorldCloudLayer {
  const { clouds, settings, now } = deps
  const snapshots = new Map<string, CloudSnapshot>()
  const running = new Map<string, { cloud: CloudId; stop: AbortController }>()
  const isOn = async (cloud: CloudId): Promise<boolean> => { await settings.ready(); return settings.get().worldClouds.includes(cloud) }
  const keyOf = (args: unknown): string | null => { const r = fieldsOf(args).root; return typeof r === 'string' && r.trim() !== '' ? deps.keyOf(r) : null }

  ipc.handle('world:cloud-info', async (_e, args) => {
    const key = keyOf(args)
    if (key === null) return err('root required')
    await settings.ready()
    const on = settings.get().worldClouds
    const info: CloudInfo = {
      clouds: CLOUD_IDS.map((id) => ({ id, on: on.includes(id), commands: clouds[id].commands() })),
      place: new Map(Object.entries(settings.get().cloudPlaces)).get(key) ?? null, snapshot: snapshots.get(key) ?? null, busy: running.get(key)?.cloud ?? null,
    }
    return ok(info)
  })

  ipc.handle('world:cloud-on', async (_e, args) => {
    const { cloud, on } = fieldsOf(args)
    if (!isCloudId(cloud) || typeof on !== 'boolean') return err('cloud and on required')
    await settings.ready()
    const others = settings.get().worldClouds.filter((c) => c !== cloud)
    settings.set({ worldClouds: on ? [...others, cloud] : others })
    if (!on) {
      for (const [key, run] of running) if (run.cloud === cloud) { run.stop.abort(); running.delete(key) }
      for (const [key, snap] of snapshots) if (snap.cloud === cloud) snapshots.delete(key)
    }
    return ok(on)
  })

  ipc.handle('world:cloud-choices', async (_e, args) => {
    const { cloud, account, region } = fieldsOf(args)
    if (!isCloudId(cloud)) return err('cloud required')
    if (!(await isOn(cloud))) return err(CLOUD_WORDS[cloud].off)
    try { return ok(await clouds[cloud].choices(typeof account === 'string' ? account : undefined, typeof region === 'string' ? region : undefined)) } catch (e) { return failed(cloud, e) }
  })

  ipc.handle('world:cloud-refresh', async (_e, args) => {
    const key = keyOf(args)
    if (key === null) return err('root required')
    await settings.ready()
    const { root: _root, ...given } = fieldsOf(args)
    const where = Object.keys(given).length > 0 ? given : { ...new Map(Object.entries(settings.get().cloudPlaces)).get(key) }
    const { cloud } = where
    if (!isCloudId(cloud)) return err('Choose where to look first.')
    if (!(await isOn(cloud))) return err(CLOUD_WORDS[cloud].off)
    const place = placeOf(clouds[cloud], where)
    if (!place) return err(CLOUD_WORDS[cloud].where)
    running.get(key)?.stop.abort()
    const stop = new AbortController(), mine = { cloud, stop }
    running.set(key, mine)
    try {
      const snap = await clouds[cloud].read(place, now, stop.signal)
      // Turned off, stopped or started again while the last answers came in: they are not kept.
      if (stop.signal.aborted) return err(CLOUD_WORDS[cloud].cancelled)
      // Only now: a place that could not be read never goes with the picture of the one before.
      settings.set({ cloudPlaces: { ...settings.get().cloudPlaces, [key]: place } })
      snapshots.delete(key)
      snapshots.set(key, snap)
      if (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value as string)
      return ok(snap)
    } catch (e) {
      return stop.signal.aborted ? err(CLOUD_WORDS[cloud].cancelled) : failed(cloud, e)
    } finally {
      if (running.get(key) === mine) running.delete(key)
    }
  })

  ipc.handle('world:cloud-cancel', (_e, args) => {
    const key = keyOf(args)
    const run = key === null ? undefined : running.get(key)
    run?.stop.abort()
    return ok(run !== undefined)
  })

  return {
    snapshotOf: (root) => snapshots.get(deps.keyOf(root)) ?? null,
    forget: async (key) => {
      running.get(key)?.stop.abort()
      running.delete(key)
      snapshots.delete(key)
      await settings.ready()
      const { [key]: gone, ...others } = settings.get().cloudPlaces
      if (gone) settings.set({ cloudPlaces: others })
    },
  }
}
