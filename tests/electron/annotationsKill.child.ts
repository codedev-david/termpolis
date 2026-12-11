// The children of annotationsKill.process.test.ts, bundled by esbuild and forked as plain node processes. DSN R7 (D7-7): every
// one drives the production writer as main drives it, with no transaction of the test's own around anything.
//
//   writer <dir> <first> <log> [hold]: main, holding the single-instance lock. startAnnotationWrites arms the writes and
//     settles what a crash left, alias adoption runs as a world's open runs it, each host intent goes straight to
//     answerAnnotationIntent as worldClient sends it, and, one after another, design changes (numbered from <first>) add a
//     note to the design through the designer's own annotate. Before any file of the world's is renamed into place (the one
//     step that can make a write final), the writer appends to <log>, fsynced, every op that rename makes final (watchCommits),
//     so an op that is not in the log never reached its commit point. OF-26: with a hold, the writer stops for good at one
//     kill point the parent picked and says so (`held`), so the parent's kill lands exactly there: `adopt`, at its first
//     rename before it is ready (inside the start-up settling or the adoption); `before`, at the rename that would make the
//     parent's own add (a note `forced-...`) final, before it; `after`, just after that rename, before the add is answered.
//   client <dir> <id> <seed> <count>: a world host. Its annotation store is annotationClient over its own read-only store, so
//     every add and rename copy is an intent the parent passes to the writer, and the writer's answer comes back the same way.
//   second <dir> <log>: a second launch, started while the writer runs (inside its transactions): it never gets the lock, so
//     it never arms, and every write it tries (start-up settling, adoption, an add) must refuse. It logs any rename it makes.
import { closeSync, fsyncSync, openSync, promises, readFileSync, writeSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import {
  adoptAnnotationAliases, annotationClient, answerAnnotationIntent, APPLIED_KEY, createAnnotationStore, MOVED_SUFFIX, nextAnnotationOp, PENDING_KEY,
  startAnnotationWrites, withAnnotations, type AnnotationAnswer, type AnnotationIntent, type AnnotationStore
} from '../../src/main/world/annotations'
import { createDesigner, type Designer } from '../../src/main/world/designer'
import { createWorldStore } from '../../src/main/world/worldStore'
import { runtimeText } from '../../src/shared/world/runtimeNames'
import type { Claim } from '../../src/shared/world/types'

export const person = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })
export const KILL_PROJECT = 'p1'
/** The key the project's notes were saved under before (its alias): the writer adopts them into KILL_PROJECT. */
export const KILL_ALIAS = 'p0'
export const KILL_DESIGN = 'design:x'
/** The items the hosts add to, and the rename copies they ask for (an old id to a new one, back and forth). */
export const KILL_ITEMS = ['a', 'b'] as const
export const KILL_COPIES: ReadonlyArray<Record<string, string>> = [{ a: 'c' }, { b: 'c' }, { c: 'b' }]
/** Design change `i`: an even one sets b1's service names, an odd one adds a note to b2. */
export const designClaim = (i: number): { item: string; claim: Claim } =>
  i % 2 === 0 ? { item: 'b1', claim: person(runtimeText([`n${i}`])) } : { item: 'b2', claim: person(`d${i}`) }

/** Sends `msg` to the parent and resolves once it is handed to the channel, so a kill after it cannot take it back. A
 *  channel already closed (the parent killed this child's peer, or is done) is a message with nowhere to go, never a throw. */
const tell = (msg: unknown): Promise<void> => new Promise((resolve) => {
  try {
    if (!process.connected) {
      resolve()
      return
    }
    process.send!(msg, undefined, {}, () => resolve())
  } catch {
    resolve()
  }
})

// D7-7: a closed channel or a broken stderr pipe is never an error event left unhandled.
process.on('error', () => undefined)
process.stderr.on('error', () => undefined)

/** Appends `text` to `file` and fsyncs it before returning: once this returns, a kill cannot take the line back. */
function durable(file: string, text: string): void {
  const fd = openSync(file, 'a')
  try {
    writeSync(fd, `${text}\n`)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/**
 * Logs every commit point before it is reached. Every file the store and the world store write goes down as a temporary
 * file renamed into place, so the rename is the only step that can make an op final; the hook reads what is about to be
 * renamed and logs, fsynced, the ops it would make final: in a notes file, every op marked applied that is not pending (an
 * add is final in that one write); in a rename record, every copy it lists (its commit point); in the design's file, a new
 * op it records, as the design change running (`design`). Logged first and renamed second, so a kill between the two
 * leaves an op logged that never landed (allowed), never one landed that is not logged. `second`: any rename is logged.
 */
function watchCommits(log: string, design: () => number | null, second = false, hold?: Hold): void {
  const real = promises.rename.bind(promises)
  const seen = new Set<string>()
  promises.rename = async (from, to) => {
    const target = String(to)
    if (second) durable(log, `second-renamed ${basename(target)}`)
    else {
      let parsed: unknown
      try {
        parsed = JSON.parse(readFileSync(from, 'utf8'))
      } catch {
        parsed = null
      }
      const doc = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
      const lines: string[] = []
      const fresh = (op: string): boolean => {
        if (seen.has(op)) return false
        seen.add(op)
        return true
      }
      if (doc && target.endsWith(MOVED_SUFFIX)) {
        for (const op of strings(doc['#ops'])) if (fresh(op)) lines.push(`op ${op}`)
      } else if (doc && basename(dirname(target)) === 'annotations' && /^[0-9a-f]{64}\.json$/.test(basename(target))) {
        const pending = new Set((Array.isArray(doc[PENDING_KEY]) ? (doc[PENDING_KEY] as Array<{ op?: unknown }>) : []).map((p) => p.op))
        for (const op of strings(doc[APPLIED_KEY])) if (!pending.has(op) && fresh(op)) lines.push(`op ${op}`)
      } else if (doc && doc.projectKey === KILL_DESIGN) {
        const i = design()
        if (i !== null && strings(doc.annotationOps).filter(fresh).length > 0) lines.push(`design ${i}`)
      }
      // OF-26: the parent's kill point, held for good once it is told (the kill cannot come before it is reached).
      const forced = hold && hold.ids.size > 0 && lines.some((l) => hold.ids.has(l.slice(3))) ? lines.find((l) => hold.ids.has(l.slice(3)))!.slice(3) : null
      if (hold?.kind === 'adopt' && !hold.ready()) return held('adopt')
      if (hold?.kind === 'before' && forced !== null) return held('before', forced)
      if (lines.length > 0) durable(log, lines.join('\n'))
      if (hold?.kind === 'after' && forced !== null) {
        await real(from, to)
        return held('after', forced)
      }
    }
    return real(from, to)
  }
}

/** OF-26: a kill point the parent picked (see the header): the writer holds there for good, so a kill cannot miss it. */
export type HoldKind = 'adopt' | 'before' | 'after'
interface Hold { kind: HoldKind; ready: () => boolean; ids: Set<string> }
/** Tells the parent the hold is reached, then never returns: nothing after this point runs before the kill. */
async function held(kind: HoldKind, op?: string): Promise<never> {
  await tell({ held: kind, op })
  return new Promise<never>(() => undefined)
}
/** The note text of the parent's own add in a held life. */
export const FORCED_PREFIX = 'forced-'

/** The designer as main makes it, for its annotate only (no agent runs). */
export function designerOf(dir: string, annotations: AnnotationStore): Designer {
  const never = (): never => {
    throw new Error('no agent runs in this test')
  }
  return createDesigner({
    exec: never,
    execDeps: {} as never,
    store: withAnnotations(createWorldStore(dir), annotations),
    registry: {} as never,
    designsDir: `${dir}/designs`,
    agent: never,
    runEnv: async () => ({ env: {} }),
    newId: () => 'x',
    annotations
  })
}

async function writer(dir: string, first: number, log: string, holdKind?: HoldKind): Promise<void> {
  let running: number | null = null
  let ready = false
  const hold: Hold | undefined = holdKind ? { kind: holdKind, ready: () => ready, ids: new Set() } : undefined
  watchCommits(log, () => running, false, hold)
  const store = createAnnotationStore(dir)
  // Main holding the lock: writes armed, what a crash left settled.
  startAnnotationWrites(store)
  process.on('message', (m: { g: number; intent: AnnotationIntent }) => {
    // DSN R9 (D9-2): main chooses every write's op id (worldClient's nextAnnotationOp), of its own session, before the write
    // goes out, and the parent learns it first: a write that lands is always one it knows the id of.
    const intent = m.intent.op === 'list' || m.intent.id !== undefined ? m.intent : { ...m.intent, id: nextAnnotationOp() }
    if (hold && intent.op === 'add' && intent.id !== undefined && intent.claim.text.startsWith(FORCED_PREFIX)) hold.ids.add(intent.id)
    void (intent === m.intent ? Promise.resolve() : tell({ g: m.g, id: intent.id }))
      .then(() => answerAnnotationIntent(store, intent))
      .then((answer) => tell({ g: m.g, answer }))
  })
  await adoptAnnotationAliases(dir, KILL_PROJECT, [KILL_ALIAS])
  ready = true
  await tell({ ready: true })
  const designer = designerOf(dir, store)
  for (let i = first; ; i++) {
    running = i
    await tell({ designStart: i })
    const { item, claim } = designClaim(i)
    try {
      await designer.annotate(KILL_DESIGN, item, claim)
      await tell({ designAck: i })
    } catch (err) {
      await tell({ designFail: i, err: String(err) })
    }
    running = null
  }
}

async function second(dir: string, log: string): Promise<void> {
  watchCommits(log, () => null, true)
  const store = createAnnotationStore(dir)
  const refused: string[] = []
  await store.recover()
  if ((await adoptAnnotationAliases(dir, KILL_PROJECT, [KILL_ALIAS])).length === 0) refused.push('adopt')
  try {
    await store.add(KILL_PROJECT, 'a', person('second-launch'))
  } catch (err) {
    if ((err as { code?: unknown }).code === 'WORLD_SAVE_FAILED') refused.push('add')
  }
  await tell({ second: refused })
  process.disconnect()
}

async function client(dir: string, id: string, seed: number, count: number): Promise<void> {
  let s = seed >>> 0
  const rand = (): number => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const waiting = new Map<number, (a: AnnotationAnswer) => void>()
  let rid = 0
  process.on('message', (m: { rid: number; answer: AnnotationAnswer }) => waiting.get(m.rid)?.(m.answer))
  const ask = (intent: AnnotationIntent): Promise<AnnotationAnswer> => new Promise((resolve) => {
    const r = ++rid
    waiting.set(r, resolve)
    void tell({ rid: r, intent })
  })
  const notes = annotationClient(ask)
  const running = new Set<Promise<void>>()
  for (let n = 0; n < count; n++) {
    const copy = rand() < 0.2 ? KILL_COPIES[Math.floor(rand() * KILL_COPIES.length)] : null
    const item = KILL_ITEMS[Math.floor(rand() * KILL_ITEMS.length)]
    const write = copy ? notes.copyRenamed(KILL_PROJECT, copy) : notes.add(KILL_PROJECT, item, person(`${id}-${n}`))
    const p: Promise<void> = write.catch(() => undefined).then(() => { running.delete(p) })
    running.add(p)
    if (running.size >= 3) await Promise.race(running)
    if (rand() < 0.3) await new Promise<void>((r) => { setTimeout(r, Math.floor(rand() * 3)) })
  }
  await Promise.all(running)
  await tell({ done: id })
  // Done: the host goes, as a closed world view's does.
  process.disconnect()
}

const [mode, a1, a2, a3, a4] = process.argv.slice(2)
if (mode === 'writer') void writer(a1, Number(a2), a3, a4 === 'adopt' || a4 === 'before' || a4 === 'after' ? a4 : undefined)
else if (mode === 'second') void second(a1, a2)
else if (mode === 'client') void client(a1, a2, Number(a3), Number(a4))
