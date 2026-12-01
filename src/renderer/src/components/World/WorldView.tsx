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
// Runs (FLAKES): the pane follows only the runs it waits on (waitsRef), and a first map another run drew is that run's
// (mapRunRef). Accepted limits, by design: Try again while main still shows another run's first map opens on that map and
// follows that run (the reopen rule, FR4-1, FR5-1), so a run that never ends keeps such a pane on its map; a first map main
// handed to another run of the project (it draws one per project) goes only with that run's own messages, or with Try
// again; and worldAttach follows the project's newest run, which may not be the one that drew the map.
// Every answer of worldGet goes through one gate (replyGate.ts, FLAKES R10): the opening fetch, a push's fetch, Ask's
// complete-world fetch, a reply held while an answer plays, and a call that rejected. Each is numbered on one counter as it
// is sent and carries the visit it was sent for, so a reply of another visit, or one sent before the newest the pane
// applied, is dropped; a first map names the run that holds it (mapRun, from main), so one of a run whose end the pane
// heard counts as no map; a full world shown is replaced only by a newer full world; and a failure said is taken off only
// by a reply sent after it. The rules and their invariants are stated in replyGate.ts, and every order of those replies is
// enumerated against them (replyGate.test.ts, WorldViewOrdering.test.tsx). The runs heard ending are kept only while a
// request sent before the end is out (EndedRuns), so the record never grows with the runs of the project.
// By design, the pane's own compile and re-layout answers, and Ask's answer world, do not pass the gate (N-4): each is the
// answer to what the pane itself asked, newer than any reply sent before it, and it is never late for another visit (the
// opening effect's `live`, and the root check, drop it first). A failure of the pane's own compile is said at the newest
// number sent, so only a reply sent after it takes it off.
//
// E2E only (TERMPOLIS_TEST_WORLD_PROBE): window.__termpolis_world, a read-only probe of the map
// (a part's place on screen, what is drawn), so a spec can click a building and see a layer change
// without guessing at the 3D scene. Off in every normal run.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react'
import type { BuildItResult, Evidence, Tour, WorldAction, WorldDoc, WorldReply, WorldSavedFile } from '../../../../shared/world/types'
import { formatTokens } from '../../../../shared/world/tokens'
import { sameParts } from '../../../../shared/world/diff'
import { worldTitle } from '../../../../shared/world/worldTitle'
import { isRuntimeText, runtimeText } from '../../../../shared/world/runtimeNames'
import { buildingCard, createWorldViewer, DEFAULT_LAYERS, edgeCard, escapeHtml, hasWebGL, loadBookmarks, removeBookmark, renderFallback, saveBookmark, techCard, THEMES, usesTech } from '../../world/engine'
import type { Bookmark, CameraState, LayerState, ThemeName, WorldDrawn, WorldQuality, WorldViewer, WorldViewerOptions } from '../../world/engine'
import { exposesWorldProbe } from '../../lib/testAgents'
import { TOOLBAR_FOLD_PX, WorldToolbar } from './WorldToolbar'
import { WorldCard } from './WorldCard'
import { EvidenceView } from './EvidenceView'
import { WorldEmptyState } from './WorldEmptyState'
import { focusTerminal } from '../../lib/accountMenu'
import { useTerminalStore } from '../../store/terminalStore'
import { useOpenWorld, type WorldRequest } from './useOpenWorld'
import { WorldHome } from './WorldHome'
import { EndedRuns, judge, type GateState, type Reply, type Verdict } from './replyGate'
import { SignInNeededNotice } from './SignInNeededNotice'
import { RepoAccessDialog } from './RepoAccessDialog'
import { WorldSwitcher } from './WorldSwitcher'
import { BuildItDialog } from './BuildItDialog'
import { RelayoutConfirm } from './RelayoutConfirm'
import { ExportDialog, ExportToast } from './ExportDialog'
import { DocumentDialog } from './DocumentDialog'
import type { ExportKind } from './ExportMenu'
import { LEGEND_CHIP_RESERVE, LEGEND_RESERVE, legendDefaultOpen, legendReserveFrom, legendReserveScaled, WorldLegend } from './WorldLegend'
import { ASK_BOTTOM_PX, ASK_SLOT_MAX_HEIGHT, ASK_SLOT_WIDTH, askReserve, cardMaxHeight, cardMeetsLegend, cardReserve, noticeBox, UiScaleContext, useUiScale, worldPaneStyle } from './worldPane'
import type { WorldPaneOverlay } from './worldPane'
import { rightInset } from '../../world/engine/viewMath'
import { tourStopText, type TourStop } from '../../world/engine/cards'
import type { AskPlayer } from './useWorldAsk'
import type { CardTour } from './WorldCard'
import type { BuildAgent } from './BuildItDialog'
import { CONFIRM_FAILED, NAMES_FAILED, RELAYOUT_FAILED, UI_FAILED, type OpenTarget } from './worldTargets'
import { FRAME_RATE_EVENT, WORLD_OPENED_EVENT } from './worldOpen'
import { filesNotice, nextFilesNotice, savedByNewerNotice } from './worldNotes'
import { nextAsk } from './askNumber'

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
}

/** The e2e probe on window.__termpolis_world. */
export interface WorldProbe {
  screenPoint(id: string): { x: number; y: number } | null
  linePoints(id: string): Array<{ x: number; y: number }>
  pickAt(x: number, y: number): { kind: 'node' | 'edge' | 'district'; id: string } | null
  drawn(): WorldDrawn
  cameraState(): CameraState | null
  /** Where the loaded world lays out building `id` (x, y, z), or null. */
  position(id: string): number[] | null
  /** The files building `id` holds in the loaded world, or null when it holds none or is no building. */
  members(id: string): string[] | null
  /** Runs one world action (focus, tour step...) as the agent would. */
  apply(a: WorldAction): Promise<void>
}

/** The e2e harness's frame-time window on window.__worldPerf (look spec §6.1): the counted frames between begin() and end(). */
export interface WorldPerfProbe {
  begin(): void
  end(): ReturnType<WorldViewer['perfEnd']>
}

/** How often the frame-rate readout reads the viewer's frame times. */
const FRAME_RATE_EVERY_MS = 500
/** The frame-rate readout (look spec §6.1): fps from the median frame, the p95 frame in ms, and the tier. PENDING SIGN-OFF (look A1): the line's format. */
const frameRateLine = (p: WorldDrawn['perf']): string =>
  p.frames === 0 ? `-- fps · -- ms · ${p.tier}` : `${Math.round(1000 / p.p50)} fps · ${p.p95.toFixed(1)} ms · ${p.tier}`

/**
 * Test only, under the e2e harness's worldProbe flag: the viewer's staged first-frame slowdown
 * (window.__worldFirstFrameSlowdown, read when the first frame is drawn) and the tier an Auto map starts at
 * (window.__worldStartTier, read when the viewer is made; anything but a tier's name is ignored).
 */
const probeOptions = (): Pick<WorldViewerOptions, 'firstFrameSlowdown' | 'startTier'> => {
  const w = window as unknown as { __worldFirstFrameSlowdown?: unknown; __worldStartTier?: unknown }
  const start = w.__worldStartTier
  return {
    firstFrameSlowdown: () => Number(w.__worldFirstFrameSlowdown) || 1,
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
  tokens > 0 ? `Describing parts: ${formatTokens(tokens)} on the last update` : 'Describing parts: cached, no tokens'

/** True while the 2D map is chosen (kept between sessions). */
const MAP2D_KEY = 'termpolis.world.map2d'
const readMap2d = (): boolean => {
  try { return localStorage.getItem(MAP2D_KEY) === '1' } catch { return false }
}
/** The run of main that holds a first map (`mapRun`); a complete world names none. */
const runOf = (d: WorldDoc): number | undefined => (d as WorldReply).mapRun
const hasPart = (d: WorldDoc, id: string): boolean =>
  d.buildings.some((b) => b.id === id) || d.externals.some((x) => x.id === id) || d.edges.some((e) => e.id === id) || d.districts.some((x) => x.id === id)

const partCard = (d: WorldDoc, id: string): string | null => buildingCard(d, id) || edgeCard(d, id) || null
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

export function WorldView({ root, onClose, askSlot, buildIt, width = DEFAULT_WIDTH, overlay = null, request, exportRequest }: WorldViewProps): JSX.Element {
  const { world, open, goHome, entries, listError, refresh, ticket, repoUpdate, repoBusy, repoTry, repoStopping, repoError, repoChanged, signIn, useToken, tryAgain, stopRepoUpdate, dismissRepoUpdate, clearRepoError } = useOpenWorld(root, request)
  const [tokenOpen, setTokenOpen] = useState(false)
  // The token dialog closed while its token is tried stops that try, as on the home (WP4b F-R6).
  const closeToken = (): void => {
    if (repoBusy) stopRepoUpdate()
    setTokenOpen(false)
  }
  useEffect(() => { if (!repoUpdate) setTokenOpen(false) }, [repoUpdate])
  const [webglFound, setWebglFound] = useState(() => hasWebGL())
  /** The graphics were lost twice while open: the 2D map shows from then on. */
  const [glGone, setGlGone] = useState(false)
  const webgl = webglFound && !glGone
  /** The 3D map is drawn in software (WorldDrawn.software): the card and the legend over it are opaque, not blurred glass. */
  const [software, setSoftware] = useState(false)
  // With no WebGL at all (a blocklisted GPU, hardware acceleration off) the page is composited in software too, so the
  // card over the 2D map is opaque as well. A GPU user who picks the 2D map keeps the glass.
  const solid = software || !webgl
  // WebGL missing at the start (a GPU blocked for a while, a driver update) is looked for again when the window comes
  // back to the front, so the 3D map appears without reopening the pane. Only while it is missing: a live map's own
  // context is never crowded by a test context, and a map that loses its graphics says so itself (onGraphics).
  useEffect(() => {
    if (webglFound || glGone) return
    const recheck = (): void => { if (document.visibilityState !== 'hidden' && hasWebGL()) setWebglFound(true) }
    window.addEventListener('focus', recheck)
    document.addEventListener('visibilitychange', recheck)
    return () => {
      window.removeEventListener('focus', recheck)
      document.removeEventListener('visibilitychange', recheck)
    }
  }, [webglFound, glGone])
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
  /** The 2D map shows in place of a live 3D map: the switch is on, or its graphics are lost for now. */
  const shows2d = map2d || glPaused
  /** The flat map shows: no WebGL, or the 2D map in place of the 3D one. */
  const flat = !webgl || shows2d
  const [viewer, setViewer] = useState<WorldViewer | null>(null)
  const [resolvedRoot, setResolvedRoot] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [doc, setDoc] = useState<WorldDoc | null>(null)
  const [mapping, setMapping] = useState(false)
  const [progress, setProgress] = useState<{ stage: string; pct: number } | null>(null)
  const [error, setErrorState] = useState<string | null>(null)
  /** The error said, at once: the reply gate decides on it before React commits (FLAKES R10). */
  const errorRef = useRef<string | null>(null)
  /**
   * The error said is the failure of a run the pane follows (its banner), which stands: only a reply sent after it that
   * supersedes it takes it off (FLAKES R11, F11-1, replyGate.ts). Its words name that run, never the world shown.
   */
  const standsRef = useRef(false)
  const [stands, setStands] = useState(false)
  const setError = (e: string | null, followed = false): void => {
    errorRef.current = e
    standsRef.current = e !== null && followed
    setErrorState(e)
    setStands(standsRef.current)
  }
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
  const [theme, setThemeState] = useState<ThemeName>('neon')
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
      })
      ?.catch(() => undefined)
    return () => { live = false }
  }, [doc])
  useEffect(() => {
    const onRate = (e: Event): void => setFrameRate((e as CustomEvent<unknown>).detail === true)
    window.addEventListener(FRAME_RATE_EVENT, onRate)
    return () => window.removeEventListener(FRAME_RATE_EVENT, onRate)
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
  /** The doc shown, set by put alone, at once (F9-2): never from the render, which may lag a doc put since. */
  const docRef = useRef<WorldDoc | null>(null)
  const viewerRef = useRef<WorldViewer | null>(null)
  viewerRef.current = viewer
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
  // The ask box's side: its Esc handler, whether it is answering, and a world held back meanwhile.
  const askEscRef = useRef<(() => boolean) | null>(null)
  const askBusyRef = useRef(false)
  /** The reply held while an answer plays: let go, it is judged again as the reply it was (FLAKES R10, lead note 4). */
  const heldRef = useRef<Reply | null>(null)
  /** The doc a status-only push brought (CI's late answer, WP4b fix round 1, M6): the viewer restyles it in place. */
  const statusOnlyRef = useRef<WorldDoc | null>(null)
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
  /**
   * The runs this pane waits on, oldest first, and the one whose progress the bar shows (FR3-1): `a<n>` for a compile it
   * asked for under its number n, `r<id>` for a run of its project that was going when it opened (main's id for it,
   * FLAKES R4, FR4-1). A run's progress and messages are the pane's only while it waits on that run, and an older run
   * never takes the bar back from a newer one that reported. While it waits on any, nothing no run claims moves the bar.
   */
  const waitsRef = useRef<string[]>([])
  const shownRef = useRef<string | null>(null)
  /** The run whose first map the pane shows while it maps with a run of its own, which main then draws none for (FR5-1). */
  const mapRunRef = useRef<number | null>(null)
  /**
   * Runs of the world shown whose end the pane heard (main said it is over, or pushed its failure). An end is kept while a
   * worldGet or an attach sent before it is out, the only requests that may still name that run, and the next world starts
   * with none (FLAKES R10, from R9's F9-4). An attach main answers with one of them is no run to wait on, as nothing would
   * ever settle it (F8-5); a first map fetched for one of them is that dead run's (F9-1).
   */
  const endedRef = useRef(new EndedRuns())
  /**
   * The pane's one counter: every worldGet and attach takes its number as it is sent (FLAKES R10). The newest number whose
   * reply the pane applied is the watermark (appliedSeqRef), and failSeqRef is the number a failure said was recorded at.
   */
  const fetchSeqRef = useRef(0)
  const appliedSeqRef = useRef(0)
  const failSeqRef = useRef(0)
  /** The newest reply that supersedes (its run's world or failure, shown or not): standing failures before it are over. */
  const ownSeqRef = useRef(0)
  const take = (): number => ++fetchSeqRef.current
  /** The pane's own first compile of the world (`a<n>`), which mapping shows: it counts as a wait only while waitsRef holds it. */
  const mapAskRef = useRef('')
  /**
   * Every doc the pane shows goes through here. docRef is set at once, not at the next render, so an answer applied right
   * after another (both queued before React commits) decides on it (F9-2); and a doc that is no first map is no run's, so
   * a stale owner never outlives the map it owned (F9-3).
   */
  const put = (d: WorldDoc | null): void => {
    docRef.current = d
    if (d?.provisional !== true) mapRunRef.current = null
    setDoc(d)
  }
  /** What of the pane the reply gate decides on, read from the refs at once. */
  const gateState = (): GateState => ({
    gen: runGenRef.current,
    root: rootRef.current,
    applied: appliedSeqRef.current,
    shown: docRef.current as WorldReply | null,
    taken: mapRunRef.current,
    error: errorRef.current,
    failSeq: failSeqRef.current,
    stands: standsRef.current,
    ownSeq: ownSeqRef.current,
    busy: askBusyRef.current,
    held: heldRef.current,
    waiting: waitsRef.current.length > 0,
    mapping: mapAskRef.current !== '' && waitsRef.current.includes(mapAskRef.current),
    ended: (run) => endedRef.current.has(run),
  })
  /** A verdict applied to the pane: the same steps as the gate's `next`, on the refs. */
  const apply = (v: Verdict, r: Reply): void => {
    if (v.drop) return
    appliedSeqRef.current = Math.max(appliedSeqRef.current, v.advance)
    if (v.hold !== undefined) heldRef.current = v.hold
    if (v.failSeq !== undefined) failSeqRef.current = v.failSeq
    if (v.ownSeq !== undefined) ownSeqRef.current = Math.max(ownSeqRef.current, v.ownSeq)
    if (v.error !== undefined) setError(v.error, v.stands === true)
    if (v.stopMapping === true) setMapping(false)
    if (v.put === undefined) return
    // A status-only world restyles the one shown in place (M6); one held and let go loads as an ordinary world.
    if (v.put !== null && r.statusOnly && r.source !== 'held') statusOnlyRef.current = v.put
    put(v.put)
    if (v.put?.provisional === true && v.taken !== undefined) mapRunRef.current = v.taken
  }
  /** A reply judged and applied. */
  const pass = (r: Reply): Verdict => {
    const v = judge(gateState(), r)
    apply(v, r)
    return v
  }
  /** A reply of the pane's: what it carries beside its source and answer. */
  const plain = { from: null, own: false, adopted: false, banner: false, statusOnly: false }
  const askFor = (): number => {
    const ask = nextAsk()
    waitsRef.current.push(`a${ask}`)
    return ask
  }
  /** The run the pane waits on that a message of main's is from, or null when it waits on none of them. */
  const waitOf = (e: { ask?: number; run?: number }): string | null => {
    const waits = waitsRef.current
    if (e.ask !== undefined && waits.includes(`a${e.ask}`)) return `a${e.ask}`
    if (e.run !== undefined && waits.includes(`r${e.run}`)) return `r${e.run}`
    return null
  }
  /** A run the pane waited on is over: true when the bar showed it (or nothing), so the bar may clear. */
  const settleWait = (wait: string): boolean => {
    waitsRef.current = waitsRef.current.filter((w) => w !== wait)
    const shown = shownRef.current
    if (shown !== null && shown !== wait) return false
    shownRef.current = null
    return true
  }
  const settleAsk = (ask: number): boolean => settleWait(`a${ask}`)
  const [askLink] = useState<WorldAskLink>(() => ({
    onEscape: (fn) => { askEscRef.current = fn },
    setBusy: (b) => {
      askBusyRef.current = b
      const held = heldRef.current
      if (b || held === null) return
      heldRef.current = null
      if (!mountedRef.current) return
      // Let go, it is judged again as the reply it was: of an older visit, or older than a reply the pane applied since, it
      // is dropped, and it takes off only a failure said before it was sent (FLAKES R10, lead note 4).
      pass({ ...held, source: 'held' })
    },
    setDoc: (d) => {
      if (!mountedRef.current) return
      // The world the answer brought (a full one: answers change saved worlds) is no other run's first map (FLAKES R8, N2):
      // put says so. It is the person's own: every failure heard before it is over (FLAKES R11, F11-1).
      ownSeqRef.current = fetchSeqRef.current
      setError(null)
      put(d)
    },
    whenComplete: async () => {
      if (docRef.current?.provisional !== true) return true
      const at = rootRef.current as string
      const gen = runGenRef.current
      // False once the pane closed, or another world or another visit of it opened (rootRef is set as the pane renders,
      // before the box's own effects run): the answer is then not for what the pane shows (fix round 3, N4 and N5; FLAKES
      // R10, a Try again since).
      const stillHere = (): boolean => mountedRef.current && rootRef.current === at && runGenRef.current === gen
      const ended = endedRef.current
      const seq = take()
      ended.send(seq)
      const res = await window.termpolis.worldGet(at).catch(() => null)
      if (!stillHere()) { ended.settle(seq); return false }
      // No complete world to be had (the run failed meanwhile, or worldGet itself failed), or a reply older than what the
      // pane shows: the tour then plays on the first map the person is looking at rather than not at all. That is by
      // design, not a bug (fix round 3, N6; FLAKES R10, the gate).
      const reply: Reply = { source: 'complete', gen, root: at, seq, got: res?.success === true ? res.data : null, ...plain }
      const v = judge(gateState(), reply)
      ended.settle(seq)
      if (v.drop || v.put === undefined) return true
      const shown = new Promise<void>((resolve) => { completeWaitersRef.current.push(resolve) })
      apply(v, reply)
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
    heldRef.current = null
    put(null)
    endedRef.current = new EndedRuns()
    failSeqRef.current = 0
    ownSeqRef.current = 0
    mapAskRef.current = ''
    setProposalPick(undefined)
    setError(null)
    setMapping(false)
    setProgress(null)
    setCard(null)
    let live = true
    const api = window.termpolis
    if (designKey !== null) {
      api.worldDesignGet(designKey).then(
        (res) => {
          if (!live) return
          if (res.success) put(res.data)
          else setError(res.error)
        },
        (e: unknown) => { if (live) setError(messageOf(e)) },
      )
      return () => { live = false }
    }
    if (worldRoot === null) return
    const at = worldRoot
    // A run of the project going as the pane opens on its world (its first map, another pane's re-layout): the pane
    // shows its progress until main says it is over (FR4-1, Opus L3). An attach answered with a run the pane heard end is
    // no run to wait on (F8-5).
    const attach = (): void => {
      const ended = endedRef.current
      const seq = take()
      ended.send(seq)
      api.worldAttach(at).then(
        (r) => {
          const dead = r.success && r.data !== null && ended.has(r.data)
          ended.settle(seq)
          if (!live || !r.success || r.data === null || dead) return
          waitsRef.current.push(`r${r.data}`)
        },
        () => { ended.settle(seq) },
      )
    }
    // The pane's own failure, said over what it shows at the newest number sent, so only a reply sent after it takes it off.
    // A first map the pane took from another run is that run's: it goes only with that run's failure (FLAKES R7, FR6-1),
    // the failure said over it at once with its Try again, and the pane follows the project's run on, so that run's
    // progress, world or failure still reach it (FLAKES R8, F8-2). A full world shown meanwhile (a watcher's) stays, the
    // failure said over it (F9-2); a first map drawn while the compile ran goes with it, never shown for good.
    const ownFailed = (message: string): void => {
      failSeqRef.current = fetchSeqRef.current
      // The pane's own run's result, newer than every failure heard before it: none of those is said after it (F11-1).
      ownSeqRef.current = fetchSeqRef.current
      if (mapRunRef.current !== null) { setError(message); attach(); return }
      if (docRef.current?.provisional === true) put(null)
      setError(message)
    }
    // A throw while the pane handles its compile's answer (a fault of the pane's or its bridge's, not the compile failing)
    // is logged once and said as the pane's own failure, with its Try again; never over a full world on screen (the one
    // the answer put before the throw, or a watcher's), which stays with nothing said over it. It is no unhandled rejection
    // nor a pane left with nothing said (FLAKES R10, lead). Apart from the compile's own rejection (N-4).
    const ownThrew = (e: unknown): void => {
      const message = messageOf(e)
      const shown = docRef.current
      if (shown !== null && shown.provisional !== true) return
      ownFailed(message)
    }
    // No world, nor a live run's first map: the pane maps the project with a compile of its own. Its answer is the pane's
    // own and does not pass the gate (N-4); its rejection is its own failure, never the opening's.
    const mapIt = (): void => {
      setMapping(true)
      const mine = askFor()
      mapAskRef.current = `a${mine}`
      const over = (): boolean => {
        const shown = settleAsk(mine)
        if (!live) return false
        setMapping(false)
        // The compile is over, whatever it ended with: its last progress is not a run still going (unless the bar shows
        // another run the pane still waits on).
        if (shown) setProgress(null)
        return true
      }
      api.worldCompile(at, mine).then(
        (c) => {
          if (!over()) return
          try {
            if (!c.success) { ownFailed(c.error); return }
            put(c.data)
            // The terminal's project was just mapped: it joins the recent worlds now, not only when it is
            // mapped from the home. A folder main refuses (not a project) stays off the list, silently.
            if (asProjectRef.current) api.worldMapProject(at).then((r) => { if (r.success) refresh() }, () => undefined)
          } catch (e) { ownThrew(e) }
        },
        (e: unknown) => { if (over()) ownFailed(messageOf(e)) },
      )
    }
    // The opening fetch passes the gate like any reply (FLAKES R10): sent before a reply the pane applied, it is older than
    // what the pane shows, its failure and its null alike, but for a saved world over a live run's first map (F9-3). Answered
    // with no world (nor a live run's map), the pane maps the project; otherwise it follows the project's run going.
    const gen = runGenRef.current
    const ended = endedRef.current
    const opened = take()
    ended.send(opened)
    const answered = (got: WorldReply | null, failed?: string): void => {
      if (!live) { ended.settle(opened); return }
      const v = pass({ source: 'opening', gen, root: at, seq: opened, got, ...(failed !== undefined ? { failed } : {}), ...plain })
      ended.settle(opened)
      if (!v.drop && v.compile === true) { mapIt(); return }
      if (failed === undefined) attach()
    }
    api.worldGet(at).then(
      (res) => { if (res.success) answered(res.data); else answered(null, res.error) },
      (e: unknown) => { answered(null, messageOf(e)) },
    )
    return () => {
      live = false
      // Every run the pane waited on was this world's (its first mapping, the run it attached to, a recompile or a
      // re-layout): the next world waits on none of them, so a late answer of one finds nothing to settle and never keeps
      // the next world's progress off its bar (FLAKES R6, FR5-2).
      waitsRef.current = []
      // ...nor is the run the bar showed one of the next world's: a stale one would keep a run's end from clearing its
      // bar (FLAKES R7, FR6-3).
      shownRef.current = null
    }
  }, [worldRoot, designKey, attempt, refresh])

  // A repository update that brought new files down: map the world again. The compile saves it and main
  // pushes it through the listener below, so the new map arrives like any other change.
  // A recompile that fails says so over the saved map, which stays up, and Try again maps the folder again.
  const [recompileError, setRecompileError] = useState<{ at: string; message: string } | null>(null)
  const recompile = (at: string): void => {
    setRecompileError(null)
    // A recompile that fails pushes no world: its last progress must not read as a run still going. A world
    // opened meanwhile has its own runs, so only this folder's progress is cleared, and only it hears the failure.
    const ask = askFor()
    const settled = (): boolean => {
      const shown = settleAsk(ask)
      if (!mountedRef.current || rootRef.current !== at) return false
      if (shown) setProgress(null)
      return true
    }
    window.termpolis.worldCompile(at, ask).then(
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
      if (!mine(e)) return
      if (e.done === true) {
        // A run the pane opened on is over (FR4-1): its bar goes with it, unless the bar shows a newer run.
        const wait = `r${e.run}`
        // Main says a run is over only with its number (progressPace's end): no done comes without one.
        endedRef.current.end(e.run as number)
        if (waitsRef.current.includes(wait) && settleWait(wait)) setProgress(null)
        return
      }
      const wait = waitOf(e)
      if (wait !== null) {
        // A run the pane waits on, and no older than the one the bar shows (FR3-1).
        const waits = waitsRef.current
        const shown = shownRef.current === null ? -1 : waits.indexOf(shownRef.current)
        if (waits.indexOf(wait) < shown) return
        shownRef.current = wait
      } else if (e.ask !== undefined || e.run !== undefined || waitsRef.current.length > 0) {
        // A run someone else waits on (another pane or window, a clone), or progress no run claims while the pane waits
        // on a run (FR4-1).
        return
      }
      setProgress({ stage: e.stage, pct: e.pct })
    })
    const offUpdated = window.termpolis.onWorldUpdated((e) => {
      const at = rootRef.current
      if (!mine(e) || at === null) return
      // While the pane waits on a run, another run's world, first map or failure never touches it, nor does a failure
      // no run claims (FR4-1); a world saved with no run (a watcher's) still loads. The bar is the run's: its end clears it.
      const waiting = waitsRef.current.length > 0
      const followed = waitOf(e)
      const own = followed !== null
      // The run that drew the first map ended without a world (it failed, or the world process stopped).
      const failed = typeof e.error === 'string' ? e.error : null
      const from = e.run ?? null
      const ended = endedRef.current
      // Main draws one first map per project, so a pane that maps with a run of its own may get none from it: one reopened
      // while the run of the pane closed before it lists the files (FLAKES R6, FR5-1). While the pane shows no map, or
      // another run's first map, a run it does not wait on that pushes a world or a first map is fetched and shown (never
      // its progress), and only that run's failure takes its map off again.
      const shownNow = docRef.current
      const adopted = waiting && !own && from !== null
        && (shownNow === null || (shownNow.provisional === true && mapRunRef.current !== null))
        && (failed === null || mapRunRef.current === from)
      if (waiting && !own && !adopted && (e.ask !== undefined || e.run !== undefined || failed !== null)) {
        if (failed !== null && from !== null) ended.end(from)
        return
      }
      // Waiting on nothing, a saved world ends what the bar showed (a watcher's recompile); one that goes on reports again.
      if (!waiting) setProgress(null)
      const gen = runGenRef.current
      const seq = take()
      ended.send(seq)
      // Heard with this fetch out: a first map of that run, fetched before or by this push, is that dead run's (F9-1).
      if (failed !== null && from !== null) ended.end(from)
      // What main shows now; a fetch that failed is taken as no map, so a failure is still heard (FLAKES R8, F8-1, F8-3).
      // The gate decides what it changes (replyGate.ts). A status-only world (CI's late answer) is the host's word for the
      // world it saved; the one fetched may be newer still (a watcher recompile landed between), so it counts as one only
      // when its parts are the ones shown (fix round 2, N1).
      const onGot = (got: WorldReply | null): void => {
        const shown = docRef.current
        const statusOnly = e.statusOnly === true && shown !== null && got !== null && sameParts(shown, got)
        pass({
          source: failed !== null ? 'failure' : 'watcher', gen, root: at, seq, got,
          ...(failed !== null ? { error: failed } : {}),
          from, own, adopted, banner: followed?.startsWith('r') === true, statusOnly,
        })
        ended.settle(seq)
      }
      window.termpolis.worldGet(at).then((res) => onGot(res.success ? res.data : null), () => onGot(null))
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
  // Where the open card would reach the legend (a narrow pane), the legend steps aside until it closes.
  const legendAside = card !== null && cardMeetsLegend(stageSize[0] / scale, legendOpen ? LEGEND_RESERVE : LEGEND_CHIP_RESERVE)
  // The map's labels grow with the panels, and keep out from under every panel over the map: the
  // stage's children but the map itself, handed over after every render, so a panel that moved
  // without changing size is measured again (the viewer re-watches them only when the set changes). An open
  // toolbar popup (data-map-panel) hangs from the toolbar over the map, so it is a panel of its own; it opens
  // and shuts in the toolbar's own render, so a change anywhere in the pane hands the panels over again too.
  useEffect(() => { viewer?.setLabelScale(scale) }, [viewer, scale])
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
      // Test only: under the e2e harness's worldProbe flag, window.__worldFirstFrameSlowdown stages a slower first frame,
      // and window.__worldStartTier the tier an Auto map starts at (so a run can watch software step down from High).
      ...(exposesWorldProbe() ? probeOptions() : {}),
      renderCard: (html, fromClick) => {
        if (html !== null) armedRef.current = false
        setCard(html)
        setClickThrough(fromClick === true)
      },
      onTourStop: setTourStop3d,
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
        }
        else { setNotice(g === 'watchdog' ? GRAPHICS_WATCHDOG : GRAPHICS_FLAT); setGlGone(true); setGlPaused(false) }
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
  }, [webgl])

  // The Quality menu's choice reaches the viewer as it is read from the settings and as it is picked.
  useEffect(() => { viewer?.setQuality(quality) }, [viewer, quality])

  // Nothing to draw while the home or a loading screen covers the map: stop the render loop.
  const covered = world.kind === 'home' || !doc
  useEffect(() => { viewer?.setPaused(covered || shows2d || !shown) }, [viewer, covered, shows2d, shown])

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
    if (!viewer || !doc) return
    const held = loadedRef.current
    // Main hands the first map of a run that ended to a run still compiling as the same doc (dropFirst), so two runs'
    // maps share a generatedAt: the run that holds it tells them apart, and the load held is the one the pane shows.
    if (held && held.projectKey === doc.projectKey && held.generatedAt === doc.generatedAt && runOf(held) === runOf(doc)) return
    loadedRef.current = doc
    // The same project grows from the world it showed: new parts rise, changed ones pulse. The viewer
    // keeps the camera, the open building and the selection across it (a labelled follow-up, a
    // watched change), so nothing is opened again here; a Re-layout, which moves the parts, closes the
    // open building and flies to the selection's new spot or the overview.
    // A status-only world (late CI) is restyled in place, when the viewer finds its parts are the ones it holds.
    const statusOnly = statusOnlyRef.current === doc
    statusOnlyRef.current = null
    if (held !== null && held.projectKey === doc.projectKey) viewer.load(doc, { animateFrom: held, ...(statusOnly ? { statusOnly: true as const } : {}) })
    else viewer.load(doc)
  }, [viewer, doc])

  // The e2e probe (only under the test flag), while the viewer holds the world the pane shows. While another world
  // loads, the viewer still holds the last one, paused under the loading screen: a probe up then answered for a world
  // the pane had left (its wireframes) and for none (its positions, read from the pane's doc), and a test waiting on
  // the new world's parts saw the old world's at once. Put up after the load above, so it never describes another doc.
  useEffect(() => {
    if (!viewer || !doc || !exposesWorldProbe()) return
    const w = window as unknown as { __termpolis_world?: WorldProbe }
    const positions = doc.layout.positions
    const probe: WorldProbe = { screenPoint: (id) => viewer.screenPoint(id), linePoints: (id) => viewer.linePoints(id), pickAt: (x, y) => viewer.pickAt(x, y), drawn: () => viewer.drawn(), cameraState: () => viewer.cameraState(), position: (id) => positions[id] ?? null, members: (id) => { const b = doc.buildings.find((x) => x.id === id); return b ? [...b.members] : null }, apply: (a) => viewer.apply(a) }
    w.__termpolis_world = probe
    return () => { if (w.__termpolis_world === probe) delete w.__termpolis_world }
  }, [viewer, doc])

  // A tour waiting for the complete world (whenComplete) goes once the doc is no first map: it was loaded just above.
  useEffect(() => {
    if (doc?.provisional !== true) releaseWaiters()
  }, [doc])

  // In 2D the card is built from the doc: a newer world rebuilds the open one (or closes it when
  // its part is gone).
  useEffect(() => {
    const id = fallbackIdRef.current
    if ((viewer && !shows2d) || !doc || id === null) return
    setCard((c) => (c === null ? null : partCard(doc, id)))
  }, [viewer, shows2d, doc])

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
    getSelection: () => (cardNowRef.current === null || fallbackIdRef.current === null ? [] : [fallbackIdRef.current]),
    cameraRegion: () => {
      const d = docRef.current as WorldDoc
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
    const d = docRef.current as WorldDoc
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

  const onLayers = (patch: Partial<LayerState>): void => {
    setLayersState((l) => ({ ...l, ...patch }))
    viewer?.setLayers(patch)
  }
  const onTheme = (t: ThemeName): void => {
    setThemeState(t)
    viewer?.setTheme(t)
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
    const stops = steps.filter((st) => shownOn2d(docRef.current as WorldDoc, st.ids).length > 0)
    if (stops.length > 0) showStop2d(stops, 0, title)
  }
  /** `title`: the tour's, which names the card's tour controls ("Tour: How a request flows"); an answer's tour has none. */
  const showStop2d = (stops: Tour['steps'], i: number, title?: string): void => {
    armedRef.current = false
    fallbackIdRef.current = null
    setTour2d({ stops, i, ...(title !== undefined ? { title } : {}) })
    setCard(`<p class="tour-caption">${escapeHtml(stops[i].caption)}</p>`)
    setLit2d(shownOn2d(docRef.current as WorldDoc, stops[i].ids))
  }
  /** Lights parts on the 2D map, for an answer: a tour under way ends first, its card with it, as on the 3D map. */
  const light2d = (ids: string[]): void => {
    if (tour2dRef.current) setCard(null)
    setTour2d(null)
    setLit2d(shownOn2d(docRef.current as WorldDoc, ids))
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
    const d = docRef.current as WorldDoc
    fallbackIdRef.current = id
    setTour2d(null)
    unlight()
    setCard(partCard(d, id))
  }
  /** A technology chip: the glossary card, and every building and line that uses it lit up. */
  const openTech = (techId: string): void => {
    armedRef.current = false
    const d = docRef.current as WorldDoc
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
  /** Confirm on an inferred claim: a person's verified copy is stored and the pane shows the doc that comes back. */
  const confirmClaim = (itemId: string, text: string): void => {
    // A claim that reads as service names is changed with the Edit button, never confirmed into a hidden note.
    if (isRuntimeText(text)) { setNotice('Use Edit on the Service names line to change them.'); return }
    const d = docRef.current as WorldDoc
    const still = stillOn(d)
    window.termpolis.worldAnnotate(d.projectKey, itemId, text)
      .then((res) => {
        if (!still()) return
        if (res.success) put(res.data)
        else setNotice(annotateFailed(res.error, CONFIRM_FAILED))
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
        if (res.success) put(res.data)
        else setNotice(annotateFailed(res.error, NAMES_FAILED))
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
    const ask = askFor()
    window.termpolis.worldRelayout(at, ask)
      .then((res) => {
        if (!current()) return
        if (res.success) put(res.data)
        else setNotice(res.error)
      })
      .catch((e: unknown) => { if (current()) { messageOf(e); setNotice(RELAYOUT_FAILED) } })
      .finally(() => {
        // Its progress, when the bar showed it, is over with it (FR3-1).
        if (settleAsk(ask) && current()) setProgress(null)
        if (mountedRef.current) setBusy(false)
      })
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
  const fallbackHtml = flat && doc ? renderFallback(doc, projectName, { planned: layers.planned, proposal }) : null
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
  // The pane's own failure over a map it shows, a first map another run drew (FLAKES R8, F8-2) or a full world (R9, F9-2):
  // said in the notice column, the map staying. The error page is for a pane with nothing to show.
  const ownFailShown = !home && error !== null && doc !== null ? error : null
  if (home) empty = null
  else if (error !== null && ownFailShown === null) empty = 'error'
  else if (!doc) empty = mapping ? 'mapping' : 'loading'

  /** The documentation's city picture, taken when its dialog was asked for; and the frame that will take it. */
  const pictureRef = useRef<string | null>(null)
  const pictureFrame = useRef(0)
  useEffect(() => () => cancelAnimationFrame(pictureFrame.current), [])
  // Another world (or the home): an open export dialog and the last toast belonged to the one before.
  useEffect(() => {
    cancelAnimationFrame(pictureFrame.current)
    setExporting(null)
    setSaved(null)
  }, [worldKey])
  /**
   * Opens an export dialog. The documentation's picture is the city as drawn: WebGL clears the canvas once a frame
   * is on screen, so it is read inside the next frame, after the viewer's own draw (the viewer queues each frame at
   * the start of the one before, so its draw runs first). Without the 3D map (no WebGL, the 2D map, no canvas yet)
   * there is no picture.
   */
  /** Export or Build it is open: the toolbar's buttons for both are off, so a running export is never cut short. */
  const dialogOpen = building || exporting !== null
  /**
   * A dialog of the pane is up (Build it, Export, Documentation, the re-layout question, the token dialog): the pane
   * behind it is inert under a scrim, so a click on the map, the Ask box, the card or the toolbar does nothing, and two
   * of them are never up together (A11Y fix round 1, I1). The terminals beside the pane are left alone: the dialogs
   * are no aria-modal ones, which would hide them from VoiceOver too.
   */
  const paneModal = dialogOpen || confirmRelayout || (repoUpdate !== null && tokenOpen)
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
    cancelAnimationFrame(pictureFrame.current)
    pictureRef.current = null
    const canvas = flat ? null : hostRef.current?.querySelector('canvas') ?? null
    if (kind === 'world' || canvas === null) { setExporting(kind); return true }
    // The map draws only while something moves: a frame is asked for, so there is one to read.
    viewer?.requestFrame()
    pictureFrame.current = requestAnimationFrame(() => {
      try {
        pictureRef.current = canvas.toDataURL('image/png')
      } catch {
        pictureRef.current = null
      }
      setExporting('document')
    })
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
  // Build it takes over from a documentation dialog still waiting for its picture frame.
  const openBuildIt = (): void => {
    cancelAnimationFrame(pictureFrame.current)
    setBuilding(true)
  }
  const onSaved = (file: WorldSavedFile): void => {
    setNotice(null)
    setSaved(file)
  }
  /**
   * A compile or labelling run is going (an export uses the map as it was last saved), and what it is doing:
   * describing the parts (the labelling stage), or any other update.
   */
  const mapRun = progress !== null && progress.pct < 100 ? (progress.stage === 'labelling' ? 'describing' : 'updating') : null

  return (
    <UiScaleContext.Provider value={scale}>
    <div
      ref={dialogRef}
      role="region"
      aria-label="Lumopolis"
      tabIndex={-1}
      data-testid="world-view"
      className="outline-none"
      style={worldPaneStyle(THEMES[theme].background, width, overlay)}
      onFocusCapture={() => { hadFocusRef.current = true }}
    >
      <WorldToolbar
        projectName={projectName}
        layers={{ ...layers, proposal }}
        onLayers={onLayers}
        proposals={doc ? doc.layers.plan.map((p) => ({ id: p.id, title: p.title })) : []}
        onProposal={setProposalPick}
        theme={theme}
        onTheme={onTheme}
        tours={doc ? doc.tours : []}
        onTour={onTour}
        onResetView={resetView}
        onRelayout={() => setConfirmRelayout(true)}
        relayoutDisabled={worldRoot === null || !doc || busy || dialogOpen}
        onClose={onClose}
        switcher={<WorldSwitcher entries={entries} onOpen={(t) => openWorld(t)} onHome={goHome} />}
        onExport={doc && doc.provisional !== true && worldKey !== null ? openExport : undefined}
        onBuildIt={designKey !== null && buildIt && doc ? openBuildIt : undefined}
        dialogOpen={dialogOpen}
        menuMaxHeight={stageSize[1] > 0 ? Math.floor(stageSize[1] / scale) - MENU_GAP_PX : undefined}
        inert={(home && homeDialog) || paneModal}
        bookmarks={bookmarks}
        onSaveBookmark={onSaveBookmark}
        onBookmark={onBookmark}
        onRemoveBookmark={onRemoveBookmark}
        bookmarkSaveDisabled={!viewer || !doc}
        // While the graphics are away the switch shows the 2D map that is on show, and waits for them.
        map2d={shows2d}
        map2dDisabled={glPaused}
        onMap2d={onMap2d}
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
            // A ring inside its edge when the keyboard reaches the map (the stage clips anything outside) (A11Y Y6).
            className="focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4fc1ff]"
            // Its own stacking context beneath the panels: the label layer numbers each label's
            // z-index up from zero, which would otherwise draw names over the card and legend.
            // The theme's background (the renderer sets --world-bg) shows before the first frame paints (look spec §5.3).
            style={{ position: 'absolute', inset: 0, zIndex: 0, isolation: 'isolate', visibility: doc && !shows2d ? 'visible' : 'hidden', background: 'var(--world-bg, #03050a)' }}
            onPointerDown={() => { armedRef.current = false; cancelBookmark() }}
            onWheel={cancelBookmark}
            // HOLD-B #92: the renderer's WASD/QE keys move the camera as a drag does, so they cut a restore short too.
            onKeyDown={(e) => { if (/^[wasdqe]$/i.test(e.key)) cancelBookmark() }}
          />
        )}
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
        {flat && doc && (
          <div
            data-testid="world-fallback"
            // Drawn at the pane's scale, wrapping long names, and ending above the ask bar laid over the
            // pane's foot, so no row sits under the suggestions or the box. Dark like the pane, so its scrollbar is too.
            ref={fallbackRef}
            // A lit part (a tour stop's, an answer's, a technology's uses) is drawn amber: a bar beside its list item
            // and an outline on the map's picture, in its own units (a building is 3 across) (A11Y Y2).
            className="overflow-auto p-6 text-sm [overflow-wrap:anywhere] [&_button[data-lit]]:shadow-[inset_3px_0_0_#fbbf24] [&_[data-lit]]:stroke-[#fbbf24] [&_rect[data-lit]]:[stroke-width:0.6] [&_polygon[data-lit]]:[stroke-width:0.6] [&_line[data-lit]]:[stroke-width:1.2] [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:font-semibold [&_button]:cursor-pointer [&_button]:text-left [&_button]:rounded-sm [&_button:focus-visible]:outline [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-[#4fc1ff] [&_ul]:pl-4 [&_p]:text-[#9ca3af]"
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: below / scale, colorScheme: 'dark', ...zoom }}
            onClick={onFallbackClick}
            onKeyDown={onFallbackKey}
            // renderFallback escapes every string from the doc. The plan shows as on the 3D map.
            dangerouslySetInnerHTML={{ __html: fallbackHtml as string }}
          />
        )}
        {home && <WorldHome entries={entries} listError={listError} projectCwd={root} onOpen={(t) => openWorld(t)} onChanged={refresh} ticket={ticket} onDialog={setHomeDialog} escRef={homeEscRef} pickFolder={pickOnHome} />}
        {empty && (
          <WorldEmptyState
            mode={empty}
            progress={progress}
            error={error}
            stands={stands}
            onRetry={() => setAttempt((n) => n + 1)}
            {...(empty === 'mapping' && worldRoot !== null ? { onCancel: () => stopMapping(worldRoot) } : {})}
            onChooseFolder={chooseAnotherFolder}
            onHome={goHome}
          />
        )}
        {legendShown && doc && <WorldLegend doc={doc} processes={layers.processes} open={legendOpen} bottom={below / scale} solid={solid} onToggle={() => setLegendChoice(!legendOpen)} />}
        {confirmRelayout && <RelayoutConfirm zoom={zoom} onCancel={() => setConfirmRelayout(false)} onConfirm={relayout} />}
        {(repoUpdate || busy || notice || saved || recompileShown || ownFailShown !== null) && (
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
            {ownFailShown !== null && (
              <div
                role="alert"
                data-testid="world-failure"
                className="text-xs px-2 py-1 rounded border border-[#3c3c3c] flex items-center gap-2 text-[#cccccc]"
                style={{ background: '#252526' }}
              >
                {/* A followed run's failure names that run, never the world shown: a newer world may load under it (F11-1). */}
                <span>{stands ? 'A run mapping this project failed.' : 'Lumopolis could not map this project.'}{ownFailShown !== UI_FAILED && (
                  <> <span className="text-[#f48771] break-words" data-testid="world-error">{ownFailShown}</span></>
                )}</span>
                <button
                  type="button"
                  data-testid="world-retry"
                  className="px-2 py-0.5 rounded bg-[#0078d4] hover:bg-[#106ebe] text-white"
                  onClick={() => setAttempt((n) => n + 1)}
                >Try again</button>
              </div>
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
            {askSlot(flat ? (doc ? map2dPlayer : null) : viewer, doc, worldKey, askLink, proposal)}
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
          picture={() => pictureRef.current}
          onSaved={onSaved}
          onClose={() => setExporting(null)}
        />
      )}
    </div>
    </UiScaleContext.Provider>
  )
}
