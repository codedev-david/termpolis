/**
 * A stand-in for the Azure CLI, so the cloud layer is tested through the app with no Azure account: a small Python program
 * that answers each command Lumopolis may run with a fixed answer, and writes down what it was asked and from where. On
 * Windows it is laid out as the real CLI is (az.cmd in a folder beside a Python that holds the azure.cli package), because
 * there the app starts that Python itself.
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
const ANSWERS: [string, unknown][] = [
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

export interface StandInAz {
  /** `env` for the app, with the stand-in found before any real `az`: a runner of GitHub's has one. */
  env<T extends { PATH: string; TERMPOLIS_TEST_SHIM_DIR: string }>(shims: T): T
  /** Every command so far: its arguments, and the folder it ran in. */
  ran(): { args: string[]; cwd: string }[]
}

/** Makes one in `dir`, a folder of its own. */
export function installStandInAz(dir: string): StandInAz {
  // A file a run: several run at once, and on Windows Python's append writes over another's line.
  const log = path.join(dir, 'ran')
  fs.mkdirSync(log)
  const data = path.join(dir, 'answers.json')
  fs.writeFileSync(data, JSON.stringify(ANSWERS))
  // JSON.stringify gives a string Python reads the same way.
  const program = [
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
    'print(json.dumps(answer))',
    '',
  ].join('\n')
  let bin = path.join(dir, 'bin')
  if (process.platform === 'win32') {
    const venv = path.join(dir, 'cli')
    execFileSync('python', ['-m', 'venv', '--without-pip', venv], { stdio: 'inherit' })
    bin = path.join(venv, 'Scripts', 'wbin')
    const cli = path.join(venv, 'Lib', 'site-packages', 'azure', 'cli')
    fs.mkdirSync(cli, { recursive: true })
    fs.writeFileSync(path.join(cli, '__main__.py'), program)
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'az.cmd'), '@"%~dp0..\\python.exe" -IBm azure.cli %*\r\n')
  } else {
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'az'), program, { mode: 0o755 })
  }
  return {
    // On Linux and macOS the app looks in the shim folder before it looks at PATH.
    env: (shims) => ({ ...shims, PATH: `${bin}${path.delimiter}${shims.PATH}`, TERMPOLIS_TEST_SHIM_DIR: `${bin}${path.delimiter}${shims.TERMPOLIS_TEST_SHIM_DIR}` }),
    ran: () => fs.readdirSync(log).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(log, f), 'utf8')) as { args: string[]; cwd: string }),
  }
}
