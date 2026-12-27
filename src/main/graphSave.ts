/**
 * Saving a code graph to its file (1.63.5): one save of a file at a time, each through a temp file of its own.
 *
 * Before this, every save of a graph wrote one temp name (`<graph>.tmp`) and nothing kept two saves of one graph
 * apart. Node writes a file 512 KiB at a time, so two saves at once could each write part of that one temp file, and
 * the first rename installed a file made of both: it parsed and it loaded, a graph that was never in memory (seen on
 * macOS and Windows). A failed rename was swallowed, so a save could be lost with nothing said.
 *
 * Here a save that comes while a save of its file is under way waits for it, and the saves waiting become one, made
 * from the graph as it is when its turn comes: every file written is one whole save, and the newest graph is the last
 * one written. Each save writes its own temp name, removed if its write or rename fails. A rename that a reader holding
 * the file makes fail for a moment (EPERM, EBUSY, EACCES: Windows antivirus or the search indexer) is tried again a
 * few times, on every OS. A save that fails logs its error code once per code, and its outcome reaches every caller it
 * was made for.
 */
import * as fs from 'fs'
import * as fsp from 'fs/promises'
import * as path from 'path'

export type SaveOutcome = { ok: true } | { ok: false; code: string }

/** Makes the text of a graph, or null when there is none to save any more. */
type GraphText = () => string | null | Promise<string | null>

/** The save under way for a file, and the one save waiting behind it (every caller since it started). */
interface Queue {
  waiting: { text: GraphText; done: Array<(outcome: SaveOutcome) => void> } | null
}
const queues = new Map<string, Queue>()
let seq = 0
/** The error codes a failed save has already logged (each is logged once). */
const warned = new Set<string>()

/** How many times a rename is tried when a reader holding the file makes it fail (RENAME_RETRY_CODES). */
export const RENAME_TRIES = 5
const RENAME_RETRY_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY', 'EACCES'])

/**
 * Saves `text()` to `target`, after the save of `target` under way, if one is. `text` is called when the save's turn
 * comes, so a save that waited writes the graph as it is then; null then means there is no graph to save any more (a
 * reload dropped it), and nothing is written. Never rejects.
 */
export function saveGraphFile(target: string, text: GraphText): Promise<SaveOutcome> {
  return new Promise<SaveOutcome>((resolve) => {
    const queue = queues.get(target)
    if (queue !== undefined) {
      // A save of this file is under way: this one waits, and the saves waiting become one, of the newest graph.
      if (queue.waiting === null) queue.waiting = { text, done: [resolve] }
      else {
        queue.waiting.text = text
        queue.waiting.done.push(resolve)
      }
      return
    }
    const mine: Queue = { waiting: null }
    queues.set(target, mine)
    void run(target, mine, text, [resolve])
  })
}

async function run(target: string, queue: Queue, text: GraphText, done: Array<(outcome: SaveOutcome) => void>): Promise<void> {
  for (;;) {
    const outcome = await writeOnce(target, text)
    for (const d of done) d(outcome)
    const next = queue.waiting
    if (next === null) {
      queues.delete(target)
      return
    }
    queue.waiting = null
    text = next.text
    done = next.done
  }
}

async function writeOnce(target: string, text: GraphText): Promise<SaveOutcome> {
  const tmp = `${target}.${process.pid}.${++seq}.tmp` // its own name: never another save's
  let step = 'write'
  try {
    const body = await text() // in the try: a graph too big to stringify (RangeError) is a failed save, never a hung one
    if (body === null) return { ok: true } // no graph to save any more: nothing to write, nothing failed
    await fs.promises.writeFile(tmp, body)
    step = 'rename'
    await renameRetrying(tmp, target) // atomic replace
    return { ok: true }
  } catch (e) {
    const code = codeOf(e)
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined) // a failed save leaves no temp file behind
    if (!warned.has(code)) {
      // Once per error code: a disk that stays full must not log on every file-watch re-index.
      warned.add(code)
      console.warn(`[code-graph] could not save ${path.basename(target)} (${step}): ${code}`)
    }
    return { ok: false, code }
  }
}

async function renameRetrying(from: string, to: string): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await fs.promises.rename(from, to)
    } catch (e) {
      if (i >= RENAME_TRIES || !RENAME_RETRY_CODES.has(codeOf(e))) throw e
      await new Promise<void>((resolve) => setTimeout(resolve, 20 * i))
    }
  }
}

/** The number of files with a save under way (tests). */
export function _savesUnderWay(): number {
  return queues.size
}

function codeOf(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | null)?.code
  if (typeof code === 'string' && code !== '') return code
  return e instanceof Error ? e.name : 'ERROR'
}

/** A save's temp file: `code-graph[-<key>].json.<pid>.<n>.tmp` (its pid is group 1), or `code-graph[-<key>].json.tmp`
 *  from before 1.63.5. */
const GRAPH_TMP_RE = /^code-graph(?:-[0-9a-f]{16})?\.json(?:\.(\d+)\.\d+)?\.tmp$/

/** How old another process's temp file must be before a load removes it: older than any save takes, so a save of
 *  another Termpolis using the same folder is never cut short. */
export const ORPHAN_TMP_AGE_MS = 10 * 60_000

/**
 * Removes the temp files in `d` that saves of other processes left (a crash, or a failed save from before 1.63.5,
 * leaves one) once they are older than ORPHAN_TMP_AGE_MS, and resolves to how many it removed. A temp file whose
 * name holds this process's pid is a save of this process, under way or to come: it is never touched, whatever its
 * time reads (a clock stepped back makes a new file look old). Nothing else in `d` is. Off the main thread (fs
 * promises), and it never rejects.
 */
export async function removeOrphanGraphTemps(d: string, names: readonly string[]): Promise<number> {
  let removed = 0
  for (const name of names) {
    const m = GRAPH_TMP_RE.exec(name)
    if (!m || m[1] === String(process.pid)) continue
    const file = path.join(d, name)
    try {
      if (Date.now() - (await fsp.stat(file)).mtimeMs > ORPHAN_TMP_AGE_MS) {
        await fsp.unlink(file)
        removed++
      }
    } catch {
      /* gone already, or out of reach: left as it is */
    }
  }
  return removed
}
