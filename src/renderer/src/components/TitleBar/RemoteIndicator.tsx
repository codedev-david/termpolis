import React, { useEffect, useState } from 'react'
import type { LinkedStatusView, RemoteStatusView } from '../../types'
import { requestSettingsTab, type SettingsTab } from '../../lib/settingsNav'
import { useTerminalStore } from '../../store/terminalStore'

/** One kind of paired thing, as the title bar shows it. */
export interface PeerKind {
  /** How many are paired or linked. Zero hides the icon. */
  paired: number
  /** How many are reachable right now. Any makes the icon green. */
  online: number
}

const NONE: PeerKind = { paired: 0, online: 0 }

/** Phones and browsers from the Remote bridge. A device from before browsers
 *  existed has no platform and is a phone. */
export function remoteKinds(status: RemoteStatusView): { phones: PeerKind; browsers: PeerKind } {
  const count = (web: boolean): PeerKind => {
    const list = status.devices.filter((d) => (d.platform === 'web') === web)
    return { paired: list.length, online: list.filter((d) => d.attached).length }
  }
  return { phones: count(false), browsers: count(true) }
}

/** Computers from Linked machines. */
export function linkedKind(status: LinkedStatusView): PeerKind {
  return { paired: status.machines.length, online: status.machines.filter((m) => m.online).length }
}

/** Reads one status API and keeps the latest answer. The title bar renders in
 *  tests and tools that never load a preload namespace: absent means nothing is
 *  paired, which is what rendering nothing already says. */
function useStatus<T>(
  api: { status(): Promise<{ success: true; data: T } | { success: false; error: string }>; onStatus(cb: (s: T) => void): () => void } | undefined,
): T | null {
  const [status, setStatus] = useState<T | null>(null)
  useEffect(() => {
    if (!api) return
    let live = true
    void api.status().then((res) => {
      if (live && res.success) setStatus(res.data)
    })
    const off = api.onStatus((next) => setStatus(next))
    return () => {
      live = false
      off()
    }
  }, [api])
  return status
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/**
 * What is paired with this computer, in the title bar: a phone, a browser and a
 * computer icon, each shown only when at least one of that kind is paired or
 * linked, green while one is connected and grey while none is. Nothing paired
 * shows nothing.
 *
 * Its own component rather than lines in `TitleBar`, which is excluded from the
 * coverage gate as chrome with no logic. This has logic -- subscriptions, counts,
 * and a jump into Settings -- and belongs where the gate can see it.
 *
 * A connected kind also shows how many are connected: something green appearing
 * in the title bar is what makes "someone is attached to this machine right now"
 * hard to miss.
 */
export function RemoteIndicator(): JSX.Element | null {
  const showSettings = useTerminalStore((s) => s.showSettings)
  const setShowSettings = useTerminalStore((s) => s.setShowSettings)
  const remote = useStatus<RemoteStatusView>(window.remote)
  const linked = useStatus<LinkedStatusView>(window.linked)

  const { phones, browsers } = remote ? remoteKinds(remote) : { phones: NONE, browsers: NONE }
  const computers = linked ? linkedKind(linked) : NONE

  const open = (tab: SettingsTab): void => {
    requestSettingsTab(tab, showSettings)
    setShowSettings(true)
  }

  const icon = (
    id: string,
    kind: PeerKind,
    faIcon: string,
    names: [string, string],
    tab: SettingsTab,
    settingsName: string,
  ): JSX.Element | null => {
    if (kind.paired === 0) return null
    const label =
      kind.online > 0
        ? `${plural(kind.online, names[0], names[1])} connected`
        : `${plural(kind.paired, names[0], names[1])} paired, none connected`
    return (
      <button
        data-testid={`remote-indicator-${id}`}
        data-online={kind.online > 0 ? 'true' : 'false'}
        onClick={() => open(tab)}
        title={`${label} - open ${settingsName} settings`}
        aria-label={label}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] hover:bg-[#333] transition-colors ${
          kind.online > 0 ? 'text-[#7ee2a3]' : 'text-[#6b7280]'
        }`}
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <i className={`fa-solid ${faIcon} text-[12px]`} aria-hidden="true"></i>
        {kind.online > 0 && <span data-testid={`remote-indicator-${id}-count`}>{kind.online}</span>}
      </button>
    )
  }

  const shown = [
    icon('phone', phones, 'fa-mobile-screen', ['phone', 'phones'], 'remote', 'Remote'),
    icon('browser', browsers, 'fa-globe', ['browser', 'browsers'], 'remote', 'Remote'),
    icon('computer', computers, 'fa-desktop', ['linked computer', 'linked computers'], 'linked', 'Linked machines'),
  ].filter((el) => el !== null)
  if (shown.length === 0) return null
  return (
    <div data-testid="remote-indicator" className="flex items-center">
      {shown.map((el, i) => (
        <React.Fragment key={i}>{el}</React.Fragment>
      ))}
    </div>
  )
}
