// FLAKES R10 (brief item 6, lead notes 3 and 4): the orderings of worldGet's replies, enumerated on the mounted pane. Every
// request is sent first, in a fixed order, so each has its number on the pane's one counter; then the replies, and the
// failure of the run that draws the first map, come in every order. That failure is two steps, its push (F) and its fetch's
// answer (G), so a reply can land between the two (lead ruling on the R10 red report: Codex R9 HIGH2 came from there). After each step the pane is checked against the
// invariants stated in replyGate.ts, read from what the viewer was given and what the pane says:
//   I1 the watermark only rises: no reply older than one applied is loaded, but the opening's full world over a first map
//      whose run goes on, with no failure said (F9-3);
//   I2 no first map of a run the pane heard end is loaded;
//   I3 a full world is replaced only by a newer full world;
//   I4 a failure said is taken off only by a reply sent after it;
// and neverBlank (neverBlank.ts) holds once the opening is answered. replyGate.test.ts enumerates the gate alone; this
// proves WorldView applies what it says.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import type { WorldDoc, WorldEntry, WorldProgressEvent, WorldUpdatedEvent } from '../../../src/shared/world/types'
import type { WorldSelection, WorldViewerOptions } from '../../../src/renderer/src/world/engine'
import { minimal } from './helpers'
import { going, neverBlankFor, resetGoing, watched } from './neverBlank'

// The engine is real except the two things jsdom cannot do: a WebGL probe and a WebGL viewer.
const h = vi.hoisted(() => ({ webgl: true, viewers: [] as any[] }))
vi.mock('../../../src/renderer/src/world/engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/renderer/src/world/engine')>()
  return {
    ...real,
    hasWebGL: () => h.webgl,
    createWorldViewer: vi.fn((host: HTMLElement, opts: WorldViewerOptions) => {
      const selectCbs = new Set<(s: WorldSelection | null) => void>()
      const v = {
        host, opts,
        load: vi.fn(), setLayers: vi.fn(), setTheme: vi.fn(), setRightReserve: vi.fn(), setBottomReserve: vi.fn(), setCardReserve: vi.fn(), setPanels: vi.fn(), setLabelScale: vi.fn(),
        apply: vi.fn(async () => undefined), play: vi.fn(async () => undefined), cancelActions: vi.fn(),
        on: vi.fn((ev: string, cb: (s: WorldSelection | null) => void) => {
          if (ev !== 'select') return () => undefined
          selectCbs.add(cb)
          return () => { selectCbs.delete(cb) }
        }),
        getSelection: vi.fn(() => []), cameraRegion: vi.fn(() => []), resetView: vi.fn(), setPaused: vi.fn(), requestFrame: vi.fn(), setTitle: vi.fn(), dispose: vi.fn(),
        screenPoint: vi.fn(() => null), linePoints: vi.fn(() => []), pickAt: vi.fn(() => null),
        drawn: vi.fn(() => ({ layers: real.DEFAULT_LAYERS, processShells: 0, conduits: 4, software: false })),
        perf: vi.fn(() => null),
        perfBegin: vi.fn(), perfEnd: vi.fn(() => ({ frames: 3, p50: 16, p95: 18, p99: 18, worst: 18 })), setQuality: vi.fn(),
        cameraState: vi.fn((): { pos: number[]; target: number[] } | null => ({ pos: [1, 2, 3], target: [4, 5, 6] })),
        setCamera: vi.fn(async () => undefined),
      }
      h.viewers.push(v)
      return v
    }),
  }
})

import { WorldView } from '../../../src/renderer/src/components/World'
import type { WorldAskLink } from '../../../src/renderer/src/components/World/WorldView'

type Res<T> = { success: true; data: T } | { success: false; error: string }
const ok = <T,>(data: T): Res<T> => ({ success: true, data })

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function bridge(over: Record<string, unknown> = {}) {
  const progress = new Set<(e: WorldProgressEvent) => void>()
  const updated = new Set<(e: WorldUpdatedEvent) => void>()
  const api = {
    gitFindRoot: vi.fn(async (cwd: string) => ok<string | null>(cwd)),
    worldSourcesList: vi.fn(async () => ok<WorldEntry[]>([])),
    worldGet: vi.fn(async (_root: string): Promise<Res<WorldDoc | null>> => ok(null)),
    worldAttach: vi.fn(async (_root: string): Promise<Res<number | null>> => ok(null)),
    // The pane's own compile never answers here: its bar stays up while it goes (neverBlank counts it).
    worldCompile: vi.fn((_root: string, _ask: number) => new Promise<Res<WorldDoc>>(() => undefined)),
    worldMapProject: vi.fn(async (root: string) => ok({ key: root, source: { kind: 'project', root }, title: root, lastOpened: 1 } as WorldEntry)),
    worldRelayout: vi.fn(async (_root: string): Promise<Res<WorldDoc>> => ok(minimal())),
    onWorldProgress: vi.fn((cb: (e: WorldProgressEvent) => void) => { progress.add(cb); return () => { progress.delete(cb) } }),
    onWorldUpdated: vi.fn((cb: (e: WorldUpdatedEvent) => void) => { updated.add(cb); return () => { updated.delete(cb) } }),
    ...over,
  }
  ;(window as any).termpolis = watched(api)
  return {
    api,
    updated: async (e: WorldUpdatedEvent) => { await act(async () => { for (const cb of updated) cb(e) }) },
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve() })
}
const world = (generatedAt: number): WorldDoc => ({ ...minimal(), generatedAt })
const firstMap = (mapRun: number, generatedAt: number): WorldDoc => ({ ...minimal(), provisional: true, mapRun, generatedAt }) as WorldDoc
/** Every viewer's loads, in order (a new viewer replaces the one before). */
const loads = (): WorldDoc[] => h.viewers.flatMap((v) => v.load.mock.calls.map((c: unknown[]) => c[0] as WorldDoc))
const neverBlank = (): void => neverBlankFor(() => loads().at(-1))

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]]
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]))
}

beforeEach(() => {
  resetGoing()
  h.webgl = true
  h.viewers.length = 0
  localStorage.clear()
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
})

const FAILED = 'Its compile failed'
const STOPPED = 'The world process stopped'
/** The requests, by the number each takes as it is sent: the opening (1), run 2's first map (2), a watcher's world (3),
 *  run 3's first map (4); run 2's failure (5) is heard, and its fetch sent, at F, and that fetch answers (no map) at G. A
 *  doc is known by its generatedAt: 40 plus that number. */
const SENT: Record<number, number> = { 41: 1, 42: 2, 43: 3, 44: 4 }
type Event = 'O' | 'P' | 'W' | 'Q' | 'F' | 'G'
/** The orders a fetch allows: F's answer (G) comes after its push (F). 360 of the 720. */
const ORDERS = permutations<Event>(['O', 'P', 'W', 'Q', 'F', 'G']).filter((o) => o.indexOf('F') < o.indexOf('G'))
/** Every order with the opening's answer between F and G (120) is mounted; of the other 240, a seeded sample, so the five
 *  variants stay inside the ~60 s budget (lead note 4). The seed is fixed and printed, so a failing order replays. */
const SEED = 0x5eed10
const SAMPLE = 40
const between = (o: Event[]): boolean => o.indexOf('F') < o.indexOf('O') && o.indexOf('O') < o.indexOf('G')
function sampled<T>(xs: readonly T[], n: number, seed: number): T[] {
  // mulberry32: a small seeded generator, the same on every OS.
  let a = seed >>> 0
  const rand = (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pool = [...xs]
  for (let i = 0; i < n && i < pool.length; i++) {
    const j = i + Math.floor(rand() * (pool.length - i))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  return pool.slice(0, n)
}
const MOUNTED = [...ORDERS.filter(between), ...sampled(ORDERS.filter((o) => !between(o)), SAMPLE, SEED)]
const OPENINGS = {
  world: (): Res<WorldDoc | null> => ok(world(41)),
  'run 2 map': (): Res<WorldDoc | null> => ok(firstMap(2, 41)),
  'run 3 map': (): Res<WorldDoc | null> => ok(firstMap(3, 41)),
  null: (): Res<WorldDoc | null> => ok(null),
  rejects: null,
} as const

describe('WorldView: every order of the replies (FLAKES R10)', () => {
  for (const [variant, answer] of Object.entries(OPENINGS)) {
    it(`the opening answering ${variant}: in every order of the opening, run 2's first map, a watcher's world, run 3's first map and run 2's failure (its push, then its fetch's answer) with the opening between those two, and a seeded ${SAMPLE} of the rest, the pane keeps I1-I5 (FLAKES R10)`, async () => {
      const started = Date.now()
      /** Each order that breaks an invariant, with every invariant it breaks (the first time, at its step). */
      const broken = new Map<string, Map<string, string>>()
      for (const order of MOUNTED) {
        const label = order.join('')
        const found = new Map<string, string>()
        const check = (holds: boolean, inv: string, what: string): void => { if (!holds && !found.has(inv)) found.set(inv, what) }
        try {
          cleanup()
          h.viewers.length = 0
          const opening = deferred<Res<WorldDoc | null>>()
          const replies = { P: deferred<Res<WorldDoc | null>>(), W: deferred<Res<WorldDoc | null>>(), Q: deferred<Res<WorldDoc | null>>() }
          const failing = deferred<Res<WorldDoc | null>>()
          const worldGet = vi.fn()
            .mockImplementationOnce(() => opening.promise)
            .mockImplementationOnce(() => replies.P.promise)
            .mockImplementationOnce(() => replies.W.promise)
            .mockImplementationOnce(() => replies.Q.promise)
            .mockImplementationOnce(() => failing.promise)
            .mockResolvedValue(ok(null))
          const b = bridge({ worldGet, worldAttach: vi.fn(async () => ok<number | null>(2)) })
          render(<WorldView root="/repo" onClose={() => undefined} />)
          await settle()
          const event = { root: '/repo', projectKey: 'k' }
          await b.updated({ ...event, run: 2 })
          await b.updated(event)
          await b.updated({ ...event, run: 3 })
          await settle()
          check(worldGet.mock.calls.length === 4, 'setup', `${worldGet.mock.calls.length} fetches sent, not 4`)
          let opened = false
          /** The newest request whose reply the pane is seen to apply: a load, or a failure said. */
          let high = 0
          for (const [step, e] of order.entries()) {
            const at = `step ${step + 1} (${e})`
            const before = loads().length
            const said = screen.queryByText(FAILED) !== null ? 5 : screen.queryByText(STOPPED) !== null ? 1 : null
            const shownBefore = loads().at(-1)
            if (e === 'O') {
              opened = true
              if (answer === null) await act(async () => { opening.reject(new Error(STOPPED)) })
              else await act(async () => { opening.resolve(answer()) })
            } else if (e === 'F') {
              const sentBefore = worldGet.mock.calls.length
              // The pane's state at F decides whether run 2's failure is heard, whatever the variant or order that led there:
              // one that waits on its own compile (asked, never answered here), follows no run (main would answer an attach
              // with run 2) and shows no first map of run 2's drops it unfetched (FR4-1), and G then answers nothing. Any
              // other pane fetches it.
              const ownCompile = (b.api.worldCompile as ReturnType<typeof vi.fn>).mock.calls.length > 0
              const followsRun = (b.api.worldAttach as ReturnType<typeof vi.fn>).mock.calls.length > 0
              const runTwoMap = shownBefore?.provisional === true && shownBefore.mapRun === 2
              const want = ownCompile && !followsRun && !runTwoMap ? 4 : 5
              await b.updated({ ...event, run: 2, error: FAILED })
              check(sentBefore === 4 && worldGet.mock.calls.length === want, 'setup', `${at}: ${worldGet.mock.calls.length} fetches sent, not ${want} (own compile ${ownCompile}, follows a run ${followsRun}, run 2's map ${runTwoMap})`)
            } else if (e === 'G') {
              await act(async () => { failing.resolve(ok(null)) })
            } else {
              const doc = e === 'P' ? firstMap(2, 42) : e === 'W' ? world(43) : firstMap(3, 44)
              await act(async () => { replies[e].resolve(ok(doc)) })
            }
            await settle()
            const fresh = loads().slice(before)
            let prev = shownBefore
            for (const doc of fresh) {
              const seq = SENT[doc.generatedAt]
              check(seq !== undefined, 'other', `${at}: a doc no request answered (${doc.generatedAt})`)
              const map = doc.provisional === true
              // The same doc given again (a viewer made anew) is no reply applied.
              if (prev !== undefined && prev.generatedAt === doc.generatedAt && prev.provisional === doc.provisional) continue
              // I2: no first map of a run the pane heard end.
              if (map) check(!going().ended.has((doc as WorldDoc & { mapRun: number }).mapRun), 'I2', `${at}: a dead run's first map (${doc.generatedAt}) loaded`)
              // I3: a full world is replaced only by a newer full world.
              if (prev !== undefined && prev.provisional !== true) {
                check(!map && seq > SENT[prev.generatedAt], 'I3', `${at}: the full world ${prev.generatedAt} replaced by ${doc.generatedAt}`)
              }
              // I1: nothing older than what was applied, but F9-3's exception.
              if (seq < high) {
                const exception = seq === 1 && !map && prev?.provisional === true && said === null
                check(exception, 'I1', `${at}: ${doc.generatedAt} loaded, older than a reply applied`)
              }
              high = Math.max(high, seq ?? 0)
              prev = doc
            }
            const saysNow = screen.queryByText(FAILED) !== null ? 5 : screen.queryByText(STOPPED) !== null ? 1 : null
            // I4: a failure said is taken off only by a reply sent after it.
            if (said !== null && saysNow !== said) {
              check(fresh.some((d) => SENT[d.generatedAt] > said), 'I4', `${at}: the failure said taken off by an older reply`)
            }
            if (saysNow !== null) high = Math.max(high, saysNow)
            // I5: never blank, nor left on what is over, once the opening is answered.
            if (opened) {
              try { neverBlank() } catch (err) { check(false, 'I5', `${at}: ${(err as Error).message.split('\n')[0]}`) }
            }
          }
        } catch (err) {
          check(false, 'other', `threw: ${(err as Error).message.split('\n')[0]}`)
        }
        if (found.size > 0) broken.set(label, found)
      }
      const count = (inv: string): number => [...broken.values()].filter((f) => f.has(inv)).length
      const tally = ['I1', 'I2', 'I3', 'I4', 'I5', 'setup', 'other'].map((inv) => `${inv} ${count(inv)}`).join(', ')
      const firsts = [...broken.entries()].slice(0, 8).map(([o, f]) => `${o}: ${[...f.entries()].map(([k, v]) => `${k} ${v}`).join('; ')}`)
      // The count of each, read off the run's log at red: the line is printed whether or not any order breaks.
      const n = MOUNTED.length
      const near = ORDERS.filter(between).length
      console.log(`[ordering] ${variant}: ${broken.size} of ${n} orders break an invariant (${tally}) in ${Date.now() - started} ms; ${near} with the opening between F and G, ${n - near} of ${ORDERS.length - near} others (seed ${SEED})`)
      expect(broken.size, `${variant}: ${broken.size} of ${n} orders break an invariant (${tally})\n${firsts.join('\n')}`).toBe(0)
    }, 300_000)
  }

  // Lead note 4: a reply held while an answer plays carries its visit. A watcher's world (41) is fetched while the answer
  // plays; run 7's failure is heard (its push, then its fetch's answer: the held one can be let go between the two) and
  // said over the world shown (40), and Try again opens it anew (42). In all 20 orders of the watcher's answer, the
  // answer ending, that failure's push and answer, and Try again, the held world loads only when it came and was let go
  // before the failure's fetch answered, and never over the new visit.
  it('a held reply in every order of its answer, the answer ending, a failure (push, then answer) and Try again opening the world anew: the visit before never loads over the new one (FLAKES R10, lead note 4)', async () => {
    const steps = permutations(['answer', 'idle', 'failure', 'failed', 'retry'] as const)
      .filter((o) => o.indexOf('failure') < o.indexOf('failed') && o.indexOf('failed') < o.indexOf('retry'))
    expect(steps).toHaveLength(20)
    for (const order of steps) {
      const label = order.join(' ')
      cleanup()
      h.viewers.length = 0
      let link: WorldAskLink | undefined
      const askSlot = (_v: unknown, _d: unknown, _k: unknown, l: WorldAskLink) => { link = l; return null }
      const watcher = deferred<Res<WorldDoc | null>>()
      const failing = deferred<Res<WorldDoc | null>>()
      const worldGet = vi.fn()
        .mockResolvedValueOnce(ok(world(40)))
        .mockImplementationOnce(() => watcher.promise)
        .mockImplementationOnce(() => failing.promise)
        .mockResolvedValue(ok(world(42)))
      const b = bridge({ worldGet, worldAttach: vi.fn().mockResolvedValueOnce(ok(7)).mockResolvedValue(ok(null)) })
      render(<WorldView root="/repo" onClose={() => undefined} askSlot={askSlot as never} />)
      await settle()
      act(() => { link!.setBusy(true) })
      const event = { root: '/repo', projectKey: 'k' }
      await b.updated(event) // a watcher's world: fetched while the answer plays
      await settle()
      for (const [step, e] of order.entries()) {
        const at = `${label}, step ${step + 1} (${e})`
        if (e === 'answer') await act(async () => { watcher.resolve(ok(world(41))) })
        else if (e === 'idle') act(() => { link!.setBusy(false) })
        else if (e === 'failure') await b.updated({ ...event, run: 7, error: FAILED })
        else if (e === 'failed') await act(async () => { failing.resolve(ok(null)) })
        else {
          expect(screen.getByTestId('world-retry'), at).toHaveTextContent('Try again')
          fireEvent.click(screen.getByTestId('world-retry'))
        }
        await settle()
        try { neverBlank() } catch (err) { throw new Error(`${at}: ${(err as Error).message}`) }
      }
      const shown = loads().map((d) => d.generatedAt)
      // Let go before the failure's fetch answered: newer than all applied then. After it, older than the failure said.
      const before = order.indexOf('failed') > Math.max(order.indexOf('answer'), order.indexOf('idle'))
      if (before) expect(shown, label).toContain(41)
      else expect(shown, label).not.toContain(41)
      expect(shown.at(-1), label).toBe(42)
      expect(screen.queryByTestId('world-failure'), label).toBeNull()
    }
  }, 120_000)
})

// FLAKES R11 (F11-1, I6 on the mounted pane): the pane follows run 7 (attached) over a world (40) or run 7's first map.
// Run 7's failure is heard first (its fetch sent at 2, bringing W42 or no world), then a watcher's world (its fetch sent at
// 3, W43). The two answers and an answer ending come in every order, with an answer playing from the start or not. Run 7's
// failure is said from its answer on, never before, and at the end over the newest world, named as a run's failure.
describe("WorldView: a followed run's failure fetched first, in every order of the answers (FLAKES R11, F11-1)", () => {
  it("run 7's failure is said from its fetch's answer on and at the end, over the watcher's newer world, in every order, busy or idle, over a world or run 7's first map, its fetch bringing a world or none", async () => {
    const orders = permutations(['failed', 'watched', 'idle'] as const)
    expect(orders).toHaveLength(6)
    let played = 0
    // Every case is played and each one that breaks is listed, so a run shows all that break, not only the first.
    const broken: string[] = []
    for (const open of ['world', 'map'] as const) {
      for (const failGot of [true, false]) {
        for (const busy of [true, false]) {
          for (const order of orders) {
            const label = `${open}/${failGot ? 'W42' : 'no world'}/${busy ? 'busy' : 'idle'}: ${order.join(' > ')}`
            played++
            try {
              cleanup()
              resetGoing()
              h.viewers.length = 0
              let link: WorldAskLink | undefined
              const askSlot = (_v: unknown, _d: unknown, _k: unknown, l: WorldAskLink) => { link = l; return null }
              const failing = deferred<Res<WorldDoc | null>>()
              const watcher = deferred<Res<WorldDoc | null>>()
              const worldGet = vi.fn()
                .mockResolvedValueOnce(ok(open === 'world' ? world(40) : firstMap(7, 40)))
                .mockImplementationOnce(() => failing.promise)
                .mockImplementationOnce(() => watcher.promise)
              const b = bridge({ worldGet, worldAttach: vi.fn(async () => ok<number | null>(7)) })
              render(<WorldView root="/repo" onClose={() => undefined} askSlot={askSlot as never} />)
              await settle()
              if (busy) act(() => { link!.setBusy(true) })
              const event = { root: '/repo', projectKey: 'k' }
              await b.updated({ ...event, run: 7, error: FAILED })
              await b.updated(event)
              await settle()
              let answered = false
              for (const [step, e] of order.entries()) {
                const at = `${label}, step ${step + 1} (${e})`
                if (e === 'failed') {
                  await act(async () => { failing.resolve(ok(failGot ? world(42) : null)) })
                  answered = true
                } else if (e === 'watched') await act(async () => { watcher.resolve(ok(world(43))) })
                else act(() => { link!.setBusy(false) })
                await settle()
                try { neverBlank() } catch (err) { throw new Error(`${at}: ${(err as Error).message}`) }
                // I6: heard, it is said once its fetch answered, whatever came first; never before.
                expect((document.body.textContent ?? '').includes(FAILED), `${at}: said`).toBe(answered)
                const banner = screen.queryByTestId('world-failure')
                if (banner !== null) expect(banner, at).toHaveTextContent('A run mapping this project failed.')
              }
              expect(loads().at(-1)?.generatedAt, label).toBe(43)
              expect(screen.getByTestId('world-failure'), label).toHaveTextContent('A run mapping this project failed.')
              expect(screen.getByTestId('world-error'), label).toHaveTextContent(FAILED)
              expect(screen.getByTestId('world-retry'), label).toBeInTheDocument()
            } catch (err) {
              broken.push(`${label}: ${(err as Error).message.split('\n')[0]}`)
            }
          }
        }
      }
    }
    console.log(`[ordering] F11-1 mounted: ${broken.length} of ${played} cases break${broken.length ? `:\n${broken.join('\n')}` : ''}`)
    expect(played).toBe(48)
    expect(broken).toEqual([])
  }, 120_000)
})
