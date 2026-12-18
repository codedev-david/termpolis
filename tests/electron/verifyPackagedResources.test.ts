/**
 * Verifier Unit Tests — Regression Guard for v1.11.5
 * ---------------------------------------------------
 * scripts/verifyPackagedResources.cjs is the LAST LINE OF DEFENSE against
 * shipping another broken installer. It runs as an electron-builder
 * afterPack hook and throws if the MCP adapter is missing from the
 * unpacked output.
 *
 * These tests construct fake `appOutDir` trees that mimic what
 * electron-builder produces for each platform, then verify:
 *   - missing adapter file throws with a clear, actionable message
 *   - 0-byte adapter file throws (a subtle failure mode)
 *   - present, non-empty adapter passes silently
 *   - resolveResourcesDir yields the correct path on Windows/Mac/Linux
 *   - The required-files list still covers the real runtime references
 *     (so if main/index.ts grows a new resource dep, this test fails until
 *     REQUIRED_RESOURCE_FILES is updated).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { tmpdir } from 'os'

import { PAGE_AI_MODEL } from '../../src/shared/world/ask/pageAiModel'

const verifier = require('../../scripts/verifyPackagedResources.cjs')

const REPO_ROOT = resolve(__dirname, '..', '..')

let sandbox: string

beforeEach(() => {
  sandbox = join(tmpdir(), `verify-res-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(sandbox, { recursive: true })
})

afterEach(() => {
  try {
    rmSync(sandbox, { recursive: true, force: true })
  } catch {}
})

/** The shipped askpass, executable as electron-builder copies it from a checkout. */
function addAskpass(res: string, mode = 0o755): string {
  const file = join(res, 'git-askpass', 'askpass.sh')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '#!/bin/sh\n')
  chmodSync(file, mode)
  return file
}

/** The exported-page runtime, as electron-builder copies it from dist-world. */
function addWorldExport(res: string): string {
  const file = join(res, 'world-export', 'world-export.js')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '(()=>{})()\n')
  return file
}

/** The three "Hey Lumo" nets, as electron-builder copies them from resources/models. */
function addWakeModels(res: string): void {
  mkdirSync(join(res, 'models', 'wake'), { recursive: true })
  for (const rel of verifier.REQUIRED_RESOURCE_FILES.filter((r: string) => r.startsWith('models/wake/'))) writeFileSync(join(res, rel), 'onnx')
}

function makeWinFixture(appOutDir: string, includeAdapter: boolean, size = 123) {
  const res = join(appOutDir, 'resources')
  mkdirSync(join(res, 'mcp-adapter'), { recursive: true })
  if (includeAdapter) {
    writeFileSync(join(res, 'mcp-adapter', 'stdio-adapter.cjs'), 'x'.repeat(size))
    writeFileSync(join(res, 'mcp-adapter', 'termpolis-console-list.cjs'), 'x'.repeat(size))
    addAskpass(res)
    addWorldExport(res)
    addWakeModels(res)
    mkdirSync(join(res, 'launch-splash'), { recursive: true })
    for (const rel of verifier.LAUNCH_SPLASH_FILES) writeFileSync(join(res, rel), 'x'.repeat(size))
  }
  return res
}

function makeMacFixture(appOutDir: string, includeAdapter: boolean) {
  const res = join(appOutDir, 'Termpolis.app', 'Contents', 'Resources')
  mkdirSync(join(res, 'mcp-adapter'), { recursive: true })
  if (includeAdapter) {
    writeFileSync(join(res, 'mcp-adapter', 'stdio-adapter.cjs'), 'x'.repeat(100))
    writeFileSync(join(res, 'mcp-adapter', 'termpolis-console-list.cjs'), 'x'.repeat(100))
    addAskpass(res)
    addWorldExport(res)
    addWakeModels(res)
  }
  return res
}

describe('verifyPackagedResources — resolveResourcesDir', () => {
  it('Windows: maps appOutDir/resources', () => {
    const out = '/tmp/fake/win-unpacked'
    expect(verifier.resolveResourcesDir(out, 'win32', 'Termpolis')).toBe(
      join(out, 'resources'),
    )
  })

  it('Linux: maps appOutDir/resources', () => {
    const out = '/tmp/fake/linux-unpacked'
    expect(verifier.resolveResourcesDir(out, 'linux', 'Termpolis')).toBe(
      join(out, 'resources'),
    )
  })

  it('macOS: maps appOutDir/<ProductName>.app/Contents/Resources', () => {
    const out = '/tmp/fake/mac'
    expect(verifier.resolveResourcesDir(out, 'darwin', 'Termpolis')).toBe(
      join(out, 'Termpolis.app', 'Contents', 'Resources'),
    )
  })

  it('macOS: respects a custom product filename', () => {
    const out = '/tmp/fake/mac-arm64'
    expect(verifier.resolveResourcesDir(out, 'darwin', 'MyCoolApp')).toBe(
      join(out, 'MyCoolApp.app', 'Contents', 'Resources'),
    )
  })

  it('mas (Mac App Store): same shape as darwin', () => {
    const out = '/tmp/fake/mas'
    expect(verifier.resolveResourcesDir(out, 'mas', 'Termpolis')).toBe(
      join(out, 'Termpolis.app', 'Contents', 'Resources'),
    )
  })
})

describe('verifyPackagedResources — verifyResourcesFolder', () => {
  it('passes silently when adapter exists and is non-empty (Windows layout)', () => {
    const out = join(sandbox, 'win-unpacked')
    const res = makeWinFixture(out, true)
    expect(() => verifier.verifyResourcesFolder(res)).not.toThrow()
  })

  it('passes silently when adapter exists (macOS layout)', () => {
    const out = join(sandbox, 'mac')
    const res = makeMacFixture(out, true)
    expect(() => verifier.verifyResourcesFolder(res)).not.toThrow()
  })

  it('THROWS when adapter file is missing', () => {
    const out = join(sandbox, 'win-unpacked')
    const res = makeWinFixture(out, false)
    // regression: this is exactly the v1.11.5 bug — folder exists, file doesn't
    expect(() => verifier.verifyResourcesFolder(res)).toThrow(/mcp-adapter\/stdio-adapter\.cjs/)
  })

  it('THROWS when adapter exists but is 0 bytes', () => {
    const out = join(sandbox, 'win-unpacked')
    const res = makeWinFixture(out, true, 0)
    expect(() => verifier.verifyResourcesFolder(res)).toThrow(/0 bytes/)
  })

  it('THROWS when resources directory itself does not exist', () => {
    expect(() => verifier.verifyResourcesFolder(join(sandbox, 'nope'))).toThrow(
      /Resources directory does not exist/,
    )
  })

  it('THROWS when the askpass is missing, naming it and its extraResources entry', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    rmSync(join(res, 'git-askpass'), { recursive: true })
    expect(() => verifier.verifyResourcesFolder(res, 'win32')).toThrow(/git-askpass\/askpass\.sh/)
    expect(() => verifier.verifyResourcesFolder(res, 'win32')).toThrow(/resources\/git-askpass/)
  })

  it('THROWS on a macOS or Linux package whose askpass git could not run', () => {
    for (const platform of ['darwin', 'mas', 'linux']) {
      const res = makeWinFixture(join(sandbox, `${platform}-unpacked`), true)
      addAskpass(res, 0o644)
      expect(() => verifier.verifyResourcesFolder(res, platform)).toThrow(/git-askpass\/askpass\.sh is not executable/)
    }
  })

  it('a Windows package has no execute bit to check', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    addAskpass(res, 0o644)
    expect(() => verifier.verifyResourcesFolder(res, 'win32')).not.toThrow()
  })

  it.runIf(process.platform !== 'win32')('passes a macOS or Linux package whose askpass is executable', () => {
    for (const platform of ['darwin', 'linux']) {
      const res = makeWinFixture(join(sandbox, `${platform}-unpacked`), true)
      expect(() => verifier.verifyResourcesFolder(res, platform)).not.toThrow()
    }
  })

  it('checks the askpass bit for the platform this runs on when none is named', () => {
    const res = makeWinFixture(join(sandbox, 'host-unpacked'), true)
    addAskpass(res, 0o644)
    if (process.platform === 'win32') expect(() => verifier.verifyResourcesFolder(res)).not.toThrow()
    else expect(() => verifier.verifyResourcesFolder(res)).toThrow(/not executable/)
  })

  it('afterPack checks the bit for the platform being packaged', () => {
    const out = join(sandbox, 'linux-unpacked')
    const res = makeWinFixture(out, true)
    addAskpass(res, 0o644)
    expect(() => verifier.verifyFromAfterPack({ appOutDir: out, electronPlatformName: 'linux' })).toThrow(/not executable/)
    expect(() => verifier.verifyFromAfterPack({ appOutDir: out, electronPlatformName: 'win32' })).not.toThrow()
  })

  it('error message points at extraResources config (so next dev has a fix path)', () => {
    const out = join(sandbox, 'win-unpacked')
    const res = makeWinFixture(out, false)
    try {
      verifier.verifyResourcesFolder(res)
      throw new Error('should have thrown')
    } catch (err: any) {
      expect(err.message).toMatch(/extraResources/)
      expect(err.message).toMatch(/src\/mcp-adapter/)
    }
  })
})

describe('verifyPackagedResources — verifyFromAfterPack', () => {
  it('composes appOutDir + platform correctly (win)', () => {
    const out = join(sandbox, 'win-unpacked')
    makeWinFixture(out, true)
    expect(() =>
      verifier.verifyFromAfterPack({
        appOutDir: out,
        electronPlatformName: 'win32',
        packager: { appInfo: { productFilename: 'Termpolis' } },
      }),
    ).not.toThrow()
  })

  it('composes appOutDir + platform correctly (darwin)', () => {
    const out = join(sandbox, 'mac')
    makeMacFixture(out, true)
    const run = () =>
      verifier.verifyFromAfterPack({
        appOutDir: out,
        electronPlatformName: 'darwin',
        packager: { appInfo: { productFilename: 'Termpolis' } },
      })
    // A Windows file system has no execute bit to give the fixture's askpass, so there the only
    // complaint may be that bit: every file was still found inside Termpolis.app/Contents/Resources.
    if (process.platform === 'win32') expect(run).toThrow(/missing 1 required[\s\S]*Missing:\n {2}- git-askpass\/askpass\.sh is not executable/)
    else expect(run).not.toThrow()
  })

  it('throws with the resources path included when verification fails', () => {
    const out = join(sandbox, 'win-unpacked')
    makeWinFixture(out, false)
    expect(() =>
      verifier.verifyFromAfterPack({
        appOutDir: out,
        electronPlatformName: 'win32',
      }),
    ).toThrow(/win-unpacked/)
  })
})

describe('verifyPackagedResources — verifyNoBuildTooling', () => {
  // electron-builder's own asar library, resolved the way the verifier resolves it, so the
  // real-archive tests below list entries in the path form this platform actually produces.
  const asar = require(require.resolve('@electron/asar', { paths: [dirname(require.resolve('app-builder-lib'))] }))

  /** A resources dir with an app.asar on disk. The injected lister answers for it, so its bytes don't matter. */
  function resourcesWithAsar(): string {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    writeFileSync(join(res, 'app.asar'), '')
    return res
  }

  function unpackedFile(res: string, rel: string): void {
    const full = join(res, 'app.asar.unpacked', rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, 'x')
  }

  function message(fn: () => void): string {
    try {
      fn()
    } catch (err: any) {
      return err.message
    }
    throw new Error('should have thrown')
  }

  it('has nothing to check when there is no app.asar (asar: false builds, plain fixtures)', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    const listPackage = vi.fn(() => ['/node_modules/postcss/package.json'])
    expect(() => verifier.verifyNoBuildTooling(res, listPackage)).not.toThrow()
    expect(listPackage).not.toHaveBeenCalled()
  })

  it('passes runtime packages, including ones whose names only start like the tooling', () => {
    const entries = [
      '/out/renderer/assets/index.css',
      '/node_modules/postcss-value-parser/package.json',
      '/node_modules/tailwind-merge/package.json',
      '/node_modules/@tailwind/runtime/index.js',
    ]
    expect(() => verifier.verifyNoBuildTooling(resourcesWithAsar(), () => entries)).not.toThrow()
  })

  it('names a packed package once, from the Windows-form entries asar lists on Windows', () => {
    const err = message(() =>
      verifier.verifyNoBuildTooling(resourcesWithAsar(), () => [
        '\\node_modules\\tailwindcss',
        '\\node_modules\\tailwindcss\\package.json',
        '\\node_modules\\tailwindcss\\dist\\lib.js',
      ]),
    )
    expect(err.match(/app\.asar\/node_modules\/tailwindcss$/gm)).toHaveLength(1)
    expect(err).toMatch(/devDependencies/)
  })

  it('finds every tooling package, scoped and native, at any node_modules depth', () => {
    const err = message(() =>
      verifier.verifyNoBuildTooling(resourcesWithAsar(), () => [
        '/node_modules/@tailwindcss/oxide/index.js',
        '/node_modules/some-dep/node_modules/postcss/lib/postcss.js',
        '/node_modules/autoprefixer',
        '/node_modules/lightningcss/node/index.js',
        '/node_modules/lightningcss-linux-x64-gnu/lightningcss.linux-x64-gnu.node',
      ]),
    )
    for (const pkg of [
      'node_modules/@tailwindcss/oxide',
      'node_modules/some-dep/node_modules/postcss',
      'node_modules/autoprefixer',
      'node_modules/lightningcss',
      'node_modules/lightningcss-linux-x64-gnu',
    ]) {
      expect(err).toContain(`  - app.asar/${pkg}\n`)
    }
  })

  it('checks app.asar.unpacked on disk, where a native binary would be unpacked to', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    unpackedFile(res, join('node_modules', 'lightningcss-win32-x64-msvc', 'lightningcss.win32-x64-msvc.node'))
    expect(() => verifier.verifyNoBuildTooling(res)).toThrow(
      /app\.asar\.unpacked\/node_modules\/lightningcss-win32-x64-msvc$/m,
    )
  })

  it('finds a nested copy in app.asar.unpacked too', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    unpackedFile(res, join('node_modules', 'node-pty', 'node_modules', '@tailwindcss', 'oxide', 'package.json'))
    expect(() => verifier.verifyNoBuildTooling(res)).toThrow(
      /app\.asar\.unpacked\/node_modules\/node-pty\/node_modules\/@tailwindcss\/oxide$/m,
    )
  })

  it('leaves the modules package.json really unpacks alone', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    unpackedFile(res, join('node_modules', 'node-pty', 'build', 'Release', 'pty.node'))
    unpackedFile(res, join('node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.wasm'))
    unpackedFile(res, join('node_modules', 'web-tree-sitter', 'tree-sitter.wasm'))
    expect(() => verifier.verifyNoBuildTooling(res)).not.toThrow()
  })

  it('fails afterPack on a real archive that carries postcss', async () => {
    const out = join(sandbox, 'win-unpacked')
    const res = makeWinFixture(out, true)
    const app = join(sandbox, 'app')
    for (const rel of ['package.json', 'node_modules/zustand/package.json', 'node_modules/postcss/package.json']) {
      mkdirSync(dirname(join(app, rel)), { recursive: true })
      writeFileSync(join(app, rel), '{}')
    }
    await asar.createPackage(app, join(res, 'app.asar'))
    expect(() => verifier.verifyFromAfterPack({ appOutDir: out, electronPlatformName: 'win32' })).toThrow(
      /app\.asar\/node_modules\/postcss$/m,
    )
  })

  it('passes afterPack on a real archive without tooling', async () => {
    const out = join(sandbox, 'win-unpacked')
    const res = makeWinFixture(out, true)
    const app = join(sandbox, 'app')
    mkdirSync(join(app, 'node_modules', 'zustand'), { recursive: true })
    writeFileSync(join(app, 'package.json'), '{}')
    writeFileSync(join(app, 'node_modules', 'zustand', 'package.json'), '{}')
    await asar.createPackage(app, join(res, 'app.asar'))
    expect(() => verifier.verifyFromAfterPack({ appOutDir: out, electronPlatformName: 'win32' })).not.toThrow()
  })
})

describe('verifyPackagedResources — REQUIRED_RESOURCE_FILES contract', () => {
  it('is a non-empty array', () => {
    expect(Array.isArray(verifier.REQUIRED_RESOURCE_FILES)).toBe(true)
    expect(verifier.REQUIRED_RESOURCE_FILES.length).toBeGreaterThan(0)
  })

  it('includes the stdio adapter — every other check is cosmetic if this is missing', () => {
    expect(verifier.REQUIRED_RESOURCE_FILES).toContain('mcp-adapter/stdio-adapter.cjs')
  })

  it('includes the Windows console-list helper (1.54.5, EDR2-1): without it every submit check is "cannot tell"', () => {
    expect(verifier.REQUIRED_RESOURCE_FILES).toContain('mcp-adapter/termpolis-console-list.cjs')
  })

  it('includes the git askpass a token run hands to git', () => {
    expect(verifier.REQUIRED_RESOURCE_FILES).toContain('git-askpass/askpass.sh')
  })

  it('includes the runtime every exported Lumopolis page inlines', () => {
    expect(verifier.REQUIRED_RESOURCE_FILES).toContain('world-export/world-export.js')
  })

  it('every required file has a matching source file in the repo so the build can actually ship it', () => {
    // world-export.js is a build output (dist-world is not committed): its source is the runtime's entry.
    for (const rel of verifier.REQUIRED_RESOURCE_FILES) {
      const src = rel === 'world-export/world-export.js' ? 'src/world-export/boot.ts'
        : rel.replace(/^mcp-adapter\//, 'src/mcp-adapter/').replace(/^git-askpass\//, 'resources/git-askpass/').replace(/^models\//, 'resources/models/')
      const abs = join(REPO_ROOT, src)
      expect(existsSync(abs), `source for required resource ${rel} not found at ${abs}`).toBe(true)
    }
  })
})

describe('the Hey Lumo nets', () => {
  it('are required, three of them, and shipped by the models extraResources entry', () => {
    const wake = verifier.REQUIRED_RESOURCE_FILES.filter((r: string) => r.startsWith('models/wake/'))
    expect(wake).toEqual(['models/wake/melspectrogram.onnx', 'models/wake/embedding_model.onnx', 'models/wake/hey_lumo.onnx'])
    const pkg = require('../../package.json')
    expect(pkg.build.extraResources).toContainEqual({ from: 'resources/models', to: 'models' })
  })

  it('THROWS when one is missing, naming it', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    rmSync(join(res, 'models', 'wake', 'hey_lumo.onnx'))
    expect(() => verifier.verifyResourcesFolder(res, 'win32')).toThrow(/models\/wake\/hey_lumo\.onnx/)
  })
})

describe('the exported-page runtime', () => {
  it('is shipped by package.json extraResources from dist-world: the runtime alone, not the app-only viewer bundles', () => {
    const pkg = require('../../package.json')
    expect(pkg.build.extraResources).toContainEqual({ from: 'dist-world', to: 'world-export', filter: ['world-export.js'] })
    // Two entries since the on-page AI: the runtime and the brain bundle, each one named file, never a viewer bundle.
    const fromWorld = pkg.build.extraResources.filter((r: { from?: string }) => r.from === 'dist-world')
    expect(fromWorld.map((r: { filter: string[] }) => r.filter)).toEqual([['world-export.js'], ['world-brain.js']])
  })

  it('is built before packaging: npm run build runs the world build, which includes the export pass', () => {
    const pkg = require('../../package.json')
    expect(pkg.scripts.build).toContain('npm run build:world-viewer')
    expect(pkg.scripts['build:world-viewer']).toContain('--mode export')
  })

  it('THROWS when the runtime is missing, naming it and its extraResources entry', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    rmSync(join(res, 'world-export'), { recursive: true })
    expect(() => verifier.verifyResourcesFolder(res, 'win32')).toThrow(/world-export\/world-export\.js/)
    expect(() => verifier.verifyResourcesFolder(res, 'win32')).toThrow('{ from: "dist-world", to: "world-export", filter: ["world-export.js"] }')
  })
})

describe('the git askpass in the repository', () => {
  it('is committed executable, so a macOS or Linux checkout packages it runnable', () => {
    const out = execFileSync('git', ['ls-files', '-s', 'resources/git-askpass/askpass.sh'], { cwd: REPO_ROOT, encoding: 'utf8' })
    expect(out.split(' ')[0]).toBe('100755')
  })

  it('is shipped by package.json extraResources', () => {
    const pkg = require('../../package.json')
    expect(pkg.build.extraResources).toContainEqual({ from: 'resources/git-askpass', to: 'git-askpass' })
  })

  it('keeps plain line endings in every checkout, so sh can read it on Windows too', () => {
    const attrs = execFileSync('git', ['check-attr', 'eol', 'resources/git-askpass/askpass.sh'], { cwd: REPO_ROOT, encoding: 'utf8' })
    expect(attrs.trim()).toBe('resources/git-askpass/askpass.sh: eol: lf')
  })
})

describe('verifyEmbeddingModelBundled', () => {
  const MODEL_REL = join('models', 'bge-small-en-v1.5', 'onnx', 'model_quantized.onnx')
  const TOK_REL = join('models', 'bge-small-en-v1.5', 'tokenizer.json')
  const WASM_REL = join('app.asar.unpacked', 'node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.wasm')
  const CE_DIR = join('models', 'ms-marco-MiniLM-L-6-v2')
  const CE_MODEL_REL = join(CE_DIR, 'onnx', 'model_quantized.onnx')

  function addReranker(res: string): void {
    mkdirSync(join(res, CE_DIR, 'onnx'), { recursive: true })
    writeFileSync(join(res, CE_MODEL_REL), Buffer.alloc(2_000_000, 1))
    writeFileSync(join(res, CE_DIR, 'tokenizer.json'), '{}')
    writeFileSync(join(res, CE_DIR, 'tokenizer_config.json'), '{}')
  }

  function buildValid(outDir: string): void {
    const res = join(outDir, 'resources')
    mkdirSync(join(res, 'models', 'bge-small-en-v1.5', 'onnx'), { recursive: true })
    writeFileSync(join(res, MODEL_REL), Buffer.alloc(2_000_000, 1)) // 2 MB "model"
    writeFileSync(join(res, TOK_REL), '{}')
    mkdirSync(join(res, 'app.asar.unpacked', 'node_modules', 'onnxruntime-web', 'dist'), { recursive: true })
    writeFileSync(join(res, WASM_REL), Buffer.alloc(16, 1))
    addReranker(res)
  }

  it('passes when model + tokenizer + WASM are all present', () => {
    buildValid(sandbox)
    expect(() => verifier.verifyEmbeddingModelBundled(sandbox)).not.toThrow()
  })

  it('throws when the model file is missing', () => {
    const res = join(sandbox, 'resources')
    mkdirSync(join(res, 'models', 'bge-small-en-v1.5'), { recursive: true })
    writeFileSync(join(res, TOK_REL), '{}')
    expect(() => verifier.verifyEmbeddingModelBundled(sandbox)).toThrow(/missing\/empty/)
  })

  it('throws when the model is suspiciously small (failed download)', () => {
    buildValid(sandbox)
    writeFileSync(join(sandbox, 'resources', MODEL_REL), Buffer.alloc(500, 1))
    expect(() => verifier.verifyEmbeddingModelBundled(sandbox)).toThrow(/only \d+ bytes/)
  })

  it('throws when onnxruntime-web WASM is not asar-unpacked', () => {
    const res = join(sandbox, 'resources')
    mkdirSync(join(res, 'models', 'bge-small-en-v1.5', 'onnx'), { recursive: true })
    writeFileSync(join(res, MODEL_REL), Buffer.alloc(2_000_000, 1))
    writeFileSync(join(res, TOK_REL), '{}')
    addReranker(res)
    expect(() => verifier.verifyEmbeddingModelBundled(sandbox)).toThrow(/WASM not asar-unpacked/)
  })

  it.each(['tokenizer.json', 'tokenizer_config.json', join('onnx', 'model_quantized.onnx')])('throws when the cross-encoder %s is missing', (f) => {
    buildValid(sandbox)
    rmSync(join(sandbox, 'resources', CE_DIR, f))
    expect(() => verifier.verifyEmbeddingModelBundled(sandbox)).toThrow(/cross-encoder file missing\/empty/)
  })

  it('throws when the cross-encoder is suspiciously small (failed download)', () => {
    buildValid(sandbox)
    writeFileSync(join(sandbox, 'resources', CE_MODEL_REL), Buffer.alloc(500, 1))
    expect(() => verifier.verifyEmbeddingModelBundled(sandbox)).toThrow(/cross-encoder model is only \d+ bytes/)
  })

  it('throws when there is no resources dir', () => {
    expect(() => verifier.verifyEmbeddingModelBundled(join(sandbox, 'nope'))).toThrow(/no resources dir/)
  })
})

// Voice is now Groq-cloud-only: no bundled whisper model or ORT speech runtime,
// so the former verifyVoiceModelBundled / VOICE_RUNTIME_ORT_FILES contract tests
// were removed. The Groq transcription path is covered by
// tests/electron/groqTranscription.test.ts and groqKeyStore.test.ts.

describe('verifyLaunchSplashBundled (1.65.1, Windows)', () => {
  it('passes when the module and both images shipped', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    expect(() => verifier.verifyLaunchSplashBundled(res)).not.toThrow()
  })

  it.each([0, 1, 2])('throws naming the one file that is missing (%i)', (i) => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    const rel = verifier.LAUNCH_SPLASH_FILES[i]
    rmSync(join(res, rel))
    expect(() => verifier.verifyLaunchSplashBundled(res)).toThrow(rel)
  })

  it('throws when the module is there but empty', () => {
    const res = makeWinFixture(join(sandbox, 'win-unpacked'), true)
    writeFileSync(join(res, 'launch-splash', 'launchsplash.node'), '')
    expect(() => verifier.verifyLaunchSplashBundled(res)).toThrow(/build\.cmd/)
  })

  it('fails a Windows afterPack without it, and never asks it of macOS or Linux', () => {
    const win = join(sandbox, 'win-unpacked')
    const res = makeWinFixture(win, true)
    rmSync(join(res, 'launch-splash'), { recursive: true })
    expect(() => verifier.verifyFromAfterPack({ appOutDir: win, electronPlatformName: 'win32' })).toThrow(/launch splash/)
    const linux = join(sandbox, 'linux-unpacked')
    const lres = makeWinFixture(linux, true)
    rmSync(join(lres, 'launch-splash'), { recursive: true })
    // Not .not.toThrow(): on a Windows test machine the fixture's askpass cannot carry the executable bit Linux asks of it.
    expect(() => verifier.verifyFromAfterPack({ appOutDir: linux, electronPlatformName: 'linux' })).not.toThrow(/launch splash/)
  })

  it('every file it asks for comes from a source the build copies', () => {
    const pkg = JSON.parse(require('fs').readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
    const extra: { from: string; to: string; filter: string[] }[] = pkg.build.win.extraResources
    for (const rel of verifier.LAUNCH_SPLASH_FILES) {
      const [to, name] = rel.split('/')
      expect(extra.some((e) => e.to === to && e.filter.includes(name)), rel).toBe(true)
    }
    // The images are in the repo; the .node is built in CI (native/launchsplash/build.cmd).
    expect(existsSync(join(REPO_ROOT, 'src/renderer/src/assets/intro/termpolis-mark@2x.png'))).toBe(true)
    expect(existsSync(join(REPO_ROOT, 'src/renderer/src/assets/intro/termpolis-tag@2x.png'))).toBe(true)
    expect(existsSync(join(REPO_ROOT, 'native/launchsplash/build.cmd'))).toBe(true)
  })
})

describe('verifyVoiceBundled (the natural voice in the packaged app)', () => {
  const BIN = ['app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6']
  /** A packaged dir with the voice files (the model is a sparse file of the minimum size) and bindings for each "os/arch". */
  function pack(dirName: string, bindings: string[], extra: Record<string, string[]> = {}, over: { skip?: string; small?: boolean; mac?: boolean } = {}): string {
    const out = join(sandbox, dirName)
    const res = over.mac ? join(out, 'Termpolis.app', 'Contents', 'Resources') : join(out, 'resources')
    const voice = join(res, 'models', 'piper-libritts-high')
    mkdirSync(voice, { recursive: true })
    for (const f of verifier.VOICE_FILES as string[]) {
      if (f === over.skip) continue
      const p = join(voice, f)
      writeFileSync(p, 'x')
      if (f.endsWith('.onnx') && !over.small) { const fd = require('fs').openSync(p, 'r+'); require('fs').ftruncateSync(fd, 100_000_000); require('fs').closeSync(fd) }
    }
    for (const b of bindings) {
      const d = join(res, ...BIN, ...b.split('/'))
      mkdirSync(d, { recursive: true })
      writeFileSync(join(d, 'onnxruntime_binding.node'), 'x')
      for (const f of extra[b] ?? []) writeFileSync(join(d, f), 'x')
    }
    return out
  }
  let log: ReturnType<typeof vi.spyOn>
  beforeEach(() => { log = vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { log.mockRestore() })

  it('passes with the voice files and exactly one native binding', () => {
    expect(() => verifier.verifyVoiceBundled(pack('linux-unpacked', ['linux/x64']))).not.toThrow()
  })
  it('finds the resources inside a macOS app bundle', () => {
    expect(() => verifier.verifyVoiceBundled(pack('mac-arm64', ['darwin/arm64'], {}, { mac: true }))).not.toThrow()
  })
  it('passes the Intel Mac build with no native runtime, and fails it if one is packed', () => {
    expect(() => verifier.verifyVoiceBundled(pack('mac', [], {}, { mac: true }))).not.toThrow()
    expect(() => verifier.verifyVoiceBundled(pack('mac', ['darwin/arm64'], {}, { mac: true }))).toThrow(/Intel Mac/)
  })
  it('fails when there is no resources folder', () => {
    mkdirSync(join(sandbox, 'empty'), { recursive: true })
    expect(() => verifier.verifyVoiceBundled(join(sandbox, 'empty'))).toThrow(/no resources dir/)
  })
  it('fails when a voice file is missing', () => {
    expect(() => verifier.verifyVoiceBundled(pack('linux-unpacked', ['linux/x64'], {}, { skip: 'cmudict.dict' }))).toThrow(/voice file missing/)
  })
  it('fails when the voice model is too small (a failed download)', () => {
    expect(() => verifier.verifyVoiceBundled(pack('linux-unpacked', ['linux/x64'], {}, { small: true }))).toThrow(/only/)
  })
  it('fails with no native binding, or with two', () => {
    expect(() => verifier.verifyVoiceBundled(pack('linux-unpacked', []))).toThrow(/found none/)
    expect(() => verifier.verifyVoiceBundled(pack('linux-unpacked', ['linux/x64', 'linux/arm64']))).toThrow(/found linux\/\w+, linux\/\w+/)
  })
  it('fails when the Windows GPU libraries are packed', () => {
    expect(() => verifier.verifyVoiceBundled(pack('win-unpacked', ['win32/x64'], { 'win32/x64': ['DirectML.dll'] }))).toThrow(/DirectML\.dll/)
  })
})

describe('verifyBrainBundled (the answer model in the packaged app)', () => {
  const cfg = require('../../scripts/brain-model.json') as { dir: string; file: string; minBytes: number; maxBytes: number }
  let made = 0
  /** A packaged dir with the model (a sparse file of the minimum size), node-llama-cpp, and a prebuild folder per name. */
  function pack(
    dirName: string,
    prebuilds: string[],
    over: { skip?: 'model' | 'credits' | 'pkg' | 'addon'; size?: number; magic?: string; mac?: boolean } = {},
  ): string {
    const out = join(sandbox, `brain${++made}`, dirName)
    const res = over.mac ? join(out, 'Termpolis.app', 'Contents', 'Resources') : join(out, 'resources')
    const dir = join(res, 'models', 'brain', cfg.dir)
    mkdirSync(dir, { recursive: true })
    if (over.skip !== 'model') {
      const p = join(dir, cfg.file)
      writeFileSync(p, over.magic ?? 'GGUF')
      const fd = require('fs').openSync(p, 'r+')
      require('fs').ftruncateSync(fd, over.size ?? cfg.minBytes)
      require('fs').closeSync(fd)
    }
    if (over.skip !== 'credits') writeFileSync(join(dir, 'CREDITS.txt'), 'credit')
    const mods = join(res, 'app.asar.unpacked', 'node_modules')
    mkdirSync(join(mods, 'node-llama-cpp'), { recursive: true })
    if (over.skip !== 'pkg') writeFileSync(join(mods, 'node-llama-cpp', 'package.json'), '{}')
    for (const name of prebuilds) {
      const bins = join(mods, '@node-llama-cpp', name, 'bins', name)
      mkdirSync(bins, { recursive: true })
      if (over.skip !== 'addon') writeFileSync(join(bins, 'llama-addon.node'), 'x')
    }
    return out
  }
  let log: ReturnType<typeof vi.spyOn>
  beforeEach(() => { log = vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { log.mockRestore() })

  it('passes with the model, node-llama-cpp and the one CPU prebuild of each platform', () => {
    expect(() => verifier.verifyBrainBundled(pack('win-unpacked', ['win-x64']))).not.toThrow()
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64']))).not.toThrow()
    expect(() => verifier.verifyBrainBundled(pack('mac-arm64', ['mac-arm64-metal'], { mac: true }))).not.toThrow()
  })
  it('lets the Intel Mac build carry no prebuild or mac-x64, and rejects another one', () => {
    expect(() => verifier.verifyBrainBundled(pack('mac', [], { mac: true }))).not.toThrow()
    expect(() => verifier.verifyBrainBundled(pack('mac', ['mac-x64'], { mac: true }))).not.toThrow()
    expect(() => verifier.verifyBrainBundled(pack('mac', ['mac-arm64-metal'], { mac: true }))).toThrow(/Intel Mac/)
  })
  it('fails when there is no resources folder', () => {
    mkdirSync(join(sandbox, 'empty'), { recursive: true })
    expect(() => verifier.verifyBrainBundled(join(sandbox, 'empty'))).toThrow(/no resources dir/)
  })
  it('fails when the model is missing, outside its size window, not a GGUF, or has no credit line', () => {
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64'], { skip: 'model' }))).toThrow(/model missing/)
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64'], { size: cfg.minBytes - 1 }))).toThrow(/outside/)
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64'], { size: cfg.maxBytes + 1 }))).toThrow(/outside/)
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64'], { magic: 'GGML' }))).toThrow(/not a GGUF/)
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64'], { skip: 'credits' }))).toThrow(/credit line/)
  })
  it('fails when node-llama-cpp is not unpacked or its prebuild has no addon', () => {
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64'], { skip: 'pkg' }))).toThrow(/not asar-unpacked/)
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64'], { skip: 'addon' }))).toThrow(/no llama-addon\.node/)
  })
  it('fails with no prebuild, two, or one for another platform or a GPU build', () => {
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', []))).toThrow(/found none/)
    expect(() => verifier.verifyBrainBundled(pack('linux-unpacked', ['linux-x64', 'linux-arm64']))).toThrow(/linux-arm64/)
    expect(() => verifier.verifyBrainBundled(pack('win-unpacked', ['linux-x64']))).toThrow(/only the CPU prebuild for this platform/)
    expect(() => verifier.verifyBrainBundled(pack('win-unpacked', ['win-x64-cuda']))).toThrow(/win-x64-cuda/)
  })
  it('runs from the command line with --brain', () => {
    const dir = pack('linux-unpacked', ['linux-x64'])
    const out = execFileSync('node', [join(REPO_ROOT, 'scripts', 'verifyPackagedResources.cjs'), '--brain', dir], { encoding: 'utf8' })
    expect(out).toContain('answer model')
  })
})

describe('verifyPageAiBundled (the on-page AI in the packaged app)', () => {
  const MODEL = 'smollm2-135m-instruct-q8_0.gguf'
  /** A packaged dir with the on-page AI's files (the weights are a sparse file of the stated size). */
  function pack(over: { skip?: string; bytes?: number; mac?: boolean } = {}): string {
    const out = join(sandbox, over.mac ? 'mac-arm64' : 'linux-unpacked')
    const res = over.mac ? join(out, 'Termpolis.app', 'Contents', 'Resources') : join(out, 'resources')
    mkdirSync(join(res, 'world-export'), { recursive: true })
    mkdirSync(join(res, 'models', 'page-ai'), { recursive: true })
    const rels = [...(verifier.PAGE_AI_FILES as string[]), `models/page-ai/${MODEL}`]
    for (const rel of rels) {
      if (rel === over.skip) continue
      const p = join(res, ...rel.split('/'))
      writeFileSync(p, 'x')
      if (rel.endsWith('.gguf')) { const fd = require('fs').openSync(p, 'r+'); require('fs').ftruncateSync(fd, over.bytes ?? 60_000_000); require('fs').closeSync(fd) }
    }
    return out
  }
  let log: ReturnType<typeof vi.spyOn>
  beforeEach(() => { log = vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { log.mockRestore() })

  it('passes with the brain bundle, the wasm, the credits and the weights, in a macOS bundle too', () => {
    expect(() => verifier.verifyPageAiBundled(pack())).not.toThrow()
    expect(() => verifier.verifyPageAiBundled(pack({ mac: true }))).not.toThrow()
  })
  it('fails when there is no resources folder', () => {
    mkdirSync(join(sandbox, 'empty'), { recursive: true })
    expect(() => verifier.verifyPageAiBundled(join(sandbox, 'empty'))).toThrow(/no resources dir/)
  })
  it.each(['world-export/world-brain.js', 'world-export/wllama.wasm', 'models/page-ai/CREDITS.txt', `models/page-ai/${MODEL}`])('fails when %s is missing', (skip) => {
    expect(() => verifier.verifyPageAiBundled(pack({ skip }))).toThrow(/on-page AI file missing/)
  })
  it('fails when the weights are too small (a failed download)', () => {
    expect(() => verifier.verifyPageAiBundled(pack({ bytes: 1000 }))).toThrow(/only 1000 bytes/)
  })
  it('names the same weights file as the page model, and the build ships the brain bundle and the wasm', () => {
    expect(verifier.PAGE_AI_MODEL_REL).toBe(join('models', PAGE_AI_MODEL.dir, PAGE_AI_MODEL.file))
    const pkg = JSON.parse(require('fs').readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
    expect(pkg.build.extraResources).toContainEqual({ from: 'dist-world', to: 'world-export', filter: ['world-brain.js'] })
    expect(pkg.build.extraResources).toContainEqual({ from: 'node_modules/@wllama/wllama/esm/wasm', to: 'world-export', filter: ['wllama.wasm'] })
  })
  it('is run by the --model check, and the download script saves the weights under that name', () => {
    const script = require('fs').readFileSync(join(REPO_ROOT, 'scripts', 'download-embedding-model.sh'), 'utf8')
    expect(script).toContain(`PAGE_AI_FILE="${PAGE_AI_MODEL.file}"`)
    expect(script).toContain(`PAGE_AI_REPO="${PAGE_AI_MODEL.repo}"`)
    expect(require('fs').readFileSync(join(REPO_ROOT, 'scripts', 'verifyPackagedResources.cjs'), 'utf8')).toMatch(/verifyVoiceBundled\(process\.argv\[3\]\)\s+verifyPageAiBundled\(process\.argv\[3\]\)/)
  })
})

describe('nativePrebuilds (the one llama prebuild and onnxruntime binding per platform and arch)', () => {
  const np = require('../../scripts/nativePrebuilds.cjs')
  let made = 0
  let log: ReturnType<typeof vi.spyOn>
  let warn: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    log.mockRestore()
    warn.mockRestore()
  })

  /** What npm leaves in a packed app: node-llama-cpp, the named @node-llama-cpp packages and the named onnxruntime-node bindings. */
  function tree(llama: string[], onnx: string[], over: { noPkg?: boolean; noAddon?: string; extra?: Record<string, string[]>; dir?: string } = {}): string {
    const res = join(sandbox, `native${++made}`, over.dir ?? 'out', 'resources')
    const mods = join(res, 'app.asar.unpacked', 'node_modules')
    mkdirSync(join(mods, 'node-llama-cpp'), { recursive: true })
    if (!over.noPkg) writeFileSync(join(mods, 'node-llama-cpp', 'package.json'), '{}')
    for (const name of llama) {
      const bins = join(mods, '@node-llama-cpp', name, 'bins', name)
      mkdirSync(bins, { recursive: true })
      if (over.noAddon !== name) writeFileSync(join(bins, 'llama-addon.node'), 'x')
    }
    for (const key of onnx) {
      const dir = join(mods, 'onnxruntime-node', 'bin', 'napi-v6', ...key.split('/'))
      mkdirSync(dir, { recursive: true })
      for (const f of ['onnxruntime_binding.node', ...(over.extra?.[key] ?? [])]) writeFileSync(join(dir, f), 'x')
    }
    return res
  }
  const llamaLeft = (res: string) => readdirSync(join(res, 'app.asar.unpacked', 'node_modules', '@node-llama-cpp')).sort()
  const onnxLeft = (res: string) => {
    const root = join(res, 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6')
    return readdirSync(root).flatMap((os: string) => readdirSync(join(root, os)).map((a: string) => `${os}/${a}`)).sort()
  }

  // What npm installs on each runner (the lockfile's os/cpu lists admit the extra arches) and what must be left.
  const CASES: Array<[string, number | string, string[], string[], string[], string[]]> = [
    ['win32', 1, ['win-x64', 'win-arm64'], ['win32/x64', 'win32/arm64'], ['win-x64'], ['win32/x64']],
    ['linux', 1, ['linux-x64', 'linux-arm64', 'linux-armv7l'], ['linux/x64', 'linux/arm64'], ['linux-x64'], ['linux/x64']],
    ['linux', 'arm64', ['linux-x64', 'linux-arm64', 'linux-armv7l'], ['linux/x64', 'linux/arm64'], ['linux-arm64'], ['linux/arm64']],
    ['darwin', 1, ['mac-arm64-metal', 'mac-x64'], ['darwin/arm64', 'darwin/x64'], ['mac-x64'], []],
    ['darwin', 3, ['mac-arm64-metal', 'mac-x64'], ['darwin/arm64'], ['mac-arm64-metal'], ['darwin/arm64']],
  ]
  it.each(CASES)('%s/%s: prunes to the one runtime this build can load', (platform, arch, llama, onnx, wantLlama, wantOnnx) => {
    const res = tree(llama, onnx)
    np.pruneAndVerifyNativeRuntimes(res, platform, arch)
    expect(llamaLeft(res)).toEqual(wantLlama)
    expect(existsSync(join(res, 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6'))).toBe(true)
    expect(onnxLeft(res)).toEqual(wantOnnx)
    expect(() => np.verifyNativeRuntimes(res, np.targetFor(platform, arch))).not.toThrow()
  })

  it('drops GPU builds, other-OS packages and emptied OS folders, and says what it removed', () => {
    const res = tree(['linux-x64', 'linux-x64-cuda', 'linux-x64-vulkan', 'win-x64', 'mac-arm64-metal'], ['linux/x64', 'win32/x64', 'darwin/arm64'])
    const removed = np.pruneNativeRuntimes(res, 'linux', 'x64')
    expect(removed.join(' ')).toMatch(/linux-x64-cuda/)
    expect(llamaLeft(res)).toEqual(['linux-x64'])
    expect(onnxLeft(res)).toEqual(['linux/x64'])
    expect(existsSync(join(res, 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'win32'))).toBe(false)
    np.pruneAndVerifyNativeRuntimes(tree(['linux-x64'], ['linux/x64']), 'linux', 'x64')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('linux/x64'))
  })

  it('the Intel Mac build keeps mac-x64 when it was fetched, and ships none (with a warning) when it was not', () => {
    const none = tree(['mac-arm64-metal'], ['darwin/arm64'])
    np.pruneAndVerifyNativeRuntimes(none, 'darwin', 1)
    expect(llamaLeft(none)).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('::warning::'))
    warn.mockClear()
    np.pruneAndVerifyNativeRuntimes(tree(['mac-x64'], []), 'darwin', 'x64')
    expect(warn).not.toHaveBeenCalled()
  })

  it('does not ship Windows arm64, Linux armv7l or a universal Mac: it throws instead of packing a build nobody tested', () => {
    for (const [platform, arch] of [['win32', 3], ['win32', 'arm64'], ['linux', 2], ['darwin', 4], ['darwin', 'universal'], ['freebsd', 1], ['win32', 99]] as const) {
      expect(() => np.targetFor(platform, arch)).toThrow(/no native runtime is defined/)
      expect(() => np.pruneAndVerifyNativeRuntimes(tree(['win-x64'], ['win32/x64']), platform, arch)).toThrow(/no native runtime is defined/)
    }
  })

  it('names the arch of the dir for every build target, and refuses a name it cannot read', () => {
    expect(np.targetFromDirName('linux-unpacked').llama).toBe('linux-x64')
    expect(np.targetFromDirName('linux-arm64-unpacked').llama).toBe('linux-arm64')
    expect(np.targetFromDirName('mac').llama).toBe('mac-x64')
    expect(np.targetFromDirName('mac-arm64').llama).toBe('mac-arm64-metal')
    expect(() => np.targetFromDirName('dist')).toThrow(/cannot tell the platform and architecture/)
    expect(np.targetFromDirName('win-unpacked').llama).toBe('win-x64')
    expect(() => np.targetFromDirName('win-arm64-unpacked')).toThrow(/no native runtime is defined for win32\/arm64/)
  })

  it('verify fails on a leftover package of another arch, naming it', () => {
    const t = np.targetFor('linux', 'x64')
    expect(() => np.verifyNativeRuntimes(tree(['linux-x64', 'linux-armv7l'], ['linux/x64']), t)).toThrow(/linux-armv7l/)
    expect(() => np.verifyNativeRuntimes(tree(['win-arm64'], ['win32/x64']), np.targetFor('win32', 'x64'))).toThrow(/win-arm64/)
    expect(() => np.verifyNativeRuntimes(tree(['mac-arm64-metal'], []), np.targetFor('darwin', 'x64'))).toThrow(/Intel Mac build packs @node-llama-cpp\/mac-arm64-metal/)
  })
  it('verify fails when node-llama-cpp is not unpacked, the prebuild is missing or has no addon', () => {
    const t = np.targetFor('linux', 'x64')
    expect(() => np.verifyNativeRuntimes(tree(['linux-x64'], ['linux/x64'], { noPkg: true }), t)).toThrow(/not asar-unpacked/)
    expect(() => np.verifyNativeRuntimes(tree([], ['linux/x64']), t)).toThrow(/found none/)
    expect(() => np.verifyNativeRuntimes(tree(['linux-x64'], ['linux/x64'], { noAddon: 'linux-x64' }), t)).toThrow(/no llama-addon\.node/)
  })
  it('verify fails on the wrong onnxruntime binding, on none, on two, on the Windows GPU libraries and on any binding for Intel Mac', () => {
    const t = np.targetFor('linux', 'x64')
    expect(() => np.verifyNativeRuntimes(tree(['linux-x64'], ['linux/arm64']), t)).toThrow(/linux\/arm64 is packed in the linux build: it can only load linux\/x64/)
    expect(() => np.verifyNativeRuntimes(tree(['linux-x64'], []), t)).toThrow(/found none/)
    expect(() => np.verifyNativeRuntimes(tree(['linux-x64'], ['linux/x64', 'linux/arm64']), t)).toThrow(/linux\/x64, linux\/arm64|linux\/arm64, linux\/x64/)
    expect(() => np.verifyNativeRuntimes(tree(['win-x64'], ['win32/x64'], { extra: { 'win32/x64': ['DirectML.dll'] } }), np.targetFor('win32', 'x64'))).toThrow(/DirectML\.dll/)
    expect(() => np.verifyNativeRuntimes(tree(['mac-x64'], ['darwin/arm64']), np.targetFor('darwin', 'x64'))).toThrow(/Intel Mac/)
  })

  it('afterPack prunes the real layout of each platform from its context (Windows/Linux resources, the mac app bundle)', async () => {
    const afterPack = require('../../scripts/afterPack.cjs').default
    const win = tree(['win-x64', 'win-arm64'], ['win32/x64'])
    // Resources sit next to the exe on Windows and Linux: appOutDir/resources.
    const winOut = join(win, '..')
    makeWinFixture(winOut, true)
    await afterPack({ appOutDir: winOut, electronPlatformName: 'win32', arch: 1, packager: { appInfo: { productFilename: 'Termpolis' } } })
    expect(llamaLeft(win)).toEqual(['win-x64'])
  })

  it('runs from the command line with --native-runtime, and fails on a leftover package', () => {
    const cli = join(REPO_ROOT, 'scripts', 'verifyPackagedResources.cjs')
    const res = tree(['linux-x64'], ['linux/x64'], { dir: 'linux-unpacked' })
    const out = join(res, '..')
    expect(execFileSync('node', [cli, '--native-runtime', out], { encoding: 'utf8' })).toContain('native runtimes')
    mkdirSync(join(res, 'app.asar.unpacked', 'node_modules', '@node-llama-cpp', 'linux-arm64', 'bins', 'linux-arm64'), { recursive: true })
    expect(() => execFileSync('node', [cli, '--native-runtime', out], { encoding: 'utf8', stdio: 'pipe' })).toThrow()
  })
})
