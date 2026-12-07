import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  registerWebglPane,
  registerWebglMember,
  setWebglPaneVisible,
  setWebglFocus,
  webglPaneLost,
  touchWebglPane,
  webglHeld,
  loseOnRestore,
  resetWebglBudget,
  MAX_WEBGL_CONTEXTS,
  HARD_WEBGL_CONTEXTS,
  CHROMIUM_WEBGL_CONTEXTS,
  LOST_BACKOFF_MS,
} from '../../src/renderer/src/lib/webglBudget'

/**
 * A stand-in for one TerminalPane's GPU renderer.
 *
 * `held` is the assertion target throughout: the budget's whole job is deciding which
 * panes own a live WebGL context at any moment, and a pane that is told to acquire twice
 * or release twice would leak or double-dispose a real addon.
 */
function fakePane() {
  const p = {
    held: false,
    acquires: 0,
    releases: 0,
    acquire: () => { p.held = true; p.acquires++ },
    release: () => { p.held = false; p.releases++ },
  }
  return p
}

const heldCount = (panes: ReturnType<typeof fakePane>[]) => panes.filter(p => p.held).length

beforeEach(() => {
  resetWebglBudget()
})

describe('WebGL context budget', () => {
  // The bug this exists for. TabView mounts EVERY non-hidden terminal at once, and each
  // pane used to take a WebGL context at mount and hold it until the terminal closed.
  // Chromium allows only ~16 live contexts per process and silently evicts the oldest
  // when you ask for more — no exception, no console warning. So opening a 17th terminal
  // quietly stopped the first one from painting, and the only symptom was a terminal that
  // had gone blank for no visible reason.
  it('never holds more contexts than the budget allows', () => {
    const panes = Array.from({ length: MAX_WEBGL_CONTEXTS + 5 }, () => fakePane())
    panes.forEach((p, i) => {
      registerWebglPane(`t${i}`, p)
      setWebglPaneVisible(`t${i}`, true)
      setWebglPaneVisible(`t${i}`, false)
    })
    expect(heldCount(panes)).toBeLessThanOrEqual(MAX_WEBGL_CONTEXTS)
  })

  // Retention is for panes you have actually looked at. A terminal that has never been
  // on screen — a background agent, a session restored on launch — must cost nothing:
  // twenty of those at startup would otherwise fill the whole budget speculatively and
  // evict each other before you ever saw one.
  it('gives nothing to a pane that has never been visible', () => {
    const panes = Array.from({ length: 3 }, () => fakePane())
    panes.forEach((p, i) => {
      registerWebglPane(`bg${i}`, p)
      setWebglPaneVisible(`bg${i}`, false)
    })
    expect(heldCount(panes)).toBe(0)
  })

  it('gives a pane a context as soon as it becomes visible', () => {
    const p = fakePane()
    registerWebglPane('t1', p)
    expect(p.held).toBe(false)
    setWebglPaneVisible('t1', true)
    expect(p.held).toBe(true)
  })

  // Switching tabs must not thrash the GPU: creating a context costs real milliseconds,
  // so a pane you just left keeps its context until something else actually needs one.
  it('lets a hidden pane keep its context while there is room', () => {
    const a = fakePane()
    const b = fakePane()
    registerWebglPane('a', a)
    registerWebglPane('b', b)
    setWebglPaneVisible('a', true)
    setWebglPaneVisible('a', false)
    setWebglPaneVisible('b', true)

    expect(b.held).toBe(true)
    expect(a.held).toBe(true)
    expect(a.releases).toBe(0)
  })

  // Under pressure the pane you looked at longest ago is the one to give up, because it
  // is the one you are least likely to switch back to next.
  it('evicts the least recently visible pane first', () => {
    const panes: ReturnType<typeof fakePane>[] = []
    for (let i = 0; i < MAX_WEBGL_CONTEXTS; i++) {
      const p = fakePane()
      panes.push(p)
      registerWebglPane(`t${i}`, p)
      setWebglPaneVisible(`t${i}`, true)
      setWebglPaneVisible(`t${i}`, false)
    }
    expect(heldCount(panes)).toBe(MAX_WEBGL_CONTEXTS)

    const newcomer = fakePane()
    registerWebglPane('new', newcomer)
    setWebglPaneVisible('new', true)

    expect(newcomer.held).toBe(true)
    expect(panes[0].held).toBe(false)
    expect(panes[panes.length - 1].held).toBe(true)
  })

  // A visible pane is being looked at RIGHT NOW. Taking its context to give to a hidden
  // one would blank the only terminal on screen — the exact bug this module prevents.
  it('never evicts a visible pane to make room', () => {
    const visible: ReturnType<typeof fakePane>[] = []
    for (let i = 0; i < MAX_WEBGL_CONTEXTS; i++) {
      const p = fakePane()
      visible.push(p)
      registerWebglPane(`v${i}`, p)
      setWebglPaneVisible(`v${i}`, true)
    }
    const hidden = fakePane()
    registerWebglPane('h', hidden)
    setWebglPaneVisible('h', true)
    setWebglPaneVisible('h', false)

    expect(visible.every(p => p.held)).toBe(true)
  })

  // A hidden member never ACQUIRES (lead ruling, 2026-12-07): a slot that opens while it is hidden stays open.
  it('a hidden pane released for the visible ones does not take a slot back while hidden', () => {
    const h = fakePane()
    registerWebglPane('h', h)
    setWebglPaneVisible('h', true)
    setWebglPaneVisible('h', false)
    expect(h.held).toBe(true)
    const offs: Array<() => void> = []
    for (let i = 0; i < MAX_WEBGL_CONTEXTS; i++) {
      offs.push(registerWebglPane(`v${i}`, fakePane()))
      setWebglPaneVisible(`v${i}`, true)
    }
    expect(h.held).toBe(false)
    expect(h.releases).toBe(1)
    // A slot opens: one visible pane hides (and is released past the soft budget), another closes.
    setWebglPaneVisible('v0', false)
    offs[1]()
    expect(h.held).toBe(false)
    expect(h.acquires).toBe(1)
    // Shown again: a context at once.
    setWebglPaneVisible('h', true)
    expect(h.held).toBe(true)
    expect(h.acquires).toBe(2)
  })

  it('re-acquires a context when an evicted pane is looked at again', () => {
    const panes: ReturnType<typeof fakePane>[] = []
    for (let i = 0; i < MAX_WEBGL_CONTEXTS + 1; i++) {
      const p = fakePane()
      panes.push(p)
      registerWebglPane(`t${i}`, p)
      setWebglPaneVisible(`t${i}`, true)
      setWebglPaneVisible(`t${i}`, false)
    }
    expect(panes[0].held).toBe(false)

    setWebglPaneVisible('t0', true)
    expect(panes[0].held).toBe(true)
  })

  // Double-acquire on a live addon leaks a context; double-release throws inside xterm's
  // teardown. Both are silent in a browser, so they are pinned here instead.
  it('never tells a pane to acquire or release twice in a row', () => {
    const p = fakePane()
    registerWebglPane('t1', p)
    setWebglPaneVisible('t1', true)
    setWebglPaneVisible('t1', true)
    expect(p.acquires).toBe(1)

    setWebglPaneVisible('t1', false)
    setWebglPaneVisible('t1', false)
    expect(p.releases).toBe(0) // still within budget — nothing forced it out
  })

  it('releases the context when a pane unregisters, and frees the slot', () => {
    const panes: ReturnType<typeof fakePane>[] = []
    const offs: (() => void)[] = []
    for (let i = 0; i < MAX_WEBGL_CONTEXTS; i++) {
      const p = fakePane()
      panes.push(p)
      offs.push(registerWebglPane(`t${i}`, p))
      setWebglPaneVisible(`t${i}`, true)
      setWebglPaneVisible(`t${i}`, false)
    }

    offs[0]()
    expect(panes[0].held).toBe(false)

    // The freed slot is usable: a newcomer gets it without evicting anyone else.
    const newcomer = fakePane()
    registerWebglPane('new', newcomer)
    setWebglPaneVisible('new', true)
    expect(newcomer.held).toBe(true)
    expect(panes.slice(1).every(p => p.held)).toBe(true)
  })

  it('ignores visibility changes for a pane it has never heard of', () => {
    expect(() => setWebglPaneVisible('ghost', true)).not.toThrow()
  })

  // A pane whose acquire throws (a driver refusing a context) must not take the budget
  // down with it, and must not be recorded as holding something it does not have.
  it('survives a pane that cannot get a context', () => {
    const bad = { acquire: () => { throw new Error('no GL for you') }, release: () => {} }
    registerWebglPane('bad', bad)
    expect(() => setWebglPaneVisible('bad', true)).not.toThrow()

    const good = fakePane()
    registerWebglPane('good', good)
    setWebglPaneVisible('good', true)
    expect(good.held).toBe(true)
  })

  it('releases everything on reset', () => {
    const p = fakePane()
    registerWebglPane('t1', p)
    setWebglPaneVisible('t1', true)
    resetWebglBudget()
    expect(p.held).toBe(false)
  })
})

/** Registers n panes and shows them one after another, all staying on screen (a split layout). */
function showPanes(n: number, prefix = 'v') {
  const panes = Array.from({ length: n }, () => fakePane())
  panes.forEach((p, i) => { registerWebglPane(`${prefix}${i}`, p); setWebglPaneVisible(`${prefix}${i}`, true) })
  return panes
}

describe('WebGL context budget: the one ledger', () => {
  it('keeps a margin of 4 under the 16 contexts Chromium allows, and the warm budget under the cap', () => {
    expect(CHROMIUM_WEBGL_CONTEXTS).toBe(16)
    expect(HARD_WEBGL_CONTEXTS).toBe(12)
    expect(MAX_WEBGL_CONTEXTS).toBe(8)
    expect(LOST_BACKOFF_MS).toEqual([1000, 2000, 4000])
  })

  // 18 split panes on screen: every one past the cap stays on the DOM renderer from the start, rather than taking a
  // context only for Chromium to evict one of the others.
  it('gives visible panes contexts up to the hard cap, and no more', () => {
    const panes = showPanes(HARD_WEBGL_CONTEXTS + 6)
    expect(heldCount(panes)).toBe(HARD_WEBGL_CONTEXTS)
    expect(webglHeld()).toHaveLength(HARD_WEBGL_CONTEXTS)
    // The ones that got in first keep theirs: a newcomer never moves a context from pane to pane.
    expect(panes.slice(0, HARD_WEBGL_CONTEXTS).every(p => p.held)).toBe(true)
    expect(panes.slice(HARD_WEBGL_CONTEXTS).some(p => p.held || p.acquires > 0)).toBe(false)
  })

  it('lets visible panes past the warm budget, and keeps no hidden pane warm then', () => {
    const hidden = fakePane()
    registerWebglPane('h', hidden)
    setWebglPaneVisible('h', true)
    setWebglPaneVisible('h', false)
    expect(hidden.held).toBe(true)
    const panes = showPanes(MAX_WEBGL_CONTEXTS)
    expect(heldCount(panes)).toBe(MAX_WEBGL_CONTEXTS)
    expect(hidden.held).toBe(false)
    expect(hidden.releases).toBe(1)
  })

  it('counts the map, which holds before every pane, under the same cap', () => {
    const panes = showPanes(HARD_WEBGL_CONTEXTS)
    expect(heldCount(panes)).toBe(HARD_WEBGL_CONTEXTS)
    const map = fakePane()
    const handle = registerWebglMember('world-map', { acquire: map.acquire, release: map.release, rank: 'pinned' })
    handle.setVisible(true)
    expect(map.held).toBe(true)
    expect(heldCount(panes)).toBe(HARD_WEBGL_CONTEXTS - 1)
    // The pane used longest ago gives its context up.
    expect(panes[0].held).toBe(false)
    expect(panes[0].releases).toBe(1)
    expect(webglHeld()).toContain('world-map')
    expect(webglHeld()).toHaveLength(HARD_WEBGL_CONTEXTS)
    // The map leaves: the pane gets its context back.
    handle.unregister()
    expect(map.held).toBe(false)
    expect(heldCount(panes)).toBe(HARD_WEBGL_CONTEXTS)
  })

  it('focusing a pane on the DOM renderer swaps a context to it from the visible holder used longest ago', () => {
    const panes = showPanes(HARD_WEBGL_CONTEXTS + 1)
    const last = panes[HARD_WEBGL_CONTEXTS]
    expect(last.held).toBe(false)
    // The holder used longest ago is the first shown, unless something used it since: v0 is typed into.
    touchWebglPane('v0')
    setWebglFocus(`v${HARD_WEBGL_CONTEXTS}`)
    expect(last.held).toBe(true)
    expect(panes[0].held).toBe(true)
    expect(panes[1].held).toBe(false)
    expect(panes[1].releases).toBe(1)
    expect(heldCount(panes)).toBe(HARD_WEBGL_CONTEXTS)
    // Taking the focus away does not move a context back: the holders keep theirs.
    setWebglFocus(null)
    expect(last.held).toBe(true)
    expect(panes[1].held).toBe(false)
    expect(heldCount(panes)).toBe(HARD_WEBGL_CONTEXTS)
  })

  it('a touch only stamps: it never moves a context by itself', () => {
    const panes = showPanes(HARD_WEBGL_CONTEXTS + 1)
    touchWebglPane(`v${HARD_WEBGL_CONTEXTS}`)
    expect(panes[HARD_WEBGL_CONTEXTS].held).toBe(false)
    expect(heldCount(panes)).toBe(HARD_WEBGL_CONTEXTS)
    expect(() => touchWebglPane('ghost')).not.toThrow()
  })

  it('a focus on an id it does not know moves nothing', () => {
    const panes = showPanes(3)
    setWebglFocus('ghost')
    expect(heldCount(panes)).toBe(3)
    expect(panes.every(p => p.acquires === 1 && p.releases === 0)).toBe(true)
  })

  it('names the holders, and only them', () => {
    showPanes(2)
    registerWebglPane('never', fakePane())
    expect(webglHeld().sort()).toEqual(['v0', 'v1'])
  })

  it('a second registration under one id releases the first, whose handle then does nothing', () => {
    const a = fakePane()
    const first = registerWebglMember('x', a)
    first.setVisible(true)
    expect(a.held).toBe(true)
    const b = fakePane()
    const second = registerWebglMember('x', b)
    expect(a.held).toBe(false)
    expect(a.releases).toBe(1)
    first.setVisible(true)
    first.touch()
    first.lost()
    first.unregister()
    expect(b.acquires).toBe(0)
    second.setVisible(true)
    expect(b.held).toBe(true)
    expect(webglHeld()).toEqual(['x'])
  })

  it('a pane registered again under its id keeps the alias calls on the new one', () => {
    const a = fakePane()
    const offA = registerWebglPane('p', a)
    const b = fakePane()
    registerWebglPane('p', b)
    offA() // the old unregister must not take the new pane off the ledger
    setWebglPaneVisible('p', true)
    expect(b.held).toBe(true)
    expect(a.acquires).toBe(0)
  })

  it('a release that throws still frees the slot, on eviction and on unregister', () => {
    const bad = { acquires: 0, acquire() { bad.acquires++ }, release() { throw new Error('already gone') } }
    const handle = registerWebglMember('bad', bad)
    handle.setVisible(true)
    handle.setVisible(false)
    expect(webglHeld()).toEqual(['bad'])
    const panes = showPanes(MAX_WEBGL_CONTEXTS)
    expect(webglHeld()).not.toContain('bad')
    expect(heldCount(panes)).toBe(MAX_WEBGL_CONTEXTS)
    handle.setVisible(true)
    expect(webglHeld()).toContain('bad')
    expect(() => handle.unregister()).not.toThrow()
    expect(webglHeld()).not.toContain('bad')
  })
})

describe('WebGL context budget: a lost context', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('stops counting the loser at once, and gives its slot to the next pane in line', () => {
    const panes = showPanes(HARD_WEBGL_CONTEXTS + 1)
    expect(panes[HARD_WEBGL_CONTEXTS].held).toBe(false)
    panes[0].held = false // the pane has already stopped drawing with it
    webglPaneLost('v0')
    expect(webglHeld()).not.toContain('v0')
    expect(panes[HARD_WEBGL_CONTEXTS].held).toBe(true)
    expect(webglHeld()).toHaveLength(HARD_WEBGL_CONTEXTS)
    // A loss is not a release: the ledger never asks the pane to give back what it no longer has.
    expect(panes[0].releases).toBe(0)
  })

  it('offers the loser a new context after 1 s, then 2 s, then 4 s, then not until it is shown again', () => {
    const p = fakePane()
    registerWebglPane('t', p)
    setWebglPaneVisible('t', true)
    expect(p.acquires).toBe(1)
    for (const [i, wait] of LOST_BACKOFF_MS.entries()) {
      p.held = false
      webglPaneLost('t')
      expect(webglHeld()).toEqual([])
      vi.advanceTimersByTime(wait - 1)
      expect(p.acquires).toBe(i + 1)
      vi.advanceTimersByTime(1)
      expect(p.acquires).toBe(i + 2)
      expect(webglHeld()).toEqual(['t'])
    }
    p.held = false
    webglPaneLost('t')
    vi.advanceTimersByTime(60_000)
    expect(p.acquires).toBe(LOST_BACKOFF_MS.length + 1)
    expect(webglHeld()).toEqual([])
    // Shown again: offered at once, and the backoff starts over.
    setWebglPaneVisible('t', false)
    expect(webglHeld()).toEqual([])
    setWebglPaneVisible('t', true)
    expect(p.acquires).toBe(LOST_BACKOFF_MS.length + 2)
    p.held = false
    webglPaneLost('t')
    vi.advanceTimersByTime(LOST_BACKOFF_MS[0])
    expect(p.acquires).toBe(LOST_BACKOFF_MS.length + 3)
  })

  it('a focus ends the wait and offers a context at once', () => {
    const p = fakePane()
    registerWebglPane('t', p)
    setWebglPaneVisible('t', true)
    p.held = false
    webglPaneLost('t')
    expect(p.acquires).toBe(1)
    setWebglFocus('t')
    expect(p.acquires).toBe(2)
    vi.advanceTimersByTime(10_000)
    expect(p.acquires).toBe(2)
  })

  // A hidden member never ACQUIRES (lead ruling, 2026-12-07): it may only keep a context it holds. A context made for
  // a pane no one sees costs a slot and a GPU round trip for nothing, and with panes kept alive while hidden it is
  // the way a hidden pane takes a context from the next one shown.
  it('a hidden loser is offered nothing when its wait ends, and acquires when it is shown', () => {
    const p = fakePane()
    registerWebglPane('t', p)
    setWebglPaneVisible('t', true)
    setWebglPaneVisible('t', false)
    expect(p.held).toBe(true)
    p.held = false
    webglPaneLost('t')
    expect(webglHeld()).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(webglHeld()).toEqual([])
    expect(p.acquires).toBe(1)
    setWebglPaneVisible('t', true)
    expect(p.acquires).toBe(2)
    expect(webglHeld()).toEqual(['t'])
  })

  it('a pane that leaves during its wait is never offered anything', () => {
    const p = fakePane()
    const off = registerWebglPane('t', p)
    setWebglPaneVisible('t', true)
    p.held = false
    webglPaneLost('t')
    off()
    vi.advanceTimersByTime(60_000)
    expect(p.acquires).toBe(1)
    expect(p.releases).toBe(0)
  })

  it('a wait cleared by a reset or a second registration never fires', () => {
    const p = fakePane()
    registerWebglPane('t', p)
    setWebglPaneVisible('t', true)
    p.held = false
    webglPaneLost('t')
    resetWebglBudget()
    vi.advanceTimersByTime(60_000)
    expect(p.acquires).toBe(1)

    const q = fakePane()
    const h = registerWebglMember('u', q)
    h.setVisible(true)
    q.held = false
    h.lost()
    h.lost() // a second report during the wait starts the next, longer wait instead
    vi.advanceTimersByTime(LOST_BACKOFF_MS[0])
    expect(q.acquires).toBe(1)
    vi.advanceTimersByTime(LOST_BACKOFF_MS[1] - LOST_BACKOFF_MS[0])
    expect(q.acquires).toBe(2)
    q.held = false
    h.lost()
    const r = fakePane()
    registerWebglMember('u', r)
    vi.advanceTimersByTime(60_000)
    expect(q.acquires).toBe(2)
    expect(r.acquires).toBe(0)
  })

  it('ignores a loss for a pane it has never heard of', () => {
    expect(() => webglPaneLost('ghost')).not.toThrow()
  })
})

describe('loseOnRestore', () => {
  function fakeCanvas(kind: 'webgl2' | 'webgl' | 'none', throws = false) {
    const listeners: Record<string, (() => void)[]> = {}
    const ext = { loseContext: vi.fn() }
    const gl = { getExtension: vi.fn(() => ext) }
    const canvas = {
      addEventListener: (t: string, f: () => void) => { (listeners[t] ??= []).push(f) },
      getContext: vi.fn((type: string) => {
        if (throws) throw new Error('gone')
        return type === kind ? gl : null
      }),
      fire: (t: string) => { for (const f of listeners[t] ?? []) f() },
    }
    return { canvas, ext, gl }
  }

  it('makes nothing until the context comes back, then loses it again', () => {
    const { canvas, ext, gl } = fakeCanvas('webgl2')
    loseOnRestore(canvas as unknown as HTMLCanvasElement)
    expect(canvas.getContext).not.toHaveBeenCalled()
    canvas.fire('webglcontextlost')
    expect(ext.loseContext).not.toHaveBeenCalled()
    canvas.fire('webglcontextrestored')
    expect(gl.getExtension).toHaveBeenCalledWith('WEBGL_lose_context')
    expect(ext.loseContext).toHaveBeenCalledTimes(1)
  })

  it('finds a WebGL 1 context too, and survives a canvas with none or one that throws', () => {
    const one = fakeCanvas('webgl')
    loseOnRestore(one.canvas as unknown as HTMLCanvasElement)
    one.canvas.fire('webglcontextrestored')
    expect(one.ext.loseContext).toHaveBeenCalledTimes(1)
    const none = fakeCanvas('none')
    loseOnRestore(none.canvas as unknown as HTMLCanvasElement)
    expect(() => none.canvas.fire('webglcontextrestored')).not.toThrow()
    const bad = fakeCanvas('webgl2', true)
    loseOnRestore(bad.canvas as unknown as HTMLCanvasElement)
    expect(() => bad.canvas.fire('webglcontextrestored')).not.toThrow()
  })
})
