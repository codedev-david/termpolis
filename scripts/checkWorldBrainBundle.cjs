#!/usr/bin/env node
// Checks dist-world/world-brain.js, the on-page AI runtime an exported page made with "Include on-page AI" inlines in
// ONE classic <script> beside world-export.js (npm run build:world-viewer runs it after the brain pass of
// vite.world.config.ts). It fails when the script:
//   - contains "</script", "<!--", "import(" or "import.meta" (the export check's rules: the inline script must end
//     where the page says, and a classic script has no module loader);
//   - lacks TermpolisBrain (the global the page's runtime reads) or __tpWasmBytes (the patched loader that takes the
//     wasm bytes from the page; without it wllama would fetch the wasm and the page's CSP would refuse);
//   - still starts a module worker (the patched classic worker is the only kind a blob: URL can run under the CSP);
//   - names a font or asset by an http(s) URL, apart from wllama's own compatibility-mode wasm on a CDN (the build
//     carries the string; no path of the page ever reaches it: compat needs a `compat` option the page never passes);
//   - is bigger than MAX_BYTES: measured 105,320 bytes on 2026-12-17 (wllama 4.1.0 and the wrapper), plus about 25%.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { assetProblems } = require('./checkWorldExportBundle.cjs')

const MAX_BYTES = 130_000
const COMPAT_CDN = /https:\/\/cdn\.jsdelivr\.net\/npm\/@wllama\/wllama-compat@[\w.-]+\/wasm\/wllama\.wasm/g

const RULES = [
  { re: /<\/script/i, why: 'contains "</script", which would end the inline <script> early' },
  { re: /<!--/, why: 'contains "<!--", which with a later "<script" stops "</script>" from ending the inline <script>' },
  { re: /import\(/, why: 'contains "import(", and a classic inline script has no module loader' },
  { re: /import\.meta/, why: 'contains "import.meta", which a classic script does not have' },
  { re: /type\s*:\s*["']module["']/, why: 'starts a module worker, which a blob: URL cannot run under the page\'s CSP' },
]
const MUST_HAVE = [
  ['TermpolisBrain', 'does not define TermpolisBrain, the global the page reads'],
  ['__tpWasmBytes', 'lacks the patched wasm loader (__tpWasmBytes): wllama would fetch its wasm, which the page\'s CSP refuses'],
]

/** The problems with `dir`/world-brain.js (an empty list when it is fine). */
function checkBrainBundle(dir, maxBytes = MAX_BYTES) {
  const file = path.join(dir, 'world-brain.js')
  if (!fs.existsSync(file)) return [`${file} is missing: run the brain pass (vite build -c vite.world.config.ts --mode brain)`]
  const text = fs.readFileSync(file, 'utf8')
  const problems = RULES.filter((r) => r.re.test(text)).map((r) => `world-brain.js ${r.why}`)
  for (const [needle, why] of MUST_HAVE) if (!text.includes(needle)) problems.push(`world-brain.js ${why}`)
  problems.push(...assetProblems('world-brain.js', text.replace(COMPAT_CDN, '')))
  const size = Buffer.byteLength(text, 'utf8')
  if (size > maxBytes) problems.push(`world-brain.js is ${size} bytes, over the ${maxBytes}-byte bound`)
  return problems
}

function main(dir = path.join(__dirname, '..', 'dist-world')) {
  const problems = checkBrainBundle(dir)
  for (const p of problems) console.error(`checkWorldBrainBundle: ${p}`)
  if (problems.length === 0) console.log(`checkWorldBrainBundle: ${path.join(dir, 'world-brain.js')} is fine`)
  return problems.length === 0 ? 0 : 1
}

if (require.main === module) process.exit(main())

module.exports = { checkBrainBundle, main, MAX_BYTES }
