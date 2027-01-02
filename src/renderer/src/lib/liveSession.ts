// A page loaded again (its process died, or "Reload app") goes on where the one before it stood. The terminals run in
// main and never stopped; which of them are whose, and the swarm watching them, was only ever in the page. So the page
// notes that with main as it changes, and the next one starts from the last note (src/main/liveSession.ts).

import { useTerminalStore } from '../store/terminalStore'
import { conductorSnapshot, onConductorLaunched, resumeConductor, stopConductor } from './conductorManager'
import { startBridgeForAgent } from './swarmBridgeManager'
import { getTerminalDefaults } from './terminalDefaults'
import type { LiveSession, McpTerminal, ShellType, TerminalSession } from '../types'

const TERMINAL_COLORS = ['#22D3EE', '#81C784', '#FFB74D', '#E57373', '#BA68C8', '#4DB6AC', '#FF8A65']

/** Claude Code has Termpolis's own tools; the other agents are watched through a bridge. */
const needsBridge = (agentName: string): boolean => !/claude/i.test(agentName)

/** Tells main what this page holds, now and on each change, until the returned stop is called. Start it only once the
 *  session has been restored: an empty page's note would replace the one it is about to be given. */
export function noteLiveSession(): () => void {
  let stopped = false
  let due = false
  // One note for all that changes in the same step.
  const note = (): void => {
    if (due) return
    due = true
    queueMicrotask(() => {
      due = false
      if (stopped) return
      const { terminals, swarmActive, swarmAgents, swarmCompletionSummary } = useTerminalStore.getState()
      window.termpolis?.noteLiveSession?.({ terminals, swarmActive, swarmAgents, swarmCompletionSummary, conductor: conductorSnapshot() })
    })
  }
  const offStore = useTerminalStore.subscribe((s, prev) => {
    // The notification is not noted, but every way a swarm ends sets one.
    if (s.terminals !== prev.terminals || s.swarmActive !== prev.swarmActive || s.swarmAgents !== prev.swarmAgents
      || s.swarmCompletionSummary !== prev.swarmCompletionSummary || s.swarmNotification !== prev.swarmNotification) note()
  })
  const offConductor = onConductorLaunched(note)
  note()
  return () => {
    stopped = true
    offStore()
    offConductor()
  }
}

/** The terminals to open with, from what session:load gave, and the one to show. */
export function restoreTerminals(saved: TerminalSession[]): { terminals: TerminalSession[]; activeTerminalId: string | null } {
  const ids = new Set(saved.map((t) => t.id))
  const terminals = [
    // A launch the last page had not typed yet never will be: the terminal is a plain shell.
    ...saved.map((t) => (t.agentLaunchPending ? { ...t, agentLaunchPending: false, agentLaunchFailed: true } : t)),
    // One an agent opened while the session was being read is here already.
    ...useTerminalStore.getState().terminals.filter((t) => !ids.has(t.id)),
  ]
  return { terminals, activeTerminalId: terminals.find((t) => !t.hidden)?.id ?? null }
}

/** Brings back what goes with the terminals, which must be in the store: the swarm, its bridges and its conductor. */
export function resumeLiveSession({ page, created }: LiveSession): void {
  const store = useTerminalStore.getState()
  if (page) {
    const here = new Set(store.terminals.map((t) => t.id))
    const agents = page.swarmAgents.filter((a) => here.has(a.terminalId))
    const known = new Set(agents.map((a) => a.terminalId))
    store.setSwarmAgents([...agents, ...store.swarmAgents.filter((a) => !known.has(a.terminalId))])
    store.setSwarmActive(page.swarmActive)
    store.setSwarmCompletionSummary(page.swarmCompletionSummary)
    for (const a of agents) if (needsBridge(a.agentName)) startBridgeForAgent(a.terminalId, a.agentName)
  }
  for (const terminal of created) addMcpTerminal(terminal)
  // Adding one made it the active terminal, hidden or not.
  if (created.length > 0) useTerminalStore.setState(restoreTerminals(useTerminalStore.getState().terminals))
  if (page?.conductor) resumeConductor(page.conductor)
  else if (page?.swarmActive || store.terminals.some((t) => t.isConductor)) {
    // Its launch was a row of steps in the page that is gone: nothing can carry on from the middle of them.
    stopConductor()
    store.setSwarmActive(false)
    store.setSwarmNotification({ message: 'The window was loaded again while the swarm was starting, so the swarm was stopped. Please start it again.', type: 'error' })
  }
}

/** Adds a terminal an agent or a paired phone opened, unless it is here already. */
export function addMcpTerminal(data: McpTerminal): void {
  const store = useTerminalStore.getState()
  if (store.terminals.some((t) => t.id === data.id)) return
  const terminal = {
    id: data.id,
    name: data.name,
    color: TERMINAL_COLORS[store.terminals.length % TERMINAL_COLORS.length],
    shellType: data.shell as ShellType,
    cwd: data.cwd,
    ...getTerminalDefaults(),
  }
  if (data.remote) {
    // A paired phone opened this one for the user, so it is theirs like any other: in the
    // sidebar, in the saved session that the phone's list is read from, and an AI terminal
    // when the phone launched an agent in it. As a hidden swarm worker it was in neither
    // place, and vanished from the phone the moment the user left it.
    store.addTerminal({ ...terminal, ...(data.agentCommand ? { agentCommand: data.agentCommand } : {}), ...(data.agentAccountId ? { agentAccountId: data.agentAccountId } : {}) })
    return
  }
  store.addTerminal({ ...terminal, isSwarm: true, hidden: true })

  // Extract agent name and role from terminal name (e.g. "Claude (Build UI)" → agent: "Claude", role: "Build UI")
  const nameMatch = data.name.match(/^(.+?)\s*\((.+)\)$/)
  const agentName = nameMatch ? nameMatch[1].trim() : data.name
  const role = nameMatch ? nameMatch[2].trim() : 'Agent'
  // Add to swarmAgents list so the dashboard shows them
  store.setSwarmAgents([...useTerminalStore.getState().swarmAgents, { terminalId: data.id, agentName, role, status: 'starting' }])
  if (needsBridge(agentName)) startBridgeForAgent(data.id, agentName)
}
