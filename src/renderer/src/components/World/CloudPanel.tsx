// The Cloud popup, a cloud at a time: off, what it does and every command it may run; on, where it looks, Refresh, and what it read, worst first.
import { useEffect, useState } from 'react'
import { CLOUD_IDS, CLOUD_NAMES, CLOUD_STATUS_TEXT, MAX_CLOUD_GROUPS, cloudRows, groupText, whenText, type CloudId, type CloudPlace, type CloudProblem, type CloudRow, type CloudStatus } from '../../../../shared/world/cloud'
import type { WorldDoc } from '../../../../shared/world/types'
import type { WorldCloud } from './useWorldCloud'

const button = 'text-xs px-2 py-1 rounded border border-[#3c3c3c] text-[#cccccc] hover:bg-[#37373d] disabled:opacity-50 disabled:hover:bg-transparent'
const main = 'text-xs px-2 py-1 rounded bg-[#0e639c] text-white hover:bg-[#1177bb] disabled:opacity-50 disabled:hover:bg-[#0e639c]'
const muted = 'text-[#9ca3af]'
const STATUS_CLS: Record<CloudStatus, string> = {
  down: 'bg-[#7f1d1d] text-[#fecaca]', failing: 'bg-[#7c2d12] text-[#fed7aa]', errors: 'bg-[#7c2d12] text-[#fed7aa]', slow: 'bg-[#451a03] text-[#fbbf24]',
  up: 'bg-[#14532d] text-[#4ade80]', stopped: 'bg-[#334155] text-[#cbd5e1]', unknown: 'bg-[#334155] text-[#cbd5e1]',
}

const PART = new Map([
  ['resources', 'The list of services'], ['health', 'Whether the services are up'], ['sites', 'Whether the apps are running'],
  ['deployments', 'When the apps were deployed'], ['insights', 'Finding Application Insights'], ['performance', 'Requests, times and errors'],
  ['stacks', 'The list of stacks'], ['groups', 'The list of resource groups'], ['stack', 'The services in a stack'], ['group', 'The services in a resource group'],
  ['services', 'Whether the ECS services are running'], ['databases', 'Whether the databases are up'], ['instances', 'Whether the virtual machines are up'],
  ['alarms', 'Alarms'], ['metrics', 'Requests, times and errors'], ['calls', 'Calls between the services'],
])
const WHY = new Map<string, (cloud: string) => string>([
  ['more', () => 'there is more than is shown'], ['no-access', () => 'your account may not read it'], ['busy', (c) => `${c} is answering too many requests right now`],
  ['timeout', (c) => `${c} took too long to answer`], ['too-much', () => 'there is too much of it to read at once'], ['not-found', (c) => `${c} could not find it`],
])
const Problems = ({ of, list }: { of: CloudId; list: CloudProblem[] }): JSX.Element => (
  <>
    {list.map((p) => (
      <p key={`${p.part} ${p.kind}`} className="text-[#fbbf24] break-words">{PART.get(p.part) ?? 'Part of the answer'}: {WHY.get(p.kind)?.(CLOUD_NAMES[of]) ?? 'it could not be read'}.</p>
    ))}
  </>
)

/** What each cloud calls where it is read. */
const PLACE: Record<CloudId, { account: string; groups: string; noAccount: string; noGroups: string }> = {
  azure: { account: 'Subscription', groups: 'Resource groups', noAccount: 'This Azure account has no subscription to read.', noGroups: 'This subscription has none you can read.' },
  aws: { account: 'Profile', groups: 'Stacks and resource groups', noAccount: 'The AWS CLI has no profile on this computer. Set one up in a terminal with "aws configure sso" or "aws configure", then try again.', noGroups: 'This region has none you can read.' },
}
const placeText = (p: CloudPlace): string => {
  const groups = p.groups.map(groupText).join(', ')
  return p.cloud === 'aws' ? `Profile ${p.account}, ${p.region}: ${groups}` : `Resource ${p.groups.length === 1 ? 'group' : 'groups'}: ${groups}`
}

function Row({ row, onOpen }: { row: CloudRow; onOpen: (id: string) => void }): JSX.Element {
  const { open } = row
  const text = (
    <>
      <span className="font-semibold text-white break-words">{row.names.join(', ')}</span>
      <span className={`ml-1.5 px-1.5 rounded-full text-[11px] ${STATUS_CLS[row.status]}`}>{CLOUD_STATUS_TEXT[row.status]}</span>
      {row.part !== null && <span className={`block break-words ${muted}`}>In the code: {row.part}</span>}
      <span className="block break-words">{row.text}</span>
    </>
  )
  return open === null
    ? <div className="px-1.5 py-1 text-[#cccccc]">{text}</div>
    : <button type="button" data-testid="world-cloud-go" className="text-left px-1.5 py-1 rounded hover:bg-[#37373d] text-[#cccccc]" onClick={() => onOpen(open)}>{text}</button>
}

function Pick({ id, label, value, options, onPick }: { id: string; label: string; value: string; options: { id: string; name: string }[]; onPick: (v: string) => void }): JSX.Element {
  return (
    <label className="flex flex-col gap-0.5 text-[#cccccc]">
      {label}
      <select data-testid={id} className="bg-[#3c3c3c] text-[#cccccc] rounded px-1 py-1 border border-[#3c3c3c]" value={value} onChange={(e) => onPick(e.target.value)}>
        <option value="">Choose one</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    </label>
  )
}

function Choose({ of, cloud }: { of: CloudId; cloud: WorldCloud }): JSX.Element {
  const [groups, setGroups] = useState<string[]>([])
  const { choices, account, loading } = cloud
  const words = PLACE[of]
  useEffect(() => setGroups([]), [account, cloud.region])
  if (!loading && !cloud.error && choices?.accounts.length === 0) return <p className={muted}>{words.noAccount}</p>
  const regions = choices?.regions ?? []
  const region = cloud.region || (choices?.region ?? '')
  const listed = account !== '' && !loading && choices !== null && (regions.length === 0 || region !== '')
  return (
    <>
      {choices && <Pick id="world-cloud-account" label={words.account} value={account} options={choices.accounts} onPick={(v) => cloud.choose(of, v || undefined)} />}
      {account !== '' && regions.length > 0 && (
        <Pick id="world-cloud-region" label="Region" value={region} options={regions.map((r) => ({ id: r, name: r }))} onPick={(v) => cloud.choose(of, account, v || undefined)} />
      )}
      {choices && <Problems of={of} list={choices.problems} />}
      {listed && !(cloud.error && choices.groups.length === 0) && (
        <fieldset className="flex flex-col gap-0.5 text-[#cccccc]">
          <legend>{words.groups}, up to {MAX_CLOUD_GROUPS}</legend>
          {choices.groups.length === 0 && <span className={muted}>{words.noGroups}</span>}
          {choices.groups.map((g) => {
            const on = groups.includes(g)
            return (
              <label key={g} className="flex items-center gap-1.5 break-all">
                <input type="checkbox" checked={on} disabled={!on && groups.length >= MAX_CLOUD_GROUPS} onChange={() => setGroups(on ? groups.filter((x) => x !== g) : [...groups, g])} />
                {groupText(g)}
              </label>
            )
          })}
        </fieldset>
      )}
      {loading && <p className={muted} role="status">Asking {CLOUD_NAMES[of]}…</p>}
      {account !== '' && (
        <div>
          <button type="button" data-testid="world-cloud-read" className={main} disabled={groups.length === 0 || loading} onClick={() => cloud.refresh({ cloud: of, account, ...(region ? { region } : {}), groups })}>Read these</button>
        </div>
      )}
    </>
  )
}

/** `onOpen` gets the id of a part, or of a service drawn beside the map. */
export function CloudPanel({ cloud, doc, onOpen }: { cloud: WorldCloud; doc: WorldDoc; onOpen: (id: string) => void }): JSX.Element {
  const { info, reading, choosing } = cloud
  const [tab, setTab] = useState<CloudId | null>(null)
  const of = reading ?? choosing ?? tab ?? info?.place?.cloud ?? info?.clouds.find((c) => c.on)?.id ?? 'azure'
  const name = CLOUD_NAMES[of]
  const here = info?.clouds.find((c) => c.id === of)
  // A world has one place and one picture: the other cloud's are not shown under this one's name.
  const place = info?.place?.cloud === of ? info.place : null
  const snapshot = cloud.snapshot?.cloud === of ? cloud.snapshot : null
  const rows = snapshot ? cloudRows(doc, snapshot) : []
  const busy = reading !== null
  // The list of accounts or of groups did not come, or has nothing in it: the same is asked again, not the first question.
  const { choices } = cloud
  const again = choosing !== null && !cloud.loading && (!choices || choices.accounts.length === 0 || (cloud.error !== null && choices.groups.length === 0))
  const turn = (on: boolean): void => { setTab(of); cloud.turn(of, on) }
  return (
    <div data-testid="world-cloud-panel" className="flex flex-col gap-2 px-1">
      {info && (
        <div role="group" aria-label="Cloud" className="flex gap-1">
          {CLOUD_IDS.map((id) => (
            <button
              key={id}
              type="button"
              data-testid={`world-cloud-tab-${id}`}
              aria-pressed={id === of}
              disabled={busy && id !== of}
              className={`${button} ${id === of ? 'bg-[#37373d] text-white' : ''}`}
              onClick={() => { if (id !== of) { setTab(id); cloud.stopChoosing() } }}
            >
              {CLOUD_NAMES[id]}
            </button>
          ))}
        </div>
      )}
      {cloud.error && <p role="alert" className="text-[#fca5a5] break-words">{cloud.error}</p>}
      {!info && !cloud.error && <p className={muted}>One moment…</p>}
      {here && !here.on && (
        <>
          <p className="text-[#cccccc]">Shows the {name} services around this app on the map: what is up, what was deployed, and what is slow or failing. It only reads, with the {name} CLI you are signed in to, and changes nothing. What it reads is kept in memory only and is gone when Termpolis closes. When you ask the map a question, what fits it goes to your agent with the question.</p>
          {of === 'aws' && <p className="text-[#fbbf24]">AWS charges your account a little for the counts and times, each time you read them.</p>}
          <p className="text-[#fbbf24]">On a work computer, ask first: the {name} CLI opens your saved {name} sign-in each time it runs, and security software may report that.</p>
          <div><button type="button" data-testid="world-cloud-on" className={main} onClick={() => turn(true)}>Turn on</button></div>
          <details>
            <summary className={`cursor-pointer ${muted}`}>See the commands it runs: only these {here.commands.length}, and only when you ask</summary>
            <ul data-testid="world-cloud-commands" className="mt-1.5 flex flex-col gap-1.5">
              {here.commands.map((c) => (
                <li key={c.command}>
                  <span className="block text-[#cccccc]">{c.why}</span>
                  <code className={`block break-all text-[11px] ${muted}`}>{c.command}</code>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      {here?.on && (
        <>
          {place && <p className={`${muted} break-words`}>{placeText(place)}</p>}
          {cloud.snapshot && !snapshot && !busy && <p className={muted}>The map shows {CLOUD_NAMES[cloud.snapshot.cloud]} now. Reading {name} takes its place.</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            {busy
              ? <button type="button" data-testid="world-cloud-stop" className={button} onClick={cloud.cancel}>Stop</button>
              : place && <button type="button" data-testid="world-cloud-refresh" className={main} onClick={() => cloud.refresh()}>Refresh</button>}
            {!busy && <button type="button" data-testid="world-cloud-choose" className={button} onClick={() => (again ? cloud.choose(of, cloud.account || undefined, cloud.region || undefined) : cloud.choose(of))}>{again ? 'Try again' : place ? 'Look somewhere else' : 'Choose where to look'}</button>}
            {choosing && !busy && place && <button type="button" className={button} onClick={cloud.stopChoosing}>Cancel</button>}
            <span role="status" className={muted}>{busy ? `Reading ${name}…` : snapshot ? `As of ${whenText(snapshot.at, Date.now())}` : ''}</span>
          </div>
          {choosing && <fieldset disabled={busy} className="contents"><Choose of={of} cloud={cloud} /></fieldset>}
          {snapshot && !choosing && (
            <>
              <Problems of={of} list={snapshot.problems} />
              {rows.length === 0 && <p className={muted}>Nothing was found there.</p>}
              <div className="flex flex-col gap-0.5 text-xs">{rows.map((r) => <Row key={r.key} row={r} onOpen={onOpen} />)}</div>
              {rows.some((r) => !r.matched) && (
                <p data-testid="world-cloud-unmatched" className={`${muted} break-words`}>
                  Not matched to a part of the code: {rows.filter((r) => !r.matched).map((r) => r.names[0]).join(', ')}. If one of these is a part of this app, open that part&apos;s card and add the name under Service names.
                </p>
              )}
            </>
          )}
          <div><button type="button" data-testid="world-cloud-off" className={button} onClick={() => turn(false)}>Turn off</button></div>
        </>
      )}
    </div>
  )
}
