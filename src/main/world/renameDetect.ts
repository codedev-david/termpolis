// NOTESRENAME (D4): which files of the previous world moved, and to what path. idRenames (idMigration.ts) pairs a part with
// its old id by the files it holds, so a building whose only file was renamed shared no file with its old self and lost its
// notes, hand-set names and position. The map built here is read through before that pairing: the old building's files are
// read as their new paths, and the ordinary majority rule does the rest.
//
// Two sources, git first:
//  1. Git's own rename list between the previous compile's commit and the index (`renamedSince`, fileSnapshot.ts). It is used
//     only when git itself says so, so a rename with an edit below git's similarity threshold stays unpaired.
//  2. The exact content hash of a file that vanished and a file that appeared (the stage cache already holds each file's hash,
//     so nothing is read again). The hash is of the text as read, utf8-decoded, line ends as they are: a rename never changes
//     line endings, so a file saved with other line ends is an edit and stays unpaired, and a CRLF file renamed unchanged pairs.
//     It is contentHash's length plus two 32-bit FNV-1a hashes, not a cryptographic hash: among the few candidates of one compile
//     a collision is negligible, and a collision would only carry notes to a building of the same size and the same shape.
//
// The map is one to one. A hash pairs only when exactly one vanished file and one appeared file hold it, and no other file of
// either world does (two identical files, a copied file, boilerplate: no evidence, so nothing pairs). The caller leaves out the
// hash of an empty file, of an oversized file and of a file it did not read, so none of them pairs by text.

/** Git's rename list since a commit: `[old, new]` paths relative to the folder, or null when git has no answer. */
export type GitRenames = (head: string) => Promise<ReadonlyArray<readonly [string, string]> | null>

export interface MovedInput {
  /** The previous world's files and the current files. */
  before: readonly string[]
  after: readonly string[]
  /** The commit the previous compile was made at ('' or a name that is not a commit id: git is not asked). */
  head: string
  /** A file's content hash on each side; undefined: no usable hash (not read, empty, oversized). */
  hashBefore: (file: string) => string | undefined
  hashAfter: (file: string) => string | undefined
  gitRenames?: GitRenames
}

/** A full commit id. Anything else (a branch name, an option, '') is never handed to git. */
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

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

  const used = new Set<string>()
  const pairs = COMMIT_ID.test(input.head) && input.gitRenames ? await input.gitRenames(input.head).catch(() => null) : null
  for (const [from, to] of pairs ?? []) {
    if (!goneSet.has(from) || !cameSet.has(to) || out.has(from) || used.has(to)) continue
    out.set(from, to)
    used.add(to)
  }

  const count = (files: readonly string[], hash: (f: string) => string | undefined): Map<string, number> => {
    const n = new Map<string, number>()
    for (const f of files) {
      const h = hash(f)
      if (h !== undefined) n.set(h, (n.get(h) ?? 0) + 1)
    }
    return n
  }
  const olds = count(input.before, input.hashBefore)
  const news = count(input.after, input.hashAfter)
  const byHash = new Map<string, string>()
  for (const f of gone) {
    const h = input.hashBefore(f)
    if (h !== undefined && !out.has(f) && olds.get(h) === 1) byHash.set(h, f)
  }
  for (const f of came) {
    const h = input.hashAfter(f)
    if (h === undefined || used.has(f) || news.get(h) !== 1) continue
    const from = byHash.get(h)
    if (from !== undefined) out.set(from, f)
  }
  return out
}
