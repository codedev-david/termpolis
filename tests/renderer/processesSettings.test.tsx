// @vitest-environment jsdom
import React from 'react'
import { render, screen, fireEvent, waitFor, within, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { ProcessesSettings } from '../../src/renderer/src/components/SettingsPane/ProcessesSettings'
import { REASON_HINT, describeKillResult, reasonHint } from '../../src/renderer/src/lib/processFormat'
import type { StuckKillResultView, StuckProcessView, StuckScanView } from '../../src/renderer/src/types'

const ok = <T,>(data: T) => ({ success: true as const, data })
const fail = (error: string) => ({ success: false as const, error })

/** A promise the test settles by hand, to look at the panel while a call is still in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const SCANNED_AT = Date.UTC(2026, 8, 25, 14, 30, 5)
const MB = 1024 * 1024

/** The bare minimum main sends: no agent, no chips, no children, no ports, no detail. */
const proc = (over: Partial<StuckProcessView> = {}): StuckProcessView => ({
  pid: 1,
  created: 1_000,
  name: 'jq.exe',
  category: 'leftover',
  reasons: [],
  owner: 'external',
  stuck: false,
  serving: [],
  ageMs: 0,
  cpuSec: 0,
  memBytes: 0,
  // Listed by default: only rows whose ending frees a lot are shown until "Show all stray processes" is ticked.
  significant: true,
  command: 'jq -r .version',
  treeSize: 1,
  ...over,
})

// A headless Claude Code run whose scheduler exited: stuck, and two children go with it.
const CLAUDE = proc({
  pid: 4242,
  created: 1_700_000_000_000,
  name: 'node.exe',
  category: 'agent',
  agent: 'claude',
  reasons: ['headless', 'orphaned'],
  owner: 'orphaned',
  stuck: true,
  ageMs: (3 * 60 + 20) * 60_000,
  cpuSec: 7.9,
  memBytes: 150 * MB,
  command: 'node cli.js -p "nightly triage"',
  detail: 'scheduled task: nightly-triage',
  treeSize: 3,
})

// Codex started from Termpolis and serving MCP on two ports: listed, but NOT stuck.
const CODEX = proc({
  pid: 5151,
  created: 1_700_000_100_000,
  name: 'codex.exe',
  category: 'agent',
  agent: 'codex',
  mcp: true,
  reasons: ['headless'],
  owner: 'termpolis',
  stuck: false,
  serving: [3000, 8080],
  ageMs: 45_000,
  cpuSec: 0.02,
  memBytes: 96 * MB,
  command: 'codex exec --json',
  treeSize: 2,
})

// A git frozen under Git Bash for two days.
const GIT = proc({
  pid: 777,
  created: 1_700_000_200_000,
  name: 'git.exe',
  category: 'git',
  reasons: ['suspended', 'long-running'],
  owner: 'external',
  parentName: 'bash.exe',
  stuck: true,
  ageMs: (2 * 24 + 4) * 3_600_000,
  cpuSec: 0,
  memBytes: 8 * MB,
  command: 'git status --porcelain',
  detail: 'C:\\repos\\termpolis',
  treeSize: 1,
})

// The bash a hook left behind.
const BASH = proc({
  pid: 888,
  created: 1_700_000_300_000,
  name: 'bash.exe',
  category: 'leftover',
  reasons: ['orphaned'],
  owner: 'orphaned',
  stuck: true,
  ageMs: 45 * 60_000,
  cpuSec: 75,
  memBytes: 3 * MB,
  command: 'bash -c "git status"',
  treeSize: 1,
})

const scan = (over: Partial<StuckScanView> = {}): StuckScanView => ({
  processes: [CLAUDE, CODEX, GIT, BASH],
  scannedAt: SCANNED_AT,
  platform: 'win32',
  totalProcesses: 412,
  warnings: [],
  ...over,
})

const NOTHING_KILLED: StuckKillResultView = { killed: [], failed: [], skipped: [] }

function mockApi(over: Record<string, unknown> = {}) {
  const api = {
    processesScanStuck: vi.fn().mockResolvedValue(ok(scan())),
    processesKillStuck: vi.fn().mockResolvedValue(ok(NOTHING_KILLED)),
    ...over,
  }
  ;(window as any).termpolis = api
  return api
}

const text = (testId: string) => screen.getByTestId(testId).textContent
/** Opens the tab and presses Scan: opening it lists nothing until someone asks. */
function openTab(): void {
  render(<ProcessesSettings />)
  fireEvent.click(screen.getByTestId('processes-scan'))
}
/** The question the confirmation asks — its first paragraph. */
const confirmQuestion = () => screen.getByTestId('processes-confirm').querySelector('p')?.textContent
/** What the confirmation warns will happen — its second paragraph. */
const confirmWarning = () => screen.getByTestId('processes-confirm').querySelectorAll('p')[1].textContent
const infoLine = (row: HTMLElement) => within(row).getByText(/ · (up |start time unknown)/).textContent
const GREEN = 'text-[#98c379]'
const AMBER = 'text-[#e5c07b]'
const RED = 'text-[#e06c75]'

describe('ProcessesSettings', () => {
  afterEach(() => {
    cleanup()
    delete (window as any).termpolis
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('before there is a list', () => {
    it('says so when the bridge does not expose process cleanup', () => {
      ;(window as any).termpolis = {}
      render(<ProcessesSettings />)
      expect(screen.getByText('Process cleanup is not available in this build.')).toBeInTheDocument()
      expect(screen.queryByTestId('processes-loading')).toBeNull()
      expect(screen.queryByTestId('processes-refresh')).toBeNull()
    })

    it('says so when there is no bridge at all', () => {
      delete (window as any).termpolis
      render(<ProcessesSettings />)
      expect(screen.getByTestId('processes-settings').textContent).toContain(
        'Process cleanup is not available in this build.',
      )
      expect(screen.queryByTestId('processes-loading')).toBeNull()
    })

    it('shows Scanning… until the first scan lands', async () => {
      const first = deferred<unknown>()
      mockApi({ processesScanStuck: vi.fn().mockReturnValue(first.promise) })
      openTab()

      expect(text('processes-loading')).toBe('Scanning… 0 s.')
      expect(screen.getByTestId('processes-cancel')).toBeEnabled()
      expect(screen.queryByTestId('processes-scan')).toBeNull()
      // Nothing to refresh or kill until there is a list.
      expect(screen.queryByTestId('processes-refresh')).toBeNull()
      expect(screen.queryByTestId('processes-kill-stuck')).toBeNull()

      await act(async () => {
        first.resolve(ok(scan()))
      })
      expect(screen.queryByTestId('processes-loading')).toBeNull()
      expect(screen.getByTestId('processes-summary')).toBeInTheDocument()
    })

    it('lists nothing when the tab opens: it says what a scan reads and waits for Scan', async () => {
      vi.useFakeTimers()
      const api = mockApi()
      render(<ProcessesSettings />)
      await act(async () => {})
      act(() => {
        vi.advanceTimersByTime(60 * 60_000)
      })
      expect(api.processesScanStuck).not.toHaveBeenCalled()
      expect(screen.queryByTestId('processes-loading')).toBeNull()
      expect(screen.queryByTestId('processes-summary')).toBeNull()
      expect(text('processes-intro')).toContain('Nothing is scanned until you press Scan, and never in the background.')
      expect(text('processes-intro')).toContain('endpoint security software may log the scan')
      expect(text('processes-scan')).toBe('Scan')
    })

    it('scans on Scan and on Refresh — never on open or on a timer', async () => {
      vi.useFakeTimers()
      const api = mockApi()
      openTab()
      await act(async () => {})
      expect(screen.getByTestId('processes-summary')).toBeInTheDocument()
      expect(api.processesScanStuck).toHaveBeenCalledTimes(1)
      expect(api.processesScanStuck).toHaveBeenCalledWith()
      expect(screen.getByTestId('processes-settings').textContent).toContain(
        'Nothing is scanned in the background — only when you press Scan or Refresh.',
      )

      act(() => {
        vi.advanceTimersByTime(60 * 60_000)
      })
      expect(api.processesScanStuck).toHaveBeenCalledTimes(1)

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await act(async () => {})
      expect(api.processesScanStuck).toHaveBeenCalledTimes(2)
      expect(text('processes-refresh')).toBe('Refresh')
    })
  })

  describe('scan failures', () => {
    it('shows a refused first scan in place of the list, and Refresh retries it', async () => {
      const api = mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(fail('Could not list processes: PowerShell returned nothing'))
          .mockResolvedValueOnce(ok(scan())),
      })
      openTab()

      expect((await screen.findByTestId('processes-error')).textContent).toBe(
        'Could not list processes: PowerShell returned nothing',
      )
      // Nothing to act on — and certainly not a false "nothing stuck".
      expect(screen.queryByTestId('processes-loading')).toBeNull()
      expect(screen.queryByTestId('processes-summary')).toBeNull()
      expect(screen.queryByTestId('processes-kill-selected')).toBeNull()
      expect(screen.queryByTestId('processes-kill-stuck')).toBeNull()
      expect(screen.queryByTestId('processes-empty')).toBeNull()
      expect(screen.queryByTestId('processes-warning')).toBeNull()
      expect(screen.queryByTestId('processes-result')).toBeNull()
      expect(screen.queryAllByTestId(/^processes-group-/)).toHaveLength(0)

      const refresh = screen.getByTestId('processes-refresh')
      expect(refresh.textContent).toBe('Refresh')
      expect(refresh).toBeEnabled()
      fireEvent.click(refresh)

      await screen.findByTestId('processes-group-agent')
      // A good scan clears the error line.
      expect(screen.queryByTestId('processes-error')).toBeNull()
      expect(api.processesScanStuck).toHaveBeenCalledTimes(2)
    })

    it.each([
      ['an Error', new Error('spawn powershell.exe EPERM'), 'spawn powershell.exe EPERM'],
      ['something that is not an Error', 'bridge torn down', 'bridge torn down'],
      ['an Error with no message', new Error(''), 'Unknown error'],
      ['an empty string', '', 'Unknown error'],
    ])('shows a scan that throws %s', async (_kind, thrown, shown) => {
      mockApi({ processesScanStuck: vi.fn().mockRejectedValue(thrown) })
      openTab()
      expect((await screen.findByTestId('processes-error')).textContent).toBe(shown)
      expect(screen.queryByTestId('processes-summary')).toBeNull()
    })

    it('never shows a blank error line: a refusal with no reason still says the scan failed', async () => {
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(fail('')) })
      openTab()
      const error = await screen.findByRole('alert')
      expect(error).toBe(screen.getByTestId('processes-error'))
      expect(error.textContent).toBe('Scan failed.')
    })

    it('keeps the last good list on screen when a rescan fails', async () => {
      mockApi({
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan())).mockResolvedValueOnce(fail('scan timed out')),
      })
      openTab()
      await screen.findByTestId('processes-row-4242')

      fireEvent.click(screen.getByTestId('processes-refresh'))
      expect((await screen.findByTestId('processes-error')).textContent).toBe('scan timed out')
      expect(screen.getByTestId('processes-row-4242')).toBeInTheDocument()
      expect(screen.getByTestId('processes-summary')).toBeInTheDocument()
      expect(text('processes-refresh')).toBe('Refresh')
    })
  })

  describe('the list', () => {
    it('shows each scan warning, and how many processes were scanned when', async () => {
      const warnings = [
        'Could not read which processes are listening on ports, so nothing was marked stuck.',
        'Termpolis could not find itself in the process list, so nothing was flagged.',
      ]
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ warnings, totalProcesses: 412 }))) })
      openTab()

      expect((await screen.findByTestId('processes-summary')).textContent).toBe(
        `412 processes scanned at ${new Date(SCANNED_AT).toLocaleTimeString()}`,
      )
      expect(screen.getAllByTestId('processes-warning').map((w) => w.textContent)).toEqual(warnings)
      expect(screen.queryByTestId('processes-error')).toBeNull()
    })

    it('says nothing is stuck when the scan comes back clean', async () => {
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [] }))) })
      openTab()

      expect((await screen.findByTestId('processes-empty')).textContent).toBe(
        'No stray agent processes using significant memory or CPU.',
      )
      expect(screen.queryAllByTestId(/^processes-group-/)).toHaveLength(0)
      expect(screen.queryByTestId('processes-warning')).toBeNull()
      expect(text('processes-kill-selected')).toBe('Kill selected (0)')
      expect(screen.getByTestId('processes-kill-selected')).toBeDisabled()
      expect(text('processes-kill-stuck')).toBe('Kill all stuck (0)')
      expect(screen.getByTestId('processes-kill-stuck')).toBeDisabled()
    })

    it('files rows under their group, in a fixed order, each titled with a count', async () => {
      mockApi()
      openTab()

      const agents = await screen.findByTestId('processes-group-agent')
      const git = screen.getByTestId('processes-group-git')
      const leftover = screen.getByTestId('processes-group-leftover')
      expect(screen.getAllByTestId(/^processes-group-/)).toEqual([agents, git, leftover])

      expect(agents.querySelector('label')?.textContent).toBe('Headless AI agents (2)')
      expect(git.querySelector('label')?.textContent).toBe('Git (1)')
      expect(leftover.querySelector('label')?.textContent).toBe('Leftover shells & tools (1)')
      expect(agents.textContent).toContain(
        'Claude Code, Codex and Gemini CLI running non-interactively (-p, exec or a server mode), and anything ' +
          'they started. Scripts, hooks, scheduled jobs and swarm workers run them this way, and so do editors ' +
          'and apps, which may be using one right now (an IDE extension, an MCP or ACP client).',
      )

      expect(within(agents).getAllByTestId(/^processes-row-/).map((r) => r.dataset.testid)).toEqual([
        'processes-row-4242',
        'processes-row-5151',
      ])
      expect(within(git).getAllByTestId(/^processes-row-/).map((r) => r.dataset.testid)).toEqual(['processes-row-777'])
      expect(within(leftover).getAllByTestId(/^processes-row-/).map((r) => r.dataset.testid)).toEqual([
        'processes-row-888',
      ])

      expect(screen.getByRole('checkbox', { name: 'Select all Headless AI agents' })).toBe(
        screen.getByTestId('processes-select-all-agent'),
      )
      expect(screen.getByTestId('processes-select-all-git')).toHaveAttribute('aria-label', 'Select all Git')
      expect(screen.getByTestId('processes-select-all-leftover')).toHaveAttribute(
        'aria-label',
        'Select all Leftover shells & tools',
      )
    })

    it('leaves out a group with nothing in it', async () => {
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [GIT] }))) })
      openTab()

      await screen.findByTestId('processes-group-git')
      expect(screen.queryByTestId('processes-group-agent')).toBeNull()
      expect(screen.queryByTestId('processes-group-leftover')).toBeNull()
      expect(screen.queryByTestId('processes-empty')).toBeNull()
    })

    it('shows everything a row knows about a stuck agent', async () => {
      mockApi()
      openTab()
      const row = await screen.findByTestId('processes-row-4242')
      const r = within(row)

      // Named for the CLI, not for the node.exe that hosts it.
      expect(r.getByText('Claude Code')).toBeInTheDocument()
      expect(r.queryByText('node.exe')).toBeNull()
      expect(r.getByText('pid 4242')).toBeInTheDocument()
      expect(r.getByText('STUCK')).toHaveAttribute(
        'title',
        'Stuck: serves no TCP port, nothing interactive is open in it, and it is frozen or orphaned. Usually safe ' +
          'to kill, but check the command first: a download or script you detached on purpose looks the same.',
      )
      expect(r.getByText('headless')).toHaveAttribute('title', REASON_HINT.headless)
      expect(r.getByText('orphaned')).toHaveAttribute('title', REASON_HINT.orphaned)
      expect(r.queryByText('MCP')).toBeNull()
      expect(infoLine(row)).toBe('parent exited · up 3h 20m · CPU 7s · 150 MB · +2 child processes')
      expect(r.getByRole('button', { name: CLAUDE.command })).toBe(screen.getByTestId('processes-command-4242'))
      expect(r.getByRole('button', { name: `↳ ${CLAUDE.detail}` })).toBe(screen.getByTestId('processes-detail-4242'))
      expect(r.getByRole('checkbox', { name: 'Select Claude Code (pid 4242)' })).toBe(
        screen.getByTestId('processes-check-4242'),
      )
    })

    it('opens the whole command line on click, never in a tooltip', async () => {
      mockApi()
      openTab()
      const command = await screen.findByTestId('processes-command-4242')
      const detail = screen.getByTestId('processes-detail-4242')

      // Masking is best effort, and Sentry copies a clicked element's title into its breadcrumbs,
      // so the line lives only in the text — and Sentry names the element by a fixed label instead.
      expect(screen.getByTestId('processes-settings').querySelector('[title*="nightly"]')).toBeNull()
      expect(command).not.toHaveAttribute('title')
      expect(detail).not.toHaveAttribute('title')
      expect(command).toHaveAttribute('type', 'button')
      expect(command).toHaveAttribute('data-sentry-element', 'process-command')
      expect(detail).toHaveAttribute('data-sentry-element', 'process-detail')
      expect(command).toHaveAttribute('aria-expanded', 'false')
      expect(detail).toHaveAttribute('aria-expanded', 'false')
      expect(command).toHaveClass('truncate')
      expect(detail).toHaveClass('truncate')

      // One switch for the row: the command and the detail open and close together.
      fireEvent.click(command)
      expect(command).toHaveAttribute('aria-expanded', 'true')
      expect(detail).toHaveAttribute('aria-expanded', 'true')
      expect(command).toHaveClass('whitespace-pre-wrap', 'break-all')
      expect(command).not.toHaveClass('truncate')
      expect(detail).toHaveClass('whitespace-pre-wrap', 'break-all')
      // Other rows stay as they were.
      expect(screen.getByTestId('processes-command-5151')).toHaveAttribute('aria-expanded', 'false')

      fireEvent.click(detail)
      expect(command).toHaveAttribute('aria-expanded', 'false')
      expect(detail).toHaveAttribute('aria-expanded', 'false')
      expect(command).toHaveClass('truncate')
    })

    it('shows an MCP server that is listed but not stuck, with its one child and its ports', async () => {
      mockApi()
      openTab()
      const row = await screen.findByTestId('processes-row-5151')
      const r = within(row)

      expect(r.getByText('Codex')).toBeInTheDocument()
      expect(r.queryByText('STUCK')).toBeNull()
      expect(r.getByText('MCP')).toBeInTheDocument()
      expect(r.getByText('headless')).toHaveAttribute('title', REASON_HINT.headless)
      expect(infoLine(row)).toBe(
        'started from Termpolis · up 45s · CPU <1s · 96.0 MB · +1 child process · serving port 3000, 8080',
      )
      expect(r.getByText(CODEX.command)).toBeInTheDocument()
      expect(r.queryByText(/^↳/)).toBeNull()
      expect(screen.getByTestId('processes-check-5151')).toHaveAttribute('aria-label', 'Select Codex (pid 5151)')
    })

    it('names a process that is not an agent by its executable, and says who owns it', async () => {
      mockApi()
      openTab()
      const row = await screen.findByTestId('processes-row-777')
      const r = within(row)

      expect(r.getByText('git.exe')).toBeInTheDocument()
      expect(r.getByText('STUCK')).toBeInTheDocument()
      expect(r.getByText('suspended')).toHaveAttribute('title', REASON_HINT.suspended)
      expect(r.getByText('long-running')).toHaveAttribute('title', REASON_HINT['long-running'])
      expect(infoLine(row)).toBe('under bash.exe · up 2d 4h · CPU 0s · 8.0 MB')
      expect(r.getByText('↳ C:\\repos\\termpolis')).toBeInTheDocument()
      expect(screen.getByTestId('processes-check-777')).toHaveAttribute('aria-label', 'Select git.exe (pid 777)')
    })

    it.each(['linux', 'darwin'])('on %s, explains "suspended" as a stopped job, not a frozen one', async (platform) => {
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ platform }))) })
      openTab()
      const r = within(await screen.findByTestId('processes-row-777'))

      expect(r.getByText('suspended')).toHaveAttribute(
        'title',
        'Stopped (e.g. Ctrl+Z): it will not run again until something resumes it.',
      )
      expect(r.getByText('suspended')).toHaveAttribute('title', reasonHint('suspended', platform))
      // Only "suspended" means something else there.
      expect(r.getByText('long-running')).toHaveAttribute('title', REASON_HINT['long-running'])
    })

    it('renders a row that carries only the required fields', async () => {
      const bare = proc({ pid: 31337 })
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [bare] }))) })
      openTab()
      const row = await screen.findByTestId('processes-row-31337')
      const r = within(row)

      expect(r.getByText('jq.exe')).toBeInTheDocument()
      expect(r.getByText('pid 31337')).toBeInTheDocument()
      expect(r.queryByText('STUCK')).toBeNull()
      expect(r.queryByText('MCP')).toBeNull()
      // No chips at all: the only spans left are the name, the pid and what ending it frees.
      expect(row.querySelectorAll('span')).toHaveLength(3)
      expect(text('processes-frees-31337')).toBe('Frees 0 B')
      expect(infoLine(row)).toBe('under another program · up — · CPU 0s · 0 B')
      expect(r.getByText('jq -r .version')).toBeInTheDocument()
      expect(r.queryByText(/^↳/)).toBeNull()
      expect(text('processes-kill-stuck')).toBe('Kill all stuck (0)')
      expect(screen.getByTestId('processes-kill-stuck')).toBeDisabled()
    })

    it('explains what counts as stuck behind the info tip', async () => {
      mockApi()
      openTab()
      const tip = await screen.findByRole('button', { name: 'What counts as stuck' })
      expect(tip).toBe(screen.getByTestId('processes-info'))

      expect(screen.queryByTestId('processes-info-text')).toBeNull()
      fireEvent.click(tip)
      const explained = screen.getByTestId('processes-info-text').textContent
      expect(explained).toContain(
        'Stuck means it serves no TCP port, nothing interactive is open in it (see below), and it is either ' +
          'frozen (Windows only: every thread suspended, in a process over a minute old) or orphaned: the program ' +
          'that started it has exited — a headless agent, or on Windows a node or Python from a standard Node.js, nvm, ' +
          'fnm, Volta, Scoop, Python or uv install, once it has been running for an hour, git once it has ' +
          "run for 30 minutes (never git's own gc or maintenance), anything else as soon as it is listed. It is " +
          'judged from process state alone, so a download or script you detached on purpose looks the same: ' +
          'check the command before you kill.',
      )
      expect(explained).toContain(
        'Also listed, but only marked stuck if frozen (Windows): anything whose parent is still running (its ' +
          'row does not say “parent exited”), an orphaned headless agent, or on Windows an orphaned runtime, ' +
          'under an hour old, on Windows an orphaned runtime from any other folder at any age (another app may run ' +
          'its own node or Python), and orphaned git under 30 minutes old or doing gc or maintenance. Anything listening on a TCP port is never marked ' +
          'stuck — it may be a server you started on purpose. An orphan is listed once it is 5 minutes old (a ' +
          'headless agent at any age; on Windows, a frozen process after a minute).',
      )
      expect(explained).toContain(
        'On macOS and Linux a stopped (Ctrl+Z) job is never counted as frozen, and an orphaned shell, wrapper or ' +
          'tool is listed only while its tree holds git, a headless agent or an MCP server. A launchd job is ' +
          'never taken for an orphan, nor is anything inside a systemd service on Linux (on Debian and Ubuntu ' +
          'that includes whatever a cron job leaves behind).',
      )
      expect(explained).toContain(
        'Anything someone is using — an agent CLI open in a terminal, a git GUI or merge tool, or git waiting ' +
          'on a common pager or editor — is left alone: a tree that holds one is never marked stuck, and is not ' +
          'listed for being orphaned or long-running. Every headless agent is still listed, though, including ' +
          'one whose tree holds something in use.',
      )
      expect(explained).toContain('its own windows and terminal shells are never listed in a full scan.')
      // The basic list (1.63.3) is the exception, and the tip says so rather than claim "never listed".
      expect(explained).toContain(
        "On Windows, when Windows' process details service (WMI) does not answer in time, the tab shows a basic " +
          'list instead, and none of the above can be checked. It lists Claude Code, Codex and Gemini CLI programs ' +
          'in your Windows session by name, in use or not. Nothing in it is marked stuck, and nothing can be ended from it.',
      )
      // R4: a locked-down PowerShell has no basic list to fall back to.
      expect(explained).toContain(
        'Nothing in it is marked stuck, and nothing can be ended from it. Where PowerShell is locked down ' +
          "(Constrained Language Mode, set by some companies' security policies), there is no basic list: a scan " +
          'whose WMI does not answer fails at the 60-second limit instead.',
      )
      expect(explained).toContain(
        "Processes in other Windows sessions (other users' processes on macOS and Linux) are not listed; " +
          'elevated ones can only be killed from an elevated Termpolis.',
      )
    })

    it('explains each group in a line under its title', async () => {
      mockApi()
      openTab()
      await screen.findByTestId('processes-group-leftover')

      expect(screen.getByTestId('processes-group-git').textContent).toContain(
        'Git an agent started that is frozen (Windows), lost the program that started it, or has run for more than 30 minutes.',
      )
      expect(screen.getByTestId('processes-group-leftover').textContent).toContain(
        'MCP servers, shells, wrappers and tools an agent left behind: their parent is gone (on Windows also node, ' +
          'Python and other runtimes), or they are frozen (Windows).',
      )
    })
  })

  describe('selecting', () => {
    it('selects rows one at a time and counts them on Kill selected', async () => {
      mockApi()
      openTab()
      const claude = await screen.findByTestId('processes-check-4242')
      const git = screen.getByTestId('processes-check-777')

      expect(text('processes-kill-selected')).toBe('Kill selected (0)')
      expect(screen.getByTestId('processes-kill-selected')).toBeDisabled()
      expect(text('processes-kill-stuck')).toBe('Kill all stuck (3)')
      expect(screen.getByTestId('processes-kill-stuck')).toBeEnabled()

      fireEvent.click(claude)
      expect(claude).toBeChecked()
      expect(text('processes-kill-selected')).toBe('Kill selected (1)')
      expect(screen.getByTestId('processes-kill-selected')).toBeEnabled()

      fireEvent.click(git)
      expect(text('processes-kill-selected')).toBe('Kill selected (2)')

      fireEvent.click(claude)
      expect(claude).not.toBeChecked()
      expect(git).toBeChecked()
      expect(text('processes-kill-selected')).toBe('Kill selected (1)')
    })

    it('ticks the group box once every row in the group is ticked by hand', async () => {
      mockApi()
      openTab()
      const all = await screen.findByTestId('processes-select-all-agent')

      fireEvent.click(screen.getByTestId('processes-check-4242'))
      expect(all).not.toBeChecked()
      fireEvent.click(screen.getByTestId('processes-check-5151'))
      expect(all).toBeChecked()
    })

    it('shows the group box as partly ticked while only some of its rows are', async () => {
      mockApi()
      openTab()
      const all = (await screen.findByTestId('processes-select-all-agent')) as HTMLInputElement
      const git = screen.getByTestId('processes-select-all-git') as HTMLInputElement
      expect(all.indeterminate).toBe(false)

      fireEvent.click(screen.getByTestId('processes-check-4242'))
      expect(all.indeterminate).toBe(true)
      expect(all).not.toBeChecked()
      expect(git.indeterminate).toBe(false)

      fireEvent.click(screen.getByTestId('processes-check-5151'))
      expect(all.indeterminate).toBe(false)
      expect(all).toBeChecked()

      fireEvent.click(all)
      expect(all.indeterminate).toBe(false)
      expect(all).not.toBeChecked()
    })

    it('selects a whole group at once — only that group — and unselects it again', async () => {
      mockApi()
      openTab()
      const all = await screen.findByTestId('processes-select-all-agent')
      const claude = screen.getByTestId('processes-check-4242')
      const codex = screen.getByTestId('processes-check-5151')

      // One of two picked by hand; the group box then selects the rest rather than toggling.
      fireEvent.click(codex)
      fireEvent.click(all)
      expect(claude).toBeChecked()
      expect(codex).toBeChecked()
      expect(all).toBeChecked()
      expect(screen.getByTestId('processes-check-777')).not.toBeChecked()
      expect(screen.getByTestId('processes-select-all-git')).not.toBeChecked()
      expect(text('processes-kill-selected')).toBe('Kill selected (2)')

      fireEvent.click(all)
      expect(claude).not.toBeChecked()
      expect(codex).not.toBeChecked()
      expect(all).not.toBeChecked()
      expect(text('processes-kill-selected')).toBe('Kill selected (0)')
      expect(screen.getByTestId('processes-kill-selected')).toBeDisabled()
    })

    it('keeps a selection across a rescan while the same process is still there', async () => {
      mockApi()
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
      expect(screen.getByTestId('processes-check-777')).toBeChecked()
      expect(text('processes-kill-selected')).toBe('Kill selected (1)')
    })

    it('drops a selection whose pid now belongs to a different process', async () => {
      // Same pid, new start time: Windows handed the number to something else.
      const reborn = { ...GIT, created: GIT.created + 60_000 }
      mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan()))
          .mockResolvedValueOnce(ok(scan({ processes: [CLAUDE, CODEX, reborn, BASH] }))),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))
      expect(text('processes-kill-selected')).toBe('Kill selected (1)')

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(text('processes-kill-selected')).toBe('Kill selected (0)'))
      expect(screen.getByTestId('processes-check-777')).not.toBeChecked()
      expect(screen.getByTestId('processes-kill-selected')).toBeDisabled()
    })

    // Main allows the same drift when it re-checks a kill: 2s on Windows, 5s where start times are
    // only approximate (macOS and Linux).
    it.each([
      ['win32', 2_000, true],
      ['win32', -2_000, true],
      ['win32', 3_000, false],
      ['linux', 3_000, true],
      ['linux', 5_000, true],
      ['linux', 6_000, false],
      ['darwin', -4_000, true],
      ['darwin', -6_000, false],
    ])('on %s, a start time that moved %ims between scans keeps the selection: %s', async (platform, drift, kept) => {
      const drifted = { ...GIT, created: GIT.created + drift }
      mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan({ platform })))
          .mockResolvedValueOnce(ok(scan({ platform, processes: [CLAUDE, CODEX, drifted, BASH] }))),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
      expect((screen.getByTestId('processes-check-777') as HTMLInputElement).checked).toBe(kept)
      expect(text('processes-kill-selected')).toBe(`Kill selected (${kept ? 1 : 0})`)
    })

    it('re-keys a carried-over selection, so the kill names the start time just scanned', async () => {
      const drifted = { ...GIT, created: GIT.created + 3_000 }
      const api = mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan({ platform: 'linux' })))
          .mockResolvedValueOnce(ok(scan({ platform: 'linux', processes: [CLAUDE, CODEX, drifted, BASH] })))
          .mockResolvedValueOnce(ok(scan({ platform: 'linux', processes: [CLAUDE, CODEX, BASH] }))),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))
      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))

      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))
      expect(api.processesKillStuck).toHaveBeenCalledWith([{ pid: GIT.pid, created: drifted.created }], {
        stuckOnly: false,
      })
      await screen.findByTestId('processes-result')
    })

    it('keeps an opened command line open across a rescan that nudges the start time', async () => {
      const drifted = { ...GIT, created: GIT.created + 3_000 }
      mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan({ platform: 'linux' })))
          .mockResolvedValueOnce(ok(scan({ platform: 'linux', processes: [CLAUDE, CODEX, drifted, BASH] }))),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-command-777'))
      expect(screen.getByTestId('processes-command-777')).toHaveAttribute('aria-expanded', 'true')

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
      expect(screen.getByTestId('processes-command-777')).toHaveAttribute('aria-expanded', 'true')
    })

    it('forgets a selection once its process drops off the list, even if it is listed again later', async () => {
      mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan()))
          // The git is not listed this time...
          .mockResolvedValueOnce(ok(scan({ processes: [CLAUDE, CODEX, BASH] })))
          // ...and is back on the next scan, same pid and same start time.
          .mockResolvedValueOnce(ok(scan())),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(screen.queryByTestId('processes-row-777')).toBeNull())
      expect(text('processes-kill-selected')).toBe('Kill selected (0)')

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
      // It has to be ticked again, on purpose, before a kill can reach it.
      expect(screen.getByTestId('processes-check-777')).not.toBeChecked()
      expect(text('processes-kill-selected')).toBe('Kill selected (0)')
      expect(screen.getByTestId('processes-select-all-git')).not.toBeChecked()
    })
  })

  describe('confirming', () => {
    it('asks before killing, and Cancel backs out without killing anything', async () => {
      const api = mockApi()
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))
      expect(screen.queryByTestId('processes-confirm')).toBeNull()

      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      expect(screen.getByRole('alertdialog', { name: 'Confirm kill' })).toBe(screen.getByTestId('processes-confirm'))
      expect(confirmQuestion()).toBe('Kill 1 process?')
      expect(text('processes-confirm-kill')).toBe('Kill 1')
      expect(text('processes-confirm-cancel')).toBe('Cancel')
      expect(screen.getByTestId('processes-confirm').textContent).toContain('.git/index.lock')

      fireEvent.click(screen.getByTestId('processes-confirm-cancel'))
      expect(screen.queryByTestId('processes-confirm')).toBeNull()
      expect(api.processesKillStuck).not.toHaveBeenCalled()
      // Backing out keeps the selection, so the same kill is one click away.
      expect(screen.getByTestId('processes-check-777')).toBeChecked()

      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      expect(confirmQuestion()).toBe('Kill 1 process?')
    })

    it('counts the processes, and the children that go with them, in the right number', async () => {
      mockApi()
      openTab()
      await screen.findByTestId('processes-row-4242')
      const tick = (pid: number) => fireEvent.click(screen.getByTestId(`processes-check-${pid}`))
      const ask = (button: string) => {
        fireEvent.click(screen.getByTestId(button))
        const question = confirmQuestion()
        const confirmLabel = text('processes-confirm-kill')
        fireEvent.click(screen.getByTestId('processes-confirm-cancel'))
        return [question, confirmLabel]
      }

      tick(777)
      expect(ask('processes-kill-selected')).toEqual(['Kill 1 process?', 'Kill 1'])

      tick(888)
      expect(ask('processes-kill-selected')).toEqual(['Kill 2 processes?', 'Kill 2'])

      tick(777)
      tick(888)
      tick(5151)
      expect(ask('processes-kill-selected')).toEqual(['Kill 1 process, plus 1 child process under it?', 'Kill 1'])

      tick(4242)
      expect(ask('processes-kill-selected')).toEqual(['Kill 2 processes, plus 3 child processes under them?', 'Kill 2'])

      // Every stuck row: Claude (3 in its tree), git and bash — two children between them.
      expect(ask('processes-kill-stuck')).toEqual(['Kill 3 processes, plus 2 child processes under them?', 'Kill 3'])
    })

    it('warns what a kill costs, of one row in the singular, and that Kill all stuck also skips whatever is no longer stuck', async () => {
      mockApi()
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))

      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      // One row: "the rest" or "each" would read as if more than the one asked about will be ended.
      expect(confirmWarning()).toBe(
        'Whatever it was doing is lost. A git killed mid-write can leave a stale .git/index.lock — delete it if ' +
          'the next git command complains. It is checked again first and skipped if it has exited, is no longer ' +
          'listed, or its pid now belongs to a different process; otherwise it is ended together with the child ' +
          'processes that the re-check finds under it.',
      )
      fireEvent.click(screen.getByTestId('processes-confirm-cancel'))

      fireEvent.click(screen.getByTestId('processes-kill-stuck'))
      expect(confirmWarning()).toBe(
        'Whatever they were doing is lost. A git killed mid-write can leave a stale .git/index.lock — delete it ' +
          'if the next git command complains. Each is checked again first and skipped if it has exited, is no ' +
          'longer listed, is no longer stuck, or its pid now belongs to a different process; the others are ' +
          'ended together with the child processes that the re-check finds under them.',
      )
    })

    it('is described to a screen reader by its question and its warning', async () => {
      mockApi()
      openTab()
      fireEvent.click(await screen.findByTestId('processes-kill-stuck'))

      const dialog = screen.getByRole('alertdialog', { name: 'Confirm kill' })
      const [question, warning] = dialog.querySelectorAll('p')
      expect(dialog.getAttribute('aria-describedby')).toBe(`${question.id} ${warning.id}`)
      expect(question.id).not.toBe(warning.id)
      expect(dialog).toHaveAccessibleDescription(
        /^Kill 3 processes, plus 2 child processes under them\? Whatever they were doing is lost\./,
      )
      expect(dialog).toHaveAccessibleDescription(/is no longer stuck/)
    })

    it('puts focus on Cancel, and Escape backs out to the button that asked', async () => {
      const api = mockApi()
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))
      const opener = screen.getByTestId('processes-kill-selected')
      fireEvent.click(opener)
      const cancel = screen.getByTestId('processes-confirm-cancel')
      expect(document.activeElement).toBe(cancel)

      // Other keys pass through; Escape is kept from closing Settings behind the dialog.
      const outside = vi.fn()
      document.addEventListener('keydown', outside)
      try {
        fireEvent.keyDown(cancel, { key: 'Enter' })
        expect(screen.getByTestId('processes-confirm')).toBeInTheDocument()
        expect(outside).toHaveBeenCalledTimes(1)

        fireEvent.keyDown(cancel, { key: 'Escape' })
        expect(screen.queryByTestId('processes-confirm')).toBeNull()
        expect(outside).toHaveBeenCalledTimes(1)
      } finally {
        document.removeEventListener('keydown', outside)
      }
      expect(document.activeElement).toBe(opener)
      expect(api.processesKillStuck).not.toHaveBeenCalled()
      expect(screen.getByTestId('processes-check-777')).toBeChecked()
    })

    it('Cancel hands focus back to the button that asked', async () => {
      mockApi()
      openTab()
      const opener = await screen.findByTestId('processes-kill-stuck')
      fireEvent.click(opener)
      fireEvent.click(screen.getByTestId('processes-confirm-cancel'))
      expect(document.activeElement).toBe(opener)
    })

    it('follows the live list while it is open, and goes when a rescan leaves nothing to kill', async () => {
      const api = mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan()))
          // Claude and bash ended on their own while the question was up...
          .mockResolvedValueOnce(ok(scan({ processes: [CODEX, GIT] })))
          // ...then the git did too...
          .mockResolvedValueOnce(ok(scan({ processes: [CODEX] })))
          // ...and a fresh one froze.
          .mockResolvedValueOnce(ok(scan())),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-kill-stuck'))
      expect(confirmQuestion()).toBe('Kill 3 processes, plus 2 child processes under them?')

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(confirmQuestion()).toBe('Kill 1 process?'))
      expect(text('processes-confirm-kill')).toBe('Kill 1')

      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(screen.queryByTestId('processes-confirm')).toBeNull())
      expect(text('processes-refresh')).toBe('Refresh')
      // Nobody closed it, so focus is not moved anywhere on the user's behalf.
      expect(document.activeElement).toBe(document.body)

      // Something stuck again does not bring back a question nobody asked this time.
      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(text('processes-kill-stuck')).toBe('Kill all stuck (3)'))
      expect(screen.queryByTestId('processes-confirm')).toBeNull()
      expect(api.processesKillStuck).not.toHaveBeenCalled()
    })

    it('kills only what the open question names after a rescan changed the list', async () => {
      const api = mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan()))
          .mockResolvedValueOnce(ok(scan({ processes: [CODEX, GIT] })))
          .mockResolvedValueOnce(ok(scan({ processes: [CODEX] }))),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-kill-stuck'))
      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(confirmQuestion()).toBe('Kill 1 process?'))

      fireEvent.click(screen.getByTestId('processes-confirm-kill'))
      expect(api.processesKillStuck).toHaveBeenCalledWith([{ pid: GIT.pid, created: GIT.created }], {
        stuckOnly: true,
      })
      await screen.findByTestId('processes-result')
    })
  })

  describe('killing', () => {
    it('kills the selection, rescans, then reports — keeping only selections still alive', async () => {
      const rescan = deferred<unknown>()
      const outcome: StuckKillResultView = {
        killed: [CLAUDE.pid],
        failed: [{ pid: GIT.pid, error: 'access denied' }],
        skipped: [],
      }
      const api = mockApi({
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan())).mockReturnValueOnce(rescan.promise),
        processesKillStuck: vi.fn().mockResolvedValue(ok(outcome)),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-4242'))
      fireEvent.click(screen.getByTestId('processes-check-777'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))

      // The dialog goes at once; the kill names each target by pid AND start time.
      expect(screen.queryByTestId('processes-confirm')).toBeNull()
      expect(api.processesKillStuck).toHaveBeenCalledTimes(1)
      // A hand-picked kill is not narrowed to what is still stuck: the user chose these rows.
      expect(api.processesKillStuck).toHaveBeenCalledWith(
        [
          { pid: CLAUDE.pid, created: CLAUDE.created },
          { pid: GIT.pid, created: GIT.created },
        ],
        { stuckOnly: false },
      )
      await waitFor(() => expect(api.processesScanStuck).toHaveBeenCalledTimes(2))
      expect(api.processesKillStuck.mock.invocationCallOrder[0]).toBeLessThan(
        api.processesScanStuck.mock.invocationCallOrder[1],
      )

      // Until the rescan lands there is no verdict, and nothing can be pressed twice.
      expect(screen.queryByTestId('processes-result')).toBeNull()
      expect(text('processes-refresh')).toBe('Scanning…')
      expect(screen.getByTestId('processes-refresh')).toBeDisabled()
      expect(screen.getByTestId('processes-kill-selected')).toBeDisabled()
      expect(screen.getByTestId('processes-kill-stuck')).toBeDisabled()
      expect(screen.getByTestId('processes-check-777')).toBeDisabled()
      expect(screen.getByTestId('processes-select-all-agent')).toBeDisabled()

      await act(async () => {
        rescan.resolve(ok(scan({ processes: [CODEX, GIT] })))
      })

      expect(text('processes-result')).toBe(describeKillResult(outcome))
      expect(text('processes-result')).toBe('Killed 1 process. 1 could not be killed: access denied.')
      // Part of it was not ended: amber, not green.
      expect(screen.getByTestId('processes-result')).toHaveClass(AMBER)
      expect(screen.queryByTestId('processes-error')).toBeNull()
      expect(screen.queryByTestId('processes-row-4242')).toBeNull()
      // The git that refused to die is still there, and still selected; the dead agent is not.
      expect(screen.getByTestId('processes-check-777')).toBeChecked()
      expect(text('processes-kill-selected')).toBe('Kill selected (1)')
      expect(text('processes-refresh')).toBe('Refresh')
      expect(screen.getByTestId('processes-refresh')).toBeEnabled()
      // Focus waited out the kill and its rescan, then went back to the button that asked.
      expect(document.activeElement).toBe(screen.getByTestId('processes-kill-selected'))
    })

    it('announces the verdict in a live region', async () => {
      mockApi({
        processesKillStuck: vi.fn().mockResolvedValue(ok({ killed: [GIT.pid], failed: [], skipped: [] })),
      })
      openTab()
      const status = await screen.findByRole('status')
      expect(status).toBe(screen.getByTestId('processes-status'))
      expect(status).toHaveAttribute('aria-live', 'polite')
      // Mounted and empty before there is anything to say, so the first verdict is heard.
      expect(status).toBeEmptyDOMElement()

      fireEvent.click(screen.getByTestId('processes-check-777'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))
      const result = await screen.findByTestId('processes-result')
      expect(status).toContainElement(result)
      expect(result.textContent).toBe('Killed 1 process.')
    })

    it('shows red when nothing could be killed', async () => {
      mockApi({
        processesKillStuck: vi.fn().mockResolvedValue(
          ok({
            killed: [],
            failed: [
              { pid: GIT.pid, error: 'access denied — elevated or owned by another user' },
              { pid: BASH.pid, error: 'access denied — elevated or owned by another user' },
            ],
            skipped: [],
          }),
        ),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))
      fireEvent.click(screen.getByTestId('processes-check-888'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))

      const result = await screen.findByTestId('processes-result')
      // One reason for both, said once.
      expect(result.textContent).toBe(
        'Nothing was killed. 2 could not be killed: access denied — elevated or owned by another user.',
      )
      expect(result).toHaveClass(RED)
      expect(result).not.toHaveClass(GREEN)
    })

    it('locks the panel while the kill itself runs, and rescans only once it has finished', async () => {
      const killing = deferred<unknown>()
      const api = mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan()))
          .mockResolvedValueOnce(ok(scan({ processes: [CODEX] }))),
        processesKillStuck: vi.fn().mockReturnValue(killing.promise),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-kill-stuck'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))

      // Ending a process tree takes a while, and nothing may be pressed twice meanwhile.
      expect(text('processes-refresh')).toBe('Scanning…')
      expect(screen.getByTestId('processes-refresh')).toBeDisabled()
      expect(screen.getByTestId('processes-kill-stuck')).toBeDisabled()
      expect(screen.getByTestId('processes-select-all-agent')).toBeDisabled()
      expect(screen.getByTestId('processes-check-888')).toBeDisabled()
      // A scan taken now would still list the processes being ended.
      await act(async () => {})
      expect(api.processesScanStuck).toHaveBeenCalledTimes(1)
      expect(screen.queryByTestId('processes-result')).toBeNull()

      await act(async () => {
        killing.resolve(ok({ killed: [CLAUDE.pid, GIT.pid, BASH.pid], failed: [], skipped: [] }))
      })
      expect(api.processesScanStuck).toHaveBeenCalledTimes(2)
      expect(text('processes-result')).toBe('Killed 3 processes.')
      expect(screen.getByTestId('processes-result')).toHaveClass(GREEN)
      expect(screen.queryByTestId('processes-row-4242')).toBeNull()
      expect(text('processes-refresh')).toBe('Refresh')
      // Nothing is stuck now, so the button that asked is disabled: focus lands on Refresh instead.
      expect(screen.getByTestId('processes-kill-stuck')).toBeDisabled()
      expect(document.activeElement).toBe(screen.getByTestId('processes-refresh'))
    })

    it('Kill all stuck targets exactly the rows marked stuck', async () => {
      const outcome: StuckKillResultView = { killed: [CLAUDE.pid, GIT.pid, BASH.pid], failed: [], skipped: [] }
      const api = mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan()))
          .mockResolvedValueOnce(ok(scan({ processes: [CODEX] }))),
        processesKillStuck: vi.fn().mockResolvedValue(ok(outcome)),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-kill-stuck'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))

      expect((await screen.findByTestId('processes-result')).textContent).toBe('Killed 3 processes.')
      // Codex is listed but not stuck, so it is not in the kill — and main re-checks "stuck" too.
      expect(api.processesKillStuck).toHaveBeenCalledWith(
        [
          { pid: CLAUDE.pid, created: CLAUDE.created },
          { pid: GIT.pid, created: GIT.created },
          { pid: BASH.pid, created: BASH.created },
        ],
        { stuckOnly: true },
      )
      expect(screen.getByTestId('processes-row-5151')).toBeInTheDocument()
      expect(text('processes-kill-stuck')).toBe('Kill all stuck (0)')
      expect(screen.getByTestId('processes-kill-stuck')).toBeDisabled()
    })

    it('shows a refused kill after the rescan, which would otherwise clear the error line', async () => {
      const api = mockApi({
        processesKillStuck: vi.fn().mockResolvedValue(fail('Each process to end needs a pid and a start time')),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-kill-stuck'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))

      // Let the whole kill settle. The rescan still ran, and it succeeded, so it cleared the error line...
      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
      expect(api.processesScanStuck).toHaveBeenCalledTimes(2)
      // ...and the refusal is written after it, so it is still on screen.
      expect(text('processes-error')).toBe('Each process to end needs a pid and a start time')
      expect(screen.queryByTestId('processes-result')).toBeNull()
    })

    it('shows a kill that throws, after rescanning anyway', async () => {
      const api = mockApi({ processesKillStuck: vi.fn().mockRejectedValue(new Error('IPC channel closed')) })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-888'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))

      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
      expect(api.processesScanStuck).toHaveBeenCalledTimes(2)
      expect(text('processes-error')).toBe('IPC channel closed')
      expect(screen.queryByTestId('processes-result')).toBeNull()
    })

    it.each([
      ['refused with no reason', () => Promise.resolve(fail('')), 'Kill failed.'],
      ['thrown with no message', () => Promise.reject(new Error('')), 'Unknown error'],
    ])('never shows a blank error line for a kill %s', async (_kind, killing, shown) => {
      mockApi({ processesKillStuck: vi.fn(killing) })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-kill-stuck'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))

      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
      expect(screen.getByRole('alert').textContent).toBe(shown)
      expect(screen.queryByTestId('processes-result')).toBeNull()
    })

    it('reports a kill that worked alongside a rescan that failed after it', async () => {
      const outcome: StuckKillResultView = {
        killed: [BASH.pid],
        failed: [],
        skipped: [{ pid: GIT.pid, reason: 'changed' }],
      }
      mockApi({
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan())).mockResolvedValueOnce(fail('scan timed out')),
        processesKillStuck: vi.fn().mockResolvedValue(ok(outcome)),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-888'))
      fireEvent.click(screen.getByTestId('processes-check-777'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))

      expect((await screen.findByTestId('processes-result')).textContent).toBe(describeKillResult(outcome))
      expect(text('processes-error')).toBe('scan timed out')
    })

    it('Refresh clears the last kill result at once and scans again', async () => {
      const api = mockApi({
        processesKillStuck: vi.fn().mockResolvedValue(ok({ killed: [GIT.pid], failed: [], skipped: [] })),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))
      expect((await screen.findByTestId('processes-result')).textContent).toBe('Killed 1 process.')

      fireEvent.click(screen.getByTestId('processes-refresh'))
      // Gone before the scan lands: an old verdict must not sit next to a new list.
      expect(screen.queryByTestId('processes-result')).toBeNull()
      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
      expect(api.processesScanStuck).toHaveBeenCalledTimes(3)
      expect(screen.queryByTestId('processes-result')).toBeNull()
    })

    it('clears the last verdict as soon as the next kill starts', async () => {
      const rescan = deferred<unknown>()
      mockApi({
        processesScanStuck: vi
          .fn()
          .mockResolvedValueOnce(ok(scan()))
          .mockResolvedValueOnce(ok(scan({ processes: [CLAUDE, CODEX, BASH] })))
          .mockReturnValueOnce(rescan.promise),
        processesKillStuck: vi
          .fn()
          .mockResolvedValueOnce(ok({ killed: [GIT.pid], failed: [], skipped: [] }))
          .mockResolvedValueOnce(ok({ killed: [], failed: [], skipped: [{ pid: BASH.pid, reason: 'exited' }] })),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))
      expect((await screen.findByTestId('processes-result')).textContent).toBe('Killed 1 process.')

      fireEvent.click(screen.getByTestId('processes-check-888'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))
      // The first kill's verdict must not sit beside the second kill while it runs.
      expect(screen.queryByTestId('processes-result')).toBeNull()

      await act(async () => {
        rescan.resolve(ok(scan({ processes: [CLAUDE, CODEX] })))
      })
      expect(text('processes-result')).toBe('Nothing was killed. 1 was skipped: exited.')
      expect(screen.getByTestId('processes-result')).toHaveClass(AMBER)
    })

    it('reads Scanning… and locks every control while a rescan is in flight', async () => {
      const rescan = deferred<unknown>()
      mockApi({
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan())).mockReturnValueOnce(rescan.promise),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-777'))
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      const refresh = screen.getByTestId('processes-refresh')
      expect(refresh.textContent).toBe('Refresh')

      fireEvent.click(refresh)
      expect(refresh.textContent).toBe('Scanning…')
      expect(refresh).toBeDisabled()
      // Disabled although one row is selected and three are stuck.
      expect(screen.getByTestId('processes-kill-selected')).toBeDisabled()
      expect(screen.getByTestId('processes-kill-stuck')).toBeDisabled()
      expect(screen.getByTestId('processes-confirm-kill')).toBeDisabled()
      expect(screen.getByTestId('processes-confirm-cancel')).toBeEnabled()
      expect(screen.getByTestId('processes-select-all-git')).toBeDisabled()
      expect(screen.getByTestId('processes-check-777')).toBeDisabled()

      await act(async () => {
        rescan.resolve(ok(scan()))
      })
      expect(refresh.textContent).toBe('Refresh')
      expect(refresh).toBeEnabled()
      expect(screen.getByTestId('processes-kill-selected')).toBeEnabled()
      expect(screen.getByTestId('processes-confirm-kill')).toBeEnabled()
      expect(screen.getByTestId('processes-check-777')).toBeEnabled()
    })
  })

  // 1.63.3: on a managed Windows PC the first scan can wait minutes on WMI. The wait is counted, it can be cancelled,
  // and when WMI never answers the scan comes back as a basic list nothing can be ended from.
  describe('waiting, Cancel and the basic list (1.63.3)', () => {
    const WIN = { platformInfo: { platform: 'win32' } }

    it('counts the wait on Windows and says a scan stops after 60 s at the most', async () => {
      vi.useFakeTimers()
      const first = deferred<unknown>()
      mockApi({ ...WIN, processesScanStuck: vi.fn().mockReturnValue(first.promise) })
      openTab()
      expect(text('processes-loading')).toBe('Waiting on Windows… 0 s. A scan stops after 60 s at the most.')
      act(() => {
        vi.advanceTimersByTime(65_000)
      })
      // Main answers at its 60 s ceiling; the count goes on until the answer lands (or the 70 s watchdog fires).
      expect(text('processes-loading')).toBe('Waiting on Windows… 65 s. A scan stops after 60 s at the most.')
      await act(async () => {
        first.resolve(ok(scan()))
      })
      expect(screen.queryByTestId('processes-loading')).toBeNull()
      expect(screen.queryByTestId('processes-waiting')).toBeNull()
      expect(screen.queryByTestId('processes-cancel')).toBeNull()
    })

    it('counts elsewhere too, without the Windows note', () => {
      vi.useFakeTimers()
      mockApi({ platformInfo: { platform: 'linux' }, processesScanStuck: vi.fn().mockReturnValue(new Promise(() => {})) })
      openTab()
      expect(text('processes-loading')).toBe('Scanning… 0 s.')
      act(() => {
        vi.advanceTimersByTime(2_400)
      })
      expect(text('processes-loading')).toBe('Scanning… 2 s.')
    })

    it('Cancel stops the first scan, asks main to stop it, offers Scan again and ignores the late answer', async () => {
      const first = deferred<unknown>()
      const api = mockApi({
        ...WIN,
        processesScanStuck: vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(ok(scan({ totalProcesses: 7 }))),
        processesCancelScan: vi.fn().mockResolvedValue(ok(true)),
      })
      openTab()
      fireEvent.click(screen.getByTestId('processes-cancel'))
      expect(api.processesCancelScan).toHaveBeenCalledTimes(1)
      expect(screen.queryByTestId('processes-loading')).toBeNull()
      expect(screen.getByTestId('processes-scan')).toBeInTheDocument()
      await act(async () => {
        first.resolve(ok(scan()))
      })
      expect(screen.queryByTestId('processes-summary')).toBeNull()
      expect(screen.getByTestId('processes-scan')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('processes-scan'))
      expect(await screen.findByTestId('processes-summary')).toHaveTextContent('7 processes scanned')
    })

    it('Cancel during a Refresh keeps the last list and frees the controls; a late failure is ignored too', async () => {
      const rescan = deferred<unknown>()
      const api = mockApi({
        ...WIN,
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan())).mockReturnValueOnce(rescan.promise),
        processesCancelScan: vi.fn().mockResolvedValue(ok(true)),
      })
      openTab()
      await screen.findByTestId('processes-summary')
      fireEvent.click(screen.getByTestId('processes-refresh'))
      expect(text('processes-waiting')).toBe('Waiting on Windows… 0 s. A scan stops after 60 s at the most.')
      fireEvent.click(screen.getByTestId('processes-cancel'))
      expect(api.processesCancelScan).toHaveBeenCalledTimes(1)
      expect(screen.queryByTestId('processes-waiting')).toBeNull()
      expect(screen.queryByTestId('processes-cancel')).toBeNull()
      expect(text('processes-refresh')).toBe('Refresh')
      expect(screen.getByTestId('processes-refresh')).toBeEnabled()
      expect(screen.getByTestId('processes-kill-stuck')).toBeEnabled()
      await act(async () => {
        rescan.resolve(fail('Scan cancelled.'))
      })
      expect(screen.queryByTestId('processes-error')).toBeNull()
      expect(text('processes-summary')).toContain('412 processes scanned')
    })

    it('a cancelled scan that answers while the next one runs leaves the next one waiting', async () => {
      const first = deferred<unknown>()
      const second = deferred<unknown>()
      mockApi({
        ...WIN,
        processesScanStuck: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise),
        processesCancelScan: vi.fn().mockResolvedValue(ok(true)),
      })
      openTab()
      fireEvent.click(screen.getByTestId('processes-cancel'))
      fireEvent.click(screen.getByTestId('processes-scan'))
      expect(screen.getByTestId('processes-cancel')).toBeInTheDocument()
      await act(async () => {
        first.resolve(ok(scan()))
      })
      // Still the second scan's wait, with its Cancel.
      expect(screen.getByTestId('processes-loading')).toBeInTheDocument()
      expect(screen.getByTestId('processes-cancel')).toBeInTheDocument()
      await act(async () => {
        second.resolve(ok(scan({ totalProcesses: 9 })))
      })
      expect(text('processes-summary')).toContain('9 processes scanned')
      expect(screen.queryByTestId('processes-cancel')).toBeNull()
    })

    it('Cancel still lets go of the scan when main has no cancel channel', async () => {
      const first = deferred<unknown>()
      mockApi({ processesScanStuck: vi.fn().mockReturnValue(first.promise) })
      openTab()
      expect(() => fireEvent.click(screen.getByTestId('processes-cancel'))).not.toThrow()
      expect(screen.getByTestId('processes-scan')).toBeInTheDocument()
      await act(async () => {
        first.resolve(Promise.reject(new Error('late')))
      })
      expect(screen.queryByTestId('processes-error')).toBeNull()
    })

    it('pin: Cancel still lets go of the scan when main refuses the cancel, and the refusal is never left unhandled', async () => {
      // vitest does not fail this file on an unhandled rejection, so the test listens for one itself. The
      // refusal comes from a plain function, since a vi.fn handles every promise it returns (to record how
      // it settled), so a refusal from one is never left unhandled whatever the component does.
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
      process.on('unhandledRejection', onUnhandled)
      try {
        const first = deferred<unknown>()
        let cancels = 0
        const processesCancelScan = (): Promise<never> => {
          cancels += 1
          return Promise.reject(new Error('main gone'))
        }
        mockApi({ ...WIN, processesScanStuck: vi.fn().mockReturnValue(first.promise), processesCancelScan })
        openTab()
        fireEvent.click(screen.getByTestId('processes-cancel'))
        expect(cancels).toBe(1)
        expect(screen.getByTestId('processes-scan')).toBeInTheDocument()
        expect(screen.queryByTestId('processes-loading')).toBeNull()
        await act(async () => {
          first.resolve(ok(scan()))
        })
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(screen.queryByTestId('processes-error')).toBeNull()
        expect(screen.queryByTestId('processes-summary')).toBeNull()
        expect(unhandled).toEqual([])
      } finally {
        process.off('unhandledRejection', onUnhandled)
      }
    })

    const BASIC_NOTE =
      "Windows' process details service (WMI) didn't answer in time, so this is a basic list: Claude Code, Codex and " +
      'Gemini CLI programs in your Windows session, found by name. Without command ' +
      'lines and parent processes nothing can be checked, so nothing is marked stuck and nothing can be ended here. ' +
      'Press Refresh to try again.'

    it('shows the basic list with its note, and offers no way to end anything', async () => {
      mockApi({
        ...WIN,
        processesScanStuck: vi.fn().mockResolvedValue(
          ok(
            scan({
              processes: [],
              basic: [
                { pid: 213, created: 5, name: 'jq', kind: 'other', frozen: true, ageMs: 7 * 60_000, cpuSec: 0, memBytes: 2 * MB },
                { pid: 201, created: 6, name: 'claude', kind: 'agent', agent: 'claude', frozen: false, ageMs: 40 * 60_000, cpuSec: 3, memBytes: 100 * MB },
                { pid: 211, created: 7, name: 'git', kind: 'git', frozen: false, ageMs: 20 * 60_000, cpuSec: 0.5, memBytes: 0 },
              ],
            }),
          ),
        ),
      })
      openTab()
      expect(await screen.findByTestId('processes-basic-note')).toHaveTextContent(BASIC_NOTE)
      expect(text('processes-summary')).toContain('412 processes scanned')
      expect(text('processes-basic-row-213')).toBe('jq · pid 213 · frozen · up 7m · CPU 0s · 2.0 MB')
      expect(text('processes-basic-row-201')).toBe('Claude Code · claude · pid 201 · up 40m · CPU 3s · 100 MB')
      expect(text('processes-basic-row-211')).toBe('Git · git · pid 211 · up 20m · CPU <1s · 0 B')
      // Rows in the order main sent them.
      expect(screen.getAllByTestId(/^processes-basic-row-/).map((r) => r.dataset.testid)).toEqual([
        'processes-basic-row-213',
        'processes-basic-row-201',
        'processes-basic-row-211',
      ])
      for (const id of ['processes-kill-selected', 'processes-kill-stuck', 'processes-empty', 'processes-group-agent', 'processes-basic-empty']) {
        expect(screen.queryByTestId(id)).toBeNull()
      }
      expect(screen.getByTestId('processes-settings').querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
      expect(screen.getByTestId('processes-refresh')).toBeEnabled()
    })

    it('says so when the basic list found nothing', async () => {
      mockApi({ ...WIN, processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [], basic: [] }))) })
      openTab()
      expect(await screen.findByTestId('processes-basic-empty')).toHaveTextContent(
        'None found: no Claude Code, Codex or Gemini CLI program is running in your Windows session.',
      )
      expect(screen.getByTestId('processes-basic-note')).toBeInTheDocument()
      expect(screen.queryByTestId('processes-empty')).toBeNull()
    })

    it('a full scan after a basic one brings the list and its kill buttons back', async () => {
      mockApi({
        ...WIN,
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan({ processes: [], basic: [] }))).mockResolvedValue(ok(scan())),
      })
      openTab()
      await screen.findByTestId('processes-basic-note')
      fireEvent.click(screen.getByTestId('processes-refresh'))
      expect(await screen.findByTestId('processes-kill-stuck')).toBeEnabled()
      expect(screen.queryByTestId('processes-basic-note')).toBeNull()
    })
  })

  // 1.63.3 R4: a list Windows did not finish is shown, but nothing in it is marked and nothing can be ended from it.
  describe('an incomplete list and unknown start times (1.63.3 R4)', () => {
    const WIN = { platformInfo: { platform: 'win32' } }
    const INCOMPLETE =
      'Windows did not return the whole process list, so nothing is marked orphaned or stuck, and nothing can be ended from this scan. Press Refresh to try again.'

    it('shows the rows of an incomplete list with its warning, and every way to end one is off', async () => {
      mockApi({ ...WIN, processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ incomplete: true, warnings: [INCOMPLETE] }))) })
      openTab()
      await screen.findByTestId('processes-row-4242')
      for (const pid of [4242, 5151, 777, 888]) expect(screen.getByTestId(`processes-row-${pid}`)).toBeInTheDocument()
      expect(screen.getAllByTestId('processes-warning').map((w) => w.textContent)).toEqual([INCOMPLETE])
      for (const id of [
        'processes-kill-selected',
        'processes-kill-stuck',
        'processes-select-all-agent',
        'processes-select-all-git',
        'processes-select-all-leftover',
        'processes-check-4242',
        'processes-check-5151',
        'processes-check-777',
        'processes-check-888',
      ]) {
        expect(screen.getByTestId(id), id).toBeDisabled()
      }
      expect(screen.getByTestId('processes-refresh')).toBeEnabled()
    })

    it('a row picked in a whole scan cannot be ended once Refresh brings back an incomplete list', async () => {
      mockApi({
        ...WIN,
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan())).mockResolvedValue(ok(scan({ incomplete: true, warnings: [INCOMPLETE] }))),
      })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-check-4242'))
      expect(screen.getByTestId('processes-kill-selected')).toBeEnabled()
      fireEvent.click(screen.getByTestId('processes-refresh'))
      await screen.findByTestId('processes-warning')
      // The pick is kept (same pid, same start), but nothing can be ended from this list.
      expect(screen.getByTestId('processes-check-4242')).toBeChecked()
      expect(screen.getByTestId('processes-kill-selected')).toHaveTextContent('Kill selected (1)')
      expect(screen.getByTestId('processes-kill-selected')).toBeDisabled()
    })

    it('does not say nothing is stuck when the list was incomplete and holds no rows', async () => {
      mockApi({ ...WIN, processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [], incomplete: true, warnings: [INCOMPLETE] }))) })
      openTab()
      await screen.findByTestId('processes-summary')
      expect(screen.queryByTestId('processes-empty')).toBeNull()
      expect(screen.getAllByTestId('processes-warning').map((w) => w.textContent)).toEqual([INCOMPLETE])
    })

    it('a whole scan after an incomplete one brings the kill buttons back', async () => {
      mockApi({
        ...WIN,
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan({ incomplete: true, warnings: [INCOMPLETE] }))).mockResolvedValue(ok(scan())),
      })
      openTab()
      await screen.findByTestId('processes-row-4242')
      expect(screen.getByTestId('processes-kill-stuck')).toBeDisabled()
      fireEvent.click(screen.getByTestId('processes-refresh'))
      await waitFor(() => expect(screen.getByTestId('processes-kill-stuck')).toBeEnabled())
      expect(screen.getByTestId('processes-check-4242')).toBeEnabled()
      expect(screen.queryByTestId('processes-warning')).toBeNull()
    })

    it('says a start time is unknown rather than give an age', async () => {
      mockApi({ ...WIN, processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [proc({ pid: 31337, created: 0 })] }))) })
      openTab()
      const row = await screen.findByTestId('processes-row-31337')
      expect(infoLine(row)).toBe('under another program · start time unknown · CPU 0s · 0 B')
    })

    it('says so in a basic-list line too', async () => {
      mockApi({
        ...WIN,
        processesScanStuck: vi.fn().mockResolvedValue(
          ok(scan({ processes: [], basic: [{ pid: 213, created: 0, name: 'jq', kind: 'other', frozen: true, ageMs: 0, cpuSec: 0, memBytes: 2 * MB }] })),
        ),
      })
      openTab()
      await screen.findByTestId('processes-basic-row-213')
      expect(text('processes-basic-row-213')).toBe('jq · pid 213 · frozen · start time unknown · CPU 0s · 2.0 MB')
    })
  })

  // 1.64.5: only stray Claude Code, Codex and Gemini CLI processes are listed, the ones that free the most first; the
  // rest wait behind a toggle. A scan always ends: main stops at 60 s, and the panel lets go at 70 s whatever happens.
  describe('stray agent processes, the significant first (1.64.5)', () => {
    // A stray Codex that holds little: listed by main, hidden here until "Show all stray processes" is ticked.
    const IDLE = proc({ ...CODEX, pid: 6161, created: 1_700_000_400_000, owner: 'orphaned', significant: false, cpuPercent: 0.4, memBytes: 40 * MB })

    it('lists only the significant rows, and the toggle shows every stray process and hides them again', async () => {
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [CLAUDE, GIT, IDLE] }))) })
      openTab()
      await screen.findByTestId('processes-row-4242')
      expect(screen.queryByTestId('processes-row-6161')).toBeNull()
      const toggle = screen.getByRole('checkbox', { name: 'Show all stray processes (1 more)' })
      expect(toggle).toBe(screen.getByTestId('processes-show-all'))
      expect(toggle).not.toBeChecked()

      fireEvent.click(toggle)
      expect(screen.getByTestId('processes-row-6161')).toBeInTheDocument()
      expect(screen.getByRole('checkbox', { name: 'Show all stray processes (1 more)' })).toBeChecked()
      fireEvent.click(toggle)
      expect(screen.queryByTestId('processes-row-6161')).toBeNull()
    })

    it('offers no toggle when every stray process is significant', async () => {
      mockApi()
      openTab()
      await screen.findByTestId('processes-row-4242')
      expect(screen.queryByTestId('processes-show-all')).toBeNull()
    })

    it('says no stray agent process uses much when only small ones were found, and the toggle still shows them', async () => {
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [IDLE] }))) })
      openTab()
      expect((await screen.findByTestId('processes-empty')).textContent).toBe('No stray agent processes using significant memory or CPU.')
      expect(screen.getByTestId('processes-kill-listed')).toBeDisabled()
      fireEvent.click(screen.getByTestId('processes-show-all'))
      expect(screen.queryByTestId('processes-empty')).toBeNull()
      expect(screen.getByTestId('processes-row-6161')).toBeInTheDocument()
      expect(text('processes-kill-listed')).toBe('Kill all listed (1)')
    })

    it('shows what ending each row frees, in memory and CPU', async () => {
      const busy = { ...CLAUDE, cpuPercent: 34.4, memBytes: 312 * MB }
      const tiny = proc({ ...BASH, cpuPercent: 0.3 })
      mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [busy, GIT, tiny] }))) })
      openTab()
      expect((await screen.findByTestId('processes-frees-4242')).textContent).toBe('Frees 312 MB · 34% CPU')
      expect(text('processes-frees-888')).toBe('Frees 3.0 MB · <1% CPU')
      // Not sampled (a kill re-check, an older main): memory only, never a made-up 0%.
      expect(text('processes-frees-777')).toBe('Frees 8.0 MB')
    })

    it('Kill all listed ends every row shown, and never one the toggle hides', async () => {
      const api = mockApi({
        processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [CLAUDE, GIT, IDLE] }))),
        processesKillStuck: vi.fn().mockResolvedValue(ok({ killed: [CLAUDE.pid, GIT.pid], failed: [], skipped: [] })),
      })
      openTab()
      const listed = await screen.findByTestId('processes-kill-listed')
      expect(listed.textContent).toBe('Kill all listed (2)')
      fireEvent.click(listed)
      expect(confirmQuestion()).toBe('Kill 2 processes, plus 2 child processes under them?')
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))
      expect(api.processesKillStuck).toHaveBeenCalledWith(
        [
          { pid: CLAUDE.pid, created: CLAUDE.created },
          { pid: GIT.pid, created: GIT.created },
        ],
        { stuckOnly: false },
      )
      expect((await screen.findByTestId('processes-result')).textContent).toBe('Killed 2 processes.')
    })

    it('Kill selected never ends a selected row the toggle has since hidden', async () => {
      const api = mockApi({ processesScanStuck: vi.fn().mockResolvedValue(ok(scan({ processes: [CLAUDE, IDLE] }))) })
      openTab()
      fireEvent.click(await screen.findByTestId('processes-show-all'))
      fireEvent.click(screen.getByTestId('processes-check-6161'))
      fireEvent.click(screen.getByTestId('processes-check-4242'))
      expect(text('processes-kill-selected')).toBe('Kill selected (2)')
      fireEvent.click(screen.getByTestId('processes-show-all'))
      expect(text('processes-kill-selected')).toBe('Kill selected (1)')
      fireEvent.click(screen.getByTestId('processes-kill-selected'))
      fireEvent.click(screen.getByTestId('processes-confirm-kill'))
      expect(api.processesKillStuck).toHaveBeenCalledWith([{ pid: CLAUDE.pid, created: CLAUDE.created }], { stuckOnly: false })
      await waitFor(() => expect(text('processes-refresh')).toBe('Refresh'))
    })

    it('a failed scan offers Retry next to its error, and Retry scans again', async () => {
      const api = mockApi({
        processesScanStuck: vi.fn().mockResolvedValueOnce(fail('Could not list processes')).mockResolvedValueOnce(ok(scan())),
      })
      openTab()
      await screen.findByTestId('processes-error')
      const retry = screen.getByRole('button', { name: 'Retry' })
      expect(retry).toBe(screen.getByTestId('processes-retry'))
      fireEvent.click(retry)
      await screen.findByTestId('processes-row-4242')
      expect(api.processesScanStuck).toHaveBeenCalledTimes(2)
      expect(screen.queryByTestId('processes-retry')).toBeNull()
    })

    it('a scan stopped at the 60 s ceiling shows what it found, says so, and offers Retry', async () => {
      const warning = 'The scan stopped at its 60-second limit; what it found by then is shown. Press Refresh to try again.'
      const api = mockApi({
        processesScanStuck: vi.fn().mockResolvedValueOnce(ok(scan({ cutShort: true, warnings: [warning] }))).mockResolvedValueOnce(ok(scan())),
      })
      openTab()
      await screen.findByTestId('processes-row-4242')
      expect(screen.getAllByTestId('processes-warning').map((w) => w.textContent)).toEqual([warning])
      fireEvent.click(screen.getByTestId('processes-retry'))
      await waitFor(() => expect(api.processesScanStuck).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(screen.queryByTestId('processes-retry')).toBeNull())
    })

    it('lets go of a scan main never answers at 70 s: an error with Retry, main asked to stop, the late answer dropped', async () => {
      vi.useFakeTimers()
      const first = deferred<unknown>()
      const api = mockApi({
        processesScanStuck: vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(ok(scan())),
        processesCancelScan: vi.fn().mockResolvedValue(ok(true)),
      })
      openTab()
      act(() => {
        vi.advanceTimersByTime(69_000)
      })
      expect(screen.getByTestId('processes-loading')).toBeInTheDocument()
      expect(api.processesCancelScan).not.toHaveBeenCalled()
      act(() => {
        vi.advanceTimersByTime(1_000)
      })
      expect(text('processes-error')).toBe('The scan did not answer within 70 seconds, so it was stopped. Press Retry to try again.')
      expect(api.processesCancelScan).toHaveBeenCalledTimes(1)
      expect(screen.queryByTestId('processes-loading')).toBeNull()
      await act(async () => {
        first.resolve(ok(scan({ processes: [GIT] })))
      })
      expect(screen.queryByTestId('processes-row-777')).toBeNull()
      expect(screen.getByTestId('processes-error')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('processes-retry'))
      await act(async () => {})
      expect(screen.getByTestId('processes-row-4242')).toBeInTheDocument()
      expect(screen.queryByTestId('processes-error')).toBeNull()
      // The watchdog of an answered scan never fires later.
      act(() => {
        vi.advanceTimersByTime(120_000)
      })
      expect(screen.queryByTestId('processes-error')).toBeNull()
      expect(api.processesCancelScan).toHaveBeenCalledTimes(1)
    })

    it('a Cancel stops the watchdog too', () => {
      vi.useFakeTimers()
      const api = mockApi({ processesScanStuck: vi.fn().mockReturnValue(new Promise(() => {})), processesCancelScan: vi.fn().mockResolvedValue(ok(true)) })
      openTab()
      fireEvent.click(screen.getByTestId('processes-cancel'))
      act(() => {
        vi.advanceTimersByTime(120_000)
      })
      expect(screen.queryByTestId('processes-error')).toBeNull()
      expect(api.processesCancelScan).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('processes-scan')).toBeInTheDocument()
    })
  })
})
