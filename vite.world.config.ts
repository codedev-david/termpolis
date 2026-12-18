// Standalone Lumopolis bundles (npm run build:world-viewer), for termpolis.com and anything else
// that embeds the world view outside the Electron app. Each file is built in its OWN vite pass, so
// Rollup can never share a chunk between two of them, whatever module they come to have in common:
//   (default mode)  dist-world/world-viewer.js   ESM, Three.js inlined: createWorldViewer, hasWebGL,
//                                                the cards, renderFallback and validateWorld. One
//                                                self-contained file. The only pass that empties
//                                                dist-world, so it must run first.
//   --mode validate dist-world/world-validate.js ESM, validateWorld only, no Three.js, importable
//                                                from Node (the website's validator script).
//   --mode export   dist-world/world-export.js   one classic IIFE, the runtime an exported world page
//                                                inlines (src/world-export/boot.ts): engine,
//                                                Three.js, controls, Ask and onnxruntime-web's wasm
//                                                glue.
//   --mode brain    dist-world/world-brain.js    one classic IIFE (globalThis.TermpolisBrain): wllama, the
//                                                on-page AI runtime an export made with "Include on-page AI"
//                                                inlines BESIDE world-export.js (src/world-export/brain).
// The validate, export and brain passes never empty dist-world. scripts/checkWorldExportBundle.cjs checks
// the export file (and the brain file) can sit inside an inline <script>; scripts/checkWorldStandalone.cjs
// checks that dist-world holds exactly those four .js files and that the two ESM files have no import.
import { resolve } from 'path'
import { defineConfig, type Plugin } from 'vite'

const VALIDATE = resolve(__dirname, 'src/shared/world/validate.ts')
const ENGINE_INDEX = resolve(__dirname, 'src/renderer/src/world/engine/index.ts')
const EXPORT_ENTRY = resolve(__dirname, 'src/world-export/boot.ts')
const BRAIN_ENTRY = resolve(__dirname, 'src/world-export/brain/entry.ts')

// onnxruntime-web's wasm bundle (ort.wasm.bundle.min.mjs, what 'onnxruntime-web/wasm' resolves to) keeps one
// non-literal dynamic import: the loader that fetches the wasm glue module from a URL when the glue is not
// embedded. Rollup cannot inline an import of a runtime string, so it would survive into the IIFE as `import(n)`,
// which a classic inline script under the page's CSP can never use. The page never reaches it: with
// env.wasm.wasmBinary set, numThreads 1 and import.meta.url defined as "" (below), ORT picks the glue embedded
// in the same bundle. The loader is replaced by a throw, so the bundle holds no import( at all and the check
// script can keep refusing one. The exact text must be found: an ORT upgrade that changes it fails the build
// here rather than shipping a page that tries to load a module.
const ORT_WASM_BUNDLE = /onnxruntime-web[\\/]dist[\\/]ort\.wasm\.bundle\.min\.mjs$/
const ORT_GLUE_IMPORT = 'await import(/*webpackIgnore:true*/ /*@vite-ignore*/n)'
const ORT_GLUE_THROW = 'await (()=>{throw new Error("The exported page has no module loader")})()'
export function ortNoDynamicImport(): Plugin {
  return {
    name: 'termpolis:world-export-ort-no-dynamic-import',
    transform(code, id) {
      if (!ORT_WASM_BUNDLE.test(id.replace(/\?.*$/, ''))) return null
      if (code.split(ORT_GLUE_IMPORT).length !== 2) {
        throw new Error(`world-export: expected exactly one "${ORT_GLUE_IMPORT}" in ${id}; onnxruntime-web changed, update ortNoDynamicImport`)
      }
      return { code: code.replace(ORT_GLUE_IMPORT, ORT_GLUE_THROW), map: null }
    },
  }
}

// wllama (the on-page AI's WebAssembly runtime) needs two changes to work inside an exported page, both made here so
// node_modules stays untouched. The exact text must be found once: a wllama upgrade that changes it fails the build
// here rather than shipping a page whose AI cannot start.
//  1. It starts its worker as a MODULE worker. A page opened from a file can only start a worker from a blob: URL, and
//     a module worker from a blob: URL is refused under the page's CSP; a classic one is not. The worker's code has no
//     import or export, so it runs as a classic script.
//  2. It fetches its wasm by URL from the main thread, which the page's CSP (connect-src 'none') forbids. The page
//     already holds the bytes (its `brainwasm` block), so the loader takes them from globalThis.__tpWasmBytes, which
//     src/world-export/brain/createBrain.ts sets while a model loads and removes after.
const WLLAMA_ESM = /@wllama[\\/]wllama[\\/]esm[\\/]index\.js$/
const WLLAMA_WORKER = 'new Worker(workerURL, { type: "module" })'
const WLLAMA_WORKER_CLASSIC = 'new Worker(workerURL)'
const WLLAMA_FETCH = 'const url = this.resources.wasmPath;'
const WLLAMA_FETCH_BYTES = `${WLLAMA_FETCH} const tpBytes = globalThis.__tpWasmBytes; if (tpBytes) return yield WebAssembly.compile(tpBytes);`
export function brainWasmPatch(): Plugin {
  return {
    name: 'termpolis:world-export-brain-patch',
    transform(code, id) {
      if (!WLLAMA_ESM.test(id.replace(/\?.*$/, ''))) return null
      for (const text of [WLLAMA_WORKER, WLLAMA_FETCH]) {
        if (code.split(text).length !== 2) {
          throw new Error(`world-export: expected exactly one "${text}" in ${id}; @wllama/wllama changed, update brainWasmPatch`)
        }
      }
      return { code: code.replace(WLLAMA_WORKER, WLLAMA_WORKER_CLASSIC).replace(WLLAMA_FETCH, WLLAMA_FETCH_BYTES), map: null }
    },
  }
}

// The exported page's runtime: one classic script, so nothing may be split off or loaded later.
const exportPass = defineConfig({
  publicDir: false,
  plugins: [ortNoDynamicImport()],
  // A classic script has no import.meta. ORT reads import.meta.url to find its files; an empty URL keeps
  // it on the bytes the page hands it (env.wasm.wasmBinary) and stops the wasm being emitted as an asset.
  define: { 'import.meta.url': '""' },
  build: {
    outDir: 'dist-world',
    emptyOutDir: false,
    target: 'es2020',
    sourcemap: false,
    reportCompressedSize: false,
    lib: {
      entry: EXPORT_ENTRY,
      formats: ['iife'],
      name: 'TermpolisWorldExport',
      fileName: () => 'world-export.js',
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})

// The on-page AI runtime: one classic script that defines globalThis.TermpolisBrain, inlined beside the export runtime.
const brainPass = defineConfig({
  publicDir: false,
  plugins: [brainWasmPatch()],
  define: { 'import.meta.url': '""' },
  build: {
    outDir: 'dist-world',
    emptyOutDir: false,
    target: 'es2020',
    sourcemap: false,
    reportCompressedSize: false,
    lib: {
      entry: BRAIN_ENTRY,
      formats: ['iife'],
      name: 'TermpolisBrainBundle',
      fileName: () => 'world-brain.js',
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})

// One ESM single-entry pass. A lone entry cannot be split into chunks.
function esmPass(entry: string, file: string, emptyOutDir: boolean) {
  return defineConfig({
    publicDir: false,
    build: {
      outDir: 'dist-world',
      emptyOutDir,
      target: 'es2020',
      sourcemap: false,
      reportCompressedSize: false,
      lib: { entry, formats: ['es'], fileName: () => file },
    },
  })
}

const viewerPass = esmPass(ENGINE_INDEX, 'world-viewer.js', true)
const validatePass = esmPass(VALIDATE, 'world-validate.js', false)

export default defineConfig(({ mode }) => (mode === 'export' ? exportPass : mode === 'brain' ? brainPass : mode === 'validate' ? validatePass : viewerPass))
