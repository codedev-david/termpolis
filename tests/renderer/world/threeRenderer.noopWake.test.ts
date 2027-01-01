// threeRenderer: a call that changes nothing never wakes the loop (A2.1, the lead's rulings on W2AB). world-responsive
// :1147 failed at :479 on A2.1 heads: the framing's rest ended with nothing the page saw, the renderer woke itself. A
// status-only world (main's CI landing after the compile, worldHost's ciLanded) is restyled in place, and the viewer's
// redraw then hands the opened building, the selection, the hover and the focus over again: each woke the loop and
// regrouped the batches though nothing had changed. Here, from a rest with the loop asleep, each setter handed the value
// it already has asks for no frame, keeps the rest, regroups nothing and moves no name; handed another value it wakes the
// loop, and its test-only wake note (wakeNotes) names it, as a change, as what ended the rest. A rest ended by anything
// outside the API is noted 'unnamed' (the e2e rest check fails on it, never re-arms).
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createThreeRenderer, type RenderFocus, type ThreeRenderer, type WakeNote } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import type { Theme } from '../../../src/renderer/src/world/engine/themes'
import { bldg, boxCanvas, DEFAULT_OPTS, district, labelsOf, resizeHost, sceneOf, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

// Each regroup of the batches (regroupBatches) groups the boxes and the packets (groupBatches): counted, called through.
const grouped = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../../src/renderer/src/world/engine/batching', async (orig) => {
  const m = await orig<typeof import('../../../src/renderer/src/world/engine/batching')>()
  return { ...m, groupBatches: ((...a: Parameters<typeof m.groupBatches>) => { grouped.n++; return m.groupBatches(...a) }) as typeof m.groupBatches }
})

const h = withHarness()

/** A city with no lines, rings, fog, wireframes or fading parts: nothing in it loops (demand.test's, r15wake's). */
const still = (over: { p?: Partial<ReturnType<typeof bldg>> } = {}): SceneModel => ({ districts: [district('d', [0, 0, 0], 20)], buildings: [bldg('p', [-4, 0, 0], over.p), bldg('q', [6, 0, 4])], conduits: [], orbs: [] })
const GLASS: Theme = { background: '#ffffff', district: '#eeeeee', conduit: '#0000ff', glow: '#00ffff', text: '#000000', fogDensity: 0.004 }
const BLUEPRINT: Theme = { background: '#061a33', district: '#002244', conduit: '#3366ff', glow: '#66ccff', text: '#ffffff', fogDensity: 0.005 }
const focusOf = (ids: string[]): RenderFocus => ({ ids: new Set(ids), edgeIds: new Set() })

/** `n` frames, each with the task it queued (timers faked). */
function settleAll(most = 3000): void {
  let idle = 0
  for (let i = 0; i < most && idle < 2; i++) {
    h.frames.step()
    idle = vi.getTimerCount() === 0 ? idle + 1 : 0
    vi.advanceTimersByTime(1)
  }
}
/** Frames alone until the loop asks for none: it sleeps. */
function asleep(): void {
  for (let i = 0; i < 2000 && h.frames.pending() > 0; i++) h.frames.step()
  expect(h.frames.pending(), 'the loop slept').toBe(0)
}

let controls: OrbitControls | undefined
/**
 * A renderer at 800 by 600 with `still()` drawn, flat (no dust), reduced motion on (the selection ring and the looping motions hold still, so the loop sleeps under a selection; a building opens at once), its ResizeObserver inert, and its
 * OrbitControls caught as they are made (`controls`: the one whose listeners were added then; the spy calls through).
 */
function made(): ThreeRenderer {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  resizeHost(h.host, 800, 600)
  const listen = vi.spyOn(THREE.EventDispatcher.prototype, 'addEventListener')
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'flat', reducedMotion: true })
  controls = (listen.mock.contexts as unknown[]).find((x): x is OrbitControls => x instanceof OrbitControls)
  listen.mockRestore()
  boxCanvas(r.canvas, 800, 600)
  r.draw(still(), smallText(), false)
  return r
}

/** At rest, the loop asleep: the opening turn ended by a flight (the overview), every task run. */
function toRest(r: ThreeRenderer): void {
  settleAll()
  asleep()
  expect(r.motionState().restHeld, 'at rest').toBeNull()
  expect(r.motionState().restAt, 'at rest').not.toBeNull()
}

/** Every building name's place and look as the label renderer left it. */
const names = (): string[] => labelsOf(sceneOf(), 'bldg').map((o) => `${o.element.textContent} ${o.element.style.transform} ${o.element.style.opacity} ${o.element.style.display}`)

const panel = document.createElement('div')
type Row = [string, (r: ThreeRenderer) => void, (r: ThreeRenderer) => void, (r: ThreeRenderer) => void]
const ROWS: Row[] = [
  ['restyle', () => {}, (r) => { r.restyle(still(), smallText(), false) }, (r) => { r.restyle(still({ p: { heat: 0.6 } }), smallText(), false) }],
  ['restyle', () => {}, (r) => { r.restyle(still(), smallText(), false) }, (r) => { r.restyle(still(), smallText(), true) }],
  ['setFocus', (r) => r.setFocus(focusOf(['p'])), (r) => r.setFocus(focusOf(['p'])), (r) => r.setFocus(focusOf(['q']))],
  ['setFocus', () => {}, (r) => r.setFocus(null), (r) => r.setFocus(focusOf(['q']))],
  ['setFocus', (r) => r.setFocus({ ...focusOf(['p']), hover: true, passive: new Set(['x']), held: false }), (r) => r.setFocus({ ...focusOf(['p']), hover: true, passive: new Set(['x']), held: false }), (r) => r.setFocus({ ...focusOf(['p']), hover: true, passive: new Set(), held: false })],
  ['setSelected', (r) => r.setSelected('p'), (r) => r.setSelected('p'), (r) => r.setSelected('q')],
  ['setSelected', () => {}, (r) => r.setSelected(null), (r) => r.setSelected('q')],
  ['setMarks', (r) => r.setMarks([{ id: 'p', name: 'P', level: 'bad', text: '14 errors' }]), (r) => r.setMarks([{ id: 'p', name: 'P', level: 'bad', text: '14 errors' }]), (r) => r.setMarks([{ id: 'p', name: 'P', level: 'bad', text: '15 errors' }])],
  ['setMarks', () => {}, (r) => r.setMarks([]), (r) => r.setMarks([{ id: 'p', name: 'P', level: 'bad', text: '14 errors' }])],
  ['setMarks', (r) => r.setMarks([{ id: 'p', name: 'P', level: 'bad', text: '14 errors' }]), (r) => r.setMarks([{ id: 'p', name: 'P', level: 'bad', text: '14 errors' }]), (r) => r.setMarks([])],
  ['setHovered', (r) => r.setHovered('p'), (r) => r.setHovered('p'), (r) => r.setHovered('q')],
  ['setHovered', () => {}, (r) => r.setHovered(null), (r) => r.setHovered('q')],
  ['setExploded', (r) => r.setExploded('p'), (r) => r.setExploded('p'), (r) => r.setExploded(null)],
  ['setExploded', () => {}, (r) => r.setExploded(null), (r) => r.setExploded('q')],
  ['setTheme', (r) => r.setTheme('glass', GLASS), (r) => r.setTheme('glass', { ...GLASS }), (r) => r.setTheme('blueprint', BLUEPRINT)],
  ['setPanels', (r) => r.setPanels([panel]), (r) => r.setPanels([panel]), (r) => r.setPanels([])],
  ['setRightReserve', (r) => r.setRightReserve(120), (r) => r.setRightReserve(120), (r) => r.setRightReserve(160)],
  ['setBottomReserve', (r) => r.setBottomReserve(40), (r) => r.setBottomReserve(40), (r) => r.setBottomReserve(80)],
  ['setCardReserve', (r) => r.setCardReserve(200, 100), (r) => r.setCardReserve(200, 100), (r) => r.setCardReserve(240, 100)],
  ['setLabelScale', (r) => r.setLabelScale(1.5), (r) => r.setLabelScale(1.5), (r) => r.setLabelScale(2)],
]

/** The renderer's wake notes, oldest first. */
const notes = (r: ThreeRenderer): WakeNote[] => (r as Partial<Pick<ThreeRenderer, 'wakeNotes'>>).wakeNotes?.() ?? [] // none before the notes were added (the red run)

describe('A2.1: from a rest with the loop asleep, a setter handed the value it has asks for no frame; another value wakes, named', () => {
  it.each(ROWS)('%s, the same value: no frame asked, the rest kept, no regroup, no name moved; noted unchanged', (name, setup, same) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    try {
      void r.overview(true) // a flight ends the opening turn
      setup(r)
      toRest(r)
      const rest = r.motionState().restAt
      const g = grouped.n
      const shown = names()
      const kept = notes(r).length
      same(r)
      expect(h.frames.pending(), 'no frame asked').toBe(0)
      expect(vi.getTimerCount(), 'no task queued').toBe(0)
      expect(r.motionState().restAt, 'the rest kept').toBe(rest)
      expect(r.motionState().restHeld).toBeNull()
      const noted = notes(r).slice(kept)
      // A frame drawn now (a capture's) regroups nothing and finds the names where they were.
      r.requestFrame()
      settleAll()
      asleep()
      expect(grouped.n - g, 'no regroup').toBe(0)
      expect(names(), 'no name moved').toEqual(shown)
      expect(r.motionState().restHeld).toBeNull()
      expect(noted, 'the call noted, as no change and ending no rest').toEqual([{ what: name, frame: expect.any(Number), changed: false, ended: false }])
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it.each(ROWS)('%s, another value: wakes the loop, and the note names it as a change that ended the rest', (name, setup, _same, other) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    try {
      void r.overview(true)
      setup(r)
      toRest(r)
      const kept = notes(r).length
      other(r)
      expect(r.motionState().restAt, 'the rest ended in the call').toBeNull()
      expect(h.frames.pending() + vi.getTimerCount(), 'a frame or a task asked').toBeGreaterThan(0)
      const noted = notes(r).slice(kept)
      settleAll()
      asleep()
      expect(r.motionState().restHeld, 'at rest again').toBeNull()
      expect(noted, 'the call noted as a change that ended the rest').toEqual([{ what: name, frame: expect.any(Number), changed: true, ended: true }])
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  // What the viewer calls before it shows a newer world (its show) and when it cancels what plays: a newer world landing on
  // a map at rest was put down to the first of these, which had nothing to stop (CI-1 52099326879, world-responsive).
  const IDLE: Array<[string, (r: ThreeRenderer) => void]> = [
    ['stopPulses', (r) => r.stopPulses()],
    ['stopChanges', (r) => r.stopChanges()],
    ['stopFlight', (r) => r.stopFlight()],
    ['keepGhosts', (r) => r.keepGhosts([])],
  ]
  it.each(IDLE)('%s with nothing playing and nothing to keep: no frame asked, the rest kept, no regroup; noted unchanged', (name, call) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    try {
      void r.overview(true)
      toRest(r)
      const rest = r.motionState().restAt
      const g = grouped.n
      const kept = notes(r).length
      call(r)
      expect(h.frames.pending() + vi.getTimerCount(), 'no frame and no task asked').toBe(0)
      expect(r.motionState().restAt, 'the rest kept').toBe(rest)
      expect(notes(r).slice(kept)).toEqual([{ what: name, frame: expect.any(Number), changed: false, ended: false }])
      r.requestFrame()
      settleAll()
      expect(grouped.n - g, 'no regroup').toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('the same calls with something playing stop it, drawn, and are noted as a change', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    const stops: Array<[string, () => void, () => void]> = [
      ['stopChanges', () => r.animateChanges({ rise: ['p'], pulse: ['q'] }), () => r.stopChanges()],
      ['stopFlight', () => { r.setReducedMotion(false); void r.frame(['q'], false) }, () => r.stopFlight()],
    ]
    try {
      for (const [name, play, stop] of stops) {
        settleAll()
        play()
        h.frames.step()
        const kept = notes(r).length
        stop()
        expect(notes(r).slice(kept).map((n) => `${n.what} ${n.changed}`), name).toEqual([`${name} true`])
        expect(h.frames.pending(), `${name}: drawn`).toBeGreaterThan(0)
      }
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("a status-only redraw with nothing changed (createWorldViewer's redraw(true)): restyle, opened, selection, hover, focus handed over again wake nothing", () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    try {
      void r.overview(true)
      r.setSelected('p')
      r.setHovered('q')
      r.setFocus(focusOf(['p', 'q']))
      toRest(r)
      const rest = r.motionState().restAt
      const g = grouped.n
      const kept = notes(r).length
      expect(r.restyle(still(), smallText(), false), 'restyled in place').toBe(true)
      r.setExploded(null)
      r.setSelected('p')
      r.setHovered('q')
      r.setFocus(focusOf(['p', 'q']))
      expect(h.frames.pending(), 'no frame asked').toBe(0)
      expect(r.motionState().restAt).toBe(rest)
      expect(notes(r).slice(kept).map((n) => `${n.what} ${n.changed} ${n.ended}`)).toEqual(['restyle false false', 'setExploded false false', 'setSelected false false', 'setHovered false false', 'setFocus false false'])
      r.requestFrame()
      settleAll()
      asleep()
      expect(grouped.n - g, 'no regroup').toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('after a draw, the same hover and selection handed over again are drawn on the new world: the hover is a change (its labels are new), the selection ring shows', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    try {
      void r.overview(true)
      r.setSelected('p')
      r.setHovered('q')
      toRest(r)
      r.draw(still(), smallText(), false)
      const kept = notes(r).length
      r.setSelected('p')
      r.setHovered('q')
      expect(notes(r).slice(kept).map((n) => `${n.what} ${n.changed}`)).toEqual(['setSelected false', 'setHovered true'])
      settleAll()
      asleep()
      const ring = sceneOf().getObjectsByProperty('type', 'Mesh').find((o) => (o as { geometry?: { type?: string } }).geometry?.type === 'TorusGeometry')
      expect(ring?.visible, "the new world's selection ring").toBe(true)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("a rest ended outside the API is noted 'unnamed', never as a change: the controls moved by hand", () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    try {
      void r.overview(true)
      toRest(r)
      const kept = notes(r).length
      // The controls' own change event, as a hand's drag fires it between frames: the renderer's listener wakes the loop.
      expect(controls, 'the renderer made its OrbitControls').toBeDefined()
      controls?.dispatchEvent({ type: 'change' })
      const ended = notes(r).slice(kept).filter((n) => n.ended)
      expect(r.motionState().restAt).toBeNull()
      expect(ended).toEqual([{ what: 'unnamed', frame: expect.any(Number), changed: false, ended: true }])
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a draw is noted as a change when the world, its text or the line labels differ, and as none when all are the same', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    try {
      const kept = notes(r).length
      r.draw(still(), smallText(), false)
      r.draw(still({ p: { floors: 4, height: 12 } }), smallText(), false)
      r.draw(still({ p: { floors: 4, height: 12 } }), smallText(), true)
      expect(notes(r).slice(kept).map((n) => `${n.what} ${n.changed}`)).toEqual(['draw false', 'draw true', 'draw true'])
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('the notes keep the latest 500 calls, oldest dropped first', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    try {
      for (let i = 0; i < 600; i++) r.setLabelScale(1 + (i + 1) / 1000)
      const kept = notes(r)
      expect(kept).toHaveLength(500)
      expect(kept.every((n) => n.what === 'setLabelScale' && n.changed)).toBe(true)
      expect(notes(r)).not.toBe(notes(r)) // a copy each time
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("a call made while another is being run (a panel's box read calling back) is noted once, as the outer call", () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    const el = document.createElement('div')
    try {
      r.setPanels([el])
      asleep() // a frame measured the panel's box
      const from = notes(r).length
      let inner = 0
      el.getBoundingClientRect = (): DOMRect => {
        inner++
        r.requestFrame()
        return new DOMRect(10 + inner, 10, 50, 50)
      }
      r.setPanels([el]) // the same panel again: its box is read (and has moved) inside the call
      expect(inner).toBeGreaterThan(0)
      expect(notes(r).slice(from).map((n) => `${n.what} ${n.changed}`)).toEqual(['setPanels true'])
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('before any draw, the first setExploded(null) sets the fog for the overview (a change), the second finds it set (none)', () => {
    vi.stubGlobal('ResizeObserver', class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    })
    resizeHost(h.host, 800, 600)
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'flat', reducedMotion: true })
    try {
      r.setExploded(null)
      r.setExploded(null)
      expect(notes(r).map((n) => `${n.what} ${n.changed}`)).toEqual(['setExploded true', 'setExploded false'])
    } finally {
      r.dispose()
    }
  })

  it('static: no product code reads the wake notes; only the renderer writes them, the viewer and the e2e probe pass them on', () => {
    const root = join(__dirname, '../../../src')
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (d.isDirectory()) walk(join(dir, d.name))
        else if (/\.(ts|tsx|js|jsx|mts|cts)$/.test(d.name)) files.push(join(dir, d.name))
      }
    }
    walk(root)
    const found = new Set<string>()
    for (const f of files) {
      if (/\bwakeNotes\b/.test(readFileSync(f, 'utf8'))) found.add(f.slice(root.length + 1).split('\\').join('/'))
    }
    expect([...found].sort()).toEqual(['renderer/src/components/World/WorldView.tsx', 'renderer/src/world/engine/createWorldViewer.ts', 'renderer/src/world/engine/threeRenderer.ts'])
  })
})
