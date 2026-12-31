// The cloud layer's AWS reader: what the listed commands print becomes one CloudSnapshot. The outputs here have the shapes
// AWS documents for each command after its --query; no live cloud is asked.
import { describe, it, expect } from 'vitest'
import { awsCloud } from '../../src/main/world/cloud/awsRead'
import { CloudError } from '../../src/main/world/cloud/cloudRun'
import { AWS_REGIONS, type AwsCommand, type AwsCommandId } from '../../src/main/world/cloud/awsCommands'

const NOW = Date.parse('2026-12-31T00:00:00Z')
const HOUR = 3600_000
const arn = (service: string, rest: string): string => `arn:aws:${service}:us-east-1:123456789012:${rest}`
const TG = 'targetgroup/shop-api/0123456789abcdef'
const AT = '2026-12-20T09:00:00+00:00', LATER = '2026-12-29T09:00:00+00:00'
const page = (items: unknown[], more = false): unknown => ({ more, items })
const res = (type: string, ref: string, logical = 'Thing', at: string | null = AT): unknown => ({ logical, ref, type, at })
const after = (c: AwsCommand, flag: string): string => c.args[c.args.indexOf(flag) + 1]!

type Answer = unknown | ((c: AwsCommand) => unknown)
type Answers = Partial<Record<AwsCommandId, Answer>>
const series = (...list: [string, ...number[]][]): unknown => list.map(([id, ...values]) => ({ id, values }))
const GOOD: Answers = {
  stacks: [{ name: 'shop', status: 'UPDATE_COMPLETE', nested: false }],
  stack: [
    res('AWS::Lambda::Function', 'shop-orders', 'Orders'),
    res('AWS::ECS::Service', arn('ecs', 'service/main/shop-api'), 'Api'),
    res('AWS::RDS::DBInstance', 'shop-db', 'Db'),
    res('AWS::SQS::Queue', 'https://sqs.us-east-1.amazonaws.com/123456789012/shop-queue', 'Queue'),
    res('AWS::ElasticLoadBalancingV2::LoadBalancer', arn('elasticloadbalancing', 'loadbalancer/app/shop-lb/50dc6c495c0c9188'), 'Lb'),
    res('AWS::ApiGateway::RestApi', 'a1b2c3', 'PublicApi'),
    res('AWS::IAM::Role', 'shop-role', 'Role'),
  ],
  group: page([]),
  services: [{ name: 'shop-api', status: 'ACTIVE', want: 2, run: 2, at: LATER, rollout: 'COMPLETED', targets: [arn('elasticloadbalancing', TG)] }],
  databases: page([{ name: 'shop-db', cluster: null, state: 'available' }]),
  instances: page([]),
  alarms: page([]),
  metrics: (c: AwsCommand) => (after(c, '--metric-data-queries').includes('"f0n"') ? series(['f0n', 100, 44], ['f0bad', 2], ['f0p95', 120.4, 80]) : series(['t0n', 1000], ['t0n', 440], ['t0bad', 14], ['t0p95', 0.4, 0.85])),
  calls: (c: AwsCommand) => (after(c, '--end-time') !== String(NOW / 1000) ? [] : [
    { ref: 0, name: 'shop-api', type: 'client', calls: [{ to: 1, count: 9, faults: 0, throttles: 0, times: [] }] },
    { ref: 1, name: 'shop-api', type: 'AWS::ECS::Fargate', calls: [{ to: 2, count: 100, faults: 3, throttles: 1, times: [[0.01, 90], [0.04, 9], [2, 1]] }] },
    { ref: 2, name: 'orders@shop-db.abc.us-east-1.rds.amazonaws.com', type: 'Database::SQL', calls: null },
  ]),
}
const runner = (answers: Answers): { run: (c: AwsCommand) => Promise<unknown>; ran: AwsCommand[] } => {
  const ran: AwsCommand[] = []
  return { ran, run: async (c) => { ran.push(c); const a = answers[c.id], out = typeof a === 'function' ? await (a as (c: AwsCommand) => unknown)(c) : await a; if (out instanceof Error) throw out; return out } }
}
const read = (over: Answers = {}, groups = ['stack/shop']) => {
  const r = runner({ ...GOOD, ...over })
  return { r, got: awsCloud(r).read({ cloud: 'aws', account: 'work', region: 'us-east-1', groups }, () => NOW) }
}
const by = <T extends { name: string }>(list: T[], name: string): T => list.find((s) => s.name === name)!
const ran = (r: { ran: AwsCommand[] }, id: AwsCommandId): AwsCommand[] => r.ran.filter((c) => c.id === id)

describe('reading AWS', () => {
  it('lists the services with their state, last deploy and plain kind, leaving out plumbing', async () => {
    const snap = await read().got
    expect(snap).toMatchObject({ cloud: 'aws', at: NOW, problems: [] })
    expect(snap.services.map((s) => [s.name, s.kind, s.state])).toEqual([
      ['PublicApi', 'API Gateway', 'unknown'], ['shop-api', 'ECS service', 'up'], ['shop-db', 'RDS database', 'up'], ['shop-lb', 'Load balancer', 'unknown'], ['shop-orders', 'Lambda function', 'up'], ['shop-queue', 'SQS queue', 'unknown'],
    ])
    expect(by(snap.services, 'shop-api')).toEqual({ id: 'aws::ecs::service/main/shop-api', name: 'shop-api', kind: 'ECS service', region: 'us-east-1', state: 'up', deployedAt: Date.parse(LATER) })
    expect(by(snap.services, 'shop-orders').deployedAt).toBe(Date.parse(AT))
    expect(by(snap.services, 'shop-db').deployedAt).toBeUndefined()
  })

  it('counts requests from CloudWatch, and calls from X-Ray', async () => {
    expect((await read().got).apps).toEqual([
      { name: 'shop-api', requests: 1440, failed: 14, p95Ms: 850, operations: [], calls: [{ target: 'shop-db.abc.us-east-1.rds.amazonaws.com', kind: 'SQL', count: 100, failed: 4, p95Ms: 40 }], errors: [] },
      { name: 'shop-orders', requests: 144, failed: 2, p95Ms: 120, operations: [], calls: [], errors: [] },
    ])
  })

  it('asks X-Ray about the last 24 hours, six at a time, and adds the answers up', async () => {
    const edge = { to: 2, count: 10, faults: 1, throttles: 0, times: [[0.02, 10]] }
    const { r, got } = read({ calls: [{ ref: 1, name: 'Shop-Api', type: 'AWS::ECS::Fargate', calls: [edge] }, { ref: 2, name: 'https://sqs.us-east-1.amazonaws.com/123456789012/shop-queue', type: 'AWS::SQS::Queue' }] })
    const calls = by((await got).apps, 'shop-api').calls
    expect(calls).toEqual([{ target: 'shop-queue', kind: 'SQS queue', count: 40, failed: 4, p95Ms: 20 }])
    expect(ran(r, 'calls').map((c) => [Number(after(c, '--start-time')), Number(after(c, '--end-time'))]).sort((a, z) => a[0]! - z[0]!))
      .toEqual([24, 18, 12, 6].map((h) => [(NOW - h * HOUR) / 1000, (NOW - (h - 6) * HOUR) / 1000]))
  })

  it('keeps an app only X-Ray knows when it calls a chosen service, and leaves out the rest of the account', async () => {
    const calls = (to: number) => [{ to, count: 4, faults: 0, throttles: 0, times: [[0.001, 4]] }]
    const graph = [{ ref: 1, name: 'worker', type: null, calls: calls(3) }, { ref: 2, name: 'someone-elses', type: null, calls: calls(4) }, { ref: 3, name: 'shop-queue', type: 'AWS::SQS::Queue' }, { ref: 4, name: 'api.example.com', type: 'remote' }, { ref: 5, name: 'shop-orders', type: 'AWS::Lambda', calls: [...calls(6), ...calls(4), ...calls(99)] }, { ref: 6, name: 'shop-orders', type: 'AWS::Lambda::Function' }]
    const { apps } = await read({ calls: (c: AwsCommand) => (after(c, '--end-time') === String(NOW / 1000) ? graph : []) }).got
    expect(apps.map((a) => a.name)).toEqual(['shop-api', 'shop-orders', 'worker'])
    expect(by(apps, 'worker')).toEqual({ name: 'worker', requests: 0, failed: 0, p95Ms: 0, unmeasured: true, operations: [], calls: [{ target: 'shop-queue', kind: 'SQS queue', count: 4, failed: 0, p95Ms: 1 }], errors: [] })
    expect(by(apps, 'shop-orders').calls.map((c) => [c.target, c.kind])).toEqual([['api.example.com', 'HTTP']])
  })

  it('looks at no more than 30 apps that only X-Ray knows', async () => {
    const graph = [{ ref: 0, name: 'shop-queue', type: 'AWS::SQS::Queue' }, ...Array.from({ length: 40 }, (_, i) => ({ ref: i + 1, name: `w${i}`, type: null, calls: [{ to: 0, count: 1, faults: 0, throttles: 0, times: [] }] }))]
    const snap = await read({ calls: graph }).got
    expect(snap.apps).toHaveLength(32)
    expect(snap.problems).toEqual([{ part: 'calls', kind: 'more' }])
  })

  it('says requests were not measured without a load balancer, without a series, or when CloudWatch did not answer', async () => {
    const service = (targets: unknown) => [{ name: 'shop-api', status: 'ACTIVE', want: 1, run: 1, targets }]
    expect(by((await read({ services: service([]) }).got).apps, 'shop-api')).toMatchObject({ requests: 0, unmeasured: true })
    expect(by((await read({ services: service([null, 'nonsense']) }).got).apps, 'shop-api').unmeasured).toBe(true)
    expect(by((await read({ metrics: [] }).got).apps, 'shop-api').unmeasured).toBe(true)
    const none = await read({ metrics: new CloudError('no-access') }).got
    expect(none.apps.every((a) => a.unmeasured)).toBe(true)
    expect(none.problems).toEqual([{ part: 'metrics', kind: 'no-access' }])
  })

  it('knows a function nobody called from one that was not measured', async () => {
    const snap = await read({ metrics: series(['f0n'], ['f0bad'], ['f0p95']) }).got
    expect(by(snap.apps, 'shop-orders')).toMatchObject({ requests: 0 })
    expect(by(snap.apps, 'shop-orders').unmeasured).toBeUndefined()
    expect(by(snap.services, 'shop-orders').state).toBe('unknown')
  })

  it('calls a function whose every call failed degraded', async () => {
    expect(by((await read({ metrics: series(['f0n', 5], ['f0bad', 5], ['f0p95', 9]) }).got).services, 'shop-orders').state).toBe('degraded')
  })

  it.each([
    ['ACTIVE', 2, 2, 'up'], ['ACTIVE', 2, 3, 'up'], ['ACTIVE', 2, 1, 'degraded'], ['ACTIVE', 2, 0, 'down'], ['ACTIVE', 0, 0, 'stopped'], ['DRAINING', 2, 2, 'stopped'], ['ACTIVE', null, null, 'unknown'],
  ])('an ECS service %s with %s wanted and %s running is %s', async (status, want, run, state) => {
    expect(by((await read({ services: [{ name: 'shop-api', status, want, run, targets: [] }] }).got).services, 'shop-api').state).toBe(state)
  })

  it.each([
    ['available', 'up'], ['backing-up', 'up'], ['modifying', 'up'], ['configuring-enhanced-monitoring', 'up'], ['storage-optimization', 'up'], ['stopped', 'stopped'], ['stopping', 'stopped'],
    ['failed', 'down'], ['storage-full', 'down'], ['restore-error', 'down'], ['incompatible-network', 'down'], ['inaccessible-encryption-credentials', 'down'], ['creating', 'unknown'],
  ])('a database that is %s is %s', async (word, state) => {
    expect(by((await read({ databases: page([{ name: 'SHOP-DB', state: word }]) }).got).services, 'shop-db').state).toBe(state)
  })

  it.each([[['available', 'available'], 'up'], [['available', 'failed'], 'degraded'], [['stopped', 'stopped'], 'stopped'], [[], 'unknown']] as [string[], string][])('a database cluster of %j is %s', async (words, state) => {
    const snap = await read({ stack: [res('AWS::RDS::DBCluster', 'shop-aurora')], databases: page(words.map((w, i) => ({ name: `i${i}`, cluster: 'shop-aurora', state: w }))) }).got
    expect(snap.services[0]).toMatchObject({ name: 'shop-aurora', kind: 'Database cluster', state })
  })

  it.each([['running', 'ok', 'ok', 'up'], ['running', 'impaired', 'ok', 'down'], ['running', 'ok', 'impaired', 'down'], ['running', 'initializing', 'ok', 'unknown'], ['stopped', 'not-applicable', 'not-applicable', 'stopped'], ['terminated', '', '', 'stopped']])('a virtual machine %s, %s and %s is %s', async (state, instance, system, is) => {
    const snap = await read({ stack: [res('AWS::EC2::Instance', 'i-0abc', 'WebServer')], instances: page([{ ref: 'i-0abc', state, instance, system }]) }).got
    expect(snap.services[0]).toMatchObject({ name: 'WebServer', kind: 'Virtual machine', state: is })
  })

  it('does not know a machine the answer leaves out', async () => {
    expect((await read({ stack: [res('AWS::EC2::Instance', 'i-0abc', 'WebServer')] }).got).services[0]!.state).toBe('unknown')
  })

  it.each([
    ['its own name', { of: [['FunctionName', 'shop-orders']] }, 'shop-orders'], ['a queue', { of: [['QueueName', 'shop-queue']] }, 'shop-queue'], ['a load balancer', { of: [['LoadBalancer', 'app/shop-lb/50dc6c495c0c9188']] }, 'shop-lb'],
    ['an ECS service', { of: [['ClusterName', 'main'], ['ServiceName', 'shop-api']] }, 'shop-api'], ['its target group', { of: [['TargetGroup', TG]] }, 'shop-api'], ['a sum of metrics', { of: null, ofMath: [['DBInstanceIdentifier', 'shop-db']] }, 'shop-db'],
  ])('an alarm that is on, by %s, marks the service', async (_n, alarm, name) => {
    const snap = await read({ alarms: page([{ actions: 0, scaling: 0, ...alarm }]) }).got
    expect(snap.services.filter((s) => s.state === 'degraded').map((s) => s.name)).toEqual([name])
  })

  it('an alarm changes nothing on a service of another cluster, one that is down, or when it only scales', async () => {
    const quiet = async (alarm: object, over: Answers = {}): Promise<string[]> => (await read({ ...over, alarms: page([{ actions: 1, scaling: 0, ...alarm }]) }).got).services.filter((s) => s.state === 'degraded').map((s) => s.name)
    expect(await quiet({ of: [['ClusterName', 'other'], ['ServiceName', 'shop-api']] })).toEqual([])
    expect(await quiet({ of: [['ServiceName', 'shop-api']] })).toEqual([])
    expect(await quiet({ of: [['FunctionName', 'shop-orders']], actions: 2, scaling: 2 })).toEqual([])
    expect(await quiet({ of: [['DBInstanceIdentifier', 'shop-db']] }, { databases: page([{ name: 'shop-db', state: 'failed' }]) })).toEqual([])
    expect(await quiet({ of: ['x', [1, 2], null] })).toEqual([])
  })

  it.each([['UPDATE_ROLLBACK_COMPLETE', true], ['CREATE_FAILED', true], ['UPDATE_COMPLETE', undefined], ['IMPORT_ROLLBACK_COMPLETE', undefined], ['DELETE_FAILED', undefined]])('a stack that is %s: deploy failed %s', async (status, failed) => {
    const { services } = await read({ stacks: [{ name: 'shop', status, nested: false }] }).got
    expect(by(services, 'shop-orders').deployFailed).toBe(failed)
    expect(by(services, 'shop-db').deployFailed).toBeUndefined()
  })

  it('a failed ECS rollout is a failed deploy', async () => {
    expect(by((await read({ services: [{ name: 'shop-api', status: 'ACTIVE', want: 1, run: 1, at: LATER, rollout: 'FAILED', targets: [] }] }).got).services, 'shop-api').deployFailed).toBe(true)
  })

  it('follows nested stacks, each once, with the status of the stack that was chosen', async () => {
    const nested = (name: string): unknown => res('AWS::CloudFormation::Stack', arn('cloudformation', `stack/${name}/0f0f`))
    const stacks: Record<string, unknown[]> = { shop: [nested('shop-Inner')], 'shop-Inner': [nested('shop'), nested('shop-Inner'), res('AWS::Lambda::Function', 'deep')] }
    const { r, got } = read({ stacks: [{ name: 'shop', status: 'UPDATE_ROLLBACK_COMPLETE', nested: false }], stack: (c: AwsCommand) => stacks[after(c, '--stack-name')] })
    expect((await got).services).toMatchObject([{ name: 'deep', deployFailed: true }])
    expect(ran(r, 'stack')).toHaveLength(2)
  })

  it('reads 20 nested stacks and says there were more; one that cannot be read is a gap', async () => {
    const inner = Array.from({ length: 25 }, (_, i) => res('AWS::CloudFormation::Stack', arn('cloudformation', `stack/in${i}/0f`)))
    const { r, got } = read({ stack: (c: AwsCommand) => (after(c, '--stack-name') === 'shop' ? inner : after(c, '--stack-name') === 'in3' ? new CloudError('no-access') : []) })
    expect((await got).problems).toEqual(expect.arrayContaining([{ part: 'stack', kind: 'more' }, { part: 'stack', kind: 'no-access' }]))
    expect(ran(r, 'stack')).toHaveLength(21)
  })

  it('reads resource groups too, and shows a service in both once, as its stack names it', async () => {
    const { got } = read({ group: page([{ ref: arn('lambda', 'function:shop-orders'), type: 'AWS::Lambda::Function' }, { ref: 'arn:aws:apigateway:us-east-1::/restapis/a1b2c3', type: 'AWS::ApiGateway::RestApi' }, { ref: 'arn:aws:s3:::shop-files', type: 'AWS::S3::Bucket' }], true) }, ['group/shop-things', 'stack/shop'])
    const snap = await got
    expect(snap.services.map((s) => s.name)).toEqual(['PublicApi', 'shop-api', 'shop-db', 'shop-files', 'shop-lb', 'shop-orders', 'shop-queue'])
    expect(by(snap.services, 'shop-orders').deployedAt).toBe(Date.parse(AT))
    expect(snap.problems).toEqual([{ part: 'group', kind: 'more' }])
  })

  it('asks only what the services found need', async () => {
    const { r, got } = read({ group: page([{ ref: 'arn:aws:s3:::shop-files', type: 'AWS::S3::Bucket' }]) }, ['group/files'])
    await got
    expect([...new Set(r.ran.map((c) => c.id))].sort()).toEqual(['alarms', 'calls', 'group'])
  })

  it('fails when the services themselves cannot be listed', async () => {
    await expect(read({ stack: new CloudError('signed-out') }).got).rejects.toMatchObject({ kind: 'signed-out' })
    await expect(read({ group: new CloudError('not-found') }, ['group/x']).got).rejects.toMatchObject({ kind: 'not-found' })
  })

  it.each([['stacks'], ['services'], ['databases'], ['alarms'], ['metrics'], ['calls']] as [AwsCommandId][])('without access to %s it shows the rest and says what is missing', async (id) => {
    const snap = await read({ [id]: new CloudError('no-access') }).got
    expect(snap.services).toHaveLength(6)
    expect(snap.problems).toEqual([{ part: id, kind: 'no-access' }])
  })

  it('stops at a cancel, wherever it falls', async () => {
    for (const id of ['stack', 'alarms', 'metrics', 'calls'] as AwsCommandId[]) await expect(read({ [id]: new CloudError('cancelled') }).got).rejects.toMatchObject({ kind: 'cancelled' })
  })

  it('notes a failure it has no word for as a failure', async () => {
    expect((await read({ alarms: new Error('boom') }).got).problems).toEqual([{ part: 'alarms', kind: 'failed' }])
  })

  it('reads at most 500 services, 30 functions and 30 ECS services, and says so', async () => {
    const many = (n: number, type: string, ref: (i: number) => string) => Array.from({ length: n }, (_, i) => res(type, ref(i)))
    const lots = await read({ stack: many(600, 'AWS::S3::Bucket', (i) => `b${i}`) }).got
    expect(lots.services).toHaveLength(500)
    expect(lots.problems).toEqual([{ part: 'stack', kind: 'more' }])
    const { r, got } = read({ stack: [...many(40, 'AWS::Lambda::Function', (i) => `f${i}`), ...many(40, 'AWS::ECS::Service', (i) => arn('ecs', `service/main/s${i}`))], services: [], metrics: [] })
    const snap = await got
    expect(snap.problems).toEqual(expect.arrayContaining([{ part: 'metrics', kind: 'more' }, { part: 'services', kind: 'more' }]))
    expect(ran(r, 'services')).toHaveLength(3)
    expect(ran(r, 'metrics')).toHaveLength(2)
  })

  it('asks about target groups ten at a time, one command after another, and no more than 30', async () => {
    let now = 0, most = 0
    const targets = (i: number) => Array.from({ length: 4 }, (_, k) => arn('elasticloadbalancing', `targetgroup/t${i}-${k}/0123456789abcdef`))
    const { r, got } = read({
      stack: Array.from({ length: 10 }, (_, i) => res('AWS::ECS::Service', arn('ecs', `service/main/s${i}`))),
      services: Array.from({ length: 10 }, (_, i) => ({ name: `s${i}`, status: 'ACTIVE', want: 1, run: 1, targets: targets(i) })),
      metrics: async () => { most = Math.max(most, ++now); await new Promise((go) => setTimeout(go, 5)); now--; return [] },
    })
    expect((await got).problems).toEqual([{ part: 'metrics', kind: 'more' }])
    expect(ran(r, 'metrics')).toHaveLength(3)
    expect(most).toBe(1)
  })

  it('adds up the target groups of one service', async () => {
    const two = [arn('elasticloadbalancing', TG), arn('elasticloadbalancing', 'targetgroup/shop-new/0123456789abcdef')]
    const snap = await read({ services: [{ name: 'shop-api', status: 'ACTIVE', want: 1, run: 1, targets: two }], metrics: series(['t0n', 5], ['t0p95', 0.1], ['t1n', 7], ['t1bad', 1], ['t1p95', 0.3]) }).got
    expect(by(snap.apps, 'shop-api')).toMatchObject({ requests: 12, failed: 1, p95Ms: 300 })
  })

  it.each([[null], ['x'], [[null, 1, { ref: 5, type: 7, id: 4, name: {} }]], [{ items: 'x' }], [[{ id: 'f0n', values: 'x' }, { id: 'f9n', values: [1] }, { ref: 1, name: 'shop-api', calls: [{ to: 1 }, { to: 2, count: 1, times: [['x'], 3] }] }, { ref: 2, name: '' }]]])('survives output of the wrong shape: %j', async (bad) => {
    const good = await read({ stacks: bad, services: bad, databases: bad, alarms: bad, metrics: bad, calls: bad }).got
    expect(good.services).toHaveLength(6)
    expect((await read({ stack: bad }).got).services).toEqual([])
    expect((await read({ group: bad }, ['group/x']).got).services).toEqual([])
  })

  it('never puts a name the command list refuses into a command, and says that part is missing', async () => {
    const { r, got } = read({ stack: [res('AWS::Lambda::Function', 'a" & calc'), res('AWS::ECS::Service', arn('ecs', 'service/ma"in/api')), res('AWS::ECS::Service', arn('ecs', 'service/old-style')), res('AWS::CloudFormation::Stack', arn('cloudformation', 'stack/-x/0f'))], metrics: [] })
    const snap = await got
    expect(snap.problems).toEqual(expect.arrayContaining([{ part: 'metrics', kind: 'failed' }, { part: 'services', kind: 'failed' }, { part: 'stack', kind: 'failed' }]))
    expect(snap.services.map((s) => s.name).sort()).toEqual(['a" & calc', 'api', 'old-style'])
    expect([...ran(r, 'metrics'), ...ran(r, 'services')]).toEqual([])
  })

  it('takes the whole name out of a long ARN or address', async () => {
    const cluster = 'c'.repeat(200), name = 's'.repeat(150), queue = `https://sqs.us-east-1.amazonaws.com/${'9'.repeat(190)}/shop-queue`
    const graph = [{ ref: 1, name, type: 'AWS::ECS::Fargate', calls: [{ to: 2, count: 1, faults: 0, throttles: 0, times: [] }] }, { ref: 2, name: queue, type: 'AWS::SQS::Queue' }]
    const snap = await read({ stack: [res('AWS::ECS::Service', arn('ecs', `service/${cluster}/${name}`))], services: [], calls: graph }).got
    expect(snap.services[0]!.name).toBe(name)
    expect(snap.apps[0]!.calls[0]!.target).toBe('shop-queue')
    const { r, got } = read({ services: [] }, [`group/${'g'.repeat(250)}`])
    await got
    expect(after(ran(r, 'group')[0]!, '--group')).toHaveLength(250)
    expect((await awsCloud(runner({ profiles: 'work', region: 'us-east-1', stacks: [], groups: page(['g'.repeat(250)]) })).choices('work')).groups[0]).toHaveLength(256)
  })

  it('says a resource group was cut at 500, and dates an ECS service of one by its rollout', async () => {
    const files = Array.from({ length: 600 }, (_, i) => ({ ref: `arn:aws:s3:::b${i}`, type: 'AWS::S3::Bucket' }))
    const snap = await read({ group: page([{ ref: arn('ecs', 'service/main/shop-api'), type: 'AWS::ECS::Service' }, ...files]) }, ['group/things']).got
    expect(snap.services).toHaveLength(500)
    expect(snap.problems).toEqual([{ part: 'group', kind: 'more' }])
    expect(by(snap.services, 'shop-api').deployedAt).toBe(Date.parse(LATER))
  })

  it('CloudFront is in no region, a name with nothing in it is left out, and a short one is kept whole', async () => {
    const snap = await read({ stack: [res('AWS::CloudFront::Distribution', 'E1ABC', 'Site'), res('AWS::S3::Bucket', '/'), res('AWS::ElasticLoadBalancingV2::LoadBalancer', 'lb')] }).got
    expect(snap.services.map((s) => [s.name, s.region])).toEqual([['Site', ''], ['lb', 'us-east-1']])
  })

  it('names what was called by its AWS service, or as a web address, and needs no times', async () => {
    const calls = [1, 2, 3].map((to) => ({ to, count: 1, faults: 0, throttles: 0, times: to === 1 ? null : [[0.01, 1], 'x'] }))
    const snap = await read({ calls: [{ ref: 0, name: 'shop-orders', type: 'AWS::Lambda::Function', calls }, { ref: 1, name: 'mail', type: 'AWS::SES' }, { ref: 2, name: 'shop-queue', type: 'AWS::SQS::Queue' }, { ref: 3, name: 'pay.example.com', type: 'remote' }] }).got
    expect(by(snap.apps, 'shop-orders').calls.map((c) => [c.target, c.kind, c.p95Ms])).toEqual([['mail', 'SES', 0], ['shop-queue', 'SQS queue', 10], ['pay.example.com', 'HTTP', 10]])
  })

  it('refuses a place that is not one', () => {
    const { check } = awsCloud(runner({}))
    const place = (over: object) => ({ cloud: 'aws' as const, account: 'work', region: 'us-east-1', groups: ['stack/a', 'group/b'], ...over })
    expect(() => check(place({}))).not.toThrow()
    for (const over of [{ account: '--profile' }, { region: undefined }, { region: 'mars' }, { groups: ['a'] }, { groups: ['stack/--x'] }, { groups: ['group/a:b'] }]) expect(() => check(place(over))).toThrow()
  })
})

describe('choosing in AWS', () => {
  const CHOICES: Answers = {
    profiles: 'default\r\nwork\n\n--bad\n', region: 'eu-west-1\n',
    stacks: [{ name: 'z', status: 'CREATE_COMPLETE', nested: false }, { name: 'inner', status: 'CREATE_COMPLETE', nested: true }, { name: 'a', status: 'CREATE_COMPLETE', nested: false }], groups: page(['g', '', 5]),
  }
  const choices = (over: Answers, ...at: [string?, string?]) => { const r = runner({ ...CHOICES, ...over }); return { r, got: awsCloud(r).choices(...at) } }
  const accounts = [{ id: 'default', name: 'default' }, { id: 'work', name: 'work' }]

  it('lists the profiles alone until one is chosen', async () => {
    const { r, got } = choices({})
    expect(await got).toEqual({ accounts, regions: [], region: '', groups: [], problems: [] })
    expect(r.ran.map((c) => c.id)).toEqual(['profiles'])
  })

  it("then its own region first, with that region's stacks and resource groups", async () => {
    const got = await choices({}, 'work').got
    expect(got).toMatchObject({ accounts, region: 'eu-west-1', groups: ['stack/a', 'stack/z', 'group/g'], problems: [] })
    expect(got.regions[0]).toBe('eu-west-1')
    expect([...got.regions].sort()).toEqual([...AWS_REGIONS].sort())
  })

  it('or the region that was chosen, and a profile region the list does not have is offered', async () => {
    const { r, got } = choices({ region: 'us-gov-west-1' }, 'work', 'us-east-2')
    expect(await got).toMatchObject({ region: 'us-east-2', groups: ['stack/a', 'stack/z', 'group/g'] })
    expect((await got).regions[0]).toBe('us-gov-west-1')
    expect(after(ran(r, 'stacks')[0]!, '--region')).toBe('us-east-2')
  })

  it.each([[new CloudError('failed')], ['\n'], ['not a region']])('asks for a region when the profile has none: %s', async (region) => {
    const { r, got } = choices({ region }, 'work')
    expect(await got).toEqual({ accounts, regions: [...AWS_REGIONS], region: '', groups: [], problems: [] })
    expect(ran(r, 'stacks')).toEqual([])
  })

  it('shows the stacks without the right to list resource groups, and the other way round', async () => {
    expect(await choices({ groups: new CloudError('no-access') }, 'work').got).toMatchObject({ groups: ['stack/a', 'stack/z'], problems: [{ part: 'groups', kind: 'no-access' }] })
    expect(await choices({ stacks: new CloudError('no-access'), groups: page(['g'], true) }, 'work').got).toMatchObject({ groups: ['group/g'], problems: [{ part: 'stacks', kind: 'no-access' }, { part: 'groups', kind: 'more' }] })
  })

  it('fails when neither can be listed, when profiles cannot, and at a cancel', async () => {
    await expect(choices({ stacks: new CloudError('signed-out'), groups: new CloudError('signed-out') }, 'work').got).rejects.toMatchObject({ kind: 'signed-out' })
    await expect(choices({ profiles: new CloudError('not-installed') }).got).rejects.toMatchObject({ kind: 'not-installed' })
    await expect(choices({ region: new CloudError('cancelled') }, 'work').got).rejects.toMatchObject({ kind: 'cancelled' })
    await expect(choices({ groups: new CloudError('cancelled') }, 'work').got).rejects.toMatchObject({ kind: 'cancelled' })
  })
})
