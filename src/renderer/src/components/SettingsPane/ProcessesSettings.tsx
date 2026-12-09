import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { BasicProcessView, StuckProcessView, StuckScanView, TermpolisAPI } from '../../types'
import { InfoTip } from './InfoTip'
import { hostPlatform } from '../../lib/platform'
import {
  AGENT_LABEL,
  describeKillResult,
  formatAge,
  formatBytes,
  formatCpu,
  freesText,
  killResultTone,
  ownerLabel,
  processKey,
  reasonHint,
  SCAN_WATCHDOG_MS,
} from '../../lib/processFormat'

/**
 * Processes — find the stray AI agent processes quietly slowing the machine down, and end them.
 *
 * Main (src/main/stuckProcesses.ts) asks the system only about Claude Code, Codex, Gemini CLI and MCP processes and
 * their families, and lists the stray ones (orphaned or stuck) in three groups: headless agents, git they started,
 * and the shells, tools and MCP servers they leave behind, the ones that free the most first. Only the significant ones
 * (200 MB or 5% of a core) show until "Show all stray processes" is ticked.
 * Scanning happens only when someone presses Scan, Refresh or Retry, never on a timer or when the tab opens. A scan in
 * flight shows how long it has waited and can be cancelled; main answers within 60 s, and the panel lets go of it at
 * 70 s whatever happens (SCAN_WATCHDOG_MS), so the list always resolves to rows or an error with Retry. When Windows'
 * process details service (WMI) does not answer, main sends a basic list instead: shown with a note, nothing marked
 * stuck, and nothing in it can be ended.
 *
 * Every kill goes through an inline confirmation, and main re-checks each target against a
 * fresh scan by pid and start time. A list that sat on screen while a pid was reused cannot
 * end the wrong process.
 */

type GroupId = StuckProcessView['category']
/** Which button opened the confirmation: it decides the rows, and whether main re-checks "stuck". */
type ConfirmMode = 'selected' | 'stuck' | 'listed'
type Tone = ReturnType<typeof killResultTone>

const GROUPS: { id: GroupId; title: string; hint: string }[] = [
  {
    id: 'agent',
    title: 'Headless AI agents',
    hint: 'Claude Code, Codex and Gemini CLI running non-interactively (-p, exec or a server mode), and anything they started. Scripts, hooks, scheduled jobs and swarm workers run them this way, and so do editors and apps, which may be using one right now (an IDE extension, an MCP or ACP client).',
  },
  {
    id: 'git',
    title: 'Git',
    hint: 'Git an agent started that is frozen (Windows), lost the program that started it, or has run for more than 30 minutes.',
  },
  {
    id: 'leftover',
    title: 'Leftover shells & tools',
    hint: 'MCP servers, shells, wrappers and tools an agent left behind: their parent is gone (on Windows also node, Python and other runtimes), or they are frozen (Windows).',
  },
]

const BUTTON = 'text-xs px-2 py-1 rounded bg-[#2d2d2d] text-[#d4d4d4] hover:bg-[#3a3a3a] disabled:opacity-50'
const DANGER = 'text-xs px-2 py-1 rounded bg-[#a1260d] text-white hover:bg-[#c42b1c] disabled:opacity-50'
const TONE_CLASS: Record<Tone, string> = {
  ok: 'text-[#98c379]',
  warn: 'text-[#e5c07b]',
  bad: 'text-[#e06c75]',
}

/** How far one process's start time may drift between scans — the same allowance main's kill check makes. */
function createdTolerance(platform: string): number {
  return platform === 'win32' ? 2000 : 5000
}

function message(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)) || 'Unknown error'
}

/** What a scan in flight says, counted in whole seconds. On Windows the wait is on WMI, which a managed PC can be
 *  slow to answer; main stops waiting at its 60 s ceiling. */
function waitingText(seconds: number): string {
  return hostPlatform() === 'win32'
    ? `Waiting on Windows… ${seconds} s. A scan stops after 60 s at the most.`
    : `Scanning… ${seconds} s.`
}

const BASIC_NOTE =
  "Windows' process details service (WMI) didn't answer in time, so this is a basic list: Claude Code, Codex and " +
  'Gemini CLI programs in your Windows session, found by name. Without command ' +
  'lines and parent processes nothing can be checked, so nothing is marked stuck and nothing can be ended here. ' +
  'Press Refresh to try again.'

/** What the panel says when main has not answered a scan by SCAN_WATCHDOG_MS. */
const WATCHDOG_ERROR = `The scan did not answer within ${SCAN_WATCHDOG_MS / 1000} seconds, so it was stopped. Press Retry to try again.`

/** How long it has run, or that its start time could not be read (0): an age from 0 would be decades. */
function ageText(p: { created: number; ageMs: number }): string {
  return p.created === 0 ? 'start time unknown' : `up ${formatAge(p.ageMs)}`
}

/** One basic-list line: the agent or Git label when it has one, then name, pid, frozen, age, CPU and memory. */
function basicLine(p: BasicProcessView): string {
  const label = p.kind === 'agent' && p.agent ? AGENT_LABEL[p.agent] : p.kind === 'git' ? 'Git' : null
  return [
    label,
    p.name,
    `pid ${p.pid}`,
    p.frozen ? 'frozen' : null,
    ageText(p),
    `CPU ${formatCpu(p.cpuSec)}`,
    formatBytes(p.memBytes),
  ]
    .filter((x): x is string => x !== null)
    .join(' · ')
}

function ProcessRow({
  p,
  platform,
  checked,
  disabled,
  onToggle,
}: {
  p: StuckProcessView
  platform: string
  checked: boolean
  disabled: boolean
  onToggle: () => void
}): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const label = p.agent ? AGENT_LABEL[p.agent] : p.name
  const wrap = expanded ? 'whitespace-pre-wrap break-all' : 'truncate'
  return (
    <li className="flex items-start gap-2 py-2 border-t border-[#2d2d2d]" data-testid={`processes-row-${p.pid}`}>
      <input
        type="checkbox"
        className="mt-0.5"
        data-testid={`processes-check-${p.pid}`}
        aria-label={`Select ${label} (pid ${p.pid})`}
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-semibold text-[#e0e0e0]">{label}</span>
          <span className="text-[#9ca3af]">pid {p.pid}</span>
          {p.stuck && (
            <span
              className="px-1.5 rounded bg-[#5a1d1d] text-[#f48771] font-semibold"
              title="Stuck: serves no TCP port, nothing interactive is open in it, and it is frozen or orphaned. Usually safe to kill, but check the command first: a download or script you detached on purpose looks the same."
            >
              STUCK
            </span>
          )}
          {p.reasons.map((r) => (
            <span key={r} className="px-1.5 rounded bg-[#2d2d2d] text-[#d4d4d4]" title={reasonHint(r, platform)}>
              {r}
            </span>
          ))}
          {p.mcp && <span className="px-1.5 rounded bg-[#1e3a5f] text-[#9cdcfe]">MCP</span>}
          <span className="px-1.5 rounded bg-[#1f3a24] text-[#98c379]" data-testid={`processes-frees-${p.pid}`}>
            {freesText(p)}
          </span>
        </div>
        <div className="text-xs text-[#9ca3af] mt-0.5">
          {ownerLabel(p)} · {ageText(p)} · CPU {formatCpu(p.cpuSec)} · {formatBytes(p.memBytes)}
          {p.treeSize > 1 && ` · +${p.treeSize - 1} child process${p.treeSize === 2 ? '' : 'es'}`}
          {p.serving.length > 0 && ` · serving port ${p.serving.join(', ')}`}
        </div>
        {/* Click to see the whole line. Never a title attribute: masking a command line is best
            effort, and Sentry copies a clicked element's title into its breadcrumbs. */}
        <button
          type="button"
          className={`block w-full text-left text-[11px] font-mono text-[#d4d4d4] mt-0.5 ${wrap}`}
          data-testid={`processes-command-${p.pid}`}
          data-sentry-element="process-command"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {p.command}
        </button>
        {p.detail && (
          <button
            type="button"
            className={`block w-full text-left text-[11px] font-mono text-[#9ca3af] ${wrap}`}
            data-testid={`processes-detail-${p.pid}`}
            data-sentry-element="process-detail"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            ↳ {p.detail}
          </button>
        )}
      </div>
    </li>
  )
}

export function ProcessesSettings(): JSX.Element {
  const [scan, setScan] = useState<StuckScanView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  // Only which button asked. The rows are read from the live list on every render, so a rescan
  // behind an open confirmation can never leave it naming processes the list no longer shows.
  const [confirm, setConfirm] = useState<ConfirmMode | null>(null)
  const [result, setResult] = useState<{ text: string; tone: Tone } | null>(null)
  const openerRef = useRef<HTMLButtonElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const refreshRef = useRef<HTMLButtonElement>(null)
  // Set when the user closes the confirmation, so focus goes back where they were; not when a
  // rescan empties it out from under them.
  const restoreFocus = useRef(false)
  // Each scan's number. Cancel moves it on, so whatever the cancelled scan answers later is dropped.
  const scanSeq = useRef(0)
  // When the scan in flight started, and the clock that counts its wait (ticks once a second while one runs).
  const [scanStart, setScanStart] = useState<number | null>(null)
  const [now, setNow] = useState(0)
  // Off: only rows whose ending frees a lot (main's `significant`). On: every stray agent process main listed.
  const [showAll, setShowAll] = useState(false)
  const questionId = useId()
  const warningId = useId()

  const api = window.termpolis as TermpolisAPI | undefined
  const unavailable = !api?.processesScanStuck

  const load = useCallback(async (): Promise<void> => {
    if (!api?.processesScanStuck) return
    const mine = ++scanSeq.current
    const started = Date.now()
    setBusy(true)
    setScanStart(started)
    setNow(started)
    // Main answers within its 60 s ceiling. Should it not (a hung bridge, a lost reply), the panel lets go of the scan
    // here, asks main to stop it, and says so with Retry: the list never waits forever.
    const watchdog = setTimeout(() => {
      if (scanSeq.current !== mine) return
      letGo()
      setError(WATCHDOG_ERROR)
    }, SCAN_WATCHDOG_MS)
    try {
      const res = await api.processesScanStuck()
      if (scanSeq.current !== mine) return
      if (res.success) {
        setScan(res.data)
        setError(null)
        // A selection carries over only to the same process: its pid, and a start time within the
        // drift main allows (POSIX start times are only approximate). Anything that dropped off
        // the list is forgotten, even if it is listed again later.
        const tolerance = createdTolerance(res.data.platform)
        const byPid = new Map(res.data.processes.map((p) => [p.pid, p] as const))
        setSelected((prev) => {
          const next = new Set<string>()
          for (const k of prev) {
            const [pid, created] = k.split(':').map(Number)
            const row = byPid.get(pid)
            if (row && Math.abs(row.created - created) <= tolerance) next.add(processKey(row))
          }
          return next
        })
      } else {
        setError(res.error || 'Scan failed.')
      }
    } catch (e) {
      if (scanSeq.current === mine) setError(message(e))
    } finally {
      clearTimeout(watchdog)
      if (scanSeq.current === mine) {
        setBusy(false)
        setScanStart(null)
      }
    }
    // letGo only reads refs and calls setters and the bridge, so it never goes stale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])

  useEffect(() => {
    if (scanStart === null) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [scanStart])

  // Lets go of the scan here at once, and asks main to end it. The last list, if any, stays.
  function letGo(): void {
    scanSeq.current++
    setBusy(false)
    setScanStart(null)
    try {
      void api?.processesCancelScan?.()?.catch(() => {})
    } catch {
      // Main could not be asked; the scan is let go of here either way.
    }
  }
  const cancelScan = (): void => letGo()

  const scanning = scanStart !== null
  const waited = scanning ? Math.max(0, Math.floor((now - scanStart) / 1000)) : 0
  const cancelButton = (
    <button type="button" data-testid="processes-cancel" onClick={cancelScan} className={BUTTON}>
      Cancel
    </button>
  )

  // No scan when the tab opens: a scan lists every process with its command line and the TCP port
  // table, the discovery an endpoint-security product logs and may alert on. It runs only when
  // someone presses Scan or Refresh (tests/electron/endpointActivityGuard.test.ts).

  const basic = scan?.basic
  // Part of the list only: rows are shown, but nothing can be selected or ended from it.
  const incomplete = !!scan?.incomplete
  const listed = scan?.processes ?? []
  // What the page shows, and so all that any button can end: a row the toggle hides is never killed.
  const rows = showAll ? listed : listed.filter((p) => p.significant)
  const hiddenCount = listed.length - listed.filter((p) => p.significant).length
  const selectedRows = rows.filter((p) => selected.has(processKey(p)))
  const stuckRows = rows.filter((p) => p.stuck)
  const confirmRows = confirm === 'stuck' ? stuckRows : confirm === 'selected' ? selectedRows : confirm === 'listed' ? rows : []
  const open = confirmRows.length > 0
  const confirmChildren = confirmRows.reduce((n, p) => n + p.treeSize - 1, 0)
  const oneRow = confirmRows.length === 1

  // A rescan left nothing to confirm, so the question goes too.
  useEffect(() => {
    if (confirm !== null && confirmRows.length === 0) setConfirm(null)
  }, [confirm, confirmRows.length])

  useEffect(() => {
    if (open) (cancelRef.current as HTMLButtonElement).focus()
  }, [open, confirm])

  // Deferred until the kill and its rescan are done: the opener is disabled while they run.
  useEffect(() => {
    if (confirm === null && !busy && restoreFocus.current) {
      restoreFocus.current = false
      const opener = openerRef.current as HTMLButtonElement
      ;(opener.disabled ? (refreshRef.current as HTMLButtonElement) : opener).focus()
    }
  }, [confirm, busy])

  const ask = (mode: ConfirmMode, opener: HTMLButtonElement): void => {
    openerRef.current = opener
    setConfirm(mode)
  }

  const closeConfirm = (): void => {
    restoreFocus.current = true
    setConfirm(null)
  }

  const kill = async (mode: ConfirmMode, targets: StuckProcessView[]): Promise<void> => {
    closeConfirm()
    setResult(null)
    setBusy(true)
    let outcome: { result?: { text: string; tone: Tone }; error?: string }
    try {
      const res = await (api as TermpolisAPI).processesKillStuck(
        targets.map((p) => ({ pid: p.pid, created: p.created })),
        // "Kill all stuck" means stuck now, not stuck when the list was drawn.
        { stuckOnly: mode === 'stuck' },
      )
      outcome = res.success
        ? { result: { text: describeKillResult(res.data), tone: killResultTone(res.data) } }
        : { error: res.error || 'Kill failed.' }
    } catch (e) {
      outcome = { error: message(e) }
    }
    await load()
    // Applied after the re-scan, which clears the error line when it succeeds.
    setResult(outcome.result ?? null)
    if (outcome.error) setError(outcome.error)
  }

  const toggle = (keys: string[], on: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const k of keys) {
        if (on) next.add(k)
        else next.delete(k)
      }
      return next
    })
  }

  if (unavailable) {
    return (
      <div className="settings-section" data-testid="processes-settings">
        <h2 className="text-sm font-semibold text-[#e0e0e0] mb-2">Processes</h2>
        <p className="text-xs text-[#9ca3af]">Process cleanup is not available in this build.</p>
      </div>
    )
  }

  if (!scan && !error) {
    return (
      <div className="settings-section" data-testid="processes-settings">
        <h2 className="text-sm font-semibold text-[#e0e0e0] mb-2">Processes</h2>
        {busy ? (
          <div className="flex items-center gap-2">
            <p className="text-xs text-[#9ca3af]" data-testid="processes-loading">
              {waitingText(waited)}
            </p>
            {scanning && cancelButton}
          </div>
        ) : (
          <>
            <p className="text-xs text-[#9ca3af] mb-3" data-testid="processes-intro">
              Finds stray Claude Code, Codex and Gemini CLI processes: headless runs whose parent is gone or that
              are frozen, and the git, MCP servers and tools they started. It shows the ones using significant
              memory or CPU first. A scan asks the system only about those programs and their families, with their
              command lines (PowerShell on Windows, ps elsewhere), and reads the open TCP ports (netstat, ss or
              lsof); it stops after 60 seconds at the most. Nothing is scanned until you press Scan, and never in
              the background. On a work computer, endpoint security software may log the scan.
            </p>
            <button type="button" data-testid="processes-scan" onClick={() => void load()} className={BUTTON}>
              Scan
            </button>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="settings-section" data-testid="processes-settings">
      <div className="flex items-center justify-between mb-1">
        <h2 className="text-sm font-semibold text-[#e0e0e0] inline-flex items-center">
          Processes
          <InfoTip testId="processes-info" label="What counts as stuck" wide>
            <p className="mb-2">
              Only Claude Code, Codex and Gemini CLI processes, and the git, MCP servers, shells and tools they
              started, are looked at, and only the stray ones are listed: orphaned or stuck. Significant means
              ending it frees at least 200 MB of memory or 5% of one CPU core (measured over a second and a half);
              the rest show under Show all stray processes.
            </p>
            <p className="mb-2">
              <span className="text-[#d4d4d4]">Stuck</span> means it serves no TCP port, nothing interactive is open
              in it (see below), and it is either frozen (Windows only: every thread suspended, in a process over a
              minute old) or orphaned: the program that started it has exited — a headless agent, or on Windows
              a node or Python from a standard Node.js, nvm, fnm, Volta, Scoop, Python or uv install, once it has been running for an hour, git once it has run for 30 minutes (never git&apos;s own gc or maintenance),
              anything else as soon as it is listed. It is judged from process state alone, so a download or script
              you detached on purpose looks the same: check the command before you kill. On Windows, Git Bash can
              leave a git or jq frozen for good when the script that started it quits at the wrong moment; a status
              line that runs git on every refresh leaks a few a day.
            </p>
            <p className="mb-2">
              Also listed, but only marked stuck if frozen (Windows): anything whose parent is still running (its
              row does not say “parent exited”), an orphaned headless agent, or on Windows an orphaned runtime,
              under an hour old, on Windows an orphaned runtime from any other folder at any age (another app may run
              its own node or Python), and orphaned git under 30 minutes old or doing gc or maintenance. Anything listening on a TCP port is never marked
              stuck — it may be a server you started on purpose. An orphan is listed once it is 5 minutes old (a
              headless agent at any age; on Windows, a frozen process after a minute). On macOS and Linux a stopped
              (Ctrl+Z) job is never counted as frozen, and an orphaned shell, wrapper or tool is listed only while
              its tree holds git, a headless agent or an MCP server. A launchd job is never taken for an orphan, nor
              is anything inside a systemd service on Linux (on Debian and Ubuntu that includes whatever a cron job
              leaves behind).
            </p>
            <p className="mb-2">
              Anything someone is using — an agent CLI open in a terminal, a git GUI or merge tool, or git waiting
              on a common pager or editor — is left alone: a tree that holds one is never marked stuck, and is not
              listed for being orphaned or long-running. Every headless agent is still listed, though, including
              one whose tree holds something in use.
            </p>
            <p className="mb-2">
              Termpolis itself, the programs that launched it, and its own windows and terminal shells are never
              listed in a full scan.
            </p>
            <p className="mb-2">
              On Windows, when Windows&apos; process details service (WMI) does not answer in time, the tab shows a
              basic list instead, and none of the above can be checked. It lists Claude Code, Codex and Gemini CLI
              programs in your Windows session by name, in use or not. Nothing in it is marked stuck, and nothing can
              be ended from it. Where PowerShell is locked down (Constrained Language Mode, set by some
              companies&apos; security policies), there is no basic list: a scan whose WMI does not answer fails at
              the 60-second limit instead.
            </p>
            <p>
              Processes in other Windows sessions (other users&apos; processes on macOS and Linux) are not
              listed; elevated ones can only be killed from an elevated Termpolis.
            </p>
          </InfoTip>
        </h2>
        <button
          type="button"
          ref={refreshRef}
          data-testid="processes-refresh"
          onClick={() => {
            setResult(null)
            void load()
          }}
          disabled={busy}
          className={BUTTON}
        >
          {busy ? 'Scanning…' : 'Refresh'}
        </button>
      </div>
      {scanning && (
        <div className="flex items-center gap-2 mb-2">
          <p className="text-xs text-[#9ca3af]" data-testid="processes-waiting">
            {waitingText(waited)}
          </p>
          {cancelButton}
        </div>
      )}
      <p className="text-xs text-[#9ca3af] mb-4">
        Stray Claude Code, Codex and Gemini CLI processes, and the git, MCP servers and tools they started. They pile
        up when a scheduled job, hook, subagent or crashed session never cleans up after itself, and each one holds
        memory and CPU. Nothing is scanned in the background — only when you press Scan or Refresh.
      </p>

      {error && (
        <p role="alert" className="text-xs text-[#e06c75] mb-3" data-testid="processes-error">
          {error}
        </p>
      )}
      {/* After a failed scan, or one stopped at its 60 s ceiling. Refresh does the same; this sits where the eye is. */}
      {(error || scan?.cutShort) && (
        <button
          type="button"
          data-testid="processes-retry"
          disabled={busy}
          onClick={() => {
            setResult(null)
            void load()
          }}
          className={`${BUTTON} mb-3`}
        >
          Retry
        </button>
      )}
      {/* Always mounted, so a screen reader hears the verdict when it lands. */}
      <div role="status" aria-live="polite" data-testid="processes-status">
        {scan?.warnings.map((w) => (
          <p key={w} className="text-xs text-[#e5c07b] mb-3" data-testid="processes-warning">
            {w}
          </p>
        ))}
        {result && (
          <p className={`text-xs ${TONE_CLASS[result.tone]} mb-3`} data-testid="processes-result">
            {result.text}
          </p>
        )}
      </div>

      {scan && basic && (
        <>
          <p className="text-xs text-[#e5c07b] mb-3" data-testid="processes-basic-note">
            {BASIC_NOTE}
          </p>
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <span className="text-xs text-[#9ca3af]" data-testid="processes-summary">
              {scan.totalProcesses} processes scanned at {new Date(scan.scannedAt).toLocaleTimeString()}
            </span>
          </div>
          {basic.length === 0 ? (
            <p className="text-xs text-[#9ca3af]" data-testid="processes-basic-empty">
              None found: no Claude Code, Codex or Gemini CLI program is running in your Windows session.
            </p>
          ) : (
            <ul>
              {basic.map((p) => (
                <li
                  key={p.pid}
                  className="py-1 border-t border-[#2d2d2d] text-xs text-[#d4d4d4]"
                  data-testid={`processes-basic-row-${p.pid}`}
                >
                  {basicLine(p)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {scan && !basic && (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <button
              type="button"
              data-testid="processes-kill-selected"
              disabled={busy || incomplete || selectedRows.length === 0}
              onClick={(e) => ask('selected', e.currentTarget)}
              className={DANGER}
            >
              Kill selected ({selectedRows.length})
            </button>
            <button
              type="button"
              data-testid="processes-kill-stuck"
              disabled={busy || incomplete || stuckRows.length === 0}
              onClick={(e) => ask('stuck', e.currentTarget)}
              className={BUTTON}
            >
              Kill all stuck ({stuckRows.length})
            </button>
            <button
              type="button"
              data-testid="processes-kill-listed"
              disabled={busy || incomplete || rows.length === 0}
              onClick={(e) => ask('listed', e.currentTarget)}
              className={BUTTON}
            >
              Kill all listed ({rows.length})
            </button>
            {hiddenCount > 0 && (
              <label className="flex items-center gap-1 text-xs text-[#d4d4d4]">
                <input
                  type="checkbox"
                  data-testid="processes-show-all"
                  checked={showAll}
                  onChange={() => setShowAll((v) => !v)}
                />
                Show all stray processes ({hiddenCount} more)
              </label>
            )}
            <span className="text-xs text-[#9ca3af]" data-testid="processes-summary">
              {scan.totalProcesses} processes scanned at {new Date(scan.scannedAt).toLocaleTimeString()}
            </span>
          </div>

          {open && (
            <div
              className="mb-4 p-3 rounded border border-[#5a1d1d] bg-[#2a1616]"
              role="alertdialog"
              aria-label="Confirm kill"
              aria-describedby={`${questionId} ${warningId}`}
              data-testid="processes-confirm"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  closeConfirm()
                }
              }}
            >
              <p id={questionId} className="text-xs text-[#e0e0e0] mb-1">
                Kill {confirmRows.length} {oneRow ? 'process' : 'processes'}
                {confirmChildren > 0 &&
                  `, plus ${confirmChildren} child process${confirmChildren === 1 ? '' : 'es'} under ${oneRow ? 'it' : 'them'}`}
                ?
              </p>
              <p id={warningId} className="text-xs text-[#9ca3af] mb-2">
                Whatever {oneRow ? 'it was' : 'they were'} doing is lost. A git killed mid-write can leave a stale{' '}
                <code>.git/index.lock</code> — delete it if the next git command complains.{' '}
                {oneRow ? 'It is' : 'Each is'} checked again first and skipped if it has exited, is no longer listed
                {confirm === 'stuck' && ', is no longer stuck'}, or its pid now belongs to a different process;{' '}
                {oneRow ? 'otherwise it is' : 'the others are'} ended together with the child processes that the
                re-check finds under {oneRow ? 'it' : 'them'}.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  data-testid="processes-confirm-kill"
                  disabled={busy}
                  onClick={() => void kill(confirm as ConfirmMode, confirmRows)}
                  className={DANGER}
                >
                  Kill {confirmRows.length}
                </button>
                <button
                  type="button"
                  ref={cancelRef}
                  data-testid="processes-confirm-cancel"
                  onClick={closeConfirm}
                  className={BUTTON}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {rows.length === 0 ? (
            // An incomplete list proves nothing about what is missing from it; its warning says so.
            !incomplete && (
              <p className="text-xs text-[#98c379]" data-testid="processes-empty">
                No stray agent processes using significant memory or CPU.
              </p>
            )
          ) : (
            GROUPS.map((g) => {
              const members = rows.filter((p) => p.category === g.id)
              if (members.length === 0) return null
              const keys = members.map(processKey)
              const all = keys.every((k) => selected.has(k))
              const some = !all && keys.some((k) => selected.has(k))
              return (
                <div key={g.id} className="mb-5" data-testid={`processes-group-${g.id}`}>
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#e0e0e0]">
                    <input
                      type="checkbox"
                      ref={(el) => {
                        if (el) el.indeterminate = some
                      }}
                      data-testid={`processes-select-all-${g.id}`}
                      aria-label={`Select all ${g.title}`}
                      checked={all}
                      disabled={busy || incomplete}
                      onChange={() => toggle(keys, !all)}
                    />
                    {g.title} ({members.length})
                  </label>
                  <p className="text-xs text-[#9ca3af] mb-1 ml-5">{g.hint}</p>
                  <ul className="ml-5">
                    {members.map((p) => {
                      const k = processKey(p)
                      return (
                        // Keyed by pid: a POSIX start time shifts a little between scans, and a new
                        // key would remount the row and fold up a command line the user opened.
                        <ProcessRow
                          key={p.pid}
                          p={p}
                          platform={scan.platform}
                          checked={selected.has(k)}
                          disabled={busy || incomplete}
                          onToggle={() => toggle([k], !selected.has(k))}
                        />
                      )
                    })}
                  </ul>
                </div>
              )
            })
          )}
        </>
      )}
    </div>
  )
}
