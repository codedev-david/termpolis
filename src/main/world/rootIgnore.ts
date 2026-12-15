// The .gitignore at the top of a walked folder (world host, Node only): a folder outside git (a repository downloaded
// as a ZIP, say) still names its build output and caches there, so the walk leaves them out as git would.
//
// Supported, as git reads them: blank lines and # comments; a name or glob (* and ?) with no slash, matching at any
// depth; a trailing / for folders only; a leading or inner / anchoring the pattern to the folder; ** as a whole part
// of the path: a leading **/ (any depth), an inner /**/ (zero or more folders), a trailing /** (everything inside the
// folder, not the folder itself) and a lone ** (everything); a leading ! re-including what an earlier line left out,
// the last line that matches deciding. As in git, a file re-included inside a folder that is left out stays out: the
// walk never enters that folder. [] character classes ([abc], [a-z], [!x] or [^x], [[:digit:]] and the other POSIX
// names) and backslash escapes (so \! and \# lines, and an escaped trailing space) as git's wildmatch reads them; a
// bracket git could not read (never closed, or an unknown [:name:]) fails closed: it matches any run of characters
// within the path part, so a line is never dropped and leaves out more, not less (privacy audit B2).
// Not read here: .gitignore files further down, .git/info/exclude or the user's global excludes. A caller that can run
// git asks git instead (readGitIgnore, below) and comes back here only outside a work tree.
// Case (WP5, WP1 F1): git matches patterns ignoring case when core.ignorecase is on, and sets it when it makes a repository
// on a file system that ignores case (Windows and macOS, as a rule). A folder outside git has no config to read, so the
// walk asks its file system the same question git asks: whether the .gitignore answers to another case (foldsCaseAt).
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { foldsCase } from '../../shared/caseFolding'
import { confinedReader } from './folderSafety'

/** Whether a folder-relative path (`/` separated) is ignored; `isDir` tells a folder from a file. */
export type IgnoreMatcher = (rel: string, isDir: boolean) => boolean

interface Rule {
  /** The whole folder-relative path must match. */
  re: RegExp
  dirOnly: boolean
  /** A ! line: a match re-includes. */
  negated: boolean
}

const escapeRe = (c: string): string => c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

const POSIX_CLASSES: Record<string, string> = {
  alnum: 'A-Za-z0-9', alpha: 'A-Za-z', blank: ' \\t', cntrl: '\\x00-\\x1f\\x7f', digit: '0-9', graph: '\\x21-\\x7e',
  lower: 'a-z', print: '\\x20-\\x7e', punct: '!-\\/:-@\\[-`{-~', space: '\\s', upper: 'A-Z', xdigit: '0-9A-Fa-f'
}

/** The bracket expression opening at part[start] as a regex matching one character (never `/`), and the index of its
 *  closing `]`; null when git could not read it (never closed, or an unknown [:name:]). */
function bracket(part: string, start: number): { re: string; end: number } | null {
  let i = start + 1
  const negated = part[i] === '!' || part[i] === '^'
  if (negated) i++
  let body = ''
  for (let first = true; i < part.length; first = false, i++) {
    const c = part[i]
    if (c === ']' && !first) return { re: negated ? `[^/${body}]` : `(?:(?!/)[${body}])`, end: i }
    if (c === '[' && part[i + 1] === ':') {
      const close = part.indexOf(':]', i + 2)
      const cls = close < 0 ? undefined : POSIX_CLASSES[part.slice(i + 2, close)]
      if (cls === undefined) return null
      body += cls
      i = close + 1
      continue
    }
    let lit = c
    if (c === '\\') {
      if (++i >= part.length) return null
      lit = part[i]
    }
    // A range: the next character is `-` and one after it is not the closing `]`.
    if (part[i + 1] === '-' && i + 2 < part.length && part[i + 2] !== ']') {
      let hi = part[i + 2]
      i += 2
      if (hi === '\\') {
        if (++i >= part.length) return null
        hi = part[i]
      }
      body += `${escapeRe(lit)}-${escapeRe(hi)}`
    } else body += escapeRe(lit)
  }
  return null
}

/** One path part of a pattern (no `/`) as a regex: * and ? never cross a `/`, [] is a bracket expression, \ escapes. */
function glob(part: string): string {
  let re = ''
  for (let i = 0; i < part.length; i++) {
    const c = part[i]
    if (c === '*') {
      while (part[i + 1] === '*') i++
      re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '[') {
      const b = bracket(part, i)
      // Fail closed (privacy audit B2): a bracket git could not read matches any run of characters within the part.
      if (b === null) return `${re}[^/]*`
      re += b.re
      i = b.end
    } else if (c === '\\' && i + 1 < part.length) re += escapeRe(part[++i])
    else re += escapeRe(c)
  }
  return re
}

/** The line with git's trailing spaces taken off: unescaped ones only (`a\ ` keeps its space). */
function trimTrailing(line: string): string {
  let end = line.replace(/\r$/, '').length
  while (end > 0 && /[ \t]/.test(line[end - 1])) {
    let slashes = 0
    while (end - 2 - slashes >= 0 && line[end - 2 - slashes] === '\\') slashes++
    if (slashes % 2 === 1) break
    end--
  }
  return line.slice(0, end)
}

function rule(line: string, foldCase: boolean): Rule | null {
  let p = trimTrailing(line)
  if (p === '' || p.startsWith('#')) return null
  const negated = p.startsWith('!')
  if (negated) p = p.slice(1)
  let dirOnly = false
  if (p.endsWith('/')) {
    dirOnly = true
    p = p.slice(0, -1)
  }
  // A slash anywhere but the end anchors the pattern to the folder; without one it matches at any depth.
  if (p.startsWith('/')) p = p.slice(1)
  else if (!p.includes('/')) p = `**/${p}`
  const parts = p.split('/').filter((part, i, all) => !(part === '**' && all[i - 1] === '**'))
  if (parts.some((part) => part === '')) return null
  let re = ''
  parts.forEach((part, i) => {
    const last = i === parts.length - 1
    if (part === '**') re += i === 0 ? (last ? '.*' : '(?:.*/)?') : last ? '/.+' : '(?:/.+)?'
    else re += (i > 0 && !(i === 1 && parts[0] === '**') ? '/' : '') + glob(part)
  })
  // `s`: a name may hold a line break (Linux and macOS allow one), and git's ** still matches it (HOLD-B #87, WP1 F3).
  return { re: new RegExp(`^${re}$`, foldCase ? 'is' : 's'), dirOnly, negated }
}

/** The matcher for a .gitignore's text; `foldCase` matches its patterns ignoring case, as git does with core.ignorecase. */
export function parseRootIgnore(text: string, opts: { foldCase?: boolean } = {}): IgnoreMatcher {
  const foldCase = opts.foldCase === true
  const rules = text
    .split(/\r?\n/)
    .map((line) => rule(line, foldCase))
    .filter((r): r is Rule => r !== null)
  return (rel, isDir) => {
    let ignored = false
    for (const r of rules) if ((isDir || !r.dirOnly) && r.re.test(rel)) ignored = !r.negated
    return ignored
  }
}

/** One path's device and file id (lstat: a link is never followed). */
export type FileIdOf = (path: string) => Promise<{ dev: bigint | number; ino: bigint | number }>
const realFileId: FileIdOf = (p) => lstat(p, { bigint: true })

/**
 * Whether the file system under `root` ignores case, found as git finds it for core.ignorecase: the .gitignore asked for
 * under another case is the same file (same device and file id). A file system with no file ids (0), or a .gitignore gone
 * since it was read, is judged by the platform (Windows and macOS fold case).
 */
export async function foldsCaseAt(root: string, fileId: FileIdOf = realFileId): Promise<boolean> {
  const own = await fileId(join(root, '.gitignore')).catch(() => null)
  if (!own || !own.ino) return foldsCase()
  const other = await fileId(join(root, '.GITIGNORE')).catch(() => null)
  return other !== null && other.dev === own.dev && other.ino === own.ino
}

export interface RootIgnoreOptions {
  /** How the case rule asks for a file's id (foldsCaseAt; tests inject one). */
  fileId?: FileIdOf
  /** The folder the .gitignore's real path must stay inside (default `root`): the project listed, when `root` is a
   *  folder inside it walked on its own (a nested repository git refuses). */
  within?: string
  /** The real path of a path (default the platform's, as confinedReader; tests inject one). */
  real?: (p: string) => Promise<string>
}

/**
 * The matcher for `root`'s own .gitignore; undefined when it has none, or it cannot be read. It is read as a source file
 * is (WP6 W2-1, F09): through confinedReader, so a .gitignore that is a link to a file outside `within` is not read, and
 * a folder never takes its rules from a file elsewhere.
 */
export async function readRootIgnore(root: string, opts: RootIgnoreOptions = {}): Promise<IgnoreMatcher | undefined> {
  const read = confinedReader(opts.within ?? root, (p) => readFile(p, 'utf8'), opts.real)
  const text = await read(join(root, '.gitignore')).catch(() => null)
  return text === null ? undefined : parseRootIgnore(text, { foldCase: await foldsCaseAt(root, opts.fileId) })
}

/** Runs git with these arguments in `cwd` and gives its output (main's safeGitAsync: async, argv-safe, off the main thread). */
export type GitRunner = (args: string[], cwd: string) => Promise<string>

const NOT_A_REPO = /not a git repository/i

/**
 * What git itself leaves out under `root` when `root` is inside a git work tree: nested .gitignore files,
 * .git/info/exclude, the user's global excludes and every pattern git reads (privacy audit B2). One `git ls-files`
 * lists the untracked files and folders git ignores (an ignored folder once, as `dir/`), as paths from `root`; a tracked
 * file is never ignored, as in git. Null when `root` is not in a work tree, or git fails (logged): the caller then reads
 * the root .gitignore itself (readRootIgnore).
 */
export async function readGitIgnore(git: GitRunner, root: string, log: (msg: string) => void = console.warn): Promise<IgnoreMatcher | null> {
  const failed = (e: unknown): null => {
    const err = e as { message?: unknown; stderr?: unknown } | null
    const text = `${String(err?.message ?? e)} ${String(err?.stderr ?? '')}`
    if (!NOT_A_REPO.test(text)) log(`[world] git could not say what ${root} ignores; reading its .gitignore instead: ${String(err?.message ?? e)}`)
    return null
  }
  try {
    if ((await git(['rev-parse', '--is-inside-work-tree'], root)).trim() !== 'true') return null
  } catch (e) {
    return failed(e)
  }
  let out: string
  try {
    out = await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], root)
  } catch (e) {
    return failed(e)
  }
  const dirs = new Set<string>()
  const files = new Set<string>()
  for (const p of out.split('\0')) {
    if (p.endsWith('/')) dirs.add(p.slice(0, -1))
    else if (p !== '') files.add(p)
  }
  return (rel, isDir) => {
    if (isDir ? dirs.has(rel) : files.has(rel)) return true
    for (let i = rel.lastIndexOf('/'); i > 0; i = rel.lastIndexOf('/', i - 1)) if (dirs.has(rel.slice(0, i))) return true
    return false
  }
}
