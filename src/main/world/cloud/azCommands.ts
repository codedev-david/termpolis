// Every Azure command Lumopolis can run (docs/superpowers/specs/2026-12-30-cloud-layer-design.md, Safety). There is no function
// here that takes a verb or an address: each builder below is one fixed, read-only command, and azRun.ts runs only what a
// builder made. The turn-on screen's list comes from the same code, so it cannot differ from what runs.

export type AzCommandId = 'version' | 'accounts' | 'groups' | 'resources' | 'health' | 'sites' | 'deployments' | 'insights' | 'performance'
export interface AzCommand { readonly id: AzCommandId; readonly args: readonly string[] }

const made = new WeakSet<AzCommand>()
/** True only for the very object a builder below returned. */
export const isListed = (c: AzCommand): boolean => made.has(c)

const make = (id: AzCommandId, args: string[]): AzCommand => {
  const c: AzCommand = Object.freeze({ id, args: Object.freeze([...args, '-o', 'json', '--only-show-errors']) })
  made.add(c)
  return c
}

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
// Azure's own rule for a resource group, with a letter, digit, _ or ( first, so a name can never read as an option or a path.
const GROUP = /^[\p{L}\p{N}_(][\p{L}\p{N}_().-]{0,89}$/u
const APP = /^[a-z0-9][a-z0-9-]{0,59}$/i

/** What reaches these came from the window or the cloud: a RegExp alone would read a number as its text. */
const fits = (rx: RegExp, v: unknown): boolean => typeof v === 'string' && rx.test(v)
const subscription = (s: string): string => { if (!fits(GUID, s)) throw new Error('Not an Azure subscription id'); return s }
const group = (g: string): string => { if (!fits(GROUP, g)) throw new Error('Not an Azure resource group name'); return g }
const app = (a: string): string => { if (!fits(APP, a)) throw new Error('Not an Azure app name'); return a }
const insightsId = (i: string): string => { if (!fits(GUID, i)) throw new Error('Not an Application Insights id'); return i }

const get = (url: string, query: string, more: string[] = []): string[] => ['rest', '--method', 'get', '--url', url, ...more, '--query', query]
const arm = (s: string, g: string, path: string, version: string): string =>
  `https://management.azure.com/subscriptions/${s}/resourceGroups/${g}/providers/${path}?api-version=${version}`
/** `more` says the answer had another page, which is not fetched. */
const page = (fields: string): string => `{more:nextLink!=\`null\`,items:value[].{${fields}}}`

const INSIGHTS = 'https://api.applicationinsights.io'
/** One question over the last 24 hours: requests, slowest operations, calls to other services and errors, as counts and times. */
const KQL = [
  'union',
  '(requests | where timestamp > ago(24h) | summarize n=sum(itemCount), bad=sumif(itemCount, tobool(success) == false), p95=toreal(percentilew(duration, itemCount, 95)) by role=cloud_RoleName | extend part="role", name="", kind=""),',
  '(requests | where timestamp > ago(24h) | summarize n=sum(itemCount), bad=sumif(itemCount, tobool(success) == false), p95=toreal(percentilew(duration, itemCount, 95)) by role=cloud_RoleName, name=operation_Name | top 100 by p95 | extend part="operation", kind=""),',
  '(dependencies | where timestamp > ago(24h) | summarize n=sum(itemCount), bad=sumif(itemCount, tobool(success) == false), p95=toreal(percentilew(duration, itemCount, 95)) by role=cloud_RoleName, name=target, kind=type | top 200 by n | extend part="call"),',
  '(exceptions | where timestamp > ago(24h) | summarize n=sum(itemCount), last=max(timestamp) by role=cloud_RoleName, name=type | top 200 by n | extend part="error", kind="")',
  '| project part, role, name, kind, n, bad, p95, last',
].join(' ')

// The arguments of each command, from values already checked (or, for the list people read, from blanks).
const ARGS = {
  version: () => ['version'],
  accounts: () => ['account', 'list', '--query', '[].{id:id,name:name,isDefault:isDefault,state:state}'],
  groups: (s: string) => ['group', 'list', '--subscription', s, '--query', '[].{name:name,location:location}'],
  resources: (s: string, g: string) => ['resource', 'list', '--subscription', s, '--resource-group', g, '--query', '[].{id:id,name:name,type:type,kind:kind,location:location}'],
  health: (s: string, g: string) => get(arm(s, g, 'Microsoft.ResourceHealth/availabilityStatuses', '2025-05-01'), page('id:id,state:properties.availabilityState,since:properties.occuredTime')),
  sites: (s: string, g: string) => get(arm(s, g, 'Microsoft.Web/sites', '2024-04-01'), page('id:id,name:name,kind:kind,state:properties.state')),
  deployments: (s: string, g: string, a: string) => get(arm(s, g, `Microsoft.Web/sites/${a}/deployments`, '2024-04-01'), page('at:properties.end_time,status:properties.status,active:properties.active')),
  insights: (s: string, g: string) => get(arm(s, g, 'Microsoft.Insights/components', '2020-02-02'), page('id:id,name:name,appId:properties.AppId')),
  performance: (i: string, kql: string) => get(`${INSIGHTS}/v1/apps/${i}/query?query=${kql}`, 'tables[0].{columns:columns[].name,rows:rows}', ['--resource', INSIGHTS]),
}

export const azVersion = (): AzCommand => make('version', ARGS.version())
export const azAccounts = (): AzCommand => make('accounts', ARGS.accounts())
export const azGroups = (s: string): AzCommand => make('groups', ARGS.groups(subscription(s)))
export const azResources = (s: string, g: string): AzCommand => make('resources', ARGS.resources(subscription(s), group(g)))
export const azHealth = (s: string, g: string): AzCommand => make('health', ARGS.health(subscription(s), encodeURIComponent(group(g))))
export const azSites = (s: string, g: string): AzCommand => make('sites', ARGS.sites(subscription(s), encodeURIComponent(group(g))))
export const azDeployments = (s: string, g: string, a: string): AzCommand => make('deployments', ARGS.deployments(subscription(s), encodeURIComponent(group(g)), app(a)))
export const azInsightsApps = (s: string, g: string): AzCommand => make('insights', ARGS.insights(subscription(s), encodeURIComponent(group(g))))
export const azPerformance = (i: string): AzCommand => make('performance', ARGS.performance(insightsId(i), encodeURIComponent(KQL)))

export interface ShownCommand { id: AzCommandId; command: string; why: string }
/** The list on the turn-on screen: the commands above, word for word, with blanks for the names. */
export function describeCommands(): ShownCommand[] {
  const S = '<subscription>', G = '<group>', A = '<app>'
  const line = (args: string[]): string => ['az', ...args, '-o', 'json', '--only-show-errors'].map((a) => (/[\s"'`]/.test(a) ? JSON.stringify(a) : a)).join(' ')
  return [
    { id: 'version', command: line(ARGS.version()), why: 'Checks that the Azure CLI is installed' },
    { id: 'accounts', command: line(ARGS.accounts()), why: 'Lists your subscriptions, so you can choose one' },
    { id: 'groups', command: line(ARGS.groups(S)), why: 'Lists its resource groups, so you can choose' },
    { id: 'resources', command: line(ARGS.resources(S, G)), why: 'Lists the services in a group: name, type and region' },
    { id: 'health', command: line(ARGS.health(S, G)), why: 'Shows whether each service is up' },
    { id: 'sites', command: line(ARGS.sites(S, G)), why: 'Shows whether each app is running or stopped' },
    { id: 'deployments', command: line(ARGS.deployments(S, G, A)), why: 'Shows when an app was last deployed' },
    { id: 'insights', command: line(ARGS.insights(S, G)), why: 'Finds the Application Insights that measures your apps' },
    { id: 'performance', command: line(ARGS.performance('<application insights id>', KQL)), why: 'Counts and times of the last 24 hours: requests, slow operations, calls to other services and errors. No log text' },
  ]
}
