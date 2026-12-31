// Every AWS command Lumopolis can run (docs/superpowers/specs/2026-12-30-cloud-layer-design.md, Safety). As in azCommands.ts,
// each builder below is one fixed, read-only command, awsRun.ts runs only what a builder made, and the turn-on screen's
// list comes from the same code.

export type AwsCommandId = 'profiles' | 'region' | 'stacks' | 'groups' | 'stack' | 'group' | 'services' | 'databases' | 'instances' | 'alarms' | 'metrics' | 'calls'
export interface AwsCommand { readonly id: AwsCommandId; readonly args: readonly string[]; readonly plain?: true }

const made = new WeakSet<AwsCommand>()
/** True only for the very object a builder below returned. */
export const isListed = (c: AwsCommand): boolean => made.has(c)
const make = (id: AwsCommandId, args: string[], plain = false): AwsCommand => {
  const c: AwsCommand = Object.freeze({ id, args: Object.freeze(args), ...(plain ? { plain: true as const } : {}) })
  made.add(c)
  return c
}

/** The regions offered to everyone; the profile's own is added to them. */
export const AWS_REGIONS: readonly string[] = [
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'af-south-1', 'ap-east-1', 'ap-east-2', 'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3', 'ap-south-1', 'ap-south-2',
  'ap-southeast-1', 'ap-southeast-2', 'ap-southeast-3', 'ap-southeast-4', 'ap-southeast-5', 'ap-southeast-6', 'ap-southeast-7', 'ca-central-1', 'ca-west-1',
  'eu-central-1', 'eu-central-2', 'eu-north-1', 'eu-south-1', 'eu-south-2', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'il-central-1', 'me-central-1', 'me-south-1', 'mx-central-1', 'sa-east-1',
]

// A letter, digit or _ first and never a colon, so no name can read as an option, a file or an address.
const PROFILE = /^[\p{L}\p{N}_][\p{L}\p{N}_.@+=,/ -]{0,127}$/u
const REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/
const STACK = /^[A-Za-z][A-Za-z0-9-]{0,127}$/
const GROUP = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,299}(\/[a-z0-9]{26})?$/
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,254}$/
const TARGET_GROUP = /^targetgroup\/[A-Za-z0-9-]{1,32}\/[0-9a-f]{16}$/

/** What reaches these came from the window or the cloud: a RegExp alone would read a number as its text. */
const checked = (rx: RegExp, what: string) => (v: string): string => { if (typeof v !== 'string' || !rx.test(v)) throw new Error(`Not an AWS ${what}`); return v }
const profile = checked(PROFILE, 'profile name')
const region = checked(REGION, 'region')
const stack = checked(STACK, 'stack name')
const group = checked(GROUP, 'resource group name')
const name = checked(NAME, 'name')
const targetGroup = checked(TARGET_GROUP, 'target group')
const time = (t: number): number => { if (!Number.isFinite(t)) throw new Error('Not a time'); return t }

export const MAX_SERVICES_ASKED = 10
const MAX_ITEMS = ['--max-items', '500']
/** `more` says there was more than MAX_ITEMS, which is not fetched. */
const page = (items: string): string => `{more:NextToken!=\`null\`,items:${items}}`
const LIVE = ['CREATE_COMPLETE', 'CREATE_IN_PROGRESS', 'CREATE_FAILED', 'ROLLBACK_COMPLETE', 'ROLLBACK_IN_PROGRESS', 'ROLLBACK_FAILED', 'UPDATE_COMPLETE', 'UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 'UPDATE_FAILED',
  'UPDATE_ROLLBACK_COMPLETE', 'UPDATE_ROLLBACK_IN_PROGRESS', 'UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS', 'UPDATE_ROLLBACK_FAILED', 'IMPORT_COMPLETE', 'IMPORT_IN_PROGRESS', 'IMPORT_ROLLBACK_COMPLETE', 'IMPORT_ROLLBACK_IN_PROGRESS', 'IMPORT_ROLLBACK_FAILED', 'DELETE_FAILED']
const PRIMARY = "deployments[?status=='PRIMARY']|[0]"
const COUNTS = 'count:SummaryStatistics.TotalCount,faults:SummaryStatistics.FaultStatistics.TotalCount,throttles:SummaryStatistics.ErrorStatistics.ThrottleCount,times:ResponseTimeHistogram[].[Value,Count]'

export interface Measured { functions: string[]; targetGroups: string[] }
/** Counts and times, an hour a value. The ids say whose they are: f0n is the first function's count, t0p95 the first target group's time. */
function metricQueries(m: Measured): string {
  const PERIOD = 3600
  const lambda = (i: number, fn: string, id: string, metric: string, stat: string): object =>
    ({ Id: `f${i}${id}`, MetricStat: { Metric: { Namespace: 'AWS/Lambda', MetricName: metric, Dimensions: [{ Name: 'FunctionName', Value: fn }] }, Period: PERIOD, Stat: stat } })
  const balancer = (i: number, tg: string, id: string, metric: string, stat: string): object =>
    ({ Id: `t${i}${id}`, Expression: `SEARCH('{AWS/ApplicationELB,LoadBalancer,TargetGroup} MetricName="${metric}" TargetGroup="${tg}"', '${stat}', ${PERIOD})` })
  return JSON.stringify([
    ...m.functions.flatMap((f, i) => [lambda(i, f, 'n', 'Invocations', 'Sum'), lambda(i, f, 'bad', 'Errors', 'Sum'), lambda(i, f, 'p95', 'Duration', 'p95')]),
    ...m.targetGroups.flatMap((t, i) => [balancer(i, t, 'n', 'RequestCount', 'Sum'), balancer(i, t, 'bad', 'HTTPCode_Target_5XX_Count', 'Sum'), balancer(i, t, 'p95', 'TargetResponseTime', 'p95')]),
  ])
}

// The arguments of each command, from values already checked (or, for the list people read, from blanks).
const ARGS = {
  profiles: () => ['configure', 'list-profiles'],
  region: (p: string) => ['configure', 'get', 'region', '--profile', p],
  stacks: () => ['cloudformation', 'list-stacks', '--stack-status-filter', ...LIVE, '--query', 'StackSummaries[].{name:StackName,status:StackStatus,nested:ParentId!=`null`}'],
  groups: () => ['resource-groups', 'list-groups', ...MAX_ITEMS, '--query', page('GroupIdentifiers[].GroupName')],
  stack: (s: string) => ['cloudformation', 'list-stack-resources', '--stack-name', s, '--query', 'StackResourceSummaries[].{logical:LogicalResourceId,ref:PhysicalResourceId,type:ResourceType,at:LastUpdatedTimestamp}'],
  group: (g: string) => ['resource-groups', 'list-group-resources', '--group', g, ...MAX_ITEMS, '--query', page('Resources[].Identifier.{ref:ResourceArn,type:ResourceType}')],
  services: (c: string, names: string[]) => ['ecs', 'describe-services', '--cluster', c, '--services', ...names, '--query', `services[].{name:serviceName,status:status,want:desiredCount,run:runningCount,at:${PRIMARY}.createdAt,rollout:${PRIMARY}.rolloutState,targets:loadBalancers[].targetGroupArn}`],
  databases: () => ['rds', 'describe-db-instances', ...MAX_ITEMS, '--query', page('DBInstances[].{name:DBInstanceIdentifier,cluster:DBClusterIdentifier,state:DBInstanceStatus}')],
  instances: () => ['ec2', 'describe-instance-status', '--include-all-instances', ...MAX_ITEMS, '--query', page('InstanceStatuses[].{ref:InstanceId,state:InstanceState.Name,instance:InstanceStatus.Status,system:SystemStatus.Status}')],
  alarms: () => ['cloudwatch', 'describe-alarms', '--state-value', 'ALARM', ...MAX_ITEMS, '--query', page("MetricAlarms[].{of:Dimensions[].[Name,Value],ofMath:Metrics[].MetricStat.Metric.Dimensions[].[Name,Value],actions:length(not_null(AlarmActions,`[]`)),scaling:length(not_null(AlarmActions,`[]`)[?contains(@,':autoscaling:')])}")],
  metrics: (queries: string, from: string, to: string) => ['cloudwatch', 'get-metric-data', '--metric-data-queries', queries, '--start-time', from, '--end-time', to, '--query', 'MetricDataResults[].{id:Id,values:Values}'],
  calls: (from: string, to: string) => ['xray', 'get-service-graph', '--start-time', from, '--end-time', to, '--query', `Services[].{ref:ReferenceId,name:Name,type:Type,calls:Edges[].{to:ReferenceId,${COUNTS}}}`],
}
const where = (p: string, r: string): string[] => ['--profile', p, '--region', r, '--output', 'json', '--no-cli-pager']
const DAY = 24 * 60 * 60 * 1000
const iso = (t: number): string => new Date(time(t)).toISOString()

export const awsProfiles = (): AwsCommand => make('profiles', ARGS.profiles(), true)
export const awsProfileRegion = (p: string): AwsCommand => make('region', ARGS.region(profile(p)), true)
const inRegion = (id: AwsCommandId, p: string, r: string, args: string[]): AwsCommand => make(id, [...args, ...where(profile(p), region(r))])
export const awsStacks = (p: string, r: string): AwsCommand => inRegion('stacks', p, r, ARGS.stacks())
export const awsGroups = (p: string, r: string): AwsCommand => inRegion('groups', p, r, ARGS.groups())
export const awsStackResources = (p: string, r: string, s: string): AwsCommand => inRegion('stack', p, r, ARGS.stack(stack(s)))
export const awsGroupResources = (p: string, r: string, g: string): AwsCommand => inRegion('group', p, r, ARGS.group(group(g)))
export function awsEcsServices(p: string, r: string, cluster: string, services: string[]): AwsCommand {
  if (services.length === 0 || services.length > MAX_SERVICES_ASKED) throw new Error(`Ask about one to ${MAX_SERVICES_ASKED} services`)
  return inRegion('services', p, r, ARGS.services(name(cluster), services.map(name)))
}
export const awsDatabases = (p: string, r: string): AwsCommand => inRegion('databases', p, r, ARGS.databases())
export const awsInstances = (p: string, r: string): AwsCommand => inRegion('instances', p, r, ARGS.instances())
export const awsAlarms = (p: string, r: string): AwsCommand => inRegion('alarms', p, r, ARGS.alarms())
/** Of the 24 hours before `now`. */
export const awsMetrics = (p: string, r: string, m: Measured, now: number): AwsCommand =>
  inRegion('metrics', p, r, ARGS.metrics(metricQueries({ functions: m.functions.map(name), targetGroups: m.targetGroups.map(targetGroup) }), iso(now - DAY), iso(now)))
/** Six hours at most between the two, which is X-Ray's own limit. */
export const awsCalls = (p: string, r: string, from: number, to: number): AwsCommand => inRegion('calls', p, r, ARGS.calls(...[from, to].map((t) => String(Math.floor(time(t) / 1000))) as [string, string]))

export interface ShownAwsCommand { id: AwsCommandId; command: string; why: string }
/** The list on the turn-on screen: the commands above, word for word, with blanks for the names. */
export function describeCommands(): ShownAwsCommand[] {
  const P = '<profile>', FROM = '<24 hours ago>', TO = '<now>'
  const words = (args: string[]): string => ['aws', ...args].map((a) => (/[\s"'`]/.test(a) && !/^<[^<>"]*>$/.test(a) ? JSON.stringify(a) : a)).join(' ')
  const line = (args: string[]): string => words([...args, ...where(P, '<region>')])
  return [
    { id: 'profiles', command: words(ARGS.profiles()), why: 'Lists the profiles of your AWS CLI, so you can choose one' },
    { id: 'region', command: words(ARGS.region(P)), why: 'Finds the region that profile uses' },
    { id: 'stacks', command: line(ARGS.stacks()), why: 'Lists its CloudFormation stacks, so you can choose' },
    { id: 'groups', command: line(ARGS.groups()), why: 'Lists its resource groups, so you can choose' },
    { id: 'stack', command: line(ARGS.stack('<stack>')), why: 'Lists the services in a stack: name, type and when each was last changed' },
    { id: 'group', command: line(ARGS.group('<group>')), why: 'Lists the services in a resource group: name and type' },
    { id: 'services', command: line(ARGS.services('<cluster>', ['<service>'])), why: 'Shows whether each ECS service is running and when it was last deployed' },
    { id: 'databases', command: line(ARGS.databases()), why: 'Shows whether each database is up' },
    { id: 'instances', command: line(ARGS.instances()), why: 'Shows whether each virtual machine is up' },
    { id: 'alarms', command: line(ARGS.alarms()), why: 'Finds the services with an alarm that is on now' },
    { id: 'metrics', command: line(ARGS.metrics(metricQueries({ functions: ['<function>'], targetGroups: ['<target group>'] }), FROM, TO)), why: 'Counts and times of the last 24 hours: requests, failures and how long they took. AWS charges a little for each metric read' },
    { id: 'calls', command: line(ARGS.calls('<start>', '<end>')), why: 'Counts and times of calls between your services, where X-Ray traces them. No trace is read' },
  ]
}
