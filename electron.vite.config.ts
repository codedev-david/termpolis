import { resolve } from 'path'
import { build as viteBuild, type Plugin } from 'vite'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import pkg from './package.json'
import { WORLD_CHUNK } from './src/renderer/src/components/World/worldChunkName'

// Injected so Sentry and the About modal always report the shipped version.
process.env.VITE_APP_VERSION = pkg.version

// Bake the Sentry DSN into the bundle. The user's machine has no env vars
// set, so we replace `process.env.SENTRY_DSN` references at build time with
// the literal string. Empty string when SENTRY_DSN isn't set in CI, which
// makes Sentry init a no-op (see src/main/sentry.ts).
const sentryDsn = JSON.stringify(process.env.SENTRY_DSN || '')

// The Linux .deb's prerm (build/linux/before-remove.sh) disconnects the agents by running
// resources/disconnect-agents.cjs in the app's own Electron in Node mode. That file has to
// stand alone. It sits outside app.asar, next to the binary, and nothing resolves node_modules
// or the main bundle's ESM chunks for it. So once main is written, this builds
// src/main/disconnectAgentsEntry.ts again on its own, as one CommonJS file. It is an SSR (Node)
// build with every dependency inlined, so only Node's builtins are left as requires. It lands
// in out/linux/, next to out/main/, and package.json build.linux.extraResources ships it.
function disconnectAgentsBundle(): Plugin {
  let outDir = ''
  let watching = false
  return {
    name: 'termpolis:disconnect-agents-bundle',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir, '..', 'linux')
      watching = !!config.build.watch
    },
    async closeBundle() {
      // `electron-vite dev` rebuilds main on every save. Only a real build ships this file.
      if (watching) return
      await viteBuild({
        configFile: false,
        root: __dirname,
        publicDir: false,
        logLevel: 'warn',
        build: {
          ssr: resolve(__dirname, 'src/main/disconnectAgentsEntry.ts'),
          outDir,
          emptyOutDir: true,
          target: 'node20',
          minify: false,
          sourcemap: false,
          reportCompressedSize: false,
          rollupOptions: {
            output: { format: 'cjs', entryFileNames: 'disconnect-agents.cjs', inlineDynamicImports: true },
          },
        },
        ssr: { noExternal: true, target: 'node' },
      })
    },
  }
}

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // BB11: embedding worker_thread — a second main-process entry, emitted next to
          // index.js so it can be spawned off the UI thread for ONNX inference.
          embedWorker: resolve(__dirname, 'src/main/embedWorker.ts'),
          // v1.63: the search re-ranker's worker_thread, spawned by the memory host so a cross-encoder
          // pass (several WASM threads) never blocks the thread that serves writes and the primer.
          rerankWorker: resolve(__dirname, 'src/main/rerankWorker.ts'),
          // 2.0 CONVO: "Hey Lumo" wake-word worker_thread: three small WASM nets over 80 ms frames, off the main thread.
          wakeWorker: resolve(__dirname, 'src/main/wakeWorker.ts'),
          // v1.26: the memory brain's utilityProcess entry — a third main-process entry, emitted
          // next to index.js so memoryClient can utilityProcess.fork() it. initSwarmMemory() costs
          // ~4,276ms on a real store; in this child that cost is ZERO on the main (PTY/paint) thread.
          memoryHost: resolve(__dirname, 'src/main/memoryHost.ts'),
          // v1.29: the Headroom compression proxy's utilityProcess entry — emitted next to
          // index.js so proxySupervisor can utilityProcess.fork() it. Compresses Claude's
          // tool_result/image bytes off the main (PTY/paint) thread.
          headroomProxy: resolve(__dirname, 'src/main/headroomProxy/proxyMain.ts'),
          // v1.47.1: the process host. Main is the thread that pumps every PTY, and uv_spawn
          // (CreateProcess on Windows) blocks the thread that calls it — measured at 48-623 ms per
          // git spawn, which is where ten seconds of typing lag came from. Every child process main
          // wants is forked from HERE instead.
          procHost: resolve(__dirname, 'src/main/procHost.ts'),
          // v1.56: the terminal process host (perf155 P14). node-pty's spawn (ConPTY + CreateProcess on Windows) blocks the
          // thread that calls it for 0.1-1.6 s, and main echoes every keystroke; terminals open from HERE instead.
          ptyHost: resolve(__dirname, 'src/main/ptyHost.ts'),
          // TERMQUERY: the models that answer the queries of terminals whose pty is in main (Linux, macOS, and Windows
          // without the pty host). Each parses all its terminal's output, which must not cost main's thread.
          answerHost: resolve(__dirname, 'src/main/answerHost.ts'),
          // Remote bridge, forked by remoteBridgeSupervisor. Its whole input is
          // an untrusted network, so a crash there must not take the app down, and
          // main stays free to pump PTY.
          remoteBridge: resolve(__dirname, 'src/main/remoteBridge/entry.ts'),
          // Lumopolis world compiler, forked lazily by world/worldClient.ts so a
          // big compile never blocks main. It must not import electron.
          worldHost: resolve(__dirname, 'src/main/world/worldHost.ts'),
          // GITUNWATCH: the git watch host, forked by watchClient.ts on the first git:watch. On macOS closing a watch
          // rebuilds the process's FSEvents stream on the closing thread, so the git registry's watches live here, off
          // main. It must not import electron.
          watchHost: resolve(__dirname, 'src/main/watchHost.ts'),
          // TALK: the natural voice, forked by voice/voiceClient.ts when "Speak answers" is on. Piper runs on onnxruntime-node here,
          // off main and off the renderer. It must not import electron.
          voiceHost: resolve(__dirname, 'src/main/voice/voiceHost.ts'),
          // BRAIN: the on-device answerer, forked by brain/brainClient.ts when a question is asked with "Answer on this computer" on.
          // node-llama-cpp (native, CPU only) runs here, off main and off the renderer. It must not import electron.
          llamaHost: resolve(__dirname, 'src/main/brain/llamaHost.ts'),
        },
      },
    },
    define: {
      'process.env.SENTRY_DSN': sentryDsn,
    },
    // Bundle pngjs INTO the child entry (headroomProxy) rather than externalize it, so the
    // utilityProcess never has to resolve it from node_modules at runtime — a missing/unresolvable
    // dep would crash the child (and silently disable the whole proxy).
    //
    // @xterm/headless is here for a second reason on top of that one. This bundle is ESM
    // (package.json says "type": "module") and @xterm/headless is CommonJS with no exports
    // map, so an externalized `import { Terminal } from '@xterm/headless'` throws
    // "Named export 'Terminal' not found" the moment the child starts — cjs-module-lexer
    // cannot see through its bundle to the named export. The child died before it could mint
    // a pairing code, so Settings opened a modal that never filled in a QR. Nothing in the
    // unit suite can catch that: vitest interops the import happily, and only the built
    // child is ESM. Bundling it converts the require at build time and removes both the
    // resolution and the interop from the runtime.
    // @xterm/addon-unicode11 is CommonJS too (its "module" build is not what Node resolves): bundled for the same reason.
    plugins: [externalizeDepsPlugin({ exclude: ['pngjs', '@xterm/headless', '@xterm/addon-unicode11'] }), disconnectAgentsBundle()]
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].js',
        },
      },
    },
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    // The Whisper voice worker pulls in Transformers.js, which code-splits via
    // dynamic import. Vite's default IIFE worker format can't do code-splitting;
    // ES module workers can (Electron 30 / Chromium supports module workers).
    worker: {
      format: 'es'
    },
    plugins: [react()],
    build: {
      rollupOptions: {
        output: {
          // Lumopolis's Try again loads the World chunk again at lumopolis-world.js?attempt=N (OF-3,
          // components/World/worldChunk.ts), so that chunk has one fixed name; scripts/verifyWorldChunk.cjs checks it.
          chunkFileNames: (chunk: { facadeModuleId: string | null }) =>
            /[\\/]components[\\/]World[\\/]index\.tsx?$/.test(chunk.facadeModuleId ?? '') ? `assets/${WORLD_CHUNK}` : 'assets/[name]-[hash].js'
        }
      }
    }
  }
})
