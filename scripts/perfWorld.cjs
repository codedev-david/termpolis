#!/usr/bin/env node
// npm run perf:world -- --machine <name> [--tiers high,low,flat] [--software] [--no-build]
//
// The hardware proof of the Holotable look (plan Task 20, look spec §6): runs e2e/world-perf.spec.ts on this machine
// once per Quality tier, at 1920x1080 (the spec's viewport), and writes every tier's numbers to
// docs/perf/lumopolis/<machine>-<date>.json (<machine>-<date>-software.json for a software run).
//   - By default the app runs with the GPU on (TERMPOLIS_PERF_HW=1: launchWorldApp passes no SwiftShader switch), in
//     High, Low and Flat, each held as the Quality menu holds it (TERMPOLIS_PERF_TIER).
//   - --software leaves TERMPOLIS_PERF_HW unset, so the launch forces SwiftShader as CI does and the map draws in
//     software, as on a machine with no GPU. It runs High only: the spec's software floor is set at High.
//   - --machine names the machine in the file name (letters, digits and dashes). It is asked for, not read from the
//     host name, so a work machine's name never reaches the repository.
// The app is built once first (npx electron-vite build), unless --no-build; each run then uses that build
// (TERMPOLIS_E2E_PREBUILT=1) with no retry. A run that fails a check still has its numbers written, marked failed,
// and the script then exits 1.
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const TIERS = ['high', 'low', 'flat']
const SPEC = 'e2e/world-perf.spec.ts'

/** The options from the command line, or `{ error }` saying what is wrong. */
function parseArgs(argv) {
  const opts = { machine: null, tiers: TIERS, software: false, build: true }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--software') opts.software = true
    else if (a === '--no-build') opts.build = false
    else if (a === '--machine' || a === '--tiers') {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) return { error: `${a} needs a value` }
      if (a === '--machine') opts.machine = v
      else opts.tiers = v.split(',').map((t) => t.trim()).filter(Boolean)
    } else return { error: `unknown argument ${a}` }
  }
  if (!opts.machine) return { error: '--machine <name> is required (e.g. --machine arc-laptop)' }
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/i.test(opts.machine)) return { error: `--machine ${opts.machine}: letters, digits and dashes only, at most 40` }
  const bad = opts.tiers.filter((t) => !TIERS.includes(t))
  if (bad.length > 0 || opts.tiers.length === 0) return { error: `--tiers takes ${TIERS.join(', ')}, not ${bad.join(', ') || 'nothing'}` }
  if (opts.software && (opts.tiers.length !== 1 || opts.tiers[0] !== 'high')) {
    if (argv.includes('--tiers')) return { error: '--software runs High only: the software floor is set at High' }
    opts.tiers = ['high']
  }
  return opts
}

/** The file the run writes, relative to the repository: docs/perf/lumopolis/<machine>-<YYYY-MM-DD>[-software].json. */
function outName(machine, date, software) {
  return path.join('docs', 'perf', 'lumopolis', `${machine.toLowerCase()}-${date.toISOString().slice(0, 10)}${software ? '-software' : ''}.json`)
}

/** The orbit results the spec wrote to `dir` (test-results/world-perf), sorted by file name; none when it is missing. */
function readResults(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }))
}

/** The environment of one tier's run. */
function runEnv(base, tier, software) {
  const env = { ...base, TERMPOLIS_PERF_TIER: tier, TERMPOLIS_E2E_PREBUILT: '1' }
  if (software) delete env.TERMPOLIS_PERF_HW
  else env.TERMPOLIS_PERF_HW = '1'
  return env
}

function main(argv = process.argv.slice(2), deps = {}) {
  const run = deps.run ?? ((cmd, args, env) => spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' }).status ?? 1)
  const root = deps.root ?? path.join(__dirname, '..')
  const now = deps.now ?? new Date()
  const log = deps.log ?? console.log
  const opts = parseArgs(argv)
  if (opts.error) {
    log(`perf:world: ${opts.error}`)
    return 2
  }
  if (opts.build && run('npx', ['electron-vite', 'build'], process.env) !== 0) {
    log('perf:world: the build failed')
    return 1
  }
  const runs = []
  for (const tier of opts.tiers) {
    log(`perf:world: ${tier}${opts.software ? ', in software' : ', GPU on'}`)
    const status = run('npx', ['playwright', 'test', SPEC, '--retries=0', '--workers=1'], runEnv(process.env, tier, opts.software))
    // Read after each run: Playwright empties test-results when the next one starts.
    runs.push({ tier, passed: status === 0, results: readResults(path.join(root, 'test-results', 'world-perf')) })
  }
  const out = outName(opts.machine, now, opts.software)
  const cpus = os.cpus()
  const record = {
    machine: opts.machine,
    date: now.toISOString(),
    mode: opts.software ? 'software' : 'hardware',
    platform: `${process.platform} ${os.release()} ${process.arch}`,
    cpu: cpus.length > 0 ? `${cpus[0].model.trim()} x ${cpus.length}` : 'unknown',
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    runs,
  }
  fs.mkdirSync(path.join(root, path.dirname(out)), { recursive: true })
  fs.writeFileSync(path.join(root, out), `${JSON.stringify(record, null, 2)}\n`)
  const failed = runs.filter((r) => !r.passed).map((r) => r.tier)
  log(`perf:world: wrote ${out}${failed.length > 0 ? `; failed: ${failed.join(', ')}` : ''}`)
  return failed.length > 0 ? 1 : 0
}

if (require.main === module) process.exit(main())

module.exports = { parseArgs, outName, readResults, runEnv, main, TIERS }
