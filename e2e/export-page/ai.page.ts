/**
 * "Include on-page AI" (the export dialog's option), proven offline in every browser with a FAKE runtime (fakeBrain.ts:
 * CI has no weights; the real ones are checked by scripts/pageAiRealCheck.mjs). What is real here is everything around
 * the runtime: the page's blocks and CSP (a blob: worker may start, nothing else is loosened), the loading and ready
 * state, the Stop button, the validator and the fall back to the search answer. Every page makes ZERO requests of its own
 * beyond the file itself, throws nothing and draws no CSP violation, and the search answers at once, before the AI is ready.
 */
import type { Page } from '@playwright/test'
import { ask, expect, test, type Opened } from './helpers'
import { aiHtml, KEYWORD_HTML } from './paths'

const STATE = '.wx-ask-ai-state'
const ANSWER = '.wx-ask-answer'
const LOADING = 'On-page AI is loading… search works now.'
const READY = 'On-page AI is ready.'
const FAILED = "On-page AI couldn't start in this browser; answers come from search."
const STOPPED = 'On-page AI is stopped; answers come from search.'
const QUESTION = 'where do the terminal shells actually run'

/** A slow Mac took over 5 s to start the fake runtime. How fast a page is ready is smart.page.ts's to judge. */
const START_MS = 30_000
const aiState = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as { __worldExportAi: { state(): string } }).__worldExportAi.state())
const release = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => typeof (window as unknown as { __openBrain?: unknown }).__openBrain === 'function', undefined, { timeout: START_MS })
  await page.evaluate(() => (window as unknown as { __openBrain(): void }).__openBrain())
}
const quiet = async (o: Opened): Promise<void> => {
  expect(o.foreign(), 'requests other than the page itself').toEqual([])
  expect(o.errors).toEqual([])
  expect(await o.violations(), 'CSP violations').toEqual([])
}

test('the page is usable at once, then the AI is ready and words the answer from the parts it cites', async ({ open }) => {
  const o = await open(aiHtml('hold'))
  await expect(o.page.locator(STATE)).toHaveText(LOADING)
  await expect(o.page.locator('.wx-ask')).toHaveAttribute('data-ai', 'loading')
  await expect(o.page.locator('.wx-ask-ai-stop')).toBeVisible()
  // Searching works while the model loads, and nothing waits on it.
  expect(await ask(o.page, QUESTION)).toContain('b-pty')
  await expect(o.page.locator(ANSWER)).toBeHidden()
  await release(o.page)
  await expect(o.page.locator(STATE)).toHaveText(READY)
  await expect(o.page.locator(ANSWER)).toBeVisible()
  await expect(o.page.locator(`${ANSWER} .wx-ask-cite`).first()).toBeVisible()
  expect(await aiState(o.page)).toBe('ready')
  const stats = await o.page.evaluate(() => (window as unknown as { __worldExportAi: { stats(): { state: string; readyMs: number | null; answers: Array<{ outcome: string }> } } }).__worldExportAi.stats())
  expect(stats.state).toBe('ready')
  expect(stats.readyMs).not.toBeNull()
  expect(stats.answers.map((a) => a.outcome)).toEqual(['phrased'])
  // The runtime was handed the page's own bytes: the wasm block and the weights block.
  const fake = await o.page.evaluate(() => (window as unknown as { __fakeBrain: { mode: string; wasmBytes: number; modelBytes: number } }).__fakeBrain)
  expect(fake.mode).toBe('hold')
  expect(fake.wasmBytes).toBe(8)
  expect(fake.modelBytes).toBe(4)
  // A second question is phrased too, and a cite chip leads to its part.
  expect(await ask(o.page, 'how does the phone connect to my desktop')).not.toEqual([])
  await expect(o.page.locator(ANSWER)).toBeVisible()
  await quiet(o)
})

test('Stop frees the AI for good, and the search answers as before', async ({ open }) => {
  const o = await open(aiHtml('hold'))
  await expect(o.page.locator(STATE)).toHaveText(LOADING)
  await o.page.locator('.wx-ask-ai-stop').click()
  await expect(o.page.locator(STATE)).toHaveText(STOPPED)
  await expect(o.page.locator('.wx-ask-ai-stop')).toBeHidden()
  expect(await aiState(o.page)).toBe('stopped')
  // The runtime finishing its start after the stop (if the page had begun it) changes nothing.
  await o.page.evaluate(() => (window as unknown as { __openBrain?: () => void }).__openBrain?.())
  expect(await ask(o.page, QUESTION)).toContain('b-pty')
  await expect(o.page.locator(ANSWER)).toBeHidden()
  expect(await aiState(o.page)).toBe('stopped')
  await quiet(o)
})

test('an answer that cites a part it was not given is refused: the search answer stands', async ({ open }) => {
  const o = await open(aiHtml('bad-cite'))
  await expect(o.page.locator(STATE)).toHaveText(READY, { timeout: START_MS })
  expect(await ask(o.page, QUESTION)).toContain('b-pty')
  await expect.poll(() => o.page.evaluate(() => (window as unknown as { __worldExportAi: { stats(): { answers: Array<{ outcome: string }> } } }).__worldExportAi.stats().answers.map((a) => a.outcome))).toEqual(['bad-cite'])
  await expect(o.page.locator(ANSWER)).toBeHidden()
  await quiet(o)
})

test('a runtime that fails while answering leaves the search answer', async ({ open }) => {
  const o = await open(aiHtml('complete-fails'))
  await expect(o.page.locator(STATE)).toHaveText(READY, { timeout: START_MS })
  expect(await ask(o.page, QUESTION)).toContain('b-pty')
  await expect.poll(() => o.page.evaluate(() => (window as unknown as { __worldExportAi: { stats(): { answers: Array<{ outcome: string }> } } }).__worldExportAi.stats().answers.map((a) => a.outcome))).toEqual(['error'])
  await expect(o.page.locator(ANSWER)).toBeHidden()
  await quiet(o)
})

test('a runtime that cannot start is said to, and the search answers', async ({ open }) => {
  const o = await open(aiHtml('start-fails'))
  await expect(o.page.locator(STATE)).toHaveText(FAILED)
  await expect(o.page.locator('.wx-ask-ai-stop')).toBeHidden()
  expect(await ask(o.page, QUESTION)).toContain('b-pty')
  await quiet(o)
})

test('a page exported without the AI has none of it: no row, no handle, the same CSP', async ({ open }) => {
  const o = await open(KEYWORD_HTML)
  await expect(o.page.locator('.wx-ask')).toBeVisible()
  await expect(o.page.locator('.wx-ask-ai')).toHaveCount(0)
  expect(await o.page.evaluate(() => typeof (window as unknown as { __worldExportAi?: unknown }).__worldExportAi)).toBe('undefined')
  expect(await o.page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '')).not.toContain('blob:')
  await quiet(o)
})

test('the AI page loosens the CSP by blob: in script-src and nothing else', async ({ open }) => {
  const o = await open(aiHtml('start-fails'))
  const csp = await o.page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '')
  expect(csp).toBe("default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; connect-src 'none'")
  await quiet(o)
})
