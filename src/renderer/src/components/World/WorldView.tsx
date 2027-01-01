// Lumopolis: the full-screen world view. It opens on the active terminal's project (the git root of
// the folder it is given, or that folder), asks main for the stored world, compiles one when there
// is none (showing the compile's progress), and draws it with the engine's viewer. Without WebGL it
// shows the engine's 2D list instead. With no folder it shows the home (WorldHome); the toolbar's
// switcher opens any recent world or the home (useOpenWorld). A design world (design:<id>) loads
// through world:design-get and is drawn with the planned layer on; Build it (design worlds only)
// links the design to a folder, opens the agent there and switches to that folder's world. Export (any
// open world) saves it as one offline page (ExportDialog) or as its documentation (DocumentDialog); the
// saved file's toast takes the notice slot. The command palette asks for either through exportRequest.
//
// Esc: one window listener in the capture phase, so it runs before the viewer's own container
// handler and before App's shortcuts. It only acts when the key comes from inside the pane (or
// from nowhere in particular: body), never from a dialog opened on top of it such as the command
// palette. The first Esc closes the re-layout question if it is open, else resets the view; a
// second Esc in a row closes the pane. Anything the user does in between (selecting, a card, a
// tour, dragging the map) makes the next Esc a reset again.
//
// Focus: the pane is modal. useFocusTrap keeps Tab and Shift+Tab inside it (so no key reaches the
// terminal under it) and, on close, gives the focus back to the control that opened it, or to the
// active terminal.
//
// Layout: the pane sits below the app's title bar (worldPane), toolbar on top and the map under
// it, in the theme's background from the first frame. The map's overlays (legend top right, card
// top left, notices, the ask box) are placed with inline styles. While the home or a loading screen
// covers the map, the viewer is paused so a hidden scene draws no frames.
//
// E2E only (TERMPOLIS_TEST_WORLD_PROBE): window.__termpolis_world, a read-only probe of the map
// (a part's place on screen, what is drawn), so a spec can click a building and see a layer change
// without guessing at the 3D scene. Off in every normal run.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react'
import type { BuildItResult, Evidence, Tour, WorldAction, WorldDoc, WorldSavedFile } from '../../../../shared/world/types'
import type { DistrictRemoval } from '../../../../shared/world/designPatch'
import { formatTokens } from '../../../../shared/world/tokens'
import { sameParts } from '../../../../shared/world/diff'
import { worldTitle } from '../../../../shared/world/worldTitle'
import { isRuntimeText, runtimeText } from '../../../../shared/world/runtimeNames'
import { bottleneckCard, buildingCard, createWorldViewer, DEFAULT_LAYERS, edgeCard, escapeHtml, hasWebGL, loadBookmarks, removeBookmark, renderFallback, saveBookmark, techCard, THEMES, usesTech, DEFAULT_THEME, normalizeTheme, PALETTES } from '../../world/engine'
import type { Bookmark, CameraState, LayerState, ThemeName, TierName, WorldDrawn, WorldQuality, WorldViewer, WorldViewerOptions } from '../../world/engine'
import type { WakeNote } from '../../world/engine/threeRenderer'
import { exposesWorldProbe } from '../../lib/testAgents'
import { anyWebglNow, askAnyWebglAgain, asksInWorker, HARDWARE_WEBGL_DEADLINE_MS, watchAnyWebgl } from '../../lib/webglSupport'
import { TOOLBAR_FOLD_PX, WorldToolbar } from './WorldToolbar'
import { WorldCard } from './WorldCard'
import { EvidenceView } from './EvidenceView'
import { WorldEmptyState } from './WorldEmptyState'
import { focusTerminal } from '../../lib/accountMenu'
import { useTerminalStore } from '../../store/terminalStore'
import { useOpenWorld, type WorldRequest } from './useOpenWorld'
import { WorldHome } from './WorldHome'
import { SignInNeededNotice } from './SignInNeededNotice'
import { RepoAccessDialog } from './RepoAccessDialog'
import { WorldSwitcher } from './WorldSwitcher'
import { BuildItDialog } from './BuildItDialog'
import { RelayoutConfirm } from './RelayoutConfirm'
import { RemoveDistrictConfirm } from './RemoveDistrictConfirm'
import { ExportDialog, ExportToast } from './ExportDialog'
import { DocumentDialog } from './DocumentDialog'
import type { ExportKind } from './ExportMenu'
import { LEGEND_CHIP_RESERVE, LEGEND_RESERVE, legendDefaultOpen, legendReserveFrom, legendReserveScaled, WorldLegend } from './WorldLegend'
import { ASK_BOTTOM_PX, ASK_SLOT_MAX_HEIGHT, ASK_SLOT_WIDTH, askReserve, cardMaxHeight, cardMeetsLegend, cardReserve, HAND_PANEL_FULL_PX, handPanelBottom, noticeBox, UiScaleContext, useUiScale, worldPaneStyle } from './worldPane'
import type { WorldPaneOverlay } from './worldPane'
import { WorldChromeStyle } from './worldChrome'
import { rightInset } from '../../world/engine/viewMath'
import { regroupFollow } from '../../world/engine/createWorldViewer'
import { renameBookmarkSelections } from '../../world/engine/bookmarks'
import { composeIdMaps, regroupIdMap } from '../../world/engine/regroupIds'
import { tourStopText, type TourStop } from '../../world/engine/cards'
import { BOTTLENECK_PREFIX } from '../../../../shared/world/cardFacts'
import type { AskPlayer } from './useWorldAsk'
import { CloudPanel } from './CloudPanel'
import { useWorldCloud } from './useWorldCloud'
import { cloudShown, withCloud, type CloudSnapshot } from '../../../../shared/world/cloud'
import { marksOf } from '../../../../shared/world/marks'
import type { CardTour } from './WorldCard'
import type { BuildAgent } from './BuildItDialog'
import { CONFIRM_FAILED, NAMES_FAILED, RELAYOUT_FAILED, UI_FAILED, type OpenTarget } from './worldTargets'
import { FRAME_RATE_EVENT, WORLD_OPENED_EVENT } from './worldOpen'
import { filesNotice, nextFilesNotice, savedByNewerNotice } from './worldNotes'
import { HAND_CONTROL_EVENT } from '../../lib/hand/handEvents'
import { useHandControl } from '../../lib/hand/useHandControl'

export interface WorldViewProps {
  /** A folder inside the project (the active terminal's cwd). Empty when there is none. */
  root: string
  onClose: () => void
  /**
   * Plan 2's ask box: rendered at the bottom centre with what plays an answer (the viewer, or the 2D map while it
   * shows, with WebGL or without: it opens the cards and lights the parts an answer names, A11Y Y2), the world,
   * the world's key (the project root it was drawn for, or design:<id> for a design; null until it
   * is known) and the link through which the box takes Esc first, holds newer worlds while it
   * answers and hands back a changed design, and the proposal selected in the toolbar (null: none), which
   * a question carries to the agent. Not shown on the home.
   */
  askSlot?: (viewer: AskPlayer | null, doc: WorldDoc | null, worldKey: string | null, link: WorldAskLink, proposal: string | null) => ReactNode
  /** Build it on design worlds: the agents it can start, and how App opens the agent terminal. */
  buildIt?: { agents: BuildAgent[]; defaultAgent?: string; launch: (res: BuildItResult, agentId: string) => void }
  /** The pane's width in px (App owns it: the divider and the window size change it). */
  width?: number
  /** Set when the row is too narrow for the pane beside the terminals: the pane lies over their column. */
  overlay?: WorldPaneOverlay | null
  /** A folder someone asked for (a terminal's globe, the `lumopolis` command, the file tree): its project
   *  opens, and the pane comes forward. Undefined: the pane follows the active terminal (`root`). */
  request?: WorldRequest
  /** The command palette asked for an export: each new seq opens that dialog once the world is there. */
  exportRequest?: { kind: ExportKind; seq: number }
}

/** The width a pane gets from no one (a test, a stand-alone mount). */
const DEFAULT_WIDTH = 480
/** Room kept below a toolbar menu capped to the map (A11Y Y8): its 4 px drop from the toolbar and a little air. */
const MENU_GAP_PX = 12

/** How the ask box and the pane share Esc and world swaps. */
export interface WorldAskLink {
  /** The box's Esc handler, asked before the pane's own; true when it used the key. null removes it. */
  onEscape(fn: (() => boolean) | null): void
  /** True while an answer is under way: a world update waits, so the answer's tour is not wiped (a first map does not wait). */
  setBusy(busy: boolean): void
  /** A design changed by the box (design mode): the pane draws it, growing from the one it showed. */
  setDoc(doc: WorldDoc): void
  /**
   * Resolves once the pane shows the complete world: at once when it does, else after loading it when it is saved by
   * now (an answer is computed from it), else (none to be had) at once. An answer's tour waits for it (fix round 2, R1).
   * It answers false when the pane moved on meanwhile (another world opened, or the pane closed): that answer's tour
   * must not play, whether or not the box has seen the change yet (fix round 3, N4 and N5).
   */
  whenComplete?(): Promise<boolean>
  /**
   * ls11, ruling 4: the id a part has now. An answer cites the parts of the world it was asked about, and a regroup
   * that landed since (held until the answer was over) may have taken one away: its chips then name and open the part
   * that took it over. An id the world still has, or one no regroup moved, comes back as it is.
   */
  currentId?(id: string): string
  /**
   * Asks the user, in the pane, whether to make a design change that removes these districts with their buildings;
   * true for Remove. It answers false when the pane closes or opens another world meanwhile (D3). With Build it, Export
   * or Documentation open, the question waits and shows once that dialog closes: never two dialogs at once (DSN Round 1,
   * item 7).
   */
  confirmRemoval?(removals: DistrictRemoval[]): Promise<boolean>
  /** Takes down the question confirmRemoval put up, answering it no: its change was cancelled or replaced (DSN Round 1, item 8). */
  dropRemoval?(): void
  /**
   * Main refused the box a change or a yes because a newer Termpolis saved the design since the pane opened it: the
   * design shown is marked so, as one opened so is, and its cards lose Confirm and Edit (DSN Round 1, item 6).
   */
  readOnly?(): void
}

/** The question before a design change removes districts with buildings in them, and how it is answered (D3). */
interface RemovalAsk { removals: DistrictRemoval[]; resolve: (yes: boolean) => void }

/** The e2e probe on window.__termpolis_world. */
export interface WorldProbe {
  screenPoint(id: string): { x: number; y: number } | null
  linePoints(id: string): Array<{ x: number; y: number }>
  pickAt(x: number, y: number): { kind: 'node' | 'edge' | 'district'; id: string } | null
  drawn(): WorldDrawn
  /** The renderer's wake notes (ThreeRenderer.wakeNotes): what woke the loop, named, for the e2e rest check. */
  wakes?(): WakeNote[]
  cameraState(): CameraState | null
  /** Where the loaded world lays out building `id` (x, y, z), or null. */
  position(id: string): number[] | null
  /** The generatedAt of the world the pane has loaded and drawn (-1 while it is still being built): the e2e's wait for a stored world (or a regrouped one) to be on the screen. */
  generatedAt(): number
  /** Runs one world action (focus, tour step...) as the agent would. */
  apply(a: WorldAction): Promise<void>
  /** The selected part's id (the open card's), or none: what the viewer's getSelection says. */
  selection(): string[]
  /** The building, external or district the pointer hovers now, as the viewer's last hover event named it, or null. */
  hovered(): string | null
  /** The ids a question carries as the camera's region (world-view spec 5.6). */
  cameraRegion(): string[]
  /** The painted and hover checks' switches and readings (WorldViewer's TEST ONLY holdLoops, loopState, setBloom, coverage, lineReach). */
  holdLoops(held: boolean): void
  loopState(): ReturnType<WorldViewer['loopState']>
  setBloom(on: boolean): void
  coverage(): ReturnType<WorldViewer['coverage']>
  lineReach(): ReturnType<WorldViewer['lineReach']>
  /** The painted check's frame asked for with nothing changed (WorldViewer's requestFrame). */
  requestFrame(): void
}

/** The e2e harness's frame-time window on window.__worldPerf (look spec §6.1): the counted frames between begin() and end(). */
export interface WorldPerfProbe {
  begin(): void
  end(): ReturnType<WorldViewer['perfEnd']>
}

/** How often the frame-rate readout reads the viewer's frame times. */
const FRAME_RATE_EVERY_MS = 500
/** The frame-rate readout (look spec §6.1): fps from the median frame, the p95 frame in ms, and the tier. SIGNED OFF 2026-11-27 (signoff-decisions.md) (look A1): the line's format. */
const frameRateLine = (p: WorldDrawn['perf']): string =>
  p.frames === 0 ? `-- fps · -- ms · ${p.tier}` : `${Math.round(1000 / p.p50)} fps · ${p.p95.toFixed(1)} ms · ${p.tier}`

/**
 * Test only, under the e2e harness's worldProbe flag: the viewer's staged first-frame slowdown
 * (window.__worldFirstFrameSlowdown, read when the first frame is drawn) and the tier an Auto map starts at
 * (window.__worldStartTier, read when the viewer is made; anything but a tier's name is ignored), the least time each
 * frame takes (window.__worldFrameFloorMs, read at each frame: a slower machine staged, so the quality ladder steps as
 * there, OF-35), the rung the quality ladder is held at (window.__worldRungPin, read at each frame: a whole rung number
 * pins it, anything else leaves it to its frames; the rung shots only, OF-35), and a count of the shader programs that fail to link (drawn().shaderErrors: every Holotable shader
 * compiles on the GPU e2e runs on).
 */
const probeOptions = (): Pick<WorldViewerOptions, 'firstFrameSlowdown' | 'frameFloorMs' | 'rungPin' | 'startTier' | 'countShaderErrors'> => {
  const w = window as unknown as { __worldFirstFrameSlowdown?: unknown; __worldFrameFloorMs?: unknown; __worldRungPin?: unknown; __worldStartTier?: unknown }
  const start = w.__worldStartTier
  return {
    firstFrameSlowdown: () => Number(w.__worldFirstFrameSlowdown) || 1,
    frameFloorMs: () => Math.max(0, Number(w.__worldFrameFloorMs) || 0),
    rungPin: () => (typeof w.__worldRungPin === 'number' ? w.__worldRungPin : null),
    countShaderErrors: true,
    ...(start === 'high' || start === 'low' || start === 'flat' ? { startTier: start } : {}),
  }
}

/** #65: a world call that threw (main never answered) shows fixed words; the throw's own text names internals. */
const messageOf = (e: unknown): string => {
  console.warn('[world] a world call failed in the window:', e)
  return UI_FAILED
}
/** M3: why an annotate was not saved, in the pane's own sentence for that action. Only a world a newer Termpolis saved is
 *  named (main refuses it with the same words as the pane's note), since trying again would not help there. */
const annotateFailed = (error: string, sentence: string): string => (error === savedByNewerNotice() ? error : sentence)
/** A building's or a connection's card, straight from the doc (the 2D view); null when the id names neither. */
/** The toolbar's line about the last labelling run. */
const labelCostLine = (tokens: number): string =>
  tokens > 0 ? `Describing parts: ${formatTokens(tokens)} on the last update` : 'Describing parts: no tokens used on the last update'

/** True while the 2D map is chosen (kept between sessions). */
const MAP2D_KEY = 'termpolis.world.map2d'
const readMap2d = (): boolean => {
  try { return localStorage.getItem(MAP2D_KEY) === '1' } catch { return false }
}
const hasPart = (d: WorldDoc, id: string): boolean =>
  d.buildings.some((b) => b.id === id) || d.externals.some((x) => x.id === id) || d.edges.some((e) => e.id === id) || d.districts.some((x) => x.id === id)

/** The id of the possible bottleneck a card id names, or null for any other card. */
const findingId = (id: string): string | null => (id.startsWith(BOTTLENECK_PREFIX) ? id.slice(BOTTLENECK_PREFIX.length) : null)
/** The parts a card is about: a possible bottleneck's own (none once it is no longer found), or the one part. */
const cardParts = (d: WorldDoc, id: string): string[] => {
  const finding = findingId(id)
  return finding === null ? [id] : d.bottlenecks?.list.find((b) => b.id === finding)?.parts ?? []
}
const partCard = (d: WorldDoc, id: string): string | null => {
  const finding = findingId(id)
  return (finding === null ? buildingCard(d, id) || edgeCard(d, id) : bottleneckCard(d, finding)) || null
}

/** The files a world's buildings draw, as one comparable string (code-unit order). */
const filesOf = (d: WorldDoc): string => d.buildings.flatMap((b) => b.members).sort().join('\n')
/**
 * Whether `next` can be a regroup of `prev` (ls11): the same project, drawing the same files. A regroup moves files
 * between buildings and never adds or drops one, so a world with other files is no regroup of the one shown.
 */
const regroupOf = (prev: WorldDoc, next: WorldDoc): boolean =>
  prev.projectKey === next.projectKey && prev.provisional !== true && filesOf(prev) === filesOf(next)
/**
 * The ids a tour stop or an answer names that the 2D map shows: a part the world has, and a district with its
 * buildings (as the 3D map lights them); an id the world no longer has is dropped (A11Y Y2).
 */
function shownOn2d(d: WorldDoc, ids: string[]): string[] {
  const out = new Set<string>()
  for (const id of ids) {
    if (d.buildings.some((b) => b.id === id) || d.externals.some((x) => x.id === id) || d.edges.some((e) => e.id === id)) out.add(id)
    else if (d.districts.some((x) => x.id === id)) { out.add(id); for (const b of d.buildings) if (b.districtId === id) out.add(b.id) }
  }
  return [...out]
}

/** The notice while the 3D map waits for its lost graphics to come back (the first loss). */
export const GRAPHICS_LOST = 'The 3D map paused: the graphics stopped. It comes back when they do.'
/** The notice once the graphics were lost a second time: the 2D map shows from then on. */
export const GRAPHICS_FLAT = 'The graphics stopped again, so the map shows in 2D.'
/** The notice once the 3D map never drew a frame, or the GPU could not hold its smallest buffer (look spec §5.3). */
export const GRAPHICS_WATCHDOG = 'Lumopolis switched to the 2D map because this graphics card could not draw the 3D view.'

/** How often a 3D map made behind the 2D map is asked whether it has drawn its first frame (OPENHANG). */
const UPGRADE_POLL_MS = 100
/** A 3D map made behind the 2D map that has drawn nothing by then takes its place anyway (its own watchdog then acts). */
const UPGRADE_GIVE_UP_MS = 20_000

/**
 * Whether the page can make a WebGL context: the probe worker's answer in the app (null until it comes), so opening
 * the pane makes no context on the main thread (OPENHANG, OF-3); with no worker given (tests) the page asks itself.
 */
const webglNow = (): boolean | null => (asksInWorker() ? anyWebglNow() : hasWebGL())

export function WorldView({ root, onClose, askSlot, buildIt, width = DEFAULT_WIDTH, overlay = null, request, exportRequest }: WorldViewProps): JSX.Element {
  const { world, open, goHome, entries, listError, refresh, ticket, repoUpdate, repoBusy, repoTry, repoStopping, repoError, repoChanged, signIn, useToken, tryAgain, stopRepoUpdate, dismissRepoUpdate, clearRepoError } = useOpenWorld(root, request)
  const [tokenOpen, setTokenOpen] = useState(false)
  // The token dialog closed while its token is tried stops that try, as on the home (WP4b F-R6).
  const closeToken = (): void => {
    if (repoBusy) stopRepoUpdate()
    setTokenOpen(false)
  }
  useEffect(() => { if (!repoUpdate) setTokenOpen(false) }, [repoUpdate])
  // OPENHANG (OF-3): the pane once asked on the page's main thread, and with the GPU process stuck that one context
  // froze the whole page, the slow line and Try again with it. In the app the probe worker answers: null until it does.
  const [webglFound, setWebglFound] = useState<boolean | null>(webglNow)
  const webglFoundRef = useRef(webglFound)
  webglFoundRef.current = webglFound
  /** The worker had not answered HARDWARE_WEBGL_DEADLINE_MS after the pane opened: the 2D map shows meanwhile. */
  const [waited, setWaited] = useState(false)
  const waitedRef = useRef(waited)
  waitedRef.current = waited
  useEffect(() => {
    if (webglFound !== null) return
    const timer = window.setTimeout(() => setWaited(true), HARDWARE_WEBGL_DEADLINE_MS)
    return () => window.clearTimeout(timer)
  }, [webglFound])
  /** The worker said yes after the deadline, or one in time waits for the answer under way (ruling A). */
  const [lateYes, setLateYes] = useState(false)
  /**
   * OF-8: a yes that came once the 2D map was on show with a world. The World's view never changes under the user:
   * the 2D map stays for this open, no context is made, and the toolbar offers the 3D map until it is picked.
   */
  const [held3d, setHeld3d] = useState(false)
  /** The 3D map is being made behind the 2D map, which stays on show until the 3D map's first frame (no blank flash). */
  const [upgrading, setUpgrading] = useState(false)
  useEffect(() => {
    if (!asksInWorker()) return
    const onAny = (any: boolean): void => {
      if (webglFoundRef.current === true) return
      if (!any) {
        setWebglFound(false)
        // A no after a held yes (a context lost elsewhere in the page asked again): there is no 3D map to offer.
        setHeld3d(false)
      }
      // A yes within the deadline while an answer is under way (a design change, asked while the pane opens) waits for
      // it as a late yes does: the 3D map never comes in mid-answer (ruling A).
      else if (webglFoundRef.current === null && !waitedRef.current && !askBusyRef.current) setWebglFound(true)
      else setLateYes(true)
    }
    const stop = watchAnyWebgl(onAny)
    // An answer that came between the first render and this watch.
    const now = anyWebglNow()
    if (now !== null) onAny(now)
    return stop
  }, [])
  /** The worker has not answered and the pane has not waited long: it says it is opening, and shows no map yet. */
  const opening = webglFound === null && !waited
  /** The graphics were lost twice while open: the 2D map shows from then on. */
  const [glGone, setGlGone] = useState(false)
  const webgl = webglFound === true && !glGone
  /**
   * Bumped when the 3D map's lost context did not come back in time ('stale'): the viewer is made again, on a new
   * canvas with a new context, and a loss of that one shows the 2D map (priorLosses).
   */
  const [glEpoch, setGlEpoch] = useState(0)
  /** The 3D map is drawn in software (WorldDrawn.software): the card and the legend over it are opaque, not blurred glass. */
  const [software, setSoftware] = useState(false)
  /** The tier the 3D map draws at (WorldViewerOptions.onTier): below High the panels over it are opaque too (look spec §3.7). */
  const [tier, setTier] = useState<TierName>('high')
  // WebGL missing at the start (a GPU blocked for a while, a driver update) is looked for again when the window comes
  // back to the front, so the 3D map can be had without reopening the pane. Only while it is missing: a live map's own
  // context is never crowded by a test context, and a map that loses its graphics says so itself (onGraphics).
  // In the app the worker is asked again. Its yes comes as a late one, held on the 2D map and offered (OF-8); once
  // held, nothing is asked again.
  useEffect(() => {
    if (webglFound !== false || glGone || held3d) return
    const recheck = (): void => {
      if (document.visibilityState === 'hidden') return
      if (asksInWorker()) askAnyWebglAgain()
      else if (hasWebGL()) setLateYes(true)
    }
    window.addEventListener('focus', recheck)
    document.addEventListener('visibilitychange', recheck)
    return () => {
      window.removeEventListener('focus', recheck)
      document.removeEventListener('visibilitychange', recheck)
    }
  }, [webglFound, glGone, held3d])
  /** The window is on screen (not minimised or hidden): the 3D map draws nothing while it is not. */
  const [shown, setShown] = useState(true)
  useEffect(() => window.windowControls?.onShown?.(setShown), [])
  const [map2d, setMap2d] = useState(readMap2d)
  const map2dRef = useRef(map2d)
  map2dRef.current = map2d
  /**
   * The 3D map's graphics stopped and have not come back yet (the first loss): the 2D map shows meanwhile, so a context
   * that never comes back never leaves a blank map, and the 3D map returns by itself when they do.
   */
  const [glPaused, setGlPaused] = useState(false)
  /**
   * The 2D map shows in place of a live 3D map: the switch is on, its graphics are lost for now, or it is being made
   * behind the 2D map (a held yes, picked).
   */
  const shows2d = map2d || glPaused || upgrading
  /** The flat map shows: no WebGL, or the 2D map in place of the 3D one. */
  const flat = !webgl || shows2d
  // With no WebGL at all (a blocklisted GPU, hardware acceleration off) the page is composited in software too, so the
  // card over the 2D map is opaque as well. A GPU user who picks the 2D map keeps the glass, whatever the 3D map's tier;
  // over the 3D map the panels blur it only at High (look spec §3.7, ASKFLAKE).
  const solid = software || !webgl || (!flat && tier !== 'high')
  const [viewer, setViewer] = useState<WorldViewer | null>(null)
  const [resolvedRoot, setResolvedRoot] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [doc, setDoc] = useState<WorldDoc | null>(null)
  const [mapping, setMapping] = useState(false)
  const [progress, setProgress] = useState<{ stage: string; pct: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A world that failed to load has no run going: its last progress must not say one is.
  useEffect(() => { if (error !== null) setProgress(null) }, [error])
  const [card, setCard] = useState<string | null>(null)
  // Whether a click on the map opened the card; a closed card forgets it, so a tree or legend open never inherits it.
  const [clickThrough, setClickThrough] = useState(false)
  useEffect(() => { if (card === null) setClickThrough(false) }, [card])
  /** The stop the 3D map's tour shows (the viewer's onTourStop): the pane says it to a screen reader (T5). */
  const [tourStop3d, setTourStop3d] = useState<TourStop | null>(null)
  /** A tour on the 2D map, which the person steps through: its stops on the map, and the one shown (A11Y Y2). */
  const [tour2d, setTour2d] = useState<{ stops: Tour['steps']; i: number; title?: string } | null>(null)
  const tour2dRef = useRef(tour2d)
  tour2dRef.current = tour2d
  /** A tour plays, on the 3D map (a stop shown) or the 2D map: a regrouped world waits for it to end (ls11). */
  const touringRef = useRef(false)
  touringRef.current = tourStop3d !== null || tour2d !== null
  // A 3D tour's stop is forgotten when the 2D map takes over (the graphics lost, a switch): the 3D map's tour stopped,
  // so the stop is not said again when the graphics come back (A11Y fix round 1).
  useEffect(() => { if (flat) setTourStop3d(null) }, [flat])
  /** The parts lit on the 2D map: a tour stop's, a technology's uses, or what an answer highlights (A11Y Y2). */
  const [lit2d, setLit2d] = useState<string[]>([])
  const unlight = (): void => setLit2d((l) => (l.length === 0 ? l : []))
  const cardNowRef = useRef(card)
  cardNowRef.current = card
  // A closed card ends the 2D map's tour, whatever closed it (Esc, its close button, End tour, a district, another
  // world). Each of those puts out what it lit; an answer that lights other parts as the tour ends keeps them.
  useEffect(() => { if (card === null) setTour2d(null) }, [card])
  /** The evidence a card's button opened, shown under the card until closed or the card changes. */
  const [evidence, setEvidence] = useState<Evidence | null>(null)
  const [layers, setLayersState] = useState<LayerState>(DEFAULT_LAYERS)
  /** The proposal the toolbar chose; undefined until it does: the world's linked design is shown. */
  const [proposalPick, setProposalPick] = useState<string | null | undefined>(undefined)
  const proposal = proposalPick === undefined ? (doc?.layers.plan.find((p) => p.reconcile)?.id ?? null) : proposalPick
  useEffect(() => { viewer?.setLayers({ proposal }) }, [viewer, proposal])
  // How much bigger than on a laptop the panels draw on a big monitor (useUiScale): they are zoomed by
  // it, so every length measured from them below is multiplied by it to get the map's pixels.
  const scale = useUiScale(width)
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  const zoom = scale === 1 ? {} : { zoom: scale }
  // The legend is expanded on a wide pane and a chip on a narrow one, until the user chooses: wide in
  // the panels' own (zoomed) pixels.
  const [legendChoice, setLegendChoice] = useState<boolean | null>(null)
  const legendOpen = legendChoice ?? legendDefaultOpen(width / scale)
  const legendOpenRef = useRef(legendOpen)
  legendOpenRef.current = legendOpen
  const widthRef = useRef(width)
  widthRef.current = width
  const [theme, setThemeState] = useState<ThemeName>(DEFAULT_THEME)
  const [confirmRelayout, setConfirmRelayout] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [building, setBuilding] = useState(false)
  /** The export dialog open on top of the map; null: none. */
  const [exporting, setExporting] = useState<ExportKind | null>(null)
  /** The file the last export saved: its toast shows in the notice slot until dismissed or replaced. */
  const [saved, setSaved] = useState<WorldSavedFile | null>(null)
  // A notice or a re-layout takes the slot: the toast it replaces is not brought back.
  useEffect(() => { if (busy || notice !== null) setSaved(null) }, [busy, notice])
  // The world's files note (a capped listing, unreadable names: worldNotes.ts) holds the slot whenever it is free, so a
  // Re-layout or a dismissed export toast gives it back.
  const filesNote = filesNotice(doc)
  useEffect(() => { if (!busy && saved === null) setNotice(nextFilesNotice(filesNote, notice)) }, [filesNote, busy, saved, notice])
  /** An export the palette asked for, waiting for the world to load. */
  const [pendingExport, setPendingExport] = useState<ExportKind | null>(null)
  const handledExport = useRef(0)
  /** The world the waiting ask was made on (see the effect that opens it); null until that effect first sees it. */
  const askedOn = useRef<{ world: string; key: string | null } | null>(null)
  useEffect(() => {
    if (exportRequest === undefined || exportRequest.seq === handledExport.current) return
    handledExport.current = exportRequest.seq
    askedOn.current = null
    setPendingExport(exportRequest.kind)
  }, [exportRequest])
  // Describing parts with AI (Settings): while it is off there is nothing to show the cost of. null until the
  // settings answer (or for good if they can't be read): the cost line still shows, and the export dialog names no
  // step that depends on the setting.
  const [labelling, setLabelling] = useState<boolean | null>(null)
  // Settings ▸ Lumopolis ▸ Show frame rate (look spec §6.1): off until the settings say a literal true; Settings tells an
  // open map of each flip.
  const [frameRate, setFrameRate] = useState(false)
  // The toolbar's Quality menu (look spec §5): Auto until the settings say otherwise; a pick is saved.
  const [quality, setQuality] = useState<WorldQuality>('auto')
  // Settings ▸ Lumopolis ▸ Hand control (off until the settings say a literal true): only then does the toolbar offer the toggle.
  const [handSetting, setHandSetting] = useState(false)
  const onQuality = (q: WorldQuality): void => {
    setQuality(q)
    window.termpolis.worldSettingsSet?.({ quality: q })?.catch(() => undefined)
  }
  useEffect(() => {
    let live = true
    window.termpolis.worldSettingsGet?.()
      ?.then((res) => {
        if (!live || !res.success) return
        setLabelling(res.data.worldLabelling)
        setFrameRate(res.data.showFrameRate === true)
        setQuality(res.data.quality ?? 'auto')
        setHandSetting(res.data.handControl === true)
      })
      ?.catch(() => undefined)
    return () => { live = false }
  }, [doc])
  useEffect(() => {
    const onRate = (e: Event): void => setFrameRate((e as CustomEvent<unknown>).detail === true)
    window.addEventListener(FRAME_RATE_EVENT, onRate)
    return () => window.removeEventListener(FRAME_RATE_EVENT, onRate)
  }, [])
  useEffect(() => {
    const onHand = (e: Event): void => setHandSetting((e as CustomEvent<unknown>).detail === true)
    window.addEventListener(HAND_CONTROL_EVENT, onHand)
    return () => window.removeEventListener(HAND_CONTROL_EVENT, onHand)
  }, [])
  // The open world: a folder (its key is the resolved root) or a design.
  const target = world.kind === 'root' ? world.root : ''
  const follow = world.kind === 'root' && world.follow
  /** The folder opens as its project (its git root): the active terminal's folder, or one asked for. */
  const asProject = follow || (world.kind === 'root' && world.project === true)
  const designKey = world.kind === 'design' ? world.key : null
  // A root resolved for an earlier folder is never used for a design or the home.
  const worldRoot = world.kind === 'root' ? resolvedRoot : null

  const dialogRef = useRef<HTMLDivElement>(null)
  // True while the focus is somewhere in the pane. When a focused child unmounts (a card or dialog
  // closes) the browser drops the focus to the body: take it back, so Esc keeps working.
  const hadFocusRef = useRef(false)
  const hostRef = useRef<HTMLDivElement>(null)
  // Latest values for the long-lived listeners (push events, Esc).
  const rootRef = useRef<string | null>(null)
  rootRef.current = worldRoot
  const docRef = useRef<WorldDoc | null>(null)
  docRef.current = doc
  const viewerRef = useRef<WorldViewer | null>(null)
  viewerRef.current = viewer
  // Hand control: its toggle in the toolbar and its indicator over the 3D map (the 2D map has no camera to move).
  const hand = useHandControl({ setting: handSetting, viewer: shows2d || overlay?.hidden ? null : viewer, host: hostRef })
  const asProjectRef = useRef(asProject)
  asProjectRef.current = asProject
  /** True after an Esc reset with nothing done since: the next Esc closes. */
  const armedRef = useRef(false)
  const escRef = useRef<() => void>(onClose) // replaced on every render, below
  /** The home's share of the pane's Esc (WorldHome): true when a dialog open on it took the key. */
  const homeEscRef = useRef<(() => boolean) | null>(null)
  /** A dialog on the home is up: the toolbar is inert meanwhile (F-R13). */
  const [homeDialog, setHomeDialog] = useState(false)
  /**
   * The doc the viewer holds, so the same world arriving twice (a compile, then its own push) loads
   * once, and a newer world of the same project animates from it.
   */
  const loadedRef = useRef<WorldDoc | null>(null)
  /** The part whose card is open in the 2D view (its card is rebuilt when a newer world arrives). */
  const fallbackIdRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  /** The question before a design change removes a district with buildings in it, while it is up, and its answer (D3). */
  const [removing, setRemoving] = useState<RemovalAsk | null>(null)
  const removingRef = useRef<RemovalAsk | null>(null)
  /** Answers the question that is up, if one is, and takes it down. */
  const answerRemoval = (yes: boolean): void => {
    const r = removingRef.current
    if (r === null) return
    removingRef.current = null
    if (mountedRef.current) setRemoving(null)
    r.resolve(yes)
  }
  // The ask box's side: its Esc handler, whether it is answering, and a world held back meanwhile.
  const askEscRef = useRef<(() => boolean) | null>(null)
  const askBusyRef = useRef(false)
  /** askBusyRef as state: a yes held back while the pane opens, and the offer of a held 3D map, wait for the answer under way (OPENHANG, OF-8), and the map shows the world at work (setWorking). */
  const [askBusy, setAskBusy] = useState(false)
  /** The cloud services read around this project. They go on top of the world as drawn, never into `doc`, which is what is saved, asked about and exported. */
  const cloud = useWorldCloud(worldRoot)
  const cloudOnMapRef = useRef<CloudSnapshot | null>(null)
  // A refresh that ends while a tour or an answer plays waits for it, as a regrouped world does; turning the layer off never waits.
  if (cloud.snapshot === null || !(touringRef.current || askBusy)) cloudOnMapRef.current = cloud.snapshot
  /** The documentation's picture is being taken: the map is drawn without the cloud services, which are never exported. */
  const [picturing, setPicturing] = useState(false)
  const cloudOnMap = picturing ? null : cloudOnMapRef.current
  const mapDoc = useMemo(() => (doc ? withCloud(doc, cloudOnMap) : null), [doc, cloudOnMap])
  /** The signs over the parts of the possible bottlenecks: null until the list was first opened, which shows them. */
  const [hints, setHints] = useState<boolean | null>(null)
  const onHints = useCallback((on: boolean | 'opened') => setHints((was) => (on === 'opened' ? was ?? true : on)), [])
  const marks = useMemo(() => (mapDoc ? marksOf(mapDoc, hints === true && !picturing) : []), [mapDoc, hints, picturing])
  const markLevels = useMemo(() => new Set(marks.map((m) => m.level)), [marks])
  const mapDocRef = useRef<WorldDoc | null>(null)
  mapDocRef.current = mapDoc
  const heldDocRef = useRef<WorldDoc | null>(null)
  /** The doc a status-only push brought (CI's late answer, WP4b fix round 1, M6): the viewer restyles it in place. */
  const statusOnlyRef = useRef<WorldDoc | null>(null)
  /**
   * The docs the building-cap post-pass's pushes brought (ls11), each a regroup of the world shown when it came: the
   * viewer draws them in place, held back while an answer, a tour or speech runs, and never moves the camera.
   */
  const regroupedDocsRef = useRef(new WeakSet<WorldDoc>())
  /**
   * Ruling 4 (ls11): every id the regroups shown since this project's world opened took away, with the part it is now
   * (composed as each regroup lands, so an id moved twice goes to where it went last). The ask box reads it through
   * askLink.currentId, so an answer's evidence chips still name and open their parts after a regroup.
   */
  const regroupIdsRef = useRef(new Map<string, string>())
  /** Shows `d` marked as saved by a newer Termpolis (WP3), restyled in place: the parts are the ones the viewer holds. */
  const markReadOnly = (d: WorldDoc): void => {
    const marked = { ...d, savedByNewer: true }
    statusOnlyRef.current = marked
    setDoc(marked)
  }
  /** Tours waiting for the complete world to be shown (askLink.whenComplete): let go when the pane's doc is no first map. */
  const completeWaitersRef = useRef<Array<() => void>>([])
  /** Lets every waiting tour go (each then checks whether the pane is still on its world). */
  const releaseWaiters = (): void => {
    const waiting = completeWaitersRef.current
    completeWaitersRef.current = []
    for (const go of waiting) go()
  }
  // A closed pane releases the tours waiting in it, so their asks settle (fix round 3, N4).
  useEffect(() => releaseWaiters, [])
  /** Bumped by every opening of a world (and Try again): a pushed failure read for an earlier one is dropped (m2). */
  const runGenRef = useRef(0)
  const [askLink] = useState<WorldAskLink>(() => ({
    onEscape: (fn) => { askEscRef.current = fn },
    confirmRemoval: (removals) => new Promise<boolean>((resolve) => {
      if (!mountedRef.current) { resolve(false); return }
      // Never two questions: one still up is answered no (the box asks again only for a newer change).
      answerRemoval(false)
      const r = { removals, resolve }
      removingRef.current = r
      setRemoving(r)
    }),
    dropRemoval: () => answerRemoval(false),
    readOnly: () => {
      const d = docRef.current
      if (mountedRef.current && d !== null && d.savedByNewer !== true) markReadOnly(d)
    },
    setBusy: (b) => {
      askBusyRef.current = b
      setAskBusy(b) // after the pane closed React drops it
      const held = heldDocRef.current
      if (b || held === null) return
      // A regrouped world waits for a tour still under way too: the tour's end lets it go (below).
      if (touringRef.current && regroupedDocsRef.current.has(held)) return
      heldDocRef.current = null
      if (!mountedRef.current) return
      setError(null)
      setDoc(held)
    },
    setDoc: (d) => {
      if (!mountedRef.current) return
      setError(null)
      setDoc(d)
    },
    currentId: (id) => {
      const d = docRef.current
      if (d === null || hasPart(d, id)) return id
      return regroupIdsRef.current.get(id) ?? id
    },
    whenComplete: async () => {
      if (docRef.current?.provisional !== true) return true
      const at = rootRef.current as string
      // False once the pane closed, or another world opened (rootRef is set as the pane renders, before the box's own
      // effects run): the answer is then not for what the pane shows (fix round 3, N4 and N5).
      const stillHere = (): boolean => mountedRef.current && rootRef.current === at
      const res = await window.termpolis.worldGet(at).catch(() => null)
      if (!stillHere()) return false
      const got = res?.success === true ? res.data : null
      // No complete world to be had: the run failed meanwhile, or worldGet itself failed. The tour then plays on the
      // first map the person is looking at rather than not at all. That is by design, not a bug (fix round 3, N6).
      if (got === null || got.provisional === true || docRef.current?.provisional !== true) return true
      const shown = new Promise<void>((resolve) => { completeWaitersRef.current.push(resolve) })
      heldDocRef.current = null
      setError(null)
      setDoc(got)
      await shown
      return stillHere()
    },
  }))

  // Take the focus on open (so Esc reaches the pane), and give it back on close: to the control that
  // opened it, else to the active terminal. Beside the terminals there is no trap: they stay in reach. Over
  // them (overlay), their column is inert while the pane covers it (useWorldPaneWidth), so the focus stays here.
  useEffect(() => {
    const el = dialogRef.current as HTMLDivElement
    const before = document.activeElement as HTMLElement | null
    el.focus()
    return () => {
      if (before && before !== document.body && document.contains(before)) before.focus()
      else {
        const id = useTerminalStore.getState().activeTerminalId
        if (id) focusTerminal(id)
      }
    }
  }, [])

  // Asked again while open (a globe, the command): the pane comes forward, the same world staying as it is.
  const seq = request ? request.seq : 0
  const firstSeq = useRef(seq)
  useEffect(() => {
    if (seq !== firstSeq.current) (dialogRef.current as HTMLDivElement).focus()
  }, [seq])

  // Lumopolis has been opened: the sidebar's New badge and the first-run hint go, for good (Settings store).
  useEffect(() => {
    window.termpolis.worldSettingsSet?.({ worldOpened: true })?.catch(() => undefined)
    window.dispatchEvent(new Event(WORLD_OPENED_EVENT))
  }, [])

  // A terminal still dictating behind the pane would also type what is said to the Ask mic: stop it.
  useEffect(() => { window.dispatchEvent(new Event('termpolis:stopDictation')) }, [])

  // The project root: for the active terminal's folder or a folder asked for, its git root (or the folder
  // itself outside a repository; a cd inside the same repository resolves to the same root, so nothing
  // below runs again). A folder the user chose in a dialog is used as it is: that is the world they asked for.
  useEffect(() => {
    if (!target) { setResolvedRoot(null); return }
    if (!asProject) { setResolvedRoot(target); return }
    let live = true
    window.termpolis.gitFindRoot(target).then(
      (r) => { if (live) setResolvedRoot(r.success && r.data ? r.data : target) },
      () => { if (live) setResolvedRoot(target) },
    )
    return () => { live = false }
  }, [target, asProject])

  // The world: a design from the design store; for a folder the stored one, or a fresh compile when
  // none was saved yet. The home: nothing (the viewer is hidden while there is no doc, so no stale
  // map stays up).
  useEffect(() => {
    // A tour or a flight over the world being left stops here: paused under the home, it would otherwise caption
    // over it (T4). Nothing can be playing before a world is drawn.
    if (docRef.current !== null) viewerRef.current?.cancelActions()
    runGenRef.current++
    heldDocRef.current = null
    setDoc(null)
    setProposalPick(undefined)
    setError(null)
    setMapping(false)
    setProgress(null)
    // A recompile still going belongs to the folder being left: it settles unheard (recompile).
    setRecompiling(false)
    setCard(null)
    let live = true
    const api = window.termpolis
    if (designKey !== null) {
      api.worldDesignGet(designKey).then(
        (res) => {
          if (!live) return
          if (res.success) setDoc(res.data)
          else setError(res.error)
        },
        (e: unknown) => { if (live) setError(messageOf(e)) },
      )
      return () => { live = false }
    }
    if (worldRoot === null) return
    const at = worldRoot
    api.worldGet(at)
      .then((res) => {
        if (!live) return
        if (!res.success) { setError(res.error); return }
        if (res.data) { setDoc(res.data); return }
        setMapping(true)
        return api.worldCompile(at).then((c) => {
          if (!live) return
          setMapping(false)
          // The compile is over, whatever it ended with: its last progress is not a run still going.
          setProgress(null)
          // A first map drawn while it ran goes with it: the error and its Try again show, never that map for good.
          if (!c.success) { setDoc((d) => (d && d.provisional === true ? null : d)); setError(c.error); return }
          setDoc(c.data)
          // The terminal's project was just mapped: it joins the recent worlds now, not only when it is
          // mapped from the home. A folder main refuses (not a project) stays off the list, silently.
          if (asProjectRef.current) api.worldMapProject(at).then((r) => { if (r.success) refresh() }, () => undefined)
        })
      })
      .catch((e: unknown) => {
        if (!live) return
        setMapping(false)
        setDoc((d) => (d && d.provisional === true ? null : d))
        setError(messageOf(e))
      })
    return () => { live = false }
  }, [worldRoot, designKey, attempt, refresh])

  // A repository update that brought new files down: map the world again. The compile saves it and main
  // pushes it through the listener below, so the new map arrives like any other change.
  // A recompile that fails says so over the saved map, which stays up, and Try again maps the folder again.
  const [recompileError, setRecompileError] = useState<{ at: string; message: string } | null>(null)
  /** A recompile of the open folder is under way (the map shows the world at work until it settles). */
  const [recompiling, setRecompiling] = useState(false)
  const recompile = (at: string): void => {
    setRecompileError(null)
    setRecompiling(true)
    // A recompile that fails pushes no world: its last progress must not read as a run still going. A world
    // opened meanwhile has its own runs, so only this folder's progress is cleared, and only it hears the failure.
    const settled = (): boolean => {
      if (!mountedRef.current || rootRef.current !== at) return false
      setProgress(null)
      setRecompiling(false)
      return true
    }
    window.termpolis.worldCompile(at).then(
      (c) => { if (settled() && !c.success) setRecompileError({ at, message: c.error }) },
      (e: unknown) => { if (settled()) setRecompileError({ at, message: messageOf(e) }) },
    )
  }
  useEffect(() => {
    const at = rootRef.current
    if (repoChanged === 0 || at === null) return
    recompile(at)
  }, [repoChanged])

  // Pushes from main: compile progress, and a saved world (a compile, or a watched change).
  useEffect(() => {
    const mine = (e: { root: string; projectKey: string }): boolean =>
      e.root === rootRef.current || (docRef.current !== null && e.projectKey === docRef.current.projectKey)
    const offProgress = window.termpolis.onWorldProgress((e) => {
      if (mine(e)) setProgress({ stage: e.stage, pct: e.pct })
    })
    const offUpdated = window.termpolis.onWorldUpdated((e) => {
      const at = rootRef.current
      if (!mine(e) || at === null) return
      // A saved world ends the run that made it; a run that goes on reports its progress again.
      setProgress(null)
      // DSN R12 (Opus R12 nit 1): a save refused to keep the world's notes from before saved nothing: the pane says so, and
      // the world shown stays.
      if (typeof e.notice === 'string') {
        setNotice(e.notice)
        return
      }
      // The run that drew the first map ended without a world (it failed, or the world process stopped).
      const failed = typeof e.error === 'string' ? e.error : null
      const gen = runGenRef.current
      window.termpolis.worldGet(at).then(
        (res) => {
          if (rootRef.current !== at || runGenRef.current !== gen) return
          const got = res.success ? res.data : null
          if (failed !== null) {
            // Only a pane still on a first map (or on none) hears of it: one showing a saved world keeps it as it is.
            const shown = docRef.current
            if (shown !== null && shown.provisional !== true) return
            if (got === null || got.provisional === true) {
              setDoc(null)
              setMapping(false)
              setError(failed)
              return
            }
          }
          if (got === null) return
          // Loading a world stops the answer's tour, so it waits until the answer is over. A first map gives way at once:
          // the answer is computed from the complete world and its tour waits for it (whenComplete), never the reverse.
          // A status-only world stops nothing, so it loads at once, unless a world held back is waiting: it is newer than
          // that one, so it waits in its place and loads as an ordinary world then (fix round 1, M6). The flag is the
          // host's word for the world it saved; the one fetched may be newer still (a watcher recompile landed between),
          // so it skips the wait only when its parts are the ones shown (fix round 2, N1).
          const shown = docRef.current
          const statusOnly = e.statusOnly === true && shown !== null && sameParts(shown, got)
          // A regrouped world (ls11) is drawn in place, and waits like any newer world while an answer or speech runs,
          // and also while a tour plays. It stays a regroup only while every world held back is one too (a held
          // ordinary world brings other changes, so the newest loads as an ordinary world then). A status-only world
          // landing while a regroup is held is that regroup with new status: it is held, and loads, as one.
          const held = heldDocRef.current
          const heldIsRegroup = held !== null && regroupedDocsRef.current.has(held)
          const regrouped =
            (e.regrouped === true || (e.statusOnly === true && heldIsRegroup)) &&
            shown !== null &&
            regroupOf(shown, got) &&
            (held === null || heldIsRegroup)
          if (regrouped) regroupedDocsRef.current.add(got)
          if (askBusyRef.current && shown?.provisional !== true && (!statusOnly || held !== null)) { heldDocRef.current = got; return }
          if (regrouped && touringRef.current) { heldDocRef.current = got; return }
          // A world loading now replaces one held for a tour.
          heldDocRef.current = null
          if (statusOnly) statusOnlyRef.current = got
          setError(null)
          setDoc(got)
        },
        () => undefined,
      )
    })
    return () => { offProgress(); offUpdated() }
  }, [])

  // The overview is fitted to what the legend leaves free: it follows the legend and the pane's width.
  // The camera is told from what width the strip is kept, or under 732 px it drops the strip the fit was promised.
  const reserve = legendReserveScaled(legendOpen, width, scale)
  const reserveFrom = legendReserveFrom(legendOpen, width, scale)
  useEffect(() => { viewer?.setRightReserve(reserve, reserveFrom) }, [viewer, reserve, reserveFrom])
  // ...and to what the ask bar leaves free above it: its measured height, which changes as its chips
  // wrap in a narrow pane, or as it thinks and answers.
  const askRef = useRef<HTMLDivElement>(null)
  const [askHeight, setAskHeight] = useState(0)
  const showAsk = !!askSlot && world.kind !== 'home'
  useEffect(() => {
    const el = askRef.current
    if (!el) { setAskHeight(0); return }
    const read = (): void => setAskHeight(el.offsetHeight)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [showAsk])
  const below = Math.ceil(askReserve(askHeight) * scale)
  useEffect(() => { viewer?.setBottomReserve(below) }, [viewer, below])
  // A focus, a line's close-up or a tour step is framed beside the open card: its measured box, read
  // again when it opens, shows another part, or changes size; none while it is closed.
  const cardRef = useRef<HTMLElement>(null)
  const [cardSize, setCardSize] = useState<[number, number]>([0, 0])
  useEffect(() => {
    const el = cardRef.current
    if (!el) { setCardSize([0, 0]); return }
    const read = (): void => setCardSize([el.offsetWidth, el.offsetHeight])
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [card])
  const [cardW, cardH] = cardReserve(cardSize[0], cardSize[1]).map((v) => Math.ceil(v * scale))
  // In a narrow pane a tall card is capped so the city keeps room below it (cardMaxHeight): the stage's
  // measured size, read again as the pane or the window changes.
  const stageRef = useRef<HTMLDivElement>(null)
  const [stageSize, setStageSize] = useState<[number, number]>([0, 0])
  useEffect(() => {
    const el = stageRef.current as HTMLDivElement
    const read = (): void => setStageSize([el.clientWidth, el.clientHeight])
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // What the open card measures it needs for its first heading and two items (WorldCard onNeed), in its own pixels.
  const [cardNeed, setCardNeed] = useState(0)
  // The cap is a length on the zoomed card: worked out in its pixels.
  const cardCap = cardMaxHeight(stageSize[0] / scale, stageSize[1] / scale, rightInset(stageSize[0], reserve, reserveFrom) / scale, below / scale, cardNeed)
  useEffect(() => { viewer?.setCardReserve(cardW, cardH) }, [viewer, cardW, cardH])
  const handBottom = handPanelBottom(stageSize[0], scale, below)
  // Where the open card would reach the legend (a narrow pane), the legend steps aside until it closes.
  const legendAside = card !== null && cardMeetsLegend(stageSize[0] / scale, legendOpen ? LEGEND_RESERVE : LEGEND_CHIP_RESERVE)
  // The map's labels grow with the panels, and keep out from under every panel over the map: the
  // stage's children but the map itself, handed over after every render, so a panel that moved
  // without changing size is measured again (the viewer re-watches them only when the set changes). An open
  // toolbar popup (data-map-panel) hangs from the toolbar over the map, so it is a panel of its own; it opens
  // and shuts in the toolbar's own render, so a change anywhere in the pane hands the panels over again too.
  useEffect(() => { viewer?.setLabelScale(scale) }, [viewer, scale])
  useEffect(() => { viewer?.setMarks(marks) }, [viewer, marks])
  const handPanels = useCallback((): void => {
    const stage = stageRef.current as HTMLDivElement
    const panels = Array.from(stage.children).filter((el) => el !== hostRef.current) as HTMLElement[]
    viewer?.setPanels([...panels, ...Array.from((dialogRef.current as HTMLDivElement).querySelectorAll<HTMLElement>('[data-map-panel]'))])
  }, [viewer])
  useEffect(() => { if (viewer) handPanels() })
  useEffect(() => {
    if (!viewer) return
    const host = hostRef.current as HTMLDivElement
    // The map's own labels change under the host every frame: only a change outside it counts.
    const mo = new MutationObserver((recs) => { if (recs.some((r) => !host.contains(r.target))) handPanels() })
    mo.observe(dialogRef.current as HTMLDivElement, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [viewer, handPanels])

  // The 3D viewer, once, when WebGL is there.
  useEffect(() => {
    if (!webgl) return
    const v = createWorldViewer(hostRef.current as HTMLDivElement, {
      rightReserve: legendReserveScaled(legendOpenRef.current, widthRef.current, scaleRef.current),
      // The world arrives on its first open in a session (look spec §3.8); the viewer keeps it to once.
      arrival: true,
      // Test only: under the e2e harness's worldProbe flag, window.__worldFirstFrameSlowdown stages a slower first frame,
      // and window.__worldStartTier the tier an Auto map starts at (so a run can watch software step down from High).
      ...(exposesWorldProbe() ? probeOptions() : {}),
      ...(glEpoch > 0 ? { priorLosses: 1 } : {}),
      renderCard: (html, fromClick) => {
        if (html !== null) armedRef.current = false
        setCard(html)
        setClickThrough(fromClick === true)
      },
      onTourStop: setTourStop3d,
      // The probe worker said a context can be made: the viewer does not ask again on the main thread first (OF-3).
      ...(asksInWorker() ? { webglAsked: true } : {}),
      onTier: setTier,
      // A lost WebGL context: the first is waited out on the 2D map, the second leaves the 2D map for good, as a map that never drew a frame does (watchdog).
      onGraphics: (g) => {
        if (g === 'lost') {
          // What plays on the 3D map stops (a tour, an answer's steps); with the 3D map on show its card goes too, as
          // a switch to the 2D map takes it.
          v.cancelActions()
          if (!map2dRef.current) { armedRef.current = false; fallbackIdRef.current = null; setCard(null) }
          setNotice(GRAPHICS_LOST)
          setGlPaused(true)
        } else if (g === 'restored') {
          // A card opened on the 2D map meanwhile has no 3D selection under it: it goes, as a switch back to 3D takes it.
          if (!map2dRef.current) { fallbackIdRef.current = null; setCard(null) }
          setNotice((n) => (n === GRAPHICS_LOST ? null : n))
          setGlPaused(false)
          // The context may come back on another GPU, or in software.
          setSoftware(v.drawn().software)
        } else if (g === 'stale') {
          // Given up waiting: a new viewer, on a fresh context, takes this one's place at once and loads the world
          // again, so the notice and the 2D map go as a restore takes them.
          if (!map2dRef.current) { fallbackIdRef.current = null; setCard(null) }
          setNotice((n) => (n === GRAPHICS_LOST ? null : n))
          setGlPaused(false)
          setGlEpoch((e) => e + 1)
        } else { setNotice(g === 'watchdog' ? GRAPHICS_WATCHDOG : GRAPHICS_FLAT); setGlGone(true); setGlPaused(false) }
      },
    })
    const offSelect = v.on('select', (sel) => { if (sel) armedRef.current = false })
    setSoftware(v.drawn().software)
    setViewer(v)
    return () => {
      offSelect()
      v.dispose()
      // A viewer made again (WebGL found later) loads the world afresh.
      setViewer(null)
      loadedRef.current = null
    }
  }, [webgl, glEpoch])

  // OPENHANG (OF-3, OF-8): a yes from the worker after the 2D map showed with a world is held there and offered
  // (held3d): the World's view never changes under the user. A yes held back while the pane was still opening (an
  // answer under way) opens the 3D map as a yes in time does once the answer ends: there is no 2D map to keep.
  useEffect(() => {
    if (!lateYes) return
    if (doc && (waited || webglFound === false)) {
      setLateYes(false)
      setHeld3d(true)
      return
    }
    if (doc && (askBusy || tour2d)) return
    setLateYes(false)
    setWebglFound(true)
  }, [lateYes, doc, askBusy, tour2d, waited, webglFound])
  // Picked, a held 3D map is made behind the 2D map, which stays until its first frame (no blank flash), and the open
  // part's card is carried over to it. Never while an answer or a 2D tour plays on the 2D map: the offer waits.
  const pick3d = (): void => {
    setHeld3d(false)
    setUpgrading(true)
    setWebglFound(true)
  }
  useEffect(() => { if (!webgl) setUpgrading(false) }, [webgl])
  useEffect(() => {
    if (!upgrading || !viewer) return
    const started = Date.now()
    const timer = window.setInterval(() => {
      if (viewer.drawn().presented === 0 && Date.now() - started < UPGRADE_GIVE_UP_MS) return
      // An answer or a tour begun on the 2D map meanwhile ends there first.
      if (askBusyRef.current || tour2dRef.current) return
      window.clearInterval(timer)
      setUpgrading(false)
      const id = fallbackIdRef.current
      if (id !== null && cardNowRef.current !== null) void viewer.apply({ type: 'openCard', id })
    }, UPGRADE_POLL_MS)
    return () => window.clearInterval(timer)
  }, [upgrading, viewer])

  // The Quality menu's choice reaches the viewer as it is read from the settings and as it is picked.
  useEffect(() => { viewer?.setQuality(quality) }, [viewer, quality])

  /**
   * A compile or labelling run is going (an export uses the map as it was last saved), and what it is doing:
   * describing the parts (the labelling stage), or any other update.
   */
  const mapRun = progress !== null && progress.pct < 100 ? (progress.stage === 'labelling' ? 'describing' : 'updating') : null
  // The world at work, its projector disc sweeping (look spec §3.2): an Ask answering, a relayout or a repository
  // update under way, a recompile over the saved map until it settles, a compile or labelling run reporting its
  // progress, or a first map shown while the full world compiles.
  const working = askBusy || busy || repoBusy || recompiling || mapRun !== null || doc?.provisional === true
  useEffect(() => { viewer?.setWorking(working) }, [viewer, working])

  // Nothing to draw while the home or a loading screen covers the map: stop the render loop.
  const covered = world.kind === 'home' || !doc
  // A 3D map made behind the 2D map (upgrading) draws, so its first frame is there when it takes the 2D map's place.
  useEffect(() => { viewer?.setPaused(covered || map2d || glPaused || !shown) }, [viewer, covered, map2d, glPaused, shown])

  // The frame-time window for e2e/world-perf.spec.ts, while this viewer is up (and only under the test flag).
  useEffect(() => {
    if (!viewer || !exposesWorldProbe()) return
    const pw = window as unknown as { __worldPerf?: WorldPerfProbe }
    const perf: WorldPerfProbe = { begin: () => viewer.perfBegin(), end: () => viewer.perfEnd() }
    pw.__worldPerf = perf
    return () => { if (pw.__worldPerf === perf) delete pw.__worldPerf }
  }, [viewer])

  // The frame-rate readout, read from the viewer's frame times while it is on and the 3D map can be seen: not over the
  // 2D map, and not while the window is hidden or the home or a loading screen covers the map (the loop is paused then).
  const [rateLine, setRateLine] = useState<string | null>(null)
  const rateShown = frameRate && viewer !== null && !shows2d && shown && !covered
  useEffect(() => {
    if (!rateShown || !viewer) {
      setRateLine(null)
      return
    }
    const read = (): void => setRateLine(frameRateLine(viewer.perf()))
    read()
    const timer = window.setInterval(read, FRAME_RATE_EVERY_MS)
    return () => window.clearInterval(timer)
  }, [rateShown, viewer])

  useEffect(() => {
    if (!viewer || !doc || !mapDoc) return
    const held = loadedRef.current
    // The same world marked as one a newer Termpolis saved (refused) is drawn again, so its open card loses Confirm and Edit.
    const same = held !== null && held.projectKey === doc.projectKey && held.generatedAt === doc.generatedAt && held.savedByNewer === doc.savedByNewer
    if (same && cloudShown(held) === cloudShown(mapDoc)) return
    loadedRef.current = mapDoc
    // The same project grows from the world it showed: new parts rise, changed ones pulse. The viewer
    // keeps the camera, the open building and the selection across it (a labelled follow-up, a
    // watched change), so nothing is opened again here; a Re-layout, which moves the parts, closes the
    // open building and flies to the selection's new spot or the overview.
    // A status-only world (late CI) is restyled in place, when the viewer finds its parts are the ones it holds.
    const statusOnly = statusOnlyRef.current === doc
    statusOnlyRef.current = null
    // A regrouped world (ls11) is drawn in place: the camera, the open building and the selection stay.
    // So is the same world with other cloud services on it.
    const regrouped = same || regroupedDocsRef.current.has(doc)
    if (held !== null && held.projectKey === doc.projectKey) {
      viewer.load(mapDoc, { animateFrom: held, ...(statusOnly ? { statusOnly: true as const } : {}), ...(regrouped ? { regrouped: true as const } : {}) })
    } else viewer.load(mapDoc)
  }, [viewer, doc, mapDoc])
  // A new place's services stand outside the project's own parts, so mostly outside the view: the map flies out to show them, once.
  const shownFreshRef = useRef<CloudSnapshot | null>(null)
  useEffect(() => {
    if (!viewer || cloudOnMap === null || cloudOnMap !== cloud.fresh || shownFreshRef.current === cloudOnMap) return
    shownFreshRef.current = cloudOnMap
    viewer.showAll()
  }, [viewer, cloudOnMap, cloud.fresh])

  // A regrouped world held back while a tour played (above) loads once the tour ended, unless an answer still runs
  // (its end lets it go then, askLink.setBusy).
  useEffect(() => {
    if (tourStop3d !== null || tour2d !== null || askBusyRef.current) return
    const held = heldDocRef.current
    if (held === null || !regroupedDocsRef.current.has(held)) return
    heldDocRef.current = null
    setError(null)
    setDoc(held)
  }, [tourStop3d, tour2d])

  // The e2e probe (only under the test flag), while the viewer holds the world the pane shows. While another world
  // loads, the viewer still holds the last one, paused under the loading screen: a probe up then answered for a world
  // the pane had left (its wireframes) and for none (its positions, read from the pane's doc), and a test waiting on
  // the new world's parts saw the old world's at once. Put up after the load above, so it never describes another doc.
  // The hover the probe reports is kept for the viewer's whole life, not the doc's: a regrouped world (ls11) keeps the
  // hovered part, and the hover event fires only when it changes, so a listener made again for the new doc would miss it.
  const probeHoverRef = useRef<string | null>(null)
  useEffect(() => {
    probeHoverRef.current = null
    if (!viewer || !exposesWorldProbe()) return
    return viewer.on('hover', (id) => { probeHoverRef.current = id })
  }, [viewer])
  useEffect(() => {
    if (!viewer || !mapDoc || !exposesWorldProbe()) return
    const w = window as unknown as { __termpolis_world?: WorldProbe }
    const positions = mapDoc.layout.positions
    const probe: WorldProbe = {
      screenPoint: (id) => viewer.screenPoint(id), linePoints: (id) => viewer.linePoints(id), pickAt: (x, y) => viewer.pickAt(x, y), drawn: () => viewer.drawn(), wakes: () => viewer.wakeNotes?.() ?? [],
      cameraState: () => viewer.cameraState(), position: (id) => positions[id] ?? null, generatedAt: () => (viewer.loading?.() ? -1 : mapDoc.generatedAt), apply: (a) => viewer.apply(a),
      selection: () => viewer.getSelection(), hovered: () => probeHoverRef.current, cameraRegion: () => viewer.cameraRegion(),
      holdLoops: (held) => viewer.holdLoops(held), loopState: () => viewer.loopState(), setBloom: (on) => viewer.setBloom(on), coverage: () => viewer.coverage(), lineReach: () => viewer.lineReach(),
      requestFrame: () => viewer.requestFrame(),
    }
    w.__termpolis_world = probe
    return () => { if (w.__termpolis_world === probe) delete w.__termpolis_world }
  }, [viewer, mapDoc])

  // A tour waiting for the complete world (whenComplete) goes once the doc is no first map: it was loaded just above.
  useEffect(() => {
    if (doc?.provisional !== true) releaseWaiters()
  }, [doc])

  // A regrouped world (ls11) moves the 2D map's open card to the building or district that took most of its part's
  // files, when its own is gone; any other newer world closes it then (just below).
  const followDocRef = useRef<WorldDoc | null>(null)
  useEffect(() => {
    const prev = followDocRef.current
    followDocRef.current = doc
    const id = fallbackIdRef.current
    if (prev === null || doc === null || id === null || prev.projectKey !== doc.projectKey || !regroupedDocsRef.current.has(doc)) return
    if (doc.buildings.some((b) => b.id === id) || doc.districts.some((x) => x.id === id)) return
    const kind = prev.buildings.some((b) => b.id === id) ? 'building' : prev.districts.some((x) => x.id === id) ? 'district' : null
    const to = kind === null ? null : regroupFollow(prev, doc, id, kind)
    if (to !== null) fallbackIdRef.current = to
  }, [doc])

  // In 2D the card is built from the doc: a newer world rebuilds the open one (or closes it when
  // its part is gone).
  useEffect(() => {
    const id = fallbackIdRef.current
    if ((viewer && !shows2d) || !mapDoc || id === null) return
    setCard((c) => (c === null ? null : partCard(mapDoc, id)))
  }, [viewer, shows2d, mapDoc])

  // The 2D map's tour ends when its parts change (a newer world with other parts, or none), as the 3D map's does on a
  // load; a world with the same parts (a status change) keeps it. Lit parts go with it.
  const tourDocRef = useRef<WorldDoc | null>(null)
  useEffect(() => {
    const prev = tourDocRef.current
    tourDocRef.current = doc
    if (prev === null || (doc !== null && sameParts(prev, doc))) return
    if (tour2dRef.current) setCard(null)
    unlight()
  }, [doc])
  // An open possible bottleneck keeps its parts lit through a newer world, or puts them out once it is no longer found.
  useEffect(() => {
    const id = fallbackIdRef.current
    if (!flat || doc === null || id === null || findingId(id) === null || cardNowRef.current === null) return
    setLit2d(shownOn2d(doc, cardParts(doc, id)))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only a newer world: opening a finding lights its parts itself
  }, [doc])
  // Leaving the 2D map (WebGL found or back, or the 3D map chosen) ends its tour too, its card with it.
  useEffect(() => {
    if (flat) return
    if (tour2dRef.current) setCard(null)
    unlight()
  }, [flat])
  /**
   * What an answer plays on the 2D map (A11Y Y2): it opens the cards and lights the parts it names and steps through
   * its tour there. The same object for the pane's life, so the ask box sees one player; it acts through the latest
   * render's handlers. Fog and a drafted proposal have nothing to show on the 2D map.
   */
  const act2d = (a: WorldAction): void => {
    if (!docRef.current) return
    if (a.type === 'openCard') { if (a.id.startsWith('tech:')) openTech(a.id.slice('tech:'.length)); else openPart(a.id) }
    else if (a.type === 'highlight' || a.type === 'focus') light2d(a.ids)
    else if (a.type === 'flow') light2d(a.edgeIds)
    else if (a.type === 'tour') startTour2d(a.steps)
    else if (a.type === 'reset') { fallbackIdRef.current = null; setCard(null); unlight() }
  }
  const act2dRef = useRef(act2d)
  act2dRef.current = act2d
  const [map2dPlayer] = useState<AskPlayer>(() => ({
    apply: async (a) => { act2dRef.current(a) },
    play: async (steps) => { for (const a of steps) act2dRef.current(a) },
    // A new question or a closed answer stops a tour under way, as it stops the 3D map's.
    cancelActions: () => { if (tour2dRef.current) { setCard(null); unlight() } },
    // The question's context: the part whose card is open, and the whole map, which the 2D view shows at once.
    getSelection: () => (cardNowRef.current === null || fallbackIdRef.current === null ? [] : cardParts(mapDocRef.current as WorldDoc, fallbackIdRef.current)),
    cameraRegion: () => {
      const d = mapDocRef.current as WorldDoc
      return [...d.buildings.map((b) => b.id), ...d.externals.map((x) => x.id), ...d.edges.map((e) => e.id)]
    },
  }))
  /** The tour stop shown, the 2D map's or the 3D map's, as a screen reader hears it and the card steps it. */
  const shownStop: TourStop | null = flat
    ? (tour2d && { n: tour2d.i + 1, of: tour2d.stops.length, caption: tour2d.stops[tour2d.i].caption })
    : tourStop3d
  const cardTour: CardTour | undefined = flat && tour2d ? {
    n: tour2d.i + 1,
    of: tour2d.stops.length,
    ...(tour2d.title !== undefined ? { title: tour2d.title } : {}),
    onBack: () => showStop2d(tour2d.stops, tour2d.i - 1, tour2d.title),
    onNext: () => showStop2d(tour2d.stops, tour2d.i + 1, tour2d.title),
    onEnd: () => { setCard(null); unlight() },
  } : undefined

  // Saved views of this world.
  const projectKey = doc ? doc.projectKey : null
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])
  // A bookmark's restore flies to its part's card first, then takes the saved pose. Anything the user does in
  // between (a drag, a click, the wheel, a WASD/QE key, Esc) or a switch to another world moves this on, and a restore whose number
  // is no longer the latest leaves the camera where it is: the cut-short flight still resolves.
  const bookmarkSeqRef = useRef(0)
  const cancelBookmark = (): void => { bookmarkSeqRef.current++ }
  // Moved on as the new world renders (like docRef), so no restore lands between this render and its effects.
  const bookmarkWorldRef = useRef(projectKey)
  if (bookmarkWorldRef.current !== projectKey) {
    bookmarkWorldRef.current = projectKey
    cancelBookmark()
  }
  // WP5 fix I5: a world opened under a new key brings the views saved under its older keys (copied once, never moved).
  useEffect(() => { setBookmarks(projectKey === null ? [] : loadBookmarks(projectKey, docRef.current?.aliasKeys)) }, [projectKey])
  const onSaveBookmark = (name: string): void => {
    const v = viewer as WorldViewer // the save button is off without a viewer
    const cam = v.cameraState()
    if (!cam) return
    setBookmarks(saveBookmark((docRef.current as WorldDoc).projectKey, { name, camera: cam, selection: v.getSelection() }))
  }
  const onBookmark = (b: Bookmark): void => {
    if (!viewer) return
    const d = mapDocRef.current as WorldDoc
    // A part the world no longer has is skipped.
    const ids = b.selection.filter((id) => hasPart(d, id))
    armedRef.current = false
    const seq = ++bookmarkSeqRef.current
    // The card's own framing flight lands first, then the saved pose takes the camera from it, unless the user moved,
    // picked something else or switched worlds meanwhile.
    const still = (): boolean => seq === bookmarkSeqRef.current && viewer.getSelection()[0] === ids[0]
    if (ids.length > 0) void viewer.apply({ type: 'openCard', id: ids[0] }).then(() => { if (still()) void viewer.setCamera(b.camera, false) })
    else {
      viewer.resetView()
      void viewer.setCamera(b.camera, false)
    }
  }
  const onRemoveBookmark = (name: string): void => setBookmarks(removeBookmark((docRef.current as WorldDoc).projectKey, name))
  // Ruling 4 (ls11): a regrouped world that took parts away moves what still names them. The ids the ask box resolves
  // (askLink.currentId) learn the move as the pane renders the new world, so the answer's chips, rendered with it, name
  // and open the parts that took theirs over at once (an effect would run after that render, and a chip would show the
  // old id until something else rendered the pane again). The project's saved views select the part that took each one
  // over, rewritten where they are kept so a restore opens it; that writes storage and sets state, so it waits for the
  // effect below. Another project, or no world, starts the moves afresh. The ref is set before anything else is read,
  // so a second render of the same world (Strict Mode) changes nothing.
  const regroupFromRef = useRef<WorldDoc | null>(null)
  const regroupStepRef = useRef<{ projectKey: string; step: Map<string, string> } | null>(null)
  if (regroupFromRef.current !== doc) {
    const prev = regroupFromRef.current
    regroupFromRef.current = doc
    if (doc === null || prev === null || prev.projectKey !== doc.projectKey) regroupIdsRef.current = new Map()
    else if (regroupedDocsRef.current.has(doc)) {
      const step = regroupIdMap(prev, doc)
      if (step.size > 0) {
        regroupIdsRef.current = composeIdMaps(regroupIdsRef.current, step)
        regroupStepRef.current = { projectKey: doc.projectKey, step }
      }
    }
  }
  useEffect(() => {
    const moved = regroupStepRef.current
    regroupStepRef.current = null
    if (moved !== null) setBookmarks(renameBookmarkSelections(moved.projectKey, moved.step))
  }, [doc])
  const onMap2d = (on: boolean): void => {
    try { localStorage.setItem(MAP2D_KEY, on ? '1' : '0') } catch { /* not remembered */ }
    armedRef.current = false
    fallbackIdRef.current = null
    setCard(null)
    // A bookmark restore in flight is dropped too: the 2D map has no camera for its saved pose (T3).
    cancelBookmark()
    // A tour or a flight under way stops here: paused, it would otherwise caption over the 2D map (T3).
    viewer?.cancelActions()
    unlight()
    setMap2d(on)
  }

  // The switch shows the held 2D map as on: turned off, it picks the 3D map as the offer does (and ends a 2D tour).
  const onMap2dSwitch = (on: boolean): void => {
    onMap2d(on)
    if (held3d && !on) pick3d()
  }

  const onLayers = (patch: Partial<LayerState>): void => {
    setLayersState((l) => ({ ...l, ...patch }))
    viewer?.setLayers(patch)
  }
  const onTheme = (t: ThemeName | 'neon'): void => {
    const known = normalizeTheme(t) // a saved neon is Holotable now (D2); an unknown name changes nothing
    if (known === null) return
    setThemeState(known)
    viewer?.setTheme(known)
  }
  const onTour = (tour: Tour): void => {
    armedRef.current = false
    if (viewer && !shows2d) { void viewer.play([{ type: 'tour', steps: tour.steps }]); return }
    startTour2d(tour.steps, tour.title)
  }
  /**
   * A tour on the 2D map (A11Y Y2): there is no camera to fly, so the card shows one stop at a time with Back and Next,
   * its parts lit on the map, and the stop said to a screen reader. Its stops are those with a part on the map, as on
   * the 3D map; a tour with none shows nothing.
   */
  const startTour2d = (steps: Tour['steps'], title?: string): void => {
    const stops = steps.filter((st) => shownOn2d(mapDocRef.current as WorldDoc, st.ids).length > 0)
    if (stops.length > 0) showStop2d(stops, 0, title)
  }
  /** `title`: the tour's, which names the card's tour controls ("Tour: How a request flows"); an answer's tour has none. */
  const showStop2d = (stops: Tour['steps'], i: number, title?: string): void => {
    armedRef.current = false
    fallbackIdRef.current = null
    setTour2d({ stops, i, ...(title !== undefined ? { title } : {}) })
    setCard(`<p class="tour-caption">${escapeHtml(stops[i].caption)}</p>`)
    setLit2d(shownOn2d(mapDocRef.current as WorldDoc, stops[i].ids))
  }
  /** Lights parts on the 2D map, for an answer: a tour under way ends first, its card with it, as on the 3D map. */
  const light2d = (ids: string[]): void => {
    if (tour2dRef.current) setCard(null)
    setTour2d(null)
    setLit2d(shownOn2d(mapDocRef.current as WorldDoc, ids))
  }
  const resetView = (): void => {
    armedRef.current = true
    setCard(null)
    unlight()
    viewer?.resetView()
  }
  /** Open a part's card: through the viewer (it flies there), or straight from the doc in 2D. */
  const openPart = (id: string): void => {
    armedRef.current = false
    if (viewer && !shows2d) { void viewer.apply({ type: 'openCard', id }); return }
    const d = mapDocRef.current as WorldDoc
    fallbackIdRef.current = id
    setTour2d(null)
    unlight()
    if (findingId(id) !== null) setLit2d(shownOn2d(d, cardParts(d, id)))
    setCard(partCard(d, id))
  }
  /** A technology chip: the glossary card, and every building and line that uses it lit up. */
  const openTech = (techId: string): void => {
    armedRef.current = false
    const d = mapDocRef.current as WorldDoc
    if (viewer && !shows2d) {
      void viewer.apply({ type: 'openCard', id: 'tech:' + techId })
      void viewer.apply({ type: 'highlight', ids: usesTech(d, techId) })
      return
    }
    fallbackIdRef.current = null
    setTour2d(null)
    setLit2d(usesTech(d, techId))
    setCard(techCard(d, techId))
  }
  /** True while the world an annotation write started in is still the one open: its answer belongs to that world only. */
  const stillOn = (d: WorldDoc): (() => boolean) => {
    const at = rootRef.current
    return () => mountedRef.current && docRef.current?.projectKey === d.projectKey && rootRef.current === at
  }
  /**
   * An annotate main did not save. A refusal because a newer Termpolis saved the world since the pane opened it marks the
   * doc shown so, as one opened so is: its note stays up and its cards lose Confirm and Edit (WP3).
   */
  const refused = (d: WorldDoc, error: string, sentence: string): void => {
    if (error === savedByNewerNotice()) markReadOnly(d)
    setNotice(annotateFailed(error, sentence))
  }
  /** Confirm on an inferred claim: a person's verified copy is stored and the pane shows the doc that comes back. */
  const confirmClaim = (itemId: string, text: string): void => {
    // A claim that reads as service names is changed with the Edit button, never confirmed into a hidden note.
    if (isRuntimeText(text)) { setNotice('Use Edit on the Service names line to change them.'); return }
    const d = docRef.current as WorldDoc
    const still = stillOn(d)
    window.termpolis.worldAnnotate(d.projectKey, itemId, text)
      .then((res) => {
        if (!still()) return
        if (res.success) { if (res.data) setDoc(res.data) }
        else refused(d, res.error, CONFIRM_FAILED)
      })
      .catch((e: unknown) => { if (still()) { messageOf(e); setNotice(CONFIRM_FAILED) } })
  }
  /** The "Service names" editor saved: the names are stored as an annotation, and the pane shows the doc that comes back. */
  const saveRuntimeNames = (itemId: string, names: string[]): void => {
    const d = docRef.current as WorldDoc
    const still = stillOn(d)
    window.termpolis.worldAnnotate(d.projectKey, itemId, runtimeText(names))
      .then((res) => {
        if (!still()) return
        if (res.success) { if (res.data) setDoc(res.data) }
        else refused(d, res.error, NAMES_FAILED)
      })
      .catch((e: unknown) => { if (still()) { messageOf(e); setNotice(NAMES_FAILED) } })
  }
  /** Opens the 2D map's item an event came from; false when it came from none. */
  const openItem = (target: Element): boolean => {
    const item = target.closest('[data-kind][data-id]')
    if (!item) return false
    const kind = item.getAttribute('data-kind')
    if (kind === 'district') { armedRef.current = false; setCard(null); unlight(); return true }
    openPart(item.getAttribute('data-id') as string)
    return true
  }
  const onFallbackClick = (e: MouseEvent<HTMLDivElement>): void => { openItem(e.target as Element) }
  // Enter or Space on an item (each is a button, one Tab stop) opens it as a click does, once: the default is
  // prevented, so the button's own click does not follow, and Space does not scroll the list.
  const onFallbackKey = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if ((e.key === 'Enter' || e.key === ' ') && openItem(e.target as Element)) e.preventDefault()
  }
  /** Opens a world from the home, the switcher or Build it; `planned` turns the plan overlay on. */
  const openWorld = (t: OpenTarget, planned = t.kind === 'design'): void => {
    armedRef.current = false
    setConfirmRelayout(false)
    setBuilding(false)
    setNotice(null)
    // The root resolved for the world shown before must not load for this one meanwhile. The world already
    // open keeps its root: its folder and how it opens are unchanged, so the resolver would not run again.
    if (t.kind !== 'root' || t.root !== target || (t.follow === true) !== asProject) setResolvedRoot(null)
    if (planned) onLayers({ planned: true })
    open(t)
  }
  const onBuilt = (res: BuildItResult, agentId: string): void => {
    // The folder's world, with the design's plan over it, while the agent builds there.
    openWorld({ kind: 'root', root: res.root }, true)
    refresh()
    ;(buildIt as NonNullable<WorldViewProps['buildIt']>).launch(res, agentId)
  }
  const relayout = (): void => {
    // The root at click time: an answer for a project the pane has since left is dropped.
    const at = worldRoot as string
    const current = (): boolean => mountedRef.current && rootRef.current === at
    setConfirmRelayout(false)
    setBusy(true)
    setNotice(null)
    window.termpolis.worldRelayout(at)
      .then((res) => {
        if (!current()) return
        if (res.success) setDoc(res.data)
        else setNotice(res.error)
      })
      .catch((e: unknown) => { if (current()) { messageOf(e); setNotice(RELAYOUT_FAILED) } })
      .finally(() => { if (mountedRef.current) setBusy(false) })
  }

  useEffect(() => {
    if (!hadFocusRef.current) return
    const active = document.activeElement
    if (active === document.body) (dialogRef.current as HTMLDivElement).focus()
    else if (!(dialogRef.current as HTMLDivElement).contains(active)) hadFocusRef.current = false
  })

  escRef.current = () => {
    // A dialog open on the home takes the Esc and does its Cancel: never the pane's close or a camera reset.
    if (world.kind === 'home' && homeEscRef.current?.()) { armedRef.current = false; return }
    if (tokenOpen) { closeToken(); return }
    cancelBookmark()
    if (confirmRelayout) { setConfirmRelayout(false); return }
    if (removalShown) { answerRemoval(false); return }
    if (building) { setBuilding(false); return }
    if (exporting !== null) { setExporting(null); return }
    // The ask box first: an Esc that stops its speech or its question leaves the camera alone.
    if (askEscRef.current?.()) { armedRef.current = false; return }
    if (armedRef.current && card === null) { onClose(); return }
    resetView()
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const t = e.target as Node | null
      const inside = (dialogRef.current as HTMLDivElement).contains(t)
      if (!inside) return
      // An open toolbar popup shuts on Esc wherever the focus is in the pane, and only it: the map and the pane stay
      // as they are (WorldToolbar).
      if ((dialogRef.current as HTMLDivElement).querySelector('[data-world-own-esc]') !== null) return
      e.preventDefault()
      e.stopPropagation()
      escRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // The folder's name, never doc.projectKey: that is a sha1 slice of the path, not a name. A doc only
  // loads for a resolved root, and WorldDoc carries no root of its own to fall back on. A design is
  // named by its title in the recent worlds, and so is a cloned repository: its folder is named by a hash.
  // Main titles an export the same way (shared/world/worldTitle.ts), so the page and the pane never differ.
  const home = world.kind === 'home'
  // The notice slot sits in the free area: beside the legend and the open card, or above the ask bar below a card in a
  // narrow pane (noticeBox), in the slot's zoomed pixels. Centred in the pane until the stage is measured.
  const legendShown = webgl && !shows2d && doc !== null && !home && !legendAside
  const noticeSpot = noticeBox(stageSize[0] / scale, legendShown ? (legendOpen ? LEGEND_RESERVE : LEGEND_CHIP_RESERVE) : 0, card !== null, below / scale)
  const noticeAt: CSSProperties = noticeSpot === null
    ? { top: 12, left: '50%', maxWidth: 'calc(100% - 24px)' }
    : { left: noticeSpot.center, width: 'max-content', maxWidth: noticeSpot.width, ...(noticeSpot.top !== undefined ? { top: noticeSpot.top } : { bottom: noticeSpot.bottom }) }
  const projectName = worldTitle(entries, { root: worldRoot, designKey })
  // The lit parts drawn on the 2D map (its list and its picture), and the first lit item of the list scrolled into view.
  const fallbackRef = useRef<HTMLDivElement>(null)
  const fallbackHtml = flat && mapDoc ? renderFallback(mapDoc, projectName, { planned: layers.planned, proposal }, PALETTES[theme]) : null
  useEffect(() => {
    const on = new Set(lit2d)
    for (const el of Array.from(fallbackRef.current?.querySelectorAll('[data-id]') ?? [])) el.toggleAttribute('data-lit', on.has(el.getAttribute('data-id') as string))
  }, [lit2d, fallbackHtml])
  useEffect(() => {
    fallbackRef.current?.querySelector('button[data-lit]')?.scrollIntoView?.({ block: 'nearest' })
  }, [lit2d])
  const worldKey = worldRoot ?? designKey
  // The canvas's text alternative names the project shown.
  useEffect(() => { viewer?.setTitle(projectName) }, [viewer, projectName])
  /** The world as opened, before its folder resolves: a followed folder changes it on every cd. */
  const openedAs = designKey !== null ? `design ${designKey}` : `root ${target}`
  let empty: 'loading' | 'mapping' | 'error' | null = null
  // Stop mapping (WP4b F-R6): main stops the compile and saves nothing, and the person is back on the home, where the
  // folder they opened stays in the recent worlds. What the stopped run answers is dropped with the world it was for.
  const stopMapping = (at: string): void => {
    window.termpolis.worldCompileCancel(at).catch(() => undefined)
    goHome()
  }
  // Choose another folder (WP4b F-R9), on a folder with nothing to map: the home opens the picker as it mounts, so a
  // folder picked opens as from the home, and one refused is said there. Cancelled, the person is on the home.
  const pickOnHome = useRef(false)
  const chooseAnotherFolder = (): void => {
    pickOnHome.current = true
    goHome()
  }
  const recompileShown = recompileError !== null && recompileError.at === worldRoot ? recompileError : null
  if (home) empty = null
  else if (error !== null) empty = 'error'
  else if (!doc) empty = mapping ? 'mapping' : 'loading'

  /** The documentation's city picture (null: there is none; undefined: still being taken), and the frame that will take it. */
  const [picture, setPicture] = useState<string | null | undefined>(null)
  const pictureFrame = useRef(0)
  useEffect(() => () => cancelAnimationFrame(pictureFrame.current), [])
  // The documentation dialog closed, however it did: a picture still waited for is dropped, and the cloud is back on the map.
  useEffect(() => {
    if (exporting === 'document') return
    cancelAnimationFrame(pictureFrame.current)
    setPicturing(false)
  }, [exporting])
  // Another world (or the home): an open export dialog and the last toast belonged to the one before.
  useEffect(() => {
    setExporting(null)
    setSaved(null)
  }, [worldKey])
  // Another world, the home or the pane closing: the question before removing a district was the old design's, so it is
  // answered no and main drops the change it held (D3).
  useEffect(() => () => answerRemoval(false), [worldKey])
  /**
   * Opens an export dialog, at once: the documentation's takes its picture while it is up, as on a busy computer the
   * frame it needs can be seconds away. The documentation's picture is the city as drawn: WebGL clears the canvas once a frame
   * is on screen, so it is read inside the next frame, after the viewer's own draw (the viewer queues each frame at
   * the start of the one before, so its draw runs first). Without the 3D map (no WebGL, the 2D map, no canvas yet)
   * there is no picture.
   */
  /** Export or Build it is open: the toolbar's buttons for both are off, so a running export is never cut short. */
  const dialogOpen = building || exporting !== null
  /**
   * The question before a design change removes districts is on screen: it waits while another dialog of the pane is up,
   * and shows once that one closes, so two are never up together and an Esc on the other never answers it (DSN Round 1,
   * item 7). The re-layout question and the token dialog are a repository world's, never up on a design.
   */
  const removalShown = removing !== null && !dialogOpen
  /**
   * A dialog of the pane is up (Build it, Export, Documentation, the re-layout question, the token dialog): the pane
   * behind it is inert under a scrim, so a click on the map, the Ask box, the card or the toolbar does nothing, and two
   * of them are never up together (A11Y fix round 1, I1). The terminals beside the pane are left alone: the dialogs
   * are no aria-modal ones, which would hide them from VoiceOver too.
   */
  const paneModal = dialogOpen || confirmRelayout || removalShown || (repoUpdate !== null && tokenOpen)
  // With a dialog of the pane up, everything on the stage but the dialogs on it (the re-layout question, the token
  // dialog) is inert: the map, its 2D stand-in, the card, the notices and the Ask box (A11Y fix round 1, I1). Each child
  // is set apart, as the stage's children are the panels the map's labels keep clear of. React 18 does not pass
  // `inert` through, so it is set on the elements, after every render (a child may come or go with the dialog up).
  useLayoutEffect(() => {
    for (const el of Array.from((stageRef.current as HTMLDivElement).children) as HTMLElement[]) {
      const role = el.getAttribute('role')
      const off = paneModal && role !== 'dialog' && role !== 'alertdialog'
      if (el.inert !== off) el.inert = off
    }
  })
  /** Returns false when a dialog is already open: a palette ask then is dropped, not queued. */
  const openExport = (kind: ExportKind): boolean => {
    // The palette can still ask while a dialog is open: that ask is dropped, and the open dialog keeps going.
    if (paneModal) return false
    setExporting(kind)
    const canvas = flat ? null : hostRef.current?.querySelector('canvas') ?? null
    if (kind === 'world' || canvas === null) { setPicture(null); return true }
    setPicture(undefined)
    // The map draws only while something moves: a frame is asked for, so there is one to read.
    const take = (): void => {
      viewer?.requestFrame()
      pictureFrame.current = requestAnimationFrame(() => {
        let png: string | null = null
        try { png = canvas.toDataURL('image/png') } catch { /* The canvas refused: there is no picture. */ }
        setPicture(png)
        setPicturing(false)
      })
    }
    if (!loadedRef.current || cloudShown(loadedRef.current) === null) { take(); return true }
    // What was read of the cloud is never exported: the map is drawn without it first, and gets it back after the picture.
    setPicturing(true)
    const whenPlain = (): void => {
      // The 2D map took its place, or the map closed: there is no picture to wait for.
      if (!canvas.isConnected) { setPicturing(false); setPicture(null); return }
      const held = loadedRef.current
      if (held && cloudShown(held) === null && !viewer?.loading?.()) take()
      else pictureFrame.current = requestAnimationFrame(whenPlain)
    }
    pictureFrame.current = requestAnimationFrame(whenPlain)
    return true
  }
  // The palette's ask below runs it from an effect: through a ref, so the effect runs on the world's state only.
  const openExportRef = useRef(openExport)
  openExportRef.current = openExport
  useEffect(() => {
    if (pendingExport === null) return
    if (home) { setPendingExport(null); setNotice('Open a world to export it.'); return }
    // The world failed to load: the ask goes with it, so a world that loads later never pops a dialog unasked.
    if (error !== null) { setPendingExport(null); return }
    // The ask is for the world open when it was made: another world opened before it loaded drops it. Its key is
    // known once its folder resolves; until then it is told by the world as opened.
    const asked = askedOn.current ?? (askedOn.current = { world: openedAs, key: worldKey })
    if (asked.key === null) {
      if (openedAs !== asked.world) { setPendingExport(null); return }
      asked.key = worldKey
    } else if (worldKey !== null && worldKey !== asked.key) { setPendingExport(null); return }
    // A first map from the listing is not the world yet: the ask waits for the complete one (fix round 1, I1).
    if (!doc || doc.provisional === true || worldKey === null) return
    setPendingExport(null)
    // The palette has closed: take the focus, so Esc reaches the dialog. A dropped ask leaves the focus alone.
    if (openExportRef.current(pendingExport)) (dialogRef.current as HTMLDivElement).focus()
  }, [pendingExport, home, doc, worldKey, error, openedAs])
  const onSaved = (file: WorldSavedFile): void => {
    setNotice(null)
    setSaved(file)
  }
  return (
    <UiScaleContext.Provider value={scale}>
    <div
      ref={dialogRef}
      role="region"
      aria-label="Lumopolis"
      tabIndex={-1}
      data-testid="world-view"
      data-world-pane=""
      className="outline-none"
      style={worldPaneStyle(THEMES[theme].background, width, overlay)}
      onFocusCapture={() => { hadFocusRef.current = true }}
    >
      <WorldChromeStyle theme={theme} />
      <WorldToolbar
        projectName={projectName}
        layers={{ ...layers, proposal }}
        onLayers={onLayers}
        proposals={doc ? doc.layers.plan.map((p) => ({ id: p.id, title: p.title })) : []}
        onProposal={setProposalPick}
        theme={theme}
        onTheme={onTheme}
        tours={doc && !opening ? doc.tours : []}
        onTour={onTour}
        onResetView={resetView}
        handControl={hand.button}
        onRelayout={() => setConfirmRelayout(true)}
        relayoutDisabled={worldRoot === null || !doc || busy || dialogOpen}
        onClose={onClose}
        switcher={<WorldSwitcher entries={entries} onOpen={(t) => openWorld(t)} onHome={goHome} />}
        onExport={doc && doc.provisional !== true && worldKey !== null ? openExport : undefined}
        onBuildIt={designKey !== null && buildIt && doc ? () => setBuilding(true) : undefined}
        dialogOpen={dialogOpen}
        menuMaxHeight={stageSize[1] > 0 ? Math.floor(stageSize[1] / scale) - MENU_GAP_PX : undefined}
        inert={(home && homeDialog) || paneModal}
        bookmarks={bookmarks}
        onSaveBookmark={onSaveBookmark}
        onBookmark={onBookmark}
        onRemoveBookmark={onRemoveBookmark}
        bookmarkSaveDisabled={!viewer || !doc}
        bottlenecks={doc && !opening ? doc.bottlenecks : undefined}
        onBottleneck={(id) => openPart(BOTTLENECK_PREFIX + id)}
        bottlenecksOnMap={hints === true}
        onBottlenecksOnMap={viewer && !shows2d ? onHints : undefined}
        cloud={doc && worldRoot !== null && !opening ? (done) => <CloudPanel cloud={cloud} doc={doc} onOpen={(id) => { done(); openPart(id) }} /> : undefined}
        // While the graphics are away the switch shows the 2D map that is on show, and waits for them.
        map2d={shows2d || held3d}
        map2dDisabled={glPaused || upgrading}
        onMap2d={onMap2dSwitch}
        // OF-8: a held yes offers the 3D map in the toolbar, unless the 2D map was chosen (the switch is the way then).
        offer3d={held3d && doc && !map2d ? pick3d : undefined}
        offer3dDisabled={askBusy || tour2d !== null}
        // The Quality menu, where the map is drawn in 3D.
        quality={quality}
        onQuality={webgl ? onQuality : undefined}
        // Always folded below TOOLBAR_FOLD_PX; above it the toolbar folds itself where it would take too many rows.
        compact={width / scale < TOOLBAR_FOLD_PX}
        labelCost={labelling !== false && doc && doc.labelTokens !== undefined ? labelCostLine(doc.labelTokens) : undefined}
      />
      <div ref={stageRef} data-testid="world-stage" style={{ position: 'relative', flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
        {webgl && (
          <div
            ref={hostRef}
            data-testid="world-canvas-host"
            // The pane's ring inside its edge when the keyboard reaches the map (the stage clips anything outside) (A11Y Y6).
            data-world-ring="inset"
            // Its own stacking context beneath the panels: the label layer numbers each label's
            // z-index up from zero, which would otherwise draw names over the card and legend.
            // The theme's background (the renderer sets --world-bg) shows before the first frame paints (look spec §5.3).
            style={{ position: 'absolute', inset: 0, zIndex: 0, isolation: 'isolate', visibility: doc && !shows2d ? 'visible' : 'hidden', background: 'var(--world-bg, #010409)' }}
            onPointerDown={() => { armedRef.current = false; cancelBookmark() }}
            onWheel={cancelBookmark}
            // HOLD-B #92: the renderer's WASD/QE keys move the camera as a drag does, so they cut a restore short too.
            onKeyDown={(e) => { if (/^[wasdqe]$/i.test(e.key)) cancelBookmark() }}
          />
        )}
        {hand.overlay(handBottom, card !== null || (stageSize[1] > 0 && stageSize[1] - handBottom < HAND_PANEL_FULL_PX))}
        {rateLine !== null && doc && (
          <div
            data-testid="world-frame-rate"
            // A small corner readout over the canvas (look spec §6.1): it is for looking at, so screen readers skip it,
            // and it never takes a click from the map.
            aria-hidden="true"
            style={{ position: 'absolute', top: 6, left: 8, zIndex: 1, pointerEvents: 'none', font: '11px ui-monospace, Consolas, monospace', color: '#9ca3af', background: 'rgba(3, 5, 10, 0.6)', padding: '1px 6px', borderRadius: 3, ...zoom }}
          >
            {rateLine}
          </div>
        )}
        {opening && doc && empty === null && (
          <div
            data-testid="world-webgl-pending"
            role="status"
            style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', ...zoom }}
          >
            Opening Lumopolis…
          </div>
        )}
        {flat && doc && !opening && (
          <div
            data-testid="world-fallback"
            // Drawn at the pane's scale, wrapping long names, and ending above the ask bar laid over the
            // pane's foot, so no row sits under the suggestions or the box. Dark like the pane, so its scrollbar is too.
            ref={fallbackRef}
            // A lit part (a tour stop's, an answer's, a technology's uses) is drawn amber: a bar beside its list item
            // and an outline on the map's picture, in its own units (a building is 3 across) (A11Y Y2).
            className="overflow-auto p-6 text-sm [overflow-wrap:anywhere] [&_button[data-lit]]:shadow-[inset_3px_0_0_#fbbf24] [&_[data-lit]]:stroke-[#fbbf24] [&_rect[data-lit]]:[stroke-width:0.6] [&_polygon[data-lit]]:[stroke-width:0.6] [&_line[data-lit]]:[stroke-width:1.2] [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:font-semibold [&_button]:cursor-pointer [&_button]:text-left [&_button]:rounded-sm [&_ul]:pl-4 [&_p]:text-[#9ca3af]"
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: below / scale, colorScheme: 'dark', ...zoom }}
            onClick={onFallbackClick}
            onKeyDown={onFallbackKey}
            // renderFallback escapes every string from the doc. The plan shows as on the 3D map.
            dangerouslySetInnerHTML={{ __html: fallbackHtml as string }}
          />
        )}
        {designKey !== null && doc?.buildings.length === 0 && !opening && (
          <div className="absolute inset-0 grid place-items-center pointer-events-none text-sm text-[#cccccc]" style={{ zIndex: 1, ...zoom }}>
            <p>Describe what to build.</p>
          </div>
        )}
        {home && <WorldHome entries={entries} listError={listError} projectCwd={root} onOpen={(t) => openWorld(t)} onChanged={refresh} ticket={ticket} onDialog={setHomeDialog} escRef={homeEscRef} pickFolder={pickOnHome} />}
        {empty && (
          <WorldEmptyState
            mode={empty}
            progress={progress}
            error={error}
            onRetry={() => setAttempt((n) => n + 1)}
            {...(empty === 'mapping' && worldRoot !== null ? { onCancel: () => stopMapping(worldRoot) } : {})}
            onChooseFolder={chooseAnotherFolder}
            onHome={goHome}
          />
        )}
        {legendShown && mapDoc && <WorldLegend doc={mapDoc} processes={layers.processes} marks={viewer && !shows2d ? markLevels : undefined} open={legendOpen} bottom={below / scale} solid={solid} onToggle={() => setLegendChoice(!legendOpen)} />}
        {confirmRelayout && <RelayoutConfirm zoom={zoom} onCancel={() => setConfirmRelayout(false)} onConfirm={relayout} />}
        {removing !== null && removalShown && <RemoveDistrictConfirm zoom={zoom} removals={removing.removals} onCancel={() => answerRemoval(false)} onConfirm={() => answerRemoval(true)} />}
        {(repoUpdate || busy || notice || saved || recompileShown) && (
          <div style={{ position: 'absolute', ...noticeAt, transform: 'translateX(-50%)', zIndex: 4, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, ...zoom }}>
            {repoUpdate && (
              <SignInNeededNotice
                host={repoUpdate.host}
                helper={repoUpdate.helper}
                message={repoUpdate.message}
                notFound={repoUpdate.notFound}
                busy={repoBusy}
                {...(repoTry ? { trying: repoTry } : {})}
                error={tokenOpen ? null : repoError}
                inert={tokenOpen}
                onSignIn={signIn}
                onUseToken={() => { clearRepoError(); setTokenOpen(true) }}
                onDismiss={dismissRepoUpdate}
                {...(repoUpdate.reason ? { reason: repoUpdate.reason } : {})}
                stopping={repoStopping}
                onStop={stopRepoUpdate}
                onTryAgain={tryAgain}
              />
            )}
            {recompileShown && (
              <div
                role="alert"
                data-testid="world-recompile-error"
                className="text-xs px-2 py-1 rounded border border-[#3c3c3c] flex items-center gap-2 text-[#cccccc]"
                style={{ background: '#252526' }}
              >
                {/* M3: a call that threw adds no second "couldn't do that" after this line. */}
                <span>Lumopolis could not map this project.{recompileShown.message !== UI_FAILED && (
                  <> <span className="text-[#f48771] break-words">{recompileShown.message}</span></>
                )}</span>
                <button
                  type="button"
                  className="px-2 py-0.5 rounded bg-[#0078d4] hover:bg-[#106ebe] text-white"
                  onClick={() => recompile(recompileShown.at)}
                >Try again</button>
              </div>
            )}
            {(busy || notice || saved) && (
              <div
                role="status"
                data-testid="world-notice"
                className="text-xs px-2 py-1 rounded border border-[#3c3c3c]"
                style={{ background: '#252526' }}
              >
                {busy ? 'Re-laying out…' : notice ?? <ExportToast file={saved as WorldSavedFile} onDismiss={() => setSaved(null)} />}
              </div>
            )}
          </div>
        )}
        {repoUpdate && tokenOpen && (
          <RepoAccessDialog host={repoUpdate.host} busy={repoBusy} error={repoError} onSubmit={useToken} onCancel={closeToken} />
        )}
        {/* The tour stop shown, said once as it shows ("Stop 1 of 3: ..."); the card's body is quiet meanwhile (T5). */}
        <p role="status" className="sr-only" data-testid="world-tour-said">{shownStop ? tourStopText(shownStop) : ''}</p>
        {card !== null && <WorldCard boxRef={cardRef} html={card} clickThrough={clickThrough} maxHeight={cardCap} onNeed={setCardNeed} solid={solid} quiet={shownStop !== null} {...(cardTour ? { tour: cardTour } : {})} onClose={() => { setCard(null); unlight(); setEvidence(null); viewer?.resetView() }} onOpen={openPart} onTech={openTech} onConfirm={confirmClaim} onRuntimeNames={saveRuntimeNames} onEvidence={setEvidence} />}
        {card !== null && evidence !== null && (
          <div style={{ position: 'absolute', bottom: 12, left: 12, zIndex: 4, maxWidth: 'min(360px, calc(100% - 24px))', ...zoom }} className="rounded border border-[#3c3c3c] bg-[#252526] px-2 py-1">
            <EvidenceView evidence={evidence} onClose={() => setEvidence(null)} />
          </div>
        )}
        {askSlot && !home && (
          <div ref={askRef} style={{ position: 'absolute', bottom: ASK_BOTTOM_PX, left: '50%', transform: 'translateX(-50%)', width: ASK_SLOT_WIDTH, maxHeight: ASK_SLOT_MAX_HEIGHT, overflowY: 'auto', zIndex: 3, ...zoom }} data-testid="world-ask-slot">
            {askSlot(opening ? null : flat ? (doc ? map2dPlayer : null) : viewer, doc, worldKey, askLink, proposal)}
          </div>
        )}
      </div>
      {building && designKey !== null && buildIt && (
        <BuildItDialog
          designKey={designKey}
          title={projectName}
          agents={buildIt.agents}
          defaultAgent={buildIt.defaultAgent}
          onBuilt={onBuilt}
          onClose={() => setBuilding(false)}
        />
      )}
      {paneModal && <div data-testid="world-pane-scrim" aria-hidden="true" className="absolute inset-0 bg-black/50" style={{ zIndex: 9 }} />}
      {exporting === 'world' && (
        <ExportDialog root={worldRoot ?? undefined} designKey={designKey ?? undefined} mapRun={mapRun} describeOn={labelling} onSaved={onSaved} onClose={() => setExporting(null)} />
      )}
      {exporting === 'document' && (
        <DocumentDialog
          root={worldRoot ?? undefined}
          designKey={designKey ?? undefined}
          projectName={projectName}
          picture={picture}
          onSaved={onSaved}
          onClose={() => setExporting(null)}
        />
      )}
    </div>
    </UiScaleContext.Provider>
  )
}
