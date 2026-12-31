// The closed list of AWS commands (2026-12-30-cloud-layer-design.md, Safety): each one reads only, names the profile, the
// region and the fields it wants, and takes no name that could read as an option, a file or an address.
import { describe, it, expect } from 'vitest'
import * as aws from '../../src/main/world/cloud/awsCommands'

const P = 'shop', R = 'us-east-1'
const TG = 'targetgroup/shop-api/0123456789abcdef'
const all = (): aws.AwsCommand[] => [
  aws.awsProfiles(), aws.awsProfileRegion(P), aws.awsStacks(P, R), aws.awsGroups(P, R), aws.awsStackResources(P, R, 'shop-prod'), aws.awsGroupResources(P, R, 'shop-group'),
  aws.awsEcsServices(P, R, 'shop-cluster', ['shop-api']), aws.awsDatabases(P, R), aws.awsInstances(P, R), aws.awsAlarms(P, R),
  aws.awsMetrics(P, R, { functions: ['shop-jobs'], targetGroups: [TG] }, 0), aws.awsCalls(P, R, 0, 21_600_000),
]
const valueOf = (args: readonly string[], flag: string): string => args[args.indexOf(flag) + 1]!
const verb = (c: aws.AwsCommand): string => c.args.join(' ').split(' --')[0]!

describe('the closed list of AWS commands', () => {
  it('has a test here for every builder it exports', () => {
    expect(Object.keys(aws).filter((k) => /^aws[A-Z]/.test(k))).toHaveLength(all().length)
  })

  it('uses only these verbs, every one of which only reads', () => {
    expect(all().map(verb)).toEqual([
      'configure list-profiles', 'configure get region', 'cloudformation list-stacks', 'resource-groups list-groups', 'cloudformation list-stack-resources', 'resource-groups list-group-resources',
      'ecs describe-services', 'rds describe-db-instances', 'ec2 describe-instance-status', 'cloudwatch describe-alarms', 'cloudwatch get-metric-data', 'xray get-service-graph',
    ])
  })

  it('names the profile, the region and the fields it wants, and opens no pager', () => {
    for (const c of all().slice(2)) {
      expect(valueOf(c.args, '--profile')).toBe(P)
      expect(valueOf(c.args, '--region')).toBe(R)
      expect(valueOf(c.args, '--output')).toBe('json')
      expect(c.args).toContain('--no-cli-pager')
      expect(valueOf(c.args, '--query').length).toBeGreaterThan(5)
    }
  })

  it('never names an address, a file, a signing change or another account', () => {
    for (const c of all()) for (const a of c.args) {
      expect(a).not.toMatch(/^--(endpoint-url|no-verify-ssl|no-sign-request|cli-input-json|cli-input-yaml|ca-bundle|debug)$/)
      expect(a).not.toMatch(/^(file|fileb|https?):\/\//)
    }
  })

  it('never asks for a login, a key, a setting, an environment or the text of a log', () => {
    expect(all().slice(2).map((c) => c.args.join(' ')).join('\n')).not.toMatch(/token\b(?!!)|access.?key|credential|secret|environment|parameters|logs|StatusReason|Endpoint|MasterUsername/i)
  })

  it.each(['', '-x', '--debug', 'a\nb', 'file://x', 'a"b', 'a:b', 'x'.repeat(129)])('refuses the profile %j', (p) => {
    expect(() => aws.awsProfileRegion(p)).toThrow(/profile/i)
    expect(() => aws.awsStacks(p, R)).toThrow(/profile/i)
  })
  it.each(['shop', 'Shop Admin', 'corp/shop-1', 'someone@example.com', 'équipe_1'])('takes the profile %j', (p) => {
    expect(valueOf(aws.awsProfileRegion(p).args, '--profile')).toBe(p)
  })

  it.each(['', 'us', 'us-east', 'US-EAST-1', 'us-east-1.evil.com', '-us-east-1', 'us-east-1 '])('refuses the region %j', (r) => {
    expect(() => aws.awsStacks(P, r)).toThrow(/region/i)
  })
  it('takes every region it offers', () => {
    expect(aws.AWS_REGIONS.length).toBeGreaterThan(25)
    for (const r of [...aws.AWS_REGIONS, 'us-gov-west-1', 'cn-north-1']) expect(() => aws.awsStacks(P, r)).not.toThrow()
  })

  it.each(['', '-x', '1a', 'a/b', 'a_b', 'arn:aws:x', 'x'.repeat(129)])('refuses the stack %j', (s) => {
    expect(() => aws.awsStackResources(P, R, s)).toThrow(/stack/i)
  })
  it.each(['', '-x', 'a/b', 'a b', 'arn:aws:x', 'file://x'])('refuses the group %j', (g) => {
    expect(() => aws.awsGroupResources(P, R, g)).toThrow(/group/i)
  })
  it('takes the longer group names of applications', () => {
    expect(() => aws.awsGroupResources(P, R, 'Shop.app_1/0abcdefghijklmnopqrstuvwxy')).not.toThrow()
  })
  it('refuses services, functions and target groups of the wrong shape', () => {
    expect(() => aws.awsEcsServices(P, R, '-c', ['a'])).toThrow(/name/i)
    expect(() => aws.awsEcsServices(P, R, 'c', ['--debug'])).toThrow(/name/i)
    expect(() => aws.awsEcsServices(P, R, 'c', [])).toThrow(/one to 10/i)
    expect(() => aws.awsEcsServices(P, R, 'c', Array.from({ length: 11 }, (_, i) => `s${i}`))).toThrow(/one to 10/i)
    expect(() => aws.awsMetrics(P, R, { functions: ['a:b'], targetGroups: [] }, 0)).toThrow(/name/i)
    expect(() => aws.awsMetrics(P, R, { functions: [], targetGroups: ['targetgroup/x"/0'] }, 0)).toThrow(/target group/i)
    expect(() => aws.awsCalls(P, R, 0, Number.NaN)).toThrow(/time/i)
  })

  it('asks for the last 24 hours of counts and times, an hour a value', () => {
    const now = Date.parse('2026-12-31T12:00:00Z')
    const c = aws.awsMetrics(P, R, { functions: ['shop-jobs'], targetGroups: [TG] }, now)
    expect(valueOf(c.args, '--start-time')).toBe('2026-12-30T12:00:00.000Z')
    expect(valueOf(c.args, '--end-time')).toBe('2026-12-31T12:00:00.000Z')
    const asked = JSON.parse(valueOf(c.args, '--metric-data-queries')) as { Id: string; Expression?: string; MetricStat?: { Metric: { MetricName: string; Dimensions: unknown }; Period: number; Stat: string } }[]
    expect(asked.slice(0, 3).map((q) => [q.Id, q.MetricStat!.Metric.MetricName, q.MetricStat!.Stat, q.MetricStat!.Period])).toEqual([['f0n', 'Invocations', 'Sum', 3600], ['f0bad', 'Errors', 'Sum', 3600], ['f0p95', 'Duration', 'p95', 3600]])
    expect(asked[0]!.MetricStat!.Metric.Dimensions).toEqual([{ Name: 'FunctionName', Value: 'shop-jobs' }])
    expect(asked.slice(3).map((q) => q.Id)).toEqual(['t0n', 't0bad', 't0p95'])
    for (const q of asked.slice(3)) expect(q.Expression).toContain(`TargetGroup="${TG}"`)
  })

  it('knows its own commands, and not a copy or a changed one', () => {
    const c = aws.awsProfiles()
    expect(aws.isListed(c)).toBe(true)
    expect(aws.isListed({ ...c })).toBe(false)
    expect(() => (c.args as string[]).push('--debug')).toThrow()
  })

  it('shows people the commands it runs, word for word, with the names left as blanks', () => {
    const shown = aws.describeCommands()
    expect(shown.map((s) => s.id)).toEqual(all().map((c) => c.id))
    for (const s of shown) expect(s.why.length).toBeGreaterThan(5)
    const text = shown.find((s) => s.id === 'services')!.command
    const quoted = (a: string): string => (/[\s"'`]/.test(a) ? JSON.stringify(a) : a)
    expect(text.replace('<profile>', P).replace('<region>', R).replace('<cluster>', 'shop-cluster').replace('<service>', 'shop-api')).toBe(['aws', ...aws.awsEcsServices(P, R, 'shop-cluster', ['shop-api']).args].map(quoted).join(' '))
  })
})
