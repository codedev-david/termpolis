// Removing a world from the Lumopolis home deletes what Termpolis kept for it (privacy audit B3): its saved map and the
// stage cache beside it, their broken copies, its notes, and for a cloned repository the clone, for a design the
// design and its working folder. Nothing outside `<userData>/world` is ever deleted: every path is checked to be
// strictly inside that folder, as written and as its real path, before it is removed. A project's own folder is never
// touched. The label cache is keyed by prompt and shared by every world, so it is left to its own 90-day expiry.
// The registry is not trusted either (review of B3): a clone is deleted only from strictly inside world/repos, a design
// only when its key is design:<id> and its id a plain name, and a map file, clone or design folder another registered
// world still uses is kept. Anything else is skipped and logged, never deleted.
// Main process only, no Electron (the paths come in as arguments).
import { createHash } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import type { WorldEntry, WorldSource } from '../../shared/world/types'
import { isInside } from './folderSafety'
import { isBackupOf } from './storeFiles'
import { worldFileName } from './worldStore'

export interface ForgetDeps {
  readdir?(dir: string): Promise<string[]>
  rm?(p: string, opts: { recursive: boolean; force: boolean; maxRetries: number }): Promise<void>
  realpath?(p: string): Promise<string>
  isWindows?: boolean
  /** Where a skipped deletion is logged (default console.warn). */
  log?(msg: string): void
}

/** A design id that names one folder in world/designs: never empty, `.`, `..` or a path. */
export const DESIGN_ID_RE = /^[A-Za-z0-9_-]+$/

/** Whether `p` is strictly inside `world`: not the folder itself, nothing beside or above it. */
const strictlyInside = (world: string, p: string, isWindows?: boolean): boolean => isInside(world, p, isWindows) && !isInside(p, world, isWindows)

/**
 * Deletes the stored data of the world `key` (with its source, when the home still listed one) under `userData`.
 * `remaining` is every world still registered: what one of them shares with `key` (a map file name, which
 * worldFileName maps lossily, a clone or a design folder) is kept. Every deletion is tried; the ones that failed are
 * thrown together at the end. A path outside `<userData>/world` is refused and counted as a failure, never removed.
 */
export async function forgetWorldData(
  userData: string,
  key: string,
  source: WorldSource | undefined,
  remaining: readonly Pick<WorldEntry, 'key' | 'source'>[],
  deps: ForgetDeps = {}
): Promise<void> {
  const readdir = deps.readdir ?? ((d: string) => fsp.readdir(d))
  const rm = deps.rm ?? ((p: string, o: { recursive: boolean; force: boolean; maxRetries: number }) => fsp.rm(p, o))
  const realpath = deps.realpath ?? ((p: string) => fsp.realpath(p))
  const log = deps.log ?? ((msg: string) => console.warn(msg))
  const world = join(userData, 'world')
  const others = remaining.filter((e) => e.key !== key)
  const same = (a: string, b: string): boolean => isInside(a, b, deps.isWindows) && isInside(b, a, deps.isWindows)
  const names = (dir: string): Promise<string[]> => readdir(dir).catch((): string[] => [])

  const targets: string[] = []
  const name = worldFileName(key)
  const fileOf = (k: string): string | null => {
    try {
      return worldFileName(k)
    } catch {
      return null
    }
  }
  if (others.some((e) => fileOf(e.key) === name)) log(`[world] kept the map file ${name}: another world in the list maps to the same file`)
  else {
    const inWorld = await names(world)
    for (const base of [name, `${name}.stages.json`]) {
      targets.push(join(world, base))
      for (const n of inWorld) if (isBackupOf(base, n)) targets.push(join(world, n))
    }
  }
  // Notes: `<sha256(key)>.json`, its record of claims copied away (.moved) and its broken copies all start with that name.
  const notes = `${createHash('sha256').update(key).digest('hex')}.json`
  const annotations = join(world, 'annotations')
  for (const n of await names(annotations)) if (n === notes || n.startsWith(`${notes}.`)) targets.push(join(annotations, n))
  if (source?.kind === 'git') {
    const repos = join(world, 'repos')
    if (!strictlyInside(repos, source.root, deps.isWindows)) log(`[world] skipped deleting the clone of ${key}: its folder is not inside ${repos}`)
    else if (others.some((e) => e.source.kind === 'git' && same(e.source.root, source.root))) log(`[world] kept the clone of ${key}: another world in the list uses it`)
    else targets.push(source.root)
  }
  if (source?.kind === 'design') {
    if (key !== `design:${source.id}` || !DESIGN_ID_RE.test(source.id)) log(`[world] skipped deleting the design of ${key}: its id does not match its key, or is not a plain name`)
    else if (others.some((e) => e.source.kind === 'design' && e.source.id === source.id)) log(`[world] kept the design of ${key}: another world in the list uses it`)
    else targets.push(join(world, 'designs', source.id))
  }

  const failed: string[] = []
  const realWorld = await realpath(world).catch(() => world)
  // Every target is strictly inside the world folder as written: a map or notes file is a plain name in it
  // (worldFileName and a hash), a clone was checked against world/repos and a design id is a plain name.
  for (const target of targets) {
    // Its real path too, so a link inside the world folder never leads the delete out of it; a missing path has none.
    const real = await realpath(target).catch(() => null)
    if (real !== null && !strictlyInside(realWorld, real, deps.isWindows)) {
      failed.push(`${target} (outside the world folder)`)
      continue
    }
    try {
      await rm(target, { recursive: true, force: true, maxRetries: 3 })
    } catch (e) {
      failed.push(`${target} (${e instanceof Error ? e.message : String(e)})`)
    }
  }
  if (failed.length > 0) throw new Error(`could not delete the stored data of ${key}: ${failed.join('; ')}`)
}
