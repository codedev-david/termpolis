// winJob.ts with a fake addon (PRC2 rounds 1 and 1b): where the Job Object addon is loaded from, that only that
// exact file is ever loaded (never what a module search would find next to it), when loadWinJob answers null, the
// kill switch, the cached first load, and that no call into it can throw at a caller. process.dlopen is spied on, so
// no native code runs here, on any OS. The real addon and real processes are in winJob.process.test.ts (Windows CI).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'

const H = vi.hoisted(() => ({ app: { isPackaged: false } as { isPackaged: boolean } | undefined }))
vi.mock('electron', () => ({
  get app() { return H.app },
}))

import {
  loadWinJob, winJobAddonPath, runJobDisabled, _resetWinJobForTests,
  WINJOB_ADDON_NAME, NO_RUN_JOB_ENV, ERROR_INVALID_PARAMETER, ERROR_WINJOB_ADDON_FAILED, RUN_CANCELLED_EXIT_CODE,
  type WinJobAddon, type WinJobDeps,
} from '../../src/main/winJob'

const REPO = resolve(__dirname, '..', '..')
const DEV_ADDON = join(REPO, 'native', 'winjob', 'build', 'Release', WINJOB_ADDON_NAME)
const RESOURCES = join(tmpdir(), 'tp-winjob-resources')
const PACKAGED_ADDON = join(RESOURCES, 'native', WINJOB_ADDON_NAME)

/** A fake addon that records its calls. Each job is a plain token object. */
function fakeAddon(over: Partial<WinJobAddon> = {}): WinJobAddon & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    createJob: () => { calls.push('createJob'); return { token: 1 } },
    assign: (_job, pid) => { calls.push(`assign ${pid}`); return 0 },
    terminate: () => { calls.push('terminate'); return 0 },
    activeCount: () => { calls.push('activeCount'); return 3 },
    close: () => { calls.push('close') },
    ...over,
  }
}

function deps(over: WinJobDeps = {}): WinJobDeps & { loaded: string[] } {
  const loaded: string[] = []
  const addon = fakeAddon()
  return { platform: 'win32', env: {}, isPackaged: false, devRoot: REPO, load: (p) => { loaded.push(p); return addon }, loaded, ...over }
}

const realPlatform = process.platform
const realResources = (process as { resourcesPath?: string }).resourcesPath

/** Fresh resource folders, canonical from the start (macOS's tmpdir is a symlink, a Windows runner's a short name). */
const bases: string[] = []
function resourcesDir(): { base: string; native: string } {
  const base = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'tp-winjob-res-')))
  bases.push(base)
  const native = join(base, 'native')
  mkdirSync(native)
  return { base, native }
}

/** What a planted module would do if it ever ran: set this global. It must stay unset. */
const SENTINEL = '__tpWinjobPlantedRan'
const PLANTED = `globalThis.${SENTINEL} = true; module.exports = { createJob() {}, assign() {}, terminate() {}, activeCount() {}, close() {} }`
const planted = (): unknown => (globalThis as Record<string, unknown>)[SENTINEL]

/** process.dlopen, spied: by default it "loads" a fake addon, so no native code runs. */
function spyDlopen(impl?: (module: object, file: string) => void) {
  return vi.spyOn(process, 'dlopen').mockImplementation(impl ?? ((module: object) => { (module as { exports: unknown }).exports = fakeAddon() }))
}

const packagedAt = (base: string): WinJobDeps => ({ platform: 'win32', env: {}, isPackaged: true, resourcesPath: base })

beforeEach(() => {
  _resetWinJobForTests()
  H.app = { isPackaged: false }
})
afterEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(process, 'platform', { value: realPlatform })
  ;(process as { resourcesPath?: string }).resourcesPath = realResources
  delete process.env[NO_RUN_JOB_ENV]
  delete (globalThis as Record<string, unknown>)[SENTINEL]
  for (const b of bases.splice(0)) rmSync(b, { recursive: true, force: true })
})

describe('winJobAddonPath (absolute, and only from the install or the source tree)', () => {
  it('packaged: resourcesPath/native/termpolis_winjob.node', () => {
    expect(winJobAddonPath({ isPackaged: true, resourcesPath: RESOURCES })).toBe(PACKAGED_ADDON)
  })

  it('packaged without a resourcesPath of its own uses process.resourcesPath', () => {
    ;(process as { resourcesPath?: string }).resourcesPath = RESOURCES
    expect(winJobAddonPath({ isPackaged: true })).toBe(PACKAGED_ADDON)
  })

  it('packaged with no resourcesPath anywhere answers null, never a relative path', () => {
    ;(process as { resourcesPath?: string }).resourcesPath = undefined
    expect(winJobAddonPath({ isPackaged: true })).toBeNull()
    expect(winJobAddonPath({ isPackaged: true, resourcesPath: 'relative' })).toBeNull()
  })

  it('development: <repo>/native/winjob/build/Release/termpolis_winjob.node, the repo found from this module', () => {
    expect(winJobAddonPath({ isPackaged: false })).toBe(DEV_ADDON)
    expect(winJobAddonPath({ isPackaged: false, devRoot: RESOURCES })).toBe(join(RESOURCES, 'native', 'winjob', 'build', 'Release', WINJOB_ADDON_NAME))
    expect(winJobAddonPath({ isPackaged: false, devRoot: 'relative' })).toBeNull()
  })

  it('reads packaged-or-not from electron app when not told, and an app that is not there reads as development', () => {
    H.app = { isPackaged: true }
    expect(winJobAddonPath({ resourcesPath: RESOURCES })).toBe(PACKAGED_ADDON)
    H.app = { isPackaged: false }
    expect(winJobAddonPath({ resourcesPath: RESOURCES })).toBe(DEV_ADDON)
    H.app = undefined
    expect(winJobAddonPath({ resourcesPath: RESOURCES })).toBe(DEV_ADDON)
  })

  it('never names userData, the temp folder or the working directory', () => {
    for (const p of [winJobAddonPath({ isPackaged: false }), winJobAddonPath({ isPackaged: true, resourcesPath: '/opt/Termpolis/resources' })]) {
      expect(p).not.toBeNull()
      expect(p!.toLowerCase()).not.toContain('userdata')
      expect(p!.toLowerCase()).not.toContain('appdata')
      expect(p!.startsWith(tmpdir())).toBe(false)
    }
  })
})

describe('loadWinJob: null cases', () => {
  it('answers null off Windows and loads nothing', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const d = deps({ platform })
      expect(loadWinJob(d)).toBeNull()
      expect(d.loaded).toEqual([])
    }
  })

  it('the kill switch TERMPOLIS_NO_RUN_JOB=1 answers null and loads nothing', () => {
    for (const value of ['1', ' 1 ', '1\n']) {
      const d = deps({ env: { [NO_RUN_JOB_ENV]: value } })
      expect(loadWinJob(d)).toBeNull()
      expect(d.loaded).toEqual([])
    }
  })

  it('any other value of the switch leaves the job on', () => {
    for (const value of ['', '0', 'true', 'yes', '11']) {
      expect(runJobDisabled({ [NO_RUN_JOB_ENV]: value })).toBe(false)
      expect(loadWinJob(deps({ env: { [NO_RUN_JOB_ENV]: value } }))).not.toBeNull()
    }
    expect(runJobDisabled({})).toBe(false)
  })

  it('the switch defaults to process.env', () => {
    process.env[NO_RUN_JOB_ENV] = '1'
    expect(runJobDisabled()).toBe(true)
    delete process.env[NO_RUN_JOB_ENV]
    expect(runJobDisabled()).toBe(false)
  })

  it('answers null when the addon is missing, and loads nothing', () => {
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(join(tmpdir(), 'tp-winjob-none', String(process.pid))))).toBeNull()
    expect(loadWinJob(packagedAt(resourcesDir().base))).toBeNull()
    expect(dl).not.toHaveBeenCalled()
  })

  it('answers null when the load throws, and with a relative path loads nothing', () => {
    expect(loadWinJob(deps({ load: () => { throw new Error('bad image') } }))).toBeNull()
    const d = deps({ isPackaged: true, resourcesPath: 'relative' })
    expect(loadWinJob(d)).toBeNull()
    expect(d.loaded).toEqual([])
  })

  it('answers null when the module is not the addon (missing or non-function members)', () => {
    for (const mod of [null, undefined, 42, 'x', {}, { ...fakeAddon(), close: 1 }, { ...fakeAddon(), createJob: undefined }]) {
      expect(loadWinJob(deps({ load: () => mod }))).toBeNull()
    }
    for (const k of ['createJob', 'assign', 'terminate', 'activeCount', 'close'] as const) {
      const mod: Record<string, unknown> = { ...fakeAddon() }
      delete mod[k]
      expect(loadWinJob(deps({ load: () => mod }))).toBeNull()
    }
  })

  it('never throws, even when its own inputs do', () => {
    const hostile = { get platform(): NodeJS.Platform { throw new Error('boom') } } as WinJobDeps
    expect(loadWinJob(hostile)).toBeNull()
  })
})

describe('loadWinJob: the load', () => {
  it('loads the addon by its absolute path and wraps it', () => {
    const d = deps()
    const mod = loadWinJob(d)
    expect(mod).not.toBeNull()
    expect(d.loaded).toEqual([DEV_ADDON])
    const pd = deps({ isPackaged: true, resourcesPath: RESOURCES })
    expect(loadWinJob(pd)).not.toBeNull()
    expect(pd.loaded).toEqual([PACKAGED_ADDON])
  })

  /** The no-deps (production) path, aimed at a packaged install under `base`, on any OS. */
  function asPackagedWindows(base: string): void {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    H.app = { isPackaged: true }
    ;(process as { resourcesPath?: string }).resourcesPath = base
  }

  it('without deps: the first load is a working addon, loaded once and kept, while the kill switch and the platform are read on every call', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    asPackagedWindows(base)
    const dl = spyDlopen()
    const first = loadWinJob()
    expect(first).not.toBeNull()
    expect(first!.createJob()).not.toBeNull()
    expect(loadWinJob()).toBe(first)
    process.env[NO_RUN_JOB_ENV] = '1'
    expect(loadWinJob()).toBeNull()
    delete process.env[NO_RUN_JOB_ENV]
    expect(loadWinJob()).toBe(first)
    Object.defineProperty(process, 'platform', { value: 'linux' })
    expect(loadWinJob()).toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
  })

  it('without deps: a failed load is kept too, so it is tried once per launch and never again on the main thread', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    asPackagedWindows(base)
    const dl = spyDlopen(() => { throw new Error('bad image') })
    for (let i = 0; i < 3; i++) expect(loadWinJob()).toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
  })

  it('without deps: a missing addon is kept as missing (an addon that appears later is not loaded this launch)', () => {
    const { base, native } = resourcesDir()
    asPackagedWindows(base)
    const dl = spyDlopen()
    expect(loadWinJob()).toBeNull()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    expect(loadWinJob()).toBeNull()
    expect(dl).not.toHaveBeenCalled()
  })

  it('without deps off Windows: null', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    expect(loadWinJob()).toBeNull()
  })
})

describe('loadWinJob: the exact file and nothing else (P1)', () => {
  it('loads a regular file at the exact path with process.dlopen, into a bare { exports } module', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(base))).not.toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
    const [module, file] = dl.mock.calls[0]
    expect(file).toBe(join(native, WINJOB_ADDON_NAME))
    expect(Object.keys(module)).toEqual(['exports'])
  })

  it('a planted termpolis_winjob.node.js next to a missing addon never runs', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, `${WINJOB_ADDON_NAME}.js`), PLANTED)
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(base))).toBeNull()
    expect(planted()).toBeUndefined()
    expect(dl).not.toHaveBeenCalled()
  })

  it('a planted termpolis_winjob.node/ folder (index.js, package.json) never runs', () => {
    const { base, native } = resourcesDir()
    const folder = join(native, WINJOB_ADDON_NAME)
    mkdirSync(folder)
    writeFileSync(join(folder, 'index.js'), PLANTED)
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ main: 'index.js' }))
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(base))).toBeNull()
    expect(planted()).toBeUndefined()
    expect(dl).not.toHaveBeenCalled()
  })

  it('a symlink in the addon\'s place is refused, even to a real file', () => {
    const { base, native } = resourcesDir()
    const elsewhere = join(resourcesDir().base, 'elsewhere.node')
    writeFileSync(elsewhere, 'MZ')
    symlinkSync(elsewhere, join(native, WINJOB_ADDON_NAME), 'file')
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(base))).toBeNull()
    expect(dl).not.toHaveBeenCalled()
  })

  it('a regular file reached through a linked folder (a junction or a symlinked native/) is refused', () => {
    const real = resourcesDir()
    writeFileSync(join(real.native, WINJOB_ADDON_NAME), 'MZ')
    const linkBase = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'tp-winjob-link-')))
    bases.push(linkBase)
    symlinkSync(real.native, join(linkBase, 'native'), 'junction')
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(linkBase))).toBeNull()
    expect(dl).not.toHaveBeenCalled()
    // The same file by its own path loads: only the link was refused.
    expect(loadWinJob(packagedAt(real.base))).not.toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
  })

  // Windows names files without case, so a path that differs from the real one only in case is the same file
  // (a resourcesPath the shell handed over in other case must not switch the job off).
  it.runIf(realPlatform === 'win32')('on Windows a path that differs from the real path only in case is the same file, and loads', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    const dl = spyDlopen()
    expect(base.toUpperCase()).not.toBe(base)
    expect(loadWinJob(packagedAt(base.toUpperCase()))).not.toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
  })

  // Linux names files with case, so a folder link whose target differs only in case is still a link elsewhere.
  it.runIf(realPlatform === 'linux')('off Windows a linked folder whose target differs only in case is still a link, and refused', () => {
    const linkBase = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'tp-winjob-case-')))
    bases.push(linkBase)
    mkdirSync(join(linkBase, 'NATIVE'))
    writeFileSync(join(linkBase, 'NATIVE', WINJOB_ADDON_NAME), 'MZ')
    symlinkSync(join(linkBase, 'NATIVE'), join(linkBase, 'native'), 'dir')
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(linkBase))).toBeNull()
    expect(dl).not.toHaveBeenCalled()
  })
})

describe('the wrapped job (never throws)', () => {
  it('passes each call to the addon with the job it made', () => {
    const tokens: unknown[] = []
    const addon = fakeAddon({
      assign: (job, pid) => { tokens.push(job); return pid === 7 ? 0 : 5 },
      terminate: (job) => { tokens.push(job); return 0 },
      activeCount: (job) => { tokens.push(job); return 2 },
      close: (job) => { tokens.push(job) },
    })
    const job = loadWinJob(deps({ load: () => addon }))!.createJob()!
    expect(job.assign(7)).toBe(0)
    expect(job.assign(8)).toBe(5)
    expect(job.terminate()).toBe(true)
    expect(job.activeCount()).toBe(2)
    job.close()
    expect(tokens).toHaveLength(5)
    expect(new Set(tokens).size).toBe(1)
    expect(tokens[0]).toEqual({ token: 1 })
  })

  it('createJob answers null when the addon throws', () => {
    const mod = loadWinJob(deps({ load: () => fakeAddon({ createJob: () => { throw new Error('CreateJobObjectW failed') } }) }))!
    expect(mod.createJob()).toBeNull()
  })

  it('assign: a pid that is not a positive integer never reaches the addon', () => {
    const addon = fakeAddon()
    const job = loadWinJob(deps({ load: () => addon }))!.createJob()!
    for (const pid of [0, -1, 1.5, NaN, Infinity, undefined as unknown as number, '12' as unknown as number]) {
      expect(job.assign(pid)).toBe(ERROR_INVALID_PARAMETER)
    }
    expect(job.assign(1)).toBe(0)
    expect(addon.calls).toEqual(['createJob', 'assign 1'])
  })

  it('assign: a throw or a non-number from the addon reads as its own code, never as 87 (no such pid)', () => {
    expect(ERROR_WINJOB_ADDON_FAILED).not.toBe(ERROR_INVALID_PARAMETER)
    // Bit 29 marks an application-defined code, so it can never be a Win32 error the addon passed on.
    expect(ERROR_WINJOB_ADDON_FAILED & 0x20000000).toBe(0x20000000)
    const throwing = loadWinJob(deps({ load: () => fakeAddon({ assign: () => { throw new TypeError('expected a job') } }) }))!.createJob()!
    expect(throwing.assign(10)).toBe(ERROR_WINJOB_ADDON_FAILED)
    const odd = loadWinJob(deps({ load: () => fakeAddon({ assign: () => 'ok' as unknown as number }) }))!.createJob()!
    expect(odd.assign(10)).toBe(ERROR_WINJOB_ADDON_FAILED)
  })

  it('a job ended by Termpolis exits with RUN_CANCELLED_EXIT_CODE, an application-defined code (winjob.c holds the same value)', () => {
    expect(RUN_CANCELLED_EXIT_CODE & 0x20000000).toBe(0x20000000)
    expect([0, 1, ERROR_INVALID_PARAMETER, ERROR_WINJOB_ADDON_FAILED]).not.toContain(RUN_CANCELLED_EXIT_CODE)
  })

  it('terminate: true only for 0; an error code or a throw is false', () => {
    expect(loadWinJob(deps({ load: () => fakeAddon({ terminate: () => 5 }) }))!.createJob()!.terminate()).toBe(false)
    expect(loadWinJob(deps({ load: () => fakeAddon({ terminate: () => { throw new Error('x') } }) }))!.createJob()!.terminate()).toBe(false)
    expect(loadWinJob(deps({ load: () => fakeAddon({ terminate: () => 0 }) }))!.createJob()!.terminate()).toBe(true)
  })

  it('activeCount: a count passes through; a negative, a non-number or a throw is -1', () => {
    const count = (fn: WinJobAddon['activeCount']): number => loadWinJob(deps({ load: () => fakeAddon({ activeCount: fn }) }))!.createJob()!.activeCount()
    expect(count(() => 0)).toBe(0)
    expect(count(() => 4)).toBe(4)
    expect(count(() => -1)).toBe(-1)
    expect(count(() => -7)).toBe(-1)
    expect(count(() => '3' as unknown as number)).toBe(-1)
    expect(count(() => { throw new Error('x') })).toBe(-1)
  })

  it('close: a throw is swallowed', () => {
    const job = loadWinJob(deps({ load: () => fakeAddon({ close: () => { throw new Error('x') } }) }))!.createJob()!
    expect(() => job.close()).not.toThrow()
  })
})
