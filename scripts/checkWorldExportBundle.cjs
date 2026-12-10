#!/usr/bin/env node
// Checks dist-world/world-export.js, the runtime an exported Lumopolis page inlines in ONE classic <script>
// (npm run build:world-viewer runs it after the export pass of vite.world.config.ts). It fails when the script:
//   - contains "</script" in any case: the HTML parser would end the inline script there;
//   - contains "<!--": inside a script, "<!--" then "<script" puts the HTML parser in its double-escaped state,
//     where "</script>" no longer ends the script;
//   - contains "import(" or "import.meta": a classic inline script has no module loader and no import.meta,
//     and the page's CSP allows no request a dynamic import could make;
//   - is bigger than MAX_BYTES: the keyword-only page has a size budget, and a jump means something new got bundled;
//   - lacks MARKER (HOLO_SLAB, the slab shader's define): the Holotable shaders are not in the page's engine;
//   - names a font or an asset by an http(s) URL (assetProblems): the page can fetch nothing (its CSP), so it would
//     draw without it. Namespace, documentation and link URLs (the W3C's, Three.js's, termpolis.com) are fine.
// It also fails when dist-world holds a .wasm file at any depth (Vite emits assets under assets/): the page carries
// the ORT wasm as a data block, so a wasm the build emitted means ORT is still looking for it by URL.
'use strict'
const fs = require('node:fs')
const path = require('node:path')

/**
 * The size bound in bytes: measured size plus about 10%.
 * 723,740 on 2026-11-21 (Three.js, the engine, ORT glue, the runtime) gave 800,000.
 * Raised to 880,000 on 2026-12-09 for LOOK-B (Holotable replaces Neon as the default look): main measured 778,086
 * and LOOK-B 802,344 (+24,258, +3.1%). By source module before minifying: themes.ts +29.7 KB (the Holotable stage,
 * hologram slabs and hex plates), three's BufferGeometryUtils mergeGeometries +6.9 KB (the slab hexagon), threeRenderer.ts
 * +0.7 KB, the rest under 1 KB. All of it is the look the exported page renders; nothing renderer-only or test-only came in.
 * LOOK-C will grow the export again (export parity) and must justify any further bump.
 */
const MAX_BYTES = 880_000

/** What the Holotable shaders leave in a bundle: the slab shader's define (themes.ts, HOLO_SLAB). */
const MARKER = 'HOLO_SLAB'

/** Font and asset URLs, which an offline page cannot load. */
const ASSET_RULES = [
  { re: /fonts\.(?:googleapis|gstatic)\.com/i, why: 'loads a web font' },
  { re: /url\(\s*['"]?https?:/i, why: 'has a CSS url() to an http(s) address' },
  { re: /https?:\/\/[^\s"'`)]+\.(?:woff2?|ttf|otf|eot|png|jpe?g|gif|webp|svg|css|wasm|glb|gltf|ktx2|hdr)(?=[?#\s"'`)]|$)/i, why: 'names a font or asset by an http(s) URL' },
]

/** The problems a bundle's `text` has with fonts and assets, each starting with its `name`. */
function assetProblems(name, text) {
  return ASSET_RULES.filter((r) => r.re.test(text)).map((r) => `${name} ${r.why}, which the page cannot fetch`)
}

const RULES = [
  { re: /<\/script/i, why: 'contains "</script", which would end the inline <script> early' },
  { re: /<!--/, why: 'contains "<!--", which with a later "<script" stops "</script>" from ending the inline <script>' },
  { re: /import\(/, why: 'contains "import(", and a classic inline script has no module loader' },
  { re: /import\.meta/, why: 'contains "import.meta", which a classic script does not have' },
]

/** Every file under `dir`, as paths relative to it. */
function filesUnder(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? filesUnder(dir, path.join(rel, e.name)) : [path.join(rel, e.name)]))
}

/** The problems with `dir`/world-export.js (an empty list when it is fine). */
function checkBundle(dir, maxBytes = MAX_BYTES) {
  const file = path.join(dir, 'world-export.js')
  if (!fs.existsSync(file)) return [`${file} is missing: run the export pass (vite build -c vite.world.config.ts --mode export)`]
  const text = fs.readFileSync(file, 'utf8')
  const problems = RULES.filter((r) => r.re.test(text)).map((r) => `world-export.js ${r.why}`)
  if (!text.includes(MARKER)) problems.push(`world-export.js lacks the ${MARKER} marker: the Holotable shaders are not in it`)
  problems.push(...assetProblems('world-export.js', text))
  const size = Buffer.byteLength(text, 'utf8')
  if (size > maxBytes) problems.push(`world-export.js is ${size} bytes, over the ${maxBytes}-byte bound`)
  for (const name of filesUnder(dir)) {
    if (/\.wasm$/i.test(name)) problems.push(`${name} was emitted beside the script: the page carries the wasm itself`)
  }
  return problems
}

function main(dir = path.join(__dirname, '..', 'dist-world')) {
  const problems = checkBundle(dir)
  for (const p of problems) console.error(`checkWorldExportBundle: ${p}`)
  if (problems.length === 0) console.log(`checkWorldExportBundle: ${path.join(dir, 'world-export.js')} is fine`)
  return problems.length === 0 ? 0 : 1
}

if (require.main === module) process.exit(main())

module.exports = { assetProblems, checkBundle, main, MARKER, MAX_BYTES }
