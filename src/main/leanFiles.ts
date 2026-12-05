// LEANMODE (1.64.0): the lean skill and its two commands in Claude Code config folders. Ownership is by hash, never
// by name or marker: Termpolis writes a file only where none is, or over a text it shipped (or the ledger recorded),
// and takes back only a file whose text is still one of those. A file of the user's with the same name is kept and
// reported. Profiles that share skills/ and commands/ through links get each physical file once. Never throws.
import { createHash } from 'crypto'
import { mkdirSync, readFileSync, realpathSync, rmdirSync, statSync, unlinkSync } from 'fs'
import { basename, dirname, isAbsolute, join, resolve } from 'path'
import type { AgentIntegrationChange } from '../shared/agentIntegration'
import { LEAN_FILES, LEAN_SHIPPED_HASHES } from '../shared/leanText'
import { atomicWriteText, errorText } from './agentConfigIO'

/** A lean file Termpolis wrote, as the ledger keeps it. */
export interface LeanRecord {
  path: string
  sha256: string
}

export interface LeanTarget {
  path: string
  rel: string
  text: string
}

const FOREIGN = 'a file with this name is already there; yours is kept'
const EDITED = 'this file was changed after Termpolis wrote it, so it is kept'

/** What each file's row calls it, by file name. A ledger record with any other name is not Termpolis's. */
export const LEAN_FILE_WHAT: Readonly<Record<string, string>> = {
  'SKILL.md': 'Lean mode skill',
  'termpolis-lean-review.md': 'Lean mode review command',
  'termpolis-lean-audit.md': 'Lean mode audit command',
}

/** The hex sha256 of a text's UTF-8 bytes. */
export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function row(file: string, action: AgentIntegrationChange['action'], error?: string): AgentIntegrationChange {
  return { agent: 'claude', file, action, what: LEAN_FILE_WHAT[basename(file)], ...(error === undefined ? {} : { error }) }
}

/** The file as the filesystem finds it: its deepest existing folder with links resolved, case folded on Windows.
 *  Two paths with the same key are the same physical file. */
export function leanFileKey(path: string): string {
  let head = resolve(path)
  const rest: string[] = []
  for (;;) {
    try {
      head = join(realpathSync.native(head), ...rest)
      break
    } catch {
      const up = dirname(head)
      if (up === head) {
        head = join(head, ...rest)
        break
      }
      rest.unshift(basename(head))
      head = up
    }
  }
  return process.platform === 'win32' ? head.toLowerCase() : head
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** The three files in each folder that is a full path and exists, each physical file once (the first folder that
 *  reaches it names it). */
export function leanTargets(dirs: readonly string[]): LeanTarget[] {
  const out: LeanTarget[] = []
  const seen = new Set<string>()
  for (const dir of dirs) {
    if (!isAbsolute(dir) || !isDir(dir)) continue
    for (const f of LEAN_FILES) {
      const path = join(dir, ...f.rel.split('/'))
      const key = leanFileKey(path)
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ path, rel: f.rel, text: f.text })
    }
  }
  return out
}

type Read = { text: string | null } | { error: string }

function readFile(path: string): Read {
  try {
    return { text: readFileSync(path, 'utf-8') }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { text: null }
    return { error: errorText(e) }
  }
}

function isOurs(text: string, known: readonly string[], rec: LeanRecord | undefined): boolean {
  const have = sha256Text(text)
  return known.includes(have) || rec?.sha256 === have
}

function recordFor(recorded: readonly LeanRecord[], key: string): LeanRecord | undefined {
  return recorded.find((r) => leanFileKey(r.path) === key)
}

/** Write the three files into each folder. `known` are the hashes of texts that are Termpolis's to replace (what it
 *  shipped); a text the ledger recorded for that file counts too. Returns a row per file and the records to keep. */
export function installLeanFiles(
  dirs: readonly string[],
  recorded: readonly LeanRecord[],
  known: readonly string[] = LEAN_SHIPPED_HASHES,
): { rows: AgentIntegrationChange[]; records: LeanRecord[] } {
  const rows: AgentIntegrationChange[] = []
  const records: LeanRecord[] = []
  for (const t of leanTargets(dirs)) {
    const want = sha256Text(t.text)
    const read = readFile(t.path)
    if ('error' in read) {
      rows.push(row(t.path, 'skipped', read.error))
      continue
    }
    if (read.text === t.text) {
      rows.push(row(t.path, 'unchanged'))
      records.push({ path: t.path, sha256: want })
      continue
    }
    if (read.text !== null && !isOurs(read.text, known, recordFor(recorded, leanFileKey(t.path)))) {
      rows.push(row(t.path, 'skipped', FOREIGN))
      continue
    }
    try {
      mkdirSync(dirname(t.path), { recursive: true })
      atomicWriteText(t.path, t.text)
    } catch (e) {
      rows.push(row(t.path, 'skipped', errorText(e)))
      continue
    }
    rows.push(row(t.path, read.text === null ? 'add' : 'update'))
    records.push({ path: t.path, sha256: want })
  }
  return { rows, records }
}

/** Take the files back: those in each folder, and every recorded one wherever it is. A file whose text is no longer
 *  Termpolis's is kept (with a row when the ledger says Termpolis wrote it; none for a file that never was ours).
 *  `kept` are the records whose file could not be taken back, so a later call can try again. Files whose key is in
 *  `skip` are left alone (another profile's, reached through a link). */
export function removeLeanFiles(
  dirs: readonly string[],
  recorded: readonly LeanRecord[],
  known: readonly string[] = LEAN_SHIPPED_HASHES,
  skip: ReadonlySet<string> = new Set(),
): { rows: AgentIntegrationChange[]; kept: LeanRecord[] } {
  const rows: AgentIntegrationChange[] = []
  const kept: LeanRecord[] = []
  const paths: string[] = []
  const keys = new Set<string>(skip)
  const add = (p: string): void => {
    const key = leanFileKey(p)
    if (keys.has(key)) return
    keys.add(key)
    paths.push(p)
  }
  for (const t of leanTargets(dirs)) add(t.path)
  for (const r of recorded) if (isAbsolute(r.path) && LEAN_FILE_WHAT[basename(r.path)]) add(r.path)
  for (const path of paths) {
    const rec = recordFor(recorded, leanFileKey(path))
    const read = readFile(path)
    if ('error' in read) {
      if (rec) {
        rows.push(row(path, 'skipped', read.error))
        kept.push(rec)
      }
      continue
    }
    if (read.text === null) continue
    if (!isOurs(read.text, known, rec)) {
      if (rec) rows.push(row(path, 'skipped', EDITED))
      continue
    }
    try {
      unlinkSync(path)
    } catch (e) {
      rows.push(row(path, 'skipped', errorText(e)))
      if (rec) kept.push(rec)
      continue
    }
    rows.push(row(path, 'remove'))
    // The skill's own folder goes with it when nothing else is in it.
    if (basename(path) === 'SKILL.md') try { rmdirSync(dirname(path)) } catch { /* holds something else */ }
  }
  return { rows, kept }
}
