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
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { MARK_COLORS, type WorldMark } from '../../../../shared/world/marks'
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { BACKDROP_ORDER, batchCapacity, batchRank, buildingNamesShown, districtsOf, endHeight, floorLabelsShown, focusHolds, groupBatches, heldTier, LINE_ORDER, ownTier, packetKey, partDrawn, poolChanges, programOf, buildRibbons, RIBBON_STATE, SELECT_ORDER, writeRibbonState, type RibbonLine, slabKey, slabSeams, slabsFor, tierPick, transparentOrder, writesDepth, type PartKind, type Slab } from './batching'
import { slabLook, slabSignals, type SlabLook, type SlabSignals } from './slabSignals'
import { deepEqual, restylable } from './restyleCheck'
import { createCameraRig, type FlightState, type Vec3 as RigVec } from './cameraRig'
import { createChangeAnimator } from './changeAnimation'
import { GRID_CELL, groundGridSize, zoomTierAt, type ZoomTier, backOffs, CONTROLS_DAMPING_RATE, keepPose, stillWatch, bufferRatio, busyness, clamp, clampIntoView, districtNameHalf, easeArea, easeShare, FLOOR_RISE_RATE, FLOOR_TURN_RATE, FOG_RATE, frameStep, MAX_FRAME_DT, edgeLabelSize, SOFTWARE_FRAME_DT, SOFTWARE_FENCE_MAX_MS, softwareLoopPace, softwareProbeGap, TYPING_YIELD_MS, LOOP_PACE, type LoopPace, softwareRenderer, labelsGlide, fitDistance, fitView, fogDensity, freeArea, groundTurns, inFreeArea, nameBudget, overviewDir, LABEL_GAP, LABEL_KEEP_GAP, LABEL_MIN_OPACITY, LINE_PICK_MIN_PX, placeLabels, readableOpacity, sameArea, toleratedPick, turnAcross, turnGround, viewFrame, type FreeArea, type LabelCandidate, type Nudge, type Rect, type ScreenBox, type V3, type CameraPose } from './viewMath'
import { shrunk, TIER_LOOK, tierPixelRatio, type TierName } from './tierBudget'
import { createLadder, labelKeep, RUNG_LOOK, rungPixelRatio, startRung, WINDOW_FRAMES, WINDOW_MS, type Ladder, type Rung } from './qualityGovernor'
import { timedUpdate } from './timedDamping'
import { type CachedLineShot, createLineShotCache, lineShotKey, reaim } from './lineShotCache'
import { createFrameSampler, frameStats, type FrameStats } from './frameSampler'
import { HEAT_COLOR, heatMix, type Look, type SceneBuilding, SceneConduit, SceneDistrict, SceneModel, SceneOrb, Vec3 } from './sceneModel'
import {
  DEFAULT_THEME, normalizeTheme, THEMES, type Theme, type ThemeName, hexNumber, labelHalo, memberGain, PALETTES,
  plateColor, stageMarks, GRADE_FRAG, GRADE_VERT, gradeUniforms, HEX_SIDES, LOOK_CODE, MOTION_HZ, plateFocusTarget,
  slabState, addSlabAttributes, createPlates, createSlabLook, pulseOf, slabsWritten, writeSlab, PLATE_REACH, type Plates, type SlabBlend, type SlabInstance,
  createHoloStage, ribbonMaterial, ribbonUniforms, type RibbonUniforms, ARRIVAL, arrivalAt, arrivingLines, districtArrive,
  ORB_GLYPHS, orbGain, orbGeometry, orbMaterial, orbUniforms, writeOrbStates, type OrbUniforms,
  SELECT_COLUMN_OVER, SELECT_RING, selectColors, selectColumnMaterial, selectColumnUniforms, selectPulse,
  DISPLAY_FONT, MONO_FONT, floorNumber,
} from './themes'
import { screenRect } from './screenRect'
import { BUFFER_FIT_MEASURE, BUFFER_SETTLE_MS, LOOK_CHECK_MEASURE, LOOK_SHOT_MS, LOOK_SLICE_MS, LOOK_UNITS, RESIZE_MEASURE } from './bufferFit'
import { capsulesMayMeet, capsulesOf, chunkBalls } from './pickCapsules'

/** Label strings and presentation lookups. The viewer derives these from the doc; the renderer only prints them. */
export interface SceneText {
  /** Building and orb captions, already chosen by the viewer (job name or technology, plus any tag). */
  labels: Record<string, string>
  /** Floor captions per building, bottom floor first. */
  floors: Record<string, string[]>
  /** How many files each floor holds, per building, bottom floor first (a floor tag's count). */
  floorFiles: Record<string, number[]>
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
const sameSet = (a: ReadonlySet<string> | undefined, b: ReadonlySet<string> | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.size === b.size && [...a].every((x) => b.has(x))
/** Whether two focuses show the same: the same ids, lines and passive ids, the same hover and hold (setFocus). */
export function sameFocus(a: RenderFocus | null, b: RenderFocus | null): boolean {
  if (a === null || b === null) return a === b
  return sameSet(a.ids, b.ids) && sameSet(a.edgeIds, b.edgeIds) && sameSet(a.passive, b.passive) && a.hover === b.hover && a.held === b.held
}
/** A focus whose sets are its own (setFocus keeps one: the caller's sets may change in place). */
function copyFocus(f: RenderFocus): RenderFocus {
  return { ...f, ids: new Set(f.ids), edgeIds: new Set(f.edgeIds), ...(f.passive ? { passive: new Set(f.passive) } : {}) }
}

export interface RendererOptions {
  /**
   * The tier to draw at (look spec §5): High, Low or Flat, or 'auto' for the one the context starts at, High on a GPU
   * and Flat in software. setTier changes it later.
   */
  quality: TierName | 'auto'
  /**
   * The quality ladder (OF-35, qualityGovernor createLadder): on while the quality is Auto, it steps the canvas's own
   * cost down a rung (its pixel ratio, then the names, then half the fog, then a lower ratio still, only the kept names
   * and no fog: RUNG_LOOK) when the frames are slow, and back up when
   * they are fast for long enough; it starts at SOFTWARE_START_RUNG when the context is drawn in software. Off, the
   * tier's own look (rung 0). setLadder turns it on or off later.
   */
  ladder?: boolean
  reducedMotion: boolean
  /** An edge's floating label, or a trouble sign (its part's or line's id), was clicked. */
  onEdgeLabel?: (id: string) => void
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
  /**
   * The lost context came back, with nothing on it. True: the host draws the world again itself, and pauses the map till
   * it does (built in slices: a whole city in this one task held the window for seconds). Else it is built again here.
   */
  onContextRestored?: () => boolean | void
  /**
   * The browser still gave a smaller drawing buffer than asked for after the pixel ratio stepped down four times (look
   * spec §5.3): the GPU cannot hold even the smallest one, and frames draw only part of the view, or nothing.
   */
  onBufferShrunk?: () => void
  /**
   * The shaders of a world built off the scene were compiled before it was ready (prepare), and the ms compile took.
   * Raw, for the DIAG trace.
   */
  stageCompiled?: (ms: number) => void
  /** Test only (never set in use): the units of work a slice of a world built off the scene may spend (STAGE_UNITS when unset). */
  stageUnits?: number
  /** Test only (never set in use): how many ms of the thread a slice of that build takes at most (STAGE_SLICE_MS when unset). */
  stageSliceMs?: number
  /** Test only: each slice of a world built off the scene, with the units it spent. */
  stageSlice?: (units: number) => void
  /** Test only: the group of each world prepare starts to build off the scene. */
  stageWorld?: (world: THREE.Group) => void
  /**
   * Test only (the e2e harness, through WorldView under the worldProbe test flag; never set in use): how many times
   * its real length the first frame is made to take, read when it is drawn. Above 1, the frame waits out the rest
   * before firstFrameMs is timed, so a first-frame regression can be staged to prove the e2e guard catches it.
   */
  firstFrameSlowdown?: () => number
  /**
   * Test only (the e2e harness, through WorldView under the worldProbe test flag; never set in use): the least time in
   * ms each frame takes, read at each frame. A frame drawn sooner waits out the rest, so a slower machine's frame times
   * can be staged and the quality ladder (OF-35) steps as it would there. 0, or no number, holds nothing.
   */
  frameFloorMs?: () => number
  /**
   * Test only (the e2e harness, through WorldView under the worldProbe test flag; never set in use): the rung the
   * quality ladder is held at, read at each frame (OF-35, LEAD 12-11: the rung shots only). While it names a rung
   * (0 to 4) the ladder is set there and steps no further; anything else (null) leaves the ladder to its frames. The
   * ladder off (a tier the person chose) is rung 0 whatever it says.
   */
  rungPin?: () => number | null
  /**
   * Test only (never set in use): how many ms of the thread a look check's search takes at a time (LOOK_SLICE_MS when
   * unset). At 0 each slice tries one look, so a test can step a search through its slices.
   */
  lookSliceMs?: number
  /**
   * Test only (never set in use): how many ms of its own task a new framing's line search takes before the rest goes on
   * a slice a frame (LOOK_SHOT_MS when unset).
   */
  lookShotMs?: number
  /** Test only (never set in use): the units of work a step of a line search may spend (LOOK_UNITS when unset). */
  lookUnits?: number
  /** Test only (never set in use): called after each step of a line search's slices with the units it spent. */
  lookStep?: (units: number) => void
  /** Test only (never set in use): called as each line search begins (lineSearch; again when a pose change starts it over). */
  lookSearch?: () => void
  /** Test only (never set in use): called as the world's measure for a new pose or tier is begun (measureWorld). */
  lookMeasure?: () => void
  /**
   * A window of frame times (look spec §5.1): every WINDOW_FRAMES counted frames, or once they cover WINDOW_MS,
   * whichever comes first, with the time its counted frames cover. A tier change starts a new window.
   */
  onFrameWindow?: (stats: FrameStats, spanMs: number) => void
  /** A tier change that waited for its programs (setTier) is drawn from the next frame on. */
  onTierLanded?: () => void
  /**
   * The map came to rest: the first frame after one that moved (the camera, the view's area as a panel grows or
   * shrinks, a part rising or falling) or that drew a change at once (reduced motion's jumps), in which nothing moves
   * but the looping motions, which never stop, and nothing new is drawn. A pointer
   * held still over the map may be over another part now than when it last picked: the viewer picks its hover again
   * here after a regroup (ls11).
   */
  onRest?: () => void
  /**
   * Test only (the e2e harness, through WorldView under the worldProbe test flag; never set in use): counts the shader
   * programs that fail to link (drawnCounts().shaderErrors), each also logged as an error, so e2e can see that every
   * Holotable shader compiles on the GPU it runs on.
   */
  countShaderErrors?: boolean
  /**
   * The world arrives (look spec §3.8) with the first world drawn: the disc draws round, the buildings grow district by
   * district, the conduits draw along their length and the orbs fade in, over ARRIVAL.end seconds. Not under reduced
   * motion nor at Flat, and never again in this renderer (a later draw, a context restored). A click, a key, reduced
   * motion or Flat finishes it at once. The viewer asks for it on a world's first open in a session (createWorldViewer).
   */
  arrival?: boolean
  /**
   * Test only (the e2e harness): the arrival stands at this many seconds in until a click or a key finishes it, so a
   * spec can see it running however slowly frames come (drawn in software). Production never sets it.
   */
  arrivalHold?: number
  /**
   * Test only (the e2e harness): scales the slab look's gain (createSlabLook's `scale`), so a spec can draw every slab
   * as dim as a dimmed one (SLAB_DIM) and check what the plate and outline alone show under it at Flat.
   */
  slabGainScale?: number
  /**
   * Test only (the e2e harness): the districts whose plate, slab outline and seams and proposed-colour ring are not
   * drawn, everything else as it is, their slabs' fill included, so a spec can tell what a district's plate and outline
   * put on screen from a shot of the same view without them (the fill it tells by slabGainScale 0). A hidden district's
   * slab is built and drawn in its pool as any other, so picking, its height, its signals and its box are as they were.
   * The option is test only and production never sets it.
   */
  hideDistricts?: readonly string[]
  /**
   * Test only (the e2e harness): the stars are placed from this seed (mulberry32) in place of Math.random, spread the
   * same way, so every load of a spec draws the same sky and shots from two loads differ only where the city does.
   * Production never sets it: its sky is Math.random's, a new one each load.
   */
  starSeed?: number
  /**
   * Test only (the e2e harness): records the camera each presented frame was drawn with (drawnCounts().shown), so a
   * shot can be told to be of a frame drawn with the camera it checks. Production never sets it: its frames copy no
   * matrix and update none for the record, and shown stays null.
   */
  recordShown?: boolean
}

/**
 * The camera a presented frame was drawn with, recorded as it was drawn: its number (`presented` then), where the camera
 * stood and looked, its transform (matrixWorld) and its projection, each matrix's 16 elements in column order. What an
 * e2e shot compares, so the pose it checks is the shot frame's, not the camera's after it. `since` is the first frame of
 * the run this one ends that were all drawn with these same two matrices, so a shot taken while frames go on being
 * presented can show the camera of every frame it may have caught.
 */
export interface PresentedFrame {
  presented: number
  since: number
  pos: [number, number, number]
  target: [number, number, number]
  view: number[]
  projection: number[]
}

/**
 * One step of a hand-gesture camera move (hand control): the camera turns about what it looks at by `yaw` and `pitch`
 * (radians), the look-at point slides by `panX` and `panY` (a share of the camera's distance, across and up the
 * screen), and the distance is multiplied by `dolly` (below 1 comes closer, above 1 goes back).
 */
export interface GestureMove { yaw: number; pitch: number; panX: number; panY: number; dolly: number }

export interface ThreeRenderer {
  readonly canvas: HTMLCanvasElement
  draw(model: SceneModel, text: SceneText, allEdgeLabels: boolean): void
  /**
   * The world drawn now in a new look, restyled in place (LOOK-A2.1): when `model` differs from the one drawn only in
   * its buildings' looks between solid, amber and fog, their rings and their heat (restylable), those buildings and
   * the slabs over them are recoloured and nothing else is made, dropped or moved, so a rise, a pulse or a framing
   * under way goes on. So is every line's name shown or put away (`allEdgeLabels`). Returns false,
   * having changed nothing, for any other difference: then draw it.
   */
  restyle(model: SceneModel, text: SceneText, allEdgeLabels: boolean): boolean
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
  /**
   * `name` may be a saved older name (`neon`); an unknown one is ignored. The colours drawn are always the named theme's
   * (THEMES), so a name and a theme that disagree cannot mix two palettes. `later`: the world drawn keeps its look, whole,
   * until the next draw, which wears the new one; what prepare builds until then is built in it.
   */
  setTheme(name: ThemeName | 'neon', theme: Theme, later?: boolean): void
  setFocus(focus: RenderFocus | null): void
  /** The selected building or line (its card is open), or null. */
  setSelected(id: string | null): void
  /** The signs over parts and lines in trouble, worst first. They stay through a draw; one whose part is not drawn is hidden. */
  setMarks(marks: readonly WorldMark[]): void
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
  /** Moves the camera by one hand-gesture step, within the same limits as a drag and the wheel; the hand has the camera from then on. */
  gestureMove(d: GestureMove): void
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
   * over open ground (no building along the ray) where a click surely picks the line (at the point,
   * at its float32 copy and half a pixel round it: LINE_POINT_RING), or null.
   */
  screenPoint(id: string): { x: number; y: number } | null
  /** Points of line `id` (client pixels) that are on screen with no building in front of them: where it can be seen. */
  linePoints(id: string): Array<{ x: number; y: number }>
  /**
   * How many process shells and conduits the last draw put up, and how many changes are still animating (as of
   * now: the changes run on the wall clock, so a count read between frames is not a frame old). `frames`: how many
   * frames have been drawn since the renderer was built (nothing is drawn while nothing changes). `software`: the
   * context is drawn in software (softwareRenderer), as read when it was made or last came back. `drawnCamera`: the
   * camera the last presented frame showed (null before the first), so a move is known drawn, not only made. `slabBlend`:
   * how the slab materials blend now (slabBlendOf), each way once, and `slabGain` the gain they draw with (the e2e Flat
   * check reads it to know a dimmed capture is dimmed). `boxes`: the floors and blocks drawn now as hologram boxes.
   * `districtBoxes`: at the districts tier, each district's box on screen (districtBoxes), in client pixels. `shown`: the
   * camera the last presented frame was drawn with, recorded with its number as it was drawn (null before the first, and
   * always null unless RendererOptions.recordShown, test only, is set).
   */
  drawnCounts(): { processShells: number; conduits: number; changing: number; tier: ZoomTier; drawCalls: number; triangles: number; buildings: number; districts: number; slabs: number; slabLooks: SlabSignals[]; slabBlend: SlabBlend[]; slabGain: number[]; boxes: number; districtBoxes: Array<{ id: string; box: Rect | null }>; frames: number; software: boolean; presented: number; contextLost: boolean; /** The programs of the frame to come are being used the first time (programsBuilt). */ readying?: boolean; drawnCamera: { pos: [number, number, number]; target: [number, number, number] } | null; perf: RendererPerf; shaderErrors: number; shown: PresentedFrame | null; arrival: 'running' | 'done' }
  /**
   * Reduced motion was switched on or off while the view is open. On: the looping motions stand still at once, and
   * a flight, a pulse or a change under way ends where it was going; the next flights land at once. Off: they move again.
   */
  setReducedMotion(reduced: boolean): void
  /** Draws the next frame though nothing changed (a capture of the canvas reads what was drawn last: an idle view drew it long ago). */
  requestFrame(): void
  /**
   * TEST ONLY (the world probe; no product path calls it): holds the looping motions and the opening turn where they
   * stand (true), as softwareLoopPace's hold does, and the camera with them, or lets them go on from there (false).
   * Holding stops their clock; it changes nothing drawn but the glide a stopped turn leaves (spent at once, as setPace's).
   */
  holdLoops(held: boolean): void
  /**
   * TEST ONLY: the looping motions' clock (seconds), the first dust point's height, the camera's turn (azimuth, radians),
   * the hold, and whether softwareLoopPace's own hold held them on the last frame drawn (`paced`, as that frame read it).
   */
  loopState(): LoopState
  /** TEST ONLY: the next frames are drawn with the tier's bloom (true) or without it (false); the composer's other passes run. */
  setBloom(on: boolean): void
  /**
   * TEST ONLY: the canvas's pixels the scene draws on, exactly (the painted check's mask, look spec §5.3 item 4): the scene
   * drawn as the last frame drew it, with no composer pass, over black and then over white, each read back; a pixel is
   * covered unless it read black, then white. The frame shown is drawn again after; nothing is counted or woken.
   */
  coverage(): Coverage
  /**
   * TEST ONLY: a line a hover picks by its reach alone (LINE_PICK_MIN_PX, OF-44), in the view drawn now: a client point
   * `near` it (0.9 of the floor from its drawn path) that only the floor picks it at, and one `far` (three times the
   * floor) that picks nothing, both on the canvas; `px`, near's distance from the path. Null when no line has both.
   */
  lineReach(): LineReach | null
  /** The four looping motions as they stand now (radians, or the pulse's level; all four hold still under reduced
   *  motion), and what the last draw put up: bloom, the star and dust points, the platforms and their lamps, each
   *  building's floor captions bottom to top, the orbs, the opened building and its gap, the camera flight, and how
   *  many line labels show. */
  motionState(): MotionState
  /**
   * For tests only, as motionState's restAt: the latest calls that could wake the loop, oldest first, and each rest
   * ended outside them ('unnamed'). The e2e rest check reads it to tell a wake it can name from one it cannot.
   */
  wakeNotes(): WakeNote[]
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
  /**
   * OF-24: a key was typed in a terminal beside the world (on), or the typing stopped (off). Held, the looping motions
   * stand where they are (as softwareLoopPace holds them), a change is drawn at most once every TYPING_FRAME_MS, and no
   * frame is counted (the quality ladder never steps down for the typing). Let go, they move on from where they stood.
   */
  setTypingHold(on: boolean): void
  /** The frame times alone, as drawnCounts().perf gives them, without the rest of its count (a cheap read for the readout). */
  perf(): RendererPerf
  /**
   * Draws at another quality tier (look spec §5) from the next frame, without building the city again: its pixel
   * ratio and budget, the composer (freed at Flat), the bloom's size and the dust. The frames after it are not counted.
   * A change that turns the glow on or off lands a little later (onTierLanded), its programs built meanwhile while the
   * map draws on as it was; perf().tier is the tier drawn.
   */
  setTier(tier: TierName): void
  /**
   * Turns the quality ladder on (the quality is Auto: it starts again at the context's starting rung) or off (a tier
   * the person chose: rung 0, the tier's own look). Its rung changes are drawn from the next frame, and counted.
   */
  setLadder(on: boolean): void
  /**
   * The world is working (a compile or an Ask under way) or done: while it works the projector disc's sweep turns,
   * at the tiers whose scan lines move and never under reduced motion (look spec §3.2, §7).
   */
  setWorking(on: boolean): void
  /** Starts a frame-time window for the e2e harness (look spec §6.1): the counted gaps from now on. */
  perfBegin(): void
  /** Ends the window perfBegin started, and gives its frame times (no frames when none was started). */
  perfEnd(): PerfWindow
  /**
   * Builds `next` off the scene, a slice at a time, while the world shown stays drawn and picked (DRAG-RESID option C),
   * compiles its shaders, then calls `ready`: the draw() of the same world after it swaps the built world in whole and
   * frees the old one. A newer prepare, prepare(null) and dispose drop a build under way (its ready never comes), a
   * theme change starts it over; the same world asked for again keeps it (ready at once when it is built).
   */
  prepare(next: { model: SceneModel; text: SceneText; allEdgeLabels: boolean } | null, ready?: () => void): void
  dispose(): void
}

// Rendering constants per theme that the plain theme data does not carry (prototype values), exported for the tests.
export interface Extras {
  fill: number; fillOpacity: number; fillGlow: number; ghost: number
  seal: number; amber: number; grid: number; gridOpacity: number; bloom: number; fogTint: number
}
export const EXTRAS: Readonly<Record<ThemeName, Readonly<Extras>>> = {
  holotable: { fill: 0x0b1220, fillOpacity: 0.88, fillGlow: 0.16, ghost: 0x93c5fd, seal: hexNumber(PALETTES.holotable.seal), amber: hexNumber(PALETTES.holotable.attention), grid: 0x1e3a5f, gridOpacity: 0.35, bloom: 0.6, fogTint: 0xcbd5e1 },
  blueprint: { fill: 0x0b2a4a, fillOpacity: 0.22, fillGlow: 0.06, ghost: 0xbfdbfe, seal: 0x99f6e4, amber: 0xfde68a, grid: 0x60a5fa, gridOpacity: 0.35, bloom: 0.43, fogTint: 0xe0f2fe },
  glass: { fill: 0xcbd5e1, fillOpacity: 0.32, fillGlow: 0.28, ghost: 0xbfdbfe, seal: 0x6ee7b7, amber: 0xfcd34d, grid: 0x374151, gridOpacity: 0.4, bloom: 0.29, fogTint: 0xf1f5f9 },
}

const STYLE_ID = 'lumopolis-world-style'
/**
 * The labels' look (look spec §3.6), in the system fonts of DISPLAY_FONT and MONO_FONT. The theme's colours come in as
 * custom properties on the label layer (paintLabels): --lw-ink the text, --lw-rule the cyan left rule, --lw-attn the
 * amber of a floor tag, --lw-plate a floor tag's opaque plate, and --lw-halo the text halo every label carries. Type is
 * 12 px at the least (15 px for a district), times the label scale --lw-s.
 */
const CSS = `
.lw-labels{position:absolute;top:0;left:0;z-index:0;pointer-events:none;--lw-s:1;--lw-halo:0 0 1px #000,0 0 2px #010409;--lw-ink:#d6f3ff;--lw-rule:#3fd0ff;--lw-attn:#ffae42;--lw-plate:#010409}
.lw-district{font:300 calc(15px * var(--lw-s)) ${DISPLAY_FONT};letter-spacing:.38em;text-transform:uppercase;text-shadow:var(--lw-halo),0 0 .8em currentColor;white-space:nowrap;text-align:center}
.lw-district span{display:block;font:calc(12px * var(--lw-s)) ${MONO_FONT};letter-spacing:.04em;text-transform:none;opacity:.8;text-shadow:var(--lw-halo)}
.lw-district.lw-on-solid{text-shadow:var(--lw-halo),0 0 2px rgba(0,0,0,.95),0 0 .3em rgba(0,0,0,.9),0 0 .7em rgba(0,0,0,.75),0 0 1.1em rgba(0,0,0,.5)}
.lw-bldg{font:calc(12px * var(--lw-s)) ${DISPLAY_FONT};color:var(--lw-ink);padding:.17em .6em;background:rgba(3,7,18,.65);border-left:1px solid var(--lw-rule);white-space:nowrap;text-shadow:var(--lw-halo)}
.lw-bldg.lw-orb{font-family:${MONO_FONT};background:none;border-left:0}
.lw-floor{font:calc(12px * var(--lw-s)) ${MONO_FONT};color:var(--lw-ink);padding:.08em .5em;background:var(--lw-plate);border-left:2px solid var(--lw-attn);white-space:nowrap;opacity:0;text-shadow:var(--lw-halo)}
.lw-floor b{font-weight:400;color:var(--lw-attn)}
.lw-floor i{font-style:normal;opacity:.7}
.lw-edge{font:calc(12px * var(--lw-s)) ${DISPLAY_FONT};padding:.17em .58em;border-radius:2px;background:linear-gradient(180deg,rgba(6,26,42,.92),rgba(2,10,18,.88));border:1px solid;white-space:nowrap;pointer-events:auto;cursor:pointer;text-shadow:var(--lw-halo)}
.lw-edge:hover{background:rgba(30,41,59,.95)}
.lw-mark{font:600 calc(12px * var(--lw-s)) ${DISPLAY_FONT};padding:.2em .6em;border-radius:3px;background:rgba(2,8,16,.94);color:#f4f8fc;border:1px solid;border-left-width:4px;white-space:nowrap;pointer-events:auto;cursor:pointer}
.lw-mark:hover{background:rgba(30,41,59,.97)}
.lw-mark b{font-weight:600;margin-right:.5em;opacity:.85}
.lw-labels.lw-glide>*{will-change:transform}
.lw-proc{font:calc(12px * var(--lw-s)) ${MONO_FONT};padding:.08em .58em;border-radius:2px;background:rgba(3,7,18,.8);border:1px dashed;white-space:nowrap;text-shadow:var(--lw-halo)}
`

const FLOOR_W = 5
export { BUFFER_SETTLE_MS } from './bufferFit'
/** A trouble beacon's half height: this share of its distance, so it reads from far out, between these world sizes. */
const MARK_SHARE = 0.014
const MARK_MIN = 0.7
const MARK_MAX = 4
/** A changed part's outline shell is this much larger than the building. */
export const OUTLINE_SCALE = 1.08
/** No table yet: the stage marks of a renderer with no world drawn (the dust and the tier's share; no disc is built). */
const NO_TABLE: Pick<SceneModel, 'districts' | 'orbs'> = { districts: [], orbs: [] }
/** A removed part's opacity pulse: between 0.15 and 0.45. */
const FADE_MID = 0.3
const FADE_AMP = 0.15
const ORB_R = 2.2
/** A framing on screen: what it frames, the neighbours kept in view, and the side it looks from. */
interface Framing { ids: string[]; around: string[] | undefined; from: THREE.Vector3 }
const v3 = (v: THREE.Vector3): RigVec => [v.x, v.y, v.z]

/** How far behind an edge pick tube (radius 0.8) a node hit may lie and still win the pick. */
const PICK_NODE_EPS = 1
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
/** How many triangles of a pick shape share one ball in a line close-up's test of what stands in front of an end (chunksOf). */
const PICK_CHUNK = 12
/**
 * What a line search charges a piece of its work, in units of a step (LOOK_UNITS, Round 13 LR13-1; one unit: a building
 * or orb tested, a line's point walked, a pick ball placed): a matrix worked out (a 4x4 product), a probe point
 * projected, an object a ray is cast at (its bounding tests), and each triangle of its pick shape the ray may test.
 */
const MATRIX_UNITS = 6
const PROBE_UNITS = 3
const RAY_UNITS = 8
const TRIANGLE_UNITS = 3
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
 * Where else a click on a line's screenPoint must pick the line, in pixels from the point: half a
 * pixel round it. A click reaches the page as float32 (Chromium), and a hand is never exact: a point
 * a hair from a line crossing this one (WVTREE: 1e-5 px) gave the crossing line's card instead.
 */
const LINE_POINT_RING: ReadonlyArray<readonly [number, number]> = [[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]]
/**
 * The camera's vertical field of view (degrees) over the view's own height. With a bottom reserve the
 * camera's picture is taller than the view (stretchFov), at the same scale.
 */
const BASE_FOV = 55
/** What an overview fit reads of a view: its fit's width-to-height and vertical field, its height and whether it was portrait. */
interface Lens { aspect: number; fov: number; height: number; wasPortrait: boolean }
/**
 * How far the camera stands from the city at the overview of a prototype-sized world (about ten
 * buildings). A bigger world puts the camera further out; the line widths, packet sizes and zoom
 * limit scale from this so a big repository reads like the prototype.
 */
const PROTO_OVERVIEW = 120
/**
 * The view a world's scale is fitted in (OF-44, LEAD option B): 800 by 600 with no panels, at BASE_FOV, landscape. The
 * scale comes from the world only, so the same world has the same lines and packets whatever pane it is drawn in and
 * whatever resizes came before; at this view the widths are the ones a fit in the view itself gave.
 */
const SCALE_LENS: Lens = { aspect: 800 / 600, fov: BASE_FOV, height: 600, wasPortrait: false }
/** Room round the city at the overview: the whole city fills the picture with a tenth to spare. */
const OVERVIEW_MARGIN = 1.1
/** The camera's far plane for a world of ordinary size; a bigger overview pushes it out (fitOverview). */
const CAMERA_FAR = 3000
/** The near plane is at least this share of the far one, so the depth buffer keeps its precision as the far plane moves out. */
const NEAR_PER_FAR = 1 / 30000
/** The starfield's shell: its inner and outer radius at scale 1. */
const STAR_INNER = 500
const STAR_OUTER = 1400
/** mulberry32: a small known PRNG, uniform in [0, 1) (the stars under RendererOptions.starSeed). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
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
/** The dashed ribbon's resting gain (the dashed lines' old opacity), pulsed in animate; where the pulse head ends (its tail run out). */
const DASHED_GAIN = 0.85
const PULSE_END = 1.25
const MIN_BLOOM = 0.5
/** The bloom's radius and threshold (look spec §3.3): only the hologram's brightest lines and roofs bloom, tightly. */
const BLOOM_RADIUS = 0.5
const BLOOM_THRESHOLD = 0.3
/** The tone mapping's exposure, under 1 so the additive slabs of a busy, selected tower stay off white (look spec §3.3). */
const EXPOSURE = 0.95
/** The most line labels a hovered building shows at once, and a selection; none overlaps another. */
const HOVER_EDGE_LABELS = 6
const FOCUS_EDGE_LABELS = 10
/**
 * The hovered or selected line's own label keeps off the line (LINE_AVOID_STEPS points along it, each LINE_AVOID_PX
 * either side, on screen): in a short line's close-up its tag sat over the whole of it, and the line was hidden.
 */
const LINE_AVOID_STEPS = 20
const LINE_AVOID_PX = 3

type LabelKind = 'district' | 'bldg' | 'floor' | 'proc'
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
  /**
   * The framing is at rest: no flight, re-aim or search under way (a slice or a settle's check still to come), the names
   * placed, no change (rise, pulse, fade) running, and a frame presented since that found it so, with nothing asking for
   * a frame after it (a glide, a resize, a new world, a hover). It is that frame's number (frames), kept for as long as
   * the rest lasts, so a rest ended and begun again between two looks reads as another; null while it is not at rest.
   * The looping motions (rings, packets, fog, the opening turn) never count: they are drawn on, at rest. Read from the
   * renderer's own state, never from a timer (Round 15). For tests only: no product code reads it (a static test holds
   * that), so the rest check is a test's window on the renderer and never steers what it draws.
   */
  framedAt: number | null
  /**
   * While the framing is not at rest, what holds it off, first that applies: a flight (`flight`), a search or check
   * (`looking`), a resize's settle still to come (`settle`), a change running (`changes`), the arrival running
   * (`arrival`, RendererOptions.arrival), the names still finding their
   * places (`names`: the last frame moved them), or a frame still to come (`frame`: one is asked for, or the last was
   * moving for another reason, a glide or an ease). Null at rest. For tests only, as framedAt: a settle that never comes
   * names its cause.
   */
  restHeld: RestHeld | null
  /**
   * The rest as the last frame drawn left it, before framedAt's check: the frame that found the framing quiet, null
   * from whatever asked for a frame since (wake). For tests only, as framedAt: every start of a flight, a search or
   * check, a settle or a change sets it to null in its own task (r14's start sites), which is why framedAt's check
   * adds nothing.
   */
  restAt: number | null
  /** How far the disc's cyan arcs have turned (radians), how far the working sweep has (turns), and how far the dust has risen. */
  discAngle: number; sweep: number; dustDrift: number
  /** The lines each ribbon draws (look spec §3.2), and the pulse head's line and how far along it the head is (past 1, its tail runs out). */
  ribbons: { solid: string[]; dashed: string[] }
  /** How many ribbon meshes are drawn: one per ribbon that holds a line, so never more than two, however many lines. */
  ribbonDraws: number
  pulseHead: { edge: string; t: number } | null
  /** What each ribbon (solid, then dashed) shows of the head: its slot there (-1 for none) and how far along: the head as it is drawn, which a pulse the world's last draw left on a dropped ribbon is not (a test hook). Empty before the first draw. */
  heads: { slot: number; t: number }[]
}
export type RestHeld = 'flight' | 'looking' | 'settle' | 'changes' | 'arrival' | 'names' | 'frame'
/**
 * One call that could wake the loop (ThreeRenderer.wakeNotes): its name (an API call; 'unnamed' for a rest ended by
 * anything else: a hand on the controls, a timer, a frame that moved), the frame number when it returned, whether it
 * changed anything the picture shows, and whether it ended a rest (restAt set before it, null after). 'probe': a held
 * loop's probe frame (probeNow), noted as it is drawn with that frame's own number, nothing changed and no rest ended.
 */
export interface WakeNote { what: string; frame: number; changed: boolean; ended: boolean }
/** How many wake notes are kept (the latest). */
const WAKE_NOTES_KEPT = 500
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
/**
 * One of the two merged ribbons every line is drawn by (look spec §3.2): its mesh, its geometry on the roofs and on
 * the slabs (applyTier swaps them), its uniforms, the lines in its slots (their index in lineRecs) and the per-vertex
 * state its two geometries share, written on a focus with nothing built again.
 */
interface RibbonRec { mesh: THREE.Mesh; tall: THREE.BufferGeometry; low: THREE.BufferGeometry; u: RibbonUniforms; lines: number[]; state: THREE.BufferAttribute }
/** A part of a building that may be drawn in a batch: a floor's box and seams, or its block's box and outline. */
interface BatchPart { mesh: THREE.Mesh; line: THREE.LineSegments; node: NodeRec; kind: PartKind; depth: number }
/** What a floor or block carries for the slab shader (buildBuilding): its district's hue, heat, look, resting glow and the floors above it. */
interface SlabData { hue: THREE.Color; heat: number; name: Look; look: number; glow: number; stack: number }
/** A line's course for one set of end heights: on the roofs, or on the district slabs (the districts tier). */
interface EdgeShape { curve: THREE.QuadraticBezierCurve3; path: THREE.Vector3[]; pickGeo: THREE.BufferGeometry; label: THREE.Vector3 }
interface EdgeRec {
  id: string; curve: THREE.QuadraticBezierCurve3; packetMats: THREE.Material[]
  /** Its course on the roofs and on the slabs (applyTier swaps them). */
  tall: EdgeShape; low: EdgeShape
  /** Whether the dashed ribbon draws it, its slot in its ribbon, and the state the ribbon draws it in (RIBBON_STATE). */
  dashed: boolean; slot: number; state: number
  packets: Packet[]; pick: THREE.Mesh; label: CSS2DObject; focus: boolean
  /** The label's length in characters, for its size on screen (declutter). */
  chars: number
  /** Points along the drawn line, and how near a ray must pass to touch it (pick). */
  path: THREE.Vector3[]; reach: number
}

const hex = (c: number | string): string => '#' + new THREE.Color(c).getHexString()
const posKey = (p: Vec3): string => `${p[0]},${p[1]},${p[2]}`
/** How near its rest a moving floor must come before its batch stops being refilled every frame. */
const EASED = 1e-3
/**
 * Frames drawn after the last thing moved, before the loop sleeps until the next change: a label measured or moved
 * on one frame settles on the next (placeLabels keeps the ones shown), and the batches refill once a change ends.
 */
/**
 * OF-24: while a person types in a terminal beside the open world (typingHold.ts), the world draws a change at most
 * once every TYPING_FRAME_MS (10 frames a second), so the page's thread is free for the typed keys.
 */
export const TYPING_FRAME_MS = 100
export const SETTLE_FRAMES = 6
/** A counted frame gap over this missed a 60 Hz frame (1.5 times its 16.7 ms): a dropped frame (look spec §6.1). */
export const DROPPED_FRAME_MS = 25
/** Frames not counted after a wake, a resize, a tier change or a restore (look spec §5.1). */
const SAMPLER_SKIP_FRAMES = 5
/** The frame times drawnCounts reports (look spec §6.1); createWorldViewer adds whether the tier is chosen for you. */
/**
 * A frame of a perf window that used something for the first time (perfEnd): a shader program three built for it, or a
 * texture it sent to the GPU. Each is work the frame did on top of drawing, and drawn in software a program costs from
 * 100 ms to over a second. `programs` names each built one by its material's type and the head of three's key for it
 * (the shader's own id for a ShaderMaterial, whose look key, the tail, follows), and its material's name when it has one.
 */
export interface FirstUse { frame: number; renderMs: number; programs: string[]; textures: number }
/**
 * Shader programs three let go between two frames of a perf window (its last material using them disposed), listed
 * against the frame drawn next, named as FirstUse names them: one drawn again later is built again, a first use again.
 */
export interface ProgramRelease { frame: number; programs: string[] }
/** How often a tier change (setTier) or a frame (programsBuilt) looks whether its programs are built. */
const TIER_POLL_MS = 50
/** The longest a frame waits for its programs to be built: the first must come before the viewer's FIRST_FRAME_MS_HW is up. */
const PROGRAMS_WAIT_MS = 3000
/** The longest a tier change waits with none of its programs built or used: the map draws on meanwhile, but a computer that needs a lesser tier gets it. */
const TIER_WAIT_MS = 10_000
/** A frame that takes longer to draw is logged. */
const SLOW_FRAME_MS = 1000
/** A shader program three holds (renderer.info.programs). */
interface HeldProgram { type: string; name: string; cacheKey: string; isReady(): boolean; getUniforms(): unknown }
/** The longest programs are used the first time in one go (the one under way is finished). */
const FIRST_USE_SLICE_MS = 10
/** A held program's name in a perf window: its material's type, the head of three's key, a ShaderMaterial's look key, the material's name. */
function programName(p: HeldProgram): string {
  const key = p.cacheKey.split(',')
  const own = p.type === 'ShaderMaterial' ? `:${key[key.length - 1]}` : ''
  return `${p.type}:${key[0]}${own}${p.name ? `/${p.name}` : ''}`
}
/**
 * What the worst gap of a perf window was spent on: the frame before it (drawFrame), of that its render and the
 * materials freed after it (retiredMats); the renderer's own calls between the two frames (draw, restyle and the rest,
 * by `named`); and the rest (the page's other work, a staged build's slices, the wait for the next frame).
 */
export interface WorstParts { frameMs: number; renderMs: number; freeMs: number; callsMs: number; restMs: number }
/**
 * One counted frame of a perf window, split as WorstParts splits the worst (OF-35, LEAD 12-11: every frame's split, so
 * the p95 frames are explained, not only the worst): [gapMs, frameMs, renderMs, freeMs, callsMs, restMs], to 0.1 ms.
 */
export type FramePartsRow = [number, number, number, number, number, number]
/**
 * A perf window's frame times, its first uses and program releases, the frame its worst gap led into (null with no
 * frames) and what that gap was spent on; every counted frame's split in order (frameParts), and the mean split of the
 * frames at or over the window's p95 (p95Parts, `frames` of them; null with no frames).
 */
export interface PerfWindow extends FrameStats {
  firstUses: FirstUse[]; releases: ProgramRelease[]; worstFrame: number | null; worstParts: WorstParts | null
  frameParts: FramePartsRow[]; p95Parts: (WorstParts & { frames: number }) | null
  /**
   * Each rung switch in the window (test-only measure, LEAD 12-11): `row` is the count of frameParts rows before it, so
   * frameParts[row] is the gap that holds the first frame drawn at the new rung; `ms` the switch's own cost (the buffer
   * resized), and the drawing buffer it made.
   */
  rungChanges: RungChange[]
}
export interface RungChange { row: number; rung: Rung; ms: number; width: number; height: number }

/** The window's frames at or over its p95 gap, their parts' mean (PerfWindow.p95Parts), to 0.1 ms. */
export function p95PartsOf(rows: readonly FramePartsRow[], p95: number): (WorstParts & { frames: number }) | null {
  const slow = rows.filter((r) => r[0] >= p95)
  if (slow.length === 0) return null
  const mean = (k: number): number => Math.round((slow.reduce((t, r) => t + r[k], 0) / slow.length) * 10) / 10
  return { frames: slow.length, frameMs: mean(1), renderMs: mean(2), freeMs: mean(3), callsMs: mean(4), restMs: mean(5) }
}
export interface RendererPerf extends FrameStats {
  tier: TierName
  /** The quality ladder's rung (OF-35): 0, the tier's own look, with the ladder off. */
  rung: Rung
  drops: number
  firstFrameMs: number | null
  resizeWorstMs: number
  /** The resizes timed in the same time: each one is named on the page's timeline too, inside a frame-time window (RESIZE_MEASURE). */
  resizeCount: number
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

/**
 * A world built off the scene (prepare, DRAG-RESID option C) is built a slice at a time, each within STAGE_SLICE_MS of
 * the thread and STAGE_UNITS units of work, its next slice in a task of its own. A unit: the fit, a district, an orb, the
 * slabs, the last step, or a building's block (and one more for each floor); a line is STAGE_CONDUIT_UNITS (its tube is
 * the build's dearest part: 593 of 916 ms in the DIAG trace). A slice always takes one step, however big.
 */
const STAGE_SLICE_MS = LOOK_SLICE_MS
const STAGE_UNITS = 200
const STAGE_CONDUIT_UNITS = 4
/** How long a built world waits for its shaders before it is ready all the same (a lost context never links them), and how often it looks. */
const STAGE_COMPILE_WAIT_MS = 2000
const STAGE_COMPILE_LOOK_MS = 10
/** How long, in all, a world's build gives way to what the GPU's process is still doing (stageHeld). */
const STAGE_GPU_WAIT_MS = 5000

function trackBase<M extends THREE.Material>(m: M): M {
  m.userData.base = m.opacity
  m.userData.f = 1
  m.userData.depth = m.depthWrite
  return m
}

/** What loopState reports (TEST ONLY, the painted check's loop hold). */
export interface LoopState { loopTime: number; dustY: number; turnAngle: number; held: boolean; paced: boolean }

/**
 * TEST ONLY (coverage()): the canvas's pixels the scene draws on. `css`: its CSS size, `buffer`: its drawing buffer's;
 * `bits`: base64 of one bit a buffer pixel, pixel i = y * buffer[0] + x (y from the top) at bit (i & 7) of byte (i >> 3),
 * 1 covered (coverageBits).
 */
export interface Coverage { css: [number, number]; buffer: [number, number]; bits: string }

/**
 * coverage()'s bits from the two read-backs of a `w` x `h` buffer (RGBA, rows from the bottom, as readPixels gives them):
 * the scene over black and over white. A pixel is free only where it read exactly black over black and exactly white over
 * white: anything drawn there, however faint, changes one of the two, so a doubt is covered (never read as background).
 */
export function coverageBits(black: Uint8Array, white: Uint8Array, w: number, h: number): string {
  if (black.length !== w * h * 4 || white.length !== w * h * 4) throw new Error(`coverage of a ${w}x${h} buffer needs ${w * h * 4} bytes a read`)
  const bytes = new Uint8Array(Math.ceil((w * h) / 8))
  for (let y = 0; y < h; y++) {
    const row = (h - 1 - y) * w
    for (let x = 0; x < w; x++) {
      const j = (row + x) * 4
      const free = black[j] === 0 && black[j + 1] === 0 && black[j + 2] === 0 && white[j] === 255 && white[j + 1] === 255 && white[j + 2] === 255
      if (free) continue
      const i = y * w + x
      bytes[i >> 3] |= 1 << (i & 7)
    }
  }
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** TEST ONLY (lineReach()): a line, a client point near it that only the floor picks it at, one far from it, and how near. */
export interface LineReach { id: string; near: { x: number; y: number }; far: { x: number; y: number }; px: number }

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
  /**
   * TEST ONLY (holdLoops, the world probe): the looping motions held where they stand, the opening turn and the camera
   * with them, as softwareLoopPace's hold holds them, so a capture is taken at one loop phase. It draws nothing else.
   */
  let heldByTest = false
  /** TEST ONLY (setBloom, the world probe): the frames are drawn without the composer's bloom. */
  let bloomOff = false
  /** TEST ONLY (loopState's `paced`): softwareLoopPace's hold as the last frame drawn read it. */
  let framePaced = false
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
  const size = (): [number, number] => [Math.max(1, host.clientWidth), Math.max(1, host.clientHeight)]
  /**
   * The host shows nothing: 1 by 1 or less (display none, on the host or a pane round it, lays it out at 0 by 0, so its
   * size says so), or hidden by visibility, its size kept (the world's host is hidden so while the flat map shows,
   * WorldView). A hidden host's buffer is not fitted by a settle and its look is never checked (Round 11, R11-4).
   */
  const hidden = (): boolean => host.clientWidth <= 1 || host.clientHeight <= 1 || getComputedStyle(host).visibility === 'hidden'
  let [width, height] = size()

  // No multisampling, at either tier. At high quality the city is drawn into the glow chain's render targets, which
  // three's EffectComposer makes without samples, and only the output pass's full-screen copy reaches the canvas:
  // a multisampled canvas smoothed no edge of the city, yet it held four samples a pixel and was resolved every
  // frame. Drawn in software that is the CPU's work, and with the rest of a frame it took the GPU process past
  // Chromium's GPU watchdog at 4K and 5K (two such ends leave the map in 2D for good).
  const renderer = new THREE.WebGLRenderer({ antialias: false })
  /** The shader programs that failed to link (counted in test mode only: countShaderErrors). */
  let shaderErrors = 0
  // three asks for three error logs a program unless told not to, and the window stands still until the GPU's process
  // has answered each: only where they are counted.
  renderer.debug.checkShaderErrors = opts.countShaderErrors === true
  if (opts.countShaderErrors) {
    renderer.debug.onShaderError = (gl, program) => {
      shaderErrors++
      console.error('[world] a shader program did not link:', gl.getProgramInfoLog(program))
    }
  }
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
   * when it was put in, whether it timed something other than that frame (fenceSlept: the loop slept since, so its
   * wait is the sleep's, or a settled buffer fit put it in), and the looping motions' pace (softwareLoopPace of the
   * frames' costs: the time they wait from one frame to the next, and whether they are held). A context with no fences
   * (WebGL 1) keeps LOOP_PACE. A settled buffer fit puts one in too, so the frame after it waits for the GPU to finish
   * the new buffer rather than blocking the page on it (that frame is a change's, drawn once the fence signals, and its
   * own fence sets the pace again: the fit's timed the fit, not a frame, and sets nothing).
   */
  let fence: WebGLSync | null = null
  /** When the fence was put in (performance.now). */
  let fencedAt = 0
  let fenceSlept = false
  let pace = LOOP_PACE
  /** What the last frame whose fence was read took the GPU (ms): the held view's probes keep to its share (softwareProbeGap). */
  let lastCost = 0
  /**
   * Held and idle, the probe (LEAD 2026-12-10: the hold was a latch): its timer, and where it is. 'draw': its frame is
   * asked for, drawn although the motions are held and nothing changed; 'read': drawn, the next frame reads its fence,
   * which sets the pace as any frame's does (SOFTWARE_LOOP_RESUME_MS or less lets the motions go). Still held, the loop
   * sleeps again and the next probe is armed.
   */
  let probeTimer: ReturnType<typeof setTimeout> | null = null
  let probe: 'none' | 'draw' | 'read' = 'none'
  /**
   * Drawn in software, the page's keys come first (LEAD 2026-12-10, T20-FIX3: the echo of keys typed in a terminal
   * beside the view waited on the world's frames, typing p95 65.5 ms over a 50 ms bar): when the last key typed outside
   * the view was (performance.now), whether a frame was held back for it (yielded), and the timer that lets the loop go
   * on TYPING_YIELD_MS after the last key. A key in the view itself is the view's own, and yields nothing.
   */
  let typedAt = -Infinity
  let yielded = false
  let yieldTimer: ReturnType<typeof setTimeout> | null = null
  const onTyped = (e: KeyboardEvent): void => {
    if (!software || disposed) return
    if (e.target instanceof Node && host.contains(e.target)) return
    typedAt = performance.now()
  }
  window.addEventListener('keydown', onTyped, true)
  undo.push(() => { window.removeEventListener('keydown', onTyped, true) })
  let typing = false // OF-24: setTypingHold
  /** The looping motions are held: drawn in software too dear (pace), a person typing beside the world, or a test's hold. */
  const held = (): boolean => pace.held || heldByTest || typing
  /** The context, with its WebGL 2 fences where it has them. */
  const fences = (): WebGL2RenderingContext => renderer.getContext() as WebGL2RenderingContext
  /** Forgets the fence (deleted while the context is there to delete it). */
  const dropFence = (deleted: boolean): void => {
    if (fence && deleted) fences().deleteSync(fence)
    fence = null
    fenceSlept = false
  }
  /** A fence after the frame just drawn (or the buffer just fitted), in place of the last one. */
  const putFence = (): void => {
    const gl = fences()
    if (typeof gl.fenceSync !== 'function') return
    dropFence(true)
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    fencedAt = performance.now()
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
  /** The quality ladder while it is on (opts.ladder, setLadder), and the rung drawn: the share of the ratio, the names, the fog. */
  let ladder: Ladder | null = opts.ladder === true ? createLadder(startRung(software)) : null
  let rung: Rung = ladder ? ladder.rung() : 0
  /**
   * The scale a drawing buffer the browser shrank brought the ratio down by (fitShrunk steps it 0.75 at a time). Each
   * later fit sets it again from the pixels the browser gave that shrunk buffer (budgetPixels): the largest scale whose
   * buffer is no bigger, and 1 once the whole ratio fits (a smaller view), so the map gets its sharpness back.
   */
  let shrinkScale = 1
  /** The pixels the browser gave the last drawing buffer it shrank: what it can allocate (null: none shrunk yet). */
  let budgetPixels: number | null = null
  /** The tier's ratio, the rung's share of it, never under RUNG_FLOOR_PIXELS in the buffer (rungPixelRatio). */
  const fullRatio = (): number => rungPixelRatio(tierPixelRatio(look, window.devicePixelRatio || 1, width, height, bufferCap, software), rung, width, height)
  const pixelRatio = (): number => fullRatio() * shrinkScale
  /** The size and pixel ratio the drawing buffer has now (fitBuffer). */
  const shown = { width, height, ratio: pixelRatio() }
  renderer.setPixelRatio(shown.ratio)
  renderer.setSize(width, height)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = EXPOSURE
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
    if (stage) stage.fence = null
    cancelAnimationFrame(raf)
    raf = 0
    dropProbe()
    rig.land()
    stopPulses()
    movePose(() => changes.stop()) // a part rising stands at its full height
    endArrival() // and the world stands arrived: the restore draws it whole
    opts.onContextLost?.()
  }
  /** The context came back with nothing on it: the last world drawn is built again, by the host or here. */
  const onContextRestored = (): void => {
    lost = false
    // A build under way holds programs of the context that is gone: used, they throw, and it would never be ready.
    if (stage && !stage.done) {
      const { model, text, all, ready } = stage
      dropStage()
      startStage(model, text, all, ready)
    }
    pictured = false
    programsDue = true
    bufferCap = readCap()
    software = readSoftware()
    if (ladder) {
      ladder.reset(startRung(software)) // it may come back on another GPU, or in software
      rung = ladder.rung()
    }
    setPace(LOOP_PACE)
    shrinkScale = 1
    budgetPixels = null
    fitBuffer()
    if (opts.onContextRestored?.() !== true && lastModel && lastText) draw(lastModel, lastText, allLabels)
    wake()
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
  /**
   * The theme's colours on the label layer (CSS): every label's text halo (look spec §3.6: a 1px black edge, then 2px
   * of the background, so ink keeps 4.5:1 on a lit slab), the ink, the cyan rule, the amber and a floor tag's plate.
   */
  const paintLabels = (name: ThemeName): void => {
    const p = PALETTES[name]
    const style = labelRenderer.domElement.style
    style.setProperty('--lw-halo', labelHalo(p))
    style.setProperty('--lw-ink', p.ink)
    style.setProperty('--lw-rule', p.holo)
    style.setProperty('--lw-attn', p.attention)
    style.setProperty('--lw-plate', p.background)
  }
  paintLabels(DEFAULT_THEME)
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
      controls.update() // a camera moved is tiered by the controls' change (onControlChange)
      poseSet()
    },
    // A drag's glide (OrbitControls damping) is spent at once, where the camera is now (spendGlide), and the camera
    // stands where the rig put it.
    halt: () => {
      spendGlide()
      poseSet()
    },
    onMode: () => {
      // Off a framing (a hand or keys took the camera, the overview, a flight to a pose, the card closed), a line's
      // search under way is dropped: it never lands, glides or keeps a look.
      if (rig.mode() !== 'framing') dropLook()
      applyView(false)
    },
    now: () => performance.now(),
    // No frame comes while paused or with the context lost: a flight then lands at once, as under reduced motion.
    get reduced() { return reduced || paused || lost },
  })
  /**
   * Where the rig, or the frame loop's own controls update, last put the camera (Round 13, LR13-3): its position and
   * target, null before the first. A camera found anywhere else (ownerCheck, compared exactly) was moved by something
   * else, a wheel or a hand below the controls' change threshold, and the hand owns it.
   */
  let setPose: number[] | null = null
  function poseSet(): void {
    setPose = [camera.position.x, camera.position.y, camera.position.z, controls.target.x, controls.target.y, controls.target.z]
  }
  /** Whether the camera moved from where the frame loop last found it moving (viewMath's stillWatch, poseMoved). */
  const cameraMoved = stillWatch()
  /** The camera's pose just before the frame loop's own controls update: the glide is counted from it (drawFrame). */
  const loopFrom: CameraPose = { pos: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, turn: { x: 0, y: 0, z: 0, w: 1 }, zoom: 1 }
  /** A camera moved since it was last put (setPose) is the hand's: the rig's flight and framing end there (taken). */
  function ownerCheck(): void {
    const p = setPose
    if (!p) return
    if (p[0] === camera.position.x && p[1] === camera.position.y && p[2] === camera.position.z && p[3] === controls.target.x && p[4] === controls.target.y && p[5] === controls.target.z) return
    setPose = null
    rig.taken()
  }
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
  const overviewSide = new THREE.Vector3() // the overview fit's across-the-picture direction, made once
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
  /** Ends the slow opening turn for good (a hand, a key or a flight took the camera). */
  const endTurn = (): void => {
    turnEnded = true
    controls.autoRotate = false
  }
  /** Whether the slow opening turn runs: not under reduced motion, once ended, or while the looping motions are held. */
  function turns(): boolean {
    return !reduced && !turnEnded && !held()
  }
  /**
   * The looping motions' pace drawn in software (softwareLoopPace). Held, they stand where they are, the opening turn
   * with them, and only changes are drawn; let go, they move on from there.
   */
  function setPace(p: LoopPace): void {
    pace = p
    holdChanged()
  }
  /** The hold (held()) may have changed: the opening turn follows it. */
  function holdChanged(): void {
    const turning = controls.autoRotate
    controls.autoRotate = turns()
    if (!turning || controls.autoRotate) return
    turnStopped()
  }
  /** A hold (setPace's, or holdLoops') stopped the opening turn: what is left of its glide is spent now. */
  function turnStopped(): void {
    // The hold stopped the opening turn. OrbitControls keeps what is left of its glide (damping), and the next
    // change's frame, seconds later, would spend all of it, the camera jumping with the change: it is spent now, at
    // once (less than one dear frame's step of the turn), and quietly (drawing it out would take frames the hold is
    // there to save). With nothing else to draw, one frame shows where the turn stopped; a change's frames show it
    // anyway, and keep their settle frames.
    // The frame that shows it finds the camera still (stillWatch keyed where it stopped): the step spent is the turn's,
    // not a move of its own, so it brings no settle frames.
    // No poseSet here, on purpose: it would be an equivalent mutant. All poseSet could change is whether ownerCheck
    // calls the rig's taken (takeOver: stop(), then setMode('free') if not free). The turn was running, so it never
    // ended (endTurn), so no flight was ever made (every flight ends it) and the rig is still in its first mode, free,
    // with nothing to stop: taken changes nothing, and no test could tell the two apart.
    spendGlideQuietly()
    cameraMoved({ pos: camera.position, target: controls.target, turn: camera.quaternion, zoom: camera.zoom })
    if (loopOnly && !changed) {
      changed = true
      idleLeft = 1
    }
  }
  /**
   * A glide (OrbitControls damping) spent at once, where the camera is now. Damping is off only for this update, and on
   * again however it ends: the frame loop reads the glide's share with damping on (drawFrame), and nothing of the loop
   * runs inside this call (it draws only from its requestAnimationFrame callback).
   */
  function spendGlide(): void {
    controls.enableDamping = false
    try {
      controls.update()
    } finally {
      controls.enableDamping = true
    }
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
  /** The frame loop's own controls update is under way (drawFrame): its change wakes nothing, the loop finds the camera's motion itself (cameraMoved). */
  let loopUpdate = false
  // Each wakes the loop: the hand moves the camera, and the glide after it (damping) is drawn to its end. The change
  // the loop's own update fires does not: OrbitControls fires it at a camera standing still (viewMath's POSE_STILL), and a wake
  // inside a frame asks for the next one, so the loop never slept; the loop draws the glide while cameraMoved finds it.
  // A camera moved between frames (by the hand, the wheel, or the rig's put: an instant flight, a flight landed, the
  // overview after a resize) is tiered at once: a pick before the next frame picks what the camera there shows
  // (world-hang :127); the scene is laid out for that tier by the next frame (retier's walk). In a frame, the frame's
  // own retier does both.
  const onControlStart = (): void => { handHeld = true; endTurn(); rig.press(); wake() }
  const onControlChange = (): void => {
    rig.move()
    if (!drawing) retier(false)
    if (!loopUpdate) wake()
  }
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
  const onHandDown = (e: PointerEvent): void => {
    handAt = { x: e.clientX, y: e.clientY }
    endArrival() // a click during the arrival finishes it, and goes on to pick what it is on (it stands in place)
  }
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
  /**
   * A hand-gesture step (hand control), done as the wheel is: between the controls' start and end, so the hand has the
   * camera (the opening turn ends, the rig lets go of its flight) and the loop wakes. The turn and the distance keep
   * the controls' limits, and the look-at point stays within reach of the overview's.
   */
  const gestureMove = (d: GestureMove): void => {
    controls.dispatchEvent({ type: 'start' })
    const off = camera.position.clone().sub(controls.target)
    const sph = new THREE.Spherical().setFromVector3(off)
    sph.theta -= d.yaw
    sph.phi = clamp(sph.phi + d.pitch, 0.05, controls.maxPolarAngle)
    sph.radius = clamp(sph.radius * d.dolly, controls.minDistance, controls.maxDistance)
    off.setFromSpherical(sph)
    const across = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).multiplyScalar(-d.panX * sph.radius)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).multiplyScalar(d.panY * sph.radius)
    const from = controls.target.clone().add(across).add(up).sub(overviewTarget).clampLength(0, controls.maxDistance)
    controls.target.copy(overviewTarget).add(from)
    camera.position.copy(controls.target).add(off)
    controls.update()
    controls.dispatchEvent({ type: 'end' })
  }
  host.addEventListener('wheel', onWheel, { capture: true, passive: false })
  undo.push(() => { host.removeEventListener('wheel', onWheel, { capture: true }) })

  // The composer (bloom and grade), at the tiers that draw one (TIER_LOOK): built at the first of them, and put by at one
  // without (restComposer).
  let composer: EffectComposer | null = null
  let renderPass: RenderPass | null = null
  let bloom: UnrealBloomPass | null = null
  let outputPass: OutputPass | null = null
  /** The grade (the vignette, and grain at High): the last pass, on the finished picture, as the spike draws it. */
  let grade: ShaderPass | null = null
  /** The bloom's strength for the city drawn (a busy city glows less): kept, so a composer built later has it. */
  let bloomStrength = EXTRAS[DEFAULT_THEME].bloom
  /** The composer put by at a tier without one, its targets freed: null while it draws, or before it is built. */
  let rested: { composer: EffectComposer; renderPass: RenderPass; bloom: UnrealBloomPass; outputPass: OutputPass; grade: ShaderPass } | null = null
  const buildComposer = (): void => {
    if (rested) {
      // The one put by, brought up to what changed meanwhile; its size, the caller's fitBuffer gives it.
      ;({ composer, renderPass, bloom, outputPass, grade } = rested)
      rested = null
      composer.setPixelRatio(renderer.getPixelRatio())
      bloom.strength = bloomStrength
      bloom.enabled = !bloomOff
      return
    }
    composer = new EffectComposer(renderer)
    renderPass = new RenderPass(scene, camera)
    composer.addPass(renderPass)
    const b = new UnrealBloomPass(new THREE.Vector2(width, height), bloomStrength, BLOOM_RADIUS, BLOOM_THRESHOLD)
    b.enabled = !bloomOff // TEST ONLY: setBloom(false) holds for a composer built later
    // At Low the bloom takes half the buffer's size (a quarter of its pixels, as tierBudget's targetsPixels counts
    // them): the composer gives each pass the buffer's size, when it is added and on every resize.
    const fullSize = b.setSize.bind(b)
    b.setSize = (w: number, h: number): void => {
      const half = TIER_LOOK[look].bloom === 'half'
      fullSize(half ? Math.round(w / 2) : w, half ? Math.round(h / 2) : h)
    }
    bloom = b
    composer.addPass(b)
    outputPass = new OutputPass()
    composer.addPass(outputPass)
    // After OutputPass, as the spike draws it: look spec §3.3's departure note (grain in linear light lifts black).
    grade = new ShaderPass({ uniforms: { ...gradeUniforms(look) }, vertexShader: GRADE_VERT, fragmentShader: GRADE_FRAG })
    composer.addPass(grade)
  }
  /**
   * Puts the composer by (a tier without one): its render targets, nearly all of its memory, are freed (three makes them
   * again at their next use), and its passes are kept, for they hold the nine programs of the glow. Freed with them,
   * the programs were built again at each return to High or Low, and the window waited for them: up to 5 s with every
   * processor busy (the everything-at-once freeze test, Linux).
   */
  const restComposer = (): void => {
    if (!composer || !renderPass || !bloom || !outputPass || !grade) return
    composer.dispose() // its two targets, and a copy pass it never draws
    for (const t of [bloom.renderTargetBright, ...bloom.renderTargetsHorizontal, ...bloom.renderTargetsVertical]) t.dispose()
    rested = { composer, renderPass, bloom, outputPass, grade }
    composer = null
    renderPass = null
    outputPass = null
    grade = null
    bloom = null
  }
  /** The tier asked for while its programs are built (setTier), and the timer that looks whether they are. */
  let nextTier: TierName | null = null
  let nextTimer: ReturnType<typeof setTimeout> | undefined
  /** Its programs are built and now used the first time: no frame is drawn, as each use would wait for it. */
  let usingFirst = false
  /** The next frame may use programs not built yet: the first one, and the first of a world drawn (programsBuilt). */
  let programsDue = true
  let programsTimer: ReturnType<typeof setTimeout> | undefined
  /** They are built and now used the first time, a few at a time: each brings the frame nearer (the viewer's watchdog). */
  let readying = false
  /** Whether the canvas holds a picture worth keeping while programs are built: none before the first, or in a context given back. */
  let pictured = false
  /** A buffer to be fitted as the next frame is drawn (fitBuffer). */
  let fitOwed = false
  /** Frees the composer, drawing or put by, its passes and their render targets (the view closing). */
  const freeComposer = (): void => {
    restComposer()
    rested?.bloom.dispose()
    rested?.outputPass.dispose()
    rested?.grade.dispose()
    rested?.renderPass.dispose()
    rested = null
  }
  if (TIER_LOOK[look].composer) buildComposer()
  scene.add(new THREE.AmbientLight(0xffffff, 0.35))
  const sun = new THREE.DirectionalLight(0xffffff, 0.8)
  sun.position.set(40, 80, 30)
  scene.add(sun)

  // Starfield: a far shell of points, outside the fog.
  const starGeo = new THREE.BufferGeometry()
  {
    const n = 3500
    const p = new Float32Array(n * 3)
    const random = opts.starSeed === undefined ? Math.random : mulberry32(opts.starSeed) // starSeed: test only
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

  // The Holotable palette of the theme drawn: the stage's colours.
  let palette = PALETTES[DEFAULT_THEME]
  // The Holotable stage (themes.ts, its stage section): its dust goes up here, with the backdrop; the disc, the track, the beams and the
  // shafts go up after the batch layer. Its marks read only the plates and the orbs of the world drawn (none yet).
  // A new world's stage leaves the last one's materials to retiredMats (freed once the next frame is drawn).
  const holo = createHoloStage(dotTex, stageMarks(NO_TABLE, palette, 'high'), (m) => retiredMats.push(m))
  scene.add(holo.dust)
  /**
   * The tier's share of the stage, from the tier's own stage marks (with the grade's vignette and grain). What a tier
   * draws of the stage does not depend on the world (the plates only place it), so they are the marks of no table.
   */
  const fitStage = (): void => { holo.fit(stageMarks(NO_TABLE, palette, look), look, grade) }
  fitStage()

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
  const UNIT_HEX = new THREE.CylinderGeometry(1, 1, 1, HEX_SIDES).translate(0, 0.5, 0)
  const UNIT_HEX_EDGES = new THREE.EdgesGeometry(UNIT_HEX)
  const shared = new Set<THREE.BufferGeometry>([...Object.values(GEO), UNIT_BOX, UNIT_EDGES, UNIT_HEX, UNIT_HEX_EDGES])

  // ---------------- state ----------------
  let world = new THREE.Group()
  scene.add(world)
  // Removed buildings fade out here, outside `world`, so clearWorld() never frees them mid-fade.
  const changeLayer = new THREE.Group()
  scene.add(changeLayer)
  const changes = createChangeAnimator(changeLayer, shared)
  let themeName: ThemeName = DEFAULT_THEME
  let theme: Theme = { ...THEMES[DEFAULT_THEME] }
  let extras = EXTRAS[DEFAULT_THEME]
  /** The theme the next draw puts on (setTheme's `later`), null when it is the one drawn. */
  let nextTheme: ThemeName | null = null
  /** The colours of `name` are the ones everything is made in from here on. */
  function takeColours(name: ThemeName): void {
    themeName = name
    theme = { ...THEMES[name] }
    palette = PALETTES[name]
    extras = EXTRAS[name]
  }
  // The starting theme's background sits behind the canvas from creation: setTheme handed this same theme is a no-op
  // and sets nothing (look spec §5.3).
  host.style.setProperty('--world-bg', theme.background)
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
  /** The wake notes (wakeNotes), and the API call being noted now (null: none; a call inside it is not noted again). */
  const wakeLog: WakeNote[] = []
  let noting: string | null = null
  function note(n: WakeNote): void {
    wakeLog.push(n)
    if (wakeLog.length > WAKE_NOTES_KEPT) wakeLog.shift()
  }
  /** `act` run as the API call `what`, noted with what it says it changed and whether the rest ended in it. */
  function named(what: string, act: () => boolean): void {
    if (noting !== null) { act(); return }
    const before = restAt
    noting = what
    // Timed only in a perf window (WorstParts): outside one the call reads no clock of its own.
    const calledAt = bench ? performance.now() : 0
    let did: boolean
    try {
      did = act()
    } finally {
      noting = null
      if (bench) callsMs += performance.now() - calledAt
    }
    note({ what, frame: frameNo, changed: did, ended: before !== null && restAt === null })
  }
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
  /**
   * The frame that found the framing at rest (framingQuiet), the rest lasting since: every frame after it found the same,
   * and nothing outside a frame woke the loop (null otherwise).
   */
  let restAt: number | null = null
  /** The names shown ride on their own compositor layers (labelsGlide: in software, while the frames move). */
  let labelGlideOn = false
  /** The last frame moved a name (showNames), for restHeld. */
  let namesMoved = false
  /** A panel's change placed the names between frames (placeLabelsNow) and moved one: the next frame drawn counts it as its own. */
  let namesPlaced = false
  /** The camera the last presented frame was drawn with (drawnCounts' `shown`). */
  let shownFrame: PresentedFrame | null = null
  // The frame-time sampler (look spec §6.1): each drawn frame's gap from the one before, counted only when the two were
  // drawn back to back. A wake from sleep (an idle city, a pause, a hidden pane, a lost context) breaks the chain, as a
  // resize or a new pixel ratio does (fitBuffer), and the five frames after each are not counted.
  const sampler = createFrameSampler()
  /** The counted gaps since perfBegin, or null with no window open. */
  let bench: number[] | null = null
  /** The window's first uses, and the frame its worst gap so far led into (perfEnd). */
  let firstUses: FirstUse[] = []
  let releases: ProgramRelease[] = []
  /** The programs three held after the last frame of the perf window was drawn (null with no window open). */
  let heldProgs: unknown[] | null = null
  let worstFrame: number | null = null
  let worstParts: WorstParts | null = null
  /** Every counted frame's split since perfBegin (PerfWindow.frameParts), unrounded until perfEnd. */
  let benchParts: FramePartsRow[] = []
  /** The window's rung switches (PerfWindow.rungChanges). */
  let rungChanges: RungChange[] = []
  let worstGap = 0
  /** The last frame's drawFrame, its render and its freeing, and the renderer's calls since (ms; WorstParts). */
  let lastDrawMs = 0
  let lastRenderMs = 0
  let lastFreeMs = 0
  let callsMs = 0
  let lastFrameAt = 0
  let chained = false
  /** Counted frames that missed a 60 Hz frame (a gap over DROPPED_FRAME_MS). */
  let drops = 0
  /** When the first draw() asked for a city, and the time from then to the first frame after it. */
  let drawAskedAt: number | null = null
  let firstFrameMs: number | null = null
  /** The longest a resize took, its own work (resize), since the view was built or the last perfBegin. */
  let resizeWorstMs = 0
  let resizeCount = 0
  /** The first frame's time, stretched to opts.firstFrameSlowdown times itself by waiting (test only). */
  const slowFirstFrame = (ms: number, askedAt: number): number => {
    const by = opts.firstFrameSlowdown?.() ?? 1
    if (!(by > 1)) return ms
    const until = askedAt + ms * by
    while (performance.now() < until) { /* the staged regression: the frame takes this long */ }
    return performance.now() - askedAt
  }
  const perfNow = (): RendererPerf => ({ tier: look, rung, ...sampler.stats(), drops, firstFrameMs, resizeWorstMs, resizeCount })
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
    if (nextTier !== null) return // the old look's frames say nothing of the tier asked for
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
  /**
   * The hologram slab look every floor, block and district slab draws with (look spec §3.2): one set of uniforms. Its
   * Flat slabs blend by MAX, which WebGL 2 has and WebGL 1 (the context createWorldViewer falls back to) only with
   * EXT_blend_minmax: without it they add, on a cut gain (slabBlend).
   */
  const hologram = createSlabLook(look, HEAT_COLOR, renderer.capabilities.isWebGL2 || renderer.extensions.has('EXT_blend_minmax'), opts.slabGainScale)
  /** The districts drawn with no plate, no slab outline and no ring (opts.hideDistricts, test only). */
  const hiddenDistricts = new Set(opts.hideDistricts ?? [])
  /** The districts' hex plates (one instanced quad), and the specs they were built from; none for a world with no district. */
  let plates: Plates | null = null
  let plateSpecs: Array<{ id: string; pos: Vec3; radius: number; color: string; gain: number }> = []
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
  /** Every other sprite of each fog cloud: those a ladder rung that halves the fog hides (OF-35). */
  const fogOdd = new WeakSet<THREE.Sprite>()
  /** Each building's seal ring and fog veil, by id (a restyle takes them away or adds them). */
  const ringOf = new Map<string, THREE.Mesh>()
  const veilOf = new Map<string, THREE.Sprite[]>()
  /** The lines' courses for the ribbons, in the order they were built (lineRecs), and the two ribbons: solid, then dashed. */
  let ribbonLines: { tall: RibbonLine[]; low: RibbonLine[] } = { tall: [], low: [] }
  let lineRecs: EdgeRec[] = []
  let ribbons: RibbonRec[] = []
  let selRing: THREE.Mesh | null = null
  /** The outside orbs: one instanced pool per glyph (look spec §3.2), its orbs' ids in instance order. */
  let orbPools: Array<{ mesh: THREE.InstancedMesh; ids: string[]; state: THREE.InstancedBufferAttribute; u: OrbUniforms }> = []
  /**
   * The arrival (RendererOptions.arrival, look spec §3.8) while it runs, null otherwise: `from` the time (performance.now)
   * its clock started, null until the frame after the first it was drawn in (that first frame compiles the shaders, which
   * would eat its start); `drawn` whether that first frame has come. `arrivalAsked`: it may still start, with the first world.
   */
  let arrival: { from: number | null; drawn: boolean } | null = null
  let arrivalAsked = opts.arrival === true
  /** When each district's buildings start to grow in the arrival (districtArrive), by district id: a world's own (Bank). */
  let arriveOf = new Map<string, number>()
  /** The packets ride the conduits: hidden until the conduits are drawn whole. */
  let packetsShown = true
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
  /**
   * A label for `parent`. Its key names it to the placing (placeLabels, compactShown): a district's is its id and its
   * name, so a redraw that keeps the district under the same name keeps the name's place (draw), and a district a regroup
   * renamed (idMigration relabel keeps its id) is placed afresh; any other is its place among this draw's labels.
   */
  function addLabel(parent: THREE.Object3D, kind: LabelKind, pos: [number, number, number], build: (el: HTMLDivElement) => void, id?: string): LabelRec {
    const el = document.createElement('div')
    el.className = 'lw-' + kind
    build(el)
    const o = new CSS2DObject(el)
    o.position.set(pos[0], pos[1], pos[2])
    parent.add(o)
    const rec: LabelRec = { o, kind, dim: 1, lit: false, key: id === undefined ? `${kind}:${labels.length}` : `${kind}#${id}` }
    labels.push(rec)
    return rec
  }

  /**
   * Frees the world `world` holds. `retire`: a world drawn till now, which the next one replaces: its materials are freed
   * once the next frame is drawn (retiredMats), so the new world takes their programs; a build never shown is freed now.
   */
  function clearWorld(retire = false): void {
    unbatch(parts)
    parts = []
    regroup = true
    // A line's course not drawn now is in no object: freed here, with the one drawn.
    for (const e of edges.values()) for (const g of [e.tall.pickGeo, e.low.pickGeo]) g.dispose()
    for (const r of ribbons) for (const g of [r.tall, r.low]) g.dispose()
    // An InstancedMesh's matrix buffer is freed only by its own dispose (three's renderer listens for it), not by its geometry's.
    for (const p of orbPools) p.mesh.dispose()
    for (const im of slabMeshes) im.dispose()
    slabMeshes = []
    plates?.dispose(retire ? (m) => retiredMats.push(m) : undefined) // out of the world first, so the clear below frees none of it again
    plates = null
    plateSpecs = []
    slabLines = []
    slabLooks = []
    // A draw that throws before buildSlabs leaves no height behind: the last world's (or none) would make a stale or NaN box.
    slabHeight = new Map()
    farPickables = []
    appliedTier = null
    world.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.geometry && !shared.has(mesh.geometry)) mesh.geometry.dispose()
      if (mesh.material) for (const m of ([] as THREE.Material[]).concat(mesh.material)) if (retire) retiredMats.push(m); else m.dispose()
      if (o instanceof CSS2DObject) o.element.remove()
    })
    world.clear()
    hoverLabels = []
    nodes = new Map(); edges = new Map(); pickables = []; boxFrame = -1; labels = []; districtRecs.clear(); ghostMats = []; fadeMats = []; seals = []; fogSprites = []
    ribbonLines = { tall: [], low: [] }; lineRecs = []; ribbons = []
    shellCount = 0
    ringOf.clear()
    veilOf.clear()
    selRing = null
    orbPools = []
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

  // ---------------- a world built off the scene (prepare, DRAG-RESID option C) ----------------
  /**
   * A world's own state: what the build fills and clearWorld frees. The world shown holds it in the variables above; a
   * world built off the scene keeps its own here between its slices, and each slice works on it in their place (withBank).
   */
  type Bank = {
    world: THREE.Group; nodes: Map<string, NodeRec>; edges: Map<string, EdgeRec>; pickables: THREE.Object3D[]; parts: BatchPart[]
    labels: LabelRec[]; ghostMats: THREE.Material[]; fadeMats: THREE.Material[]; seals: THREE.Mesh[]; fogSprites: THREE.Sprite[]
    shellCount: number; slabMeshes: THREE.InstancedMesh[]; slabLines: THREE.LineSegments[]; slabLooks: SlabSignals[]
    plates: Plates | null; plateSpecs: typeof plateSpecs
    slabHeight: Map<string, number>; districtOf: Map<string, string>; arriveOf: Map<string, number>; farPickables: THREE.Object3D[]; ranked: NodeRec[]
    selRing: THREE.Mesh | null; scale: number; busy: number; tubeOpacity: number
    turned: boolean; portrait: boolean; platformLights: number
    // The lines' ribbons and the orbs' pools (look spec §3.2): the courses they are built from, and what they draw.
    ribbonLines: typeof ribbonLines; lineRecs: EdgeRec[]; ribbons: RibbonRec[]; orbPools: typeof orbPools
    // Kept in maps of their own: the ones above keep their identity, their contents copied in and out.
    districtRecs: Map<string, LabelRec>; platformSides: Map<string, number>; ringOf: Map<string, THREE.Mesh>; veilOf: Map<string, THREE.Sprite[]>
  }
  function stash(): Bank {
    return {
      world, nodes, edges, pickables, parts, labels, ghostMats, fadeMats, seals, fogSprites, shellCount, slabMeshes, slabLines, slabLooks,
      plates, plateSpecs, slabHeight, districtOf, arriveOf, farPickables, ranked, selRing, scale, busy, tubeOpacity, turned, portrait, platformLights,
      ribbonLines, lineRecs, ribbons, orbPools,
      districtRecs: new Map(districtRecs), platformSides: new Map(platformSides), ringOf: new Map(ringOf), veilOf: new Map(veilOf),
    }
  }
  const copyInto = <K, V>(to: Map<K, V>, from: ReadonlyMap<K, V>): void => {
    to.clear()
    from.forEach((v, k) => to.set(k, v))
  }
  /**
   * Puts the world `b` in the shown one's variables, a write of the pick geometry (movePose): `moves` says whether the
   * shown pose moves by it, false for a round trip that puts the shown world back before anything reads it (withBank).
   */
  function install(b: Bank, moves: boolean): void {
    movePose(() => {
      world = b.world; nodes = b.nodes; edges = b.edges; pickables = b.pickables; parts = b.parts; labels = b.labels
      ghostMats = b.ghostMats; fadeMats = b.fadeMats; seals = b.seals; fogSprites = b.fogSprites; shellCount = b.shellCount
      slabMeshes = b.slabMeshes; slabLines = b.slabLines; slabLooks = b.slabLooks; plates = b.plates; plateSpecs = b.plateSpecs; slabHeight = b.slabHeight; districtOf = b.districtOf; arriveOf = b.arriveOf
      farPickables = b.farPickables; ranked = b.ranked; selRing = b.selRing
      ribbonLines = b.ribbonLines; lineRecs = b.lineRecs; ribbons = b.ribbons; orbPools = b.orbPools
      scale = b.scale; busy = b.busy; tubeOpacity = b.tubeOpacity; turned = b.turned; portrait = b.portrait; platformLights = b.platformLights
      copyInto(districtRecs, b.districtRecs)
      copyInto(platformSides, b.platformSides)
      copyInto(ringOf, b.ringOf)
      copyInto(veilOf, b.veilOf)
      return moves
    })
  }
  /**
   * Runs `fn` on the world `b` in the shown one's place: the shown world's state is put back after, whatever happens, and
   * in the same task (no frame, pick or search step sees `b`), so the shown pose has not moved.
   */
  function withBank<T>(b: Bank, fn: () => T): T {
    const live = stash()
    install(b, false)
    try {
      return fn()
    } finally {
      Object.assign(b, stash())
      install(live, false)
    }
  }
  /** A world with nothing in it yet, turned as the shown one is (the fit turns it again). */
  function emptyBank(): Bank {
    return {
      world: new THREE.Group(), nodes: new Map(), edges: new Map(), pickables: [], parts: [], labels: [], ghostMats: [], fadeMats: [],
      seals: [], fogSprites: [], shellCount: 0, slabMeshes: [], slabLines: [], slabLooks: [], plates: null, plateSpecs: [], slabHeight: new Map(), districtOf: new Map(), arriveOf: new Map(),
      farPickables: [], ranked: [], selRing: null, scale: 1, busy: 1, tubeOpacity: 0.38, turned, portrait, platformLights: 0,
      ribbonLines: { tall: [], low: [] }, lineRecs: [], ribbons: [], orbPools: [],
      districtRecs: new Map(), platformSides: new Map(), ringOf: new Map(), veilOf: new Map(),
    }
  }
  /** Frees a world never shown (a build dropped): the shown world's hover, pick boxes, batches and tier stay as they are. */
  function freeBank(b: Bank): void {
    movePose(() => {
      const kept = { hoverLabels, boxFrame, regroup, appliedTier }
      withBank(b, clearWorld)
      hoverLabels = kept.hoverLabels
      boxFrame = kept.boxFrame
      regroup = kept.regroup
      appliedTier = kept.appliedTier
      return false // the shown world's pose is as it was
    })
  }

  /** A world being built off the scene, or built for a draw: its steps, in drawWorld's order, and where it has got to. */
  type Stage = {
    model: SceneModel; text: SceneText; all: boolean; ready?: () => void
    /** The theme and motion it is built in: a build of another is stale (fresh). */
    themed: ThemeName; reduced: boolean
    /** How long (ms) it has given way to the GPU's process, and the fence it waits on (stageHeld). */
    held: number; fence: WebGLSync | null
    bank: Bank; steps: Array<{ units: number; run: () => void }>; at: number
    /** The overview's distance at the first fit (the world's scale) and the points it fitted (overviewBase), for the draw. */
    dist1: number; base: typeof overviewBase
    /** The view that first fit read (fitInputs), null before it: a draw in another view fits again (refit). */
    view: string | null
    timer: ReturnType<typeof setTimeout> | undefined
    done: boolean
  }
  let stage: Stage | null = null
  const fresh = (s: Stage): boolean => s.themed === (nextTheme ?? themeName) && s.reduced === reduced
  /** Whether `s` builds this world (the same objects, or equal ones; the cheap test first). */
  const same = (s: Stage, model: SceneModel, text: SceneText): boolean =>
    (s.model === model || deepEqual(s.model, model)) && (s.text === text || deepEqual(s.text, text))
  /** Set while a world built off the scene is fitted (fitAside): the fit measures it and writes nothing else. */
  let fittingAside = false
  /**
   * The overview fitted to `model` as drawWorld's first fit, the one in use left as it is: the fit stops before the
   * controls' reach, the stars and the cameras' planes (fitOverviewFrom), and its distance, target and points are put
   * back. Gives the distance and the points fitted.
   */
  function fitAside(model: SceneModel): { dist: number; base: typeof overviewBase } {
    const was = { dist: overviewDist, base: overviewBase, target: overviewTarget.clone(), pos: overviewPos.clone() }
    fittingAside = true
    try {
      fitOverview(model)
      return { dist: overviewDist, base: overviewBase }
    } finally {
      fittingAside = false
      overviewDist = was.dist
      overviewBase = was.base
      overviewTarget.copy(was.target)
      overviewPos.copy(was.pos)
    }
  }
  /** What a first fit reads of the view: its shape, its lens, its height and the portrait it turns from. */
  const fitInputs = (): string => `${fitAspect(false)}|${fitFov(false)}|${height}|${portrait}`
  /**
   * Whether the build `s` is the world a draw would make in the view now: its first fit was made in the view of the
   * time, and a view that has changed since (a drag, a resize) is fitted again, in the empty world the first was fitted
   * in. The points follow the new fit (the grid, the draw's last fit: fitGrid). The world's scale is its own (worldScale),
   * never the view's: no view makes the build another world.
   */
  function refit(s: Stage): void {
    if (s.view === null || s.view === fitInputs()) return
    const view = fitInputs()
    const fit = withBank(emptyBank(), () => fitAside(s.model))
    s.dist1 = fit.dist
    s.base = fit.base
    s.view = view
  }
  /** drawWorld's build of `s`, in steps: the first fit, the districts, buildings and orbs, the slabs, the lines, the rest. */
  function stepsOf(s: Stage): Stage['steps'] {
    const { model, text } = s
    const steps: Stage['steps'] = [{
      units: 1,
      run: () => {
        // First: the world's scale sizes the lines and packets below; it is the world's own (worldScale), not the view's.
        s.view = fitInputs()
        const fit = fitAside(model)
        s.dist1 = fit.dist
        s.base = fit.base
        scale = worldScale(model, fit.base)
        busy = busyness(model.conduits.length)
        tubeOpacity = clamp(0.38 * busy, MIN_TUBE_OPACITY, 0.38)
        // When each district grows in the arrival, for its slab below (and a restyle of this world after).
        arriveOf = new Map(model.districts.map((d, i) => [d.id, districtArrive(i, model.districts.length)]))
      },
    }]
    for (const d of model.districts) steps.push({ units: 1, run: () => buildDistrict(d, text) })
    // The districts' hex plates, one instanced quad made from the specs the districts above gave.
    steps.push({
      units: 1,
      run: () => {
        if (plateSpecs.length === 0) return
        plates = createPlates(plateSpecs.filter((p) => !hiddenDistricts.has(p.id)), look, { heat: HEAT_COLOR, ghost: hex(extras.ghost), fogTint: hex(extras.fogTint) })
        world.add(plates.mesh)
      },
    })
    // Each step writes the build's own world (it runs in withBank), never the shown one's pose: movePose is told so
    // (false). A draw that builds counts its new world once, in its own movePose.
    for (const b of model.buildings) {
      steps.push({ units: 1 + b.floors, run: () => movePose(() => { buildBuilding(b, hueColor(hueAt(model, b.pos)), text); return false }) })
    }
    for (const o of model.orbs) steps.push({ units: 1, run: () => movePose(() => { buildOrb(o, text); return false }) })
    const heightAt = new Map<string, number>()
    const idAt = new Map<string, string>()
    steps.push({
      units: 1,
      run: () => {
        // The orbs' instanced pools, one draw call a glyph, now every orb is placed.
        buildOrbPools(model.orbs)
        districtOf = districtsOf(model.buildings, model.districts)
        buildSlabs(slabsFor(model.districts, model.buildings), model, districtOf)
        // What each plate shows of its district from far away (applyTier's uFar): the slab signals.
        sendPlateSignals()
        for (const b of model.buildings) { heightAt.set(posKey(b.pos), b.height); idAt.set(posKey(b.pos), b.id) }
        for (const o of model.orbs) heightAt.set(posKey(o.pos), ORB_R * 2)
      },
    })
    for (const c of model.conduits) {
      steps.push({ units: STAGE_CONDUIT_UNITS, run: () => movePose(() => { buildConduit(c, heightAt, idAt, text); return false }) })
    }
    steps.push({
      units: 1,
      run: () => {
        // The two merged ribbons every line is drawn by, now every line's course is made.
        buildRibbonMeshes()
        // At the districts tier a pick sees the slabs, not the buildings hidden under them: only the orbs and
        // the buildings on no district (ownTier) stand on their own.
        farPickables = pickables.filter((o) => {
          const id = o.userData.nodeId
          return typeof id !== 'string' || nodes.get(id)?.orb === true || !districtOf.has(id)
        })
        farPickables.push(...slabMeshes)
        const lines = (n: NodeRec): number => text.importance[n.id] ?? 0
        ranked = [...nodes.values()].sort((a, b) => lines(b) - lines(a) || b.height - a.height || (a.id < b.id ? -1 : 1))
        buildSelectionMark()
      },
    })
    return steps
  }
  function newStage(model: SceneModel, text: SceneText, all: boolean, ready?: () => void): Stage {
    const s: Stage = { model, text, all, ready, themed: nextTheme ?? themeName, reduced, bank: emptyBank(), steps: [], at: 0, held: 0, fence: null, dist1: overviewDist, base: null, view: null, timer: undefined, done: false }
    s.steps = stepsOf(s)
    return s
  }
  /** Starts building `model` off the scene: its first slice in a task of its own. */
  function startStage(model: SceneModel, text: SceneText, all: boolean, ready?: () => void): void {
    const s = newStage(model, text, all, ready)
    stage = s
    opts.stageWorld?.(s.bank.world)
    s.timer = setTimeout(() => slice(s), 0)
  }
  /**
   * Whether the GPU's process is still at what it was given before: `next` is then run later. Asked with a fence, which
   * never waits: a slice, a compile or a program's first use waits for its answer, and that comes after all else the
   * process has to do, the page's own pixels too. The window stood still 4 s so at the start on a slow Mac, for 0.1 s
   * of work. STAGE_GPU_WAIT_MS bounds it, however busy the process stays.
   */
  function stageHeld(s: Stage, next: () => void): boolean {
    const gl = fences()
    // A lost context gives a fence too, one that never signals, not even once the context is back.
    if (typeof gl.fenceSync !== 'function' || s.held >= STAGE_GPU_WAIT_MS || gl.isContextLost()) return false
    if (s.fence === null) {
      s.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      gl.flush()
      s.timer = setTimeout(next, 0) // a GPU with nothing to do has answered by then
      return true
    }
    if (gl.getSyncParameter(s.fence, gl.SYNC_STATUS) === gl.SIGNALED) {
      dropStageFence(s)
      return false
    }
    s.held += STAGE_COMPILE_LOOK_MS
    s.timer = setTimeout(next, STAGE_COMPILE_LOOK_MS)
    return true
  }
  function dropStageFence(s: Stage): void {
    if (s.fence) fences().deleteSync(s.fence)
    s.fence = null
  }
  /**
   * A slice of the build: steps while they fit in its units and its ms (one at least), then the next slice, or the compile.
   * Only the current stage's timer runs it: every path that moves `stage` off a build clears that build's timer first.
   */
  function slice(s: Stage): void {
    s.timer = undefined
    if (stageHeld(s, () => slice(s))) return
    if (!fresh(s)) {
      // The theme changed under it: started over in the new one.
      stage = null
      freeBank(s.bank)
      startStage(s.model, s.text, s.all, s.ready)
      return
    }
    const cap = opts.stageUnits ?? STAGE_UNITS
    const most = opts.stageSliceMs ?? STAGE_SLICE_MS
    const t0 = performance.now()
    let used = 0
    const worn = themeName
    try {
      takeColours(s.themed)
      try {
        withBank(s.bank, () => {
          do {
            const step = s.steps[s.at++]
            step.run()
            used += step.units
          } while (s.at < s.steps.length && used + s.steps[s.at].units <= cap && performance.now() - t0 < most)
        })
      } finally {
        takeColours(worn) // the world shown keeps its own
      }
    } catch {
      // A build that fails is dropped and said ready: the draw that follows builds the world itself, and fails as it did.
      dropStage()
      s.ready?.()
      return
    }
    opts.stageSlice?.(used)
    // The compile in a task of its own too: with the last step (every line's ribbon) it was one stop of 4 s on a slow Mac.
    s.timer = setTimeout(() => (s.at < s.steps.length ? slice(s) : compileStage(s)), 0)
  }
  /**
   * Compiles the built world's shaders before it is ready, lit and fogged as the scene it joins, with the shown world
   * hidden (its lamps are not the new one's) and into the target the frame draws the scene to, then looks until they are
   * linked, for at most STAGE_COMPILE_WAIT_MS, and uses each the first time in a task of its own: what it reads of a
   * program then waits for the GPU's process, and in the world's first frame those waits came one after another. Not
   * three's compileAsync: it goes on looking at the materials of a build dropped meanwhile (the map closed), and throws
   * from its timer. This look stops with the build's timer.
   */
  function compileStage(s: Stage): void {
    if (stageHeld(s, () => compileStage(s))) return
    const finish = (): void => {
      s.timer = undefined
      if (!fresh(s)) {
        // The theme changed under it while its shaders compiled: built again.
        stage = null
        freeBank(s.bank)
        startStage(s.model, s.text, s.all, s.ready)
        return
      }
      refit(s)
      s.done = true
      s.ready?.()
    }
    if (typeof renderer.compile !== 'function') { finish(); return }
    const shown = world.visible
    const into = composer?.readBuffer ?? null
    const was = into ? renderer.getRenderTarget() : null
    let left: Set<THREE.Material> | undefined
    const t0 = performance.now()
    world.visible = false
    if (into) renderer.setRenderTarget(into)
    try {
      try {
        left = renderer.compile(s.bank.world, camera, scene)
      } finally {
        world.visible = shown
        if (into) renderer.setRenderTarget(was)
      }
      opts.stageCompiled?.(performance.now() - t0)
    } catch {
      // A compile that fails (a lost context) drops the build and says it ready: the draw builds the world itself.
      dropStage()
      s.ready?.()
      return
    }
    const waiting = left ?? new Set<THREE.Material>()
    let looks = STAGE_COMPILE_WAIT_MS / STAGE_COMPILE_LOOK_MS
    const unused = new Set<{ getUniforms: () => unknown }>()
    const use = (): void => {
      if (stageHeld(s, use)) return
      if (renderer.getContext().isContextLost()) { finish(); return } // its programs are gone: the draw compiles them
      for (const p of unused) {
        unused.delete(p)
        p.getUniforms()
        break
      }
      if (unused.size === 0) finish()
      else s.timer = setTimeout(use, 0)
    }
    const look = (): void => {
      // No program: the context was lost and given back meanwhile, and the draw compiles it.
      for (const m of waiting) {
        const p = renderer.properties.get(m).currentProgram
        if (p?.isReady() === false) continue
        waiting.delete(m)
        if (p) unused.add(p)
      }
      if (waiting.size > 0 && looks-- > 0) s.timer = setTimeout(look, STAGE_COMPILE_LOOK_MS)
      else if (unused.size > 0 && fresh(s)) use()
      else finish()
    }
    look()
  }
  function dropStage(): void {
    const s = stage
    if (s === null) return
    stage = null
    clearTimeout(s.timer)
    s.timer = undefined
    dropStageFence(s)
    freeBank(s.bank)
  }
  function prepare(next: { model: SceneModel; text: SceneText; allEdgeLabels: boolean } | null, ready?: () => void): void {
    if (next === null) { dropStage(); return }
    const s = stage
    if (s !== null && s.all === next.allEdgeLabels && fresh(s) && same(s, next.model, next.text)) {
      // The same world asked for again: the build under way, or built, is kept (fitted again if the view changed).
      refit(s)
      s.ready = ready
      if (s.done) ready?.()
      return
    }
    dropStage()
    startStage(next.model, next.text, next.allEdgeLabels, ready)
  }
  /**
   * The world built off the scene for this draw, finished here if it is not yet; null when there is none (a build of
   * another world is left for its own draw, a stale one is freed).
   */
  function takeStage(model: SceneModel, text: SceneText, all: boolean): Stage | null {
    const s = stage
    if (s === null || s.all !== all || !same(s, model, text)) return null
    stage = null
    clearTimeout(s.timer)
    s.timer = undefined
    dropStageFence(s)
    if (!fresh(s)) { freeBank(s.bank); return null }
    try {
      if (s.at < s.steps.length) withBank(s.bank, () => { while (s.at < s.steps.length) s.steps[s.at++].run() })
      // The view it was fitted in is not the one now (a drag, a resize): fitted again (its scale is the world's own).
      refit(s)
    } catch (e) {
      freeBank(s.bank)
      throw e
    }
    return s
  }
  /** Builds the world for a draw now, off the scene all the same: the draw swaps it in as it does one built by prepare. */
  function buildNow(model: SceneModel, text: SceneText, all: boolean): Stage {
    const s = newStage(model, text, all)
    try {
      withBank(s.bank, () => { while (s.at < s.steps.length) s.steps[s.at++].run() })
    } catch (e) {
      freeBank(s.bank)
      throw e
    }
    return s
  }
  /** Puts the built world `b` in the shown one's place in the scene, and frees the shown one with all it held. */
  function swapWorld(b: Bank): void {
    movePose(() => {
      const old = stash()
      install(b, false) // counted here, once
      portrait = old.portrait // the hysteresis of the fit the draw does next is the shown view's, not the build's
      // Put where the shown one was: the world is in the scene from the start, and only ever swapped (here).
      const at = scene.children.indexOf(old.world)
      scene.remove(old.world)
      scene.add(world)
      scene.children.pop()
      scene.children.splice(at, 0, world)
      withBank(old, () => clearWorld(true)) // and the hover, pick boxes, batches and tier with it, as clearWorld always did
      return true
    })
  }

  function buildDistrict(d: SceneDistrict, text: SceneText): void {
    const g = new THREE.Group()
    g.position.set(d.pos[0], d.pos[1], d.pos[2])
    world.add(g)
    const col = hueColor(d.hue)
    // Its hex plate (look spec §3.2): drawn with the others in one instanced quad (draw), coloured as the stage's plate
    // marks are, its district's hue lit by the share of the members it shows.
    plateSpecs.push({ id: d.id, pos: d.pos, radius: d.radius, color: plateColor(d.hue), gain: memberGain(d.members) })
    platformSides.set(d.id, HEX_SIDES)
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
    }, JSON.stringify([d.id, d.label])))
  }

  /**
   * A drifting haze round a part we are guessing about. An unknown external gets the prototype's
   * thick cloud; a building whose claims are mostly inferred gets a light veil that keeps it legible
   * (several thick clouds side by side bloom into a white wall).
   */
  function fogCloud(n: NodeRec, h: number, thick: boolean): THREE.Sprite[] {
    const count = thick ? 6 : 3
    const made: THREE.Sprite[] = []
    const color = new THREE.Color(extras.fogTint).multiplyScalar(thick ? 0.8 : 0.6)
    // One material for the whole cloud: its sprites are alike in every property that is drawn (map, tint, opacity, no depth write),
    // so three sets the material's state and uniforms once for them instead of once per sprite, a draw call each in the fog window
    // (T20-FLOOR 7: a software frame's cost is its draw calls and their state). The pixels are the same.
    const mat = new THREE.SpriteMaterial({ map: fogTex, color, transparent: true, opacity: thick ? 0.2 : 0.1, depthWrite: false })
    for (let i = 0; i < count; i++) {
      const s = new THREE.Sprite(mat)
      const a = (i / count) * Math.PI * 2
      const r = thick ? 4 : 5
      s.position.set(Math.cos(a) * r, h * 0.5 + Math.random() * 3, Math.sin(a) * r)
      s.scale.setScalar((thick ? 7 : 5) + Math.random() * (thick ? 4 : 2))
      s.userData = { a, r, y: s.position.y, sp: Math.PI * 2 * MOTION_HZ.fogTurn * (1 + Math.random() * 1.5) }
      if (i % 2 === 1) fogOdd.add(s)
      s.visible = fogShown(s) // at a ladder rung that hides the fog, half of them or none
      n.group.add(s)
      fogSprites.push(s)
      made.push(s)
    }
    return made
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

  /** A building's seal ring over its roof, added to its group and its materials (buildBuilding, restyleBuilding). */
  function sealRing(n: NodeRec, height: number): THREE.Mesh {
    const ringMat = trackBase(new THREE.MeshBasicMaterial({ color: palette.seal, transparent: true }))
    n.mats.push(ringMat)
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.1, 8, 40), ringMat)
    ring.rotation.x = Math.PI / 2
    ring.position.y = height + 1.4
    n.group.add(ring)
    seals.push(ring)
    ringOf.set(n.id, ring)
    return ring
  }

  /**
   * A building's floors as its look, heat and district colour `col` draw them (buildBuilding, and restyleBuilding, so a
   * restyled building is the one a draw makes): the fill's glow colour (heat 0: the district colour itself) and
   * strength, the fill's opacity, and the seams' colour (a guessed-at building keeps its district's hue, washed toward
   * the fog tint: still a building of that district, only less certain).
   */
  function floorLook(b: SceneBuilding, col: THREE.Color): { glow: THREE.Color; glowAt: number; opacity: number; seam: THREE.Color } {
    const ghost = b.look === 'wire'
    const heat = heatMix(b.heat)
    return {
      glow: col.clone().lerp(new THREE.Color(HEAT_COLOR), heat.toward),
      glowAt: ghost ? 0.05 : extras.fillGlow * heat.glow,
      opacity: ghost ? 0.07 : b.look === 'fog' ? extras.fillOpacity * 0.6 : extras.fillOpacity,
      seam: b.look === 'amber' ? new THREE.Color(extras.amber) : ghost ? new THREE.Color(extras.ghost) : b.look === 'fog' ? col.clone().lerp(new THREE.Color(extras.fogTint), 0.4) : col,
    }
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
    const look = floorLook(b, col)
    const captions = text.floors[b.id] ?? []
    const files = text.floorFiles[b.id] ?? []
    // What the slab shader reads of this building per instance (fillBoxes): its district's hue, its heat, its look's
    // code and its resting glow, over which a change's pulse brightens it.
    const slabOf = { hue: col, heat: Math.min(1, Math.max(0, b.heat)), name: b.look, look: LOOK_CODE[b.look], glow: look.glowAt }
    for (let k = 0; k < b.floors; k++) {
      const geo = new THREE.BoxGeometry(FLOOR_W, fh * 0.85, FLOOR_W)
      const mat = trackBase(new THREE.MeshStandardMaterial({
        color: extras.fill, emissive: look.glow, emissiveIntensity: look.glowAt, metalness: 0.5, roughness: 0.3,
        transparent: true, opacity: look.opacity, depthWrite: writesDepth(!ghost, 1, b.look === 'fading'),
      }))
      n.mats.push(mat)
      const mesh = new THREE.Mesh(geo, mat)
      mesh.userData.nodeId = b.id
      mesh.userData.size = [FLOOR_W, fh * 0.85, FLOOR_W]
      mesh.userData.slab = { ...slabOf, stack: b.floors - 1 - k } // the floors above it dim its fill (stackFill)
      pickables.push(mesh)
      const fl = new THREE.Group()
      fl.add(mesh)
      const em = trackBase(new THREE.LineBasicMaterial({ color: look.seam, transparent: true, opacity: ghost ? 0.6 : 1 }))
      n.mats.push(em)
      if (ghost) ghostMats.push(em)
      const seam = new THREE.LineSegments(new THREE.EdgesGeometry(geo), em)
      fl.add(seam)
      parts.push({ mesh, line: seam, node: n, kind: 'floor', depth: 0 })
      const baseY = fh * k + fh / 2
      fl.position.y = baseY
      fl.userData = { baseY, explodedY: fh * k * 2.4 + fh / 2 + 0.8 }
      const caption = captions[k]
      // A floor tag (look spec §3.6): `NN name count`, the floor's number, its name and its files, on an opaque plate.
      n.floorLabels.push(caption === undefined ? null : addLabel(fl, 'floor', [FLOOR_W * 0.5 + 0.4, 0, FLOOR_W * 0.5 + 0.4], (el) => {
        el.dataset.name = caption
        const num = document.createElement('b')
        num.textContent = floorNumber(k)
        const count = document.createElement('i')
        count.textContent = String(files[k] ?? 0)
        el.append(num, ` ${caption} `, count)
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
    if (b.ring) sealRing(n, b.height)
    if (b.look === 'fog') veilOf.set(b.id, fogCloud(n, b.height, false))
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
    block.userData.slab = { ...slabOf, stack: 0 }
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
    const n: NodeRec = {
      id: o.id, group: g, floors: [], floorLabels: [], mats: [], labels: [], height: ORB_R * 2,
      anchor: new THREE.Vector3(o.pos[0], o.pos[1] + ORB_R * 2, o.pos[2]), orb: true, exploded: false,
    }
    // Its glyph's pool draws it (buildOrbPools): this sphere only catches the pick and the hover, as a line's tube does.
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(ORB_R, 16, 8), new THREE.MeshBasicMaterial({ visible: false }))
    mesh.position.y = ORB_R
    mesh.userData.nodeId = o.id
    pickables.push(mesh)
    g.add(mesh)
    if (o.fog) fogCloud(n, ORB_R * 2, true)
    n.labels.push(addLabel(g, 'bldg', [0, ORB_R * 2 + 3, 0], (el) => { el.classList.add('lw-orb'); el.textContent = text.labels[o.id] ?? o.id }))
    nodes.set(o.id, n)
  }

  /**
   * The outside orbs (look spec §3.2): one instanced pool per glyph, a draw call each, every orb's light, heat and fog
   * in its instance's attributes. An orb's place follows its group (syncOrbs), so a rising orb rises.
   */
  function buildOrbPools(orbs: SceneOrb[]): void {
    for (const glyph of ORB_GLYPHS) {
      const mine = orbs.filter((o) => o.glyph === glyph)
      if (mine.length === 0) continue
      const geo = orbGeometry(glyph, ORB_R)
      const state = new THREE.InstancedBufferAttribute(new Float32Array(mine.length), 1)
      state.setUsage(THREE.DynamicDrawUsage)
      geo.setAttribute('aState', state)
      geo.setAttribute('aHeat', new THREE.InstancedBufferAttribute(Float32Array.from(mine, (o) => o.heat), 1))
      geo.setAttribute('aFog', new THREE.InstancedBufferAttribute(Float32Array.from(mine, (o) => (o.fog ? 1 : 0)), 1))
      const u = orbUniforms(glyph, look, { orb: palette.orb, heat: palette.heat, fogTint: hex(extras.fogTint) })
      const mesh = new THREE.InstancedMesh(geo, orbMaterial(glyph, u), mine.length)
      mesh.frustumCulled = false // its instances stand all round the table
      mesh.userData.orbs = glyph
      const ids = mine.map((o) => o.id)
      mesh.userData.orbIds = ids
      world.add(mesh)
      orbPools.push({ mesh, ids, state, u })
    }
    syncOrbs()
  }

  const orbLift = new THREE.Matrix4().makeTranslation(0, ORB_R, 0)
  /** Each orb's instance where its group stands: the orb's centre ORB_R over it, scaled with it (a change rising it). */
  function syncOrbs(): void {
    const m = new THREE.Matrix4()
    for (const p of orbPools) {
      p.ids.forEach((id, i) => {
        const g = (nodes.get(id) as NodeRec).group
        g.updateMatrix()
        p.mesh.setMatrixAt(i, m.multiplyMatrices(g.matrix, orbLift))
      })
      p.mesh.instanceMatrix.needsUpdate = true
    }
  }

  /** Each orb's light (orbState): dimmed outside the focus, brighter when selected; uploaded only when one changed. */
  function lightOrbs(): void {
    for (const p of orbPools) if (writeOrbStates(p.ids, focus ? focus.ids : null, selectedId, p.state.array as Float32Array)) p.state.needsUpdate = true
  }

  /**
   * A line's course with its ends `hf` and `ht` above their ground: on the roofs, or on the district
   * slabs (the districts tier), and its fat invisible pick tube. The ribbons draw it on this same
   * curve (buildRibbonMeshes).
   */
  function edgeShape(c: SceneConduit, hf: number, ht: number): EdgeShape {
    const a = vec(c.from).setY(c.from[1] + hf)
    const b = vec(c.to).setY(c.to[1] + ht)
    const ctrl = vec(c.ctrl).setY(c.ctrl[1] + (hf + ht) / 2)
    const curve = new THREE.QuadraticBezierCurve3(a, ctrl, b)
    const label = curve.getPoint(0.5)
    label.y += 0.8
    return { curve, path: curve.getPoints(48), pickGeo: new THREE.TubeGeometry(curve, 24, 0.8 * scale, 5), label }
  }

  function buildConduit(c: SceneConduit, heightAt: Map<string, number>, idAt: Map<string, string>, text: SceneText): void {
    const hf = heightAt.get(posKey(c.from)) ?? 0
    const ht = heightAt.get(posKey(c.to)) ?? 0
    const tall = edgeShape(c, hf, ht)
    const low = edgeShape(c, endHeight(idAt.get(posKey(c.from)), hf, 'districts', districtOf, slabHeight), endHeight(idAt.get(posKey(c.to)), ht, 'districts', districtOf, slabHeight))
    const curve = tall.curve
    const col = new THREE.Color(c.color)
    const rec: EdgeRec = { id: c.id, curve, packetMats: [], packets: [], pick: null as unknown as THREE.Mesh, label: null as unknown as CSS2DObject, focus: false, chars: 0, path: tall.path, reach: c.dashed ? 0 : c.width * 0.55 * Math.min(scale, MAX_LINE_SCALE), tall, low, dashed: c.dashed, slot: -1, state: RIBBON_STATE.rest }
    // Its light in the ribbons: the cargo's colour; a dashed line (a guess or a plan) the ghost colour. Linear light.
    const rgb = (c.dashed ? new THREE.Color(extras.ghost) : col).toArray()
    const course = (sh: EdgeShape): RibbonLine => ({ from: sh.curve.v0.toArray(), ctrl: sh.curve.v1.toArray(), to: sh.curve.v2.toArray(), dashed: c.dashed, width: c.width, rgb })
    ribbonLines.tall.push(course(tall))
    ribbonLines.low.push(course(low))
    lineRecs.push(rec)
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
    for (let i = 0; i < count; i++) {
      const m = trackBase(new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: c.dashed ? 0.6 : Math.min(1, tubeOpacity * 2.4) }))
      rec.packetMats.push(m)
      const s = new THREE.Mesh(GEO[shape], m)
      s.scale.setScalar(0.7 * Math.min(scale, MAX_LINE_SCALE))
      const t = reduced ? (i + 0.5) / count : Math.random()
      s.position.copy(curve.getPoint(t))
      world.add(s)
      rec.packets.push({ s, t, sp: (c.dashed ? MOTION_HZ.packetLapDashed : MOTION_HZ.packetLap) * (0.75 + Math.random() * 0.5) })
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

  /**
   * Every line drawn in two draw calls (look spec §3.2): the solid ribbon and the dashed one, each one merged mesh of
   * all its lines on the roofs (tall) and another on the slabs (low, the districts tier), sharing one per-vertex state.
   * After every batch of boxes (LINE_ORDER): a building behind a line is drawn before it and never cut by it. An
   * empty ribbon is not drawn.
   */
  function buildRibbonMeshes(): void {
    const tall = buildRibbons(ribbonLines.tall)
    const low = buildRibbons(ribbonLines.low)
    ribbons = (['solid', 'dashed'] as const).map((kind) => {
      const state = new THREE.BufferAttribute(new Float32Array(tall[kind].side.length).fill(RIBBON_STATE.rest), 1)
      state.setUsage(THREE.DynamicDrawUsage)
      const geometryOf = (b: typeof tall.solid): THREE.BufferGeometry => {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(b.position, 3))
        g.setAttribute('aTangent', new THREE.BufferAttribute(b.tangent, 3))
        g.setAttribute('aColor', new THREE.BufferAttribute(b.color, 3))
        for (const [name, a] of [['aSide', b.side], ['aT', b.t], ['aEdge', b.edge], ['aWidth', b.width], ['aAlong', b.along]] as const) g.setAttribute(name, new THREE.BufferAttribute(a, 1))
        g.setAttribute('aState', state)
        g.setIndex(new THREE.BufferAttribute(b.index, 1))
        return g
      }
      const u = ribbonUniforms(kind === 'dashed', kind === 'dashed' ? DASHED_GAIN : tubeOpacity, palette.attention)
      const tallGeo = geometryOf(tall[kind])
      const r: RibbonRec = { mesh: new THREE.Mesh(tallGeo, ribbonMaterial(u)), tall: tallGeo, low: geometryOf(low[kind]), u, lines: tall[kind].lines, state }
      r.mesh.renderOrder = LINE_ORDER
      r.mesh.frustumCulled = false // its vertices move apart on screen, past any bounds their curves have
      r.mesh.visible = r.lines.length > 0
      r.mesh.userData.ribbon = kind
      r.lines.forEach((i, k) => { lineRecs[i].slot = k })
      world.add(r.mesh)
      return r
    })
  }
  /** The ids of the lines ribbon `k` (0 solid, 1 dashed) draws, in its slots. */
  const ribbonIds = (k: number): string[] => (ribbons[k]?.lines ?? []).map((i) => lineRecs[i].id)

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
  /**
   * The city's own points for the overview (its parts, its externals and its platforms' rims) and whether their ground
   * turns a portrait overview (groundTurns), made once per draw: the overview is fitted again on every resize, and a city of thousands of parts made some
   * 50,000 of them each time, whose collection fell inside a pane drag's resizes (96 ms on a Windows runner).
   */
  let overviewBase: { model: SceneModel; pts: V3[]; turns: boolean; names: V3[] } | null = null
  function overviewPoints(model: SceneModel): { pts: V3[]; turns: boolean; names: V3[] } {
    if (overviewBase?.model === model) return overviewBase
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
    // Three points for each district's name (its middle and its two ends), filled in again on each fit.
    const names = model.districts.flatMap((): V3[] => [[0, 0, 0], [0, 0, 0], [0, 0, 0]])
    overviewBase = { model, pts, turns: groundTurns(pts.map((p) => [p[0], p[2]] as const)), names }
    return overviewBase
  }
  function fitOverview(model: SceneModel): void {
    if (model.buildings.length === 0 && model.orbs.length === 0) return
    const base = overviewPoints(model)
    // The names' points go on the end of the city's own and come off again: the city's are not copied.
    const pts = base.pts
    const own = pts.length
    try {
      fitOverviewFrom(model, pts, base.turns, base.names)
    } finally {
      pts.length = own
    }
  }
  /**
   * The overview of `model` fitted in `lens`: the direction it looks from (overviewDir) and the fit (fitView), its names'
   * points filled in place. Reads nothing of the view but `lens`, and writes nothing but the points.
   */
  function overviewFit(model: SceneModel, pts: V3[], turns: boolean, names: V3[], lens: Lens): { fit: ReturnType<typeof fitView>; view: ReturnType<typeof overviewDir> } {
    const view = overviewDir(lens.aspect, turns, lens.wasPortrait)
    const dir = view.dir
    // Each resize fits the overview again: its name points are the draw's own, filled in place, so a
    // pane drag makes no points here (turnGround's quarter turn, written out).
    const put = (i: number, x: number, y: number, z: number): V3 => {
      const p = names[i]
      p[0] = x
      p[1] = y
      p[2] = z
      return p
    }
    const nameX = (d: SceneDistrict): number => d.pos[0] + (view.turned ? d.radius + 4 : 0)
    const nameZ = (d: SceneDistrict): number => d.pos[2] + (view.turned ? 0 : d.radius + 4)
    for (let i = 0; i < model.districts.length; i++) {
      const d = model.districts[i]
      pts.push(put(i * 3, nameX(d), d.pos[1] - 2, nameZ(d))) // the district's name below its rim
    }
    const placed = pts.length
    let fit = fitView(pts, dir, lens.fov, lens.aspect, OVERVIEW_MARGIN, 40)
    // A district's name is its measured half width (DISTRICT_NAME_HALF_PX before it is measured) on
    // each side of its point, whatever the distance: at the fitted distance that is so many world
    // units, so the fit is done again with the name's ends in it (twice: the wider fit makes the name
    // a little wider in the world).
    const side = overviewSide.set(dir[2], 0, -dir[0]).normalize()
    for (let pass = 0; pass < 2 && model.districts.length > 0; pass++) {
      const perPx = (2 * fit.dist * Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2))) / lens.height
      pts.length = placed // the last pass's name ends come off
      for (let i = 0; i < model.districts.length; i++) {
        const d = model.districts[i]
        const half = districtHalfPx(d.id) * perPx
        const y = d.pos[1] - 2 - districtDropPx(d.id) * perPx
        const x = nameX(d)
        const z = nameZ(d)
        pts.push(put(i * 3 + 1, x - side.x * half, y, z - side.z * half), put(i * 3 + 2, x + side.x * half, y, z + side.z * half))
      }
      fit = fitView(pts, dir, lens.fov, lens.aspect, OVERVIEW_MARGIN, 40)
    }
    return { fit, view }
  }
  /**
   * The world's scale against the prototype, from its overview fitted in SCALE_LENS (OF-44, LEAD option B): the world's
   * own, so a pane's size or the resizes before a draw never size its lines and packets. 1 for a world with nothing to fit.
   */
  function worldScale(model: SceneModel, base: typeof overviewBase): number {
    if (base === null || base.model !== model) return 1
    const own = base.pts.length
    try {
      return Math.max(1, Math.sqrt(overviewFit(model, base.pts, base.turns, base.names, SCALE_LENS).fit.dist / PROTO_OVERVIEW))
    } finally {
      base.pts.length = own
    }
  }
  function fitOverviewFrom(model: SceneModel, pts: V3[], turns: boolean, names: V3[]): void {
    const { fit, view } = overviewFit(model, pts, turns, names, { aspect: fitAspect(false), fov: fitFov(false), height, wasPortrait: portrait })
    portrait = view.portrait
    if (view.turned !== turned) {
      turned = view.turned
      // Each district's name sits on the camera's side of its platform.
      for (const d of model.districts) {
        const [nx, nz] = turnGround(0, d.radius + 2, turned)
        districtRecs.get(d.id)?.o.position.set(nx, 0.4, nz)
      }
    }
    const dir = view.dir
    overviewDist = fit.dist
    overviewTarget.set(fit.target[0], fit.target[1], fit.target[2])
    overviewPos.set(overviewTarget.x + dir[0] * overviewDist, overviewTarget.y + dir[1] * overviewDist, overviewTarget.z + dir[2] * overviewDist)
    if (fittingAside) return // a world built off the scene is only measured (fitAside): the reach, stars and planes are the shown one's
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
   * The ground grid follows the overview's last fit (the names measured, the panels' room and the view's size as they
   * are now), on every fit: a draw's, a resize's and a panel's (LEAD's corners ruling, option A). A grid sized once, at
   * the draw, kept the reach of the view the world was drawn in: drawn in a tall narrow pane and restyled in place after
   * the pane widened, its far lines reached the picture's top corners. Only the lines change: the material is kept, so
   * no program is built again. A view with no room keeps the size it had (noRoom).
   */
  function fitGrid(): void {
    if (!grid || noRoom()) return
    const size = groundGridSize(overviewDist)
    if (grid.userData.size === size) return
    const fresh = new THREE.GridHelper(size, size / GRID_CELL, extras.grid, extras.grid)
    // The same geometry object takes the new lines: its buffers freed first (dispose), then three uploads the copied
    // ones on the next frame. The grid is never picked; only pick geometry is reassigned, and only in movePose.
    grid.geometry.dispose()
    grid.geometry.copy(fresh.geometry)
    fresh.geometry.dispose()
    ;([] as THREE.Material[]).concat(fresh.material).forEach((m) => m.dispose())
    grid.userData.size = size
  }
  /**
   * A view with no room (1 pixel or less either way, as the fit read it): its overview stands absurdly far out, so the
   * grid is not fitted to it; it keeps the size it had, and the next fit with room sizes it (OPENDIFF).
   */
  const noRoom = (): boolean => width <= 1 || height <= 1

  /** A district name's own half width (measured; the constant when it cannot be) and the height under its point. */
  function districtLabel(id: string): { w: number; h: number } | undefined {
    const rec = districtRecs.get(id)
    if (!rec) return undefined
    measure([rec.o.element])
    return sizes.get(rec.o.element)
  }
  const districtHalfPx = (id: string): number => districtNameHalf(districtLabel(id)?.w ?? 0, DISTRICT_NAME_HALF_PX)
  const districtDropPx = (id: string): number => (districtLabel(id)?.h ?? 0) / 2

  /**
   * Draws a world (drawWorld), a write of the whole pose (movePose). A line's framing open on the world before (its
   * search under way, or its flight) is asked for again in the new one (Round 13, LR13-4: the rig's reissue looks the line
   * up by its id; one gone from the world ends the framing where the camera is).
   */
  function draw(model: SceneModel, text: SceneText, allEdgeLabels: boolean): void {
    const open = framingOpen()
    const awaited = stage
    movePose(() => drawWorld(model, text, allEdgeLabels))
    if (open) rig.reissue()
    // A build not ready yet that this draw took (a theme change over a world built again as it is): whoever waits for
    // it is never told, so it is begun again. One the draw was asked for is freed by its owner (prepare(null)).
    if (awaited !== null && !awaited.done && stage === null) startStage(awaited.model, awaited.text, awaited.all, awaited.ready)
  }
  /** Whether a framing's shot is still to come: its search under way, or its flight not landed (draw, setExploded). */
  function framingOpen(): boolean {
    return rig.mode() === 'framing' && (looking !== null || rig.flying())
  }
  function drawWorld(model: SceneModel, text: SceneText, allEdgeLabels: boolean): void {
    if (nextTheme !== null) wear(nextTheme)
    if (drawAskedAt === null) drawAskedAt = performance.now()
    // A world drawn again may be the same one changed: its points are made again, by the build's first fit as well.
    overviewBase = null
    // The world built off the scene for this draw (prepare), or built now the same way, swapped in whole at the shown
    // world's place, which is freed (DRAG-RESID option C): the scene is the same either way. What the draw records is
    // set after it: a build that throws leaves the renderer's state, and the world shown, as they were.
    const built = takeStage(model, text, allEdgeLabels) ?? buildNow(model, text, allEdgeLabels)
    swapWorld(built.bank)
    dressTier() // the tier may have changed since the build began
    programsDue = true
    primeVariants() // the old world's materials (retired) still hold the programs: none built again unless the lights changed
    rehomePulse() // a pulse under way goes on in the new world's ribbon
    // The first world drawn arrives, unless motion is reduced or the tier is Flat (look spec §3.8); never a later one.
    if (arrivalAsked && model.districts.length > 0) {
      arrivalAsked = false
      if (!reduced && look !== 'flat') arrival = { from: null, drawn: false }
    }
    newLayout() // a line close-up is searched again in the new city
    lastModel = model
    lastText = text
    allLabels = allEdgeLabels
    changes.settle() // the objects rising or pulsing were freed with the old world: they settle where they are
    solids = null
    scene.background = new THREE.Color(theme.background)
    fog.color.set(theme.background)
    bloomStrength = extras.bloom * Math.max(MIN_BLOOM, busy) // a busy city glows less
    if (bloom) bloom.strength = bloomStrength
    // Its material freed once the next frame is drawn (retiredMats): the new grid takes its program. A draw in a view
    // with no room keeps the grid's size (noRoom; the least, 700, before any grid).
    const keptGridSize = grid ? (grid.userData.size as number) : groundGridSize(0)
    if (grid) { scene.remove(grid); grid.geometry.dispose(); retiredMats.push(...([] as THREE.Material[]).concat(grid.material)); grid = null }

    // Again, now the district names are in the page: the fit keeps their measured widths clear (from the points the
    // build's first fit made of this same world).
    if (built.base) overviewBase = { ...built.base, model }
    fitOverview(model)
    // The grid sized by that last fit, as every fit after sizes it (fitGrid): never by the build's first fit, made
    // before the names were measured, so a frame's grid is the view's, whatever draw or resize came before.
    const gridSize = noRoom() ? keptGridSize : groundGridSize(overviewDist)
    grid = new THREE.GridHelper(gridSize, gridSize / GRID_CELL, extras.grid, extras.grid)
    grid.userData.size = gridSize
    grid.position.y = -1.3
    const gm = grid.material as THREE.Material
    gm.transparent = true
    gm.opacity = extras.gridOpacity
    grid.renderOrder = BACKDROP_ORDER // shows through the platforms above it
    scene.add(grid)
    // A district drawn again under its name (a regroup redraws in place) keeps the name's place: a name on show stays on
    // the keep gap rather than competing as new, where one could drop. A renamed one, and every other key (the last
    // draw's labels by their turn), competes as new. Set after the swap, with what the draw records: a build that throws
    // leaves the shown world's names where they were placed.
    const names = new Set(labels.filter((l) => l.kind === 'district').map((l) => l.key))
    placed = new Map([...placed].filter(([k]) => names.has(k)))
    if (explodedId !== null && (nodes.get(explodedId)?.orb ?? true)) explodedId = null
    for (const n of nodes.values()) n.exploded = n.id === explodedId && !n.orb
    // After the open building is settled: a building gone from the new world no longer thickens it.
    fogTarget = fogFor()
    fog.density = fogTarget
    applyFocus()
    retier() // tiered at once for the new world's overview and the parts it still has asked for (world-hang :127)
    holo.build(stageMarks(model, palette, 'high'), model.districts.map((d) => d.radius), look)
    fitStage()
    if (arrival) showArrival(arrivalTime(arrival)) // the new world's materials stand where the arrival is
    // The new labels placed and shown now: clearWorld took the last draw's out of the page, and the next frame may be
    // a while (a software frame held for the GPU); a redraw never leaves the view without its names.
    placeLabelsNow()
    trimRetired()
    wake()
  }

  /**
   * The world drawn now in the looks `model` gives it (ThreeRenderer.restyle). Each building whose look, ring or heat
   * changed is recoloured as buildBuilding would draw it, its ring and fog veil added or taken where buildBuilding puts
   * them, and the slabs are built again in their place when what they show changed; nothing else is touched.
   */
  /** Whether the last restyle changed any look (its wake note's `changed`). */
  let lastRestyled = false
  function restyle(model: SceneModel, text: SceneText, allEdgeLabels: boolean): boolean {
    lastRestyled = false
    const was = lastModel
    if (!was || !lastText || !restylable(was, model, lastText, text)) return false
    const renamed = allEdgeLabels !== allLabels
    allLabels = allEdgeLabels
    lastModel = model
    lastText = text
    let restyled = false
    model.buildings.forEach((b, i) => {
      const before = was.buildings[i]
      // restylable: the same ids in the same order, each drawn by the last draw.
      if (before.look === b.look && before.ring === b.ring && before.heat === b.heat) return
      restyleBuilding(nodes.get(b.id) as NodeRec, before, b, hueColor(hueAt(model, b.pos)))
      restyled = true
    })
    if (!deepEqual(slabSignals(slabLooks.map((sg) => sg.id), model.buildings, districtOf), slabLooks)) { rebuildSlabs(model); restyled = true }
    // The same looks again (a status-only world: the CI dot changed, nothing drawn did): nothing to regroup or draw,
    // so the loop asleep at rest stays asleep (A2.1, world-responsive :1147).
    lastRestyled = restyled || renamed
    if (!lastRestyled) return true
    if (restyled) applyFocus() // the new opacities, under the focus there is; regroups the batches, which read the new glow and seams
    if (renamed) placeLabelsNow() // as a draw does: the next frame may be a while
    trimRetired()
    wake()
    return true
  }

  /** `o`, a child of `parent`, moved to `at` among its children: where a draw would have added it. */
  function placeChild(parent: THREE.Object3D, o: THREE.Object3D, at: number): void {
    const list = parent.children
    list.splice(list.indexOf(o), 1)
    list.splice(at, 0, o)
  }

  function restyleBuilding(n: NodeRec, before: SceneBuilding, b: SceneBuilding, col: THREE.Color): void {
    const look = floorLook(b, col)
    // A planned (wire) part and a removed (fading) one go into and out of the fog in place too (OF-35, restylable):
    // what buildBuilding draws differently for them, the fill's depth, the ghost seams' pulse and the fading, follows.
    const ghost = b.look === 'wire'
    const wasGhost = before.look === 'wire'
    const fading = b.look === 'fading'
    n.floors.forEach((_, k) => {
      const fill = n.mats[2 * k] as THREE.MeshStandardMaterial // per floor: its fill, then its seams (buildBuilding)
      fill.emissive.copy(look.glow)
      changes.setGlow(fill, look.glowAt) // a pulse under way goes on round the new glow
      fill.userData.base = look.opacity // applyFocus sets the opacity from it
      fill.userData.depth = writesDepth(!ghost, 1, fading) // buildBuilding's depthWrite, which trackBase keeps; applyFocus sets it
      const seam = n.mats[2 * k + 1] as THREE.LineBasicMaterial
      seam.color.copy(look.seam)
      if (ghost !== wasGhost) {
        seam.userData.base = ghost ? 0.6 : 1
        if (ghost) ghostMats.push(seam) // pulsed as a planned part's seams are (the loop), applyFocus no longer sets it
        else ghostMats = ghostMats.filter((x) => x !== seam)
      }
    })
    // What the slab shader reads per instance is buildBuilding's slabOf: the restyled building's hue, heat, look and glow
    // (its stack stays); the batches read it when applyFocus regroups them (LOOKB: the merge of A2.1's restyle with the hologram slabs).
    for (const p of parts) {
      if (p.node !== n) continue
      p.mesh.userData.slab = { ...(p.mesh.userData.slab as SlabData), hue: col, heat: Math.min(1, Math.max(0, b.heat)), name: b.look, look: LOOK_CODE[b.look], glow: look.glowAt }
    }
    // buildBuilding's order in the group: the floors, the flow column and its dots, the outline shell, the ring, the
    // veil; and in its materials: each floor's fill and seams, the flow column's, the outline's, the ring's.
    const ringAt = n.floors.length + (n.flow ? 1 + n.flow.dots.length : 0) + (b.outline ? 1 : 0)
    if (before.ring !== b.ring) {
      if (b.ring) {
        const ring = sealRing(n, b.height)
        placeChild(n.group, ring, ringAt)
        n.mats.pop() // sealRing put its material last
        n.mats.splice(2 * n.floors.length + (n.flow ? 1 : 0) + (b.outline ? 1 : 0), 0, ring.material as THREE.Material)
      } else {
        const ring = ringOf.get(b.id) as THREE.Mesh
        const m = ring.material as THREE.Material
        n.group.remove(ring)
        ring.geometry.dispose()
        retiredMats.push(m)
        n.mats = n.mats.filter((x) => x !== m)
        seals = seals.filter((x) => x !== ring)
        ringOf.delete(b.id)
      }
    }
    if ((before.look === 'fog') !== (b.look === 'fog')) {
      if (b.look === 'fog') {
        const veil = fogCloud(n, b.height, false)
        veil.forEach((s, j) => placeChild(n.group, s, ringAt + (b.ring ? 1 : 0) + j))
        veilOf.set(b.id, veil)
      } else {
        const veil = veilOf.get(b.id) as THREE.Sprite[]
        for (const s of veil) n.group.remove(s)
        for (const m of new Set(veil.map((s) => s.material))) retiredMats.push(m) // one for the cloud; its map is the shared fog texture
        fogSprites = fogSprites.filter((x) => !veil.includes(x))
        veilOf.delete(b.id)
      }
    }
    // A fading part's materials, all of them, as buildBuilding leaves them: the loop pulses them out, none writes depth.
    if ((before.look === 'fading') !== fading) {
      for (const m of n.mats) if (fading) m.userData.fading = true; else delete m.userData.fading
      if (fading) fadeMats.push(...n.mats)
      else fadeMats = fadeMats.filter((m) => !n.mats.includes(m))
    }
  }

  /** The plates' far-away signals from the slabs' (slabLooks): a draw sends them, and a restyle that rebuilds the slabs sends them again (LOOKB: A2.1's restyle with the hex plates). */
  function sendPlateSignals(): void {
    plates?.setSignals(new Map(slabLooks.map((sg) => [sg.id, { heat: sg.heat, look: LOOK_CODE[slabLook(sg)], outline: sg.outline }])))
  }

  /** The slabs built again for `model`, where the last draw put them, shown at the tier laid out now. */
  function rebuildSlabs(model: SceneModel): void {
    const old: THREE.Object3D[] = [...slabMeshes, ...slabLines]
    const at = world.children.indexOf(old[0]) // a district's slab is always there when slabLooks has one
    const oldMats = new Set<THREE.Material>()
    for (const o of old as Array<THREE.Mesh | THREE.LineSegments>) {
      world.remove(o)
      o.geometry.dispose() // a slab's own geometry (its hexagon cloned for its per-slab attributes, its outline built per draw): none of these is shared
      const m = o.material as THREE.Material
      retiredMats.push(m) // freed once the new slabs are drawn, which take its program (keepProgram)
      oldMats.add(m)
    }
    for (const im of slabMeshes) im.dispose()
    fadeMats = fadeMats.filter((m) => !oldMats.has(m))
    ghostMats = ghostMats.filter((m) => !oldMats.has(m))
    farPickables = farPickables.filter((o) => !old.includes(o))
    slabMeshes = []
    slabLines = []
    buildSlabs(slabsFor(model.districts, model.buildings), model, districtOf)
    sendPlateSignals()
    const made: THREE.Object3D[] = [...slabMeshes, ...slabLines]
    world.children.splice(world.children.length - made.length, made.length)
    world.children.splice(at, 0, ...made)
    for (const o of made) o.visible = appliedTier === 'districts'
    farPickables.push(...slabMeshes)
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
    /** The arrival's start of each vertex of a slab's lines: its district's (arrivingLines grows them with the slab). */
    const linesArrive = (counts: number[], of: Slab[]): THREE.BufferAttribute => {
      const at = new Float32Array(counts.reduce((n, c) => n + c, 0))
      let o = 0
      counts.forEach((c, k) => { at.fill(arriveOf.get(of[k].id) as number, o, o + c); o += c }) // a slab is a district's (slabsFor)
      return new THREE.BufferAttribute(at, 1)
    }
    // A hidden district (test only) has its fill drawn and no outline, seams or ring.
    const outlined = (i: number): boolean => !hiddenDistricts.has(slabs[i].id)
    for (const [look, idx] of byLook) {
      const fading = look === 'fading'
      // The hologram slab (look spec §3.2), its edges the outline and seam lines below; it writes no depth.
      const sg = addSlabAttributes(UNIT_HEX.clone(), idx.length, false)
      const im = new THREE.InstancedMesh(sg, hologram.material(false), idx.length)
      im.userData.slabIds = idx.map((i) => slabs[i].id)
      // The outline, and a seam round the slab at every floor (slabSeams): six segments each.
      const seams = idx.map((i) => slabSeams(slabs[i].height))
      const count = idx.reduce((n, i, j) => n + (outlined(i) ? rim.count + seams[j].length * 12 : 0), 0)
      const pos = new Float32Array(count * 3)
      const cols = new Float32Array(pos.length)
      let o = 0
      idx.forEach((i, j) => {
        const sl = slabs[i]
        bm.compose(bv.set(sl.x, sl.y, sl.z), bq, bsc.set(sl.radius, sl.height, sl.radius))
        im.setMatrixAt(j, bm)
        const col = hueColor(hue.get(sl.id) as number) // a slab is a district's (slabsFor): it has a hue
        // Its district's hue, warmed by its hottest building's heat in the shader, in its look.
        im.setColorAt(j, col)
        writeSlab(sg, j, { state: 0, heat: slabLooks[i].heat, stack: 0, look: LOOK_CODE[look], arrive: arriveOf.get(sl.id) as number })
        if (!outlined(i)) return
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
          for (let k = 0; k < HEX_SIDES; k++) {
            for (const c of [k, k + 1]) {
              const a = (c / HEX_SIDES) * Math.PI * 2
              put(sl.x + Math.sin(a) * sl.radius, sl.y + h, sl.z + Math.cos(a) * sl.radius)
            }
          }
        }
      })
      slabsWritten(sg)
      im.computeBoundingSphere()
      // On the plates (drawn before it) and under the lines (LINE_ORDER, after it).
      im.renderOrder = LINE_ORDER / 2
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3))
      g.setAttribute('aArrive', linesArrive(idx.map((i, j) => (outlined(i) ? rim.count + seams[j].length * 12 : 0)), idx.map((i) => slabs[i])))
      const lm = arrivingLines(trackBase(new THREE.LineBasicMaterial({ vertexColors: true, transparent: fading, depthWrite: !fading })), hologram.uniforms.uArrive)
      const lines = new THREE.LineSegments(g, lm)
      lines.renderOrder = LINE_ORDER / 2
      if (fading) fadeMats.push(lm) // pulses out with the buildings it stands for (the slab with the look's uFade)
      slabMeshes.push(im)
      slabLines.push(lines)
    }
    // A planned or changed part under a slab: the proposed-colour outline its buildings wear, round the slab.
    const ringed = slabs.filter((_, i) => slabLooks[i].outline && outlined(i))
    if (ringed.length > 0) {
      const pos = new Float32Array(ringed.length * rim.count * 3)
      let o = 0
      for (const sl of ringed) {
        bm.compose(bv.set(sl.x, sl.y, sl.z), bq, bsc.set(sl.radius * OUTLINE_SCALE, sl.height * OUTLINE_SCALE, sl.radius * OUTLINE_SCALE))
        for (let k = 0; k < rim.count; k++, o += 3) bv.fromBufferAttribute(rim, k).applyMatrix4(bm).toArray(pos, o)
      }
      const om = arrivingLines(trackBase(new THREE.LineBasicMaterial({ color: extras.ghost, transparent: true, opacity: 0.8 })), hologram.uniforms.uArrive)
      ghostMats.push(om) // pulses as a building's outline does
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      g.setAttribute('aArrive', linesArrive(ringed.map(() => rim.count), ringed))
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
   * right after a focus (before the next frame) must pick what that focus draws. `walk` false (a camera or
   * the overview moved between frames: onControlChange, reframe) sets the tier a pick reads and leaves the scene's
   * layout (applyTier, a walk over every part) to the next frame: once however often the hand took the camera back
   * and forth over a tier's edge since, as heldTier holds no margin there (the spec's fixed ZOOM_FAR and ZOOM_NEAR).
   */
  function retier(walk = true): void {
    const asked = focusHeld || (selectedId !== null && (nodes.has(selectedId) || edges.has(selectedId)))
    tier = heldTier(zoomTierAt(camera.position.distanceTo(controls.target) / overviewDist), asked)
    if (walk) applyTier()
  }
  function applyTier(): void {
    if (tier === appliedTier) return
    // The lines' other shapes, and the buildings shown or not: a new pose of the world.
    movePose(() => tierWorld(tier === 'districts'))
  }
  function tierWorld(far: boolean): void {
    appliedTier = tier
    for (const n of nodes.values()) {
      if (n.orb) continue
      n.group.visible = ownTier(n.id, tier, districtOf) !== 'districts'
    }
    for (const o of [...slabMeshes, ...slabLines]) o.visible = far
    plates?.setFar(far)
    for (const e of edges.values()) {
      const sh = far ? e.low : e.tall
      e.curve = sh.curve
      e.path = sh.path
      e.pick.geometry = sh.pickGeo
      e.label.position.copy(sh.label)
      for (const pk of e.packets) pk.s.position.copy(sh.curve.getPoint(pk.t))
    }
    for (const r of ribbons) r.mesh.geometry = far ? r.low : r.tall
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
      e.state = !f ? RIBBON_STATE.rest : on ? RIBBON_STATE.lit : RIBBON_STATE.dimmed
      for (const m of e.packetMats) {
        const base = m.userData.base as number
        m.opacity = f ? (on ? Math.min(1, base * 1.9) : base * 0.06) : base
      }
    }
    // The ribbons' state, written in place: a hover or a focus builds nothing again.
    for (const r of ribbons) if (writeRibbonState(r.lines, (i) => lineRecs[i].state, r.state.array as Float32Array)) r.state.needsUpdate = true
    lightOrbs()
    regroup = true // the slab states the batches carry
    aimPlates()
  }

  /** Where each plate's focus goes (plateFocusTarget): lit when a part on it is in focus or hovered, selected with its part. */
  function aimPlates(): void {
    if (!plates) return
    const on = (id: string | null): string | undefined => (id === null ? undefined : districtOf.get(id) ?? id)
    const lit = new Set<string | undefined>([on(hoveredId)])
    for (const id of focus?.ids ?? []) lit.add(on(id))
    const sel = on(selectedId)
    plates.setTargets((id) => plateFocusTarget(focus !== null, lit.has(id), sel === id))
  }

  /**
   * The selection mark (look spec §3.5): the base ring, which turns and pulses, and in it the hex ring round it and the
   * light column up the part, in D1's ice-white. Each ring lies in a stroke of the theme's background, drawn before it
   * and after the column (SELECT_ORDER), so the mark keeps 3:1 against the brightest lit slab behind it (§7).
   */
  function buildSelectionMark(): void {
    const c = selectColors(palette)
    const R = SELECT_RING
    const ring = (radius: number, tube: number, radial: number, sides: number, role: 'core' | 'separator'): THREE.Mesh => {
      const m = new THREE.Mesh(
        new THREE.TorusGeometry(radius, tube, radial, sides),
        // The stroke is the background as it is, not tone mapped; the core is tone mapped, so it never burns white.
        // Neither fogs: the mark reads the same however far off the part stands.
        new THREE.MeshBasicMaterial({ color: role === 'core' ? c.core : c.separator, transparent: true, depthWrite: false, fog: false, toneMapped: role === 'core' }),
      )
      m.renderOrder = SELECT_ORDER[role]
      m.userData.select = role
      return m
    }
    selRing = ring(R.radius, R.tube, 10, 64, 'core')
    selRing.add(ring(R.radius, R.tube + R.stroke, 10, 64, 'separator'))
    selRing.add(ring(R.hexRadius, R.hexTube, 4, 6, 'core'), ring(R.hexRadius, R.hexTube + R.stroke, 4, 6, 'separator'))
    // The column stands up from the ring (which lies flat: rotation.x a quarter turn), its foot at 0 and its top at 1.
    const column = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 32, 1, true).translate(0, 0.5, 0), selectColumnMaterial(selectColumnUniforms(c.core)))
    column.rotation.x = -Math.PI / 2
    column.renderOrder = SELECT_ORDER.column
    column.userData.select = 'column'
    selRing.add(column)
    selRing.rotation.x = Math.PI / 2
    selRing.visible = false
    world.add(selRing)
  }

  // ---------------- signs over parts and lines in trouble ----------------
  let marks: readonly WorldMark[] = []
  /** Made with the first sign, so a map without one draws nothing more. Outside `world`: a redraw keeps them. */
  let drawnMarks: { mesh: THREE.InstancedMesh; signs: Map<string, { o: CSS2DObject; color: THREE.Color }> } | null = null
  function dropMarks(): void {
    if (!drawnMarks) return
    const { mesh, signs } = drawnMarks
    drawnMarks = null
    scene.remove(mesh, ...[...signs.values()].map((s) => s.o))
    mesh.geometry.dispose()
    ;(mesh.material as THREE.Material).dispose()
    mesh.dispose()
  }
  function setMarks(next: readonly WorldMark[]): boolean {
    if (deepEqual(marks, next)) return false
    marks = next
    dropMarks()
    if (next.length > 0) {
      const mesh = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, fog: false }), next.length)
      mesh.name = 'marks'
      mesh.frustumCulled = false // its instances move; three keeps the bounds of the first frame
      scene.add(mesh)
      const signs = new Map<string, { o: CSS2DObject; color: THREE.Color }>()
      for (const m of next) {
        const el = document.createElement('div')
        el.className = 'lw-mark'
        el.dataset.part = m.id
        el.style.borderColor = MARK_COLORS[m.level]
        if (m.name !== '') el.appendChild(document.createElement('b')).textContent = m.name
        el.append(m.text)
        el.addEventListener('click', (ev) => { ev.stopPropagation(); opts.onEdgeLabel?.(m.id) })
        const o = new CSS2DObject(el)
        o.visible = false
        scene.add(o)
        signs.set(m.id, { o, color: new THREE.Color(MARK_COLORS[m.level]) })
      }
      drawnMarks = { mesh, signs }
    }
    wake()
    return true
  }
  const markAt = new THREE.Vector3()
  const markTurn = new THREE.Quaternion()
  const markSize = new THREE.Vector3()
  const markM = new THREE.Matrix4()
  /** Stands each beacon and sign over its part as it is drawn now, larger from far away; returns the signs of those drawn. */
  function placeMarks(): Map<string, CSS2DObject> {
    const on = new Map<string, CSS2DObject>()
    if (!drawnMarks) return on
    const { mesh, signs } = drawnMarks
    for (const [id, { o, color }] of signs) {
      const n = nodes.get(id)
      const line = edges.get(id)
      if (n) {
        n.group.getWorldPosition(markAt)
        markAt.y += n.height
      } else if (line) line.label.getWorldPosition(markAt)
      else continue
      const size = Math.min(MARK_MAX, Math.max(MARK_MIN, markAt.distanceTo(camera.position) * MARK_SHARE))
      markAt.y += size * 2
      mesh.setMatrixAt(on.size, markM.compose(markAt, markTurn, markSize.set(size * 0.7, size, size * 0.7)))
      mesh.setColorAt(on.size, color)
      o.position.copy(markAt).y += size * 2
      on.set(id, o)
    }
    mesh.count = on.size
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    return on
  }

  function placeRing(): void {
    lightOrbs()
    if (!selRing) return
    const n = selectedId === null ? undefined : nodes.get(selectedId)
    // A building hidden under its district's slab (the districts tier) shows no ring.
    selRing.visible = !!n && (n.orb || tier !== 'districts')
    if (n) {
      selRing.position.copy(n.group.position)
      selRing.position.y += n.orb ? -0.2 : 0.15
      // The column is as tall as the part and SELECT_COLUMN_OVER over it, as wide as an orb or a floor.
      const w = n.orb ? ORB_R * 1.2 : FLOOR_W * 0.75
      ;(selRing.children[3] as THREE.Mesh).scale.set(w, n.height + SELECT_COLUMN_OVER, w)
    }
  }

  // ---------------- camera ----------------
  /** Where a framing puts the camera, and what it looks at. */
  interface Shot { pos: THREE.Vector3; target: THREE.Vector3 }
  type LineSearchOut = Shot & { clear: boolean; points: V3[] }
  /**
   * A line's search (lineSearch), a step its cheap tests of one look or one probe ray (endsHidden); or a kept look's
   * check and the search after it (lineLook), `held` when the kept look passed its check and nothing was searched.
   */
  type LineSearch = Generator<void, LineSearchOut & { held?: true }, void>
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
    return shotOfAll(ids, c, Math.max(30, spread * 2.2) * Math.hypot(1, 0.5), from)
  }
  function frame(ids: string[], instant: boolean, around?: string[]): Promise<void> {
    const from = camera.position.clone().sub(controls.target)
    dropLook() // a search for the framing before is never applied
    lineShots.clear() // a new framing looks from the camera's side as it is now: a line is searched again
    endTurn() // a flight ends the idle turn
    const flight = rig.frame({ ids: [...ids], around, from }, instant)
    wake()
    return flight
  }
  /** A panel opened, closed or changed size: the picture eases to the new free area and the camera follows. */
  function reframe(): void {
    dropLook() // the search under way was for the panels before: the check below starts one for these, under its rules
    wake()
    applyView(false)
    if (!lastModel) return
    fitOverview(lastModel)
    fogTarget = fogFor()
    // While a resize's size has yet to hold (its settle pending), the panel's change only re-aims: the settle checks
    // the look once, at the size the view comes to rest at, not at each size a divider passes on the way. A hidden
    // host's look is never checked (hidden).
    recheck = timers.settle === null && !hidden()
    try {
      rig.refit()
    } finally {
      recheck = false
    }
    retier(false) // the overview fitted again: a camera left where it is is tiered at once for it (world-hang :127)
  }

  /**
   * Several parts and lines together, looking at `target`: each part whole, from the ground to its name, and each
   * line's middle. Never closer than `least`, and no further off than the overview unless `least` is. Two parts of
   * which one would hide the other are looked at from the side instead.
   */
  function shotOfAll(ids: string[], target: THREE.Vector3, least: number, from: THREE.Vector3): Shot {
    const h = sideOf(from)
    const parts = ids.flatMap((id) => nodes.get(id)?.group.position ?? [])
    if (parts.length === 2) {
      const [dx, dz] = [parts[1].x - parts[0].x, parts[1].z - parts[0].z]
      const across = dx * h.z - dz * h.x
      if (Math.abs(across) < FLOOR_W) h.copy(sideOf(new THREE.Vector3(dz, 0, -dx).multiplyScalar(across > 0 ? -1 : 1)))
    }
    const dir = new THREE.Vector3(h.x, 0.5, h.z).normalize()
    const pts: V3[] = []
    const names: V3[] = []
    for (const id of ids) {
      const n = nodes.get(id)
      const mid = edges.get(id)?.curve.getPoint(0.5)
      if (n) { pts.push(n.group.position.toArray()); names.push([n.anchor.x, n.anchor.y + 3, n.anchor.z]) } else if (mid) pts.push(mid.toArray())
    }
    const fitAt = (all: V3[]): { dist: number } => ({ dist: Math.max(least, Math.min(overviewDist, fitDistance(all, target.toArray(), dir.toArray(), fitFov(), fitAspect(), CLOSE_UP_MARGIN))) })
    return { pos: target.clone().addScaledVector(dir, withNameRoom(pts.concat(names), names, dir, fitAt).dist), target }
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

  /**
   * The work a step of a line's search spends (Round 13, LR13-1), in units: a building or orb tested, a line's point
   * walked, a pick ball placed, a matrix worked out (MATRIX_UNITS), a probe point projected (PROBE_UNITS), an object a
   * ray is cast at (RAY_UNITS and TRIANGLE_UNITS a triangle of its pick shape). Each piece of work is charged before it
   * is done: one that would take the step past `unitCap` (LOOK_UNITS) yields first, so the slice's deadline is checked
   * between any two pieces, and no step holds the thread longer than the cap's worth of work, however big the world.
   * A step that has spent nothing does its piece whatever it costs, so the search always moves on.
   */
  const unitCap = opts.lookUnits ?? LOOK_UNITS
  let units = 0
  /** Whether `n` more units would take the step under way past the cap (a step that has spent none never is). */
  const full = (n: number): boolean => units > 0 && units + n > unitCap
  /**
   * Runs `run` to its end at once, for a caller that needs the answer now (a click's pick), each of its steps counted
   * from 0. The search's units need no saving round it: pick() is never reached inside a generator step, as a step
   * calls no host code but the test hooks (lookMeasure, lookSearch; pinned by the static test in threeRenderer.r13),
   * and every step, the search's (sliceOf) or a drain's, sets units to 0 before it runs.
   */
  function drain<T>(run: Generator<void, T, void>): T {
    for (;;) {
      units = 0
      const r = run.next()
      if (r.done) return r.value
    }
  }

  /** The building or orb standing at a line's end: the nearest one across the ground, if any is that near. */
  function* nodeNear(p: THREE.Vector3): Generator<void, NodeRec | null, void> {
    let best: NodeRec | null = null
    let bestD = FLOOR_W * 1.5
    for (const n of nodes.values()) {
      if (full(1)) yield
      units++
      const d = Math.hypot(n.group.position.x - p.x, n.group.position.z - p.z)
      if (d < bestD) { best = n; bestD = d }
    }
    return best
  }

  /** Whether a camera at `p` would stand inside a building or an orb (or just above its roof). */
  function* insideAny(p: THREE.Vector3): Generator<void, boolean, void> {
    for (const n of nodes.values()) {
      if (full(1)) yield
      units++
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
   * nothing but the walls next to it, or the underside of the lines passing just over it. The other lines' balls are
   * the measure's (`m`), taken on the pose and tier it was taken on.
   */
  function* clearOf(m: Measure, eye: THREE.Vector3, target: THREE.Vector3, skip: EdgeRec): Generator<void, boolean, void> {
    const need = eye.distanceTo(target) * LINE_CLEAR
    for (const e of edges.values()) {
      if (e === skip) continue
      if (full(1)) yield
      units++
      // A line whose bounds stay `need` away has no point nearer: only a line near the eye is walked point by point.
      if ((m.spheres.get(e) as THREE.Sphere).distanceToPoint(eye) >= need) continue
      if (full(e.path.length)) yield
      units += e.path.length
      if (e.path.some((p) => p.distanceTo(eye) < need)) return false
    }
    for (const n of nodes.values()) {
      if (full(1)) yield
      units++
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
  /** A line's end as its close-up tests it: the building or orb, its probe points (lineProbes) and a ball holding them all. */
  interface LineEnd { node: NodeRec; probes: THREE.Vector3[]; ball: THREE.Sphere }
  /**
   * Balls round each pick shape's triangles, PICK_CHUNK of them a ball ([x, y, z, radius] each, in the shape's own
   * space), kept for as long as the shape: a line's long pick tube is then near a sight line only where one of its
   * stretches is, not wherever its one big bounding ball reaches (most of a busy city's lines).
   */
  const chunkBallsOf = new WeakMap<THREE.BufferGeometry, Float64Array>()
  /** A pick shape's index: every pick shape (a floor's box, an orb's sphere, a line's tube) is indexed (chunksOf). */
  const indexOf = (geo: THREE.BufferGeometry): THREE.BufferAttribute => geo.getIndex() as THREE.BufferAttribute
  /** What working out a shape's balls costs (chunksOf): reading each of its corners, twice over. */
  function chunkCost(geo: THREE.BufferGeometry): number {
    if (chunkBallsOf.has(geo)) return 1
    return 2 * Math.max(indexOf(geo).count, geo.getAttribute('position').count)
  }
  function chunksOf(geo: THREE.BufferGeometry): Float64Array {
    const known = chunkBallsOf.get(geo)
    if (known) return known
    const at = geo.getAttribute('position')
    const ix = indexOf(geo)
    const corners = ix.count
    const tris = Math.ceil(corners / 3 / PICK_CHUNK)
    if (tris === 1) {
      // A floor's box: its own bounding ball (worked out once: the shape is kept).
      geo.computeBoundingSphere()
      const b = geo.boundingSphere as THREE.Sphere
      const one = new Float64Array([b.center.x, b.center.y, b.center.z, b.radius])
      chunkBallsOf.set(geo, one)
      return one
    }
    // Each chunk's ball as THREE.Sphere.setFromPoints gives it, bit for bit, with no Vector3 per corner (pickCapsules).
    const out = chunkBalls(at, ix, PICK_CHUNK)
    chunkBallsOf.set(geo, out)
    return out
  }
  /** The pick tubes whose capsules (pickCapsules.capsulesOf, kept with the shape) castSteps has taken. */
  const capsTaken = new WeakSet<THREE.BufferGeometry>()
  /** What taking a tube's capsules costs (castSteps): reading each of its corners, twice over, the first time. */
  function capsCost(geo: THREE.BufferGeometry): number {
    if (capsTaken.has(geo)) return 1
    return 2 * Math.max(indexOf(geo).count, geo.getAttribute('position').count)
  }
  /** The tube's inverse matrix and the pick ray in its space (castSteps), worked out and read within one step. */
  const meetInverse = new THREE.Matrix4()
  const meetRay = new THREE.Ray()
  /** How many triangles a ray cast at `o` may test (its pick shape's, all of them at worst). */
  function trianglesOf(o: THREE.Object3D): number {
    const geo = (o as THREE.Mesh).geometry
    return Math.ceil(indexOf(geo).count / 3)
  }
  /**
   * The world as a line's search measures it (Round 13, LR13-1 and LR13-2), once per pose of the world and tier
   * (`key`: poseVersion alone, which a tier changed always moves too: appliedTier is written only inside movePose, in
   * tierWorld and clearWorld, and movePose bumps poseVersion; the static test "every write to pick geometry is a
   * movePose call" in threeRenderer.r13.test.ts pins it) and shared by every search and check on that pose: the pick objects (`objs`, the
   * pick list as it stood), their matrices worked out, their shapes' balls in the world (`balls`: pick object i's from
   * `from[i]` up to `from[i + 1]`), the objects of each building, orb and line gathered in a ball round all of theirs
   * (`groups`: a sight line that passes wide of a tower is not tested against each of its floors), and a ball round
   * each line's path (`spheres`, for clearOf). It is taken in steps of the search (`run`, until it ends), charged as it
   * goes, and a search that meets it half taken goes on with it. A key that no longer matches is never read: the next
   * search takes the world again.
   */
  interface Measure {
    key: number
    objs: THREE.Object3D[]
    run: Generator<void, void, void> | null
    balls: Float64Array
    from: Int32Array
    groups: Array<{ ball: THREE.Sphere; members: number[] }>
    spheres: Map<EdgeRec, THREE.Sphere>
  }
  let worldMeasure: Measure | null = null
  /** The world's measure for its pose and tier now (Measure): the one kept, finished first if it is still being taken, or a new one. */
  function* measured(): Generator<void, Measure, void> {
    const key = poseVersion
    if (!worldMeasure || worldMeasure.key !== key) {
      const m: Measure = { key, objs: pickables.slice(), run: null, balls: new Float64Array(0), from: new Int32Array(1), groups: [], spheres: new Map() }
      m.run = measureWorld(m)
      worldMeasure = m
    }
    const m = worldMeasure
    // The run is shared (a search dropped part way through it leaves it suspended, and the next search finishes it),
    // which holds only because no search is ever ended by its generator's return() or throw(): a search is dropped by
    // being forgotten (dropLook). A return() would end the run too, half done, `m.run` still set, and every later
    // search would take its half-filled bounds (Opus R13-4): end a search only by forgetting it.
    if (m.run) yield* m.run
    return m
  }
  /** Takes the world's measure `m` (Measure), a part at a time, each piece charged (the units). */
  function* measureWorld(m: Measure): Generator<void, void, void> {
    opts.lookMeasure?.()
    const { objs } = m
    // Each pick object's matrix in the world, worked out down its chain of parents from the first not yet placed
    // (three's updateMatrixWorld from the root, done here a chain at a time): its rays and its balls are the pose's.
    // Nothing in the world turns an object's matrixAutoUpdate off, so every matrix is made from its position.
    const placed = new Set<THREE.Object3D>()
    const chain: THREE.Object3D[] = []
    for (const o of objs) {
      chain.length = 0
      for (let q: THREE.Object3D | null = o; q && !placed.has(q); q = q.parent) chain.push(q)
      if (full(chain.length * MATRIX_UNITS)) yield
      units += chain.length * MATRIX_UNITS
      for (let k = chain.length - 1; k >= 0; k--) {
        const q = chain[k]
        q.updateMatrix()
        if (q.parent) q.matrixWorld.multiplyMatrices(q.parent.matrixWorld, q.matrix)
        else q.matrixWorld.copy(q.matrix)
        placed.add(q)
      }
    }
    yield
    // Each shape's balls in its own space (kept with the shape: worked out once), and where each object's start.
    const own: Float64Array[] = []
    const from = new Int32Array(objs.length + 1)
    for (let i = 0; i < objs.length; i++) {
      const geo = (objs[i] as THREE.Mesh).geometry
      const cost = chunkCost(geo)
      if (full(cost)) yield
      units += cost
      own.push(chunksOf(geo))
      from[i + 1] = from[i] + own[i].length / 4
    }
    yield
    // The balls in the world.
    const balls = new Float64Array(from[objs.length] * 4)
    for (let i = 0; i < objs.length; i++) {
      const c = own[i]
      const cost = 2 + c.length / 2
      if (full(cost)) yield
      units += cost
      const e = objs[i].matrixWorld.elements
      const grow = objs[i].matrixWorld.getMaxScaleOnAxis()
      for (let k = 0, j = from[i] * 4; k < c.length; k += 4, j += 4) {
        const x = c[k]
        const y = c[k + 1]
        const z = c[k + 2]
        balls[j] = e[0] * x + e[4] * y + e[8] * z + e[12]
        balls[j + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
        balls[j + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
        balls[j + 3] = c[k + 3] * grow
      }
    }
    yield
    // The objects of each building, orb and line, and a ball round the box round their balls (it holds them all).
    const owners = new Map<unknown, number[]>()
    for (let i = 0; i < objs.length; i++) {
      if (full(1)) yield
      units++
      const key = objs[i].userData.nodeId ?? objs[i].userData.edgeId
      const list = owners.get(key)
      if (list) list.push(i)
      else owners.set(key, [i])
    }
    const groups: Measure['groups'] = []
    for (const members of owners.values()) {
      const box = new THREE.Box3()
      for (const i of members) {
        const cost = 2 * (from[i + 1] - from[i])
        if (full(cost)) yield
        units += cost
        for (let j = from[i] * 4; j < from[i + 1] * 4; j += 4) {
          const r = balls[j + 3]
          box.expandByPoint(scoutPt.set(balls[j] - r, balls[j + 1] - r, balls[j + 2] - r))
          box.expandByPoint(scoutPt.set(balls[j] + r, balls[j + 1] + r, balls[j + 2] + r))
        }
      }
      groups.push({ ball: box.getBoundingSphere(new THREE.Sphere()), members })
    }
    yield
    // A ball round each line's path, for the camera's clearance (clearOf).
    const spheres = new Map<EdgeRec, THREE.Sphere>()
    for (const e of edges.values()) {
      if (full(e.path.length)) yield
      units += e.path.length
      spheres.set(e, new THREE.Sphere().setFromPoints(e.path))
    }
    m.from = from
    m.balls = balls
    m.groups = groups
    m.spheres = spheres
    m.run = null
  }
  /**
   * The pick objects (their indices in the measure's `objs`, out of `among`) with a ball within `reach` of the segment
   * from `eye` to `to`. A click at one of a line end's probe points picks the end only by what the ray meets before it
   * reaches that point (the point lies inside the end's floor or orb, and whatever lies behind it loses to the end):
   * every such thing is in the list for that point, which the click then tests alone. The list for the end's ball (its
   * centre, its radius) holds the list for each of its points: that one is taken once per end.
   */
  function* pickablesToward(m: Measure, eye: THREE.Vector3, to: THREE.Vector3, reach: number, among: number[] | null): Generator<void, number[], void> {
    const dx = to.x - eye.x
    const dy = to.y - eye.y
    const dz = to.z - eye.z
    const len2 = dx * dx + dy * dy + dz * dz
    const near = (x: number, y: number, z: number, r: number): boolean => {
      const t = clamp(((x - eye.x) * dx + (y - eye.y) * dy + (z - eye.z) * dz) / len2, 0, 1)
      return Math.pow(x - eye.x - t * dx, 2) + Math.pow(y - eye.y - t * dy, 2) + Math.pow(z - eye.z - t * dz, 2) <= Math.pow(r + reach, 2)
    }
    const out: number[] = []
    const { balls, from } = m
    function* test(i: number): Generator<void, void, void> {
      const n = from[i + 1] - from[i]
      if (full(n)) yield
      units += n
      for (let j = from[i] * 4; j < from[i + 1] * 4; j += 4) {
        if (near(balls[j], balls[j + 1], balls[j + 2], balls[j + 3])) { out.push(i); return }
      }
    }
    if (among) {
      for (const i of among) yield* test(i)
      return out
    }
    for (const g of m.groups) {
      if (full(1)) yield
      units++
      if (near(g.ball.center.x, g.ball.center.y, g.ball.center.z, g.ball.radius)) for (const i of g.members) yield* test(i)
    }
    return out
  }
  /**
   * How many of `ends` show nowhere from `eye` looking at `target`, with the card open (counting stops at `most`:
   * past that, how many more is not asked). An end shows where one of its probe points lies END_INSET_PX or more
   * inside the part of the view the panels leave free, and a click there picks that end (pickOf), not a tower or a
   * line in front of it: the promise of a line's close-up, both ends in view beside the card.
   */
  function* endsHidden(m: Measure, ends: LineEnd[], eye: THREE.Vector3, target: THREE.Vector3, most: number): Generator<void, number, void> {
    const a = areaFor(true)
    // Aimed again after every yield: a slice may end there, and a click picked meanwhile aims the shared ray elsewhere.
    const aim = (): void => {
      lens(scout, a)
      scout.position.copy(eye)
      scout.up.copy(camera.up)
      scout.lookAt(target)
      scout.updateMatrixWorld()
    }
    aim()
    // Where each end falls in the free area first (cheap), then the clicks there (rays).
    const spots: Array<Array<readonly [number, number, THREE.Vector3]>> = []
    for (const end of ends) {
      const at: Array<readonly [number, number, THREE.Vector3]> = []
      for (const p of end.probes) {
        if (full(PROBE_UNITS)) {
          yield
          aim()
        }
        units += PROBE_UNITS
        scoutPt.copy(p).project(scout)
        if (inFreeArea(scoutPt.x, scoutPt.y, width, height, a, END_INSET_PX, scoutPt.z)) at.push([scoutPt.x, scoutPt.y, p] as const)
      }
      spots.push(at)
    }
    let hidden = spots.filter((sp) => sp.length === 0).length
    if (hidden > 0) return hidden
    let rays = 0
    for (let k = 0; k < ends.length && hidden < most; k++) {
      const { node, ball } = ends[k]
      let near: number[] | null = null
      let shows = false
      for (const [x, y, p] of spots[k]) {
        // A ray a step at most (Round 11b, B4), a step's units allowing (castSteps splits a ray past them).
        if (rays++ > 0) {
          yield
          aim()
        }
        if (!near) near = yield* pickablesToward(m, eye, ball.center, ball.radius, null)
        // (a hair of room round the sight line: the click's ray comes back through the point with rounding)
        const objs = (yield* pickablesToward(m, eye, p, 1e-3 * (1 + eye.distanceTo(p)), near)).map((i) => m.objs[i])
        const hit = yield* castSteps(scout, x, y, objs, aim)
        if (hit && hit.kind === 'node' && hit.id === node.id) {
          shows = true
          break
        }
      }
      if (!shows) hidden++
    }
    return hidden
  }
  /**
   * A click's ray from `cam` through the view point (x, y) at `objs`, as rayHit picks it, cast a batch of the objects
   * at a time, each batch's units (RAY_UNITS an object, TRIANGLE_UNITS a triangle of its pick shape) within a step's:
   * the hits of the batches, sorted by distance (a stable sort, as three's own: sortSteps), are the hits of one ray at
   * them all, in the same order. `aim` aims `cam` again after a yield, and the ray with it (a click picked meanwhile
   * aims the shared ray elsewhere: Round 14). Each line's pick tube the ray passes wide of is left out first (SETTLEFREEZE
   * L7: further than any of its capsules reaches, pickCapsules, in the tube's own space, the ray turned into it as
   * Mesh.raycast turns it): such a tube has no hit on the ray, so the hits, and the pick, are the same without its
   * triangles tested. The test is work of the step like any other, charged before it is done: the tube's capsules the
   * first time (capsCost), then its matrix turned and each capsule.
   */
  function* castSteps(cam: THREE.Camera, x: number, y: number, objs: THREE.Object3D[], aim: () => void): Generator<void, RenderPick | null, void> {
    const hits: THREE.Intersection[] = []
    let batch: THREE.Object3D[] = []
    let cost = 0
    // Whether the shared ray is aimed through (x, y) in this step: never on entry (a click picked before this step, or
    // in a yield of the search's before it, aims the shared ray elsewhere), and not after a yield (room).
    let aimed = false
    // The batch cast at the ray, aimed first if it is not (`aimOnly`: only aimed, for a tube's test, the batch kept).
    const cast = (aimOnly = false): void => {
      if (!aimed) {
        mouse.set(x, y)
        ray.setFromCamera(mouse, cam)
        aimed = true
      }
      if (aimOnly) return
      for (const h of ray.intersectObjects(batch, false)) hits.push(h)
      units += cost
      batch = []
      cost = 0
    }
    // Room in the step for `c` more units, the batch waiting included: if not, the batch is cast and the step ends here.
    function* room(c: number): Generator<void, void, void> {
      if (units + cost > 0 && units + cost + c > unitCap) {
        if (batch.length > 0) cast()
        yield
        aimed = false
        aim()
      }
    }
    for (const o of objs) {
      if (typeof o.userData.edgeId === 'string') {
        const geo = (o as THREE.Mesh).geometry
        const take = capsCost(geo)
        yield* room(take)
        units += take
        const caps = capsulesOf(geo)
        capsTaken.add(geo)
        const test = MATRIX_UNITS + (caps ? caps.radii.length : 1)
        yield* room(test)
        units += test
        cast(true)
        meetInverse.copy(o.matrixWorld).invert()
        meetRay.copy(ray.ray).applyMatrix4(meetInverse)
        if (!capsulesMayMeet(caps, meetRay)) continue
      }
      const c = RAY_UNITS + TRIANGLE_UNITS * trianglesOf(o)
      yield* room(c)
      batch.push(o)
      cost += c
    }
    cast() // the last batch (none, for no objects: a ray at nothing)
    const again = (): void => {
      aim()
      mouse.set(x, y)
      ray.setFromCamera(mouse, cam)
    }
    return yield* pickOf(yield* sortSteps(hits, again), again)
  }
  /**
   * `hits` sorted by distance, stably (the order of Array.prototype.sort, as three's own), a unit for each hit looked at
   * or moved, so a crowded ray's sort is spread over steps like any other work (Round 14): a natural merge sort, the
   * ascending runs found first (one, for a single batch's hits, which three gives sorted: its cost then is the hits'
   * count, as a sort in one piece was charged), then merged two by two, the left run's hit first on a tie. `again` aims
   * the camera and the ray again after a yield.
   */
  function* sortSteps(hits: THREE.Intersection[], again: () => void): Generator<void, THREE.Intersection[], void> {
    // The runs: run k is from bounds[k] to bounds[k + 1].
    let bounds = [0]
    for (let i = 1; i <= hits.length; i++) {
      if (full(1)) {
        yield
        again()
      }
      units++
      if (i === hits.length || hits[i].distance < hits[i - 1].distance) bounds.push(i)
    }
    let from = hits
    while (bounds.length > 2) {
      const to: THREE.Intersection[] = []
      const next = [0]
      for (let k = 0; k + 1 < bounds.length; k += 2) {
        const mid = bounds[k + 1]
        const end = k + 2 < bounds.length ? bounds[k + 2] : mid // an odd run out goes on as it is
        let i = bounds[k]
        let j = mid
        while (i < mid || j < end) {
          if (full(1)) {
            yield
            again()
          }
          units++
          to.push(j >= end || (i < mid && from[i].distance <= from[j].distance) ? from[i++] : from[j++])
        }
        next.push(end)
      }
      from = to
      bounds = next
    }
    return from
  }

  /**
   * Whether nothing stands between `eye` and `p`: no building or orb (an upright cylinder round it, from just
   * under its foot to its roof) crosses the sight line, leaving out its first and last step (a share of the
   * way, as the walk along it in steps of FLOOR_W * 0.4 once did, at most an eighth): `p` may sit on a face.
   * Worked out for each building at once, not step by step: a sight line thousands of units long costs no more.
   */
  function* inSight(eye: THREE.Vector3, p: THREE.Vector3): Generator<void, boolean, void> {
    const edge = 1 / Math.max(8, Math.ceil(eye.distanceTo(p) / (FLOOR_W * 0.4)))
    const dx = p.x - eye.x
    // (the tiny shares keep a level or upright sight line from dividing by nothing)
    const dy = p.y - eye.y + 1e-9
    const dz = p.z - eye.z
    const a = dx * dx + dz * dz + 1e-12
    for (const n of nodes.values()) {
      if (full(2)) yield
      units += 2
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
  /** Whether every one of `pts` is in sight from `eye` (inSight), asked in turn until one is not. */
  function* allInSight(eye: THREE.Vector3, pts: THREE.Vector3[]): Generator<void, boolean, void> {
    for (const p of pts) if (!(yield* inSight(eye, p))) return false
    return true
  }
  /** Whether any of `pts` is in sight from `eye` (inSight), asked in turn until one is. */
  function* anyInSight(eye: THREE.Vector3, pts: THREE.Vector3[]): Generator<void, boolean, void> {
    for (const p of pts) if (yield* inSight(eye, p)) return true
    return false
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
   * A line's close-up (WP2 M-a). The search (lineSearch) runs once per line, framing and layout: a resize or a
   * panel change, which the rig answers by asking for the framing's shot again (resized, refit), only fits the kept
   * shot's distance to the new free area (reaim), with no search. After a panel's change, and once a resize's size has
   * held (the buffer's settle), the re-aimed look is checked as the search accepts one (keptLookFits); one that fails
   * there searches again; a look that hid an end when it was found searches again at another size of view (keptSizeHeld).
   * A new framing, a new layout and an explode search again.
   */
  const lineShots = createLineShotCache()
  let layoutVersion = 0
  /**
   * The world's pose (Round 13, LR13-2): derived, never bumped by hand. Every write to what a look's rays meet or its
   * bounds and probe points are measured from goes through movePose, which counts it: an open or closing tower's floors
   * moving by any amount, a part's edit rise (each frame of it, its start and its end), a relayout, a new world, and a
   * tier that swaps the lines' shapes and the buildings shown. The world's measure is keyed by it and the tier
   * (measured), and a search checks it before each step (onePose).
   */
  let poseVersion = 0
  /**
   * The one way pick geometry is written (LR13-2): `write` changes it, and the pose version is counted unless `write`
   * says nothing changed (false). A static test holds every such write to a movePose call or a helper only it reaches.
   */
  function movePose(write: () => unknown): void {
    if (write() !== false) poseVersion++
  }
  /**
   * Set while the framing's shot is asked for again after a panel's change (reframe) or once a resize's size has held
   * (settleCheck): not for each frame of a divider dragged, which is only re-aimed.
   */
  let recheck = false
  /** Set while a resize asks the rig for the framing's shot (resizeNow): a resize never starts a search (LR13-5). */
  let sizing = false
  /** The view's width and height each kept close-up was searched at (lineShot: a look that hid an end, at another size). */
  const keptSize = new WeakMap<CachedLineShot, readonly [number, number]>()
  /** The box a line end's probe points are measured in, for the ball round them (lineEnds). */
  const endBox = new THREE.Box3()
  /**
   * The renderer's timers (Round 13, LR13-6), one slot a kind: the buffer's settle and the search's next slice. Arming
   * a slot clears the handle it held; dispose disarms them all. `sliceFrame` is the frame a slice waits for first.
   */
  type Slot = 'settle' | 'slice'
  const timers: Record<Slot, ReturnType<typeof setTimeout> | null> = { settle: null, slice: null }
  let sliceFrame = 0
  function arm(slot: Slot, run: () => void, ms: number): void {
    disarm(slot)
    timers[slot] = setTimeout(() => {
      timers[slot] = null
      run()
    }, ms)
  }
  function disarm(slot: Slot): void {
    const h = timers[slot]
    if (h !== null) clearTimeout(h)
    timers[slot] = null
  }
  /**
   * A check's search spread over frames (Round 11b), its state carried in the generator `run` (lineSearch): each slice
   * tries looks for LOOK_SLICE_MS of the thread, then waits for the next frame, the camera keeping its look (lineShot)
   * until the search ends and the rig glides to what it found, exactly what the search in one go finds. A panel's
   * change, a new framing or layout (a new world drawn), dispose and a new check drop it (dropLook), and each slice runs
   * only for the generation it was queued for (`gen`), so a dropped search is never stepped again nor moves the camera.
   * Whatever takes the camera drops it too: a flight stopped (stopFlight), a hand on the controls or the keys, the
   * overview, a flight to a pose, a card closed (the rig's mode leaving the framing), a camera moved where neither the
   * rig nor the search put it (Round 13, LR13-3: ownerCheck), and a new framing. A resize, a hidden host, or a settle
   * pending pauses it (`paused`, Round 13, LR13-5): the settle's check goes on with it once the size holds (lineShot),
   * from a fresh measure if the world's pose changed meanwhile (onePose). `state.held` says whether it is still checking
   * a kept look (lineLook) rather than searching.
   */
  let looking: {
    e: EdgeRec; key: string; run: LineSearch; best: { shot: Shot | null } | null; paused: boolean; state: { held: boolean }
  } | null = null
  /**
   * A search just ended: its shot, given the rig once (lineShot) as the search in one go would have given it. The rig
   * asks for the shot of the line the search was for: only a new framing (frame, which drops the search) changes it.
   */
  let landed: Shot | null = null
  const lookSliceMs = opts.lookSliceMs ?? LOOK_SLICE_MS
  const lookShotMs = opts.lookShotMs ?? LOOK_SHOT_MS
  /** Drops the search under way: its queued frame and slice are cancelled, and a slice already running finds none. */
  function dropLook(): void {
    looking = null
    stopSlices()
  }
  /** Cancels the next slice queued, its frame or its task. */
  function stopSlices(): void {
    cancelAnimationFrame(sliceFrame)
    sliceFrame = 0
    disarm('slice')
  }
  /** Pauses the search under way (a resize, a hidden host, a settle pending): nothing is queued for it until it goes on. */
  function pauseLook(): void {
    if (!looking) return
    looking.paused = true
    stopSlices()
  }
  /** The paused search goes on, a slice after the next frame. */
  function resumeLook(): void {
    if (!looking || !looking.paused) return
    looking.paused = false
    nextSlice()
  }
  /**
   * Runs `run` until it ends (its result) or `until` has passed on the thread's clock (null), after at least `least`
   * of its steps: each step at most the cap's units (LR13-1), and at most one probe ray.
   */
  function sliceOf<T>(run: Generator<void, T, void>, until: number, least: number): T | null {
    for (let n = 0; ; n++) {
      if (n >= least && performance.now() >= until) return null
      units = 0
      const r = run.next()
      opts.lookStep?.(units)
      if (r.done) return r.value
    }
  }
  /** The next slice in a task of its own after the next frame: the frame drawn first, the slice not in its task. */
  function nextSlice(): void {
    stopSlices()
    sliceFrame = requestAnimationFrame(() => {
      sliceFrame = 0
      arm('slice', lookSlice, 0)
    })
  }
  /**
   * One slice of the search under way: named LOOK_CHECK_MEASURE, as the check that started it. A slice is queued only
   * for the search under way (nextSlice), and the search is changed only with its queued slice cancelled (dropLook,
   * pauseLook: stopSlices), so the slice that runs is the search's own.
   */
  function lookSlice(): void {
    const l = looking as NonNullable<typeof looking>
    // A camera moved since the rig or the search last put it is the hand's (LR13-3): the search ends with it.
    ownerCheck()
    if (looking !== l) return
    // A resize's size has yet to hold: the settle's check goes on with the search (LR13-5).
    if (timers.settle !== null) {
      l.paused = true
      return
    }
    if (hidden()) {
      // A host hidden with no resize (visibility hidden): nothing is searched, and the settle, armed afresh, reads the
      // host again when it runs and goes on with the search once it shows at a size that holds.
      l.paused = true
      armSettle()
      return
    }
    const start = performance.now()
    const out = sliceOf(l.run, start + lookSliceMs, 1)
    nameSpan(LOOK_CHECK_MEASURE, start, performance.now())
    if (!out) {
      // A new framing whose own task found no look yet (`best`): its flight sets off in the slice that finds one.
      // (the glide asks for no search: lineShot gives the rig the shot it is handed, `landed`)
      if (l.best?.shot) {
        aimAt(l.best.shot)
        l.best = null
      }
      nextSlice()
      return
    }
    looking = null
    aimAt(out.held ? { pos: out.pos, target: out.target } : keepLine(l.key, out))
  }
  /** The rig heads for `shot`, given as the framing's shot once (lineShot): a flight under way is re-aimed, a still camera glides. */
  function aimAt(shot: Shot): void {
    landed = shot
    try {
      rig.refit()
    } finally {
      landed = null
    }
    wake()
  }
  /** A relayout or a new world: the search under way ends, the kept close-ups and the world's measure are dropped. */
  function newLayout(): void {
    dropLook()
    layoutVersion++
    lineShots.clear()
    worldMeasure = null
  }
  /**
   * The view a search fits its looks to: its size. The free area beside the card (fitAspect, fitFov, endsHidden's area)
   * is the size's and the reserves': a reserve or the card's box is written only in setRightReserve, setBottomReserve and
   * setCardReserve, each of which then calls reframe, whose first act drops the search under way (dropLook), so no run
   * is stepped again once the area has changed but the size has not.
   */
  const viewKey = (): string => `${width}:${height}`
  /**
   * `start`'s steps, all on one pose of the world (Round 12, LR-1) and one view (Round 14): before each step the pose
   * version and the view it began on are checked, and a pose changed since starts it over from its first step, measuring
   * the world again, so the bounds, the probe points and the rays' matrices of the look it lands on all come from one
   * pose; a view resized since (a size that held) starts it over the same way, the measure kept, and a panel's change
   * ends it (reframe), so its fits and the free area its probes fall in are all of the view it lands in.
   */
  function* onePose(start: () => LineSearch): LineSearch {
    for (;;) {
      const at = poseVersion
      const view = viewKey()
      const run = start()
      for (;;) {
        if (poseVersion !== at || viewKey() !== view) break
        const r = run.next()
        if (r.done) return r.value
        yield
      }
    }
  }
  function lineShot(e: EdgeRec, from: THREE.Vector3): Shot {
    if (landed) return landed
    const key = lineShotKey(e.id, layoutVersion)
    const heading = (): Shot => {
      const { pos, target } = rig.heading()
      return { pos: new THREE.Vector3(...pos), target: new THREE.Vector3(...target) }
    }
    const l = looking
    if (l && l.key === key) {
      // The search under way for this line (LR13-5). A resize only re-aims a kept look still being checked (its check
      // goes on at the settle, from the look re-aimed then); the settle's check goes on with a paused search, or, for a
      // check of a kept look, checks the look re-aimed to the size that held (that check is always paused by then: a
      // resize pauses it, and a settle is pending only after a resize or a hidden slice, each of which pauses it). Until
      // then the camera keeps its look.
      if (l.state.held) {
        if (!sizing) dropLook()
      } else {
        if (!sizing && l.paused) resumeLook()
        return heading()
      }
    }
    const t0 = performance.now()
    const kept = lineShots.get(key)
    const fit = { margin: CLOSE_UP_MARGIN, minDist: CLOSE_UP_MIN, maxDist: controls.maxDistance }
    let shot: Shot | null = null
    if (kept) {
      const { pos, target } = reaim(kept, fitAspect(), fitFov(), fit)
      shot = { pos: new THREE.Vector3(...pos), target: new THREE.Vector3(...target) }
      // A panel that changed size (the building card giving way to a taller line card), or a view resized, moves the
      // camera along the kept look, closer or further out, where a tower can stand in front of an end that showed from
      // the searched spot, or round the camera itself. After a panel's change, and once a resize's size has held, the
      // look is checked there as the search accepts one (keptLookFits): one that fails is dropped, and the search runs
      // again for the new free area, going on to its next look. Each frame of a divider dragged is only re-aimed. A look
      // that already hid an end when it was found is the best the search saw at the size it ran at: a panel's change
      // only re-aims it, but once the view has held at another size it is checked there, and searched again (lineLook).
      // A settle can fire while the divider is still moving (in software, frames and so pointer moves come further
      // apart than BUFFER_SETTLE_MS), and a size the divider passed through (a pane nearly shut, a free area no look
      // clears) must not decide the look at the size it comes to rest at (world-responsive: both ends after the drag).
      if (sizing || !recheck || (!kept.clear && keptSizeHeld(kept))) return shot
    }
    // A resize never starts a search (LR13-5): the settle asks for the shot again once the size holds.
    if (sizing) return heading()
    // A check, and its search, are spread over frames, a probe ray at most a step (Round 11b, B4), the first slice in the
    // check's own task, its time counted from the check's start: a kept look that holds lands as it stands, re-aimed,
    // with nothing searched. A new framing or layout (the rig needs its shot at once) searches in its own task for up to
    // LOOK_SHOT_MS (Round 12, LR-4), and the rest of its search goes on the same way, a slice a frame.
    // A check is one from the start (`state`), its first step still to come: a resize's settle drops it, and checks the
    // look re-aimed to the size that held, as it does one under way (Round 14). A check that failed goes on as a search,
    // which a settle resumes (not a check by then), and begun over (onePose: a view or pose changed since) it is a check
    // again: of the kept look re-aimed to the view then, never of the shot re-aimed to the view it began at (Opus R14-1).
    const held = kept ?? null
    const best: { shot: Shot | null } = { shot: null }
    const state = { held: held !== null }
    const run = onePose(() => {
      state.held = held !== null
      if (!held) return lineSearch(e, from, best)
      const { pos, target } = reaim(held, fitAspect(), fitFov(), fit)
      return lineLook(held, e, { pos: new THREE.Vector3(...pos), target: new THREE.Vector3(...target) }, from, state)
    })
    const out = sliceOf(run, t0 + (recheck ? lookSliceMs : lookShotMs), 0)
    if (out) return out.held ? { pos: out.pos, target: out.target } : keepLine(key, out)
    dropLook() // one search at a time: a slice queued for one before (a framing's, which the settle's check asks again) never runs
    looking = { e, key, run, best: !recheck && !best.shot ? best : null, paused: false, state }
    nextSlice()
    // Until the search ends a check's camera keeps its look: where it is headed, so a glide to it changes nothing. A
    // new framing's flight sets off at once to the best look the search has found so far (with none found yet, from the
    // slice that finds one), and is re-aimed to the look it lands on (lookSlice: the rig's refit glides a flight under
    // way to it).
    if (!recheck && best.shot) return best.shot
    return heading()
  }
  /** Keeps the search's result `out` as the close-up `key` of its line, and gives its shot. */
  function keepLine(key: string, out: LineSearchOut): Shot {
    const { pos, target: aim, clear, points } = out
    const off = pos.clone().sub(aim)
    const dist = Math.max(1e-6, off.length())
    const dir: V3 = [off.x / dist, off.y / dist, off.z / dist]
    const target: V3 = [aim.x, aim.y, aim.z]
    const fitted = fitDistance(points, target, dir, fitFov(), fitAspect(), CLOSE_UP_MARGIN, CLOSE_UP_MIN)
    const entry: CachedLineShot = { dir, target, points, stretch: dist / fitted, clear }
    lineShots.put(key, entry)
    keptSize.set(entry, [width, height])
    return { pos, target: aim }
  }
  /**
   * Whether the view is at the size a kept close-up was searched at (keepLine): a look that hid an end holds there, where
   * the search found nothing better, and at another size the search runs again (lineShot, lineLook).
   */
  function keptSizeHeld(kept: CachedLineShot): boolean {
    const at = keptSize.get(kept) as readonly [number, number]
    return at[0] === width && at[1] === height
  }
  /**
   * Whether a kept close-up's look, re-aimed to `shot`, passes the search's own test of a look where it now stands:
   * the camera clear of every building, orb and other line (insideAny, clearOf), and both ends showing beside the card
   * (endsHidden). At a close-up's distance clearOf, which tests the camera's whole way to the target, already fails a
   * camera inside a building; insideAny is the search's own backstop to it, kept so the two tests stay the same. The
   * world is measured as it stands now (measured: an open tower's floors may have risen since the search), its balls the
   * pose's and the tier's. The line's middle is not tested again: the search's best look may already hide it (the wide
   * pass keeps one that shows both ends), and testing it would search again, on every check, for a look the search
   * already found the best.
   */
  function* keptLookFits(e: EdgeRec, shot: Shot): Generator<void, boolean, void> {
    const m = yield* measured()
    yield
    if (yield* insideAny(shot.pos)) return false
    if (!(yield* clearOf(m, shot.pos, shot.target, e))) return false
    return (yield* endsHidden(m, yield* lineEnds(e), shot.pos, shot.target, 1)) === 0
  }
  /**
   * A kept look's check (keptLookFits), then, if it fails, the search (lineSearch): steps of one run, a slice's. A look
   * that hid an end comes here only once the view has held at another size than it was searched at (lineShot,
   * keptSizeHeld): re-aimed there it is held only if it now passes the search's own test, and searched again otherwise.
   */
  function* lineLook(kept: CachedLineShot, e: EdgeRec, shot: Shot, from: THREE.Vector3, state: { held: boolean }): LineSearch {
    if (yield* keptLookFits(e, shot)) return { ...shot, clear: true, points: kept.points, held: true }
    state.held = false
    return yield* lineSearch(e, from)
  }
  /** The buildings or orbs at a line's two ends, with the points a click on each is looked for at (endsHidden). */
  function* lineEnds(e: EdgeRec): Generator<void, LineEnd[], void> {
    const out: LineEnd[] = []
    for (const end of [e.curve.v0, e.curve.v2]) {
      const node = yield* nodeNear(end)
      if (!node) continue
      // Each probe point placed in the world down its chain of parents (the floor, the building, the world, the scene).
      const cost = (node.floors.length + 6) * 4 * MATRIX_UNITS
      if (full(cost)) yield
      units += cost
      const probes = lineProbes(node)
      out.push({ node, probes, ball: endBox.setFromPoints(probes).getBoundingSphere(new THREE.Sphere()) })
    }
    return out
  }
  /** What a line's close-up frames: the arch and each end building's upper part (`points`), and the ends' name points. */
  function* lineFrame(e: EdgeRec): Generator<void, { pts: V3[]; names: V3[]; points: V3[] }, void> {
    // The arch, and each end building's upper part up to its name: in a tall, busy district the
    // whole towers would fill the picture and squeeze the line itself to a sliver at the top. (Its one caller, the
    // search, calls it first in a step of its own: nothing of the step is spent before the arch is read.)
    units += e.path.length
    const pts: V3[] = e.path.map((p) => [p.x, p.y, p.z])
    // Each end's name point, framed with room for its name over it (withNameRoom), as a clicked building's is.
    const names: V3[] = []
    for (const end of [e.curve.v0, e.curve.v2]) {
      const m = yield* nodeNear(end)
      if (!m) continue
      pts.push([m.anchor.x, m.anchor.y - m.height * 0.4, m.anchor.z])
      names.push([m.anchor.x, m.anchor.y + 3, m.anchor.z])
    }
    return { pts, names, points: pts.concat(names) }
  }
  /**
   * The search's shot, whether it shows both ends beside the card (`clear`), and the points its close-up frames. A
   * generator: it yields after each part of measuring the world, after each look it tries and turns down, between probe
   * rays (endsHidden), and wherever a step's units run out, so a slice (sliceOf) can stop there and the next go on, the
   * looks tried in the same order. `best` holds the best look it has found so far, for a new framing's flight to set off
   * to before it ends: the first look tried whose camera stands clear of the buildings, then, in the wide pass, the one
   * hiding the fewest ends.
   */
  function* lineSearch(e: EdgeRec, from: THREE.Vector3, best: { shot: Shot | null } = { shot: null }): LineSearch {
    opts.lookSearch?.()
    const m = yield* measured()
    yield
    const { pts, names, points } = yield* lineFrame(e)
    const all = pts.concat(names)
    function* lineFit(dir: THREE.Vector3): Generator<void, ReturnType<typeof fitView>, void> {
      const cost = all.length * (1 + NAME_ROOM_REFITS)
      if (full(cost)) yield
      units += cost
      return withNameRoom(all, names, dir, (pp) => fitView(pp, [dir.x, dir.y, dir.z], fitFov(), fitAspect(), CLOSE_UP_MARGIN, CLOSE_UP_MIN))
    }
    const h = sideOf(from)
    const along = e.curve.v2.clone().sub(e.curve.v0).setY(0)
    if (along.lengthSq() > 1e-6) {
      // Across the line, on the camera's side of it.
      const side = new THREE.Vector3(along.z, 0, -along.x).normalize()
      h.copy(side.dot(h) < 0 ? side.negate() : side)
    }
    yield
    // What must be in clear sight from `eye`: the middle of the arch, and each end building's face
    // toward the camera at 60% of its height (an orb: its top), so the ends are seen, not peeked at.
    const mids = [0.3, 0.5, 0.7].map((t) => e.curve.getPoint(t))
    const ends = yield* lineEnds(e)
    const seen = (eye: THREE.Vector3): THREE.Vector3[] => [...mids, ...ends.map(({ node: n }) => {
      if (n.orb) return n.anchor.clone().setY(n.anchor.y + 0.5)
      const c = n.group.position
      const toward = eye.clone().sub(c).setY(0).normalize() // (a zero vector stays zero)
      return c.clone().addScaledVector(toward, FLOOR_W * 0.5 + 0.3).setY(c.y + n.height * 0.6)
    })]
    // From the camera's side of the line first, then from the other side, before climbing out of
    // reach: towers that hide the line from one side seldom hide it from both.
    for (const across of along.lengthSq() > 1e-6 ? [h, h.clone().negate()] : [h]) {
      for (const lift of LINE_LIFTS) {
        const dir = new THREE.Vector3(across.x, lift, across.z).normalize()
        const fit = yield* lineFit(dir)
        const target = new THREE.Vector3(fit.target[0], fit.target[1], fit.target[2])
        const far = Math.max(fit.dist, overviewDist * 0.7)
        let dist = fit.dist
        while (dist < far && (yield* insideAny(target.clone().addScaledVector(dir, dist)))) dist *= 1.15
        // Step back a little (never past `far`) before climbing: a few metres more often clears the towers.
        for (const back of LINE_BACKS) {
          const eye = target.clone().addScaledVector(dir, Math.min(dist * back, far))
          const open = !(yield* insideAny(eye))
          if (open && !best.shot) best.shot = { pos: eye, target }
          if (open && (yield* clearOf(m, eye, target, e)) && (yield* allInSight(eye, seen(eye))) && (yield* endsHidden(m, ends, eye, target, 1)) === 0) {
            return { pos: eye, target, clear: true, points }
          }
          yield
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
        const fit = yield* lineFit(dir)
        const target = new THREE.Vector3(fit.target[0], fit.target[1], fit.target[2])
        for (const dist of backOffs(fit.dist, controls.maxDistance, LINE_BACK_STEP, LINE_BACK_MOST)) {
          const eye = target.clone().addScaledVector(dir, dist)
          // Clear of every roof, as in the near search: an eye grazing a roof whites the picture out.
          if (!(yield* insideAny(eye)) && (yield* clearOf(m, eye, target, e))) {
            // Once a view hides at most one end, only a view hiding none is better: one hidden end is enough to know.
            const hidden = yield* endsHidden(m, ends, eye, target, bestScore > 1 ? ends.length : 1)
            const midSeen = hidden === 0 && (yield* anyInSight(eye, mids))
            if (midSeen) return { pos: eye, target, clear: true, points }
            const score = hidden === 0 ? 0.5 : hidden
            if (score < bestScore) { bestShot = { pos: eye, target }; bestScore = score; best.shot = bestShot }
          }
          yield
        }
      }
    }
    if (bestScore < ends.length) return { ...(bestShot as Shot), clear: bestScore < 1, points } // a finite score was set with its shot
    // Nothing shows an end: from high above, as far back as it takes to clear the roofs.
    const dir = new THREE.Vector3(h.x, LINE_LIFTS[2], h.z).normalize()
    const fit = yield* lineFit(dir)
    const target = new THREE.Vector3(fit.target[0], fit.target[1], fit.target[2])
    const far = Math.max(fit.dist, overviewDist * 0.7)
    let dist = fit.dist
    while (dist < far && !(yield* clearOf(m, target.clone().addScaledVector(dir, dist), target, e))) {
      dist *= 1.15
      yield
    }
    return { pos: target.clone().addScaledVector(dir, Math.min(dist, far)), target, clear: false, points }
  }

  // ---------------- pulses ----------------
  /** The pulse head on its way along one line: its ribbon, its slot there, the line's id, and how far it has gone (past 1, its tail runs out). */
  interface PulseAnim { ribbon: RibbonRec; slot: number; edge: string; t: number; done: () => void }
  let pulseAnim: PulseAnim | null = null
  let pulseToken = 0
  function stopPulses(): void {
    pulseToken++
    const p = pulseAnim
    pulseAnim = null
    if (!p) return // no pulse on the map: nothing to draw without
    headAt(null)
    p.done()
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
      const ribbon = ribbons[e.dashed ? 1 : 0]
      await new Promise<void>((resolve) => { pulseAnim = { ribbon, slot: e.slot, edge: e.id, t: 0, done: resolve }; headAt(pulseAnim); wake() })
    }
  }
  /**
   * A pulse under way when the world is drawn again: its ribbon and slot are the old world's, so it moves to its line's
   * place in the new one (the head shows from where it was), or ends if the line is gone, as a pulse on a missing line does.
   */
  function rehomePulse(): void {
    const p = pulseAnim
    if (!p) return
    const e = edges.get(p.edge)
    if (!e) {
      pulseAnim = null
      headAt(null)
      p.done()
      return
    }
    p.ribbon = ribbons[e.dashed ? 1 : 0]
    p.slot = e.slot
    headAt(p)
  }
  /** Puts the pulse head where `p` has it, in its own ribbon only; null takes it off both. */
  function headAt(p: PulseAnim | null): void {
    for (const r of ribbons) {
      r.u.uHeadEdge.value = p && p.ribbon === r ? p.slot : -1
      r.u.uHeadT.value = p ? p.t : 0
    }
  }

  // ---------------- picking ----------------
  const ray = new THREE.Raycaster()
  const mouse = new THREE.Vector2()
  /**
   * What a click or hover at this point picks: what the ray hits (rayPick), or else a building or orb
   * within PICK_TOLERANCE_PX of it on screen (toleratedPick), so a building a few pixels across in a
   * big world's overview still takes a click a pixel or two beside it, or else a line within
   * LINE_PICK_MIN_PX of it (lineNear). The probe's pickAt is this.
   */
  function pick(clientX: number, clientY: number): RenderPick | null {
    const r = renderer.domElement.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return null
    // At the districts tier the ray sees the slabs, and a building (a tolerated pick, a line's end)
    // stands for its district: a hover or click there is the district's.
    const far = tier === 'districts'
    const objs = far ? farPickables : pickables
    const hit = toleratedPick(rayPick(clientX, clientY, r, objs), () => ({ boxes: screenBoxes(r), count: boxCount }), clientX, clientY) ?? lineNear(clientX, clientY, r, objs)
    return tierPick(hit, tier, districtOf) as RenderPick | null
  }
  /**
   * The line a click (or hover) that hits nothing picks by its reach on screen (OF-44, LEAD ruling 3): the line whose
   * drawn path passes nearest the click, within LINE_PICK_MIN_PX (CSS px) of it, in the view drawn now. A pick tube is sized by the world
   * alone, so in a small pane or far back it can show thinner than that: this is its floor, worked out at the pick (no
   * build on a resize). Only where nothing else is picked: in front of a building or a slab only the drawn line takes
   * the click (touches), and a building's tolerance (toleratedPick) keeps its clicks, as before, so the floor only ever
   * turns a miss into a line. Picked as the tube's hit there would be (pickOf): its end snaps to the building there.
   * The shared ray must be aimed through the click (rayPick; toleratedPick's boxes leave it be).
   */
  const nearA = new THREE.Vector3()
  const nearB = new THREE.Vector3()
  const nearFwd = new THREE.Vector3()
  const nearBall = new WeakMap<THREE.Vector3[], THREE.Sphere>()
  function lineNear(clientX: number, clientY: number, r: DOMRect, objs: THREE.Object3D[]): RenderPick | null {
    camera.getWorldDirection(nearFwd)
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)
    // The world size of a CSS pixel at depth d along the view: 2 d tan(fov / 2) over the view's height.
    const pxAt = (d: number): number => (2 * d * tan) / r.height
    const depth = (p: THREE.Vector3): number => nearA.copy(p).sub(camera.position).dot(nearFwd)
    const toPx = (p: THREE.Vector3, out: THREE.Vector3): boolean => {
      out.copy(p).project(camera)
      if (out.z < -1 || out.z > 1) return false
      out.set(r.left + ((out.x + 1) / 2) * r.width, r.top + ((1 - out.y) / 2) * r.height, 0)
      return true
    }
    let best: { o: THREE.Object3D; px: number; at: THREE.Vector3; dist: number } | null = null
    const pa = new THREE.Vector3()
    const pb = new THREE.Vector3()
    const wa = new THREE.Vector3()
    const wb = new THREE.Vector3()
    for (const o of objs) {
      const id = o.userData.edgeId
      if (typeof id !== 'string' || !o.layers.test(ray.layers)) continue
      const rec = edges.get(id)
      if (!rec) continue
      // Its path's ball first: a line the ray passes wide of (twice the floor at the ball's far side) is left out.
      let ball = nearBall.get(rec.path)
      if (!ball) nearBall.set(rec.path, (ball = new THREE.Sphere().setFromPoints(rec.path)))
      nearB.copy(ball.center).applyMatrix4(world.matrixWorld)
      const reach = ball.radius + 2 * LINE_PICK_MIN_PX * pxAt(Math.max(camera.near, depth(nearB) + ball.radius))
      if (ray.ray.distanceSqToPoint(nearB) > reach * reach) continue
      for (let i = 1; i < rec.path.length; i++) {
        wa.copy(rec.path[i - 1]).applyMatrix4(world.matrixWorld)
        wb.copy(rec.path[i]).applyMatrix4(world.matrixWorld)
        if (depth(wa) < camera.near || depth(wb) < camera.near || !toPx(wa, pa) || !toPx(wb, pb)) continue
        const dx = pb.x - pa.x
        const dy = pb.y - pa.y
        const len2 = dx * dx + dy * dy
        const t = len2 > 0 ? clamp(((clientX - pa.x) * dx + (clientY - pa.y) * dy) / len2, 0, 1) : 0
        const px = Math.hypot(pa.x + t * dx - clientX, pa.y + t * dy - clientY)
        if (px > LINE_PICK_MIN_PX || (best && px >= best.px)) continue
        const at = wa.clone().lerp(wb, t)
        best = { o, px, at, dist: ray.ray.origin.distanceTo(at) }
      }
    }
    if (!best) return null
    const aim = (): void => {
      const rr = renderer.domElement.getBoundingClientRect()
      mouse.set(((clientX - rr.left) / rr.width) * 2 - 1, -((clientY - rr.top) / rr.height) * 2 + 1)
      ray.setFromCamera(mouse, camera)
    }
    return drain(pickOf([{ distance: best.dist, point: best.at, object: best.o } as THREE.Intersection], aim))
  }
  function rayPick(clientX: number, clientY: number, r: DOMRect, objs: THREE.Object3D[]): RenderPick | null {
    scene.updateMatrixWorld()
    camera.updateMatrixWorld()
    return rayHit(camera, ((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1, objs)
  }
  /**
   * TEST ONLY (the probe's lineReach): the first line, by id, with a segment in the middle half of its path where a point
   * 0.9 LINE_PICK_MIN_PX across it on the screen is picked as that line by the floor alone (the ray hits nothing there and
   * no building is within its tolerance, yet pick gives the line), and the point 3 LINE_PICK_MIN_PX across on the same
   * side picks nothing; both 8 px inside the canvas and on it (nothing over it there). Null when no line has one.
   */
  function lineReach(): LineReach | null {
    if (disposed) return null
    const r = renderer.domElement.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return null
    scene.updateMatrixWorld()
    camera.updateMatrixWorld()
    const objs = tier === 'districts' ? farPickables : pickables
    const ids = [...new Set(objs.filter((o) => typeof o.userData.edgeId === 'string' && o.layers.test(ray.layers)).map((o) => o.userData.edgeId as string))].sort()
    const inside = (x: number, y: number): boolean =>
      x >= r.left + 8 && x <= r.right - 8 && y >= r.top + 8 && y <= r.bottom - 8 && document.elementFromPoint(x, y) === renderer.domElement
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const toPx = (p: THREE.Vector3, out: THREE.Vector3): boolean => {
      out.copy(p).applyMatrix4(world.matrixWorld).project(camera)
      if (out.z < -1 || out.z > 1) return false
      out.set(r.left + ((out.x + 1) / 2) * r.width, r.top + ((1 - out.y) / 2) * r.height, 0)
      return true
    }
    const nearPx = 0.9 * LINE_PICK_MIN_PX
    for (const id of ids) {
      const rec = edges.get(id)
      if (!rec) continue
      const segs = rec.path.length - 1
      for (let i = Math.floor(segs / 4); i < Math.ceil((3 * segs) / 4); i++) {
        if (!toPx(rec.path[i], a) || !toPx(rec.path[i + 1], b)) continue
        const len = Math.hypot(b.x - a.x, b.y - a.y)
        if (len < 1) continue
        const mx = (a.x + b.x) / 2
        const my = (a.y + b.y) / 2
        const nx = -(b.y - a.y) / len
        const ny = (b.x - a.x) / len
        for (const side of [1, -1]) {
          const near = { x: mx + side * nx * nearPx, y: my + side * ny * nearPx }
          const far = { x: mx + side * nx * 3 * LINE_PICK_MIN_PX, y: my + side * ny * 3 * LINE_PICK_MIN_PX }
          if (!inside(near.x, near.y) || !inside(far.x, far.y)) continue
          if (rayPick(near.x, near.y, r, objs) !== null) continue
          if (toleratedPick(null, () => ({ boxes: screenBoxes(r), count: boxCount }), near.x, near.y) !== null) continue
          if (pick(near.x, near.y)?.id !== id || pick(far.x, far.y) !== null) continue
          return { id, near, far, px: nearPx }
        }
      }
    }
    return null
  }
  /**
   * What a ray from `cam` through the view point (ndcX, ndcY) picks (rayPick, for any camera: a
   * framing is tried before the flight). The scene's matrices must be current.
   */
  function rayHit(cam: THREE.Camera, ndcX: number, ndcY: number, objs: THREE.Object3D[] = pickables): RenderPick | null {
    const aim = (): void => {
      mouse.set(ndcX, ndcY)
      ray.setFromCamera(mouse, cam)
    }
    aim()
    return drain(pickOf(ray.intersectObjects(objs, false), aim))
  }
  /**
   * What a ray's `hits` (nearest first) pick, the ray aimed as they were cast (`aim` aims it so again after a yield: a
   * line search's step may end there, and a click picked meanwhile aims the shared ray elsewhere). The nearest one wins,
   * except that a node just behind an edge's fat pick tube (within PICK_NODE_EPS) still wins: a conduit runs into the
   * building it ends at, and its tube must not swallow clicks on that building's face. Each line tested is charged its
   * points (touches), the point's place on the line its matrices, and the end a click snaps to its search (nodeNear).
   * Each hit looked at is a unit, in each of the two scans (the nearest building, then the line in front of it), so a
   * crowded ray's scans are spread over steps as its sort is (Round 15).
   */
  function* pickOf(hits: THREE.Intersection[], aim: () => void): Generator<void, RenderPick | null, void> {
    let node: THREE.Intersection | undefined
    for (const h of hits) {
      if (full(1)) {
        yield
        aim()
      }
      units++
      if (typeof h.object.userData.nodeId === 'string' || Array.isArray(h.object.userData.slabIds)) {
        node = h
        break
      }
    }
    // In front of a building, only a line the ray really touches counts (LINE_REACH).
    let edge: THREE.Intersection | undefined
    for (const h of hits) {
      if (full(1)) {
        yield
        aim()
      }
      units++
      if (typeof h.object.userData.edgeId !== 'string') continue
      if (!node || node.distance <= h.distance) { edge = h; break }
      const rec = edges.get(h.object.userData.edgeId as string) as EdgeRec // a pick tube is always its line's (both are rebuilt together)
      if (full(rec.path.length)) {
        yield
        aim()
      }
      units += rec.path.length
      if (touches(rec)) { edge = h; break }
    }
    if (node && (!edge || node.distance <= edge.distance + PICK_NODE_EPS)) {
      const ids = node.object.userData.slabIds as string[] | undefined
      return ids ? { kind: 'district', id: ids[node.instanceId as number] } : { kind: 'node', id: node.object.userData.nodeId as string }
    }
    if (!edge) return null
    const id = edge.object.userData.edgeId as string
    const rec = edges.get(id) as EdgeRec
    if (full(2 * MATRIX_UNITS)) yield
    units += 2 * MATRIX_UNITS
    const at = world.worldToLocal(edge.point.clone())
    const snap = Math.min(LINE_END_SNAP, rec.curve.v0.distanceTo(rec.curve.v2) * 0.2)
    for (const end of [rec.curve.v0, rec.curve.v2]) {
      const m = at.distanceTo(end) < snap ? yield* nodeNear(end) : null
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
      // along the ray) where a click surely picks this line: there, at its float32 copy and on its
      // half-pixel ring. None such: null, never a point with no margin.
      const line = e as EdgeRec
      const picksLine = (x: number, y: number): boolean => {
        const hit = pick(x, y)
        return hit !== null && hit.kind === 'edge' && hit.id === id
      }
      for (let k = 0; k <= 16; k++) {
        const t = 0.5 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.05
        const pt = onScreen(line.curve.getPoint(t).applyMatrix4(world.matrixWorld))
        if (!pt) continue
        // the ray of the pick at the point itself, before the ring's picks move it
        if (!picksLine(pt.x, pt.y) || ray.intersectObjects(obstacles(), false).some((h) => solid(h.object))) continue
        const near = [[Math.fround(pt.x), Math.fround(pt.y)], ...LINE_POINT_RING.map(([dx, dy]) => [pt.x + dx, pt.y + dy])]
        if (near.every(([x, y]) => picksLine(x, y))) return pt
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
    endArrival() // any key finishes the arrival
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

  // ---------------- the quality ladder (OF-35) ----------------
  /** Whether a fog sprite shows: every one, every other one of its cloud at a rung that halves the fog, or none. */
  function fogShown(s: THREE.Sprite): boolean {
    const share = RUNG_LOOK[rung].fog
    return share === 1 || (share === 0.5 && !fogOdd.has(s))
  }
  /**
   * Draws at ladder rung `r` from this frame on: the pixel ratio (a shrunk buffer's scale taken again from its budget,
   * as fitBuffer takes it), the fog. The names follow at their next layout (layLabels), drawn in the same frame. The
   * chain is not broken: the frames after a rung change are counted, in the governor's windows and the perf window.
   */
  function setRung(r: Rung): void {
    if (r === rung) return
    const t0 = bench ? performance.now() : 0
    rung = r
    if (budgetPixels !== null) shrinkScale = Math.min(1, Math.sqrt(budgetPixels / Math.max(1, fullRatio() ** 2 * width * height)))
    setRatio(bufferRatio(pixelRatio(), shown.width, shown.height, bufferCap))
    fitShrunk()
    for (const s of fogSprites) s.visible = fogShown(s)
    if (bench) {
      const c = renderer.domElement
      rungChanges.push({ row: bench.length, rung: r, ms: Math.round((performance.now() - t0) * 10) / 10, width: c.width, height: c.height })
    }
  }
  /** The rung opts.rungPin holds the ladder at, or null: a whole number of a rung only. */
  function pinnedRung(): Rung | null {
    const p = opts.rungPin?.()
    return typeof p === 'number' && Number.isInteger(p) && p >= 0 && p < RUNG_LOOK.length ? (p as Rung) : null
  }
  function setLadder(on: boolean): boolean {
    if (disposed || on === (ladder !== null)) return false
    ladder = on ? createLadder(startRung(software)) : null
    setRung(ladder ? ladder.rung() : 0)
    wake()
    return true
  }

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
   * old size needs, too), one that goes up does so after. A new size clears the canvas, so while the next frame waits
   * for its programs (programsBuilt) the picture stays, stretched, and the buffer is fitted as that frame is drawn.
   */
  const fitBuffer = (): void => {
    fitOwed = programsDue && pictured && waitsForPrograms()
    if (fitOwed) return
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
   * A resize's own cost, the longest kept (resizeWorstMs) and how many were timed (resizeCount): the work the observer's call does before the next frame can
   * be drawn (the canvas stretched, the labels, the city's fit and the camera's framing; the buffer is fitted later, by
   * fitBufferFor's timer, and is not counted). Only once the view has drawn: the
   * observer's first call, on open, is the first frame's to time. Inside a frame-time window each one is named on the
   * page's timeline too (RESIZE_MEASURE), for a trace to time on the thread's clock.
   */
  const resize = (): void => {
    const timed = presented > 0
    const t0 = performance.now()
    resizeNow(timed)
    if (!timed) return
    const end = performance.now()
    resizeWorstMs = Math.max(resizeWorstMs, end - t0)
    resizeCount++
    if (bench) nameSpan(RESIZE_MEASURE, t0, end)
  }
  /**
   * The drawing buffer for a new size: at once before the view has drawn, or from or to an empty view (a pane hidden or
   * shown again: there is no picture to stretch); otherwise the canvas shows the buffer it has stretched over the new
   * size (the camera already frames the new shape, so nothing is drawn out of proportion, only a little soft) and the
   * buffer is fitted when the size has held for BUFFER_SETTLE_MS.
   */
  // (The settle's handle is the 'settle' slot of the renderer's timers: arm, disarm.)
  /** A span of the renderer's work, named for the page's timeline (BUFFER_FIT_MEASURE, LOOK_CHECK_MEASURE, RESIZE_MEASURE): a page without User Timing goes without. */
  const nameSpan = (name: string, start: number, end: number): void => {
    try {
      performance.measure(name, { start, end })
    } catch {
      // no User Timing here: the span is not named
    }
  }
  /**
   * The buffer for the new size, and whether the look is owed its check at once (after the city's fit and the camera's
   * framing for the size): a pane shown again at a size, drawn at once with no settle to wait for, is a size that has
   * held. A pane hidden (1 by 1) or a view not yet drawn is not checked.
   */
  const fitBufferFor = (drawn: boolean): boolean => {
    disarm('settle')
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
   * pixel ratio may have fitted it to this size already, and each fit clears it, a blank frame), and the look checked
   * (settleCheck) either way, in a task of its own right after the fit's. The check measures the world again (10 to 30
   * ms of the thread on the runners, a new search 66 to 179) and kept in the fit's task it made that task the check's
   * too: the fit's own work stays the fit's (BUFFER_FIT_MEASURE's task), the check is a task like any other. Until the
   * check has run the settle is still pending (timers.settle): a resize puts both off, a new pixel ratio or tier puts the
   * check off again (onRatio, setTier), and a panel's change only re-aims (reframe). The fit and the check each read the
   * host when they run: hidden (display none, visibility hidden, or 1 by 1), or at a size other than the one armed for
   * or fitted (the observer not yet told of a change, Round 10 and 11, Codex: a fit at a stale size leaves the canvas
   * blank until a redraw), nothing is fitted or searched and the settle is armed again, the check still owed. It is
   * named on the page's timeline (LOOK_CHECK_MEASURE), its own and wall time logged apart by the drag check.
   * So a search under way never lands while a divider is dragged without pause: each resize pauses it and arms the
   * settle afresh, and it goes on, begun again at the size that held (onePose), only once the size has held for
   * BUFFER_SETTLE_MS. That is by design (Codex R15, the lead's ruling): a look fitted to a size the drag passes through
   * would be wrong a frame later, and each frame of the drag re-aims the camera's look to its size meanwhile.
   */
  const armSettle = (): void => {
    arm('settle', () => {
      const [w0, h0] = size()
      if (hidden() || w0 !== width || h0 !== height) {
        armSettle()
        return
      }
      if (width !== shown.width || height !== shown.height || pixelRatio() !== shown.ratio) {
        const start = performance.now()
        fitBuffer()
        nameSpan(BUFFER_FIT_MEASURE, start, performance.now())
        // Drawn in software, the first frame into the new buffer would wait for the GPU process to make it, with the
        // frames it still has to draw, inside the page's own frame (150 to 190 ms on the Linux runners, right after the
        // fit's task): it waits for this fence instead, held back as any frame is while the GPU is busy (animate).
        if (software) {
          putFence()
          fenceSlept = true // it times the fit, not a frame: it sets no pace (lastDrawn)
        }
      }
      arm('settle', () => {
        const [w, h] = size()
        if (hidden() || w !== shown.width || h !== shown.height) {
          armSettle()
          return
        }
        const start = performance.now()
        settleCheck()
        nameSpan(LOOK_CHECK_MEASURE, start, performance.now())
        wake()
      }, 0)
      wake()
    }, BUFFER_SETTLE_MS)
  }
  /**
   * The size has held (a divider let go): the camera's goal is asked for once more with a framing's look checked
   * (recheck), so a line close-up that each frame of the drag only re-aimed to where a tower hides an end searches again
   * (lineShot). The overview's camera is already home (resized put it there) and a camera moved by hand has no goal.
   */
  const settleCheck = (): void => {
    recheck = true
    try {
      rig.refit()
    } finally {
      recheck = false
    }
  }
  const resizeNow = (drawn: boolean): void => {
    pauseLook() // a search under way waits: the settle goes on with it at the size the view comes to rest at (LR13-5)
    solids = null
    ;[width, height] = size()
    applyView()
    const held = fitBufferFor(drawn)
    labelRenderer.setSize(width, height)
    panelBoxes = null
    // The city is fitted again to the new shape; a camera at the overview moves to the new one, a
    // framing on screen is done again for it.
    if (!lastModel) return
    fitOverview(lastModel)
    fogTarget = fogFor()
    // The framing's shot is only re-aimed to the new size (sizing: lineShot starts no search and steps none).
    sizing = true
    try {
      rig.resized()
    } finally {
      sizing = false
    }
    retier() // the overview fitted again: a camera left where it is is tiered at once for it (world-hang :127)
    if (held && !hidden()) settleCheck()
    else if (timers.settle === null) resumeLook() // a size with no settle to wait for (the same buffer): the search goes on
  }
  // One observer watches the host and the panels over it (setPanels): any change has the panels'
  // boxes measured again; the host's own changes resize the view.
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((changed?: ResizeObserverEntry[]) => {
    panelBoxes = null
    namesStale = true
    wake() // the labels keep off the panels' new boxes; a pane shown again (size 0 before) draws again
    if (!changed || changed.some((e) => e.target === host)) resize()
    else placeLabelsNow() // a panel alone changed size: the names keep off its new box from now, not from the next frame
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
    const owed = timers.settle !== null
    disarm('settle')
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
  /** A panel's box changed since the names were last laid out: they keep off it at once, a frame held back or not (animate). */
  let namesStale = false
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
  /**
   * Each district's box on screen from far away (left, top, right, bottom; null partly behind the camera): its plate's
   * quad with the halo (PLATE_REACH of its radius) up to its slab's outline (OUTLINE_SCALE of the slab's height), so
   * everything drawn for the district lies inside it. What drawnCounts gives e2e to tell the district's pixels from the rest.
   */
  function districtBoxes(): Array<{ id: string; box: Rect | null }> {
    camera.updateMatrixWorld()
    // Every plate shown has its slab's height: both are made from the same districts, slabsFor gives every district a
    // slab (batching.test.ts, the pin "gives every district a slab, in order"), and only a whole world is ever shown (a
    // draw that throws partway leaves the shown one as it was: DRAG-RESID's swap), so no box is stale or NaN.
    return plateSpecs.map((p) => {
      const h = slabHeight.get(p.id) as number
      return { id: p.id, box: screenBox(p.radius * PLATE_REACH, h * OUTLINE_SCALE, slabToWorld.makeTranslation(p.pos[0], p.pos[1], p.pos[2])) }
    })
  }
  const linePt = new THREE.Vector3()
  /** A line's course on screen, in the label layer's pixels: a small box round each of its points in front of the camera. */
  function lineBoxes(e: EdgeRec): Rect[] {
    const out: Rect[] = []
    for (let k = 0; k <= LINE_AVOID_STEPS; k++) {
      e.curve.getPoint(k / LINE_AVOID_STEPS, linePt).applyMatrix4(world.matrixWorld).project(camera)
      if (linePt.z < -1 || linePt.z > 1) continue
      const x = ((linePt.x + 1) / 2) * width
      const y = ((1 - linePt.y) / 2) * height
      out.push([x - LINE_AVOID_PX, y - LINE_AVOID_PX, x + LINE_AVOID_PX, y + LINE_AVOID_PX])
    }
    return out
  }
  function layLabels(): Map<string, Nudge> {
    camera.updateMatrixWorld()
    const want: { o: CSS2DObject; id: string; tier: number; group?: string; nudge?: boolean | 'vertical'; pin?: boolean | 'edge'; rec?: LabelRec; stack?: boolean; avoid?: Rect[] }[] = []
    pinned.clear()
    const targets = new Set([hoveredId, selectedId])
    for (const n of nodes.values()) {
      if (floorLabelsShown(tier, n.exploded, targets.has(n.id))) n.floorLabels.forEach((l) => { if (l) want.push({ o: l.o, id: l.key, tier: 0 }) })
      // The hovered and selected parts' own names (the kept set, OF-42) always show, in full: never dimmed out by a
      // focus that is not theirs (a hover's dims the selection), never dropped for an overlap (they stack instead).
      if (targets.has(n.id) && n.group.visible) for (const l of n.labels) want.push({ o: l.o, id: l.key, tier: 0, nudge: true, pin: 'edge', rec: l, stack: true })
    }
    const lit = [...edges.values()].filter((e) => e.focus)
    // A sign stands beside the lit lines' names; it says its part's name, which is then not shown a second time.
    const marksOn = placeMarks()
    for (const [id, o] of marksOn) want.push({ o, id: 'm:' + id, tier: 1, nudge: true })
    const near = (e: EdgeRec): number => e.label.getWorldPosition(labelAt).distanceTo(camera.position)
    for (const e of lit.sort((a, b) => near(a) - near(b))) {
      want.push({ o: e.label, id: 'e:' + e.id, tier: 1, group: 'line', nudge: true, ...(targets.has(e.id) ? { avoid: lineBoxes(e) } : {}) })
    }
    // At the districts tier only district names show (and the hovered or selected part's, and its neighbours'),
    // with those of the parts on no district, drawn from far away: they are ranked among themselves.
    const named = ranked.filter((n) => buildingNamesShown(n.id, tier, districtOf))
    const budget = nameBudget(named.length, camera.position.distanceTo(controls.target) / overviewDist)
    named.forEach((n, rank) => {
      if (targets.has(n.id) || marksOn.has(n.id) || !n.group.visible) return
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
    // A ladder rung that caps the names (OF-35) keeps the hovered and selected parts', the lit (focused) ones', every
    // line's when the person asked for them all, and its labelNearest of the rest, the nearest (none at rung 4).
    const nearest = RUNG_LOOK[rung].labelNearest
    const kept = nearest !== null
      ? labelKeep(want.map((w) => {
        const keep = w.tier <= 2 || w.tier === 5
        return { id: w.id, keep, dist: keep || nearest === 0 ? 0 : w.o.getWorldPosition(labelAt).distanceTo(camera.position) }
      }), nearest)
      : null
    // A name too faint to read (dimmed by the focus, a district name far out) is not drawn, and takes no room.
    opacities.clear()
    const legible = want.filter((w) => {
      if (kept && !kept.has(w.id)) return false
      if (!w.rec) return true
      const o = w.stack ? 1 : labelOpacity(w.rec)
      if (o !== null) opacities.set(w.rec, o)
      return o !== null
    })
    measure(legible.map((w) => w.o.element))
    const cands: LabelCandidate[] = []
    for (const w of legible) {
      const c = candidate(w.o, w.id, w.tier, w.group, w.nudge, w.pin)
      // With every line labelled, a line's label shows even when every place it could step to is taken.
      const own = c && w.avoid ? { ...c, avoid: w.avoid } : c
      if (own) cands.push(allLabels && w.id.startsWith('e:') ? { ...own, always: true } : w.stack ? { ...own, stack: true } : own)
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

  // ---------------- the Holotable stage (look spec §3.2-3.4: themes.ts, its stage section) ----------------
  scene.add(holo.group)
  /** A compile or an Ask is under way (setWorking). */
  let working = false
  renderer.setTransparentSort(transparentOrder as unknown as (a: unknown, b: unknown) => number)
  const instPool = new Map<string, THREE.InstancedMesh>()
  const bm = new THREE.Matrix4()
  const bs = new THREE.Matrix4()
  const bc = new THREE.Color()
  const bv = new THREE.Vector3()
  /** The slab record each floor's refill writes through (writeSlab copies it out): one for every floor, every frame. */
  const bslab: SlabInstance = { state: 0, heat: 0, stack: 0, look: 0 }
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

  function instanced(key: string, geo: (cap: number) => THREE.BufferGeometry, make: () => THREE.Material, n: number, rank: number): THREE.InstancedMesh {
    let im = instPool.get(key)
    const have = im ? im.instanceMatrix.count : 0
    const cap = batchCapacity(n, have)
    if (!im || cap !== have) {
      // A batch outgrown hands its material to the bigger one, so its program is not built again.
      const mat = im ? dropBatch(im) : make()
      const g = geo(cap)
      im = new THREE.InstancedMesh(g, mat, cap)
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      im.frustumCulled = false // its instances move: it is never culled as a whole
      // three.js sorts see-through objects by their bounding sphere's centre, which an InstancedMesh
      // computes once from wherever its instances first stood. Pinned at one point, every batch ties
      // and transparentOrder draws them by rank instead.
      im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity)
      im.setColorAt(0, bc)
      instPool.set(key, im)
      batchLayer.add(im)
    }
    im.userData.batchRank = rank
    im.count = n
    return im
  }

  /**
   * three.js frees a shader program with the last material using it, and building one again takes 100 ms to over
   * a second drawn in software. So an outgrown batch hands its material to the bigger one (a divider drag's one 100
   * to 250 ms frame on ubuntu-24.04 was the box batch's program freed and built again there), and the material of
   * the batch last dropped of each program (programOf) is kept, so the next batch drawn with that program finds it
   * built while the scene's lights and the target are as they were (programOf is the material's part of three's key
   * only; otherwise, and after a lost context, three builds it again on its first use, a cost and never a fault): a slab clicked at the overview draws the buildings' batches again (the first frame built their three
   * programs again, 155 ms to 1.4 s on macOS, and once missed world-visual 3's 5 s). A batch's key holds its
   * opacity, which a focus fade changes every frame, so the materials are kept by program, a handful, not by key.
   * A material let go is freed once the frame is drawn (retiredMats), so a batch that took its program finds it.
   */
  const keepers = new Map<string, THREE.Material>()
  /** The shader programs three holds now (renderer.info.programs: built, and not let go). */
  const programsHeld = (): HeldProgram[] => (renderer.info as unknown as { programs: HeldProgram[] }).programs
  function keepProgram(m: THREE.Material): void {
    const k = programOf(m)
    const old = keepers.get(k)
    if (old) retiredMats.push(old) // the newer one holds the program built for the scene as it is now
    keepers.set(k, m)
  }
  const retiredMats: THREE.Material[] = []
  function freeRetired(): void {
    for (const m of retiredMats.splice(0)) m.dispose()
  }
  /**
   * While nothing is drawn (paused, or the context lost) no frame comes to free what is let go, and the files saved
   * meanwhile each replace the world: one material of each program is kept for the frame that will come, the rest freed
   * now. Hours behind a minimised window otherwise held the materials of every world replaced.
   */
  function trimRetired(): void {
    if (!paused && !lost) return
    const kept = new Map<string, THREE.Material>()
    for (const m of retiredMats.splice(0)) {
      const { vertexShader = '', fragmentShader = '' } = m as THREE.ShaderMaterial // a stage part's own shaders are its program
      const k = [programOf(m), (m as THREE.MeshBasicMaterial).map ? 'map' : '', vertexShader, fragmentShader].join('|')
      if (!kept.has(k)) kept.set(k, m)
      else if (kept.get(k) !== m) m.dispose()
    }
    retiredMats.push(...kept.values())
  }
  /**
   * The programs a drawn world can switch to with no new build, never drawn by its first frames: a fog veil's sprite
   * (fogCloud) and the box batches' slab (a pulse, an open building). Built on their first use, they made the worst
   * frame after the settle (T20-RC2, ubuntu-24.04: the fog's sprite and its texture in a 344 ms frame; the pulse's box
   * slab, 55 ms). So every draw compiles them (primeVariants), while the screen is busy with the new world anyway, for
   * the target the frame draws into and for the screen (the tiers without a composer); these materials keep the
   * programs, and three gives each later material of the same key the program built.
   */
  let primer: THREE.Group | null = null
  function primerOf(): THREE.Group {
    if (primer) return primer
    const g = new THREE.Group()
    g.add(new THREE.Sprite(new THREE.SpriteMaterial({ map: fogTex, transparent: true, depthWrite: false })))
    const box = new THREE.InstancedMesh(addSlabAttributes(UNIT_BOX.clone(), 1, true), hologram.material(true), 1)
    box.setColorAt(0, bc) // as a batch (instanced): its colours are part of three's key
    g.add(box)
    primer = g
    return g
  }
  function primeVariants(): void {
    const gl = renderer as unknown as {
      compile?: (o: THREE.Object3D, c: THREE.Camera, t: THREE.Scene) => unknown
      initTexture?: (t: THREE.Texture) => void
    }
    if (typeof gl.compile !== 'function') return
    const g = primerOf()
    const into = composer?.readBuffer ?? null
    const was = renderer.getRenderTarget()
    try {
      gl.initTexture?.(fogTex)
      for (const t of into ? [into, null] : [null]) {
        renderer.setRenderTarget(t)
        gl.compile(g, camera, scene)
      }
    } catch {
      // A compile that fails (a lost context) only leaves the cost to their first use, as before.
    } finally {
      renderer.setRenderTarget(was)
    }
  }
  /** Finishes primeVariants' programs: one linked in the background (ANGLE) otherwise finishes in the frame first using it. */
  function linkVariants(): void {
    const props = (renderer as unknown as { properties?: { get(m: THREE.Material): { programs?: Map<string, { getUniforms(): unknown }> } } }).properties
    try {
      for (const o of primer?.children ?? []) for (const p of props?.get((o as THREE.Mesh).material as THREE.Material).programs?.values() ?? []) p.getUniforms()
    } catch { /* a lost context leaves the cost to their first use */ }
  }
  /** Takes a batch out of the scene and frees its own geometry; its material is the caller's. */
  function dropBatch(im: THREE.InstancedMesh): THREE.Material {
    batchLayer.remove(im)
    if (!shared.has(im.geometry)) im.geometry.dispose()
    im.dispose()
    return im.material as THREE.Material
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

  /**
   * Which batch each drawn part and packet goes in. Every drawn floor and block is a hologram slab in its look's pool
   * (slabKey), an open building's and a pulsing (wire, fading) one's too: the look's motion is in the shared uniforms
   * (drawFrame) and the floors' moves refill their pool, so one draw call draws a look.
   */
  function regroupBatches(): void {
    const boxes: Array<{ key: string; depth: number; part: BatchPart }> = []
    for (const p of parts) {
      p.mesh.visible = p.line.visible = false
      if (!partDrawn(p.kind, ownTier(p.node.id, tier, districtOf), p.node.exploded)) continue
      boxes.push({ key: slabKey((p.mesh.userData.slab as SlabData).name), depth: 0, part: p })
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
      keepProgram(dropBatch(instPool.get(k) as THREE.InstancedMesh))
      instPool.delete(k)
    }
    boxBatches = [...boxGroups].map(([key, idx]) => {
      const im = instanced(key, (cap) => addSlabAttributes(UNIT_BOX.clone(), cap, true), () => hologram.material(true), idx.length, batchRank('fill', 1))
      return { im, parts: idx.map((i) => boxes[i].part) }
    })
    packetBatches = [...packetGroups].map(([key, idx]) => {
      const src = packets[idx[0]].obj
      const sm = src.material as THREE.MeshBasicMaterial
      // With the lines (LINE_ORDER), after every box, and writing no depth: drawn first, a packet (a
      // faint one most of all) would cut the faces of the building behind it out in its shape.
      const im = instanced(key, () => src.geometry, () => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: sm.transparent, opacity: sm.opacity, depthWrite: false, fog: sm.fog }), idx.length, batchRank('packet', sm.opacity))
      im.renderOrder = LINE_ORDER
      im.visible = packetsShown // none ride a conduit the arrival has not drawn whole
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
      const g = b.im.geometry
      b.parts.forEach((p, k) => {
        const [w, h, d] = p.mesh.userData.size as number[]
        b.im.setMatrixAt(k, bm.multiplyMatrices(p.mesh.matrixWorld, bs.makeScale(w, h, d)))
        const sl = p.mesh.userData.slab as SlabData
        // Its district's hue, brighter while a change pulses its glow (changeAnimation lights the emissive).
        b.im.setColorAt(k, bc.copy(sl.hue).multiplyScalar(pulseOf((p.mesh.material as THREE.MeshStandardMaterial).emissiveIntensity, sl.glow)))
        const id = p.node.id
        bslab.state = slabState(focus !== null, id === selectedId, id === hoveredId, focus?.ids.has(id) === true)
        bslab.heat = sl.heat
        bslab.stack = sl.stack
        bslab.look = sl.look
        bslab.line = (p.line.material as THREE.LineBasicMaterial).color
        bslab.arrive = arriveOf.get(districtOf.get(id) ?? '') ?? 0
        writeSlab(g, k, bslab)
      })
      b.im.instanceMatrix.needsUpdate = true
      ;(b.im.instanceColor as THREE.InstancedBufferAttribute).needsUpdate = true
      slabsWritten(g)
    }
  }

  /** The packets where animate moved them. */
  function movePackets(): void {
    for (const b of packetBatches) {
      b.im.visible = packetsShown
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
  /**
   * A panel over the view opened, moved or changed size: the labels are placed again at once, and the label layer
   * drawn with them, not at the next frame. The labels are placed only as a frame is drawn, and drawn in software the
   * next frame waits for the GPU to finish the last one (lastDrawn: up to SOFTWARE_FENCE_MAX_MS, seconds for a 4K
   * city in SwiftShader). A panel that opened just after a frame had the names that frame placed left under it all
   * that while, the page otherwise still (world-responsive: the answer's card at 3840x2160). The camera moves only in
   * a frame, so the names are placed for the picture on screen. Nothing is placed before the first frame (no camera
   * drawn yet) or after dispose.
   */
  function placeLabelsNow(): void {
    if (disposed || frameNo === 0) return
    if (showNames()) namesPlaced = true // the frame after it is not at rest: it shows the names where they went (restHeld 'names')
    labelRenderer.render(scene, camera)
  }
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
    const since = now - fencedAt
    const gl = fences()
    if (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED && since < SOFTWARE_FENCE_MAX_MS) return false
    if (!fenceSlept) {
      lastCost = since
      setPace(softwareLoopPace(pace, since))
    }
    dropFence(true)
    return true
  }
  /**
   * The loop sleeps with the looping motions held: one probe frame is drawn softwareProbeGap after (not with reduced
   * motion, which holds nothing; not paused, lost or disposed, each of which ends the timer or wakes the loop itself).
   */
  function armProbe(): void {
    if (probeTimer !== null || !software || reduced || !pace.held || typing || disposed || paused || lost) return
    probeTimer = setTimeout(probeNow, softwareProbeGap(lastCost))
  }
  function dropProbe(): void {
    if (probeTimer !== null) clearTimeout(probeTimer)
    probeTimer = null
    probe = 'none'
    if (yieldTimer !== null) clearTimeout(yieldTimer)
    yieldTimer = null
    yielded = false
  }
  /** A frame was held back for the keys: the loop goes on TYPING_YIELD_MS after the last (endYield). */
  function holdForKeys(now: number): void {
    yielded = true
    probe = 'none' // a probe due under the keys waits too: held and idle again, the loop arms the next
    if (yieldTimer === null) yieldTimer = setTimeout(endYield, Math.max(0, typedAt + TYPING_YIELD_MS - now))
  }
  function endYield(): void {
    yieldTimer = null
    if (!yielded || disposed || paused || lost || !started) return
    const now = performance.now()
    if (now - typedAt < TYPING_YIELD_MS) {
      holdForKeys(now)
      return
    }
    yielded = false
    if (raf !== 0) return // a change woke it meanwhile
    // As a wake after a sleep: the last fence timed the keys' wait, and the time held is not a frame.
    breakChain()
    fenceSlept = fence !== null
    if (clock.running) clock.getDelta()
    raf = requestAnimationFrame(animate)
  }
  function probeNow(): void {
    probeTimer = null
    if (!pace.held || typing || reduced || disposed || paused || lost || !started) return
    if (raf !== 0) return // the loop is drawing (a change): it arms again when it sleeps
    probe = 'draw'
    // As a wake after a sleep: the last fence timed the sleep, and the time asleep is not a frame.
    breakChain()
    fenceSlept = fence !== null
    if (clock.running) clock.getDelta()
    raf = requestAnimationFrame(animate)
  }
  /**
   * Something changed: frames are drawn until it settles. Asks for a frame unless one is asked for already, or
   * nothing may draw (paused, lost, disposed, still being built).
   */
  /** The arrival's time in seconds: none before its clock starts, RendererOptions.arrivalHold where that holds it (test only). */
  function arrivalTime(a: { from: number | null }): number {
    if (opts.arrivalHold !== undefined) return opts.arrivalHold
    return a.from === null ? 0 : (performance.now() - a.from) / 1000
  }
  /**
   * Puts the world where the arrival is at `t` seconds: the disc drawn round, each district's buildings (and its slab's
   * outline and seams) grown, the conduits drawn along their length (their packets once they are whole), the orbs faded in.
   */
  function showArrival(t: number): void {
    const at = arrivalAt(t, 0, 1)
    hologram.uniforms.uArrive.value = Math.min(t, ARRIVAL.end)
    holo.arrive(at.disc)
    for (const r of ribbons) r.u.uDraw.value = at.conduits
    for (const o of orbPools) o.u.uShow.value = at.orbs
    packetsShown = at.conduits >= 1
    for (const b of packetBatches) b.im.visible = packetsShown
  }
  /** Finishes the arrival where it is (its end, or a click, a key, reduced motion, Flat or a lost context): all of it at once. */
  function endArrival(): void {
    arrivalAsked = false // asked for and not yet started (no world yet), it no longer comes
    if (arrival === null) return
    arrival = null
    showArrival(ARRIVAL.end)
    wake()
  }
  /** One frame of the arrival: whether it still runs (the frame is moving). */
  function stepArrival(a: { from: number | null; drawn: boolean }): boolean {
    if (a.from === null && a.drawn) a.from = performance.now()
    a.drawn = true
    const t = arrivalTime(a)
    if (t >= ARRIVAL.end) {
      endArrival()
      return false
    }
    showArrival(t)
    return true
  }
  function wake(): void {
    idleLeft = SETTLE_FRAMES
    settleLeft = SETTLE_FRAMES
    if (!drawing) {
      changed = true
      if (restAt !== null && noting === null) note({ what: 'unnamed', frame: frameNo, changed: false, ended: true })
      restAt = null // something asked for a frame: at rest again only once a frame drawn after it finds so
    }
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
    const running = changes.active() > 0
    if (running) solids = null
    // A part rising changes its height, which a look's rays meet (the frame it lands included).
    movePose(() => {
      const rose = changes.rising() > 0
      changes.tick(performance.now())
      return rose
    })
    if (running) syncOrbs() // a rising orb rises with its group, the frame it lands included
  }
  // dispose(), setPaused(true) and a lost context cancel the queued frame, so a frame never runs after any of them.
  function animate(): void {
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
    // Held while a person types (OF-24), in either renderer: the looping motions alone draw nothing, and a change is
    // drawn at most once every TYPING_FRAME_MS.
    if (software || typing) {
      // Keys are being typed outside the view: no frame but a change's (the looping motions, a probe, a pulse and a
      // change's settling frames wait), so the page's echo never waits on the GPU process for one of the world's.
      if (!changed && now - typedAt < TYPING_YIELD_MS) {
        holdForKeys(now)
        return
      }
      const busy = !lastDrawn(now)
      if (probe === 'read' && !busy) {
        // The probe's fence is read: still held and nothing changed, the loop sleeps until the next probe.
        probe = 'none'
        if (pace.held && !changed) {
          armProbe()
          return
        }
      }
      const loopsAlone = probe !== 'draw' && loopOnly && !changed && !(held() && settleLeft > 0)
      if (!busy && loopsAlone && held()) {
        armProbe()
        return
      }
      if (busy || (loopsAlone && now - drawnAt < pace.gap) || (typing && now - drawnAt < TYPING_FRAME_MS)) {
        // A wait for the GPU is part of the next frame's time; a frame held back to the pace's gap is not a slow one.
        if (!busy) chained = false
        // A panel opened, moved or shut over the map meanwhile: the names keep off it now, as the page lays them out
        // (the GPU draws none of them), rather than showing through it until the wait is over, which drawn in software
        // takes seconds (an answer's card at 5120x2880 on the Linux runners, world-responsive's locked-note test).
        if (namesStale) {
          showNames()
          labelRenderer.render(scene, camera)
        }
        raf = requestAnimationFrame(animate)
        return
      }
    }
    if (usingFirst || (programsDue && !programsBuilt())) return
    if (fitOwed) {
      fitBuffer()
      if (disposed) return // a buffer that cannot be had may give the 3D map up (onBufferShrunk)
    }
    const gap = now - lastFrameAt
    lastFrameAt = now
    const calls = callsMs
    callsMs = 0
    const counted = !typing && sampler.add(gap, chained) // a held frame is the typing's pace, not the GPU's
    if (counted) {
      if (gap > DROPPED_FRAME_MS) drops++
      if (bench) {
        // The gap is the frame before's time: it leads into the frame drawn next (frameNo + 1).
        const restMs = Math.max(0, gap - lastDrawMs - calls)
        if (bench.length === 0 || gap > worstGap) {
          worstGap = gap
          worstFrame = frameNo + 1
          worstParts = { frameMs: lastDrawMs, renderMs: lastRenderMs, freeMs: lastFreeMs, callsMs: calls, restMs }
        }
        bench.push(gap)
        benchParts.push([gap, lastDrawMs, lastRenderMs, lastFreeMs, calls, restMs])
      }
    }
    chained = true
    const woken = changed
    changed = false
    if (counted) countWindow(gap)
    const pin = ladder ? pinnedRung() : null
    if (ladder && pin !== null) {
      if (pin !== ladder.rung()) ladder.reset(pin)
      setRung(pin)
    } else if (counted && ladder) {
      const r = ladder.frame(gap)
      if (r !== null) setRung(r)
    }
    let motion: FrameMotion = 'moving' // a frame that throws keeps the loop going, as it always did
    drawing = true
    const floor = opts.frameFloorMs?.() ?? 0
    const frameAt = performance.now()
    try {
      motion = drawFrame()
    } finally {
      if (floor > 0) while (performance.now() < frameAt + floor) { /* the staged slower machine: the frame takes this long */ }
      lastDrawMs = bench ? performance.now() - frameAt : 0
      drawing = false
      loopOnly = motion === 'looping'
      if (settleLeft > 0) settleLeft--
      drawnAt = performance.now()
      if (drawnAt - frameAt > SLOW_FRAME_MS) console.info(`[lumopolis] a frame took ${Math.round(drawnAt - frameAt)} ms to draw at ${look}, ${Math.round(lastRenderMs)} of it rendering, ${programsHeld().length} programs`)
      if (software) putFence()
      idleLeft = motion !== 'still' ? SETTLE_FRAMES : idleLeft - 1
      // A probe's frame is followed by the one that reads its fence.
      const probed = probe === 'draw'
      if (probed) {
        probe = 'read'
        note({ what: 'probe', frame: frameNo, changed: false, ended: false }) // LEAD 12-11: no frame goes unnoted
      }
      if (raf === 0 && !disposed && !paused && !lost && (idleLeft > 0 || probed)) raf = requestAnimationFrame(animate)
      if (raf === 0) armProbe() // asleep: held, a probe comes
      const moved = motion === 'moving' || woken
      if (wasMoving && !moved) opts.onRest?.()
      wasMoving = moved
    }
  }
  /**
   * Lays the names out (layLabels) and shows each where it goes, as strongly as it reads: in every frame drawn, and at
   * once when a panel changes while a frame is held back (animate). True when a name moved, showed or went.
   */
  function showNames(): boolean {
    namesStale = false
    const shown = layLabels()
    const moved = !sameLayout(lastShown, shown)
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
    for (const [id, { o }] of drawnMarks?.signs ?? []) {
      const at = shown.get('m:' + id)
      o.visible = at !== undefined
      if (at) nudgeLabel(o.element, at)
    }
    for (const e of edges.values()) {
      e.label.visible = shown.has('e:' + e.id)
      if (e.label.visible) nudgeLabel(e.label.element, shown.get('e:' + e.id) as Nudge)
      if (e.label.visible) e.label.element.style.opacity = String(Math.max(LABEL_MIN_OPACITY, Math.min(1, 1.8 - e.label.getWorldPosition(wp).distanceTo(camera.position) / 110)))
    }
    return moved
  }
  /** Whether an open or closing building's floors were still more than EASED from their rest (easeFloors). */
  let floorsEasing = false
  /**
   * An open or closing building's floors ease a frame's share (`dt`) toward their rest, a floor within a millionth of it
   * put there, so they come to rest (a write of the pose, movePose: true when any floor moved at all). floorsEasing says
   * whether one was more than EASED away, for the batches.
   */
  function easeFloors(dt: number): boolean {
    let moved = false
    floorsEasing = false
    const rise = easeShare(FLOOR_RISE_RATE, dt)
    const turn = easeShare(FLOOR_TURN_RATE, dt)
    for (const n of nodes.values()) {
      n.floors.forEach((fl, k) => {
        const d = (n.exploded ? fl.userData.explodedY : fl.userData.baseY) as number
        const tr = n.exploded ? (k % 2 ? 0.12 : -0.12) : 0
        if (Math.abs(d - fl.position.y) > EASED || Math.abs(tr - fl.rotation.y) > EASED) floorsEasing = true
        const y = Math.abs(d - fl.position.y) < 1e-6 ? d : fl.position.y + (d - fl.position.y) * rise
        const r = Math.abs(tr - fl.rotation.y) < 1e-6 ? tr : fl.rotation.y + (tr - fl.rotation.y) * turn
        if (y !== fl.position.y) { fl.position.y = y; moved = true }
        if (r !== fl.rotation.y) { fl.rotation.y = r; moved = true }
      })
    }
    return moved
  }
  /**
   * Draws one frame; returns whether anything is still moving (another frame will differ from this one): 'looping'
   * when only the looping motions are, which never stop.
   */
  function drawFrame(): FrameMotion {
    frameNo++
    ownerCheck() // a camera moved since the last frame, where neither the rig nor this loop put it, is the hand's (LR13-3)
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
    const still = reduced || held()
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
    movePose(() => easeFloors(dt))
    if (floorsEasing) { refill = true; moving = true } // a closing building's floors settle in their batch
    for (const n of nodes.values()) {
      n.floors.forEach((_fl, k) => {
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
            d.userData.t = (d.userData.t + mdt * MOTION_HZ.flowDots) % 1
            d.position.y = n.flow.y0 + (n.flow.y1 - n.flow.y0) * d.userData.t
          }
        }
      }
    }
    // The looping motions (unless reduced, or held): the seals' rings, the packets, the fog (not hidden: rung 4), the wireframe and fading
    // pulses, the selection ring and the dust never stop, so a city with any of them never sleeps (drawn in software,
    // it draws them at the pace softwareLoopPace sets: see animate).
    // The stage's dust, its arcs, shafts and beams where the tier's marks move them, and its sweep while the world works.
    const looping = flowing || (!still && (seals.length > 0 || edges.size > 0 || (fogSprites.length > 0 && RUNG_LOOK[rung].fog > 0) || ghostMats.length > 0 || fadeMats.length > 0 || selRing?.visible === true || holo.looping(working)))
    for (const s of seals) s.rotation.z += mdt * Math.PI * 2 * MOTION_HZ.sealTurn
    if (!still) {
      for (const e of edges.values()) {
        for (const p of e.packets) {
          p.t = (p.t + p.sp * dt) % 1
          p.s.position.copy(e.curve.getPoint(p.t))
          p.s.rotation.x += dt * Math.PI * 2 * MOTION_HZ.packetSpinX
          p.s.rotation.y += dt * Math.PI * 2 * MOTION_HZ.packetSpinY
        }
      }
    }
    for (const s of fogSprites) {
      const u = s.userData
      u.a += u.sp * mdt
      s.position.x = Math.cos(u.a) * u.r
      s.position.z = Math.sin(u.a) * u.r
      s.position.y = u.y + Math.sin(t * Math.PI * 2 * MOTION_HZ.fogBob + u.a) * 0.6
    }
    const gp = 0.55 + 0.45 * Math.sin(t * Math.PI * 2 * MOTION_HZ.wirePulse)
    wirePulse = gp
    for (const m of ghostMats) m.opacity = Math.min(1, m.userData.base * gp * m.userData.f) // every one went through trackBase
    // The ribbons: the drawing buffer's size and pixel ratio (a line's width is in its pixels); the dashed one pulses as the ghosts do.
    for (const r of ribbons) {
      r.u.uRes.value = [Math.max(1, renderer.domElement.width), Math.max(1, renderer.domElement.height)]
      r.u.uRatio.value = renderer.getPixelRatio()
    }
    if (ribbons.length > 0) ribbons[1].u.uGain.value = DASHED_GAIN * gp
    // A part the proposal takes away pulses between FADE_MIN and FADE_MAX at 0.5 Hz; reduced motion holds it at the middle.
    const fade = reduced ? FADE_MID : FADE_MID + FADE_AMP * Math.sin(t * Math.PI * 2 * MOTION_HZ.fadePulse)
    for (const m of fadeMats) m.opacity = fade * m.userData.f
    // The slabs' and the plates' share of it: the wireframe's pulse and the fading look's (its peak 1), and the scan
    // lines' time where the tier's move (look spec §5), held at 0 at Flat and under reduced motion.
    const fadeShare = fade / (FADE_MID + FADE_AMP)
    hologram.tick(TIER_LOOK[look].scanLinesMoving ? t : 0, gp, fadeShare)
    for (const p of orbPools) p.u.uTime.value = TIER_LOOK[look].scanLinesMoving ? t : 0 // the orbs' grid scrolls as the scan lines do
    if (plates) {
      plates.pulse(gp, fadeShare)
      if (plates.tick(dt, reduced)) moving = true
    }
    if (selRing && selRing.visible) {
      selRing.rotation.z += mdt * Math.PI * 2 * MOTION_HZ.selRingTurn
      selRing.scale.setScalar(selectPulse(t)) // t is 0 under reduced motion: the ring rests at its own size
    }
    if (pulseAnim) {
      const pa = pulseAnim
      pa.t = Math.min(PULSE_END, pa.t + dt * 0.65)
      headAt(pa)
      if (pa.t >= PULSE_END) {
        pulseAnim = null
        headAt(null)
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
    holo.tick(dt, working, reduced, held()) // held (softwareLoopPace, typing, or a test's hold), the stage's clocks stand where they are, as every looping motion does
    if (arrival && stepArrival(arrival)) moving = true // the arrival runs on the wall clock, as a change does
    // The grain's pattern steps MOTION_HZ.grain times a second, never per frame, and holds still under reduced motion.
    // Held (softwareLoopPace) it stands at the seed it had, as every looping motion does.
    if (grade && !held()) grade.uniforms.uSeed.value = reduced ? 0 : Math.floor(clock.elapsedTime * MOTION_HZ.grain)
    // The slow opening turn (it loops until a hand, a key or a flight ends it), or the glide after a hand lets go (damping).
    // The turn takes the frame's time, so it keeps its speed at any frame rate (the 60 fps turn of one call before).
    // So does the glide: OrbitControls spends a share of what is left of it on each update, and that share is the time
    // since the last update's (timedUpdate; CONTROLS_DAMPING_RATE, 0.05 at 60 fps). A share fixed per frame made a
    // glide last as many frames at any rate, so drawn in software (about 5 frames a second) each one ran in slow motion
    // for half a minute, every frame of it a whole draw of the city; and it was spent again on every input event.
    // The camera is moving when its pose is (cameraMoved), not when the update says so (viewMath's POSE_STILL), and
    // while what is left of the glide would still move it: the update just made spent the share f of it that timedUpdate
    // set, so (1 - f) / f times that step is still to come (none from an update that spent nothing). Damping is on in
    // every update of the loop's: only halt turns it off, for its own update.
    // Only this update's own step is counted so, from the pose just before it (loopFrom): that is the step the share f
    // was spent on, so it alone tells what is left. A move made since the last frame anywhere else has no glide after
    // it: a wheel's dolly (OrbitControls applies it whole, in the wheel's own update), the wheel below a ratio of 1 and a
    // position written outright. Counted 19.8 times over at 60 fps, as the step since the last frame was, a step of
    // 1/20 of POSE_STILL from one kept a camera already at rest moving for a frame, drawn for nothing. It counts once,
    // in the move from the pose last found moving (stillWatch); and of a glide still under way when it comes, this
    // update spends its share as ever, so the glide is counted in full and never rests early.
    const turning = controls.autoRotate
    keepPose(loopFrom, { pos: camera.position, target: controls.target, turn: camera.quaternion, zoom: camera.zoom })
    loopUpdate = true
    try {
      // TEST ONLY: held loops (holdLoops) hold the camera too. With nothing left to turn or glide (the hold spent the
      // glide), an update still sends the camera through spherical coordinates and back, which is not exact: the pose
      // can creep by a last bit frame to frame, and the painted check's shots must be taken at one pose.
      if (!heldByTest) controls.update(dt)
    } finally {
      loopUpdate = false
    }
    const spent = controls.dampingFactor
    const glide = spent > 0 ? (1 - spent) / spent : 0
    if (cameraMoved({ pos: camera.position, target: controls.target, turn: camera.quaternion, zoom: camera.zoom }, glide, loopFrom) && !turning) moving = true
    poseSet()
    // Semantic zoom: districts (blocks, district names), buildings (blocks, building names), floors (floors, seams, floor labels).
    retier()
    // Semantic zoom and no overlaps (layLabels); then how strongly each shown label reads. District
    // names read from the overview of any size of world (their fade starts past it); building names
    // read at the overview and fade a little with distance; the hovered or selected part's and its
    // neighbours' names read in full.
    namesMoved = showNames() || namesPlaced
    namesPlaced = false
    if (namesMoved) moving = true // the labels find their places over a frame or two (placeLabels keeps the shown ones)
    batchFrame()
    renderer.info.reset()
    const progs = programsHeld()
    const hadProgs = progs.length
    const hadTex = renderer.info.memory.textures
    if (heldProgs) {
      const gone = heldProgs.filter((p) => !progs.includes(p as HeldProgram)) as HeldProgram[]
      if (gone.length > 0) releases.push({ frame: frameNo, programs: gone.map(programName) })
    }
    const renderAt = performance.now()
    if (composer) composer.render()
    else renderer.render(scene, camera)
    lastRenderMs = performance.now() - renderAt
    if (bench && (progs.length > hadProgs || renderer.info.memory.textures > hadTex)) {
      firstUses.push({ frame: frameNo, renderMs: performance.now() - renderAt, programs: progs.slice(hadProgs).map(programName), textures: renderer.info.memory.textures - hadTex })
    }
    const freeAt = bench ? performance.now() : 0
    freeRetired()
    lastFreeMs = bench ? performance.now() - freeAt : 0
    if (heldProgs) heldProgs = programsHeld().slice()
    presented++
    pictured = true
    drawnPos.copy(camera.position)
    drawnTarget.copy(controls.target)
    cameraDrawn = true
    if (opts.recordShown) {
      camera.updateMatrixWorld() // as render() left it: the record is this frame's camera
      const view = Array.from(camera.matrixWorld.elements)
      const projection = Array.from(camera.projectionMatrix.elements)
      const was = shownFrame
      const same = was !== null && view.every((v, i) => v === was.view[i]) && projection.every((v, i) => v === was.projection[i])
      shownFrame = {
        presented, since: same ? was.since : presented,
        pos: [camera.position.x, camera.position.y, camera.position.z], target: [controls.target.x, controls.target.y, controls.target.z], view, projection,
      }
    }
    const done = performance.now()
    if (firstFrameMs === null && drawAskedAt !== null) firstFrameMs = slowFirstFrame(done - drawAskedAt, drawAskedAt)
    drawCalls = renderer.info.render.calls
    triangles = renderer.info.render.triangles
    labelRenderer.render(scene, camera)
    const restWas = restAt
    restAt = !moving && framingQuiet() ? restAt ?? frameNo : null
    const layered = labelsGlide(software, moving)
    if (layered !== labelGlideOn) {
      labelGlideOn = layered
      labelRenderer.domElement.classList.toggle('lw-glide', layered)
    }
    if (restWas !== null && restAt === null) note({ what: 'unnamed', frame: frameNo, changed: false, ended: true }) // a frame at rest that moved, with no wake
    return moving ? 'moving' : looping || turning ? 'looping' : 'still'
  }
  /**
   * Nothing of the framing is under way (motionState's `framedAt`): no flight (a framing's, a glide to a search's look, a
   * re-aim's), no search or check (`looking`, paused or not: a slice is queued only for it, and dropLook cancels it), no
   * settle's check to come, and no change running. The names are placed when the frame that finds this moved none of
   * them (showNames: that frame is `moving` otherwise), and whatever marks them stale (a panel's box, a resize) wakes the
   * loop, which ends the rest until a frame drawn after it.
   * At the end of drawFrame its flight and change terms add nothing to `moving` (kept as the rest's definition, the lead's
   * ruling): `moving` read the flight before rig.step and the changes after tickChanges, which only end them, and nothing
   * later in the frame starts either. In motionState they add nothing to restAt, as every start of one wakes the loop in
   * its own task (restAt null), pinned by r14's table of entry points.
   */
  function framingQuiet(): boolean {
    return !rig.flying() && looking === null && timers.settle === null && changes.active() === 0
  }
  /**
   * What holds the rest off (motionState's `restHeld`): read only when asked, never per frame. A search or check under
   * way comes first, as it re-aims whatever flight there is; a flight after it.
   */
  function restHeld(): RestHeld | null {
    if (looking !== null) return 'looking'
    if (rig.flying()) return 'flight'
    if (timers.settle !== null) return 'settle'
    if (changes.active() > 0) return 'changes'
    if (arrival !== null) return 'arrival'
    if (restAt !== null) return null
    return namesMoved ? 'names' : 'frame'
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

  // ---------------- the API's setters ----------------
  // Each returns whether it changed anything the picture shows (its wake note's `changed`); handed what it has, it
  // changes nothing and asks for no frame, so the loop asleep at rest stays asleep (A2.1, world-responsive :1147).
  function setPanels(els: readonly HTMLElement[]): boolean {
    // The same panels again (the stage rendered, or the pane's DOM changed): their boxes are measured again, since
    // a panel can move without changing size (the card's content, the ask bar's answer above it), which no
    // ResizeObserver reports. Only a box that moved draws a frame: the pane renders and changes many times a second
    // while a world compiles or a card's text updates, and drawn in software each of those frames was a whole draw
    // of the city at the screen's full rate (about 6 a second on a VM, for as long as the pane kept changing).
    if (els.length === panels.length && els.every((el, i) => el === panels[i])) {
      const was = panelBoxes
      panelBoxes = null
      if (was !== null && sameRects(was, blocked())) return false
      namesStale = true
      wake()
      placeLabelsNow() // the names keep off the panels' new boxes from now, not from the next frame (it can wait)
      return true
    }
    panelBoxes = null
    namesStale = true
    wake()
    for (const el of panels) ro?.unobserve(el)
    panels = [...els]
    for (const el of panels) ro?.observe(el)
    placeLabelsNow()
    return true
  }
  function setLabelScale(v: number): boolean {
    if (!(v > 0) || v === labelScale) return false
    labelScale = v
    labelRenderer.domElement.style.setProperty('--lw-s', String(v))
    // Every label is measured again at its new size.
    sizes = new WeakMap()
    compactSizes = new WeakMap()
    wake()
    return true
  }
  /** Puts the theme `name` on: its colours, the page behind the canvas, the labels and the fog. The next draw does the rest. */
  function wear(name: ThemeName): void {
    nextTheme = null
    takeColours(name)
    host.style.setProperty('--world-bg', theme.background) // behind the canvas, painted before any frame is
    paintLabels(name)
    fogTarget = fogFor()
    fog.density = fogTarget
  }
  function setTheme(name: ThemeName | 'neon', later = false): boolean {
    const known = normalizeTheme(name) // a saved neon is Holotable now (D2)
    if (known === null) return false
    // The colours drawn are always the named theme's (THEMES), whatever theme object came with the name, so the name
    // it holds is the picture it holds: handed again, it changes nothing and asks for no frame (A2.1).
    nextTheme = null
    if (known === themeName) return false
    if (later && lastModel) { nextTheme = known; return false }
    wear(known)
    if (lastModel && lastText) draw(lastModel, lastText, allLabels)
    else { scene.background = new THREE.Color(theme.background); fog.color.set(theme.background); wake() }
    return true
  }
  function setFocus(f: RenderFocus | null): boolean {
    if (sameFocus(focus, f)) return false
    focus = f && copyFocus(f) // a copy: the caller's sets changed in place later are a new focus, not this one
    focusHeld = focusHolds(focus)
    applyFocus()
    retier()
    wake()
    return true
  }
  function setExploded(id: string | null): boolean {
    // Only a building opens: an orb (external) has no floors, so it never thickens the fog.
    const n = id === null ? undefined : nodes.get(id)
    const was = explodedId
    explodedId = n && !n.orb ? n.id : null
    let moved = false
    for (const m of nodes.values()) if (m.exploded !== (m.id === explodedId && !m.orb)) moved = true
    const fog = fogFor()
    if (!moved && explodedId === was && fog === fogTarget) return false
    const open = framingOpen()
    // An open building's floors stand in other places: a line close-up is searched again, an open framing asked again.
    if (moved) {
      movePose(() => {
        for (const m of nodes.values()) m.exploded = m.id === explodedId && !m.orb
        newLayout()
      })
      if (open) rig.reissue()
    }
    fogTarget = fog
    regroup = true
    wake()
    return true
  }
  function setHovered(id: string | null): boolean {
    const labels = id === null ? [] : nodes.get(id)?.labels ?? []
    // The same building's same labels: nothing to show again. (A draw drops the labels: the same id after it is new.)
    if (id === hoveredId && labels.length === hoverLabels.length && labels.every((l, i) => l === hoverLabels[i])) return false
    hoveredId = id
    hoverLabels = labels
    refill = true // the slabs carry the hover
    aimPlates()
    wake()
    return true
  }
  function setReducedMotion(r: boolean): boolean {
    if (disposed || r === reduced) return false
    reduced = r
    controls.autoRotate = turns()
    if (reduced) {
      endArrival() // the world stands arrived
      // Followed at once: what is under way ends where it was going, as the next ones will.
      rig.land()
      stopPulses()
      movePose(() => changes.stop()) // a part rising stands at its full height
      syncOrbs() // and so does an orb
      refill = true
      area = areaGoal
      project(area)
    }
    wake()
    return true
  }
  /**
   * Asks for every program the world needs at tier `t`, drawing nothing. The composer's own render says what is drawn
   * into what, so its passes run with the renderer's render only compiling.
   */
  function warm(t: TierName): void {
    const own = renderer.getRenderTarget()
    const draw = renderer.render
    // Only what is shown: three's compile goes through hidden parts as well (each floor's own mesh, drawn by a batch).
    const ask = (o: THREE.Object3D, c: THREE.Camera): void => {
      o.traverse = o.traverseVisible
      try { renderer.compile(o, c) } finally { delete (o as { traverse?: unknown }).traverse }
    }
    try {
      holo.fit(stageMarks(NO_TABLE, palette, t), t, null) // the shafts, beams and dust show at some tiers only
      if (TIER_LOOK[t].composer) {
        if (!composer) buildComposer()
        renderer.render = ask
        ;(composer as unknown as EffectComposer).render()
      } else {
        renderer.setRenderTarget(null)
        ask(scene, camera)
      }
    } finally {
      renderer.render = draw
      renderer.setRenderTarget(own)
      if (TIER_LOOK[t].composer && !TIER_LOOK[look].composer) restComposer() // until it lands
      fitStage()
    }
  }
  /** Whether the GPU is still at the last frame drawn: a program used now would wait for it. */
  function gpuBusy(): boolean {
    const gl = fences()
    return fence !== null && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED
  }
  /** Uses programs the first time (one used before costs nothing) for a slice, each told to `each`: true when none is left. */
  function runPrograms(each?: (p: HeldProgram) => void): boolean {
    const from = performance.now()
    return programsHeld().every((p) => {
      p.getUniforms()
      each?.(p)
      return performance.now() - from < FIRST_USE_SLICE_MS
    })
  }
  /** Whether programs are built in the background here, so that a frame can wait for them (programsBuilt). */
  function waitsForPrograms(): boolean {
    return !software && typeof (renderer as { compile?: unknown }).compile === 'function'
  }
  /**
   * Whether the programs of the frame about to be drawn are built. A frame using one that is not waits for it with the
   * window held: 3.4 s for the empty map's first and 2.4 s for the project's (the freeze test, Mac). So they are asked
   * for, the picture before stays, and the loop wakes once they are built, or after PROGRAMS_WAIT_MS. Then each is used
   * here first, a few at a time, as in setTier: all of them first used in the one frame held the window 4.7 s there.
   * Drawn in software nothing is built in the background, and there is nothing to wait for.
   */
  function programsBuilt(): boolean {
    if (programsTimer !== undefined) return false
    const until = performance.now() + PROGRAMS_WAIT_MS
    const ready = (): boolean => programsHeld().every((p) => p.isReady())
    const ask = (): boolean => {
      batchFrame() // the batches a frame draws are made as it is drawn
      warm(look)
      return ready()
    }
    const again = (ms: number): false => {
      programsTimer = setTimeout(() => { if (check(false)) wake() }, ms)
      return false
    }
    let usedFrom = 0
    const check = (first: boolean): boolean => {
      programsTimer = undefined
      try {
        if (waitsForPrograms()) {
          const inTime = performance.now() < until
          if (!readying) {
            // Asked again once built: a world drawn or a tier changed meanwhile may need more.
            if (inTime && !((first || ready()) && ask())) return again(TIER_POLL_MS)
            const left = inTime ? 0 : programsHeld().filter((p) => !p.isReady()).length
            if (left) console.info(`[lumopolis] a frame drawn with ${left} programs not built in ${PROGRAMS_WAIT_MS} ms`)
            usedFrom = performance.now()
          }
          const spread = readying
          readying = true
          // No limit on the uses: each look uses one more at least, and the frame would only use them all at once.
          if ((inTime && gpuBusy()) || !runPrograms()) return again(0)
          if (spread && inTime) { // a world drawn meanwhile may need more
            if (!ask()) {
              readying = false
              return again(TIER_POLL_MS)
            }
            if (!runPrograms()) return again(0)
          }
          if (spread) console.info(`[lumopolis] programs used the first time in ${Math.round(performance.now() - usedFrom)} ms`)
        }
      } catch { /* a compile that fails leaves the cost to the frame, as before */ }
      readying = false
      programsDue = false
      linkVariants()
      return true
    }
    return check(true)
  }
  /**
   * The glow turned on or off changes the program of nearly everything drawn (they write to another target), and a
   * frame that uses a program not built yet waits for it: 23 at once held the window 6.6 s on a busy computer (the
   * everything-at-once freeze test, Linux). So the map draws on as it was while they are built, and changes when they
   * all are, or after TIER_WAIT_MS with none more. At once when there is no picture to keep, or nothing to wait for.
   *
   * Built is not all: three asks the GPU process about each program as it is first used, and waits for the answers.
   * Those of 21 programs in the one frame that landed held the window 5.1 s there. So each is used here first, with
   * the GPU at rest and the window let go in between.
   */
  function setTier(t: TierName): boolean {
    // Asked for already, unless it waits for a picture that is gone: then it lands now.
    if (disposed || (t === (nextTier ?? look) && (pictured || nextTier === null))) return false
    clearTimeout(nextTimer)
    nextTier = null
    usingFirst = false
    if (t === look) {
      newWindow()
      wake() // held by the first uses, the loop sleeps
      return true
    }
    if (t === 'flat') endArrival() // Flat draws no arrival (look spec §3.8)
    const ahead = typeof (renderer as { compile?: unknown }).compile === 'function' && pictured && !renderer.getContext().isContextLost()
    if (!ahead || TIER_LOOK[t].composer === TIER_LOOK[look].composer) return landTier(t)
    const asked = performance.now()
    let until = asked + TIER_WAIT_MS
    const met = { built: new Set<HeldProgram>(), used: new Set<HeldProgram>() }
    /** One more built or used starts the wait again: 20 first uses of 0.9 s each left 8 for the one frame that landed. */
    const more = (how: Set<HeldProgram>, p: HeldProgram): void => {
      if (how.has(p)) return
      how.add(p)
      until = performance.now() + TIER_WAIT_MS
    }
    const built = (): boolean => programsHeld().filter((p) => {
      if (!p.isReady()) return true
      more(met.built, p)
      return false
    }).length === 0
    const used = (): boolean => {
      usingFirst = true
      return !gpuBusy() && runPrograms((p) => more(met.used, p))
    }
    const ready = (): boolean => built() && used()
    const check = (): void => {
      try {
        // Asked again once ready: a world drawn meanwhile may need more.
        let done = ready()
        if (done) {
          warm(t)
          done = ready()
        }
        if (!done && performance.now() < until) {
          if (usingFirst && !built()) { // more to build: the map draws on meanwhile
            usingFirst = false
            wake()
          }
          nextTimer = setTimeout(check, usingFirst ? 0 : TIER_POLL_MS)
          return
        }
      } catch { /* a compile that fails leaves the cost to the first frame, as before */ }
      usingFirst = false
      nextTier = null
      const now = performance.now()
      const left = now < until ? 0 : programsHeld().filter((p) => !met.used.has(p)).length
      named('setTier', () => landTier(t))
      console.info(`[lumopolis] drawn at ${t} after ${Math.round(now - asked)} ms, ${left} programs not used before`)
      opts.onTierLanded?.()
    }
    try {
      warm(t)
    } catch {
      return landTier(t)
    }
    nextTier = t
    nextTimer = setTimeout(check, TIER_POLL_MS)
    return true
  }
  /** The brightness the tier gives the shown world's plates and orbs. */
  function dressTier(): void {
    plates?.setTier(look)
    for (const p of orbPools) p.u.uGain.value = orbGain(look)
  }
  function landTier(t: TierName): boolean {
    look = t
    if (t === 'flat') endArrival() // Flat draws no arrival (look spec §3.8)
    hologram.setTier(t)
    dressTier()
    // A buffer waiting to be fitted is fitted here, once; a resize's settle still pending owes the look its check, so
    // it is put off again, never dropped (as onRatio), and fits nothing more unless the size changes before it.
    const owed = timers.settle !== null
    disarm('settle')
    if (TIER_LOOK[t].composer && !composer) buildComposer()
    else if (!TIER_LOOK[t].composer && composer) restComposer()
    fitStage()
    fitBuffer() // the tier's pixel ratio and budget, and the bloom's size; the next frames are not counted
    if (owed) armSettle()
    newWindow()
    wake()
    return true
  }
  function setWorking(on: boolean): boolean {
    if (disposed || on === working) return false
    working = on
    wake()
    return true
  }
  function setPaused(p: boolean): boolean {
    if (disposed || p === paused) return false
    paused = p
    if (p) {
      cancelAnimationFrame(raf)
      raf = 0
      dropProbe()
      // No frame comes until the restart: a flight lands and a pulse ends, so a tour waiting on them goes on.
      rig.land()
      stopPulses()
      return true
    }
    wake() // the pause is not a frame: nothing jumps on the first frame back (wake resets the clock)
    return true
  }
  function setTypingHold(on: boolean): boolean {
    if (disposed || on === typing) return false
    typing = on
    holdChanged()
    // Let go, the loop draws again from where the motions stood; the gap since the last frame is the hold's, not a
    // frame's, so it is not counted (breakChain).
    if (!on) {
      breakChain()
      wake()
    }
    return true
  }
  /** A flight asked by the API (`what`), noted as a change when one is under way after it or the camera moved. */
  function noteFlight(what: string, go: () => Promise<void>): Promise<void> {
    let f: Promise<void> = Promise.resolve()
    named(what, () => {
      const pos = camera.position.clone()
      const target = controls.target.clone()
      f = go()
      return rig.flying() || !pos.equals(camera.position) || !target.equals(controls.target)
    })
    return f
  }

  return {
    canvas: renderer.domElement,
    draw(model, text, allEdgeLabels) {
      named('draw', () => {
        const same = lastModel !== null && lastText !== null && allEdgeLabels === allLabels && deepEqual(lastModel, model) && deepEqual(lastText, text)
        draw(model, text, allEdgeLabels)
        return !same
      })
    },
    restyle(model, text, allEdgeLabels) {
      let done = false
      named('restyle', () => {
        done = restyle(model, text, allEdgeLabels)
        return lastRestyled
      })
      return done
    },
    setRightReserve(px, from) {
      named('setRightReserve', () => {
        if (px === reserve && from === reserveFrom) return false
        reserve = px
        reserveFrom = from
        reframe() // the city is fitted again to the part the legend leaves free
        return true
      })
    },
    setBottomReserve(px) {
      named('setBottomReserve', () => {
        if (px === lowReserve) return false
        lowReserve = px
        reframe() // the city is fitted again to the part above the ask bar (the answer included)
        return true
      })
    },
    setCardReserve(w, h) {
      named('setCardReserve', () => {
        const box: [number, number] | null = w > 0 && h > 0 ? [w, h] : null
        if (box?.[0] === cardBox?.[0] && box?.[1] === cardBox?.[1]) return false
        const closed = cardBox !== null && box === null
        cardBox = box
        // A closed card drops the framing where it is: the camera never flies back into its close-up.
        if (closed) rig.cardClosed()
        reframe() // a focus or a close-up is fitted again around the card
        return true
      })
    },
    setPanels(els) { named('setPanels', () => setPanels(els)) },
    setLabelScale(v) { named('setLabelScale', () => setLabelScale(v)) },
    setTheme(name, _theme, later) { named('setTheme', () => setTheme(name, later)) },
    setFocus(f) { named('setFocus', () => setFocus(f)) },
    setSelected(id) {
      named('setSelected', () => {
        // The same selection: its ring stands where it is (a draw places the new world's: tierWorld).
        if (id === selectedId) return false
        selectedId = id
        placeRing()
        retier()
        refill = true // the slabs carry the selection
        aimPlates()
        wake()
        return true
      })
    },
    setMarks(next) { named('setMarks', () => setMarks(next)) },
    setExploded(id) { named('setExploded', () => setExploded(id)) },
    frame: (ids, instant, around) => noteFlight('frame', () => frame(ids, instant, around)),
    // The home view (its free area has no card), from wherever the camera is: any framing is dropped.
    overview: (instant) => noteFlight('overview', () => {
      endTurn() // a flight ends the idle turn
      const flight = rig.overview(instant)
      wake()
      return flight
    }),
    gestureMove,
    getCamera: () => ({ pos: [camera.position.x, camera.position.y, camera.position.z], target: [controls.target.x, controls.target.y, controls.target.z] }),
    flyTo: (pose, instant) => noteFlight('flyTo', () => {
      endTurn() // a flight ends the idle turn
      const flight = rig.to(pose, instant)
      wake()
      return flight
    }),
    pulse(edgeIds, instant) {
      let p: Promise<void> = Promise.resolve()
      named('pulse', () => {
        const had = pulseAnim !== null
        p = pulse(edgeIds, instant)
        return had || pulseAnim !== null
      })
      return p
    },
    stopPulses() { named('stopPulses', () => { const had = pulseAnim !== null; stopPulses(); return had }) },
    stopFlight: () => {
      if (disposed) return
      named('stopFlight', () => {
        const had = rig.flying() || looking !== null
        dropLook() // a search under way never lands, glides or keeps a look after the flight stopped
        rig.stop()
        // What it ended held the rest off: a frame drawn after it finds the rest (motionState's framedAt). The loop may be
        // asleep under a search (nothing looping, reduced motion), and nothing else would ask for that frame.
        if (had) wake()
        return had
      })
    },
    pick,
    setCursor(pointer) { renderer.domElement.style.cursor = pointer ? 'pointer' : 'default' },
    setHovered(id) { named('setHovered', () => setHovered(id)) },
    visibleIds,
    isShown: (id) => { const n = nodes.get(id); return n !== undefined && (n.group.visible || districtOf.has(id)) },
    screenPoint,
    linePoints,
    prepare,
    drawnCounts: () => {
      // The changes run on the wall clock: one whose time is up is counted done now, not when the next frame
      // comes (a starved frame rate, a 5K view drawn in software, must not hold a finished change open).
      tickChanges()
      // So does the arrival: one whose time is up is done now.
      if (arrival !== null && arrival.from !== null && arrivalTime(arrival) >= ARRIVAL.end) endArrival()
      return {
        processShells: shellCount, conduits: edges.size, changing: changes.active(), tier, drawCalls, triangles, frames: frameNo, software, presented, contextLost: renderer.getContext().isContextLost(), readying: readying || undefined,
        drawnCamera: cameraDrawn ? { pos: [drawnPos.x, drawnPos.y, drawnPos.z], target: [drawnTarget.x, drawnTarget.y, drawnTarget.z] } : null,
        perf: perfNow(), shaderErrors, shown: shownFrame, arrival: arrival === null ? 'done' : 'running',
      buildings: [...nodes.values()].filter((n) => !n.orb).length,
      districts: lastModel ? lastModel.districts.length : 0,
        slabs: slabMeshes.reduce((n, im) => n + (im.visible ? im.count : 0), 0),
        slabLooks: tier === 'districts' ? slabLooks.map((sg) => ({ ...sg })) : [],
        slabBlend: hologram.blend(),
        slabGain: hologram.gain(),
        boxes: boxBatches.reduce((n, b) => n + b.parts.length, 0),
        districtBoxes: tier === 'districts' ? districtBoxes() : [],
      }
    },
    wakeNotes: () => wakeLog.map((n) => ({ ...n })),
    motionState: () => {
      const floorOrder: Record<string, string[]> = {}
      const orbs: string[] = []
      for (const n of nodes.values()) {
        if (n.orb) { orbs.push(n.id); continue }
        const names = n.floors
          .map((fl, k) => ({ y: fl.userData.baseY as number, label: n.floorLabels[k] }))
          .sort((a, b) => a.y - b.y)
          .map((f) => f.label?.o.element.dataset.name ?? null)
          .filter((t): t is string => t !== null)
        floorOrder[n.id] = names
      }
      const open = explodedId === null ? undefined : nodes.get(explodedId)
      const top = open?.floors[open.floors.length - 1]
      let lineLabels = 0
      for (const e of edges.values()) if (e.label.visible) lineLabels++
      const stageMotion = holo.motion()
      return {
        ringAngle: seals[0]?.rotation.z ?? 0,
        fogDrift: fogSprites[0]?.userData.a ?? 0,
        wirePulse,
        selectionRingAngle: selRing?.rotation.z ?? 0,
        bloom: bloom !== null,
        stars: starGeo.getAttribute('position').count,
        dust: stageMotion.dust,
        platformSides: Object.fromEntries(platformSides),
        platformLights,
        floorOrder,
        orbs,
        exploded: explodedId,
        explodeGap: top ? top.position.y - (top.userData.baseY as number) : 0,
        flight: rig.flight(),
        // restAt is set only by a frame that found the framing quiet, and whatever ends the quiet wakes the loop in its
        // own task (restAt null: r14's table of entry points): the check is the definition's, kept as a guard.
        framedAt: framingQuiet() ? restAt : null,
        restHeld: restHeld(),
        restAt,
        lineLabels,
        loopsHeld: held(),
        discAngle: stageMotion.discAngle,
        sweep: stageMotion.sweep,
        dustDrift: stageMotion.dustDrift,
        ribbons: { solid: ribbonIds(0), dashed: ribbonIds(1) },
        ribbonDraws: ribbons.filter((rb) => rb.mesh.visible).length,
        pulseHead: pulseAnim ? { edge: pulseAnim.edge, t: pulseAnim.t } : null,
        heads: ribbons.map((rb) => ({ slot: rb.u.uHeadEdge.value as number, t: rb.u.uHeadT.value as number })),
      }
    },
    keepGhosts(ids) {
      named('keepGhosts', () => {
        if (ids.length === 0) return false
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
        movePose(() => changes.keep(groups, performance.now()))
        wake()
        return groups.length > 0
      })
    },
    animateChanges({ rise, pulse }) {
      named('animateChanges', () => {
        const groups: THREE.Object3D[] = []
        const mats: THREE.Material[] = []
        for (const id of rise) {
          const n = nodes.get(id)
          if (n) groups.push(n.group)
        }
        for (const id of pulse) mats.push(...(nodes.get(id)?.mats ?? []))
        movePose(() => changes.start(groups, mats, performance.now())) // each part to rise is flat now
        syncOrbs() // a rising orb starts flat
        plates?.wave(rise.map((id) => districtOf.get(id) ?? id)) // the plates under what rises ripple
        refill = true
        wake()
        return groups.length + mats.length > 0
      })
    },
    stopChanges: () => {
      named('stopChanges', () => {
        if (changes.active() === 0) return false
        movePose(() => changes.stop())
        syncOrbs()
        refill = true
        wake()
        return true
      })
    },
    setReducedMotion(r) { named('setReducedMotion', () => setReducedMotion(r)) },
    requestFrame: () => { named('requestFrame', () => { wake(); return false }) }, // draws again what is drawn: no change
    holdLoops: (held) => {
      named('holdLoops', () => {
        if (disposed || held === heldByTest) return false
        const turning = controls.autoRotate
        heldByTest = held
        controls.autoRotate = turns()
        // As setPace's hold: a turn the hold stops leaves no glide to spend on a later frame.
        if (turning && !controls.autoRotate) turnStopped()
        wake()
        return false // the motions stand or go on: nothing of the world changed
      })
    },
    loopState: () => ({
      loopTime,
      dustY: (holo.dust.geometry.getAttribute('position') as THREE.BufferAttribute).getY(0),
      turnAngle: controls.getAzimuthalAngle(),
      held: heldByTest,
      paced: framePaced,
    }),
    setBloom: (on) => {
      named('setBloom', () => {
        if (disposed || bloomOff === !on) return false
        bloomOff = !on
        if (bloom) bloom.enabled = on
        wake()
        return false // drawn again with or without the glow: nothing of the world changed
      })
    },
    coverage: () => {
      const gl = renderer.getContext()
      const bw = gl.drawingBufferWidth
      const bh = gl.drawingBufferHeight
      const was = { background: scene.background, target: renderer.getRenderTarget(), autoClear: renderer.autoClear }
      const reads: Uint8Array[] = []
      try {
        renderer.setRenderTarget(null)
        renderer.autoClear = true
        for (const bg of [0x000000, 0xffffff]) {
          scene.background = new THREE.Color(bg)
          renderer.render(scene, camera)
          const px = new Uint8Array(bw * bh * 4)
          gl.readPixels(0, 0, bw, bh, gl.RGBA, gl.UNSIGNED_BYTE, px)
          reads.push(px)
        }
      } finally {
        scene.background = was.background
        renderer.setRenderTarget(was.target)
        renderer.autoClear = was.autoClear
        // The frame shown again, as it was drawn (a capture after reads it, not the mask's).
        if (composer) composer.render()
        else renderer.render(scene, camera)
      }
      return { css: [width, height], buffer: [bw, bh], bits: coverageBits(reads[0], reads[1], bw, bh) }
    },
    lineReach: () => lineReach(),
    setTier(t) { named('setTier', () => setTier(t)) },
    setLadder(on) { named('setLadder', () => setLadder(on)) },
    setWorking(on) { named('setWorking', () => setWorking(on)) },
    perf: () => perfNow(),
    perfBegin: () => {
      bench = []
      firstUses = []
      releases = []
      heldProgs = programsHeld().slice()
      worstFrame = null
      worstParts = null
      benchParts = []
      rungChanges = []
      resizeWorstMs = 0 // a window's resizes are its own: the longest since it began
      resizeCount = 0
    },
    perfEnd: () => {
      const stats = frameStats(bench ?? [])
      const tenth = (x: number): number => Math.round(x * 10) / 10
      const frameParts = benchParts.map((r) => r.map(tenth) as FramePartsRow)
      const st = { ...stats, firstUses, releases, worstFrame, worstParts, frameParts, p95Parts: p95PartsOf(benchParts, stats.p95), rungChanges }
      bench = null
      benchParts = []
      rungChanges = []
      firstUses = []
      releases = []
      heldProgs = null
      worstFrame = null
      worstParts = null
      return st
    },
    setPaused(p) { named('setPaused', () => setPaused(p)) },
    setTypingHold(on) { named('setTypingHold', () => setTypingHold(on)) },
    dispose() {
      if (disposed) return
      disposed = true
      // Off the page first, as the undo path does: a later step that throws leaves no dead canvas or label layer.
      renderer.domElement.remove()
      labelRenderer.domElement.remove()
      movePose(() => changes.stop())
      dropMarks()
      cancelAnimationFrame(raf)
      raf = 0
      dropProbe()
      clearTimeout(nextTimer)
      clearTimeout(programsTimer)
      window.removeEventListener('keydown', onTyped, true)
      cancelAnimationFrame(startRaf) // not started yet: it never will be
      dropFence(true)
      ro?.disconnect()
      disarm('settle') // a buffer waiting to be fitted never is
      dropLook() // nor is a search under way applied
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
      dropStage()
      rig.stop()
      stopPulses()
      movePose(clearWorld)
      worldMeasure = null
      // The batches' materials and their own geometries (a box batch's unit box with its outline colours).
      for (const im of instPool.values()) retiredMats.push(dropBatch(im))
      instPool.clear()
      retiredMats.push(...keepers.values())
      keepers.clear()
      freeRetired()
      if (primer) for (const o of primer.children as THREE.Mesh[]) { if (o instanceof THREE.InstancedMesh) { o.geometry.dispose(); o.dispose() } ([] as THREE.Material[]).concat(o.material).forEach((m) => m.dispose()) }
      if (grid) { grid.geometry.dispose(); ([] as THREE.Material[]).concat(grid.material).forEach((m) => m.dispose()) }
      starGeo.dispose(); starMat.dispose()
      holo.dispose()
      fogTex.dispose()
      dotTex.dispose()
      for (const g of shared) g.dispose()
      freeComposer()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
