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
  const state = { answers: 0, probeWorkers: 0 }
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
  // The app asks the hardware question in a worker (src/renderer/src/lib/webglProbe.worker.ts, BUILDFLAKE/OPENHANG),
  // where this page's prototypes do not reach. The spoof answers for that worker at once, with the reply a GPU that
  // is not busy would give (a WebGL2 context named SPOOF_RENDERER), and the real worker's own reply is not passed on.
  // On a loaded runner the real worker took over the app's HARDWARE_WEBGL_DEADLINE_MS (3 s) in 104 of 120 spoofed launches
  // (diag 47865773973), and the app then keeps 'none' for the generation (FR-3), so every pane stayed on the DOM.
  // The constructor is still counted (one probe worker per page); a launch with no spoof keeps the real worker.
  const Base = window.Worker
  if (!Base) return
  window.Worker = class extends Base {
    constructor(url, options) {
      super(url, options)
      if (!/webglProbe/i.test(String(url))) return
      state.probeWorkers++
      let onmessage = null
      Object.defineProperty(this, 'onmessage', { configurable: true, get: () => onmessage, set: (fn) => { onmessage = fn } })
      // On a task of its own, after the app has set onmessage on the worker it just made.
      setTimeout(() => {
        state.answers++
        const data = { renderer: ${JSON.stringify(SPOOF_RENDERER)}, any: true }
        if (typeof onmessage === 'function') onmessage.call(this, new MessageEvent('message', { data }))
      }, 0)
    }
  }
})()`

/**
 * OF-34: the GPU spoof, answered LATE. The same renderer name as GPU_SPOOF_SCRIPT (getParameter on the page, and the
 * probe worker's reply), but the probe worker's reply is held back until window.__webglLate.release(): a GPU that
 * answers after the app's HARDWARE_WEBGL_DEADLINE_MS, as a held launch's does. The real worker's reply is never passed
 * on. A probe worker made after the release (a later generation) is answered at once, as GPU_SPOOF_SCRIPT answers.
 * It keeps its counts in window.__webglSpoof too, so spoofAnswers and probeWorkers read it as they read the spoof.
 */
export const GPU_SPOOF_LATE_SCRIPT = `(() => {
  if (window.__webglSpoof) return
  const state = { answers: 0, probeWorkers: 0 }
  window.__webglSpoof = state
  const late = { held: 0, delivered: 0, released: false }
  const waiting = []
  late.release = () => {
    late.released = true
    for (const go of waiting.splice(0)) go()
  }
  window.__webglLate = late
  const UNMASKED_RENDERER = 0x9246
  for (const proto of [window.WebGLRenderingContext && WebGLRenderingContext.prototype, window.WebGL2RenderingContext && WebGL2RenderingContext.prototype]) {
    if (!proto) continue
    const original = proto.getParameter
    proto.getParameter = function (name) {
      if (name === UNMASKED_RENDERER) { state.answers++; return ${JSON.stringify(SPOOF_RENDERER)} }
      return original.call(this, name)
    }
  }
  const Base = window.Worker
  if (!Base) return
  window.Worker = class extends Base {
    constructor(url, options) {
      super(url, options)
      if (!/webglProbe/i.test(String(url))) return
      state.probeWorkers++
      let onmessage = null
      Object.defineProperty(this, 'onmessage', { configurable: true, get: () => onmessage, set: (fn) => { onmessage = fn } })
      const deliver = () => {
        state.answers++
        late.delivered++
        const data = { renderer: ${JSON.stringify(SPOOF_RENDERER)}, any: true }
        if (typeof onmessage === 'function') onmessage.call(this, new MessageEvent('message', { data }))
      }
      if (late.released) { setTimeout(deliver, 0); return }
      late.held++
      waiting.push(deliver)
    }
  }
})()`

/** OF-34: answers the probe worker GPU_SPOOF_LATE_SCRIPT holds (and any made later, at once). */
export async function releaseLateAnswer(page: Page): Promise<{ held: number; delivered: number }> {
  return page.evaluate(() => {
    const late = (window as unknown as { __webglLate: { held: number; delivered: number; release(): void } }).__webglLate
    late.release()
    return { held: late.held, delivered: late.delivered }
  })
}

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
  const byGl = new WeakMap()
  // The page's own losses (WEBGL_lose_context.loseContext, which the probes, three's forceContextLoss and the app
  // call), counted per context: a lost event beyond them is one Chromium caused (an eviction past its limit).
  const patched = new WeakSet()
  for (const proto of [window.WebGLRenderingContext && WebGLRenderingContext.prototype, window.WebGL2RenderingContext && WebGL2RenderingContext.prototype]) {
    if (!proto) continue
    const getExtension = proto.getExtension
    proto.getExtension = function (name) {
      const ext = getExtension.call(this, name)
      if (ext && name === 'WEBGL_lose_context' && !patched.has(ext)) {
        patched.add(ext)
        const gl = this
        const lose = ext.loseContext
        ext.loseContext = function () {
          const e = byGl.get(gl)
          if (e && !gl.isContextLost()) e.pageLost++
          return lose.call(this)
        }
      }
      return ext
    }
  }
  // OF-34 frame log: every draw call that puts something on a context's canvas while the canvas is in the document
  // (a count above zero, and an instance count above zero for the instanced ones), per context.
  for (const proto of [window.WebGLRenderingContext && WebGLRenderingContext.prototype, window.WebGL2RenderingContext && WebGL2RenderingContext.prototype]) {
    if (!proto) continue
    for (const [name, countAt, instancesAt] of [['drawArrays', 2, -1], ['drawElements', 1, -1], ['drawArraysInstanced', 2, 3], ['drawElementsInstanced', 1, 4]]) {
      const fn = proto[name]
      if (typeof fn !== 'function') continue
      proto[name] = function () {
        const e = byGl.get(this)
        if (e && arguments[countAt] > 0 && (instancesAt < 0 || arguments[instancesAt] > 0) && this.canvas && this.canvas.isConnected) e.shownDraws++
        return fn.apply(this, arguments)
      }
    }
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
      pageLost: 0,
      shownDraws: 0,
      canvas: new WeakRef(this),
      gl: new WeakRef(ctx),
    }
    entries.push(entry)
    byCanvas.set(this, entry)
    byGl.set(ctx, entry)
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
      pageLost: e.pageLost,
      evicted: Math.max(0, e.lostAt.length - e.pageLost),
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
    /** The terminal ids whose pane holds an attached canvas with a live WebGL context. */
    glPanes: () => {
      const ids = new Set()
      for (const e of entries) {
        const canvas = e.canvas.deref()
        const gl = e.gl.deref()
        if (!canvas || !gl || !canvas.isConnected || gl.isContextLost()) continue
        const pane = canvas.closest && canvas.closest('[data-terminal-id]')
        if (pane) ids.add(pane.getAttribute('data-terminal-id'))
      }
      return Array.from(ids)
    },
    /**
     * Counts, for each terminal id, the frames in which its pane showed nothing: no live WebGL canvas in it and no DOM
     * row with text. Checked once a frame AFTER every requestAnimationFrame callback of that frame (xterm paints in
     * one) and before the paint: a ResizeObserver's callbacks run between layout and paint, and a 1px probe that
     * changes width every frame makes it fire every frame.
     */
    watchBlank: (ids) => {
      const state = { frames: 0, blank: {}, running: true }
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:-10px;top:0;width:1px;height:1px;pointer-events:none;'
      document.body.appendChild(probe)
      const check = () => {
        state.frames++
        const gl = new Set(window.__webglRecord.glPanes())
        for (const id of ids) {
          const pane = document.querySelector('[data-terminal-id="' + id + '"]')
          if (!pane) continue
          const rows = pane.querySelector('.xterm-rows')
          const domDrawn = !!rows && rows.textContent.trim().length > 0
          if (!gl.has(id) && !domDrawn) state.blank[id] = (state.blank[id] || 0) + 1
        }
      }
      const ro = new ResizeObserver(() => { if (state.running) check() })
      ro.observe(probe)
      let w = 1
      const tick = () => { if (!state.running) return; w = w === 1 ? 2 : 1; probe.style.width = w + 'px'; requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
      window.__webglBlankWatch = { state, stop: () => { state.running = false; ro.disconnect(); probe.remove(); return { frames: state.frames, blank: state.blank } } }
      return true
    },
    /**
     * OF-34 frame log of one pane, test-only: what each frame shows, checked once a frame after every
     * requestAnimationFrame callback and before the paint (the same ResizeObserver probe as watchBlank):
     *   'gl'    its canvas is attached with a live context that has drawn while in the document;
     *   'text'  no live canvas in it, and a DOM row with text;
     *   'blank' anything else: nothing drawn, or a canvas attached and not drawn yet (it covers the DOM rows).
     * Kept as runs of [first frame's time, state, frames].
     */
    watchFrames: (id) => {
      const log = { runs: [], frames: 0, running: true }
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:-12px;top:0;width:1px;height:1px;pointer-events:none;'
      document.body.appendChild(probe)
      const stateOf = () => {
        const pane = document.querySelector('[data-terminal-id="' + id + '"]')
        if (!pane) return 'blank'
        let live = false
        let drawn = false
        for (const e of entries) {
          const canvas = e.canvas.deref()
          const gl = e.gl.deref()
          if (!canvas || !gl || !canvas.isConnected || gl.isContextLost() || !pane.contains(canvas)) continue
          live = true
          if (e.shownDraws > 0) drawn = true
        }
        if (live) return drawn ? 'gl' : 'blank'
        const rows = pane.querySelector('.xterm-rows')
        return rows && rows.textContent.trim().length > 0 ? 'text' : 'blank'
      }
      const check = () => {
        log.frames++
        const st = stateOf()
        const last = log.runs[log.runs.length - 1]
        if (last && last[1] === st) last[2]++
        else log.runs.push([now(), st, 1])
      }
      const ro = new ResizeObserver(() => { if (log.running) check() })
      ro.observe(probe)
      let w = 1
      const tick = () => { if (!log.running) return; w = w === 1 ? 2 : 1; probe.style.width = w + 'px'; requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
      window.__webglFrameLog = { stop: () => { log.running = false; ro.disconnect(); probe.remove(); return { frames: log.frames, runs: log.runs } } }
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
  /** Losses the page asked for (WEBGL_lose_context.loseContext). */
  pageLost: number
  /** Losses the page did not ask for: Chromium's own, past its limit. */
  evicted: number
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

/** How many hardware probe workers the page started (each makes one context, on an OffscreenCanvas). */
export async function probeWorkers(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __webglSpoof?: { probeWorkers: number } }).__webglSpoof?.probeWorkers ?? -1)
}

/** Lose a recorded context with WEBGL_lose_context; restore it after restoreAfterMs, or never (null). */
export async function loseContext(page: Page, id: number, restoreAfterMs: number | null): Promise<boolean> {
  return page.evaluate(
    ([i, ms]) => (window as unknown as { __webglRecord: { lose: (id: number, ms: number | null) => boolean } }).__webglRecord.lose(i as number, ms as number | null),
    [id, restoreAfterMs] as const,
  )
}

/** The terminal ids whose pane holds an attached canvas with a live WebGL context. */
export async function glPanes(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __webglRecord: { glPanes: () => string[] } }).__webglRecord.glPanes())
}

/** Starts counting blank frames of these terminal panes (see watchBlank in CONTEXT_RECORD_SCRIPT). */
export async function startBlankWatch(page: Page, ids: string[]): Promise<void> {
  await page.evaluate((list) => (window as unknown as { __webglRecord: { watchBlank: (ids: string[]) => boolean } }).__webglRecord.watchBlank(list), ids)
}

/** Stops the watch: how many frames it checked, and the blank frames of each pane that had any. */
export async function stopBlankWatch(page: Page): Promise<{ frames: number; blank: Record<string, number> }> {
  return page.evaluate(() => (window as unknown as { __webglBlankWatch: { stop: () => { frames: number; blank: Record<string, number> } } }).__webglBlankWatch.stop())
}

/** One run of frames in the frame log: when its first frame was checked (page clock), what they showed, how many. */
export type FrameRun = [number, 'gl' | 'text' | 'blank', number]

/** Starts the OF-34 frame log of one pane (see watchFrames in CONTEXT_RECORD_SCRIPT). */
export async function startFrameLog(page: Page, id: string): Promise<void> {
  await page.evaluate((tid) => (window as unknown as { __webglRecord: { watchFrames: (id: string) => boolean } }).__webglRecord.watchFrames(tid), id)
}

/** Stops the frame log: how many frames it checked, and their runs. */
export async function stopFrameLog(page: Page): Promise<{ frames: number; runs: FrameRun[] }> {
  return page.evaluate(() => (window as unknown as { __webglFrameLog: { stop: () => { frames: number; runs: FrameRun[] } } }).__webglFrameLog.stop())
}

/** Whether a frame log covers a swap: frames of text, then (with no blank between) frames on the canvas. */
export function frameLogCoversSwap(runs: FrameRun[]): boolean {
  const i = runs.findIndex((r) => r[1] === 'text')
  return i >= 0 && runs.slice(i + 1).some((r) => r[1] === 'gl')
}

/** The page's clock, the one the record's times are on. */
export async function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now())
}
