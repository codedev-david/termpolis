// Extra PATH discovery for AI-agent CLIs (claude/codex/gemini).
//
// Why this module exists:
//   Electron GUI launches on macOS inherit launchd's minimal PATH (no
//   .zshrc, no nvm.sh sourcing). Terminals spawned from Start Menu/Desktop
//   on Windows hit the same problem with %AppData%\npm. The result is that
//   `which gemini` returns nothing even though the user has it installed —
//   that was issue #8 ("Codex and Gemini CLI not recognized in NVM/custom
//   PATH environments on macOS").
//
// Strategy is layered:
//   1. A static list of well-known install dirs (Homebrew, ~/.local/bin,
//      Volta/asdf/n/yarn/npm-global/bun).
//   2. Dynamic enumeration of NVM's per-version dirs.
//   3. fnm enumeration when FNM_DIR is exported.
//   4. Fork the user's interactive shell once per process and grab its
//      PATH — picks up anything dotfiles add (custom bin dirs, asdf shims,
//      direnv, etc.) that the static list misses.
//
// Lives in its own file so the platform-specific branches can be tested
// with `Object.defineProperty(process, 'platform', ...)` without dragging
// the whole Electron main module through resetModules.

import { execSync } from 'child_process'
import { execShellOffThread } from './procClient'
import { readdirSync, promises as fsp } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

// Interactive-shell PATH discovery forks a shell (~50–200ms), so cache the
// result for the lifetime of the process — PATH doesn't change at runtime.
let _cachedShellPath: string | null = null

// Test hook: lets each test exercise the fresh-cache code path without
// dragging the whole main module through resetModules.
export function __resetShellPathCacheForTests(): void {
  _cachedShellPath = null
}

// Fork the user's interactive shell and capture its PATH. Closes the gap
// from issue #8 on macOS where GUI-launched Electron has no nvm/asdf/etc.
// Windows shells don't have this problem (PATH is global), so we short-
// circuit there.
export function getInteractiveShellPath(): string {
  if (_cachedShellPath !== null) return _cachedShellPath
  if (process.platform === 'win32') {
    _cachedShellPath = ''
    return _cachedShellPath
  }
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    // -i sources rc files (.zshrc/.bashrc — nvm/asdf init lives here);
    // -l sources login files (.zprofile/.bash_profile).
    // The sentinel marker lets us strip banner output that interactive
    // shells sometimes print on -i.
    const out = execSync(`${shell} -ilc 'printf "TERMPOLIS_PATH_BEGIN:%s\\n" "$PATH"'`, {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    })
    const m = out.match(/TERMPOLIS_PATH_BEGIN:(.*)/)
    _cachedShellPath = m ? m[1].trim() : ''
  } catch {
    _cachedShellPath = ''
  }
  return _cachedShellPath
}

function windowsExtraPaths(home: string): string[] {
  return [
    // Claude Code's native installer. Ahead of npm: Claude Code's own move from npm to the native
    // install leaves npm's claude.cmd behind with its claude.exe renamed away (1.54.6, a User PATH
    // that had lost both folders found only that dead shim).
    join(home, '.local', 'bin'),
    join(home, 'AppData', 'Roaming', 'npm'),                      // npm global (claude, codex)
    join(home, 'AppData', 'Local', 'pnpm'),                       // pnpm global
    join(home, 'AppData', 'Local', 'Google', 'Cloud SDK', 'bin'), // gemini via gcloud
    join(home, 'AppData', 'Local', 'agy', 'bin'),                 // Antigravity CLI (agy) — Gemini's headless access; its installer only adds this to .bashrc
  ]
}

/**
 * What goes at the END of a Windows PATH that lacks it: Windows's own default User PATH entry,
 * %LOCALAPPDATA%\Microsoft\WindowsApps (Store Python's python.exe, winget). Agents' hooks run
 * `python`, and a User PATH rewritten without it left every hook with "command not found" (1.54.6).
 * Last, never ahead: without Store Python its python.exe is only the "install from the Store"
 * alias, which must not shadow a python.org / conda / pyenv-win Python earlier on PATH.
 */
export function windowsPathTail(existingPath: string, home: string = homedir()): string[] {
  if (process.platform !== 'win32') return []
  const dir = join(home, 'AppData', 'Local', 'Microsoft', 'WindowsApps')
  const norm = (p: string): string => p.replace(/[\\/]+$/, '').trim().toLowerCase()
  const present = existingPath.split(';').some((e) => norm(e) === norm(dir))
  return present ? [] : [dir]
}

/** The static part of the Unix list. */
function unixStaticPaths(home: string): string[] {
  return [
    '/opt/homebrew/bin',                // macOS Apple Silicon Homebrew
    '/usr/local/bin',                   // macOS Intel Homebrew / generic
    join(home, '.local', 'bin'),        // pip --user, cargo, generic
    join(home, '.volta', 'bin'),        // Volta
    join(home, '.asdf', 'shims'),       // asdf
    join(home, 'n', 'bin'),             // n
    join(home, '.yarn', 'bin'),         // yarn global
    join(home, '.npm-global', 'bin'),   // common `npm config set prefix` target
    join(home, '.bun', 'bin'),          // bun
  ]
}

/** Where the per-version bin folders of NVM and fnm are listed from, and how each one is named. */
function versionManagerRoots(home: string): Array<{ dir: string; suffix: string[] }> {
  const roots = [{ dir: join(process.env.NVM_DIR || join(home, '.nvm'), 'versions', 'node'), suffix: ['bin'] }]
  // fnm exports FNM_DIR with the install root; per-version dirs live under
  // node-versions/<v>/installation/bin. We can only see this when fnm has
  // exported into the shell that launched Electron.
  if (process.env.FNM_DIR) roots.push({ dir: join(process.env.FNM_DIR, 'node-versions'), suffix: ['installation', 'bin'] })
  return roots
}

// Static + dynamic install dirs for agent CLIs. Order matters — Homebrew
// first so brew-installed binaries win over older system copies, then
// user-local, then version managers.
export function getAgentExtraPaths(): string[] {
  const home = homedir()
  if (process.platform === 'win32') return windowsExtraPaths(home)
  const paths = unixStaticPaths(home)
  // NVM lives at ~/.nvm/versions/node/<v>/bin per installed Node version.
  // Gemini installed via `npm i -g` under NVM was the core of issue #8.
  for (const { dir, suffix } of versionManagerRoots(home)) {
    try {
      for (const ver of readdirSync(dir)) paths.push(join(dir, ver, ...suffix))
    } catch {
      // No NVM / fnm installed, or the layout does not match — just skip.
    }
  }
  return paths
}

/**
 * getAgentExtraPaths() with the version folders listed on the thread pool. Opening a terminal asks for this
 * list, and it used to list NVM's and fnm's folders with readdirSync on the thread that echoes keystrokes.
 * Same list, same order; Windows has nothing to list.
 */
export async function getAgentExtraPathsAsync(): Promise<string[]> {
  const home = homedir()
  if (process.platform === 'win32') return windowsExtraPaths(home)
  const paths = unixStaticPaths(home)
  for (const { dir, suffix } of versionManagerRoots(home)) {
    try {
      for (const ver of await fsp.readdir(dir)) paths.push(join(dir, ver, ...suffix))
    } catch {
      // No NVM / fnm installed, or the layout does not match — just skip.
    }
  }
  return paths
}

// The PATH an agent is found and spawned with. The order is per platform:
//
//   Unix: our known dirs first (Homebrew beats an older system copy), then
//   the interactive-shell PATH (dotfile-driven additions), then this
//   process's PATH. A GUI launch inherits launchd's minimal PATH, which is
//   no order worth keeping.
//
//   Windows: this process's PATH FIRST, then the known dirs. PATH is global
//   there -- the user's own, set by the installers, and the order every other
//   terminal resolves with -- so the known dirs only fill a PATH that lacks
//   them. Put ahead of it, a stale npm shim (`%AppData%\npm\claude.ps1`, its
//   claude.exe gone after a move to Claude Code's native installer) shadowed
//   the working `~\.local\bin\claude.exe` the user's PATH names first, and
//   every headless Claude run failed: Second Opinion, `termpolis exec` and
//   Linked machines jobs alike.
function searchPath(shellPath: string, extra: readonly string[] = getAgentExtraPaths()): string {
  const currentPath = process.env.PATH || ''
  if (process.platform === 'win32') {
    return [currentPath, ...extra, ...windowsPathTail(currentPath)].filter(Boolean).join(';')
  }
  const testShimDir = process.env.NODE_ENV === 'test' ? process.env.TERMPOLIS_TEST_SHIM_DIR : undefined
  return [testShimDir, ...extra, shellPath, currentPath].filter(Boolean).join(':')
}

export function getExtendedPath(): string {
  return searchPath(getInteractiveShellPath())
}

/**
 * Fill the shell-PATH cache without spawning on the main thread.
 *
 * The sync `getInteractiveShellPath` forks a login shell — `zsh -ilc`, which sources the user's
 * whole dotfile chain and can take hundreds of milliseconds — and every one of those milliseconds
 * is a frozen main thread (see procHost.ts). Once this has run, the cache is warm and every sync
 * caller returns it without spawning anything, so their signatures never had to change.
 *
 * Called once at startup. win32 short-circuits exactly as the sync version does: Windows PATH is
 * global, there is no shell to ask.
 */
export async function primeInteractiveShellPath(): Promise<string> {
  if (_cachedShellPath !== null) return _cachedShellPath
  if (process.platform === 'win32') {
    _cachedShellPath = ''
    return _cachedShellPath
  }
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    const out = await execShellOffThread(
      `${shell} -ilc 'printf "TERMPOLIS_PATH_BEGIN:%s\\n" "$PATH"'`,
      { timeout: 5000 },
    )
    const m = out.match(/TERMPOLIS_PATH_BEGIN:(.*)/)
    _cachedShellPath = m ? m[1].trim() : ''
  } catch {
    _cachedShellPath = ''
  }
  return _cachedShellPath
}

/** getExtendedPath with the shell fork done off-thread. Identical result — the sync version reads
 *  the same cache this primes. */
export async function getExtendedPathAsync(): Promise<string> {
  return searchPath(await primeInteractiveShellPath(), await getAgentExtraPathsAsync())
}

/** The file names a command can have on this platform: Windows tries PATHEXT's extensions (the bare name is not runnable
 *  there), and .exe/.cmd/.bat whatever PATHEXT says. Not .ps1 unless PATHEXT names it: a PowerShell shim left alone
 *  is what an npm install leaves behind when Claude Code moved to its native installer, with nothing left to run. */
export function commandFileNames(command: string, platform: NodeJS.Platform = process.platform, pathext: string | undefined = process.env.PATHEXT): string[] {
  if (platform !== 'win32') return [command]
  const exts = (pathext || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase()).filter((e) => e.startsWith('.'))
  for (const e of ['.exe', '.cmd', '.bat']) if (!exts.includes(e)) exts.push(e)
  return exts.map((e) => command + e)
}

/**
 * Is `command` in one of `dirs`, read from the disk alone: no `where`/`which`, no process at all.
 *
 * A process start can be held for many seconds where endpoint security vets each new process
 * (1.64.6 on a managed laptop: `where claude` timed out at startup, so the sidebar showed Claude Code
 * with a red x and every Launch on opened "Install Claude Code"). A file check can't be held that way.
 */
export async function findCommandInDirs(
  command: string,
  dirs: readonly string[],
  opts: { platform?: NodeJS.Platform; pathext?: string; isFile?: (p: string) => Promise<boolean> } = {},
): Promise<string | null> {
  const platform = opts.platform ?? process.platform
  const isFile = opts.isFile ?? (async (p: string) => { try { return (await fsp.stat(p)).isFile() } catch { return false } })
  const names = commandFileNames(command, platform, opts.pathext)
  const seen = new Set<string>()
  for (const raw of dirs) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1')
    if (!dir) continue
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    for (const name of names) {
      const p = join(dir, name)
      if (await isFile(p)) return p
    }
  }
  return null
}

/** Every folder an agent CLI is looked for in: the extended PATH, which holds the known install folders, with the shell's
 *  PATH and NVM's and fnm's version folders read off the main thread (getExtendedPathAsync). */
export async function agentSearchDirs(): Promise<string[]> {
  const sep = process.platform === 'win32' ? ';' : ':'
  return (await getExtendedPathAsync()).split(sep).filter(Boolean)
}
