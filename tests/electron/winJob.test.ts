// winJob.ts with a fake addon (PRC2 rounds 1 to 3): where the Job Object addon is loaded from, that only that
// exact file is ever loaded (never what a module search would find next to it, never through a link below its
// root, while any name for the root itself loads), when loadWinJob answers null and the one log line that says why,
// the kill switch, the cached first load, and that no call into it can throw at a caller. process.dlopen is spied on, so
// no native code runs here, on any OS. The real addon and real processes are in winJob.process.test.ts (Windows CI).
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest'
import { join, resolve, win32 } from 'path'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'

const H = vi.hoisted(() => ({ app: { isPackaged: false } as { isPackaged: boolean } | undefined }))
vi.mock('electron', () => ({
  get app() { return H.app },
}))

import {
  loadWinJob, winJobAddonPath, runJobDisabled, _resetWinJobForTests,
  WINJOB_ADDON_NAME, NO_RUN_JOB_ENV, ERROR_INVALID_PARAMETER, ERROR_WINJOB_ADDON_FAILED, RUN_CANCELLED_EXIT_CODE,
  type WinJobAddon, type WinJobDeps,
} from '../../src/main/winJob'
import { captureConsole, clearAppLog, readAppLog } from '../../src/main/appLog'
import { winjobNativeTestsRequired } from './_winjobGate'

// As index.ts does when it loads, before anything calls loadWinJob: main's console goes to the main log, which is
// where a refused load must land (mainIpcAppLog.test.ts pins that index.ts does it).
let releaseConsole: () => void = () => undefined
beforeAll(() => { releaseConsole = captureConsole(console, 'main') })
afterAll(() => releaseConsole())

/** The lines the default load wrote to the main log. */
const winjobLog = (): string[] => readAppLog().filter((e) => e.msg.startsWith('winjob:')).map((e) => e.msg)

/** A link to a folder: a junction on Windows (no privilege needed), a directory symlink elsewhere. */
const linkFolder = (target: string, at: string): void => symlinkSync(target, at, realPlatform === 'win32' ? 'junction' : 'dir')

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

/** The first component of a Windows `path` that is an 8.3 short name, as "SHORT~1 -> long name", or null. A short
 *  name holds "~digit", is no link, and its real path is another name in the same folder; a case difference or a
 *  link (a junction elsewhere, or one named like a short name) is none. */
function shortNameComponent(path: string, real: (p: string) => string = realpathSync.native,
  isLink: (p: string) => boolean = (p) => lstatSync(p).isSymbolicLink()): string | null {
  const { root } = win32.parse(path)
  let parent = root
  for (const name of path.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
    const here = win32.join(parent, name)
    if (/~\d/.test(name) && !isLink(here)) {
      const long = real(here)
      const sameFolder = win32.dirname(long).toLowerCase() === real(parent).toLowerCase()
      if (sameFolder && win32.basename(long).toLowerCase() !== name.toLowerCase()) return `${name} -> ${win32.basename(long)}`
    }
    parent = here
  }
  return null
}

/** Makes `dir` case-sensitive where the platform needs it (Windows: fsutil file setCaseSensitiveInfo), or says why
 *  it could not; null when the folder is ready. */
function makeCaseSensitive(dir: string, platform: NodeJS.Platform = realPlatform, env: NodeJS.ProcessEnv = process.env,
  run: (file: string, args: string[]) => unknown = (file, args) => execFileSync(file, args, { stdio: 'pipe', windowsHide: true })): string | null {
  if (platform !== 'win32') return null
  if (!winjobNativeTestsRequired(platform, env)) {
    return 'fsutil runs only on Windows under GitHub Actions: this machine may be monitored, and nothing in the suite may change or enumerate system state locally'
  }
  try {
    run('fsutil', ['file', 'setCaseSensitiveInfo', dir, 'enable'])
  } catch (e) {
    const out = (e as { stdout?: Buffer; stderr?: Buffer })
    return `fsutil file setCaseSensitiveInfo failed: ${`${out.stdout ?? ''}${out.stderr ?? ''}`.trim() || String(e)}`
  }
  return null
}

/** A test whose precondition this machine lacks: on Windows under GitHub Actions it fails, since the Windows runners
 *  always have it; anywhere else (macOS or Linux runners included) it logs why and skips. */
function missingPrecondition(test: string, why: string, skip: () => void,
  platform: NodeJS.Platform = realPlatform, env: NodeJS.ProcessEnv = process.env): void {
  if (winjobNativeTestsRequired(platform, env)) throw new Error(`the ${test} cannot run on Windows under GitHub Actions: ${why}`)
  console.log(`[winjob] skipped the ${test} on ${platform}: ${why}`)
  skip()
}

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
  clearAppLog()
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

  // The root is canonicalised like the file, so a root handed over in other case is the same root, and loads
  // (a resourcesPath the shell handed over in other case must not switch the job off). The file is loaded by its
  // real path.
  it.runIf(realPlatform === 'win32')('on Windows a root that differs from its real path only in case loads, by the real path', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    const dl = spyDlopen()
    expect(base.toUpperCase()).not.toBe(base)
    expect(loadWinJob(packagedAt(base.toUpperCase()))).not.toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
    expect(dl.mock.calls[0][1]).toBe(join(native, WINJOB_ADDON_NAME))
  })

  it('a root reached through a link to the whole root (an alias of the resources folder) loads, by the real path', () => {
    const real = resourcesDir()
    writeFileSync(join(real.native, WINJOB_ADDON_NAME), 'MZ')
    const holder = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'tp-winjob-alias-')))
    bases.push(holder)
    const alias = join(holder, 'resources')
    linkFolder(real.base, alias)
    const dl = spyDlopen()
    const log: string[] = []
    expect(loadWinJob({ ...packagedAt(alias), log: (line) => log.push(line) })).not.toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
    expect(dl.mock.calls[0][1]).toBe(join(real.native, WINJOB_ADDON_NAME))
    expect(log).toEqual([])
  })

  // A GitHub Windows runner's temp folder is an 8.3 short name (C:\Users\RUNNER~1\...), so a root under it as
  // handed over is not its own real path. The runners always have that short name, so under GitHub Actions the test
  // fails without one. Elsewhere it skips, and logs why, only when no component of TEMP really expands from its
  // short spelling: a case difference or a junction in TEMP is no 8.3 name (P4-5, F4a-3).
  it.runIf(realPlatform === 'win32')('on Windows an 8.3 short-name root loads, by the real path', (ctx) => {
    const shortTemp = tmpdir()
    const short = shortNameComponent(shortTemp)
    if (short === null) {
      missingPrecondition('8.3 root test', `no component of TEMP (${shortTemp}) is an 8.3 short name that expands in its own folder`,
        () => ctx.skip())
      return
    }
    const shortBase = mkdtempSync(join(shortTemp, 'tp-winjob-short-'))
    const realBase = realpathSync.native(shortBase)
    bases.push(realBase)
    mkdirSync(join(shortBase, 'native'))
    writeFileSync(join(shortBase, 'native', WINJOB_ADDON_NAME), 'MZ')
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(shortBase))).not.toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
    expect(dl.mock.calls[0][1]).toBe(join(realBase, 'native', WINJOB_ADDON_NAME))
    console.log(`[winjob] the 8.3 root test ran on ${realPlatform}: ${short}`)
  })

  // The \\?\ form of a canonical root is another name for it.
  it.runIf(realPlatform === 'win32')('on Windows a \\\\?\\ root loads, by the real path', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    const dl = spyDlopen()
    expect(loadWinJob(packagedAt(`\\\\?\\${base}`))).not.toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
    expect(dl.mock.calls[0][1]).toBe(join(native, WINJOB_ADDON_NAME))
  })

  // The compare is exact on every OS: a folder whose real name differs from native/ only in case is not the fixed
  // place, so it is refused even where the file system finds it by the other case. A case-insensitive volume cannot
  // hold native and NATIVE side by side, so the case-only difference is the folder's own name, reached directly and
  // through a junction to the root.
  it.runIf(realPlatform === 'win32')('on Windows a native/ folder whose real name differs only in case is refused, directly and through a junction', () => {
    const base = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'tp-winjob-case-')))
    bases.push(base)
    mkdirSync(join(base, 'NATIVE'))
    writeFileSync(join(base, 'NATIVE', WINJOB_ADDON_NAME), 'MZ')
    const holder = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'tp-winjob-case-alias-')))
    bases.push(holder)
    const alias = join(holder, 'resources')
    linkFolder(base, alias)
    const dl = spyDlopen()
    const log: string[] = []
    expect(loadWinJob({ ...packagedAt(base), log: (line) => log.push(line) })).toBeNull()
    expect(loadWinJob({ ...packagedAt(alias), log: (line) => log.push(line) })).toBeNull()
    expect(dl).not.toHaveBeenCalled()
    const real = join(base, 'NATIVE', WINJOB_ADDON_NAME)
    const expected = join(base, 'native', WINJOB_ADDON_NAME)
    expect(log).toEqual([
      `winjob: run containment is off this launch, the Job Object addon was not loaded: its real path ${real} is not ${expected}`,
      `winjob: run containment is off this launch, the Job Object addon was not loaded: its real path ${real} is not ${expected}`,
    ])
  })

  // A case-variant link BELOW the root (P4-5): native/ is a link to the NATIVE/ folder beside it. The compare is
  // exact, so the real path (NATIVE) is refused where a case-folding compare would load it. A Linux volume holds both
  // names by default. A Windows folder holds both only once it is made case-sensitive (fsutil file
  // setCaseSensitiveInfo). On Windows under GitHub Actions the test fails when it cannot have such a root; elsewhere
  // it skips and logs why (F4a-3).
  /** A fresh root that holds a NATIVE/ folder and no native/ yet, or why this machine cannot give one. */
  function caseSensitiveRoot(): { base: string } | { why: string } {
    const base = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'tp-winjob-case-')))
    bases.push(base)
    const why = makeCaseSensitive(base)
    if (why !== null) return { why }
    mkdirSync(join(base, 'NATIVE'))
    if (existsSync(join(base, 'native'))) return { why: `${base} folds case (native/ finds NATIVE/)` }
    return { base }
  }

  it.runIf(realPlatform === 'win32' || realPlatform === 'linux')('a native/ link to a NATIVE/ folder beside it, below the root, is refused', (ctx) => {
    const root = caseSensitiveRoot()
    if ('why' in root) {
      missingPrecondition('case-variant link test', root.why, () => ctx.skip())
      return
    }
    const { base } = root
    writeFileSync(join(base, 'NATIVE', WINJOB_ADDON_NAME), 'MZ')
    linkFolder(join(base, 'NATIVE'), join(base, 'native'))
    const dl = spyDlopen()
    const log: string[] = []
    expect(loadWinJob({ ...packagedAt(base), log: (line) => log.push(line) })).toBeNull()
    expect(dl).not.toHaveBeenCalled()
    expect(log).toEqual([
      `winjob: run containment is off this launch, the Job Object addon was not loaded: its real path ${join(base, 'NATIVE', WINJOB_ADDON_NAME)} is not ${join(base, 'native', WINJOB_ADDON_NAME)}`,
    ])
    console.log(`[winjob] the case-variant link test ran on ${realPlatform}`)
  })
})

// F4a-3: the two Windows tests above skip only for a real reason, and never on Windows under GitHub Actions. Any OS: the
// real-path look-up is a fake, a table of the paths it is asked for (any other path is its own real path).
describe('the Windows path tests skip only for a real reason, and never on Windows under GitHub Actions (F4a-3, self-check)', () => {
  const fake = (table: Record<string, string>) => (p: string): string => table[p] ?? p
  it('finds the 8.3 component of a runner\'s TEMP, which expands to its long name in its own folder', () => {
    const runner = fake({
      'C:\\Users\\RUNNER~1': 'C:\\Users\\runneradmin',
      'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp': 'C:\\Users\\runneradmin\\AppData\\Local\\Temp',
    })
    expect(shortNameComponent('C:\\Users\\RUNNER~1\\AppData\\Local\\Temp', runner, () => false)).toBe('RUNNER~1 -> runneradmin')
  })
  it.each([
    ['a path that is its own real path', 'C:\\Users\\me\\AppData\\Local\\Temp', {}],
    ['a case difference', 'C:\\USERS\\ME\\TEMP', {
      'C:\\USERS': 'C:\\Users', 'C:\\Users\\ME': 'C:\\Users\\me', 'C:\\Users\\me\\TEMP': 'C:\\Users\\me\\Temp',
      'C:\\USERS\\ME\\TEMP': 'C:\\Users\\me\\Temp',
    }],
    ['a case difference in a long name that holds ~1', 'C:\\Users\\RUNNER~1\\Temp', {
      'C:\\Users\\RUNNER~1': 'C:\\Users\\runner~1', 'C:\\Users\\RUNNER~1\\Temp': 'C:\\Users\\runner~1\\Temp',
    }],
    ['a junction named like a short name, into another folder', 'C:\\Users\\me\\LINK~1\\Temp', {
      'C:\\Users\\me\\LINK~1': 'D:\\scratch', 'C:\\Users\\me\\LINK~1\\Temp': 'D:\\scratch\\Temp',
    }],
    ['a junction in a long TEMP', 'C:\\long\\Temp', { 'C:\\long': 'D:\\elsewhere', 'C:\\long\\Temp': 'D:\\elsewhere\\Temp' }],
    ['a junction named like a short name, into a folder beside it', 'C:\\Users\\me\\LINK~1\\Temp', {
      'C:\\Users\\me\\LINK~1': 'C:\\Users\\me\\other', 'C:\\Users\\me\\LINK~1\\Temp': 'C:\\Users\\me\\other\\Temp',
    }, ['C:\\Users\\me\\LINK~1']],
  ] as Array<[string, string, Record<string, string>, string[]?]>)('%s has no 8.3 component', (_what, path, table, links = []) => {
    expect(shortNameComponent(path, fake(table), (p) => links.includes(p))).toBeNull()
  })
  // N-1: fsutil runs only on Windows under GitHub Actions; on a local Windows machine (a monitored laptop) it never
  // runs, and the test skips with the reason. Other platforms need no command.
  it('runs fsutil only on Windows under GitHub Actions', () => {
    const run = vi.fn()
    expect(makeCaseSensitive('C:/run', 'win32', { GITHUB_ACTIONS: 'true' }, run)).toBeNull()
    expect(run.mock.calls).toEqual([['fsutil', ['file', 'setCaseSensitiveInfo', 'C:/run', 'enable']]])
    run.mockClear()
    expect(makeCaseSensitive('C:/run', 'win32', {}, run)).toMatch(/fsutil runs only on Windows under GitHub Actions/)
    expect(makeCaseSensitive('/r', 'linux', { GITHUB_ACTIONS: 'true' }, run)).toBeNull()
    expect(run).not.toHaveBeenCalled()
    const failing = vi.fn(() => { throw Object.assign(new Error('x'), { stderr: Buffer.from('Access is denied.') }) })
    expect(makeCaseSensitive('C:/run', 'win32', { GITHUB_ACTIONS: 'true' }, failing)).toBe('fsutil file setCaseSensitiveInfo failed: Access is denied.')
  })
  it('on Windows under GitHub Actions a missing precondition fails the test', () => {
    const skip = vi.fn()
    expect(() => missingPrecondition('self-check', 'no short name', skip, 'win32', { GITHUB_ACTIONS: 'true' }))
      .toThrow(/self-check cannot run on Windows under GitHub Actions: no short name/)
    expect(skip).not.toHaveBeenCalled()
  })
  // The macOS and Linux runners skip with the reason logged, as the case-variant test does on macOS (lead, R4a fix).
  it.each([
    ['darwin', { GITHUB_ACTIONS: 'true' }], ['linux', { GITHUB_ACTIONS: 'true' }], ['win32', {}], ['win32', { GITHUB_ACTIONS: 'false' }],
  ] as Array<[NodeJS.Platform, NodeJS.ProcessEnv]>)('on %s with %j a missing precondition skips, and logs why', (platform, env) => {
    const skip = vi.fn()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      missingPrecondition('self-check', 'no short name', skip, platform, env)
      expect(skip).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledWith(`[winjob] skipped the self-check on ${platform}: no short name`)
    } finally {
      log.mockRestore()
    }
  })
})

describe('loadWinJob: a refused or failed load is logged once, with its reason (P3-1, P3-6)', () => {
  /** The no-deps (production) path, aimed at a packaged install under `base`, on any OS. */
  function asPackagedWindows(base: string): void {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    H.app = { isPackaged: true }
    ;(process as { resourcesPath?: string }).resourcesPath = base
  }
  const OFF = 'winjob: run containment is off this launch, the Job Object addon was not loaded: '

  it('without deps: a refused load writes one line to the main log across three calls, naming only the two paths', () => {
    const real = resourcesDir()
    writeFileSync(join(real.native, WINJOB_ADDON_NAME), 'MZ')
    const linkBase = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'tp-winjob-logged-')))
    bases.push(linkBase)
    linkFolder(real.native, join(linkBase, 'native'))
    asPackagedWindows(linkBase)
    const dl = spyDlopen()
    for (let i = 0; i < 3; i++) expect(loadWinJob()).toBeNull()
    expect(dl).not.toHaveBeenCalled()
    expect(winjobLog()).toEqual([
      `${OFF}its real path ${join(real.native, WINJOB_ADDON_NAME)} is not ${join(linkBase, 'native', WINJOB_ADDON_NAME)}`,
    ])
    expect(readAppLog().filter((e) => e.msg.startsWith('winjob:'))[0].level).toBe('warn')
  })

  it('without deps: an addon whose assign getter throws is loaded once across three calls, null each time, and logged once', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    asPackagedWindows(base)
    let reads = 0
    const hostile = {
      ...fakeAddon(),
      get assign(): never { reads++; throw new Error(`a getter that names ${base}`) },
    }
    const dl = spyDlopen((module) => { (module as { exports: unknown }).exports = hostile })
    for (let i = 0; i < 3; i++) expect(loadWinJob()).toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
    expect(reads).toBe(1)
    expect(winjobLog()).toEqual([`${OFF}an error without a code`])
  })

  it('each failure names its reason and nothing of the error beyond its code', () => {
    const { base, native } = resourcesDir()
    const reasons = (d: WinJobDeps): string[] => {
      const log: string[] = []
      expect(loadWinJob({ ...d, log: (line) => log.push(line) })).toBeNull()
      return log.map((line) => line.slice(OFF.length))
    }
    spyDlopen()
    expect(reasons(packagedAt(base))).toEqual(['ENOENT'])
    mkdirSync(join(native, WINJOB_ADDON_NAME))
    expect(reasons(packagedAt(base))).toEqual([`${join(native, WINJOB_ADDON_NAME)} is not a regular file`])
    expect(reasons(deps({ isPackaged: true, resourcesPath: 'relative' }))).toEqual(['its folder is not an absolute path'])
    expect(reasons(deps({ load: () => ({}) }))).toEqual(['it does not export the expected functions'])
    expect(reasons(deps({ load: () => { throw new Error('bad image at C:\\private\\x.node') } }))).toEqual(['an error without a code'])
    expect(reasons(deps({ load: () => { throw Object.assign(new Error('denied C:\\private'), { code: 'EACCES' }) } }))).toEqual(['EACCES'])
    expect(reasons(deps({ load: () => { throw 'a string' } }))).toEqual(['an error without a code'])
    expect(reasons(deps({ load: () => { throw Object.assign(new Error('x'), { code: 42 }) } }))).toEqual(['an error without a code'])
    // An error that throws when it is read (P4-3): a code getter, and a proxy that throws on instanceof.
    const codeThrows = Object.defineProperty(new Error('x'), 'code', { get(): never { throw new Error('the getter') } })
    expect(reasons(deps({ load: () => { throw codeThrows } }))).toEqual(['an error whose code could not be read'])
    const protoThrows = new Proxy({}, { getPrototypeOf(): never { throw new Error('the trap') } })
    expect(reasons(deps({ load: () => { throw protoThrows } }))).toEqual(['an error whose code could not be read'])
  })

  it('without deps: a load error whose code getter throws is cached and logged once across three calls (P4-3)', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    asPackagedWindows(base)
    let reads = 0
    const dl = spyDlopen(() => {
      throw Object.defineProperty(new Error('bad image'), 'code', { get(): never { reads++; throw new Error('the getter') } })
    })
    for (let i = 0; i < 3; i++) expect(loadWinJob()).toBeNull()
    expect(dl).toHaveBeenCalledTimes(1)
    expect(reads).toBe(1)
    expect(winjobLog()).toEqual([`${OFF}an error whose code could not be read`])
  })

  // process.dlopen resolves a relative path against the working directory; the loader hands it only an absolute one.
  it('a real path that is not absolute is refused before dlopen (Opus R3 NIT)', () => {
    const { base, native } = resourcesDir()
    writeFileSync(join(native, WINJOB_ADDON_NAME), 'MZ')
    const relative = join('relative', 'native', WINJOB_ADDON_NAME)
    vi.spyOn(realpathSync, 'native').mockImplementation(((p: string) => (p === base ? 'relative' : relative)) as unknown as typeof realpathSync.native)
    const dl = spyDlopen()
    const log: string[] = []
    expect(loadWinJob({ ...packagedAt(base), log: (line) => log.push(line) })).toBeNull()
    expect(dl).not.toHaveBeenCalled()
    expect(log).toEqual([`${OFF}its real path ${relative} is not an absolute path`])
  })

  it('a load that works logs nothing', () => {
    const log: string[] = []
    expect(loadWinJob(deps({ log: (line) => log.push(line) }))).not.toBeNull()
    expect(log).toEqual([])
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
