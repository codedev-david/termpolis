// First: refuse legacy screen capture through getUserMedia before any other module runs (lib/mediaGuard.ts).
import './installMediaGuard'
import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import './assets/fonts/fonts.css'
import '@fortawesome/fontawesome-free/css/all.min.css'
// monaco-bootstrap is NOT imported here any more — it pulled ~8.8 MB of monaco-editor into the eager
// entry chunk, blocking first paint, even though the only <Editor> lives in the lazy SettingsPane.
// It is now chained into that lazy import (see App.tsx), so monaco loads only when Settings opens.
import { initSentry, syncConsentFromMain } from './lib/sentry'
import { installRendererLogBridge, type ConsoleLike } from './lib/rendererLogBridge'
import { ErrorBoundary } from './components/ErrorBoundary/ErrorBoundary'
import App from './App'
import { seedAutoDefault } from './lib/autoModel'
import { applyRouterSettings } from './lib/messageRoute'
import { anyWebglAnswer, warmHardwareWebgl } from './lib/webglSupport'
import { installPageTooltips } from './lib/pageTooltips'
import { exposesWorldProbe } from './lib/testAgents'
// Vite's `?worker` suffix bundles the probe as its own worker file, as monaco-bootstrap.ts does for Monaco's.
import WebglProbeWorker from './lib/webglProbe.worker?worker'

// When this entry script started running, in ms from the page's navigation start (for app.log's `[startup]` line).
const scriptStartedAt = performance.now()

// Termpolis runs only as its window's own page. A copy of it framed inside the page (the
// permission e2e frames one, to show main refuses a subframe at the app's own URL) starts nothing:
// no log bridge, no settings writes, no render.
const framed = window.top !== window.self

if (!framed) startApp()
// Nor does it show index.html's title-bar outline (drawn before this script runs): the framed root is left empty.
else document.getElementById('root')?.replaceChildren()

function startApp(): void {
  // Mirror this side's console into the app log BEFORE anything else runs, so a failure
  // during the very first render still ends up somewhere a user can read it (Ctrl+Shift+O).
  // Sentry only sees crashes, and only with crash reports on and a DSN configured; this sees
  // everything and never leaves the machine.
  installRendererLogBridge(
    console as unknown as ConsoleLike,
    (level, message) => window.termpolis?.writeAppLog?.(level, message),
    { errorSource: window },
  )

  // Crash reporting starts from the consent last mirrored here, so the first render is covered;
  // then main, which owns the consent, confirms it (and turns reporting off if it changed).
  initSentry()
  void syncConsentFromMain()
  // v1.55.0: a fresh install starts Claude on Auto; an existing one is told once that Auto exists.
  seedAutoDefault()
  // v1.56.0: tell main which Claude terminals get a model per message (Settings › Default Models).
  applyRouterSettings()

  // Tooltips drawn in the page: the browser's own open a window each, which could stop the picture (lib/pageTooltips.ts).
  installPageTooltips()

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  )
  // Two frames on, React's first render is on screen: tell main, which completes this launch's `[startup]` line
  // in app.log (src/main/startupTiming.ts) with how long the page took to get here.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    window.termpolis?.reportStartupPainted?.({ script: scriptStartedAt, paint: performance.now() })
  }))
  // The terminals' GPU check, asked once at start in a worker, off this thread: on this thread it froze the page for
  // seconds whenever the GPU was busy (lib/webglSupport.ts).
  warmHardwareWebgl(WebglProbeWorker as unknown as new () => Worker)
  // E2E only: the World's WebGL answer and when it came, so a test can wait for it (world-platform, OF-8).
  if (exposesWorldProbe()) {
    (window as unknown as { __termpolis_webgl_answer?: typeof anyWebglAnswer }).__termpolis_webgl_answer = anyWebglAnswer
  }
}
