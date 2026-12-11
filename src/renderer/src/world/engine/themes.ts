// Lumopolis themes and the Holotable look (look spec §3-§4), in one module, in dependency order:
//   1. Palette: each theme's colour tokens and the two folds a district's plate takes. Plain data and arithmetic.
//   2. Themes: the theme records the renderer turns into materials, and the names a theme was renamed from.
//   3. Marks: what the look draws, as data: data marks from the scene model, stage marks from the layout's extent.
//   4. Shaders: the GLSL of the stage, the slabs, the plates and the conduit ribbons, and the uniforms each is made with.
//   5. Slabs and plates: the hologram slabs and the district plates as three.js objects.
//   6. Stage: the projector disc, the track, the beams, the light shafts and the dust as three.js objects.
// Sections 1 to 4 make no three.js object, read no clock and touch no window; threeRenderer wires 5 and 6.
// One module on purpose (LB-1): as five holo* files the look's code won the renderer's cluster under the compiler's
// building cap and pulled the code graph into a building named after its IPC (worldAcceptance.test.ts).
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { BACKDROP_ORDER, PLATFORM_ORDER } from './batching'
import { HEAT_COLOR, type Look, type OrbGlyph, type SceneModel, type Vec3 } from './sceneModel'
import { TIER_LOOK, type TierName } from './tierBudget'
import { easeShare } from './viewMath'


// ======== 1. Palette ====================================================================================================
// The Holotable look's palette (look spec §3.1): the colour tokens of each theme, and the two folds a district's plate
// takes, its hue into the blue family and its brightness by member count. Plain data and arithmetic: no Three.js.

/** The colour tokens one palette holds (look spec §3.1). */
export interface HoloPalette {
  /** Clear colour, pane and canvas host background, export page body. */
  background: string
  /** The cyan family: plates, slab edges, the disc, a conduit's base glow. */
  holo: string
  /** Label and card text. */
  ink: string
  /** Secondary text. */
  muted: string
  /** Amber: built parts with no tests, hot links, the travelling pulse head, the focus ring. */
  attention: string
  /** Outside orbs. */
  orb: string
  /** Live latency (heat): HEAT_COLOR in every palette. */
  heat: string
  /** The verified ring. */
  seal: string
  /** The selection mark (D1). */
  select: string
}

/** The selection colour, ice-white in every palette (look spec §10, D1): amber already means "built, no tests". */
export const selectColor = '#eafaff'

/**
 * Holotable is look spec §3.1's table. Blueprint and Glass keep their backgrounds, glow and text from the older themes
 * (section 2, from before the Holotable look) and their verified-ring greens from the renderer's tuning; amber, heat and selection are shared.
 */
export const PALETTES: Record<ThemeName, HoloPalette> = {
  holotable: { background: '#010409', holo: '#3fd0ff', ink: '#d6f3ff', muted: 'rgba(150,205,230,.55)', attention: '#ffae42', orb: '#7fdcff', heat: HEAT_COLOR, seal: '#4ade80', select: selectColor },
  blueprint: { background: '#061a33', holo: '#7dd3fc', ink: '#f0f9ff', muted: 'rgba(186,230,253,.6)', attention: '#ffae42', orb: '#bae6fd', heat: HEAT_COLOR, seal: '#99f6e4', select: selectColor },
  glass: { background: '#111827', holo: '#67e8f9', ink: '#f8fafc', muted: 'rgba(203,213,225,.6)', attention: '#ffae42', orb: '#93c5fd', heat: HEAT_COLOR, seal: '#6ee7b7', select: selectColor },
}

/** A district's hue folded into the blue family: 186 + ((h * 0.37) mod 38) degrees, in [186, 224). */
export function foldHue(h: number): number {
  return 186 + ((((h * 0.37) % 38) + 38) % 38)
}

/** A plate's brightness by its member count: min(1, 2.2 / sqrt(n)), so a big district does not outshine the rest. */
export function memberGain(n: number): number {
  return Math.min(1, 2.2 / Math.sqrt(n))
}

/** `#rrggbb` of an HSL colour: hue in degrees (any angle), saturation and lightness 0..1. */
export function hslHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l)
  const channel = (n: number): string => {
    const k = (((n + h / 30) % 12) + 12) % 12
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(v * 255).toString(16).padStart(2, '0')
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

/** A district plate's colour: its folded hue at saturation 0.9 and lightness 0.56 (look spec §3.1). */
export const plateColor = (h: number): string => hslHex(foldHue(h), 0.9, 0.56)

/** A `#rrggbb` token as the number three.js colours take. */
export const hexNumber = (hex: string): number => parseInt(hex.slice(1), 16)

/** A label's text halo (look spec §3.6): a 1px black edge, then 2px of the background, so text keeps 4.5:1 on a lit slab. */
export const labelHalo = (p: HoloPalette): string => `0 0 1px #000, 0 0 2px ${p.background}`

/**
 * The look's two type stacks (look spec §3.6), system fonts only: no web font is loaded, and nothing is fetched. Display
 * names districts, buildings and line labels; mono sets floor tags, orbs, subtitles and the chrome's overlines.
 */
export const DISPLAY_FONT = 'Bahnschrift, "DIN Alternate", "Roboto Condensed", "Segoe UI", system-ui, sans-serif'
export const MONO_FONT = '"Cascadia Mono", "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace'

/** A floor tag's number (look spec §3.6): the floor's place from the bottom, from 01, two digits at least. */
export const floorNumber = (k: number): string => String(k + 1).padStart(2, '0')

/**
 * The focus ring's declarations (look spec §7): `attention` amber, 2px, with 1px of the theme background inside it and
 * outside it. Amber on the brightest lit slab is about 1.03:1, so the ring alone would vanish over the map; drawn over
 * the canvas, the 2D map or the card, its outer colour is the background (3:1 or more on every slab) and amber is read
 * against the background on both sides. The outline (1-3px out) paints over the box shadow, which fills 0-4px.
 */
export const focusRing = (p: HoloPalette): string =>
  `outline:2px solid ${p.attention};outline-offset:1px;box-shadow:0 0 0 4px ${p.background}`
/**
 * The same ring drawn inside an element's edge, for one whose outside is clipped (the map's host fills the stage): as
 * box shadows on a layer over the element's content, background 0-1px and 3-4px in, amber 1-3px.
 */
export const focusRingInset = (p: HoloPalette): string =>
  `box-shadow:inset 0 0 0 1px ${p.background},inset 0 0 0 3px ${p.attention},inset 0 0 0 4px ${p.background}`

/**
 * A panel over the map (look spec §3.7), the app's pane and the exported page alike: a dark gradient the map shows
 * through, blurred, only over a city a GPU draws at High (ASKFLAKE).
 */
export const PANEL_FILL = 'linear-gradient(180deg,rgba(6,26,42,.72),rgba(2,10,18,.6))'
/** A panel's 1px edge, in the holo cyan. */
export const PANEL_BORDER = 'rgba(80,200,255,.25)'
export const PANEL_BLUR = 'blur(10px)'
/**
 * The fill of a panel over a map drawn in software, at Low or Flat, or with no city at all: the panel's gradient,
 * opaque, with no backdrop blur. worldPane's SOLID_PANEL is the same string, kept equal by a test (that module
 * imports nothing from the engine, so it stays in App's main chunk). In software the compositor draws the blur again
 * on every frame in which anything on the page changes, and that blur alone kept a 4-core machine at 100%.
 */
export const PANEL_SOLID = 'linear-gradient(180deg,rgb(6,26,42),rgb(2,10,18))'

// ======== 2. Themes =====================================================================================================
// Lumopolis themes: plain colour data. The renderer turns these strings into materials. Holotable (look
// spec §3.1) replaced Neon (D2); Blueprint and Glass keep the prototype's palettes. Background, glow and text come
// from the theme's palette (section 1), so the two never disagree.

export interface Theme {
  background: string
  /** Platform and rim colour of a district. */
  district: string
  conduit: string
  glow: string
  text: string
  /** Exponential fog density; the renderer scales it up while a building is open. */
  fogDensity: number
}

// The theme pickers (the toolbar's and the exported page's) show each name capitalized: "Holotable" where "Neon" was.
export type ThemeName = 'holotable' | 'blueprint' | 'glass' // PENDING SIGN-OFF

/** The theme the map opens in. */
export const DEFAULT_THEME: ThemeName = 'holotable'

const H = PALETTES.holotable
const B = PALETTES.blueprint
const G = PALETTES.glass

/**
 * Holotable's district colour is its background lifted 8% toward holo (#06141d), a dark navy platform just above the
 * table, as Neon's was above its own background; its fog is Neon's 0.006, as the layout's scale did not change.
 */
export const THEMES: Record<ThemeName, Theme> = {
  holotable: { background: H.background, district: '#06141d', conduit: H.holo, glow: H.holo, text: H.ink, fogDensity: 0.006 },
  blueprint: { background: B.background, district: '#0a2647', conduit: '#bae6fd', glow: B.holo, text: B.ink, fogDensity: 0.005 },
  glass: { background: G.background, district: '#1f2937', conduit: '#93c5fd', glow: G.holo, text: G.ink, fogDensity: 0.0045 },
}

/** The names a theme was saved or passed under before it was renamed: Neon became Holotable (D2). */
const RENAMED: ReadonlyArray<readonly [string, ThemeName]> = [['neon', 'holotable']]

/**
 * A theme name as the map knows it: a current name as it is, a renamed one (`neon`) as its new name, anything else
 * null (left alone by the caller, as an unknown theme always was).
 */
export function normalizeTheme(name: unknown): ThemeName | null {
  if (typeof name !== 'string') return null
  if (Object.keys(THEMES).includes(name)) return name as ThemeName
  const renamed = RENAMED.find(([old]) => old === name)
  return renamed ? renamed[1] : null
}

// ======== 3. Marks ======================================================================================================
// What the Holotable look draws, as data (look spec §4): every mark is either a data mark, taken from the scene model
// (so from doc fields and nothing else), or one of the named stage marks of §4.3, taken from the layout's extent, the
// tier and the palette. The 2.0 spec's rule #12, extended to every mark; worldFacts.test.ts pins both halves.
// Pure: no Three.js, no clock, no window.

/** The closed list of stage marks (look spec §4.3), in drawing order. Nothing else may draw that is not data. */
export const STAGE_MARKS = ['disc', 'discSweep', 'track', 'beams', 'shafts', 'dust', 'vignetteGrain'] as const
export type StageKind = typeof STAGE_MARKS[number]

/** The disc reaches this far past the farthest plate edge (the spike's 1.06). */
export const DISC_SCALE = 1.06
/** The disc of a world with no plates. */
export const DISC_MIN_RADIUS = 10
/** The outside-ring track is a loop of this many segments. */
export const TRACK_SEGMENTS = 256
/** The grade pass's vignette and grain (look spec §3.3), where the tier has a composer and grain. */
const VIGNETTE = 0.5
const GRAIN = 0.03

/** The grade pass's vignette and grain at `tier`: none without a composer, grain only where the tier has it. */
export function gradeOf(tier: TierName): { vignette: number; grain: number } {
  const look = TIER_LOOK[tier]
  return { vignette: look.composer ? VIGNETTE : 0, grain: look.grain ? GRAIN : 0 }
}

export type DataMark =
  | { kind: 'plate'; id: string; pos: Vec3; radius: number; hue: number; color: string; gain: number; members: number }
  | {
    kind: 'slab'; id: string; pos: Vec3; floors: number; height: number; look: Look; color: string
    /** The verified ring's colour, or null when the part is not verified. */
    ring: string | null
    outline: boolean; heat: number; heatColor: string; processShell: string | null
  }
  | { kind: 'conduit'; id: string; from: Vec3; to: Vec3; ctrl: Vec3; width: number; color: string; dashed: boolean; cargo: string }
  | { kind: 'orb'; id: string; pos: Vec3; fog: boolean; color: string }

/** A point on the table, [x, z]. */
export type TablePoint = [number, number]

export type StageMark =
  | { kind: 'disc'; center: TablePoint; radius: number; color: string; arcColor: string; moving: boolean }
  /** The sweep runs only while the world is working (a compile or an Ask); `moving` is whether the tier animates it. */
  | { kind: 'discSweep'; center: TablePoint; radius: number; whileWorking: true; moving: boolean }
  | { kind: 'track'; radius: number; segments: number; color: string }
  | { kind: 'beams'; from: TablePoint; to: TablePoint[]; color: string }
  | { kind: 'shafts'; count: number }
  | { kind: 'dust'; count: number; stars: true }
  | { kind: 'vignetteGrain'; vignette: number; grain: number }

/** The layout's extent: the table's centre and reach round the plates, and the ring the outside orbs sit on. */
export interface LayoutExtent {
  /** The centre of the box round every plate (position ± radius). */
  center: TablePoint
  /** The farthest any plate's edge lies from the centre. */
  reach: number
  /** The farthest an orb lies from the origin (the compiler rings the orbs round it), or null with no orbs. */
  orbRing: number | null
}

/**
 * The extent the stage marks follow. Nothing computed it before this task: the compiler places the orbs on a ring
 * past the farthest building (compile.ts, in main), and the renderer only read positions. Defined here as the
 * spike's table (core.js) measures it.
 */
export function layoutExtent(scene: Pick<SceneModel, 'districts' | 'orbs'>): LayoutExtent {
  let [minX, minZ, maxX, maxZ] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const d of scene.districts) {
    minX = Math.min(minX, d.pos[0] - d.radius)
    maxX = Math.max(maxX, d.pos[0] + d.radius)
    minZ = Math.min(minZ, d.pos[2] - d.radius)
    maxZ = Math.max(maxZ, d.pos[2] + d.radius)
  }
  const center: TablePoint = scene.districts.length > 0 ? [(minX + maxX) / 2, (minZ + maxZ) / 2] : [0, 0]
  let reach = 0
  for (const d of scene.districts) reach = Math.max(reach, Math.hypot(d.pos[0] - center[0], d.pos[2] - center[1]) + d.radius)
  let orbRing: number | null = null
  for (const o of scene.orbs) orbRing = Math.max(orbRing ?? 0, Math.hypot(o.pos[0], o.pos[2]))
  return { center, reach, orbRing }
}

/** Every mark of `scene` in `palette` at `tier` (High when none is given): the data marks, then the stage marks. */
export function holoMarks(scene: SceneModel, palette: HoloPalette, tier: TierName = 'high'): { data: DataMark[]; stage: StageMark[] } {
  const data: DataMark[] = [
    ...scene.districts.map((d): DataMark => ({
      kind: 'plate', id: d.id, pos: d.pos, radius: d.radius, hue: foldHue(d.hue), color: plateColor(d.hue), gain: memberGain(d.members), members: d.members,
    })),
    ...scene.buildings.map((b): DataMark => ({
      kind: 'slab', id: b.id, pos: b.pos, floors: b.floors, height: b.height, look: b.look,
      color: b.look === 'amber' ? palette.attention : palette.holo, ring: b.ring ? palette.seal : null,
      outline: b.outline, heat: b.heat, heatColor: palette.heat, processShell: b.processShell ?? null,
    })),
    // A line keeps its cargo colour as the doc gives it: cargo colours are data, and the legend shows them as they are.
    ...scene.conduits.map((c): DataMark => ({ kind: 'conduit', id: c.id, from: c.from, to: c.to, ctrl: c.ctrl, width: c.width, color: c.color, dashed: c.dashed, cargo: c.cargo })),
    ...scene.orbs.map((o): DataMark => ({ kind: 'orb', id: o.id, pos: o.pos, fog: o.fog, color: palette.orb })),
  ]

  return { data, stage: stageMarks(scene, palette, tier) }
}

/**
 * The stage marks alone of `scene` in `palette` at `tier` (High when none is given), in drawing order: what the stage
 * is built and fitted from (section 6), without the data marks. They read only the plates and the orbs.
 */
export function stageMarks(scene: Pick<SceneModel, 'districts' | 'orbs'>, palette: HoloPalette, tier: TierName = 'high'): StageMark[] {
  const look = TIER_LOOK[tier]
  const extent = layoutExtent(scene)
  const radius = scene.districts.length > 0 ? extent.reach * DISC_SCALE : DISC_MIN_RADIUS
  const stage: StageMark[] = [
    { kind: 'disc', center: extent.center, radius, color: palette.holo, arcColor: palette.attention, moving: look.discMoving },
    { kind: 'discSweep', center: extent.center, radius, whileWorking: true, moving: look.scanLinesMoving },
  ]
  if (extent.orbRing !== null) stage.push({ kind: 'track', radius: extent.orbRing, segments: TRACK_SEGMENTS, color: palette.holo })
  // A beam stands on each plate: the plates' positions, which the layout gives; no data of their own.
  if (look.beams) stage.push({ kind: 'beams', from: extent.center, to: scene.districts.map((d): TablePoint => [d.pos[0], d.pos[2]]), color: palette.holo })
  stage.push(
    { kind: 'shafts', count: look.shafts },
    { kind: 'dust', count: look.dust, stars: true },
    { kind: 'vignetteGrain', ...gradeOf(tier) },
  )
  return stage
}

// ======== 4. Shaders ====================================================================================================
// The Holotable stage's shaders (look spec §3.2-3.4): the projector disc, the light shafts, the beams and the grade
// pass, with the uniforms each is made with and the pure geometry of the shafts and beams. Pure: no Three.js, no
// clock, no window; sections 5 and 6 make the objects and threeRenderer feeds the clocks.
//
// GLSL 1 throughout (texture2D, gl_FragColor, attribute, varying) and no #version: three.js writes the version line
// and, on WebGL 2, maps those words to GLSL 3; r160 still falls back to WebGL 1. themes.shaders.test.ts pins both.

/** The define every Holotable shader carries, which the bundle check (plan Task 16) looks for in the built viewers. */
export const HOLO_SLAB = 'HOLO_SLAB'

/** The disc's height at rest (the spike's), under the grid (-1.3) and the plates, whose foot is at PLATE_FOOT. */
export const DISC_Y = -1.4
/** The underside of a district plate (its 1.2-tall prism stands at y -0.6). */
export const PLATE_FOOT = -1.2
/** The outside-ring track lies just above the disc. */
export const TRACK_Y = DISC_Y + 0.05
/** The beams' strength (the spike's uK). */
export const BEAM_K = 0.15
/** A beam's radius, as a share of its plate's. */
const BEAM_SHARE = 0.86
/** The brightest any light the stage adds may be, per channel: never white (world-visual's MAX_WHITE_FRACTION). */
export const STAGE_MAX = 0.9
/** The disc's gain where bloom adds its glow (High and Low), and at Flat, where nothing does. */
export const DISC_GAIN = { bloomed: 0.6, flat: 0.8 } as const

/** How fast each moving part of the stage goes, in Hz (turns or cycles a second). Nothing exceeds 3 Hz (look spec §7). */
export const MOTION_HZ = {
  /** The cyan arcs round the disc's rim. */
  arcA: 0.012,
  /** The amber arcs, the other way. */
  arcB: 0.02,
  /** The sweep, while the world is working. */
  sweep: 0.045,
  /** The two ripples in the light shafts (the spike's 0.35 and 0.22 rad/s). */
  shaftA: 0.056,
  shaftB: 0.035,
  /** The light rising up the beams (the spike's 6 rad/s). */
  beam: 0.95,
  /** How often the grain changes. */
  grain: 2.5,
  /** A service orb's latitude/longitude grid, scrolling round it (a turn in 50 s). */
  orbGrid: 0.02,
  /** The selection mark's base ring, pulsing its scale (look spec §7: 0.5 Hz at 4%). */
  selectPulse: 0.5,
  // The slabs' light (SLAB_FRAG) and the renderer's loop (threeRenderer's animate), each at the rate it always had,
  // named here so the 3 Hz check reads every periodic motion of the map (plan Task 18, flashRate.test.ts).
  /** The scan lines running down a slab (2.2 rad/s). */
  slabScan: 2.2 / (2 * Math.PI),
  /** The bright band climbing the slabs, 80 high, crossed in 20 s. */
  slabBand: 0.05,
  /** The seals' rings (0.8 rad/s). */
  sealTurn: 0.8 / (2 * Math.PI),
  /** A packet's lap of its line, solid and dashed: each packet's own is this x 0.75 to 1.25. */
  packetLap: 0.11,
  packetLapDashed: 0.06,
  /** A packet's tumble about its x and y axes (1 and 1.3 rad/s). */
  packetSpinX: 1 / (2 * Math.PI),
  packetSpinY: 1.3 / (2 * Math.PI),
  /** The fog's drift round its building (0.1 rad/s): each sprite's own is this x 1 to 2.5. */
  fogTurn: 0.1 / (2 * Math.PI),
  /** The fog's bob up and down (1 rad/s). */
  fogBob: 1 / (2 * Math.PI),
  /** The wireframes' and the dashed lines' pulse (2.2 rad/s). */
  wirePulse: 2.2 / (2 * Math.PI),
  /** A part the proposal takes away, pulsing its opacity. */
  fadePulse: 0.5,
  /** The selection mark's turn (0.5 rad/s). */
  selRingTurn: 0.5 / (2 * Math.PI),
  /** The flow dots running up an opened building. */
  flowDots: 0.35,
} as const

/** A number as a GLSL float literal. */
export const glf = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n))

/**
 * The arrival (look spec §3.8): on the first open in a session the world arrives in ARRIVAL.end seconds. The disc draws
 * round (disc), the buildings grow up from the ground district by district (each district from its districtArrive, over
 * `build`), the conduits draw along their length (conduits), and the orbs fade in (orbs). Only uniforms move: every
 * object stands at its final place from the first frame, so a pick, screenPoint and the e2e checks work all through it.
 * Each span is [from, to] in seconds.
 */
export const ARRIVAL = {
  disc: [0, 0.4], buildFrom: 0.25, buildSpread: 0.45, build: 0.5, conduits: [0.9, 1.4], orbs: [1.2, 1.6], end: 1.6,
} as const

/** The arrival's ease, the smoothstep cubic (flat at both ends), on a share held to 0..1; holoGrow writes it in GLSL. */
export const arrivalEase = (g: number): number => {
  const x = Math.min(1, Math.max(0, g))
  return x * x * (3 - 2 * x)
}
const spanAt = (t: number, [from, to]: readonly [number, number]): number => arrivalEase((t - from) / (to - from))

/** When the buildings of district `i` of `count` start to grow (one out of range is held to the range). */
export function districtArrive(i: number, count: number): number {
  const k = count > 1 ? Math.min(count - 1, Math.max(0, i)) / (count - 1) : 0
  return ARRIVAL.buildFrom + ARRIVAL.buildSpread * k
}

/** How far a building whose district starts at `delay` has grown at `t` seconds (holoGrow, in the slab shader). */
export const arriveGrow = (t: number, delay: number): number => arrivalEase((t - delay) / ARRIVAL.build)

/** How far each layer of the arrival has come at `t` seconds (0 to 1), for district `districtIndex` of `count`. */
export interface ArrivalProgress { disc: number; buildings: number; conduits: number; orbs: number }

export function arrivalAt(t: number, districtIndex: number, count: number): ArrivalProgress {
  return {
    disc: spanAt(t, ARRIVAL.disc),
    buildings: arriveGrow(t, districtArrive(districtIndex, count)),
    conduits: spanAt(t, ARRIVAL.conduits),
    orbs: spanAt(t, ARRIVAL.orbs),
  }
}

/** arriveGrow in GLSL: `now` the arrival's time (uArrive, ARRIVAL.end at rest), `delay` the district's start (aArrive). */
const HOLO_GROW = `float holoGrow(float now, float delay) {
  float g = clamp((now - delay) / ${glf(ARRIVAL.build)}, 0.0, 1.0);
  return g * g * (3.0 - 2.0 * g);
}
`

const HEAD = `#define ${HOLO_SLAB} 1\n#define HOLO_TAU 6.28318531\n#define HOLO_MAX ${glf(STAGE_MAX)}\n`
/** Every lit fragment ends the way three.js's own materials do: tone mapped (on screen) and in the output's colour space. */
const TAIL = '  #include <tonemapping_fragment>\n  #include <colorspace_fragment>\n'

export const DISC_VERT = `${HEAD}varying vec3 vL;
void main() {
  vL = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

export const DISC_FRAG = `${HEAD}uniform float uR;
uniform float uTime;
uniform float uSweep;
uniform float uSweepOn;
uniform vec3 uCyan;
uniform vec3 uAmber;
uniform float uGain;
uniform float uDraw;
varying vec3 vL;
float ringL(float r, float at, float fr, float px) { return 1.0 - smoothstep(0.0, px * fr, abs(r - at)); }
float band(float r, float a, float b, float fr) { return smoothstep(a - fr, a, r) * (1.0 - smoothstep(b, b + fr, r)); }
float tick(float a, float n, float fa) { float t = fract(a * n); return 1.0 - smoothstep(0.5, 1.5, min(t, 1.0 - t) / max(fa * n, 1e-5)); }
void main() {
  float r = length(vL.xz) / uR;
  if (r > 1.12) discard;
  float fr = max(fwidth(r), 1e-5);
  float a = atan(vL.z, vL.x + 1e-4) / HOLO_TAU + 0.5;
  if (a > uDraw) discard;
  float fa = min(max(fwidth(a), 1e-6), 0.002);
  float k = 0.09 * exp(-r * r * 2.6) + 0.035 * (1.0 - smoothstep(0.15, 1.0, r));
  k += ringL(r, 1.0, fr, 1.6) + 0.4 * ringL(r, 0.986, fr, 1.0) + 0.32 * ringL(r, 0.9, fr, 1.0) + 0.16 * ringL(r, 0.62, fr, 1.0) + 0.12 * ringL(r, 0.34, fr, 1.0);
  float t10 = tick(a, 36.0, fa) * band(r, 0.918, 0.975, fr);
  float t2 = tick(a, 180.0, fa) * band(r, 0.952, 0.975, fr);
  k += 0.5 * t10 + 0.26 * t2;
  float spokes = tick(a, 24.0, fa) * step(0.34, r) * step(r, 0.9) * 0.05;
  float cr = fract(r * 18.0);
  float conc = (1.0 - smoothstep(0.5, 1.5, min(cr, 1.0 - cr) / (fr * 18.0))) * step(r, 0.9) * 0.035;
  float arcs = band(r, 1.022, 1.036, fr) * step(fract(fract(a + uTime * ${glf(MOTION_HZ.arcA)}) * 3.0), 0.21);
  float arcB = band(r, 1.056, 1.062, fr) * step(fract(fract(a - uTime * ${glf(MOTION_HZ.arcB)}) * 2.0), 0.07);
  float dots = tick(a, 90.0, fa * 2.0) * band(r, 1.08, 1.086, fr) * 0.5;
  float sweep = exp(-fract(a - uSweep) * 18.0) * step(r, 0.9) * 0.06 * uSweepOn;
  vec3 col = uCyan * (k + spokes + conc + arcs * 0.75 + dots + sweep) + uAmber * (arcB * 0.7 + t10 * step(0.99, fract(a * 4.0 + 0.005)) * 1.2);
  gl_FragColor = vec4(min(col * uGain, vec3(HOLO_MAX)), 1.0);
${TAIL}}
`

export const SHAFT_VERT = `${HEAD}attribute float aK;
varying float vK;
varying vec2 vUv;
void main() {
  vK = aK;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

export const SHAFT_FRAG = `${HEAD}uniform float uTime;
uniform vec3 uCyan;
varying float vK;
varying vec2 vUv;
void main() {
  float fall = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 2.4);
  float s = 0.5 + 0.5 * sin(vUv.x * HOLO_TAU * 29.0 + uTime * HOLO_TAU * ${glf(MOTION_HZ.shaftA)}) * sin(vUv.x * HOLO_TAU * 9.0 - uTime * HOLO_TAU * ${glf(MOTION_HZ.shaftB)});
  s = s * s * s;
  float k = fall * (0.02 + 0.11 * s) * vK;
  gl_FragColor = vec4(min(uCyan * k, vec3(HOLO_MAX)), 1.0);
${TAIL}}
`

export const BEAM_VERT = `${HEAD}varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

export const BEAM_FRAG = `${HEAD}uniform float uTime;
uniform float uK;
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  float h = vUv.y;
  float k = (0.05 + 0.25 * pow(clamp(1.0 - h, 0.0, 1.0), 3.0)) * uK * (0.8 + 0.2 * sin(h * 40.0 - uTime * HOLO_TAU * ${glf(MOTION_HZ.beam)}));
  gl_FragColor = vec4(min(uColor * k, vec3(HOLO_MAX)), 1.0);
${TAIL}}
`

export const GRADE_VERT = `${HEAD}varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

/** The last pass, on the finished picture: a vignette, and grain whose pattern changes only when uSeed steps. */
export const GRADE_FRAG = `${HEAD}uniform sampler2D tDiffuse;
uniform float uSeed;
uniform float uGrain;
uniform float uVignette;
varying vec2 vUv;
float holoHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec4 c = texture2D(tDiffuse, vUv);
  vec2 d = (vUv - 0.5) * vec2(1.0, 0.82);
  float v = 1.0 - smoothstep(0.18, 0.78, length(d));
  c.rgb *= mix(1.0 - uVignette, 1.0, v);
  c.rgb += (holoHash(vUv * vec2(1931.0, 1213.0) + fract(uSeed * 0.618034)) - 0.5) * uGrain;
  c.rgb = max(c.rgb, vec3(0.0));
  gl_FragColor = c;
}
`

/** A lit line's light over its resting light, and a dimmed one's (look spec §3.2). */
export const RIBBON_LIT = 4
export const RIBBON_DIM = 0.08
/** A lit line's width over its resting width (1.5 px to 3.0 px at the reference width). */
export const RIBBON_LIT_WIDTH = 2
/** The dashed ribbon's pattern in world units along the line, as the dashed lines had it: a dash of 1, a gap of 0.7. */
export const RIBBON_DASH = { dash: 1, gap: 0.7 } as const
/** The pulse head's half-length and its tail's, as shares of the line (the head travels t from 0 to 1). */
export const RIBBON_HEAD = { length: 0.035, tail: 0.14 } as const

/**
 * A conduit ribbon (look spec §3.2): each vertex sits on its line's curve and is pushed aWidth / 2 pixels to its side
 * (aSide) across the line's direction on screen, so the line keeps its width in pixels at any distance. aState is the
 * line's focus (RIBBON_STATE: 1 lit, 0 at rest, -1 dimmed); aEdge its slot, which the pulse head (uHeadEdge, at uHeadT
 * along it; -1 for none) is matched against.
 */
export const RIBBON_VERT = `${HEAD}attribute vec3 aTangent;
attribute float aSide;
attribute float aT;
attribute float aEdge;
attribute float aWidth;
attribute float aAlong;
attribute float aState;
attribute vec3 aColor;
uniform vec2 uRes;
uniform float uRatio;
uniform float uHeadEdge;
uniform float uHeadT;
varying vec3 vColor;
varying float vSide;
varying float vK;
varying float vAlong;
varying float vT;
varying float vHeadOn;
void main() {
  vec4 cp = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 cq = projectionMatrix * modelViewMatrix * vec4(position + aTangent * 0.5, 1.0);
  vec2 dir = (cq.xy / cq.w - cp.xy / cp.w) * uRes;
  float l = length(dir);
  dir = l > 1e-6 ? dir / l : vec2(1.0, 0.0);
  float lit = step(0.5, aState);
  float dim = step(aState, -0.5);
  vHeadOn = step(abs(aEdge - uHeadEdge), 0.5);
  float dh = (aT - uHeadT) / ${glf(RIBBON_HEAD.length * 2)};
  float w = aWidth * uRatio * (1.0 + lit * ${glf(RIBBON_LIT_WIDTH - 1)}) * (1.0 + vHeadOn * exp(-dh * dh));
  cp.xy += vec2(-dir.y, dir.x) * aSide * w / uRes * cp.w;
  vColor = aColor;
  vSide = aSide;
  vK = mix(mix(1.0, ${glf(RIBBON_LIT)}, lit), ${glf(RIBBON_DIM)}, dim);
  vAlong = aAlong;
  vT = aT;
  gl_Position = cp;
}
`

/** The ribbon's light: brightest along its middle, the line's colour times its state, dashed where uDashed is 1, and the amber head. */
export const RIBBON_FRAG = `${HEAD}uniform float uGain;
uniform float uDraw;
uniform float uDashed;
uniform float uHeadT;
uniform vec3 uHead;
varying vec3 vColor;
varying float vSide;
varying float vK;
varying float vAlong;
varying float vT;
varying float vHeadOn;
void main() {
  if (vT > uDraw) discard;
  if (uDashed > 0.5 && mod(vAlong, ${glf(RIBBON_DASH.dash + RIBBON_DASH.gap)}) > ${glf(RIBBON_DASH.dash)}) discard;
  float core = 1.0 - smoothstep(0.4, 1.0, abs(vSide));
  float d = vT - uHeadT;
  float dh = d / ${glf(RIBBON_HEAD.length)};
  float head = vHeadOn * (d > 0.0 ? exp(-dh * dh) : exp(d / ${glf(RIBBON_HEAD.tail)}));
  vec3 col = vColor * (core * vK * uGain) + uHead * (head * core);
  gl_FragColor = vec4(min(col, vec3(HOLO_MAX)), 1.0);
${TAIL}}
`

export interface RibbonUniforms {
  uRes: Uniform<number[]>; uRatio: Uniform<number>; uGain: Uniform<number>; uDashed: Uniform<number>
  uHeadEdge: Uniform<number>; uHeadT: Uniform<number>; uHead: Uniform<number[]>
  /** How far along its length each line is drawn (the arrival's conduits, 1 at rest). */
  uDraw: Uniform<number>
}

/** A ribbon's uniforms: dashed or solid, its resting gain, and the pulse head's colour (`#rrggbb`: the palette's attention amber). */
export function ribbonUniforms(dashed: boolean, gain: number, head: string): RibbonUniforms {
  return {
    uRes: { value: [1, 1] }, uRatio: { value: 1 }, uGain: { value: gain }, uDashed: { value: dashed ? 1 : 0 },
    uHeadEdge: { value: -1 }, uHeadT: { value: 0 }, uHead: { value: linearRgb(head) }, uDraw: { value: 1 },
  }
}

/** A `#rrggbb` colour in linear light, as three.js keeps its own colours (sRGB decoded). */
export function linearRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  const lin = (byte: number): number => {
    const c = byte / 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255)]
}

interface Uniform<T> { value: T }
export interface DiscUniforms {
  uR: Uniform<number>; uTime: Uniform<number>; uSweep: Uniform<number>; uSweepOn: Uniform<number>
  uCyan: Uniform<number[]>; uAmber: Uniform<number[]>; uGain: Uniform<number>
  /** How much of the disc is drawn round from its start angle (the arrival's disc, 1 at rest). */
  uDraw: Uniform<number>
}
export interface GradeUniforms { tDiffuse: Uniform<null>; uSeed: Uniform<number>; uGrain: Uniform<number>; uVignette: Uniform<number> }

/** The disc's gain at `tier`: lower where bloom adds its glow (High and Low) than at Flat, where nothing does. */
export const discGain = (tier: TierName): number => (TIER_LOOK[tier].bloom ? DISC_GAIN.bloomed : DISC_GAIN.flat)

/** The disc's uniforms: its radius and colours from the disc mark, its gain from whether the tier blooms. */
export function discUniforms(disc: Extract<StageMark, { kind: 'disc' }>, tier: TierName): DiscUniforms {
  return {
    uR: { value: disc.radius },
    uTime: { value: 0 },
    uSweep: { value: 0 },
    uSweepOn: { value: 0 },
    uCyan: { value: linearRgb(disc.color) },
    uAmber: { value: linearRgb(disc.arcColor) },
    uGain: { value: discGain(tier) },
    uDraw: { value: 1 },
  }
}

/** The grade pass's uniforms at `tier` (gradeOf: the vignette at High and Low, grain only at High). */
export function gradeUniforms(tier: TierName): GradeUniforms {
  const g = gradeOf(tier)
  return { tDiffuse: { value: null }, uSeed: { value: 0 }, uGrain: { value: g.grain }, uVignette: { value: g.vignette } }
}

export function shaftUniforms(color: string): { uTime: Uniform<number>; uCyan: Uniform<number[]> } {
  return { uTime: { value: 0 }, uCyan: { value: linearRgb(color) } }
}

export function beamUniforms(color: string): { uTime: Uniform<number>; uK: Uniform<number>; uColor: Uniform<number[]> } {
  return { uTime: { value: 0 }, uK: { value: BEAM_K }, uColor: { value: linearRgb(color) } }
}

/** The light shafts standing on a disc of radius `r`: the wide one, then (where the tier draws two) the narrow one. */
export function shaftParts(r: number, count: number): Array<{ radius: number; height: number; k: number }> {
  return [{ radius: r, height: r * 0.55, k: 1 }, { radius: r * 0.62, height: r * 0.32, k: 0.6 }].slice(0, count)
}

/** One beam per plate, from the disc up to the plate's underside, inside its rim. `radii[i]` is plate `to[i]`'s radius. */
export function beamParts(to: ReadonlyArray<readonly [number, number]>, radii: readonly number[]): Array<{ x: number; z: number; radius: number; y0: number; y1: number }> {
  return to.map(([x, z], i) => ({ x, z, radius: radii[i] * BEAM_SHARE, y0: DISC_Y, y1: PLATE_FOOT }))
}

// ---------------- the outside orbs and the selection mark (look spec §3.2, §3.5) ----------------

/** The selected orb's light over its resting light (look spec §3.2). */
export const ORB_SELECTED = 2.2
/** A dimmed orb's light, as a share of its lit light (a dimmed part's 0.12). */
export const ORB_DIM = 0.12
/** An orb's gain where bloom adds its glow (High and Low), and at Flat, where nothing does. */
export const ORB_GAIN = { bloomed: 0.8, flat: 1.1 } as const
/** How many longitude and latitude lines a service orb's grid draws. */
export const ORB_GRID = { lon: 12, lat: 6 } as const
/** The glyphs, one instanced pool each, in drawing order. */
export const ORB_GLYPHS: readonly OrbGlyph[] = ['agent', 'service']

/** An orb's light (its aState): dimmed outside a focus, ORB_SELECTED times brighter when it is the selection. */
export const orbState = (inFocus: boolean, selected: boolean): number => (inFocus ? 1 : ORB_DIM) * (selected ? ORB_SELECTED : 1)

/** An orb's gain at `tier`: lower where bloom adds its glow than at Flat. */
export const orbGain = (tier: TierName): number => (TIER_LOOK[tier].bloom ? ORB_GAIN.bloomed : ORB_GAIN.flat)

/**
 * An outside orb (look spec §3.2), one instance of its glyph's pool: aState its light (orbState), aHeat its heat
 * (0 to 1, toward uHeat) and aFog whether a guess placed it (washed toward uFogTint, and fainter).
 */
export const ORB_VERT = `${HEAD}attribute float aState;
attribute float aHeat;
attribute float aFog;
varying vec3 vN;
varying vec3 vView;
varying vec2 vUv;
varying float vState;
varying float vHeat;
varying float vFog;
void main() {
  mat4 inst = mat4(1.0);
  #ifdef USE_INSTANCING
  inst = instanceMatrix;
  #endif
  vec4 wp = modelMatrix * inst * vec4(position, 1.0);
  vN = normalize(mat3(modelMatrix * inst) * normal);
  vView = cameraPosition - wp.xyz;
  vUv = uv;
  vState = aState;
  vHeat = aHeat;
  vFog = aFog;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

/** The orb's light: a fresnel rim, the scrolling latitude/longitude grid where uGrid is 1 (a service), clamped to HOLO_MAX. */
export const ORB_FRAG = `${HEAD}uniform float uTime;
uniform float uGain;
uniform float uShow;
uniform float uGrid;
uniform vec3 uColor;
uniform vec3 uHeat;
uniform vec3 uFogTint;
varying vec3 vN;
varying vec3 vView;
varying vec2 vUv;
varying float vState;
varying float vHeat;
varying float vFog;
float gridLine(float x) {
  float d = abs(fract(x - 0.5) - 0.5);
  return 1.0 - smoothstep(0.0, fwidth(x) * 1.5, d);
}
void main() {
  float rim = 1.0 - abs(dot(normalize(vN), normalize(vView)));
  float fres = rim * rim;
  float lon = gridLine(vUv.x * ${glf(ORB_GRID.lon)} + uTime * ${glf(MOTION_HZ.orbGrid * ORB_GRID.lon)});
  float grid = uGrid * max(lon, gridLine(vUv.y * ${glf(ORB_GRID.lat)}));
  vec3 base = mix(mix(uColor, uHeat, vHeat), uFogTint, vFog * 0.6);
  float k = (0.14 + 0.8 * fres + 0.5 * grid) * vState * uGain * uShow * (1.0 - 0.45 * vFog);
  gl_FragColor = vec4(min(base * k, vec3(HOLO_MAX)), 1.0);
${TAIL}}
`

export interface OrbUniforms {
  uTime: Uniform<number>; uGain: Uniform<number>; uGrid: Uniform<number>
  uColor: Uniform<number[]>; uHeat: Uniform<number[]>; uFogTint: Uniform<number[]>
  /** How far the orbs have faded in (the arrival's orbs, 1 at rest). */
  uShow: Uniform<number>
}

/** A glyph's pool uniforms at `tier`: only a service draws the grid. Colours are `#rrggbb`. */
export function orbUniforms(glyph: OrbGlyph, tier: TierName, colors: { orb: string; heat: string; fogTint: string }): OrbUniforms {
  return {
    uTime: { value: 0 }, uGain: { value: orbGain(tier) }, uGrid: { value: glyph === 'service' ? 1 : 0 },
    uColor: { value: linearRgb(colors.orb) }, uHeat: { value: linearRgb(colors.heat) }, uFogTint: { value: linearRgb(colors.fogTint) },
    uShow: { value: 1 },
  }
}

/** Writes each orb's light (orbState) into `out`; true when one changed, so the attribute uploads only then. */
export function writeOrbStates(ids: readonly string[], focusIds: ReadonlySet<string> | null, selectedId: string | null, out: Float32Array): boolean {
  let changed = false
  ids.forEach((id, i) => {
    const v = Math.fround(orbState(focusIds === null || focusIds.has(id), id === selectedId)) // as the Float32Array holds it, so an unchanged light compares equal
    if (out[i] !== v) {
      out[i] = v
      changed = true
    }
  })
  return changed
}

/** The selection column's light: never above this, so a selected tower never burns white (look spec §3.3). */
export const SELECT_COLUMN_ALPHA = 0.35
/**
 * The selection mark's rings (look spec §3.5): the base ring, the hex ring round it, and the width of the stroke in the
 * theme's background round each, which keeps the mark 3:1 against the brightest lit slab behind it (§7).
 */
export const SELECT_RING = { radius: 4.8, tube: 0.2, hexRadius: 6.2, hexTube: 0.14, stroke: 0.32 } as const
/** How far the column rises over its part's top. */
export const SELECT_COLUMN_OVER = 6
/** How much the base ring's scale pulses (look spec §7: 4%). */
export const SELECT_PULSE_SCALE = 0.04

/** The base ring's scale at `t` seconds: 4% at 0.5 Hz; 1 at t = 0, where reduced motion holds it. */
export const selectPulse = (t: number): number => 1 + SELECT_PULSE_SCALE * Math.sin(2 * Math.PI * MOTION_HZ.selectPulse * t)

/** The selection mark's colours: its core (D1's ice-white) and the stroke round it (the theme's background). */
export const selectColors = (p: HoloPalette): { core: string; separator: string } => ({ core: p.select, separator: p.background })

/**
 * The selection column: a light up the part (vH 0 at its foot, 1 at its top) at its rim only, fading upward. Face on, where
 * the column stands in front of the part's own lit slabs, it adds nothing: a fill there piled the selected tower to white
 * (Review Focus 3, the big project's close-up at 0.52% with a fill against 0.26% without the column).
 */
export const SELECT_COLUMN_VERT = `${HEAD}varying float vH;
varying vec3 vN;
varying vec3 vView;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vH = position.y;
  vN = normalize(mat3(modelMatrix) * normal);
  vView = cameraPosition - wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

/** Its light, at most SELECT_COLUMN_ALPHA of its colour whatever uAlpha is set to, and only where the wall turns away. */
export const SELECT_COLUMN_FRAG = `${HEAD}uniform vec3 uColor;
uniform float uAlpha;
varying float vH;
varying vec3 vN;
varying vec3 vView;
void main() {
  float rim = 1.0 - abs(dot(normalize(vN), normalize(vView)));
  float edge = rim * rim;
  float a = min(uAlpha, ${glf(SELECT_COLUMN_ALPHA)}) * clamp(1.0 - vH, 0.0, 1.0) * edge;
  gl_FragColor = vec4(min(uColor * a, vec3(HOLO_MAX)), 1.0);
${TAIL}}
`

export interface SelectColumnUniforms { uColor: Uniform<number[]>; uAlpha: Uniform<number> }

/** The column's uniforms in `color` (`#rrggbb`), at its full SELECT_COLUMN_ALPHA. */
export const selectColumnUniforms = (color: string): SelectColumnUniforms => ({ uColor: { value: linearRgb(color) }, uAlpha: { value: SELECT_COLUMN_ALPHA } })

// ---------------- the hologram slab and the district plate (look spec §3.2, §3.3) ----------------

/** A dimmed slab's light, as a share of its lit light (look spec §3.2). */
export const SLAB_DIM = 0.14
/** How fast a slab's fill falls with the floors above it along a view ray (look spec §3.3's white-out budget). */
export const STACK_FALL = 0.12
/** The states a slab's `aState` takes: each inside its band, away from the band edges the shader tests. */
export const SLAB_STATE = { selected: 1.5, hovered: 1, related: 0.5, rest: 0, dimmed: -1 } as const
/**
 * A slab's gain where bloom adds its glow (High and Low), and at Flat, where nothing does (look spec §3.3): `flat` with
 * the slabs blended by max (each keeps the brightest layer under it), `flatAdded` where they can only add (a WebGL 1
 * context without EXT_blend_minmax), cut so overlapping floors still stay below white: measured in SwiftShader on
 * WebGL 1 with the extension withheld, a Termpolis repo card at 0.6 was 4.4% white, at 0.15 0.58%, and at 0.12 0.29%
 * (budget 0.5%), with the overview's mean over the background still 21 and more; world-engine's dense district (49
 * towers of 6 to 14 floors) peaks at 0.027% white on it, inside look spec §3.3's 0.197% budget.
 */
export const SLAB_GAIN = { bloomed: 0.8, flat: 1.3, flatAdded: 0.12 } as const
/** Each look's `aLook` code: by it the shader draws a wire with no fill, a fog veil or a fading pulse. */
export const LOOK_CODE: Record<Look, number> = { solid: 0, wire: 1, amber: 2, fog: 3, fading: 4 }
/** The slab's fill at rest (its fresnel, scan lines, sweep and roof are scaled by it). */
export const SLAB_FILL = 0.3

/**
 * A slab's state (the spike's encoding, look spec §3.2): selected 1.5, hovered 1, related 0.5 (in the focus of what is
 * hovered or selected), dimmed -1 (outside a focus), and 0 with no focus. Selection wins over hover, hover over related.
 */
export function slabState(focus: boolean, selected: boolean, hovered: boolean, related: boolean): number {
  if (selected) return SLAB_STATE.selected
  if (hovered) return SLAB_STATE.hovered
  if (!focus) return SLAB_STATE.rest
  return related ? SLAB_STATE.related : SLAB_STATE.dimmed
}

/** What the slab shader makes of a state: `1 + 0.8 hover + 0.35 related + 0.9 selected`, times SLAB_DIM when dimmed. */
export function slabGain(state: number): number {
  const selected = state >= 1.5 ? 1 : 0
  const hover = state >= 0.75 ? 1 - selected : 0
  const related = state >= 0.25 && state < 0.75 ? 1 : 0
  return (1 + 0.8 * hover + 0.35 * related + 0.9 * selected) * (state <= -0.5 ? SLAB_DIM : 1)
}

/** A slab's fill with `stack` floors above it: `1 / (1 + 0.12 * stack)`, so a tall tower's fill never sums to white. */
export const stackFill = (stack: number): number => 1 / (1 + STACK_FALL * stack)

/** The slab's gain at `tier`: higher at Flat, where no bloom adds its glow, unless the slabs there can only add (`max` false). */
export const slabTierGain = (tier: TierName, max = true): number =>
  TIER_LOOK[tier].bloom ? SLAB_GAIN.bloomed : max ? SLAB_GAIN.flat : SLAB_GAIN.flatAdded

const LOOK_TEST = 'float lookIs(float l, float c) { return step(c - 0.5, l) * (1.0 - step(c + 0.5, l)); }\n'

export const SLAB_VERT = `${HEAD}attribute float aState;
attribute float aHeat;
attribute float aStack;
attribute float aLook;
attribute float aArrive;
attribute vec3 lineColor;
uniform float uArrive;
varying vec3 vBox;
varying vec3 vBoxN;
varying vec3 vN;
varying vec3 vView;
varying float vY;
varying vec3 vFill;
varying vec3 vLine;
varying float vState;
varying float vHeat;
varying float vStack;
varying float vLook;
varying float vGrow;
${HOLO_GROW}void main() {
  mat4 inst = mat4(1.0);
  #ifdef USE_INSTANCING
  inst = instanceMatrix;
  #endif
  // The arrival grows the slab up from the ground (y = 0 of the world it stands in): only the drawing, never its place.
  vGrow = holoGrow(uArrive, aArrive);
  vec4 mp = inst * vec4(position, 1.0);
  mp.y *= vGrow;
  vec4 wp = modelMatrix * mp;
  vBox = position;
  vBoxN = normal;
  vN = normalize(mat3(modelMatrix * inst) * normal);
  vView = cameraPosition - wp.xyz;
  vY = wp.y;
  vFill = vec3(1.0);
  #ifdef USE_INSTANCING_COLOR
  vFill = instanceColor;
  #endif
  vLine = lineColor;
  vState = aState;
  vHeat = aHeat;
  vStack = aStack;
  vLook = aLook;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

/**
 * The hologram slab: a fresnel fill, edges from fwidth (on a unit box: uEdges), scan lines sin(worldY * 6.5 - t * 2.2),
 * a slow sweep band and a brighter roof, lit by its state and its look, clamped to HOLO_MAX. No per-slab flicker (§7).
 */
export const SLAB_FRAG = `${HEAD}uniform float uTime;
uniform float uGain;
uniform float uFill;
uniform float uWire;
uniform float uFade;
uniform float uEdges;
uniform vec3 uHeatColor;
varying vec3 vBox;
varying vec3 vBoxN;
varying vec3 vN;
varying vec3 vView;
varying float vY;
varying vec3 vFill;
varying vec3 vLine;
varying float vState;
varying float vHeat;
varying float vStack;
varying float vLook;
varying float vGrow;
${LOOK_TEST}void main() {
  float sel = step(1.5, vState);
  float hov = step(0.75, vState) * (1.0 - sel);
  float rel = step(0.25, vState) * (1.0 - step(0.75, vState));
  float gain = (1.0 + 0.8 * hov + 0.35 * rel + 0.9 * sel) * mix(1.0, ${glf(SLAB_DIM)}, 1.0 - step(-0.5, vState));
  float wire = lookIs(vLook, ${glf(LOOK_CODE.wire)});
  float fog = lookIs(vLook, ${glf(LOOK_CODE.fog)});
  float fading = lookIs(vLook, ${glf(LOOK_CODE.fading)});
  float edge = 0.0;
  if (uEdges > 0.5) {
    vec3 axis = abs(vBoxN);
    vec3 px = (0.5 - abs(vBox)) / max(fwidth(vBox), vec3(1e-6));
    float e = 1e6;
    if (axis.x < 0.5) e = min(e, px.x);
    if (axis.y < 0.5) e = min(e, px.y);
    if (axis.z < 0.5) e = min(e, px.z);
    edge = 1.0 - smoothstep(0.0, 1.0, e);
  }
  // Squares written out: pow's base must not be negative in GLSL ES (undefined, NaN on some drivers, which bloom spreads).
  float rim1 = max(1.0 - abs(dot(normalize(vN), normalize(vView))), 0.0);
  float fres = rim1 * rim1;
  float scan = 0.5 + 0.5 * sin(vY * 6.5 - uTime * HOLO_TAU * ${glf(MOTION_HZ.slabScan)});
  float bandY = vY - mod(uTime * ${glf(MOTION_HZ.slabBand * 80)}, 80.0) + 10.0;
  float band = exp(-bandY * bandY * 0.08);
  float roof = step(0.5, vBoxN.y);
  float fill = (0.25 + 0.45 * fres + 0.1 * scan + 0.2 * band + 0.3 * roof) * uFill / (1.0 + ${glf(STACK_FALL)} * vStack);
  fill *= (1.0 - wire) * mix(1.0, 0.6, fog);
  vec3 col = mix(vFill, uHeatColor, vHeat * 0.5) * fill + vLine * edge * mix(1.0, uWire, wire);
  col *= mix(1.0, uFade, fading);
  gl_FragColor = vec4(min(col * gain * uGain * vGrow, vec3(HOLO_MAX)), 1.0);
${TAIL}}
`

/** The district plate's focus at rest, lit (its building hovered or in focus), selected, and dimmed (look spec §3.2). */
export const PLATE_FOCUS = { rest: 0, lit: 0.5, selected: 0.7, dimmed: -0.5 } as const
/** The plate focus's ease: 0.15 of the way a frame at 60 fps (the spike's step), as a rate in time. */
export const PLATE_EASE_RATE = -60 * Math.log(1 - 0.15)
/** The plate's gain where bloom adds its glow, and at Flat. */
export const PLATE_GAIN = { bloomed: 0.7, flat: 0.9 } as const
/** How far a plate's quad reaches past its hexagon's corners (radius 1): its halo fades out from the corners to here. */
export const PLATE_REACH = 1.4
/** How long a change animation's wave takes to cross its plate, in seconds (once per rise). */
export const PLATE_WAVE_S = 1.6

/** Where a district plate's focus goes: selected 0.7, lit 0.5, dimmed -0.5 outside a focus, and 0 with none. */
export function plateFocusTarget(focus: boolean, lit: boolean, selected: boolean): number {
  if (selected) return PLATE_FOCUS.selected
  if (!focus) return PLATE_FOCUS.rest
  return lit ? PLATE_FOCUS.lit : PLATE_FOCUS.dimmed
}

/** One step of a plate's focus toward `to` over `dt` seconds: by time (easeShare), the same at any frame rate. */
export const easePlate = (from: number, to: number, dt: number): number => from + (to - from) * easeShare(PLATE_EASE_RATE, dt)

/** The plate's gain at `tier`. */
export const plateTierGain = (tier: TierName): number => (TIER_LOOK[tier].bloom ? PLATE_GAIN.bloomed : PLATE_GAIN.flat)

export const PLATE_VERT = `${HEAD}attribute float aFocus;
attribute float aWave;
attribute float aHeat;
attribute float aLook;
attribute float aOutline;
varying vec2 vP;
varying vec2 vW;
varying float vR;
varying vec3 vColor;
varying float vFocus;
varying float vWave;
varying float vHeat;
varying float vLook;
varying float vOutline;
void main() {
  mat4 inst = mat4(1.0);
  #ifdef USE_INSTANCING
  inst = instanceMatrix;
  #endif
  vec4 wp = modelMatrix * inst * vec4(position, 1.0);
  vP = position.xz;
  vW = wp.xz;
  vR = length(inst[0].xyz);
  vColor = vec3(1.0);
  #ifdef USE_INSTANCING_COLOR
  vColor = instanceColor;
  #endif
  vFocus = aFocus;
  vWave = aWave;
  vHeat = aHeat;
  vLook = aLook;
  vOutline = aOutline;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

/** A district's sides: its plate's hexagon here, its slab's CylinderGeometry and the seams drawn on it in threeRenderer. */
export const HEX_SIDES = 6
/** The plate's half-angle sine and cosine (π / HEX_SIDES), to 7 places as GLSL takes them: 0.5 and 0.8660254. */
const HEX_SIN = glf(Number(Math.sin(Math.PI / HEX_SIDES).toFixed(7)))
const HEX_COS = glf(Number(Math.cos(Math.PI / HEX_SIDES).toFixed(7)))

/**
 * The district plate: a hexagon's distance field on one quad (its corners at ±z, where CylinderGeometry lays a
 * hexagon's), drawn as a rim, an inner rim, a 5-unit grid, a halo and a faint wall band, with a wave out from the centre
 * while aWave runs from 0 to 1 (only on a change animation or a focused district). At the districts tier (uFar) it
 * carries the slab signals: its hottest building's heat on the rim, the proposed-colour outline, the fog veil, the fading pulse.
 */
export const PLATE_FRAG = `${HEAD}uniform float uGain;
uniform float uFar;
uniform float uWire;
uniform float uFade;
uniform vec3 uHeatColor;
uniform vec3 uGhost;
uniform vec3 uFogTint;
varying vec2 vP;
varying vec2 vW;
varying float vR;
varying vec3 vColor;
varying float vFocus;
varying float vWave;
varying float vHeat;
varying float vLook;
varying float vOutline;
${LOOK_TEST}float hexSd(vec2 p) {
  p = abs(p);
  return max(p.x, dot(p, vec2(${HEX_SIN}, ${HEX_COS}))) - ${HEX_COS};
}
void main() {
  float d = hexSd(vP) * vR;
  float aa = max(fwidth(d), 1e-4);
  float rim = 1.0 - smoothstep(0.0, aa * 1.5, abs(d));
  float inner = 1.0 - smoothstep(0.0, aa * 1.5, abs(d + 1.2));
  vec2 g = abs(fract(vW / 5.0 - 0.5) - 0.5) / max(fwidth(vW / 5.0), vec2(1e-4));
  float inside = 1.0 - step(0.0, d);
  float grid = (1.0 - min(min(g.x, g.y), 1.0)) * inside;
  float wall = smoothstep(-3.0, 0.0, d) * inside;
  float halo = exp(-max(d, 0.0) * 0.6) * (1.0 - inside) * (1.0 - smoothstep(1.0, ${glf(PLATE_REACH)}, length(vP)));
  float r = length(vP) * vR;
  float waveR = r - vWave * vR; // a square written out: pow's base must not be negative in GLSL ES
  float wave = vWave > 0.0 ? exp(-waveR * waveR * 0.5) * (1.0 - vWave) * inside : 0.0;
  float far = step(0.5, uFar);
  float fog = lookIs(vLook, ${glf(LOOK_CODE.fog)}) * far;
  float fading = lookIs(vLook, ${glf(LOOK_CODE.fading)}) * far;
  vec3 base = mix(vColor, uFogTint, fog * 0.4);
  vec3 rimCol = mix(base, uHeatColor, vHeat * far);
  float outline = (1.0 - smoothstep(0.0, aa * 1.5, abs(d - 1.0))) * vOutline * far;
  float lit = (1.0 + 0.8 * max(vFocus, 0.0)) * mix(1.0, 0.25, clamp(-vFocus * 2.0, 0.0, 1.0));
  vec3 col = rimCol * rim * 0.9 + base * (inner * 0.4 + grid * 0.12 * (1.0 - fog) + wall * 0.12 + halo * 0.25 + wave * 0.5);
  col = col * lit + uGhost * outline * uWire;
  col *= mix(1.0, uFade, fading);
  if (d > 8.0) discard;
  gl_FragColor = vec4(min(col * uGain, vec3(HOLO_MAX)), 1.0);
${TAIL}}
`

export interface SlabUniforms {
  uTime: Uniform<number>; uGain: Uniform<number>; uFill: Uniform<number>; uWire: Uniform<number>; uFade: Uniform<number>
  uEdges: Uniform<number>; uHeatColor: Uniform<number[]>
  /** The arrival's time in seconds (the vertex stage's, holoGrow): ARRIVAL.end at rest, every slab grown. */
  uArrive: Uniform<number>
}
export interface PlateUniforms {
  uGain: Uniform<number>; uFar: Uniform<number>; uWire: Uniform<number>; uFade: Uniform<number>
  uHeatColor: Uniform<number[]>; uGhost: Uniform<number[]>; uFogTint: Uniform<number[]>
}

/** The slab's uniforms at `tier`, its heat colour `heat` (`#rrggbb`); `edges` draws a unit box's edges (a hexagon's are lines). */
export function slabUniforms(tier: TierName, heat: string, edges: boolean, max = true): SlabUniforms {
  return {
    uTime: { value: 0 }, uGain: { value: slabTierGain(tier, max) }, uFill: { value: SLAB_FILL }, uWire: { value: 1 }, uFade: { value: 1 },
    uEdges: { value: edges ? 1 : 0 }, uHeatColor: { value: linearRgb(heat) }, uArrive: { value: ARRIVAL.end },
  }
}

/** The plate's uniforms at `tier`, with the heat colour, the proposed outline's and the fog tint (`#rrggbb` each). */
export function plateUniforms(tier: TierName, colors: { heat: string; ghost: string; fogTint: string }): PlateUniforms {
  return {
    uGain: { value: plateTierGain(tier) }, uFar: { value: 0 }, uWire: { value: 1 }, uFade: { value: 1 },
    uHeatColor: { value: linearRgb(colors.heat) }, uGhost: { value: linearRgb(colors.ghost) }, uFogTint: { value: linearRgb(colors.fogTint) },
  }
}

// ======== 5. Slabs and plates ===========================================================================================
/**
 * The hologram slabs and the district plates as three.js objects (look spec §3.2, §3.3), so threeRenderer only wires
 * them: one slab look (its uniforms shared by the batched floors, a unit box each, and the districts' hexagonal slabs),
 * the per-instance attributes the slab shader reads (aState, aHeat, aStack, aLook and the edge colour), and the
 * district plates, one instanced quad each drawn by the plate shader, whose focus eases by time and whose wave runs
 * once across a plate on a change.
 */

/** A floor's light while a change pulses it: its glow over its resting glow (changeAnimation's pulse), never below 1. */
export const pulseOf = (intensity: number, base: number): number => 1 + Math.max(0, intensity - base)

/** A hologram material: added onto what is behind it, writing no depth, both faces drawn. */
function holoMaterial(key: string, uniforms: Record<string, THREE.IUniform>, vertexShader: string, fragmentShader: string): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  })
  m.extensions.derivatives = true // the edges and the hexagon's rim from fwidth
  m.customProgramCacheKey = () => key
  return m
}

/** A conduit ribbon's material (look spec §3.2): RIBBON_VERT and RIBBON_FRAG over these uniforms, additive and writing no depth. */
export function ribbonMaterial(u: RibbonUniforms): THREE.ShaderMaterial {
  return holoMaterial('lw-ribbon', { ...u }, RIBBON_VERT, RIBBON_FRAG)
}

/** An orb pool's material (look spec §3.2): ORB_VERT and ORB_FRAG, additive, its front faces only (a sphere's back would add twice). */
export function orbMaterial(glyph: OrbGlyph, u: OrbUniforms): THREE.ShaderMaterial {
  const m = holoMaterial(`lw-orb-${glyph}`, { ...u }, ORB_VERT, ORB_FRAG)
  m.side = THREE.FrontSide
  return m
}

/** A glyph's shape at radius `r`: a service is the latitude/longitude sphere; an agent, a smaller core inside a ring round it. */
export function orbGeometry(glyph: OrbGlyph, r: number): THREE.BufferGeometry {
  if (glyph === 'service') return new THREE.SphereGeometry(r, 32, 16)
  return mergeGeometries([new THREE.SphereGeometry(r * 0.55, 24, 12), new THREE.TorusGeometry(r, r * 0.08, 8, 48).rotateX(Math.PI / 2)])
}

/**
 * The selection column's material: SELECT_COLUMN_VERT and SELECT_COLUMN_FRAG, additive and writing no depth. Its front
 * wall only: the back one would add its light again through the front one, over the part's slabs.
 */
export function selectColumnMaterial(u: SelectColumnUniforms): THREE.ShaderMaterial {
  const m = holoMaterial('lw-select-column', { ...u }, SELECT_COLUMN_VERT, SELECT_COLUMN_FRAG)
  m.side = THREE.FrontSide
  return m
}

export interface SlabLook {
  uniforms: SlabUniforms
  /** A slab material on the shared uniforms: `edges` for the unit-box floors, without for the hexagonal slabs (their edges are lines). */
  material(edges: boolean): THREE.ShaderMaterial
  setTier(tier: TierName): void
  /** A frame's time (0 holds the scan lines still), the wireframe's pulse and the fading look's, 0..1 each. */
  tick(time: number, wire: number, fade: number): void
  /** How its live materials blend now (slabBlendOf), each way once: the path the slabs are drawn on. */
  blend(): SlabBlend[]
  /** The gain its live materials draw with now (their uGain, the tier's times `scale`), each value once. */
  gain(): number[]
}

/**
 * How a slab adds onto what is behind it at `tier`. Bloomed (High, Low), the layers sum in the linear target the
 * composer tone-maps once. At Flat each layer is tone-mapped and encoded on its own straight to the screen, where a sum
 * of encoded layers runs to white wherever floors overlap: there the slab keeps the brightest layer (look spec §3.3).
 * `max` false: the context has no MAX blend equation (WebGL 1 without EXT_blend_minmax, where three.js would hand GL an
 * undefined equation), so the slabs add at Flat too, on the cut gain SLAB_GAIN.flatAdded (slabTierGain).
 */
export function slabBlend(m: THREE.Material, tier: TierName, max = true): void {
  if (tier !== 'flat' || !max) {
    m.blending = THREE.AdditiveBlending
    return
  }
  m.blending = THREE.CustomBlending
  m.blendEquation = THREE.MaxEquation
  m.blendSrc = THREE.OneFactor
  m.blendDst = THREE.OneFactor
}

/** How a slab adds onto what is behind it: 'max' (slabBlend at Flat on a context with MAX), or 'add'. */
export type SlabBlend = 'max' | 'add'
/** How material `m` blends now (slabBlend set it): by MAX, or adding. */
export const slabBlendOf = (m: THREE.Material): SlabBlend =>
  m.blending === THREE.CustomBlending && m.blendEquation === THREE.MaxEquation ? 'max' : 'add'

/**
 * The slab look at `tier`, its heat colour `heat` (`#rrggbb`); `max`: the context blends by MAX (slabBlend). `scale`
 * multiplies its gain at every tier (1 in use; the e2e harness draws the slabs dimmed with it).
 */
export function createSlabLook(tier: TierName, heat: string, max = true, scale = 1): SlabLook {
  const u = slabUniforms(tier, heat, true, max)
  u.uGain.value *= scale
  const made = new Set<THREE.ShaderMaterial>()
  let now = tier
  return {
    uniforms: u,
    material: (edges) => {
      const m = holoMaterial(edges ? 'lw-slab-box' : 'lw-slab-hex', { ...u, uEdges: { value: edges ? 1 : 0 } }, SLAB_VERT, SLAB_FRAG)
      slabBlend(m, now, max)
      made.add(m)
      // A batch's material goes with its batch: once disposed, the look lets it go.
      m.addEventListener('dispose', () => made.delete(m))
      return m
    },
    setTier: (t) => {
      now = t
      u.uGain.value = slabTierGain(t, max) * scale
      for (const m of made) slabBlend(m, t, max)
    },
    tick: (time, wire, fade) => {
      u.uTime.value = time
      u.uWire.value = wire
      u.uFade.value = fade
    },
    blend: () => [...new Set([...made].map(slabBlendOf))],
    gain: () => [...new Set([...made].map((m) => m.uniforms.uGain.value as number))],
  }
}

/** The per-instance attributes of a slab, in the order writeSlab fills them. */
export const SLAB_ATTRS = ['aState', 'aHeat', 'aStack', 'aLook', 'aArrive'] as const

/**
 * One slab instance: its state (slabState), heat (0..1), the floors above it, its look's code, its edge colour when it
 * has edges, and when its district starts to grow in the arrival (districtArrive; 0 when not given).
 */
export interface SlabInstance { state: number; heat: number; stack: number; look: number; line?: THREE.Color; arrive?: number }

const dynamic = (cap: number, size: number): THREE.InstancedBufferAttribute =>
  new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size).setUsage(THREE.DynamicDrawUsage)

/** Gives `g` room for `cap` slab instances; `lines`: an edge colour each too (`lineColor`, the floors' outlines). */
export function addSlabAttributes(g: THREE.BufferGeometry, cap: number, lines: boolean): THREE.BufferGeometry {
  for (const a of SLAB_ATTRS) g.setAttribute(a, dynamic(cap, 1))
  if (lines) g.setAttribute('lineColor', dynamic(cap, 3))
  return g
}

/** Writes instance `k`'s slab attributes. */
export function writeSlab(g: THREE.BufferGeometry, k: number, s: SlabInstance): void {
  const at = g.attributes
  ;(at.aState as THREE.BufferAttribute).setX(k, s.state)
  ;(at.aHeat as THREE.BufferAttribute).setX(k, s.heat)
  ;(at.aStack as THREE.BufferAttribute).setX(k, s.stack)
  ;(at.aLook as THREE.BufferAttribute).setX(k, s.look)
  ;(at.aArrive as THREE.BufferAttribute).setX(k, s.arrive ?? 0)
  if (s.line && at.lineColor) (at.lineColor as THREE.BufferAttribute).setXYZ(k, s.line.r, s.line.g, s.line.b)
}

/** The attributes slabsWritten sends: the slab's own and the edge colour. */
const SLAB_SENT: readonly string[] = [...SLAB_ATTRS, 'lineColor']

/** Sends the slab attributes written since the last frame. */
export function slabsWritten(g: THREE.BufferGeometry): void {
  for (const a of SLAB_SENT) {
    const b = g.attributes[a] as THREE.BufferAttribute | undefined
    if (b) b.needsUpdate = true
  }
}

/** What a line material grown by the arrival adds to three's line shader (arrivingLines). */
export const ARRIVE_LINES = `attribute float aArrive;
uniform float uArrive;
${HOLO_GROW}`

/**
 * Grows a line material's lines up from the ground in the arrival as the slabs grow (holoGrow on uArrive, `arrive`,
 * shared with the slab look, and the per-vertex aArrive of its geometry: 0, grown at rest, where none is given).
 */
export function arrivingLines<M extends THREE.Material>(m: M, arrive: Uniform<number>): M {
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uArrive = arrive
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${ARRIVE_LINES}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed.y *= holoGrow(uArrive, aArrive);')
  }
  m.customProgramCacheKey = () => 'lw-arrive-lines'
  arriving.set(m, m.onBeforeCompile)
  return m
}
/** Each material arrivingLines made, with the shader edit it gave it (vertexReach: a material changed since is not trusted). */
const arriving = new WeakMap<THREE.Material, THREE.Material['onBeforeCompile']>()

/**
 * How far a material's vertex shader can move a vertex from where its position and matrices (the instance's, then the
 * object's) put it, for the painted check's backdrop (threeRenderer's backdrop(), TEST ONLY: no product path reads it).
 * - 'placed': not at all (three's own shaders with no edit, and the Holotable's disc, shafts, beams, orbs, plates and
 *   selection column: each is projectionMatrix * viewMatrix * modelMatrix * instance * position);
 * - 'grown': its height scaled by the arrival's holoGrow, which lies in [0, 1], so it lies anywhere between y = 0 and
 *   its place: after the instance matrix (`instance`: SLAB_VERT's mp.y) or before it (`local`: arrivingLines'
 *   transformed.y, which three's project_vertex then takes through the instance matrix);
 * - 'widened': pushed across the line on the screen by at most `px` drawing-buffer pixels (RIBBON_VERT: aSide * w / 2,
 *   w at most aWidth * uRatio * RIBBON_LIT_WIDTH, doubled under the pulse head, as uRatio was last drawn);
 * - 'unknown': any other shader or edit, which may put a vertex anywhere (the check then judges no corner: fail safe).
 */
export type VertexReach = { kind: 'placed' } | { kind: 'grown'; at: 'instance' | 'local' } | { kind: 'widened'; px: number } | { kind: 'unknown' }
const PLACED_VERTS: readonly string[] = [DISC_VERT, SHAFT_VERT, BEAM_VERT, ORB_VERT, SELECT_COLUMN_VERT, PLATE_VERT]
export function vertexReach(m: THREE.Material, g: THREE.BufferGeometry): VertexReach {
  const unedited = m.onBeforeCompile === THREE.Material.prototype.onBeforeCompile
  if ((m as THREE.ShaderMaterial).isShaderMaterial) {
    const v = (m as THREE.ShaderMaterial).vertexShader
    if (!unedited) return { kind: 'unknown' }
    if (PLACED_VERTS.includes(v)) return { kind: 'placed' }
    if (v === SLAB_VERT) return { kind: 'grown', at: 'instance' }
    if (v !== RIBBON_VERT) return { kind: 'unknown' }
    const width = g.getAttribute('aWidth')
    const side = g.getAttribute('aSide')
    const ratio = (m as THREE.ShaderMaterial).uniforms.uRatio?.value
    if (!width || !side || typeof ratio !== 'number') return { kind: 'unknown' }
    let w = 0
    let s = 0
    for (let i = 0; i < width.count; i++) w = Math.max(w, Math.abs(width.getX(i)))
    for (let i = 0; i < side.count; i++) s = Math.max(s, Math.abs(side.getX(i)))
    return { kind: 'widened', px: (s * w * Math.abs(ratio) * RIBBON_LIT_WIDTH * 2) / 2 }
  }
  // A displacement map moves the vertices in three's own shader.
  if ((m as THREE.MeshStandardMaterial).displacementMap) return { kind: 'unknown' }
  if (unedited) return { kind: 'placed' }
  return arriving.has(m) && arriving.get(m) === m.onBeforeCompile ? { kind: 'grown', at: 'local' } : { kind: 'unknown' }
}

/** A district's plate: where it stands, its radius, its colour (`#rrggbb`) and the share of it lit (memberGain). */
export interface PlateSpec { id: string; pos: readonly number[]; radius: number; color: string; gain: number }

/** What a plate shows of its district at the districts tier (slabSignals): its heat, its look's code, a proposed outline. */
export interface PlateSignal { heat: number; look: number; outline: boolean }

export interface Plates {
  mesh: THREE.InstancedMesh
  uniforms: PlateUniforms
  /** Each plate's focus target (plateFocusTarget): a plate newly selected starts a wave. */
  setTargets(target: (id: string) => number): void
  setSignals(signals: ReadonlyMap<string, PlateSignal>): void
  /** The districts tier: the plates carry the slab signals. */
  setFar(far: boolean): void
  setTier(tier: TierName): void
  /** The wireframe's pulse and the fading look's, as the slabs have them. */
  pulse(wire: number, fade: number): void
  /** A change rose in these districts: a wave crosses each of their plates once. */
  wave(ids: Iterable<string>): void
  /**
   * Eases each focus by `dt` seconds and runs the waves; reduced motion snaps the focus and holds no wave. True while
   * anything moves. A focus or wave attribute is sent only on a frame that changed one of its values.
   */
  tick(dt: number, reduced: boolean): boolean
  focusOf(id: string): number | undefined
  waveOf(id: string): number | undefined
  /**
   * Frees the quad and its material, once, and takes the mesh out of the scene (whose clear then frees nothing of it).
   * `material`: what is done with the material instead (the renderer frees it after its next frame).
   */
  dispose(material?: (m: THREE.Material) => void): void
}

/** Where a wave starts: above 0, so the shader (which draws one while aWave > 0) draws it from the first frame. */
const WAVE_START = 1e-3
/** How near its target a focus snaps to it, so an ease ends. */
const FOCUS_SNAP = 1e-3

/** The plates of `specs`, one instanced quad, its hexagon from the plate shader's distance field. */
export function createPlates(specs: readonly PlateSpec[], tier: TierName, colors: { heat: string; ghost: string; fogTint: string }): Plates {
  const n = specs.length
  const u = plateUniforms(tier, colors)
  // A quad past the hexagon's corners (radius 1, the instance scaled by the district's radius) that holds its halo.
  const g = new THREE.PlaneGeometry(PLATE_REACH * 2, PLATE_REACH * 2).rotateX(-Math.PI / 2)
  const attr: Record<'aFocus' | 'aWave' | 'aHeat' | 'aLook' | 'aOutline', THREE.InstancedBufferAttribute> = {
    aFocus: dynamic(n, 1), aWave: dynamic(n, 1), aHeat: dynamic(n, 1), aLook: dynamic(n, 1), aOutline: dynamic(n, 1),
  }
  for (const [k, a] of Object.entries(attr)) g.setAttribute(k, a)
  const mesh = new THREE.InstancedMesh(g, holoMaterial('lw-plate', { ...u }, PLATE_VERT, PLATE_FRAG), n)
  const m = new THREE.Matrix4()
  const c = new THREE.Color()
  specs.forEach((s, i) => {
    m.makeScale(s.radius, 1, s.radius).setPosition(s.pos[0], s.pos[1] - 0.05, s.pos[2])
    mesh.setMatrixAt(i, m)
    mesh.setColorAt(i, c.set(s.color).multiplyScalar(s.gain))
  })
  mesh.userData.plateIds = specs.map((s) => s.id) // which district each instance is
  mesh.computeBoundingSphere()
  mesh.renderOrder = PLATFORM_ORDER // under the buildings, over the grid
  const index = new Map(specs.map((s, i) => [s.id, i]))
  const focus = new Float64Array(n)
  const target = new Float64Array(n)
  const waves = new Float64Array(n)
  const sent = (a: THREE.InstancedBufferAttribute): void => { a.needsUpdate = true }
  return {
    mesh,
    uniforms: u,
    setTargets(to) {
      specs.forEach((s, i) => {
        const t = to(s.id)
        if (t === PLATE_FOCUS.selected && target[i] !== PLATE_FOCUS.selected) waves[i] = WAVE_START
        target[i] = t
      })
    },
    setSignals(signals) {
      specs.forEach((s, i) => {
        const sg = signals.get(s.id)
        attr.aHeat.setX(i, sg ? sg.heat : 0)
        attr.aLook.setX(i, sg ? sg.look : 0)
        attr.aOutline.setX(i, sg?.outline ? 1 : 0)
      })
      sent(attr.aHeat); sent(attr.aLook); sent(attr.aOutline)
    },
    setFar: (far) => { u.uFar.value = far ? 1 : 0 },
    setTier: (t) => { u.uGain.value = plateTierGain(t) },
    pulse: (wire, fade) => {
      u.uWire.value = wire
      u.uFade.value = fade
    },
    wave(ids) {
      for (const id of ids) {
        const i = index.get(id)
        if (i !== undefined) waves[i] = WAVE_START
      }
    },
    tick(dt, reduced) {
      let moving = false
      let focusMoved = false
      let waveMoved = false
      for (let i = 0; i < n; i++) {
        let v = reduced ? target[i] : easePlate(focus[i], target[i], dt)
        if (Math.abs(target[i] - v) < FOCUS_SNAP) v = target[i]
        else moving = true
        if (v !== focus[i]) {
          focus[i] = v
          attr.aFocus.setX(i, v)
          focusMoved = true
        }
        if (waves[i] > 0) {
          const w = reduced ? 0 : waves[i] + dt / PLATE_WAVE_S
          waves[i] = w >= 1 ? 0 : w
          if (waves[i] > 0) moving = true
          attr.aWave.setX(i, waves[i])
          waveMoved = true
        }
      }
      if (focusMoved) sent(attr.aFocus)
      if (waveMoved) sent(attr.aWave)
      return moving
    },
    focusOf: (id) => { const i = index.get(id); return i === undefined ? undefined : focus[i] },
    waveOf: (id) => { const i = index.get(id); return i === undefined ? undefined : waves[i] },
    dispose(material) {
      mesh.removeFromParent()
      g.dispose()
      const m = mesh.material as THREE.Material
      if (material) material(m)
      else m.dispose()
      mesh.dispose()
    },
  }
}

// ======== 6. Stage ======================================================================================================
// The Holotable stage (look spec §3.2-3.4): the projector disc under the plates, the track the orbs ride, a beam under
// each plate, the light shafts and the dust. A world's stage is built from its stage marks (section 3's stageMarks) at
// the fullest tier, and each tier draws its share (fit, from that tier's marks), so a tier change builds nothing. Its
// clock (tick) turns the disc's arcs, the working sweep and the dust where the tier's marks say they move, and rests
// them at t = 0 wherever they do not (Flat, reduced motion: look spec §3.4). The shaders and their uniforms are
// section 4's. Nothing here is picked (the picks test their own lists of objects).

type Mark<K extends StageMark['kind']> = Extract<StageMark, { kind: K }>
/** The mark of `kind` in `marks`, if there is one. */
const markOf = <K extends StageMark['kind']>(marks: StageMark[], kind: K): Mark<K> | undefined =>
  marks.find((m): m is Mark<K> => m.kind === kind)

/** How high the dust rises (it starts again at DUST_FLOOR) and how fast. */
const DUST_TOP = 58
const DUST_FLOOR = -2
const DUST_RISE = 1.1

/** Where the stage's motions stand (motionState). */
export interface StageMotion {
  /** The dust points the tier draws. */
  dust: number
  /** How far the disc's cyan arcs have turned (radians), the working sweep (turns), and the dust risen (world units). */
  discAngle: number; sweep: number; dustDrift: number
}

/** The part of the grade pass the stage fits: its uniforms (the vignette and the grain). */
export interface GradeLike { uniforms: Record<string, THREE.IUniform> }

export interface HoloStage {
  /** The disc, the track, the beams and the shafts of the world drawn: the renderer adds it to its scene. */
  readonly group: THREE.Group
  /** The dust, built once (the most the fullest marks draw): the renderer adds it to its scene with the backdrop. */
  readonly dust: THREE.Points
  /** Builds the stage of a world from its marks at the fullest tier (High), for plates of `plateRadii`. */
  build(fullest: StageMark[], plateRadii: number[], tier: TierName): void
  /** The share of the stage `marks` (the tier's own) draw: the shafts, the beams, the dust, what moves, and the grade's vignette and grain. */
  fit(marks: StageMark[], tier: TierName, grade: GradeLike | null): void
  /** Whether the stage keeps frames coming while motion is allowed: dust drawn, a disc whose arcs turn, or its sweep while working. */
  looping(working: boolean): boolean
  /** The arrival's disc (arrivalAt): how much of the disc is drawn round, 0 to 1 (1 at rest), kept for a disc built later. */
  arrive(disc: number): void
  /**
   * One frame of `dt` seconds: the clocks run where the tier's marks move and motion is allowed, and rest at t = 0 where not.
   * `held` (softwareLoopPace holds the looping motions on a frame that is not theirs): they stand where they are.
   */
  tick(dt: number, working: boolean, reduced: boolean, held?: boolean): void
  motion(): StageMotion
  /** Frees the world's stage (a new world, or the view closing). */
  free(): void
  /** Frees all of it, the dust too. */
  dispose(): void
}

/**
 * The stage, its dust drawn with `dotTex` and as many points as the `fullest` marks' dust. `retire`: what build() does
 * with the last stage's materials instead of freeing them (the renderer frees them once its next frame is drawn, so the
 * new stage takes their programs).
 */
export function createHoloStage(dotTex: THREE.Texture, fullest: StageMark[], retire?: (m: THREE.Material) => void): HoloStage {
  const group = new THREE.Group()
  group.name = 'holo-stage'
  let discMat: THREE.ShaderMaterial | null = null
  /** How much of the disc the arrival has drawn (HoloStage.arrive). */
  let discDrawn = 1
  let beams: THREE.Mesh | null = null
  let shafts: THREE.Mesh | null = null
  /** The index count that draws the first shaft, then both. */
  let shaftEnds: number[] = []
  /** The stage's materials whose light moves (uTime). */
  let timed: THREE.ShaderMaterial[] = []
  /** What the tier's marks move: the disc's arcs (with the shafts and beams), and the working sweep. */
  let discMoving = false
  let sweepMoving = false
  /** The stage's clock and the working sweep's (each rests at 0 where it does not move). */
  let stageT = 0
  let sweepT = 0

  // Dust drifting upward through the city: the most the fullest marks draw is built once, and each tier draws its
  // share of it. Where it is at rest it stands at its first places (dustHome), as it stood at t = 0.
  const most = (markOf(fullest, 'dust') as Mark<'dust'>).count
  const dustHome = new Float32Array(most * 3)
  for (let i = 0; i < most; i++) {
    dustHome[i * 3] = (Math.random() - 0.5) * 200
    dustHome[i * 3 + 1] = Math.random() * 60 + DUST_FLOOR
    dustHome[i * 3 + 2] = (Math.random() - 0.5) * 200
  }
  const dustPos = dustHome.slice()
  const dustGeo = new THREE.BufferGeometry()
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3))
  const dustMat = new THREE.PointsMaterial({ color: 0x7dd3fc, size: 0.6, map: dotTex, transparent: true, opacity: 0.5, alphaTest: 0.02, depthWrite: false })
  const dust = new THREE.Points(dustGeo, dustMat)
  dust.name = 'holo-dust'
  dust.renderOrder = BACKDROP_ORDER // shows through the platforms
  /** The dust points the tier draws (the first of them), and how far they have risen in all. */
  let dustDrawn = 0
  let dustDrift = 0

  const material = (uniforms: Record<string, THREE.IUniform>, vertexShader: string, fragmentShader: string): THREE.ShaderMaterial => {
    const m = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
    timed.push(m)
    return m
  }
  const add = (o: THREE.Mesh | THREE.LineLoop, kind: string, at: [number, number] | null): void => {
    o.userData.stage = kind
    o.renderOrder = BACKDROP_ORDER // under the plates, as the grid and the stars
    if (at) o.position.set(at[0], DISC_Y, at[1])
    group.add(o)
  }
  const free = (keep?: (m: THREE.Material) => void): void => {
    for (const o of group.children) {
      const m = o as THREE.Mesh
      m.geometry.dispose()
      if (keep) keep(m.material as THREE.Material)
      else (m.material as THREE.Material).dispose()
    }
    group.clear()
    discMat = null
    beams = null
    shafts = null
    timed = []
  }
  /** The dust back at its first places, where it stood at t = 0. */
  const restDust = (): void => {
    if (dustDrift === 0) return
    dustPos.set(dustHome)
    dustDrift = 0
    dustGeo.attributes.position.needsUpdate = true
  }

  return {
    group,
    dust,
    build(marks, plateRadii, tier) {
      free(retire)
      let at: [number, number] = [0, 0]
      let radius = 0
      for (const mark of marks) {
        if (mark.kind === 'disc') {
          at = mark.center
          radius = mark.radius
          // A square round the disc a little past its outer ring of dots (the shader discards past 1.12 radii).
          discMat = material({ ...discUniforms(mark, tier), uDraw: { value: discDrawn } }, DISC_VERT, DISC_FRAG)
          discMat.side = THREE.FrontSide
          discMat.extensions.derivatives = true // fwidth, for the rings' widths (WebGL 1)
          add(new THREE.Mesh(new THREE.PlaneGeometry(radius * 2.3, radius * 2.3).rotateX(-Math.PI / 2), discMat), 'disc', at)
        } else if (mark.kind === 'track') {
          const pts: number[] = []
          for (let i = 0; i < mark.segments; i++) {
            const a = (i / mark.segments) * Math.PI * 2
            pts.push(Math.cos(a) * mark.radius, TRACK_Y, Math.sin(a) * mark.radius)
          }
          const geo = new THREE.BufferGeometry()
          geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
          const mat = new THREE.LineBasicMaterial({ color: mark.color, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
          add(new THREE.LineLoop(geo, mat), 'track', null)
        } else if (mark.kind === 'beams' && mark.to.length > 0) {
          const parts = beamParts(mark.to, plateRadii)
            .map((b) => new THREE.CylinderGeometry(b.radius, b.radius, 1, 6, 1, true).scale(1, b.y1 - b.y0, 1).translate(b.x, (b.y0 + b.y1) / 2, b.z))
          beams = new THREE.Mesh(mergeGeometries(parts), material({ ...beamUniforms(mark.color) }, BEAM_VERT, BEAM_FRAG))
          for (const g of parts) g.dispose()
          add(beams, 'beams', null)
        } else if (mark.kind === 'shafts') {
          const parts = shaftParts(radius, mark.count).map((p) => {
            const g = new THREE.CylinderGeometry(p.radius, p.radius * 1.02, p.height, 96, 1, true).translate(0, p.height / 2, 0)
            g.setAttribute('aK', new THREE.Float32BufferAttribute(new Array<number>(g.getAttribute('position').count).fill(p.k), 1))
            return g
          })
          let end = 0
          shaftEnds = parts.map((g) => (end += (g.index as THREE.BufferAttribute).count))
          // The shafts take the disc's colour (the palette's holo, as every stage light).
          shafts = new THREE.Mesh(mergeGeometries(parts), material({ ...shaftUniforms((markOf(marks, 'disc') as Mark<'disc'>).color) }, SHAFT_VERT, SHAFT_FRAG))
          for (const g of parts) g.dispose()
          add(shafts, 'shafts', at)
        }
      }
    },
    fit(marks, tier, grade) {
      const shaftCount = (markOf(marks, 'shafts') as Mark<'shafts'>).count
      discMoving = (markOf(marks, 'disc') as Mark<'disc'>).moving
      sweepMoving = (markOf(marks, 'discSweep') as Mark<'discSweep'>).moving
      if (discMat) discMat.uniforms.uGain.value = discGain(tier)
      if (beams) beams.visible = markOf(marks, 'beams') !== undefined
      if (shafts) {
        shafts.visible = shaftCount > 0
        shafts.geometry.setDrawRange(0, shaftEnds[Math.max(0, shaftCount - 1)])
      }
      dustDrawn = (markOf(marks, 'dust') as Mark<'dust'>).count
      dustGeo.setDrawRange(0, dustDrawn)
      dust.visible = dustDrawn > 0
      if (grade) {
        const g = markOf(marks, 'vignetteGrain') as Mark<'vignetteGrain'>
        grade.uniforms.uVignette.value = g.vignette
        grade.uniforms.uGrain.value = g.grain
      }
    },
    arrive: (disc) => {
      discDrawn = disc
      if (discMat) discMat.uniforms.uDraw.value = disc
    },
    looping: (working) => dustDrawn > 0 || (discMat !== null && (discMoving || (sweepMoving && working))),
    tick(frameDt, working, reduced, held = false) {
      const dt = held ? 0 : frameDt
      if (dustDrawn > 0 && !reduced) {
        for (let i = 1; i < dustDrawn * 3; i += 3) { dustPos[i] += dt * DUST_RISE; if (dustPos[i] > DUST_TOP) dustPos[i] = DUST_FLOOR }
        dustDrift += dt * DUST_RISE
        dustGeo.attributes.position.needsUpdate = true
      } else restDust()
      // The arcs, shafts and beams turn at the tiers whose disc moves; the sweep only while the world works, and holds
      // where it was while it does not (it is not drawn then). Where either does not move, it rests at t = 0.
      stageT = discMat !== null && discMoving && !reduced ? stageT + dt : 0
      const sweepOn = discMat !== null && working && sweepMoving && !reduced
      sweepT = sweepMoving && !reduced ? (sweepOn ? sweepT + dt : sweepT) : 0
      for (const m of timed) m.uniforms.uTime.value = stageT
      if (discMat) {
        discMat.uniforms.uSweep.value = sweepT * MOTION_HZ.sweep
        discMat.uniforms.uSweepOn.value = sweepOn ? 1 : 0
      }
    },
    motion: () => ({ dust: dustDrawn, discAngle: stageT * MOTION_HZ.arcA * Math.PI * 2, sweep: sweepT * MOTION_HZ.sweep, dustDrift }),
    free: () => free(),
    dispose() {
      free()
      dustGeo.dispose()
      dustMat.dispose()
    },
  }
}
