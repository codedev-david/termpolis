// The native runtimes a packaged Termpolis carries, decided by the platform and architecture being packed.
//
// Two packages bring prebuilt binaries for every OS and CPU at once: @node-llama-cpp/* (the answer model's runtime, one
// package per OS/CPU) and onnxruntime-node (the voice's runtime, bin/napi-v6/<os>/<arch>). npm installs more of them than a
// build can load: the lockfile's own cpu lists put win-arm64 beside win-x64 on a Windows x64 runner, linux-arm64 and
// linux-armv7l beside linux-x64 on a Linux one, and the arm64 Mac runner that builds BOTH Mac architectures installs only
// mac-arm64-metal. package.json build "files" globs cannot keep this right (v2.0.0-rc.6 packed win-arm64 on Windows,
// linux-arm64 and linux-armv7l on Linux, and the arm64 prebuild in the Intel Mac app), so the afterPack hook decides it:
// it deletes everything the target cannot load, then checks what is left, BEFORE electron-builder signs and packs (and
// before the Windows job spends an eSigner signature per native file).
//
// Windows arm64 does not ship: the installer is x64 only (package.json build.win targets nsis for x64, the launch splash is
// built for x64, node-pty's win32-arm64 prebuilds are removed). A target outside TARGETS therefore THROWS instead of packing
// something that cannot be tested: add the row here, and its CI proof, the day an arm64 Windows build is wanted.

const fs = require('fs')
const path = require('path')

// electron-builder's Arch enum (builder-util): the number context.arch carries.
const ARCH_NAMES = ['ia32', 'x64', 'armv7l', 'arm64', 'universal']

// "<electron platform>/<arch>" -> the one @node-llama-cpp package and the one onnxruntime-node bin/napi-v6/<os>/<arch>
// that build can load. `os` names the build in messages. Intel Mac (darwin/x64) has no onnxruntime-node binding (the voice
// reads in the system voice there), and its llama prebuild is optional: only an Intel runner installs it, and the arm64 Mac
// runner does not, so an Intel app without it answers through the person's agent (the same fallback as a missing model).
const TARGETS = {
  'win32/x64': { os: 'win', llama: 'win-x64', onnx: 'win32/x64', llamaOptional: false },
  'linux/x64': { os: 'linux', llama: 'linux-x64', onnx: 'linux/x64', llamaOptional: false },
  'linux/arm64': { os: 'linux', llama: 'linux-arm64', onnx: 'linux/arm64', llamaOptional: false },
  'darwin/x64': { os: 'mac', llama: 'mac-x64', onnx: null, llamaOptional: true },
  'darwin/arm64': { os: 'mac', llama: 'mac-arm64-metal', onnx: 'darwin/arm64', llamaOptional: false },
}

/** electron-builder passes `context.arch` as a number; tests and callers may pass the name. */
function archName(arch) {
  return typeof arch === 'string' ? arch : ARCH_NAMES[arch]
}

/** The row of TARGETS for an electron platform ('win32' | 'darwin' | 'linux') and arch (number or name); throws if none. */
function targetFor(platform, arch) {
  const key = `${platform}/${archName(arch)}`
  const row = TARGETS[key]
  if (!row) {
    throw new Error(
      `[nativePrebuilds] no native runtime is defined for ${key}: this build ships ${Object.keys(TARGETS).join(', ')} only (scripts/nativePrebuilds.cjs)`,
    )
  }
  return row
}

/** The target of an electron-builder output dir, by its name: win-unpacked, linux-unpacked, linux-arm64-unpacked, mac (Intel), mac-arm64. */
function targetFromDirName(dirName) {
  const arm = dirName.includes('arm64')
  if (dirName.startsWith('win')) return targetFor('win32', arm ? 'arm64' : 'x64')
  if (dirName.startsWith('linux')) return targetFor('linux', arm ? 'arm64' : 'x64')
  if (dirName === 'mac') return targetFor('darwin', 'x64')
  if (dirName === 'mac-arm64') return targetFor('darwin', 'arm64')
  throw new Error(`[nativePrebuilds] cannot tell the platform and architecture of the output dir "${dirName}"`)
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

const unpackedModules = (resourcesDir) => path.join(resourcesDir, 'app.asar.unpacked', 'node_modules')
const llamaDir = (resourcesDir) => path.join(unpackedModules(resourcesDir), '@node-llama-cpp')
const onnxDir = (resourcesDir) => path.join(unpackedModules(resourcesDir), 'onnxruntime-node', 'bin', 'napi-v6')

/**
 * Delete every @node-llama-cpp package and onnxruntime-node binding the target cannot load, from the asar-unpacked tree
 * (package.json asarUnpack puts both whole packages there, so the asar itself holds no binary). Returns what it removed.
 */
function pruneNativeRuntimes(resourcesDir, platform, arch) {
  const target = targetFor(platform, arch)
  const removed = []
  const llama = llamaDir(resourcesDir)
  for (const name of listDir(llama)) {
    if (name === target.llama) continue
    fs.rmSync(path.join(llama, name), { recursive: true, force: true })
    removed.push(`@node-llama-cpp/${name}`)
  }
  const onnx = onnxDir(resourcesDir)
  for (const os of listDir(onnx)) {
    for (const a of listDir(path.join(onnx, os))) {
      if (`${os}/${a}` === target.onnx) continue
      fs.rmSync(path.join(onnx, os, a), { recursive: true, force: true })
      removed.push(`onnxruntime-node ${os}/${a}`)
    }
    if (listDir(path.join(onnx, os)).length === 0) fs.rmSync(path.join(onnx, os), { recursive: true, force: true })
  }
  return removed
}

/**
 * Check the @node-llama-cpp packages under `prebuilds` against the target: only the target's own CPU prebuild (never another
 * OS, another CPU, or a CUDA or Vulkan build), with its llama-addon.node, and exactly one of them unless the target's is
 * optional (Intel Mac). Returns the names found.
 */
function checkLlamaPrebuilds(prebuilds, target) {
  const found = listDir(prebuilds)
  for (const name of found) {
    if (name !== target.llama) {
      throw new Error(
        target.llamaOptional
          ? `[verifyPackagedResources] the Intel Mac build packs @node-llama-cpp/${found.join(', ')}: it can only load ${target.llama}`
          : `[verifyPackagedResources] @node-llama-cpp/${name} is packed in the ${target.os} build: only the CPU prebuild for this platform ships (${target.llama}); package.json build "files" and scripts/afterPack.cjs exclude the rest`,
      )
    }
    if (!listDir(path.join(prebuilds, name, 'bins', name)).includes('llama-addon.node')) {
      throw new Error(`[verifyPackagedResources] FATAL: @node-llama-cpp/${name} has no llama-addon.node`)
    }
  }
  if (!target.llamaOptional && found.length !== 1) {
    throw new Error(
      `[verifyPackagedResources] FATAL: expected one @node-llama-cpp CPU prebuild asar-unpacked under ${prebuilds}, found ${found.length ? found.join(', ') : 'none'} ` +
        '(package.json build "asarUnpack" and "files" decide this)',
    )
  }
  return found
}

/**
 * Check the onnxruntime-node bindings under `bindings` (bin/napi-v6) against the target: exactly its own, or none on a target
 * without one (Intel Mac), and none of the Windows GPU libraries the voice does not use. Returns the "<os>/<arch>" found.
 */
function checkOnnxBindings(bindings, target) {
  const found = []
  for (const os of listDir(bindings)) {
    for (const arch of listDir(path.join(bindings, os))) {
      const files = listDir(path.join(bindings, os, arch))
      if (files.includes('onnxruntime_binding.node')) found.push(`${os}/${arch}`)
      for (const gpu of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) {
        if (files.includes(gpu)) {
          throw new Error(`[verifyPackagedResources] ${gpu} is packed under ${os}/${arch}: the voice runs on the CPU and does not need it (package.json build.win.files)`)
        }
      }
    }
  }
  if (target.onnx === null) {
    if (found.length > 0) {
      throw new Error(`[verifyPackagedResources] the Intel Mac build packs onnxruntime-node for ${found.join(', ')}: it cannot load there`)
    }
  } else if (found.length !== 1) {
    throw new Error(
      `[verifyPackagedResources] FATAL: expected one onnxruntime-node binding asar-unpacked under ${bindings}, found ${found.length ? found.join(', ') : 'none'} ` +
        '(package.json build "asarUnpack" and "files" decide this)',
    )
  } else if (found[0] !== target.onnx) {
    throw new Error(`[verifyPackagedResources] onnxruntime-node ${found[0]} is packed in the ${target.os} build: it can only load ${target.onnx}`)
  }
  return found
}

/**
 * The structural half of the brain and voice checks, without the model files: node-llama-cpp is asar-unpacked, the target's
 * one CPU prebuild is there and nothing else, and so is the target's one onnxruntime-node binding. Run by afterPack (so a bad
 * pack fails before signing) and by `verifyPackagedResources.cjs --native-runtime` on a finished output dir.
 */
function verifyNativeRuntimes(resourcesDir, target) {
  const modules = unpackedModules(resourcesDir)
  if (!fs.existsSync(path.join(modules, 'node-llama-cpp', 'package.json'))) {
    throw new Error(`[verifyPackagedResources] FATAL: node-llama-cpp is not asar-unpacked under ${modules} (package.json build "asarUnpack")`)
  }
  const llama = checkLlamaPrebuilds(llamaDir(resourcesDir), target)
  const onnx = checkOnnxBindings(onnxDir(resourcesDir), target)
  if (llama.length === 0) {
    console.warn(`::warning::[verifyPackagedResources] no @node-llama-cpp/${target.llama} in the ${target.os} build: the answer model has no runtime here and the app answers through the person's agent`)
  }
  return { llama, onnx }
}

/** What afterPack does with the unpacked tree: prune, then verify, and say what it did. */
function pruneAndVerifyNativeRuntimes(resourcesDir, platform, arch) {
  const target = targetFor(platform, arch)
  const removed = pruneNativeRuntimes(resourcesDir, platform, arch)
  const kept = verifyNativeRuntimes(resourcesDir, target)
  console.log(
    `[nativePrebuilds] ${platform}/${archName(arch)}: kept ${kept.llama.concat(kept.onnx).join(', ') || 'no native runtime'}; removed ${removed.length ? removed.join(', ') : 'nothing'}`,
  )
  return { removed, kept }
}

module.exports = {
  ARCH_NAMES,
  TARGETS,
  archName,
  targetFor,
  targetFromDirName,
  pruneNativeRuntimes,
  checkLlamaPrebuilds,
  checkOnnxBindings,
  verifyNativeRuntimes,
  pruneAndVerifyNativeRuntimes,
}
