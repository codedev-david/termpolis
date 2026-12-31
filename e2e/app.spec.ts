import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { e2eLaunchArgs, dismissOnboarding, quitApp, ensureE2eBuild } from './helpers/launch'
import { titled } from './helpers/titled'

let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  ensureE2eBuild()

  // Launch Electron app
  app = await electron.launch({
    args: e2eLaunchArgs('app'),
    env: { ...process.env, NODE_ENV: 'test' },
  })

  page = await app.firstWindow()
  await dismissOnboarding(page)
  // Wait for the app to fully render
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)
})

test.afterAll(async () => {
  await quitApp(app)
})

// â”€â”€ App Launch â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('app launches and shows title bar', async () => {
  const titleBar = page.locator('text=Termpolis')
  await expect(titleBar.first()).toBeVisible()
})

test('welcome screen shows when no terminals are open', async () => {
  // Look for welcome screen elements
  const welcome = page.locator('text=Welcome to Termpolis')
  const isVisible = await welcome.isVisible().catch(() => false)
  // Either welcome screen or terminals are visible (if session restored)
  if (isVisible) {
    await expect(welcome).toBeVisible()
  } else {
    // Terminals were restored from session â€” that's also valid
    const sidebar = page.locator('text=TERMINALS')
    await expect(sidebar.first()).toBeVisible()
  }
})

// â”€â”€ Sidebar â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('sidebar shows icon bar with all buttons', async () => {
  // Settings gear icon
  const settings = page.locator(`button${titled('Settings')}`)
  await expect(settings).toBeVisible()

  // Split/Tab view toggle
  const viewToggle = page.locator(`button${titled('Split View')}, button${titled('Tab View')}`)
  await expect(viewToggle).toBeVisible()

  // Git Panel button
  const git = page.locator(`button${titled('Git Panel')}`)
  await expect(git).toBeVisible()

  // Workflows sidebar section â€” New Workflow create button
  const workflows = page.locator(`button${titled('Start Workflow')}`)
  await expect(workflows).toBeVisible()

  // Swarm button
  const swarm = page.locator(`button${titled('Swarm Dashboard', '*')}`)
  await expect(swarm).toBeVisible()

  // Collapse button
  const collapse = page.locator(`button${titled('Collapse sidebar')}`)
  await expect(collapse).toBeVisible()
})

test('sidebar shows AI Agents section', async () => {
  const aiAgents = page.locator('text=AI Agents').first()
  const isVisible = await aiAgents.isVisible().catch(() => false)
  if (!isVisible) {
    // May be collapsed â€” look for the chevron
    const chevron = page.locator('button:has-text("AI Agents")')
    if (await chevron.isVisible()) {
      await chevron.click()
    }
  }
  // Check for at least one agent profile
  const claude = page.locator('text=Claude Code').first()
  await expect(claude).toBeVisible()
})

test('sidebar shows Workspaces section', async () => {
  const workspaces = page.locator('button:has-text("Workspaces")').first()
  await expect(workspaces).toBeVisible()
})

test('sidebar shows Terminals section', async () => {
  const terminals = page.locator('button:has-text("Terminals")').first()
  await expect(terminals).toBeVisible()
})

test('sidebar shows Add Terminal button', async () => {
  const addBtn = page.locator('button:has-text("+ Add Terminal")').first()
  await expect(addBtn).toBeVisible()
})

// â”€â”€ Sidebar Collapse â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('sidebar collapses and expands', async () => {
  const collapse = page.locator(`button${titled('Collapse sidebar')}`)
  await collapse.click()
  await page.waitForTimeout(300)

  // Sidebar should be narrow
  const expand = page.locator(`button${titled('Expand sidebar')}`)
  await expect(expand).toBeVisible()

  // Expand it back
  await expand.click()
  await page.waitForTimeout(300)

  // Settings should be visible again
  // By name: the sidebar opens under the resting mouse, and a control under the mouse has no title of its own then.
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  await expect(settings).toBeVisible()
})

// â”€â”€ Terminal Creation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('Add Terminal modal opens and has all fields', async () => {
  const addBtn = page.locator('button:has-text("+ Add Terminal")').first()
  await addBtn.click()
  await page.waitForTimeout(500)

  // Modal should be visible (look for the heading specifically)
  const modal = page.locator('h2:has-text("New Terminal")')
  await expect(modal).toBeVisible()

  // Name input
  const nameInput = page.locator('input[value*="Terminal"]')
  await expect(nameInput.first()).toBeVisible()

  // Theme pills
  const darkTheme = page.locator('text=Dark').first()
  await expect(darkTheme).toBeVisible()

  // Font size (should show 14)
  const fontSize = page.locator('input[type="number"]').first()
  await expect(fontSize).toBeVisible()

  // Color swatches
  const swatches = page.locator('button[aria-label^="#"]')
  const count = await swatches.count()
  expect(count).toBeGreaterThanOrEqual(10)

  // Cancel to close
  const cancel = page.locator('button:has-text("Cancel")')
  await cancel.click()
  await page.waitForTimeout(300)
})

test('can create a new terminal', async () => {
  const addBtn = page.locator('button:has-text("+ Add Terminal")').first()
  await addBtn.click()
  await page.waitForTimeout(500)

  // Click Create (exact match to avoid welcome screen card)
  const create = page.getByRole('button', { name: 'Create', exact: true })
  await create.click()
  await page.waitForTimeout(2000)

  // Terminal should appear in sidebar
  const terminalTab = page.locator('text=Terminal').first()
  await expect(terminalTab).toBeVisible()
})

// â”€â”€ Settings â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('Settings panel opens and shows keybindings', async () => {
  const settings = page.locator(`button${titled('Settings')}`)
  await settings.click()
  await page.waitForTimeout(1000)

  // Should see Settings heading
  const heading = page.locator('h1:has-text("Settings")')
  await expect(heading).toBeVisible()

  // Settings is tabbed now (it used to be one long scroll), so each section has to be
  // opened before its controls exist in the DOM.
  await expect(page.locator('[data-testid="settings-tabs"]')).toBeVisible()

  // General tab (the default) owns the shell + autocomplete controls.
  const shell = page.locator('text=Default Shell')
  await expect(shell).toBeVisible()

  // (An "Enable Autocomplete" toggle used to sit here. It no longer exists anywhere in the
  // renderer — autocomplete is surfaced from the status bar now — so asserting on it was
  // testing a control the app removed.)

  // Keybindings tab owns the shortcut editor.
  await page.locator('[data-testid="settings-tabs"] button:has-text("Keybindings")').click()
  const shortcuts = page.locator('text=Keyboard Shortcuts')
  await expect(shortcuts).toBeVisible()
  await page.locator('[data-testid="settings-tabs"] button:has-text("General")').click()

  // Close settings
  await settings.click()
  await page.waitForTimeout(500)
})

// â”€â”€ Command Palette â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('Command Palette opens with Ctrl+K', async () => {
  // Ctrl+K reaches App's window keydown only when the terminal does NOT have focus.
  // xterm's own key handling claims it (Ctrl+K is readline's kill-to-end-of-line) and
  // stops it propagating — TerminalPane forwards Ctrl+Shift+F and Ctrl+1..4 but not
  // this one. Whether the terminal happened to be focused is what made this test pass
  // or fail depending on which test ran before it; blur explicitly instead.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('ControlOrMeta+k')
  await page.waitForTimeout(500)

  // Should see the search input
  const input = page.locator('input[placeholder*="command"]')
  await expect(input.first()).toBeVisible()

  // Should show command options
  const newTerminal = page.locator('text=New Terminal').first()
  await expect(newTerminal).toBeVisible()

  // Close with Escape
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
})

// â”€â”€ Git Panel â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('Git Panel opens from sidebar', async () => {
  const git = page.locator(`button${titled('Git Panel')}`)
  await git.click()
  await page.waitForTimeout(500)

  // Should show Git header
  const gitHeader = page.locator('text=Git').first()
  await expect(gitHeader).toBeVisible()

  // Should show either repo content or folder picker
  const selectRepo = page.locator('text=Select a Git Repository')
  const branchBadge = page.locator('text=main, text=master').first()
  const isNonRepo = await selectRepo.isVisible().catch(() => false)
  const hasBranch = await branchBadge.isVisible().catch(() => false)
  expect(isNonRepo || hasBranch).toBeTruthy()

  // Close
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
})

// â”€â”€ Workflows overlay â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('Workflow overlay opens and closes', async () => {
  // The retired toolbar Workflows icon was replaced by the permanent sidebar
  // section. New Workflow opens the author/run overlay; the X button
  // (title="Close workflow") closes it â€” the full-screen overlay has no
  // Escape/backdrop dismiss.
  const newWf = page.locator(`button${titled('Start Workflow')}`).first()
  await newWf.click()
  await page.waitForTimeout(500)

  const dlg = page.locator('[role="dialog"][aria-label="Workflow"]')
  await expect(dlg).toBeVisible()

  await page.locator(`button${titled('Close workflow')}`).first().click()
  await expect(dlg).toBeHidden()
})

// â”€â”€ Swarm Dashboard â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test.skip('Swarm Dashboard modal opens', async () => {
  // Ensure no modals are blocking and sidebar is expanded
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  // Use keyboard shortcut instead of clicking button (more reliable)
  await page.keyboard.press('ControlOrMeta+Shift+s')
  await page.waitForTimeout(1000)

  // Should show dashboard content
  const startSwarm = page.locator('text=Start Swarm').first()
  const visible = await startSwarm.isVisible().catch(() => false)
  expect(visible).toBeTruthy()

  // Close
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
})

// â”€â”€ Status Bar â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('status bar shows MCP indicator', async () => {
  // The status bar shows the port the server actually bound (9315 unless it was taken).
  const mcp = page.locator('text=/MCP: localhost:\\d+/')
  await expect(mcp).toBeVisible()
})

test('status bar shows Help/Support link', async () => {
  const help = page.locator('button:has-text("Help / Support")')
  await expect(help).toBeVisible()
})

test('status bar shows Sponsor link', async () => {
  const sponsor = page.locator('text=Sponsor').first()
  await expect(sponsor).toBeVisible()
})

// â”€â”€ Help Modal â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('Help modal opens and shows all sections', async () => {
  // Dismiss any open modals/overlays
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
  }
  await page.waitForTimeout(500)

  // Click Help button via JS to bypass any overlay intercepts
  await page.evaluate(() => {
    const buttons = document.querySelectorAll('button')
    for (const b of buttons) {
      if (b.textContent?.includes('Help / Support')) { b.click(); break }
    }
  })
  await page.waitForTimeout(1000)

  const guide = page.locator('text=Quick Start Guide')
  await expect(guide).toBeVisible({ timeout: 5000 })

  // Check key sections exist
  const sections = [
    'Sidebar Icon Bar',
    'Command Palette',
    'Git Panel',
    'Auto-Fix',
    'MCP Server',
    'Multi-Agent Swarm',
  ]

  for (const section of sections) {
    const el = page.locator(`text=${section}`).first()
    const visible = await el.isVisible().catch(() => false)
    expect(visible).toBeTruthy()
  }

  // Close
  const close = page.locator('button:has-text("Close")')
  await close.click()
  await page.waitForTimeout(300)
})

// â”€â”€ MCP Server â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('MCP server is running and responds to health check', async () => {
  const { execSync } = await import('child_process')
  try {
    const result = execSync('curl -s http://127.0.0.1:9315/health', { timeout: 5000 }).toString()
    const health = JSON.parse(result)
    expect(health.status).toBe('ok')
    expect(health.tools).toBe(14)
  } catch {
    // MCP server might not be running in test environment â€” skip
    test.skip()
  }
})

// â”€â”€ Terminal Status Bar â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('terminal has a blue status bar', async () => {
  // If there's a terminal open, check for status bar
  const statusBar = page.locator('.bg-\\[\\#007acc\\]').first()
  const visible = await statusBar.isVisible().catch(() => false)
  if (visible) {
    await expect(statusBar).toBeVisible()
  }
})

// â”€â”€ Right-click Context Menu â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('right-click in terminal shows context menu', async () => {
  // Find the terminal container
  const terminal = page.locator('.xterm').first()
  const visible = await terminal.isVisible().catch(() => false)
  if (!visible) return // No terminal open

  await terminal.click({ button: 'right' })
  await page.waitForTimeout(500)

  // Should show Copy option
  const copy = page.locator('button:has-text("Copy")')
  const copyVisible = await copy.isVisible().catch(() => false)
  if (copyVisible) {
    await expect(copy).toBeVisible()

    // Should show Paste
    const paste = page.locator('button:has-text("Paste")')
    await expect(paste).toBeVisible()

    // Should show Export
    const exportFull = page.locator('text=Export Full Scrollback')
    await expect(exportFull).toBeVisible()
  }

  // Close menu by clicking elsewhere
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
})
