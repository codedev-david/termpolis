import React, { useState, useEffect, useRef } from 'react'
import { useTerminalStore } from '../../store/terminalStore'
import { v4 as uuid } from 'uuid'
import { InstallHint } from '../InstallHint/InstallHint'
import type { AIProfile, ShellInfo, ShellType } from '../../types'
import { DEFAULT_AI_PROFILES, agentShellType, launchAgentProfile } from '../../lib/aiProfiles'
import { CLAUDE_MODEL_OPTIONS } from '../../lib/modelBroker'
import { AUTO_MODEL, getAgentModelDefaults } from '../../lib/agentModelDefaults'
import { TASK_ARG_MAX } from '../../../../shared/taskRouter'
import { AGENT_COLOR, agentOfCommand } from '../../lib/accountsView'
import { isAccountLimited, untilText } from '../../../../shared/accountLimits'
import { signInNeeded } from '../../lib/accountMenu'

interface AddProfileModalProps {
  availableShells: ShellInfo[]
  onSave: (profile: AIProfile) => void
  onCancel: () => void
}

function AddProfileModal({ availableShells, onSave, onCancel }: AddProfileModalProps) {
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  // The shells offered are the ones this machine actually has — the same probe
  // that feeds the New Terminal dialog — not a fixed list of five. Offering an
  // uninstalled shell was a lie the launch then quietly corrected: a profile
  // saved as 'zsh' on Windows never ran in zsh, it fell through
  // resolveShellType() into Git Bash without ever saying so.
  const [shell, setShell] = useState<ShellType | ''>('')
  const [color, setColor] = useState('#22D3EE')
  const [model, setModel] = useState('')
  // Detection is async, so the modal can open before the list lands. Resolving
  // the displayed value the same way a launch resolves it keeps the control
  // from showing a shell it does not offer, without an effect to sync state. A new profile starts on the built-in agents' shell
  // (zsh on macOS, HOLD-C R8 HC-9), shown in the control, which the user can change.
  const effectiveShell: ShellType =
    shell && availableShells.some(s => s.type === shell)
      ? shell
      : agentShellType(availableShells)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !command.trim()) return
    onSave({
      id: uuid(),
      name: name.trim(),
      icon: 'fa-solid fa-terminal',
      command: command.trim(),
      shell: effectiveShell,
      color,
      ...(model && { model }),
    })
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 animate-fadeIn" onClick={onCancel}>
      <form
        className="bg-[#2d2d2d] rounded-lg p-5 w-80 flex flex-col gap-3 border border-[#3c3c3c]"
        onClick={e => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <h3 className="text-sm font-semibold text-[#d4d4d4]">Add AI Profile</h3>
        <input
          className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-3 py-1.5 text-sm text-[#d4d4d4] outline-hidden focus:border-[#22D3EE]"
          placeholder="Name (e.g. My Agent)"
          value={name}
          onChange={e => setName(e.target.value)}
          autoFocus
        />
        <input
          className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-3 py-1.5 text-sm text-[#d4d4d4] outline-hidden focus:border-[#22D3EE]"
          placeholder="Command (e.g. claude --model opus)"
          value={command}
          onChange={e => setCommand(e.target.value)}
        />
        <select
          className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-3 py-1.5 text-sm text-[#d4d4d4] outline-hidden focus:border-[#22D3EE]"
          value={effectiveShell}
          onChange={e => setShell(e.target.value as ShellType)}
          title="Shells detected on this machine"
          data-testid="profile-shell-select"
        >
          {availableShells.length === 0 ? (
            <option value={effectiveShell}>Detecting shells…</option>
          ) : (
            availableShells.map(s => <option key={s.type} value={s.type}>{s.label}</option>)
          )}
        </select>
        <select
          className="bg-[#1e1e1e] border border-[#3c3c3c] rounded px-3 py-1.5 text-sm text-[#d4d4d4] outline-hidden focus:border-[#22D3EE]"
          value={model}
          onChange={e => setModel(e.target.value)}
          title="Claude model for this profile (appended as --model on launch). Cheaper models save tokens."
          data-testid="profile-model-select"
        >
          <option value="">Model: default (Claude only)</option>
          {CLAUDE_MODEL_OPTIONS.map(m => (
            <option key={m.alias} value={m.alias}>
              {m.label}{m.note ? ` — ${m.note}` : m.savingsPct > 0 ? ` — ${m.savingsPct}% cheaper` : ''}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-2">
          <label className="text-xs text-[#9ca3af]">Color</label>
          <input type="color" value={color} onChange={e => setColor(e.target.value)} className="w-8 h-6 border-0 bg-transparent cursor-pointer" />
        </div>
        <div className="flex gap-2 justify-end mt-1">
          <button type="button" onClick={onCancel} className="px-3 py-1.5 text-sm rounded hover:bg-[#37373d] text-[#9ca3af]">Cancel</button>
          <button type="submit" className="px-3 py-1.5 text-sm rounded bg-[#22D3EE] text-[#1e1e1e] font-medium hover:bg-[#06b6d4]">Add</button>
        </div>
      </form>
    </div>
  )
}

interface AIProfilesProps {
  availableShells: ShellInfo[]
}

export function AIProfiles({ availableShells }: AIProfilesProps) {
  const { aiProfiles, addAIProfile, removeAIProfile, addTerminal, setLaunchingAgent, accountsView } = useTerminalStore()
  const [showAddModal, setShowAddModal] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [installedAgents, setInstalledAgents] = useState<Record<string, boolean>>({})
  const [detectingAgents, setDetectingAgents] = useState(true)
  const [installHint, setInstallHint] = useState<{ id: string; name: string } | null>(null)
  /** The profile whose Launch on ▸ menu (right-click) is open. */
  const [launchOn, setLaunchOn] = useState<string | null>(null)
  // The Launch on ▸ list's items and the button that opened it, for the keyboard: the first account takes
  // the focus when the list opens, the arrows go round it, and Esc gives the focus back.
  const launchItems = useRef<Array<HTMLButtonElement | null>>([])
  const launchOpeners = useRef<Record<string, HTMLButtonElement | null>>({})
  useEffect(() => {
    if (launchOn !== null) launchItems.current[0]?.focus()
  }, [launchOn])

  useEffect(() => {
    window.termpolis.detectAgents().then(res => {
      if (res.success && res.data) setInstalledAgents(res.data)
      setDetectingAgents(false)
    }).catch(() => setDetectingAgents(false))
  }, [])

  /** An agent marked not installed is asked about again before "Install …" is shown: the startup answer can
   *  be wrong (1.64.6: a held `where` said Claude Code was missing), and installing it since counts too. */
  const whenInstalled = (profile: AIProfile, go: () => void): void => {
    if (!(!detectingAgents && installedAgents[profile.id] === false)) return go()
    void window.termpolis.detectAgents().then((res) => {
      if (res.success && res.data) setInstalledAgents(res.data)
      if (res.success && res.data && res.data[profile.id] !== false) return go()
      setInstallHint({ id: profile.id, name: profile.name })
    }).catch(() => setInstallHint({ id: profile.id, name: profile.name }))
  }

  const allProfiles = [...DEFAULT_AI_PROFILES, ...aiProfiles]

  // v1.55.0 Auto: an optional task, shown while the Claude default is Auto. A Claude launch takes it
  // (it picks the model and effort, then becomes the first prompt) and empties the box.
  const [task, setTask] = useState('')
  const autoOn = getAgentModelDefaults().claude === AUTO_MODEL
  const isClaudeProfile = (profile: AIProfile): boolean => agentOfCommand(profile.command) === 'claude'

  const handleLaunch = (profile: AIProfile, accountId?: string) => {
    const withTask = autoOn && isClaudeProfile(profile) && task.trim() !== ''
    if (withTask) setTask('')
    return launchAgentProfile(profile, {
      availableShells, addTerminal, setLaunchingAgent,
      ...(accountId ? { accountId } : {}),
      ...(withTask ? { task: task.trim() } : {}),
    })
  }

  /** The accounts a profile's agent has: Launch on ▸ lists them once there are two. */
  const accountsFor = (profile: AIProfile) => {
    const agent = agentOfCommand(profile.command)
    return agent && accountsView ? accountsView.accounts.filter((r) => r.agent === agent) : []
  }

  const handleAddProfile = (profile: AIProfile) => {
    addAIProfile(profile)
    setShowAddModal(false)
  }

  return (
    <>
      <div className="flex items-center justify-between px-3 py-1.5">
        <button
          className="flex items-center gap-1 text-xs text-[#9ca3af] uppercase tracking-wider hover:text-[#d4d4d4]"
          onClick={() => setCollapsed(!collapsed)}
        >
          <i className={`fa-solid fa-chevron-${collapsed ? 'right' : 'down'} text-[9px]`}></i>
          AI Agents
        </button>
        <button
          className="text-[#9ca3af] hover:text-[#22D3EE] text-xs px-1"
          onClick={() => setShowAddModal(true)}
          title="Add custom AI profile"
        >
          <i className="fa-solid fa-plus"></i>
        </button>
      </div>
      {!collapsed && (
        <div className="px-2 pb-1 flex flex-col gap-0.5">
          {autoOn && (
            <input
              type="text"
              data-testid="ai-task-input"
              aria-label="What's the task? (optional)"
              placeholder="What's the task? (optional)"
              title="Auto picks Claude's model and effort from this, and starts the session on it. Enter launches Claude."
              value={task}
              maxLength={TASK_ARG_MAX}
              onChange={(e) => setTask(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || !task.trim()) return
                const claude = allProfiles.find((p) => p.id === 'claude') ?? allProfiles.find(isClaudeProfile)
                if (!claude) return
                e.preventDefault()
                void handleLaunch(claude)
              }}
              className="mx-1 mb-1 bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 text-xs text-[#d4d4d4] placeholder:text-[#6b7280] focus:outline-hidden focus:border-[#22D3EE]"
            />
          )}
          {allProfiles.map(profile => {
            const isCustom = aiProfiles.some(p => p.id === profile.id)
            const accounts = accountsFor(profile)
            return (
              <div
                key={profile.id}
                className="group flex flex-col"
                onContextMenu={(e) => {
                  // Launch on ▸ <account>, once the agent has more than one.
                  if (accounts.length < 2) return
                  e.preventDefault()
                  setLaunchOn(launchOn === profile.id ? null : profile.id)
                }}
              >
                <div className="flex items-center">
                  <button
                    className="flex items-center gap-2 px-2 py-1.5 rounded text-xs hover:bg-[#37373d] flex-1 text-left"
                    onClick={() => whenInstalled(profile, () => handleLaunch(profile))}
                    title={`Launch ${profile.name}: ${profile.command}`}
                  >
                    {profile.iconImage ? (
                      <img src={profile.iconImage} alt={profile.name} style={{ height: '14px', width: 'auto', objectFit: 'contain' }} />
                    ) : (
                      <i className={profile.icon} style={{ color: profile.color, fontSize: '11px', width: '14px', textAlign: 'center' }}></i>
                    )}
                    <span className="text-[#d4d4d4] truncate">{profile.name}</span>
                  </button>
                  {!detectingAgents && (
                    installedAgents[profile.id] === false ? (
                      <button
                        className="text-[#E57373] hover:text-red-300 text-[10px] px-1 shrink-0"
                        onClick={(e) => {
                          e.stopPropagation()
                          whenInstalled(profile, () => handleLaunch(profile))
                        }}
                        title={`${profile.name} not installed — click for setup instructions`}
                      >
                        <i className="fa-solid fa-circle-xmark"></i>
                      </button>
                    ) : (
                      <span className="text-green-400 text-[10px] px-1 shrink-0" title={`${profile.name} installed`}>
                        <i className="fa-solid fa-circle-check"></i>
                      </span>
                    )
                  )}
                  {accounts.length > 1 && (
                    <button
                      className="text-[#9ca3af] hover:text-[#d4d4d4] text-[10px] px-1 shrink-0"
                      aria-label={`Launch ${profile.name} on an account`}
                      aria-haspopup="menu"
                      aria-expanded={launchOn === profile.id}
                      title={`Launch ${profile.name} on one of its accounts`}
                      data-testid="launch-on-open"
                      ref={(el) => { launchOpeners.current[profile.id] = el }}
                      onClick={() => setLaunchOn(launchOn === profile.id ? null : profile.id)}
                    >
                      <i className="fa-solid fa-caret-down" aria-hidden="true"></i>
                    </button>
                  )}
                  {isCustom && (
                    <button
                      className="text-[#9ca3af] hover:text-red-400 text-[10px] px-1 opacity-0 group-hover:opacity-100"
                      onClick={() => removeAIProfile(profile.id)}
                      title="Remove profile"
                    >
                      <i className="fa-solid fa-xmark"></i>
                    </button>
                  )}
                </div>
                {launchOn === profile.id && accounts.length > 1 && (
                  <div
                    className="ml-6 mb-1 flex flex-col"
                    data-testid="launch-on-menu"
                    role="menu"
                    aria-label={`Launch ${profile.name} on`}
                    onKeyDown={(e) => {
                      const items = launchItems.current.filter((x): x is HTMLButtonElement => !!x)
                      const at = items.indexOf(document.activeElement as HTMLButtonElement)
                      const go = (i: number): void => { e.preventDefault(); items[(i + items.length) % items.length]?.focus() }
                      if (e.key === 'ArrowDown') go(at + 1)
                      else if (e.key === 'ArrowUp') go(at < 0 ? items.length - 1 : at - 1)
                      else if (e.key === 'Home') go(0)
                      else if (e.key === 'End') go(items.length - 1)
                      else if (e.key === 'Escape') {
                        e.preventDefault()
                        setLaunchOn(null)
                        launchOpeners.current[profile.id]?.focus()
                      }
                    }}
                  >
                    <span className="text-[10px] text-[#9ca3af] px-2">Launch on</span>
                    {accounts.map((r, k) => (
                      <button
                        key={r.id}
                        role="menuitem"
                        ref={(el) => { launchItems.current[k] = el }}
                        data-testid="launch-on-account"
                        className="flex items-center gap-2 px-2 py-1 rounded text-xs text-[#d4d4d4] hover:bg-[#37373d] text-left"
                        onClick={() => {
                          setLaunchOn(null)
                          whenInstalled(profile, () => {
                            // Expired, or its profile holds another account's login: sign in first, then launch on it.
                            if (signInNeeded(r)) {
                              useTerminalStore.getState().openSignInSheet(r.id, () => handleLaunch(profile, r.id), { doneLabel: `Launch ${profile.name} on ${r.label}` })
                              return
                            }
                            handleLaunch(profile, r.id)
                          })
                        }}
                      >
                        <span className="inline-block w-2 h-2 rounded-full" style={{ backgroundColor: r.color ?? AGENT_COLOR[r.agent] }} />
                        {r.label}
                        {signInNeeded(r) && (
                          <span className="text-[10px] text-[#E57373]" data-testid="launch-on-sign-in">
                            {signInNeeded(r)} · sign in
                          </span>
                        )}
                        {!signInNeeded(r) && isAccountLimited(r, Date.now()) && (
                          <span className="text-[10px] text-[#e5c07b]" data-testid="launch-on-limited">
                            out of usage{r.limit && untilText(r.limit.resetsAt, Date.now()) ? ` ${untilText(r.limit.resetsAt, Date.now())}` : ''}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
      {showAddModal && <AddProfileModal availableShells={availableShells} onSave={handleAddProfile} onCancel={() => setShowAddModal(false)} />}
      {installHint && <InstallHint agentId={installHint.id} agentName={installHint.name} onClose={() => setInstallHint(null)} />}
    </>
  )
}
