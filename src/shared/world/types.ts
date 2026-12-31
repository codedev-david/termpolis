// Lumopolis (the 3D world view). The WorldDoc is the single data contract between the analyzer
// (main process), the engine/renderer and the standalone website demo. Types only: this file
// emits no JavaScript.

import type { RepoLogin } from './repoAccess'

export type ClaimState = 'proposed' | 'observed' | 'inferred' | 'verified'
export type EvidenceKind = 'file' | 'symbol' | 'test' | 'transcriptStep' | 'memory' | 'commit'
  | 'trace' | 'metric' | 'log' | 'deploy'            // trace..deploy reserved for the live layer (§5.11)
  | 'person'                                         // a person confirmed it in Lumopolis (only the pane's annotate writes it)
export interface Evidence { kind: EvidenceKind; ref: string; excerpt?: string }
export interface Claim { text: string; state: ClaimState; evidence: Evidence[] }
export type BuildStatus = 'verified' | 'built' | 'gap' | 'proposed'
export interface Floor { name: string; tech: string[]; members: string[] }
/** Whether a name came from the code ('observed') or was suggested by the model ('inferred'). */
export type NameState = 'observed' | 'inferred'
export interface District { id: string; name: string; subtitle: string; hue: number; members: string[]; nameState: NameState }
/**
 * How the grouping (main/world/group.ts) made a building, as plain facts it recorded: what it started as, how many
 * clusters joined that start because their files import each other densely, and how many smaller buildings the
 * building cap folded into it. `seed` is the process key (process), the file (service, file), the folder (folder) or
 * the leading name word (family, whose folder is `folder`).
 */
export interface BuildingGrowth {
  start: 'process' | 'service' | 'folder' | 'family' | 'file'
  seed: string
  /** The folder of a family start, or of a process built from a folder. */
  folder?: string
  /** Name families of two or more files merged into the start because their files import each other densely. */
  merged: number
  /** Single files (in no name family of their own) merged in the same way. */
  mergedFiles: number
  /** A process building: files imported only from inside it, which joined it. */
  reached?: number
  /** A process built from a folder: the other files of that folder, which it took. */
  inFolder?: number
  /** Buildings the cap folded into it. */
  folded: number
  /** The most buildings a project shows (the cap in force when it was grouped). */
  cap: number
}
export interface Building {
  id: string; districtId: string; name: string; techLabel: string; process: string
  floors: Floor[]; stack: string[]; how: Claim[]; why: Claim[]; status: BuildStatus; members: string[]
  /** Facts beyond how and why: observed in code, verified by tests, or confirmed by a person. */
  claims: Claim[]; nameState: NameState
  /** How the grouping made it. Only compiled buildings carry it, and worlds stored before it have none. */
  growth?: BuildingGrowth
}
export interface WorldEdge {
  id: string; from: string; to: string; cargo: string; label: string
  how: Claim[]; tech: string[]; why: Claim[]; rate: string; twoWay: boolean
  /** Set only as true, on a design line an agent itself marked twoWay: that stays when the line back is removed. */
  twoWayStated?: true
  /** Facts beyond how and why (Seen in code, a person's confirmation). */
  claims: Claim[]
}
export interface External { id: string; name: string; kind: 'agent' | 'provider' | 'files' | 'machine' | 'service'; fog: boolean }
/** Plan versus built (shared/world/reconcile.ts): plan building id → built building id, plus what each side lacks. */
export interface PlanReconcile {
  matched: Record<string, string>; missing: string[]; extra: string[]
  /** Built ids a plan part matched whose planned members, floors or tech the build does not yet have all of. Recomputed on every reconcile. */
  changed: string[]
}
/** A planned change drawn over the world. One carrying `reconcile` is the project's linked design, overlaid
 *  by compile: its buildings are the missing ones only, and `planAt` is the design's generatedAt. */
export interface Proposal {
  id: string; title: string; summary: Claim[]; buildings: Building[]; edges: WorldEdge[]
  reconcile?: PlanReconcile & { planAt: number }
  /** Built building ids this proposal takes away: drawn fading. */
  removes?: string[]
}
/** Where the code may be slow or badly shaped (main/world/bottlenecks.ts). Code alone proves neither, so the pane always says "possible". */
export interface Bottleneck {
  id: string
  kind: 'loop-call' | 'cycle' | 'hub' | 'chain'
  /** Building ids: the one it is in, the ring or the chain in order, or the part depended on. */
  parts: string[]
  text: string
  evidence: Evidence[]
}
export interface Tour { id: string; title: string; steps: { ids: string[]; caption: string }[] }
export interface WorldDoc {
  version: 1; projectKey: string; generatedAt: number; sourceRevision: { head: string; dirty: boolean }
  districts: District[]; buildings: Building[]; edges: WorldEdge[]; externals: External[]
  glossary: Record<string, string>; cargo: Record<string, { shape: 'cube' | 'sphere' | 'octa' | 'tetra'; color: string; label: string }>
  processes: Record<string, { label: string; color: string }>
  tours: Tour[]
  /**
   * Where every part stands. `round` counts the Re-layouts the person asked for (absent before the first):
   * a plain compile carries it, so a newer world tells a Re-layout from a watched change by it alone.
   */
  layout: { seed: number; positions: Record<string, [number, number, number]>; round?: number }
  runtimeNames: Record<string, string[]>             // §5.11 hook
  /** Ids of the parts whose service names a person set by hand (they replace the detected ones). Absent when none. */
  runtimeHandSet?: string[]
  /** DSN R6 (D6-3), a design's only: the op ids of the notes its last save added, which makes them final in the annotation
   *  store (a note added pending shows only once its design records its op id). Absent when that save added none. */
  annotationOps?: string[]
  layers: { plan: Proposal[]; live?: unknown }       // plan authoring arrives in 2.x; live in §5.11
  /** Possible bottlenecks, worst first, and how many more there were. Absent on worlds made before they were looked for. */
  bottlenecks?: { list: Bottleneck[]; more: number }
  /** Estimated tokens the last labelling run spent on model calls (cached replies cost none). Absent on older worlds. */
  labelTokens?: number
  /** A folder walk stopped at its cap: how many files the world maps. Absent when every file was listed. */
  filesCapped?: number
  /** The repositories nested in the folder held more files than the cap they share: that cap. Absent when none were cut. */
  nestedCapped?: number
  /** Source files left out because their names are not valid UTF-8, so no read finds them. Absent when there are none. */
  filesUnreadable?: number
  /** Source files shown as parts but too large to read. */
  filesTooLarge?: number
  /** How many top-level dot-folders (.github, .storybook and the like) held source files the world leaves out as
   *  tooling (look spec §9.1). Absent when none did. */
  toolingFolders?: number
  /** A listing of more files than a map reads: how many were read for their lines and details (the rest are parts
   *  with no lines). Absent when every file was read. */
  filesRead?: number
  /** With filesRead: how many files the world shows. */
  filesListed?: number
  /** A first map drawn from the file listing while the files are still being read; never stored. Absent on a full world. */
  provisional?: boolean
  /** The root's older keys (world:get only, never stored): the pane copies its saved views from them (WP5 fix I5). */
  aliasKeys?: string[]
  /** The pane's world:get only, never stored: the building-cap post-pass (ls11) of this world is still owed, so a regrouped
   *  world will be pushed or the pass ends with nothing to push. Absent when nothing is owed. */
  refinePending?: true
  /** The stored world was written by a newer Termpolis: it is opened read-only and never written over, and what this
   *  version compiles is kept in memory only. Never stored. Absent otherwise. */
  savedByNewer?: boolean
}
export type WorldAction =
  | { type: 'focus'; ids: string[] } | { type: 'highlight'; ids: string[] }
  | { type: 'flow'; edgeIds: string[] } | { type: 'openCard'; id: string }
  | { type: 'fog'; ids: string[] }                   // parts the evidence does not support: drawn in fog until the next reset
  | { type: 'tour'; steps: { ids: string[]; caption: string }[] }
  | { type: 'draftProposal'; proposalId: string }    // website demo only in 2.0
  | { type: 'reset' }

// ---- world host wire shapes (main <-> renderer, main <-> the Lumopolis utility process) ----
/** A filter over a stored world: by ids, by case-insensitive text, or both; `limit` defaults to 20. */
export interface WorldQuery { ids?: string[]; text?: string; limit?: number; /** A plain-text card per building and line returned. */ cards?: boolean; /** Each proposal's plan versus built. */ plan?: boolean }
/** The matching districts, buildings and edges, plus the evidence their claims cite (deduplicated). */
export interface WorldReadResult {
  items: (Building | WorldEdge | District)[]; evidence: Evidence[]
  /** Item id to plain-text card (with `cards`). */
  cards?: Record<string, string>
  /** Each proposal against the built code (with `plan`). */
  plan?: { proposals: { id: string; title: string; missing: string[]; changed: string[]; extra: string[]; removes: string[]; /** When the design was last compiled into the world: the plan may be older than the design. */ planAt?: number }[] }
}
/** A compile stage's progress, pushed while a world compiles. `root` is the folder the renderer asked about. */
export interface WorldProgressEvent { root: string; projectKey: string; stage: string; pct: number }
/** A stored world changed after files changed (the watcher's recompile finished). */
/** A world was saved; with `error`, the run that drew a first map ended without one (the pane shows the error). */
export interface WorldUpdatedEvent {
  root: string; projectKey: string; error?: string
  /** The world changed test status only (CI's late answer, WP4b fix round 1, M6): the pane restyles the parts in place. */
  statusOnly?: true
  /**
   * The building-cap post-pass (ls11) regrouped the same structure: a few files moved between buildings, every other part
   * stays. The pane loads it in place (held like any newer world while an answer, a tour or speech runs) and never moves
   * the camera, the open building or the selection.
   */
  regrouped?: true
  /** DSN R12 (Opus R12 nit 1): words for the pane's status line about this world (NOTES_NOT_MOVED_MESSAGE); the map shown
   *  stays as it is. */
  notice?: string
}
/** DSN R12 (Opus R12 nit 1), approved by the lead: what the pane says when a new map was not saved because the world's
 *  notes from an earlier version could not be moved into the notes store yet (the map on disk keeps them). */
export const NOTES_NOT_MOVED_MESSAGE = "Your notes from an earlier version couldn't be moved yet, so the new map wasn't saved, to keep them safe. Lumopolis will try again the next time this world changes."
/** SIGNED OFF 2026-11-27 (signoff-decisions.md) (WP4b F-R6): what a mapping the person stopped (world:compile-cancel) answers. */
export const COMPILE_STOPPED_MESSAGE = 'Lumopolis stopped mapping this project.'

/** Why a folder lists no file to map (WP4b F-R9): it holds no file Lumopolis looks at, only files in languages it does
 *  not map, or it cannot be opened (gone, an unmounted drive, no permission). */
export type NoFilesReason = 'empty' | 'unsupported' | 'unreadable'
/** SIGNED OFF 2026-11-27 (signoff-decisions.md) (WP4b F-R9): what the pane says for each, in place of a raw reason. */
export const FOLDER_EMPTY_MESSAGE = 'This folder has no files Lumopolis can map yet.'
export const FOLDER_UNSUPPORTED_MESSAGE = 'Lumopolis found files here, but none in a language it maps yet.'
export const FOLDER_UNREADABLE_MESSAGE = "Lumopolis can't read this folder. Check that it still exists and that you can open it."
const NO_FILES_MESSAGES: Record<NoFilesReason, string> = {
  empty: FOLDER_EMPTY_MESSAGE,
  unsupported: FOLDER_UNSUPPORTED_MESSAGE,
  unreadable: FOLDER_UNREADABLE_MESSAGE
}
/** The words for a folder with nothing to map; a reason not known reads as an empty folder. */
export const noFilesMessage = (reason: NoFilesReason | undefined): string => NO_FILES_MESSAGES[reason ?? 'empty']
/** The reason a failure's words say, when they are a folder's with nothing to map; null for any other failure. */
export const noFilesReasonOf = (message: string | null | undefined): NoFilesReason | null =>
  message === FOLDER_EMPTY_MESSAGE ? 'empty' : message === FOLDER_UNSUPPORTED_MESSAGE ? 'unsupported' : message === FOLDER_UNREADABLE_MESSAGE ? 'unreadable' : null

// ---- Lumopolis ask (renderer <-> main): one question about the world, answered by the user's agent ----
export interface AskRequest { askId: string; root: string; question: string; selection: string[]; cameraRegion: string[]; summary: string; /** The model id for the Lumopolis agent; absent means the CLI's own default. */ model?: string; /** The design proposal on show (an id in doc.layers.plan); main looks it up and adds it to the question. */ proposalId?: string }
/** Evidence an answer cites, with the ids of the buildings and lines it points at. */
export type CitedEvidence = Evidence & { items: string[] }
/** Why an answer was made without the project memory (WPA): it took too long, it is locked, it could not be reached, or (WPA2 M8)
 *  it answered and no saved notes matched. */
export type AskNoMemory = 'timeout' | 'locked' | 'down' | 'empty'
export type AskResult =
  | { askId: string; ok: true; answer: import('./answerProtocol').WorldAnswer; summary: string; cited: Record<string, CitedEvidence>; tokens: number; noMemory?: AskNoMemory; /** Who wrote the answer (package BRAIN): the small model on this computer, or the person's own agent. Absent: not said (an older run). */ answeredBy?: 'local' | 'agent'; /** Why the question went to the person's own agent, in plain words (present with answeredBy 'agent' when the local answerer was on and passed it on). */ handoff?: string }
  | { askId: string; ok: false; error: string; cancelled?: boolean }

// ---- Lumopolis design (renderer <-> main): a planned system drafted and refined by conversation ----
/** A new design world, keyed design:<id>, and the agent's plain-language note about it. */
export interface DesignDraftResult { key: string; doc: WorldDoc; text: string; tokens: number }
/** The design after one refine: changes applied and skipped (malformed ones count as skipped), plus the running summary.
 *  `confirm`: the change would remove these districts with buildings in them, so nothing was saved and doc is the design
 *  as it is and applied is 0; world:design-confirm with its id makes the change (DSN D3, Round 1 items 2 and 11). */
export interface DesignRefineResult {
  doc: WorldDoc; text: string; applied: number; skipped: number; summary: string; tokens: number
  confirm?: { removals: import('./designPatch').DistrictRemoval[]; id: string }
}

// ---- Lumopolis sources (renderer <-> main): the worlds the user has opened, newest first ----
/** Where a world comes from: this project, a folder, a cloned repository, or a design (keyed design:<id>). */
export type WorldSource =
  | { kind: 'project'; root: string; linkedDesign?: string }
  | { kind: 'folder'; root: string; linkedDesign?: string }
  | { kind: 'git'; url: string; ref?: string; root: string; linkedDesign?: string; login?: RepoLogin }
  | { kind: 'design'; id: string; title: string; linkedRoot?: string }

/** One recent world. `missing`: its folder (or stored design) is gone, so it can only be removed. */
export interface WorldEntry {
  key: string
  source: WorldSource
  title: string
  lastOpened: number
  missing?: boolean
}

/** A folder picked for Build it: nothing is registered yet; `empty` drives the "not empty" warning. */
export interface WorldFolderPick { root: string; empty: boolean }
/** Build it: the folder now linked to the design, and the first prompt for the agent opened there. */
export interface BuildItResult { root: string; key: string; title: string; prompt: string }

// ---- Lumopolis export (renderer <-> main): one offline page, or a documentation file ----
/** What the export dialog shows before it starts: the world's name and when it was saved, how described it is
 *  (shares 0..1 of buildings and lines with at least one `how` claim), the page's estimated size with and without smart
 *  Ask, whether smart Ask is possible (its model is installed) and the proposals a code world can export alone. */
export interface WorldExportInfo {
  title: string
  savedAt: number
  smartDefault: boolean
  buildings: number
  lines: number
  smartBytes: number
  keywordBytes: number
  smartAvailable: boolean
  proposals: Array<{ id: string; title: string }>
}
/** What "Include on-page AI" adds to an export, for the dialog: whether this copy has it, the bytes and the sentence that says size and time. */
export interface WorldExportAiInfo { available: boolean; extraBytes: number; line: string }
/** A saved file: where, and how big. */
export interface WorldSavedFile { path: string; bytes: number }
/** The person closed the save dialog, or cancelled the export: nothing was written. */
export interface WorldSaveCancelled { cancelled: true }
/** One step of a running export, pushed on world:export-progress with the export's own id. */
export interface WorldExportProgressEvent { exportId: string; step: 'prepare' | 'index' | 'write'; done: number; total: number }
