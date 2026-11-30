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
// Never from userData, the temp folder, the working directory or a module search path: a .node file loaded
// from a folder the user (or anything running as the user) can write to would be code planted in Termpolis.
//
// loadWinJob() answers null, and the caller keeps today's taskkill path, when:
//   - this is not Windows;
//   - TERMPOLIS_NO_RUN_JOB=1 (the kill switch: a machine where the job breaks an agent can turn it off);
//   - the addon is not there, fails to load, or does not have the expected functions.

import { createRequire } from 'module'
import path from 'path'
import { app } from 'electron'

export const WINJOB_ADDON_NAME = 'termpolis_winjob.node'

/** The kill switch: TERMPOLIS_NO_RUN_JOB=1 turns run containment off and every run goes back to taskkill. */
export const NO_RUN_JOB_ENV = 'TERMPOLIS_NO_RUN_JOB'

/** Answered by assign() when the call could not be made at all (a bad pid, or the addon threw). */
export const ERROR_INVALID_PARAMETER = 87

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
  /** Puts `pid` in the job: 0, or the Win32 error code (5 = access denied, 87 = no such process or a bad pid).
   *  Call it in the same synchronous turn as the spawn, while the caller's child handle keeps the pid its own. */
  assign(pid: number): number
  /** Ends every process in the job. True when TerminateJobObject succeeded. */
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

/** Injection seams for tests. Production reads electron's app, process and the real require. */
export interface WinJobDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  isPackaged?: boolean
  resourcesPath?: string
  /** The folder that holds native/winjob in development (the repo root). */
  devRoot?: string
  load?: (absolutePath: string) => unknown
}

/** Where the addon must be, or null when that place is not an absolute path (nothing is loaded then). */
export function winJobAddonPath(deps: WinJobDeps = {}): string | null {
  const packaged = deps.isPackaged ?? app?.isPackaged === true
  const file = packaged
    ? path.join(deps.resourcesPath ?? process.resourcesPath ?? '', 'native', WINJOB_ADDON_NAME)
    : path.join(deps.devRoot ?? path.join(__dirname, '..', '..'), 'native', 'winjob', 'build', 'Release', WINJOB_ADDON_NAME)
  return path.isAbsolute(file) ? file : null
}

export function runJobDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[NO_RUN_JOB_ENV] ?? '').trim() === '1'
}

const requireAddon = (absolutePath: string): unknown => createRequire(import.meta.url)(absolutePath)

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
        return typeof code === 'number' ? code : ERROR_INVALID_PARAMETER
      } catch {
        return ERROR_INVALID_PARAMETER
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

/** The addon the default load found this run, cached: undefined until the first try. */
let cached: WinJobModule | null | undefined

/** Tests only: forget the cached load. */
export function _resetWinJobForTests(): void {
  cached = undefined
}

function tryLoad(deps: WinJobDeps): WinJobModule | null {
  let addon: unknown
  try {
    const file = winJobAddonPath(deps)
    if (file === null) return null
    addon = (deps.load ?? requireAddon)(file)
  } catch {
    return null
  }
  if (!isAddon(addon)) return null
  const loaded = addon
  return {
    createJob() {
      try { return wrapJob(loaded, loaded.createJob()) } catch { return null }
    },
  }
}

/**
 * The Job Object addon, or null (not Windows, the kill switch, or no usable addon). Loaded on first use and kept
 * for the run; the kill switch and the platform are read on every call. With deps (tests), nothing is cached.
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
