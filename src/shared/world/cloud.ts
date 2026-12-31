// The cloud layer's snapshot (docs/superpowers/specs/2026-12-30-cloud-layer-design.md): what the person's cloud said about
// the app at one moment. Held in memory only; never stored with a world and never exported.

import type { WorldDoc, WorldEdge } from './types'

export type CloudState = 'up' | 'degraded' | 'down' | 'stopped' | 'unknown'
export interface CloudService {
  /** The cloud's own id, lower case. */
  id: string; name: string; kind: string; region: string; state: CloudState
  /** When it was last deployed, and whether that deploy failed. */
  deployedAt?: number; deployFailed?: true
}
export interface CloudTiming { count: number; failed: number; p95Ms: number }
/** One app as Application Insights measured it over the last 24 hours. Names, counts and times only. */
export interface CloudApp {
  name: string; requests: number; failed: number; p95Ms: number
  operations: (CloudTiming & { name: string })[]
  calls: (CloudTiming & { target: string; kind: string })[]
  errors: { type: string; count: number; last?: number }[]
}
/** A part of the answer that is missing or cut short, and why ('more': there was more than is read). */
export interface CloudProblem { part: string; kind: string }
export interface CloudSnapshot { at: number; services: CloudService[]; apps: CloudApp[]; problems: CloudProblem[] }
export interface CloudChoices { subscriptions: { id: string; name: string }[]; groups: string[] }
/** What the window shows of the cloud layer for one world: whether it is on, the commands it may run, and what it last read. */
export interface CloudInfo {
  on: boolean
  commands: { command: string; why: string }[]
  place: { subscription: string; groups: string[] } | null
  snapshot: CloudSnapshot | null
  /** A refresh is running for this world. */
  busy: boolean
}
export const MAX_CLOUD_GROUPS = 5

const MINUTES = 24 * 60
const MAX_ORBS = 24
const ORB_PREFIX = 'cloud:'
const RING_GAP = 30
const RING_Y = 12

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

/** The world with the snapshot drawn over it: how busy and how slow its parts are, the services around them, and lines for
 *  the calls that were measured. The world passed in is never changed, and is returned as it is when nothing is added. */
export function withCloud(doc: WorldDoc, snap: CloudSnapshot | null): WorldDoc {
  if (!snap) return doc
  const match = matchCloud(doc, snap)
  const partOfApp = new Map(Object.entries(match.parts).flatMap(([id, p]) => p.apps.map((a) => [a, id] as const)))
  const partOfName = partsByName(doc)
  const free = new Set(match.unmatched.services)
  const serviceByName = new Map(snap.services.filter((s) => free.has(s.id)).map((s) => [s.name.toLowerCase(), s]))
  const live: Record<string, { rate: number; latencyMs: number }> = {}

  // What each part calls, added up per target: another part, or a service of the snapshot. A target is a host name, whose
  // first label is the service's own name. One that is neither (a payment provider, say) is not drawn.
  const calls = new Map<string, { from: string; to: string; apps: Set<string>; count: number; failed: number; p95Ms: number }>()
  const callsTo = new Map<string, number>()
  for (const a of snap.apps) {
    const from = partOfApp.get(a.name)
    if (from === undefined) continue
    live[from] = { rate: perMinute(a.requests) + (live[from]?.rate ?? 0), latencyMs: Math.max(a.p95Ms, live[from]?.latencyMs ?? 0) }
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
    live[id] = { rate, latencyMs: c.p95Ms }
    if (known) continue
    edges.push({
      id, from: c.from, to: c.to, cargo: 'cloud', label: 'calls', tech: [], why: [], rate: rateText(rate), twoWay: false, claims: [],
      how: [{ text: `Called ${many(c.count)} times in the last 24 hours, ${many(c.failed)} of them failed. 95 % took ${many(c.p95Ms)} ms or less.`, state: 'verified', evidence: [...c.apps].map((a) => ({ kind: 'metric' as const, ref: `Application Insights: ${a}` })) }],
    })
  }
  if (Object.keys(live).length === 0 && orbs.length === 0) return doc

  const out: WorldDoc = { ...doc, layers: { ...doc.layers, live } }
  if (edges.length > 0) {
    out.edges = [...doc.edges, ...edges]
    out.cargo = { ...doc.cargo, cloud: { shape: 'sphere', color: '#5aa9ff', label: 'Measured calls' } }
  }
  if (orbs.length > 0) {
    const far = Math.max(0, ...Object.values(doc.layout.positions).map((p) => Math.hypot(p[0], p[2])))
    const at = (i: number): [number, number, number] => {
      const angle = (2 * Math.PI * (i + 0.5)) / orbs.length
      return [Math.round((far + RING_GAP) * Math.cos(angle) * 100) / 100, RING_Y, Math.round((far + RING_GAP) * Math.sin(angle) * 100) / 100]
    }
    out.externals = [...doc.externals, ...orbs.map((o) => ({ ...o, kind: 'service' as const, fog: false }))]
    out.layout = { ...doc.layout, positions: { ...doc.layout.positions, ...Object.fromEntries(orbs.map((o, i) => [o.id, at(i)])) } }
  }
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
