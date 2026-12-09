// Who gets a GPU context, when there are more WebGL users than the GPU will allow.
//
// Chromium allows 16 active WebGL contexts per page (content/renderer/webgraphicscontext3d_provider_impl.cc in
// Chromium 150, Electron 43). The 17th to become active makes Chromium lose the least recently flushed one, with no
// exception and no warning, and nothing brings it back on any schedule. Every terminal pane drawing with xterm's
// WebGL addon holds one, and so does the 3D map while it is open. So this one ledger counts them all (members), and
// keeps what they hold at or under HARD_WEBGL_CONTEXTS, four short of Chromium's 16: the margin covers a probe
// context made for a moment, a context being replaced, and anything on the page that is not ours.
//
// The policy is deliberately NOT "only the visible pane gets a context". Creating a context costs real milliseconds,
// so releasing on every Alt+1..9 would trade a rare blank terminal for constant tab-switch jank, and a hidden pane
// that still holds its context costs nothing while there are slots to spare. Instead:
//   1. Visible members hold one, up to HARD_WEBGL_CONTEXTS, in rank order: a pinned member (the map), then the
//      focused pane, then the ones already holding (so output never moves a context from pane to pane), then the
//      rest; within each group, the one used most recently first. A visible pane past the cap stays on xterm's DOM
//      renderer from the start: it never takes a context only for Chromium to evict one.
//   2. Room left under MAX_WEBGL_CONTEXTS goes to hidden panes you have looked at, newest first.
//   3. Focusing a pane on the DOM renderer gives it a context and takes one from the visible holder used longest
//      ago, which goes to the DOM renderer in the same task (no blank frame: xterm swaps renderers synchronously).
// A member's release MUST free its context synchronously (WEBGL_lose_context.loseContext, three's forceContextLoss):
// a context only dropped stays active in Chromium until garbage collection, and fills the slot the ledger freed.
// A member whose context is lost tells the ledger (lost()), which stops counting it and offers it a new one after
// a backoff.

/** Chromium's limit of active WebGL contexts per page (desktop). */
export const CHROMIUM_WEBGL_CONTEXTS = 16

/** The most contexts the ledger's members hold at once: Chromium's 16, less a margin of 4. */
export const HARD_WEBGL_CONTEXTS = 12

/**
 * How many contexts hidden panes may keep warm, counting the visible ones: room under it goes to the hidden panes
 * looked at most recently. Visible members may go past it, up to HARD_WEBGL_CONTEXTS.
 */
export const MAX_WEBGL_CONTEXTS = 8

/** After a lost context, a member is offered a new one after each of these waits; after the last, on its next showing. */
export const LOST_BACKOFF_MS: readonly number[] = [1000, 2000, 4000]

/** 'pinned' (the open map) holds before every other visible member. */
export type WebglRank = 'normal' | 'pinned'

export interface WebglMember {
  /** Make a NEW context and draw with it. May throw: a driver is free to refuse, and the member is asked again later. */
  acquire: () => void
  /** Give the context back, freed before this returns (loseContext), not left for garbage collection. */
  release: () => void
  rank?: WebglRank
}

/** Kept for the terminal panes' callers: a pane is a member of normal rank. */
export type WebglPane = WebglMember

export interface WebglHandle {
  /** The member is on screen, or not. Drives every acquire and release. */
  setVisible: (visible: boolean) => void
  /** The member was used (a key typed into it): it counts as used most recently. Never moves a context by itself. */
  touch: () => void
  /** The member's context was lost (it has already stopped drawing with it): the ledger stops counting it. */
  lost: () => void
  /** Leave the ledger, releasing the context first if the member holds one. */
  unregister: () => void
}

interface Entry {
  id: string
  member: WebglMember
  visible: boolean
  held: boolean
  /** When the member was last shown, hidden, focused or used; higher is more recent. 0: never shown. */
  seq: number
  /** Losses since the member was last shown or focused: picks the next backoff. */
  losses: number
  /** A backoff after a loss is running: the member is offered nothing until it ends. */
  waiting: ReturnType<typeof setTimeout> | null
}

const members = new Map<string, Entry>()
let clock = 0
let focused: string | null = null

/** Drop all bookkeeping and release every context. Exported for test isolation only. */
export function resetWebglBudget(): void {
  for (const entry of members.values()) {
    if (entry.waiting) clearTimeout(entry.waiting)
    if (entry.held) {
      try { entry.member.release() } catch { /* going away regardless */ }
      entry.held = false
    }
  }
  members.clear()
  clock = 0
  focused = null
}

/** A member may be offered a context: no backoff running, and not given up on until its next showing. */
function offerable(e: Entry): boolean {
  return e.waiting === null && e.losses <= LOST_BACKOFF_MS.length
}

/** Visible members in the order they hold: pinned, focused, holding, the rest; most recently used first in each. */
function rankOf(e: Entry): number {
  if (e.member.rank === 'pinned') return 0
  if (e.id === focused) return 1
  return e.held ? 2 : 3
}

function rebalance(): void {
  const entries = [...members.values()]
  const visible = entries.filter(e => e.visible && offerable(e)).sort((a, b) => rankOf(a) - rankOf(b) || b.seq - a.seq)
  const retained = new Set<Entry>(visible.slice(0, HARD_WEBGL_CONTEXTS))

  // Hidden panes keep warm only in the room the visible ones leave under the soft budget, and only a context they
  // still hold: a hidden member never ACQUIRES (not when a slot opens, not when its loss backoff ends); it gets one
  // when it is shown. A terminal never shown (a background agent, a session restored at launch) holds nothing, so
  // twenty of them starting up cannot fill the budget before you have seen one.
  const slots = MAX_WEBGL_CONTEXTS - retained.size
  if (slots > 0) {
    const warm = entries.filter(e => !e.visible && e.held).sort((a, b) => b.seq - a.seq)
    for (const e of warm.slice(0, slots)) retained.add(e)
  }

  // Release before acquiring, so the context freed this pass is free when the next member asks the driver for one.
  for (const e of entries) {
    if (e.held && !retained.has(e)) {
      e.held = false
      try { e.member.release() } catch { /* already gone: nothing to recover */ }
    }
  }
  for (const e of entries) {
    if (!e.held && retained.has(e)) {
      // A driver that refuses leaves `held` false, so this member is asked again next time round rather than being
      // recorded as owning a context it never got.
      try { e.member.acquire(); e.held = true } catch { /* no context available */ }
    }
  }
}

function retry(e: Entry): void {
  if (e.waiting) { clearTimeout(e.waiting); e.waiting = null }
  e.losses = 0
}

/**
 * Put a member under the ledger. Registering does NOT grant a context: the member gets one when it is first shown.
 * A second registration under the same id replaces the first, whose handle then does nothing.
 */
export function registerWebglMember(id: string, member: WebglMember): WebglHandle {
  const old = members.get(id)
  if (old) {
    if (old.waiting) clearTimeout(old.waiting)
    if (old.held) { old.held = false; try { old.member.release() } catch { /* replaced anyway */ } }
  }
  const entry: Entry = { id, member, visible: false, held: false, seq: 0, losses: 0, waiting: null }
  members.set(id, entry)
  const live = (): boolean => members.get(id) === entry
  return {
    setVisible: (visible) => {
      if (!live()) return
      // Stamped on the way OUT of visible as well as in, so "least recently visible" means the pane you left longest
      // ago rather than the one you opened earliest.
      if (visible || entry.visible) entry.seq = ++clock
      if (visible && !entry.visible) retry(entry)
      entry.visible = visible
      rebalance()
    },
    touch: () => {
      if (!live()) return
      entry.seq = ++clock
    },
    lost: () => {
      if (!live()) return
      entry.held = false
      if (entry.waiting) clearTimeout(entry.waiting)
      entry.waiting = null
      const wait = LOST_BACKOFF_MS[entry.losses]
      entry.losses++
      if (wait !== undefined) {
        // No live() check: every path that drops or replaces this entry clears this timer first, so it fires only live.
        entry.waiting = setTimeout(() => {
          entry.waiting = null
          rebalance()
        }, wait)
      }
      rebalance()
    },
    unregister: () => {
      if (!live()) return
      if (entry.waiting) clearTimeout(entry.waiting)
      entry.waiting = null
      members.delete(id)
      if (entry.held) {
        entry.held = false
        try { entry.member.release() } catch { /* tearing down anyway */ }
      }
      rebalance()
    },
  }
}

/** The focused terminal (null: none). It holds before every visible member but a pinned one. */
export function setWebglFocus(id: string | null): void {
  focused = id
  const entry = id === null ? undefined : members.get(id)
  if (entry) {
    entry.seq = ++clock
    retry(entry)
  }
  rebalance()
}

/** The ids of the members holding a context now (the e2e budget probe reads it). */
export function webglHeld(): string[] {
  return [...members.values()].filter(e => e.held).map(e => e.id)
}

/**
 * Keeps a context abandoned while lost from coming back to life off the page: Chromium restores an evicted context
 * when a slot frees up, and a context restored on a canvas no one draws on holds a slot for nothing. The context is
 * lost again as soon as it is restored. Never makes a context: the canvas already has one.
 */
export function loseOnRestore(canvas: HTMLCanvasElement): void {
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
    } catch { /* nothing to free */ }
  })
}

// ---- the terminal panes' original calls, kept as aliases ----

const paneHandles = new Map<string, WebglHandle>()

/**
 * Put a pane under the budget's control. Registering does NOT grant a context: the pane gets one when it first
 * reports itself visible. Returns an unregister function.
 */
export function registerWebglPane(id: string, pane: WebglPane): () => void {
  const handle = registerWebglMember(id, pane)
  paneHandles.set(id, handle)
  return () => {
    if (paneHandles.get(id) === handle) paneHandles.delete(id)
    handle.unregister()
  }
}

/** Report whether a pane is on screen. Drives every acquire and release. */
export function setWebglPaneVisible(id: string, visible: boolean): void {
  paneHandles.get(id)?.setVisible(visible)
}

/** Tell the budget a pane's context was lost (the pane has already stopped drawing with it). */
export function webglPaneLost(id: string): void {
  paneHandles.get(id)?.lost()
}

/** A key typed into a pane: it counts as used most recently. */
export function touchWebglPane(id: string): void {
  paneHandles.get(id)?.touch()
}
