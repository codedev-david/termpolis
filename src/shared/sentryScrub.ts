/**
 * Scrubbing for every Sentry event and breadcrumb, main and renderer alike.
 *
 * A report is not private once it leaves the machine: the Sentry → GitHub pipeline files it as a
 * public issue, and #29–#31 carried a user's home directory — their account name — straight into
 * one. So this does not check a list of fields someone remembered. It rewrites every string an
 * event carries: any user path becomes `<home>`, any other absolute path becomes `<path>` but for
 * its file name (a drive, UNC or POSIX path outside home can name the person, their employer or a
 * client: C:\work\jdoe, \\fileserver\home$\jdoe, /media/jdoe), system folders excepted, the OS
 * user name standing as a path segment becomes `<user>`, a stack frame's file becomes its path inside the app
 * (`app:///out/main/index.js`), and the fields that name a machine or a person (server_name, user,
 * cookies, query strings) are dropped outright.
 *
 * Pure, with no Node or DOM dependency: the renderer has no `process` and no `os`. Main passes its
 * real home directory and user name in (ScrubOptions); the renderer relies on the path shapes.
 */

export const HOME_TOKEN = '<home>'
export const USER_TOKEN = '<user>'
export const PATH_TOKEN = '<path>'

export interface ScrubOptions {
  /** os.homedir(): replaced wherever it appears, in either separator and any case. */
  homeDir?: string
  /** os.userInfo().username: replaced where it stands as a path segment. */
  userName?: string
}

export type Scrub = (text: string) => string

// A Windows profile folder in every spelling an event carries one: C:\Users\x, C:\\Users\\x
// (JSON-escaped), C:/Users/x, /C:/Users/x and file:///C:/Users/x, any case. The name may hold
// spaces ("Jane Doe") only when a separator follows it, so "C:\Users\jane is read-only" keeps its
// prose.
const WIN_HOME_RE =
  /(?:file:\/\/\/?)?\/?(?<![a-z0-9])[a-z]:(?:\\+|\/+)(?:users|documents and settings)(?:\\+|\/+)(?:[^\\/\r\n\t"`<>|:;,=*?()[\]{} ]+(?: [^\\/\r\n\t"`<>|:;,=*?()[\]{} ]+)*(?=[\\/])|[^\\/\r\n\t"`<>|:;,=*?()[\]{} ]+)/gi

// The POSIX homes: /Users/x (macOS), /home/x (Linux), file:///Users/x, and the /c/Users/x and
// /mnt/c/Users/x a Windows path takes in Git Bash and WSL. Never mid-path or mid-URL
// (https://host/home/page is a page, not a home).
const POSIX_HOME_RE = /(?<![\w.])(?:file:\/\/)?(?:\/mnt)?(?:\/[a-z])?\/(?:users|home)\/[^/\\\s"'`<>|:;,()[\]{}*?=+]+/gi

// Every other absolute path becomes <path>, folders and last part alike, because outside home there
// is no telling which part names the person (C:\clients\acme, \\fileserver\share). Only a file name
// stays: the last part, when it has an extension (x.ts, notes.txt). A folder name is words joined by
// single spaces. A word holds no separator, quote or delimiter; it may hold an apostrophe (never
// first: '/a' and '/b' stay two paths), parentheses, brackets and braces (Jane's Drive, Acme (old),
// [client], {GUID}), and a comma, semicolon or equals sign where no other path follows it (Smith, John;
// but C:\a;D:\b and a,/b are two paths). Paths with no folder (E:\x, /b) and system folders, which
// name software and not people, are left alone.
const DELIM = `[;,=](?!\\s*(?:[A-Za-z]:|[\\\\/%]))`
const WORD = `(?:[^\\\\/\\s"'\`<>|:;,=*?]|${DELIM})(?:[^\\\\/\\s"\`<>|:;,=*?]|${DELIM})*`
const FOLDER = `${WORD}(?: +${WORD})*`
// The last part takes several words only where a quote or bracket closes them and the text goes on
// after it ('C:\x\Jane Doe'), so the prose after a path (C:\x\acme is locked) stays prose. A single
// word runs to its end, and collapse() gives back what closes it.
const CLOSE = `["'\`)\\]}>]`
const LAST = `(?:${WORD}(?: +${WORD})+(?=${CLOSE}(?:[\\s,;.:!?]|${CLOSE}|$))|${WORD})`
// Folders, each followed by a separator, then the last part.
const tail = (sep: string): string => `(?:${sep}+${FOLDER}(?=${sep}))*${sep}+${LAST}`

// C:\…, C:/…, /C:/… and file:///C:/…, any drive and case, but not C:\Windows (C:\Windows\Temp's
// subfolders excepted), Program Files or ProgramData.
const WIN_PATH_RE = new RegExp(
  `(?:file:\\/\\/\\/?)?\\/?(?<![a-z0-9])[a-z]:(?![\\\\/]+(?:windows(?![\\\\/]+temp[\\\\/]+[^\\\\/])|program files(?: \\(x86\\))?|programdata)[\\\\/])[\\\\/]+${FOLDER}(?=[\\\\/])${tail('[\\\\/]')}`,
  'gi',
)

// \\server\share\… and \\?\UNC\server\share\…, with the leading backslashes doubled again when
// JSON-escaped; not \\.\ or \\?\ otherwise (devices and long-path prefixes, whose drive path is
// scrubbed as one), and never inside a word or right after a path or token. The server counts as a
// folder: \\server\share goes whole.
const UNC_PATH_RE = new RegExp(`(?<![\\w\\\\/<>.:~-])\\\\{2,}(?:[.?]\\\\+unc\\\\+)?(?![.?])${WORD}${tail('\\\\')}`, 'gi')

// //server/share/…, never in a URL (a scheme's colon is followed by two slashes).
const SLASH_UNC_PATH_RE = new RegExp(`(?<![\\w.:\\\\/<>\\]~-])\\/\\/(?!\\/)${WORD}${tail('\\/')}`, 'g')

// /srv/…, /media/…, /Volumes/…, /root/… and file:// URLs to them. Never mid-path, right after a
// token, or in a URL (a host or port is followed by its path). /var and /private are system
// folders, but not the temp folders in them (/var/folders is macOS's per-user temp), nor /var/home.
const POSIX_SYSTEM = [
  'usr', 'bin', 'sbin', 'lib', 'lib32', 'lib64', 'libx32', 'etc', 'opt', 'proc', 'sys', 'dev',
  'var(?!\\/(?:folders|tmp|home)(?:\\/|$))', 'private(?!\\/(?:tmp|var\\/(?:folders|tmp))(?:\\/|$))',
  'System', 'Library', 'Applications', 'snap', 'nix',
].join('|')
const POSIX_PATH_RE = new RegExp(
  `(?<![\\w.\\\\/<>\\]~-])(?:file:\\/\\/)?\\/(?!\\/)(?!(?:${POSIX_SYSTEM})(?:\\/|$))${FOLDER}(?=\\/)${tail('\\/')}`,
  'g',
)

// The user's temp folder (after home became <home>) and %TEMP%: what is in them goes, as any path's
// folders do, but the folder itself stays, and so does a file straight inside it.
const USER_TEMP_RE = new RegExp(`(<home>[\\\\/]+appdata[\\\\/]+local[\\\\/]+temp|%te?mp%)(${tail('[\\\\/]')})`, 'gi')

const FILE_NAME_RE = /\.[a-z0-9]{1,10}$/i
const CLOSER_OF: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/** The last part of a path without the punctuation that ends a sentence or closes a bracket it never opened. */
function splitTrail(last: string): [string, string] {
  const count = (ch: string): number => last.split(ch).length - 1
  const left: Record<string, number> = { '(': count('('), '[': count('['), '{': count('{') }
  const right: Record<string, number> = { ')': count(')'), ']': count(']'), '}': count('}') }
  let end = last.length
  while (end > 0) {
    const ch = last[end - 1]
    const opener = CLOSER_OF[ch]
    if (opener) {
      if (left[opener] >= right[ch]) break
      right[ch]--
    } else if (!",;=.'".includes(ch)) break
    end--
  }
  return [last.slice(0, end), last.slice(end)]
}

/** A matched path as <path>, keeping its file name if it ends in one, and whatever closed it. */
function collapse(path: string): string {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  let start = cut
  while (start > 0 && (path[start - 1] === '\\' || path[start - 1] === '/')) start--
  const [last, trail] = splitTrail(path.slice(cut + 1))
  return FILE_NAME_RE.test(last) ? `${PATH_TOKEN}${path.slice(start, cut + 1)}${last}${trail}` : `${PATH_TOKEN}${trail}`
}

function collapseInTemp(match: string, root: string, rest: string): string {
  const sep = /^[\\/]+/.exec(rest)![0]
  const inside = rest.slice(sep.length)
  if (!/[\\/]/.test(inside) && FILE_NAME_RE.test(splitTrail(inside)[0])) return match
  return `${root}${sep}${collapse(rest)}`
}

const SEP = '[\\\\/]+'

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// The literal home directory, so a home the shapes above miss (D:\Profiles\x, /var/home/x) is still
// caught. Never the prefix of a longer name: home /Users/x leaves /Users/xavier alone.
function literalHomeRe(homeDir: string | undefined): RegExp | null {
  const root = (homeDir ?? '').replace(/[\\/]+$/, '')
  // Too short to be a real home ("/", "C:"): it would match all over the text.
  if (root.length < 3) return null
  const parts = root.split(/[\\/]+/)
  // A POSIX home opens with its separator: match exactly one there, so file:///Users/x keeps its
  // scheme's slashes and reads file://<home>.
  const body = parts[0] === ''
    ? `[\\\\/]${parts.slice(1).map(escapeRe).join(SEP)}`
    : parts.map(escapeRe).join(SEP)
  return new RegExp(`(?<![\\w.-])${body}(?![\\w.-])`, 'gi')
}

function userSegmentRe(userName: string | undefined): RegExp | null {
  // One letter would hit every single-letter directory.
  if (!userName || userName.length < 2) return null
  return new RegExp(`(?<=[\\\\/])${escapeRe(userName)}(?![\\w.-])`, 'gi')
}

/** A scrubber with the home and user patterns compiled once, for walking a whole event. */
export function makeScrubber(opts: ScrubOptions = {}): Scrub {
  const home = literalHomeRe(opts.homeDir)
  const user = userSegmentRe(opts.userName)
  return (text: string): string => {
    // Every pattern needs a path separator; most strings in an event have none.
    if (typeof text !== 'string' || !/[\\/]/.test(text)) return text
    let out = home ? text.replace(home, HOME_TOKEN) : text
    out = out.replace(WIN_HOME_RE, HOME_TOKEN).replace(POSIX_HOME_RE, HOME_TOKEN)
    out = out.replace(USER_TEMP_RE, collapseInTemp)
    out = out.replace(WIN_PATH_RE, collapse).replace(UNC_PATH_RE, collapse).replace(SLASH_UNC_PATH_RE, collapse)
    out = out.replace(POSIX_PATH_RE, collapse)
    return user ? out.replace(user, USER_TOKEN) : out
  }
}

export function scrubText(text: string, opts?: ScrubOptions): string {
  return makeScrubber(opts)(text)
}

/** A URL without its query string or fragment: tokens and search terms live there. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/)
  return cut === -1 ? url : url.slice(0, cut)
}

// Frame paths that already name nothing on the user's disk.
const KEEP_FRAME_PATH = /^(?:app:\/\/\/|node:|internal[/:]|native\b|<anonymous>)/

/**
 * A stack frame's file as its path inside the app, so a frame reads the same on every machine:
 * `…\resources\app.asar\out\main\index.js` and a dev build's `…/termpolis/out/main/index.js` both
 * become `app:///out/main/index.js`. Anything else outside the app is scrubbed like any text.
 */
export function toAppPath(path: string, scrub: Scrub): string {
  if (KEEP_FRAME_PATH.test(path)) return path
  const unified = path.replace(/\\+/g, '/')
  const inApp = /\/app\.asar(?:\.unpacked)?\/(.*)$/i.exec(unified) ?? /\/(out\/(?:main|preload|renderer)\/.*)$/i.exec(unified)
  return inApp ? `app:///${inApp[1]}` : scrub(path)
}

type Frame = Record<string, unknown>

function framesOf(event: Record<string, any>): Frame[] {
  const frames: Frame[] = []
  const collect = (list: unknown): void => {
    if (!Array.isArray(list)) return
    for (const entry of list) {
      const own = entry?.stacktrace?.frames
      if (Array.isArray(own)) frames.push(...own)
    }
  }
  collect(event.exception?.values)
  collect(event.threads?.values)
  if (Array.isArray(event.stacktrace?.frames)) frames.push(...event.stacktrace.frames)
  return frames
}

// Local variables and source lines: none of it is ours to send.
const FRAME_SOURCE_FIELDS = ['vars', 'pre_context', 'context_line', 'post_context']

const MAX_DEPTH = 40

// Every string, and every key, at any depth. Mutates in place: Sentry hands beforeSend an event
// that is ours to change, and a copy of a large event would cost more than the walk.
function scrubDeep(value: unknown, scrub: Scrub, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === 'string') return scrub(value)
  if (value === null || typeof value !== 'object') return value
  if (depth > MAX_DEPTH) return '[Truncated]'
  // Already scrubbed in place (a shared reference or a cycle).
  if (seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = scrubDeep(value[i], scrub, seen, depth + 1)
    return value
  }
  const obj = value as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    const next = scrubDeep(obj[key], scrub, seen, depth + 1)
    const safeKey = scrub(key)
    if (safeKey !== key) delete obj[key]
    obj[safeKey] = next
  }
  return value
}

// Breadcrumbs whose data names a URL (a request, a navigation).
const URL_CRUMB_CATEGORIES = new Set(['http', 'fetch', 'xhr', 'navigation', 'electron.net'])
const URL_CRUMB_FIELDS = ['url', 'to', 'from']

function scrubCrumbWith<T>(crumb: T, scrub: Scrub): T | null {
  if (!crumb || typeof crumb !== 'object') return crumb
  const c = crumb as unknown as { category?: unknown; data?: unknown }
  // Console lines are whatever the app logged: terminal text, prompts, paths. Never sent.
  if (c.category === 'console') return null
  if (typeof c.category === 'string' && URL_CRUMB_CATEGORIES.has(c.category) && c.data && typeof c.data === 'object') {
    const data = c.data as Record<string, unknown>
    for (const field of URL_CRUMB_FIELDS) {
      const v = data[field]
      if (typeof v === 'string') data[field] = toAppPath(stripQuery(v), scrub)
    }
  }
  scrubDeep(crumb, scrub, new WeakSet(), 0)
  return crumb
}

/** A breadcrumb fit to send, or null when it must not be kept at all (console output). */
export function scrubBreadcrumb<T>(crumb: T, opts: ScrubOptions = {}): T | null {
  return scrubCrumbWith(crumb, makeScrubber(opts))
}

/**
 * A Sentry event fit to send: frames rewritten to app paths with their locals and source lines
 * removed, the request reduced to a query-less URL, the machine name and user dropped, console
 * breadcrumbs dropped, and every remaining string and key scrubbed. Mutates and returns `event`.
 */
export function scrubEvent<T>(event: T, opts: ScrubOptions = {}): T {
  if (!event || typeof event !== 'object') return event
  const scrub = makeScrubber(opts)
  const e = event as unknown as Record<string, any>
  for (const frame of framesOf(e)) {
    if (!frame || typeof frame !== 'object') continue
    if (typeof frame.filename === 'string') frame.filename = toAppPath(frame.filename, scrub)
    if (typeof frame.abs_path === 'string') frame.abs_path = toAppPath(frame.abs_path, scrub)
    for (const field of FRAME_SOURCE_FIELDS) delete frame[field]
  }
  const request = e.request
  if (request && typeof request === 'object') {
    if (typeof request.url === 'string') request.url = toAppPath(stripQuery(request.url), scrub)
    delete request.cookies
    delete request.query_string
    delete request.data
  }
  delete e.server_name
  delete e.user
  if (Array.isArray(e.breadcrumbs)) {
    e.breadcrumbs = e.breadcrumbs.map((crumb: unknown) => scrubCrumbWith(crumb, scrub)).filter((crumb: unknown) => crumb !== null)
  }
  const seen = new WeakSet<object>()
  for (const key of Object.keys(e)) {
    // SDK-internal (scopes, the raw request): never serialised into the envelope, and not ours to touch.
    if (key === 'sdkProcessingMetadata') continue
    e[key] = scrubDeep(e[key], scrub, seen, 0)
  }
  return event
}

/**
 * The stable part of an updater error, for grouping and de-duplication: its first line, with
 * every URL, path, hash, hex id and number replaced by a placeholder. Two machines failing the
 * same way produce the same signature; a new failure mode produces a new one.
 */
export function normalizeUpdaterSignature(text: string): string {
  const firstLine = String(text ?? '').split(/\r?\n/, 1)[0]
  const signature = scrubText(firstLine)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '<url>')
    // A line number goes with its path; a colon before text ("<path>: No space left") does not.
    .replace(/<(?:home|path)>[^\s"'<>:]*(?::\d+)*/g, '<path>')
    // updaterErrors.scrubUpdaterText has already written the home as `~`.
    .replace(/(?<![\w~])~[\\/][^\s"'<>]*/g, '<path>')
    .replace(/(?<!\w)[a-z]:[\\/][^\s"'<>]*/gi, '<path>')
    .replace(/\\\\[^\s"'<>\\]+\\[^\s"'<>]*/g, '<path>')
    .replace(/(?<![\w.:/])\/[^\s"'<>:]+/g, '<path>')
    .replace(/[A-Za-z0-9+/]{16,}={0,2}/g, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? '<hash>' : run))
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{6,}\b/gi, '<hex>')
    .replace(/\d+(?:[.,:]\d+)*/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
  return signature || 'unknown'
}
