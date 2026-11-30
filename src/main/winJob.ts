// winJob.ts
//
// The Windows Job Object addon (native/winjob/winjob.c, termpolis_winjob.node): one job per agent run, so a
// Cancel can end the run's whole process tree with one call (PRC2, job-object-design.md). This module only
// finds and loads the addon and wraps it so nothing it does can throw at a caller. Nothing in the app calls it
// yet (PRC2 round 2 wires it into processTree and secondOpinionDeliver).
//
// The addon is loaded by ABSOLUTE path and from two places only, both inside the install or the source tree:
//   - packaged: <resourcesPath>/native/termpolis_winjob.node (electron-builder extraResources);
//   - development: <repo>/native/winjob/build/Release/termpolis_winjob.node (node-gyp's output).
// Never from userData, the temp folder, the working directory or a module search path. Only that exact file is
// loaded, with process.dlopen: it must be a regular file (not a link), and its real path must be EXACTLY the real
// path of the root (the resources folder, or the repo) with the fixed path above joined on, compared as strings on
// every OS. Both sides are canonicalised by the same call, so a root reached by another name (an 8.3 short name, a
// subst or mapped drive, a \\?\ prefix, a junction to the whole root, a root in other case) still loads, while a
// linked folder below the root, or a folder whose real name differs from the fixed one even only in case, is
// refused. No module search runs, so a planted termpolis_winjob.node.js, a termpolis_winjob.node/ folder (index.js,
// package.json) or a link to a file elsewhere is never loaded or run. A refused or failed load is logged once (the
// main log; a refusal names only the two paths it compared).
// What this does NOT cover:
//   - A file swapped in at that exact path. In a per-user install the resources folder is itself writable by the
//     user, so anything running as the user could replace the addon there just as it could replace app.asar; that
//     is for code signing and the install location, not for this loader.
//   - The moment between the checks and the load (an accepted limit). process.dlopen takes only a path, so the file
//     or a folder on its path could be swapped after the checks and before the load. Doing that needs write access
//     to the install folder, and with that app.asar can be replaced anyway.
//   - An install on a UNC path or a mapped network share (an accepted limit). The checks then read the share's
//     answers, and whoever controls the share controls what loads, as they would control app.asar there.
//
// loadWinJob() answers null, and the caller keeps today's taskkill path, when:
//   - this is not Windows;
//   - TERMPOLIS_NO_RUN_JOB=1 (the kill switch: a machine where the job breaks an agent can turn it off);
//   - the addon is not there, is refused, fails to load, or does not have the expected functions.

import { lstatSync, realpathSync } from 'fs'
import path from 'path'
import { app } from 'electron'

export const WINJOB_ADDON_NAME = 'termpolis_winjob.node'

/** Where the addon sits under its root: packaged (under resourcesPath) and in development (under the repo). */
const PACKAGED_PLACE = ['native', WINJOB_ADDON_NAME] as const
const DEV_PLACE = ['native', 'winjob', 'build', 'Release', WINJOB_ADDON_NAME] as const

/** The kill switch: TERMPOLIS_NO_RUN_JOB=1 turns run containment off and every run goes back to taskkill. */
export const NO_RUN_JOB_ENV = 'TERMPOLIS_NO_RUN_JOB'

/** Answered by assign() for a pid that is not a whole number from 1 up (Windows' ERROR_INVALID_PARAMETER). */
export const ERROR_INVALID_PARAMETER = 87

/** Answered by assign() when the addon threw or answered something that is not a number. Bit 29 marks an
 *  application-defined code, so it is never a Win32 error the addon passed on (87 reads as "no such pid"). */
export const ERROR_WINJOB_ADDON_FAILED = 0x20000001

/** The exit code of every process a job's terminate() ends: "cancelled by Termpolis" (kRunCancelledExitCode in
 *  winjob.c, which winjobStatic.test.ts holds to this value). Bit 29: application-defined, never a Windows status. */
export const RUN_CANCELLED_EXIT_CODE = 0x20005450

/** The addon's own surface, exactly as winjob.c exports it. */
export interface WinJobAddon {
  createJob(): unknown
  assign(job: unknown, pid: number): number
  terminate(job: unknown): number
  activeCount(job: unknown): number
  close(job: unknown): void
}

/** One run's job. No method throws. */
export interface WinJob {
  /** Puts `pid` in the job: 0, the Win32 error code (5 = access denied, 87 = no such process or a bad pid), or
   *  ERROR_WINJOB_ADDON_FAILED when the addon failed.
   *  Call it in the same synchronous turn as the spawn, while the caller's child handle keeps the pid its own. */
  assign(pid: number): number
  /** Ends every process in the job, each with RUN_CANCELLED_EXIT_CODE. True when TerminateJobObject succeeded. */
  terminate(): boolean
  /** How many processes are in the job now; -1 when that cannot be read (a closed job, a failed call). */
  activeCount(): number
  /** Closes the job's handle, which ends every process still in it (KILL_ON_JOB_CLOSE). Safe to repeat. */
  close(): void
}

export interface WinJobModule {
  /** A new, empty job, or null when the addon could not make one. */
  createJob(): WinJob | null
}

/** Injection seams for tests. Production reads electron's app and process, and loads with loadAddonFile. */
export interface WinJobDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  isPackaged?: boolean
  resourcesPath?: string
  /** The folder that holds native/winjob in development (the repo root). */
  devRoot?: string
  load?: (absolutePath: string) => unknown
  /** Where a refused or failed load is reported. Production: the main log. */
  log?: (line: string) => void
}

interface AddonPlace { root: string; inside: readonly string[]; file: string }

/** The addon's root and its fixed place under it, or null when the root is not an absolute path. */
function addonPlace(deps: WinJobDeps): AddonPlace | null {
  const packaged = deps.isPackaged ?? app?.isPackaged === true
  const root = packaged ? deps.resourcesPath ?? process.resourcesPath ?? '' : deps.devRoot ?? path.join(__dirname, '..', '..')
  if (!path.isAbsolute(root)) return null
  const inside = packaged ? PACKAGED_PLACE : DEV_PLACE
  return { root, inside, file: path.join(root, ...inside) }
}

/** Where the addon must be, or null when that place is not an absolute path (nothing is loaded then). */
export function winJobAddonPath(deps: WinJobDeps = {}): string | null {
  return addonPlace(deps)?.file ?? null
}

export function runJobDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[NO_RUN_JOB_ENV] ?? '').trim() === '1'
}

/** A load refused by the checks in loadAddonFile. Its message names at most the two paths it compared. */
class WinJobRefusal extends Error {}

/**
 * Loads exactly `root`/`inside` as a native module, or throws. It must be a regular file itself (lstat: a symlink
 * is not followed), and its real path must be exactly the real path of `root` with `inside` joined on: the same
 * string, on every OS. So the root may be reached by any name, but nothing below it may be a link, and a folder
 * whose real name differs from `inside` even only in case is refused. Then process.dlopen loads that real path into
 * a bare module: unlike require there is no module search, so nothing next to it (a .node.js, a folder's index.js
 * or package.json) is ever tried.
 */
function loadAddonFile(root: string, inside: readonly string[]): unknown {
  const file = path.join(root, ...inside)
  if (!lstatSync(file).isFile()) throw new WinJobRefusal(`${file} is not a regular file`)
  const real = realpathSync.native(file)
  const expected = path.join(realpathSync.native(root), ...inside)
  if (real !== expected) throw new WinJobRefusal(`its real path ${real} is not ${expected}`)
  // dlopen searches the library path for a name that is not absolute; only an absolute path is loaded as given.
  if (!path.isAbsolute(real)) throw new WinJobRefusal(`its real path ${real} is not an absolute path`)
  const holder = { exports: {} as unknown }
  process.dlopen(holder, real)
  return holder.exports
}

/** Why a load failed, for the log: a refusal's own words, an error's code, and nothing else of the error. It never
 *  throws: a thrown value whose code getter throws, or a proxy whose prototype cannot be read, is still an answer. */
function failureOf(err: unknown): string {
  try {
    if (err instanceof WinJobRefusal) return err.message
    const code = err instanceof Error ? (err as NodeJS.ErrnoException).code : undefined
    return typeof code === 'string' ? code : 'an error without a code'
  } catch {
    return 'an error whose code could not be read'
  }
}

function isAddon(value: unknown): value is WinJobAddon {
  if (value === null || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return ['createJob', 'assign', 'terminate', 'activeCount', 'close'].every((k) => typeof v[k] === 'function')
}

function wrapJob(addon: WinJobAddon, handle: unknown): WinJob {
  return {
    assign(pid) {
      if (!Number.isInteger(pid) || pid < 1) return ERROR_INVALID_PARAMETER
      try {
        const code = addon.assign(handle, pid)
        return typeof code === 'number' ? code : ERROR_WINJOB_ADDON_FAILED
      } catch {
        return ERROR_WINJOB_ADDON_FAILED
      }
    },
    terminate() {
      try { return addon.terminate(handle) === 0 } catch { return false }
    },
    activeCount() {
      try {
        const n = addon.activeCount(handle)
        return typeof n === 'number' && n >= 0 ? n : -1
      } catch {
        return -1
      }
    },
    close() {
      try { addon.close(handle) } catch { /* already closed, or the addon failed: the finalizer still closes it */ }
    },
  }
}

/** The default load's answer this launch, cached: undefined until the first try, then the module, or null when it
 *  was missing or failed. A failure is kept too, so the load (sync file calls) runs once per launch at most. */
let cached: WinJobModule | null | undefined

/** Tests only: forget the cached load. */
export function _resetWinJobForTests(): void {
  cached = undefined
}

/** One load, start to finish: the place, the file checks, the load and the check of what it exports. Any failure,
 *  a throwing export included, is null and one log line, so the default load's cache keeps it too. */
function tryLoad(deps: WinJobDeps): WinJobModule | null {
  // console.warn, not appLog: index.ts mirrors main's console into the main log (captureConsole) before anything
  // calls loadWinJob, and an appLog import here moves Lumopolis's clustering of src/ (worldAcceptance, OF-4).
  const log = deps.log ?? ((line: string): void => console.warn(line))
  const off = (why: string): null => {
    log(`winjob: run containment is off this launch, the Job Object addon was not loaded: ${why}`)
    return null
  }
  try {
    const place = addonPlace(deps)
    if (place === null) return off('its folder is not an absolute path')
    const addon = deps.load ? deps.load(place.file) : loadAddonFile(place.root, place.inside)
    if (!isAddon(addon)) return off('it does not export the expected functions')
    const loaded: WinJobAddon = addon
    return {
      createJob() {
        try { return wrapJob(loaded, loaded.createJob()) } catch { return null }
      },
    }
  } catch (err) {
    return off(failureOf(err))
  }
}

/**
 * The Job Object addon, or null (not Windows, the kill switch, or no usable addon). Loaded on first use and kept
 * for the launch, a failed or missing load included; the kill switch and the platform are read on every call. With deps (tests), nothing is cached.
 * Never throws.
 */
export function loadWinJob(deps?: WinJobDeps): WinJobModule | null {
  try {
    if ((deps?.platform ?? process.platform) !== 'win32') return null
    if (runJobDisabled(deps?.env)) return null
    if (deps) return tryLoad(deps)
    if (cached === undefined) cached = tryLoad({})
    return cached
  } catch {
    return null
  }
}
