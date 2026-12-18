// "Include on-page AI" on the main side: where the AI's files are, what they add to the page, the page that carries
// them (its CSP is the one change to the policy), and every way the export can decline or stop before it writes.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_TOO_BIG, AI_UNAVAILABLE } from '../../src/shared/world/ask/pageAiCopy'
import { AI_CHUNK_BYTES, isBrainMeta } from '../../src/shared/world/ask/pageAiBlocks'
import { PAGE_AI_MODEL } from '../../src/shared/world/ask/pageAiModel'
import type { SanitizeContext } from '../../src/shared/world/exportSanitize'
import type { WorldDoc } from '../../src/shared/world/types'
import {
  CANCELLED, EXPORT_CSP, EXPORT_CSP_AI, estimatePageAiBytes, exportPageHtml, exportPageLines, exportWorld, resolvePageAiAssets,
  type ExportDeps, type ExportFs, type PageAiAssets,
} from '../../src/main/world/export'

const blocksModule = vi.hoisted(() => ({ fits: undefined as undefined | ((n: number) => boolean), onSplit: undefined as undefined | (() => void) }))
vi.mock('../../src/shared/world/ask/pageAiBlocks', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/shared/world/ask/pageAiBlocks')>()
  return {
    ...real,
    pageFits: (n: number) => (blocksModule.fits ? blocksModule.fits(n) : real.pageFits(n)),
    splitModel: (m: Uint8Array, chunk?: number) => { blocksModule.onSplit?.(); return real.splitModel(m, chunk) },
  }
})

const HOME = 'C:/Users/someone'
const CTX: SanitizeContext = { root: `${HOME}/repos/shop`, home: HOME, userData: `${HOME}/AppData/Roaming/Termpolis` }
const TARGET = 'D:/out/Shop - Lumopolis.html'
const fixture = (): WorldDoc => JSON.parse(require('node:fs').readFileSync(join(__dirname, '..', 'fixtures', 'world', 'termpolis.world.json'), 'utf8')) as WorldDoc

const noise = (n: number, seed: number): Uint8Array => {
  const out = new Uint8Array(n)
  let x = seed
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; out[i] = x >> 16 }
  return out
}
const RUNTIME = '(function(){window.__exported=1})()\n'
const BRAIN_JS = '(function(){globalThis.TermpolisBrain={}})()\n'
const AI: PageAiAssets = { brainJs: 'R:/world-brain.js', wasm: 'R:/wllama.wasm', model: 'R:/page-ai/model.gguf' }
const WASM = noise(5_000, 3)
const MODEL = noise(1_000, 4)

function memFs(files: Record<string, Uint8Array | string>, over: { stat?: boolean; onRead?: (p: string) => void } = {}) {
  const store = new Map<string, Uint8Array | string>(Object.entries(files))
  const fs: ExportFs = {
    readFile: vi.fn(async (p: string) => {
      over.onRead?.(p)
      const f = store.get(p)
      if (f === undefined) throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' })
      return typeof f === 'string' ? Buffer.from(f) : f
    }),
    writeFile: vi.fn(async (p: string, data: string | Uint8Array) => { store.set(p, data) }),
    rename: vi.fn(async (from: string, to: string) => { store.set(to, store.get(from) as Uint8Array | string); store.delete(from) }),
    rm: vi.fn(async (p: string) => { store.delete(p) }),
    stat: vi.fn(async (p: string) => {
      const f = store.get(p)
      if (over.stat === false || f === undefined) throw new Error('stat')
      return { size: typeof f === 'string' ? Buffer.byteLength(f) : f.byteLength }
    }),
  }
  return { fs, store }
}

const FILES = { 'R:/world-export.js': RUNTIME, [AI.brainJs]: BRAIN_JS, [AI.wasm]: WASM, [AI.model]: MODEL }
function run(over: { files?: Record<string, Uint8Array | string>; ai?: PageAiAssets | null; pageAi?: boolean; signal?: AbortSignal; stat?: boolean; onRead?: (p: string) => void } = {}) {
  const mem = memFs(over.files ?? FILES, { stat: over.stat, onRead: over.onRead })
  const deps: ExportDeps = {
    assets: { runtimeJs: 'R:/world-export.js', ortWasm: '', modelDir: '', modelFile: '' },
    embed: async (t) => t.map(() => null),
    fs: mem.fs,
    signal: over.signal ?? new AbortController().signal,
    progress: () => undefined,
    ...(over.ai === undefined ? { ai: AI } : { ai: over.ai }),
  }
  const result = exportWorld({ doc: fixture(), ctx: CTX, title: 'Shop', smart: false, target: TARGET, exportedOn: '2026-12-17', ...(over.pageAi === false ? {} : { pageAi: true }) }, deps)
  return { mem, result }
}

const page = (mem: ReturnType<typeof memFs>): Buffer => Buffer.from(mem.store.get(TARGET) as Uint8Array)
const blockIds = (html: string): string[] => Array.from(html.matchAll(/<script type="application\/octet-stream" id="([a-z0-9]+)"/g), (m) => m[1])
const blockBytes = (html: string, id: string): Buffer => {
  const m = new RegExp(`id="${id}" data-enc="gz64">([A-Za-z0-9+/=]*)</script>`).exec(html)
  return gunzipSync(Buffer.from((m as RegExpExecArray)[1], 'base64'))
}

afterEach(() => {
  blocksModule.fits = undefined
  blocksModule.onSplit = undefined
})

describe('the page CSP', () => {
  it('differs from the default by blob: in script-src, and nothing else', () => {
    expect(EXPORT_CSP_AI).toBe("default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; connect-src 'none'")
    expect(EXPORT_CSP_AI.replace(' blob:', '')).toBe(EXPORT_CSP)
    expect(EXPORT_CSP).not.toContain('blob:')
  })

  it('is the default without the AI, byte for byte, and the AI one with it', () => {
    const plain = exportPageHtml({ title: 'Shop', blocks: [], runtimeJs: RUNTIME })
    expect(plain).toContain(`content="${EXPORT_CSP}"`)
    expect(plain).not.toContain('blob:')
    const lines = exportPageLines({ title: 'Shop', blocks: [], runtimeJs: RUNTIME, brainJs: BRAIN_JS })
    expect(lines.join('\n')).toContain(`content="${EXPORT_CSP_AI}"`)
    expect(exportPageLines({ title: 'Shop', blocks: [], runtimeJs: RUNTIME, brainJs: undefined }).join('\n')).toBe(plain)
  })

  it('puts the AI bundle in its own script before the runtime, and refuses one that could end its script early', () => {
    const html = exportPageLines({ title: 'Shop', blocks: [], runtimeJs: RUNTIME, brainJs: BRAIN_JS }).join('\n')
    expect(html.indexOf(`<script>${BRAIN_JS}</script>`)).toBeGreaterThan(-1)
    expect(html.indexOf(BRAIN_JS)).toBeLessThan(html.indexOf(RUNTIME))
    expect(() => exportPageLines({ title: 'Shop', blocks: [], runtimeJs: RUNTIME, brainJs: 'a</script>b' })).toThrow('AI bundle')
    expect(() => exportPageLines({ title: 'Shop', blocks: [], runtimeJs: RUNTIME, brainJs: 'a<!--b' })).toThrow('AI bundle')
  })
})

describe('resolvePageAiAssets', () => {
  const dirs: string[] = []
  const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'ai-')); dirs.push(d); return d }
  const put = (root: string, ...rel: string[]): void => {
    const file = join(root, ...rel)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, 'x')
  }
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

  it('finds the files packaged, beside the runtime and in models/page-ai', () => {
    const res = tmp()
    put(res, 'world-export', 'world-brain.js')
    put(res, 'world-export', 'wllama.wasm')
    put(res, 'models', PAGE_AI_MODEL.dir, PAGE_AI_MODEL.file)
    expect(resolvePageAiAssets({ resourcesPath: res, appPath: join(res, 'app') })).toEqual({
      brainJs: join(res, 'world-export', 'world-brain.js'), wasm: join(res, 'world-export', 'wllama.wasm'), model: join(res, 'models', PAGE_AI_MODEL.dir, PAGE_AI_MODEL.file),
    })
  })

  it('finds them in the project in dev', () => {
    const root = tmp()
    writeFileSync(join(root, 'package.json'), '{}')
    put(root, 'dist-world', 'world-brain.js')
    put(root, 'node_modules', '@wllama', 'wllama', 'esm', 'wasm', 'wllama.wasm')
    put(root, 'resources', 'models', PAGE_AI_MODEL.dir, PAGE_AI_MODEL.file)
    const found = resolvePageAiAssets({ appPath: root })
    expect(found?.brainJs).toBe(join(root, 'dist-world', 'world-brain.js'))
    expect(found?.model).toBe(join(root, 'resources', 'models', PAGE_AI_MODEL.dir, PAGE_AI_MODEL.file))
  })

  it('is null when any of the three is missing', () => {
    const root = tmp()
    writeFileSync(join(root, 'package.json'), '{}')
    put(root, 'dist-world', 'world-brain.js')
    put(root, 'node_modules', '@wllama', 'wllama', 'esm', 'wasm', 'wllama.wasm')
    expect(resolvePageAiAssets({ appPath: root })).toBeNull()
    expect(resolvePageAiAssets({ resourcesPath: join(root, 'none'), appPath: join(root, 'none') })).toBeNull()
  })
})

describe('estimatePageAiBytes', () => {
  it('is the weights as blocks plus the wasm, the bundle and the markup', async () => {
    const mem = memFs(FILES)
    const bytes = await estimatePageAiBytes(mem.fs, AI)
    const model = Math.ceil((Math.ceil(MODEL.byteLength * PAGE_AI_MODEL.gzipShare) / 3)) * 4
    expect(bytes).toBeGreaterThan(model)
    expect(bytes).toBeLessThan(model + 10_000 + BRAIN_JS.length + WASM.byteLength)
  })

  it('is null when a file cannot be measured', async () => {
    expect(await estimatePageAiBytes(memFs(FILES, { stat: false }).fs, AI)).toBeNull()
  })

  it('grows with the model, a block at a time', async () => {
    const big = memFs({ ...FILES, [AI.model]: new Uint8Array(AI_CHUNK_BYTES * 2 + 1) })
    const small = await estimatePageAiBytes(memFs(FILES).fs, AI)
    const larger = await estimatePageAiBytes(big.fs, AI)
    expect((larger as number) - (small as number)).toBeGreaterThan(AI_CHUNK_BYTES)
  })
})

describe('exportWorld with the on-page AI', () => {
  it('writes the AI blocks after the others, the AI bundle before the runtime, and the CSP with blob:', async () => {
    const { mem, result } = run()
    const r = await result
    const html = page(mem)
    expect(r).toEqual({ ok: true, path: TARGET, bytes: html.byteLength })
    const text = html.toString('utf8')
    expect(blockIds(text)).toEqual(['world', 'meta', 'ask', 'brain', 'brainwasm', 'brain0'])
    expect(text).toContain(`content="${EXPORT_CSP_AI}"`)
    expect(text.indexOf(`<script>${BRAIN_JS}</script>`)).toBeLessThan(text.indexOf(`<script>${RUNTIME}</script>`))
    const meta = JSON.parse(blockBytes(text, 'brain').toString('utf8')) as unknown
    expect(isBrainMeta(meta)).toBe(true)
    expect(meta).toEqual({ v: 1, id: PAGE_AI_MODEL.id, chunks: 1, bytes: MODEL.byteLength })
    expect(Buffer.compare(blockBytes(text, 'brainwasm'), Buffer.from(WASM))).toBe(0)
    expect(Buffer.compare(blockBytes(text, 'brain0'), Buffer.from(MODEL))).toBe(0)
  })

  it('cuts a model larger than a block into several, in order, that add up to the model', async () => {
    const model = noise(AI_CHUNK_BYTES + 5, 9)
    const { mem, result } = run({ files: { ...FILES, [AI.model]: model } })
    expect((await result).ok).toBe(true)
    const text = page(mem).toString('utf8')
    expect(blockIds(text).slice(3)).toEqual(['brain', 'brainwasm', 'brain0', 'brain1'].slice(0))
    expect(Buffer.concat([blockBytes(text, 'brain0'), blockBytes(text, 'brain1')]).equals(Buffer.from(model))).toBe(true)
  }, 60_000)

  it('leaves the page as it was without the option, and the CSP without blob:', async () => {
    const { mem, result } = run({ pageAi: false })
    expect((await result).ok).toBe(true)
    const text = page(mem).toString('utf8')
    expect(blockIds(text)).toEqual(['world', 'meta', 'ask'])
    expect(text).not.toContain('blob:')
    expect(text).toContain(`content="${EXPORT_CSP}"`)
    expect(text).not.toContain(BRAIN_JS)
  })

  it('says so, and writes nothing, when this copy does not carry the AI', async () => {
    for (const ai of [null, undefined]) {
      const mem = memFs(FILES)
      const r = await exportWorld(
        { doc: fixture(), ctx: CTX, title: 'Shop', smart: false, target: TARGET, exportedOn: '2026-12-17', pageAi: true },
        { assets: { runtimeJs: 'R:/world-export.js', ortWasm: '', modelDir: '', modelFile: '' }, embed: async (t) => t.map(() => null), fs: mem.fs, signal: new AbortController().signal, progress: () => undefined, ...(ai === null ? { ai } : {}) },
      )
      expect(r).toEqual({ ok: false, error: AI_UNAVAILABLE })
      expect(mem.fs.writeFile).not.toHaveBeenCalled()
    }
  })

  it('says so, and leaves no file, when one of the AI files cannot be read', async () => {
    for (const gone of [AI.brainJs, AI.wasm, AI.model]) {
      const { [gone]: _gone, ...files } = FILES
      void _gone
      const { mem, result } = run({ files })
      expect(await result).toEqual({ ok: false, error: AI_UNAVAILABLE })
      expect(mem.store.has(TARGET)).toBe(false)
    }
  })

  it('declines, and writes nothing, when the page would be too big for a browser', async () => {
    blocksModule.fits = () => false
    const { mem, result } = run()
    expect(await result).toEqual({ ok: false, error: AI_TOO_BIG })
    expect(mem.fs.writeFile).not.toHaveBeenCalled()
  })

  it('stops, and leaves no file, when the person cancels while the files are read', async () => {
    const ctl = new AbortController()
    const { mem, result } = run({ signal: ctl.signal, onRead: (p) => { if (p === AI.model) ctl.abort() } })
    expect(await result).toEqual({ ok: false, error: CANCELLED, cancelled: true })
    expect(mem.store.has(TARGET)).toBe(false)
  })

  it('stops, and leaves no file, when the person cancels while the blocks are compressed', async () => {
    const ctl = new AbortController()
    blocksModule.onSplit = () => ctl.abort()
    const { mem, result } = run({ signal: ctl.signal })
    expect(await result).toEqual({ ok: false, error: CANCELLED, cancelled: true })
    expect(mem.store.has(TARGET)).toBe(false)
  })

  it('stops after the first piece when the person cancels between pieces', async () => {
    const model = noise(AI_CHUNK_BYTES + 5, 9)
    const ctl = new AbortController()
    let reads = 0
    const { fs, store } = memFs({ ...FILES, [AI.model]: model })
    const gz = fs.readFile
    fs.readFile = vi.fn(async (p: string) => { const b = await gz(p); if (p === AI.model && ++reads === 1) setTimeout(() => ctl.abort(), 0); return b })
    const r = await exportWorld(
      { doc: fixture(), ctx: CTX, title: 'Shop', smart: false, target: TARGET, exportedOn: '2026-12-17', pageAi: true },
      { assets: { runtimeJs: 'R:/world-export.js', ortWasm: '', modelDir: '', modelFile: '' }, embed: async (t) => t.map(() => null), fs, signal: ctl.signal, progress: () => undefined, ai: AI },
    )
    expect(r).toEqual({ ok: false, error: CANCELLED, cancelled: true })
    expect(store.has(TARGET)).toBe(false)
  }, 60_000)

  it('reports the size of a page it wrote as bytes when the file cannot be measured', async () => {
    const { mem, result } = run({ stat: false })
    const r = await result
    expect(r).toEqual({ ok: true, path: TARGET, bytes: page(mem).byteLength })
  })
})
