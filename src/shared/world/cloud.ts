// The cloud layer's snapshot (docs/superpowers/specs/2026-12-30-cloud-layer-design.md): what the person's cloud said about
// the app at one moment. Held in memory only; never stored with a world and never exported.

import type { WorldDoc, WorldEdge } from './types'

export type CloudId = 'azure' | 'aws'
export const CLOUD_IDS: readonly CloudId[] = ['azure', 'aws']
export const CLOUD_NAMES: Record<CloudId, string> = { azure: 'Azure', aws: 'AWS' }
/** What measured or told it, as its evidence names it. */
export const CLOUD_SOURCES: Record<CloudId, { requests: string; calls: string; deploys: string }> = {
  azure: { requests: 'Application Insights', calls: 'Application Insights', deploys: 'Azure' },
  aws: { requests: 'Amazon CloudWatch', calls: 'AWS X-Ray', deploys: 'AWS' },
}
export const isCloudId = (v: unknown): v is CloudId => CLOUD_IDS.includes(v as CloudId)
/** Where a world's cloud is read: an Azure subscription and its resource groups, or an AWS profile, a region, and its
 *  stacks ("stack/x") and resource groups ("group/x"). */
export interface CloudPlace { cloud: CloudId; account: string; region?: string; groups: string[] }
/** A group's name as people read it. An Azure name never holds a slash. */
export const groupText = (id: string): string => id.replace(/^stack\/(.*)$/, '$1 (stack)').replace(/^group\/(.*)$/, '$1 (resource group)')

export type CloudState = 'up' | 'degraded' | 'down' | 'stopped' | 'unknown'
export interface CloudService {
  /** The cloud's own id, lower case. */
  id: string; name: string; kind: string; region: string; state: CloudState
  /** When it was last deployed, and whether that deploy failed. */
  deployedAt?: number; deployFailed?: true
}
export interface CloudTiming { count: number; failed: number; p95Ms: number }
/** One app as its cloud measured it over the last 24 hours. Names, counts and times only. `unmeasured`: its own requests
 *  were not, so its zeros mean "not known". */
export interface CloudApp {
  name: string; requests: number; failed: number; p95Ms: number; unmeasured?: true
  operations: (CloudTiming & { name: string })[]
  calls: (CloudTiming & { target: string; kind: string })[]
  errors: { type: string; count: number; last?: number }[]
}
/** A part of the answer that is missing or cut short, and why ('more': there was more than is read). */
export interface CloudProblem { part: string; kind: string }
export interface CloudSnapshot { cloud: CloudId; at: number; services: CloudService[]; apps: CloudApp[]; problems: CloudProblem[] }
/** `regions` is empty for a cloud whose groups are not chosen by region; `region` is the one `groups` were listed in. */
export interface CloudChoices { accounts: { id: string; name: string }[]; regions: string[]; region: string; groups: string[]; problems: CloudProblem[] }
/** What the window shows of the cloud layer for one world: each cloud, whether it is on and the commands it may run, and
 *  what was last read. */
export interface CloudInfo {
  clouds: { id: CloudId; on: boolean; commands: { command: string; why: string }[] }[]
  place: CloudPlace | null
  snapshot: CloudSnapshot | null
  /** The cloud a refresh is reading for this world now, or null. */
  busy: CloudId | null
}
export const MAX_CLOUD_GROUPS = 5

const MINUTES = 24 * 60
const MAX_ORBS = 24
const ORB_PREFIX = 'cloud:'
const RING_GAP = 30
const RING_Y = 12
/** How far a service stands from everything else on the map. */
const ORB_ROOM = 16
/** Places on one ring: enough for every service. */
const RING_PLACES = 32

/** Which part each measured app and each service belongs to. Ids are building ids, app names and service ids. */
export interface CloudMatch {
  parts: Record<string, { apps: string[]; services: string[] }>
  unmatched: { apps: string[]; services: string[] }
}

/** A part per service name, ignoring case. A name two parts have belongs to neither: a match is never guessed. */
function partsByName(doc: WorldDoc): Map<string, string> {
  const here = new Set(doc.buildings.map((b) => b.id))
  const found = new Map<string, string | null>()
  for (const [id, names] of Object.entries(doc.runtimeNames)) {
    if (!here.has(id)) continue
    for (const n of new Set(names.map((x) => x.toLowerCase()))) found.set(n, found.has(n) ? null : id)
  }
  return new Map([...found].filter((e): e is [string, string] => e[1] !== null))
}

export function matchCloud(doc: WorldDoc, snap: CloudSnapshot): CloudMatch {
  const byName = partsByName(doc)
  const parts = new Map<string, { apps: string[]; services: string[] }>()
  const unmatched: CloudMatch['unmatched'] = { apps: [], services: [] }
  const put = (what: 'apps' | 'services', name: string, id: string): void => {
    const part = byName.get(name.toLowerCase())
    if (part === undefined) { unmatched[what].push(id); return }
    const p = parts.get(part) ?? { apps: [], services: [] }
    p[what].push(id)
    parts.set(part, p)
  }
  for (const a of snap.apps) put('apps', a.name, a.name)
  for (const s of snap.services) put('services', s.name, s.id)
  return { parts: Object.fromEntries(parts), unmatched }
}

const perMinute = (count: number): number => Math.round((count / MINUTES) * 100) / 100
const rateText = (rate: number): string => (rate >= 1 ? `${Math.round(rate)} a minute` : `${Math.max(1, Math.round(rate * 60))} an hour`)
const many = (n: number): string => n.toLocaleString('en-US')

/** The snapshot each drawn world was made with, and what it measured on the lines the code already showed. Beside the world
 *  and never in it, so nothing that stores or exports a world can carry it. */
const shownWith = new WeakMap<WorldDoc, { snap: CloudSnapshot; lines: Map<string, string>; troubles: Map<string, Trouble> }>()
export const cloudShown = (doc: WorldDoc): CloudSnapshot | null => shownWith.get(doc)?.snap ?? null

/** From here on a part counts as failing, and as slow. */
const FAILING_SHARE = 0.05
const SLOW_MS = 1000
/** What is wrong with a part or a line, in the few words its sign on the map has room for. `bad`: it fails or logs errors; `warn`: it is slow. */
export interface Trouble { level: 'bad' | 'warn'; text: string }
const TROUBLES_SAID = 2
/** The worst of `found` (worst first), or null when nothing is wrong. */
const troubleOf = (found: (Trouble | false)[]): Trouble | null => {
  const all = found.filter((t): t is Trouble => t !== false)
  return all.length === 0 ? null : { level: all.some((t) => t.level === 'bad') ? 'bad' : 'warn', text: all.slice(0, TROUBLES_SAID).map((t) => t.text).join(' · ') }
}
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`
/** Calls that fail or are slow. Of AWS only a traced sample is known, so its own numbers are said, never a share. */
const callTrouble = (cloud: CloudId, c: CloudTiming): Trouble | null => troubleOf([
  c.count > 0 && c.failed / c.count >= FAILING_SHARE && { level: 'bad', text: cloud === 'aws' ? `${many(c.failed)} of ${many(c.count)} traced calls failed` : `${Math.round((c.failed / c.count) * 100)} % of calls failed` },
  c.p95Ms >= SLOW_MS && { level: 'warn', text: `Slow calls: ${seconds(c.p95Ms)}` },
])
/** The lines of a drawn world whose calls fail or are slow, by line id. */
export const lineTroubles = (doc: WorldDoc): ReadonlyMap<string, Trouble> => shownWith.get(doc)?.troubles ?? new Map()

/** Where each service stands: on a ring just outside the parts, beside the part that calls it most, so its line is short;
 *  one that no part calls stands at the back. A ring outside everything takes those the first has no room for. Worked
 *  out in the order of their ids, so a service that is called more or less often stays where it is. */
function placesBeside(doc: WorldDoc, ids: string[], calls: { from: string; to: string; count: number }[]): Record<string, [number, number, number]> {
  const at = doc.layout.positions
  const taken = Object.values(at).map((p) => [p[0], p[2]] as const)
  const reach = (ps: (readonly number[] | undefined)[]): number => Math.max(0, ...ps.map((p) => (p ? Math.hypot(p[0]!, p[2]!) : 0))) + RING_GAP
  const inner = reach(doc.buildings.map((b) => at[b.id]))
  const ring = (radius: number): [number, number][] => Array.from({ length: RING_PLACES }, (_, i) => {
    const angle = (2 * Math.PI * (i + 0.5)) / RING_PLACES
    return [Math.round(radius * Math.cos(angle) * 100) / 100, Math.round(radius * Math.sin(angle) * 100) / 100]
  })
  const away = (a: readonly [number, number], b: readonly [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1])
  // The outer ring clears the inner one too, and is wide enough for its own places.
  const outer = Math.max(reach(Object.values(at)), inner + ORB_ROOM, (ORB_ROOM * RING_PLACES) / 6)
  const free = [...ring(inner), ...ring(outer)].filter((p) => taken.every((t) => away(p, t) >= ORB_ROOM))
  const out: Record<string, [number, number, number]> = {}
  for (const id of [...ids].sort()) {
    const most = calls.filter((c) => c.to === id).sort((a, z) => z.count - a.count)[0]
    const by = most && at[most.from]
    const near = by ? ([by[0], by[2]] as const) : ([0, -inner] as const)
    const place = free.filter((p) => Object.values(out).every((o) => away(p, [o[0], o[2]]) >= ORB_ROOM)).sort((a, z) => away(a, near) - away(z, near))[0]!
    out[id] = [place[0], RING_Y, place[1]]
  }
  return out
}

/** The world with the snapshot drawn over it: how busy and how slow its parts are, the services around them, and lines for
 *  the calls that were measured. The world passed in is never changed, and is returned as it is when nothing was read. */
export function withCloud(doc: WorldDoc, snap: CloudSnapshot | null): WorldDoc {
  if (!snap || (snap.services.length === 0 && snap.apps.length === 0)) return doc
  const match = matchCloud(doc, snap)
  const partOfApp = new Map(Object.entries(match.parts).flatMap(([id, p]) => p.apps.map((a) => [a, id] as const)))
  const partOfName = partsByName(doc)
  const free = new Set(match.unmatched.services)
  const serviceByName = new Map(snap.services.filter((s) => free.has(s.id)).map((s) => [s.name.toLowerCase(), s]))
  const live: Record<string, { rate?: number; latencyMs: number; trouble?: Trouble['level'] }> = {}
  const lines = new Map<string, string>()
  const troubles = new Map<string, Trouble>()

  // What each part calls, added up per target: another part, or a service of the snapshot. A target is a host name, whose
  // first label is the service's own name. One that is neither (a payment provider, say) is not drawn.
  const calls = new Map<string, { from: string; to: string; apps: Set<string>; count: number; failed: number; p95Ms: number }>()
  const callsTo = new Map<string, number>()
  for (const a of snap.apps) {
    const from = partOfApp.get(a.name)
    if (from === undefined) continue
    if (!a.unmeasured) live[from] = { rate: perMinute(a.requests) + (live[from]?.rate ?? 0), latencyMs: Math.max(a.p95Ms, live[from]?.latencyMs ?? 0) }
    for (const c of a.calls) {
      const host = c.target.toLowerCase().replace(/:\d+$/, ''), first = host.split('.')[0]!
      const service = serviceByName.get(host) ?? serviceByName.get(first)
      const to = partOfName.get(host) ?? partOfName.get(first) ?? (service ? ORB_PREFIX + service.id : undefined)
      if (to === undefined || to === from) continue
      const key = `${from}>${to}`
      const sum = calls.get(key) ?? { from, to, apps: new Set<string>(), count: 0, failed: 0, p95Ms: 0 }
      sum.apps.add(a.name)
      sum.count += c.count
      sum.failed += c.failed
      sum.p95Ms = Math.max(sum.p95Ms, c.p95Ms)
      calls.set(key, sum)
      callsTo.set(to, (callsTo.get(to) ?? 0) + c.count)
    }
  }

  const orbs = snap.services.filter((s) => free.has(s.id)).map((s) => ({ id: ORB_PREFIX + s.id, name: s.name }))
    .sort((a, z) => (callsTo.get(z.id) ?? 0) - (callsTo.get(a.id) ?? 0) || (a.name < z.name ? -1 : a.name > z.name ? 1 : 0))
    .slice(0, MAX_ORBS)
  const drawn = new Set([...doc.buildings.map((b) => b.id), ...orbs.map((o) => o.id)])
  const edges: WorldEdge[] = []
  for (const c of calls.values()) {
    if (!drawn.has(c.to)) continue
    const known = doc.edges.find((e) => (e.from === c.from && e.to === c.to) || (e.twoWay && e.from === c.to && e.to === c.from))
    const id = known?.id ?? `${ORB_PREFIX}${c.from}>${c.to}`
    const rate = perMinute(c.count)
    // X-Ray traces a sample of the calls: how many it saw says nothing of how often they are made.
    live[id] = snap.cloud === 'aws' ? { latencyMs: c.p95Ms } : { rate, latencyMs: c.p95Ms }
    // A two-way line is called from both ends: it shows the worse of the two.
    const now = callTrouble(snap.cloud, c), before = troubles.get(id)
    const worse = now && before?.level !== 'bad' ? now : before
    if (worse) { troubles.set(id, worse); live[id]!.trouble = worse.level }
    if (known) { lines.set(id, callText(snap.cloud, c)); continue }
    edges.push({
      id, from: c.from, to: c.to, cargo: 'cloud', label: 'calls', tech: [], why: [], rate: snap.cloud === 'aws' ? `${many(c.count)} traced` : rateText(rate), twoWay: false, claims: [],
      how: [{ text: snap.cloud === 'aws' ? callText('aws', c) : `Called ${many(c.count)} times in the last 24 hours, ${many(c.failed)} of them failed. 95 % took ${many(c.p95Ms)} ms or less.`, state: 'verified', evidence: [...c.apps].map((a) => ({ kind: 'metric' as const, ref: `${CLOUD_SOURCES[snap.cloud].calls}: ${a}` })) }],
    })
  }

  const out: WorldDoc = { ...doc }
  if (Object.keys(live).length > 0) out.layers = { ...doc.layers, live }
  if (edges.length > 0) {
    out.edges = [...doc.edges, ...edges]
    out.cargo = { ...doc.cargo, cloud: { shape: 'sphere', color: '#5aa9ff', label: 'Measured calls' } }
  }
  if (orbs.length > 0) {
    out.externals = [...doc.externals, ...orbs.map((o) => ({ ...o, kind: 'service' as const, fog: false }))]
    out.layout = { ...doc.layout, positions: { ...doc.layout.positions, ...placesBeside(doc, orbs.map((o) => o.id), [...calls.values()]) } }
  }
  shownWith.set(out, { snap, lines, troubles })
  return out
}

/** What the snapshot says about one part, or one service drawn beside the map: slowest work and commonest errors first. */
export function cloudOf(doc: WorldDoc, snap: CloudSnapshot, id: string): { services: CloudService[]; apps: CloudApp[] } | null {
  if (id.startsWith(ORB_PREFIX)) {
    const services = snap.services.filter((s) => ORB_PREFIX + s.id === id)
    return services.length > 0 ? { services, apps: [] } : null
  }
  const parts = matchCloud(doc, snap).parts
  const part = Object.prototype.hasOwnProperty.call(parts, id) ? parts[id] : undefined
  if (!part) return null
  const slowest = <T extends CloudTiming>(list: T[]): T[] => [...list].sort((a, z) => z.p95Ms - a.p95Ms)
  return {
    services: snap.services.filter((s) => part.services.includes(s.id)),
    apps: snap.apps.filter((a) => part.apps.includes(a.name)).map((a) => ({ ...a, operations: slowest(a.operations), calls: slowest(a.calls), errors: [...a.errors].sort((x, y) => y.count - x.count) })),
  }
}

export const CLOUD_STATE_TEXT: Record<CloudState, string> = { up: 'Up', degraded: 'Having problems', down: 'Down', stopped: 'Stopped', unknown: 'State not known' }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** A moment on this computer's clock: the time when it was today, otherwise the day too. */
export function whenText(at: number, now: number): string {
  const d = new Date(at), n = new Date(now)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === n.toDateString()) return time
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === n.getFullYear() ? '' : ` ${d.getFullYear()}`}, ${time}`
}

/** "10 requests a minute, 1 % failed. 95 % took 800 ms or less." */
export function measuredText(m: { count: number; failed: number; p95Ms: number }, what: string): string {
  if (m.count <= 0) return `No ${what} in the last 24 hours.`
  const share = (m.failed / m.count) * 100
  const failed = m.failed <= 0 ? '' : `, ${share < 1 ? 'under 1' : Math.round(share)} % failed`
  return `${rateText(perMinute(m.count)).replace(' ', ` ${what} `)}${failed}. 95 % took ${many(m.p95Ms)} ms or less.`
}

/** An app's own requests. */
export const requestsText = (a: Pick<CloudApp, 'requests' | 'failed' | 'p95Ms' | 'unmeasured'>): string =>
  a.unmeasured ? 'Its requests were not measured.' : measuredText({ count: a.requests, failed: a.failed, p95Ms: a.p95Ms }, 'requests')

/** Calls from one to another. Of AWS only those X-Ray traced are known, a sample: never made into a rate or a share. */
export const callText = (cloud: CloudId, c: CloudTiming, what = 'calls'): string => (cloud === 'azure' ? measuredText(c, what)
  : `${many(c.count)} ${c.count === 1 ? 'call' : 'calls'} traced in the last 24 hours${c.failed > 0 ? `, ${many(c.failed)} of them failed` : ''}. 95 % of those took ${many(c.p95Ms)} ms or less.`)

export type CloudStatus = 'down' | 'failing' | 'errors' | 'slow' | 'up' | 'stopped' | 'unknown'
export const CLOUD_STATUS_TEXT: Record<CloudStatus, string> = { down: 'Down', failing: 'Failing', errors: 'Logging errors', slow: 'Slow', up: 'Up', stopped: 'Stopped', unknown: 'Not known' }
/** What the apps measured between them: all their requests and errors, and the slowest time of any. */
const summed = (apps: CloudApp[]): { count: number; failed: number; p95Ms: number; errors: number } => {
  const sum = { count: 0, failed: 0, p95Ms: 0, errors: 0 }
  for (const a of apps) {
    sum.count += a.requests; sum.failed += a.failed; sum.p95Ms = Math.max(sum.p95Ms, a.p95Ms)
    for (const e of a.errors) sum.errors += e.count
  }
  return sum
}
const isFailing = (m: { count: number; failed: number }): boolean => m.count > 0 && m.failed / m.count >= FAILING_SHARE
const errorsText = (n: number): string => `${many(n)} ${n === 1 ? 'error' : 'errors'}`

/** How services and the apps in them are doing, in a word: the worst that is known of any. One that runs is not up when what it does goes wrong. */
export function cloudStatus(services: CloudService[], apps: CloudApp[]): CloudStatus {
  const sum = summed(apps)
  const is = (state: CloudState): boolean => services.some((s) => s.state === state)
  return is('down') ? 'down'
    : is('degraded') || services.some((s) => s.deployFailed) || isFailing(sum) ? 'failing'
    : sum.errors > 0 ? 'errors'
    : sum.p95Ms >= SLOW_MS ? 'slow'
    : is('up') || sum.count > 0 ? 'up'
    : is('stopped') ? 'stopped' : 'unknown'
}

/** One line of the list. `names`: what the cloud calls it, one or more. `part`: the name of the part of the code it is, null
 *  when it matched none. `open`: the part or service whose card it opens, null when it is not on the map. `trouble`: what its
 *  sign on the map says, null when it needs none. */
export interface CloudRow { key: string; names: string[]; part: string | null; status: CloudStatus; text: string; open: string | null; matched: boolean; trouble: Trouble | null }

/** Everything the snapshot holds, a line per part or unmatched name: what is in trouble first, then the busiest. */
export function cloudRows(doc: WorldDoc, snap: CloudSnapshot): CloudRow[] {
  const match = matchCloud(doc, snap)
  const drawn = new Set(withCloud(doc, snap).externals.map((x) => x.id))
  const row = (key: string, part: string | null, open: string | null, matched: boolean, services: CloudService[], apps: CloudApp[]): CloudRow & { busy: number } => {
    const sum = summed(apps)
    const is = (state: CloudState): boolean => services.some((s) => s.state === state)
    const badDeploy = services.some((s) => s.deployFailed)
    const failing = isFailing(sum)
    const trouble = troubleOf([
      is('down') && { level: 'bad', text: CLOUD_STATE_TEXT.down },
      is('degraded') && { level: 'bad', text: CLOUD_STATE_TEXT.degraded },
      badDeploy && { level: 'bad', text: 'Last deploy failed' },
      failing && { level: 'bad', text: `${Math.round((sum.failed / sum.count) * 100)} % failing` },
      sum.errors > 0 && { level: 'bad', text: errorsText(sum.errors) },
      // What fails in AWS is counted as the server's own errors. Azure counts a missing page too, so a few there say nothing.
      snap.cloud === 'aws' && sum.failed > 0 && !failing && { level: 'warn', text: `${many(sum.failed)} failed` },
      sum.p95Ms >= SLOW_MS && { level: 'warn', text: `Slow: ${seconds(sum.p95Ms)}` },
    ])
    const kinds = services.map((s) => [s.kind, s.region].filter(Boolean).join(', ')).join('; ')
    const about = apps.length === 0 ? kinds
      : apps.every((a) => a.unmeasured) ? `${kinds ? `${kinds}. ` : ''}${requestsText({ requests: 0, failed: 0, p95Ms: 0, unmeasured: true })}`
      : measuredText(sum, 'requests')
    // An app and the service it runs in mostly share a name, in whatever case.
    const seen = new Set<string>()
    const names = [...services, ...apps].map((x) => x.name).filter((n) => !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()))
    return { key, names, part, status: cloudStatus(services, apps), open, matched, trouble, text: `${badDeploy ? 'The last deploy failed. ' : ''}${about}${sum.errors > 0 ? ` ${errorsText(sum.errors)}.` : ''}`, busy: sum.count }
  }
  const nameOf = new Map(doc.buildings.map((b) => [b.id, b.name]))
  const rows = [
    ...Object.entries(match.parts).map(([id, p]) => row(id, nameOf.get(id)!, id, true, snap.services.filter((s) => p.services.includes(s.id)), snap.apps.filter((a) => p.apps.includes(a.name)))),
    ...snap.services.filter((s) => match.unmatched.services.includes(s.id)).map((s) => row(ORB_PREFIX + s.id, null, drawn.has(ORB_PREFIX + s.id) ? ORB_PREFIX + s.id : null, false, [s], [])),
    ...snap.apps.filter((a) => match.unmatched.apps.includes(a.name)).map((a) => row(`app:${a.name}`, null, null, false, [], [a])),
  ]
  const rank = (s: CloudStatus): number => { const i = ['down', 'failing', 'errors', 'slow'].indexOf(s); return i < 0 ? 4 : i }
  return rows.sort((a, z) => rank(a.status) - rank(z.status) || z.busy - a.busy || (a.names[0]! < z.names[0]! ? -1 : a.names[0]! > z.names[0]! ? 1 : 0))
    .map(({ busy: _busy, ...r }) => r)
}

/** What was measured on a line the code already showed; null for any other (a measured line says it in its own claim). */
export function cloudLineText(doc: WorldDoc, id: string): string | null {
  return shownWith.get(doc)?.lines.get(id) ?? null
}
