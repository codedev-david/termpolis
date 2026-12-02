/**
 * OPENHANG (OF-3): a stuck GPU process froze the whole page as Lumopolis opened. The pane asked for WebGL on the page's
 * main thread (createWorldViewer's hasWebGL, at mount), and making a context there is a synchronous round trip to the
 * GPU process: with that process stuck, the page stopped, the slow line and Try again (timers on the same thread) with
 * it. With the page's probe worker given (the app's main.tsx), the pane must make no context on its own thread to open:
 * it opens at once and waits for the worker's answer.
 *
 * The engine is real here except the viewer, which jsdom cannot draw: hasWebGL is the real probe.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import type { WorldDoc, WorldEntry } from '../../../src/shared/world/types'
import type { WorldViewerOptions } from '../../../src/renderer/src/world/engine'
import { minimal } from './helpers'

const h = vi.hoisted(() => ({ viewers: [] as any[], presented: 0 }))
vi.mock('../../../src/renderer/src/world/engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/renderer/src/world/engine')>()
  return {
    ...real,
    createWorldViewer: vi.fn((host: HTMLElement, opts: WorldViewerOptions) => {
      const v = {
        host, opts,
        load: vi.fn(), setLayers: vi.fn(), setTheme: vi.fn(), setRightReserve: vi.fn(), setBottomReserve: vi.fn(), setCardReserve: vi.fn(), setPanels: vi.fn(), setLabelScale: vi.fn(),
        apply: vi.fn(async () => undefined), play: vi.fn(async () => undefined), cancelActions: vi.fn(),
        on: vi.fn(() => () => undefined),
        getSelection: vi.fn(() => []), cameraRegion: vi.fn(() => []), resetView: vi.fn(), setPaused: vi.fn(), requestFrame: vi.fn(), setTitle: vi.fn(), dispose: vi.fn(),
        screenPoint: vi.fn(() => null), linePoints: vi.fn(() => []), pickAt: vi.fn(() => null),
        drawn: vi.fn(() => ({ layers: real.DEFAULT_LAYERS, processShells: 0, conduits: 0, software: false, presented: h.presented })),
        perf: vi.fn(() => null), perfBegin: vi.fn(), perfEnd: vi.fn(() => null), setQuality: vi.fn(),
        cameraState: vi.fn(() => null), setCamera: vi.fn(async () => undefined),
      }
      h.viewers.push(v)
      return v
    }),
  }
})

import { WorldView } from '../../../src/renderer/src/components/World'
import * as webglSupport from '../../../src/renderer/src/lib/webglSupport'

type Res<T> = { success: true; data: T } | { success: false; error: string }
const ok = <T,>(data: T): Res<T> => ({ success: true, data })

function bridge(): void {
  ;(window as any).termpolis = {
    gitFindRoot: vi.fn(async (cwd: string) => ok<string | null>(cwd)),
    worldSourcesList: vi.fn(async () => ok<WorldEntry[]>([])),
    worldGet: vi.fn(async (): Promise<Res<WorldDoc | null>> => ok(minimal())),
    worldCompile: vi.fn(async (): Promise<Res<WorldDoc>> => ok(minimal())),
    worldMapProject: vi.fn(async (root: string) => ok({ key: root, source: { kind: 'project', root }, title: root, lastOpened: 1 } as WorldEntry)),
    worldRelayout: vi.fn(async (): Promise<Res<WorldDoc>> => ok(minimal())),
    onWorldProgress: vi.fn(() => () => undefined),
    onWorldUpdated: vi.fn(() => () => undefined),
  }
}

/** A probe worker that has not answered yet: the GPU process is stuck. */
class NeverAnswers {
  static made: NeverAnswers[] = []
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  terminate = vi.fn()
  constructor() { NeverAnswers.made.push(this) }
}
type Probe = { warmHardwareWebgl?: (w: new () => Worker) => void; resetHardwareWebglForTests?: () => void }
const probe = webglSupport as unknown as Probe

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve() })
}

let getContext: MockInstance

beforeEach(() => {
  h.viewers.length = 0
  h.presented = 0
  NeverAnswers.made = []
  localStorage.clear()
  bridge()
  probe.resetHardwareWebglForTests?.()
  getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => null) as never)
})
afterEach(() => {
  cleanup()
  getContext.mockRestore()
  probe.resetHardwareWebglForTests?.()
  vi.useRealTimers()
})

describe('OPENHANG: the World pane with the page probe worker given', () => {
  it('opens at once and makes no WebGL context on the page while the worker has not answered', async () => {
    probe.warmHardwareWebgl?.(NeverAnswers as unknown as new () => Worker)
    render(<WorldView root="/repo" onClose={vi.fn()} />)
    expect(getContext).not.toHaveBeenCalled()
    expect(screen.getByRole('region', { name: 'Lumopolis' })).toBeTruthy()
    await settle()
    expect(getContext).not.toHaveBeenCalled()
    expect(h.viewers).toHaveLength(0)
  })
})
