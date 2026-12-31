// Asks the listed AWS commands about the chosen stacks and resource groups and makes one CloudSnapshot of their answers.
import type { CloudApp, CloudChoices, CloudPlace, CloudService, CloudSnapshot, CloudState } from '../../../shared/world/cloud'
import {
  AWS_REGIONS, MAX_SERVICES_ASKED, awsAlarms, awsCalls, awsDatabases, awsEcsServices, awsGroupResources, awsGroups, awsInstances, awsMetrics, awsProfileRegion, awsProfiles,
  awsStackResources, awsStacks, describeCommands, type AwsCommand, type Measured,
} from './awsCommands'
import { byName, checkGroups, gapKeeper, num, recs, str, time, type CloudReader, type Rec } from './cloudAnswer'
import { CloudError, type CloudRunner } from './cloudRun'

const MAX_SERVICES = 500
const MAX_NESTED = 20
const MAX_ECS = 30
const MAX_FUNCTIONS = 30
const FUNCTIONS_ASKED = 20
const MAX_TARGET_GROUPS = 30
/** CloudWatch answers 50 searches a second, three a target group. */
const TARGET_GROUPS_ASKED = 10
const MAX_TRACED = 30
/** An ARN or an address is longer than the name in it. */
const MAX_REF = 2048
const HOUR = 60 * 60 * 1000

/** What is shown of a stack; anything else is plumbing. `back`: how far from the end of its ARN or address the name is.
 *  `opaque`: its id says nothing to a person, so the name the stack gives it is shown. `code`: changing it is a deploy.
 *  `alarm`: the CloudWatch dimension that names it. */
interface Shown { kind: string; back?: 2; opaque?: true; code?: true; alarm?: string }
const CLUSTER: Shown = { kind: 'Database cluster', alarm: 'DBClusterIdentifier' }
const TYPES = new Map<string, Shown>(Object.entries({
  'AWS::Lambda::Function': { kind: 'Lambda function', code: true, alarm: 'FunctionName' },
  'AWS::ECS::Service': { kind: 'ECS service', code: true },
  'AWS::EC2::Instance': { kind: 'Virtual machine', opaque: true, alarm: 'InstanceId' },
  'AWS::RDS::DBInstance': { kind: 'RDS database', alarm: 'DBInstanceIdentifier' },
  'AWS::RDS::DBCluster': CLUSTER, 'AWS::DocDB::DBCluster': CLUSTER, 'AWS::Neptune::DBCluster': CLUSTER,
  'AWS::DynamoDB::Table': { kind: 'DynamoDB table', alarm: 'TableName' }, 'AWS::DynamoDB::GlobalTable': { kind: 'DynamoDB table', alarm: 'TableName' },
  'AWS::S3::Bucket': { kind: 'S3 bucket', alarm: 'BucketName' },
  'AWS::SQS::Queue': { kind: 'SQS queue', alarm: 'QueueName' },
  'AWS::SNS::Topic': { kind: 'SNS topic', alarm: 'TopicName' },
  'AWS::ApiGateway::RestApi': { kind: 'API Gateway', opaque: true }, 'AWS::ApiGatewayV2::Api': { kind: 'API Gateway', opaque: true, alarm: 'ApiId' },
  'AWS::ElasticLoadBalancingV2::LoadBalancer': { kind: 'Load balancer', back: 2, alarm: 'LoadBalancer' },
  'AWS::CloudFront::Distribution': { kind: 'CloudFront', opaque: true, alarm: 'DistributionId' },
  'AWS::ElastiCache::CacheCluster': { kind: 'ElastiCache', alarm: 'CacheClusterId' }, 'AWS::ElastiCache::ReplicationGroup': { kind: 'ElastiCache', alarm: 'ReplicationGroupId' }, 'AWS::ElastiCache::ServerlessCache': { kind: 'ElastiCache' },
  'AWS::StepFunctions::StateMachine': { kind: 'Step Functions', alarm: 'StateMachineArn' },
  'AWS::Events::EventBus': { kind: 'EventBridge bus', alarm: 'EventBusName' },
  'AWS::Kinesis::Stream': { kind: 'Kinesis stream', alarm: 'StreamName' },
  'AWS::MSK::Cluster': { kind: 'Kafka cluster', back: 2, alarm: 'Cluster Name' },
  'AWS::OpenSearchService::Domain': { kind: 'OpenSearch', alarm: 'DomainName' },
  'AWS::EKS::Cluster': { kind: 'Kubernetes cluster' },
  'AWS::AppRunner::Service': { kind: 'App Runner', back: 2, code: true, alarm: 'ServiceName' },
  'AWS::ElasticBeanstalk::Environment': { kind: 'Elastic Beanstalk', code: true, alarm: 'EnvironmentName' },
  'AWS::AppSync::GraphQLApi': { kind: 'AppSync API', opaque: true, alarm: 'GraphQLAPIId' },
  'AWS::Cognito::UserPool': { kind: 'Cognito user pool', opaque: true, alarm: 'UserPool' },
  'AWS::Redshift::Cluster': { kind: 'Redshift', alarm: 'ClusterIdentifier' },
} satisfies Record<string, Shown>))
const NESTED = 'AWS::CloudFormation::Stack'
const pieces = (ref: string): string[] => ref.split(/[:/]/).filter(Boolean)
/** The last piece of an ARN or an address, or the one `back` from the end; a plain name is itself. */
const pieceOf = (ref: string, back = 1): string => { const p = pieces(ref); return p[p.length - back] ?? p[0] ?? '' }
/** The part of an ECS service's ARN after "service/": "cluster/name", or only the name in the old form. */
const ecsRef = (ref: string): string => ref.replace(/^.*:service\//, '')

/** A service with what is needed to ask about it. */
interface Found extends CloudService { type: string; ref: string; shown: Shown }

const dbState = (word: string): CloudState =>
  /^stopp(ed|ing)$/.test(word) ? 'stopped'
    : /^(failed|storage-full|restore-error|incompatible-.*|inaccessible-.*)$/.test(word) ? 'down'
    : /^(available|backing-up|modifying|storage-optimization|configuring-.*)$/.test(word) ? 'up' : 'unknown'
const ofAll = (states: CloudState[]): CloudState => (states.length === 0 ? 'unknown' : states.every((s) => s === states[0]) ? states[0]! : 'degraded')
function ecsState(s: Rec): CloudState {
  if (s.status !== 'ACTIVE') return 'stopped'
  if (typeof s.want !== 'number' || typeof s.run !== 'number') return 'unknown'
  return s.want === 0 ? 'stopped' : s.run === 0 ? 'down' : s.run < s.want ? 'degraded' : 'up'
}
function machineState(m: Rec): CloudState {
  if (/^(stopp|terminat|shutting)/.test(str(m.state))) return 'stopped'
  if (m.instance === 'impaired' || m.system === 'impaired') return 'down'
  return m.instance === 'ok' && m.system === 'ok' ? 'up' : 'unknown'
}
/** An import or a refused deletion changed no code. */
const badDeploy = (status: string): boolean => /FAILED|ROLLBACK/.test(status) && !/^(IMPORT_|DELETE_)/.test(status)

/** What was read of one id of the metrics: an id a search made answers once a series. */
interface Sums { n: number; bad: number; p95: number; seen: boolean }
function sumsOf(out: unknown): Map<string, Sums> {
  const sums = new Map<string, Sums>()
  for (const r of recs(out)) {
    const [, id, what] = /^([ft]\d+)(n|bad|p95)$/.exec(str(r.id)) ?? []
    if (!id) continue
    const s = sums.get(id) ?? { n: 0, bad: 0, p95: 0, seen: false }
    const values = (Array.isArray(r.values) ? r.values : []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    if (what === 'p95') s.p95 = Math.max(s.p95, ...values)
    else s[what as 'n' | 'bad'] += values.reduce((a, b) => a + b, 0)
    if (what === 'n') s.seen = true
    sums.set(id, s)
  }
  return sums
}
const chunks = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))
const pairsOf = (v: unknown): [string, string][] => (Array.isArray(v) ? v : []).filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string')

async function read(aws: CloudRunner<AwsCommand>, place: CloudPlace, now: () => number, signal?: AbortSignal): Promise<CloudSnapshot> {
  const { account: p, groups } = place, r = place.region!, at = now()
  checkGroups(groups)
  const { note, ask, itemsOf, items, problems } = gapKeeper(aws, signal)
  const chosen = (kind: string): string[] => groups.filter((g) => g.startsWith(kind)).map((g) => g.slice(kind.length))
  const stacks = chosen('stack/')

  const found = new Map<string, Found>()
  const add = (type: string, ref: string, logical: string, changed: number | undefined, status: string): void => {
    const shown = TYPES.get(type)
    if (!shown || !ref) return
    const own = type === 'AWS::ECS::Service' ? ecsRef(ref) : pieceOf(ref, shown.back)
    const id = `${type}/${own}`.toLowerCase()
    if (!own || found.has(id)) return
    if (found.size >= MAX_SERVICES) { note(stacks.length > 0 ? 'stack' : 'group', 'more'); return }
    found.set(id, {
      id, name: shown.opaque && logical ? logical : pieceOf(own), kind: shown.kind, region: type === 'AWS::CloudFront::Distribution' ? '' : r, state: 'unknown', type, ref: own, shown,
      ...(shown.code && changed !== undefined ? { deployedAt: changed } : {}), ...(shown.code && badDeploy(status) ? { deployFailed: true as const } : {}),
    })
  }

  // The stacks before the groups: a stack knows a service's readable name and when it changed.
  const statuses = new Map(stacks.length > 0 ? recs(await ask('stacks', () => awsStacks(p, r))).map((s) => [str(s.name), str(s.status)] as const) : [])
  const listed = new Set(stacks)
  let nested = 0
  const addStack = async (out: unknown, status: string): Promise<void> => {
    const inner: string[] = []
    for (const x of recs(out)) {
      if (x.type !== NESTED) { add(str(x.type), str(x.ref, MAX_REF), str(x.logical), time(x.at), status); continue }
      const name = pieceOf(str(x.ref, MAX_REF), 2)
      if (!name || listed.has(name)) continue
      if (nested >= MAX_NESTED) { note('stack', 'more'); break }
      nested++
      listed.add(name)
      inner.push(name)
    }
    for (const name of inner) await addStack(await ask('stack', () => awsStackResources(p, r, name)), status)
  }
  const tops = await Promise.all(stacks.map((s) => aws.run(awsStackResources(p, r, s), signal)))
  for (const [i, out] of tops.entries()) await addStack(out, statuses.get(stacks[i]!) ?? '')
  for (const out of await Promise.all(chosen('group/').map((g) => aws.run(awsGroupResources(p, r, g), signal)))) for (const x of recs(itemsOf('group', out))) add(str(x.type), str(x.ref, MAX_REF), '', undefined, '')

  const services = [...found.values()]
  const ofType = (type: RegExp): Found[] => services.filter((s) => type.test(s.type))
  const apps = new Map<string, CloudApp>()
  const appOf = (name: string): CloudApp => {
    const app = apps.get(name) ?? { name, requests: 0, failed: 0, p95Ms: 0, unmeasured: true, operations: [], calls: [], errors: [] }
    apps.set(name, app)
    return app
  }
  const measure = (app: CloudApp, s: Sums | undefined, toMs: number): void => {
    if (!s?.seen) return
    delete app.unmeasured
    app.requests += num(s.n)
    app.failed += num(s.bad)
    app.p95Ms = Math.max(app.p95Ms, num(s.p95 * toMs))
  }
  const metrics = async (m: Measured): Promise<Map<string, Sums>> => sumsOf(await ask('metrics', () => awsMetrics(p, r, m, at)))

  const functions = ofType(/Lambda/)
  const measureFunctions = async (): Promise<void> => {
    if (functions.length > MAX_FUNCTIONS) note('metrics', 'more')
    await Promise.all(chunks(functions.slice(0, MAX_FUNCTIONS), FUNCTIONS_ASKED).map(async (some) => {
      const sums = await metrics({ functions: some.map((f) => f.ref), targetGroups: [] })
      for (const [i, f] of some.entries()) {
        const app = appOf(f.name)
        measure(app, sums.get(`f${i}`), 1)
        if (app.requests > 0) f.state = app.failed >= app.requests ? 'degraded' : 'up'
      }
    }))
  }

  const ecs = ofType(/ECS/)
  /** Whose requests each target group counts. */
  const targets = new Map<string, Found>()
  const askEcs = async (): Promise<void> => {
    const clusters = new Map<string, Found[]>()
    for (const s of ecs.slice(0, MAX_ECS)) {
      const cluster = s.ref.includes('/') ? s.ref.split('/')[0]! : ''
      if (cluster) clusters.set(cluster, [...(clusters.get(cluster) ?? []), s])
    }
    if (ecs.length > MAX_ECS) note('services', 'more')
    await Promise.all([...clusters].flatMap(([cluster, all]) => chunks(all, MAX_SERVICES_ASKED).map(async (some) => {
      for (const x of recs(await ask('services', () => awsEcsServices(p, r, cluster, some.map((s) => s.name))))) {
        const s = some.find((y) => y.name === x.name)
        if (!s) continue
        s.state = ecsState(x)
        const deployed = time(x.at)
        if (deployed !== undefined) s.deployedAt = Math.max(deployed, s.deployedAt ?? 0)
        if (x.rollout === 'FAILED') s.deployFailed = true
        for (const t of Array.isArray(x.targets) ? x.targets : []) { const tg = /targetgroup\/.*$/.exec(str(t, MAX_REF))?.[0]; if (tg) targets.set(tg, s) }
      }
    })))
    for (const s of ecs) appOf(s.name)
    if (targets.size > MAX_TARGET_GROUPS) note('metrics', 'more')
    for (const some of chunks([...targets].slice(0, MAX_TARGET_GROUPS), TARGET_GROUPS_ASKED)) {
      const sums = await metrics({ functions: [], targetGroups: some.map(([t]) => t) })
      for (const [i, [, s]] of some.entries()) measure(appOf(s.name), sums.get(`t${i}`), 1000)
    }
  }

  const askDatabases = async (): Promise<void> => {
    const all = (await items('databases', () => awsDatabases(p, r))).map((d) => ({ name: str(d.name).toLowerCase(), cluster: str(d.cluster).toLowerCase(), state: dbState(str(d.state)) }))
    for (const s of ofType(/DBInstance/)) s.state = all.find((d) => d.name === s.ref.toLowerCase())?.state ?? 'unknown'
    for (const s of ofType(/DBCluster/)) s.state = ofAll(all.filter((d) => d.cluster === s.ref.toLowerCase()).map((d) => d.state))
  }
  const askMachines = async (): Promise<void> => {
    const all = await items('instances', () => awsInstances(p, r))
    for (const s of ofType(/EC2/)) { const m = all.find((x) => x.ref === s.ref); if (m) s.state = machineState(m) }
  }

  const [alarms, ...graphs] = await Promise.all([
    items('alarms', () => awsAlarms(p, r)),
    ...[4, 3, 2, 1].map((n) => ask('calls', () => awsCalls(p, r, at - n * 6 * HOUR, at - (n - 1) * 6 * HOUR))),
    functions.length > 0 ? measureFunctions() : null,
    ecs.length > 0 ? askEcs() : null,
    ofType(/DB(Instance|Cluster)/).length > 0 ? askDatabases() : null,
    ofType(/EC2/).length > 0 ? askMachines() : null,
  ])

  for (const a of alarms) {
    // One that only makes the service larger or smaller is no problem.
    if (num(a.actions) > 0 && num(a.actions) === num(a.scaling)) continue
    const pairs = [...pairsOf(a.of), ...pairsOf(a.ofMath)]
    const says = (name: string): string[] => pairs.filter(([n]) => n === name).map(([, v]) => v)
    const clusters = says('ClusterName')
    for (const s of services) {
      const hit = s.type === 'AWS::ECS::Service'
        ? says('ServiceName').some((n) => clusters.some((c) => `${c}/${n}` === s.ref)) || says('TargetGroup').some((t) => targets.get(t) === s)
        : s.shown.alarm !== undefined && says(s.shown.alarm).some((v) => pieceOf(v, s.shown.back) === s.ref)
      if (hit && (s.state === 'up' || s.state === 'unknown')) s.state = 'degraded'
    }
  }

  const { calls, more } = tracedCalls(graphs.slice(0, 4), new Set(services.map((s) => s.name.toLowerCase())), new Map([...apps.keys()].map((n) => [n.toLowerCase(), n])))
  if (more) note('calls', 'more')
  for (const [app, list] of calls) appOf(app).calls = list

  return {
    cloud: 'aws', at, apps: [...apps.values()].sort(byName), problems: problems(),
    services: services.map(({ type: _t, ref: _r, shown: _s, ...s }) => s).sort(byName),
  }
}

/** What X-Ray calls a thing: "orders@shop-db.host" is the database at that host, an address is its last part. */
const tracedName = (name: string): string => { const n = name.slice(name.lastIndexOf('@') + 1); return str(/^https?:\/\//.test(n) ? pieceOf(n) : n) }
const tracedKind = (type: string): string => TYPES.get(type)?.kind ?? (/sql|database/i.test(type) ? 'SQL' : type.startsWith('AWS::') ? type.split('::')[1]! : 'HTTP')

/** Who called what, from the trace maps of the day. A map holds the whole account, so a caller is kept only when it is one of
 *  the chosen services or calls one. `apps`: the measured apps' names, by their lower-case form. */
function tracedCalls(graphs: unknown[], chosen: ReadonlySet<string>, apps: ReadonlyMap<string, string>): { calls: Map<string, CloudApp['calls']>; more: boolean } {
  interface Sum { target: string; kind: string; count: number; failed: number; times: [number, number][] }
  const callers = new Map<string, { near: boolean; to: Map<string, Sum> }>()
  const isChosen = (name: string): boolean => chosen.has(name.toLowerCase()) || chosen.has(name.toLowerCase().split('.')[0]!)
  for (const graph of graphs) {
    const nodes = recs(graph), byRef = new Map(nodes.map((n) => [n.ref, n]))
    for (const n of nodes) {
      const said = tracedName(str(n.name, MAX_REF))
      if (!said || n.type === 'client') continue
      const name = apps.get(said.toLowerCase()) ?? said
      for (const e of recs(n.calls)) {
        const to = byRef.get(e.to), target = to ? tracedName(str(to.name, MAX_REF)) : ''
        if (!to || !target || num(e.count) === 0 || target.toLowerCase() === name.toLowerCase()) continue
        const caller = callers.get(name) ?? { near: isChosen(name), to: new Map<string, Sum>() }
        callers.set(name, caller)
        if (isChosen(target)) caller.near = true
        const sum = caller.to.get(target) ?? { target, kind: tracedKind(str(to.type)), count: 0, failed: 0, times: [] }
        caller.to.set(target, sum)
        sum.count += num(e.count)
        sum.failed += num(e.faults) + num(e.throttles)
        for (const t of Array.isArray(e.times) ? e.times : []) if (Array.isArray(t) && typeof t[0] === 'number' && typeof t[1] === 'number') sum.times.push([t[0], t[1]])
      }
    }
  }
  const calls = new Map<string, CloudApp['calls']>()
  let traced = 0, more = false
  for (const [name, c] of callers) {
    if (!c.near) continue
    if (!apps.has(name.toLowerCase()) && ++traced > MAX_TRACED) { more = true; continue }
    calls.set(name, [...c.to.values()].map(({ times, ...s }) => ({ ...s, p95Ms: num(p95(times) * 1000) })))
  }
  return { calls, more }
}
/** The value 95 % of a histogram's calls stay at or under. */
function p95(times: [number, number][]): number {
  const all = times.reduce((n, [, count]) => n + count, 0)
  let seen = 0
  for (const [value, count] of times.sort((a, z) => a[0] - z[0])) { seen += count; if (seen >= all * 0.95) return value }
  return 0
}

/** True when the closed list accepts what `make` builds from. */
const accepted = (make: () => AwsCommand): boolean => { try { make(); return true } catch { return false } }

async function readChoices(aws: CloudRunner<AwsCommand>, profile?: string, wanted?: string, signal?: AbortSignal): Promise<CloudChoices> {
  // The CLI answers a profile without a region with a failure.
  const ownRegion = async (): Promise<string> => {
    try { return String(await aws.run(awsProfileRegion(profile!), signal)).trim() } catch (e) { if (e instanceof CloudError && e.kind !== 'cancelled') return ''; throw e }
  }
  const [said, own] = await Promise.all([aws.run(awsProfiles(), signal), profile === undefined ? '' : ownRegion()])
  const accounts = String(said).split(/\r?\n/).map((x) => x.trim()).filter((x) => accepted(() => awsProfileRegion(x))).map((x) => ({ id: x, name: x }))
  if (profile === undefined) return { accounts, regions: [], region: '', groups: [], problems: [] }
  const mine = accepted(() => awsStacks(profile, own)) ? own : ''
  const regions = mine ? [mine, ...AWS_REGIONS.filter((x) => x !== mine)] : [...AWS_REGIONS]
  const region = wanted ?? mine
  if (!region) return { accounts, regions, region, groups: [], problems: [] }

  const { gap, itemsOf, problems } = gapKeeper(aws, signal)
  const [stacks, groups] = await Promise.allSettled([aws.run(awsStacks(profile, region), signal), aws.run(awsGroups(profile, region), signal)])
  if (stacks.status === 'rejected' && groups.status === 'rejected') throw stacks.reason
  const stackList = stacks.status === 'fulfilled' ? recs(stacks.value) : (gap('stacks', stacks.reason), [])
  const groupList = groups.status === 'fulfilled' ? itemsOf('groups', groups.value) : (gap('groups', groups.reason), [])
  const names = (list: unknown[], kind: string): string[] => list.map((n) => str(n, MAX_REF)).filter(Boolean).sort().map((n) => kind + n)
  return { accounts, regions, region, groups: [...names(stackList.filter((s) => s.nested !== true).map((s) => s.name), 'stack/'), ...names(groupList, 'group/')], problems: problems() }
}

export const awsCloud = (aws: CloudRunner<AwsCommand>): CloudReader => ({
  id: 'aws',
  commands: () => describeCommands().map(({ command, why }) => ({ command, why })),
  check: ({ account, region, groups }) => {
    for (const g of groups) {
      const [, kind, name] = /^(stack|group)\/(.*)$/s.exec(g) ?? []
      if (kind === 'stack') awsStackResources(account, region!, name!)
      else if (kind === 'group') awsGroupResources(account, region!, name!)
      else throw new Error('Not a stack or a resource group')
    }
  },
  choices: (profile, region, signal) => readChoices(aws, profile, region, signal),
  read: (place, now, signal) => read(aws, place, now, signal),
})
