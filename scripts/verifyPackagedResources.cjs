/**
 * Packaged Resources Verifier
 * ---------------------------
 * Asserts that the electron-builder output contains every file the app
 * depends on at runtime. Today this is mostly the MCP stdio adapter —
 * but because v1.11.5 shipped a broken installer (the adapter was
 * missing, the swarm silently failed with zero user-visible errors),
 * we want a hard fail-fast guard that runs on EVERY build. It also
 * asserts the reverse for build-time CSS tooling, which must NOT ship
 * (see verifyNoBuildTooling).
 *
 * This module is consumed two ways:
 *   1. electron-builder `afterPack` hook (called once per platform
 *      inside scripts/afterPack.cjs). Throws to fail the build.
 *   2. Standalone CLI: `node scripts/verifyPackagedResources.cjs <dir>`
 *      Used by the CI `package-verify` job and for local spot-checks.
 *
 * It is also unit-tested directly in tests/electron/verifyPackagedResources.test.ts.
 */
const fs = require('fs')
const path = require('path')

/**
 * Files that MUST exist under `<resources>/` inside the packaged app.
 * Paths are relative to the platform-specific Resources folder.
 *
 * Runtime references:
 *   - main/index.ts resolves via `path.join(process.resourcesPath, 'mcp-adapter', 'stdio-adapter.cjs')`
 *   - stdio-adapter.cjs is what Claude Code spawns via ~/.mcp.json.
 *     If it's missing, the swarm conductor has no MCP tools and silently
 *     falls back to direct answering.
 *   - main/consoleListHelper.ts resolves `<resources>/mcp-adapter/termpolis-console-list.cjs` (1.54.5).
 *     If it's missing, every Windows check before typing into an agent answers
 *     "cannot tell" and every terminal close ends the shell alone.
 *   - main/world resolves `<resources>/git-askpass/askpass.sh`, the askpass a Lumopolis token run hands
 *     to git. If it's missing, every private repository opened by token is refused; on macOS and Linux
 *     it must also be executable (see verifyResourcesFolder).
 *   - main/world/export.ts resolves `<resources>/world-export/world-export.js`, the runtime every exported
 *     Lumopolis page inlines (built into dist-world by `npm run build:world-viewer`). If it's missing, no world
 *     can be exported. The ORT wasm a smart Ask page also carries is the asar-unpacked one checked in
 *     verifyEmbeddingModelBundled, so it is not shipped twice.
 *   - main/wakeIpc.ts resolves `<resources>/models/wake/{melspectrogram,embedding_model,hey_lumo}.onnx`, the
 *     three small nets behind "Hey Lumo". They ship inside the installer (nothing is downloaded at run time); if
 *     one is missing the wake word cannot start and the Settings switch can only say so.
 */
const ASKPASS_REL = 'git-askpass/askpass.sh'
const WORLD_EXPORT_REL = 'world-export/world-export.js'
const WAKE_MODEL_RELS = ['models/wake/melspectrogram.onnx', 'models/wake/embedding_model.onnx', 'models/wake/hey_lumo.onnx']
const REQUIRED_RESOURCE_FILES = ['mcp-adapter/stdio-adapter.cjs', 'mcp-adapter/termpolis-console-list.cjs', ASKPASS_REL, WORLD_EXPORT_REL, ...WAKE_MODEL_RELS]

/** Where each required file comes from in the repo, as package.json "build.extraResources" ships it. */
const EXTRA_RESOURCES_HINT =
  '{ from: "src/mcp-adapter", to: "mcp-adapter", filter: ["**/*.cjs"] }, { from: "resources/git-askpass", to: "git-askpass" }' +
  ' and { from: "dist-world", to: "world-export", filter: ["world-export.js"] } (run npm run build:world-viewer first)' +
  ' and { from: "resources/models", to: "models" } (which carries resources/models/wake)'

// Windows only (1.65.1): the launch splash drawn natively while the endpoint holds the first paint
// (main/index.ts launchSplashFile, package.json build.win.extraResources). Without these files a
// held launch falls back to a black window, with nothing in the build to say so. The .node is built
// by native/launchsplash/build.cmd before electron-builder runs.
const LAUNCH_SPLASH_FILES = [
  'launch-splash/launchsplash.node',
  'launch-splash/termpolis-mark@2x.png',
  'launch-splash/termpolis-tag@2x.png',
]

// The bundled offline embedding model + its WASM runtime. Verified SEPARATELY
// (not in REQUIRED_RESOURCE_FILES) because a build without the model downloaded
// is still valid — the app degrades to keyword search. The package-verify CI
// job downloads the model first, then asserts it shipped.
const EMBEDDING_MODEL_REL = path.join('models', 'bge-small-en-v1.5', 'onnx', 'model_quantized.onnx')
const EMBEDDING_TOKENIZER_REL = path.join('models', 'bge-small-en-v1.5', 'tokenizer.json')
// The cross-encoder recall re-reads its top candidates with (crossEncoderRerank.ts). Without it
// recall silently keeps the first-stage order, so a failed download must fail the build, not ship.
const RERANK_MODEL_REL = path.join('models', 'ms-marco-MiniLM-L-6-v2', 'onnx', 'model_quantized.onnx')
const RERANK_TOKENIZER_REL = path.join('models', 'ms-marco-MiniLM-L-6-v2', 'tokenizer.json')
const RERANK_TOKENIZER_CONFIG_REL = path.join('models', 'ms-marco-MiniLM-L-6-v2', 'tokenizer_config.json')

/**
 * Resolve the platform-specific "Resources" directory that electron-builder
 * produces inside its unpacked output (e.g. `win-unpacked/resources`,
 * `mac/Termpolis.app/Contents/Resources`, `linux-unpacked/resources`).
 *
 * `appOutDir` is what electron-builder passes to afterPack hooks.
 * `electronPlatformName` is 'win32', 'darwin', or 'linux'.
 */
function resolveResourcesDir(appOutDir, electronPlatformName, productFilename) {
  if (electronPlatformName === 'darwin' || electronPlatformName === 'mas') {
    const appName = productFilename || 'Termpolis'
    return path.join(appOutDir, `${appName}.app`, 'Contents', 'Resources')
  }
  // Windows + Linux both use <appOutDir>/resources
  return path.join(appOutDir, 'resources')
}

/**
 * Verify a single resources folder contains every required file.
 * Throws an Error with a descriptive message if any are missing.
 *
 * `platform` is the platform being packaged ('win32', 'darwin', 'mas', 'linux'; default: this one).
 * Off Windows, git runs the askpass directly, so it must carry the owner-execute bit, which
 * electron-builder copies from the checkout (the file is committed as 100755). Windows has no such
 * bit to check: Git for Windows runs it by its #! line.
 */
function verifyResourcesFolder(resourcesDir, platform = process.platform) {
  if (!fs.existsSync(resourcesDir)) {
    throw new Error(
      `[verifyPackagedResources] Resources directory does not exist: ${resourcesDir}\n` +
        `This means electron-builder did not produce the expected unpacked output — ` +
        `inspect the dist-electron-builder/ layout.`,
    )
  }

  const missing = []
  for (const rel of REQUIRED_RESOURCE_FILES) {
    const full = path.join(resourcesDir, rel)
    if (!fs.existsSync(full)) {
      missing.push(rel)
    } else {
      // extra sanity: file must be non-empty. A 0-byte stdio adapter would
      // be even more confusing than a missing one.
      const stat = fs.statSync(full)
      if (stat.size === 0) {
        missing.push(`${rel} (exists but is 0 bytes)`)
      } else if (rel === ASKPASS_REL && platform !== 'win32' && (stat.mode & 0o100) === 0) {
        missing.push(`${rel} is not executable (commit it as 100755: git add --chmod=+x resources/${rel})`)
      }
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `[verifyPackagedResources] FATAL: the packaged app is missing ${missing.length} ` +
        `required resource file(s) — the swarm conductor, or a private repository opened by token, will fail at runtime.\n` +
        `Resources dir: ${resourcesDir}\n` +
        `Missing:\n  - ${missing.join('\n  - ')}\n\n` +
        `Likely cause: package.json "build.extraResources" is misconfigured. ` +
        `It MUST include ${EXTRA_RESOURCES_HINT}.`,
    )
  }
}

// Build-time CSS tooling. The renderer's CSS is compiled during the build, so nothing in the
// packaged app needs any of these, and while Tailwind 3 sat in "dependencies" it carried 7 npm
// audit findings into app.asar. They are devDependencies now; this catches one coming back as a
// dependency of something that ships. A path segment after ANY node_modules/, so a nested copy
// (node_modules/x/node_modules/postcss) counts, and the bare directory entry an asar lists counts.
const BUILD_TOOLING = /(?:^|[\\/])node_modules[\\/](?:tailwindcss|@tailwindcss[\\/][^\\/]+|postcss|autoprefixer|lightningcss(?:-[^\\/]+)?)(?=[\\/]|$)/

// @electron/asar is not one of our dependencies: electron-builder brings it in through
// app-builder-lib. Resolving it from there works whether npm hoists it or nests it, and keeps
// package.json from declaring a second copy that would have to move in step with electron-builder.
// From app-builder-lib's entry point, not its package.json: electron-builder 27 adds an exports
// map that does not export package.json, which would fail every build on that upgrade.
function listAsar(archive) {
  const builder = path.dirname(require.resolve('app-builder-lib'))
  return require(require.resolve('@electron/asar', { paths: [builder] })).listPackage(archive, { isPack: false })
}

/**
 * Throw if build-time CSS tooling made it into the packaged app: into app.asar, or beside it in
 * app.asar.unpacked, which is where electron-builder would put a native .node binary such as
 * @tailwindcss/oxide's or lightningcss's. A missing app.asar (an asar: false build, or a test
 * fixture) has nothing to check. `listPackage` lists every path in an archive; it is injected
 * so the tests can describe an archive without packing one.
 */
function verifyNoBuildTooling(resourcesDir, listPackage = listAsar) {
  const found = new Set()
  const record = (prefix, entry) => {
    const m = BUILD_TOOLING.exec(entry)
    if (m) found.add(`${prefix}/${entry.slice(0, m.index + m[0].length).replace(/\\/g, '/').replace(/^\//, '')}`)
  }

  const asar = path.join(resourcesDir, 'app.asar')
  if (fs.existsSync(asar)) {
    for (const entry of listPackage(asar)) record('app.asar', entry)
  }
  const unpacked = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules')
  if (fs.existsSync(unpacked)) {
    for (const entry of fs.readdirSync(unpacked, { recursive: true })) {
      record('app.asar.unpacked', path.join('node_modules', entry))
    }
  }

  if (found.size > 0) {
    throw new Error(
      `[verifyPackagedResources] FATAL: build-time CSS tooling is in the packaged app. The ` +
        `renderer's CSS is compiled during the build, so nothing needs it at runtime, and it ` +
        `ships its npm audit findings with the app.\n` +
        `Found:\n  - ${[...found].join('\n  - ')}\n\n` +
        `Likely cause: one of them is in package.json "dependencies", or a package that ships ` +
        `started depending on one. tailwindcss, @tailwindcss/postcss and postcss belong in ` +
        `"devDependencies"; autoprefixer is not needed at all.`,
    )
  }
}

/**
 * Throw unless the Windows launch splash (LAUNCH_SPLASH_FILES) shipped, each file non-empty.
 */
function verifyLaunchSplashBundled(resourcesDir) {
  const missing = LAUNCH_SPLASH_FILES.filter((rel) => {
    const full = path.join(resourcesDir, rel)
    return !fs.existsSync(full) || fs.statSync(full).size === 0
  })
  if (missing.length > 0) {
    throw new Error(
      `[verifyPackagedResources] FATAL: the Windows launch splash is missing from ${resourcesDir}\n` +
        `Missing or empty:\n  - ${missing.join('\n  - ')}\n\n` +
        `Run native\\launchsplash\\build.cmd x64 before electron-builder, and keep package.json ` +
        `"build.win.extraResources" copying it and the two @2x intro images to "launch-splash".`,
    )
  }
}

/**
 * Main entrypoint for the electron-builder afterPack hook.
 * Throws if verification fails (which fails the build).
 */
function verifyFromAfterPack(context) {
  const resourcesDir = resolveResourcesDir(
    context.appOutDir,
    context.electronPlatformName,
    context.packager?.appInfo?.productFilename,
  )
  console.log(`[verifyPackagedResources] Checking: ${resourcesDir}`)
  verifyResourcesFolder(resourcesDir, context.electronPlatformName)
  verifyNoBuildTooling(resourcesDir)
  if (context.electronPlatformName === 'win32') verifyLaunchSplashBundled(resourcesDir)
  console.log(
    `[verifyPackagedResources] OK — all ${REQUIRED_RESOURCE_FILES.length} required file(s) present, no build tooling packed`,
  )
}

/**
 * Standalone CLI entrypoint. Accepts one of:
 *   - an `appOutDir` (we infer platform from platform-specific subfolders)
 *   - a direct resources folder
 *
 * Used by CI and local spot-checks.
 */
function verifyFromCLI(target) {
  if (!target) {
    console.error(
      'Usage: node scripts/verifyPackagedResources.cjs <appOutDir-or-resources-dir>\n' +
        '  e.g. node scripts/verifyPackagedResources.cjs dist-electron-builder/win-unpacked',
    )
    process.exit(2)
  }

  const abs = path.resolve(target)
  if (!fs.existsSync(abs)) {
    console.error(`[verifyPackagedResources] Path does not exist: ${abs}`)
    process.exit(2)
  }

  // Try the path as a resources dir directly; otherwise, try common subfolders.
  const candidates = [
    abs,
    path.join(abs, 'resources'),
    path.join(abs, 'Contents', 'Resources'),
    // look for a .app bundle inside abs
    ...safeListDir(abs)
      .filter((name) => name.endsWith('.app'))
      .map((name) => path.join(abs, name, 'Contents', 'Resources')),
  ]

  const triedWithErrors = []
  for (const cand of candidates) {
    if (fs.existsSync(path.join(cand, 'mcp-adapter'))) {
      try {
        verifyResourcesFolder(cand)
        verifyNoBuildTooling(cand)
        console.log(`[verifyPackagedResources] OK — verified ${cand}`)
        return
      } catch (err) {
        triedWithErrors.push({ dir: cand, err: err.message })
      }
    }
  }

  // If we got here, either no candidate had a mcp-adapter/ folder, or the
  // one that did failed verification. Surface the most informative message.
  if (triedWithErrors.length > 0) {
    // At least one candidate had mcp-adapter/ but failed verification —
    // print that error directly (it already names the missing files).
    for (const { err } of triedWithErrors) {
      console.error(err)
    }
  } else {
    console.error(
      `[verifyPackagedResources] FATAL: could not find mcp-adapter/ under any candidate under ${abs}\n` +
        `Looked at:\n  - ${candidates.join('\n  - ')}`,
    )
  }
  process.exit(1)
}

function safeListDir(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

/**
 * Verify the bundled embedding model + onnxruntime-web WASM made it into the
 * packaged output, so semantic memory search works offline in shipped builds.
 * `appOutDir` is an electron-builder unpacked dir (e.g. linux-unpacked).
 * Throws on any problem. Used by the package-verify CI job after the model
 * download step.
 */
function verifyEmbeddingModelBundled(appOutDir) {
  const resourcesDir = [
    path.join(appOutDir, 'resources'),
    ...safeListDir(appOutDir)
      .filter((n) => n.endsWith('.app'))
      .map((n) => path.join(appOutDir, n, 'Contents', 'Resources')),
  ].find((d) => fs.existsSync(d))
  if (!resourcesDir) {
    throw new Error(`[verifyPackagedResources] no resources dir under ${appOutDir}`)
  }

  for (const rel of [EMBEDDING_MODEL_REL, EMBEDDING_TOKENIZER_REL]) {
    const full = path.join(resourcesDir, rel)
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      throw new Error(`[verifyPackagedResources] FATAL: bundled embedding file missing/empty: ${full}`)
    }
  }

  const modelSize = fs.statSync(path.join(resourcesDir, EMBEDDING_MODEL_REL)).size
  if (modelSize < 1_000_000) {
    throw new Error(`[verifyPackagedResources] embedding model is only ${modelSize} bytes (download failed?)`)
  }

  for (const rel of [RERANK_MODEL_REL, RERANK_TOKENIZER_REL, RERANK_TOKENIZER_CONFIG_REL]) {
    const full = path.join(resourcesDir, rel)
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      throw new Error(`[verifyPackagedResources] FATAL: bundled cross-encoder file missing/empty: ${full}`)
    }
  }
  const rerankSize = fs.statSync(path.join(resourcesDir, RERANK_MODEL_REL)).size
  if (rerankSize < 1_000_000) {
    throw new Error(`[verifyPackagedResources] cross-encoder model is only ${rerankSize} bytes (download failed?)`)
  }

  const ortDist = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules', 'onnxruntime-web', 'dist')
  if (!safeListDir(ortDist).some((f) => f.endsWith('.wasm'))) {
    throw new Error(`[verifyPackagedResources] onnxruntime-web WASM not asar-unpacked under ${ortDist}`)
  }

  console.log(
    `[verifyPackagedResources] OK — embedding model (${(modelSize / 1e6).toFixed(1)} MB) + cross-encoder (${(rerankSize / 1e6).toFixed(1)} MB) + onnxruntime-web WASM bundled`,
  )
}

// The natural voice (package TALK): the Piper voice, its pronunciation dictionary and credits ship inside the installer
// (src/main/voice/voiceFiles.ts reads them), and onnxruntime-node ships its ONE native binding for the platform being
// packaged, asar-unpacked so the voice's utility process can load it. Checked with the embedding model: a build
// without them would silently read every answer in the computer's own voice.
const VOICE_DIR_REL = path.join('models', 'piper-libritts-high')
const VOICE_MODEL_FILE = 'en-us-libritts-high.onnx'
const VOICE_FILES = [VOICE_MODEL_FILE, 'en-us-libritts-high.onnx.json', 'cmudict.dict', 'cmudict.LICENSE', 'CREDITS.txt']
// The voice model is about 137 MB; anything under this is a failed or partial download.
const VOICE_MODEL_MIN_BYTES = 100_000_000

/**
 * Verify the natural voice made it into the packaged output: its files under models/, and (unless this is the Intel Mac
 * build, which onnxruntime-node has no binding for, so it reads in the system voice) exactly one native binding,
 * without the Windows GPU libraries the voice does not use. `appOutDir` is an electron-builder unpacked dir.
 */
function verifyVoiceBundled(appOutDir) {
  const resourcesDir = [
    path.join(appOutDir, 'resources'),
    ...safeListDir(appOutDir)
      .filter((n) => n.endsWith('.app'))
      .map((n) => path.join(appOutDir, n, 'Contents', 'Resources')),
  ].find((d) => fs.existsSync(d))
  if (!resourcesDir) {
    throw new Error(`[verifyPackagedResources] no resources dir under ${appOutDir}`)
  }

  for (const name of VOICE_FILES) {
    const full = path.join(resourcesDir, VOICE_DIR_REL, name)
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      throw new Error(`[verifyPackagedResources] FATAL: bundled voice file missing/empty: ${full}`)
    }
  }
  const modelSize = fs.statSync(path.join(resourcesDir, VOICE_DIR_REL, VOICE_MODEL_FILE)).size
  if (modelSize < VOICE_MODEL_MIN_BYTES) {
    throw new Error(`[verifyPackagedResources] voice model is only ${modelSize} bytes (download failed?)`)
  }

  const bindings = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6')
  const found = []
  for (const os of safeListDir(bindings)) {
    for (const arch of safeListDir(path.join(bindings, os))) {
      const files = safeListDir(path.join(bindings, os, arch))
      if (files.includes('onnxruntime_binding.node')) found.push(`${os}/${arch}`)
      for (const gpu of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) {
        if (files.includes(gpu)) {
          throw new Error(`[verifyPackagedResources] ${gpu} is packed under ${os}/${arch}: the voice runs on the CPU and does not need it (package.json build.win.files)`)
        }
      }
    }
  }
  // electron-builder names the Intel Mac output dir "mac" (the Apple silicon one is "mac-arm64").
  const intelMac = path.basename(path.resolve(appOutDir)) === 'mac'
  if (intelMac) {
    if (found.length > 0) {
      throw new Error(`[verifyPackagedResources] the Intel Mac build packs onnxruntime-node for ${found.join(', ')}: it cannot load there`)
    }
  } else if (found.length !== 1) {
    throw new Error(
      `[verifyPackagedResources] FATAL: expected one onnxruntime-node binding asar-unpacked under ${bindings}, found ${found.length ? found.join(', ') : 'none'} ` +
        '(package.json build "asarUnpack" and "files" decide this)',
    )
  }

  console.log(
    `[verifyPackagedResources] OK: voice (${(modelSize / 1e6).toFixed(1)} MB) + ${intelMac ? 'no native runtime (Intel Mac: system voice)' : `onnxruntime-node ${found[0]}`} bundled`,
  )
}

// The small language model that answers questions about a world on this computer (package BRAIN): its GGUF file ships
// under models/brain/ (src/main/brain/brainFiles.ts reads it), node-llama-cpp ships asar-unpacked so the brain's utility
// process can load it, and so does exactly ONE CPU prebuild (@node-llama-cpp/<platform>), never the CUDA or Vulkan ones.
// Which file it is lives in scripts/brain-model.json (a one-line swap).
const BRAIN_CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'brain-model.json'), 'utf8'))
const BRAIN_DIR_REL = path.join('models', 'brain', BRAIN_CONFIG.dir)
const BRAIN_PREBUILDS = {
  win: ['win-x64', 'win-arm64'],
  linux: ['linux-x64', 'linux-arm64'],
  mac: ['mac-x64', 'mac-arm64-metal'],
}

/**
 * Verify the answer model made it into the packaged output: the GGUF file (size window, GGUF magic, credit line), the
 * asar-unpacked node-llama-cpp package, and one CPU prebuild for the platform. The Intel Mac build (electron-builder's
 * "mac" dir) may carry none, or only mac-x64: a runner of the other architecture does not install the other prebuild, and
 * the app then answers through the person's agent instead (the same fallback as a missing model). `appOutDir` is an
 * electron-builder unpacked dir.
 */
function verifyBrainBundled(appOutDir) {
  const resourcesDir = [
    path.join(appOutDir, 'resources'),
    ...safeListDir(appOutDir)
      .filter((n) => n.endsWith('.app'))
      .map((n) => path.join(appOutDir, n, 'Contents', 'Resources')),
  ].find((d) => fs.existsSync(d))
  if (!resourcesDir) {
    throw new Error(`[verifyPackagedResources] no resources dir under ${appOutDir}`)
  }

  const model = path.join(resourcesDir, BRAIN_DIR_REL, BRAIN_CONFIG.file)
  if (!fs.existsSync(model) || fs.statSync(model).size === 0) {
    throw new Error(`[verifyPackagedResources] FATAL: bundled answer model missing/empty: ${model}`)
  }
  const modelSize = fs.statSync(model).size
  if (modelSize < BRAIN_CONFIG.minBytes || modelSize > BRAIN_CONFIG.maxBytes) {
    throw new Error(
      `[verifyPackagedResources] answer model is ${modelSize} bytes, outside ${BRAIN_CONFIG.minBytes}..${BRAIN_CONFIG.maxBytes} (download failed, or the model was swapped without scripts/brain-model.json)`,
    )
  }
  const fd = fs.openSync(model, 'r')
  const magic = Buffer.alloc(4)
  try {
    fs.readSync(fd, magic, 0, 4, 0)
  } finally {
    fs.closeSync(fd)
  }
  if (magic.toString('latin1') !== 'GGUF') {
    throw new Error(`[verifyPackagedResources] FATAL: ${model} is not a GGUF file`)
  }
  const credits = path.join(resourcesDir, BRAIN_DIR_REL, 'CREDITS.txt')
  if (!fs.existsSync(credits) || fs.statSync(credits).size === 0) {
    throw new Error(`[verifyPackagedResources] FATAL: bundled answer model credit line missing/empty: ${credits}`)
  }

  const unpacked = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules')
  if (!fs.existsSync(path.join(unpacked, 'node-llama-cpp', 'package.json'))) {
    throw new Error(`[verifyPackagedResources] FATAL: node-llama-cpp is not asar-unpacked under ${unpacked} (package.json build "asarUnpack")`)
  }

  const base = path.basename(path.resolve(appOutDir))
  const os = base.startsWith('win') ? 'win' : base.startsWith('linux') ? 'linux' : 'mac'
  const prebuilds = path.join(unpacked, '@node-llama-cpp')
  const found = safeListDir(prebuilds)
  for (const name of found) {
    if (!BRAIN_PREBUILDS[os].includes(name)) {
      throw new Error(
        `[verifyPackagedResources] @node-llama-cpp/${name} is packed in the ${os} build: only the CPU prebuild for this platform ships (${BRAIN_PREBUILDS[os].join(', ')}); package.json build "files" excludes the rest`,
      )
    }
    if (!safeListDir(path.join(prebuilds, name, 'bins', name)).includes('llama-addon.node')) {
      throw new Error(`[verifyPackagedResources] FATAL: @node-llama-cpp/${name} has no llama-addon.node`)
    }
  }
  const intelMac = base === 'mac'
  if (intelMac) {
    if (found.some((n) => n !== 'mac-x64')) {
      throw new Error(`[verifyPackagedResources] the Intel Mac build packs @node-llama-cpp/${found.join(', ')}: it can only load mac-x64`)
    }
  } else if (found.length !== 1) {
    throw new Error(
      `[verifyPackagedResources] FATAL: expected one @node-llama-cpp CPU prebuild asar-unpacked under ${prebuilds}, found ${found.length ? found.join(', ') : 'none'} ` +
        '(package.json build "asarUnpack" and "files" decide this)',
    )
  }

  console.log(
    `[verifyPackagedResources] OK: answer model (${(modelSize / 1e6).toFixed(1)} MB) + node-llama-cpp ${found.length ? found[0] : 'with no prebuild (Intel Mac: your agent answers)'} bundled`,
  )
}

// The on-page AI an exported Lumopolis page can carry (package EXPORT-BRAIN): the brain bundle and the wasm beside the
// export runtime, and the SmolLM2 weights the package step saved (scripts/download-embedding-model.sh). Checked with the
// models: without them the export dialog says the AI is not part of this copy, and nothing else in the build says so.
// The file name is PAGE_AI_MODEL.file in src/shared/world/ask/pageAiModel.ts (a test holds the two equal).
const PAGE_AI_FILES = ['world-export/world-brain.js', 'world-export/wllama.wasm', 'models/page-ai/CREDITS.txt']
const PAGE_AI_MODEL_REL = path.join('models', 'page-ai', 'smollm2-135m-instruct-q8_0.gguf')
// The weights are about 145 MB; anything under this is a failed or partial download.
const PAGE_AI_MODEL_MIN_BYTES = 50_000_000

/**
 * Verify the on-page AI made it into the packaged output: the brain bundle, the wasm, the credits and the weights.
 * `appOutDir` is an electron-builder unpacked dir.
 */
function verifyPageAiBundled(appOutDir) {
  const resourcesDir = [
    path.join(appOutDir, 'resources'),
    ...safeListDir(appOutDir)
      .filter((n) => n.endsWith('.app'))
      .map((n) => path.join(appOutDir, n, 'Contents', 'Resources')),
  ].find((d) => fs.existsSync(d))
  if (!resourcesDir) {
    throw new Error(`[verifyPackagedResources] no resources dir under ${appOutDir}`)
  }
  for (const rel of [...PAGE_AI_FILES, PAGE_AI_MODEL_REL]) {
    const full = path.join(resourcesDir, rel)
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      throw new Error(`[verifyPackagedResources] FATAL: bundled on-page AI file missing/empty: ${full}`)
    }
  }
  const modelSize = fs.statSync(path.join(resourcesDir, PAGE_AI_MODEL_REL)).size
  if (modelSize < PAGE_AI_MODEL_MIN_BYTES) {
    throw new Error(`[verifyPackagedResources] on-page AI model is only ${modelSize} bytes (download failed?)`)
  }
  console.log(`[verifyPackagedResources] OK: on-page AI (${(modelSize / 1e6).toFixed(1)} MB) bundled`)
}

module.exports = {
  PAGE_AI_FILES,
  PAGE_AI_MODEL_REL,
  verifyPageAiBundled,
  REQUIRED_RESOURCE_FILES,
  VOICE_FILES,
  verifyVoiceBundled,
  verifyBrainBundled,
  LAUNCH_SPLASH_FILES,
  resolveResourcesDir,
  verifyResourcesFolder,
  verifyNoBuildTooling,
  verifyFromAfterPack,
  verifyEmbeddingModelBundled,
  verifyLaunchSplashBundled,
}

// If invoked directly, run CLI mode. `--model <appOutDir>` verifies the bundled
// embedding model; otherwise verify the required resource files.
if (require.main === module) {
  try {
    if (process.argv[2] === '--model') {
      verifyEmbeddingModelBundled(process.argv[3])
      verifyVoiceBundled(process.argv[3])
      verifyPageAiBundled(process.argv[3])
    } else if (process.argv[2] === '--brain') {
      verifyBrainBundled(process.argv[3])
    } else if (process.argv[2] === '--launch-splash') {
      verifyLaunchSplashBundled(path.join(path.resolve(process.argv[3] || '.'), 'resources'))
      // eslint-disable-next-line no-console
      console.log('[verifyPackagedResources] OK: the launch splash shipped')
    } else {
      verifyFromCLI(process.argv[2])
    }
  } catch (err) {
    console.error(err.message || err)
    process.exit(1)
  }
}
