// Asks the listed commands about the chosen resource groups and makes one CloudSnapshot of their answers. Only listing the
// services themselves can fail the whole: anything else that fails, or that has more than is read, is noted in `problems`
// and the rest is shown. Output of an unexpected shape is skipped, never trusted.
import { MAX_CLOUD_GROUPS, type CloudApp, type CloudChoices, type CloudProblem, type CloudService, type CloudSnapshot, type CloudState, type CloudTiming } from '../../../shared/world/cloud'
import { azAccounts, azDeployments, azGroups, azHealth, azInsightsApps, azPerformance, azResources, azSites, type AzCommand, type AzCommandId } from './azCommands'
import { CloudError, type AzRunner } from './azRun'

const MAX_SERVICES = 500
const MAX_APPS = 30
const MAX_INSIGHTS = 5
const MAX_NAME = 200
const DEPLOY_FAILED = 3

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : [])
const str = (v: unknown): string => (typeof v === 'string' ? v.slice(0, MAX_NAME) : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)
const time = (v: unknown): number | undefined => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : undefined }
const byName = (a: { name: string }, z: { name: string }): number => (a.name < z.name ? -1 : a.name > z.name ? 1 : 0)

/** Parts of the plumbing nobody looks for on a map of their app. */
const HIDDEN = /^microsoft\.(insights|alertsmanagement|portal|operationalinsights|managedidentity|web\/(certificates|connections|serverfarms)|network\/(networkinterfaces|networksecuritygroups|publicipaddresses|privateendpoints|privatednszones|networkwatchers|virtualnetworks|routetables)|compute\/(disks|snapshots|sshpublickeys|virtualmachines\/extensions))(\/|$)/i
const KINDS: Record<string, string> = {
  'microsoft.web/sites': 'Web app', 'microsoft.web/staticsites': 'Static web app', 'microsoft.app/containerapps': 'Container app', 'microsoft.app/managedenvironments': 'Container apps environment',
  'microsoft.containerservice/managedclusters': 'Kubernetes cluster', 'microsoft.containerregistry/registries': 'Container registry', 'microsoft.compute/virtualmachines': 'Virtual machine',
  'microsoft.sql/servers': 'SQL server', 'microsoft.sql/servers/databases': 'SQL database', 'microsoft.documentdb/databaseaccounts': 'Cosmos DB', 'microsoft.dbforpostgresql/flexibleservers': 'PostgreSQL',
  'microsoft.dbformysql/flexibleservers': 'MySQL', 'microsoft.cache/redis': 'Redis cache', 'microsoft.storage/storageaccounts': 'Storage', 'microsoft.keyvault/vaults': 'Key vault',
  'microsoft.servicebus/namespaces': 'Service Bus', 'microsoft.eventhub/namespaces': 'Event Hubs', 'microsoft.eventgrid/topics': 'Event Grid', 'microsoft.signalrservice/signalr': 'SignalR',
  'microsoft.apimanagement/service': 'API Management', 'microsoft.cdn/profiles': 'Front Door', 'microsoft.search/searchservices': 'AI Search', 'microsoft.cognitiveservices/accounts': 'AI services', 'microsoft.logic/workflows': 'Logic app',
}
function kindOf(type: string, kind: string): string {
  const t = type.toLowerCase()
  if (t === 'microsoft.web/sites' && /functionapp/i.test(kind)) return 'Function app'
  if (Object.prototype.hasOwnProperty.call(KINDS, t)) return KINDS[t]!
  const last = (type.split('/').pop() ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return last.charAt(0).toUpperCase() + last.slice(1)
}
const HEALTH: Record<string, CloudState> = { available: 'up', degraded: 'degraded', unavailable: 'down' }
const HEALTH_TAIL = /\/providers\/microsoft\.resourcehealth\/.*$/i

export async function readChoices(az: AzRunner, subscription?: string, signal?: AbortSignal): Promise<CloudChoices> {
  const [accounts, groups] = await Promise.all([az.run(azAccounts(), signal), subscription ? az.run(azGroups(subscription), signal) : []])
  const subscriptions = recs(accounts).filter((a) => a.state === 'Enabled' && str(a.id) && str(a.name))
    .sort((a, z) => Number(z.isDefault === true) - Number(a.isDefault === true) || byName({ name: str(a.name) }, { name: str(z.name) }))
    .map((a) => ({ id: str(a.id), name: str(a.name) }))
  return { subscriptions, groups: recs(groups).map((g) => str(g.name)).filter(Boolean).sort() }
}

export async function readCloud(az: AzRunner, where: { subscription: string; groups: string[] }, now: () => number, signal?: AbortSignal): Promise<CloudSnapshot> {
  const { subscription, groups } = where
  if (groups.length === 0 || groups.length > MAX_CLOUD_GROUPS) throw new Error(`Choose one to ${MAX_CLOUD_GROUPS} resource groups`)
  const problems = new Map<string, CloudProblem>()
  const note = (part: AzCommandId, kind: string): void => { problems.set(`${part} ${kind}`, { part, kind }) }
  /** A command whose failure leaves a gap, not a failure of the whole. A cancel stops everything. */
  const ask = async (cmd: AzCommand): Promise<unknown> => {
    try { return await az.run(cmd, signal) } catch (e) {
      if (e instanceof CloudError && e.kind === 'cancelled') throw e
      note(cmd.id, e instanceof CloudError ? e.kind : 'failed')
      return null
    }
  }
  const items = async (cmd: AzCommand): Promise<Rec[]> => {
    const out = await ask(cmd)
    if (!isRec(out)) return []
    if (out.more === true) note(cmd.id, 'more')
    return recs(out.items)
  }

  const services = new Map<string, CloudService>()
  const states = new Map<string, CloudState>()
  const sites: { id: string; group: string; name: string }[] = []
  const insights = new Set<string>()
  await Promise.all(groups.flatMap((g) => [
    az.run(azResources(subscription, g), signal).then((out) => {
      for (const r of recs(out)) {
        const id = str(r.id).toLowerCase(), type = str(r.type), name = str(r.name)
        if (!id || !name || !type || HIDDEN.test(type) || services.has(id)) continue
        if (services.size >= MAX_SERVICES) { note('resources', 'more'); break }
        services.set(id, { id, name, kind: kindOf(type, str(r.kind)), region: str(r.location), state: 'unknown' })
      }
    }),
    items(azHealth(subscription, g)).then((list) => {
      for (const h of list) {
        const id = str(h.id).toLowerCase().replace(HEALTH_TAIL, ''), state = HEALTH[str(h.state).toLowerCase()]
        // The app's own Running or Stopped, read below, says more than "the platform is fine".
        if (state && states.get(id) !== 'stopped') states.set(id, state)
      }
    }),
    items(azSites(subscription, g)).then((list) => {
      for (const s of list) {
        const id = str(s.id).toLowerCase(), name = str(s.name)
        if (!id || !name || sites.some((x) => x.id === id)) continue
        sites.push({ id, group: g, name })
        if (/^stopped$/i.test(str(s.state))) states.set(id, 'stopped')
        else if (/^running$/i.test(str(s.state)) && !states.has(id)) states.set(id, 'up')
      }
    }),
    items(azInsightsApps(subscription, g)).then((list) => { for (const i of list) if (str(i.appId)) insights.add(str(i.appId)) }),
  ]))

  const deploys = new Map<string, { at: number; failed: boolean }>()
  const apps = new Map<string, CloudApp>()
  /** One command built from a name the cloud gave: a name the list refuses is a gap too. */
  const built = (part: AzCommandId, make: () => AzCommand): AzCommand | null => { try { return make() } catch { note(part, 'failed'); return null } }
  if (sites.length > MAX_APPS) note('deployments', 'more')
  if (insights.size > MAX_INSIGHTS) note('performance', 'more')
  await Promise.all([
    ...sites.slice(0, MAX_APPS).map(async (s) => {
      const cmd = built('deployments', () => azDeployments(subscription, s.group, s.name))
      for (const d of cmd ? await items(cmd) : []) {
        const at = time(d.at)
        if (at !== undefined && at > (deploys.get(s.id)?.at ?? 0)) deploys.set(s.id, { at, failed: d.status === DEPLOY_FAILED })
      }
    }),
    ...[...insights].slice(0, MAX_INSIGHTS).map(async (i) => {
      const cmd = built('performance', () => azPerformance(i))
      if (cmd) addPerformance(apps, await ask(cmd))
    }),
  ])

  for (const s of services.values()) {
    s.state = states.get(s.id) ?? 'unknown'
    const d = deploys.get(s.id)
    if (d) { s.deployedAt = d.at; if (d.failed) s.deployFailed = true }
  }
  return { at: now(), services: [...services.values()].sort(byName), apps: [...apps.values()].sort(byName), problems: [...problems.values()] }
}

function addPerformance(apps: Map<string, CloudApp>, out: unknown): void {
  if (!isRec(out) || !Array.isArray(out.columns) || !Array.isArray(out.rows)) return
  const columns = out.columns
  for (const row of out.rows) {
    if (!Array.isArray(row)) continue
    const cell = (name: string): unknown => row[columns.indexOf(name)]
    const role = str(cell('role')), name = str(cell('name')), part = cell('part')
    const t: CloudTiming = { count: num(cell('n')), failed: num(cell('bad')), p95Ms: num(cell('p95')) }
    if (!role || t.count === 0) continue
    const app = apps.get(role) ?? { name: role, requests: 0, failed: 0, p95Ms: 0, operations: [], calls: [], errors: [] }
    apps.set(role, app)
    if (part === 'role') {
      app.requests += t.count
      app.failed += t.failed
      app.p95Ms = Math.max(app.p95Ms, t.p95Ms)
    } else if (part === 'operation' && name) app.operations.push({ name, ...t })
    // A database call's target is "server | database"; the server is what the map can show.
    else if (part === 'call' && name) app.calls.push({ target: name.split(' | ')[0]!, kind: str(cell('kind')), ...t })
    else if (part === 'error' && name) { const last = time(cell('last')); app.errors.push({ type: name, count: t.count, ...(last === undefined ? {} : { last }) }) }
  }
}
