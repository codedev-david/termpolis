import { useTerminalStore } from '../store/terminalStore'

/**
 * Whether the "Swarm complete" dialog shows for the completion summary in the store.
 *
 * Closing the dialog (Dismiss, View Dashboard, Review Changes) hides it for this summary only.
 * It used to clear the summary itself, and the dashboard's Review tab is built from that
 * summary, so the review could not be reached once the dialog was gone. The summary now stays
 * until the next swarm starts, and the next completion shows the dialog again. It carries that it
 * was closed, so that a page loaded again does not show it once more (liveSession.ts).
 */
export function useSwarmCompleteDialog(): { open: boolean; hide: () => void } {
  const open = useTerminalStore((s) => s.swarmCompletionSummary !== null && !s.swarmCompletionSummary.closed)
  return { open, hide }
}

function hide(): void {
  const { swarmCompletionSummary, setSwarmCompletionSummary } = useTerminalStore.getState()
  if (swarmCompletionSummary) setSwarmCompletionSummary({ ...swarmCompletionSummary, closed: true })
}
