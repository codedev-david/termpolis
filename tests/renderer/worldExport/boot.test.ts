// The exported page's entry (boot.ts runs when the script loads): it reads the blocks, mounts the viewer read-only
// (or the 2D map without WebGL), wires Ask, starts smart Ask only after the first paint and only on a page with
// the model, sets window.__worldExport, and makes no request of any kind.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askEntries, packInt8 } from '../../../src/shared/world/askIndex'
import type { WorldDoc } from '../../../src/shared/world/types'
import * as ortWasm from 'onnxruntime-web/wasm'
import type * as AskBoxModule from '../../../src/world-export/askBox'
import type * as SmartAskModule from '../../../src/world-export/smartAsk'
import { DEFAULT_THEME, PALETTES, PANEL_BORDER, PANEL_SOLID } from '../../../src/renderer/src/world/engine/themes'
import { minimal } from '../world/helpers'
import { addBlock, ensureDecompressionStream } from './helpers'

const { createWorldViewer, hasWebGL, startSmartAsk, mountAskBox } = vi.hoisted(() => ({ createWorldViewer: vi.fn(), hasWebGL: vi.fn(), startSmartAsk: vi.fn(), mountAskBox: vi.fn() }))
vi.mock('../../../src/renderer/src/world/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/src/world/engine')>()),
  createWorldViewer,
  hasWebGL,
}))
vi.mock('../../../src/world-export/smartAsk', async (importOriginal) => ({ ...(await importOriginal<typeof SmartAskModule>()), startSmartAsk }))
vi.mock('../../../src/world-export/askBox', async (importOriginal) => ({ ...(await importOriginal<typeof AskBoxModule>()), mountAskBox }))

const META = { project: 'Termpolis', exportedOn: '2026-11-21', head7: 'abc1234', dirty: false }
/** What the fake city reports it drew (drawn()): on a GPU, at High, its tier picked for it (quality 'auto'). */
const DRAWN = { software: false, frames: 3, shaderErrors: 0, perf: { tier: 'high', auto: true } }
const fakeViewer = () => {
  const graphics = new Set<(g: string) => void>()
  return {
    /** The viewer's graphics changed (a lost or restored WebGL context), as its on('graphics') reports it. */
    lose: (g: string): void => { for (const cb of Array.from(graphics)) cb(g) },
    on: vi.fn((ev: string, cb: (g: string) => void) => {
      if (ev === 'graphics') graphics.add(cb)
      return () => { graphics.delete(cb) }
    }),
    drawn: vi.fn(() => ({ ...DRAWN, perf: { ...DRAWN.perf } })),
    load: vi.fn(), setLayers: vi.fn(), setTheme: vi.fn(), setRightReserve: vi.fn(), setBottomReserve: vi.fn(), setCardReserve: vi.fn(), setPanels: vi.fn(), setLabelScale: vi.fn(), setMarks: vi.fn(),
    apply: vi.fn(async () => undefined), play: vi.fn(async () => undefined), resetView: vi.fn(), setPaused: vi.fn(), cancelActions: vi.fn(), dispose: vi.fn(),
  }
}

/** Writes a page's blocks: the keyword-only three, plus the smart ones when `smart`. */
function writePage(opts: { doc?: WorldDoc; smart?: boolean; skip?: string[]; replace?: Record<string, Uint8Array | object> } = {}): WorldDoc {
  const doc = opts.doc ?? minimal()
  const entries = Array.isArray(doc.buildings) ? askEntries(doc) : []
  const packed = packInt8(entries.map((_, i) => Array.from({ length: 4 }, (__, h) => (h === i % 4 ? 1 : 0))))
  const blocks: Record<string, Uint8Array | object> = {
    world: doc,
    meta: META,
    ask: { version: 1, entries, dim: packed.dim, scales: packed.scales },
  }
  if (opts.smart) {
    blocks.askvec = new Uint8Array(packed.data.buffer, packed.data.byteOffset, packed.data.byteLength)
    blocks.vocab = { tokenizer: { model: { vocab: { '[PAD]': 0, '[UNK]': 1, '[CLS]': 2, '[SEP]': 3 } } }, tokenizerConfig: {} }
    blocks.ortwasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 9, 9, 9])
    blocks.model = new Uint8Array([1, 2, 3, 4])
  }
  Object.assign(blocks, opts.replace)
  for (const [id, data] of Object.entries(blocks)) if (!opts.skip?.includes(id)) addBlock(id, data)
  return doc
}

async function boot(): Promise<void> {
  vi.resetModules()
  await import('../../../src/world-export/boot')
}

const ask = async (q: string): Promise<string[]> => {
  const input = document.querySelector('.wx-ask-input') as HTMLInputElement
  input.value = q
  document.querySelector('.wx-ask-form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  await new Promise((r) => setTimeout(r, 0))
  return Array.from(document.querySelectorAll('.wx-ask-pick'), (b) => b.getAttribute('data-id') as string)
}

/** A block whose text is not gzip: reading it rejects. */
function corruptBlock(id: string): void {
  const el = document.getElementById(id) as HTMLElement
  el.textContent = Buffer.from('not gzip at all').toString('base64')
}

const visibleBroken = (): void => {
  expect(document.querySelector('.wx-page')).toBeNull()
  const p = document.querySelector('.wx-broken') as HTMLElement
  expect(p.textContent).toBe("This Lumopolis page's data is missing or damaged, so the world can't be shown.")
  expect(p.parentElement).toBe(document.body)
}

let actualStart: typeof SmartAskModule.startSmartAsk
let actualAskBox: typeof AskBoxModule.mountAskBox
beforeEach(async () => {
  ensureDecompressionStream()
  actualStart = (await vi.importActual<typeof SmartAskModule>('../../../src/world-export/smartAsk')).startSmartAsk
  actualAskBox = (await vi.importActual<typeof AskBoxModule>('../../../src/world-export/askBox')).mountAskBox
  mountAskBox.mockReset().mockImplementation(actualAskBox)
  createWorldViewer.mockReset().mockImplementation(fakeViewer)
  hasWebGL.mockReset().mockReturnValue(true)
  startSmartAsk.mockReset().mockResolvedValue({ embed: async () => new Float32Array([1, 0, 0, 0]) })
})

afterEach(() => {
  document.body.innerHTML = ''
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('boot', () => {
  it("paints the first theme's background behind everything at once, before the world is read (look spec 5.3)", async () => {
    writePage()
    vi.stubGlobal('DecompressionStream', undefined) // fails after the background is set: it shows behind the message too
    await boot()
    expect(await window.__worldExport.ready).toBe('failed')
    expect(document.documentElement.style.getPropertyValue('--world-bg')).toBe('#010409')
    expect(document.body.style.background).toBe('var(--world-bg,#010409)')
    document.documentElement.style.removeProperty('--world-bg')
    document.body.style.background = ''
  })

  it('mounts the viewer read-only with the page as its card panel, and loads the world', async () => {
    const doc = writePage()
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(createWorldViewer).toHaveBeenCalledTimes(1)
    const [host, opts] = createWorldViewer.mock.calls[0]
    expect(host).toBe(document.querySelector('.wx-view'))
    // quality 'auto': the engine's own ladder and watchdog pick the tier, as in the app (look spec 5)
    expect(opts).toMatchObject({ title: 'Termpolis', readOnly: true, quality: 'auto', onTier: expect.any(Function) })
    const viewer = createWorldViewer.mock.results[0].value as ReturnType<typeof fakeViewer>
    expect(viewer.load).toHaveBeenCalledWith(doc)
    opts.renderCard('<h3>From the viewer</h3>')
    expect(document.querySelector('.wx-card-body')!.innerHTML).toBe('<h3>From the viewer</h3>')
    // A tour's stops reach the page's status region (T5).
    opts.onTourStop({ n: 2, of: 2, caption: 'Last.' })
    expect(document.querySelector('.wx-sr')!.textContent).toBe('Stop 2 of 2: Last.')
    expect(document.querySelector('.wx-title')!.textContent).toBe('Termpolis, exported from Termpolis on 2026-11-21 · commit abc1234')
  })

  it('makes the panels glass only over a city a GPU draws at High, from the tier the engine reports (look spec 3.7)', async () => {
    writePage()
    const viewer = fakeViewer()
    let onTier: (t: string) => void = () => undefined
    // The engine says its first tier while it is made, before the page has the viewer.
    createWorldViewer.mockImplementation((_host: HTMLElement, o: { onTier: (t: string) => void }) => { onTier = o.onTier; o.onTier('low'); return viewer })
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    const solid = (): boolean => (document.querySelector('.wx-page') as HTMLElement).hasAttribute('data-solid')
    expect(solid()).toBe(true)
    onTier('high')
    expect(solid()).toBe(false)
    onTier('flat')
    expect(solid()).toBe(true)
    onTier('high')
    // Restored in software (a lost GPU): opaque, with no blur, whatever the tier.
    viewer.drawn.mockReturnValue({ ...DRAWN, software: true, perf: { ...DRAWN.perf } })
    viewer.lose('restored')
    expect(solid()).toBe(true)
  })

  it('reports what the city drew to the page\'s tests (window.__worldExport.view), and null with no city', async () => {
    writePage()
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(window.__worldExport.view()).toEqual({ software: false, tier: 'high', auto: true, shaderErrors: 0, frames: 3 })
    // what the city reports now, read each time: its tier stepped down, chosen by hand, a frame later
    const viewer = createWorldViewer.mock.results[0].value as ReturnType<typeof fakeViewer>
    viewer.drawn.mockReturnValue({ software: true, frames: 9, shaderErrors: 1, perf: { tier: 'low', auto: false } })
    expect(window.__worldExport.view()).toEqual({ software: true, tier: 'low', auto: false, shaderErrors: 1, frames: 9 })
    document.body.innerHTML = ''
    writePage()
    hasWebGL.mockReturnValue(false)
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(window.__worldExport.view()).toBeNull()
  })

  it('sets window.__worldExport at once, read-only, and reports the state', async () => {
    writePage()
    await boot()
    const handle = window.__worldExport
    expect(handle.state()).toBe('loading')
    expect(() => { (window as { __worldExport: unknown }).__worldExport = null }).toThrow()
    expect(window.__worldExport).toBe(handle)
    expect(() => { (handle as { state: unknown }).state = null }).toThrow()
    expect(await handle.ready).toBe('keyword')
    expect(handle.state()).toBe('keyword')
  })

  it('shows the 2D map without WebGL, and Ask still works', async () => {
    writePage()
    hasWebGL.mockReturnValue(false)
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(createWorldViewer).not.toHaveBeenCalled()
    const map = document.querySelector('.wx-map2d') as HTMLElement
    expect(map.hidden).toBe(false)
    expect(map.querySelector('[data-kind="building"][data-id="b1"]')).not.toBeNull()
    const ids = await ask('memory')
    expect(ids.length).toBeGreaterThan(0)
    ;(document.querySelector('.wx-ask-pick') as HTMLButtonElement).click()
    expect((document.querySelector('.wx-card') as HTMLElement).hidden).toBe(false)
  })

  it('starts smart Ask only after the first frame has painted', async () => {
    writePage({ smart: true })
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => { frames.push(cb); return frames.length }))
    await boot()
    await vi.waitFor(() => expect(frames).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 5))
    expect(startSmartAsk).not.toHaveBeenCalled()
    expect(window.__worldExport.state()).toBe('loading')
    frames[0](0)
    expect(startSmartAsk).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(startSmartAsk).toHaveBeenCalledTimes(1))
    expect(await window.__worldExport.ready).toBe('smart')
    expect(await ask('anything')).toHaveLength(Math.min(5, askEntries(minimal()).length))
  })

  it('starts smart Ask only once the city is built and drawn, not at the first frame of the page', async () => {
    writePage({ smart: true })
    let building = true
    createWorldViewer.mockImplementation(() => ({ ...fakeViewer(), loading: () => building }))
    await boot()
    await new Promise((r) => setTimeout(r, 120))
    expect(startSmartAsk).not.toHaveBeenCalled()
    building = false
    await vi.waitFor(() => { expect(startSmartAsk).toHaveBeenCalledTimes(1) })
  })

  it('never starts smart Ask on a page without the model block', async () => {
    writePage({ smart: true, skip: ['model'] })
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    await new Promise((r) => setTimeout(r, 20))
    expect(startSmartAsk).not.toHaveBeenCalled()
  })

  it('never starts smart Ask on a page with the model but no vectors', async () => {
    writePage({ smart: true, skip: ['askvec'] })
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(startSmartAsk).not.toHaveBeenCalled()
  })

  it('says failed when smart Ask cannot start, and keeps keyword search', async () => {
    writePage({ smart: true })
    startSmartAsk.mockRejectedValue(new Error('no wasm'))
    await boot()
    expect(await window.__worldExport.ready).toBe('failed')
    expect(document.querySelector('.wx-ask-status')!.textContent).toContain("couldn't start")
    expect((await ask('memory')).length).toBeGreaterThan(0)
  })

  it('searches the world itself when the page has no ask block', async () => {
    writePage({ skip: ['ask'] })
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(await ask('memory')).toContain('b2')
  })

  it('waits for the document when the script runs before it has loaded', async () => {
    writePage()
    Object.defineProperty(document, 'readyState', { value: 'loading', configurable: true })
    try {
      await boot()
      await new Promise((r) => setTimeout(r, 5))
      expect(document.querySelector('.wx-page')).toBeNull()
      document.dispatchEvent(new Event('DOMContentLoaded'))
      expect(await window.__worldExport.ready).toBe('keyword')
      expect(document.querySelector('.wx-page')).not.toBeNull()
    } finally {
      delete (document as { readyState?: string }).readyState
    }
  })

  it.each([
    ['no world block', { skip: ['world'] }],
    ['no meta block', { skip: ['meta'] }],
    ['a world that does not validate', { doc: { nope: true } as unknown as WorldDoc }],
  ])('shows that the page is damaged, with %s', async (_, opts) => {
    writePage(opts)
    await boot()
    expect(await window.__worldExport.ready).toBe('failed')
    expect(window.__worldExport.state()).toBe('failed')
    visibleBroken()
    expect(createWorldViewer).not.toHaveBeenCalled()
  })

  it.each([undefined, {}])('says the browser is too old, not that the data is damaged, without DecompressionStream (%j)', async (missing) => {
    writePage()
    vi.stubGlobal('DecompressionStream', missing)
    const blockRead = vi.spyOn(document, 'getElementById')
    await boot()
    expect(await window.__worldExport.ready).toBe('failed')
    expect(window.__worldExport.state()).toBe('failed')
    expect(document.querySelector('.wx-page')).toBeNull()
    const p = document.querySelector('.wx-broken') as HTMLElement
    expect(p.textContent).toBe('This browser is too old to open this Lumopolis page. Open it in Chrome or Edge 80 or later, Firefox 113 or later, or Safari 16.4 or later.')
    // In the first theme's palette: the opaque panel, its holo edge and the palette's ink (look spec 3.7).
    const css = Array.from(document.querySelectorAll('style'), (s) => s.textContent).join('')
    expect(css).toContain(`.wx-broken{margin:32px auto;max-width:560px;padding:16px 20px;border-radius:10px;border:1px solid ${PANEL_BORDER};background:${PANEL_SOLID};color:${PALETTES[DEFAULT_THEME].ink};`)
    expect(p.getAttribute('style')).toBeNull()
    expect(p.parentElement).toBe(document.body)
    expect(document.querySelectorAll('.wx-broken')).toHaveLength(1)
    // Checked before any block is read, and nothing is mounted.
    expect(blockRead).not.toHaveBeenCalled()
    expect(createWorldViewer).not.toHaveBeenCalled()
  })

  it.each([
    ['dirty as text', { ...META, dirty: 'false' }],
    ['no head7', { project: 'P', exportedOn: '2026-11-21', dirty: false }],
    ['a numeric proposalId', { ...META, proposalId: 7 }],
    ['a meta that is not an object', ['P']],
    ['a meta that is a string', 'P'],
  ])('shows the damaged-page message on a meta block with %s', async (_, meta) => {
    writePage({ replace: { meta: meta as object } })
    await boot()
    expect(await window.__worldExport.ready).toBe('failed')
    visibleBroken()
  })

  it('takes a meta block with a proposalId', async () => {
    writePage({ replace: { meta: { ...META, proposalId: 'p1' } } })
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
  })

  it('falls back to the 2D map, with Ask working, when the 3D viewer cannot be created', async () => {
    writePage()
    createWorldViewer.mockImplementation(() => { throw new Error('Error creating WebGL context.') })
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(document.querySelector('.wx-broken')).toBeNull()
    expect((document.querySelector('.wx-map2d') as HTMLElement).hidden).toBe(false)
    expect(document.querySelector('[data-control="map2d"]')).toBeNull()
    expect((await ask('memory')).length).toBeGreaterThan(0)
  })

  it('disposes the viewer and falls back to the 2D map when loading the world into it throws', async () => {
    writePage()
    const broken = fakeViewer()
    broken.load.mockImplementation(() => { throw new Error('context lost') })
    createWorldViewer.mockImplementation(() => broken)
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(broken.dispose).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.wx-broken')).toBeNull()
    expect((document.querySelector('.wx-map2d') as HTMLElement).hidden).toBe(false)
    expect((document.querySelector('.wx-view') as HTMLElement).childElementCount).toBe(0)
    expect((await ask('memory')).length).toBeGreaterThan(0)
  })

  it('still falls back to the 2D map when wiring the viewer and disposing it both throw', async () => {
    writePage()
    const broken = fakeViewer()
    broken.setLayers.mockImplementation(() => { throw new Error('no scene') })
    broken.dispose.mockImplementation(() => { throw new Error('no renderer') })
    createWorldViewer.mockImplementation(() => broken)
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect((document.querySelector('.wx-map2d') as HTMLElement).hidden).toBe(false)
  })

  it.each([
    ['the Ask box cannot be made', (): void => { mountAskBox.mockImplementation(() => { throw new Error('ask box') }) }],
    ['the page cannot take the Ask box', (): void => {
      mountAskBox.mockImplementation((...args: Parameters<typeof AskBoxModule.mountAskBox>) => {
        const box = actualAskBox(...args)
        Object.defineProperty(box, 'state', { get: () => { throw new Error('state') } })
        return box
      })
    }],
  ])('never loads the model after a failed boot on a smart page (%s), and leaves no unhandled rejection', async (_name, breakIt) => {
    writePage({ smart: true })
    breakIt()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => { frames.push(cb); return frames.length }))
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      await boot()
      expect(await window.__worldExport.ready).toBe('failed')
      visibleBroken()
      await vi.waitFor(() => expect(frames).toHaveLength(1))
      frames[0](0)
      await new Promise((r) => setTimeout(r, 20))
      expect(startSmartAsk).not.toHaveBeenCalled()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('removes the page and shows the damaged-page message on top for any other failure after the page is built', async () => {
    writePage()
    mountAskBox.mockImplementation(() => { throw new Error('ask box') })
    const onDocument = vi.spyOn(document, 'removeEventListener')
    const onWindow = vi.spyOn(window, 'removeEventListener')
    await boot()
    expect(await window.__worldExport.ready).toBe('failed')
    visibleBroken()
    const viewer = createWorldViewer.mock.results[0].value as ReturnType<typeof fakeViewer>
    expect(viewer.dispose).toHaveBeenCalledTimes(1)
    // the disposed city reports nothing
    expect(window.__worldExport.view()).toBeNull()
    // The removed page's listeners go with it.
    expect(onDocument).toHaveBeenCalledWith('keydown', expect.any(Function))
    expect(onWindow).toHaveBeenCalledWith('resize', expect.any(Function))
  })

  it.each([
    ['an ask block that is not gzip', (): void => { writePage({ smart: true }); corruptBlock('ask') }],
    ['an ask block whose entries are not a list', (): void => { writePage({ smart: true, replace: { ask: { version: 1, entries: 'x', dim: 4, scales: [] } } }) }],
    ['an ask block whose entries are not entries', (): void => { writePage({ smart: true, replace: { ask: { version: 1, entries: [{ id: 'b1' }], dim: 4, scales: [1] } } }) }],
    ['an ask block whose entries hold a null', (): void => { writePage({ smart: true, replace: { ask: { version: 1, entries: [null], dim: 4, scales: [1] } } }) }],
    ['an ask block without scales', (): void => { writePage({ smart: true, replace: { ask: { version: 1, entries: askEntries(minimal()), dim: 4 } } }) }],
    ['an askvec block that is not gzip', (): void => { writePage({ smart: true }); corruptBlock('askvec') }],
    ['an askvec block of the wrong size', (): void => { writePage({ smart: true, replace: { askvec: new Uint8Array(3) } }) }],
    ['an ask block whose scales do not match its entries', (): void => { writePage({ smart: true, replace: { ask: { version: 1, entries: askEntries(minimal()), dim: 4, scales: [1] } } }) }],
  ])('loads the page keyword-only from the world itself with %s', async (_, write) => {
    write()
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(startSmartAsk).not.toHaveBeenCalled()
    expect(document.querySelector('.wx-broken')).toBeNull()
    expect(createWorldViewer).toHaveBeenCalledTimes(1)
    expect(await ask('memory')).toContain('b2')
  })

  it.each([false, true])('makes no fetch, XHR, WebSocket or Worker call (model block: %s)', async (smart) => {
    const fetchSpy = vi.fn()
    const xhr = vi.fn()
    const ws = vi.fn()
    const worker = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('XMLHttpRequest', xhr)
    vi.stubGlobal('WebSocket', ws)
    vi.stubGlobal('Worker', worker)
    // The real smart Ask and the real onnxruntime-web, on the page's (bogus) wasm and model bytes: ORT fails to start
    // at wasm compile, so this proves nothing about the model-load or embed paths. Dropping env.wasm.wasmBinary would
    // not reach the network under vitest either; smartAsk.test.ts ("sets numThreads 1, proxy false ...") guards the
    // settings, and the check below proves the real ORT module got them here.
    startSmartAsk.mockImplementation(actualStart)
    writePage({ smart })
    await boot()
    expect(await window.__worldExport.ready).toBe(smart ? 'failed' : 'keyword')
    await ask('memory')
    expect(startSmartAsk).toHaveBeenCalledTimes(smart ? 1 : 0)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(xhr).not.toHaveBeenCalled()
    expect(ws).not.toHaveBeenCalled()
    expect(worker).not.toHaveBeenCalled()
    if (smart) {
      expect(ortWasm.env.wasm.numThreads).toBe(1)
      expect(ortWasm.env.wasm.proxy).toBe(false)
      expect(Array.from(ortWasm.env.wasm.wasmBinary as Uint8Array)).toEqual([0, 97, 115, 109, 1, 0, 0, 0, 9, 9, 9])
    }
  })
})

describe('boot with the on-page AI', () => {
  const aiBlocks = { brain: { v: 1, id: 'smollm2-135m', chunks: 1, bytes: 3 }, brainwasm: new Uint8Array([0, 97, 115, 109]), brain0: new Uint8Array([1, 2, 3]) }
  const fakeBrain = () => {
    const session = { complete: vi.fn(async () => JSON.stringify({ answer: 'Memory is a part.', cites: ['E1'] })), dispose: vi.fn(async () => undefined) }
    return { session, brain: { start: vi.fn(async () => session) } }
  }
  afterEach(() => { delete (window as { __worldExportAi?: unknown }).__worldExportAi })

  it('has no AI handle and no AI row on a page without the AI blocks, even when the runtime is there', async () => {
    writePage()
    vi.stubGlobal('TermpolisBrain', fakeBrain().brain)
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(window.__worldExportAi).toBeUndefined()
    expect(document.querySelector('.wx-ask-ai')).toBeNull()
  })

  it('has no AI on a page whose blocks are there but whose AI runtime script is not', async () => {
    writePage({ replace: aiBlocks })
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(window.__worldExportAi).toBeUndefined()
    expect(document.querySelector('.wx-ask-ai')).toBeNull()
  })

  it('loads the AI in the background after the first paint, while search answers at once', async () => {
    writePage({ replace: aiBlocks })
    const f = fakeBrain()
    vi.stubGlobal('TermpolisBrain', f.brain)
    await boot()
    expect(await window.__worldExport.ready).toBe('keyword')
    expect(document.querySelector('.wx-ask-ai-state')).not.toBeNull()
    expect((await ask('memory')).length).toBeGreaterThan(0)
    const handle = window.__worldExportAi as NonNullable<Window['__worldExportAi']>
    expect(await handle.ready).toBe('ready')
    expect(handle.state()).toBe('ready')
    expect(handle.stats().state).toBe('ready')
    expect(f.brain.start).toHaveBeenCalledTimes(1)
    expect((f.brain.start.mock.calls[0] as unknown as [{ model: Blob }])[0].model.size).toBe(3)
    expect(() => { (handle as { state: unknown }).state = null }).toThrow()
  })

  it('waits for smart Ask to settle before it loads the AI, and loads it when smart Ask failed', async () => {
    writePage({ smart: true, replace: aiBlocks })
    const f = fakeBrain()
    vi.stubGlobal('TermpolisBrain', f.brain)
    let release!: (v: unknown) => void
    startSmartAsk.mockReturnValue(new Promise((_, reject) => { release = reject }))
    await boot()
    await vi.waitFor(() => expect(startSmartAsk).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 30))
    expect(f.brain.start).not.toHaveBeenCalled()
    release(new Error('no model'))
    expect(await window.__worldExport.ready).toBe('failed')
    expect(await (window.__worldExportAi as NonNullable<Window['__worldExportAi']>).ready).toBe('ready')
  })

  it('stops the AI with a page that failed to boot', async () => {
    writePage({ replace: aiBlocks })
    const f = fakeBrain()
    vi.stubGlobal('TermpolisBrain', f.brain)
    mountAskBox.mockImplementationOnce(() => { throw new Error('ask box') })
    await boot()
    await window.__worldExport.ready
    visibleBroken()
    const handle = window.__worldExportAi as NonNullable<Window['__worldExportAi']>
    expect(await handle.ready).toBe('stopped')
    expect(f.brain.start).not.toHaveBeenCalled()
  })
})
