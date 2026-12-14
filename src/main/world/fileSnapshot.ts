// Lumopolis file snapshot (world host, Node only, no Electron): the structure of a folder main has not
// indexed yet, made in the world utility process so a first world never reads and parses a whole
// repository on the main thread. It is the shape graphSnapshot(..., { structureOnly: true }) answers:
// the source files (repository-relative, `/` separated, sorted) and each file's import specifiers as
// written. Inside a repository git lists them, as the code index's own listing does (repoFileList.ts listRepo:
// tracked and untracked files the ignore files allow, submodules and nested repositories); a plain folder, or one
// git refuses or lists nothing for, is walked (folderWalk.ts, capped, honouring the folder's own .gitignore). The
// files are chosen by the code index's own rules (isIndexableCodeFile: no secrets, binaries, bundles or lock files;
// a language the extractor knows; the same size cap), minus what the world leaves out (group.ts isIgnored: never
// read at all), and parsed by the same pure extractor the code graph falls back to.
//
// This module must stay out of the code ingest and git command modules: they reach the proc host,
// which starts itself on any process with a parent port, so importing them here would hijack the
// world host's port (worldHostImports.test.ts guards the whole graph).
import type { GraphSnapshot } from '../codeGraph'
import { isIndexableCodeFile } from '../codeFileFilter'
import { extractFile, languageForFile } from '../codeGraphExtract'
import { binInsideFolder, resolveGitBin } from '../binPath'
import { COMMIT_ID, listRepo, MAP_FILE_CAP, renamedArgs, type NestedWalk, type RepoListing } from '../repoFileList'
import { isIgnored, isToolingPath, toolingFolderCount } from './group'
import { access, opendir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { walkFolder, type WalkResult } from './folderWalk'
import { cappedReads, eachLimit, READ_CONCURRENCY, readOrder, SOURCE_TOO_LARGE, type SourceText } from './readCap'
import { readRootIgnore } from './rootIgnore'
import { confinedReader } from './folderSafety'
import { configEnv, inheritedEnv, loginConfig, loginEnv } from './gitLogin'
import { NO_GIT_MESSAGE, nodeExecFile } from './gitSource'

/** Files longer than this are not scanned for imports, as the code graph's sweep leaves them out (512 KB of source):
 *  such a file is still a part, with no imports, as a file past the read cap is (fix round 1, M8). */
export const MAX_SNAPSHOT_FILE_CHARS = 512 * 1024
/** The most `git ls-files` output read (64 MiB, the code ingest's own limit). */
export const MAX_LIST_BYTES = 64 * 1024 * 1024
/** How long one `git ls-files` may run. */
export const LIST_TIMEOUT_MS = 60_000

export interface CaptureResult {
  code: number
  stdout: string
  /** The program could not be started (not installed at that path). */
  missing: boolean
}

export type CaptureFn = (cmd: string, args: string[], opts: { timeout: number; maxBytes: number; signal?: AbortSignal }) => Promise<CaptureResult>

/**
 * Runs a program without a shell and collects its stdout; never rejects. Output past `maxBytes`, or a run
 * past `timeout`, fails. It runs through gitSource's nodeExecFile, the world host's one process launcher,
 * with the clone's environment rule (git's path variables dropped) and no login of any kind (no helper,
 * no askpass, no prompt).
 */
export const captureExec: CaptureFn = async (cmd, args, opts) => {
  const none = { mode: 'none' } as const
  const env = { ...inheritedEnv(process.env), ...configEnv(loginConfig(none)), ...loginEnv(none) }
  const r = await nodeExecFile(cmd, args, { env, timeout: opts.timeout, stdoutMax: opts.maxBytes, ...(opts.signal ? { signal: opts.signal } : {}) })
  return { code: r.code, stdout: r.stdout as string, missing: r.missing as boolean }
}

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false)
const isFileOnDisk = (p: string): Promise<boolean> => stat(p).then((st) => st.isFile(), () => false)
/** A file's text, read only when its real path stays inside `root` (confinedReader); null when it cannot be read. */
const confinedText = (root: string): ((p: string) => Promise<string | null>) => {
  const read = confinedReader(root, (p) => readFile(p, 'utf8'))
  return (p) => read(p).then((t) => t, () => null)
}

/**
 * The files git lists under `root`, relative to it, by the code index's own listing (repoFileList.ts listRepo:
 * tracked files, untracked ones the ignore files allow minus skip folders and virtual environments, submodules
 * recursed, nested repositories listed by their own git, or walked when git refuses one, and a nested worktree of
 * the repository itself left out). Git runs with the same safety flags as a clone (no hooks, no symlinks, no
 * fsmonitor: the shared argument builders put them first), with no login (captureExec), and by its full path
 * (binPath.ts resolveGitBin, never the bare name); a git inside the folder itself is never run, and lists nothing.
 * No git at all throws NO_GIT_MESSAGE.
 * Git that ran and refused `root` (not a repository after all, an owner it does not trust) is null, so the caller
 * can walk the folder instead.
 */
export async function gitListFiles(
  root: string,
  exec: CaptureFn = captureExec,
  isWindows: boolean = process.platform === 'win32',
  gitBin: () => Promise<string | null> = resolveGitBin,
  has: (path: string) => Promise<boolean> = exists,
  isFile: (path: string) => Promise<boolean> = isFileOnDisk,
  // A nested folder walked on its own reads its .gitignore inside the folder listed, and the .git file of a nested
  // repository is read there too (WP6 W2-1): a link to a file elsewhere is never read.
  walk: (absDir: string, cap: number) => Promise<NestedWalk> = (absDir, cap) => walkSources(absDir, cap, root),
  readText: (path: string) => Promise<string | null> = confinedText(root)
): Promise<RepoListing | null> {
  const bin = await gitBin()
  if (bin === null) throw new Error(NO_GIT_MESSAGE)
  if (await binInsideFolder(bin, root)) return { files: [], unreadable: [], nestedCapped: false, nested: [] }
  const git = async (args: string[]): Promise<string | null> => {
    const r = await exec(bin, args, { timeout: LIST_TIMEOUT_MS, maxBytes: MAX_LIST_BYTES })
    if (r.missing) throw new Error(NO_GIT_MESSAGE)
    return r.code === 0 ? r.stdout : null
  }
  // isWindows names git's safety flags (the Windows hooks path); folders compare case folded where this platform folds.
  // A nested repository the world leaves out whole (under a top-level tooling folder) is never listed (review M-2).
  return listRepo(root, { git, exists: has, isFile, readText, walk, isWindows, skipNested: isIgnored })
}

/** Git's rename list is a few lines: its wait and its output are bounded far below a listing's. */
export const RENAME_TIMEOUT_MS = 15_000
export const MAX_RENAME_BYTES = 4 * 1024 * 1024

/**
 * NOTESRENAME: the files git sees renamed between the commit `head` (a full commit id: the caller checked it) and the index,
 * as [old, new, similarity] (git's R<nnn>, 0 to 100) paths relative to `root`; `head` that is not a full commit id is null and
 * runs nothing. `signal` ends the git run (the process tree) when the compile is stopped. Null when git has no answer: not a repository, no git, git inside the folder (never
 * run), a git that failed (the commit is gone, a shallow clone), or no pair at all is an empty list, not null. Read-only, with
 * the same flags as every other world git run (renamedArgs), no login, and by git's full path.
 */
export async function gitRenamedSince(
  root: string,
  head: string,
  exec: CaptureFn = captureExec,
  isWindows: boolean = process.platform === 'win32',
  gitBin: () => Promise<string | null> = resolveGitBin,
  insideRepo: (root: string) => Promise<boolean> = insideGitRepo,
  signal?: AbortSignal
): Promise<Array<[string, string, number]> | null> {
  if (!COMMIT_ID.test(head) || !(await insideRepo(root))) return null
  const bin = await gitBin()
  if (bin === null || (await binInsideFolder(bin, root))) return null
  const args = renamedArgs(root, isWindows, head)
  const r = await exec(bin, args, { timeout: RENAME_TIMEOUT_MS, maxBytes: MAX_RENAME_BYTES, ...(signal ? { signal } : {}) })
  if (r.missing || r.code !== 0) return null
  const parts = r.stdout.split('\0')
  const out: Array<[string, string, number]> = []
  // `R<score>` NUL old NUL new NUL: the score is git's similarity in percent; a field that is no number counts as 0.
  for (let i = 0; i + 2 < parts.length; i += 3) out.push([parts[i + 1], parts[i + 2], Number.parseInt(parts[i].slice(1), 10) || 0])
  return out
}

/** Whether `root` sits in a git repository: a `.git` (folder, or the file a worktree or submodule has) in it or above it. */
export async function insideGitRepo(root: string, has: (p: string) => Promise<boolean> = exists): Promise<boolean> {
  let at = resolve(root)
  for (;;) {
    if (await has(join(at, '.git'))) return true
    const up = dirname(at)
    if (up === at) return false
    at = up
  }
}

const slashBase = (root: string): string => root.replace(/\\/g, '/').replace(/\/+$/, '')

/** A file the snapshot can map: what the code index indexes, in a language the extractor knows. */
const isSourceFile = (abs: string): boolean => isIndexableCodeFile(abs) && languageForFile(abs) !== null

export interface ListSourceDeps {
  inRepo?: (root: string) => Promise<boolean>
  git?: (root: string) => Promise<RepoListing | null>
  walk?: (root: string) => Promise<WalkResult>
}

/** The files of a folder: a walk's, or git's, which also says when the nested repositories were cut. */
export interface SourceListing extends WalkResult {
  /** The nested repositories held more than MAP_FILE_CAP files: some of theirs are left out. */
  nestedCapped?: boolean
}

/**
 * The capped walk of `root` (a plain folder, or a nested repository git refuses): source files the world shows,
 * minus what the folder's own .gitignore names, read inside `within` (default `root`: the folder listed).
 */
async function walkSources(root: string, cap?: number, within?: string): Promise<WalkResult> {
  const base = slashBase(root)
  const ignored = await readRootIgnore(root, within === undefined ? {} : { within })
  return walkFolder(root, {
    keep: (rel) => !isIgnored(rel) && isSourceFile(`${base}/${rel}`),
    ...(ignored ? { ignored } : {}),
    ...(cap === undefined ? {} : { cap })
  })
}

/** git's listing as the world's: the repository itself is never cut, and a nested cut is said apart. */
function fromGit(listed: RepoListing): SourceListing {
  return { files: listed.files, capped: false, unreadable: listed.unreadable, ...(listed.nestedCapped ? { nestedCapped: true } : {}) }
}

/**
 * The files of `root`: git's listing inside a repository, else (a plain folder, or git refused) a capped walk. A
 * listing git answered with nothing (a folder its ignore files cover whole) is walked as well, and the walk is the
 * world when it found files on disk; otherwise the empty listing stands.
 */
export async function listSourceFiles(root: string, deps: ListSourceDeps = {}): Promise<SourceListing> {
  const walk = deps.walk ?? ((r: string) => walkSources(r))
  if (await (deps.inRepo ?? insideGitRepo)(root)) {
    const listed = await (deps.git ?? gitListFiles)(root)
    if (listed !== null && listed.files.length > 0) return fromGit(listed)
    if (listed !== null) {
      const walked = await walk(root)
      return walked.files.length > 0 || walked.unreadable.length > 0 ? walked : fromGit(listed)
    }
  }
  return walk(root)
}

/** Why a folder gives no file to map (WP4b F-R9), asked only once its listing found none. */
export type NoFilesReason = NonNullable<GraphSnapshot['noFiles']>

export interface WhyNoFilesDeps {
  /** Any file the folder holds (default: firstFile). */
  walk?: (root: string) => Promise<WalkResult>
}

/** A dot-name (.git, .gitignore, .vscode) is the folder's housekeeping, not one of its files. */
const housekeeping = (rel: string): boolean => rel.split('/').some((part) => part.startsWith('.'))

/** The first file a person would call one of the folder's: not one the map always skips, the folder's .gitignore
 *  leaves out, or housekeeping. */
async function firstFile(root: string): Promise<WalkResult> {
  const ignored = await readRootIgnore(root)
  return walkFolder(root, { keep: (rel) => !isIgnored(rel) && !housekeeping(rel), cap: 1, ...(ignored ? { ignored } : {}) })
}

/**
 * Why `root` lists no file to map: 'unreadable' when it does not open as a folder (gone, an unmounted drive, a file,
 * no permission), 'unsupported' when it holds files in no language Lumopolis maps, else 'empty'.
 */
export async function whyNoFiles(root: string, deps: WhyNoFilesDeps = {}): Promise<NoFilesReason> {
  try {
    await (await opendir(root)).close()
  } catch {
    return 'unreadable'
  }
  const any = await (deps.walk ?? firstFile)(root)
  return any.files.length > 0 || any.unreadable.length > 0 ? 'unsupported' : 'empty'
}

/**
 * A listing: plain names, or a listing that says whether it stopped at its cap (or only the nested repositories
 * did) and which names it could not read.
 */
export type FileListing = string[] | { files: string[]; capped: boolean; unreadable?: string[]; nestedCapped?: boolean }

export interface FileSnapshotDeps {
  /** Folder-relative files under `root` (default: listSourceFiles). */
  listFiles?: (root: string) => Promise<FileListing>
  /** Reads one file by its absolute path; null or a rejection reads as absent. */
  read: (p: string) => Promise<SourceText>
  /** Files read at once (default READ_CONCURRENCY). */
  concurrency?: number
  /**
   * The listing as a snapshot, before any file is read: every file the world shows, with no imports yet. A first map
   * can be drawn from it (grouping needs only paths) while the reads go on.
   */
  onListed?: (paths: GraphSnapshot) => void
  /** Text or a size marker for the compile, which need not read the file again. */
  onText?: (rel: string, text: Exclude<SourceText, null>) => void
  /** Reads done out of the reads there are, after each read. */
  onRead?: (done: number, total: number) => void
  /**
   * OF-24: awaited before each file is read, so the reads rest while keys arrive in a terminal (typingGate.ts). Taken
   * before the read, not inside it: a read that throws still ends the pass, and one that rejects still reads as absent.
   */
  turn?: () => Promise<void>
  /** Why a folder with no file to map has none (default: whyNoFiles). */
  whyNoFiles?: (root: string) => Promise<NoFilesReason>
}

/** A relative path that stays inside the folder: no absolute path, drive, `..` or empty segment. */
function safeRelative(file: string): string | null {
  const rel = file.replace(/\\/g, '/')
  if (rel === '' || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return null
  return rel.split('/').some((part) => part === '' || part === '.' || part === '..') ? null : rel
}

/**
 * The structure-only snapshot of `root`. Never rejects for a missing or unreadable file; such a file is simply absent.
 * A listing that fails lists nothing, except git missing from a repository, which rejects with NO_GIT_MESSAGE so the
 * pane says so rather than showing an empty world. A file the world leaves out (group.ts isIgnored) is never read. A
 * capped listing records how many files are mapped (filesCapped), one whose nested repositories alone were cut the
 * cap they shared (nestedCapped); names the listing could not read pass through
 * (unreadable), for the world's count. Files are read READ_CONCURRENCY at a time, and a listing of more than
 * MAP_FILE_CAP files has only that many read (readCap.ts cappedReads); the others join with no imports.
 */
export async function snapshotFromFiles(root: string, deps: FileSnapshotDeps): Promise<GraphSnapshot> {
  const base = slashBase(root)
  let listing: Exclude<FileListing, string[]>
  try {
    const got = await (deps.listFiles ?? listSourceFiles)(root)
    listing = Array.isArray(got) ? { files: got, capped: false } : got
  } catch (e) {
    if ((e as Error).message === NO_GIT_MESSAGE) throw e
    listing = { files: [], capped: false }
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  for (const raw of new Set(listing.files)) {
    const rel = safeRelative(raw)
    if (rel === null || seen.has(rel) || isIgnored(rel) || !isSourceFile(`${base}/${rel}`)) continue
    seen.add(rel)
    candidates.push(rel)
  }
  candidates.sort()
  const unreadable = listing.unreadable ?? []
  // The top-level dot-folders whose source files the world leaves out as tooling (look spec §9.1), counted so the
  // world can say so (review M-1); a file left out anyway (node_modules) or that is no source counts for none.
  const tooling = toolingFolderCount(listing.files.flatMap((raw) => {
    const rel = safeRelative(raw)
    return rel !== null && isToolingPath(rel) && isSourceFile(`${base}/${rel}`) ? [rel] : []
  }))
  const notes = {
    ...(listing.nestedCapped ? { nestedCapped: MAP_FILE_CAP } : {}),
    ...(unreadable.length > 0 ? { unreadable: [...unreadable] } : {}),
    ...(tooling > 0 ? { toolingFolders: tooling } : {})
  }
  deps.onListed?.({
    root: base,
    files: [...candidates],
    symbols: [],
    callEdges: [],
    fileImports: Object.fromEntries(candidates.map((f) => [f, [] as string[]])),
    ...(listing.capped ? { filesCapped: candidates.length } : {}),
    ...notes
  })
  // More files than a map reads: every one is still shown, but only the capped set is read (readCap.ts), the rest
  // join with no imports.
  const capped = cappedReads(candidates)
  const toRead = capped === null ? candidates : readOrder(candidates).filter((f) => capped.has(f))
  const found: (string[] | null)[] = new Array<string[] | null>(toRead.length).fill(null)
  let done = 0
  // Whether any file could be read at all (WP4b fix round 1, I1): a file read but holding nothing to map (an empty
  // main.py in a new project) is not a folder Lumopolis can't read.
  let readAny = false
  await eachLimit(toRead, deps.concurrency ?? READ_CONCURRENCY, async (rel, i) => {
    if (deps.turn) await deps.turn()
    const content = await deps.read(`${base}/${rel}`).catch(() => null)
    deps.onRead?.(++done, toRead.length)
    if (content === null) return
    readAny = true
    // Too long to scan: keep the part even when the bounded reader never loaded the text.
    if (content === SOURCE_TOO_LARGE || content.length > MAX_SNAPSHOT_FILE_CHARS) {
      deps.onText?.(rel, SOURCE_TOO_LARGE)
      found[i] = []
      return
    }
    deps.onText?.(rel, content)
    const ex = extractFile(rel, content)
    if (ex) found[i] = ex.imports
  })
  const files: string[] = []
  const fileImports: Record<string, string[]> = {}
  toRead.forEach((rel, i) => {
    const imports = found[i]
    if (imports === null) return
    files.push(rel)
    fileImports[rel] = imports
  })
  if (capped !== null) {
    for (const rel of candidates) {
      if (capped.has(rel)) continue
      files.push(rel)
      fileImports[rel] = []
    }
  }
  files.sort()
  // Nothing to map (WP4b F-R9): files listed that none maps say so at once, and so do files to map that held nothing
  // (empty: the folder was read, it holds no code yet) or none of which could be read (unreadable). An empty listing
  // (or one that failed) looks at the folder itself.
  const noFiles: NoFilesReason | null = files.length > 0
    ? null
    : candidates.length > 0
      ? readAny ? 'empty' : 'unreadable'
      : listing.files.length > 0
        ? 'unsupported'
        : await (deps.whyNoFiles ?? whyNoFiles)(root)
  return {
    root: base,
    files,
    symbols: [],
    callEdges: [],
    fileImports,
    ...(listing.capped ? { filesCapped: files.length } : {}),
    ...notes,
    ...(noFiles !== null ? { noFiles } : {})
  }
}
