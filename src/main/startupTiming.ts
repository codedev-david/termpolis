// Where launch time goes, as one app.log line per launch:
//   [startup] modules=… ready=… window=… init=… painted=… (renderer: script=… paint=… after its navigation start)
// Main-side phases are ms since the process started (process.uptime()); `painted` is when main heard that the
// renderer's first React frame reached the screen, and the renderer's own two numbers are from its navigation
// start. Logged once, when the first paint lands, so a window reload (Ctrl+R) adds nothing. Costs a few
// timestamps and one IPC message per launch; never throws into the launch.

export interface RendererPaintReport {
  /** ms from the renderer's navigation start to its entry script running */
  script: number
  /** ms from the renderer's navigation start to its first React frame being painted */
  paint: number
}

export interface StartupTimer {
  /** Records phase `name` now; the first record of a name wins, and nothing is recorded after the line is logged. */
  mark(name: string): void
  /** The renderer painted: records `painted`, adds the renderer's report when it is valid, and logs the line once. */
  painted(report: RendererPaintReport | undefined): void
  marks(): Record<string, number>
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

export function createStartupTimer(uptimeSeconds: () => number, log: (line: string) => void): StartupTimer {
  const recorded: Record<string, number> = {}
  let done = false
  const mark = (name: string): void => {
    if (done || name in recorded) return
    recorded[name] = Math.round(uptimeSeconds() * 1000)
  }
  return {
    mark,
    painted(report) {
      if (done) return
      mark('painted')
      done = true
      const main = Object.entries(recorded).map(([k, v]) => `${k}=${v}ms`).join(' ')
      let line = `[startup] ${main}`
      if (report && finite(report.script) && finite(report.paint)) {
        recorded.rendererScript = Math.round(report.script)
        recorded.rendererPaint = Math.round(report.paint)
        line += ` (renderer: script=${recorded.rendererScript}ms paint=${recorded.rendererPaint}ms after its navigation start)`
      }
      try { log(line) } catch { /* timing is never worth a failed launch */ }
    },
    marks: () => ({ ...recorded }),
  }
}
