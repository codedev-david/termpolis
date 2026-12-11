// DSN R7 (D7-7): the real-process proof that the production writer keeps every acknowledged notes write through kills, and
// shows an unanswered one only if it reached its commit point. Each seed runs a world's notes through three lives of main's
// writer (annotationsKill.child.ts, bundled and forked as a plain node child: startAnnotationWrites, alias adoption,
// answerAnnotationIntent and the designer's annotate, with no transaction of the test's own) with two world hosts per life
// that send adds and rename copies, sometimes a second launch started while the writer runs, and ends every life with
// SIGKILL at a random point: while the writer settles or adopts, inside a write, or between a write's steps. Then the
// restart: the store settles what was left (recover) and adopts again, as main does, and the test checks
//
//   * the ops the notes file marks applied are every acknowledged op, and any other one reached its commit point (the
//     writer's fsynced log); an op answered failed never landed;
//   * what every item shows is exactly what the landed ops make when replayed, in the order they committed, through the
//     production store with no kill (so no copy shows half done, and nothing acknowledged or adopted is lost);
//   * a design shows every acknowledged change and, of the ones unanswered, only one that reached its commit point;
//   * no pending entry is left, and the second launch renamed no file and had its add refused.
//
// OF-26: one more seed has no chance in it (FORCED): its writer holds at a kill point it is told (the child's hold) and is
// killed there, so the cases the random kills only make sometimes are made on every run: a kill inside the adoption before
// the writer is ready, one at an add's commit point before it (asked again, refused), and one just after it, before the
// answer (landed unanswered; its note then copied away, so asking it again would write it a second time if the op's dedupe
// were broken). It goes through the same checks, and its own counts are checked exactly.
//
// Every child reports what it did itself (ready, answers, a design change begun and answered): nothing here lists processes.
import { fork, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  adoptAnnotationAliases, answerAnnotationIntent, APPLIED_KEY, createAnnotationStore, MAX_ANNOTATIONS_PER_ITEM, PENDING_KEY,
  withAnnotations, type AnnotationAnswer, type AnnotationIntent
} from '../../src/main/world/annotations'
import { createWorldStore } from '../../src/main/world/worldStore'
import { isRuntimeText, runtimeText } from '../../src/shared/world/runtimeNames'
import type { Claim, WorldDoc } from '../../src/shared/world/types'
import { designClaim, designerOf, FORCED_PREFIX, KILL_ALIAS, KILL_DESIGN, KILL_PROJECT, person, type HoldKind } from './annotationsKill.child'

const SEEDS = 200
const LIVES = 3
// Seeds run side by side (each seed is a writer and two hosts at a time, sometimes a second launch): one fewer than the
// processors, so the test itself keeps one, at least 2 and at most 16. D9-7: no floor of 4, which on a 2- or 3-processor
// runner put more seeds at once than it has processors and stretched every life's timing.
const AT_ONCE = Math.max(2, Math.min(16, availableParallelism() - 1))
// D9-7: the run's own deadline. When it passes, no further seed starts, every life under way is ended, every child is
// killed and its exit awaited, and the test fails saying how many seeds it reached. ANNOTATIONS_KILL_BUDGET_MS sets it
// (a tiny one proves that path). The test's limit sits past it, so the deadline ends a slow run, never vitest's timeout,
// which fails the test but leaves its body running (and forking).
const budgetFromEnv = Number(process.env.ANNOTATIONS_KILL_BUDGET_MS)
const BUDGET_MS = Number.isFinite(budgetFromEnv) && budgetFromEnv > 0 ? budgetFromEnv : 600_000
const TEST_LIMIT_MS = BUDGET_MS + 120_000
/** OF-26: the forced seed's lives, in order (see the header), and its seed number (after every random one). */
interface Planned { hold?: HoldKind; intents: AnnotationIntent[] }
const FORCED: Planned[] = [
  { hold: 'adopt', intents: [] },
  { hold: 'before', intents: [{ op: 'add', key: KILL_PROJECT, itemId: 'b', claim: person(`${FORCED_PREFIX}before`) }] },
  { hold: 'after', intents: [{ op: 'add', key: KILL_PROJECT, itemId: 'a', claim: person(`${FORCED_PREFIX}after`) }] },
  { intents: [{ op: 'copyRenamed', key: KILL_PROJECT, renames: { a: 'c' } }] }
]
const FORCED_SEED = SEEDS
const HOT = (item: string, n = MAX_ANNOTATIONS_PER_ITEM): string[] => Array.from({ length: n }, (_, k) => `hot-${item}-${k}`)

let root = ''
let child = ''
let template = ''

/** Every child the test forked that has not exited yet, with the promise of its exit. */
const live = new Map<ChildProcess, Promise<void>>()
/** The lives under way, each by its halt: kill its children now and end it. */
const halts = new Set<() => void>()
let aborted = false
/** The seed workers, settled: what afterAll waits on before it removes anything. */
let running: Promise<unknown> | undefined

/** Stops the run: no seed or life starts after this, and every life and child under way is ended now. */
function abortRun(): void {
  aborted = true
  for (const halt of halts) halt()
  for (const p of live.keys()) kill(p)
}
/** Kills every child still alive and resolves once each one has exited. */
async function reap(): Promise<void> {
  for (const p of live.keys()) kill(p)
  await Promise.all(live.values())
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'tp-notes-kill-'))
  child = join(root, 'child.cjs')
  await build({ entryPoints: [join(__dirname, 'annotationsKill.child.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: child, logLevel: 'silent' })
  // The design: the minimal world as a design, with no notes in its file, then, through the designer, change 0 (b1's names),
  // a note on b1 and twenty on b2, so the next note on b2 evicts one acknowledged.
  template = join(root, 'template')
  const doc = JSON.parse(readFileSync(join(__dirname, '../shared/fixtures/world.min.json'), 'utf8')) as WorldDoc
  doc.projectKey = KILL_DESIGN
  for (const part of [...doc.buildings, ...doc.edges]) part.claims = []
  const notes = createAnnotationStore(template)
  await withAnnotations(createWorldStore(template), notes).save(doc)
  const designer = designerOf(template, notes)
  await designer.annotate(KILL_DESIGN, designClaim(0).item, designClaim(0).claim)
  await designer.annotate(KILL_DESIGN, 'b1', person('hot-b1'))
  for (const text of HOT('b2')) await designer.annotate(KILL_DESIGN, 'b2', person(text))
  // The project's notes under its older key only, for the writer to adopt: a and b full, room for five more on c (a copy
  // into it takes the newest that fit and hides the rest on the old id), and three on z, which nothing else touches.
  for (const item of ['a', 'b']) for (const text of HOT(item)) await notes.add(KILL_ALIAS, item, person(text))
  for (const text of HOT('c', MAX_ANNOTATIONS_PER_ITEM - 5)) await notes.add(KILL_ALIAS, 'c', person(text))
  for (const text of HOT('z', 3)) await notes.add(KILL_ALIAS, 'z', person(text))
}, 120_000)

// D9-7: a test cut off by vitest's timeout keeps running its body, so this first stops it (no seed starts, every life
// ends), waits for the workers to settle, kills every child still alive and awaits its exit, and only then removes the
// root, whose files a live child could still hold open.
afterAll(async () => {
  abortRun()
  await running
  await reap()
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}, 120_000)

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
interface Sent { intent: AnnotationIntent; life: number; status: Status }
interface Change { life: number; status: Status }
interface Stats {
  seeds: number; lives: number; beforeReady: number; acked: number; copies: number; unansweredLanded: number; changes: number
  inFlight: number; seconds: number; guarded: number; ms: number
  retriedLanded: number; retriedRefused: number; oldIdRefused: number; unackedDeduped: number; held: number
}
const noStats = (): Stats => ({ seeds: 0, lives: 0, beforeReady: 0, acked: 0, copies: 0, unansweredLanded: 0, changes: 0, inFlight: 0, seconds: 0, guarded: 0, ms: 0, retriedLanded: 0, retriedRefused: 0, oldIdRefused: 0, unackedDeduped: 0, held: 0 })
interface Run { sent: Map<number, Sent>; changes: Map<number, Change>; seconds: string[][]; log: string[]; ready: Set<number>; held: HoldKind[]; stats: Stats }

const kill = (p: ChildProcess | undefined): void => {
  try {
    p?.kill('SIGKILL')
  } catch {
    // already gone
  }
}
/** D7-7: a send to a child that is gone reports to its callback (logged), never as an error event no one handles. */
const post = (p: ChildProcess | undefined, msg: unknown, run: Run): void => {
  try {
    if (p?.connected) p.send(msg, (err) => { if (err) run.log.push(`send failed: ${err.message}`) })
  } catch (err) {
    run.log.push(`send failed: ${String(err)}`)
  }
}

interface WriterMsg {
  ready?: true; g?: number; id?: string; answer?: AnnotationAnswer; designStart?: number; designAck?: number; designFail?: number; err?: string
  held?: HoldKind; op?: string
}
interface HostMsg { rid?: number; intent?: AnnotationIntent; done?: string }

/** Forks a child of life `n`, kept in `all` (and its close in `ended`) and in `live` until it exits. */
function forkFor(args: string[], n: number, run: Run, all: ChildProcess[], ended: Promise<void>[]): ChildProcess {
  const p = fork(child, args, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  all.push(p)
  ended.push(new Promise<void>((resolve) => { p.once('close', () => resolve()) }))
  // D9-7: tracked until it exits, so a deadline or afterAll can kill it and wait for it (a fork that never started has
  // no exit to wait for).
  live.set(p, new Promise<void>((resolve) => {
    p.once('exit', () => { live.delete(p); resolve() })
    p.once('error', () => { if (p.pid === undefined) { live.delete(p); resolve() } })
  }))
  // D7-7: a child's channel or pipe that breaks as it is killed is logged here, deterministically, never thrown later.
  p.on('error', (err) => run.log.push(`[life ${n} ${args[0]}] ${err.message}`))
  p.stderr?.on('error', () => undefined)
  p.stderr?.on('data', (d: Buffer) => run.log.push(`[life ${n} ${args[0]}] ${d.toString()}`))
  return p
}

/** A design change the writer began, answered or failed, as it tells it. */
function designMsg(m: WriterMsg, n: number, run: Run): void {
  if (m.designStart !== undefined) run.changes.set(m.designStart, { life: n, status: 'sent' })
  if (m.designAck !== undefined) run.changes.get(m.designAck)!.status = 'ok'
  if (m.designFail !== undefined) {
    run.log.push(`[life ${n}] design change ${m.designFail} failed: ${m.err}`)
    run.changes.get(m.designFail)!.status = 'fail'
  }
}

/** OF-26: a life of the forced seed. Once the writer is ready the test sends the life's intents; a writer told a hold is
 *  killed when it says it holds there (only the hold of the life's own add counts), one with none once every intent is
 *  answered. */
async function plannedLife(dir: string, log: string, n: number, plan: Planned, run: Run, nextG: { g: number }): Promise<void> {
  if (aborted) return
  const ended: Promise<void>[] = []
  const all: ChildProcess[] = []
  const t0 = Date.now()
  const writer = forkFor(['writer', dir, String(n * 1_000_000 + 1), log, ...(plan.hold ? [plan.hold] : [])], n, run, all, ended)
  let done!: () => void
  const end = new Promise<void>((r) => { done = r })
  let over = false
  const halt = (): void => {
    if (over) return
    over = true
    for (const p of all) kill(p)
    done()
  }
  halts.add(halt)
  let open = plan.intents.length
  writer.on('message', (m: WriterMsg) => {
    if (m.held !== undefined) {
      const mine = m.held === 'adopt' || [...run.sent.values()].some((s) => s.life === n && s.intent.op === 'add' && s.intent.id === m.op)
      if (m.held === plan.hold && mine) run.held.push(m.held)
      else run.log.push(`[life ${n}] held at ${m.held} (${m.op ?? 'no op'}), planned ${plan.hold ?? 'none'}`)
      halt()
      return
    }
    if (m.ready) {
      run.ready.add(n)
      for (const intent of plan.intents) {
        const g = ++nextG.g
        run.sent.set(g, { intent, life: n, status: 'sent' })
        post(writer, { g, intent }, run)
      }
      if (open === 0 && !plan.hold) halt()
      return
    }
    if (m.g !== undefined && m.id !== undefined) {
      const s = run.sent.get(m.g)!
      s.intent = { ...s.intent, id: m.id } as AnnotationIntent
      return
    }
    if (m.g !== undefined) {
      run.sent.get(m.g)!.status = m.answer?.ok ? 'ok' : 'fail'
      if (m.answer && !m.answer.ok) run.log.push(`[life ${n}] intent ${m.g} refused: ${JSON.stringify(m.answer.error)}`)
      if (--open === 0 && !plan.hold) halt()
      return
    }
    designMsg(m, n, run)
  })
  const guard = setTimeout(() => {
    run.log.push(`[life ${n}] planned kill point ${plan.hold ?? 'answers'} not reached in 15 s`)
    run.stats.guarded++
    halt()
  }, 15_000)
  await end
  halts.delete(halt)
  clearTimeout(guard)
  await Promise.all(ended)
  run.stats.lives++
  run.stats.ms += Date.now() - t0
  if (!run.ready.has(n)) run.stats.beforeReady++
}

/** One life of the writer and its hosts, ended by a kill at a random point. */
async function life(dir: string, log: string, n: number, seed: number, rand: () => number, run: Run, nextG: { g: number }): Promise<void> {
  if (aborted) return
  const ended: Promise<void>[] = []
  const all: ChildProcess[] = []
  const forked = (args: string[]): ChildProcess => forkFor(args, n, run, all, ended)
  const t0 = Date.now()
  const writer = forked(['writer', dir, String(n * 1_000_000 + 1), log])
  const rids = new Map<number, { host: ChildProcess; rid: number }>()
  let done!: () => void
  const end = new Promise<void>((r) => { done = r })
  let over = false
  const stop = (): void => {
    if (over) return
    over = true
    setTimeout(() => {
      for (const p of all) kill(p)
      done()
    }, rand() < 0.4 ? 0 : Math.floor(rand() * 8))
  }
  // D9-7: the run's abort ends this life at once, a stop already pending or not.
  const halt = (): void => {
    over = true
    for (const p of all) kill(p)
    done()
  }
  halts.add(halt)
  // Where the kill lands: some lives die while the writer settles what the last one left or adopts the older key's notes,
  // before it makes any other write; the rest once the writer has answered a random number of the hosts' intents (or the
  // hosts are gone), the design changes running all along.
  const early = rand() < 0.15
  // D10-9: a seed whose earlier lives all died before a write was answered keeps its last life going until one op is
  // acknowledged (or the guard below ends it), so every seed lands a writer-issued id: the oracle's "at least one op in
  // #applied" is then a check of the store, never of where the random kills fell.
  const acked = (): boolean => [...run.sent.values()].some((s) => s.status === 'ok' && s.intent.op !== 'list')
  const needOne = n === LIVES - 1 && !acked()
  const mayStop = (): boolean => !needOne || acked()
  const earlyAt = Math.floor(rand() * 40)
  if (early && !needOne) setTimeout(stop, earlyAt)
  const killAfter = Math.floor(rand() * 12)
  const secondAt = rand() < 0.5 ? Math.floor(rand() * 20) : -1
  let answered = 0
  let hostsGone = 0
  writer.on('message', (m: WriterMsg) => {
    if (m.ready) {
      run.ready.add(n)
      if (killAfter === 0 && mayStop()) stop()
      // A second launch while the writer runs: it must write nothing (its renames are logged) and have its add refused.
      if (secondAt >= 0) {
        setTimeout(() => {
          if (over) return
          const second = forked(['second', dir, log])
          second.on('message', (s: { second?: string[] }) => { if (s.second) run.seconds.push(s.second) })
        }, secondAt)
      }
      for (let k = 0; k < 2 && !over; k++) {
        const host = forked(['client', dir, `s${seed}l${n}c${k}`, String(Math.floor(rand() * 2 ** 31)), String(3 + Math.floor(rand() * 6))])
        host.once('exit', () => { if (++hostsGone === 2 && mayStop()) stop() })
        const hostKillAt = rand() < 0.3 ? 1 + Math.floor(rand() * 6) : Infinity
        let fromHost = 0
        host.on('message', (h: HostMsg) => {
          if (h.rid === undefined || !h.intent) return
          const g = ++nextG.g
          run.sent.set(g, { intent: h.intent, life: n, status: 'sent' })
          rids.set(g, { host, rid: h.rid })
          post(writer, { g, intent: h.intent }, run)
          if (++fromHost >= hostKillAt) kill(host)
        })
      }
      return
    }
    if (m.g !== undefined && m.id !== undefined) {
      // The op id main chose for the write, told before the write goes out.
      const s = run.sent.get(m.g)!
      s.intent = { ...s.intent, id: m.id } as AnnotationIntent
      return
    }
    if (m.g !== undefined) {
      const s = run.sent.get(m.g)!
      s.status = m.answer?.ok ? 'ok' : 'fail'
      if (m.answer && !m.answer.ok) run.log.push(`[life ${n}] intent ${m.g} refused: ${JSON.stringify(m.answer.error)}`)
      const to = rids.get(m.g)
      if (to && m.answer) post(to.host, { rid: to.rid, answer: m.answer }, run)
      // A held last life ends at its first acknowledged op once the hosts are gone (they ask nothing more).
      if ((++answered >= killAfter || hostsGone === 2) && mayStop()) stop()
      return
    }
    designMsg(m, n, run)
  })
  // A writer that never gets going (none should) is killed too, so the seed still ends.
  const guard = setTimeout(() => {
    run.log.push(`[life ${n}] no kill point reached in 15 s`)
    run.stats.guarded++
    stop()
  }, 15_000)
  await end
  halts.delete(halt)
  clearTimeout(guard)
  await Promise.all(ended)
  run.stats.lives++
  run.stats.ms += Date.now() - t0
  if (!run.ready.has(n)) run.stats.beforeReady++
}

const lastN = (list: string[]): string[] => list.slice(-MAX_ANNOTATIONS_PER_ITEM)
const fileOf = (dir: string, key: string): string => join(dir, 'world', 'annotations', `${createHash('sha256').update(key).digest('hex')}.json`)
const rawOf = async (dir: string, key: string): Promise<Record<string, unknown>> =>
  existsSync(fileOf(dir, key)) ? (JSON.parse(await readFile(fileOf(dir, key), 'utf8')) as Record<string, unknown>) : {}
const texts = (byItem: Record<string, Claim[]>): Record<string, string[]> =>
  Object.fromEntries(Object.keys(byItem).sort().map((id) => [id, byItem[id].map((c) => c.text)]))

/** What b1 and b2 should show when the design changes in `landed` (with change 0) were made. */
function designWanted(landed: number[]): { b1: string[]; b2: string[] } {
  const all = [0, ...landed].sort((a, b) => a - b)
  const names = all.filter((i) => i % 2 === 0)
  return { b1: ['hot-b1', runtimeText([`n${names[names.length - 1]}`])], b2: lastN([...HOT('b2'), ...all.filter((i) => i % 2 === 1).map((i) => `d${i}`)]) }
}

/** b1's claims in the order designWanted gives them: its notes, then its names. */
const b1Shown = (list: Claim[]): string[] => [...list.filter((c) => !isRuntimeText(c.text)), ...list.filter((c) => isRuntimeText(c.text))].map((c) => c.text)

async function seedRun(seed: number, stats: Stats, plan?: Planned[]): Promise<string | null> {
  const rand = mulberry(seed)
  const dir = mkdtempSync(join(root, `s${seed}-`))
  const log = join(root, `s${seed}.log`)
  writeFileSync(log, '')
  cpSync(template, dir, { recursive: true })
  const run: Run = { sent: new Map(), changes: new Map(), seconds: [], log: [], ready: new Set(), held: [], stats }
  const nextG = { g: 0 }
  for (let n = 0; n < (plan ? plan.length : LIVES) && !aborted; n++) {
    if (plan) await plannedLife(dir, log, n, plan[n], run, nextG)
    else await life(dir, log, n, seed, rand, run, nextG)
  }
  // An aborted run checks nothing more: its children are gone, and afterAll removes what this seed left.
  if (aborted) return null
  const problems: string[] = []
  // OF-26: every kill point the forced seed planned was where its writer was killed.
  for (const p of plan ?? []) if (p.hold && !run.held.includes(p.hold)) problems.push(`the forced kill point ${p.hold} was not reached (held at ${JSON.stringify(run.held)})`)
  stats.held += run.held.length
  // The restart, as main makes it: the store settles what the last kill left, and the world's open adopts its older key.
  const notes = createAnnotationStore(dir)
  await notes.recover()
  await adoptAnnotationAliases(dir, KILL_PROJECT, [KILL_ALIAS])
  const project = texts(await notes.list(KILL_PROJECT))
  const design = await notes.list(KILL_DESIGN)
  const raw = await rawOf(dir, KILL_PROJECT)
  const rawDesign = await rawOf(dir, KILL_DESIGN)
  for (const [name, r] of [['project', raw], ['design', rawDesign]] as const) {
    if (Array.isArray(r[PENDING_KEY]) && (r[PENDING_KEY] as unknown[]).length > 0) problems.push(`${name} notes still pending: ${JSON.stringify(r[PENDING_KEY])}`)
  }
  // The commit points every writer logged, in order, and what the second launches did.
  const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean)
  const committed = new Map<string, number>()
  lines.forEach((l, i) => { if (l.startsWith('op ') && !committed.has(l.slice(3))) committed.set(l.slice(3), i) })
  const designLogged = new Set(lines.filter((l) => l.startsWith('design ')).map((l) => Number(l.slice(7))))
  for (const l of lines.filter((x) => x.startsWith('second-'))) problems.push(`a second launch wrote: ${l}`)
  for (const s of run.seconds) if (!s.includes('add')) problems.push(`a second launch's add was not refused: ${JSON.stringify(s)}`)
  // Which host ops landed: the ones the notes file marks applied.
  const applied = new Set(Array.isArray(raw[APPLIED_KEY]) ? (raw[APPLIED_KEY] as string[]) : [])
  const landed: Array<[number, Sent]> = []
  for (const [g, s] of run.sent) {
    const has = applied.has(s.intent.id)
    if (s.status === 'ok' && !has) problems.push(`acknowledged op ${g} (${s.intent.op}) did not survive`)
    if (s.status === 'fail' && has) problems.push(`op ${g} answered failed yet landed`)
    if (has && !committed.has(s.intent.id)) problems.push(`op ${g} landed without reaching a logged commit point (answered: ${s.status})`)
    if (has) landed.push([g, s])
    if (has && s.status === 'sent') stats.unansweredLanded++
  }
  // D10-9: the op-id path is exercised, never vacuously passed: every seed lands at least one writer-issued id in #applied.
  if (landed.length === 0) problems.push(`no op of the ${run.sent.size} sent landed in #applied: the writers' ids never reached the store`)
  landed.sort((x, y) => (committed.get(x[1].intent.id) ?? Infinity) - (committed.get(y[1].intent.id) ?? Infinity))
  // D9-2 where it matters: a killed writer's op asked again WITH its old id, in the session the restart made, is answered
  // from the file's applied list when it landed (ok, and written no second time) and refused when it did not (nothing
  // written), whether it was answered failed or never answered. Every unacknowledged op is asked, and one acknowledged one.
  const withId = [...run.sent].filter(([, s]) => s.intent.op !== 'list' && s.intent.id !== undefined)
  const retry = [...withId.filter(([, s]) => s.status !== 'ok'), ...withId.filter(([, s]) => s.status === 'ok').slice(0, 1)]
  const rawBefore = JSON.stringify(raw)
  for (const [g, s] of retry) {
    const answer = await answerAnnotationIntent(notes, s.intent)
    const has = applied.has(s.intent.id)
    if (has && !answer.ok) problems.push(`op ${g} landed, yet asked again with its id it was refused: ${JSON.stringify(answer.error)}`)
    if (!has && (answer.ok || answer.error.code !== 'WORLD_SAVE_FAILED')) {
      problems.push(`op ${g} (${s.status}) never landed, yet asked again with its old id it was not refused: ${JSON.stringify(answer)}`)
    }
    if (has) stats.retriedLanded++
    else stats.retriedRefused++
  }
  if (JSON.stringify(await rawOf(dir, KILL_PROJECT)) !== rawBefore) problems.push("asking killed writers' ops again with their ids changed the notes file")
  if (JSON.stringify(texts(await notes.list(KILL_PROJECT))) !== JSON.stringify(project)) problems.push("asking killed writers' ops again with their ids changed the notes")
  // The replay: the template, adopted, then the landed ops in commit order through the production store, no kill.
  const again = mkdtempSync(join(root, `s${seed}-replay-`))
  cpSync(template, again, { recursive: true })
  const replay = createAnnotationStore(again)
  await adoptAnnotationAliases(again, KILL_PROJECT, [KILL_ALIAS])
  // Before the ids are dropped: a killed writer's op with its old id, in this new session, is refused and changes nothing
  // (the first landed op, the one the replay makes first, or else any op the writers sent).
  const old = landed[0] ?? withId[0]
  if (old !== undefined) {
    const rawFresh = JSON.stringify(await rawOf(again, KILL_PROJECT))
    const listFresh = JSON.stringify(texts(await replay.list(KILL_PROJECT)))
    const answer = await answerAnnotationIntent(replay, old[1].intent)
    if (answer.ok || answer.error.code !== 'WORLD_SAVE_FAILED') problems.push(`op ${old[0]} with its old id was not refused in a new session: ${JSON.stringify(answer)}`)
    if (JSON.stringify(await rawOf(again, KILL_PROJECT)) !== rawFresh) problems.push(`op ${old[0]} with its old id, refused, changed the notes file`)
    if (JSON.stringify(texts(await replay.list(KILL_PROJECT))) !== listFresh) problems.push(`op ${old[0]} with its old id, refused, changed the notes`)
    stats.oldIdRefused++
  }
  for (const [g, s] of landed) {
    // Replayed as fresh writes: the op ids are of the killed writers' sessions, which a new session never applies.
    const { id: _id, ...fresh } = s.intent as AnnotationIntent & { id?: string }
    const answer = await answerAnnotationIntent(replay, fresh)
    if (!answer.ok) problems.push(`replaying op ${g} failed: ${JSON.stringify(answer.error)}`)
  }
  const want = texts(await replay.list(KILL_PROJECT))
  if (JSON.stringify(project) !== JSON.stringify(want)) problems.push(`the project shows ${JSON.stringify(project)}, the landed ops make ${JSON.stringify(want)}`)
  // The dedupe: an add that landed but was never acknowledged shows its note at most once, as often as the replay (which
  // made it exactly once) shows it, so neither the kill, the restart nor the retry above applied it twice.
  const count = (byItem: Record<string, string[]>, item: string, text: string): number => (byItem[item] ?? []).filter((t) => t === text).length
  for (const [g, s] of landed) {
    if (s.status !== 'sent' || s.intent.op !== 'add') continue
    const { itemId, claim } = s.intent
    const shown = count(project, itemId, claim.text)
    if (shown > 1 || shown !== count(want, itemId, claim.text)) problems.push(`unacknowledged op ${g} shows ${shown} times, the replay ${count(want, itemId, claim.text)}`)
    stats.unackedDeduped++
  }
  // The design: every acknowledged change, plus per life at most its one unanswered change, and that only once logged.
  const acked = [...run.changes].filter(([, c]) => c.status === 'ok').map(([i]) => i)
  const open = [...run.changes].filter(([, c]) => c.status === 'sent').map(([i]) => i)
  let options: number[][] = [[]]
  for (const i of open) if (designLogged.has(i)) options = options.flatMap((o) => [o, [...o, i]])
  const got = { b1: b1Shown(design.b1 ?? []), b2: (design.b2 ?? []).map((c) => c.text) }
  if (!options.some((o) => JSON.stringify(designWanted([...acked, ...o])) === JSON.stringify(got))) {
    problems.push(`the design shows ${JSON.stringify(got)}; acknowledged ${JSON.stringify(acked)}, unanswered ${JSON.stringify(open)}, logged ${JSON.stringify([...designLogged].filter((i) => open.includes(i)))}`)
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  rmSync(again, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  rmSync(log, { force: true })
  stats.acked += [...run.sent.values()].filter((x) => x.status === 'ok').length
  stats.copies += [...run.sent.values()].filter((x) => x.status === 'ok' && x.intent.op === 'copyRenamed').length
  stats.changes += acked.length
  stats.inFlight += open.length
  stats.seconds += run.seconds.length
  stats.seeds++
  if (problems.length === 0) return null
  return JSON.stringify({ seed, problems, sent: [...run.sent].map(([g, s]) => [g, s.status, s.intent]), log: run.log.slice(0, 40) }, null, 1)
}

describe('the production writer through kills (DSN R7: D7-1, D7-3, D7-5, D7-7)', () => {
  it(`${SEEDS} seeds: every acknowledged write survives a kill and a restart, an unanswered one shows only past its commit point, copies and adoption land whole, and a second launch writes nothing`, async () => {
    const failures: string[] = []
    const stats = noStats()
    // OF-26: the forced seed first, with counts of its own (added to the run's after).
    const forced = noStats()
    let forcedFailure: string | null = null
    const order = [FORCED_SEED, ...Array.from({ length: SEEDS }, (_, i) => i)]
    let next = 0
    let late = false
    const t0 = Date.now()
    const deadline = setTimeout(() => {
      late = true
      abortRun()
    }, BUDGET_MS)
    // A seed that throws stops the rest too, so the run fails at once rather than after every other seed.
    const workers = Array.from({ length: AT_ONCE }, async () => {
      try {
        while (next < order.length && !aborted) {
          const seed = order[next++]
          if (seed === FORCED_SEED) forcedFailure = await seedRun(seed, forced, FORCED)
          else {
            const bad = await seedRun(seed, stats)
            if (bad) failures.push(bad)
          }
        }
      } catch (err) {
        abortRun()
        throw err
      }
    })
    const allSettled = Promise.allSettled(workers)
    running = allSettled
    const settled = await allSettled
    clearTimeout(deadline)
    // Every life awaits its children, so none should be left; an abort or a throw may have cut one off.
    await reap()
    for (const s of settled) if (s.status === 'rejected') throw s.reason
    if (late) {
      expect.fail(`the ${BUDGET_MS} ms budget ran out after ${Date.now() - t0} ms: ${stats.seeds + forced.seeds} of ${order.length} seeds finished and ${next} were ` +
        `reached (${AT_ONCE} at once); the run was aborted, every child killed and its exit awaited. Stats so far: ${JSON.stringify(stats)}, forced: ${JSON.stringify(forced)}`)
    }
    // OF-26: the forced seed passed every check, and made each case once, wherever this machine's timing falls: killed
    // before ready (the adoption), an add refused when asked again (killed before its commit point), and an add landed
    // unanswered (killed just after it), asked again with its id and shown once; the copy and that add are the two landed
    // ops asked again.
    expect(forcedFailure).toBeNull()
    const { beforeReady, unansweredLanded, retriedRefused, retriedLanded, unackedDeduped, oldIdRefused, held, lives, seeds, guarded } = forced
    expect({ beforeReady, unansweredLanded, retriedRefused, retriedLanded, unackedDeduped, oldIdRefused, held, lives, seeds, guarded })
      .toEqual({ beforeReady: 1, unansweredLanded: 1, retriedRefused: 1, retriedLanded: 2, unackedDeduped: 1, oldIdRefused: 1, held: 3, lives: FORCED.length, seeds: 1, guarded: 0 })
    for (const k of Object.keys(stats) as Array<keyof Stats>) stats[k] += forced[k]
    expect(failures.slice(0, 2)).toEqual([])
    expect(stats.seeds).toBe(SEEDS + 1)
    // The kills landed everywhere they should: lives killed while settling or adopting, writes landed with no answer, design
    // changes cut off, rename copies and second launches, and plenty of acknowledged writes on both sides.
    expect(stats.lives).toBe(SEEDS * LIVES + FORCED.length)
    expect(stats.beforeReady).toBeGreaterThan(0)
    expect(stats.unansweredLanded).toBeGreaterThan(0)
    // D9-2 was asked, not stepped around: old ids refused in every seed's new session and after the restart, and the
    // landed but unacknowledged ops checked for a second apply.
    expect(stats.oldIdRefused).toBe(SEEDS + 1)
    expect(stats.retriedRefused).toBeGreaterThan(0)
    expect(stats.retriedLanded).toBeGreaterThan(SEEDS / 2)
    expect(stats.unackedDeduped).toBeGreaterThan(0)
    expect(stats.inFlight).toBeGreaterThan(SEEDS)
    expect(stats.acked).toBeGreaterThan(SEEDS * 5)
    expect(stats.copies).toBeGreaterThan(SEEDS / 2)
    expect(stats.changes).toBeGreaterThan(SEEDS)
    expect(stats.seconds).toBeGreaterThan(SEEDS / 2)
    console.log(`[notes kill] ${AT_ONCE} at once, ${Date.now() - t0} ms of a ${BUDGET_MS} ms budget: ${JSON.stringify(stats)}`)
  }, TEST_LIMIT_MS)
})
