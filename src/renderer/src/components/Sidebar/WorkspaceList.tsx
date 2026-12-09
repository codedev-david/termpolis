import React, { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTerminalStore, buildPaneTree } from '../../store/terminalStore'
import { getHomedir } from '../../lib/homedir'
import { isClaudeCommand } from '../../lib/testAgents'
import { agentTargets, launchAgents } from '../../lib/agentLaunch'
import { launchAccountFor, launchTerminalArgs } from '../../lib/accountLaunch'
import { v4 as uuid } from 'uuid'

export function WorkspaceList() {
  // useShallow: this list stays mounted for the life of the sidebar, so a bare useTerminalStore()
  // re-rendered it on EVERY store write — including the ~twice-a-second cwd churn from each live
  // shell. Note terminalCount, not terminals: updateTerminal rebuilds that array on each of those
  // cwd writes, so selecting the array would keep re-rendering for a value this component only ever
  // reads as a length. Actions are stable references and never trigger a render.
  const {
    workspaces, terminalCount,
    addWorkspace, renameWorkspace, updateWorkspace, removeWorkspace, setLaunchingAgent,
  } = useTerminalStore(useShallow(s => ({
    workspaces: s.workspaces, terminalCount: s.terminals.length,
    addWorkspace: s.addWorkspace, renameWorkspace: s.renameWorkspace, updateWorkspace: s.updateWorkspace,
    removeWorkspace: s.removeWorkspace, setLaunchingAgent: s.setLaunchingAgent,
  })))
  const [saving, setSaving] = useState(false)
  const [wsName, setWsName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [showInfo, setShowInfo] = useState(false)
  const [collapsed, setCollapsed] = useState(false)

  const handleActivate = async (wsId: string) => {
    const ws = workspaces.find(w => w.id === wsId)
    if (!ws) return

    // Kill all existing terminals first
    const current = useTerminalStore.getState().terminals
    for (const t of current) {
      window.termpolis.killTerminal(t.id)
    }
    useTerminalStore.setState({ terminals: [], activeTerminalId: null })

    // Spawn workspace terminals (use saved cwd, fall back to home)
    const homedir = await getHomedir()
    const newTerminals = []
    for (const t of ws.terminals) {
      const id = uuid()
      const cwd = t.cwd || homedir
      // Gate the compression proxy on the workspace's persisted agentCommand — a saved Claude terminal
      // gets ANTHROPIC_BASE_URL so a manual `claude` in it is compressed too (matches session-restore).
      // The account the agent will launch on, first (launchAgents resolves the same one below): the proxy's
      // step-aside and the folder trust are that account's profile's, not the default profile's.
      const accountId = await launchAccountFor(t.agentCommand, t.agentAccountId)
      await window.termpolis.createTerminal(id, t.shellType as any, cwd, undefined, isClaudeCommand(t.agentCommand), ...launchTerminalArgs(accountId, t.agentCommand))
      // agentCommand has to be carried across: it is what makes this an AI terminal
      // rather than a bare shell, it is what gets re-launched below, and dropping it
      // here also lost it from the workspace on the next save. Its account too: the agent
      // launches on the account it ran on (main falls back to the preferred one if it is gone).
      newTerminals.push({
        id, name: t.name, color: t.color, shellType: t.shellType as any, cwd, fontSize: t.fontSize, theme: t.theme, fontFamily: t.fontFamily, agentCommand: t.agentCommand,
        ...(t.agentAccountId ? { agentAccountId: t.agentAccountId } : {}),
      })
    }
    useTerminalStore.setState({
      terminals: newTerminals,
      activeTerminalId: newTerminals[0]?.id ?? null,
      showSettings: false,
      // Split view's layout follows the new terminals; left alone it named the closed ones and
      // the split view stayed blank until it was toggled off and on.
      paneTree: useTerminalStore.getState().viewMode === 'split' ? buildPaneTree(newTerminals.map(t => t.id)) : null,
    })

    // A workspace records WHICH agent each terminal was running; restoring only the
    // shell left you at an empty prompt in the right repo. Now that loose terminals
    // are no longer restored at boot, this is the only path that brings agents back.
    const agents = agentTargets(newTerminals)
    if (agents.length > 0) {
      setLaunchingAgent(agents[0].name)
      launchAgents(agents, { onSettled: () => setLaunchingAgent(null) })
    }
  }

  const startRename = (e: React.MouseEvent, ws: { id: string; name: string }) => {
    e.stopPropagation()
    setEditingId(ws.id)
    setEditName(ws.name)
  }

  const commitRename = () => {
    if (editingId && editName.trim()) {
      renameWorkspace(editingId, editName.trim())
    }
    setEditingId(null)
  }

  return (
    <div className="border-b border-[#3c3c3c]">
      <div className="px-3 py-1.5 flex items-center justify-between">
        <button onClick={() => setCollapsed(!collapsed)} className="flex items-center gap-1.5 text-xs text-[#9ca3af] uppercase tracking-wider hover:text-[#d4d4d4]">
          <i className={`fa-solid fa-chevron-${collapsed ? 'right' : 'down'} text-[9px]`}></i>
          Workspaces
        </button>
        <button
          onClick={() => setShowInfo(true)}
          className="text-[#9ca3af] hover:text-[#22D3EE]"
          title="What are workspaces?"
        ><i className="fa-solid fa-circle-info text-xs"></i></button>
      </div>
      {showInfo && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 animate-fadeIn">
          <div className="bg-[#252526] rounded-lg p-6 w-96 shadow-xl flex flex-col gap-4 border border-[#3c3c3c]">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <i className="fa-solid fa-layer-group text-[#22D3EE]"></i>
                Workspaces
              </h2>
              <button
                onClick={() => setShowInfo(false)}
                className="text-[#9ca3af] hover:text-white text-lg px-1"
              >&times;</button>
            </div>
            <p className="text-sm text-[#d4d4d4] leading-relaxed">
              Workspaces let you <strong>save and restore groups of terminals</strong> with a single click.
              Think of them as snapshots of your terminal layout.
            </p>
            <div className="text-sm text-[#999] flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <i className="fa-solid fa-bookmark text-[#A5D6A7] mt-0.5"></i>
                <span><strong>Save</strong> — captures all your current terminals (names, shells, colors, themes) into a workspace.</span>
              </div>
              <div className="flex items-start gap-2">
                <i className="fa-solid fa-rotate-right text-[#22D3EE] mt-0.5"></i>
                <span><strong>Restore</strong> — click a workspace to close current terminals and reopen the saved set.</span>
              </div>
              <div className="flex items-start gap-2">
                <i className="fa-solid fa-arrows-rotate text-[#FFE082] mt-0.5"></i>
                <span><strong>Update</strong> — overwrite a workspace with your current terminal setup.</span>
              </div>
            </div>
            <p className="text-xs text-[#9ca3af]">
              Great for switching between projects — e.g. a "Frontend" workspace with
              Node + build terminals, and a "Backend" workspace with API + database terminals.
            </p>
            <button
              onClick={() => setShowInfo(false)}
              className="self-end px-4 py-1.5 text-sm rounded bg-[#0078d4] hover:bg-[#106ebe] text-white"
            >Got it</button>
          </div>
        </div>
      )}
      {!collapsed && workspaces.map(ws => (
        <div key={ws.id}>
          {editingId === ws.id ? (
            <div className="px-2 py-1 flex gap-1">
              <input
                autoFocus
                value={editName}
                onChange={e => setEditName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') commitRename()
                  if (e.key === 'Escape') setEditingId(null)
                }}
                onBlur={commitRename}
                className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-0.5 text-xs focus:outline-hidden flex-1 min-w-0"
              />
            </div>
          ) : (
            <div
              className="flex items-center gap-1.5 px-3 py-2 hover:bg-[#2a2d2e] group cursor-pointer"
              onClick={() => handleActivate(ws.id)}
            >
              <span className="flex-1 text-sm truncate">{ws.name}</span>
              <button
                onClick={e => { e.stopPropagation(); updateWorkspace(ws.id) }}
                className="opacity-0 group-hover:opacity-100 text-[#9ca3af] hover:text-[#22D3EE] text-sm px-1 py-0.5 rounded hover:bg-[#37373d]"
                aria-label={`Update ${ws.name}`}
                title="Update with current terminals"
              >↻</button>
              <button
                onClick={e => startRename(e, ws)}
                className="opacity-0 group-hover:opacity-100 text-[#9ca3af] hover:text-white text-sm px-1 py-0.5 rounded hover:bg-[#37373d]"
                aria-label={`Rename ${ws.name}`}
                title="Rename workspace"
              >✎</button>
              <button
                onClick={e => { e.stopPropagation(); removeWorkspace(ws.id) }}
                className="opacity-0 group-hover:opacity-100 text-[#9ca3af] hover:text-white text-sm px-1 py-0.5 rounded hover:bg-[#37373d]"
                aria-label={`Delete ${ws.name}`}
                title="Delete workspace"
              >✕</button>
            </div>
          )}
        </div>
      ))}
      {!collapsed && (
        saving ? (
          <div className="px-2 py-2 flex flex-col gap-1">
            <input
              autoFocus
              placeholder="Workspace name"
              value={wsName}
              onChange={e => setWsName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') { addWorkspace(wsName.trim() || 'Workspace'); setSaving(false) }
                if (e.key === 'Escape') setSaving(false)
              }}
              className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-xs focus:outline-hidden"
            />
            <div className="flex gap-1">
              <button onClick={() => setSaving(false)} className="text-xs px-2 py-0.5 rounded hover:bg-[#3c3c3c]">Cancel</button>
              <button onClick={() => { addWorkspace(wsName.trim() || 'Workspace'); setSaving(false) }} className="text-xs px-2 py-0.5 rounded bg-[#0078d4] text-white">Save</button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => { setSaving(true); setWsName('') }}
            disabled={terminalCount === 0}
            title={terminalCount === 0 ? 'Open a terminal first to save it as a workspace' : 'Save the current terminal layout as a reusable workspace'}
            className="w-full text-left text-sm text-[#9ca3af] hover:text-[#d4d4d4] hover:bg-[#37373d] px-3 py-2.5 rounded disabled:opacity-40"
          >+ Save Workspace</button>
        )
      )}
    </div>
  )
}
