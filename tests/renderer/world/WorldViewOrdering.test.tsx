// FLAKES R10 (brief item 6, lead notes 3 and 4): the orderings of worldGet's replies, enumerated on the mounted pane. Every
// request is sent first, in a fixed order, so each has its number on the pane's one counter; then the replies, and the
// failure of the run that draws the first map, come in every order. After each step the pane is checked against the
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
 *  run 3's first map (4); run 2's failure (5) is heard, and its fetch sent and answered, at its step. A doc is known by its
 *  generatedAt: 40 plus that number. */
const SENT: Record<number, number> = { 41: 1, 42: 2, 43: 3, 44: 4 }
type Event = 'O' | 'P' | 'W' | 'Q' | 'F'
const OPENINGS = {
  world: (): Res<WorldDoc | null> => ok(world(41)),
  'run 2 map': (): Res<WorldDoc | null> => ok(firstMap(2, 41)),
  'run 3 map': (): Res<WorldDoc | null> => ok(firstMap(3, 41)),
  null: (): Res<WorldDoc | null> => ok(null),
  rejects: null,
} as const

describe('WorldView: every order of the replies (FLAKES R10)', () => {
  for (const [variant, answer] of Object.entries(OPENINGS)) {
    it(`the opening answering ${variant}: in all 120 orders of the opening, run 2's first map, a watcher's world, run 3's first map and run 2's failure, the pane keeps I1-I5 (FLAKES R10)`, async () => {
      const started = Date.now()
      /** Each order that breaks an invariant, with every invariant it breaks (the first time, at its step). */
      const broken = new Map<string, Map<string, string>>()
      for (const order of permutations<Event>(['O', 'P', 'W', 'Q', 'F'])) {
        const label = order.join('')
        const found = new Map<string, string>()
        const check = (holds: boolean, inv: string, what: string): void => { if (!holds && !found.has(inv)) found.set(inv, what) }
        try {
          cleanup()
          h.viewers.length = 0
          const opening = deferred<Res<WorldDoc | null>>()
          const replies = { P: deferred<Res<WorldDoc | null>>(), W: deferred<Res<WorldDoc | null>>(), Q: deferred<Res<WorldDoc | null>>() }
          const worldGet = vi.fn()
            .mockImplementationOnce(() => opening.promise)
            .mockImplementationOnce(() => replies.P.promise)
            .mockImplementationOnce(() => replies.W.promise)
            .mockImplementationOnce(() => replies.Q.promise)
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
              await b.updated({ ...event, run: 2, error: FAILED })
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
      console.log(`[ordering] ${variant}: ${broken.size} of 120 orders break an invariant (${tally}) in ${Date.now() - started} ms`)
      expect(broken.size, `${variant}: ${broken.size} of 120 orders break an invariant (${tally})\n${firsts.join('\n')}`).toBe(0)
    }, 300_000)
  }

  // Lead note 4: a reply held while an answer plays carries its visit. A watcher's world (41) is fetched while the answer
  // plays; run 7's failure is said over the world shown (40) and Try again opens it anew (42). In every order of the
  // watcher's answer, that failure with Try again, and the answer ending, the held world loads only when it came and was
  // let go before the world was opened anew.
  it('a held reply in every order of its answer, Try again opening the world anew, and the answer ending: the visit before never loads over the new one (FLAKES R10, lead note 4)', async () => {
    for (const order of permutations(['answer', 'retry', 'idle'] as const)) {
      const label = order.join(' ')
      cleanup()
      h.viewers.length = 0
      let link: WorldAskLink | undefined
      const askSlot = (_v: unknown, _d: unknown, _k: unknown, l: WorldAskLink) => { link = l; return null }
      const watcher = deferred<Res<WorldDoc | null>>()
      const worldGet = vi.fn()
        .mockResolvedValueOnce(ok(world(40)))
        .mockImplementationOnce(() => watcher.promise)
        .mockResolvedValueOnce(ok(null))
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
        else {
          await b.updated({ ...event, run: 7, error: FAILED })
          await settle()
          expect(screen.getByTestId('world-retry'), at).toHaveTextContent('Try again')
          fireEvent.click(screen.getByTestId('world-retry'))
        }
        await settle()
        try { neverBlank() } catch (err) { throw new Error(`${at}: ${(err as Error).message}`) }
      }
      const shown = loads().map((d) => d.generatedAt)
      const before = order.indexOf('retry') > Math.max(order.indexOf('answer'), order.indexOf('idle'))
      if (before) expect(shown, label).toContain(41)
      else expect(shown, label).not.toContain(41)
      expect(shown.at(-1), label).toBe(42)
      expect(screen.queryByTestId('world-failure'), label).toBeNull()
    }
  }, 120_000)
})
