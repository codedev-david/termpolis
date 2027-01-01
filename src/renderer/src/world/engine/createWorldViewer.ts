// The Lumopolis viewer: wires a WorldDoc to the scene model, the Three.js drawing layer, the
// focus rules, the action queue and the inspector cards. Without WebGL it shows the 2D list
// (fallback2d.ts) instead, and clicks on that list still raise select events.
// Excluded from the coverage gate (its WebGL path needs a GPU): tests/renderer/world/createWorldViewer.test.ts
// pins the 2D path in jsdom, and e2e/world-engine.spec.ts covers the WebGL path.
import { diffSummary, diffWorlds, riseIds, sameParts } from '../../../../shared/world/diff'
import { edgeSummary } from '../../../../shared/world/edgeText'
import type { WorldMark } from '../../../../shared/world/marks'
import type { Bottleneck, WorldAction, WorldDoc } from '../../../../shared/world/types'
import { BOTTLENECK_PREFIX } from '../../../../shared/world/cardFacts'
import { ACTION_GAP_MS, createActionQueue } from './actionQueue'
import { focusHolds } from './batching'
import { layoutDragging, onLayoutDragEnd } from './layoutDrag'
import { createChangeToast } from './changeToast'
import { bottleneckCard, buildingCard, edgeCard, escapeHtml, techCard, usesTech, type TourStop } from './cards'
import { renderFallback } from './fallback2d'
import { neighbours } from './interaction'
import { buildSceneModel, DEFAULT_LAYERS, type LayerState } from './sceneModel'
import type { SlabSignals } from './slabSignals'
import { createThreeRenderer, type Coverage, type GestureMove, type LineReach, type LoopState, type MotionState, type PerfWindow, type PresentedFrame, type RenderFocus, type RenderPick, type RendererPerf, type SceneText, type ThreeRenderer, type WakeNote } from './threeRenderer'
import { frameStats } from './frameSampler'
import { createGovernor, type Governor } from './qualityGovernor'
import type { TierName } from './tierBudget'
import { DEFAULT_THEME, normalizeTheme, THEMES, type ThemeName, type SlabBlend, PALETTES } from './themes'
import { loseOnRestore, registerWebglMember, type WebglHandle } from '../../lib/webglBudget'
import type { Rect, ZoomTier } from './viewMath'
import { createTypingHold } from './typingHold'

/** `bottleneck`: the id is a finding's (WorldDoc.bottlenecks), never a part's. */
export type SelectionKind = 'building' | 'edge' | 'district' | 'tech' | 'bottleneck'
export interface WorldSelection { kind: SelectionKind; id: string }

export type { GestureMove }

/** Where the camera stands and what it looks at: a bookmark keeps this. */
export interface CameraState { pos: [number, number, number]; target: [number, number, number] }

export interface WorldViewer {
  /**
   * Draws a world. With animateFrom (the previous world of the same project) the parts that changed
   * rise, pulse or fade (not with reduced motion) and a toast such as "+3 parts, 2 changed" shows.
   * In 3D the world is built off the scene in slices first, so the window is never held for the whole city: a newer
   * world of the project shows, all at once, when it is built; another project's, or the first, leaves the view empty
   * until then. An action asked for before that waits for it, as a camera to go to does while the view is empty; a
   * point, a pick or the camera read from an empty view has it drawn at once.
   */
  load(doc: WorldDoc, opts?: WorldLoadOptions): void
  /** Whether a world given to load() is still being built, or waits for one that is. */
  loading?(): boolean
  setLayers(l: Partial<LayerState>): void
  /** A saved older name (`neon`) loads as its new one (Holotable); an unknown name is ignored. */
  setTheme(t: ThemeName | 'neon'): void
  /**
   * Pixels on the right the legend covers now; the overview is fitted to the rest. Ignored without WebGL.
   * `from`: the view width from which that strip is kept clear (by default three times the strip).
   */
  setRightReserve(px: number, from?: number): void
  /** Pixels at the bottom the ask bar covers now; the overview is fitted above it. Ignored without WebGL. */
  setBottomReserve(px: number): void
  /**
   * The open card's box from the view's top left corner (width and height, gaps included; 0, 0 with
   * no card): a focus, a line's close-up or a tour step is framed around it. Ignored without WebGL.
   */
  setCardReserve(w: number, h: number): void
  /**
   * The panels drawn over the view (legend, ask bar, card, toolbar, notices): no map label is drawn
   * under one or cut off at the view's edge. Their boxes are measured again as they change size; call
   * it again when the set changes. Ignored without WebGL.
   */
  setPanels(els: readonly HTMLElement[]): void
  /** How many times their base size the map's labels are drawn: 1, more on a big screen (uiScale). Ignored without WebGL. */
  setLabelScale(s: number): void
  /** The signs over parts and lines in trouble, worst first; they stay through a load. Ignored without WebGL. */
  setMarks(marks: readonly WorldMark[]): void
  /** Once the newest world given is drawn, flies out to all of it, unless a part is open: for parts that came outside the view. Ignored without WebGL. */
  showAll(): void
  /** Runs one action now: camera flight, highlight, flow pulse, card open, tour, proposal reveal or reset. */
  apply(a: WorldAction): Promise<void>
  play(actions: WorldAction[]): Promise<void>
  /**
   * Stops what is playing: the rest of a play or tour, a pulse, and a camera flight under way (stopped where the
   * camera is). The promises of apply() and play() settle at once.
   */
  cancelActions(): void
  on(ev: 'select', cb: (sel: WorldSelection | null) => void): () => void
  on(ev: 'hover', cb: (id: string | null) => void): () => void
  /** What became of the 3D map's graphics, as onGraphics: for a host that did not make the viewer (the exported page). */
  on(ev: 'graphics', cb: (state: WorldGraphics) => void): () => void
  getSelection(): string[]
  /** Ids of the buildings, externals and edges currently in view. */
  cameraRegion(): string[]
  /** Where a click picks a building, external or line, in client pixels: null when it is not drawn in 3D or no such point is in view. */
  screenPoint(id: string): { x: number; y: number } | null
  /** Where line `id` can be seen, in client pixels: its points on screen with no building in front (none in 2D). */
  linePoints(id: string): Array<{ x: number; y: number }>
  /** What a click at this point (client pixels) picks: a building or external, a line, or null (also in 2D). */
  pickAt(x: number, y: number): RenderPick | null
  /** Where the camera stands now; null in 2D (no camera). */
  cameraState(): CameraState | null
  /** One hand-gesture step of the camera (hand control): turn, slide and dolly, within a drag's limits. Nothing in 2D. */
  gestureMove(d: GestureMove): void
  /** Flies the camera to a saved view (`instant`: lands at once; always instant under reduced motion). Resolves when it lands; nothing in 2D. */
  setCamera(s: CameraState, instant: boolean): Promise<void>
  /** What is drawn now: the layer switches, and the process shells and conduits on the 3D map (0 in 2D). */
  drawn(): WorldDrawn
  /** For tests only: the 3D renderer's wake notes (ThreeRenderer.wakeNotes; none in 2D). */
  wakeNotes?(): WakeNote[]
  /**
   * Cancels running actions, clears the selection (renderCard(null) and a select(null) event) and
   * flies back to the overview.
   *
   * Esc does the same, but only while the viewer container has keyboard focus: it takes focus on
   * pointerdown, and the viewer never listens on window, so it does not steal Esc from the page.
   * A host that shows the card outside the container (or moves focus there) calls resetView()
   * itself, or forwards Esc to it.
   */
  resetView(): void
  /**
   * Stops (true) or restarts (false) drawing frames. The host pauses the viewer while something
   * covers it entirely (the World home, a loading screen), so a hidden world costs no GPU time.
   * Nothing moves while paused; a flight or pulse in progress goes on after the restart.
   */
  setPaused(paused: boolean): void
  /**
   * Draws the next frame of the 3D map though nothing changed: frames are drawn only while something moves, so a
   * capture of the canvas (an image of the city) asks for one first. Nothing in 2D.
   */
  requestFrame(): void
  /**
   * TEST ONLY (the e2e world probe, under its flag; no product path calls these): hold the looping motions and the
   * opening turn (holdLoops), read their clock (loopState), draw without bloom (setBloom), read the pixels the scene
   * draws on (coverage), and find a line a hover picks by its reach alone (lineReach). See ThreeRenderer. Nothing in 2D
   * (null).
   */
  holdLoops(held: boolean): void
  loopState(): LoopState | null
  setBloom(on: boolean): void
  coverage(): Coverage | null
  lineReach(): LineReach | null
  /** The frame times, as drawn().perf gives them, without the rest of drawn() (what the frame-rate readout reads). */
  perf(): WorldPerf
  /**
   * The Quality menu's choice (look spec §5): 'auto' lets the frame times pick the tier (the governor), a tier named
   * is drawn and kept. In 2D there is nothing to draw: the choice is only kept.
   */
  setQuality(q: WorldQuality): void
  /**
   * The world is working (a compile, a provisional world, or an Ask under way) or done: while it works the 3D map's
   * projector disc sweeps (look spec §3.2), where its tier moves the scan lines and never under reduced motion.
   * Nothing in 2D.
   */
  setWorking(on: boolean): void
  /** Starts a frame-time window for the e2e harness (__worldPerf.begin, look spec §6.1). Nothing in 2D. */
  perfBegin(): void
  /** Ends the window perfBegin started and gives its frame times (none in 2D, or with no window started). */
  perfEnd(): PerfWindow
  /** The project's display name changed: the 2D map's heading and the 3D map's text alternative follow. */
  setTitle(title: string): void
  /** Removes every listener and frees the renderer. Later calls to load() are ignored. */
  dispose(): void
}

/**
 * What became of the 3D map's graphics: 'lost' (the WebGL context was lost: nothing is drawn until it comes back),
 * 'restored' (it came back and the world was built again), 'flat' (lost a second time: the viewer shows the 2D map),
 * 'watchdog' (the 3D map never presented a frame, or the GPU could not hold even its smallest drawing buffer: the
 * viewer shows the 2D map; look spec §5.3), 'stale' (the lost context did not come back within RESTORE_WAIT_MS: the
 * viewer will not draw again, and the host makes a new one, on a new canvas, with priorLosses 1).
 */
export type WorldGraphics = 'lost' | 'restored' | 'flat' | 'watchdog' | 'stale'

/**
 * How long a lost context is waited for before the viewer gives it up ('stale'). Chromium restores a context it
 * evicted past its limit only when another is freed, which may be never; a context lost for good otherwise strands
 * the 3D map behind the paused notice. Given up, the context is kept lost even if it does come back later (no
 * second context drawing nothing), and the host's new viewer asks for a fresh one.
 */
export const RESTORE_WAIT_MS = 2500
/** A context lost this long after the last one is a first loss again: a laptop's driver may drop it at each wake. */
export const LOSS_FORGET_MS = 10 * 60_000

/** The map's name in the WebGL context budget (lib/webglBudget.ts), where it holds before every terminal. */
export const WORLD_MAP_WEBGL_ID = 'world-map'

/**
 * How long the 3D map may take to present its first frame before the viewer shows the 2D map instead (look spec
 * §5.3): on a GPU, and drawn in software. Only time the view is shown counts: not while paused, on a hidden page, or
 * while a lost context is being waited out.
 */
export const FIRST_FRAME_MS_HW = 4000
export const FIRST_FRAME_MS_SW = 15_000
/** How often the first-frame watchdog looks. */
const WATCH_TICK_MS = 500

export interface WorldLoadOptions {
  animateFrom?: WorldDoc
  /**
   * The newer world changes test status only (CI's late answer: WP4b fix round 1, M6). When its parts are those the
   * viewer holds, in the same places (sameParts), they are restyled in place: nothing under way stops (a tour, a
   * flight, a pulse, a rise), nothing pulses and no toast shows, and the camera, the selection, its card and the open
   * building stay. Any other world is loaded as without it.
   */
  statusOnly?: true
  /**
   * The newer world is the building-cap post-pass's regroup of the one held (ls11): the same structure, a few files
   * moved between buildings. It is drawn in place: the camera does not move, nothing under way stops, nothing rises or
   * pulses and no toast shows. The selection with its card and the open building stay; one the regroup took away
   * follows the part that took most of its files (regroupFollow). The hover stays on its part, and one taken away gives
   * way to what is under the pointer. While a button is down on the 3D map (an orbit or a pan under way) the world
   * waits, and is drawn when it is let go. A world of another project, or a Re-layout, is loaded as without it.
   */
  regrouped?: true
}

/** The motions and the drawn result as the renderer reports them (MotionState); all empty on the 2D fallback. */
export type WorldDrawnVisual = MotionState
const noVisual = (): WorldDrawnVisual => ({
  ringAngle: 0, fogDrift: 0, wirePulse: 0, selectionRingAngle: 0, bloom: false, stars: 0, dust: 0, platformSides: {}, platformLights: 0,
  floorOrder: {}, orbs: [], exploded: null, explodeGap: 0, flight: { active: false, t: 0, eased: 0 }, lineLabels: 0, framedAt: 0, restHeld: null, restAt: 0, loopsHeld: false,
  discAngle: 0, sweep: 0, dustDrift: 0, ribbons: { solid: [], dashed: [] }, ribbonDraws: 0, pulseHead: null, heads: [],
})

/** The 3D map's frame times (look spec §6.1), and whether its tier is chosen for you (the quality is 'auto'). */
export interface WorldPerf extends RendererPerf {
  auto: boolean
}

/** What the 3D map draws (look spec §5): a tier, or 'auto' for the one its frame times pick. */
export type WorldQuality = TierName | 'auto'

export interface WorldDrawn {
  layers: LayerState
  processShells: number
  conduits: number
  /** Rises, pulses and fades still running (always 0 in 2D). */
  changing: number
  /** Semantic zoom tier the camera's distance gives ('districts' in 2D). */
  tier: ZoomTier
  /** GL draw calls of the last frame, every pass (0 in 2D). */
  drawCalls: number
  /** Triangles those draw calls drew (0 in 2D). */
  triangles: number
  /** Frames drawn since the 3D map was made: frames are drawn only while something moves (0 in 2D). */
  frames: number
  /** Frames whose render returned, the first-frame watchdog's sign of life (0 in 2D). */
  presented: number
  /** The WebGL context is lost now, its event come or not (false in 2D). */
  contextLost: boolean
  /** The camera the last presented frame showed (null before the first, and in 2D). */
  drawnCamera: { pos: [number, number, number]; target: [number, number, number] } | null
  /** The frame times the 3D map drew at (look spec §6.1; no frames in 2D, at the 'flat' tier). */
  perf: WorldPerf
  /** Shader programs that failed to link (counted only with countShaderErrors; 0 in 2D). */
  shaderErrors: number
  /**
   * The 3D map is drawn in software: no GPU draws it (a virtual machine, a remote session, a blocked driver), so the
   * page is composited by the CPU too (false in 2D). A host then draws its panels over the map opaque rather than
   * blurring what lies behind them: the blur is drawn again whenever anything on the page changes, and in software
   * that takes every core while it lasts.
   */
  software: boolean
  /** Buildings in the world (drawn or under their slabs), districts, and slabs drawn now (the districts tier; 0 in 2D). */
  buildings: number
  districts: number
  slabs: number
  /**
   * What each slab drawn now shows of the buildings under it (slabSignals: its hottest one's heat, an
   * outline for a planned or changed part, fading or fog when all of them are); empty nearer in and in 2D.
   */
  slabLooks: SlabSignals[]
  /** How the slabs blend now, each way once (slabBlendOf: 'max' at Flat where the GPU has MAX, else 'add'; empty in 2D). */
  slabBlend: SlabBlend[]
  /** The gain the slab materials draw with now, each value once (their tier's, times slabGainScale; empty in 2D). */
  slabGain: number[]
  /** Floors and blocks drawn now as hologram boxes (0 in 2D). */
  boxes: number
  /** At the districts tier, each district's box on screen, its plate, slab and outline inside it (client pixels; empty nearer in and in 2D). */
  districtBoxes: Array<{ id: string; box: Rect | null }>
  /** The camera the last presented frame was drawn with, recorded with its number as it was drawn (null before the first, in 2D, and in production: only the e2e harness asks for the record). */
  shown: PresentedFrame | null
  /** The world's arrival (look spec §3.8): 'running' while it plays, 'done' once it has or when it never does ('done' in 2D). */
  arrival: 'running' | 'done'
  /** Ids of the buildings drawn as wireframes: planned parts not built yet (always empty in 2D). */
  wireframes: string[]
  /** The wireframes on screen at the tier drawn: drawn themselves, or under a district slab that stands for them (always empty in 2D). */
  shownWireframes: string[]
  /** Ids of the solid buildings drawn with an outline: parts the code changed since the last reconcile (always empty in 2D). */
  outlined: string[]
  /** Ids of the buildings drawn fading: parts the shown proposal takes away (always empty in 2D). */
  fading: string[]
  /** Ids of the buildings drawn hot: their live latency is above 0 (always empty in 2D). */
  hot: string[]
  /** Ids an answer fogged (the evidence does not support them) until the next reset. */
  fogged: string[]
  /** Ids lit now (the buildings and lines a selection, a tech chip or an action asked for); empty when nothing is. */
  highlighted: string[]
  /** The looping motions now (the seal rings, the fog drift, the wireframe pulse and the selection ring; each holds
   *  still under reduced motion) and the drawn result the renderer reports (all empty in 2D). */
  visual: WorldDrawnVisual
}

export interface WorldViewerOptions {
  /** The project's display name: the 2D map's heading and label (never the hashed project key). */
  title?: string
  /** The Quality menu's choice; 'auto' (the default) lets the frame times pick (look spec §5.1). */
  quality?: WorldQuality
  /**
   * Test only (the e2e harness's worldProbe flag): the tier an 'auto' map starts at instead of its own pick (High on a
   * GPU, Flat in software), so a run can watch the governor step a software map down from High.
   */
  startTier?: TierName
  reducedMotion?: boolean
  /**
   * Receives the inspector card HTML for the selection, or null when nothing is selected. `fromClick` is
   * true when a click or double-click on the map opened it, so the card can let that double-click through.
   */
  renderCard?: (html: string | null, fromClick?: boolean) => void
  /** Pixels on the right that a panel covers (the legend); the city is framed in the rest. */
  rightReserve?: number
  /** Pixels at the bottom that a panel covers (the ask bar); the city is framed above them. */
  bottomReserve?: number
  /** The exported page: cards have no Confirm or Edit control and show evidence as text, not as buttons. */
  readOnly?: boolean
  /** What became of the 3D map's graphics (a lost WebGL context): the host shows a notice. */
  onGraphics?: (state: WorldGraphics) => void
  /**
   * The quality tier the 3D map draws at, once it is made and each time it changes (the governor, a restored context, a
   * pick in the Quality menu): the host blurs the map behind its panels only at High (look spec §3.7).
   */
  onTier?: (tier: TierName) => void
  /** Each stop a tour shows, then null once a tour that showed one ends: the host says it to a screen reader (T5). */
  onTourStop?: (stop: TourStop | null) => void
  /** Test only: passed to the renderer (RendererOptions.firstFrameSlowdown). */
  firstFrameSlowdown?: () => number
  /** Test only: passed to the renderer (RendererOptions.frameFloorMs). */
  frameFloorMs?: () => number
  /** Test only: passed to the renderer (RendererOptions.rungPin). */
  rungPin?: () => number | null
  /**
   * The page's probe worker said a WebGL context can be made (OPENHANG, OF-3), so the viewer does not ask again on the
   * main thread first: with the GPU process stuck, that one ask froze the whole page.
   */
  webglAsked?: boolean
  /** Test only: passed to the renderer (RendererOptions.countShaderErrors). */
  countShaderErrors?: boolean
  /** Test only: passed to the renderer (RendererOptions.slabGainScale). */
  slabGainScale?: number
  /** Test only: passed to the renderer (RendererOptions.hideDistricts). */
  hideDistricts?: readonly string[]
  /** Test only: passed to the renderer (RendererOptions.starSeed). */
  starSeed?: number
  /** Test only: passed to the renderer (RendererOptions.recordShown). */
  recordShown?: boolean
  /**
   * The world arrives (RendererOptions.arrival, look spec §3.8) when no viewer on this page has asked for it yet: on the
   * first open in a session, never on a later one (a reopen, a remount after a lost context).
   */
  arrival?: boolean
  /** Test only: passed to the renderer (RendererOptions.arrivalHold). */
  arrivalHold?: number
  /**
   * Contexts the viewer this one replaces lost ('stale'): with 1, the next loss shows the 2D map at once, as a second
   * loss of one viewer does, and a new viewer that cannot make a context at all shows it too ('flat').
   */
  priorLosses?: number
}

/**
 * A WebGL context was made on this page already: the probe answers true at once. Making one can take more than a
 * second (macOS), on the main thread, and a pane opening asks more than once (each mount of WorldView, then the
 * viewer). A renderer that still cannot be made, or a lost context, forgets it (forgetWebGL), so the next open probes again.
 */
let webglFound = false

/** A viewer on this page has asked for the arrival: the world arrives once a session (WorldViewerOptions.arrival). */
let arrivalAsked = false

/** True when this browser can create a WebGL context. */
export function hasWebGL(): boolean {
  if (webglFound) return true
  try {
    const c = document.createElement('canvas')
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null
    if (!gl) return false
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    webglFound = true
    return true
  } catch {
    return false
  }
}

/** The next hasWebGL makes a context again rather than trust one made before. */
export function forgetWebGL(): void {
  webglFound = false
}

const DRAG_PX = 5

/**
 * The part of `after` that took over `id` of `before` when a regroup (ls11) took it away: for a building, the building
 * of `after` holding most of its files; for a district, the district whose buildings hold most of its buildings'
 * files. Ties go to the smaller id (code-unit order). Null for an edge or a technology, or when none of its files is
 * left.
 */
export function regroupFollow(before: WorldDoc, after: WorldDoc, id: string, kind: SelectionKind): string | null {
  if (kind !== 'building' && kind !== 'district') return null
  const own = kind === 'building' ? before.buildings.filter((b) => b.id === id) : before.buildings.filter((b) => b.districtId === id)
  const want = new Set(own.flatMap((b) => b.members))
  if (want.size === 0) return null
  const score = new Map<string, number>()
  for (const b of after.buildings) {
    let n = 0
    for (const f of b.members) if (want.has(f)) n++
    if (n === 0) continue
    const to = kind === 'building' ? b.id : b.districtId
    score.set(to, (score.get(to) ?? 0) + n)
  }
  let best: string | null = null
  let most = 0
  for (const [to, n] of score) {
    if (n > most || (n === most && best !== null && to < best)) {
      best = to
      most = n
    }
  }
  return best
}
const TOUR_STEP_MS = ACTION_GAP_MS * 2

/** The system's reduced-motion setting, or null where it cannot be asked. */
function reducedMotionQuery(): MediaQueryList | null {
  try {
    return typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  } catch {
    return null
  }
}

/** The canvas's description for a screen reader: the 3D map cannot be walked with the keyboard, the 2D map can. */
export const CANVAS_DESCRIPTION = 'To go through the parts with the keyboard, switch to the 2D map.'

export function createWorldViewer(container: HTMLElement, opts: WorldViewerOptions = {}): WorldViewer {
  // Without the option the viewer follows the system setting, also when it is switched while the view is open.
  const motionQuery = opts.reducedMotion === undefined ? reducedMotionQuery() : null
  let reduced = opts.reducedMotion ?? motionQuery?.matches === true
  let title = opts.title ?? 'This project'
  const cardOpts = { readOnly: opts.readOnly === true }
  const hostCard = opts.renderCard ?? ((): void => undefined)
  /** Shows a card (null takes it down). The tour's caption marks itself as the tour's after this. */
  function renderCard(html: string | null, fromClick?: boolean): void {
    tourCard = false
    hostCard(html, fromClick)
  }
  const selectCbs = new Set<(sel: WorldSelection | null) => void>()
  const hoverCbs = new Set<(id: string | null) => void>()
  const graphicsCbs = new Set<(state: WorldGraphics) => void>()
  const graphics = (g: WorldGraphics): void => {
    opts.onGraphics?.(g)
    for (const cb of Array.from(graphicsCbs)) cb(g)
  }

  let doc: WorldDoc | null = null
  let layers: LayerState = { ...DEFAULT_LAYERS }
  let themeName: ThemeName = DEFAULT_THEME
  let revealProposal: string | undefined
  /** Parts an answer fogged; cleared by reset, resetView and load. */
  const fogged = new Set<string>()
  let selection: WorldSelection | null = null
  let exploded: string | null = null
  let hovered: string | null = null
  /** The hovered building or external (a hovered line lights nothing): its connections light up. */
  let hoverNode: string | null = null
  /** The district whose slab the pointer is over (the districts tier). */
  let hoverDistrict: string | null = null
  /** The lit set the selection, a tour or an action asked for; a hovered building overrides it while hovered. */
  let baseFocus: RenderFocus | null = null
  let tourToken = 0
  /** A tour is showing its captions: ending it clears the caption and the highlight. */
  let tourActive = false
  // Whether the card and the highlight showing are the tour's own: its end clears those and nothing else.
  let tourCard = false
  let tourLit = false
  /** The tour under way named a stop to the host (onTourStop), so its end is named too. */
  let tourSaid = false
  let disposed = false
  const toast = createChangeToast(container)
  /** The ask bar's and the legend's strips: the toast keeps out of both (the fit gets them too, in 3D). */
  let lowReserve = opts.bottomReserve ?? 0
  let sideReserve = opts.rightReserve ?? 0
  /** The open card's box from the top left corner (0, 0 with none): the toast keeps out from under it too. */
  let cardReserve: readonly [number, number] = [0, 0]
  toast.place(lowReserve, sideReserve)

  const pos = getComputedStyle(container).position
  if (pos === '' || pos === 'static') container.style.position = 'relative' // '' = not laid out yet
  // No outline override: the host's own focus ring shows when the keyboard reaches the map (A11Y Y6).
  if (!container.hasAttribute('tabindex')) container.tabIndex = 0

  let r3: ThreeRenderer | null = null
  /** WebGL contexts lost so far: the first is waited out, the second drops to the 2D map. */
  let losses = opts.priorLosses ?? 0
  let lastLoss = performance.now()
  /** The wait for a lost context to come back (RESTORE_WAIT_MS). */
  let restoreWait: ReturnType<typeof setTimeout> | undefined
  /** The wait ran out ('stale'): a restore after it is not this viewer's to use (loseOnRestore loses it again). */
  let stale = false
  /**
   * The 3D map's place in the WebGL context budget, while it holds a live context: joined before the context is made
   * (so a terminal past the cap gives its context up first), left when the context is lost or freed.
   */
  let budget: WebglHandle | null = null
  // Joined only with no place held: at creation, and on a restore, which comes after a loss left the budget.
  const joinBudget = (): void => {
    // Nothing to do on acquire or release: the map makes its context itself and frees it on dispose (forceContextLoss).
    budget = registerWebglMember(WORLD_MAP_WEBGL_ID, { acquire: () => undefined, release: () => undefined, rank: 'pinned' })
    budget.setVisible(true)
  }
  const leaveBudget = (): void => {
    const b = budget
    budget = null
    b?.unregister()
  }
  /** A lost context's event came and its restore has not: the watchdog waits it out. */
  let lossPending = false
  /** The context came back and the world is still being built on it: no frame is drawn, and the host not told, till it is. */
  let restoring = false
  /** Fits that left the drawing buffer shrunk after all its steps (onBufferShrunk). */
  let shrinkFails = 0
  /** The Quality menu's choice (setQuality). */
  let quality: WorldQuality = opts.quality ?? 'auto'
  /**
   * Picks the tier the 3D map draws (look spec §5.1): from the frame times while the quality is 'auto', and one tier
   * down on a restored context or a watchdog step in either mode. Made with the renderer, from the tier it started at.
   */
  let gov: Governor | null = null
  /** The tier last told to the host (onTier). */
  let tierSaid: TierName | null = null
  /** What the renderer put in the container (its canvas and labels): hidden while a map opens (load). */
  let mapLayers: HTMLElement[] = []
  if (opts.webglAsked === true || hasWebGL()) {
    const before = new Set(Array.from(container.children))
    joinBudget()
    // The one context the page still makes on its main thread (OPENHANG, OF-3): a run reads its time from this line.
    const made = performance.now()
    const arrives = opts.arrival === true && !arrivalAsked
    if (arrives) arrivalAsked = true
    try {
      r3 = createThreeRenderer(container, {
        quality: quality === 'auto' && opts.startTier ? opts.startTier : quality,
        ladder: quality === 'auto', // the quality ladder (OF-35) only in Auto: a tier the person chose is drawn as it is
        reducedMotion: reduced,
        onEdgeLabel: (id) => { void select(id) },
        // A window of frame times (120 frames or 2 s): the governor may pick another tier, drawn from this frame on.
        onFrameWindow: (stats, span) => {
          if (!r3) return
          const t = (gov as Governor).onWindow(stats, span)
          if (t) setTier(t)
        },
        onTierLanded: () => { sayTier() },
        // A loss forgets the context found before (hasWebGL), so the next open probes again: after repeated losses Chromium
        // blocks WebGL for the page, and a cached yes would show the 3D legend over the 2D map (RESP review I-2).
        // The terminals' probe forgets on its own (webglSupport watches every loss in the page). The first loss is waited out for
        // RESTORE_WAIT_MS, then given up ('stale'), the context kept lost on its canvas should it come back after all.
        onContextLost: () => {
          lossPending = true
          forgetWebGL()
          leaveBudget()
          const now = performance.now()
          if (now - lastLoss > LOSS_FORGET_MS) losses = 0
          lastLoss = now
          if (++losses !== 1) { dropToFlat(); return }
          graphics('lost')
          // A restore, the 2D map and dispose each clear the wait; a loss reported after dispose finds no renderer.
          restoreWait = setTimeout(() => {
            if (!r3) return
            stale = true
            loseOnRestore(r3.canvas)
            graphics('stale')
          }, RESTORE_WAIT_MS)
        },
        // The context came back: one tier lower than before it was lost (look spec §5.1; Flat stays Flat), as a second
        // loss goes on to the 2D map.
        onContextRestored: () => {
          if (stale) return
          lossPending = false
          clearTimeout(restoreWait)
          if (!r3) return
          joinBudget()
          setTier((gov as Governor).onContextRestored())
          if (!r3) return // the graphics that came back cannot hold even this tier: the 2D map took over
          if (typeof r3.prepare !== 'function' || (doc === null && making === null)) { graphics('restored'); return }
          restoring = true
          r3.setPaused(true)
          if (doc) behind = true
          rebuild()
          return true
        },
        // Twice the GPU could not hold even the smallest buffer: one tier down (onTierRequest).
        onBufferShrunk: () => { if (++shrinkFails >= 2) onTierRequest('down') },
        // A regroup landed under a pointer held still: once the map is at rest, the hover is what is under it now.
        onRest: () => { if (hoverStale) hoverPick() },
        ...(opts.rightReserve !== undefined ? { rightReserve: opts.rightReserve } : {}),
        ...(opts.bottomReserve !== undefined ? { bottomReserve: opts.bottomReserve } : {}),
        ...(opts.firstFrameSlowdown ? { firstFrameSlowdown: opts.firstFrameSlowdown } : {}),
        ...(opts.frameFloorMs ? { frameFloorMs: opts.frameFloorMs } : {}),
        ...(opts.rungPin ? { rungPin: opts.rungPin } : {}),
        ...(opts.countShaderErrors ? { countShaderErrors: true } : {}),
        ...(opts.slabGainScale !== undefined ? { slabGainScale: opts.slabGainScale } : {}),
        ...(opts.hideDistricts ? { hideDistricts: opts.hideDistricts } : {}),
        ...(opts.starSeed !== undefined ? { starSeed: opts.starSeed } : {}),
        ...(opts.recordShown ? { recordShown: true } : {}),
        ...(arrives ? { arrival: true } : {}),
        ...(opts.arrivalHold !== undefined ? { arrivalHold: opts.arrivalHold } : {}),
      })
      mapLayers = (Array.from(container.children) as HTMLElement[]).filter((el) => !before.has(el))
      r3.setTheme(themeName, THEMES[themeName])
      gov = createGovernor({ start: r3.perf().tier, mode: quality === 'auto' ? 'auto' : 'user' })
      console.info(`[lumopolis] 3D renderer made in ${Math.round(performance.now() - made)} ms`)
    } catch (e) {
      console.warn('[lumopolis] the 3D map could not be made, the 2D one is shown:', String(e))
      // createThreeRenderer frees what it made before rethrowing; this also covers a throw from
      // setTheme after it returned. Whatever it appended (canvas, label layer) goes before the 2D list.
      try { r3?.dispose() } catch { /* already half torn down */ }
      r3 = null
      forgetWebGL() // WebGL may be gone for good now: the next open probes for it
      for (const el of Array.from(container.children)) if (!before.has(el)) el.remove()
    }
    if (!r3) leaveBudget()
  }
  // A viewer made to replace one whose context went stale, with no context to be had now: the 2D map, as a second
  // loss gives, rather than a 3D legend over nothing.
  if (!r3 && losses > 0) graphics('flat')
  /** Tells the host the tier the 3D map draws at, when it is not the one it was told last. */
  function sayTier(): void {
    if (!r3) return // landing at the tier gave the 3D map up (onBufferShrunk)
    const t = r3.perf().tier
    if (t === tierSaid) return
    tierSaid = t
    opts.onTier?.(t)
  }
  /** Draws at tier `t`, from this frame on or once its programs are built (onTierLanded), and tells the host (onTier). */
  function setTier(t: TierName): void {
    ;(r3 as ThreeRenderer).setTier(t)
    sayTier()
  }
  if (r3) sayTier()

  // ---------------- doc lookups ----------------
  const planBuildings = (d: WorldDoc) => d.layers.plan.flatMap((p) => p.buildings)
  const planEdges = (d: WorldDoc) => d.layers.plan.flatMap((p) => p.edges)
  function kindOf(id: string): SelectionKind | null {
    const d = doc
    if (!d) return null
    if (d.buildings.some((b) => b.id === id) || d.externals.some((x) => x.id === id) || planBuildings(d).some((b) => b.id === id)) return 'building'
    if (d.edges.some((e) => e.id === id) || planEdges(d).some((e) => e.id === id)) return 'edge'
    if (d.districts.some((x) => x.id === id)) return 'district'
    if (Object.prototype.hasOwnProperty.call(d.glossary, id)) return 'tech'
    return null
  }
  const finding = (id: string): Bottleneck | undefined => doc?.bottlenecks?.list.find((b) => b.id === id)
  function kindMatches(id: string, kind: SelectionKind): boolean {
    const d = doc
    if (!d) return false
    if (kind === 'building') return d.buildings.some((b) => b.id === id) || d.externals.some((x) => x.id === id) || planBuildings(d).some((b) => b.id === id)
    if (kind === 'edge') return d.edges.some((e) => e.id === id) || planEdges(d).some((e) => e.id === id)
    if (kind === 'district') return d.districts.some((x) => x.id === id)
    if (kind === 'bottleneck') return finding(id) !== undefined
    return Object.prototype.hasOwnProperty.call(d.glossary, id)
  }
  function edgeIdSet(d: WorldDoc): Set<string> {
    return new Set([...d.edges, ...planEdges(d)].map((e) => e.id))
  }

  /** The lit set for a group of ids: the nodes and edges named, plus the edges joining two named nodes. */
  function groupFocus(ids: string[]): RenderFocus {
    const d = doc as WorldDoc // only asked while a world is loaded (an action, a selection)
    const out: RenderFocus = { ids: new Set(), edgeIds: new Set() }
    const edgeIds = edgeIdSet(d)
    const all = [...d.edges, ...(revealProposal === undefined ? [] : planEdges(d))]
    for (const id of ids) {
      if (edgeIds.has(id)) {
        out.edgeIds.add(id)
        const e = all.find((x) => x.id === id)
        if (e) { out.ids.add(e.from); out.ids.add(e.to) }
      } else {
        out.ids.add(id)
      }
    }
    for (const e of all) if (ids.includes(e.from) && ids.includes(e.to)) out.edgeIds.add(e.id)
    return out
  }

  function focusFor(sel: WorldSelection): { focus: RenderFocus; frameIds: string[] } {
    const d = doc as WorldDoc
    const opt = revealProposal === undefined ? undefined : { revealProposal }
    if (sel.kind === 'building' || sel.kind === 'edge') {
      return { focus: neighbours(d, sel.id, opt), frameIds: [sel.id] }
    }
    if (sel.kind === 'district') {
      const ids = d.buildings.filter((b) => b.districtId === sel.id).map((b) => b.id)
      return { focus: groupFocus(ids), frameIds: ids }
    }
    if (sel.kind === 'bottleneck') {
      const { parts } = finding(sel.id) as Bottleneck
      return { focus: groupFocus(parts), frameIds: parts }
    }
    const used = usesTech(d, sel.id)
    return { focus: groupFocus(used), frameIds: used }
  }

  /**
   * Spec line 156: hovering a building lights its connections and dims the rest, until the pointer
   * leaves. The hover's focus says so (`hover`), and its labels that are not the selection's own let a
   * click through to the building under them (`passive`): a busy building's labels gather over it.
   */
  function showFocus(): void {
    if (!r3) return
    const d = doc
    const opt = revealProposal === undefined ? undefined : { revealProposal }
    // From far away a district's slab stands for its buildings: hovering it lights all their connections.
    const hoverIds = !d ? [] : hoverNode !== null ? [hoverNode] : d.buildings.filter((b) => hoverDistrict !== null && b.districtId === hoverDistrict).map((b) => b.id)
    if (!d || hoverIds.length === 0) { r3.setFocus(baseFocus); return }
    const f = { ids: new Set<string>(), edgeIds: new Set<string>() }
    for (const id of hoverIds) {
      const n = neighbours(d, id, opt)
      for (const x of n.ids) f.ids.add(x)
      for (const x of n.edgeIds) f.edgeIds.add(x)
    }
    const passive = new Set([...f.edgeIds].filter((id) => !baseFocus?.edgeIds.has(id)))
    // Over a focus that holds the buildings tier, the hover keeps that hold; with no such focus (Esc) it holds nothing.
    r3.setFocus({ ...f, hover: true, passive, held: focusHolds(baseFocus) })
  }
  function setFocus(f: RenderFocus | null): void {
    tourLit = false
    baseFocus = f
    showFocus()
  }

  function cardFor(sel: WorldSelection): string | null {
    const d = doc as WorldDoc
    // A double-click opens floors only in the 3D city; the 2D list has no such gesture.
    if (sel.kind === 'building') return buildingCard(d, sel.id, r3 ? 'open3d' : 'none', cardOpts)
    if (sel.kind === 'edge') return edgeCard(d, sel.id, cardOpts)
    if (sel.kind === 'tech') return techCard(d, sel.id)
    if (sel.kind === 'bottleneck') return bottleneckCard(d, sel.id)
    return null
  }

  function emitSelect(): void {
    const sel = selection ? { ...selection } : null
    for (const cb of selectCbs) cb(sel)
  }

  // ---------------- selection ----------------
  /**
   * Opens what `id` names and, with a renderer, flies to it. `hint` is the kind the 2D list tagged
   * the item with; it wins when the id names more than one thing. `fromClick`: a click on the map chose it.
   */
  function select(id: string, instant = reduced, hint?: SelectionKind, fromClick = false): Promise<void> {
    const kind = hint !== undefined && kindMatches(id, hint) ? hint : kindOf(id)
    if (!kind) return Promise.resolve()
    // A choice of the user's (or an answer's card) ends a tour under way, as Esc does. Its caption is not taken
    // down first: the new card replaces it.
    tourCard = false
    endTour()
    selection = { kind, id }
    const { focus, frameIds } = focusFor(selection)
    renderCard(cardFor(selection), fromClick)
    emitSelect()
    if (!r3) return Promise.resolve()
    r3.setSelected(kind === 'building' || kind === 'edge' ? id : null)
    setFocus(focus)
    return frameOn(r3, selection, focus.ids, frameIds, instant)
  }

  /** Flies to a selection. A building is framed with its neighbours in view, so the click shows where it sits. */
  function frameOn(r: ThreeRenderer, sel: WorldSelection, lit: Set<string>, frameIds: string[], instant: boolean): Promise<void> {
    return sel.kind === 'building' ? r.frame(frameIds, instant, [...lit].filter((x) => x !== sel.id)) : r.frame(frameIds, instant)
  }

  /**
   * True when `next` comes from a Re-layout the person asked for: its layout round differs. Positions alone
   * cannot tell, since a watched change that shrinks a district re-places its outer parts (round 2 N4).
   */
  function relaidSince(prev: WorldDoc, next: WorldDoc): boolean {
    // A world with no round (one compiled with no stored world to carry it) is not known to be a Re-layout: the view stays.
    const round = next.layout.round
    return round !== undefined && round !== (prev.layout.round ?? 0)
  }

  function deselect(): void {
    // Clearing the choice (an empty click, a reset) ends a tour under way too, as a choice does: the card and the
    // highlight are taken down just below, so the tour's end leaves them to that.
    tourCard = false
    tourLit = false
    endTour()
    const had = selection !== null
    selection = null
    renderCard(null)
    if (r3) { r3.setSelected(null); setFocus(null) }
    if (had) emitSelect()
  }

  // ---------------- drawing ----------------
  function sceneText(d: WorldDoc): SceneText {
    const text: SceneText = { labels: {}, floors: {}, floorFiles: {}, districts: {}, edges: {}, processes: d.processes, cargoShapes: {}, importance: {} }
    for (const b of [...d.buildings, ...planBuildings(d)]) {
      if (text.labels[b.id] !== undefined) continue
      text.labels[b.id] = layers.labels === 'tech' ? b.techLabel : b.name
      text.floors[b.id] = b.floors.map((f) => f.name)
      text.floorFiles[b.id] = b.floors.map((f) => f.members.length)
    }
    for (const x of d.externals) text.labels[x.id] = x.name
    for (const x of d.districts) text.districts[x.id] = districtSubtitle(d, x)
    for (const e of [...d.edges, ...planEdges(d)]) if (text.edges[e.id] === undefined) text.edges[e.id] = edgeSummary(e.label)
    for (const [k, c] of Object.entries(d.cargo)) text.cargoShapes[k] = c.shape
    for (const e of d.edges) for (const end of new Set([e.from, e.to])) text.importance[end] = (text.importance[end] ?? 0) + 1
    return text
  }

  /**
   * Under a district's name: its role when the model wrote one, else what the code alone shows,
   * how many parts (buildings) and files it holds.
   */
  function districtSubtitle(d: WorldDoc, x: WorldDoc['districts'][number]): string {
    if (x.subtitle.trim() !== '') return x.subtitle
    const parts = d.buildings.filter((b) => b.districtId === x.id)
    const files = parts.reduce((n, b) => n + b.members.length, 0)
    return `${parts.length} ${parts.length === 1 ? 'part' : 'parts'} · ${files} ${files === 1 ? 'file' : 'files'}`
  }

  let wireframes: string[] = []
  const shownWires = (): string[] => {
    const r = r3
    return r ? wireframes.filter((id) => r.isShown(id)) : []
  }
  let outlined: string[] = []
  let fading: string[] = []
  let hot: string[] = []
  /**
   * Draws the world held now. `restyle` (a statusOnly load, LOOK-A2.1, or a layer switch): the renderer changes the world it drew
   * in place when only the parts' looks or the lines named changed (ThreeRenderer.restyle), so nothing under way stops;
   * else it is drawn anew once it is built off the scene (rebuild), where the renderer builds there: drawn here, every
   * connection on the map was built in one task, 6.6 s of a held window on a Mac short of memory.
   */
  function redraw(restyle = false): void {
    const d = doc
    if (!d) return
    if (!r3) { behind = false; drawFallback(d); arrived(); return }
    const model = buildSceneModel(d, layers, { revealProposal, fogged })
    const text = sceneText(d)
    const inPlace = restyle && r3.restyle(model, text, layers.allLineLabels)
    if (restyle && typeof r3.prepare === 'function') {
      if (!inPlace) behind = true
      if (behind || staging) rebuild()
      if (!inPlace) return
    }
    wireframes = model.buildings.filter((b) => b.look === 'wire').map((b) => b.id)
    outlined = model.buildings.filter((b) => b.outline).map((b) => b.id)
    fading = model.buildings.filter((b) => b.look === 'fading').map((b) => b.id)
    hot = model.buildings.filter((b) => b.heat > 0).map((b) => b.id)
    if (!inPlace) {
      r3.draw(model, text, layers.allLineLabels)
      // The renderer keeps a build only to be drawn: this world's is done with. A regrouped one's is still wanted.
      if (behind && !staging) r3.prepare?.(null)
      behind = false
      arrived()
      if (restoring) {
        restoring = false
        r3.setPaused(paused)
        graphics('restored')
      }
    }
    r3.setExploded(exploded)
    if (selection && kindMatches(selection.id, selection.kind)) {
      const { focus } = focusFor(selection)
      r3.setSelected(selection.kind === 'building' || selection.kind === 'edge' ? selection.id : null)
      baseFocus = focus
    }
    // The hovered building's name and connections stay lit across a redraw, unless it is gone.
    if (hoverNode !== null && kindOf(hoverNode) === null) hoverNode = null
    r3.setHovered(hoverNode)
    showFocus()
  }

  // ---------------- 2D fallback ----------------
  // renderFallback tags each item with data-kind and data-id; clicks are wired from those.
  function drawFallback(d: WorldDoc): void {
    container.innerHTML = renderFallback(d, title, { planned: layers.planned, proposal: layers.proposal, ...(revealProposal !== undefined ? { reveal: revealProposal } : {}) }, PALETTES[themeName])
    for (const el of Array.from(container.querySelectorAll<HTMLElement>('[data-id]'))) el.style.cursor = 'pointer'
  }

  // ---------------- input ----------------
  let down: { x: number; y: number } | null = null
  /** A button is down on the 3D map: an orbit or a pan may be under way, so a regrouped world waits (ls11). */
  let pressed = false
  /** A regrouped world waiting for the button to be let go, or a layout drag to end (load's `regrouped`). */
  let regroupWaiting: WorldDoc | null = null
  /** A regrouped world being built off the scene (loadRegrouped): drawn when the renderer says it is ready. */
  let staging: WorldDoc | null = null
  /** The world shown does not show the switches or the theme there are yet: it is being built again with them (rebuild). */
  let behind = false
  /** A world given to load(): `follow` when a regrouped one is in it, so the selection goes where its files went. */
  type Given = { d: WorldDoc; o: WorldLoadOptions; follow?: boolean }
  /** Any other world being built off the scene (build), `opens` when the view is empty until it is drawn. */
  let making: (Given & { opens: boolean }) | null = null
  /** The newest world of the project that came while `making` was built: loaded once that one is drawn. */
  let next: Given | null = null
  /** Those who wait for a world being built (drawn): `left` worlds more. */
  let waits: { left: number; tell(shown: boolean): void }[] = []
  /** The newest play asked for: one still waiting for the map when a newer comes is never played. */
  let plays = 0
  /** Clicks on the map so far: what was asked for before one, and still waits, does not take its place (apply). */
  let clicks = 0
  // Chromium reports a click's (and a double-click's) clientX/clientY as whole pixels, cut down,
  // while the pointer events around it carry the true fractional point. A click near a building's
  // edge was picked up to a pixel left of and above where the press landed and missed it (the e2e
  // jitter's -2,0 click: frac hit routes, trunc missed). So a click picks at the pointerup that
  // made it, when there is one under the same whole pixel.
  let up: { x: number; y: number } | null = null
  const clickAt = (e: MouseEvent): { x: number; y: number } =>
    up && Math.floor(up.x) === e.clientX && Math.floor(up.y) === e.clientY ? up : { x: e.clientX, y: e.clientY }
  let hoverRaf = 0
  /** The pointer moved again in the frame its first move picked in: the frame picks again where it is now. */
  let hoverLate = false
  let hoverAt: { x: number; y: number } | null = null
  /**
   * A regroup landed since the pointer last moved over the map (loadRegrouped): the parts under a pointer held still
   * may have changed, or the view may still be settling as a panel grows or shrinks, so each time the map comes to rest
   * (the renderer's onRest) the hover is picked again, until the pointer moves or leaves.
   */
  let hoverStale = false
  const canvas = r3 ? r3.canvas : null
  // The canvas is a picture to a screen reader: its name, and where the keyboard can walk the parts.
  const nameCanvas = (): void => { canvas?.setAttribute('aria-label', `Map of ${title}`) }
  if (canvas) {
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-description', CANVAS_DESCRIPTION)
    nameCanvas()
  }
  /**
   * Where the last single click landed and what it picked. A double-click's first click selects, and
   * the camera flies to that part at once, so by the second click something else (or nothing) is under
   * the pointer. The second click and the double-click at the same spot act on what the first one picked.
   */
  let lastClick: { x: number; y: number; hit: RenderPick | null } | null = null
  const sameSpot = (at: { x: number; y: number }): boolean =>
    lastClick !== null && Math.hypot(at.x - lastClick.x, at.y - lastClick.y) <= DRAG_PX

  const onPointerDown = (e: PointerEvent): void => {
    down = { x: e.clientX, y: e.clientY }
    pressed = true
    container.focus({ preventScroll: true })
  }
  /**
   * A regrouped world waits while a button is down on the map or a layout drag (the pane divider) is under way
   * (DRAG-RESID): drawing it rebuilds every conduit, about 900 ms, which would stall the drag.
   */
  const held = (): boolean => pressed || layoutDragging()
  /** Nothing holds the map any more: a regrouped world that waited is drawn now. */
  const applyWaiting = (): void => {
    if (held()) return
    const w = regroupWaiting
    regroupWaiting = null
    if (w !== null && !disposed && doc !== null && doc.projectKey === w.projectKey) loadRegrouped(w)
  }
  const offLayoutDragEnd = onLayoutDragEnd(applyWaiting)
  /** The button was let go. */
  const letGo = (): void => {
    pressed = false
    applyWaiting()
  }
  const onPointerUp = (e: PointerEvent): void => {
    up = { x: e.clientX, y: e.clientY }
    letGo()
  }
  const onPointerCancel = (): void => { letGo() }
  const onClick = (e: MouseEvent): void => {
    if (!r3) return
    const start = down
    down = null
    const at = clickAt(e)
    if (start && Math.hypot(at.x - start.x, at.y - start.y) > DRAG_PX) return
    // The second click of a double-click: the first one chose already.
    if (e.detail > 1 && sameSpot(at)) return
    const hit = r3.pick(at.x, at.y)
    lastClick = { ...at, hit }
    // A district's slab (the districts tier) focuses the district, as choosing it in the tree does.
    clicks++
    if (hit) void select(hit.id, reduced, hit.kind === 'district' ? 'district' : undefined, true)
    else deselect()
  }
  const onDblClick = (e: MouseEvent): void => {
    if (!r3) return
    const at = clickAt(e)
    const hit = sameSpot(at) ? (lastClick as { hit: RenderPick | null }).hit : r3.pick(at.x, at.y)
    if (!hit || hit.kind !== 'node') return
    // Only buildings open floor by floor; an external is an orb with nothing inside.
    if (!doc?.externals.some((x) => x.id === hit.id)) {
      exploded = exploded === hit.id ? null : hit.id
      r3.setExploded(exploded)
    }
    void select(hit.id, reduced, undefined, true)
  }
  /** Picks what is under the pointer and lights it as the hover. */
  const hoverPick = (): void => {
    if (!r3 || !hoverAt || disposed) return
    const hit = r3.pick(hoverAt.x, hoverAt.y)
    const id = hit ? hit.id : null
    r3.setCursor(id !== null)
    if (id !== hovered) {
      hovered = id
      hoverNode = hit && hit.kind === 'node' ? hit.id : null
      hoverDistrict = hit && hit.kind === 'district' ? hit.id : null
      r3.setHovered(hoverNode)
      showFocus()
      for (const cb of hoverCbs) cb(id)
    }
  }
  // A move picks at once, at most once a frame: the renderer's next frame draws the hover. Picked in a frame of its
  // own instead (asked for after the renderer's), the hover was drawn a frame late, and drawn in software a frame
  // there costs up to seconds. A move again in the same frame is picked by that frame, where the pointer is by then.
  const onPointerMove = (e: PointerEvent): void => {
    // A button let go off the map (no pointerup reached it) shows on the next move with no button down.
    if (pressed && e.buttons === 0) letGo()
    hoverAt = { x: e.clientX, y: e.clientY }
    hoverStale = false
    if (hoverRaf) { hoverLate = true; return }
    hoverPick()
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0
      if (!hoverLate) return
      hoverLate = false
      hoverPick()
    })
  }
  // The lit connections' labels can appear under the pointer (a busy building's labels gather at
  // its top). Moving onto one leaves the canvas but is still the hover; leaving that label for
  // anything but the canvas or another label ends it. Back on the canvas, pointermove takes over.
  const onLabelLeave = (e: Event): void => {
    if ((e as MouseEvent).relatedTarget !== canvas) onPointerLeave(e as MouseEvent)
  }
  const onPointerLeave = (e: MouseEvent): void => {
    const to = e.relatedTarget as Element | null
    const label = to && typeof to.closest === 'function' ? to.closest('.lw-edge, .lw-mark') : null
    if (label && container.contains(label) && hovered !== null) {
      label.addEventListener('pointerleave', onLabelLeave, { once: true })
      return
    }
    hoverAt = null
    hoverStale = false
    if (hovered !== null) {
      hovered = null
      hoverNode = null
      hoverDistrict = null
      r3?.setHovered(null)
      showFocus()
      for (const cb of hoverCbs) cb(null)
    }
  }
  /** Selects the 2D map's item the event came from; false when it came from no item. */
  const selectItem = (e: Event): boolean => {
    if (r3) return false
    const el = (e.target as Element | null)?.closest?.('[data-id]')
    if (!el || !container.contains(el)) return false
    const id = el.getAttribute('data-id')
    const kind = el.getAttribute('data-kind')
    const hint = kind === 'building' || kind === 'edge' || kind === 'district' || kind === 'tech' ? kind : undefined
    if (id) void select(id, reduced, hint)
    return true
  }
  const onFallbackClick = (e: MouseEvent): void => { selectItem(e) }
  // The second press of a double-click would select the nearest page text (the legend's heading): the
  // 3D view, and the names drawn over it, have no text to select. A first press keeps its default.
  const onMouseDown = (e: MouseEvent): void => {
    if (e.detail > 1) e.preventDefault()
  }
  const onKeyDown = (e: KeyboardEvent): void => {
    // Enter or Space on a 2D map item opens it, as a click does (Space would scroll the list instead).
    if ((e.key === 'Enter' || e.key === ' ') && selectItem(e)) { e.preventDefault(); return }
    if (e.key !== 'Escape') return
    cancelActions()
    deselect()
    if (r3) {
      exploded = null
      r3.setExploded(null)
      void r3.overview(reduced)
    }
  }
  if (canvas) {
    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerCancel)
    canvas.addEventListener('click', onClick)
    canvas.addEventListener('dblclick', onDblClick)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerleave', onPointerLeave)
    container.addEventListener('mousedown', onMouseDown)
  }
  container.addEventListener('click', onFallbackClick)
  container.addEventListener('keydown', onKeyDown)
  /** Takes the 3D map's listeners off (dispose, and the drop to the 2D map). */
  function unwireCanvas(): void {
    if (hoverRaf) { cancelAnimationFrame(hoverRaf); hoverRaf = 0; hoverLate = false }
    if (!canvas) return
    canvas.removeEventListener('pointerdown', onPointerDown)
    canvas.removeEventListener('pointerup', onPointerUp)
    canvas.removeEventListener('pointercancel', onPointerCancel)
    canvas.removeEventListener('click', onClick)
    canvas.removeEventListener('dblclick', onDblClick)
    canvas.removeEventListener('pointermove', onPointerMove)
    canvas.removeEventListener('pointerleave', onPointerLeave)
    container.removeEventListener('mousedown', onMouseDown)
  }
  /**
   * The WebGL context was lost a second time: the graphics cannot be trusted to come back, so the 3D map is freed and
   * the 2D map drawn in its place, with the selection and its card kept.
   */
  function dropToFlat(state: WorldGraphics = 'flat'): void {
    const gone = r3
    if (!gone || disposed) return
    clearTimeout(watch)
    clearTimeout(restoreWait)
    cancelActions()
    unwireCanvas()
    r3 = null
    try { gone.dispose() } catch { /* the lost context may refuse to be freed: it is off the page either way */ }
    leaveBudget()
    // A world still being built, or one waiting behind it, is what the 2D map shows.
    const latest = next ?? making
    making = null
    next = null
    if (latest) show(latest)
    else redraw()
    graphics(state)
  }

  // ---------------- first-frame watchdog (look spec §5.3) ----------------
  // A 4K canvas the GPU could not allocate, or a driver that hangs, leaves the 3D map blank with no error. From the first
  // load the watchdog looks every half second until a frame has presented: past the deadline, or with the context lost
  // two looks running and no loss event to wait out, the viewer asks for one tier down (onTierRequest).
  let paused = false
  let watchArmed = false
  let watch: ReturnType<typeof setTimeout> | undefined
  /** Time counted toward the deadline: the view shown, not paused, no loss waited out. */
  let watched = 0
  let lostTicks = 0
  /**
   * The watchdog (or a drawing buffer the GPU could not hold twice) asks for one tier down (look spec §5.3): the
   * governor steps the drawn tier down, in either mode, and the watchdog's deadline starts again at the new tier. At
   * Flat there is no tier below, and the 2D map, with the watchdog notice, is the last step. Returns whether the 3D
   * map is still drawn.
   */
  function onTierRequest(dir: 'down'): boolean {
    void dir
    // Not drawn: the 2D map already, or the renderer still being built (its first fit may find the buffer shrunk).
    if (!r3) return false
    const t = (gov as Governor).stepDown()
    if (t === null) {
      dropToFlat('watchdog')
      return false
    }
    // The counts start again before the step: setTier fits the buffer again, and a buffer still shrunk at the new tier
    // calls onBufferShrunk from inside it, which must count as that tier's first failure, not step on at once.
    watched = 0
    lostTicks = 0
    shrinkFails = 0
    setTier(t)
    return true
  }
  /** The frame times of the 2D map: no frames, at the flat tier. */
  const noPerf = (): RendererPerf => ({ tier: 'flat', rung: 0, ...frameStats([]), drops: 0, firstFrameMs: null, resizeWorstMs: 0, resizeCount: 0 })
  /** The counts with whether the tier is chosen for you added to their frame times. */
  const withAuto = <T extends { perf: RendererPerf }>(d: T): T & { perf: WorldPerf } => ({ ...d, perf: { ...d.perf, auto: quality === 'auto' } })
  function watchTick(): void {
    // dropToFlat and dispose clear the timer, so the renderer is still there.
    const d = (r3 as ThreeRenderer).drawnCounts()
    if (d.presented > 0) return
    if (d.contextLost && !lossPending) {
      if (++lostTicks >= 2 && !onTierRequest('down')) return
    } else lostTicks = 0
    // A frame whose programs are being used the first time is on its way: it takes as long as they do.
    if (!paused && !making?.opens && !restoring && !lossPending && !d.readying && document.visibilityState !== 'hidden') watched += WATCH_TICK_MS
    if (watched >= (d.software ? FIRST_FRAME_MS_SW : FIRST_FRAME_MS_HW) && !onTierRequest('down')) return
    watch = setTimeout(watchTick, WATCH_TICK_MS)
  }

  // ---------------- actions ----------------
  /** A tour's reading pause: cancelActions and dispose end it at once, its timer cleared. */
  const dwells = new Set<{ timer: ReturnType<typeof setTimeout>; wake: () => void }>()
  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const d = { timer: setTimeout(() => { dwells.delete(d); resolve() }, ms), wake: resolve }
      dwells.add(d)
    })
  }
  function wakeDwells(): void {
    for (const d of dwells) { clearTimeout(d.timer); d.wake() }
    dwells.clear()
  }

  /**
   * The ids an action names, as the map can show them: a district stands for its buildings (the camera frames
   * buildings, and a district id in the lit set would dim every building), and an id the world no longer has is dropped.
   */
  function shownIds(ids: string[]): string[] {
    const d = doc as WorldDoc
    const out = new Set<string>()
    for (const id of ids) {
      const kind = kindOf(id)
      if (kind === 'building' || kind === 'edge') out.add(id)
      else if (kind === 'district') for (const b of d.buildings) if (b.districtId === id) out.add(b.id)
    }
    return [...out]
  }

  /**
   * Ends a tour under way, if any: its camera flight stops, and its caption and highlight are cleared while they
   * are still the tour's own (a card or highlight shown since, by the user or an answer, stays).
   */
  function endTour(): void {
    tourToken++
    wakeDwells()
    if (!tourActive) return
    tourActive = false
    if (tourSaid) { tourSaid = false; opts.onTourStop?.(null) }
    r3?.stopFlight()
    if (disposed) return // the host is taking the view down: nothing is drawn again
    if (tourCard) renderCard(null)
    if (tourLit) setFocus(null)
  }

  async function exec(a: WorldAction, o: { reducedMotion: boolean }): Promise<void> {
    if (disposed || !doc) return
    const instant = o.reducedMotion
    switch (a.type) {
      case 'focus':
      case 'highlight': {
        if (!r3) return
        const ids = shownIds(a.ids)
        if (ids.length === 0) return
        endTour() // a highlight from outside the tour (an answer's) ends it
        setFocus(groupFocus(ids))
        if (a.type === 'focus') await r3.frame(ids, instant)
        return
      }
      case 'flow': {
        if (!r3) return
        endTour()
        setFocus(groupFocus(a.edgeIds))
        await r3.frame(a.edgeIds, instant)
        await r3.pulse(a.edgeIds, instant)
        return
      }
      case 'openCard': {
        // `tech:<term>` opens a glossary card (a term can share its name with a part), `bottleneck:<id>` a finding's.
        const tech = a.id.startsWith('tech:')
        const found = a.id.startsWith(BOTTLENECK_PREFIX)
        await select(tech ? a.id.slice('tech:'.length) : found ? a.id.slice(BOTTLENECK_PREFIX.length) : a.id, instant, tech ? 'tech' : found ? 'bottleneck' : undefined)
        return
      }
      case 'tour': {
        endTour()
        const mine = tourToken
        tourActive = true
        // Stops are counted among those on the map as the tour starts: a load that changes the parts ends the tour.
        const of = a.steps.filter((s) => shownIds(s.ids).length > 0).length
        let n = 0
        for (const step of a.steps) {
          if (mine !== tourToken || disposed) return
          // A stop whose parts are all gone from the world is passed over.
          const ids = shownIds(step.ids)
          if (ids.length === 0) continue
          n++
          tourSaid = true
          opts.onTourStop?.({ n, of, caption: step.caption })
          if (selection) { selection = null; emitSelect() }
          renderCard(`<p class="tour-caption">${escapeHtml(step.caption)}</p>`)
          tourCard = true
          if (r3) {
            r3.setSelected(null)
            setFocus(groupFocus(ids))
            tourLit = true
            await r3.frame(ids, instant)
          }
          // Reduced motion drops the flight, not the time to read the caption.
          if (mine === tourToken) await sleep(TOUR_STEP_MS)
        }
        if (mine === tourToken) endTour()
        return
      }
      case 'draftProposal': {
        const p = doc.layers.plan.find((x) => x.id === a.proposalId)
        if (!p) return
        endTour()
        revealProposal = p.id
        redraw()
        const ids = [...p.buildings.map((b) => b.id), ...p.edges.map((e) => e.id)]
        if (r3) {
          setFocus(groupFocus(ids))
          await r3.frame(ids, instant)
        }
        return
      }
      case 'fog': {
        // No ids lifts the fog: the parser never yields that, so only the app asks for it.
        if (a.ids.length === 0) fogged.clear()
        else for (const id of a.ids) fogged.add(id)
        // Only the fogged parts' looks change: restyled in place, never the whole world drawn again (OF-35, LEAD 12-11).
        redraw(true)
        return
      }
      case 'reset': {
        const had = revealProposal !== undefined || fogged.size > 0
        revealProposal = undefined
        fogged.clear()
        exploded = null
        if (had) redraw(true) // a lifted fog restyles in place; a proposal no longer revealed draws anew (restyle refuses it)
        deselect()
        if (r3) {
          r3.setExploded(null)
          await r3.overview(instant)
        }
        return
      }
    }
  }

  const queue = createActionQueue(exec, undefined, { reducedMotion: () => reduced })

  // The system setting switched while the view is open is followed at once (the queue reads it before each action).
  const onMotionChange = (e: { matches: boolean }): void => {
    if (disposed || e.matches === reduced) return
    reduced = e.matches
    r3?.setReducedMotion(reduced)
  }
  if (motionQuery && typeof motionQuery.addEventListener === 'function') motionQuery.addEventListener('change', onMotionChange)
  // OF-24: keys typed in a terminal beside the world come first. The page's own keydown, so one behaviour on every OS.
  const typingHold = r3 ? createTypingHold(container.ownerDocument, container, (on) => r3?.setTypingHold(on)) : null

  /**
   * Stops what is playing: the queue, a tour (its caption and highlight cleared), a pulse, and the camera flight under
   * way, which stops where it is (its promise settles).
   */
  function cancelActions(): void {
    giveUp()
    queue.cancel()
    endTour()
    r3?.stopPulses()
    r3?.stopFlight()
  }

  function allIds(d: WorldDoc | null): string[] {
    if (!d) return []
    return [...d.buildings.map((b) => b.id), ...d.externals.map((x) => x.id), ...d.edges.map((e) => e.id)]
  }

  function on(ev: 'select', cb: (sel: WorldSelection | null) => void): () => void
  function on(ev: 'hover', cb: (id: string | null) => void): () => void
  function on(ev: 'graphics', cb: (state: WorldGraphics) => void): () => void
  function on(ev: 'select' | 'hover' | 'graphics', cb: ((sel: WorldSelection | null) => void) | ((id: string | null) => void) | ((state: WorldGraphics) => void)): () => void {
    if (ev === 'graphics') {
      const f = cb as (state: WorldGraphics) => void
      graphicsCbs.add(f)
      return () => { graphicsCbs.delete(f) }
    }
    if (ev === 'select') {
      const f = cb as (sel: WorldSelection | null) => void
      selectCbs.add(f)
      return () => { selectCbs.delete(f) }
    }
    const f = cb as (id: string | null) => void
    hoverCbs.add(f)
    return () => { hoverCbs.delete(f) }
  }

  /**
   * A regrouped world (load's `regrouped`) is built off the scene first (ThreeRenderer.prepare, DRAG-RESID option C): the
   * world shown, its selection and card stay as they are until the build is ready, then it is drawn in place. One ready
   * while the map is held waits for it to be let go (regroupWaiting), and is asked for again then: the renderer hands
   * back the build it kept.
   */
  function loadRegrouped(d: WorldDoc): void {
    if (!r3 || typeof r3.prepare !== 'function') { drawRegrouped(d); return }
    staging = d
    r3.prepare({ model: buildSceneModel(d, layers, { revealProposal, fogged }), text: sceneText(d), allEdgeLabels: layers.allLineLabels }, () => {
      if (staging !== d || disposed) return
      staging = null
      if (held()) regroupWaiting = d
      else drawRegrouped(d)
    })
  }
  /** The selection and the open building go where their files went in `d`, a regroup of `before`; none left ends each. */
  function follow(before: WorldDoc, d: WorldDoc): void {
    doc = d
    if (selection !== null && !kindMatches(selection.id, selection.kind)) {
      const to = regroupFollow(before, d, selection.id, selection.kind)
      selection = to !== null && kindMatches(to, selection.kind) ? { kind: selection.kind, id: to } : null
      emitSelect()
    }
    if (exploded !== null && !d.buildings.some((b) => b.id === exploded)) exploded = regroupFollow(before, d, exploded, 'building')
  }
  /**
   * Draws a regrouped world in place (load's `regrouped`, ls11): see WorldLoadOptions. The camera is never touched: no
   * overview, no frameOn, no flight stopped.
   */
  function drawRegrouped(d: WorldDoc): void {
    follow(doc as WorldDoc, d)
    // The open card is drawn again from the regrouped world (its files changed); a selection with none left closes it.
    renderCard(selection ? cardFor(selection) : null)
    if (!selection) baseFocus = null
    // redraw() lights the kept selection again, keeps the hovered building while it exists, and sets the open building.
    redraw()
    if (!r3) return
    // The renderer keeps a build only to be drawn: one it did not draw (the world was restyled, not redrawn) is freed.
    r3.prepare?.(null)
    if (!selection) r3.setSelected(null)
    hoverStale = hoverAt !== null
    if (hovered !== null && kindOf(hovered) === null) {
      hovered = null
      hoverNode = null
      hoverDistrict = null
      r3.setHovered(null)
      showFocus()
      for (const cb of hoverCbs) cb(null)
      hoverPick()
    }
  }

  /** Has the renderer build `making` off the scene as the switches stand now; it is drawn when it is ready. */
  function build(): void {
    const m = making
    if (!m) return
    const { prepare } = r3 as Required<ThreeRenderer> // making is only ever set with a renderer that builds
    // A load forgets the fog and the proposal revealed (show), so neither is in what is built.
    prepare({ model: buildSceneModel(m.d, layers, {}), text: sceneText(m.d), allEdgeLabels: layers.allLineLabels }, () => {
      if (making === m) land()
    })
  }
  /** The switches or the theme changed: the newest world there is, shown or still being built, is built with them. */
  function rebuild(): void {
    if (making) { build(); return }
    if (staging) { loadRegrouped(staging); return }
    const { prepare } = r3 as Required<ThreeRenderer> // only asked for with a renderer that builds
    prepare({ model: buildSceneModel(doc as WorldDoc, layers, { revealProposal, fogged }), text: sceneText(doc as WorldDoc), allEdgeLabels: layers.allLineLabels }, () => {
      if (behind) drawOrFlat(redraw)
    })
  }
  /** Draws a world whose build is ready. No caller to tell: the 2D map shows the world the 3D map could not draw. */
  function drawOrFlat(draw: () => void): void {
    try {
      draw()
    } catch (e) {
      console.error('[lumopolis] the 3D map could not draw this world', e)
      dropToFlat()
    }
  }
  /** Draws the world being built, in the view it empties if it opens one, then loads the one that waited behind it. */
  function land(): void {
    const m = making as NonNullable<typeof making>
    making = null
    if (m.opens) {
      for (const el of mapLayers) el.style.visibility = ''
      r3?.setPaused(paused)
    }
    drawOrFlat(() => {
      show(m)
      r3?.prepare?.(null) // a build the draw did not take is freed (no renderer: the draw gave the 3D map up)
      const w = next
      next = null
      if (w) load(w.d, w.o, w.follow)
      if (!coming()) arrived() // that one changed the map in place: nothing more is drawn
    })
  }
  /**
   * Waits for the world being built, and `worlds` 2 for one waiting behind it too: true once it is drawn, false when
   * what waits is cancelled or its project left. Never forced: what is left of a build and its compile, done at once,
   * was one stop of 4 s on a slow Mac.
   */
  function drawn(worlds = 1): Promise<boolean> {
    return new Promise((tell) => { waits.push({ left: worlds, tell }) })
  }
  /** Whether a world is still to be drawn. */
  function coming(): boolean {
    return making !== null || next !== null || behind || staging !== null
  }
  /** A world is drawn: those who waited for it go on, in the order they asked, and all of them once no other comes. */
  function arrived(): void {
    const all = waits
    const last = !coming()
    waits = all.filter((w) => --w.left > 0 && !last)
    for (const w of all) if (w.left <= 0 || last) w.tell(true)
  }
  /** Those who wait are told that what they wait for will not come. */
  function giveUp(): void {
    for (const w of waits.splice(0)) w.tell(false)
  }
  /** The view is empty and must be read now: what is left of the build is done at once, and it is drawn. */
  function landOpening(): void {
    if (making?.opens) land()
  }
  /** `d` in place of `w`, which waited and is never drawn: changed since what `w` changed from, and quiet if both are. */
  function instead(w: Given, d: WorldDoc, o: WorldLoadOptions): Given {
    const animateFrom = w.o.animateFrom ?? o.animateFrom
    const quiet = [w.o, o].every((x) => x.regrouped === true || x.statusOnly === true)
    const regrouped = w.o.regrouped === true || o.regrouped === true
    return {
      d, follow: regrouped || w.follow,
      o: { ...(animateFrom ? { animateFrom } : {}), ...(quiet ? (regrouped ? { regrouped: true as const } : { statusOnly: true as const }) : {}) },
    }
  }

  function load(d: WorldDoc, loadOpts: WorldLoadOptions = {}, followed = false): void {
    if (disposed) return
    if (making) {
      // Worlds that come one after another wait their turn, the newest only: each replacing the last, none would show.
      if (making.d.projectKey === d.projectKey) { next = next ? instead(next, d, loadOpts) : { d, o: loadOpts }; return }
      making = null
      next = null
      giveUp()
    }
    if (r3 && !watchArmed) { watchArmed = true; watch = setTimeout(watchTick, WATCH_TICK_MS) }
    // Any newer world replaces a regrouped one still waiting for a drag to end, and one being built, or built and kept
    // for the drag's end (the renderer holds its build): a newer regrouped world is built in its place, as is a
    // status-only one of the same parts; any other frees it.
    const building = staging ?? (typeof r3?.prepare === 'function' ? regroupWaiting : null)
    regroupWaiting = null
    staging = null
    if (loadOpts.regrouped === true && doc !== null && doc.projectKey === d.projectKey && !relaidSince(doc, d)) {
      // Built while the map is held, where the renderer builds off the scene; else it waits to be built.
      if (r3 && held() && typeof r3.prepare !== 'function') regroupWaiting = d
      else loadRegrouped(d)
      return
    }
    if (building !== null) {
      if (loadOpts.statusOnly === true && building.projectKey === d.projectKey && sameParts(building, d)) { loadRegrouped(d); return }
      r3?.prepare?.(null)
    }
    if (loadOpts.statusOnly === true && doc !== null && sameParts(doc, d)) {
      doc = d
      // redraw() lights the selection again, or the tour's or an answer's highlight (baseFocus) while none is open.
      redraw(true)
      if (selection) renderCard(cardFor(selection))
      if (!coming()) arrived() // the one waited for was dropped for this
      return
    }
    if (!r3 || typeof r3.prepare !== 'function') { show({ d, o: loadOpts }); return }
    const opens = doc === null || doc.projectKey !== d.projectKey
    if (opens) {
      if (doc !== null) {
        // Another project's map is put away now, with its card.
        cancelActions()
        deselect()
        doc = null
      }
      for (const el of mapLayers) el.style.visibility = 'hidden'
      r3.setPaused(true) // no frame of an empty map
    }
    making = { d, o: loadOpts, opens, follow: followed }
    build()
  }
  /** Shows `d` in place of the world held (load): drawn from its build when there is one. */
  function show({ d, o: loadOpts, follow: followed }: Given): void {
    // What plays stops (cancelActions, less the flight: whether it stops waits on the view kept, below).
    const played = queue.busy()
    queue.cancel()
    endTour()
    r3?.stopPulses()
    r3?.stopChanges()
    const diff = loadOpts.animateFrom ? diffWorlds(loadOpts.animateFrom, d) : null
    const motion = r3 !== null && !reduced ? diff : null
    // Removed parts leave the old scene before the redraw clears it, so they can fade out.
    if (motion) r3?.keepGhosts(motion.removed)
    // A newer world of the same project (a watched change, labels that arrived) keeps the view: the
    // camera, the open building and the selection with its card, each while its part still exists.
    // Another project starts afresh from the overview. A Re-layout moves the kept parts: the open
    // building closes, and the camera flies to the kept selection at its new spot, or to the overview.
    const same = doc !== null && doc.projectKey === d.projectKey
    const relaid = same && relaidSince(doc as WorldDoc, d)
    const had = selection !== null
    if (same && followed) follow(doc as WorldDoc, d)
    doc = d
    revealProposal = undefined
    fogged.clear()
    if (!same || relaid || (exploded !== null && !d.buildings.some((b) => b.id === exploded))) exploded = null
    const kept = same && selection !== null && kindMatches(selection.id, selection.kind) ? selection : null
    const dropped = had && kept === null
    const said = selection === null // follow told of it
    selection = kept
    if (dropped && !said) emitSelect()
    // A flight to the kept selection flies on: the redraw asks its framing again in the newer world (draw, LR13-4), so
    // the camera lands on it there; after a Re-layout the frame below re-aims it at the selection's new spot. Stopped
    // here, before the redraw, it left the camera where the world arrived, part of the way (OF-27). A play's flight and
    // one to a part gone stop; the overview below flies on from there when nothing is kept after a Re-layout or a switch.
    if (played || kept === null) r3?.stopFlight()
    // The open card is drawn again from the newer world, so labels that arrived show at once.
    if (kept || dropped) renderCard(kept ? cardFor(kept) : null)
    // redraw() lights the kept selection again.
    if (!kept) baseFocus = null
    redraw()
    if (r3) {
      if (!kept) r3.setSelected(null)
      if (!same) void r3.overview(true)
      else if (relaid) {
        if (kept) {
          const { focus, frameIds } = focusFor(kept)
          void frameOn(r3, kept, focus.ids, frameIds, reduced)
        } else void r3.overview(reduced)
      }
      if (motion) r3.animateChanges({ rise: riseIds(motion), pulse: motion.changed })
    }
    toast.show(diff ? diffSummary(diff) : '', THEMES[themeName])
  }

  return {
    load: (d, o) => load(d, o),
    loading: () => making !== null || behind,
    setLayers(l) {
      if (disposed) return
      layers = { ...layers, ...l }
      redraw(true) // naming every line builds nothing; a switch that changes what stands there is built, then drawn
      build() // the one being built takes the switch too
    },
    setRightReserve(px, from) {
      if (disposed) return
      sideReserve = px
      toast.place(lowReserve, sideReserve, cardReserve)
      r3?.setRightReserve(px, from)
    },
    setBottomReserve(px) {
      if (disposed) return
      lowReserve = px
      toast.place(lowReserve, sideReserve, cardReserve)
      r3?.setBottomReserve(px)
    },
    setCardReserve(w, h) {
      if (disposed) return
      cardReserve = [w, h]
      toast.place(lowReserve, sideReserve, cardReserve)
      r3?.setCardReserve(w, h)
    },
    setPanels(els) {
      if (!disposed) r3?.setPanels(els)
    },
    setLabelScale(s) {
      if (!disposed) r3?.setLabelScale(s)
    },
    setMarks(marks) {
      if (!disposed) r3?.setMarks(marks)
    },
    showAll() {
      if (disposed) return
      if (coming()) { void drawn(Infinity).then((ok) => { if (ok) this.showAll() }); return }
      if (selection === null && exploded === null) void r3?.overview(reduced)
    },
    setTheme(t) {
      const known = normalizeTheme(t)
      if (disposed || known === null || known === themeName) return
      themeName = known
      if (!r3) {
        if (doc) drawFallback(doc) // the 2D map takes the palette too
      } else if (typeof r3.prepare !== 'function') r3.setTheme(known, THEMES[known]) // redraws the current scene with the new palette
      else {
        // The world shown keeps its look until it is built in the new one: every theme was a whole city in one task.
        r3.setTheme(known, THEMES[known], true)
        if (doc) { behind = true; rebuild() } else build()
      }
    },
    // Lifting the fog needs no newer map: each starts without any.
    apply: (a) => {
      const run = (): Promise<void> => exec(a, { reducedMotion: reduced })
      if ((!making && !behind) || (a.type === 'fog' && a.ids.length === 0)) return run()
      const before = clicks
      return drawn(next ? 2 : 1).then((shown) => (shown && (a.type === 'fog' || before === clicks) ? run() : undefined))
    },
    // A newer batch of actions ends a tour still under way, as a newer tour does.
    play: (actions) => {
      const mine = ++plays
      endTour()
      if (!making && !behind) return queue.play(actions)
      queue.cancel()
      return drawn(next ? 2 : 1).then((shown) => (shown && mine === plays ? queue.play(actions) : undefined))
    },
    cancelActions,
    on,
    // A finding is no part of the map: what is selected is the parts it names, so a bookmark or an answer gets those.
    getSelection: () => (!selection ? [] : selection.kind === 'bottleneck' ? [...(finding(selection.id)?.parts ?? [])] : [selection.id]),
    // A map still opening opens on its overview, which shows every part.
    cameraRegion: () => (making?.opens ? allIds(making.d) : r3 ? r3.visibleIds() : allIds(doc)),
    screenPoint: (id) => { landOpening(); return r3 ? r3.screenPoint(id) : null },
    linePoints: (id) => { landOpening(); return r3 ? r3.linePoints(id) : [] },
    pickAt: (x, y) => { landOpening(); return r3 ? r3.pick(x, y) : null },
    cameraState: () => { landOpening(); return r3 ? r3.getCamera() : null },
    gestureMove(d) {
      if (!disposed) r3?.gestureMove(d)
    },
    async setCamera(s, instant) {
      if (making?.opens && !(await drawn())) return
      if (r3 && !disposed) await r3.flyTo(s, instant || reduced)
    },
    wakeNotes: () => (r3 ? r3.wakeNotes() : []),
    drawn: () => ({ layers: { ...layers }, ...withAuto(r3 ? r3.drawnCounts() : { processShells: 0, conduits: 0, changing: 0, tier: 'districts' as const, drawCalls: 0, triangles: 0, frames: 0, software: false, presented: 0, contextLost: false, drawnCamera: null, buildings: 0, districts: 0, slabs: 0, slabLooks: [], slabBlend: [], slabGain: [], boxes: 0, districtBoxes: [], perf: noPerf(), shaderErrors: 0, shown: null, arrival: 'done' as const }), wireframes: r3 ? [...wireframes] : [], shownWireframes: shownWires(), outlined: r3 ? [...outlined] : [], fading: r3 ? [...fading] : [], hot: r3 ? [...hot] : [], fogged: [...fogged], highlighted: baseFocus ? [...baseFocus.ids, ...baseFocus.edgeIds] : [], ...(making?.opens ? { arrival: 'running' as const } : {}), visual: r3 ? r3.motionState() : noVisual() }),
    resetView() {
      cancelActions()
      deselect()
      exploded = null
      if (fogged.size > 0) { fogged.clear(); redraw(true) } // restyled in place (OF-35)
      if (r3) {
        r3.setExploded(null)
        void r3.overview(reduced)
      }
    },
    setPaused(p) {
      if (disposed) return
      paused = p
      r3?.setPaused(p || restoring || making?.opens === true)
    },
    requestFrame() {
      if (!disposed) r3?.requestFrame()
    },
    holdLoops(held) {
      if (!disposed) r3?.holdLoops(held)
    },
    loopState: () => (disposed || !r3 ? null : r3.loopState()),
    setBloom(on) {
      if (!disposed) r3?.setBloom(on)
    },
    coverage: () => (disposed || !r3 ? null : r3.coverage()),
    lineReach: () => (disposed || !r3 ? null : r3.lineReach()),
    perf: () => ({ ...(r3 ? r3.perf() : noPerf()), auto: quality === 'auto' }),
    setQuality(q) {
      if (disposed || q === quality) return
      quality = q
      if (!r3) return
      setTier((gov as Governor).choose(q))
      r3.setLadder(q === 'auto')
    },
    setWorking(on) {
      r3?.setWorking(on) // none after dispose: r3 is gone
    },
    perfBegin() {
      r3?.perfBegin()
    },
    perfEnd: () => (r3 ? r3.perfEnd() : { ...frameStats([]), firstUses: [], releases: [], worstFrame: null, worstParts: null, frameParts: [], p95Parts: null, rungChanges: [] }),
    setTitle(t) {
      if (disposed || t === title) return
      title = t
      nameCanvas()
      if (!r3) redraw()
    },
    dispose() {
      if (disposed) return
      disposed = true
      making = null
      next = null
      offLayoutDragEnd()
      clearTimeout(watch)
      clearTimeout(restoreWait)
      cancelActions()
      unwireCanvas()
      if (motionQuery && typeof motionQuery.removeEventListener === 'function') motionQuery.removeEventListener('change', onMotionChange)
      typingHold?.dispose()
      container.removeEventListener('click', onFallbackClick)
      container.removeEventListener('keydown', onKeyDown)
      selectCbs.clear()
      hoverCbs.clear()
      toast.dispose()
      r3?.dispose()
      r3 = null
      leaveBudget()
      if (container.querySelector('section.world-fallback')) container.innerHTML = ''
      doc = null
    },
  }
}
