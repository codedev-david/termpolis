// DSN R6 (D6-1a, D6-2, D6-3): the real-process proof that one writer in main keeps every acknowledged notes write through
// kills. Each seed runs a world's notes through three lives of a writer (main's side: annotationsKill.child.ts, bundled and
// forked as a plain node child) with two world hosts (clients that send intents, never writing a file) per life, and ends
// every life with SIGKILL at a random point: the writer's or a host's, during the start-up settling, inside a write, or
// between a design's notes and its save. Then the restart: the store settles what was left (recover), and the test checks
//
//   * every acknowledged write survives, and nothing evicted by a write that was taken back is missing (an exact match of
//     every item's notes, the newest 20 kept, against the writes that landed);
//   * nothing that was not acknowledged is visible, save at most the one write each killed life had in flight;
//   * a design's names and its title come from the same change, never a failed one, and no pending add is left.
//
// Every child reports what it did itself (ready, answers, a design change begun and saved): nothing here lists processes.
import { fork, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAnnotationStore, MAX_ANNOTATIONS_PER_ITEM, PENDING_KEY, type AnnotationAnswer } from '../../src/main/world/annotations'
import { createWorldStore } from '../../src/main/world/worldStore'
import { runtimeText } from '../../src/shared/world/runtimeNames'
import type { WorldDoc } from '../../src/shared/world/types'
import { designChange, KILL_DESIGN, KILL_ITEMS, KILL_PROJECT, person } from './annotationsKill.child'

const SEEDS = 200
const LIVES = 3
// Seeds run side by side, as many as the processors allow up to 16 (each seed is a writer and two hosts at a time).
const AT_ONCE = Math.max(4, Math.min(16, availableParallelism()))
const HOT = (item: string): string[] => Array.from({ length: MAX_ANNOTATIONS_PER_ITEM }, (_, k) => `hot-${item}-${k}`)

let root = ''
let child = ''
let designFile = ''
let template = ''

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'tp-notes-kill-'))
  child = join(root, 'child.cjs')
  await build({ entryPoints: [join(__dirname, 'annotationsKill.child.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: child, logLevel: 'silent' })
  // The design: the minimal world as a design, with no notes in its file (so nothing moves into the store but what the
  // test adds).
  const doc = JSON.parse(readFileSync(join(__dirname, '../shared/fixtures/world.min.json'), 'utf8')) as WorldDoc
  doc.projectKey = KILL_DESIGN
  for (const part of [...doc.buildings, ...doc.edges]) part.claims = []
  designFile = join(root, 'design.json')
  writeFileSync(designFile, JSON.stringify(doc))
  // Every item starts full, with acknowledged notes the next write evicts: change 0 of the design, a note on b1, twenty on
  // b2 (change 0's note evicted), and twenty on each project item.
  template = join(root, 'template')
  await designChange(template, JSON.stringify(doc), 0)
  const notes = createAnnotationStore(template)
  await notes.add(KILL_DESIGN, 'b1', person('hot-b1'))
  for (const text of HOT('b2')) await notes.add(KILL_DESIGN, 'b2', person(text))
  for (const item of KILL_ITEMS) for (const text of HOT(item)) await notes.add(KILL_PROJECT, item, person(text))
}, 60_000)

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const mulberry = (seed: number): (() => number) => {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Status = 'sent' | 'ok' | 'fail'
interface Sent { text: string; item: string; life: number; status: Status }
interface Change { life: number; status: Status }
interface Stats { lives: number; beforeReady: number; acked: number; changes: number; inFlight: number; guarded: number; ms: number }
interface Run { sent: Map<number, Sent>; changes: Map<number, Change>; log: string[]; ready: Set<number>; stats: Stats }

const kill = (p: ChildProcess | undefined): void => {
  try {
    p?.kill('SIGKILL')
  } catch {
    // already gone
  }
}
const post = (p: ChildProcess | undefined, msg: unknown): void => {
  try {
    if (p?.connected) p.send(msg)
  } catch {
    // a host already killed: its answer has nowhere to go
  }
}

interface WriterMsg { ready?: true; g?: number; answer?: AnnotationAnswer; lost?: string; designStart?: number; designAck?: number; designFail?: number; err?: string }
interface HostMsg { rid?: number; intent?: { itemId: string; claim: { text: string } }; done?: string }

/** One life of the writer and its hosts, ended by a kill at a random point. */
async function life(dir: string, n: number, seed: number, rand: () => number, run: Run, nextG: { g: number }): Promise<void> {
  const ended: Promise<void>[] = []
  const forked = (args: string[]): ChildProcess => {
    const p = fork(child, args, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
    ended.push(new Promise<void>((resolve) => { p.once('close', () => resolve()) }))
    p.stderr?.on('data', (d: Buffer) => run.log.push(`[life ${n} ${args[0]}] ${d.toString()}`))
    return p
  }
  const t0 = Date.now()
  const writer = forked(['writer', dir, designFile, String(n * 1_000_000 + 1)])
  const hosts: ChildProcess[] = []
  const rids = new Map<number, { host: ChildProcess; rid: number }>()
  let done!: () => void
  const end = new Promise<void>((r) => { done = r })
  let over = false
  const stop = (): void => {
    if (over) return
    over = true
    setTimeout(() => {
      kill(writer)
      for (const h of hosts) kill(h)
      done()
    }, rand() < 0.4 ? 0 : Math.floor(rand() * 8))
  }
  // Where the kill lands: some lives die while the writer settles what the last one left, before it makes any write;
  // the rest once the writer has answered a random number of the hosts' intents (or the hosts are gone), the design
  // changes running all along.
  const early = rand() < 0.15
  if (early) setTimeout(stop, Math.floor(rand() * 40))
  const killAfter = Math.floor(rand() * 12)
  let answered = 0
  let hostsGone = 0
  writer.on('message', (m: WriterMsg) => {
    if (m.ready) {
      run.ready.add(n)
      if (killAfter === 0) stop()
      for (let k = 0; k < 2 && !over; k++) {
        const host = forked(['client', dir, `s${seed}l${n}c${k}`, String(Math.floor(rand() * 2 ** 31)), String(3 + Math.floor(rand() * 6))])
        hosts.push(host)
        host.once('exit', () => { if (++hostsGone === 2) stop() })
        const hostKillAt = rand() < 0.3 ? 1 + Math.floor(rand() * 6) : Infinity
        let fromHost = 0
        host.on('message', (h: HostMsg) => {
          if (h.rid === undefined || !h.intent) return
          const g = ++nextG.g
          run.sent.set(g, { text: h.intent.claim.text, item: h.intent.itemId, life: n, status: 'sent' })
          rids.set(g, { host, rid: h.rid })
          post(writer, { g, intent: h.intent })
          if (++fromHost >= hostKillAt) kill(host)
        })
      }
      return
    }
    if (m.g !== undefined) {
      const s = run.sent.get(m.g)!
      if (m.lost !== undefined) run.log.push(`[life ${n}] intent ${m.g} lost: ${m.lost}`)
      s.status = m.answer?.ok ? 'ok' : 'fail'
      if (m.answer && !m.answer.ok) run.log.push(`[life ${n}] intent ${m.g} refused: ${JSON.stringify(m.answer.error)}`)
      const to = rids.get(m.g)
      if (to && m.answer) post(to.host, { rid: to.rid, answer: m.answer })
      if (++answered >= killAfter) stop()
      return
    }
    if (m.designStart !== undefined) run.changes.set(m.designStart, { life: n, status: 'sent' })
    if (m.designAck !== undefined) run.changes.get(m.designAck)!.status = 'ok'
    if (m.designFail !== undefined) {
      run.log.push(`[life ${n}] design change ${m.designFail} failed: ${m.err}`)
      const c = run.changes.get(m.designFail)!
      // Answered once saved: a failure after that (none is expected) leaves it saved.
      if (c.status !== 'ok') c.status = 'fail'
    }
  })
  // A writer that never gets going (none should) is killed too, so the seed still ends.
  const guard = setTimeout(() => {
    run.log.push(`[life ${n}] no kill point reached in 15 s`)
    run.stats.guarded++
    stop()
  }, 15_000)
  await end
  clearTimeout(guard)
  await Promise.all(ended)
  run.stats.lives++
  run.stats.ms += Date.now() - t0
  if (!run.ready.has(n)) run.stats.beforeReady++
}

const lastN = (list: string[]): string[] => list.slice(-MAX_ANNOTATIONS_PER_ITEM)

/** What the store should hold when exactly `landed` writes (the acknowledged ones and the in-flight ones taken) were made. */
function expected(run: Run, extraG: Set<number>, extraChange: Set<number>): { items: Record<string, string[]>; change: number; b2: string[] } {
  const items: Record<string, string[]> = {}
  for (const item of KILL_ITEMS) {
    const landed = [...run.sent.entries()].filter(([g, s]) => s.item === item && (s.status === 'ok' || extraG.has(g))).sort((a, b) => a[0] - b[0])
    items[item] = lastN([...HOT(item), ...landed.map(([, s]) => s.text)])
  }
  const changes = [0, ...[...run.changes.entries()].filter(([i, c]) => c.status === 'ok' || extraChange.has(i)).map(([i]) => i)].sort((a, b) => a - b)
  const change = changes[changes.length - 1]
  return { items, change, b2: lastN([...HOT('b2'), ...changes.filter((i) => i !== 0).map((i) => `d${i}`)]) }
}

/** Every way the killed lives' in-flight writes could have landed: per life none, its first unanswered intent, or its
 *  unanswered design change (one queue, so never both). */
function outcomes(run: Run): Array<{ g: Set<number>; c: Set<number> }> {
  let all: Array<{ g: Set<number>; c: Set<number> }> = [{ g: new Set(), c: new Set() }]
  for (let n = 0; n < LIVES; n++) {
    const firstSent = [...run.sent.entries()].filter(([, s]) => s.life === n && s.status === 'sent').map(([g]) => g).sort((a, b) => a - b)[0]
    const change = [...run.changes.entries()].find(([, c]) => c.life === n && c.status === 'sent')?.[0]
    const next: typeof all = []
    for (const o of all) {
      next.push(o)
      if (firstSent !== undefined) next.push({ g: new Set([...o.g, firstSent]), c: o.c })
      if (change !== undefined) next.push({ g: o.g, c: new Set([...o.c, change]) })
    }
    all = next
  }
  return all
}

async function seedRun(seed: number, stats: Stats): Promise<string | null> {
  const rand = mulberry(seed)
  const dir = mkdtempSync(join(root, `s${seed}-`))
  cpSync(template, dir, { recursive: true })
  const run: Run = { sent: new Map(), changes: new Map(), log: [], ready: new Set(), stats }
  const nextG = { g: 0 }
  for (let n = 0; n < LIVES; n++) await life(dir, n, seed, rand, run, nextG)
  // The restart: main's store settles what the last kill left, then everything is read as a reader sees it.
  const notes = createAnnotationStore(dir)
  await notes.recover()
  const project = await notes.list(KILL_PROJECT)
  const design = await notes.list(KILL_DESIGN)
  const doc = await createWorldStore(dir).load(KILL_DESIGN)
  const raw = JSON.parse(await readFile(join(dir, 'world', 'annotations', `${createHash('sha256').update(KILL_DESIGN).digest('hex')}.json`), 'utf8')) as Record<string, unknown>
  const got = {
    items: Object.fromEntries(KILL_ITEMS.map((item) => [item, (project[item] ?? []).map((c) => c.text)])),
    b1: (design.b1 ?? []).map((c) => c.text),
    b2: (design.b2 ?? []).map((c) => c.text),
    title: doc?.title,
    pending: Array.isArray(raw[PENDING_KEY]) ? (raw[PENDING_KEY] as unknown[]).length : 0
  }
  const match = outcomes(run).some((o) => {
    const want = expected(run, o.g, o.c)
    return got.pending === 0 && got.title === `t${want.change}` &&
      JSON.stringify(got.b1) === JSON.stringify(['hot-b1', runtimeText([`n${want.change}`])]) &&
      JSON.stringify(got.b2) === JSON.stringify(want.b2) &&
      KILL_ITEMS.every((item) => JSON.stringify(got.items[item]) === JSON.stringify(want.items[item]))
  })
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  stats.acked += [...run.sent.values()].filter((x) => x.status === 'ok').length
  stats.changes += [...run.changes.values()].filter((c) => c.status === 'ok').length
  stats.inFlight += [...run.changes.values()].filter((c) => c.status === 'sent').length
  if (match) return null
  const acked = expected(run, new Set(), new Set())
  return JSON.stringify({ seed, got, ackedOnly: acked, sent: [...run.sent], changes: [...run.changes], log: run.log }, null, 1)
}

describe('one writer through kills (DSN R6: D6-1a, D6-2, D6-3)', () => {
  it(`${SEEDS} seeds: every acknowledged write survives a kill and a restart, nothing unacknowledged shows but one in-flight write a life, and a design's names and title never mix`, async () => {
    const failures: string[] = []
    const stats: Stats = { lives: 0, beforeReady: 0, acked: 0, changes: 0, inFlight: 0, guarded: 0, ms: 0 }
    let next = 0
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (next < SEEDS) {
        const bad = await seedRun(next++, stats)
        if (bad) failures.push(bad)
      }
    }))
    expect(failures.slice(0, 2)).toEqual([])
    // The kills landed everywhere they should: lives killed while settling, design changes cut off between their notes and
    // their save, and plenty of acknowledged writes on both sides.
    expect(stats.lives).toBe(SEEDS * LIVES)
    expect(stats.beforeReady).toBeGreaterThan(0)
    expect(stats.inFlight).toBeGreaterThan(SEEDS)
    expect(stats.acked).toBeGreaterThan(SEEDS * 5)
    expect(stats.changes).toBeGreaterThan(SEEDS)
    console.log(`[notes kill] ${JSON.stringify(stats)}`)
  }, 600_000)
})
