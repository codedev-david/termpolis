// The runtime an exported Lumopolis page runs: one classic script (dist-world/world-export.js, inlined after the
// page's data blocks). It reads the blocks, mounts the viewer read-only (or the 2D map without WebGL), wires the
// controls and the Ask box, and starts smart Ask after the first paint when the page carries the model.
// The page makes no request of any kind: everything it shows is in the file (the CSP also forbids it).
import type { WorldDoc } from '../shared/world/types'
import { buildBm25 } from '../shared/world/askIndex'
import { createWorldViewer, DEFAULT_THEME, hasWebGL, PALETTES, PANEL_BORDER, PANEL_SOLID, THEMES, validateWorld, type TierName, type WorldViewer } from '../renderer/src/world/engine'
import { mountAskBox, type AskState } from './askBox'
import { readAskIndex, readBlock, readBlockSliced, readJsonBlock } from './blocks'
import type { Brain } from './brain/createBrain'
import { startPageAi, type PageAi } from './pageAi'
import { isMeta, type PageMeta } from '../shared/world/exportMeta'
import { buildPage, type Page } from './controls'
import { startSmartAsk, type SmartAsk } from './smartAsk'

/** What the city drew, for the page's tests: drawn in software, its tier and who picked it, failed shaders, frames. */
export interface WorldExportView { software: boolean; tier: TierName; auto: boolean; shaderErrors: number; frames: number }
/**
 * What the page's own tests read (window.__worldExport): set as soon as the script runs, and read-only. view() is
 * null with no city (the 2D map only).
 */
export interface WorldExportHandle { ready: Promise<AskState>; state(): AskState; view(): WorldExportView | null }
/** What the real-weights check reads on a page that carries the on-page AI (window.__worldExportAi). */
export interface WorldExportAiHandle { ready: PageAi['ready']; state: PageAi['state']; stats: PageAi['stats'] }
declare global {
  interface Window { __worldExport: WorldExportHandle; __worldExportAi?: WorldExportAiHandle }
}

export const BROKEN_PAGE = "This Lumopolis page's data is missing or damaged, so the world can't be shown."
/**
 * Shown instead of BROKEN_PAGE in a browser without DecompressionStream, which every data block needs: the page's
 * floor is Chrome and Edge 80, Firefox 113 and Safari 16.4 (the export documentation's Limits say the same).
 * SIGNED OFF 2026-11-27 (signoff-decisions.md).
 */
export const OLD_BROWSER = 'This browser is too old to open this Lumopolis page. Open it in Chrome or Edge 80 or later, Firefox 113 or later, or Safari 16.4 or later.'

/** Resolves after the next frame has painted: rAF runs before the paint, the timeout after it. */
const afterPaint = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

/** Resolves once the city is on the page: built, a slice at a time, then painted (the 2D map: after the next frame). */
async function cityPainted(viewer: WorldViewer | null): Promise<void> {
  while (viewer?.loading?.()) await afterPaint()
  await afterPaint()
}

const domReady = (): Promise<void> => new Promise((resolve) => {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => resolve(), { once: true })
  else resolve()
})

/** The Ask box's state, set once the box exists. */
let current: () => AskState = () => 'loading'
/** The city on the page, once it is mounted and has the world; null for the 2D map, or once a failed boot disposed it. */
let mounted: WorldViewer | null = null

/**
 * The 3D city, read-only, or null for the 2D map: without WebGL, and also when the viewer cannot be created or
 * cannot take the world (a renderer the probe did not catch, a lost context). The page then works as it does
 * without WebGL, Ask included.
 */
function mountViewer(page: Page, doc: WorldDoc, meta: PageMeta): WorldViewer | null {
  let viewer: WorldViewer | null = null
  if (hasWebGL()) {
    // The tier the engine reports (its first while the viewer is made), told to the page with whether the city is drawn
    // in software, so the panels are glass only where the app's are.
    let tier: TierName | null = null
    const tell = (): void => { if (viewer && tier) page.setTier(tier, viewer.drawn().software) }
    try {
      // quality 'auto': the engine's ladder and watchdog pick the tier, as in the app (look spec §5).
      viewer = createWorldViewer(page.viewHost, {
        title: meta.project, readOnly: true, quality: 'auto',
        renderCard: (html) => page.showCard(html), onTourStop: (stop) => page.sayTourStop(stop),
        onTier: (t) => { tier = t; tell() },
      })
      viewer.load(doc)
      page.attach(viewer)
      // A lost context restored in software leaves the tier as it was, so the graphics say so too.
      viewer.on('graphics', tell)
      tell()
      mounted = viewer
      return viewer
    } catch {
      disposeQuietly(viewer)
      page.viewHost.textContent = ''
    }
  }
  page.attach(null)
  return null
}

function disposeQuietly(viewer: WorldViewer | null): void {
  try {
    viewer?.dispose()
  } catch {
    // Already broken: what matters is that the page goes on without it.
  }
}

/**
 * The page's one message in place of the world (damaged data, too old a browser), on its own over an empty body: an
 * opaque panel in the first theme's palette (look spec §3.7).
 */
function showMessage(text: string): 'failed' {
  const style = document.createElement('style')
  style.textContent = `.wx-broken{margin:32px auto;max-width:560px;padding:16px 20px;border-radius:10px;border:1px solid ${PANEL_BORDER};background:${PANEL_SOLID};color:${PALETTES[DEFAULT_THEME].ink};font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}`
  document.head.appendChild(style)
  const p = document.createElement('p')
  p.className = 'wx-broken'
  p.textContent = text
  document.body.appendChild(p)
  current = () => 'failed'
  return 'failed'
}

async function boot(): Promise<AskState> {
  await domReady()
  // The first theme's background behind everything, before any frame paints or the world is read (look spec §5.3).
  document.documentElement.style.setProperty('--world-bg', THEMES[DEFAULT_THEME].background)
  document.body.style.background = 'var(--world-bg,#010409)'
  // Every block is gzip that only DecompressionStream reads: without it the data is fine but cannot be opened here.
  if (typeof DecompressionStream !== 'function') return showMessage(OLD_BROWSER)
  let viewer: WorldViewer | null = null
  let page: Page | null = null
  let smart: Promise<SmartAsk> | null = null
  let ai: PageAi | null = null
  // Set by a failed boot: smart Ask, waiting for the first paint, then never loads the model for a page that is gone.
  let failed = false
  try {
    const checked = validateWorld(await readJsonBlock<unknown>('world'))
    const meta = await readJsonBlock<unknown>('meta')
    if (!checked.ok || !isMeta(meta)) throw new Error('world or meta block')
    const doc = checked.doc
    const { entries, vectors } = await readAskIndex(doc)

    page = buildPage(document.body, doc, meta)
    viewer = mountViewer(page, doc, meta)
    // Smart Ask only on a page that carries the model (and the vectors it ranks), and only after the city has painted.
    smart = vectors && document.getElementById('model')
      ? cityPainted(viewer).then(() => {
        if (failed) throw new Error('the page did not start')
        return startSmartAsk(readBlock)
      })
      : null
    // The on-page AI only on a page that carries it (its blocks, and the runtime script that defines TermpolisBrain), and
    // only after the city has painted and smart Ask has settled: its weights never hold the first view up.
    const brain = (globalThis as { TermpolisBrain?: Brain }).TermpolisBrain
    if (brain && document.getElementById('brain')) {
      ai = startPageAi({ load: readBlockSliced, brain, after: cityPainted(viewer).then(() => smart ?? undefined).then(() => undefined, () => undefined) })
      Object.defineProperty(window, '__worldExportAi', { value: Object.freeze({ ready: ai.ready, state: ai.state, stats: ai.stats }), configurable: true })
    }
    const box = mountAskBox(page.askHost, { entries, bm25: buildBm25(entries.map((e) => e.text)), vectors, smart, onPick: page.pick, ai })
    page.setAsk(box)
    current = box.state
    return await box.ready
  } catch {
    // Never leave the message under the page: the page is fixed, full-window and opaque, so it goes.
    failed = true
    ai?.stop()
    smart?.catch(() => undefined)
    mounted = null
    disposeQuietly(viewer)
    page?.dispose()
    document.querySelector('.wx-page')?.remove()
    return showMessage(BROKEN_PAGE)
  }
}

/** What the city drew (drawn()), or null with no city. */
function view(): WorldExportView | null {
  if (!mounted) return null
  const d = mounted.drawn()
  return { software: d.software, tier: d.perf.tier, auto: d.perf.auto, shaderErrors: d.shaderErrors, frames: d.frames }
}

const handle: WorldExportHandle = Object.freeze({ ready: boot(), state: () => current(), view })
Object.defineProperty(window, '__worldExport', { value: handle, writable: false, enumerable: false, configurable: true })
