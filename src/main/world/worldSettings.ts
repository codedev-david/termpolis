// Lumopolis settings (main process): a cached object backed by a small JSON file under userData.
// Nothing here blocks the main thread: `ready()` loads the file once with fs/promises, `get()` reads
// the cache, and `set()` changes the cache at once and queues one atomic write, so several quick
// sets write the file once with the last values. Writes are best effort.
// The file path is a parameter, so this module never imports Electron and the tests use a temp dir.
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { dirname } from 'path'
import { CLOUD_IDS, isCloudId, type CloudId, type CloudPlace } from '../../shared/world/cloud'
import { isExecAgent, type ExecAgent } from '../headlessExec'

export interface WorldSettings {
  /**
   * "Describe parts with AI": name and explain districts, buildings and edges with Claude's
   * cheapest model (Haiku). ON by default; only a literal `false` turns it off, so a damaged or
   * hand-edited file never silently stops it. Off, the world still renders with code-derived names.
   */
  worldLabelling: boolean
  /** "Read Lumopolis answers aloud": OFF by default; only a literal `true` turns it on. */
  worldSpeakAnswers: boolean
  /**
   * "Answer on this computer" (package BRAIN): ON by default; only a literal `false` turns it off. On, a question the world
   * can answer is answered by the small model that ships with the app (no network, nothing sent anywhere, no use of the
   * person's own agent); a question it cannot is passed to their agent. It has an effect only where the model is in the install.
   */
  worldAnswerLocal: boolean
  /**
   * "Hey Lumo": listen for the wake phrase while a world is open, on this computer only (David, 2026-12-17). OFF by default; only
   * a literal `true` turns it on, so a damaged file never opens the microphone. Main reads it on every frame of audio it is sent.
   */
  worldWakeWord: boolean
  /**
   * "Read CI results with GitHub CLI": ON by default (David, 2026-11-18); only a literal `false` turns it off. On,
   * Lumopolis runs the `gh` command (which uses its own stored GitHub login) to read the newest CI result, and only
   * for a repository with a GitHub remote when `gh` is on PATH. Off, the compile never starts `gh`, nor git for CI.
   */
  worldCiResults: boolean
  /** The agent that answers questions, drafts designs and (cheapest model) describes parts. Claude by default; an unknown value reads as claude. */
  worldAgent: ExecAgent
  /** Lumopolis has been opened at least once: the sidebar's "New" badge and the 2.0 hint stop showing. Only a literal `true` counts. */
  worldOpened: boolean
  /** The "New in 2.0" hint was dismissed: it never shows again. Only a literal `true` counts. */
  worldHintDismissed: boolean
  /** Settings ▸ Lumopolis ▸ Show frame rate: the 3D map's corner readout of fps, p95 and tier (look spec §6.1). Off by default. */
  showFrameRate: boolean
  /**
   * The toolbar's Quality menu (look spec §5): 'auto' (the default) lets the map pick High, Low or Flat from its frame
   * times; a tier named is drawn as chosen. An unknown value reads as 'auto'.
   */
  quality: WorldQuality
  /**
   * Settings ▸ Lumopolis ▸ Hand control: lets the 3D map's toolbar offer hand control (a webcam tracks the hand on this
   * computer; nothing is recorded or sent). OFF by default; only a literal `true` counts. It never starts the camera:
   * the toolbar's own button does, each time, and main refuses the camera while this is off (handControl.ts).
   */
  handControl: boolean
  /**
   * The cloud layer (docs/superpowers/specs/2026-12-30-cloud-layer-design.md): Lumopolis may run its listed, read-only `az`
   * commands when asked to. OFF by default; only a literal `true` turns it on, and only cloudIpc.ts sets it, from the
   * screen that lists the commands.
   */
  worldClouds: CloudId[]
  /** Where each world's cloud was read from last, by project key. */
  cloudPlaces: Record<string, CloudPlace>
}

const cloudsOf = (v: unknown): CloudId[] => CLOUD_IDS.filter((c) => Array.isArray(v) && v.includes(c))
const placesOf = (v: unknown): Record<string, CloudPlace> =>
  Object.fromEntries(Object.entries(v && typeof v === 'object' && !Array.isArray(v) ? v : {}).filter((e): e is [string, CloudPlace] => {
    const p = e[1] as Partial<CloudPlace> | null
    return isCloudId(p?.cloud) && typeof p.account === 'string' && (p.region === undefined || typeof p.region === 'string') && Array.isArray(p.groups) && p.groups.every((g) => typeof g === 'string')
  }))

/** What the 3D map draws (look spec §5): picked by the frame times ('auto'), or the tier chosen. */
export type WorldQuality = 'auto' | 'high' | 'low' | 'flat'
const QUALITIES: readonly string[] = ['auto', 'high', 'low', 'flat']
export const isWorldQuality = (v: unknown): v is WorldQuality => typeof v === 'string' && QUALITIES.includes(v)

export const DEFAULT_WORLD_SETTINGS: Readonly<WorldSettings> = { worldLabelling: true, worldSpeakAnswers: false, worldAnswerLocal: true, worldWakeWord: false, worldCiResults: true, worldAgent: 'claude', worldOpened: false, worldHintDismissed: false, showFrameRate: false, quality: 'auto', handControl: false, worldClouds: [], cloudPlaces: {} }

/** The file name under userData. */
export const WORLD_SETTINGS_FILE = 'world-settings.json'

export interface WorldSettingsStore {
  /** The cached settings; the defaults until `ready()` has loaded the file. */
  get(): WorldSettings
  /** Loads the file once (later calls share the first load). Never rejects. */
  ready(): Promise<void>
  /** Applies the known fields of `patch` at once, queues a write (best effort) and returns the new settings. */
  set(patch: Partial<WorldSettings>): WorldSettings
  /** Resolves once every queued write has finished. Never rejects. */
  flush(): Promise<void>
}

function parse(text: string): WorldSettings | null {
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const rec = parsed as Record<string, unknown>
  return { worldLabelling: rec.worldLabelling !== false, worldSpeakAnswers: rec.worldSpeakAnswers === true, worldAnswerLocal: rec.worldAnswerLocal !== false, worldWakeWord: rec.worldWakeWord === true, worldCiResults: rec.worldCiResults !== false, worldAgent: isExecAgent(rec.worldAgent) ? rec.worldAgent : 'claude', worldOpened: rec.worldOpened === true, worldHintDismissed: rec.worldHintDismissed === true, showFrameRate: rec.showFrameRate === true, quality: isWorldQuality(rec.quality) ? rec.quality : 'auto', handControl: rec.handControl === true, worldClouds: cloudsOf(rec.worldClouds), cloudPlaces: placesOf(rec.cloudPlaces) }
}

let tmpCounter = 0

/** Best-effort steps swallow their failure. */
const ignore = (): void => undefined

/** Writes `text` beside `p` and renames it into place, so a reader never sees half a file. */
async function writeAtomic(p: string, text: string): Promise<void> {
  await mkdir(dirname(p), { recursive: true })
  const tmp = `${p}.tmp-${process.pid}-${++tmpCounter}`
  try {
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, p)
  } catch (e) {
    await rm(tmp, { force: true }).catch(ignore)
    throw e
  }
}

export function createWorldSettings(file: string | (() => string)): WorldSettingsStore {
  const path = (): string => (typeof file === 'function' ? file() : file)
  let settings: WorldSettings = { ...DEFAULT_WORLD_SETTINGS }
  // Fields set before the file finished loading win over the file's values.
  let early: Partial<WorldSettings> = {}
  let loaded = false
  let loading: Promise<void> | null = null
  let writing: Promise<void> = Promise.resolve()
  let queued = false

  const ready = (): Promise<void> => {
    loading ??= (async () => {
      try {
        const fromFile = parse(await readFile(path(), 'utf8'))
        if (fromFile) settings = { ...fromFile, ...early }
      } catch {
        // keep the defaults on a missing file, a read or parse error, or a path that throws
      }
      loaded = true
      early = {}
    })()
    return loading
  }

  const queueWrite = (): void => {
    if (queued) return
    queued = true
    writing = writing
      .then(() => ready())
      .then(() => {
        queued = false
        return writeAtomic(path(), JSON.stringify(settings, null, 2))
      })
      // best effort: the setting still applies for this run
      .catch(ignore)
  }

  return {
    get() {
      return { ...settings }
    },
    ready,
    set(patch) {
      const next: Partial<WorldSettings> = {}
      if (typeof patch?.worldLabelling === 'boolean') next.worldLabelling = patch.worldLabelling
      if (typeof patch?.worldSpeakAnswers === 'boolean') next.worldSpeakAnswers = patch.worldSpeakAnswers
      if (typeof patch?.worldAnswerLocal === 'boolean') next.worldAnswerLocal = patch.worldAnswerLocal
      if (typeof patch?.worldWakeWord === 'boolean') next.worldWakeWord = patch.worldWakeWord
      if (typeof patch?.worldCiResults === 'boolean') next.worldCiResults = patch.worldCiResults
      if (isExecAgent(patch?.worldAgent)) next.worldAgent = patch.worldAgent
      if (typeof patch?.worldOpened === 'boolean') next.worldOpened = patch.worldOpened
      if (typeof patch?.worldHintDismissed === 'boolean') next.worldHintDismissed = patch.worldHintDismissed
      if (typeof patch?.showFrameRate === 'boolean') next.showFrameRate = patch.showFrameRate
      if (isWorldQuality(patch?.quality)) next.quality = patch.quality
      if (typeof patch?.handControl === 'boolean') next.handControl = patch.handControl
      if (patch?.worldClouds) next.worldClouds = cloudsOf(patch.worldClouds)
      if (patch?.cloudPlaces) next.cloudPlaces = placesOf(patch.cloudPlaces)
      settings = { ...settings, ...next }
      if (!loaded) early = { ...early, ...next }
      queueWrite()
      return { ...settings }
    },
    flush() {
      return writing
    }
  }
}
