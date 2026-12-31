/**
 * KEEPSCROLL E2E -- a pane kept alive across Settings and a view switch still scrolls from where it is.
 *
 * Keep-alive (TYPEP95-2) moves a pane's DOM instead of rebuilding the pane: into the parking div (display:none) while
 * Settings is open, and from one view's slot to another's. A moved or undisplayed element loses its scroll offset, so
 * xterm's scroll element comes back at scrollTop 0 while xterm still shows the bottom of the buffer. xterm 5.5 compares
 * the buffer position with the offset it last recorded, not with the element's, so nothing puts it back while the line
 * count and the size stay the same; the next wheel turn then scrolls from 0, and the view jumps to the top of the
 * scrollback (1.65.0 met the same reset when a sidebar reorder moved a tab's pane; TabView.tsx). Before keep-alive a
 * Settings round trip rebuilt the pane, which replayed and came back at the bottom.
 *
 * A node program prints 300 numbered lines (no mouse tracking, so the wheel scrolls xterm's own scrollback); the pane
 * is at the bottom. Each step turns the wheel DOWN over the pane, which at the bottom must change nothing: the scroll
 * element stays at its end and, on the DOM renderer, the last line stays drawn. Then (4) with a second terminal in Split
 * View, the pane is scrolled back and the two panes are swapped by a header drag (1.65.0): the swap moves the pane to the
 * other spot, and it must stay where it was and take the next wheel turn from there.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { titled } from './helpers/titled'

const LINES = 300
const PROGRAM = `for (let i = 1; i <= ${LINES}; i++) process.stdout.write('KEEPSCROLL-' + i + '\\r\\n')\nprocess.stdout.write('KEEPSCROLL-' + 'DONE\\r\\n')\n`

async function launch(): Promise<{ app: ElectronApplication; page: Page; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-keepscroll-'))
  const shell = process.platform === 'win32' ? 'powershell' : 'bash'
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ terminals: [], workspaces: [], defaultShell: shell, viewMode: 'tabs' }))
  const app = await electron.launch({
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${dir}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1' },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    try {
      localStorage.setItem('termpolis.onboarding.seen.v1', '1')
      localStorage.setItem('termpolis.telemetry.optIn', '0')
    } catch { /* ignore */ }
  })
  const onboard = page.locator('[aria-labelledby="onboarding-title"]')
  if (await onboard.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await onboard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
  return { app, page, dir }
}

interface Scroll { top: number; max: number; height: number; renderer: 'dom' | 'webgl'; last: string; rowHeight: number }

test.describe.serial('a kept-alive pane scrolls from where it is', () => {
  test.setTimeout(180_000)
  let app: ElectronApplication
  let page: Page
  let dir: string
  let termId = ''

  const write = (data: string) => page.evaluate(({ id, d }) => (window as any).termpolis.writeToTerminal(id, d), { id: termId, d: data })
  /** The visible pane's (or the split pane `paneId`'s) scroll element: where it is, where its end is; the last row the DOM renderer drew;
   *  and the height of one row. The row height is the screen's height over the terminal's row count: xterm's DOM renderer and the WebGL
   *  addon both size `.xterm-screen` to rows x the cell height, while the DOM row divs and the `.xterm-char-measure-element` spans
   *  exist only under the DOM renderer (xterm 5.5 measures the cell on an OffscreenCanvas, so WebGL leaves no DOM element a row tall). */
  const scroll = (paneId?: string): Promise<Scroll> => page.evaluate((pane) => {
    const scope = pane ? `[data-pane="${pane}"] .xterm` : '.xterm'
    const xt = Array.from(document.querySelectorAll<HTMLElement>(scope)).find((e) => e.checkVisibility({ visibilityProperty: true }))
    const vp = xt?.querySelector<HTMLElement>('.xterm-viewport')
    const screen = xt?.querySelector<HTMLElement>('.xterm-screen')
    const grid: { rows: number } | null = (window as any).__termpolis_terminal_size?.(pane) ?? null
    const rows = xt?.querySelectorAll('.xterm-rows > div')
    const drawn = rows ? Array.from(rows).map((r) => (r.textContent ?? '').trim()).filter((t) => t.startsWith('KEEPSCROLL-')) : []
    return {
      top: vp ? vp.scrollTop : -1,
      max: vp ? vp.scrollHeight - vp.clientHeight : -1,
      height: vp ? vp.clientHeight : -1,
      renderer: rows && rows.length > 0 ? 'dom' : 'webgl',
      last: drawn[drawn.length - 1] ?? '',
      rowHeight: screen && grid && grid.rows > 0 ? screen.getBoundingClientRect().height / grid.rows : 0,
    }
  }, paneId)
  /** Turns the wheel down over the visible pane, then reads where it is. At the bottom this changes nothing. */
  async function wheelDown(label: string): Promise<Scroll> {
    const before = await scroll()
    const box = await page.locator('.xterm:visible .xterm-screen').first().boundingBox()
    expect(box, `${label}: a visible pane`).not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await page.mouse.wheel(0, 300)
    await page.waitForTimeout(600)
    const after = await scroll()
    console.log(`[keepscroll e2e] ${process.platform} ${label}: before ${JSON.stringify(before)} after ${JSON.stringify(after)}`)
    return after
  }
  /** At the end of the scrollback (a pixel of rounding allowed), and where the DOM renderer draws rows, showing the end. */
  function expectAtBottom(s: Scroll, label: string): void {
    expect(s.max, `${label}: there is scrollback to scroll`).toBeGreaterThan(s.height)
    expect(s.top, `${label}: the scroll element is at its end ${JSON.stringify(s)}`).toBeGreaterThanOrEqual(s.max - 1)
    if (s.renderer === 'dom') expect(s.last, `${label}: the last lines are still on screen ${JSON.stringify(s)}`).toMatch(/^KEEPSCROLL-(DONE|29\d|300)$/)
  }

  test.beforeAll(async () => {
    ensureE2eBuild()
    ;({ app, page, dir } = await launch())
    fs.writeFileSync(path.join(dir, 'lines.cjs'), PROGRAM, 'utf8')
    await page.locator('button:has-text("+ Add Terminal")').first().click()
    await page.waitForTimeout(400)
    await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill('KeepScroll')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect.poll(() => page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).length), { timeout: 20_000 }).toBe(1)
    termId = await page.evaluate(() => (window as any).__termpolis_test_state().terminals[0].id)
    await page.waitForTimeout(2500) // the shell's prompt
    await write(`node "${path.join(dir, 'lines.cjs')}"\r`)
    await expect.poll(() => page.evaluate((id) => (window as any).__termpolis_terminal_text?.(id) ?? '', termId), { timeout: 30_000 }).toContain('KEEPSCROLL-DONE')
    await page.waitForTimeout(1500) // the prompt after it, and the scroll element's own sync
  })

  test.afterAll(async () => {
    await quitApp(app)
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  test('1. before any switch, the wheel at the bottom keeps the pane at the bottom', async () => {
    expectAtBottom(await wheelDown('mounted'), 'mounted')
  })

  test('2. after Settings is opened and closed, the wheel at the bottom keeps the pane at the bottom', async () => {
    await page.locator(`button${titled('Settings')}`).first().click()
    await expect(page.locator('h1:has-text("Settings")')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('.xterm:visible')).toHaveCount(0)
    await page.waitForTimeout(500)
    await page.locator(`button${titled('Settings')}`).first().click()
    await expect(page.locator('.xterm:visible')).toHaveCount(1, { timeout: 10_000 })
    await page.waitForTimeout(800)
    expectAtBottom(await wheelDown('after Settings'), 'after Settings')
  })

  test('3. after Split View and back to Tab View, the wheel at the bottom keeps the pane at the bottom', async () => {
    await page.locator(`button${titled('Split View')}`).first().click()
    await expect(page.locator(`button${titled('Tab View')}`)).toHaveCount(1, { timeout: 10_000 })
    await expect(page.locator('.xterm:visible')).toHaveCount(1, { timeout: 10_000 })
    await page.waitForTimeout(800)
    expectAtBottom(await wheelDown('in Split View'), 'in Split View')
    await page.locator(`button${titled('Tab View')}`).first().click()
    await expect(page.locator(`button${titled('Split View')}`)).toHaveCount(1, { timeout: 10_000 })
    await expect(page.locator('.xterm:visible')).toHaveCount(1, { timeout: 10_000 })
    await page.waitForTimeout(800)
    expectAtBottom(await wheelDown('back in Tab View'), 'back in Tab View')
  })

  test('4. a scrolled-back split pane swapped by a header drag stays where it was, and the wheel scrolls from there', async () => {
    // A second terminal, so Split View has two panes to swap (1.65.0: drag a pane's header onto another pane).
    await page.locator('button:has-text("+ Add Terminal")').first().click()
    await page.waitForTimeout(400)
    await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill('Other')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect.poll(() => page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).length), { timeout: 20_000 }).toBe(2)
    const otherId: string = await page.evaluate((id) => (window as any).__termpolis_test_state().terminals.find((t: any) => t.id !== id).id, termId)
    await page.waitForTimeout(1500)
    await page.locator(`button${titled('Split View')}`).first().click()
    await expect(page.locator('[data-pane]')).toHaveCount(2, { timeout: 10_000 })
    await expect(page.locator('.xterm:visible')).toHaveCount(2, { timeout: 10_000 })
    await page.waitForTimeout(800)
    const order = () => page.locator('[data-pane]').evaluateAll((els) => els.map((e) => e.getAttribute('data-pane')))
    const before = await order()

    // Scroll KeepScroll's pane back, well away from both ends. "Scrolled back" is what xterm's buffer says (what the pane
    // draws), and the scroll element has to agree with it: a wheel turn the element took without xterm taking it (xterm
    // 5.5 drops one scroll event after it writes the offset itself) leaves the element back and the pane drawn at the end,
    // and the swap then, rightly, keeps the pane at the end. Such a turn is undone with a wheel to the end and made again.
    const box = await page.locator(`[data-pane="${termId}"] .xterm-screen`).boundingBox()
    expect(box, 'the KeepScroll pane in Split View').not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    const view = (): Promise<{ viewportY: number; baseY: number } | null> => page.evaluate((id) => (window as any).__termpolis_terminal_view?.(id) ?? null, termId)
    const agrees = (s: Scroll, v: { viewportY: number; baseY: number } | null): boolean =>
      v !== null && s.rowHeight > 0 && v.baseY - v.viewportY >= 10 && Math.abs(s.top - v.viewportY * s.rowHeight) <= s.rowHeight
    let back!: Scroll
    let backView: { viewportY: number; baseY: number } | null = null
    const tries: string[] = []
    for (let attempt = 0; attempt < 4; attempt++) {
      await page.mouse.wheel(0, -900)
      await page.waitForTimeout(800)
      back = await scroll(termId)
      backView = await view()
      tries.push(JSON.stringify({ back, backView }))
      if (agrees(back, backView)) break
      await page.mouse.wheel(0, 20_000) // to the end, which the element and the buffer then share
      await page.waitForTimeout(800)
    }
    console.log(`[keepscroll e2e] ${process.platform} scrolled back in Split View: ${JSON.stringify(back)} buffer ${JSON.stringify(backView)}; tries ${tries.length}`)
    expect(agrees(back, backView), `the scroll element and xterm's buffer agree that the pane is scrolled back: ${tries.join(' | ')}`).toBe(true)
    expect(back.rowHeight, `a row height ${JSON.stringify(back)}`).toBeGreaterThan(0)
    expect(back.top, `scrolled back from the end ${JSON.stringify(back)}`).toBeLessThan(back.max - 10 * back.rowHeight)
    expect(back.top, `and not to the top ${JSON.stringify(back)}`).toBeGreaterThan(back.max / 2)

    // What the drag does in the page, kept so that a drag that swaps nothing says where it stopped.
    await page.evaluate(() => {
      const w = window as any
      w.__dragLog = []
      const desc = (t: EventTarget | null): string => {
        const e = t as HTMLElement | null
        return e && e.tagName ? `${e.tagName.toLowerCase()}${e.getAttribute('data-pane-header') ? '[header]' : ''}${e.getAttribute('data-pane') ? '[pane]' : ''}` : String(t)
      }
      for (const type of ['dragstart', 'dragenter', 'dragover', 'drop', 'dragend']) {
        window.addEventListener(type, (ev) => {
          const n = w.__dragLog.filter((l: string) => l.startsWith(type)).length
          if (type === 'dragover' && n >= 3) return
          const hit = ((ev.target as HTMLElement | null)?.closest?.('[data-pane]') as HTMLElement | null)?.getAttribute('data-pane')
          const got = type === 'drop' ? ` getData=${(ev as DragEvent).dataTransfer?.getData('application/x-termpolis-terminal')} inPane=${hit}` : ''
          w.__dragLog.push(`${type} ${desc(ev.target)}${got} types=${Array.from((ev as DragEvent).dataTransfer?.types ?? []).join(',')} prevented=${ev.defaultPrevented}`)
        }, true)
      }
    })
    await page.locator(`[data-pane-header="${otherId}"]`).dragTo(page.locator(`[data-pane="${termId}"]`))
    await page.waitForTimeout(500)
    console.log(`[keepscroll e2e] ${process.platform} drag events: ${JSON.stringify(await page.evaluate(() => (window as any).__dragLog))} order before ${JSON.stringify(before)} now ${JSON.stringify(await order())}; ids keepscroll=${termId} other=${otherId}; list now ${JSON.stringify(await page.evaluate(() => (window as any).__termpolis_test_state().terminals.map((t: any) => t.id)))}`)
    await expect.poll(order).toEqual([...before].reverse())
    await expect(page.locator('[data-pane-drop]')).toHaveCount(0)
    await page.waitForTimeout(800)
    const swapped = await scroll(termId)
    const swappedView = await view()
    console.log(`[keepscroll e2e] ${process.platform} after the swap: ${JSON.stringify(swapped)} buffer ${JSON.stringify(swappedView)}`)
    // What the pane draws is where it was: xterm's buffer shows the same line (the swap must not move it, whatever the element says).
    expect(swappedView?.viewportY, `the pane draws the same lines ${JSON.stringify({ backView, swappedView })}`).toBe(backView?.viewportY)
    // Where it was: the scroll element within a row of where it stood (xterm puts it on a whole row), the same lines drawn.
    expect(Math.abs(swapped.top - back.top), `the scroll element is where it was ${JSON.stringify({ back, swapped })}`).toBeLessThanOrEqual(back.rowHeight)
    if (swapped.renderer === 'dom') expect(swapped.last, `the same lines are on screen ${JSON.stringify({ back, swapped })}`).toBe(back.last)

    // The next wheel turn (down, a few rows) scrolls from there, not from the top of the scrollback.
    const sbox = await page.locator(`[data-pane="${termId}"] .xterm-screen`).boundingBox()
    await page.mouse.move(sbox!.x + sbox!.width / 2, sbox!.y + sbox!.height / 2)
    await page.mouse.wheel(0, 100)
    await page.waitForTimeout(600)
    const wheeled = await scroll(termId)
    console.log(`[keepscroll e2e] ${process.platform} wheel after the swap: ${JSON.stringify(wheeled)}`)
    expect(wheeled.top, `the wheel scrolled down from where the pane was ${JSON.stringify({ swapped, wheeled })}`).toBeGreaterThanOrEqual(swapped.top)
    expect(wheeled.top, `by about the wheel turn ${JSON.stringify({ swapped, wheeled })}`).toBeLessThanOrEqual(swapped.top + 100 + back.rowHeight)
    if (wheeled.renderer === 'dom') {
      const n = (s: Scroll) => Number(s.last.replace('KEEPSCROLL-', ''))
      expect(n(wheeled), `the lines drawn moved on from the ones shown ${JSON.stringify({ swapped, wheeled })}`).toBeGreaterThanOrEqual(n(swapped))
    }
  })
})
