// NOTESRENAME (D4): which files of the previous world moved, and to what path. idRenames (idMigration.ts) pairs a part with
// its old id by the files it holds, so a building whose only file was renamed shared no file with its old self and lost its
// notes, hand-set names and position. The map built here is read through before that pairing: the old building's files are
// read as their new paths, and the ordinary majority rule does the rest.
//
// Two sources, git first:
//  1. Git's own rename list between the previous compile's commit and the index (`renamedSince`, fileSnapshot.ts). A pair is
//     taken under the same safety rules as a hash pair: the file is not empty and not oversized (their hash says nothing), and
//     when both texts are known and equal, that text is held by exactly one vanished and one appeared file (git picks one source
//     of two identical files arbitrarily; that is no evidence). When the texts differ (a rename with an edit), or a side was not
//     read, git's own similarity score decides: SIMILARITY_FLOOR below.
//  2. The exact content hash of a file that vanished and a file that appeared (the stage cache already holds each file's hash,
//     so nothing is read again). The hash is of the text as read, utf8-decoded, line ends as they are: a rename never changes
//     line endings, so a file saved with other line ends is an edit and stays unpaired, and a CRLF file renamed unchanged pairs.
//     It is contentHash's length plus two 32-bit FNV-1a hashes, not a cryptographic hash: among the few candidates of one compile
//     a collision is negligible, and a collision would only carry notes to a building of the same size and the same shape.
//     It is OFF when the file list was capped (`capped`): a file past the cap has no hash, so "no other file holds it" proves
//     nothing. Git pairs still stand then; their equal-hash uniqueness check sees only the files that have a hash (residual,
//     reported: a capped list can hide a second identical file; the pair still needs git to have listed it as a rename).
//
// The map is one to one. A hash pairs only when exactly one vanished file and one appeared file hold it, and no other file of
// either world does (two identical files, a copied file, boilerplate: no evidence, so nothing pairs). The caller leaves out the
// hash of an empty file and of an oversized file (null: known, never evidence) and of a file it did not read (undefined).

import { COMMIT_ID } from '../repoFileList'

/**
 * Git's rename list since a commit: `[old, new, score]` paths relative to the folder and git's similarity (the number of its
 * `R<score>` field, 0 to 100), or null when git has no answer.
 */
export type GitRenames = (head: string, signal?: AbortSignal) => Promise<ReadonlyArray<readonly [string, string, number]> | null>

/**
 * Git's similarity, in percent, a rename with an edit needs before notes follow it. Git itself lists a pair from 50 up, so a
 * file that was half rewritten (a Button turned into a different component) would take the old one's notes. 70 keeps a rename
 * with a real edit (a header, an import, a few lines) and drops a rewrite. LEAD ruling for this work; the one number to tune.
 */
export const SIMILARITY_FLOOR = 70

/** A file's content hash: the text's, null when it is known never to be evidence (empty, oversized), undefined when not read. */
export type FileHash = string | null | undefined

export interface MovedInput {
  /** The previous world's files and the current files. */
  before: readonly string[]
  after: readonly string[]
  /** The commit the previous compile was made at ('' or a name that is not a commit id: git is not asked). */
  head: string
  hashBefore: (file: string) => FileHash
  hashAfter: (file: string) => FileHash
  gitRenames?: GitRenames
  /** The file list was cut at a cap (or the read cap): some files are missing or unhashed, so the hash pass is off. */
  capped?: boolean
}

/** The files that moved, old path → new path, one to one. Empty when no file vanished or none appeared (no hash is computed). */
export async function movedFiles(input: MovedInput): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const was = new Set(input.before)
  const now = new Set(input.after)
  const gone = input.before.filter((f) => !now.has(f))
  const came = input.after.filter((f) => !was.has(f))
  if (gone.length === 0 || came.length === 0) return out
  const goneSet = new Set(gone)
  const cameSet = new Set(came)

  const count = (files: readonly string[], hash: (f: string) => FileHash): Map<string, number> => {
    const n = new Map<string, number>()
    for (const f of files) {
      const h = hash(f)
      if (typeof h === 'string') n.set(h, (n.get(h) ?? 0) + 1)
    }
    return n
  }
  const olds = count(input.before, input.hashBefore)
  const news = count(input.after, input.hashAfter)

  const used = new Set<string>()
  const pairs = COMMIT_ID.test(input.head) && input.gitRenames ? await input.gitRenames(input.head).catch(() => null) : null
  for (const [from, to, score] of pairs ?? []) {
    if (!goneSet.has(from) || !cameSet.has(to) || out.has(from) || used.has(to)) continue
    const hb = input.hashBefore(from)
    const ha = input.hashAfter(to)
    if (hb === null || ha === null) continue
    // Equal text: the hash rules (unique on both sides). Anything else: git's own score against the floor.
    if (typeof hb === 'string' && hb === ha ? olds.get(hb) !== 1 || news.get(hb) !== 1 : !(score >= SIMILARITY_FLOOR)) continue
    out.set(from, to)
    used.add(to)
  }
  if (input.capped) return out

  const byHash = new Map<string, string>()
  for (const f of gone) {
    const h = input.hashBefore(f)
    if (typeof h === 'string' && !out.has(f) && olds.get(h) === 1) byHash.set(h, f)
  }
  for (const f of came) {
    const h = input.hashAfter(f)
    if (typeof h !== 'string' || used.has(f) || news.get(h) !== 1) continue
    const from = byHash.get(h)
    if (from !== undefined) out.set(from, f)
  }
  return out
}
