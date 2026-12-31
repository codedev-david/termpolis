// The Cloud popup: off, what it does and every command it may run; on, where it looks, Refresh, and what it read, worst first.
import { useEffect, useState } from 'react'
import { CLOUD_STATUS_TEXT, MAX_CLOUD_GROUPS, cloudRows, whenText, type CloudProblem, type CloudRow, type CloudStatus } from '../../../../shared/world/cloud'
import type { WorldDoc } from '../../../../shared/world/types'
import type { WorldCloud } from './useWorldCloud'

const button = 'text-xs px-2 py-1 rounded border border-[#3c3c3c] text-[#cccccc] hover:bg-[#37373d] disabled:opacity-50 disabled:hover:bg-transparent'
const main = 'text-xs px-2 py-1 rounded bg-[#0e639c] text-white hover:bg-[#1177bb] disabled:opacity-50 disabled:hover:bg-[#0e639c]'
const muted = 'text-[#9ca3af]'
const STATUS_CLS: Record<CloudStatus, string> = {
  down: 'bg-[#7f1d1d] text-[#fecaca]', failing: 'bg-[#7c2d12] text-[#fed7aa]', slow: 'bg-[#451a03] text-[#fbbf24]',
  up: 'bg-[#14532d] text-[#4ade80]', stopped: 'bg-[#334155] text-[#cbd5e1]', unknown: 'bg-[#334155] text-[#cbd5e1]',
}

const PART = new Map([
  ['resources', 'The list of services'], ['health', 'Whether the services are up'], ['sites', 'Whether the apps are running'],
  ['deployments', 'When the apps were deployed'], ['insights', 'Finding Application Insights'], ['performance', 'Requests, times and errors'],
])
const WHY = new Map([
  ['more', 'there is more than is shown'], ['no-access', 'your account may not read it'], ['busy', 'Azure is answering too many requests right now'],
  ['timeout', 'Azure took too long to answer'], ['too-much', 'there is too much of it to read at once'], ['not-found', 'Azure could not find it'],
])
const problemText = (p: CloudProblem): string => `${PART.get(p.part) ?? 'Part of the answer'}: ${WHY.get(p.kind) ?? 'it could not be read'}.`

function Row({ row, onOpen }: { row: CloudRow; onOpen: (id: string) => void }): JSX.Element {
  const { open } = row
  const text = (
    <>
      <span className="font-semibold text-white break-words">{row.name}</span>
      <span className={`ml-1.5 px-1.5 rounded-full text-[11px] ${STATUS_CLS[row.status]}`}>{CLOUD_STATUS_TEXT[row.status]}</span>
      {row.names.length > 0 && <span className={`block break-words ${muted}`}>In Azure: {row.names.join(', ')}</span>}
      <span className="block break-words">{row.text}</span>
    </>
  )
  return open === null
    ? <div className="px-1.5 py-1 text-[#cccccc]">{text}</div>
    : <button type="button" data-testid="world-cloud-go" className="text-left px-1.5 py-1 rounded hover:bg-[#37373d] text-[#cccccc]" onClick={() => onOpen(open)}>{text}</button>
}

function Choose({ cloud }: { cloud: WorldCloud }): JSX.Element {
  const [groups, setGroups] = useState<string[]>([])
  const { choices, picked } = cloud
  useEffect(() => setGroups([]), [picked])
  const all = choices?.subscriptions ?? []
  if (choices && all.length === 0) return <p className={muted}>This Azure account has no subscription to read.</p>
  return (
    <>
      {all.length > 0 && (
        <label className="flex flex-col gap-0.5 text-[#cccccc]">
          Subscription
          <select
            data-testid="world-cloud-subscription"
            className="bg-[#3c3c3c] text-[#cccccc] rounded px-1 py-1 border border-[#3c3c3c]"
            value={picked}
            disabled={cloud.busy}
            onChange={(e) => cloud.choose(e.target.value || undefined)}
          >
            <option value="">Choose one</option>
            {all.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}
      {picked !== '' && !cloud.loading && choices && (
        <fieldset className="flex flex-col gap-0.5 text-[#cccccc]" disabled={cloud.busy}>
          <legend>Resource groups, up to {MAX_CLOUD_GROUPS}</legend>
          {choices.groups.length === 0 && <span className={muted}>This subscription has none you can read.</span>}
          {choices.groups.map((g) => {
            const on = groups.includes(g)
            return (
              <label key={g} className="flex items-center gap-1.5 break-all">
                <input type="checkbox" checked={on} disabled={!on && groups.length >= MAX_CLOUD_GROUPS} onChange={() => setGroups(on ? groups.filter((x) => x !== g) : [...groups, g])} />
                {g}
              </label>
            )
          })}
        </fieldset>
      )}
      {cloud.loading && <p className={muted} role="status">Asking Azure…</p>}
      {picked !== '' && (
        <div>
          <button type="button" data-testid="world-cloud-read" className={main} disabled={groups.length === 0 || cloud.busy || cloud.loading} onClick={() => cloud.refresh({ subscription: picked, groups })}>Read these</button>
        </div>
      )}
    </>
  )
}

/** `onOpen` gets the id of a part, or of a service drawn beside the map. */
export function CloudPanel({ cloud, doc, onOpen }: { cloud: WorldCloud; doc: WorldDoc; onOpen: (id: string) => void }): JSX.Element {
  const { info, snapshot, busy } = cloud
  const rows = snapshot ? cloudRows(doc, snapshot) : []
  const choosing = cloud.choices !== null || cloud.loading
  const place = info?.place ?? null
  return (
    <div data-testid="world-cloud-panel" className="flex flex-col gap-2 px-1">
      {cloud.error && <p role="alert" className="text-[#fca5a5] break-words">{cloud.error}</p>}
      {!info && !cloud.error && <p className={muted}>One moment…</p>}
      {info && !info.on && (
        <>
          <p className="text-[#cccccc]">Shows the Azure services around this app on the map: what is up, what was deployed, and what is slow or failing. It only reads, with the Azure CLI you are signed in to, and changes nothing. What it reads stays in memory and is gone when Termpolis closes.</p>
          <p className={muted}>These are the only commands it runs, and only when you ask:</p>
          <ul data-testid="world-cloud-commands" className="flex flex-col gap-1.5">
            {info.commands.map((c) => (
              <li key={c.command}>
                <span className="block text-[#cccccc]">{c.why}</span>
                <code className={`block break-all text-[11px] ${muted}`}>{c.command}</code>
              </li>
            ))}
          </ul>
          <p className="text-[#fbbf24]">On a work computer, ask first: the Azure CLI opens your saved Azure sign-in each time it runs, and security software may report that.</p>
          <div><button type="button" data-testid="world-cloud-on" className={main} onClick={() => cloud.turn(true)}>Turn on</button></div>
        </>
      )}
      {info?.on && (
        <>
          {place && <p className={`${muted} break-words`}>Resource {place.groups.length === 1 ? 'group' : 'groups'}: {place.groups.join(', ')}</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            {busy
              ? <button type="button" data-testid="world-cloud-stop" className={button} onClick={cloud.cancel}>Stop</button>
              : place && <button type="button" data-testid="world-cloud-refresh" className={main} onClick={() => cloud.refresh()}>Refresh</button>}
            {!busy && <button type="button" data-testid="world-cloud-choose" className={button} onClick={() => cloud.choose()}>{place ? 'Look somewhere else' : 'Choose where to look'}</button>}
            {choosing && !busy && place && <button type="button" className={button} onClick={cloud.stopChoosing}>Cancel</button>}
            <span role="status" className={muted}>{busy ? 'Reading Azure…' : snapshot ? `As of ${whenText(snapshot.at, Date.now())}` : ''}</span>
          </div>
          {choosing && !busy && <Choose cloud={cloud} />}
          {snapshot && !choosing && (
            <>
              {snapshot.problems.map((p) => <p key={`${p.part} ${p.kind}`} className="text-[#fbbf24] break-words">{problemText(p)}</p>)}
              {rows.length === 0 && <p className={muted}>Nothing was found there.</p>}
              <div className="flex flex-col gap-0.5 text-xs">{rows.map((r) => <Row key={r.key} row={r} onOpen={onOpen} />)}</div>
              {rows.some((r) => !r.matched) && (
                <p data-testid="world-cloud-unmatched" className={`${muted} break-words`}>
                  Not matched to a part of the code: {rows.filter((r) => !r.matched).map((r) => r.name).join(', ')}. If one of these is a part of this app, open that part&apos;s card and add the name under Service names.
                </p>
              )}
            </>
          )}
          <div><button type="button" data-testid="world-cloud-off" className={button} onClick={() => cloud.turn(false)}>Turn off</button></div>
        </>
      )}
    </div>
  )
}
