/**
 * The renderer's console and page errors, kept from the app's launch and attached to any world test
 * that fails (OF-3: a pane that stayed on "Opening Lumopolis…" left nothing behind to read).
 *
 * `recordRenderer(app)` listens to every window the app has and every one it opens later; launchWorldApp
 * calls it, so a spec that launches through it records from the start. `attachRendererLogOnFailure()` is
 * called once at the top of a spec file: a failed test gets everything recorded since the file began,
 * with a marker where the test started, as `renderer-log.txt`. `rendererLog()` reads the same lines, from the file's
 * start: a worker runs several spec files in turn, and another file's lines are not this one's. Main's stdout and stderr
 * are kept the same way and attached as `main-log.txt` (DSN-F1).
 */
import { test, type ElectronApplication, type Page } from '@playwright/test'
import * as fs from 'node:fs'

const lines: string[] = []
/** Where the current spec file's launch began in `lines` (one worker runs one file at a time), and that file. */
let fileStart = 0
let fileOf: string | undefined
const watched = new WeakSet<Page>()
const started = Date.now()

function stamp(): string {
  return `+${((Date.now() - started) / 1000).toFixed(3)}s`
}

/** Records one window's console messages (every type, with where they came from) and page errors. */
export function recordPage(page: Page): void {
  if (watched.has(page)) return
  watched.add(page)
  page.on('console', (m) => {
    const at = m.location()
    const where = at?.url ? ` (${at.url.split('/').pop()}:${at.lineNumber})` : ''
    lines.push(`${stamp()} console.${m.type()}: ${m.text()}${where}`)
  })
  page.on('pageerror', (e) => lines.push(`${stamp()} pageerror: ${e.stack ?? e.message}`))
  page.on('crash', () => lines.push(`${stamp()} renderer crashed`))
}

/** Main's own output (its stdout and stderr, where its console lines go), kept the same way: DSN-F1, a design draft that
 *  hung left no line of main's behind. Attached to a failed test as `main-log.txt`. */
const mainLines: string[] = []
let mainFileStart = 0
const mainWatched = new WeakSet<ElectronApplication>()

/** Records the main process's stdout and stderr, line by line. */
export function recordMain(app: ElectronApplication): void {
  if (mainWatched.has(app)) return
  mainWatched.add(app)
  const proc = app.process()
  for (const [name, stream] of [['stdout', proc.stdout], ['stderr', proc.stderr]] as const) {
    let rest = ''
    stream?.on('data', (d: Buffer) => {
      const parts = (rest + d.toString()).split(/\r?\n/)
      rest = parts.pop() ?? ''
      for (const line of parts) if (line !== '') mainLines.push(`${stamp()} main.${name}: ${line}`)
    })
    stream?.on('end', () => {
      if (rest !== '') mainLines.push(`${stamp()} main.${name}: ${rest}`)
      rest = ''
    })
  }
}

/** Records every window of `app`, the ones open now and the ones it opens later, and main's own output. */
export function recordRenderer(app: ElectronApplication): void {
  for (const page of app.windows()) recordPage(page)
  app.on('window', recordPage)
  recordMain(app)
}

/**
 * The lines recorded since the calling spec file began (a copy): never an earlier file's, which the same worker ran
 * before it (OF-3: an earlier spec's slow open would add its own "still opening" line). Throws in a file that did not
 * call attachRendererLogOnFailure(), which marks where the file began.
 */
export function rendererLog(): string[] {
  const file = test.info().file
  if (file !== fileOf) throw new Error(`rendererLog() in ${file}: call attachRendererLogOnFailure() at the top of the file, which marks where its lines begin`)
  return lines.slice(fileStart)
}

/** Registers, in the calling spec file, the hooks that attach the renderer's log to a failed test. */
export function attachRendererLogOnFailure(): void {
  let testStart = 0
  let mainTestStart = 0
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the first argument's fixtures, and this hook uses none
  test.beforeAll(({}, testInfo) => {
    fileStart = lines.length
    mainFileStart = mainLines.length
    fileOf = testInfo.file
  })
  test.beforeEach(() => {
    testStart = lines.length
    mainTestStart = mainLines.length
  })
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the first argument's fixtures, and this hook uses none
  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return
    const body = [
      ...lines.slice(fileStart, testStart),
      `----- ${testInfo.title} started -----`,
      ...lines.slice(testStart),
    ]
    await testInfo.attach('renderer-log.txt', { body: body.join('\n'), contentType: 'text/plain' })
    const main = [
      ...mainLines.slice(mainFileStart, mainTestStart),
      `----- ${testInfo.title} started -----`,
      ...mainLines.slice(mainTestStart),
    ]
    await testInfo.attach('main-log.txt', { body: main.join('\n'), contentType: 'text/plain' })
    // The list reporter cuts an attachment to a few lines, and a body attachment is not in test-results/: also keep both as files there (a failure only).
    try {
      fs.writeFileSync(testInfo.outputPath('main-log.txt'), main.join('\n'))
      fs.writeFileSync(testInfo.outputPath('renderer-log.txt'), body.join('\n'))
    } catch { /* best effort */ }
  })
}
