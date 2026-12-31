/**
 * Stand-ins for the Azure and AWS CLIs, so the cloud layer is tested through the app with no cloud account: a small Python
 * program that answers each command Lumopolis may run with a fixed answer, and writes down what it was asked and from
 * where. On Windows each is laid out as the real CLI is, because the app starts no .cmd file: az.cmd in a folder beside a
 * Python that holds the azure.cli package, and an aws.exe.
 */
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'

export const AZ_SUBSCRIPTION = { id: '00000000-1111-2222-3333-444444444444', name: 'Shop test' }
export const AZ_GROUP = 'shop-rg'

const id = (type: string, name: string): string => `/subscriptions/${AZ_SUBSCRIPTION.id}/resourceGroups/${AZ_GROUP}/providers/${type}/${name}`
const page = (items: unknown[]): unknown => ({ more: false, items })
const SITE = id('Microsoft.Web/sites', 'shop-api')
const DB = id('Microsoft.Sql/servers', 'shop-db')
const health = (of: string, state: string): unknown => ({ id: `${of}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`, state, since: '2026-12-30T10:00:00Z' })

/** What to look for in the arguments, first match wins, and the answer: the shape each command's own --query gives. */
const AZ_ANSWERS: [string, unknown][] = [
  ['account list', [{ ...AZ_SUBSCRIPTION, isDefault: true, state: 'Enabled' }]],
  ['group list', [{ name: AZ_GROUP, location: 'eastus' }, { name: 'other-rg', location: 'eastus' }]],
  ['resource list', [
    { id: SITE, name: 'shop-api', type: 'Microsoft.Web/sites', kind: 'app,linux', location: 'eastus' },
    { id: DB, name: 'shop-db', type: 'Microsoft.Sql/servers', kind: 'v12.0', location: 'eastus' },
  ]],
  ['Microsoft.ResourceHealth/availabilityStatuses', page([health(SITE, 'Available'), health(DB, 'Unavailable')])],
  ['/deployments?', page([{ at: '2026-12-29T09:00:00Z', status: 3, active: false }])],
  ['Microsoft.Web/sites?', page([{ id: SITE, name: 'shop-api', kind: 'app,linux', state: 'Running' }])],
  ['Microsoft.Insights/components', page([{ id: id('Microsoft.Insights/components', 'shop-ai'), name: 'shop-ai', appId: 'aaaaaaaa-1111-2222-3333-444444444444' }])],
  ['/query?query=', { columns: ['part', 'role', 'name', 'kind', 'n', 'bad', 'p95', 'last'], rows: [
    ['role', 'shop-api', '', '', 14400, 144, 850.4, null],
    ['operation', 'shop-api', 'GET /orders', '', 400, 4, 2100, null],
    ['call', 'shop-api', 'shop-db.database.windows.net | orders', 'SQL', 28800, 2, 40, null],
    ['error', 'shop-api', 'System.TimeoutException', '', 12, null, null, '2026-12-30T12:00:00Z'],
  ] }],
]

export const AWS_PROFILE = 'shop-test'
export const AWS_REGION = 'us-east-1'
export const AWS_STACK = 'shop'
const arn = (service: string, of: string): string => `arn:aws:${service}:${AWS_REGION}:111122223333:${of}`
const TIMES = [[0.02, 90], [0.04, 10]]

/** As AZ_ANSWERS. The AWS CLI prints a profile's name and its region as plain words. */
const AWS_ANSWERS: [string, unknown][] = [
  ['configure list-profiles', `${AWS_PROFILE}\nother`],
  ['configure get region', AWS_REGION],
  ['cloudformation list-stacks', [{ name: AWS_STACK, status: 'UPDATE_ROLLBACK_COMPLETE', nested: false }]],
  ['resource-groups list-groups', { more: false, items: ['shop-group'] }],
  ['cloudformation list-stack-resources', [
    { logical: 'Api', ref: 'shop-api', type: 'AWS::Lambda::Function', at: '2026-12-29T09:00:00Z' },
    { logical: 'Web', ref: arn('ecs', 'service/shop/shop-web'), type: 'AWS::ECS::Service', at: '2026-12-29T09:00:00Z' },
    { logical: 'Database', ref: 'shop-db', type: 'AWS::RDS::DBInstance', at: '2026-12-01T09:00:00Z' },
  ]],
  ['ecs describe-services', [{ name: 'shop-web', status: 'ACTIVE', want: 2, run: 2, at: '2026-12-29T09:00:00Z', rollout: 'COMPLETED', targets: [arn('elasticloadbalancing', 'targetgroup/shop-web/0123456789abcdef')] }]],
  ['rds describe-db-instances', { more: false, items: [{ name: 'shop-db', cluster: null, state: 'storage-full' }] }],
  ['cloudwatch describe-alarms', { more: false, items: [] }],
  ['cloudwatch get-metric-data', [
    { id: 'f0n', values: [14000, 400] }, { id: 'f0bad', values: [140, 4] }, { id: 'f0p95', values: [850.4, 400] },
    { id: 't0n', values: [28800] }, { id: 't0bad', values: [0] }, { id: 't0p95', values: [0.12] },
  ]],
  ['xray get-service-graph', [
    { ref: 0, name: 'shop-api', type: 'AWS::Lambda::Function', calls: [{ to: 1, count: 100, faults: 2, throttles: 0, times: TIMES }] },
    { ref: 1, name: 'orders@shop-db.example.us-east-1.rds.amazonaws.com', type: 'Database::SQL', calls: [] },
  ]],
]

export interface StandIn {
  /** `env` for the app, with the stand-in found before the real CLI: a runner of GitHub's has both. */
  env<T extends { PATH: string; TERMPOLIS_TEST_SHIM_DIR: string }>(shims: T): T
  /** Every command so far: its arguments, and the folder it ran in. */
  ran(): { args: string[]; cwd: string }[]
}

/** The program itself, with its answers and its log in `dir`. */
function program(dir: string, answers: [string, unknown][]): { text: string; ran: StandIn['ran'] } {
  // A file a run: several run at once, and on Windows Python's append writes over another's line.
  const log = path.join(dir, 'ran')
  fs.mkdirSync(log, { recursive: true })
  const data = path.join(dir, 'answers.json')
  fs.writeFileSync(data, JSON.stringify(answers))
  // JSON.stringify gives a string Python reads the same way.
  const text = [
    '#!/usr/bin/env python3',
    'import json, os, sys, time',
    'args = sys.argv[1:]',
    `ran = os.path.join(${JSON.stringify(log)}, f"{time.time_ns()}-{os.getpid()}")`,
    'with open(ran, "w", encoding="utf-8") as f:',
    '    json.dump({"args": args, "cwd": os.getcwd()}, f)',
    'os.rename(ran, ran + ".json")',
    'said = " ".join(args)',
    `with open(${JSON.stringify(data)}, encoding="utf-8") as f:`,
    '    answer = next((a for find, a in json.load(f) if find in said), None)',
    'if answer is None:',
    '    sys.exit("not a command the stand-in knows: " + said)',
    'print(answer if isinstance(answer, str) else json.dumps(answer))',
    '',
  ].join('\n')
  return { text, ran: () => fs.readdirSync(log).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(log, f), 'utf8')) as { args: string[]; cwd: string }) }
}

/** On Linux and macOS the app looks in the shim folder before it looks at PATH. */
const found = (bin: string): StandIn['env'] => (shims) => ({ ...shims, PATH: `${bin}${path.delimiter}${shims.PATH}`, TERMPOLIS_TEST_SHIM_DIR: `${bin}${path.delimiter}${shims.TERMPOLIS_TEST_SHIM_DIR}` })

function installScript(dir: string, name: string, text: string): string {
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 })
  return bin
}

/** Makes one in `dir`, a new folder of its own. */
export function installStandInAz(dir: string): StandIn {
  const { text, ran } = program(dir, AZ_ANSWERS)
  if (process.platform !== 'win32') return { env: found(installScript(dir, 'az', text)), ran }
  const venv = path.join(dir, 'cli')
  execFileSync('python', ['-m', 'venv', '--without-pip', venv], { stdio: 'inherit' })
  const bin = path.join(venv, 'Scripts', 'wbin')
  const cli = path.join(venv, 'Lib', 'site-packages', 'azure', 'cli')
  fs.mkdirSync(cli, { recursive: true })
  fs.writeFileSync(path.join(cli, '__main__.py'), text)
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'az.cmd'), '@"%~dp0..\\python.exe" -IBm azure.cli %*\r\n')
  return { env: found(bin), ran }
}

/** Makes one in `dir`, a new folder of its own. */
export function installStandInAws(dir: string): StandIn {
  const { text, ran } = program(dir, AWS_ANSWERS)
  if (process.platform !== 'win32') return { env: found(installScript(dir, 'aws', text)), ran }
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  const main = path.join(dir, 'main.py')
  fs.writeFileSync(main, text)
  // The .exe pip makes of a package's command: its launcher, which Python to start, and the program in a zip.
  execFileSync('python', ['-c', [
    'import io, os, platform, sys, zipfile',
    'from pip._vendor import distlib',
    'launcher = "t64-arm.exe" if platform.machine() == "ARM64" else "t64.exe"',
    'packed = io.BytesIO()',
    'with zipfile.ZipFile(packed, "w") as z:',
    '    z.write(sys.argv[1], "__main__.py")',
    'with open(os.path.join(distlib.__path__[0], launcher), "rb") as f:',
    '    start = f.read()',
    'with open(sys.argv[2], "wb") as f:',
    '    f.write(start + f\'#!"{sys.executable}"\\n\'.encode() + packed.getvalue())',
  ].join('\n'), main, path.join(bin, 'aws.exe')], { stdio: 'inherit' })
  return { env: found(bin), ran }
}
