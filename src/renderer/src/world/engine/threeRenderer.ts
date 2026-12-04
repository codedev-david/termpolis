// Lumopolis drawing layer: every Three.js call lives here. It draws a SceneModel (sceneModel.ts)
// plus the label strings the viewer hands it, and knows nothing about WorldDocs. Ported from the
// brainstorm prototype (world-relationships.html): bloom, fog, starfield and dust, CSS2D labels,
// OrbitControls plus WASD/QE, double-click explode, flow pulses, fat invisible picking tubes and
// focus dimming. Unit-tested with only the GPU boundary faked (WebGLRenderer and the composer's
// passes: tests/renderer/world/threeHarness.ts) under the 100% coverage gate; e2e checks the pixels.
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { BACKDROP_ORDER, batchable, batchCapacity, batchRank, buildingNamesShown, districtsOf, endHeight, fillKey, floorLabelsShown, focusHolds, groupBatches, heldTier, LINE_ORDER, ownTier, packetKey, PLATFORM_ORDER, partDrawn, poolChanges, slabSeams, slabsFor, tierPick, transparentOrder, writesDepth, type PartKind, type Slab } from './batching'
import { slabLook, slabSignals, type SlabLook, type SlabSignals } from './slabSignals'
import { createCameraRig, type FlightState, type Vec3 as RigVec } from './cameraRig'
import { createChangeAnimator } from './changeAnimation'
import { focusOpacity } from './interaction'
import { GRID_CELL, groundGridSize, zoomTierAt, type ZoomTier, backOffs, CONTROLS_DAMPING_RATE, bufferRatio, busyness, clamp, clampIntoView, districtNameHalf, easeArea, easeShare, FLOOR_RISE_RATE, FLOOR_TURN_RATE, FOG_RATE, frameStep, MAX_FRAME_DT, edgeLabelSize, SOFTWARE_FRAME_DT, SOFTWARE_FENCE_MAX_MS, softwareLoopPace, LOOP_PACE, type LoopPace, softwareRenderer, fitDistance, fitView, fogDensity, freeArea, inFreeArea, nameBudget, overviewDir, LABEL_GAP, LABEL_KEEP_GAP, LABEL_MIN_OPACITY, placeLabels, readableOpacity, sameArea, toleratedPick, turnAcross, turnGround, viewFrame, type FreeArea, type LabelCandidate, type Nudge, type Rect, type ScreenBox, type V3 } from './viewMath'
import { shrunk, TIER_LOOK, tierPixelRatio, type TierName } from './tierBudget'
import { WINDOW_FRAMES, WINDOW_MS } from './qualityGovernor'
import { timedUpdate } from './timedDamping'
import { type CachedLineShot, createLineShotCache, lineShotKey, reaim } from './lineShotCache'
import { createFrameSampler, frameStats, type FrameStats } from './frameSampler'
import { HEAT_COLOR, heatMix, type SceneBuilding, SceneConduit, SceneDistrict, SceneModel, SceneOrb, Vec3 } from './sceneModel'
import type { Theme, ThemeName } from './themes'
import { screenRect } from './screenRect'
import { seededRandom, seedOf } from './seededRandom'
import { backdropOf, type BackdropGeometry } from './backdropGeometry'
import { chunksOf, nearAudit, PICK_CHUNK, pickNear, pickOf, pickStamp, piecesNear, piecewise, stampHolds, worldBallsInto, type PickChoice, type PickKinds, type PickStamp } from './nearRaycast'

/** Label strings and presentation lookups. The viewer derives these from the doc; the renderer only prints them. */
export interface SceneText {
  /** Building and orb captions, already chosen by the viewer (job name or technology, plus any tag). */
  labels: Record<string, string>
  /** Floor captions per building, bottom floor first. */
  floors: Record<string, string[]>
  /** District subtitles. The district name comes from the scene model. */
  districts: Record<string, string>
  /** Edge captions. */
  edges: Record<string, string>
  /** Process shells: caption and colour per process id. */
  processes: Record<string, { label: string; color: string }>
  /** Packet shape per cargo id. */
  cargoShapes: Record<string, 'cube' | 'sphere' | 'octa' | 'tetra'>
  /** How many lines meet at each building or orb: at a distance, only the busiest are named (semantic zoom). */
  importance: Record<string, number>
}

/** What a click or hover picks: a building or external, a line, or (at the districts tier) a district's slab. */
export type RenderPick = { kind: 'node'; id: string } | { kind: 'edge'; id: string } | { kind: 'district'; id: string }
/**
 * What to light. `hover`: the focus of a hovered building (it shows fewer line labels). `passive`:
 * lines whose labels let a click through to the building under them (a busy building's hover labels
 * gather over it); the others stay clickable.
 */
/** `held`: on a hover, whether the focus under it holds the buildings tier (focusHolds). */
export interface RenderFocus { ids: Set<string>; edgeIds: Set<string>; hover?: boolean; passive?: Set<string>; held?: boolean }

export interface RendererOptions {
  /**
   * The tier to draw at (look spec §5): High, Low or Flat, or 'auto' for the one the context starts at, High on a GPU
   * and Flat in software. setTier changes it later.
   */
  quality: TierName | 'auto'
  reducedMotion: boolean
  /** An edge's floating label was clicked. */
  onEdgeLabel?: (edgeId: string) => void
  /**
   * Pixels on the right of the view that a panel covers (the legend): the overview and close-ups
   * frame the city in the rest, and the picture's centre moves to the middle of the rest.
   */
  rightReserve?: number
  /**
   * Pixels at the bottom of the view that a panel covers (the ask bar): kept out of the overview's
   * and the close-ups' fit the same way, and district names stay above it.
   */
  bottomReserve?: number
  /** The WebGL context was lost (a GPU reset, a driver restart): nothing is drawn until it comes back. */
  onContextLost?: () => void
  /** The lost context came back: the last world drawn has been built again on it. */
  onContextRestored?: () => void
  /**
   * The browser still gave a smaller drawing buffer than asked for after the pixel ratio stepped down four times (look
   * spec §5.3): the GPU cannot hold even the smallest one, and frames draw only part of the view, or nothing.
   */
  onBufferShrunk?: () => void
  /**
   * Test only (the e2e harness, through WorldView under the worldProbe test flag; never set in use): how many times
   * its real length the first frame is made to take, read when it is drawn. Above 1, the frame waits out the rest
   * before firstFrameMs is timed, so a first-frame regression can be staged to prove the e2e guard catches it.
   */
  firstFrameSlowdown?: () => number
  /**
   * A window of frame times (look spec §5.1): every WINDOW_FRAMES counted frames, or once they cover WINDOW_MS,
   * whichever comes first, with the time its counted frames cover. A tier change starts a new window.
   */
  onFrameWindow?: (stats: FrameStats, spanMs: number) => void
  /**
   * The map came to rest: the first frame after one that moved (the camera, the view's area as a panel grows or
   * shrinks, a part rising or falling) or that drew a change at once (reduced motion's jumps), in which nothing moves
   * but the looping motions, which never stop, and nothing new is drawn. A pointer
   * held still over the map may be over another part now than when it last picked: the viewer picks its hover again
   * here after a regroup (ls11).
   */
  onRest?: () => void
}

export interface ThreeRenderer {
  readonly canvas: HTMLCanvasElement
  draw(model: SceneModel, text: SceneText, allEdgeLabels: boolean): void
  /**
   * The strip on the right the legend covers has changed (it opened or closed): fit the city to the rest.
   * `from`: the view width from which the strip is kept clear (by default three times the strip).
   */
  setRightReserve(px: number, from?: number): void
  /** The strip at the bottom the ask bar covers has changed (its height): fit the city to the rest. */
  setBottomReserve(px: number): void
  /**
   * The open card's box from the view's top left corner (its width and height, gaps included; 0, 0
   * when no card is open): a focus, a line's close-up or a tour step fits the city around it.
   */
  setCardReserve(w: number, h: number): void
  /**
   * The panels drawn over the view (the legend, the ask bar, the card, the toolbar): no map label is
   * drawn under one, nor cut off at the view's edge. Their boxes are measured again as they change.
   */
  setPanels(els: readonly HTMLElement[]): void
  /** How many times their base size the map's labels are drawn (1, more on a big screen: uiScale). */
  setLabelScale(s: number): void
  setTheme(name: ThemeName, theme: Theme): void
  setFocus(focus: RenderFocus | null): void
  /** The selected building or line (its card is open), or null. */
  setSelected(id: string | null): void
  setExploded(id: string | null): void
  /**
   * Flies to frame the given node and edge ids. Resolves when the flight lands. With `around`, a
   * single building is framed with those parts (its neighbours) in view as well.
   */
  frame(ids: string[], instant: boolean, around?: string[]): Promise<void>
  overview(instant: boolean): Promise<void>
  /** Where the camera stands and what it looks at now (a bookmark saves it). */
  getCamera(): { pos: [number, number, number]; target: [number, number, number] }
  /** Flies the camera to a saved pose (`instant`: lands at once) and leaves it there. */
  flyTo(pose: { pos: [number, number, number]; target: [number, number, number] }, instant: boolean): Promise<void>
  /** Runs a bright pulse along each edge in turn. Resolves when the last one arrives. */
  pulse(edgeIds: string[], instant: boolean): Promise<void>
  stopPulses(): void
  /** Ends a camera flight under way where the camera is now; its promise settles. Nothing when none is. */
  stopFlight(): void
  pick(clientX: number, clientY: number): RenderPick | null
  setCursor(pointer: boolean): void
  /** The building or external under the pointer (null: none). Its name shows at any distance. */
  setHovered(id: string | null): void
  /** Node and edge ids whose anchor is inside the camera frustum. */
  visibleIds(): string[]
  /** Whether building or orb `id` shows at the tier drawn: drawn itself, or under its district's slab, which stands for it from far away. */
  isShown(id: string): boolean
  /**
   * A point on screen, in client pixels, where a click picks the node: its top floor's centre (an
   * orb's centre) when nothing stands in front of it, else the first of its other floors' centres
   * and roof corners that pick() gives to this node. Null when it is not drawn, or no such point is
   * in view (hidden behind other buildings or a conduit's pick tube). For a line: a point along it
   * over open ground (no building along the ray) where a click picks the line, or null.
   */
  screenPoint(id: string): { x: number; y: number } | null
  /** Points of line `id` (client pixels) that are on screen with no building in front of them: where it can be seen. */
  linePoints(id: string): Array<{ x: number; y: number }>
  /**
   * How many process shells and conduits the last draw put up, and how many changes are still animating (as of
   * now: the changes run on the wall clock, so a count read between frames is not a frame old). `frames`: how many
   * frames have been drawn since the renderer was built (nothing is drawn while nothing changes). `software`: the
   * context is drawn in software (softwareRenderer), as read when it was made or last came back. `drawnCamera`: the
   * camera the last presented frame showed (null before the first), so a move is known drawn, not only made.
   */
  drawnCounts(): { processShells: number; conduits: number; changing: number; tier: ZoomTier; drawCalls: number; triangles: number; buildings: number; districts: number; slabs: number; slabLooks: SlabSignals[]; frames: number; software: boolean; presented: number; contextLost: boolean; drawnCamera: { pos: [number, number, number]; target: [number, number, number] } | null; perf: RendererPerf }
  /**
   * Reduced motion was switched on or off while the view is open. On: the looping motions stand still at once, and
   * a flight, a pulse or a change under way ends where it was going; the next flights land at once. Off: they move again.
   */
  setReducedMotion(reduced: boolean): void
  /** Draws the next frame though nothing changed (a capture of the canvas reads what was drawn last: an idle view drew it long ago). */
  requestFrame(): void
  /**
   * TEST ONLY (the world probe; no product path calls it): holds the looping motions and the opening turn where they
   * stand (true), as softwareLoopPace's hold does, or lets them go on from there (false). Holding stops their clock; it
   * changes nothing drawn.
   */
  holdLoops(held: boolean): void
  /**
   * TEST ONLY: the looping motions' clock (seconds), the first dust point's height, the camera's turn (azimuth, radians),
   * the hold, and whether softwareLoopPace's own hold held them on the last frame drawn (`paced`, as that frame read it).
   */
  loopState(): LoopState
  /** TEST ONLY: the next frames are drawn with the tier's bloom (true) or without it (false); the composer's other passes run. */
  setBloom(on: boolean): void
  /** TEST ONLY: where the frame's backdrop (ground grid, stars, dust) and a box for each object of its layers that three draws fall on the canvas, in CSS pixels. */
  backdrop(): BackdropGeometry
  /**
   * TEST ONLY: the ground grid's width (null before the first draw), the width the overview's last fit asks for
   * (groundGridSize), and how many times a resize's size has held (the settles run, armSettle): a check tells a grid
   * sized at a settle from one sized by a resize on the way.
   */
  groundGrid(): GroundGridState | null
  /** The four looping motions as they stand now (radians, or the pulse's level; all four hold still under reduced
   *  motion), and what the last draw put up: bloom, the star and dust points, the platforms and their lamps, each
   *  building's floor captions bottom to top, the orbs, the opened building and its gap, the camera flight, and how
   *  many line labels show. */
  motionState(): MotionState
  /** Takes these buildings out of the current scene to fade out (call before draw() clears it). */
  keepGhosts(ids: string[]): void
  /** After a draw: these buildings rise from the ground, these flash their glow. */
  animateChanges(c: { rise: string[]; pulse: string[] }): void
  /** Ends every rise, pulse and fade at once and frees the faded parts. */
  stopChanges(): void
  /**
   * Stops (true) or restarts (false) the render loop. Something covering the whole view (the World
   * home, the loading screen, a minimised window) pauses it, so a hidden scene costs no frames. Nothing
   * waits on a frame that will not come: a camera flight under way lands where it was going and a pulse
   * ends (their promises settle), and while paused a new flight lands at once and a new pulse is skipped;
   * a change (a rise, a flash) waits and goes on after the restart. Unpaused, a frame is drawn only while
   * something moves or has just changed (an idle city draws nothing).
   */
  setPaused(paused: boolean): void
  /** The frame times alone, as drawnCounts().perf gives them, without the rest of its count (a cheap read for the readout). */
  perf(): RendererPerf
  /**
   * Draws at another quality tier (look spec §5) from the next frame, without building the city again: its pixel
   * ratio and budget, the composer (freed at Flat), the bloom's size and the dust. The frames after it are not counted.
   */
  setTier(tier: TierName): void
  /** Starts a frame-time window for the e2e harness (look spec §6.1): the counted gaps from now on. */
  perfBegin(): void
  /** Ends the window perfBegin started, and gives its frame times (no frames when none was started). */
  perfEnd(): FrameStats
  dispose(): void
}

// Rendering constants per theme that the plain theme data does not carry (prototype values).
interface Extras {
  fill: number; fillOpacity: number; fillGlow: number; platformOpacity: number; ghost: number
  seal: number; amber: number; grid: number; gridOpacity: number; bloom: number; fogTint: number
}
const EXTRAS: Record<ThemeName, Extras> = {
  neon: { fill: 0x0b1220, fillOpacity: 0.88, fillGlow: 0.16, platformOpacity: 0.92, ghost: 0x93c5fd, seal: 0x4ade80, amber: 0xfbbf24, grid: 0x1e3a5f, gridOpacity: 0.35, bloom: 1.05, fogTint: 0xcbd5e1 },
  blueprint: { fill: 0x0b2a4a, fillOpacity: 0.22, fillGlow: 0.06, platformOpacity: 0.45, ghost: 0xbfdbfe, seal: 0x99f6e4, amber: 0xfde68a, grid: 0x60a5fa, gridOpacity: 0.35, bloom: 0.75, fogTint: 0xe0f2fe },
  glass: { fill: 0xcbd5e1, fillOpacity: 0.32, fillGlow: 0.28, platformOpacity: 0.8, ghost: 0xbfdbfe, seal: 0x6ee7b7, amber: 0xfcd34d, grid: 0x374151, gridOpacity: 0.4, bloom: 0.5, fogTint: 0xf1f5f9 },
}

const STYLE_ID = 'lumopolis-world-style'
const CSS = `
.lw-labels{position:absolute;top:0;left:0;z-index:0;pointer-events:none;--lw-s:1}
.lw-district{font:700 calc(15px * var(--lw-s)) system-ui,sans-serif;letter-spacing:.13em;text-transform:uppercase;text-shadow:0 0 .8em currentColor;white-space:nowrap;text-align:center}
.lw-district span{display:block;font-size:.8em;letter-spacing:.08em;font-weight:500;opacity:.8;text-shadow:none}
.lw-district.lw-on-solid{text-shadow:0 0 2px rgba(0,0,0,.95),0 0 .3em rgba(0,0,0,.9),0 0 .7em rgba(0,0,0,.75),0 0 1.1em rgba(0,0,0,.5)}
.lw-bldg{font:calc(12px * var(--lw-s)) system-ui,sans-serif;color:#e2e8f0;padding:.17em .67em;border-radius:.5em;background:rgba(3,7,18,.65);border:1px solid rgba(148,163,184,.25);white-space:nowrap}
.lw-floor{font:calc(12px * var(--lw-s)) system-ui,sans-serif;color:#e2e8f0;padding:.08em .5em;border-radius:.33em;background:rgba(3,7,18,.82);border-left:2px solid #38bdf8;white-space:nowrap;opacity:0}
.lw-edge{font:calc(12px * var(--lw-s)) system-ui,sans-serif;padding:.17em .58em;border-radius:99px;background:rgba(3,7,18,.85);border:1px solid;white-space:nowrap;pointer-events:auto;cursor:pointer}
.lw-edge:hover{background:rgba(30,41,59,.95)}
.lw-proc{font:calc(12px * var(--lw-s)) system-ui,sans-serif;padding:.08em .58em;border-radius:.33em;background:rgba(3,7,18,.8);border:1px dashed;white-space:nowrap}
`

const FLOOR_W = 5
/**
 * How long the view's size must hold before the drawing buffer is fitted to it, once the view has drawn (resize).
 * Fitting the buffer gives the canvas a new size, which waits for the frames the GPU still has to draw (in software
 * rendering, a frame of a big world: 250 ms and more), so a pane divider dragged, which resizes the view every frame,
 * stretches the buffer it has over the new size and has it fitted once, when the drag holds still.
 */
export const BUFFER_SETTLE_MS = 150
// RZAB3, NEVER LANDS (OPENDIFF, symmetric in both arms): each settle task's and each search slice's own ms, from the
// task's first line to its last (a slice's ms takes in the job's completion: keepSearch, the refit and wake).
type Rz3 = { tasks: Array<{ kind: 'settle' | 'slice'; start: number; ms: number; job: number; last: boolean }>; jobs: { started: number; done: number; staleSlices: number }; pending: () => boolean; ray: { calls: number; cands: number; ms: number } }
function rz3(): Rz3 {
  const g = globalThis as unknown as { __rz3?: Rz3 }
  if (!g.__rz3) g.__rz3 = { tasks: [], jobs: { started: 0, done: 0, staleSlices: 0 }, pending: () => false, ray: { calls: 0, cands: 0, ms: 0 } }
  return g.__rz3
}
// RZAB5, NEVER LANDS (OPENDIFF, head only, descriptive): see patch5.py's docstring.
type Rz5 = { calls: number; tri: number; whole: number; fb: number; refresh: number[]; retakes: number }
function rz5(): Rz5 {
  const ray = rz3().ray as Rz3['ray'] & { r5?: Rz5 }
  if (!ray.r5) ray.r5 = { calls: 0, tri: 0, whole: 0, fb: 0, refresh: [], retakes: 0 }
  return ray.r5
}
// RZAB6 DIAG-D, NEVER LANDS (OPENDIFF, head only, descriptive): see patch6.py's docstring.
type Rz6Slice = { ms: number; guard: number; rayMs: number; rays: number }
type Rz6 = { frames: number[]; resizes: unknown[]; lastSliceEnd: number; lastSlice: Rz6Slice | null; searches: unknown[]; lastSearchEnd: number }
function rz6(): Rz6 {
  const ray = rz3().ray as Rz3['ray'] & { r6?: Rz6 }
  if (!ray.r6) ray.r6 = { frames: [], resizes: [], lastSliceEnd: -1, lastSlice: null, searches: [], lastSearchEnd: -1 }
  return ray.r6
}
// RZDIAG8, NEVER LANDS (OPENDIFF, head only, descriptive): for each look a search tries, the rays cast after the look's
// outcome for the search was already decided, by a predicate on what the search holds when the ray is cast. See
// score8.py's docstring (OPENDIFF scratch). Nothing here changes what the search does.
type Rz8Search = { job: number; t0: number; t1: number; looks: number; rays: number; strict: number; relax: number; self: number; found: number[] | null; L: Array<Array<number | string>>; cut: number }
type Rz8Ctx = { s: Rz8Search | null; phase: number; best: number; mid: boolean }
function rz8(): { searches: Rz8Search[] } {
  const ray = rz3().ray as Rz3['ray'] & { r8?: { searches: Rz8Search[] } }
  if (!ray.r8) ray.r8 = { searches: [] }
  return ray.r8
}
const rz8C: Rz8Ctx = { s: null, phase: 0, best: Infinity, mid: false }
let rz8Ctx: Rz8Ctx | null = null
let rz8Job = -1
const RZ8_LOOKS = 3000
// The look's outcome for the search when endsHidden answers `v`, by lineSearch's own rules: 'R' the look is returned,
// 'B<score>' it becomes the best so far, 'N' nothing changes (`mid`: the arch's middle in sight, phase 2 only).
function rz8Out(phase: number, best: number, v: number, mid: boolean): string {
  if (phase === 1) return v === 0 ? 'R' : 'N'
  if (v === 0 && mid) return 'R'
  const score = v === 0 ? 0.5 : v
  return score < best ? `B${score}` : 'N'
}
// Decided: every answer endsHidden can still give (`h` hidden so far, ends k..n-1 not yet known, counting stops at
// `most`) gives the same outcome. `midKnown` false (strict): the arch's middle counts as unknown, as lineSearch tests
// it only after the rays; true (relaxed): it is known, a ray-free test that could run first.
function rz8Decided(c: Rz8Ctx, h: number, k: number, n: number, most: number, midKnown: boolean): boolean {
  let first = ''
  const ms = midKnown || c.phase === 1 ? 1 : 2
  for (let x = 0; x <= n - k; x++) {
    const v = Math.min(h + x, most)
    for (let j = 0; j < ms; j++) {
      const o = rz8Out(c.phase, c.best, v, ms === 1 ? c.mid : j === 0)
      if (first === '') first = o
      else if (o !== first) return false
    }
  }
  return true
}
function rz8Look(c: Rz8Ctx, most: number, n: number, rays: number, strictAt: number, relaxAt: number, v: number, ends: string): void {
  const s = c.s as Rz8Search
  s.looks++
  s.rays += rays
  s.strict += strictAt < 0 ? 0 : rays - strictAt
  s.relax += relaxAt < 0 ? 0 : rays - relaxAt
  if (s.L.length < RZ8_LOOKS) s.L.push([c.phase, c.best === Infinity ? -1 : c.best, most, n, c.mid ? 1 : 0, rays, strictAt, relaxAt, v, ends])
  else s.cut++
}
// RZDIAG9, NEVER LANDS (OPENDIFF, head only, descriptive): see patch9.py's and score9.py's docstrings (OPENDIFF scratch).
type Rz9 = { dict: Record<string, string[]>; ix: Record<string, Map<string, number>>; L: Array<Array<number | string>>; T: Array<Array<number | string>>; self: number; err: number; cutL: number; cutT: number }
function rz9(): Rz9 {
  const ray = rz3().ray as Rz3['ray'] & { r9?: Rz9 }
  if (!ray.r9) ray.r9 = { dict: {}, ix: {}, L: [], T: [], self: 0, err: 0, cutL: 0, cutT: 0 }
  return ray.r9
}
const RZ9_LOOKS = 12000
const RZ9_TICKS = 6000
const RZ9_KEYS = false // RZDIAG9b: the look keys were RZDIAG9's (memo measured there); off so the timeline's clock is the product's
const rz9F = new Float64Array(1)
const rz9U = new Uint32Array(rz9F.buffer)
class Rz9H {
  a: number
  b: number
  constructor() {
    this.a = 0xdeadbeef
    this.b = 0x41c6ce57
  }
  w(x: number): this {
    this.a = Math.imul(this.a ^ x, 2654435761)
    this.b = Math.imul(this.b ^ x, 1597334677)
    return this
  }
  f(x: number): this { rz9F[0] = x; return this.w(rz9U[0]).w(rz9U[1]) }
  s(x: unknown): this {
    const t = x === undefined ? '\u0000u' : x === null ? '\u0000n' : String(x)
    this.w(t.length)
    for (let i = 0; i < t.length; i++) this.w(t.charCodeAt(i))
    return this
  }
  m(e: ArrayLike<number>): this {
    this.w(e.length)
    for (let i = 0; i < e.length; i++) this.f(e[i])
    return this
  }
  v(p: { x: number; y: number; z: number }): this { return this.f(p.x).f(p.y).f(p.z) }
  hex(): string {
    let a = Math.imul(this.a ^ (this.a >>> 16), 2246822507)
    a ^= Math.imul(this.b ^ (this.b >>> 13), 3266489909)
    let b = Math.imul(this.b ^ (this.b >>> 16), 2246822507)
    b ^= Math.imul(this.a ^ (this.a >>> 13), 3266489909)
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
  }
}
function rz9Ix(r: Rz9, kind: string, hex: string): number {
  const d = r.dict[kind] || (r.dict[kind] = [])
  const ix = r.ix[kind] || (r.ix[kind] = new Map())
  let i = ix.get(hex)
  if (i === undefined) {
    i = d.length
    d.push(hex)
    ix.set(hex, i)
  }
  return i
}
function rz5Prims(o: THREE.Object3D): number {
  const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined
  if (!g) return 0
  const pos = g.getAttribute('position')
  const n = g.index ? g.index.count : (pos ? pos.count : 0)
  const im = o as unknown as { isInstancedMesh?: boolean; count: number }
  return ((o as THREE.Mesh).isMesh ? n / 3 : n) * (im.isInstancedMesh ? im.count : 1)
}
function rz5Tested(objs: THREE.Object3D[], parts: number[][], fell: boolean): void {
  const r = rz5()
  let tri = 0
  let whole = 0
  objs.forEach((o, i) => {
    const w = rz5Prims(o)
    whole += w
    const ks = parts[i]
    if (ks && piecewise(o)) {
      const n = (o.geometry.index as THREE.BufferAttribute).count
      const span = PICK_CHUNK * 3
      for (const k of ks) tri += (Math.min(n, (k + 1) * span) - k * span) / 3
    } else tri += w
  })
  r.calls++
  r.whole += whole
  r.tri += tri + (fell ? whole : 0)
  if (fell) r.fb++
}
/**
 * The longest slice of a line close-up's search that the settle owes runs in one task (lineShot): the search goes on in
 * the tasks after the settle's, a slice each, so no task of a drag's end carries a whole search (tens of looks tried,
 * each with its rays), and a frame or an input can come between two slices.
 */
export const SEARCH_SLICE_MS = 8
/** The browser's task scheduler, where it has one (scheduler.postTask): the part a line close-up's search uses. */
interface TaskScheduler { postTask(task: () => void, options: { priority: 'user-visible' }): Promise<unknown> }
/** A changed part's outline shell is this much larger than the building. */
const OUTLINE_SCALE = 1.08
/** A removed part's opacity pulse: between 0.15 and 0.45. */
const FADE_MID = 0.3
const FADE_AMP = 0.15
const ORB_R = 2.2
/** A framing on screen: what it frames, the neighbours kept in view, and the side it looks from. */
interface Framing { ids: string[]; around: string[] | undefined; from: THREE.Vector3 }
const v3 = (v: THREE.Vector3): RigVec => [v.x, v.y, v.z]

/** How steeply a line's close-up may look down (height over ground distance), tried in turn until the arch is in sight. */
const LINE_LIFTS = [0.7, 1, 2, 4]
/** How far a line's close-up may step back at each lift (times the fitted distance), tried in turn. */
const LINE_BACKS = [1, 1.4, 1.9]
/** How far clear of every building a line's camera stands, as a share of its distance to the line. */
const LINE_CLEAR = 0.45
/**
 * When no near, clear view of a line shows both its ends, the close-up looks again from more sides
 * (LINE_TURNS degrees off straight across the line), lower as well as higher (LINE_WIDE_LIFTS, each
 * from every side before the next), and further out (each LINE_BACK_STEP times the last, up to the
 * controls' reach, in at most LINE_BACK_MOST looks: longer steps where the reach is far) until both
 * ends show. Every one of these looks is tried (at most 5 x 6 x 8): a view that shows both ends is
 * never missed for want of time, and the cost of a click stays bounded however tall or busy the city.
 */
const LINE_TURNS = [0, 180, 45, -45, 135, -135]
const LINE_WIDE_LIFTS = [0.45, ...LINE_LIFTS]
const LINE_BACK_STEP = 1.3
const LINE_BACK_MOST = 8
/**
 * How many floors below the top a line's close-up probes on each end building (lineProbes), spread
 * down its height, besides the top floor and the roof's corners: a 40-floor end costs no more clicks
 * to test than a 4-floor one.
 */
const LINE_LOW_PROBES = 3
/** How far inside the free part of the view (pixels) a line's end must show: not on a panel's edge. */
const END_INSET_PX = 12
/**
 * How near a line's end (world units; at most a fifth of the line's span) a click on the line still
 * picks the building or orb there: a busy building's lines all rise from its roof, and a click just
 * above the roof is meant for the building.
 */
const LINE_END_SNAP = 2.5
/**
 * In front of a building, a line takes the click only where the ray passes within LINE_REACH times
 * its drawn radius of it (at least MIN_LINE_REACH world units): its fat pick tube is there to make a
 * thin line clickable over open ground, not to cover the building behind it.
 */
const LINE_REACH = 2
const MIN_LINE_REACH = 0.5
/**
 * The camera's vertical field of view (degrees) over the view's own height. With a bottom reserve the
 * camera's picture is taller than the view (stretchFov), at the same scale.
 */
const BASE_FOV = 55
/**
 * How far the camera stands from the city at the overview of a prototype-sized world (about ten
 * buildings). A bigger world puts the camera further out; the line widths, packet sizes and zoom
 * limit scale from this so a big repository reads like the prototype.
 */
const PROTO_OVERVIEW = 120
/**
 * The view a world's scale is worked out in (worldScale): a laptop's pane, no panels open, the district names at their
 * unmeasured width. The world's own size, so its lines are as wide whatever the pane's shape, the panels' room or
 * the order the draws came in.
 */
const SCALE_VIEW_W = 1280
const SCALE_VIEW_H = 800
/** Room round the city at the overview: the whole city fills the picture with a tenth to spare. */
const OVERVIEW_MARGIN = 1.1
/** The camera's far plane for a world of ordinary size; a bigger overview pushes it out (fitOverview). */
const CAMERA_FAR = 3000
/** The near plane is at least this share of the far one, so the depth buffer keeps its precision as the far plane moves out. */
const NEAR_PER_FAR = 1 / 30000
/** The starfield's shell: its inner and outer radius at scale 1. */
const STAR_INNER = 500
const STAR_OUTER = 1400
/**
 * The stars' inner radius is at least this many times the overview's distance from the middle, so the camera stays
 * inside the shell and no star comes between it and the city. An overview up to 400 away keeps the stars as they were.
 */
const STAR_ROOM = 1.25
/** A star's size at scale 1; a starfield pushed out grows its stars with it, so they show as large as before. */
const STAR_SIZE = 1.6
/** Half the width of a district's name on screen ("6 PARTS · 14 FILES"), kept in the overview. */
const DISTRICT_NAME_HALF_PX = 64
/** A district's name keeps this many pixels from the edge of the view. */
const LABEL_VIEW_INSET = 4
/** A district name's type size at scale 1 (.lw-district), and the room across it keeps from a label on its row, in that size. */
const DISTRICT_FONT_PX = 15
const DISTRICT_ROW_GAP_EM = 1.5
/** Room round a clicked building and its neighbours. */
const CLOSE_UP_MARGIN = 1.2
/** The closest a click flies to a building: the prototype's framing distance (28 out, half that up). */
const CLOSE_UP_MIN = 28 * Math.hypot(1, 0.5)
/** How far a building's name reaches above its point on screen at scale 1: half its height and the view's inset. */
const NAME_ROOM_PX = 16
/** How many times a close-up works its names' room out again at the distance it was pushed back to (nameRoomFit). */
const NAME_ROOM_REFITS = 4
/**
 * Line and packet sizes grow with the world (scale) up to this, so a big city's lines stay lines:
 * past it, dozens of fat tubes meeting at one building bloom into a white or pink glare.
 */
const MAX_LINE_SCALE = 1.5
/** The faintest a line gets in a very busy city, and the least of the theme's glow it keeps. */
const MIN_TUBE_OPACITY = 0.07
const MIN_BLOOM = 0.5
/** The most line labels a hovered building shows at once, and a selection; none overlaps another. */
const HOVER_EDGE_LABELS = 6
const FOCUS_EDGE_LABELS = 10

type LabelKind = 'district' | 'bldg' | 'floor' | 'proc'
/** What loopState reports (TEST ONLY, the painted check's loop hold). */
export interface LoopState { loopTime: number; dustY: number; turnAngle: number; held: boolean; paced: boolean }
export type { BackdropGeometry }
/** What motionState reports: read from the objects the renderer already drew, never drawn for it. */
export interface MotionState {
  ringAngle: number; fogDrift: number; wirePulse: number; selectionRingAngle: number
  bloom: boolean; stars: number; dust: number
  /** Each district platform's number of sides, and how many district lamps pool light. */
  platformSides: Record<string, number>; platformLights: number
  /** Each building's floor captions, bottom to top. */
  floorOrder: Record<string, string[]>
  orbs: string[]
  /** The opened building, and how far its top floor has lifted off its closed place. */
  exploded: string | null; explodeGap: number
  flight: FlightState
  lineLabels: number
  /** Drawn in software, frames too dear for the share hold the looping motions where they stand (softwareLoopPace). */
  loopsHeld: boolean
}
/**
 * dim: the focus dimming (1 or 0.2); lit: its part is hovered or selected, so the label shows at any
 * distance. key: its name in the label placement (placeLabels).
 */
interface LabelRec { o: CSS2DObject; kind: LabelKind; dim: number; lit: boolean; key: string }
interface NodeRec {
  id: string; group: THREE.Group; floors: THREE.Group[]; floorLabels: (LabelRec | null)[]
  mats: THREE.Material[]; labels: LabelRec[]; height: number; anchor: THREE.Vector3; orb: boolean
  exploded: boolean
  flow?: { line: THREE.Line; y0: number; y1: number; dots: THREE.Mesh[] }
}
interface Packet { s: THREE.Mesh; t: number; sp: number }
/** A part of a building that may be drawn in a batch: a floor's box and seams, or its block's box and outline. */
interface BatchPart { mesh: THREE.Mesh; line: THREE.LineSegments; node: NodeRec; kind: PartKind; depth: number }
/** A line's course for one set of end heights: on the roofs, or on the district slabs (the districts tier). */
interface EdgeShape { curve: THREE.QuadraticBezierCurve3; path: THREE.Vector3[]; geo: THREE.BufferGeometry; pickGeo: THREE.BufferGeometry; label: THREE.Vector3 }
interface EdgeRec {
  id: string; curve: THREE.QuadraticBezierCurve3; tubeMats: THREE.Material[]; packetMats: THREE.Material[]
  /** The drawn line, and its course on the roofs and on the slabs (applyTier swaps them). */
  drawn: THREE.Mesh | THREE.Line; tall: EdgeShape; low: EdgeShape
  packets: Packet[]; pick: THREE.Mesh; label: CSS2DObject; focus: boolean
  /** The label's length in characters, for its size on screen (declutter). */
  chars: number
  /** Points along the drawn line, and how near a ray must pass to touch it (pick). */
  path: THREE.Vector3[]; reach: number
}

const hex = (c: number | string): string => '#' + new THREE.Color(c).getHexString()
const posKey = (p: Vec3): string => `${p[0]},${p[1]},${p[2]}`
/** A batch's per-instance colour lights the emissive (the glow) instead of tinting the fill (three.js's instanceColor goes to vColor). */
const EMISSIVE_TINT = '#include <emissivemap_fragment>\n#ifdef USE_COLOR\n\ttotalEmissiveRadiance *= vColor;\n#endif'
/** The batched outline's band on each face, in pixels from its edge: full colour at 0, none from EDGE_BAND[1]. */
const EDGE_BAND: readonly [number, number] = [0, 1]
/** How near its rest a moving floor must come before its batch stops being refilled every frame. */
const EASED = 1e-3
/**
 * Frames drawn after the last thing moved, before the loop sleeps until the next change: a label measured or moved
 * on one frame settles on the next (placeLabels keeps the ones shown), and the batches refill once a change ends.
 */
export const SETTLE_FRAMES = 6
/** A counted frame gap over this missed a 60 Hz frame (1.5 times its 16.7 ms): a dropped frame (look spec §6.1). */
export const DROPPED_FRAME_MS = 25
/** Frames not counted after a wake, a resize, a tier change or a restore (look spec §5.1). */
const SAMPLER_SKIP_FRAMES = 5
/** The frame times drawnCounts reports (look spec §6.1); createWorldViewer adds whether the tier is chosen for you. */
export interface RendererPerf extends FrameStats {
  tier: TierName
  drops: number
  firstFrameMs: number | null
  resizeWorstMs: number
}
/** TEST ONLY (groundGrid): the ground grid's width, the width the overview's last fit asks for, and the settles run. */
export interface GroundGridState {
  size: number
  fitted: number
  settles: number
}
/** The fog is put on its density once it is within this share of it (an ease never quite arrives). */
const FOG_SETTLED = 1e-3
/** Whether two lists of boxes are the same boxes, in the same order. */
export function sameRects(a: readonly Rect[], b: readonly Rect[]): boolean {
  return a.length === b.length && a.every((r, i) => r.every((v, k) => v === b[i][k]))
}
/** Whether two frames' label places are the same: the same labels, each nudged the same. */
export function sameLayout(a: ReadonlyMap<string, Nudge>, b: ReadonlyMap<string, Nudge>): boolean {
  if (a.size !== b.size) return false
  for (const [k, n] of b) {
    const m = a.get(k)
    if (!m || m[0] !== n[0] || m[1] !== n[1]) return false
  }
  return true
}
const vec = (p: Vec3): THREE.Vector3 => new THREE.Vector3(p[0], p[1], p[2])
/** What a frame left moving: something that ends, only the looping motions (which never do), or nothing. */
type FrameMotion = 'moving' | 'looping' | 'still'

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return
  const el = document.createElement('style')
  el.id = STYLE_ID
  el.textContent = CSS
  document.head.appendChild(el)
}

function trackBase<M extends THREE.Material>(m: M): M {
  m.userData.base = m.opacity
  m.userData.f = 1
  m.userData.depth = m.depthWrite
  return m
}

/**
 * Builds the renderer into `host`. If any step throws after the canvas is in the page, everything
 * made so far (WebGL context, canvas, label layer, host listeners, resize observer) is freed and
 * removed before the error is rethrown, so the caller can fall back to the 2D list on a clean host.
 */
export function createThreeRenderer(host: HTMLElement, opts: RendererOptions): ThreeRenderer {
  const undo: Array<() => void> = []
  try {
    return buildThreeRenderer(host, opts, undo)
  } catch (err) {
    for (const f of undo.reverse()) {
      try { f() } catch { /* keep freeing the rest */ }
    }
    throw err
  }
}

function buildThreeRenderer(host: HTMLElement, opts: RendererOptions, undo: Array<() => void>): ThreeRenderer {
  ensureStyle()
  /** Reduced motion, as it stands now (setReducedMotion follows the system setting while the view is open). */
  let reduced = opts.reducedMotion
  // The render loop's state (see "loop" below), up here so a listener that fires while the renderer is built finds it.
  const clock = new THREE.Clock()
  /** The frame asked for, or 0: frames are asked for only while something moves (wake, animate). */
  let raf = 0
  /** The build is done and its first frame asked for: before that nothing asks for a frame. */
  let started = false
  let disposed = false
  let paused = false
  /** The WebGL context is lost: nothing is drawn until it is restored. */
  let lost = false
  /** Frames still to draw with nothing moving, so the labels' places settle after the last change. */
  let idleLeft = 0
  /** A hand, a key, a flight or a framing ended the slow turn the city opens with: it never starts again. */
  let turnEnded = false
  /**
   * TEST ONLY (holdLoops, behind the world-probe flag): the looping motions held where they stand, the opening turn
   * with them, as softwareLoopPace's hold holds them, so a capture is taken at one loop phase. It draws nothing else.
   */
  let loopsHeld = false
  /** TEST ONLY (setBloom, behind the world-probe flag): the frames are drawn without the composer's bloom. */
  let bloomOff = false
  /** TEST ONLY (loopState's `paced`): softwareLoopPace's hold as the last frame drawn read it. */
  let framePaced = false
  const size = (): [number, number] => [Math.max(1, host.clientWidth), Math.max(1, host.clientHeight)]
  let [width, height] = size()

  // No multisampling, at either tier. At high quality the city is drawn into the glow chain's render targets, which
  // three's EffectComposer makes without samples, and only the output pass's full-screen copy reaches the canvas:
  // a multisampled canvas smoothed no edge of the city, yet it held four samples a pixel and was resolved every
  // frame. Drawn in software that is the CPU's work, and with the rest of a frame it took the GPU process past
  // Chromium's GPU watchdog at 4K and 5K (two such ends leave the map in 2D for good).
  const renderer = new THREE.WebGLRenderer({ antialias: false })
  /**
   * The largest drawing buffer the GPU takes, [across, down]: the smallest of its biggest render buffer, its biggest
   * texture (the glow's passes draw into textures the buffer's size) and its biggest viewport. A bigger buffer (a 4K or larger display at the screen's pixel ratio) is not drawn as asked: the browser
   * clamps the canvas's buffer to what the GPU holds while the viewport is still set to the full size, so the picture
   * over-runs the buffer and shows cropped or at the wrong scale. Read again when the context comes back (it may come
   * back on another GPU).
   */
  const readCap = (): [number, number] => {
    const gl = renderer.getContext()
    const most = Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE))
    const texture = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE))
    const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as ArrayLike<number> | null
    const side = (k: number): number =>
      Math.min(most > 0 ? most : Infinity, texture > 0 ? texture : Infinity, dims && dims[k] > 0 ? dims[k] : Infinity)
    return [side(0), side(1)]
  }
  let bufferCap = readCap()
  /**
   * Whether the context is drawn in software (softwareRenderer): its looping motions alone are then drawn once the
   * last frame is finished and its pace's gap after it (softwareLoopPace), not every frame. Read again when the context comes back (it may come back on another GPU).
   */
  const readSoftware = (): boolean => {
    const gl = renderer.getContext()
    // The unmasked name where the browser gives it (Chromium names the GPU in RENDERER too).
    const info = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null
    return softwareRenderer(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  }
  let software = readSoftware()
  /**
   * Drawn in software: the fence put in after the last frame drawn (signalled once the GPU has finished drawing it),
   * whether the loop slept since that frame (the fence's wait is then the sleep's, not the frame's), and the looping
   * motions' pace (softwareLoopPace of the frames' costs: the time they wait from one frame to the next, and whether
   * they are held). A context with no fences (WebGL 1) keeps LOOP_PACE.
   */
  let fence: WebGLSync | null = null
  let fenceSlept = false
  let pace = LOOP_PACE
  /** The context, with its WebGL 2 fences where it has them. */
  const fences = (): WebGL2RenderingContext => renderer.getContext() as WebGL2RenderingContext
  /** Forgets the fence (deleted while the context is there to delete it). */
  const dropFence = (deleted: boolean): void => {
    if (fence && deleted) fences().deleteSync(fence)
    fence = null
    fenceSlept = false
  }
  /** A fence after the frame just drawn, in place of the last one. */
  const putFence = (): void => {
    const gl = fences()
    if (typeof gl.fenceSync !== 'function') return
    dropFence(true)
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  }
  /**
   * The pixel ratio for the view's size: the tier's share of the screen's (tierPixelRatio: High at most 2 inside a 4K
   * budget, Low at most three quarters inside a 1080p one, in software the 1080p one at either), lowered to the buffer
   * cap, then by the steps a shrunk buffer took (fitShrunk).
   *
   * The tier drawn now (setTier changes it): the one asked for, or for 'auto' High on a GPU and Flat in software
   * (look spec §5: software starts at Flat).
   */
  let look: TierName = opts.quality === 'auto' ? (software ? 'flat' : 'high') : opts.quality
  /**
   * The scale a drawing buffer the browser shrank brought the ratio down by (fitShrunk steps it 0.75 at a time). Each
   * later fit sets it again from the pixels the browser gave that shrunk buffer (budgetPixels): the largest scale whose
   * buffer is no bigger, and 1 once the whole ratio fits (a smaller view), so the map gets its sharpness back.
   */
  let shrinkScale = 1
  /** The pixels the browser gave the last drawing buffer it shrank: what it can allocate (null: none shrunk yet). */
  let budgetPixels: number | null = null
  const fullRatio = (): number => tierPixelRatio(look, window.devicePixelRatio || 1, width, height, bufferCap, software)
  const pixelRatio = (): number => fullRatio() * shrinkScale
  /** The size and pixel ratio the drawing buffer has now (fitBuffer). */
  const shown = { width, height, ratio: pixelRatio() }
  renderer.setPixelRatio(shown.ratio)
  renderer.setSize(width, height)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.domElement.style.display = 'block'
  renderer.domElement.style.background = 'var(--world-bg)' // the theme's background until the first frame paints
  renderer.info.autoReset = false // a frame's draw calls add up across the composer's passes; reset once a frame
  undo.push(() => { renderer.domElement.remove(); renderer.dispose(); renderer.forceContextLoss() }) // off the page first, whatever freeing it does
  host.appendChild(renderer.domElement)
  /**
   * The GPU took the WebGL context away (a driver reset, too many contexts). Default prevented, so the browser may
   * give it back. Nothing is drawn meanwhile, and every motion under way ends where it was going at once (a flight
   * lands, a pulse and a change end), so nothing waits on a frame that may never come.
   */
  const onContextLost = (e: Event): void => {
    e.preventDefault()
    lost = true
    dropFence(false) // its context is gone, and the fence with it
    cancelAnimationFrame(raf)
    raf = 0
    rig.land()
    stopPulses()
    changes.stop()
    opts.onContextLost?.()
  }
  /** The context came back with nothing on it: the last world drawn is built again (as a theme change builds it). */
  const onContextRestored = (): void => {
    lost = false
    bufferCap = readCap()
    software = readSoftware()
    setPace(LOOP_PACE)
    shrinkScale = 1
    budgetPixels = null
    fitBuffer()
    if (lastModel && lastText) draw(lastModel, lastText, allLabels)
    wake()
    opts.onContextRestored?.()
  }
  renderer.domElement.addEventListener('webglcontextlost', onContextLost)
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored)
  const dropContextListeners = (): void => {
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost)
    renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored)
  }
  // Undone before the context is forced lost (dispose drops them first too): a renderer freed hears nothing.
  undo.push(dropContextListeners)
  const labelRenderer = new CSS2DRenderer()
  labelRenderer.setSize(width, height)
  labelRenderer.domElement.className = 'lw-labels'
  undo.push(() => { labelRenderer.domElement.remove() })
  host.appendChild(labelRenderer.domElement)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(BASE_FOV, width / height, CAMERA_FAR * NEAR_PER_FAR, CAMERA_FAR)
  /** The reserve rightInset works from: the legend's footprint, which changes as it opens and closes. */
  let reserve = opts.rightReserve ?? 0
  /** From what view width that strip is kept clear: undefined for rightInset's own rule (three times the strip). */
  let reserveFrom: number | undefined
  /** The reserve bottomInset works from: the ask bar's height, which changes as it wraps or answers. */
  let lowReserve = opts.bottomReserve ?? 0
  /** The open card's box from the top left corner, or null: kept out of every fit but the overview's. */
  let cardBox: [number, number] | null = null
  /**
   * What the camera is doing (cameraRig): at the overview, on a framing (kept so it is done again,
   * from the same side, when a panel opens, closes or changes size, or the view is resized), or left
   * where a hand moved it. Its deps are only called once the camera and controls exist.
   */
  const rig = createCameraRig<Framing>({
    home: () => ({ pos: v3(overviewPos), target: v3(overviewTarget) }),
    shot: (f) => {
      const s = shotFor(f.ids, f.around, f.from)
      return s ? { pos: v3(s.pos), target: v3(s.target) } : null
    },
    current: () => ({ pos: v3(camera.position), target: v3(controls.target) }),
    apply: (pose) => {
      camera.position.set(pose.pos[0], pose.pos[1], pose.pos[2])
      controls.target.set(pose.target[0], pose.target[1], pose.target[2])
      controls.update()
    },
    // A drag's glide (OrbitControls damping) is spent at once, where the camera is now.
    halt: () => { spendGlide() },
    onMode: () => applyView(false),
    now: () => performance.now(),
    // No frame comes while paused or with the context lost: a flight then lands at once, as under reduced motion.
    get reduced() { return reduced || paused || lost },
  })
  /**
   * The part of the view the panels leave free (freeArea). The overview is the home view, the one
   * with no card: it fits around the legend and the ask bar only. Every other framing (a building's
   * focus, a line's close-up, a tour step) fits around the open card too.
   */
  const areaFor = (withCard: boolean): FreeArea => freeArea(width, height, reserve, lowReserve, withCard ? cardBox : null, reserveFrom)
  /** The free area the picture is centred on now, and the one it eases toward (no jump when a panel opens or closes). */
  let area: FreeArea = areaFor(false)
  let areaGoal: FreeArea = area
  /** The strip at the bottom out of the picture now: district names stay above it. */
  let below = area.bottom
  /** The strip on the right out of the picture now (the legend's): district names stay left of it. */
  let beside = area.right
  /**
   * The camera sees a larger picture than the view, centred on the middle of the free area, and the
   * parts past the view's edges are cut off (viewFrame). The field of view grows with the picture, so
   * the scale stays that of a BASE_FOV camera over the view.
   */
  function lens(cam: THREE.PerspectiveCamera, a: FreeArea): void {
    const f = viewFrame(width, height, BASE_FOV, a)
    cam.fov = f.fov
    cam.aspect = f.aspect
    if (f.fullW !== width || f.fullH !== height) cam.setViewOffset(f.fullW, f.fullH, f.offX, f.offY, width, height)
    else cam.clearViewOffset()
    cam.updateProjectionMatrix()
  }
  function project(a: FreeArea): void {
    below = a.bottom
    beside = a.right
    lens(camera, a)
  }
  /** The panels, the view's size or the camera's place changed: the picture moves to the new free area (`snap`: at once, else it eases). */
  function applyView(snap = true): void {
    areaGoal = areaFor(rig.withCard())
    if (snap || reduced) area = areaGoal
    project(area)
  }
  /** The width-to-height and the vertical field of what a fit fills, at the camera's scale (`withCard`: around the open card too). */
  const fitAspect = (withCard = true): number => viewFrame(width, height, BASE_FOV, areaFor(withCard)).fitAspect
  const fitFov = (withCard = true): number => viewFrame(width, height, BASE_FOV, areaFor(withCard)).fitFov
  applyView()
  const overviewPos = new THREE.Vector3(40, 120, 165)
  const overviewTarget = new THREE.Vector3(10, 0, 4)
  camera.position.copy(overviewPos)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  // Every update, the controls' own input handlers' too, spends the glide by the time since the last (timedUpdate):
  // many pointer moves inside one slow frame no longer spend it during the drag (VISFLAKE Minor 2).
  timedUpdate(controls, CONTROLS_DAMPING_RATE, () => performance.now())
  controls.target.copy(overviewTarget)
  controls.maxPolarAngle = Math.PI * 0.495
  controls.minDistance = 6
  controls.maxDistance = 420
  controls.autoRotate = !reduced
  controls.autoRotateSpeed = 0.3
  /** Whether the slow opening turn runs: not under reduced motion, once ended, or while the looping motions are held. */
  const turns = (): boolean => !reduced && !turnEnded && !pace.held && !loopsHeld
  /** Ends the slow opening turn for good (a hand, a key or a flight took the camera). */
  const endTurn = (): void => {
    turnEnded = true
    controls.autoRotate = false
  }
  /**
   * The looping motions' pace drawn in software (softwareLoopPace). Held, they stand where they are, the opening turn
   * with them, and only changes are drawn; let go, they move on from there.
   */
  function setPace(p: LoopPace): void {
    const turning = controls.autoRotate
    pace = p
    controls.autoRotate = turns()
    if (!turning || controls.autoRotate) return
    // The hold stopped the opening turn. OrbitControls keeps what is left of its glide (damping), and the next
    // change's frame, seconds later, would spend all of it, the camera jumping with the change: it is spent now, at
    // once (less than one dear frame's step of the turn), and quietly (drawing it out would take frames the hold is
    // there to save). With nothing else to draw, one frame shows where the turn stopped; a change's frames show it
    // anyway, and keep their settle frames.
    spendGlideQuietly()
    if (loopOnly && !changed) {
      changed = true
      idleLeft = 1
    }
  }
  /** A glide (OrbitControls damping) spent at once, where the camera is now. */
  function spendGlide(): void {
    controls.enableDamping = false
    controls.update()
    controls.enableDamping = true
  }
  /** The glide spent at once without a hand's change event (the turn was stopped, not moved by a hand). */
  function spendGlideQuietly(): void {
    controls.removeEventListener('change', onControlChange)
    spendGlide()
    controls.addEventListener('change', onControlChange)
  }
  // A press only stops the turning; the hand takes the camera over once it really moves it (a plain
  // click leaves the camera, its flight and the picture as they are).
  /** Between the controls' start and end: a hand is on them (a drag), and a wheel then does nothing, as OrbitControls has it. */
  let handHeld = false
  // Each wakes the loop: the hand moves the camera, and the glide after it (damping) is drawn to its end.
  const onControlStart = (): void => { handHeld = true; endTurn(); rig.press(); wake() }
  const onControlChange = (): void => { rig.move(); wake() }
  const onControlEnd = (): void => { handHeld = false; rig.release(); wake() }
  controls.addEventListener('start', onControlStart)
  controls.addEventListener('change', onControlChange)
  controls.addEventListener('end', onControlEnd)
  /**
   * Where the held pointer last was. Timed damping applies none of a pointer move that lands with no time since the
   * controls' last update (it is applied by the next one), so the controls' change can come only after the hand let go.
   * A held pointer that really moves takes the camera over and wakes the loop itself, then, as its change would have.
   */
  let handAt = { x: NaN, y: NaN }
  const onHandDown = (e: PointerEvent): void => { handAt = { x: e.clientX, y: e.clientY } }
  const onHandMove = (e: PointerEvent): void => {
    if (!handHeld || (e.clientX === handAt.x && e.clientY === handAt.y)) return
    handAt = { x: e.clientX, y: e.clientY }
    rig.move()
    wake()
  }
  renderer.domElement.addEventListener('pointerdown', onHandDown)
  renderer.domElement.addEventListener('pointermove', onHandMove)
  undo.push(() => {
    renderer.domElement.removeEventListener('pointerdown', onHandDown)
    renderer.domElement.removeEventListener('pointermove', onHandMove)
  })
  /**
   * The wheel below a device pixel ratio of 1 (a zoomed-out page). OrbitControls divides a wheel step
   * by 100 * (devicePixelRatio | 0), which is 0 there: one notch slams the camera to its nearest or
   * furthest distance. Caught before the controls see it (capture, on the host) and done as they do
   * it at a ratio of 1: a notch of 100 moves the camera 0.95 of the way, within the distance limits.
   */
  const onWheel = (e: WheelEvent): void => {
    if ((window.devicePixelRatio | 0) !== 0 || handHeld) return // the controls are never disabled here
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.deltaY === 0) return
    const s = Math.pow(0.95, (controls.zoomSpeed * Math.abs(e.deltaY)) / 100)
    controls.dispatchEvent({ type: 'start' })
    const off = camera.position.clone().sub(controls.target)
    const d = clamp(off.length() * (e.deltaY < 0 ? s : 1 / s), controls.minDistance, controls.maxDistance)
    camera.position.copy(controls.target).addScaledVector(off.normalize(), d)
    controls.update()
    controls.dispatchEvent({ type: 'end' })
  }
  host.addEventListener('wheel', onWheel, { capture: true, passive: false })
  undo.push(() => { host.removeEventListener('wheel', onWheel, { capture: true }) })

  // The composer (bloom and grade), at the tiers that draw one (TIER_LOOK): built and freed as the tier changes.
  let composer: EffectComposer | null = null
  let renderPass: RenderPass | null = null
  let bloom: UnrealBloomPass | null = null
  let outputPass: OutputPass | null = null
  /** The bloom's strength for the city drawn (a busy city glows less): kept, so a composer built later has it. */
  let bloomStrength = 1.0
  const buildComposer = (): void => {
    composer = new EffectComposer(renderer)
    renderPass = new RenderPass(scene, camera)
    composer.addPass(renderPass)
    const b = new UnrealBloomPass(new THREE.Vector2(width, height), bloomStrength, 0.55, 0.12)
    // At Low the bloom takes half the buffer's size (a quarter of its pixels, as tierBudget's targetsPixels counts
    // them): the composer gives each pass the buffer's size, when it is added and on every resize.
    const fullSize = b.setSize.bind(b)
    b.setSize = (w: number, h: number): void => {
      const half = TIER_LOOK[look].bloom === 'half'
      fullSize(half ? Math.round(w / 2) : w, half ? Math.round(h / 2) : h)
    }
    b.enabled = !bloomOff
    bloom = b
    composer.addPass(b)
    outputPass = new OutputPass()
    composer.addPass(outputPass)
  }
  /** Frees the composer, its passes and their render targets (a tier without one, or the view closing). */
  const freeComposer = (): void => {
    bloom?.dispose()
    outputPass?.dispose()
    renderPass?.dispose()
    composer?.dispose()
    composer = null
    renderPass = null
    outputPass = null
    bloom = null
  }
  if (TIER_LOOK[look].composer) buildComposer()
  scene.add(new THREE.AmbientLight(0xffffff, 0.35))
  const sun = new THREE.DirectionalLight(0xffffff, 0.8)
  sun.position.set(40, 80, 30)
  scene.add(sun)

  // Starfield: a far shell of points, outside the fog. Placed by its own seed, as the dust is: the same sky on every open.
  const starGeo = new THREE.BufferGeometry()
  {
    const n = 3500
    const p = new Float32Array(n * 3)
    const random = seededRandom(seedOf('stars'))
    for (let i = 0; i < n; i++) {
      const r = STAR_INNER + random() * (STAR_OUTER - STAR_INNER)
      const th = random() * Math.PI * 2
      const ph = Math.acos(random() * 2 - 1)
      p[i * 3] = r * Math.sin(ph) * Math.cos(th)
      p[i * 3 + 1] = Math.abs(r * Math.cos(ph)) * 0.8 + 20
      p[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th)
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(p, 3))
  }
  // A soft round dot: without a map a point is drawn as a square. Stars keep the prototype size
  // (1.6), so they read as pinpricks behind the city rather than bloomed blobs.
  const dotTex = (() => {
    const c = document.createElement('canvas')
    c.width = c.height = 64
    const x = c.getContext('2d')
    if (x) {
      const g = x.createRadialGradient(32, 32, 0, 32, 32, 32)
      g.addColorStop(0, 'rgba(255,255,255,1)')
      g.addColorStop(0.35, 'rgba(255,255,255,.75)')
      g.addColorStop(1, 'rgba(255,255,255,0)')
      x.fillStyle = g
      x.fillRect(0, 0, 64, 64)
    }
    return new THREE.CanvasTexture(c)
  })()
  const starMat = new THREE.PointsMaterial({
    color: 0xcbd5e1, size: STAR_SIZE, sizeAttenuation: true, fog: false, map: dotTex, transparent: true, alphaTest: 0.02, depthWrite: false,
  })
  const stars = new THREE.Points(starGeo, starMat)
  stars.renderOrder = BACKDROP_ORDER // shows through the platforms
  scene.add(stars)

  // Dust drifting upward through the city: the most any tier draws is built once, and each tier draws its share of it
  // (TIER_LOOK: 1800 at High, 600 at Low, none at Flat), so a tier change builds nothing.
  const DUST_MOST = Math.max(TIER_LOOK.high.dust, TIER_LOOK.low.dust, TIER_LOOK.flat.dust)
  const dustPos = new Float32Array(DUST_MOST * 3)
  const dustRandom = seededRandom(seedOf('dust'))
  for (let i = 0; i < DUST_MOST; i++) {
    dustPos[i * 3] = (dustRandom() - 0.5) * 200
    dustPos[i * 3 + 1] = dustRandom() * 60 - 2
    dustPos[i * 3 + 2] = (dustRandom() - 0.5) * 200
  }
  const dustGeo = new THREE.BufferGeometry()
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3))
  const dustMat = new THREE.PointsMaterial({ color: 0x7dd3fc, size: 0.6, map: dotTex, transparent: true, opacity: 0.5, alphaTest: 0.02, depthWrite: false })
  const dust = new THREE.Points(dustGeo, dustMat)
  dust.renderOrder = BACKDROP_ORDER // shows through the platforms
  scene.add(dust)
  /** The dust points the tier draws (the first of them). */
  let dustDrawn = 0
  const fitDust = (): void => {
    dustDrawn = TIER_LOOK[look].dust
    dustGeo.setDrawRange(0, dustDrawn)
    dust.visible = dustDrawn > 0
  }
  fitDust()

  const fogTex = (() => {
    const c = document.createElement('canvas')
    c.width = c.height = 128
    const x = c.getContext('2d')
    if (x) {
      const g = x.createRadialGradient(64, 64, 0, 64, 64, 64)
      g.addColorStop(0, 'rgba(255,255,255,.9)')
      g.addColorStop(0.5, 'rgba(255,255,255,.25)')
      g.addColorStop(1, 'rgba(255,255,255,0)')
      x.fillStyle = g
      x.fillRect(0, 0, 128, 128)
    }
    return new THREE.CanvasTexture(c)
  })()
  const GEO = {
    cube: new THREE.BoxGeometry(0.9, 0.9, 0.9),
    octa: new THREE.OctahedronGeometry(0.7),
    tetra: new THREE.TetrahedronGeometry(0.8),
    sphere: new THREE.SphereGeometry(0.6, 12, 8),
  }
  // A building drawn as one block (the tiers further out), and every batched box: a unit box, scaled.
  const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1)
  const UNIT_EDGES = new THREE.EdgesGeometry(UNIT_BOX)
  // A district's slab: a hexagonal prism standing on y = 0, turned as its platform is.
  const UNIT_HEX = new THREE.CylinderGeometry(1, 1, 1, 6).translate(0, 0.5, 0)
  const UNIT_HEX_EDGES = new THREE.EdgesGeometry(UNIT_HEX)
  const shared = new Set<THREE.BufferGeometry>([...Object.values(GEO), UNIT_BOX, UNIT_EDGES, UNIT_HEX, UNIT_HEX_EDGES])

  // ---------------- state ----------------
  const world = new THREE.Group()
  scene.add(world)
  // Removed buildings fade out here, outside `world`, so clearWorld() never frees them mid-fade.
  const changeLayer = new THREE.Group()
  scene.add(changeLayer)
  const changes = createChangeAnimator(changeLayer, shared)
  let themeName: ThemeName = 'neon'
  let theme: Theme = { background: '#03050a', district: '#0a0f1c', conduit: '#60a5fa', glow: '#22d3ee', text: '#e2e8f0', fogDensity: 0.006 }
  let extras = EXTRAS.neon
  scene.background = new THREE.Color(theme.background)
  const fog = new THREE.FogExp2(theme.background, theme.fogDensity)
  scene.fog = fog
  let fogTarget = theme.fogDensity
  let grid: THREE.GridHelper | null = null
  /** Camera distance at the overview of the drawn world, and the world's scale against the prototype. */
  let overviewDist = PROTO_OVERVIEW
  let scale = 1

  let nodes = new Map<string, NodeRec>()
  /** The hovered building or external, and its labels. */
  let hoveredId: string | null = null
  let hoverLabels: LabelRec[] = []
  /** Buildings and orbs, the most lines first (then the tallest): the order their names show in at a distance. */
  let ranked: NodeRec[] = []
  let edges = new Map<string, EdgeRec>()
  let pickables: THREE.Object3D[] = []
  // The pick's tolerance boxes (screenBoxes): see there.
  const boxes: ScreenBox[] = []
  let boxCount = 0
  let boxFrame = -1
  const boxView = new THREE.Matrix4()
  const boxViewNow = new THREE.Matrix4()
  const boxRect = [NaN, NaN, NaN, NaN]
  const corner = new THREE.Vector3()
  let frameNo = 0
  /**
   * Frames whose render returned: a first-frame watchdog waits for one (look spec §5.3). This is the frame handed to
   * WebGL, not the frame on screen. WebGL has no signal for a presented frame: the browser composites the canvas after
   * the task that drew it, and nothing tells the page when. gl.finish() or a readPixels would only prove the GPU ran
   * the commands, and each stalls the pipeline for every frame. So a context lost or a compositor stuck after render()
   * returned is not seen here: the lost context has its own handler, and the e2e painted checks read real pixels.
   * firstFrameMs is timed at the same point, so it is the time to a frame drawn, not shown.
   */
  let presented = 0
  /**
   * The camera the last presented frame showed (drawnCounts().drawnCamera, null before the first). Copied into these
   * two vectors as each frame is presented, so the frame path allocates nothing; an array copy is made only when read.
   */
  const drawnPos = new THREE.Vector3()
  const drawnTarget = new THREE.Vector3()
  let cameraDrawn = false
  // The frame-time sampler (look spec §6.1): each drawn frame's gap from the one before, counted only when the two were
  // drawn back to back. A wake from sleep (an idle city, a pause, a hidden pane, a lost context) breaks the chain, as a
  // resize or a new pixel ratio does (fitBuffer), and the five frames after each are not counted.
  const sampler = createFrameSampler()
  /** The counted gaps since perfBegin, or null with no window open. */
  let bench: number[] | null = null
  let lastFrameAt = 0
  let chained = false
  /** Counted frames that missed a 60 Hz frame (a gap over DROPPED_FRAME_MS). */
  let drops = 0
  /** When the first draw() asked for a city, and the time from then to the first frame after it. */
  let drawAskedAt: number | null = null
  let firstFrameMs: number | null = null
  /** The longest a resize took, its own work (resize), since the view was built or the last perfBegin. */
  let resizeWorstMs = 0
  /** The first frame's time, stretched to opts.firstFrameSlowdown times itself by waiting (test only). */
  const slowFirstFrame = (ms: number, askedAt: number): number => {
    const by = opts.firstFrameSlowdown?.() ?? 1
    if (!(by > 1)) return ms
    const until = askedAt + ms * by
    while (performance.now() < until) { /* the staged regression: the frame takes this long */ }
    return performance.now() - askedAt
  }
  const perfNow = (): RendererPerf => ({ tier: look, ...sampler.stats(), drops, firstFrameMs, resizeWorstMs })
  /**
   * The frame-time window (look spec §5.1) under way: its counted frames and the time they cover. It ends after
   * WINDOW_FRAMES of them or once they cover WINDOW_MS (counted time, so an idle city's sleep never fills one), and
   * goes to opts.onFrameWindow; a tier change starts a new one.
   */
  let winFrames = 0
  let winMs = 0
  const newWindow = (): void => {
    sampler.window()
    winFrames = 0
    winMs = 0
  }
  const countWindow = (gap: number): void => {
    winFrames++
    winMs += gap
    if (winFrames < WINDOW_FRAMES && winMs < WINDOW_MS) return
    const span = winMs
    const st = sampler.window()
    winFrames = 0
    winMs = 0
    opts.onFrameWindow?.(st, span) // may change the tier (setTier) before this frame is drawn
  }
  const breakChain = (): void => {
    chained = false
    sampler.skip(SAMPLER_SKIP_FRAMES)
  }
  let drawCalls = 0 // the last frame's GL draw calls, every pass
  let triangles = 0 // and the triangles they drew
  let tier: ZoomTier = 'districts'
  /** Every building's floors and block, with the batches' bookkeeping (batchFrame). */
  let parts: BatchPart[] = []
  /**
   * The districts drawn from far away (the districts tier): one slab each, in one InstancedMesh per
   * look (slabLook), whose `userData.slabIds` names each instance's district; their outlines; and
   * what each slab shows of its buildings (slabSignals).
   */
  let slabMeshes: THREE.InstancedMesh[] = []
  let slabLines: THREE.LineSegments[] = []
  let slabLooks: SlabSignals[] = []
  /** Each building's district, and each district's slab height (conduit ends at the districts tier). */
  let districtOf = new Map<string, string>()
  let slabHeight = new Map<string, number>()
  /** What a pick may hit at the districts tier: the slabs, the externals and the lines, no building. */
  let farPickables: THREE.Object3D[] = []
  /** The tier the scene is laid out for (applyTier), null when it must be laid out again. */
  let appliedTier: ZoomTier | null = null
  /** The last boxes the names keep off (solidBoxes); null after a resize, a new world, a new tier or a change animating. */
  let solids: Rect[] | null = null
  /** The batches must be sorted again (regroup) or only refilled in a new order (refill): batchFrame. */
  let regroup = true
  let refill = true
  let labels: LabelRec[] = []
  let ghostMats: THREE.Material[] = []
  /** Materials of buildings drawn fading: pulsed in animate, emptied with the scene. */
  let fadeMats: THREE.Material[] = []
  let seals: THREE.Mesh[] = []
  let fogSprites: THREE.Sprite[] = []
  let pulseBalls: THREE.Mesh[] = []
  let selRing: THREE.Mesh | null = null
  let lastModel: SceneModel | null = null
  let lastText: SceneText | null = null
  let allLabels = false
  let focus: RenderFocus | null = null
  /** Whether the last focus that was not a hover is on parts: it keeps the buildings drawn (heldTier), through hovers. */
  let focusHeld = false
  let selectedId: string | null = null
  let explodedId: string | null = null
  let shellCount = 0
  /** The fog density: the theme's, thinned for a big world (FOG_REACH), thicker while a building is open. */
  const fogFor = (): number => fogDensity(theme.fogDensity, overviewDist, explodedId !== null)
  /** The resting opacity of a line, lower in a busy city (more than BUSY_LINES lines). */
  let tubeOpacity = 0.38
  /** busyness() of the drawn city: 1 for a small one, lower as its lines grow past BUSY_LINES. */
  let busy = 1

  const districtRecs = new Map<string, LabelRec>()
  /** Each drawn platform's number of sides, and the district lamps (motionState). */
  const platformSides = new Map<string, number>()
  let platformLights = 0
  function addLabel(parent: THREE.Object3D, kind: LabelKind, pos: [number, number, number], build: (el: HTMLDivElement) => void): LabelRec {
    const el = document.createElement('div')
    el.className = 'lw-' + kind
    build(el)
    const o = new CSS2DObject(el)
    o.position.set(pos[0], pos[1], pos[2])
    parent.add(o)
    const rec: LabelRec = { o, kind, dim: 1, lit: false, key: `${kind}:${labels.length}` }
    labels.push(rec)
    return rec
  }

  function clearWorld(): void {
    unbatch(parts)
    parts = []
    regroup = true
    // A line's course not drawn now is in no object: freed here, with the one drawn.
    for (const e of edges.values()) for (const g of [e.tall.geo, e.tall.pickGeo, e.low.geo, e.low.pickGeo]) g.dispose()
    for (const im of slabMeshes) im.dispose()
    slabMeshes = []
    slabLines = []
    slabLooks = []
    farPickables = []
    appliedTier = null
    world.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.geometry && !shared.has(mesh.geometry)) mesh.geometry.dispose()
      if (mesh.material) ([] as THREE.Material[]).concat(mesh.material).forEach((m) => m.dispose())
      if (o instanceof CSS2DObject) o.element.remove()
    })
    world.clear()
    hoverLabels = []
    nodes = new Map(); edges = new Map(); pickables = []; boxFrame = -1; labels = []; districtRecs.clear(); ghostMats = []; fadeMats = []; seals = []; fogSprites = []; pulseBalls = []
    shellCount = 0
    selRing = null
    platformSides.clear()
    platformLights = 0
  }

  /** A building takes the hue of the district platform it stands on (nearest district containing it). */
  function hueAt(model: SceneModel, p: Vec3): number | null {
    let best: SceneDistrict | null = null
    let bestD = Infinity
    for (const d of model.districts) {
      const dist = Math.hypot(p[0] - d.pos[0], p[2] - d.pos[2])
      if (dist <= d.radius && dist < bestD) { best = d; bestD = dist }
    }
    return best ? best.hue : null
  }
  const hueColor = (hue: number | null): THREE.Color =>
    hue === null ? new THREE.Color(theme.glow) : new THREE.Color().setHSL(hue / 360, 0.75, 0.62)

  function buildDistrict(d: SceneDistrict, text: SceneText): void {
    const g = new THREE.Group()
    g.position.set(d.pos[0], d.pos[1], d.pos[2])
    world.add(g)
    const col = hueColor(d.hue)
    const pg = new THREE.CylinderGeometry(d.radius, d.radius * 1.05, 1.2, 6)
    const plat = new THREE.Mesh(pg, new THREE.MeshStandardMaterial({
      color: new THREE.Color(theme.district), metalness: 0.7, roughness: 0.35, transparent: true, opacity: extras.platformOpacity,
    }))
    plat.position.y = -0.6
    plat.renderOrder = PLATFORM_ORDER // under its buildings, dimmed ones too
    g.add(plat)
    platformSides.set(d.id, pg.parameters.radialSegments)
    const rim = new THREE.LineSegments(new THREE.EdgesGeometry(pg), new THREE.LineBasicMaterial({ color: col }))
    rim.position.y = -0.6
    g.add(rim)
    // Light pooling: the district's lamp, as in the prototype, reaching the whole of a big platform.
    const light = new THREE.PointLight(col, 40, Math.max(40, d.radius * 2.4))
    light.position.set(0, 8, 0)
    g.add(light)
    platformLights++
    const [nx, nz] = turnGround(0, d.radius + 2, turned)
    districtRecs.set(d.id, addLabel(g, 'district', [nx, 0.4, nz], (el) => {
      el.style.color = hex(col.getHex())
      el.textContent = d.label
      const sub = document.createElement('span')
      sub.textContent = text.districts[d.id] ?? ''
      el.appendChild(sub)
    }))
  }

  /**
   * A drifting haze round a part we are guessing about. An unknown external gets the prototype's
   * thick cloud; a building whose claims are mostly inferred gets a light veil that keeps it legible
   * (several thick clouds side by side bloom into a white wall). Its puffs vary by the part's own seed: the same haze on
   * every open, whatever else the world holds.
   */
  function fogCloud(n: NodeRec, h: number, thick: boolean): void {
    const random = seededRandom(seedOf(`fog:${n.id}`))
    const count = thick ? 6 : 3
    const color = new THREE.Color(extras.fogTint).multiplyScalar(thick ? 0.8 : 0.6)
    for (let i = 0; i < count; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: fogTex, color, transparent: true, opacity: thick ? 0.2 : 0.1, depthWrite: false }))
      const a = (i / count) * Math.PI * 2
      const r = thick ? 4 : 5
      s.position.set(Math.cos(a) * r, h * 0.5 + random() * 3, Math.sin(a) * r)
      s.scale.setScalar((thick ? 7 : 5) + random() * (thick ? 4 : 2))
      s.userData = { a, r, y: s.position.y, sp: 0.1 + random() * 0.15 }
      n.group.add(s)
      fogSprites.push(s)
    }
  }

  /** A building's process shell: a wireframe dome over it, captioned with the process (only buildings carry one). */
  function processShell(n: NodeRec, procId: string, text: SceneText): void {
    const pc = text.processes[procId]
    const color = pc ? pc.color : theme.text
    const shellR = Math.max(4.4, n.height * 0.62)
    const geo = new THREE.SphereGeometry(shellR, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2)
    const shell = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.22 }))
    n.group.add(shell)
    shellCount++
    addLabel(n.group, 'proc', [0, shellR + 0.6, 0], (el) => {
      el.textContent = '⬡ ' + (pc ? pc.label : procId)
      el.style.color = color
      el.style.borderColor = color
    })
  }

  function buildBuilding(b: SceneBuilding, col: THREE.Color, text: SceneText): void {
    const g = new THREE.Group()
    g.position.set(b.pos[0], b.pos[1], b.pos[2])
    world.add(g)
    const fh = b.height / b.floors
    const n: NodeRec = {
      id: b.id, group: g, floors: [], floorLabels: [], mats: [], labels: [], height: b.height,
      anchor: new THREE.Vector3(b.pos[0], b.pos[1] + b.height, b.pos[2]), orb: false, exploded: false,
    }
    const ghost = b.look === 'wire'
    // A guessed-at building keeps its district's hue, washed toward the fog tint: still a building
    // of that district, only less certain.
    const lineColor = b.look === 'amber' ? extras.amber : ghost ? extras.ghost : b.look === 'fog' ? col.clone().lerp(new THREE.Color(extras.fogTint), 0.4) : col
    const heat = heatMix(b.heat)
    const glowColor = col.clone().lerp(new THREE.Color(HEAT_COLOR), heat.toward) // heat 0: the district colour itself
    const captions = text.floors[b.id] ?? []
    for (let k = 0; k < b.floors; k++) {
      const geo = new THREE.BoxGeometry(FLOOR_W, fh * 0.85, FLOOR_W)
      const mat = trackBase(new THREE.MeshStandardMaterial({
        color: extras.fill, emissive: glowColor, emissiveIntensity: ghost ? 0.05 : extras.fillGlow * heat.glow, metalness: 0.5, roughness: 0.3,
        transparent: true, opacity: ghost ? 0.07 : b.look === 'fog' ? extras.fillOpacity * 0.6 : extras.fillOpacity, depthWrite: writesDepth(!ghost, 1, b.look === 'fading'),
      }))
      n.mats.push(mat)
      const mesh = new THREE.Mesh(geo, mat)
      mesh.userData.nodeId = b.id
      mesh.userData.size = [FLOOR_W, fh * 0.85, FLOOR_W]
      pickables.push(mesh)
      const fl = new THREE.Group()
      fl.add(mesh)
      const em = trackBase(new THREE.LineBasicMaterial({ color: lineColor, transparent: true, opacity: ghost ? 0.6 : 1 }))
      n.mats.push(em)
      if (ghost) ghostMats.push(em)
      const seam = new THREE.LineSegments(new THREE.EdgesGeometry(geo), em)
      fl.add(seam)
      parts.push({ mesh, line: seam, node: n, kind: 'floor', depth: 0 })
      const baseY = fh * k + fh / 2
      fl.position.y = baseY
      fl.userData = { baseY, explodedY: fh * k * 2.4 + fh / 2 + 0.8 }
      const caption = captions[k]
      n.floorLabels.push(caption === undefined ? null : addLabel(fl, 'floor', [FLOOR_W * 0.5 + 0.4, 0, FLOOR_W * 0.5 + 0.4], (el) => {
        el.textContent = caption
        el.style.borderLeftColor = hex(col.getHex())
      }))
      g.add(fl)
      n.floors.push(fl)
    }
    if (b.floors > 1) { // flow column shown when the building is opened: work moving up through its floors
      const top = fh * (b.floors - 1) * 2.4 + fh / 2 + 0.8
      const x = -FLOOR_W * 0.5 - 0.7
      const z = FLOOR_W * 0.5 + 0.7
      const cm = trackBase(new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.7 }))
      n.mats.push(cm)
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, fh / 2 + 0.8, z), new THREE.Vector3(x, top, z)]), cm)
      line.visible = false
      g.add(line)
      n.flow = { line, y0: fh / 2 + 0.8, y1: top, dots: [] }
      for (let i = 0; i < 4; i++) {
        const d = new THREE.Mesh(GEO.sphere, new THREE.MeshBasicMaterial({ color: col }))
        d.scale.setScalar(0.45)
        d.position.set(x, 0, z)
        d.visible = false
        d.userData.t = i / 4
        g.add(d)
        n.flow.dots.push(d)
      }
    }
    if (b.outline) { // the code changed this part since the last reconcile: a proposed-colour shell, 8% larger, around the solid
      const om = trackBase(new THREE.LineBasicMaterial({ color: extras.ghost, transparent: true, opacity: 0.8 }))
      n.mats.push(om)
      ghostMats.push(om)
      const shell = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(FLOOR_W * OUTLINE_SCALE, b.height * OUTLINE_SCALE, FLOOR_W * OUTLINE_SCALE)), om)
      shell.position.y = b.height / 2
      g.add(shell)
    }
    if (b.ring) {
      const ringMat = trackBase(new THREE.MeshBasicMaterial({ color: extras.seal, transparent: true }))
      n.mats.push(ringMat)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.1, 8, 40), ringMat)
      ring.rotation.x = Math.PI / 2
      ring.position.y = b.height + 1.4
      g.add(ring)
      seals.push(ring)
    }
    if (b.look === 'fog') fogCloud(n, b.height, false)
    if (b.processShell !== undefined) processShell(n, b.processShell, text)
    const label = addLabel(g, 'bldg', [0, b.height + 3, 0], (el) => { el.textContent = text.labels[b.id] ?? b.id })
    n.labels.push(label)
    if (b.look === 'fading') {
      fadeMats.push(...n.mats)
      for (const m of n.mats) m.userData.fading = true // writes no depth (applyFocus)
    }
    // The whole building as one block, for the tiers further out (semantic zoom): one box and one
    // outline, no floor seams. It shares the first floor's materials (every building has a floor:
    // sceneModel), so focus, heat and change pulses reach it with them. The floors stay the pick targets.
    const block = new THREE.Mesh(UNIT_BOX, n.mats[0])
    block.scale.set(FLOOR_W, Math.max(0.01, b.height - fh * 0.15), FLOOR_W)
    block.position.y = b.height / 2
    block.userData.size = [1, 1, 1]
    block.visible = false
    const outline = new THREE.LineSegments(UNIT_EDGES, n.mats[1])
    outline.scale.copy(block.scale)
    outline.position.copy(block.position)
    outline.visible = false
    g.add(block, outline)
    parts.push({ mesh: block, line: outline, node: n, kind: 'block', depth: 0 })
    nodes.set(b.id, n)
  }

  function buildOrb(o: SceneOrb, text: SceneText): void {
    const g = new THREE.Group()
    g.position.set(o.pos[0], o.pos[1], o.pos[2])
    world.add(g)
    const col = new THREE.Color(o.fog ? extras.fogTint : theme.glow)
    const n: NodeRec = {
      id: o.id, group: g, floors: [], floorLabels: [], mats: [], labels: [], height: ORB_R * 2,
      anchor: new THREE.Vector3(o.pos[0], o.pos[1] + ORB_R * 2, o.pos[2]), orb: true, exploded: false,
    }
    const mat = trackBase(new THREE.MeshStandardMaterial({
      color: col.clone().multiplyScalar(0.35), emissive: col, emissiveIntensity: 0.12, metalness: 0.5, roughness: 0.3, transparent: true, opacity: 0.75,
    }))
    n.mats.push(mat)
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(ORB_R, 32, 16), mat)
    mesh.position.y = ORB_R
    mesh.userData.nodeId = o.id
    pickables.push(mesh)
    g.add(mesh)
    if (o.fog) fogCloud(n, ORB_R * 2, true)
    n.labels.push(addLabel(g, 'bldg', [0, ORB_R * 2 + 3, 0], (el) => { el.textContent = text.labels[o.id] ?? o.id }))
    nodes.set(o.id, n)
  }

  /**
   * A line's course with its ends `hf` and `ht` above their ground: on the roofs, or on the district
   * slabs (the districts tier). Its drawn geometry (a tube, or a dashed line's points) and its fat
   * invisible pick tube go with it.
   */
  function edgeShape(c: SceneConduit, hf: number, ht: number): EdgeShape {
    const a = vec(c.from).setY(c.from[1] + hf)
    const b = vec(c.to).setY(c.to[1] + ht)
    const ctrl = vec(c.ctrl).setY(c.ctrl[1] + (hf + ht) / 2)
    const curve = new THREE.QuadraticBezierCurve3(a, ctrl, b)
    const geo = c.dashed
      ? new THREE.BufferGeometry().setFromPoints(curve.getPoints(90))
      : new THREE.TubeGeometry(curve, 64, c.width * 0.55 * Math.min(scale, MAX_LINE_SCALE), 6)
    const label = curve.getPoint(0.5)
    label.y += 0.8
    return { curve, path: curve.getPoints(48), geo, pickGeo: new THREE.TubeGeometry(curve, 24, 0.8 * scale, 5), label }
  }

  function buildConduit(c: SceneConduit, heightAt: Map<string, number>, idAt: Map<string, string>, text: SceneText): void {
    const hf = heightAt.get(posKey(c.from)) ?? 0
    const ht = heightAt.get(posKey(c.to)) ?? 0
    const tall = edgeShape(c, hf, ht)
    const low = edgeShape(c, endHeight(idAt.get(posKey(c.from)), hf, 'districts', districtOf, slabHeight), endHeight(idAt.get(posKey(c.to)), ht, 'districts', districtOf, slabHeight))
    const curve = tall.curve
    const col = new THREE.Color(c.color)
    const rec: EdgeRec = { id: c.id, curve, tubeMats: [], packetMats: [], packets: [], pick: null as unknown as THREE.Mesh, label: null as unknown as CSS2DObject, focus: false, chars: 0, path: tall.path, reach: 0, drawn: null as unknown as THREE.Mesh, tall, low }
    if (!c.dashed) {
      const m = trackBase(new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: tubeOpacity }))
      rec.tubeMats.push(m)
      rec.drawn = new THREE.Mesh(tall.geo, m)
      rec.reach = c.width * 0.55 * Math.min(scale, MAX_LINE_SCALE)
    } else {
      const m = trackBase(new THREE.LineDashedMaterial({ color: extras.ghost, dashSize: 1, gapSize: 0.7, transparent: true, opacity: 0.85 }))
      rec.tubeMats.push(m)
      ghostMats.push(m)
      const line = new THREE.Line(low.geo, m)
      line.computeLineDistances() // each course gets its own dash lengths
      line.geometry = tall.geo
      line.computeLineDistances()
      rec.drawn = line
    }
    // After every batch of boxes (LINE_ORDER): a building behind a line is drawn before it and never
    // cut by it (the batches all sort at one point, so a line sorted among them could come first).
    rec.drawn.renderOrder = LINE_ORDER
    world.add(rec.drawn)
    // Fat invisible tube: a thin line is impossible to click. It does not hide a building behind it
    // (pick): there, only the drawn line itself takes the click.
    rec.reach = Math.max(rec.reach * LINE_REACH, MIN_LINE_REACH)
    const pick = new THREE.Mesh(tall.pickGeo, new THREE.MeshBasicMaterial({ visible: false }))
    pick.userData.edgeId = c.id
    world.add(pick)
    pickables.push(pick)
    rec.pick = pick
    const shape = text.cargoShapes[c.cargo] ?? 'sphere'
    const count = c.dashed ? 2 : 3
    // Where each packet starts on the line and its pace: by the line's own seed, the same on every open.
    const random = seededRandom(seedOf(`packets:${c.id}`))
    for (let i = 0; i < count; i++) {
      const m = trackBase(new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: c.dashed ? 0.6 : Math.min(1, tubeOpacity * 2.4) }))
      rec.packetMats.push(m)
      const s = new THREE.Mesh(GEO[shape], m)
      s.scale.setScalar(0.7 * Math.min(scale, MAX_LINE_SCALE))
      const t = reduced ? (i + 0.5) / count : random()
      s.position.copy(curve.getPoint(t))
      world.add(s)
      rec.packets.push({ s, t, sp: (c.dashed ? 0.06 : 0.11) * (0.75 + random() * 0.5) })
    }
    const el = document.createElement('div')
    el.className = 'lw-edge'
    const words = text.edges[c.id] ?? c.id
    el.textContent = words
    const lc = hex(c.dashed ? extras.ghost : col.getHex())
    el.style.borderColor = lc
    el.style.color = lc
    el.addEventListener('click', (ev) => { ev.stopPropagation(); opts.onEdgeLabel?.(c.id) })
    const lo = new CSS2DObject(el)
    lo.position.copy(tall.label)
    // Shown only for the lit lines (animate). Hidden through the object, never the element's
    // display: CSS2DRenderer rewrites style.display on every render, so a display set by hand is lost.
    lo.visible = false
    world.add(lo)
    rec.label = lo
    rec.chars = words.length
    edges.set(c.id, rec)
  }

  /** Whether the overview looks from the portrait direction, and whether it turns the city a quarter (overviewDir). */
  let portrait = false
  let turned = false
  /**
   * The overview frames the whole city: every platform's rim, every building to the top of its name
   * and every external, fitted with OVERVIEW_MARGIN to spare into the part of the picture the legend
   * and the ask bar leave free. It looks from OVERVIEW_DIR in a landscape fit area; in a portrait one,
   * more steeply down, the city turned so its long side runs up the picture (overviewDir). Done again
   * when the view is resized.
   */
  function fitOverview(model: SceneModel): void {
    if (model.buildings.length === 0 && model.orbs.length === 0) return
    const o = overviewOf(model, fitAspect(false), fitFov(false), height, portrait, districtHalfPx, districtDropPx)
    portrait = o.portrait
    if (o.turned !== turned) {
      turned = o.turned
      // Each district's name sits on the camera's side of its platform.
      for (const d of model.districts) {
        const [nx, nz] = turnGround(0, d.radius + 2, turned)
        districtRecs.get(d.id)?.o.position.set(nx, 0.4, nz)
      }
    }
    const dir = o.dir
    const fit = o.fit
    overviewDist = fit.dist
    overviewTarget.set(fit.target[0], fit.target[1], fit.target[2])
    overviewPos.set(overviewTarget.x + dir[0] * overviewDist, overviewTarget.y + dir[1] * overviewDist, overviewTarget.z + dir[2] * overviewDist)
    // Room to step back from the overview of even a very big world.
    controls.maxDistance = Math.max(420, overviewDist * 1.6)
    // The stars and the far plane go out with the overview. In a very tall, narrow view (a pane 480
    // wide on a 5K screen) the overview of a wide city stands thousands of units back: past a fixed
    // far plane, and outside the starfield, the whole picture was black. An ordinary world keeps both.
    const shell = Math.max(1, (overviewDist * STAR_ROOM) / STAR_INNER)
    stars.scale.setScalar(shell)
    starMat.size = STAR_SIZE * shell
    const far = Math.max(CAMERA_FAR, (STAR_OUTER * shell + controls.maxDistance + overviewTarget.length()) * 1.05)
    for (const cam of [camera, scout]) {
      cam.far = far
      cam.near = far * NEAR_PER_FAR
      cam.updateProjectionMatrix()
    }
    fitGrid()
  }

  /**
   * The overview of `model` in a fit area of this shape (`aspect`, the vertical field `fov`, `viewH` pixels high), each
   * district's name `halfPx` wide either side of its point and `dropPx` below it: the direction it looks from, whether
   * the view counts as portrait (held from `wasPortrait`) and the city is turned, and the fitted target and distance.
   */
  function overviewOf(
    model: SceneModel, aspect: number, fov: number, viewH: number, wasPortrait: boolean,
    halfPx: (id: string) => number, dropPx: (id: string) => number,
  ): { dir: V3; portrait: boolean; turned: boolean; fit: { target: V3; dist: number } } {
    const pts: V3[] = []
    const h = FLOOR_W / 2
    for (const b of model.buildings) {
      const [x, y, z] = b.pos
      for (const [dx, dz] of [[h, h], [-h, h], [h, -h], [-h, -h]]) pts.push([x + dx, y, z + dz], [x + dx, y + b.height + 4, z + dz])
    }
    for (const o of model.orbs) pts.push([o.pos[0] - ORB_R, o.pos[1], o.pos[2] - ORB_R], [o.pos[0] + ORB_R, o.pos[1] + ORB_R * 2 + 4, o.pos[2] + ORB_R])
    for (const d of model.districts) {
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2
        pts.push([d.pos[0] + Math.cos(a) * d.radius, d.pos[1], d.pos[2] + Math.sin(a) * d.radius])
      }
    }
    const view = overviewDir(aspect, pts.map((p) => [p[0], p[2]] as const), wasPortrait)
    const dir = view.dir
    const nameAt = (d: SceneDistrict): [number, number] => {
      const [ox, oz] = turnGround(0, d.radius + 4, view.turned)
      return [d.pos[0] + ox, d.pos[2] + oz]
    }
    for (const d of model.districts) {
      const [x, z] = nameAt(d)
      pts.push([x, d.pos[1] - 2, z]) // the district's name below its rim
    }
    let fit = fitView(pts, dir, fov, aspect, OVERVIEW_MARGIN, 40)
    // A district's name is its measured half width (DISTRICT_NAME_HALF_PX before it is measured) on
    // each side of its point, whatever the distance: at the fitted distance that is so many world
    // units, so the fit is done again with the name's ends in it (twice: the wider fit makes the name
    // a little wider in the world).
    const side = new THREE.Vector3(dir[2], 0, -dir[0]).normalize()
    for (let pass = 0; pass < 2 && model.districts.length > 0; pass++) {
      const perPx = (2 * fit.dist * Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2))) / viewH
      const named = [...pts]
      for (const d of model.districts) {
        const half = halfPx(d.id) * perPx
        const drop = dropPx(d.id) * perPx
        const [x, z] = nameAt(d)
        for (const k of [-1, 1]) named.push([x + side.x * half * k, d.pos[1] - 2 - drop, z + side.z * half * k])
      }
      fit = fitView(named, dir, fov, aspect, OVERVIEW_MARGIN, 40)
    }
    return { dir, portrait: view.portrait, turned: view.turned, fit }
  }

  /**
   * The world's scale against the prototype, from its overview in the reference view (SCALE_VIEW_W by SCALE_VIEW_H, no
   * panels, the names unmeasured): the lines, packets and pulses grow with the world's own size. It was taken from the
   * first fit of each draw, in the view and the panels' room of that moment, so a world drawn once before the legend's
   * room came, or a first map and then the complete world after it, drew its lines at two widths.
   */
  function worldScale(model: SceneModel): number {
    if (model.buildings.length === 0 && model.orbs.length === 0) return 1
    const f = viewFrame(SCALE_VIEW_W, SCALE_VIEW_H, BASE_FOV, freeArea(SCALE_VIEW_W, SCALE_VIEW_H, 0, 0, null))
    const o = overviewOf(model, f.fitAspect, f.fitFov, SCALE_VIEW_H, false, () => DISTRICT_NAME_HALF_PX, () => 0)
    return Math.max(1, Math.sqrt(o.fit.dist / PROTO_OVERVIEW))
  }

  /**
   * The grid follows the overview's last fit (the names measured, the panels' room and the view's size as they are
   * now), not the first: a grid sized by the fit done before the names were measured, or before a panel's room came,
   * showed its far edge somewhere else on another open of the same world. Only the lines change: the material is kept,
   * so no program is built again. A resize's fit waits for its size to hold (armSettle).
   */
  function fitGrid(): void {
    if (!grid || hidden()) return
    // A resize whose size has yet to hold (a divider dragged, its settle pending) keeps the grid it has, as a drag kept
    // it before OPENDIFF: the settle sizes it once, for the size the view comes to rest at. Sized at each size a drag
    // passed, it was built again on 29 of a drag's 40 resizes, up to 9.8 ms each (RZDIAG 47286000651).
    if (settleTimer !== null) return
    const size = groundGridSize(overviewDist)
    if (grid.userData.size === size) return
    const fresh = new THREE.GridHelper(size, size / GRID_CELL, extras.grid, extras.grid)
    grid.geometry.dispose()
    grid.geometry = fresh.geometry
    ;([] as THREE.Material[]).concat(fresh.material).forEach((m) => m.dispose())
    grid.userData.size = size
  }
  /**
   * A view with no room (a hidden pane, 1 pixel or less either way): its overview stands absurdly far out, so the grid
   * is not fitted to it; it keeps the size it had, and the next fit with room sizes it (OPENDIFF).
   */
  function hidden(): boolean {
    return Math.min(width, height) <= 1
  }

  /** A district name's own half width (measured; the constant when it cannot be) and the height under its point. */
  function districtLabel(id: string): { w: number; h: number } | undefined {
    const rec = districtRecs.get(id)
    if (!rec) return undefined
    measure([rec.o.element])
    return sizes.get(rec.o.element)
  }
  const districtHalfPx = (id: string): number => districtNameHalf(districtLabel(id)?.w ?? 0, DISTRICT_NAME_HALF_PX)
  const districtDropPx = (id: string): number => (districtLabel(id)?.h ?? 0) / 2

  function draw(model: SceneModel, text: SceneText, allEdgeLabels: boolean): void {
    if (drawAskedAt === null) drawAskedAt = performance.now()
    newLayout() // a line close-up is searched again in the new city
    lastModel = model
    lastText = text
    allLabels = allEdgeLabels
    changes.settle() // the objects rising or pulsing are about to be freed
    clearWorld()
    solids = null
    const keptGridSize = grid ? (grid.userData.size as number) : groundGridSize(0) // a draw in a view with no room keeps it (hidden)
    if (grid) { scene.remove(grid); grid.geometry.dispose(); ([] as THREE.Material[]).concat(grid.material).forEach((m) => m.dispose()); grid = null }
    // A draw's picture at rest (reduced motion) is a function of (model, text, viewport, theme) alone; the loop phase (loopTime), pace.held and turnEnded are the renderer's motion state and are kept across draws on purpose: never reset them here (OPENDIFF, ruled).
    // Each draw starts from the side a new view would take: the portrait hold (overviewDir's wasPortrait) is for a
    // resize within one open, so a divider dragged through the band does not flip the city, and never carries the
    // side of the open before into this one.
    portrait = false
    fitOverview(model) // first: the overview the grid starts from
    scale = worldScale(model) // the world's own size sizes the lines, packets and pulses below
    busy = busyness(model.conduits.length)
    tubeOpacity = clamp(0.38 * busy, MIN_TUBE_OPACITY, 0.38)
    scene.background = new THREE.Color(theme.background)
    fog.color.set(theme.background)
    bloomStrength = extras.bloom * Math.max(MIN_BLOOM, busy) // a busy city glows less
    if (bloom) bloom.strength = bloomStrength
    const gridSize = hidden() ? keptGridSize : groundGridSize(overviewDist) // until the names are measured: the last fit below sets it (fitGrid)
    grid = new THREE.GridHelper(gridSize, gridSize / GRID_CELL, extras.grid, extras.grid)
    grid.userData.size = gridSize
    grid.position.y = -1.3
    const gm = grid.material as THREE.Material
    gm.transparent = true
    gm.opacity = extras.gridOpacity
    grid.renderOrder = BACKDROP_ORDER // shows through the platforms above it
    scene.add(grid)

    for (const d of model.districts) buildDistrict(d, text)
    // Again, now the district names are in the page: the fit keeps their measured widths clear.
    fitOverview(model)
    for (const b of model.buildings) buildBuilding(b, hueColor(hueAt(model, b.pos)), text)
    for (const o of model.orbs) buildOrb(o, text)
    districtOf = districtsOf(model.buildings, model.districts)
    buildSlabs(slabsFor(model.districts, model.buildings), model, districtOf)
    const heightAt = new Map<string, number>()
    const idAt = new Map<string, string>()
    for (const b of model.buildings) { heightAt.set(posKey(b.pos), b.height); idAt.set(posKey(b.pos), b.id) }
    for (const o of model.orbs) heightAt.set(posKey(o.pos), ORB_R * 2)
    for (const c of model.conduits) buildConduit(c, heightAt, idAt, text)
    // At the districts tier a pick sees the slabs, not the buildings hidden under them: only the orbs and
    // the buildings on no district (ownTier) stand on their own.
    farPickables = pickables.filter((o) => {
      const id = o.userData.nodeId
      return typeof id !== 'string' || nodes.get(id)?.orb === true || !districtOf.has(id)
    })
    farPickables.push(...slabMeshes)
    const lines = (n: NodeRec): number => text.importance[n.id] ?? 0
    ranked = [...nodes.values()].sort((a, b) => lines(b) - lines(a) || b.height - a.height || (a.id < b.id ? -1 : 1))
    placed = new Map()

    for (let k = 0; k < 10; k++) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(0.75 * scale * (1 - k / 12), 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1 - k / 10 }))
      s.visible = false
      world.add(s)
      pulseBalls.push(s)
    }
    // The selection: a bright ring in the theme's glow colour, which the bloom picks up.
    selRing = new THREE.Mesh(new THREE.TorusGeometry(4.8, 0.2, 10, 64), new THREE.MeshBasicMaterial({ color: new THREE.Color(theme.glow).multiplyScalar(1.6) }))
    selRing.rotation.x = Math.PI / 2
    selRing.visible = false
    world.add(selRing)
    if (explodedId !== null && (nodes.get(explodedId)?.orb ?? true)) explodedId = null
    for (const n of nodes.values()) n.exploded = n.id === explodedId && !n.orb
    // After the open building is settled: a building gone from the new world no longer thickens it.
    fogTarget = fogFor()
    fog.density = fogTarget
    applyFocus()
    applyTier()
    wake()
  }

  /**
   * The districts from far away (spec: "districts from far away"): one slab per district, standing on
   * its platform as tall as its buildings are on average (slabsFor), with the district's glow, and its
   * outline in the district's colour, with a seam at every floor. Its buildings hide under it, so it
   * shows what they would (slabSignals): its hottest building's heat in its glow, a proposed-colour
   * outline round it when any of them is planned or changed, and the fog or fading look when all of
   * them have it (a fading slab, like a fading building, writes no depth). One draw call per look for
   * the slabs and one per look for their outlines; drawn at the districts tier only (applyTier).
   */
  function buildSlabs(slabs: Slab[], model: SceneModel, of: ReadonlyMap<string, string>): void {
    slabHeight = new Map(slabs.map((sl) => [sl.id, sl.height]))
    slabLooks = slabSignals(slabs.map((sl) => sl.id), model.buildings, of)
    const hue = new Map(model.districts.map((d) => [d.id, d.hue]))
    const byLook = new Map<SlabLook, number[]>()
    slabLooks.forEach((sg, i) => {
      const k = slabLook(sg)
      byLook.set(k, [...(byLook.get(k) ?? []), i])
    })
    const rim = UNIT_HEX_EDGES.attributes.position as THREE.BufferAttribute
    const heatColor = new THREE.Color(HEAT_COLOR)
    for (const [look, idx] of byLook) {
      const fading = look === 'fading'
      const m = trackBase(new THREE.MeshStandardMaterial({
        color: extras.fill, emissive: 0xffffff, emissiveIntensity: 1, metalness: 0.5, roughness: 0.3, transparent: true,
        opacity: look === 'fog' ? extras.fillOpacity * 0.6 : extras.fillOpacity, depthWrite: writesDepth(true, 1, fading),
        // The outline and the seams lie on the slab's own faces: its fill steps back in depth so they win the depth
        // test instead of flickering through it (a polygon offset moves faces only, never lines).
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      }))
      m.onBeforeCompile = (sh) => {
        sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', '').replace('#include <emissivemap_fragment>', EMISSIVE_TINT)
      }
      m.customProgramCacheKey = () => 'lw-slab'
      const im = new THREE.InstancedMesh(UNIT_HEX, m, idx.length)
      im.userData.slabIds = idx.map((i) => slabs[i].id)
      // The outline, and a seam round the slab at every floor (slabSeams): six segments each.
      const seams = idx.map((i) => slabSeams(slabs[i].height))
      const count = idx.reduce((n, _, j) => n + rim.count + seams[j].length * 12, 0)
      const pos = new Float32Array(count * 3)
      const cols = new Float32Array(pos.length)
      let o = 0
      idx.forEach((i, j) => {
        const sl = slabs[i]
        bm.compose(bv.set(sl.x, sl.y, sl.z), bq, bsc.set(sl.radius, sl.height, sl.radius))
        im.setMatrixAt(j, bm)
        const col = hueColor(hue.get(sl.id) as number) // a slab is a district's (slabsFor): it has a hue
        // The glow a building of this district would have at the slab's heat (buildBuilding's).
        const heat = heatMix(slabLooks[i].heat)
        im.setColorAt(j, bc.copy(col).lerp(heatColor, heat.toward).multiplyScalar(extras.fillGlow * heat.glow))
        // A fogged district's outline washes toward the fog tint, as a fogged building's does.
        const line = look === 'fog' ? col.clone().lerp(new THREE.Color(extras.fogTint), 0.4) : col
        const put = (x: number, y: number, z: number): void => {
          pos[o] = x; pos[o + 1] = y; pos[o + 2] = z
          cols[o] = line.r; cols[o + 1] = line.g; cols[o + 2] = line.b
          o += 3
        }
        for (let k = 0; k < rim.count; k++) {
          bv.fromBufferAttribute(rim, k).applyMatrix4(bm)
          put(bv.x, bv.y, bv.z)
        }
        // The hexagon's corners as CylinderGeometry lays them (x = sin, z = cos of the angle).
        for (const h of seams[j]) {
          for (let k = 0; k < 6; k++) {
            for (const c of [k, k + 1]) {
              const a = (c / 6) * Math.PI * 2
              put(sl.x + Math.sin(a) * sl.radius, sl.y + h, sl.z + Math.cos(a) * sl.radius)
            }
          }
        }
      })
      im.computeBoundingSphere()
      // On the platforms (drawn before it) and under the lines (LINE_ORDER, after it).
      im.renderOrder = LINE_ORDER / 2
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3))
      const lm = trackBase(new THREE.LineBasicMaterial({ vertexColors: true, transparent: fading, depthWrite: !fading }))
      const lines = new THREE.LineSegments(g, lm)
      lines.renderOrder = LINE_ORDER / 2
      if (fading) fadeMats.push(m, lm) // pulses out with the buildings it stands for
      slabMeshes.push(im)
      slabLines.push(lines)
    }
    // A planned or changed part under a slab: the proposed-colour outline its buildings wear, round the slab.
    const ringed = slabs.filter((_, i) => slabLooks[i].outline)
    if (ringed.length > 0) {
      const pos = new Float32Array(ringed.length * rim.count * 3)
      let o = 0
      for (const sl of ringed) {
        bm.compose(bv.set(sl.x, sl.y, sl.z), bq, bsc.set(sl.radius * OUTLINE_SCALE, sl.height * OUTLINE_SCALE, sl.radius * OUTLINE_SCALE))
        for (let k = 0; k < rim.count; k++, o += 3) bv.fromBufferAttribute(rim, k).applyMatrix4(bm).toArray(pos, o)
      }
      const om = trackBase(new THREE.LineBasicMaterial({ color: extras.ghost, transparent: true, opacity: 0.8 }))
      ghostMats.push(om) // pulses as a building's outline does
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      const shell = new THREE.LineSegments(g, om)
      shell.renderOrder = LINE_ORDER / 2
      slabLines.push(shell)
    }
    for (const o of [...slabMeshes, ...slabLines]) {
      o.visible = false
      world.add(o)
    }
  }

  /**
   * Lays the scene out for the camera's tier (semantic zoom), when it changes. At the districts tier
   * the buildings hide under their districts' slabs and every line runs from slab top to slab top,
   * over each end building's place; nearer in the buildings stand and the lines run roof to roof.
   */
  /**
   * The tier for the camera's distance (zoomTierAt), held at the buildings while parts are asked for
   * (heldTier), and drawn. Run every frame, and at once when a focus or selection changes: a click
   * right after a focus (before the next frame) must pick what that focus draws.
   */
  function retier(): void {
    const asked = focusHeld || (selectedId !== null && (nodes.has(selectedId) || edges.has(selectedId)))
    tier = heldTier(zoomTierAt(camera.position.distanceTo(controls.target) / overviewDist), asked)
    applyTier()
  }
  function applyTier(): void {
    if (tier === appliedTier) return
    appliedTier = tier
    solids = null
    const far = tier === 'districts'
    for (const n of nodes.values()) {
      if (n.orb) continue
      n.group.visible = ownTier(n.id, tier, districtOf) !== 'districts'
    }
    for (const o of [...slabMeshes, ...slabLines]) o.visible = far
    for (const e of edges.values()) {
      const sh = far ? e.low : e.tall
      e.curve = sh.curve
      e.path = sh.path
      e.drawn.geometry = sh.geo
      e.pick.geometry = sh.pickGeo
      e.label.position.copy(sh.label)
      for (const pk of e.packets) pk.s.position.copy(sh.curve.getPoint(pk.t))
    }
    placeRing()
    boxFrame = -1 // the buildings' screen boxes
    regroup = true
  }

  function applyFocus(): void {
    const f = focus
    const passive = f?.passive
    for (const n of nodes.values()) {
      const on = !f || f.ids.has(n.id)
      const k = on ? 1 : 0.12
      for (const m of n.mats) {
        m.userData.f = k
        if (!ghostMats.includes(m)) m.opacity = m.userData.base * k
        m.depthWrite = writesDepth(m.userData.depth !== false, k, m.userData.fading === true)
      }
      for (const l of n.labels) { l.dim = on ? 1 : 0.2; l.lit = !!f && on }
    }
    for (const e of edges.values()) {
      const on = !f || f.edgeIds.has(e.id)
      e.focus = !!f && on
      // A hovered building's labels gather over it: they must not catch the click meant for it.
      e.label.element.style.pointerEvents = e.focus && passive?.has(e.id) ? 'none' : ''
      for (const m of e.tubeMats) {
        const base = m.userData.base as number
        const o = f ? focusOpacity(base, on) : base
        m.userData.f = o / base // a line's base is never 0 (MIN_TUBE_OPACITY, a dashed line's 0.85)
        if (!ghostMats.includes(m)) m.opacity = o
        m.depthWrite = writesDepth(m.userData.depth !== false, f && !on ? 0 : 1, false)
      }
      for (const m of e.packetMats) {
        const base = m.userData.base as number
        m.opacity = f ? (on ? Math.min(1, base * 1.9) : base * 0.06) : base
      }
    }
    regroup = true // the opacities the batches are keyed by
  }

  function placeRing(): void {
    if (!selRing) return
    const n = selectedId === null ? undefined : nodes.get(selectedId)
    // A building hidden under its district's slab (the districts tier) shows no ring.
    selRing.visible = !!n && (n.orb || tier !== 'districts')
    if (n) {
      selRing.position.copy(n.group.position)
      selRing.position.y += n.orb ? -0.2 : 0.15
    }
  }

  // ---------------- camera ----------------
  /** Where a framing puts the camera, and what it looks at. */
  interface Shot { pos: THREE.Vector3; target: THREE.Vector3 }
  /** A line close-up's search: its shot, whether it shows both ends beside the card, the lines' balls it tested clearance against. */
  type Found = Shot & { clear: boolean; balls: Map<EdgeRec, THREE.Sphere> }
  /** The side a framing looks from, across the ground: that of `from`, the camera's offset from its target. */
  function sideOf(from: THREE.Vector3): THREE.Vector3 {
    const h = from.clone().setY(0)
    if (h.lengthSq() < 1e-12) return h.set(0, 0, 1)
    return h.normalize()
  }
  function shotAt(target: THREE.Vector3, dist: number, from: THREE.Vector3): Shot {
    const pos = target.clone().addScaledVector(sideOf(from), dist)
    pos.y = target.y + dist * 0.5
    return { pos, target }
  }
  function nodeTarget(n: NodeRec): THREE.Vector3 {
    const t = n.anchor.clone()
    t.y -= n.height * 0.45
    return t
  }

  /** Where `ids` are framed from the side of `from` (the camera's offset from its target when asked). */
  function shotFor(ids: string[], around: string[] | undefined, from: THREE.Vector3): Shot | null {
    const pts: THREE.Vector3[] = []
    let single: NodeRec | EdgeRec | null = null
    for (const id of ids) {
      const n = nodes.get(id)
      const e = edges.get(id)
      if (n) { pts.push(nodeTarget(n)); single = n } else if (e) { pts.push(e.curve.getPoint(0.5)); single = e }
    }
    if (pts.length === 0) return null
    if (pts.length === 1 && single) {
      if ('curve' in single) return lineShot(single, from)
      if (single.exploded) return shotAt(pts[0], 22 + single.floors.length * 2.5, from)
      return shotWith(single, pts[0], around ?? [], from)
    }
    const c = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(pts.length)
    const spread = Math.max(...pts.map((p) => p.distanceTo(c)))
    return shotAt(c, Math.max(30, spread * 2.2), from)
  }
  function frame(ids: string[], instant: boolean, around?: string[]): Promise<void> {
    const from = camera.position.clone().sub(controls.target)
    lineShots.clear() // a new framing looks from the camera's side as it is now: a line is searched again
    dropLineJob() // and a search owed for the framing before is not run on
    endTurn() // a flight ends the idle turn
    const flight = rig.frame({ ids: [...ids], around, from }, instant)
    wake()
    return flight
  }
  /** A panel opened, closed or changed size: the picture eases to the new free area and the camera follows. */
  function reframe(): void {
    dropLineJob() // a search owed for the old free area: the look is checked again for the new one, below or by the settle
    wake()
    applyView(false)
    if (!lastModel) return
    fitOverview(lastModel)
    fogTarget = fogFor()
    // While a resize's size has yet to hold (its settle pending), the panel's change only re-aims: the settle checks
    // the look once, at the size the view comes to rest at, not at each size a divider passes on the way.
    recheck = settleTimer === null ? 'now' : 'none'
    try {
      rig.refit()
    } finally {
      recheck = 'none'
    }
  }

  /**
   * One building with its neighbours in view: looking at the building from the current side, as
   * close as the neighbours allow (never closer than the prototype's framing, never further than
   * most of the overview: a neighbour across a big city stays lit by the focus, if out of the picture).
   */
  function shotWith(n: NodeRec, target: THREE.Vector3, around: string[], from: THREE.Vector3): Shot {
    const h = sideOf(from)
    const dir = new THREE.Vector3(h.x, 0.5, h.z).normalize()
    const pts: V3[] = []
    for (const id of [n.id, ...around]) {
      const m = nodes.get(id)
      if (!m) continue
      const base = m.group.position
      pts.push([base.x, base.y, base.z], [m.anchor.x, m.anchor.y + 3, m.anchor.z])
    }
    const t: V3 = [target.x, target.y, target.z]
    // Each name is a box on screen over its point: the point its half height (and the inset) higher is framed too,
    // so the clicked part's name is never cut at the picture's top (nameRoomFit).
    const names = pts.filter((_, i) => i % 2 === 1)
    const fitAt = (all: V3[]): { dist: number } => ({ dist: clamp(fitDistance(all, t, [dir.x, dir.y, dir.z], fitFov(), fitAspect(), CLOSE_UP_MARGIN, CLOSE_UP_MIN), CLOSE_UP_MIN, overviewDist * 0.7) })
    return { pos: target.clone().addScaledVector(dir, withNameRoom(pts, names, dir, fitAt).dist), target }
  }

  /**
   * A close-up along `dir` (`fit` frames a set of points) of `pts`, with room over each of the `names` points for its
   * name: NAME_ROOM_PX on screen, as high in the world as that is at the distance the camera ends at, seen from a
   * camera pitched down (a rise of h shows as h times the cosine of the pitch). Raising the points pushes the camera
   * back, which makes the same pixels taller in the world, so the room is worked out again at each new distance.
   */
  function withNameRoom<T extends { dist: number }>(pts: V3[], names: V3[], dir: THREE.Vector3, fit: (all: V3[]) => T): T {
    const a = areaFor(true)
    const perDist = (NAME_ROOM_PX * labelScale / Math.max(1, height - a.top - a.bottom)) * 2 * Math.tan(THREE.MathUtils.degToRad(fitFov()) / 2) / Math.max(0.1, Math.hypot(dir.x, dir.z))
    let got = fit(pts)
    for (let k = 0; k < NAME_ROOM_REFITS; k++) got = fit(pts.concat(names.map(([x, y, z]): V3 => [x, y + perDist * got.dist, z])))
    return got
  }

  /** The building or orb standing at a line's end: the nearest one across the ground, if any is that near. */
  function nodeAt(p: THREE.Vector3): NodeRec | null {
    let best: NodeRec | null = null
    let bestD = FLOOR_W * 1.5
    for (const n of nodes.values()) {
      const d = Math.hypot(n.group.position.x - p.x, n.group.position.z - p.z)
      if (d < bestD) { best = n; bestD = d }
    }
    return best
  }

  /** Whether a camera at `p` would stand inside a building or an orb (or just above its roof). */
  function insideAny(p: THREE.Vector3): boolean {
    for (const n of nodes.values()) {
      const g = n.group.position
      const reach = n.orb ? ORB_R + 1.5 : FLOOR_W + 1.5
      if (Math.hypot(g.x - p.x, g.z - p.z) < reach && p.y < g.y + n.height + 3) return true
    }
    return false
  }

  /**
   * Whether a camera at `eye` looking at `target` stands well clear of every building, orb and
   * other line (`skip` is the line being looked at): the nearest one is at least LINE_CLEAR of the
   * way to the target. A camera skimming the roofs of a busy district passes `insideAny` yet shows
   * nothing but the walls next to it, or the underside of the lines passing just over it.
   */
  function clearOf(eye: THREE.Vector3, target: THREE.Vector3, skip: EdgeRec, balls: Map<EdgeRec, THREE.Sphere>): boolean {
    const need = eye.distanceTo(target) * LINE_CLEAR
    for (const e of edges.values()) {
      // A line whose bounds stay `need` away has no point nearer: only a line near the eye is walked point by point.
      if (e !== skip && (balls.get(e) as THREE.Sphere).distanceToPoint(eye) < need && e.path.some((p) => p.distanceTo(eye) < need)) return false
    }
    for (const n of nodes.values()) {
      const g = n.group.position
      const r = n.orb ? ORB_R : FLOOR_W * 0.5
      const out = Math.max(0, Math.hypot(g.x - eye.x, g.z - eye.z) - r)
      const up = Math.max(0, g.y - eye.y, eye.y - (g.y + n.height))
      if (Math.hypot(out, up) < need) return false
    }
    return true
  }

  /** A camera for trying a framing before the camera flies there: the view's picture with the card open. */
  const scout = new THREE.PerspectiveCamera(BASE_FOV, 1, camera.near, camera.far)
  const scoutPt = new THREE.Vector3()
  // RZDIAG9 (see patch9.py): what endsHidden reads, digested part by part; a camera of its own for the timeline.
  const rz9Cam = new THREE.PerspectiveCamera(BASE_FOV, 1, camera.near, camera.far)
  let rz9Line: EdgeRec | null = null
  let rz9From: THREE.Vector3 | null = null
  let rz9Why = ''
  const rz9Ids = new WeakMap<object, number>()
  let rz9Next = 1
  function rz9Id(o: unknown): number {
    if (!o || typeof o !== 'object') return 0
    let i = rz9Ids.get(o as object)
    if (i === undefined) {
      i = rz9Next++
      rz9Ids.set(o as object, i)
    }
    return i
  }
  function rz9Va(a: FreeArea): string {
    const h = new Rz9H().f(width).f(height)
    for (const k of Object.keys(a).sort()) {
      const v = (a as unknown as Record<string, unknown>)[k]
      h.s(k)
      if (typeof v === 'number') h.f(v)
      else h.s(JSON.stringify(v))
    }
    return h.hex()
  }
  function rz9Vp(cam: THREE.PerspectiveCamera): string {
    const h = new Rz9H().f(cam.fov).f(cam.aspect).f(cam.near).f(cam.far).f(cam.zoom).f(cam.focus).f(cam.filmGauge).f(cam.filmOffset)
    const vw = cam.view
    if (vw) h.f(vw.enabled ? 1 : 0).f(vw.fullWidth).f(vw.fullHeight).f(vw.offsetX).f(vw.offsetY).f(vw.width).f(vw.height)
    else h.s('noview')
    h.m(cam.projectionMatrix.elements).m(cam.projectionMatrixInverse.elements).v(camera.up)
    h.f(ray.near).f(ray.far).s(JSON.stringify(ray.params)).f(ray.layers.mask)
    return h.hex()
  }
  function rz9Box(h: Rz9H, b: THREE.Box3 | null): void {
    if (b) h.v(b.min).v(b.max)
    else h.s('nobox')
  }
  function rz9Ball(h: Rz9H, b: THREE.Sphere | null): void {
    if (b) h.v(b.center).f(b.radius)
    else h.s('noball')
  }
  function rz9Wg(): string {
    const h = new Rz9H().f(pickables.length)
    for (const o of pickables) {
      const m = o as THREE.Mesh
      const ud = o.userData
      h.f(rz9Id(o)).s(o.type).f(o.layers.mask).s(ud.nodeId).s(ud.edgeId).s(Array.isArray(ud.slabIds) ? (ud.slabIds as string[]).join('\u0001') : '-')
      const g = m.geometry as THREE.BufferGeometry | undefined
      if (g) {
        const at = g.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
        const ix = g.getIndex()
        h.f(rz9Id(g)).f(rz9Id(at))
        if (at) h.f((at as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (at as THREE.InterleavedBufferAttribute).data.version : (at as THREE.BufferAttribute).version).f(at.count).f(at.itemSize).f(rz9Id((at as THREE.BufferAttribute).array))
        h.f(rz9Id(ix))
        if (ix) h.f(ix.version).f(ix.count).f(rz9Id(ix.array))
        h.f(g.drawRange.start).f(g.drawRange.count).f(g.groups.length)
        for (const gr of g.groups) h.f(gr.start).f(gr.count).f(gr.materialIndex ?? -1)
        rz9Ball(h, g.boundingSphere)
        rz9Box(h, g.boundingBox)
        const ma = g.morphAttributes.position
        h.f(ma ? ma.length : -1).f(g.morphTargetsRelative ? 1 : 0)
      } else h.s('nogeo')
      const mats = Array.isArray(m.material) ? m.material : [m.material]
      h.f(Array.isArray(m.material) ? mats.length : -1)
      for (const mt of mats) h.f(rz9Id(mt)).f(mt ? mt.side : -1)
      if (m.morphTargetInfluences) h.m(m.morphTargetInfluences)
      else h.s('nomorph')
      const im = o as unknown as { isInstancedMesh?: boolean; count: number; instanceMatrix: THREE.BufferAttribute; boundingSphere: THREE.Sphere | null; isSkinnedMesh?: boolean }
      if (im.isInstancedMesh) {
        h.f(im.count).f(rz9Id(im.instanceMatrix)).f(im.instanceMatrix.version)
        rz9Ball(h, im.boundingSphere)
      } else h.s('noinst')
      h.f(im.isSkinnedMesh ? 1 : 0)
    }
    return h.hex()
  }
  function rz9Wm(): string {
    const h = new Rz9H().f(pickables.length)
    for (const o of pickables) h.m(o.matrixWorld.elements)
    return h.m(world.matrixWorld.elements).hex()
  }
  function rz9Wl(): string {
    const h = new Rz9H()
    const seen = new Set<THREE.Object3D>()
    for (const o0 of [...pickables, world]) {
      for (let p: THREE.Object3D | null = o0; p && !seen.has(p); p = p.parent) {
        seen.add(p)
        h.f(rz9Id(p)).f(rz9Id(p.parent)).v(p.position).f(p.quaternion.x).f(p.quaternion.y).f(p.quaternion.z).f(p.quaternion.w).v(p.scale).f(p.matrixAutoUpdate ? 1 : 0)
        if (!p.matrixAutoUpdate) h.m(p.matrix.elements)
      }
    }
    return h.hex()
  }
  function rz9Wb(): string {
    const h = new Rz9H().m(pickBalls).m(pickFrom).f(pickGroups.length)
    for (const g of pickGroups) {
      rz9Ball(h, g.ball)
      h.m(g.members)
    }
    return h.hex()
  }
  function rz9Wn(): string {
    const h = new Rz9H().f(nodes.size)
    for (const n of nodes.values()) h.s(n.id).v(n.group.position)
    h.f(edges.size)
    for (const e of edges.values()) {
      h.s(e.id).f(e.reach).v(e.curve.v0).v(e.curve.v2).f(e.path.length)
      for (const p of e.path) h.v(p)
    }
    return h.hex()
  }
  function rz9Wc(): string {
    const h = new Rz9H().f(pickables.length)
    for (const o of pickables) {
      const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined
      const at = g ? g.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined : undefined
      if (at) {
        if ((at as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) {
          for (let i = 0; i < at.count; i++) h.f(at.getX(i)).f(at.getY(i)).f(at.getZ(i))
        } else h.m((at as THREE.BufferAttribute).array as ArrayLike<number>)
      } else h.s('noat')
      const ix = g ? g.getIndex() : null
      if (ix) h.m(ix.array as ArrayLike<number>)
      else h.s('noix')
      const im = o as unknown as { isInstancedMesh?: boolean; instanceMatrix: THREE.BufferAttribute }
      if (im.isInstancedMesh) h.m(im.instanceMatrix.array as ArrayLike<number>)
    }
    return h.hex()
  }
  function rz9E(ends: LineEnd[]): string {
    const h = new Rz9H().f(ends.length)
    for (const end of ends) {
      h.s(end.node.id).f(end.probes.length)
      for (const p of end.probes) h.v(p)
      rz9Ball(h, end.ball)
    }
    return h.hex()
  }
  /** The search-level inputs of a search for line `e` from `from` (lineSearch, as it reads them before its looks). */
  function rz9S(e: EdgeRec, from: THREE.Vector3): string {
    const h = new Rz9H().s(e.id).v(e.curve.v0).v(e.curve.v1).v(e.curve.v2).f(e.reach).f(e.path.length)
    for (const p of e.path) h.v(p)
    const hh = sideOf(from)
    const along = e.curve.v2.clone().sub(e.curve.v0).setY(0)
    if (along.lengthSq() > 1e-6) {
      const side = new THREE.Vector3(along.z, 0, -along.x).normalize()
      hh.copy(side.dot(hh) < 0 ? side.negate() : side)
    }
    h.v(hh).f(fitFov()).f(fitAspect()).f(overviewDist).f(controls.maxDistance).f(labelScale)
    h.f(nodes.size)
    for (const n of nodes.values()) h.s(n.id).v(n.anchor).f(n.height).f(n.orb ? 1 : 0).f(n.floors.length).v(n.group.position)
    return h.s(rz9E(lineEnds(e))).hex()
  }
  /** One look's key: [t, src, P, M, E, Va, Vp, Wg, Wm, Wb, Wn] (each digest interned by part). */
  function rz9Key(ends: LineEnd[], eye: THREE.Vector3, target: THREE.Vector3, most: number, a: FreeArea, src: number | string): Array<number | string> {
    const r = rz9()
    return [Math.round(performance.now() * 100) / 100, src, rz9Ix(r, 'P', new Rz9H().v(eye).v(target).hex()), most, rz9Ix(r, 'E', rz9E(ends)), rz9Ix(r, 'Va', rz9Va(a)), rz9Ix(r, 'Vp', rz9Vp(scout)),
      rz9Ix(r, 'Wg', rz9Wg()), rz9Ix(r, 'Wm', rz9Wm()), rz9Ix(r, 'Wb', rz9Wb()), rz9Ix(r, 'Wn', rz9Wn())]
  }
  /** The look's record; `keyMs`: the key's own ms (already counted in self), with this record's added. */
  function rz9Done(key: Array<number | string> | null, hidden: number, ends: string, rays: number, keyMs: number): void {
    const t0 = performance.now()
    const r = rz9()
    const rec: Array<number | string> | null = key ? [...key, hidden, ends, rays, 0] : null
    if (rec && r.L.length < RZ9_LOOKS) r.L.push(rec)
    else if (rec) r.cutL++
    const ms = performance.now() - t0
    r.self += ms
    if (rec) rec[14] = Math.round((keyMs + ms) * 1000) / 1000
  }
  if (RZ9_KEYS) void [rz9Wl, rz9Wc] // (RZDIAG9's world samplers, off in RZDIAG9b)
  /** A timeline sample: [t, kind, job, Va, Vp, Wg, Wl, Wm, Wn, S, Wc, ms] (RZDIAG9b: Wg Wl Wm Wn Wc -1; S -1 at frames or with no line). */
  function rz9Tick(kind: string, job: number, e: EdgeRec | null, from: THREE.Vector3 | null): void {
    const t0 = performance.now()
    const r = rz9()
    try {
      if (r.T.length >= RZ9_TICKS) { r.cutT++; return }
      const a = areaFor(true)
      rz9Cam.near = scout.near
      rz9Cam.far = scout.far
      lens(rz9Cam, a)
      // RZDIAG9b (lean): the world parts held one value through every RZDIAG9 drag (Wg Wl Wm Wn Wc): not sampled; S not at frames.
      r.T.push([Math.round(t0 * 100) / 100, kind, job, rz9Ix(r, 'Va', rz9Va(a)), rz9Ix(r, 'Vp', rz9Vp(rz9Cam)), -1, -1, -1, -1,
        e && from && kind !== 'f' ? rz9Ix(r, 'S', rz9S(e, from)) : -1, -1, 0])
      const last = r.T[r.T.length - 1]
      last[11] = Math.round((performance.now() - t0) * 1000) / 1000
    } catch {
      r.err++
    } finally {
      r.self += performance.now() - t0
    }
  }
  /** A line's end as its close-up tests it: the building or orb, its probe points (lineProbes) and a ball holding them all. */
  interface LineEnd { node: NodeRec; probes: THREE.Vector3[]; ball: THREE.Sphere }
  /**
   * The pick shapes' balls (chunksOf) in the world, taken once per line close-up: `pickBalls` holds them all,
   * pick object i's from `pickFrom[i]` up to `pickFrom[i + 1]`. `pickGroups` gathers the pick objects of each
   * building, orb and line, in a ball round all of theirs: a sight line that passes wide of a tower is not
   * tested against each of its floors.
   */
  let pickBalls = new Float64Array(0)
  let pickFrom = new Int32Array(1)
  let pickGroups: Array<{ ball: THREE.Sphere; members: number[] }> = []
  /** What takePickBalls took the balls from (pickStamp): freshPickBalls takes them again only if it no longer holds. */
  let ballsStamp: PickStamp = pickStamp([])
  function takePickBalls(): void {
    const own = pickables.map((o) => chunksOf((o as THREE.Mesh).geometry))
    pickFrom = new Int32Array(pickables.length + 1)
    own.forEach((c, i) => { pickFrom[i + 1] = pickFrom[i] + c.length / 4 })
    pickBalls = new Float64Array(pickFrom[pickables.length] * 4)
    ballsStamp = pickStamp(pickables)
    pickables.forEach((o, i) => worldBallsInto(o, own[i], pickBalls, pickFrom[i]))
    const owners = new Map<unknown, number[]>()
    pickables.forEach((o, i) => {
      const key = o.userData.nodeId ?? o.userData.edgeId
      const list = owners.get(key)
      if (list) list.push(i)
      else owners.set(key, [i])
    })
    pickGroups = [...owners.values()].map((members) => {
      const box = new THREE.Box3()
      for (const i of members) {
        for (let j = pickFrom[i] * 4; j < pickFrom[i + 1] * 4; j += 4) {
          const r = pickBalls[j + 3]
          box.expandByPoint(scoutPt.set(pickBalls[j] - r, pickBalls[j + 1] - r, pickBalls[j + 2] - r))
          box.expandByPoint(scoutPt.set(pickBalls[j] + r, pickBalls[j + 1] + r, pickBalls[j + 2] + r))
        }
      }
      // A ball round the box round the members' balls: it holds them all.
      return { ball: box.getBoundingSphere(new THREE.Sphere()), members }
    })
  }
  /**
   * The pick balls taken again if a pick object has moved or changed since they were taken (or the objects changed): a
   * search owed runs on across frames, and a tower's floors may ease or rise between its slices. Whether anything has
   * is told by the stamp the balls were taken with (stampHolds), with no update of the scene's matrices (OPENDIFF R6:
   * that update, every slice, cost about 10 ms while nothing had moved); only when it no longer holds are the matrices
   * brought up to date, as the search's own start does, and the balls taken again.
   */
  function freshPickBalls(): void {
    if (stampHolds(ballsStamp, pickables)) return
    nearAudit.retakes++
    scene.updateMatrixWorld()
    takePickBalls()
  }
  /**
   * The pick objects (their indices in `pickables`, out of `among`) with a ball (takePickBalls) within `reach` of the
   * segment from `eye` to `to`. A click at one of a line end's probe points picks the end only by what the ray meets
   * before it reaches that point (the point lies inside the end's floor or orb, and whatever lies behind it loses to
   * the end): every such thing is in the list for that point, which the click then tests alone. The list for the
   * end's ball (its centre, its radius) holds the list for each of its points: that one is taken once per end.
   * With `parts`, each object listed also gets the list of all its near pieces there, in the same order (pickNear).
   */
  function pickablesToward(eye: THREE.Vector3, to: THREE.Vector3, reach: number, among: number[] | null, parts?: number[][]): number[] {
    const dx = to.x - eye.x
    const dy = to.y - eye.y
    const dz = to.z - eye.z
    const len2 = dx * dx + dy * dy + dz * dz
    const near = (x: number, y: number, z: number, r: number): boolean => {
      const t = clamp(((x - eye.x) * dx + (y - eye.y) * dy + (z - eye.z) * dz) / len2, 0, 1)
      return Math.pow(x - eye.x - t * dx, 2) + Math.pow(y - eye.y - t * dy, 2) + Math.pow(z - eye.z - t * dz, 2) <= Math.pow(r + reach, 2)
    }
    const out: number[] = []
    const test = (i: number): void => {
      const ks = piecesNear(pickBalls, pickFrom[i], pickFrom[i + 1], eye, to, reach, !!parts)
      if (!ks) return
      out.push(i)
      if (parts) parts.push(ks)
    }
    if (among) among.forEach(test)
    else for (const g of pickGroups) if (near(g.ball.center.x, g.ball.center.y, g.ball.center.z, g.ball.radius)) g.members.forEach(test)
    return out
  }
  /**
   * How many of `ends` show nowhere from `eye` looking at `target`, with the card open (counting stops at `most`:
   * past that, how many more is not asked). An end shows where one of its probe points lies END_INSET_PX or more
   * inside the part of the view the panels leave free, and a click there picks that end (rayHit), not a tower or a
   * line in front of it: the promise of a line's close-up, both ends in view beside the card.
   */
  function endsHidden(ends: LineEnd[], eye: THREE.Vector3, target: THREE.Vector3, most: number): number {
    const rz8c = rz8Ctx
    rz8Ctx = null
    let rz8Rays = 0
    let rz8Strict = -1
    let rz8Relax = -1
    const rz8Ends: string[] = []
    const a = areaFor(true)
    lens(scout, a)
    scout.position.copy(eye)
    scout.up.copy(camera.up)
    scout.lookAt(target)
    scout.updateMatrixWorld()
    const rz9T0 = performance.now()
    const rz9W = rz9Why
    rz9Why = ''
    const rz9C0 = rz3().ray.calls
    let rz9K: Array<number | string> | null = null
    if (RZ9_KEYS) try { rz9K = rz9Key(ends, eye, target, most, a, rz8c ? (rz8c.s as Rz8Search).job : (rz9W || 'x')) } catch { rz9().err++ }
    const rz9KeyMs = performance.now() - rz9T0
    rz9().self += rz9KeyMs
    const rz9Ends: string[] = []
    // Where each end falls in the free area first (cheap), then the clicks there (rays).
    const spots = ends.map((end) => end.probes.flatMap((p) => {
      scoutPt.copy(p).project(scout)
      return inFreeArea(scoutPt.x, scoutPt.y, width, height, a, END_INSET_PX, scoutPt.z) ? [[scoutPt.x, scoutPt.y, p] as const] : []
    }))
    let hidden = spots.filter((sp) => sp.length === 0).length
    if (hidden > 0) {
      if (rz8c) rz8Look(rz8c, most, ends.length, 0, -1, -1, hidden, '')
      rz9Done(rz9K, hidden, 'pre:' + spots.map((sp) => sp.length).join(','), 0, rz9KeyMs)
      return hidden
    }
    for (let k = 0; k < ends.length && hidden < most; k++) {
      const { node, ball } = ends[k]
      const near = pickablesToward(eye, ball.center, ball.radius, null)
      let rz8Shown = -1
      const shows = spots[k].some(([x, y, p], rz8Si) => {
        if (rz8c) {
          const rz8T = performance.now()
          if (rz8Strict < 0 && rz8Decided(rz8c, hidden, k, ends.length, most, false)) rz8Strict = rz8Rays
          if (rz8Relax < 0 && rz8Decided(rz8c, hidden, k, ends.length, most, true)) rz8Relax = rz8Rays
          rz8Rays++
          ;(rz8c.s as Rz8Search).self += performance.now() - rz8T
        }
        // (a hair of room round the sight line: the click's ray comes back through the point with rounding)
        const reach = 1e-3 * (1 + eye.distanceTo(p))
        const parts: number[][] = []
        const objs = pickablesToward(eye, p, reach, near, parts).map((i) => pickables[i])
        const rzFb = nearAudit.fallbacks
        const rzR0 = performance.now()
        aim(scout, x, y)
        const hit = renderPickOf(pickNear(ray, objs, parts, eye, p, reach, pickKinds))
        const rzRay = rz3().ray
        rzRay.calls++
        rzRay.cands += objs.length
        rzRay.ms += performance.now() - rzR0
        rz5Tested(objs, parts, nearAudit.fallbacks > rzFb)
        const rz8Show = !!hit && hit.kind === 'node' && hit.id === node.id
        if (rz8Show) rz8Shown = rz8Si
        return rz8Show
      })
      if (!shows) hidden++
      if (rz8c) rz8Ends.push(`${spots[k].length}:${rz8Shown}`)
      rz9Ends.push(`${spots[k].length}:${rz8Shown}`)
    }
    if (rz8c) {
      const rz8T = performance.now()
      rz8Look(rz8c, most, ends.length, rz8Rays, rz8Strict, rz8Relax, hidden, rz8Ends.join(' '))
      ;(rz8c.s as Rz8Search).self += performance.now() - rz8T
    }
    rz9Done(rz9K, hidden, rz9Ends.join(' '), rz3().ray.calls - rz9C0, rz9KeyMs)
    return hidden
  }

  /**
   * Whether nothing stands between `eye` and `p`: no building or orb (an upright cylinder round it, from just
   * under its foot to its roof) crosses the sight line, leaving out its first and last step (a share of the
   * way, as the walk along it in steps of FLOOR_W * 0.4 once did, at most an eighth): `p` may sit on a face.
   * Worked out for each building at once, not step by step: a sight line thousands of units long costs no more.
   */
  function inSight(eye: THREE.Vector3, p: THREE.Vector3): boolean {
    const edge = 1 / Math.max(8, Math.ceil(eye.distanceTo(p) / (FLOOR_W * 0.4)))
    const dx = p.x - eye.x
    // (the tiny shares keep a level or upright sight line from dividing by nothing)
    const dy = p.y - eye.y + 1e-9
    const dz = p.z - eye.z
    const a = dx * dx + dz * dz + 1e-12
    for (const n of nodes.values()) {
      const g = n.group.position
      const r = n.orb ? ORB_R : FLOOR_W * 0.5
      // Where along the way (0 at eye, 1 at p) the line is within the cylinder's round (between the roots;
      // NaN, so nowhere, when it passes wide of it) and within its height.
      const fx = eye.x - g.x
      const fz = eye.z - g.z
      const b = fx * dx + fz * dz
      const root = Math.sqrt(b * b - a * (fx * fx + fz * fz - r * r))
      const lo = (g.y - 0.5 - eye.y) / dy
      const hi = (g.y + n.height - eye.y) / dy
      if (Math.max(edge, (-b - root) / a, Math.min(lo, hi)) < Math.min(1 - edge, (-b + root) / a, Math.max(lo, hi))) return false
    }
    return true
  }

  /**
   * A line from outside: looking across it from the side the camera is on, a little from above,
   * far enough out that the whole arch and both end buildings (their upper part, to the name) are in the picture,
   * never closer than the prototype's framing, and never from inside a building (the camera steps
   * back until it is clear of them all). Between buildings in a busy district the near towers can
   * hide the arch or its ends, so the camera steps back (LINE_BACKS) and climbs (LINE_LIFTS, up to
   * nearly overhead) until the middle of the line and both end buildings are in clear sight, from
   * a spot well clear of every roof, with a click on each end picking it beside the card (endsHidden).
   * A long line across the city, or ends buried in towers, gets a wider look (LINE_TURNS,
   * LINE_WIDE_LIFTS, backing off up to the controls' reach) until both ends show, else the view
   * that shows the most of them. When nothing shows an end, the camera looks down from high above,
   * backing off until it is clear of the roofs around it.
   */
  /**
   * A line's close-up (WP2 M-a). The search (searchLineShot) runs once per line, framing and layout: a resize or a
   * panel change, which the rig answers by asking for the framing's shot again (resized, refit), only fits the kept
   * shot's distance to the new free area (reaim), with no search. After a panel's change, and once a resize's size has
   * held (the buffer's settle), the re-aimed look is checked as the search accepts one (keptLookHolds); one that fails
   * there searches again: at once after a panel's change, in slices after the settle (startLineJob). A new framing, a
   * new layout and an explode search again.
   */
  const lineShots = createLineShotCache()
  let layoutVersion = 0
  /**
   * How the framing's shot is asked for: 'now' again after a panel's change (reframe), the look checked and searched
   * again at once; 'later' once a resize's size has held (settleCheck), the look checked and any search it owes run in
   * slices after the settle's task; 'none' for each frame of a divider dragged, which is only re-aimed.
   */
  let recheck: 'none' | 'now' | 'later' = 'none'
  /** The other lines' balls each kept close-up's search tested its camera's clearance against (clearOf). */
  const keptBalls = new WeakMap<CachedLineShot, Map<EdgeRec, THREE.Sphere>>()
  /** The box a line end's probe points are measured in, for the ball round them (lineEnds). */
  const endBox = new THREE.Box3()
  function newLayout(): void {
    layoutVersion++
    lineShots.clear()
    dropLineJob() // a search owed in the old city
  }
  function lineShot(e: EdgeRec, from: THREE.Vector3): Shot {
    rz9Line = e
    rz9From = from.clone()
    const key = lineShotKey(e.id, layoutVersion)
    const kept = lineShots.get(key)
    if (kept) {
      const shot = keptShot(kept)
      // A panel that changed size (the building card giving way to a taller line card), or a view resized, moves the
      // camera along the kept look, closer or further out, where a tower can stand in front of an end that showed from
      // the searched spot, or round the camera itself. After a panel's change, and once a resize's size has held, the
      // look is checked there as the search accepts one (keptLookHolds): one that fails is dropped, and the search runs
      // again for the new free area, going on to its next look (after a resize, in slices after the settle's task: the
      // camera keeps the re-aimed look till the search lands). Each frame of a divider dragged is only re-aimed, as is
      // a look that already hid an end when it was found. A settle while a search is owed starts no other: the one
      // owed checks its own look as it lands, at the size the view has then.
      if (recheck === 'none' || !kept.clear) return shot
      if (recheck === 'later') {
        if (!lineJob && !keptLookHolds(kept, e, shot)) startLineJob(key, e, from, 'kept')
        return shot
      }
      if (keptLookHolds(kept, e, shot)) return shot
    } else if (recheck === 'later' || lineJob) {
      // No look kept (a new layout before the size held): the camera stays where it is till the search lands. A resize
      // while that search is owed (only re-aimed) searches nothing at once either: the search owed lands for it.
      if (!lineJob) startLineJob(key, e, from, 'none')
      return { pos: camera.position.clone(), target: controls.target.clone() }
    }
    return keepSearch(key, e, searchLineShot(e, from))
  }
  /** A kept look re-aimed to the free area the view has now: the camera moved along it, closer or further out. */
  function keptShot(kept: CachedLineShot): Shot {
    const { pos, target } = reaim(kept, fitAspect(), fitFov(), { margin: CLOSE_UP_MARGIN, minDist: CLOSE_UP_MIN, maxDist: controls.maxDistance })
    return { pos: new THREE.Vector3(...pos), target: new THREE.Vector3(...target) }
  }
  /** A search's look kept for the line under `key`, fitted to the free area it was searched in, and its shot. */
  function keepSearch(key: string, e: EdgeRec, found: Found): Shot {
    const { pos, target: aim, clear, balls } = found
    const { points } = lineFrame(e)
    const off = pos.clone().sub(aim)
    const dist = Math.max(1e-6, off.length())
    const dir: V3 = [off.x / dist, off.y / dist, off.z / dist]
    const target: V3 = [aim.x, aim.y, aim.z]
    const fitted = fitDistance(points, target, dir, fitFov(), fitAspect(), CLOSE_UP_MARGIN, CLOSE_UP_MIN)
    const entry: CachedLineShot = { dir, target, points, stretch: dist / fitted, clear }
    lineShots.put(key, entry)
    keptBalls.set(entry, balls)
    return { pos, target: aim }
  }
  /**
   * The search a settle owes (lineShot), under way: run SEARCH_SLICE_MS at a time, each slice in a task of its own
   * (soon), so the drag's end leaves no long task. Once it lands, its look is kept and the camera glides to it (refit);
   * till then the camera's flight counts as under way (motionState), so a wait for the camera to come to rest waits for
   * it. A resize keeps it (R4, "finish, don't restart"): its slices run on at the new size (sized marks that the size
   * changed while it ran), and as it lands its look is checked at the size the view has then, as a settle checks a
   * kept look (keptLookHolds). A look that fails there, or, after the size changed, a look that hid an end (part of
   * its looks were tried at the old size), starts exactly one search more; a settle while one is owed starts none, so
   * at most one is ever owed. A panel's change, a new framing or layout, an explode, a pane hidden or the view closed
   * drops it (dropLineJob): its next slice finds another job, or none, and stops, with no step run and nothing kept.
   */
  let lineJob: { it: Generator<void, Found, void>; sized: boolean } | null = null
  /**
   * A slice's task: posted to the browser's task scheduler as a user-visible task where it has one (Chromium:
   * scheduler.postTask, which no nesting clamps), else a zero timer (jsdom). Which one is found once, here.
   */
  const tasks = (globalThis as unknown as { scheduler?: { postTask?: unknown } }).scheduler
  const soon: (slice: () => void) => void = typeof tasks?.postTask === 'function'
    ? (slice) => { void (tasks as TaskScheduler).postTask(slice, { priority: 'user-visible' }) }
    : (slice) => { setTimeout(slice, 0) }
  function startLineJob(key: string, e: EdgeRec, from: THREE.Vector3, rzWhy = 'other'): void {
    {
      const r6 = rz6()
      const t = performance.now()
      r6.searches.push({ t, job: rz3().jobs.started + 1, why: rzWhy, sincePrevEnd: r6.lastSearchEnd < 0 ? -1 : t - r6.lastSearchEnd, replaced: lineJob !== null })
    }
    const job = { it: lineSearch(e, from.clone()), sized: false }
    const rzJob = ++rz3().jobs.started
    lineJob = job
    let begun = false
    const slice = (): void => {
      const rz0 = performance.now()
      const rz9S0 = rz9().self
      let rzLast = false
      let rzGuard = -1
      const rzRayMs0 = rz3().ray.ms
      const rzRays0 = rz3().ray.calls
      try {
      if (lineJob !== job) { rz3().jobs.staleSlices++; return }
      if (begun) {
        const rzF0 = performance.now()
        const rzK = nearAudit.retakes
        freshPickBalls() // the world may have moved since its last slice (its first takes them itself)
        rzGuard = performance.now() - rzF0
        rz5().refresh.push(rzGuard)
        if (nearAudit.retakes > rzK) rz5().retakes++
      }
      begun = true
      rz9Tick('l', rzJob, e, from)
      rz8Job = rzJob // (a search reads it as it starts, on its first slice)
      const t0 = performance.now()
      let s = job.it.next()
      while (!s.done && performance.now() - t0 < SEARCH_SLICE_MS) s = job.it.next()
      if (!s.done) {
        soon(slice)
        return
      }
      lineJob = null
      rz6().lastSearchEnd = performance.now()
      keepSearch(key, e, s.value)
      const kept = lineShots.get(key) as CachedLineShot
      if (kept.clear ? !keptLookHolds(kept, e, keptShot(kept)) : job.sized) {
        startLineJob(key, e, from, kept.clear ? (job.sized ? 'landed-failed-sized' : 'landed-failed') : 'sized') // exactly one search more, at the size the view has: the camera keeps its look till it lands
        return
      }
      rig.refit()
      wake()
      rzLast = true
      rz3().jobs.done++
      } finally {
        const rzEnd = performance.now()
        const rzS = { ms: rzEnd - rz0, guard: rzGuard, rayMs: rz3().ray.ms - rzRayMs0, rays: rz3().ray.calls - rzRays0 }
        rz3().tasks.push({ kind: 'slice', start: rz0, ms: rzS.ms, job: rzJob, last: rzLast, guard: rzS.guard, rayMs: rzS.rayMs, rays: rzS.rays, r9: rz9().self - rz9S0 } as Rz3['tasks'][number])
        rz6().lastSliceEnd = rzEnd
        rz6().lastSlice = rzS
      }
    }
    soon(slice)
  }
  function dropLineJob(): void {
    lineJob = null
  }
  /**
   * Whether a kept close-up's look, re-aimed to `shot`, passes the search's own test of a look where it now stands:
   * the camera clear of every building, orb and other line (insideAny, clearOf), and both ends showing beside the card
   * (endsHidden). At a close-up's distance clearOf, which tests the camera's whole way to the target, already fails a
   * camera inside a building; insideAny is the search's own backstop to it, kept so the two tests stay the same. The world is measured as it stands now (an open tower's floors may have risen since the search):
   * its matrices, the pick shapes' balls and the ends' probe points are taken again. The line's middle is not tested
   * again: the search's best look may already hide it (the wide pass keeps one that shows both ends), and testing it
   * would search again, on every check, for a look the search already found the best.
   */
  function keptLookHolds(kept: CachedLineShot, e: EdgeRec, shot: Shot): boolean {
    scene.updateMatrixWorld()
    takePickBalls()
    rz9Why = 'k'
    const rz9R = !insideAny(shot.pos) && clearOf(shot.pos, shot.target, e, keptBalls.get(kept) as Map<EdgeRec, THREE.Sphere>) &&
      endsHidden(lineEnds(e), shot.pos, shot.target, 1) === 0
    rz9Why = ''
    return rz9R
  }
  /** The buildings or orbs at a line's two ends, with the points a click on each is looked for at (endsHidden). */
  function lineEnds(e: EdgeRec): LineEnd[] {
    return [e.curve.v0, e.curve.v2].map((end) => nodeAt(end)).filter((m): m is NodeRec => !!m).map((node): LineEnd => {
      const probes = lineProbes(node)
      return { node, probes, ball: endBox.setFromPoints(probes).getBoundingSphere(new THREE.Sphere()) }
    })
  }
  /** What a line's close-up frames: the arch and each end building's upper part (`points`), and the ends' name points. */
  function lineFrame(e: EdgeRec): { pts: V3[]; names: V3[]; points: V3[] } {
    // The arch, and each end building's upper part up to its name: in a tall, busy district the
    // whole towers would fill the picture and squeeze the line itself to a sliver at the top.
    const pts: V3[] = e.path.map((p) => [p.x, p.y, p.z])
    // Each end's name point, framed with room for its name over it (withNameRoom), as a clicked building's is.
    const names: V3[] = []
    for (const end of [e.curve.v0, e.curve.v2]) {
      const m = nodeAt(end)
      if (!m) continue
      pts.push([m.anchor.x, m.anchor.y - m.height * 0.4, m.anchor.z])
      names.push([m.anchor.x, m.anchor.y + 3, m.anchor.z])
    }
    return { pts, names, points: pts.concat(names) }
  }
  /** The search run through at once (a framing, a panel's change). */
  function searchLineShot(e: EdgeRec, from: THREE.Vector3): Found {
    const it = lineSearch(e, from)
    rz8Job = -1
    for (;;) {
      const s = it.next()
      if (s.done) return s.value
    }
  }
  /**
   * The search's shot, whether it shows both ends beside the card (`clear`), and the lines' balls it tested clearance
   * against. A step at a time: it yields after measuring the world, and before each look it tries, so a search the
   * settle owes runs in slices (startLineJob); searchLineShot runs it through.
   */
  function* lineSearch(e: EdgeRec, from: THREE.Vector3): Generator<void, Found, void> {
    // RZDIAG8: the search's record, round the search itself (unchanged below but for its counting).
    const rz8S: Rz8Search = { job: rz8Job, t0: performance.now(), t1: -1, looks: 0, rays: 0, strict: 0, relax: 0, self: 0, found: null, L: [], cut: 0 }
    rz8().searches.push(rz8S)
    const f = yield* rz8LineSearch(e, from, rz8S)
    rz8S.t1 = performance.now()
    rz8S.found = [f.pos.x, f.pos.y, f.pos.z, f.target.x, f.target.y, f.target.z, f.clear ? 1 : 0]
    return f
  }
  function* rz8LineSearch(e: EdgeRec, from: THREE.Vector3, rz8S: Rz8Search): Generator<void, Found, void> {
    scene.updateMatrixWorld()
    takePickBalls()
    const balls = new Map<EdgeRec, THREE.Sphere>()
    for (const o of edges.values()) balls.set(o, new THREE.Sphere().setFromPoints(o.path))
    const { pts, names } = lineFrame(e)
    const lineFit = (dir: THREE.Vector3): ReturnType<typeof fitView> => withNameRoom(pts.concat(names), names, dir, (all) => fitView(all, [dir.x, dir.y, dir.z], fitFov(), fitAspect(), CLOSE_UP_MARGIN, CLOSE_UP_MIN))
    const h = sideOf(from)
    const along = e.curve.v2.clone().sub(e.curve.v0).setY(0)
    if (along.lengthSq() > 1e-6) {
      // Across the line, on the camera's side of it.
      const side = new THREE.Vector3(along.z, 0, -along.x).normalize()
      h.copy(side.dot(h) < 0 ? side.negate() : side)
    }
    // What must be in clear sight from `eye`: the middle of the arch, and each end building's face
    // toward the camera at 60% of its height (an orb: its top), so the ends are seen, not peeked at.
    const mids = [0.3, 0.5, 0.7].map((t) => e.curve.getPoint(t))
    const ends = lineEnds(e)
    const seen = (eye: THREE.Vector3): THREE.Vector3[] => [...mids, ...ends.map(({ node: m }) => {
      if (m.orb) return m.anchor.clone().setY(m.anchor.y + 0.5)
      const c = m.group.position
      const toward = eye.clone().sub(c).setY(0).normalize() // (a zero vector stays zero)
      return c.clone().addScaledVector(toward, FLOOR_W * 0.5 + 0.3).setY(c.y + m.height * 0.6)
    })]
    yield
    // From the camera's side of the line first, then from the other side, before climbing out of
    // reach: towers that hide the line from one side seldom hide it from both.
    for (const across of along.lengthSq() > 1e-6 ? [h, h.clone().negate()] : [h]) {
      for (const lift of LINE_LIFTS) {
        const dir = new THREE.Vector3(across.x, lift, across.z).normalize()
        const fit = lineFit(dir)
        const target = new THREE.Vector3(fit.target[0], fit.target[1], fit.target[2])
        const far = Math.max(fit.dist, overviewDist * 0.7)
        let dist = fit.dist
        while (dist < far && insideAny(target.clone().addScaledVector(dir, dist))) dist *= 1.15
        // Step back a little (never past `far`) before climbing: a few metres more often clears the towers.
        for (const back of LINE_BACKS) {
          yield
          const eye = target.clone().addScaledVector(dir, Math.min(dist * back, far))
          rz8C.s = rz8S
          rz8C.phase = 1
          rz8C.best = Infinity
          rz8C.mid = false
          rz8Ctx = rz8C // (endsHidden takes it; a look that never reaches endsHidden leaves it, cleared below)
          if (!insideAny(eye) && clearOf(eye, target, e, balls) && seen(eye).every((p) => inSight(eye, p)) && endsHidden(ends, eye, target, 1) === 0) return { pos: eye, target, clear: true, balls }
          rz8Ctx = null
        }
      }
    }
    // A long line, or ends buried under the lines and towers around them: from more sides, lower
    // and higher, and as far out as it takes for both ends to show beside the card (and the arch's
    // middle in sight). Every look is tried before giving up: a far one may clear what a near one
    // could not, a turned one what the straight one could not. Failing all, the view that shows the
    // most of them, never one that hides them all: then the overhead view below.
    // The best view so far, by how many ends it hides (0.5: none, but the arch's middle is out of sight).
    let bestShot: Shot | null = null
    let bestScore = Infinity
    // Every side at one lift before climbing to the next: a tower in front of an end from one side
    // stays in front of it from higher up on that side, while a turn moves it out of the way.
    const turns = turnAcross([h.x, h.z], LINE_TURNS)
    for (const lift of LINE_WIDE_LIFTS) {
      for (const [x, z] of turns) {
        const dir = new THREE.Vector3(x, lift, z).normalize()
        const fit = lineFit(dir)
        const target = new THREE.Vector3(fit.target[0], fit.target[1], fit.target[2])
        for (const dist of backOffs(fit.dist, controls.maxDistance, LINE_BACK_STEP, LINE_BACK_MOST)) {
          yield
          const eye = target.clone().addScaledVector(dir, dist)
          // Clear of every roof, as in the near search: an eye grazing a roof whites the picture out.
          if (insideAny(eye) || !clearOf(eye, target, e, balls)) continue
          // Once a view hides at most one end, only a view hiding none is better: one hidden end is enough to know.
          const rz8T = performance.now()
          rz8C.s = rz8S
          rz8C.phase = 2
          rz8C.best = bestScore
          rz8C.mid = mids.some((p) => inSight(eye, p)) // (ray-free and pure: the same answer lineSearch gets below)
          rz8S.self += performance.now() - rz8T
          rz8Ctx = rz8C
          const hidden = endsHidden(ends, eye, target, bestScore > 1 ? ends.length : 1)
          const midSeen = hidden === 0 && mids.some((p) => inSight(eye, p))
          if (midSeen) return { pos: eye, target, clear: true, balls }
          const score = hidden === 0 ? 0.5 : hidden
          if (score < bestScore) { bestShot = { pos: eye, target }; bestScore = score }
        }
      }
    }
    if (bestScore < ends.length) return { ...(bestShot as Shot), clear: bestScore < 1, balls } // a finite score was set with its shot
    // Nothing shows an end: from high above, as far back as it takes to clear the roofs.
    const dir = new THREE.Vector3(h.x, LINE_LIFTS[2], h.z).normalize()
    const fit = lineFit(dir)
    const target = new THREE.Vector3(fit.target[0], fit.target[1], fit.target[2])
    const far = Math.max(fit.dist, overviewDist * 0.7)
    let dist = fit.dist
    while (dist < far && !clearOf(target.clone().addScaledVector(dir, dist), target, e, balls)) dist *= 1.15
    return { pos: target.clone().addScaledVector(dir, Math.min(dist, far)), target, clear: false, balls }
  }

  // ---------------- pulses ----------------
  interface PulseAnim { curve: THREE.QuadraticBezierCurve3; t: number; color: THREE.Color; done: () => void }
  let pulseAnim: PulseAnim | null = null
  let pulseToken = 0
  function stopPulses(): void {
    pulseToken++
    const p = pulseAnim
    pulseAnim = null
    for (const s of pulseBalls) s.visible = false
    p?.done()
    wake()
  }
  async function pulse(edgeIds: string[], instant: boolean): Promise<void> {
    stopPulses()
    if (instant || reduced || paused || lost) return // no frame would carry it (paused, the context lost)
    const mine = pulseToken
    for (const id of edgeIds) {
      if (mine !== pulseToken) return
      const e = edges.get(id)
      if (!e) continue
      const color = (e.packetMats[0] as THREE.MeshBasicMaterial).color.clone() // every line carries packets (buildConduit)
      await new Promise<void>((resolve) => { pulseAnim = { curve: e.curve, t: 0, color, done: resolve }; wake() })
    }
  }

  // ---------------- picking ----------------
  const ray = new THREE.Raycaster()
  const mouse = new THREE.Vector2()
  /**
   * What a click or hover at this point picks: what the ray hits (rayPick), or else a building or orb
   * within PICK_TOLERANCE_PX of it on screen (toleratedPick), so a building a few pixels across in a
   * big world's overview still takes a click a pixel or two beside it. The probe's pickAt is this.
   */
  function pick(clientX: number, clientY: number): RenderPick | null {
    const r = renderer.domElement.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return null
    // At the districts tier the ray sees the slabs, and a building (a tolerated pick, a line's end)
    // stands for its district: a hover or click there is the district's.
    const far = tier === 'districts'
    const hit = toleratedPick(rayPick(clientX, clientY, r, far ? farPickables : pickables), () => ({ boxes: screenBoxes(r), count: boxCount }), clientX, clientY)
    return tierPick(hit, tier, districtOf) as RenderPick | null
  }
  function rayPick(clientX: number, clientY: number, r: DOMRect, objs: THREE.Object3D[]): RenderPick | null {
    scene.updateMatrixWorld()
    camera.updateMatrixWorld()
    return rayHit(camera, ((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1, objs)
  }
  /**
   * What a ray from `cam` through the view point (ndcX, ndcY) picks (rayPick, for any camera: a
   * framing is tried before the flight). The scene's matrices must be current.
   */
  function rayHit(cam: THREE.Camera, ndcX: number, ndcY: number, objs: THREE.Object3D[] = pickables): RenderPick | null {
    aim(cam, ndcX, ndcY)
    return renderPickOf(pickOf(ray.intersectObjects(objs, false), pickKinds))
  }
  /** Aims the pick ray from `cam` through the view point (ndcX, ndcY). */
  function aim(cam: THREE.Camera, ndcX: number, ndcY: number): void {
    mouse.set(ndcX, ndcY)
    ray.setFromCamera(mouse, cam)
  }
  /** How the pick reads its hits (pickOf): a building, an orb or a district's slab is a node; in front of one, only a line the ray really touches counts (LINE_REACH). */
  const pickKinds: PickKinds = {
    node: (h) => typeof h.object.userData.nodeId === 'string' || Array.isArray(h.object.userData.slabIds),
    edge: (h) => typeof h.object.userData.edgeId === 'string',
    touches: (h) => touches(edges.get(h.object.userData.edgeId as string) as EdgeRec), // a pick tube is always its line's (both are rebuilt together)
  }
  /** The part a pick names: a district for a slab, and a line's end building for a click near that end of the line. */
  function renderPickOf(choice: PickChoice): RenderPick | null {
    if (!choice) return null
    if (choice.kind === 'node') {
      const node = choice.hit
      const ids = node.object.userData.slabIds as string[] | undefined
      return ids ? { kind: 'district', id: ids[node.instanceId as number] } : { kind: 'node', id: node.object.userData.nodeId as string }
    }
    const edge = choice.hit
    const id = edge.object.userData.edgeId as string
    const rec = edges.get(id) as EdgeRec
    const at = world.worldToLocal(edge.point.clone())
    const snap = Math.min(LINE_END_SNAP, rec.curve.v0.distanceTo(rec.curve.v2) * 0.2)
    for (const end of [rec.curve.v0, rec.curve.v2]) {
      const m = at.distanceTo(end) < snap ? nodeAt(end) : null
      if (m) return { kind: 'node', id: m.id }
    }
    return { kind: 'edge', id }
  }

  // Every building's and orb's projected bounding box, for the pick's tolerance. Kept between picks
  // (hover picks once a frame, the probe many times at once) and worked out again only when a frame
  // has been drawn since (the camera, a floor or a rise may have moved) or the view or canvas changed.
  // The boxes and scratch vectors are reused: no allocation per pick.
  function screenBoxes(r: DOMRect): ScreenBox[] {
    boxViewNow.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (boxFrame === frameNo && boxView.equals(boxViewNow) && boxRect[0] === r.left && boxRect[1] === r.top && boxRect[2] === r.width && boxRect[3] === r.height) return boxes
    boxFrame = frameNo
    boxView.copy(boxViewNow)
    boxRect[0] = r.left; boxRect[1] = r.top; boxRect[2] = r.width; boxRect[3] = r.height
    boxCount = 0
    for (const o of pickables) {
      const id = o.userData.nodeId
      if (typeof id !== 'string') continue
      const geo = (o as THREE.Mesh).geometry
      if (!geo.boundingBox) geo.computeBoundingBox()
      const bb = geo.boundingBox as THREE.Box3
      let l = Infinity, t = Infinity, rr = -Infinity, b = -Infinity
      let behind = false
      for (let k = 0; k < 8 && !behind; k++) {
        corner.set(k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y, k & 4 ? bb.max.z : bb.min.z).applyMatrix4(o.matrixWorld).project(camera)
        if (corner.z < -1 || corner.z > 1) { behind = true; break }
        const x = r.left + ((corner.x + 1) / 2) * r.width
        const y = r.top + ((1 - corner.y) / 2) * r.height
        if (x < l) l = x
        if (x > rr) rr = x
        if (y < t) t = y
        if (y > b) b = y
      }
      if (behind) continue
      // A building's floors were added one after another: they grow one box.
      const last = boxCount > 0 ? boxes[boxCount - 1] : null
      if (last && last.id === id) {
        last.l = Math.min(last.l, l); last.t = Math.min(last.t, t); last.r = Math.max(last.r, rr); last.b = Math.max(last.b, b)
        continue
      }
      const box = boxes[boxCount] ?? (boxes[boxCount] = { id, l, t, r: rr, b })
      box.id = id; box.l = l; box.t = t; box.r = rr; box.b = b
      boxCount++
    }
    return boxes
  }

  /** Whether the pick ray passes within the line's reach of any segment of its drawn path (world space). */
  const segA = new THREE.Vector3()
  const segB = new THREE.Vector3()
  function touches(rec: EdgeRec): boolean {
    const r2 = rec.reach * rec.reach
    for (let i = 1; i < rec.path.length; i++) {
      segA.copy(rec.path[i - 1]).applyMatrix4(world.matrixWorld)
      segB.copy(rec.path[i]).applyMatrix4(world.matrixWorld)
      if (ray.ray.distanceSqToSegment(segA, segB) <= r2) return true
    }
    return false
  }

  /**
   * Where line `id` can be seen: the points along it (every 5% of the way) that are on screen with
   * no building or orb in front of them. A line's close-up promises at least one. Other lines in
   * front do not count: a bundle of lines is still a line to see.
   */
  /** What stands in a ray's way at the tier drawn: the buildings, or at the districts tier the slabs over them (never the hidden buildings). */
  function obstacles(): THREE.Object3D[] {
    return tier === 'districts' ? farPickables : pickables
  }
  /** Whether a hit object is a building, an orb or a slab (not a line's pick tube). */
  function solid(o: THREE.Object3D): boolean {
    return typeof o.userData.nodeId === 'string' || Array.isArray(o.userData.slabIds)
  }

  function linePoints(id: string): Array<{ x: number; y: number }> {
    const e = edges.get(id)
    const r = renderer.domElement.getBoundingClientRect()
    if (!e || r.width === 0 || r.height === 0) return []
    scene.updateMatrixWorld()
    camera.updateMatrixWorld()
    const eye = camera.getWorldPosition(new THREE.Vector3())
    const out: Array<{ x: number; y: number }> = []
    for (let k = 1; k < 20; k++) {
      const p = e.curve.getPoint(k / 20).applyMatrix4(world.matrixWorld)
      const ndc = p.clone().project(camera)
      if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1 || Math.abs(ndc.z) > 1) continue
      const far = eye.distanceTo(p)
      ray.set(eye, p.clone().sub(eye).normalize())
      const blocked = ray.intersectObjects(obstacles(), false).some((h) => solid(h.object) && h.distance < far - 0.5)
      if (!blocked) out.push({ x: r.left + ((ndc.x + 1) / 2) * r.width, y: r.top + ((1 - ndc.y) / 2) * r.height })
    }
    return out
  }

  function screenPoint(id: string): { x: number; y: number } | null {
    const n = nodes.get(id)
    const e = edges.get(id)
    const r = renderer.domElement.getBoundingClientRect()
    if ((!n && !e) || r.width === 0 || r.height === 0) return null
    scene.updateMatrixWorld()
    camera.updateMatrixWorld()
    const onScreen = (p: THREE.Vector3): { x: number; y: number } | null => {
      p.project(camera)
      if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || Math.abs(p.z) > 1) return null
      return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height }
    }
    if (!n) {
      // A line: a point along it, from the middle outward, over open ground (no building anywhere
      // along the ray) where a click picks this line.
      const line = e as EdgeRec
      for (let k = 0; k <= 16; k++) {
        const t = 0.5 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.05
        const pt = onScreen(line.curve.getPoint(t).applyMatrix4(world.matrixWorld))
        if (!pt) continue
        const hit = pick(pt.x, pt.y)
        if (hit && hit.kind === 'edge' && hit.id === id && !ray.intersectObjects(obstacles(), false).some((h) => solid(h.object))) return pt
      }
      return null
    }
    for (const p of probePoints(n)) {
      const pt = onScreen(p)
      if (!pt) continue
      const hit = pick(pt.x, pt.y)
      if (hit && hit.kind === 'node' && hit.id === id) return pt
    }
    return null
  }

  /**
   * The points of a building where the probe looks for a click that picks it, in world space: the
   * top floor first, then the floors below, then the roof's corners pulled a little inward. An orb:
   * its centre, then its upper half.
   */
  function probePoints(n: NodeRec): THREE.Vector3[] {
    const points: THREE.Vector3[] = []
    const top = n.floors[n.floors.length - 1]
    if (!top) for (const y of [ORB_R, ORB_R * 1.6]) points.push(n.group.localToWorld(new THREE.Vector3(0, y, 0)))
    for (let k = n.floors.length - 1; k >= 0; k--) points.push(n.floors[k].localToWorld(new THREE.Vector3()))
    if (top) {
      const c = FLOOR_W * 0.35
      for (const [dx, dz] of [[c, c], [-c, c], [c, -c], [-c, -c]]) points.push(top.localToWorld(new THREE.Vector3(dx, 0, dz)))
    }
    return points
  }

  /**
   * The probe points a line's close-up tests on one of its ends: an orb's both; a building's top floor and the
   * roof's corners, and LINE_LOW_PROBES floors spread down its height (all its floors, when it has no more).
   */
  function lineProbes(n: NodeRec): THREE.Vector3[] {
    const all = probePoints(n)
    const f = n.floors.length
    if (f === 0) return all
    // probePoints: the floors top down (0 .. f - 1), then the four corners (f .. f + 3).
    const keep = new Set([0, f, f + 1, f + 2, f + 3])
    for (let j = 1; j <= LINE_LOW_PROBES; j++) keep.add(Math.round((j * f) / (LINE_LOW_PROBES + 1)))
    return all.filter((_, i) => keep.has(i))
  }

  function visibleIds(): string[] {
    camera.updateMatrixWorld()
    const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    const frustum = new THREE.Frustum().setFromProjectionMatrix(m)
    const out: string[] = []
    for (const n of nodes.values()) if (frustum.containsPoint(nodeTarget(n))) out.push(n.id)
    for (const e of edges.values()) if (frustum.containsPoint(e.curve.getPoint(0.5))) out.push(e.id)
    return out
  }

  // ---------------- keys (WASD/QE; only while the view has focus) ----------------
  const keys: Record<string, boolean> = {}
  const onKeyDown = (e: KeyboardEvent): void => {
    const k = e.key.toLowerCase()
    keys[k] = true
    if ('wasdqe'.includes(k) && k.length === 1) { endTurn(); rig.keys(); wake() }
  }
  const onKeyUp = (e: KeyboardEvent): void => { keys[e.key.toLowerCase()] = false }
  const onBlur = (): void => { for (const k of Object.keys(keys)) keys[k] = false }
  host.addEventListener('keydown', onKeyDown)
  host.addEventListener('keyup', onKeyUp)
  host.addEventListener('blur', onBlur, true)
  undo.push(() => {
    host.removeEventListener('keydown', onKeyDown)
    host.removeEventListener('keyup', onKeyUp)
    host.removeEventListener('blur', onBlur, true)
  })

  // ---------------- resize ----------------
  const setRatio = (r: number): void => {
    if (r === shown.ratio) return
    shown.ratio = r
    renderer.setPixelRatio(r)
    composer?.setPixelRatio(r)
  }
  /**
   * The drawing buffer takes the view's size at the pixel ratio for it (a bigger view may need a lower ratio to stay
   * inside the GPU's largest buffer, a smaller one allows the full one back). Each call resizes the buffer, and none
   * takes it past the cap even for a moment: a ratio that comes down does so before the size changes (as far as the
   * old size needs, too), one that goes up does so after.
   */
  const fitBuffer = (): void => {
    breakChain() // a new buffer: the next frames redraw at its size
    if (budgetPixels !== null) shrinkScale = Math.min(1, Math.sqrt(budgetPixels / Math.max(1, fullRatio() ** 2 * width * height)))
    const ratio = pixelRatio()
    setRatio(Math.min(ratio, bufferRatio(shown.ratio, shown.width, shown.height, bufferCap)))
    shown.width = width
    shown.height = height
    renderer.setSize(width, height)
    composer?.setSize(width, height)
    setRatio(ratio)
    fitShrunk()
  }
  /**
   * Chromium gives a smaller drawing buffer, without an error, when it cannot allocate the one asked for (look spec
   * §5.3); a frame then draws part of the view, or nothing. The ratio steps down by a quarter until the buffer is
   * whole, at most four times; still shrunk, the viewer is told (onBufferShrunk). A lost context is not tested. The
   * pixels each shrunk buffer was given are kept (budgetPixels), so a later fit asks for no more than that at once.
   */
  function fitShrunk(): void {
    const gl = renderer.getContext()
    if (gl.isContextLost()) return
    for (let i = 0; i < 4 && shrunk(gl, renderer.domElement); i++) {
      budgetPixels = Math.max(1, gl.drawingBufferWidth * gl.drawingBufferHeight)
      shrinkScale *= 0.75
      setRatio(pixelRatio())
    }
    if (shrunk(gl, renderer.domElement)) opts.onBufferShrunk?.()
  }
  fitShrunk() // the buffer made at build
  /**
   * A resize's own cost, the longest kept (resizeWorstMs): the work the observer's call does before the next frame can
   * be drawn (the canvas stretched, the labels, the city's fit and the camera's framing; the buffer is fitted later, by
   * fitBufferFor's timer, and is not counted). Only once the view has drawn: the
   * observer's first call, on open, is the first frame's to time.
   */
  let rz6Parts: Record<string, number> = {}
  const resize = (): void => {
    const timed = presented > 0
    const rzRayMs0 = rz3().ray.ms
    const rzRays0 = rz3().ray.calls
    const t0 = performance.now()
    resizeNow(timed)
    const rzMs = performance.now() - t0
    if (timed) resizeWorstMs = Math.max(resizeWorstMs, rzMs)
    const r6 = rz6()
    const fr = r6.frames.filter((f) => f <= t0)
    r6.resizes.push({ t0, ms: rzMs, timed, job: lineJob !== null, rayMs: rz3().ray.ms - rzRayMs0, rays: rz3().ray.calls - rzRays0, parts: rz6Parts, sinceSlice: r6.lastSliceEnd < 0 ? -1 : t0 - r6.lastSliceEnd, lastSlice: r6.lastSlice, framePrev: fr.length ? t0 - fr[fr.length - 1] : -1 })
    rz9Tick('r', -1, rz9Line, rz9From)
  }
  /**
   * The drawing buffer for a new size: at once before the view has drawn, or from or to an empty view (a pane hidden or
   * shown again: there is no picture to stretch); otherwise the canvas shows the buffer it has stretched over the new
   * size (the camera already frames the new shape, so nothing is drawn out of proportion, only a little soft) and the
   * buffer is fitted when the size has held for BUFFER_SETTLE_MS.
   */
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let settles = 0 // the settles run (groundGrid, TEST ONLY)
  const settleBuffer = (): void => {
    if (settleTimer !== null) clearTimeout(settleTimer)
    settleTimer = null
  }
  /**
   * The buffer for the new size, and whether the look is owed its check at once (after the city's fit and the camera's
   * framing for the size): a pane shown again at a size, drawn at once with no settle to wait for, is a size that has
   * held. A pane hidden (1 by 1) or a view not yet drawn is not checked.
   */
  const fitBufferFor = (drawn: boolean): boolean => {
    settleBuffer()
    // A hidden pane's view is 1 by 1 (size): from it or to it there is no picture to stretch.
    if (!drawn || Math.min(width, height, shown.width, shown.height) <= 1) {
      fitBuffer()
      return drawn && Math.min(width, height) > 1
    }
    breakChain() // the next frames draw the new shape: not a frame of the old one
    renderer.domElement.style.width = `${width}px`
    renderer.domElement.style.height = `${height}px`
    armSettle()
    return false
  }
  /**
   * Once the size has held for BUFFER_SETTLE_MS: the buffer fitted, only to a size or ratio it does not have (a new
   * pixel ratio may have fitted it to this size already, and each fit clears it, a blank frame), the ground grid sized
   * for the size that held (fitGrid), and the look checked (settleCheck) either way.
   */
  const armSettle = (): void => {
    rz3().pending = () => settleTimer !== null || lineJob !== null
    settleTimer = setTimeout(() => {
      const rz0 = performance.now()
      try {
      settleTimer = null
      settles++
      if (width !== shown.width || height !== shown.height || pixelRatio() !== shown.ratio) fitBuffer()
      fitGrid()
      settleCheck()
      wake()
      } finally {
        rz9Tick('s', -1, rz9Line, rz9From)
        rz3().tasks.push({ kind: 'settle', start: rz0, ms: performance.now() - rz0, job: 0, last: false })
      }
    }, BUFFER_SETTLE_MS)
  }
  /**
   * The size has held (a divider let go): the camera's goal is asked for once more with a framing's look checked
   * (recheck), so a line close-up that each frame of the drag only re-aimed to where a tower hides an end searches again
   * (lineShot). The overview's camera is already home (resized put it there) and a camera moved by hand has no goal.
   */
  const settleCheck = (): void => {
    recheck = 'later'
    try {
      rig.refit()
    } finally {
      recheck = 'none'
    }
  }
  const resizeNow = (drawn: boolean): void => {
    const rzP: Record<string, number> = {}
    rz6Parts = rzP
    let rzT = performance.now()
    const rzMark = (k: string): void => { const t = performance.now(); rzP[k] = t - rzT; rzT = t }
    solids = null
    const was = [width, height]
    ;[width, height] = size()
    rzMark('size')
    // A search owed runs on at the new size and checks its look as it lands (startLineJob); a pane hidden drops it, as
    // a look found with no view to fit would land unchecked and stand.
    if (Math.min(width, height) <= 1) dropLineJob()
    else if (lineJob && (width !== was[0] || height !== was[1])) lineJob.sized = true
    applyView()
    rzMark('view')
    const held = fitBufferFor(drawn)
    rzMark('buffer')
    labelRenderer.setSize(width, height)
    rzMark('labels')
    panelBoxes = null
    // The city is fitted again to the new shape; a camera at the overview moves to the new one, a
    // framing on screen is done again for it.
    if (!lastModel) return
    fitOverview(lastModel)
    rzMark('fit')
    fogTarget = fogFor()
    rzMark('fog')
    rig.resized()
    rzMark('rig')
    if (held) settleCheck()
    rzMark('check')
  }
  // One observer watches the host and the panels over it (setPanels): any change has the panels'
  // boxes measured again; the host's own changes resize the view.
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((changed?: ResizeObserverEntry[]) => {
    panelBoxes = null
    wake() // the labels keep off the panels' new boxes; a pane shown again (size 0 before) draws again
    if (!changed || changed.some((e) => e.target === host)) resize()
  })
  ro?.observe(host)
  undo.push(() => { ro?.disconnect() })
  /**
   * The screen's pixel ratio changed (the window moved to another display, the page zoomed) with the view's size in
   * CSS pixels the same, which no ResizeObserver reports: a media query for the ratio in use hears the change, the
   * buffer is fitted to the new ratio, and a query for the new one listens from then on.
   */
  let ratioQuery: MediaQueryList | null = null
  const watchRatio = (): void => {
    ratioQuery?.removeEventListener('change', onRatio)
    let q: MediaQueryList | null = null
    try {
      q = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
    } catch {
      // no media queries here: a new ratio waits for the next resize
    }
    ratioQuery = q && typeof q.addEventListener === 'function' ? q : null
    ratioQuery?.addEventListener('change', onRatio)
  }
  const onRatio = (): void => {
    watchRatio()
    // A resize's settle still pending owes the look its check: the settle is put off again, never dropped (the buffer,
    // fitted here, is not fitted again by it unless the size changes before it).
    const owed = settleTimer !== null
    settleBuffer()
    fitBuffer()
    if (owed) armSettle()
    wake()
  }
  const dropRatioQuery = (): void => { ratioQuery?.removeEventListener('change', onRatio) }
  watchRatio()
  undo.push(dropRatioQuery)

  /**
   * Which labels show, so that no two overlap on screen (placeLabels), most wanted first:
   *   0. the hovered or selected part's own name, and the open building's floors;
   *   1. the lit lines' labels, nearest the camera first, at most HOVER_EDGE_LABELS for a hover
   *      (FOCUS_EDGE_LABELS for a selection; every line with "all line labels" on);
   *   2. the lit neighbours' names, the busiest first;
   * (these two move a row up or down, or aside, when their point is taken: a busy building's lines
   * and neighbours all end at its top, under its own name);
   *   3. district names and process captions;
   *   4. other building names, by semantic zoom: at the overview only the few busiest
   *      (nameBudget), more as the camera nears;
   *   5. with "all line labels" on, the other lines' labels.
   * A label off the picture or behind the camera takes no room. Sizes are measured once from the
   * DOM. The labels shown last frame need less room to stay (placeLabels), so they hold still.
   */
  const labelAt = new THREE.Vector3()
  let placed = new Map<string, Nudge>()
  const pinned = new Map<string, Nudge>()
  let sizes = new WeakMap<HTMLElement, { w: number; h: number }>()
  /** A district name's size without its subtitle: the form it takes where the whole label finds no room. */
  let compactSizes = new WeakMap<HTMLElement, { w: number; h: number }>()
  /** How many times their base size the labels are drawn (setLabelScale). */
  let labelScale = 1
  /** The panels over the view (setPanels), and their boxes from the view's top left corner (null: to measure again). */
  let panels: readonly HTMLElement[] = []
  let panelBoxes: Rect[] | null = []
  /** The panels' boxes, measured once after each change: a hidden panel has none. */
  function blocked(): Rect[] {
    if (panelBoxes) return panelBoxes
    const at = labelRenderer.domElement.getBoundingClientRect()
    panelBoxes = []
    for (const el of panels) {
      const r = screenRect(el) // a zoomed panel at its real size on every Chromium
      if (r.width > 0 && r.height > 0) panelBoxes.push([r.left - at.left, r.top - at.top, r.right - at.left, r.bottom - at.top])
    }
    return panelBoxes
  }
  /** The district names shown without their subtitle last frame (placeLabels keeps them so until there is room). */
  let compactShown = new Set<string>()
  /** The district names placeLabels had to leave on a building or slab this frame: drawn over a dark halo (lw-on-solid). */
  let onSolid = new Set<string>()
  const subtitleOf = (el: HTMLElement): HTMLElement | null => (el.classList.contains('lw-district') ? el.querySelector('span') : null)
  function measure(els: HTMLElement[]): void {
    const todo = els.filter((el) => !sizes.has(el))
    if (todo.length === 0) return
    const was = todo.map((el) => [el.style.display, el.style.visibility])
    // A name not yet in the label layer goes in only to be measured, and leaves again after: it has no
    // place there until CSS2DRenderer projects it (and adds it back), so it would sit at the layer's corner.
    const added = todo.filter((el) => el.parentNode !== labelRenderer.domElement)
    for (const el of added) labelRenderer.domElement.appendChild(el)
    for (const el of todo) {
      el.style.display = ''
      el.style.visibility = 'hidden'
    }
    for (const el of todo) {
      // A district name is measured whole, then without its subtitle (shown or hidden as it was).
      const sub = subtitleOf(el)
      const subWas = sub ? sub.style.display : ''
      if (sub) sub.style.display = ''
      if (el.offsetWidth > 0) {
        sizes.set(el, { w: el.offsetWidth, h: el.offsetHeight })
        if (sub && sub.textContent !== '') {
          sub.style.display = 'none'
          compactSizes.set(el, { w: el.offsetWidth, h: el.offsetHeight })
        }
      }
      if (sub) sub.style.display = subWas
    }
    for (const el of added) el.remove()
    todo.forEach((el, i) => { el.style.display = was[i][0]; el.style.visibility = was[i][1] })
  }
  function candidate(o: CSS2DObject, id: string, tier: number, group?: string, nudge?: boolean | 'vertical', pin?: boolean | 'edge'): LabelCandidate | null {
    o.getWorldPosition(labelAt)
    labelAt.project(camera)
    if (labelAt.z < -1 || labelAt.z > 1) return null
    const { w, h } = sizes.get(o.element) ?? edgeLabelSize((o.element.textContent as string).length, labelScale) // an element's text is never null
    let x = ((labelAt.x + 1) / 2) * width
    let y = ((1 - labelAt.y) / 2) * height
    let keepIn: LabelCandidate['keepIn']
    let compact: LabelCandidate['compact']
    if (pin === 'edge') {
      // The hovered or selected part's own name, partly off the picture, is moved in to the edge rather
      // than dropped (it may also step aside off a panel): it vanishes only with the part off screen.
      if (x + w / 2 < 0 || x - w / 2 > width || y + h / 2 < 0 || y - h / 2 > height) return null
      const [sx, sy] = clampIntoView(x, y, w, h, width, height, LABEL_VIEW_INSET)
      x += sx
      y += sy
      if (sx !== 0 || sy !== 0) pinned.set(id, [sx, sy])
    } else if (pin) {
      // A district's name stays whole inside the view, above the ask bar and left of the legend, and
      // moves up or down only within it; the shift is added back to its nudge (layLabels). Where it
      // finds no room whole, it shows without its subtitle (placeLabels), so neighbours never overlap.
      const [sx, sy] = clampIntoView(x, y, w, h, width - beside, height - below, LABEL_VIEW_INSET)
      x += sx
      y += sy
      if (sx !== 0 || sy !== 0) pinned.set(id, [sx, sy])
      keepIn = [LABEL_VIEW_INSET, LABEL_VIEW_INSET, width - beside - LABEL_VIEW_INSET, height - below - LABEL_VIEW_INSET]
      compact = compactSizes.get(o.element)
    } else if (x + w / 2 < 0 || x - w / 2 > width || y + h / 2 < 0 || y - h / 2 > height) return null
    // A district's name keeps a word's room across from a label on its row, or the two read as one.
    const rowGap = pin ? DISTRICT_ROW_GAP_EM * DISTRICT_FONT_PX * labelScale : 0
    // A district's name (pinned) keeps off the buildings where it has a place to: on one it reads as the building's.
    return { id, x, y, w, h, tier, ...(group === undefined ? {} : { group }), ...(nudge ? { nudge } : {}), ...(keepIn ? { keepIn } : {}), ...(compact ? { compact } : {}), ...(rowGap ? { rowGap, solidFree: true } : {}) }
  }
  /** How strongly each name placed this frame reads (labelOpacity), for the frame's opacities. */
  const opacities = new Map<LabelRec, number>()
  const nameAt = new THREE.Vector3()
  /**
   * How strongly a building's or district's name reads now: in full lit or hovered; else district names from the
   * overview of any size of world (their fade starts past it), building names a little less with distance, either
   * times the focus's dimming, at least LABEL_MIN_OPACITY, or null where that leaves it too faint (readableOpacity).
   */
  function labelOpacity(l: LabelRec): number | null {
    if (l.lit || hoverLabels.includes(l)) return 1
    const d = l.o.getWorldPosition(nameAt).distanceTo(camera.position)
    const districtFade = Math.max(170, overviewDist * 1.15)
    return readableOpacity((l.kind === 'district' ? clamp(1.9 - d / districtFade, 0, 1) : clamp(2 - d / overviewDist, 0.55, 1)) * l.dim)
  }
  const boxCorner = new THREE.Vector3()
  const slabToWorld = new THREE.Matrix4()
  const solidsCam = new THREE.Matrix4()
  const solidsLens = new THREE.Matrix4()
  /**
   * A box's outline on screen (its eight corners, `r` either side of the middle and `h` up, through `toWorld`): left,
   * top, right, bottom, or null for one partly behind the camera.
   */
  function screenBox(r: number, h: number, toWorld: THREE.Matrix4): Rect | null {
    let l = Infinity, t = Infinity, rt = -Infinity, b = -Infinity
    for (let k = 0; k < 8; k++) {
      boxCorner.set(k & 1 ? r : -r, k & 2 ? h : 0, k & 4 ? r : -r).applyMatrix4(toWorld).project(camera)
      if (boxCorner.z < -1 || boxCorner.z > 1) return null
      const x = ((boxCorner.x + 1) / 2) * width
      const y = ((1 - boxCorner.y) / 2) * height
      l = Math.min(l, x); rt = Math.max(rt, x); t = Math.min(t, y); b = Math.max(b, y)
    }
    return [l, t, rt, b]
  }
  /**
   * Each drawn building's and orb's box on screen, and from far away each district's slab, which stands for its
   * buildings there (a district's name lay on its own slab at the overview): left, top, right, bottom.
   */
  function solidBoxes(): Rect[] {
    // Built once per view: the camera's place and lens, the view's size, the tier and the world all as last time.
    if (solids && solidsCam.equals(camera.matrixWorld) && solidsLens.equals(camera.projectionMatrix)) return solids
    solidsCam.copy(camera.matrixWorld)
    solidsLens.copy(camera.projectionMatrix)
    const out: Rect[] = []
    // A box partly behind the camera has no outline on screen (null) and is left out.
    const add = (box: Rect | null): void => { if (box) out.push(box) }
    for (const n of nodes.values()) {
      if (!n.group.visible) continue
      n.group.updateWorldMatrix(true, false)
      add(screenBox(n.orb ? ORB_R : FLOOR_W * 0.5, n.height, n.group.matrixWorld))
    }
    for (const im of slabMeshes) {
      if (!im.visible) continue
      im.updateWorldMatrix(true, false)
      for (let j = 0; j < im.count; j++) {
        im.getMatrixAt(j, slabToWorld)
        // The unit hexagon stands from 0 to 1 within a radius of 1.
        add(screenBox(1, 1, slabToWorld.premultiply(im.matrixWorld)))
      }
    }
    solids = out
    return out
  }
  function layLabels(): Map<string, Nudge> {
    camera.updateMatrixWorld()
    const want: { o: CSS2DObject; id: string; tier: number; group?: string; nudge?: boolean | 'vertical'; pin?: boolean | 'edge'; rec?: LabelRec }[] = []
    pinned.clear()
    const targets = new Set([hoveredId, selectedId])
    for (const n of nodes.values()) {
      if (floorLabelsShown(tier, n.exploded, targets.has(n.id))) n.floorLabels.forEach((l) => { if (l) want.push({ o: l.o, id: l.key, tier: 0 }) })
      if (targets.has(n.id) && n.group.visible) for (const l of n.labels) want.push({ o: l.o, id: l.key, tier: 0, nudge: true, pin: 'edge', rec: l })
    }
    const lit = [...edges.values()].filter((e) => e.focus)
    const near = (e: EdgeRec): number => e.label.getWorldPosition(labelAt).distanceTo(camera.position)
    for (const e of lit.sort((a, b) => near(a) - near(b))) want.push({ o: e.label, id: 'e:' + e.id, tier: 1, group: 'line', nudge: true })
    // At the districts tier only district names show (and the hovered or selected part's, and its neighbours'),
    // with those of the parts on no district, drawn from far away: they are ranked among themselves.
    const named = ranked.filter((n) => buildingNamesShown(n.id, tier, districtOf))
    const budget = nameBudget(named.length, camera.position.distanceTo(controls.target) / overviewDist)
    named.forEach((n, rank) => {
      if (targets.has(n.id) || !n.group.visible) return
      for (const l of n.labels) {
        if (l.lit) want.push({ o: l.o, id: l.key, tier: 2, nudge: true, rec: l })
        // A name already on show keeps its place a little past the budget, so a zoom does not flicker it.
        else if (budget > 0 && (rank < budget || (placed.has(l.key) && rank < budget * 1.25 + 1))) want.push({ o: l.o, id: l.key, tier: 4, rec: l })
      }
    })
    // A district's name moves a row up or down before it is dropped (another name sits on its point).
    for (const l of labels) {
      if (l.kind === 'district') want.push({ o: l.o, id: l.key, tier: 3, nudge: 'vertical', pin: true, rec: l })
      else if (l.kind === 'proc' && l.o.parent?.visible !== false) want.push({ o: l.o, id: l.key, tier: 3 })
    }
    // Label every line: each line's label may step aside, as a lit line's does, rather than drop on an overlap.
    if (allLabels) for (const e of edges.values()) if (!e.focus) want.push({ o: e.label, id: 'e:' + e.id, tier: 5, nudge: true })
    // A name too faint to read (dimmed by the focus, a district name far out) is not drawn, and takes no room.
    opacities.clear()
    const legible = want.filter((w) => {
      if (!w.rec) return true
      const o = labelOpacity(w.rec)
      if (o !== null) opacities.set(w.rec, o)
      return o !== null
    })
    measure(legible.map((w) => w.o.element))
    const cands: LabelCandidate[] = []
    for (const w of legible) {
      const c = candidate(w.o, w.id, w.tier, w.group, w.nudge, w.pin)
      // With every line labelled, a line's label shows even when every place it could step to is taken.
      if (c) cands.push(allLabels && w.id.startsWith('e:') ? { ...c, always: true } : c)
    }
    const compactNow = new Set<string>()
    onSolid = new Set<string>()
    // Only a name kept off the buildings (a district's) looks at their boxes: without one, none are built.
    const room = { bounds: [0, 0, width, height] as const, blocked: blocked(), solid: cands.some((c) => c.solidFree) ? solidBoxes() : [] }
    placed = placeLabels(cands, placed, allLabels ? {} : { line: focus?.hover ? HOVER_EDGE_LABELS : FOCUS_EDGE_LABELS }, LABEL_GAP, LABEL_KEEP_GAP, { was: compactShown, now: compactNow, solid: onSolid }, room)
    compactShown = compactNow
    if (pinned.size === 0) return placed
    const out = new Map(placed)
    for (const [id, [sx, sy]] of pinned) {
      const n = placed.get(id)
      if (n) out.set(id, [n[0] + sx, n[1] + sy])
    }
    return out
  }

  /** Moves a label off its point by its nudge (CSS2DRenderer owns its transform, so the margins). */
  function nudgeLabel(el: HTMLElement, [dx, dy]: Nudge): void {
    const left = dx ? `${dx}px` : ''
    const top = dy ? `${dy}px` : ''
    if (el.style.marginLeft !== left) el.style.marginLeft = left
    if (el.style.marginTop !== top) el.style.marginTop = top
  }

  // ---------------- batches (semantic zoom, instancing) ----------------
  // Every building part keeps its own meshes: the pick target (every raycast, from pick and hover to
  // lineShot and screenPoint, still hits the floor meshes, drawn or not) and the holder of its look
  // (focus, heat and change pulses write to its materials). A part that may be batched is not drawn
  // itself: one InstancedMesh per look draws the boxes with their outlines (the glow, district hue
  // times heat, and the outline's colour go per instance; the outline is drawn on the box's own
  // faces, so a box and its edges keep the order they had as separate objects), and one
  // InstancedMesh per packet shape and opacity draws the conduits' moving packets.
  // The batches are sorted again only when what they hold changes (regroup: a new world, the tier,
  // focus, an opened building), refilled in a new back-to-front order only when the camera or a
  // part moves (refill); between those, a frame only moves the packets.
  const batchLayer = new THREE.Group()
  scene.add(batchLayer)
  renderer.setTransparentSort(transparentOrder as unknown as (a: unknown, b: unknown) => number)
  const instPool = new Map<string, THREE.InstancedMesh>()
  const bm = new THREE.Matrix4()
  const bs = new THREE.Matrix4()
  const bc = new THREE.Color()
  const bv = new THREE.Vector3()
  const bq = new THREE.Quaternion()
  const bsc = new THREE.Vector3()
  interface BoxBatch { im: THREE.InstancedMesh; parts: BatchPart[] }
  let boxBatches: BoxBatch[] = []
  let packetBatches: Array<{ im: THREE.InstancedMesh; objs: THREE.Mesh[] }> = []
  const lastEye = new THREE.Vector3(NaN, NaN, NaN)
  const lastLook = new THREE.Quaternion()
  let changing = false

  /** Parts leaving the batches draw themselves again, as they did before semantic zoom: floors on, blocks off. */
  function unbatch(ps: readonly BatchPart[]): void {
    for (const p of ps) p.mesh.visible = p.line.visible = p.kind === 'floor'
  }

  /**
   * A box batch's material: the source fill's look, with the per-instance colour lighting the
   * emissive (the glow) instead of tinting the fill, and the outline drawn where a face meets its
   * box's edge, in the instance's `lineColor`. Each face draws half a pixel of it, so where two faces
   * meet the line is about one pixel wide, as a GL line is (and as bright: a wider band blooms).
   */
  function boxMaterial(src: THREE.MeshStandardMaterial, lineOpacity: number): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({
      color: src.color, emissive: 0xffffff, emissiveIntensity: 1, metalness: src.metalness, roughness: src.roughness,
      transparent: src.transparent, opacity: src.opacity, depthWrite: src.depthWrite, fog: src.fog,
      // A box that writes no depth (dimmed or fading) shows its far edges through itself, as its own
      // outline (a GL line on every edge) does: its back faces draw, but only their edges.
      side: src.depthWrite ? THREE.FrontSide : THREE.DoubleSide,
    })
    m.onBeforeCompile = (sh) => {
      sh.uniforms.lineOpacity = { value: lineOpacity }
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 lineColor;\nvarying vec3 vLineColor;\nvarying vec3 vBoxPos;\nvarying vec3 vBoxNormal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLineColor = lineColor;\nvBoxPos = position;\nvBoxNormal = normal;')
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float lineOpacity;\nvarying vec3 vLineColor;\nvarying vec3 vBoxPos;\nvarying vec3 vBoxNormal;')
        .replace('#include <color_fragment>', '')
        .replace('#include <emissivemap_fragment>', EMISSIVE_TINT)
        .replace('#include <opaque_fragment>', [
          'vec3 boxAxis = abs( vBoxNormal );',
          'vec3 boxPx = ( 0.5 - abs( vBoxPos ) ) / max( fwidth( vBoxPos ), vec3( 1e-6 ) );',
          'float edgePx = 1e6;',
          'if ( boxAxis.x < 0.5 ) edgePx = min( edgePx, boxPx.x );',
          'if ( boxAxis.y < 0.5 ) edgePx = min( edgePx, boxPx.y );',
          'if ( boxAxis.z < 0.5 ) edgePx = min( edgePx, boxPx.z );',
          `float edge = 1.0 - smoothstep( ${EDGE_BAND[0].toFixed(2)}, ${EDGE_BAND[1].toFixed(2)}, edgePx );`,
          'outgoingLight = mix( outgoingLight, vLineColor, edge );',
          'diffuseColor.a = mix( gl_FrontFacing ? diffuseColor.a : 0.0, lineOpacity, edge );',
          '#include <opaque_fragment>',
        ].join('\n'))
    }
    m.customProgramCacheKey = () => 'lw-box-batch'
    return m
  }

  function instanced(key: string, geo: () => THREE.BufferGeometry, make: () => THREE.Material, n: number, rank: number): THREE.InstancedMesh {
    let im = instPool.get(key)
    const have = im ? im.instanceMatrix.count : 0
    const cap = batchCapacity(n, have)
    if (!im || cap !== have) {
      if (im) dropBatch(im)
      const g = geo()
      im = new THREE.InstancedMesh(g, make(), cap)
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      im.frustumCulled = false // its instances move: it is never culled as a whole
      // three.js sorts see-through objects by their bounding sphere's centre, which an InstancedMesh
      // computes once from wherever its instances first stood. Pinned at one point, every batch ties
      // and transparentOrder draws them by rank instead.
      im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity)
      im.setColorAt(0, bc)
      if (g !== UNIT_BOX && !shared.has(g)) g.setAttribute('lineColor', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage))
      instPool.set(key, im)
      batchLayer.add(im)
    }
    im.userData.batchRank = rank
    im.count = n
    return im
  }

  function dropBatch(im: THREE.InstancedMesh): void {
    batchLayer.remove(im)
    ;(im.material as THREE.Material).dispose()
    if (!shared.has(im.geometry)) im.geometry.dispose()
    im.dispose()
  }

  /** Before every render: sorts the parts into batches again, refills them, or only moves the packets. */
  function batchFrame(): void {
    const active = changes.active() > 0
    if (active || changing || !camera.position.equals(lastEye) || !camera.quaternion.equals(lastLook)) refill = true
    changing = active // the frame a change ends refills once more, with its parts at rest
    const filled = regroup || refill
    if (filled) {
      lastEye.copy(camera.position)
      lastLook.copy(camera.quaternion)
      world.updateMatrixWorld()
      if (regroup) regroupBatches()
      fillBoxes()
      regroup = refill = false
    }
    if (filled || !reduced) movePackets()
  }

  /** Which batch each drawn part and packet goes in, and which parts draw themselves (not batchable). */
  function regroupBatches(): void {
    const moving = new Set<THREE.Material>([...ghostMats, ...fadeMats])
    const boxes: Array<{ key: string; depth: number; part: BatchPart }> = []
    for (const p of parts) {
      if (!partDrawn(p.kind, ownTier(p.node.id, tier, districtOf), p.node.exploded)) { p.mesh.visible = p.line.visible = false; continue }
      const f = p.mesh.material as THREE.MeshStandardMaterial
      const l = p.line.material as THREE.LineBasicMaterial
      if (!batchable(p.node.exploded, moving.has(f) || moving.has(l))) { p.mesh.visible = p.line.visible = true; continue }
      p.mesh.visible = p.line.visible = false
      boxes.push({ key: fillKey({ color: f.color.getHex(), metalness: f.metalness, roughness: f.roughness, opacity: f.opacity, lineOpacity: l.opacity, depthWrite: f.depthWrite, fog: f.fog }), depth: 0, part: p })
    }
    const packets: Array<{ key: string; depth: number; obj: THREE.Mesh }> = []
    for (const e of edges.values()) {
      for (const pk of e.packets) {
        const m = pk.s.material as THREE.MeshBasicMaterial
        pk.s.visible = false
        packets.push({ key: packetKey(pk.s.geometry.uuid, m.opacity, m.fog), depth: 0, obj: pk.s })
      }
    }
    const boxGroups = groupBatches(boxes)
    const packetGroups = groupBatches(packets)
    for (const k of poolChanges(instPool.keys(), [...boxGroups.keys(), ...packetGroups.keys()]).drop) {
      dropBatch(instPool.get(k) as THREE.InstancedMesh)
      instPool.delete(k)
    }
    boxBatches = [...boxGroups].map(([key, idx]) => {
      const src = boxes[idx[0]].part
      const f0 = src.mesh.material as THREE.MeshStandardMaterial
      const im = instanced(key, () => UNIT_BOX.clone(), () => boxMaterial(f0, (src.line.material as THREE.Material).opacity), idx.length, batchRank('fill', f0.opacity))
      return { im, parts: idx.map((i) => boxes[i].part) }
    })
    packetBatches = [...packetGroups].map(([key, idx]) => {
      const src = packets[idx[0]].obj
      const sm = src.material as THREE.MeshBasicMaterial
      // With the lines (LINE_ORDER), after every box, and writing no depth: drawn first, a packet (a
      // faint one most of all) would cut the faces of the building behind it out in its shape.
      const im = instanced(key, () => src.geometry, () => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: sm.transparent, opacity: sm.opacity, depthWrite: false, fog: sm.fog }), idx.length, batchRank('packet', sm.opacity))
      im.renderOrder = LINE_ORDER
      const objs = idx.map((i) => packets[i].obj)
      objs.forEach((o, k) => im.setColorAt(k, (o.material as THREE.MeshBasicMaterial).color))
      ;(im.instanceColor as THREE.InstancedBufferAttribute).needsUpdate = true
      return { im, objs }
    })
  }

  /** Each box batch's instances far first from the camera (see-through boxes paint back to front), with their glow and outline colour. */
  function fillBoxes(): void {
    for (const b of boxBatches) {
      for (const p of b.parts) p.depth = bv.setFromMatrixPosition(p.mesh.matrixWorld).distanceToSquared(camera.position)
      b.parts.sort((x, y) => y.depth - x.depth)
      const lc = b.im.geometry.attributes.lineColor as THREE.InstancedBufferAttribute
      b.parts.forEach((p, k) => {
        const [w, h, d] = p.mesh.userData.size as number[]
        b.im.setMatrixAt(k, bm.multiplyMatrices(p.mesh.matrixWorld, bs.makeScale(w, h, d)))
        const f = p.mesh.material as THREE.MeshStandardMaterial
        b.im.setColorAt(k, bc.copy(f.emissive).multiplyScalar(f.emissiveIntensity))
        const c = (p.line.material as THREE.LineBasicMaterial).color
        lc.setXYZ(k, c.r, c.g, c.b)
      })
      b.im.instanceMatrix.needsUpdate = true
      ;(b.im.instanceColor as THREE.InstancedBufferAttribute).needsUpdate = true
      lc.needsUpdate = true
    }
  }

  /** The packets where animate moved them. */
  function movePackets(): void {
    for (const b of packetBatches) {
      b.objs.forEach((o, k) => {
        o.updateMatrix()
        b.im.setMatrixAt(k, bm.multiplyMatrices(world.matrixWorld, o.matrix))
      })
      b.im.instanceMatrix.needsUpdate = true
    }
  }

  // ---------------- loop ----------------
  // Frames are drawn on demand: each change (a draw, a hover, a panel, a hand on the camera, a resize) wakes the
  // loop, which draws while anything moves (a flight, an ease, a change, a pulse, a glide, the looping motions
  // when motion is not reduced, labels still finding their places) and SETTLE_FRAMES more, then asks for no frame
  // until the next change. An idle city with reduced motion draws nothing. Drawn in software, no frame is drawn while
  // the GPU is still drawing the last (lastDrawn), and a frame with nothing but the looping motions moving is followed
  // by the next one the pace's gap later, not on the next frame; frames too dear for the share hold the looping
  // motions (softwareLoopPace), and an idle city then draws nothing, as with reduced motion.
  const fwd = new THREE.Vector3()
  const right = new THREE.Vector3()
  const up = new THREE.Vector3(0, 1, 0)
  const wp = new THREE.Vector3()
  const mv = new THREE.Vector3()
  let wirePulse = 0.55 + 0.45 * Math.sin(0) // the ghost pulse's level, as the last frame set it
  /** The labels' places the last frame drew: a frame that moves one is not idle. */
  let lastShown: ReadonlyMap<string, Nudge> = new Map()
  /** A frame is being drawn: a wake from inside it (the controls' change event) is that frame's own, not a change. */
  let drawing = false
  /** A change woke the loop since the last frame: the next frame is drawn at once, whatever the renderer. */
  let changed = true
  /** The last frame drawn had only the looping motions moving, and when it was drawn (performance.now). */
  let loopOnly = false
  /**
   * The last frame drawn moved something (drawFrame said 'moving'), or drew a change asked for from outside a frame (a
   * view's area or a part that jumps, as with reduced motion): the next that does neither is the map at rest.
   */
  let wasMoving = false
  /** Frames the last wake still has to settle: held, they are drawn although the last frame drawn was looping (it came
   *  just before the hold, whose fence it brought). Read only then: a held frame is never looping. */
  let settleLeft = 0
  let drawnAt = 0
  /** The looping motions' clock (seconds): it runs with the frames' steps, and stops while they are held or reduced. */
  let loopTime = 0
  /**
   * Drawn in software: whether the GPU has finished the last frame (its fence is signalled, or SOFTWARE_FENCE_MAX_MS
   * have gone by without it), so no frame is drawn while it is still drawing one. Once it has, what the frame took
   * sets the looping motions' pace (softwareLoopPace; at most a frame of the screen's late, since the fence is read
   * once a frame), and the fence is deleted. A fence read after the loop slept timed the sleep, not the frame: it
   * sets nothing.
   */
  function lastDrawn(now: number): boolean {
    if (!fence) return true
    const since = now - drawnAt
    const gl = fences()
    if (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED && since < SOFTWARE_FENCE_MAX_MS) return false
    if (!fenceSlept) setPace(softwareLoopPace(pace, since))
    dropFence(true)
    return true
  }
  /**
   * Something changed: frames are drawn until it settles. Asks for a frame unless one is asked for already, or
   * nothing may draw (paused, lost, disposed, still being built).
   */
  function wake(): void {
    idleLeft = SETTLE_FRAMES
    settleLeft = SETTLE_FRAMES
    if (!drawing) changed = true
    if (raf !== 0 || !started || disposed || paused || lost) return
    // The loop slept: the next gap is the sleep, not a frame, and so is the last frame's fence's wait. (A wake from
    // inside a frame only asks for the next one.)
    if (!drawing) {
      breakChain()
      fenceSlept = fence !== null
    }
    // The time spent idle is not a frame: nothing jumps on the first frame back. (The very first frame starts the clock.)
    if (clock.running) clock.getDelta()
    raf = requestAnimationFrame(animate)
  }
  /**
   * Runs the changes up to now (wall-clock time: a slow frame rate never stretches a change). A part rising after
   * an edit changes its box with the camera still: the names' boxes are built again each frame a change runs, the
   * frame it lands included (solidBoxes is keyed on the camera; a stopped change is redrawn).
   */
  function tickChanges(): void {
    if (changes.active() > 0) solids = null
    changes.tick(performance.now())
  }
  // dispose(), setPaused(true) and a lost context cancel the queued frame, so a frame never runs after any of them.
  function animate(): void {
    if (rz6().frames.length < 4000) rz6().frames.push(performance.now())
    if (rz9Line) rz9Tick('f', -1, rz9Line, rz9From)
    raf = 0
    // A pane hidden (no size) draws nothing: the resize observer wakes it when it shows again.
    if (host.clientWidth === 0 || host.clientHeight === 0) return
    // The context is lost from the moment the GPU takes it, but webglcontextlost comes as a task of its own, and a
    // frame can run in between. That frame draws nothing (three would read a lost context's null shader log and
    // throw): the event stops the loop, and the restore wakes it.
    if (renderer.getContext().isContextLost()) return
    // Drawn in software: this frame is skipped while the GPU is still drawing the last (lastDrawn), and, with only
    // the looping motions moving and no change since, until the pace's gap after the last (the clock keeps the wall
    // time, so the motions keep their speed). Held, the looping motions alone draw nothing: the loop sleeps until a
    // change wakes it. A change whose frame was drawn looping, just before its fence brought the hold, keeps its
    // settle frames (drawn held, at once): a hold never cuts a change short.
    const now = performance.now()
    if (software) {
      const busy = !lastDrawn(now)
      const loopsAlone = loopOnly && !changed && !(pace.held && settleLeft > 0)
      if (!busy && loopsAlone && pace.held) return
      if (busy || (loopsAlone && now - drawnAt < pace.gap)) {
        // A wait for the GPU is part of the next frame's time; a frame held back to the pace's gap is not a slow one.
        if (!busy) chained = false
        raf = requestAnimationFrame(animate)
        return
      }
    }
    const gap = now - lastFrameAt
    lastFrameAt = now
    const counted = sampler.add(gap, chained)
    if (counted) {
      if (gap > DROPPED_FRAME_MS) drops++
      bench?.push(gap)
    }
    chained = true
    const woken = changed
    changed = false
    if (counted) countWindow(gap)
    let motion: FrameMotion = 'moving' // a frame that throws keeps the loop going, as it always did
    drawing = true
    try {
      motion = drawFrame()
    } finally {
      drawing = false
      loopOnly = motion === 'looping'
      if (settleLeft > 0) settleLeft--
      drawnAt = performance.now()
      if (software) putFence()
      idleLeft = motion !== 'still' ? SETTLE_FRAMES : idleLeft - 1
      if (raf === 0 && !disposed && !paused && !lost && idleLeft > 0) raf = requestAnimationFrame(animate)
      const moved = motion === 'moving' || woken
      if (wasMoving && !moved) opts.onRest?.()
      wasMoving = moved
    }
  }
  /**
   * Draws one frame; returns whether anything is still moving (another frame will differ from this one): 'looping'
   * when only the looping motions are, which never stop.
   */
  function drawFrame(): FrameMotion {
    frameNo++
    // Only a tab-switch spike is cut, so a slow frame rate never runs the eases in slow motion (nor, in software, the
    // looping motions or a held view's changes, each drawn as far apart as the GPU takes).
    const dt = frameStep(clock.getDelta(), software ? SOFTWARE_FRAME_DT : MAX_FRAME_DT)
    tickChanges()
    let moving = changes.active() > 0
    /** An open building's flow dots run (they loop for as long as it stays open). */
    let flowing = false
    // Reduced motion reads a frozen clock and a zero step: the rings, the fog and the wireframe pulse stand still at
    // rest. Held (softwareLoopPace), the looping motions' own clock stops where it is, and they stand there.
    framePaced = pace.held
    const still = reduced || pace.held || loopsHeld
    const mdt = still ? 0 : dt
    loopTime += mdt
    const t = reduced ? 0 : loopTime
    const sp = (keys.shift ? 60 : 28) * dt
    camera.getWorldDirection(fwd)
    fwd.y = 0
    fwd.normalize()
    right.crossVectors(fwd, up).normalize()
    mv.set(0, 0, 0)
    if (keys.w) mv.add(fwd)
    if (keys.s) mv.sub(fwd)
    if (keys.d) mv.add(right)
    if (keys.a) mv.sub(right)
    if (keys.e) mv.y += 1
    if (keys.q) mv.y -= 1
    if (mv.lengthSq()) { mv.normalize().multiplyScalar(sp); camera.position.add(mv); controls.target.add(mv); moving = true }
    if (!sameArea(area, areaGoal)) {
      area = easeArea(area, areaGoal, dt)
      project(area)
      moving = true
    }
    if (rig.flying()) moving = true
    rig.step()
    for (const n of nodes.values()) {
      n.floors.forEach((fl, k) => {
        const d = n.exploded ? fl.userData.explodedY : fl.userData.baseY
        const tr = n.exploded ? (k % 2 ? 0.12 : -0.12) : 0
        if (Math.abs(d - fl.position.y) > EASED || Math.abs(tr - fl.rotation.y) > EASED) { refill = true; moving = true } // a closing building's floors settle in their batch
        fl.position.y += (d - fl.position.y) * easeShare(FLOOR_RISE_RATE, dt)
        fl.rotation.y += (tr - fl.rotation.y) * easeShare(FLOOR_TURN_RATE, dt)
        const fLabel = n.floorLabels[k]
        if (fLabel) fLabel.o.element.style.opacity = floorLabelsShown(tier, n.exploded, n.id === hoveredId || n.id === selectedId) ? '1' : '0'
      })
      if (n.flow) {
        const on = n.exploded
        n.flow.line.visible = on
        if (on && !still) flowing = true // its flow dots run up the open building (they stand still under reduced motion, and held)
        for (const d of n.flow.dots) {
          d.visible = on
          if (on) {
            d.userData.t = (d.userData.t + mdt * 0.35) % 1
            d.position.y = n.flow.y0 + (n.flow.y1 - n.flow.y0) * d.userData.t
          }
        }
      }
    }
    // The looping motions (unless reduced, or held): the seals' rings, the packets, the fog, the wireframe and fading
    // pulses, the selection ring and the dust never stop, so a city with any of them never sleeps (drawn in software,
    // it draws them at the pace softwareLoopPace sets: see animate).
    const looping = flowing || (!still && (seals.length > 0 || edges.size > 0 || fogSprites.length > 0 || ghostMats.length > 0 || fadeMats.length > 0 || dustDrawn > 0 || selRing?.visible === true))
    for (const s of seals) s.rotation.z += mdt * 0.8
    if (!still) {
      for (const e of edges.values()) {
        for (const p of e.packets) {
          p.t = (p.t + p.sp * dt) % 1
          p.s.position.copy(e.curve.getPoint(p.t))
          p.s.rotation.x += dt
          p.s.rotation.y += dt * 1.3
        }
      }
    }
    for (const s of fogSprites) {
      const u = s.userData
      u.a += u.sp * mdt
      s.position.x = Math.cos(u.a) * u.r
      s.position.z = Math.sin(u.a) * u.r
      s.position.y = u.y + Math.sin(t + u.a) * 0.6
    }
    const gp = 0.55 + 0.45 * Math.sin(t * 2.2)
    wirePulse = gp
    for (const m of ghostMats) m.opacity = Math.min(1, m.userData.base * gp * m.userData.f) // every one went through trackBase
    // A part the proposal takes away pulses between FADE_MIN and FADE_MAX at 0.5 Hz; reduced motion holds it at the middle.
    const fade = reduced ? FADE_MID : FADE_MID + FADE_AMP * Math.sin(t * Math.PI)
    for (const m of fadeMats) m.opacity = fade * m.userData.f
    if (selRing && selRing.visible) selRing.rotation.z += mdt * 0.5
    if (pulseAnim) {
      const pa = pulseAnim
      pa.t = Math.min(1.25, pa.t + dt * 0.65)
      pulseBalls.forEach((s, k) => {
        const tt = pa.t - k * 0.025
        s.visible = tt >= 0 && tt <= 1
        if (s.visible) {
          s.position.copy(pa.curve.getPoint(tt))
          ;(s.material as THREE.MeshBasicMaterial).color.copy(pa.color)
        }
      })
      if (pa.t >= 1.25) {
        for (const s of pulseBalls) s.visible = false
        pulseAnim = null
        pa.done()
      }
      moving = true
    }
    // The fog eases to its density, and is put on it once the rest is too small to see.
    if (Math.abs(fogTarget - fog.density) <= fogTarget * FOG_SETTLED) fog.density = fogTarget
    else {
      fog.density += (fogTarget - fog.density) * easeShare(FOG_RATE, dt)
      moving = true
    }
    if (dustDrawn > 0 && !still) {
      const dp = dustGeo.attributes.position.array as Float32Array
      for (let i = 1; i < dustDrawn * 3; i += 3) { dp[i] += dt * 1.1; if (dp[i] > 58) dp[i] = -2 }
      dustGeo.attributes.position.needsUpdate = true
    }
    // The slow opening turn (it loops until a hand, a key or a flight ends it), or the glide after a hand lets go (damping).
    // The turn takes the frame's time, so it keeps its speed at any frame rate (the 60 fps turn of one call before).
    // So does the glide: OrbitControls spends a share of what is left of it on each update, and that share is the time
    // since the last update's (timedUpdate; CONTROLS_DAMPING_RATE, 0.05 at 60 fps). A share fixed per frame made a
    // glide last as many frames at any rate, so drawn in software (about 5 frames a second) each one ran in slow motion
    // for half a minute, every frame of it a whole draw of the city; and it was spent again on every input event.
    const turning = controls.autoRotate
    // TEST ONLY: held loops (holdLoops) hold the camera too. With nothing left to turn or glide (the hold spent the
    // glide), an update still sends the camera through spherical coordinates and back, which is not exact: the pose can
    // creep by a last bit frame to frame, and the painted check's shots must be taken at one pose.
    if (!loopsHeld && controls.update(dt) && !turning) moving = true
    // Semantic zoom: districts (blocks, district names), buildings (blocks, building names), floors (floors, seams, floor labels).
    retier()
    // Semantic zoom and no overlaps (layLabels); then how strongly each shown label reads. District
    // names read from the overview of any size of world (their fade starts past it); building names
    // read at the overview and fade a little with distance; the hovered or selected part's and its
    // neighbours' names read in full.
    const shown = layLabels()
    if (!sameLayout(lastShown, shown)) moving = true // the labels find their places over a frame or two (placeLabels keeps the shown ones)
    lastShown = shown
    for (const l of labels) {
      l.o.visible = shown.has(l.key)
      if (l.o.visible) nudgeLabel(l.o.element, shown.get(l.key) as Nudge)
      const sub = l.kind === 'district' ? subtitleOf(l.o.element) : null
      const subShown = compactShown.has(l.key) ? 'none' : ''
      if (sub && sub.style.display !== subShown) sub.style.display = subShown
      // A district name left on a building or slab reads over a dark halo, not its glow alone.
      if (l.kind === 'district' && l.o.element.classList.contains('lw-on-solid') !== onSolid.has(l.key)) l.o.element.classList.toggle('lw-on-solid')
      if (!l.o.visible || l.kind === 'floor' || l.kind === 'proc') continue
      l.o.element.style.opacity = String(opacities.get(l) as number) // every name shown was found legible (layLabels)
    }
    for (const e of edges.values()) {
      e.label.visible = shown.has('e:' + e.id)
      if (e.label.visible) nudgeLabel(e.label.element, shown.get('e:' + e.id) as Nudge)
      if (e.label.visible) e.label.element.style.opacity = String(Math.max(LABEL_MIN_OPACITY, Math.min(1, 1.8 - e.label.getWorldPosition(wp).distanceTo(camera.position) / 110)))
    }
    batchFrame()
    renderer.info.reset()
    if (composer) composer.render()
    else renderer.render(scene, camera)
    presented++
    drawnPos.copy(camera.position)
    drawnTarget.copy(controls.target)
    cameraDrawn = true
    const done = performance.now()
    if (firstFrameMs === null && drawAskedAt !== null) firstFrameMs = slowFirstFrame(done - drawAskedAt, drawAskedAt)
    drawCalls = renderer.info.render.calls
    triangles = renderer.info.render.triangles
    labelRenderer.render(scene, camera)
    return moving ? 'moving' : looping || turning ? 'looping' : 'still'
  }
  /**
   * Drawn in software, the first frame compiles every shader, which takes seconds there (3.5 s on a macOS runner). It
   * comes a frame late, so the page first paints the pane that holds the map and gets a turn to answer input; drawn
   * on a GPU it comes at once. A pause or a lost context meanwhile holds it as it holds any frame (wake).
   */
  let startRaf = 0
  const start = (): void => {
    startRaf = 0
    started = true
    wake()
  }
  if (software) startRaf = requestAnimationFrame(start)
  else start()

  return {
    canvas: renderer.domElement,
    draw,
    setRightReserve(px, from) {
      if (px === reserve && from === reserveFrom) return
      reserve = px
      reserveFrom = from
      reframe() // the city is fitted again to the part the legend leaves free
    },
    setBottomReserve(px) {
      if (px === lowReserve) return
      lowReserve = px
      reframe() // the city is fitted again to the part above the ask bar (the answer included)
    },
    setCardReserve(w, h) {
      const box: [number, number] | null = w > 0 && h > 0 ? [w, h] : null
      if (box?.[0] === cardBox?.[0] && box?.[1] === cardBox?.[1]) return
      const closed = cardBox !== null && box === null
      cardBox = box
      // A closed card drops the framing where it is: the camera never flies back into its close-up.
      if (closed) rig.cardClosed()
      reframe() // a focus or a close-up is fitted again around the card
    },
    setPanels(els) {
      // The same panels again (the stage rendered, or the pane's DOM changed): their boxes are measured again, since
      // a panel can move without changing size (the card's content, the ask bar's answer above it), which no
      // ResizeObserver reports. Only a box that moved draws a frame: the pane renders and changes many times a second
      // while a world compiles or a card's text updates, and drawn in software each of those frames was a whole draw
      // of the city at the screen's full rate (about 6 a second on a VM, for as long as the pane kept changing).
      if (els.length === panels.length && els.every((el, i) => el === panels[i])) {
        const was = panelBoxes
        panelBoxes = null
        if (was === null || !sameRects(was, blocked())) wake()
        return
      }
      panelBoxes = null
      wake()
      for (const el of panels) ro?.unobserve(el)
      panels = [...els]
      for (const el of panels) ro?.observe(el)
    },
    setLabelScale(v) {
      if (!(v > 0) || v === labelScale) return
      labelScale = v
      labelRenderer.domElement.style.setProperty('--lw-s', String(v))
      // Every label is measured again at its new size, and the overview fitted again to the district names at it.
      sizes = new WeakMap()
      compactSizes = new WeakMap()
      reframe()
    },
    setTheme(name, th) {
      themeName = name
      theme = th
      host.style.setProperty('--world-bg', th.background) // behind the canvas, painted before any frame is
      extras = EXTRAS[themeName]
      fogTarget = fogFor()
      fog.density = fogTarget
      if (lastModel && lastText) draw(lastModel, lastText, allLabels)
      else { scene.background = new THREE.Color(th.background); fog.color.set(th.background); wake() }
    },
    setFocus(f) {
      focus = f
      focusHeld = focusHolds(f)
      applyFocus()
      retier()
      wake()
    },
    setSelected(id) { selectedId = id; placeRing(); retier(); wake() },
    setExploded(id) {
      // Only a building opens: an orb (external) has no floors, so it never thickens the fog.
      const n = id === null ? undefined : nodes.get(id)
      explodedId = n && !n.orb ? n.id : null
      for (const n of nodes.values()) n.exploded = n.id === explodedId && !n.orb
      newLayout() // an open building's floors stand in other places: a line close-up is searched again
      fogTarget = fogFor()
      regroup = true
      wake()
    },
    frame,
    // The home view (its free area has no card), from wherever the camera is: any framing is dropped.
    overview(instant) {
      endTurn() // a flight ends the idle turn
      const flight = rig.overview(instant)
      wake()
      return flight
    },
    getCamera: () => ({ pos: [camera.position.x, camera.position.y, camera.position.z], target: [controls.target.x, controls.target.y, controls.target.z] }),
    flyTo(pose, instant) {
      endTurn() // a flight ends the idle turn
      const flight = rig.to(pose, instant)
      wake()
      return flight
    },
    pulse,
    stopPulses,
    stopFlight: () => { if (!disposed) rig.stop() },
    pick,
    setCursor(pointer) { renderer.domElement.style.cursor = pointer ? 'pointer' : 'default' },
    setHovered(id) { hoveredId = id; hoverLabels = id === null ? [] : nodes.get(id)?.labels ?? []; wake() },
    visibleIds,
    isShown: (id) => { const n = nodes.get(id); return n !== undefined && (n.group.visible || districtOf.has(id)) },
    screenPoint,
    linePoints,
    drawnCounts: () => {
      // The changes run on the wall clock: one whose time is up is counted done now, not when the next frame
      // comes (a starved frame rate, a 5K view drawn in software, must not hold a finished change open).
      tickChanges()
      return {
        processShells: shellCount, conduits: edges.size, changing: changes.active(), tier, drawCalls, triangles, frames: frameNo, software, presented, contextLost: renderer.getContext().isContextLost(),
        drawnCamera: cameraDrawn ? { pos: [drawnPos.x, drawnPos.y, drawnPos.z], target: [drawnTarget.x, drawnTarget.y, drawnTarget.z] } : null,
        perf: perfNow(),
      buildings: [...nodes.values()].filter((n) => !n.orb).length,
      districts: lastModel ? lastModel.districts.length : 0,
        slabs: slabMeshes.reduce((n, im) => n + (im.visible ? im.count : 0), 0),
        slabLooks: tier === 'districts' ? slabLooks.map((sg) => ({ ...sg })) : [],
      }
    },
    motionState: () => {
      const floorOrder: Record<string, string[]> = {}
      const orbs: string[] = []
      for (const n of nodes.values()) {
        if (n.orb) { orbs.push(n.id); continue }
        const names = n.floors
          .map((fl, k) => ({ y: fl.userData.baseY as number, label: n.floorLabels[k] }))
          .sort((a, b) => a.y - b.y)
          .map((f) => f.label?.o.element.textContent ?? null)
          .filter((t): t is string => t !== null)
        floorOrder[n.id] = names
      }
      const open = explodedId === null ? undefined : nodes.get(explodedId)
      const top = open?.floors[open.floors.length - 1]
      let lineLabels = 0
      for (const e of edges.values()) if (e.label.visible) lineLabels++
      return {
        ringAngle: seals[0]?.rotation.z ?? 0,
        fogDrift: fogSprites[0]?.userData.a ?? 0,
        wirePulse,
        selectionRingAngle: selRing?.rotation.z ?? 0,
        bloom: bloom !== null,
        stars: starGeo.getAttribute('position').count,
        dust: dustDrawn,
        platformSides: Object.fromEntries(platformSides),
        platformLights,
        floorOrder,
        orbs,
        exploded: explodedId,
        explodeGap: top ? top.position.y - (top.userData.baseY as number) : 0,
        flight: lineJob ? { ...rig.flight(), active: true } : rig.flight(), // a search owed: the camera has yet to come to rest
        lineLabels,
        loopsHeld: pace.held,
      }
    },
    keepGhosts(ids) {
      const groups: THREE.Object3D[] = []
      for (const id of ids) {
        const n = nodes.get(id)
        if (n) groups.push(n.group)
      }
      // A kept building fades out on its own meshes: it leaves the batches.
      const kept = new Set(groups)
      unbatch(parts.filter((p) => kept.has(p.node.group)))
      parts = parts.filter((p) => !kept.has(p.node.group))
      regroup = true
      changes.keep(groups, performance.now())
      wake()
    },
    animateChanges({ rise, pulse }) {
      const groups: THREE.Object3D[] = []
      const mats: THREE.Material[] = []
      for (const id of rise) {
        const n = nodes.get(id)
        if (n) groups.push(n.group)
      }
      for (const id of pulse) mats.push(...(nodes.get(id)?.mats ?? []))
      changes.start(groups, mats, performance.now())
      refill = true
      wake()
    },
    stopChanges: () => { changes.stop(); refill = true; wake() },
    setReducedMotion(r) {
      if (disposed || r === reduced) return
      reduced = r
      controls.autoRotate = turns()
      if (reduced) {
        // Followed at once: what is under way ends where it was going, as the next ones will.
        rig.land()
        stopPulses()
        changes.stop()
        refill = true
        area = areaGoal
        project(area)
      }
      wake()
    },
    requestFrame: () => { wake() },
    holdLoops(held) {
      if (disposed || held === loopsHeld) return
      const turning = controls.autoRotate
      loopsHeld = held
      controls.autoRotate = turns()
      // As setPace's hold: a turn the hold stops leaves no glide to spend on a later frame.
      if (turning && !controls.autoRotate) spendGlideQuietly()
      wake()
    },
    loopState: () => ({ loopTime, dustY: dustPos[1], turnAngle: controls.getAzimuthalAngle(), held: loopsHeld, paced: framePaced }),
    setBloom(on) {
      if (disposed) return
      bloomOff = !on
      if (bloom) bloom.enabled = on
      wake()
    },
    backdrop: () => {
      const gl = renderer.getContext()
      const out = backdropOf(camera, [width, height], [gl.drawingBufferWidth, gl.drawingBufferHeight], renderer.getPixelRatio())
      for (const o of [grid, stars, dust]) o?.updateWorldMatrix(true, false)
      // No grid before the first draw (a viewer made while its world loads: createWorldViewer redraw). The grid and the stars are never hidden.
      if (grid) out.segments(grid.geometry.getAttribute('position'), grid.matrixWorld)
      // The live materials and draw ranges: fitOverview rescales the stars, fitDust sets how many dust points are drawn.
      out.points(starGeo.getAttribute('position'), stars.matrixWorld, starMat, Math.min(starGeo.drawRange.count, starGeo.getAttribute('position').count))
      if (dust.visible) out.points(dustGeo.getAttribute('position'), dust.matrixWorld, dustMat, Math.min(dustGeo.drawRange.count, dustDrawn))
      for (const layer of [world, changeLayer, batchLayer]) out.layer(layer)
      return out.geometry
    },
    groundGrid: () => (grid ? { size: grid.userData.size as number, fitted: groundGridSize(overviewDist), settles } : null),
    setTier(t) {
      if (disposed || t === look) return
      look = t
      if (TIER_LOOK[t].composer && !composer) buildComposer()
      else if (!TIER_LOOK[t].composer && composer) freeComposer()
      fitDust()
      fitBuffer() // the tier's pixel ratio and budget, and the bloom's size; the next frames are not counted
      newWindow()
      wake()
    },
    perf: () => perfNow(),
    perfBegin: () => {
      bench = []
      resizeWorstMs = 0 // a window's resizes are its own: the longest since it began
    },
    perfEnd: () => {
      const st = frameStats(bench ?? [])
      bench = null
      return st
    },
    setPaused(p) {
      if (disposed || p === paused) return
      paused = p
      if (p) {
        cancelAnimationFrame(raf)
        raf = 0
        // No frame comes until the restart: a flight lands and a pulse ends, so a tour waiting on them goes on.
        rig.land()
        stopPulses()
        return
      }
      wake() // the pause is not a frame: nothing jumps on the first frame back (wake resets the clock)
    },
    dispose() {
      if (disposed) return
      disposed = true
      // Off the page first, as the undo path does: a later step that throws leaves no dead canvas or label layer.
      renderer.domElement.remove()
      labelRenderer.domElement.remove()
      changes.stop()
      cancelAnimationFrame(raf)
      raf = 0
      cancelAnimationFrame(startRaf) // not started yet: it never will be
      dropFence(true)
      ro?.disconnect()
      settleBuffer() // a buffer waiting to be fitted never is
      dropLineJob() // nor a search owed run on
      dropRatioQuery()
      dropContextListeners()
      host.removeEventListener('keydown', onKeyDown)
      host.removeEventListener('keyup', onKeyUp)
      host.removeEventListener('blur', onBlur, true)
      host.removeEventListener('wheel', onWheel, { capture: true })
      controls.removeEventListener('start', onControlStart)
      controls.removeEventListener('change', onControlChange)
      controls.removeEventListener('end', onControlEnd)
      controls.dispose()
      rig.stop()
      stopPulses()
      clearWorld()
      // The batches' materials and their own geometries (a box batch's unit box with its outline colours).
      for (const im of instPool.values()) dropBatch(im)
      instPool.clear()
      if (grid) { grid.geometry.dispose(); ([] as THREE.Material[]).concat(grid.material).forEach((m) => m.dispose()) }
      starGeo.dispose(); starMat.dispose()
      dustGeo.dispose(); dustMat.dispose()
      fogTex.dispose()
      dotTex.dispose()
      for (const g of shared) g.dispose()
      freeComposer()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
