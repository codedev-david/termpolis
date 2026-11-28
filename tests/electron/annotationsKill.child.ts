// The children of annotationsKill.process.test.ts, bundled by esbuild and forked as plain node processes.
//
//   writer <dir> <designFile> <first>: main's side. It settles what a crash left (recover), then makes every notes write
//     in main's one queue: each host intent through answerAnnotationIntent, as worldClient does, and, one after another,
//     design changes (numbered from <first>) that set a design's names, add a note to it and set its title in one
//     transaction, as the designer does. Each answer is handed to the channel before the queue moves on, so at most one
//     write is ever made and not answered: the one a kill lands in.
//   client <dir> <id> <seed> <count>: a world host. Its annotation store is annotationClient over its own read-only store, so
//     every add is an intent the parent passes to the writer, and the writer's answer comes back the same way.
import { readFileSync } from 'node:fs'
import {
  annotationClient, answerAnnotationIntent, createAnnotationStore, withAnnotations, type AnnotationAnswer, type AnnotationIntent
} from '../../src/main/world/annotations'
import { createWorldStore } from '../../src/main/world/worldStore'
import { runtimeText } from '../../src/shared/world/runtimeNames'
import type { Claim, WorldDoc } from '../../src/shared/world/types'

export const person = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })
export const KILL_PROJECT = 'p1'
export const KILL_DESIGN = 'design:x'
export const KILL_ITEMS = ['a', 'b'] as const

/** Sends `msg` to the parent and resolves once it is handed to the channel, so a kill after it cannot take it back. */
const tell = (msg: unknown): Promise<void> => new Promise((resolve) => {
  try {
    process.send!(msg, undefined, {}, () => resolve())
  } catch {
    resolve()
  }
})

/** One change to the design, all from `i`, in one transaction: its names on b1, a note on b2 and its title. `saved` runs
 *  once the design is saved, still inside the transaction. */
export async function designChange(dir: string, base: string, i: number, saved?: () => Promise<void>): Promise<void> {
  const annotations = createAnnotationStore(dir)
  const store = withAnnotations(createWorldStore(dir), annotations)
  await store.transact!(KILL_DESIGN, async () => {
    await annotations.add(KILL_DESIGN, 'b1', person(runtimeText([`n${i}`])))
    await annotations.add(KILL_DESIGN, 'b2', person(`d${i}`))
    await store.save({ ...(JSON.parse(base) as WorldDoc), title: `t${i}` })
    await saved?.()
  })
}

async function writer(dir: string, designFile: string, first: number): Promise<void> {
  const base = readFileSync(designFile, 'utf8')
  const store = createAnnotationStore(dir)
  await store.recover()
  let intents: Promise<unknown> = Promise.resolve()
  process.on('message', (m: { g: number; intent: AnnotationIntent }) => {
    intents = intents.then(() => store.transact(m.intent.key, async () => {
      await tell({ g: m.g, answer: await answerAnnotationIntent(store, m.intent) })
    })).catch((err: unknown) => tell({ g: m.g, lost: String(err) }))
  })
  await tell({ ready: true })
  for (let i = first; ; i++) {
    await tell({ designStart: i })
    try {
      await designChange(dir, base, i, () => tell({ designAck: i }))
    } catch (err) {
      await tell({ designFail: i, err: String(err) })
    }
  }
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
  const notes = annotationClient(createAnnotationStore(dir), ask)
  const running = new Set<Promise<void>>()
  for (let n = 0; n < count; n++) {
    const item = KILL_ITEMS[Math.floor(rand() * KILL_ITEMS.length)]
    const p: Promise<void> = notes.add(KILL_PROJECT, item, person(`${id}-${n}`)).catch(() => undefined).then(() => { running.delete(p) })
    running.add(p)
    if (running.size >= 3) await Promise.race(running)
    if (rand() < 0.3) await new Promise<void>((r) => { setTimeout(r, Math.floor(rand() * 3)) })
  }
  await Promise.all(running)
  await tell({ done: id })
  // Done: the host goes, as a closed world view's does.
  process.disconnect()
}

if (process.argv[2] === 'writer') void writer(process.argv[3], process.argv[4], Number(process.argv[5]))
else if (process.argv[2] === 'client') void client(process.argv[3], process.argv[4], Number(process.argv[5]), Number(process.argv[6]))
