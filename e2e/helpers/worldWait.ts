/**
 * The world specs' waits on a state, never on a clock. A fixed sleep standing in for a state is a flake by itself:
 * short on a slow runner, and quiet when the state never comes. Each helper here reads what the app itself reports
 * (the renderer's rest, the probe's hover and world, the store's terminals and the shell's prompt report, the page's
 * own frames) and, at a generous deadline, FAILS with the state it saw last: a camera that never rests is a red test,
 * never a skipped wait. world-responsive.spec.ts's rest() is the model.
 */
import type { Page } from '@playwright/test'
import { lastPromptReport } from '../../src/shared/accountSwitch'

/** Each wait's deadline: generous, as a software frame on a slow runner can take seconds. */
export const WAIT_MS = 60_000

interface Visual { framedAt: number | null; restHeld: string | null; flight?: { active: boolean } }
interface WaitProbe {
  drawn(): { frames: number; visual?: Visual }
  hovered?(): string | null
  generatedAt?(): number
}
// Read in the page: a function of this file is not there, so each read names the probe itself.
type ProbeWin = { __termpolis_world?: WaitProbe }

/** Polls `read` until `done` holds of what it read; at the deadline throws, naming `what` and the last value read. */
async function until<T>(what: string, read: () => Promise<T>, done: (v: T) => boolean, say: (v: T | undefined) => string, timeout = WAIT_MS): Promise<T> {
  const deadline = Date.now() + timeout
  let last: T | undefined
  let error = ''
  for (let i = 0; ; i++) {
    try {
      last = await read()
      error = ''
      if (done(last)) return last
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    if (Date.now() >= deadline) break
    await new Promise((r) => setTimeout(r, i < 4 ? 50 : 200)) // the poll's own pace, not a stand-in for the state
  }
  throw new Error(`${what}: not so after ${timeout} ms; last seen: ${say(last)}${error ? `; the last read threw: ${error}` : ''}`)
}

/**
 * Two of the page's own frames (requestAnimationFrame twice): what was changed before the call (a style tag, a card
 * mounted, a click's handlers and the effects they set off) has been laid out and painted. Fails when no two frames
 * come in the deadline.
 */
export async function waitForPaint(page: Page, what = 'the page painted', timeout = WAIT_MS): Promise<void> {
  const painted = await page.evaluate((ms) => new Promise<boolean>((resolve) => {
    const deadline = setTimeout(() => resolve(false), ms)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(deadline)
      resolve(true)
    }))
  }), timeout)
  if (!painted) throw new Error(`${what}: the page painted no two frames in ${timeout} ms`)
}

interface RestSeen { at: number | null; held: string | null; frames: number; flight: boolean; hovered: string | null; building: boolean }

/**
 * The framing at rest, as the renderer reads it (motionState): framedAt set AND restHeld null. framedAt is
 * framingQuiet() ? restAt : null (no flight, look, settle or change, and a frame drawn since that found the framing
 * quiet with nothing moving: glides, eases and names placing make a frame moving); restHeld null adds no arrival
 * running. `hoverGone`: the probe's hover is none too (the pointer left the map). The 2D map reports a rest at once
 * (framedAt 0, restHeld null).
 * A world given to the viewer and still being built off the scene is not on the screen yet: no rest until it is.
 * No stale rest: every start of a flight, look, settle or change, and every drag (controls 'start'), wheel or key,
 * ends the rest in the act's own task (wake() sets restAt null; a flight's start makes rig.flying() true), pinned by
 * the renderer's unit tables (threeRenderer.r13 "the start sites, pinned", r15wake, createWorldViewer's wake rows).
 * The two page frames first let an act that reaches the renderer a task later (a React effect, a ResizeObserver's
 * settle) land before the rest is read.
 */
export async function waitForRest(page: Page, opts: { hoverGone?: boolean; what?: string; timeout?: number } = {}): Promise<void> {
  const what = opts.what ?? (opts.hoverGone ? 'the framing at rest and the hover gone' : 'the framing at rest')
  await waitForPaint(page, what)
  await until(
    what,
    () => page.evaluate((): RestSeen | null => {
      const p = (window as unknown as ProbeWin).__termpolis_world
      if (!p) return null
      const d = p.drawn()
      const v = d.visual
      return { at: v ? v.framedAt : null, held: v ? v.restHeld : 'no visual state', frames: d.frames, flight: v?.flight?.active === true, hovered: p.hovered ? p.hovered() : null, building: p.generatedAt?.() === -1 }
    }),
    (s) => s !== null && !s.building && s.at !== null && s.held === null && (!opts.hoverGone || s.hovered === null),
    (s) => (s ? `${s.building ? 'a newer world still being built, ' : ''}framedAt ${s.at}, held off by ${s.held ?? 'nothing'}, flight ${s.flight ? 'active' : 'none'}, frame ${s.frames}, hovered ${s.hovered ?? 'none'}` : 'no world probe (no world drawn)'),
    opts.timeout,
  )
}

/** The generatedAt of the world the pane has loaded and drawn (the probe's), or -1 with none. */
export const worldGeneratedAt = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as ProbeWin).__termpolis_world?.generatedAt?.() ?? -1)

/** The pane has loaded and drawn a world generated at `atLeast` or later: a stored world, a recompile, a regroup. */
export async function waitForWorldDrawn(page: Page, atLeast: number, what: string, timeout = WAIT_MS): Promise<void> {
  await until(what, () => worldGeneratedAt(page), (g) => g >= atLeast, (g) => `the pane's world generated at ${g ?? 'unknown'}, wanted ${atLeast} or later`, timeout)
}

/** The app shell has mounted: App's first effects ran (it sets __termpolis_test_state there), so a first-run dialog is in the page if it shows at all. */
export async function waitForAppMounted(page: Page, timeout = WAIT_MS): Promise<void> {
  await until(
    'the app shell mounted',
    () => page.evaluate(() => typeof (window as unknown as { __termpolis_test_state?: unknown }).__termpolis_test_state === 'function'),
    (v) => v,
    () => 'window.__termpolis_test_state not set yet (App not mounted)',
    timeout,
  )
}

/** The ids of the terminals the app has now (its store), for waitForShellReady. */
export const terminalIds = (page: Page): Promise<string[]> => page.evaluate(() =>
  ((window as unknown as { __termpolis_test_state?: () => { terminals: Array<{ id: string }> } }).__termpolis_test_state?.().terminals ?? []).map((t) => t.id))

/** The terminal the app added since `before` (terminalIds read before the Create click): its id, once it is in the store. */
export async function waitForNewTerminal(page: Page, before: string[], timeout = WAIT_MS): Promise<string> {
  const ids = await until(
    'the new terminal in the store',
    () => terminalIds(page),
    (now) => now.some((id) => !before.includes(id)),
    (now) => `terminals ${JSON.stringify(now ?? [])}, ${JSON.stringify(before)} before`,
    timeout,
  )
  return ids.find((x) => !before.includes(x)) as string
}

/**
 * Terminal `id`'s shell is up: main's buffer of it holds a prompt report (shellIntegration.ts: OSC 9;9 from PowerShell
 * and cmd, OSC 7 from bash, zsh and fish; the one matcher main and agentLaunch read prompts with), as agentLaunch waits
 * for before it types a launch line.
 */
export async function waitForShellReady(page: Page, id: string, timeout = WAIT_MS): Promise<void> {
  await until(
    `terminal ${id}'s shell at its first prompt`,
    () => page.evaluate(async (t) => {
      const r = await (window as unknown as { termpolis: { readTerminalBuffer(id: string): Promise<{ success: boolean; data?: { output?: string } }> } }).termpolis.readTerminalBuffer(t)
      return r && r.success && r.data ? r.data.output ?? '' : ''
    }, id),
    (out) => lastPromptReport(out) >= 0,
    (out) => `${(out ?? '').length} chars of output, no prompt report; its end: ${JSON.stringify((out ?? '').slice(-160))}`,
    timeout,
  )
}

/** The map's change toast is gone: none in the page, or hidden, or empty. */
export async function waitForToastGone(page: Page, timeout = WAIT_MS): Promise<void> {
  await until(
    'the change toast gone',
    () => page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.lw-toast')
      return el && !el.hidden && el.textContent ? el.textContent : null
    }),
    (t) => t === null,
    (t) => `the toast still up: ${JSON.stringify(t)}`,
    timeout,
  )
}

/**
 * The map's selection is `id` (the probe's selection(), set as the card for it is rendered) and the page has painted
 * since, so the card on screen is that one: a link in a card clicked, its part's card up.
 */
export async function waitForSelected(page: Page, id: string, timeout = WAIT_MS): Promise<void> {
  await until(
    `${id} selected`,
    () => page.evaluate(() => (window as unknown as { __termpolis_world?: { selection(): { id: string } | null } }).__termpolis_world?.selection()?.id ?? null),
    (sel) => sel === id,
    (sel) => `the selection is ${sel ?? 'none'}`,
    timeout,
  )
  await waitForPaint(page, `${id}'s card painted`)
}
