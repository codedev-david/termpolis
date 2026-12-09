import { useEffect, useState, type DragEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTerminalStore } from '../../store/terminalStore'
import { TerminalTab } from './TerminalTab'
import { TERMINAL_DRAG_TYPE, dropTargetIndex, isTerminalDrag } from '../../lib/terminalOrder'
import { AddTerminalModal } from './AddTerminalModal'
import { WorkspaceList } from './WorkspaceList'
import { AIProfiles } from './AIProfiles'
import { SwarmDashboard } from '../SwarmDashboard/SwarmDashboard'
import { GitPanel } from '../GitPanel/GitPanel'
import { WorkflowSidebarSection } from '../Workflow/WorkflowSidebarSection'
import { WorkflowOverlayBody, type WorkflowOverlayView } from '../Workflow/WorkflowOverlayBody'
import { LumopolisSidebarEntry } from '../World/LumopolisSidebarEntry'
import { openLumopolis } from '../World/worldOpen'
import { getHomedir } from '../../lib/homedir'
import { resolveNewTerminalCwd } from '../../lib/newTerminalCwd'
import { v4 as uuid } from 'uuid'
import type { ShellInfo } from '../../types'
import { getTerminalDefaults } from '../../lib/terminalDefaults'

// Cold-boot retry budget for the workflow IPC. Main registers `workflow:list`
// and `workflow:watch-project` deep inside whenReady() — ~840 lines and several
// un-awaited async starts after createWindow() — so this sidebar can reach
// ipcRenderer before those handlers exist. Five attempts on a linear backoff
// span 1.5s, which covers the gap without making a healthy boot wait for it.
const WORKFLOW_IPC_RETRIES = 5
const WORKFLOW_IPC_RETRY_MS = 100

export function Sidebar() {
  // useShallow so the sidebar re-renders only when a field it actually reads changes — not on every
  // store write (conversations, notifications, cwd churn). Store actions are stable references, so
  // including them in the selection never causes an extra render.
  const {
    terminals, activeTerminalId, viewMode, showSettings, defaultShell,
    addTerminal, removeTerminal, updateTerminal, moveTerminal,
    setActiveTerminal, toggleViewMode, setShowSettings,
    sidebarCollapsed, setSidebarCollapsed, swarmActive, setWorkflows,
  } = useTerminalStore(useShallow(s => ({
    terminals: s.terminals, activeTerminalId: s.activeTerminalId, viewMode: s.viewMode,
    showSettings: s.showSettings, defaultShell: s.defaultShell,
    addTerminal: s.addTerminal, removeTerminal: s.removeTerminal, updateTerminal: s.updateTerminal,
    moveTerminal: s.moveTerminal,
    setActiveTerminal: s.setActiveTerminal, toggleViewMode: s.toggleViewMode, setShowSettings: s.setShowSettings,
    sidebarCollapsed: s.sidebarCollapsed, setSidebarCollapsed: s.setSidebarCollapsed, swarmActive: s.swarmActive,
    setWorkflows: s.setWorkflows,
  })))

  const [showAddModal, setShowAddModal] = useState(false)
  // The row a dragged terminal would land next to, and on which side; null when no drag is over the list.
  const [dropMark, setDropMark] = useState<{ id: string; after: boolean } | null>(null)
  // A pane header dragged over the list and then dropped elsewhere or cancelled (Esc) ends on no row
  // here: the drop line goes whenever any drag ends.
  useEffect(() => {
    if (!dropMark) return
    const clear = () => setDropMark(null)
    window.addEventListener('dragend', clear, true)
    window.addEventListener('drop', clear, true)
    return () => {
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('drop', clear, true)
    }
  }, [dropMark])
  const [showSwarm, setShowSwarm] = useState(false)
  const [showGit, setShowGit] = useState(false)
  // The workflow orchestrator overlay: null = closed, else authoring a new
  // workflow or opening an existing one by id. The Designer/Runner render
  // inside this frame (Tasks 13/14); the frame + open/close lives here.
  const [workflowView, setWorkflowView] = useState<WorkflowOverlayView | null>(null)
  // Bumped after a save so the sidebar list re-reads the persisted workflows.
  const [workflowNonce, setWorkflowNonce] = useState(0)
  const [homeCwd, setHomeCwd] = useState<string | null>(null)
  const [swarmCwd, setSwarmCwd] = useState<string | null>(null)
  const [terminalsCollapsed, setTerminalsCollapsed] = useState(false)
  const [availableShells, setAvailableShells] = useState<ShellInfo[]>([])

  useEffect(() => {
    window.termpolis.getAvailableShells().then(res => {
      if (res.success && res.data) setAvailableShells(res.data)
    })
  }, [])

  // Resolve the workflow project directory: the active terminal's cwd, else the
  // first terminal's, else the home directory. Workflows are stored per-project
  // under <cwd>/.termpolis/workflows, so the sidebar list + overlay are scoped
  // to whatever project the user is currently working in.
  useEffect(() => {
    getHomedir().then(setHomeCwd).catch(() => setHomeCwd('~'))
  }, [])
  const workflowCwd =
    terminals.find(t => t.id === activeTerminalId)?.cwd ?? terminals[0]?.cwd ?? homeCwd

  // Load the current project's saved workflows into the store so the sidebar
  // section lists them; re-runs when the project changes or after a save.
  //
  // Both calls RETRY on rejection, because "the handler isn't registered yet" is
  // a real state on a cold boot (see the budget above). Without the retry that
  // failure was permanent AND silent for the whole session: the list stayed
  // empty, watchWorkflowProject never armed the project's cron/git/file
  // triggers, and the uncaught rejection went to Sentry instead of to the user.
  // Only a REJECTION retries — an `err()` response is main answering, so it is
  // honoured as an answer rather than hammered.
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempt = 0

    const retry = () => {
      if (!alive || attempt >= WORKFLOW_IPC_RETRIES) return
      attempt += 1
      timer = setTimeout(load, attempt * WORKFLOW_IPC_RETRY_MS)
    }

    function load() {
      if (!alive) return
      // Register the project with main so its schedule/git/file triggers arm for
      // the directory the user is actually working in, not just the home store.
      // Re-armed on every attempt: the lost call is the one worth repeating.
      if (workflowCwd) window.termpolis.watchWorkflowProject?.(workflowCwd)?.catch?.(() => {})
      // Without a cwd the list still runs: global workflows are offered in every
      // project, so they must show before any terminal has resolved a directory.
      window.termpolis.listWorkflows(workflowCwd ?? '')
        .then(res => {
          if (alive && res.success && res.data) setWorkflows(res.data)
        })
        .catch(retry)
    }

    load()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [workflowCwd, workflowNonce, setWorkflows])

  const handleCreate = async (opts: { name: string; shellType: any; color: string; fontSize?: number; theme?: string; fontFamily?: string; cwd?: string }) => {
    const id = uuid()
    // This launch directory is the ONLY thing the git dot and the Changes rail ever see
    // (Windows cannot follow a `cd`), so pinning every new terminal to the home
    // directory left both permanently blank. See newTerminalCwd.ts.
    const activeCwd = terminals.find(t => t.id === activeTerminalId)?.cwd
    const cwd = resolveNewTerminalCwd(opts.cwd, activeCwd, await getHomedir())
    const res = await window.termpolis.createTerminal(id, opts.shellType, cwd)
    if (!res.success) { alert(`Failed to open terminal: ${res.error}`); return }
    const defaults = getTerminalDefaults()
    addTerminal({
      id,
      name: opts.name,
      color: opts.color,
      shellType: opts.shellType,
      cwd,
      fontSize: opts.fontSize ?? defaults.fontSize,
      theme: opts.theme ?? defaults.theme,
      fontFamily: opts.fontFamily ?? defaults.fontFamily,
    })
    setShowAddModal(false)
  }

  // The rows the list shows, in order: their index is the Alt+number each row carries.
  const visibleTerminals = terminals.filter(t => !t.hidden)

  // A terminal dropped below the last row goes to the bottom of the list: the list itself, and the space under it
  // to the end of the scroll region, take that drop (a row takes its own and stops it here).
  const dropAtEnd = {
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (!isTerminalDrag(e.dataTransfer)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const last = visibleTerminals[visibleTerminals.length - 1]
      // The same mark object while it stays put: dragover fires many times a second.
      if (last) setDropMark(m => (m?.id === last.id && m.after ? m : { id: last.id, after: true }))
    },
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropMark(null)
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      if (!isTerminalDrag(e.dataTransfer)) return
      e.preventDefault()
      const dragged = e.dataTransfer.getData(TERMINAL_DRAG_TYPE)
      if (dragged) moveTerminal(dragged, visibleTerminals.length - 1)
      setDropMark(null)
    },
  }

  const handleClose = (id: string) => {
    window.termpolis.killTerminal(id)
    removeTerminal(id)
  }

  if (sidebarCollapsed) {
    return (
      <aside className="w-10 shrink-0 flex flex-col items-center bg-[#252526] border-r border-[#3c3c3c] h-full py-2" style={{ transition: 'width 200ms ease' }}>
        <button
          onClick={() => setSidebarCollapsed(false)}
          className="text-[#9ca3af] hover:text-white px-2 py-3 rounded hover:bg-[#37373d]"
          title="Expand sidebar"
        ><i className="fa-solid fa-chevron-right text-lg"></i></button>
      </aside>
    )
  }

  return (
    <aside className="shrink-0 flex flex-col bg-[#252526] border-r border-[#3c3c3c] h-full" style={{ width: 240, transition: 'width 200ms ease' }}>
      <div className="flex items-center px-1.5 py-1.5 border-b border-[#3c3c3c] overflow-hidden">
        <button
          onClick={() => setShowSettings(!showSettings)}
          title="Settings"
          className={`px-2.5 py-2 rounded text-base text-[#999] hover:text-white hover:bg-[#37373d] ${showSettings ? 'bg-[#37373d] text-white' : ''}`}
        ><i className="fa-solid fa-gear"></i></button>
        <button
          onClick={() => {
            toggleViewMode()
            setShowSettings(false)
            if (!activeTerminalId && terminals.length > 0) {
              setActiveTerminal(terminals[0].id)
            }
          }}
          title={viewMode === 'tabs' ? 'Split View' : 'Tab View'}
          className="px-2.5 py-2 rounded text-base text-[#999] hover:text-white hover:bg-[#37373d]"
        ><i className={`fa-solid ${viewMode === 'tabs' ? 'fa-columns' : 'fa-bars'}`}></i></button>
        <button
          onClick={() => setShowGit(true)}
          title="Git Panel"
          className="px-2.5 py-2 rounded text-base text-[#999] hover:text-white hover:bg-[#37373d]"
        ><i className="fa-brands fa-git-alt"></i></button>
        <button
          onClick={async () => {
            const swarmActive = useTerminalStore.getState().swarmActive
            if (swarmActive) {
              setSwarmCwd(null)
              setShowSwarm(true)
            } else {
              const res = await window.termpolis.pickDirectory()
              if (res.success && res.data) {
                setSwarmCwd(res.data)
                setShowSwarm(true)
              }
            }
          }}
          title="Swarm Dashboard (Ctrl+Shift+S)"
          className={`relative px-2.5 py-2 rounded text-base hover:bg-[#37373d] transition-colors ${swarmActive ? 'text-[#22c55e] hover:text-[#4ade80]' : 'text-[#999] hover:text-white'}`}
        >
          <i className="fa-solid fa-network-wired"></i>
          {swarmActive && <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-[#22c55e] animate-pulse"></span>}
        </button>
        <button
          onClick={() => openLumopolis()}
          title="Lumopolis: Where AI Worlds Become Human Understanding (Ctrl+Shift+R)"
          aria-label="Open Lumopolis"
          data-testid="sidebar-open-world"
          className="px-2.5 py-2 rounded text-base text-[#999] hover:text-white hover:bg-[#37373d]"
        ><i className="fa-solid fa-earth-americas"></i></button>
        <div className="flex-1"></div>
        <button
          onClick={() => setSidebarCollapsed(true)}
          title="Collapse sidebar"
          className="px-2.5 py-2 rounded text-base text-[#999] hover:text-white hover:bg-[#37373d]"
        ><i className="fa-solid fa-chevron-left"></i></button>
      </div>
      {/* Everything between the toolbar and "+ Add Terminal" scrolls as ONE region. The terminal
          list used to be the only part that could shrink (flex-1 overflow-y-auto), so once the
          sections above it were taller than the window (a short window, a few workspaces, the
          Lumopolis hint) it shrank to 0px: the rows were still laid out, but clipped to nothing,
          so the Terminals header and the footer took every click aimed at a row. One scroll
          region keeps each row reachable at any height; min-h-0 lets it shrink below its content.
          A column whose sections never shrink (*:shrink-0), so the empty end under the rows can fill the rest. */}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col *:shrink-0" data-testid="sidebar-scroll">
        <LumopolisSidebarEntry />
        <div className="border-t border-[#3c3c3c]"></div>
        <AIProfiles availableShells={availableShells} />
        <div className="border-t border-[#3c3c3c]"></div>
        <WorkspaceList />
        <div className="border-t border-[#3c3c3c]"></div>
        <WorkflowSidebarSection
          onCreate={() => setWorkflowView({ mode: 'new' })}
          onOpen={(id, scope) => setWorkflowView({ mode: 'edit', id, scope })}
        />
        <div className="px-3 py-1.5 flex items-center justify-between">
          <button onClick={() => setTerminalsCollapsed(!terminalsCollapsed)} className="flex items-center gap-1.5 text-xs text-[#9ca3af] uppercase tracking-wider hover:text-[#d4d4d4]">
            <i className={`fa-solid fa-chevron-${terminalsCollapsed ? 'right' : 'down'} text-[9px]`}></i>
            Terminals
            <span className="text-[10px] normal-case tracking-normal">({visibleTerminals.length})</span>
          </button>
        </div>
        <div data-testid="sidebar-terminal-list" data-terminal-list {...dropAtEnd}>
          {!terminalsCollapsed && visibleTerminals.map((t, i) => (
            <TerminalTab
              key={t.id}
              terminal={t}
              index={i}
              count={visibleTerminals.length}
              isActive={t.id === activeTerminalId && !showSettings}
              onClick={() => setActiveTerminal(t.id)}
              onClose={() => handleClose(t.id)}
              onUpdate={patch => updateTerminal(t.id, patch)}
              onMove={to => moveTerminal(t.id, to)}
              dropMark={dropMark?.id === t.id ? (dropMark.after ? 'after' : 'before') : null}
              onDragOverRow={after => setDropMark(m => (m?.id === t.id && m.after === after ? m : { id: t.id, after }))}
              onDropRow={(dragged, after) => {
                const from = visibleTerminals.findIndex(x => x.id === dragged)
                if (from >= 0) moveTerminal(dragged, dropTargetIndex(from, i, after))
                setDropMark(null)
              }}
              onDragEndRow={() => setDropMark(null)}
            />
          ))}
        </div>
        {/* The space under the last row, to the bottom of the region: a drop there goes to the end of the list. */}
        <div className="flex-1" data-testid="sidebar-list-end" {...dropAtEnd}></div>
      </div>
      <div className="p-2 border-t border-[#3c3c3c]">
        <button
          onClick={() => setShowAddModal(true)}
          className="flex items-center gap-2 px-3 py-2 rounded text-sm hover:bg-[#37373d] text-[#22D3EE] w-full"
        >+ Add Terminal</button>
      </div>
      {showAddModal && (
        <AddTerminalModal
          shells={availableShells}
          nextIndex={terminals.length + 1}
          defaultShell={defaultShell}
          defaultCwd={terminals.find(t => t.id === activeTerminalId)?.cwd ?? ''}
          onCreate={handleCreate}
          onCancel={() => setShowAddModal(false)}
        />
      )}
      {showSwarm && <SwarmDashboard onClose={() => { setShowSwarm(false); setSwarmCwd(null) }} initialCwd={swarmCwd} />}
      {showGit && <GitPanel onClose={() => setShowGit(false)} />}
      {workflowView && (
        <div
          role="dialog"
          aria-label="Workflow"
          className="fixed inset-0 z-50 flex flex-col bg-[#1e1e1e]"
        >
          <div className="flex items-center justify-between px-4 py-2 border-b border-[#3c3c3c]">
            <span className="text-sm text-[#d4d4d4]">
              <i className="fa-solid fa-diagram-project text-[#22D3EE] mr-2"></i>
              {workflowView.mode === 'new' ? 'New Workflow' : 'Edit Workflow'}
            </span>
            <button
              onClick={() => setWorkflowView(null)}
              title="Close workflow"
              aria-label="Close workflow"
              className="px-2 py-1 rounded text-[#999] hover:text-white hover:bg-[#37373d]"
            ><i className="fa-solid fa-xmark"></i></button>
          </div>
          {/* Designer (Task 13) / Runner (Task 14) render inside this frame. */}
          <div className="flex-1 overflow-auto">
            <WorkflowOverlayBody
              view={workflowView}
              cwd={workflowCwd}
              onSaved={() => setWorkflowNonce(n => n + 1)}
            />
          </div>
        </div>
      )}
    </aside>
  )
}
