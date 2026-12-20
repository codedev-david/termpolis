import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { createLogger } from 'vite'
import react from '@vitejs/plugin-react'

// Suppress known deprecation warnings from @vitejs/plugin-react 4.x
// (uses esbuild API deprecated in Vite 6 bundled by vitest 4.x)
const logger = createLogger()
const origWarn = logger.warn.bind(logger)
logger.warn = (msg, ...args) => {
  if (typeof msg === 'string' && (
    (msg.includes('esbuild') && msg.includes('deprecated')) ||
    msg.includes('Both esbuild and oxc options were set')
  )) return
  origWarn(msg, ...args)
}

// Vite's option resolver also writes directly to stderr — intercept that too
const origStderrWrite = process.stderr.write.bind(process.stderr)
process.stderr.write = ((chunk: any, ...rest: any[]) => {
  const str = typeof chunk === 'string' ? chunk : chunk?.toString?.() ?? ''
  if (str.includes('esbuild') && str.includes('oxc')) return true
  return (origStderrWrite as any)(chunk, ...rest)
}) as typeof process.stderr.write

export default defineConfig({
  plugins: [react()],
  customLogger: logger,
  // The renderer's Vite root is src/renderer, so '/logo-termpolis.svg?url' reaches its public folder
  // there; Vitest's root is the repo, so point that one import at the same file.
  resolve: {
    alias: [{
      find: /^\/logo-termpolis\.svg\?url$/,
      replacement: fileURLToPath(new URL('./src/renderer/public/logo-termpolis.svg', import.meta.url)) + '?url',
    }],
  },
  // An inline PostCSS config, so a test run never loads postcss.config.js. Vitest empties every
  // stylesheet a test imports, but Vite's CSS plugin still loads a PostCSS config to process the
  // empty file. postcss.config.js loads @tailwindcss/postcss, a build-only devDependency, so on a
  // machine whose node_modules predates Tailwind 4 every test that imports a stylesheet (monaco's
  // modules import their own) would fail with "Failed to load PostCSS config". An emptied
  // stylesheet needs no PostCSS plugins.
  css: { postcss: { plugins: [] } },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    exclude: ['**/node_modules/**', '**/.worktrees/**', '**/e2e/**', '**/relay/**', '**/mobile/**'],
    // Vitest's DEFAULT is 5s, which this suite outgrew without anyone noticing. 344 files run in
    // parallel, and several tests do genuinely slow real work: embedding a corpus with the real bge
    // model, spawning an external unzip, writing hundreds of encrypted entries. Loaded, they blow
    // past 5s — so they failed the full suite, passed in isolation, and got written off as "flaky".
    // They were never flaky: they were being cut off MID-RUN, having already computed correct results
    // (recallBenchmark printed its complete BENCH-TIER numbers, then died to "Test timed out in
    // 5000ms"). A timeout on a loaded box reads as "the code is broken" when it means "the box is
    // busy" — and the cost of that lie is a gate nobody trusts, which is a gate nobody keeps.
    //
    // This is a BUDGET, not a tolerance. It never weakens an assertion; it only stops the clock from
    // pre-empting one. Genuinely hung tests still fail, just 30s later — irrelevant next to a ~200s
    // suite. The real-bge benchmarks set their own, longer budget locally.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Projects in one run: the main-process tests under tests/electron/ run in node, everything
    // else in jsdom. This used to be `environmentMatchGlobs: [['tests/electron/**', 'node']]`, which
    // vitest 4 dropped without a word, so tests/electron quietly ran under jsdom with jsdom's
    // globals (window, document, a browser-ish URL/Blob) that the Electron main process never has.
    // A file can still pick its own environment with a `// @vitest-environment` pragma.
    // Every project extends this config, so setupFiles, timeouts, plugins and the coverage block
    // below apply to the whole run exactly as before.
    projects: [
      {
        extends: true,
        test: { name: 'renderer', environment: 'jsdom', exclude: ['tests/electron/**'] },
      },
      {
        extends: true,
        test: {
          name: 'main',
          environment: 'node',
          include: ['tests/electron/**/*.test.{ts,tsx}'],
          // The lockdown proof sets __PSLockdownPolicy, which locks down every PowerShell on the machine while it
          // runs, so it runs only in a vitest process of its own: the step in test.yml that sets
          // TERMPOLIS_LOCKDOWN_PROOF=1. Every other run leaves it out here, in the config, so the exclusion holds
          // however vitest is started (Tests, the release gate, a hand run). A CLI --exclude did not: vitest does
          // not apply it to the projects below. If the file is ever collected without the opt-in on a hosted
          // Windows runner, its own refusal test fails the run (lockdownProofGate.ts).
          // The real-process proofs (*.process.test.ts) are left out too: they run in the `process` project below.
          exclude: [
            '**/node_modules/**', '**/.worktrees/**', '**/*.process.test.{ts,tsx}',
            ...(process.env.TERMPOLIS_LOCKDOWN_PROOF === '1' ? [] : ['tests/electron/stuckProcessesLockdownProof.test.ts'])
          ],
        },
      },
      // The real-process proofs (*.process.test.ts): each forks or spawns real children (the notes kill test runs 200
      // seeds of writers and hosts killed at random). They are out of `main` so the unit job never runs them under
      // --retry (a retry doubles the load, and vitest's timeout does not stop a test body that keeps forking) or under
      // coverage, and CI runs this project in its own job (.github/workflows/process-tests.yml): alone, no retry, no
      // coverage, with its own time limit (DSN ruling D9-7). Every CI step that runs the suite names its projects, so a
      // plain `npx vitest run` here still runs these too; `--project renderer --project main` leaves them out.
      {
        extends: true,
        test: { name: 'process', environment: 'node', include: ['tests/electron/**/*.process.test.{ts,tsx}'] },
      },
    ],
    coverage: {
      provider: 'v8',
      // 'lcov' is not for humans — nothing reads coverage/lcov.info by eye. It is the format
      // coverageReader.ts parses, which is what the in-app features are built on: the coverage
      // gutter on a diff hunk, its coverage:for-file IPC channel, and the test_coverage MCP
      // tool. Without it those all answer "no coverage artifact found" on this very repo,
      // immediately after a full `npm run test:coverage` — the one answer guaranteed to be
      // read as "the feature is broken" rather than "the reporter is not emitting it".
      //
      // Additive: thresholds are enforced from the separate `thresholds` key below, so adding
      // an output format cannot move the gate.
      reporter: ['text', 'html', 'lcov'],
      // Vitest defaults this to false, which means ONE failing test — a flake, a timeout,
      // anything — silently suppresses the entire coverage report. That is backwards: the
      // run where something broke is exactly the run where you want to see whether the
      // gate still holds, and a missing table reads as "coverage did not run" rather than
      // "coverage was withheld". Thresholds are still enforced either way.
      reportOnFailure: true,
      // Every TypeScript file under src is measured (FLAKES R12 item 4). The old list named eight trees, so 41 files
      // outside them (hooks/, completions/, corrections/, themes/, the renderer's App.tsx and main.tsx, and .ts files
      // under components/, World's replyGate.ts among them) were never in the global gate, and per-glob 100%
      // thresholds such as components/World/** and introManifest.ts checked only part of what they name, or nothing.
      // Measured before the change (run 46589520918, Windows): with all 41 in, the global gate reads
      // 99.1 / 98.8 / 98.1 / 98.2 (lines / statements / branches / functions) against 97 / 96 / 95 / 96.
      // .cjs files are not here yet: in-process v8 coverage does not see the ones that run as child processes, so
      // they wait for the subprocess mechanism (item 4, .cjs).
      include: [
        'src/**/*.ts',
        'src/**/*.tsx',
        // The browser client's logic (web-remote/). Its screens under web-remote/src/ui/ are not listed: they are DOM and
        // xterm.js wiring that jsdom cannot meaningfully run (no WebCrypto, no layout, no WebSocket), so they are checked by
        // typecheck + lint and by running the built page in a real browser. Everything with a decision in it lives in
        // web-remote/src/core/ on purpose, and is gated here.
        'web-remote/src/core/**/*.ts',
      ],
      exclude: [
        '**/*.d.ts',
        '**/node_modules/**',
        '**/types/**',
        'src/main/types.ts',
        'src/renderer/src/lib/sentry.ts',
        'src/main/sentry.ts',
        'src/main/autoUpdater.ts',
        'src/main/embedWorker.ts', // BB11: worker_thread + real spawner — integration, exercised in-app not in vitest
        'src/main/rerankWorker.ts', // v1.63: the re-ranker's worker_thread, same shape as embedWorker.ts
        'src/renderer/src/lib/hand/handTracking.worker.ts', // hand control: a thin shell over MediaPipe in a module worker, like embedWorker.ts; trackerProtocol.ts holds its logic (tested) and the fake-camera e2e runs it
        'src/renderer/src/lib/hand/handAssets.ts', // hand control: three ?url imports (Vite file paths), no logic; the worker is its only reader
        'src/main/wakeWorker.ts', // 2.0 CONVO: the wake-word worker_thread (real ORT), same shape as rerankWorker.ts
        'src/renderer/src/lib/terminalDefaults.ts',
        'src/renderer/src/lib/outputPatterns.ts',
        'src/renderer/src/lib/homedir.ts',
        'src/renderer/src/components/TitleBar/TitleBar.tsx',
        // Types only — `import type` / `export type` / `export interface` and nothing
        // else, so the emitted JS is empty and v8 scores the file 0/0/0/0. That 0 was
        // not untested code, it was no code: there is no statement a test could reach.
        // Same reason `**/types/**` and src/main/types.ts are already excluded above;
        // leaving it in only drags the gate down with a number no test can ever move.
        'src/main/workflow/contracts.ts',
        'src/shared/world/types.ts', // Lumopolis WorldDoc contract: types only, no emitted JS (see contracts.ts above)
      ],
      thresholds: {
        // Gates apply to Windows CI only (see .github/workflows/test.yml).
        // src/main has ~19 `process.platform === 'win32'` checks whose
        // win32 side never executes on Linux/macOS — running the gate on
        // every platform would flap at ~1% drift. Windows is the one
        // platform that hits every branch, so these are the real ceilings
        // the project enforces.
        //
        // Hard floors. Anything below means we stopped writing tests, not that the codebase got
        // harder. Backfill tests on the offending file(s) — NEVER lower the gate.
        //
        // RAISED in v1.25.5. The old floors (90/90/85/90) had stopped doing their job: actual
        // coverage was 91.39 / 85.41 / 90.08 / 93.78 — i.e. FUNCTIONS cleared its gate by 0.08 and
        // branches by 0.41. A gate you clear by a rounding error is not a gate; it is a tripwire
        // that goes off on the next commit, and the cheapest way to make it green is to delete a
        // test. So ~1,000 real tests went in (the worst offender by far was src/main/index.ts: 162
        // uncovered functions, 43.7% branch coverage — ~100 IPC handlers that nothing invoked),
        // taking coverage to 96.63 / 93.27 / 96.02 / 97.78.
        //
        // These floors sit ~1-2 points under that: high enough that a regression is caught, with
        // enough slack that normal drift does not flap the build.
        //
        // RAISED AGAIN in v1.25.7 to 96/93/96/97. Coverage is now 97.59 / 94.53 / 97.10 / 98.56. The
        // holes that remain are genuinely hard, not laziness: require('fs') paths that vi.mock cannot
        // reach, platform-gated arms that only run on the other OS, and provably dead defensive code.
        //
        // BRANCHES RAISED to 95 in v1.32.3. Branches was the laggard of the four and the floor with
        // the least meaning — 93 had drifted to ~2.5 points of dead slack. ~460 new tests went in
        // against the defensive arms that dominate a v8 branch count (`??`/`?.`/`||` fallbacks, catch
        // blocks, the implicit else of an if), taking branches from 93.46% to over 95%. The other
        // three floors are unchanged: they were already tight, and moving four numbers at once makes
        // a future failure ambiguous.
        lines: 97,
        functions: 96,
        branches: 95,
        statements: 96,
        // Lumopolis (world view): every line of its code is gated at 100%.
        'src/shared/world/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'src/main/world/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'src/main/launchIntro.ts': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'src/renderer/src/lib/launchIntro.ts': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'src/renderer/src/components/LaunchIntro/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'src/renderer/src/assets/intro/introManifest.ts': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'src/renderer/src/world/engine/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'src/renderer/src/components/World/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
        'src/world-export/**': { lines: 100, functions: 100, branches: 100, statements: 100 },
      },
    },
  },
})
