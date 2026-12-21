// HOLD-C R8 (the lead's ruling and copy of 2026-11-30): a launch whose shell was not ready at its prompt within main's 10 s cap
// types nothing (launchStall.ts). This card, at the top of that terminal's pane like the usage-limit card, says so and offers
// Try again, which asks main again and types only once the shell is ready, and Dismiss, which leaves the plain shell. It is
// announced as a status and never takes the focus; a focus it held when it goes is handed back to the terminal.
// 2.0 rc.10: while the launch still asks main again by itself (launchStall.ts LAUNCH_PATIENCE_MS) the card says the agent is starting,
// with Cancel, which ends the launch as Dismiss does.
import { useEffect, useRef } from 'react'
import { dismissLaunch, retryLaunch, useLaunchStalls } from '../../lib/launchStall'
import { focusTerminal } from '../../lib/accountMenu'
import { SMALL_BUTTON, SMALL_PRIMARY, SPINNER, STOP_CARD } from '../Accounts/ui'

export function LaunchStallCard({ terminalId }: { terminalId: string }) {
  const stall = useLaunchStalls((s) => s.stalls[terminalId])
  if (!stall) return null
  return <Card terminalId={terminalId} agent={stall.agent} waiting={stall.waiting} starting={stall.starting === true} />
}

function Card({ terminalId, agent, waiting, starting }: { terminalId: string; agent: string; waiting: boolean; starting: boolean }) {
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = card.current
    return () => {
      const at = document.activeElement
      if (!at || at === document.body || el?.contains(at)) focusTerminal(terminalId)
    }
  }, [terminalId])
  return (
    <div className="absolute top-10 left-1/2 -translate-x-1/2 z-10 w-[min(560px,92%)]" data-testid="launch-stall">
      <div ref={card} role="status" className={STOP_CARD}>
        {starting ? (
          <>
            <p className="font-medium text-[#e5c07b]">Starting {agent}…</p>
            <p>This terminal&apos;s shell is slow to get ready, so Termpolis is waiting before it types the command.</p>
          </>
        ) : (
          <>
            <p className="font-medium text-[#e5c07b]">{agent} didn&apos;t start</p>
            <p>This terminal&apos;s shell wasn&apos;t ready in time, so Termpolis didn&apos;t type anything into it.</p>
          </>
        )}
        {waiting && (
          <p className="text-[#9ca3af]" data-testid="launch-stall-waiting">
            <i className={SPINNER} aria-hidden="true" /> Waiting for the shell…
          </p>
        )}
        <div className="flex gap-2">
          {starting ? (
            <button type="button" className={SMALL_BUTTON} onClick={() => dismissLaunch(terminalId)}>Cancel</button>
          ) : (
            <>
              <button type="button" className={SMALL_PRIMARY} disabled={waiting} onClick={() => retryLaunch(terminalId)}>Try again</button>
              <button type="button" className={SMALL_BUTTON} onClick={() => dismissLaunch(terminalId)}>Dismiss</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
