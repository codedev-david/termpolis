/**
 * Test-only scripts for the WebGL context specs (e2e/webgl-contexts.spec.ts). The app's own code
 * does not change for them: both go into the page with addInitScript before the window loads, at
 * the base commit as at the head, so a red and its green run the same harness.
 *
 * GPU_SPOOF_SCRIPT: the CI runners have no GPU, so hasHardwareWebgl (src/renderer/src/lib/webglSupport.ts)
 * reads SwiftShader's renderer name and keeps every terminal on the DOM renderer. The spoof answers
 * the unmasked renderer query with a hardware-sounding name, so terminals take a WebGL context there
 * as they do on a desktop with a GPU. It counts the answers it gave (window.__webglSpoof), so a spec
 * proves in the run that the spoof was in the page.
 *
 * CONTEXT_RECORD_SCRIPT: wraps HTMLCanvasElement.prototype.getContext and records every WebGL context
 * the page makes (window.__webglRecord): its attributes, when it was made, and each lost and restored
 * event with its time. It holds the canvas and the context only through WeakRefs, so it never keeps a
 * context alive that the page let go of: Chromium's count of active contexts is a weak set, and a
 * strong reference here would keep a dropped context in it until the page closed.
 */
import type { Page } from '@playwright/test'

/** The renderer name the spoof answers with. Not one of webglSupport.ts's software names. */
export const SPOOF_RENDERER = 'ANGLE (Termpolis e2e GPU, Direct3D11)'

export const GPU_SPOOF_SCRIPT = `(() => {
  if (window.__webglSpoof) return
  const state = { answers: 0 }
  window.__webglSpoof = state
  const UNMASKED_RENDERER = 0x9246
  for (const proto of [window.WebGLRenderingContext && WebGLRenderingContext.prototype, window.WebGL2RenderingContext && WebGL2RenderingContext.prototype]) {
    if (!proto) continue
    const original = proto.getParameter
    proto.getParameter = function (name) {
      if (name === UNMASKED_RENDERER) { state.answers++; return ${JSON.stringify(SPOOF_RENDERER)} }
      return original.call(this, name)
    }
  }
})()`

export const CONTEXT_RECORD_SCRIPT = `(() => {
  if (window.__webglRecord) return
  const entries = []
  const byCanvas = new WeakMap()
  const now = () => performance.now()
  const kindOf = (type, attrs) => {
    if (!attrs || typeof attrs !== 'object') return 'probe'
    if ('powerPreference' in attrs) return 'map'
    if (attrs.depth === false) return 'terminal'
    return 'other'
  }
  const original = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    const ctx = original.apply(this, arguments)
    if (!ctx || !/webgl/.test(String(type))) return ctx
    if (byCanvas.has(this)) return ctx
    const entry = {
      id: entries.length,
      type: String(type),
      kind: kindOf(type, attrs),
      createdAt: now(),
      lostAt: [],
      restoredAt: [],
      lostPrevented: [],
      canvas: new WeakRef(this),
      gl: new WeakRef(ctx),
    }
    entries.push(entry)
    byCanvas.set(this, entry)
    // Bubbling listeners added first, so they run before the page's own and see the event as made.
    this.addEventListener('webglcontextlost', (e) => {
      entry.lostAt.push(now())
      // Read once the page's listeners ran: whether anyone asked for the context back.
      setTimeout(() => entry.lostPrevented.push(e.defaultPrevented), 0)
    })
    this.addEventListener('webglcontextrestored', () => { entry.restoredAt.push(now()) })
    return ctx
  }
  const view = (e) => {
    const canvas = e.canvas.deref()
    const gl = e.gl.deref()
    return {
      id: e.id,
      type: e.type,
      kind: e.kind,
      createdAt: e.createdAt,
      lostAt: e.lostAt.slice(),
      restoredAt: e.restoredAt.slice(),
      lostPrevented: e.lostPrevented.slice(),
      collected: !gl,
      contextLost: gl ? gl.isContextLost() : true,
      attached: !!(canvas && canvas.isConnected),
      inTerminal: !!(canvas && canvas.closest && canvas.closest('.xterm')),
      terminalId: (canvas && canvas.closest && canvas.closest('[data-terminal-id]') && canvas.closest('[data-terminal-id]').getAttribute('data-terminal-id')) || null,
    }
  }
  window.__webglRecord = {
    read: () => entries.map(view),
    /** Lose context id through WEBGL_lose_context; restore it after restoreAfterMs, or never when it is null. */
    lose: (id, restoreAfterMs) => {
      const e = entries[id]
      const gl = e && e.gl.deref()
      if (!gl) return false
      const ext = gl.getExtension('WEBGL_lose_context')
      if (!ext) return false
      ext.loseContext()
      if (typeof restoreAfterMs === 'number') setTimeout(() => { try { ext.restoreContext() } catch (err) { /* not lost any more */ } }, restoreAfterMs)
      return true
    },
    now,
  }
})()`

export interface RecordedContext {
  id: number
  type: string
  kind: 'probe' | 'map' | 'terminal' | 'other'
  createdAt: number
  lostAt: number[]
  restoredAt: number[]
  lostPrevented: boolean[]
  /** The page let the context go and the garbage collector took it. */
  collected: boolean
  contextLost: boolean
  attached: boolean
  inTerminal: boolean
  terminalId: string | null
}

/** Every WebGL context the page made, in the order it made them. */
export async function readContexts(page: Page): Promise<RecordedContext[]> {
  return page.evaluate(() => (window as unknown as { __webglRecord: { read: () => RecordedContext[] } }).__webglRecord.read())
}

/** Contexts that hold one of Chromium's slots: made, not lost, not collected. */
export function liveContexts(all: RecordedContext[]): RecordedContext[] {
  return all.filter((c) => !c.collected && !c.contextLost)
}

/** How many times the spoof answered the renderer query: above zero proves it was in the page. */
export async function spoofAnswers(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __webglSpoof?: { answers: number } }).__webglSpoof?.answers ?? -1)
}

/** Lose a recorded context with WEBGL_lose_context; restore it after restoreAfterMs, or never (null). */
export async function loseContext(page: Page, id: number, restoreAfterMs: number | null): Promise<boolean> {
  return page.evaluate(
    ([i, ms]) => (window as unknown as { __webglRecord: { lose: (id: number, ms: number | null) => boolean } }).__webglRecord.lose(i as number, ms as number | null),
    [id, restoreAfterMs] as const,
  )
}

/** The page's clock, the one the record's times are on. */
export async function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now())
}
