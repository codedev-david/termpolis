// Asks the listed Azure commands about the chosen resource groups and makes one CloudSnapshot of their answers.
import type { CloudApp, CloudChoices, CloudPlace, CloudService, CloudSnapshot, CloudState, CloudTiming } from '../../../shared/world/cloud'
import { azAccounts, azDeployments, azGroups, azHealth, azInsightsApps, azPerformance, azResources, azSites, describeCommands, type AzCommand } from './azCommands'
import { byName, checkGroups, gapKeeper, isRec, num, recs, str, time, type CloudReader } from './cloudAnswer'
import { CloudError, type CloudRunner } from './cloudRun'

const MAX_SERVICES = 500
const MAX_APPS = 30
const MAX_INSIGHTS = 5
const DEPLOY_FAILED = 3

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
  const last = type.split('/').pop()!.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return last.charAt(0).toUpperCase() + last.slice(1)
}
const HEALTH: Record<string, CloudState> = { available: 'up', degraded: 'degraded', unavailable: 'down' }
const HEALTH_TAIL = /\/providers\/microsoft\.resourcehealth\/.*$/i

async function readChoices(az: CloudRunner<AzCommand>, subscription?: string, signal?: AbortSignal): Promise<CloudChoices> {
  const [accounts, groups] = await Promise.all([az.run(azAccounts(), signal), subscription ? az.run(azGroups(subscription), signal) : []])
  // Signed out, `az account list` does not fail: it answers with an empty list.
  if (Array.isArray(accounts) && accounts.length === 0) throw new CloudError('signed-out')
  const enabled = recs(accounts).filter((a) => a.state === 'Enabled' && str(a.id) && str(a.name))
    .sort((a, z) => Number(z.isDefault === true) - Number(a.isDefault === true) || byName({ name: str(a.name) }, { name: str(z.name) }))
    .map((a) => ({ id: str(a.id), name: str(a.name) }))
  return { accounts: enabled, regions: [], region: '', groups: recs(groups).map((g) => str(g.name)).filter(Boolean).sort(), problems: [] }
}

async function read(az: CloudRunner<AzCommand>, { account: subscription, groups }: CloudPlace, now: () => number, signal?: AbortSignal): Promise<CloudSnapshot> {
  checkGroups(groups)
  const { note, ask, items, problems } = gapKeeper(az, signal)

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
    items('health', () => azHealth(subscription, g)).then((list) => {
      for (const h of list) {
        const id = str(h.id).toLowerCase().replace(HEALTH_TAIL, ''), state = HEALTH[str(h.state).toLowerCase()]
        // The app's own Running or Stopped, read below, says more than "the platform is fine".
        if (state && states.get(id) !== 'stopped') states.set(id, state)
      }
    }),
    items('sites', () => azSites(subscription, g)).then((list) => {
      for (const s of list) {
        const id = str(s.id).toLowerCase(), name = str(s.name)
        if (!id || !name || sites.some((x) => x.id === id)) continue
        sites.push({ id, group: g, name })
        if (/^stopped$/i.test(str(s.state))) states.set(id, 'stopped')
        else if (/^running$/i.test(str(s.state)) && !states.has(id)) states.set(id, 'up')
      }
    }),
    items('insights', () => azInsightsApps(subscription, g)).then((list) => { for (const i of list) if (str(i.appId)) insights.add(str(i.appId)) }),
  ]))

  const deploys = new Map<string, { at: number; failed: boolean }>()
  const apps = new Map<string, CloudApp>()
  if (sites.length > MAX_APPS) note('deployments', 'more')
  if (insights.size > MAX_INSIGHTS) note('performance', 'more')
  await Promise.all([
    ...sites.slice(0, MAX_APPS).map(async (s) => {
      for (const d of await items('deployments', () => azDeployments(subscription, s.group, s.name))) {
        const at = time(d.at)
        if (at !== undefined && at > (deploys.get(s.id)?.at ?? 0)) deploys.set(s.id, { at, failed: d.status === DEPLOY_FAILED })
      }
    }),
    ...[...insights].slice(0, MAX_INSIGHTS).map(async (i) => addPerformance(apps, await ask('performance', () => azPerformance(i)))),
  ])

  for (const s of services.values()) {
    s.state = states.get(s.id) ?? 'unknown'
    const d = deploys.get(s.id)
    if (d) { s.deployedAt = d.at; if (d.failed) s.deployFailed = true }
  }
  return { cloud: 'azure', at: now(), services: [...services.values()].sort(byName), apps: [...apps.values()].sort(byName), problems: problems() }
}

export const azureCloud = (az: CloudRunner<AzCommand>): CloudReader => ({
  id: 'azure',
  commands: () => describeCommands().map(({ command, why }) => ({ command, why })),
  check: ({ account, groups }) => { for (const g of groups) azResources(account, g) },
  choices: (account, _region, signal) => readChoices(az, account, signal),
  read: (place, now, signal) => read(az, place, now, signal),
})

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
