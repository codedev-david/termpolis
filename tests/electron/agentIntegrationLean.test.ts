// @vitest-environment node
// LEANMODE (1.64.0, on by default from 1.64.1): lean mode in Agent Integration. It is on while the agents are connected
// (consent granted), the memory hook is on and the user has not turned it off: no stored choice means on. The ledger is
// saved before any file is written; off, disconnect and --disconnect-agents take the files back; the hook turned off
// stops it and the hook back on brings it back; an explicit off survives a disconnect and a reconnect.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, truncateSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  bootAgentIntegration, connectAccountProfile, disconnectAccountProfile, disconnectAgentIntegration,
  getAgentIntegrationStatus, isLeanModeOnAsync, prepareCodexLaunch, setAgentIntegration,
} from '../../src/main/agentIntegrationManager'
import type { ProfileTarget } from '../../src/main/agentIntegrationManager'
import { CODEX_BASE_INSTRUCTION } from '../../src/main/codexParity'
import { LEAN_AUDIT_TEXT, LEAN_NEEDS_HOOK, LEAN_REVIEW_TEXT, LEAN_RULE, LEAN_SKILL_TEXT } from '../../src/shared/leanText'
import {
  blockWrites, codexServerToml, createSandbox, readJson, readText, unblockWrites, writeLedger as writeFixtureLedger, writeText,
} from './_agentIntegrationManagerFixture'
import type { Sandbox } from './_agentIntegrationManagerFixture'

let sb: Sandbox

beforeEach(() => {
  sb = createSandbox()
  sb.rt.hookShell = 'sh'
  mkdirSync(sb.paths.claudeDir, { recursive: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  sb.dispose()
})

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')
const files = (dir: string): { skill: string; review: string; audit: string } => ({
  skill: join(dir, 'skills', 'termpolis-lean', 'SKILL.md'),
  review: join(dir, 'commands', 'termpolis-lean-review.md'),
  audit: join(dir, 'commands', 'termpolis-lean-audit.md'),
})
const records = (dir: string): Array<{ path: string; sha256: string }> => {
  const f = files(dir)
  return [
    { path: f.skill, sha256: sha(LEAN_SKILL_TEXT) },
    { path: f.review, sha256: sha(LEAN_REVIEW_TEXT) },
    { path: f.audit, sha256: sha(LEAN_AUDIT_TEXT) },
  ]
}
const installed = (dir: string): boolean[] => Object.values(files(dir)).map((f) => existsSync(f))
const ALL = [true, true, true]
const NONE = [false, false, false]
const ledger = (): any => readJson(sb.ledgerFile)
/** The fixture starts other tests with lean mode off; here a ledger has no stored choice unless the test gives one. */
const writeLedger = (box: Sandbox, fields: Record<string, unknown> = {}): void =>
  writeFixtureLedger(box, { leanMode: undefined, ...fields })
const leanOn = (): ReturnType<typeof setAgentIntegration> => setAgentIntegration(sb.rt, { connect: true, leanMode: true } as never)

function claudeTarget(name: string): ProfileTarget {
  const dir = join(sb.home, name)
  mkdirSync(dir, { recursive: true })
  return { agent: 'claude', dir, claudeJson: join(dir, '.claude.json'), accountId: 'acc_000000000001' }
}

describe('turning lean mode on', () => {
  it('writes the skill and both commands, records each hash in the ledger and reads back in the status', () => {
    writeLedger(sb, { consent: 'granted' })
    const r = leanOn()
    expect(r.saveError).toBeUndefined()
    const f = files(sb.paths.claudeDir)
    expect(readText(f.skill)).toBe(LEAN_SKILL_TEXT)
    expect(readText(f.review)).toBe(LEAN_REVIEW_TEXT)
    expect(readText(f.audit)).toBe(LEAN_AUDIT_TEXT)
    expect(r.changes).toEqual(expect.arrayContaining([
      { agent: 'claude', file: f.skill, action: 'add', what: 'Lean mode skill' },
      { agent: 'claude', file: f.review, action: 'add', what: 'Lean mode review command' },
      { agent: 'claude', file: f.audit, action: 'add', what: 'Lean mode audit command' },
    ]))
    expect(ledger().leanMode).toBe(true)
    expect(ledger().leanFiles).toEqual(records(sb.paths.claudeDir))
    expect(r.status.leanMode).toBe(true)
    expect(r.status.leanFiles).toEqual(records(sb.paths.claudeDir).map((x) => x.path))
    expect(getAgentIntegrationStatus(sb.paths)).toMatchObject({ leanMode: true, leanFiles: r.status.leanFiles })
  })

  it('again: nothing is written twice', () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    const again = leanOn()
    expect(again.changes.filter((c) => c.what.startsWith('Lean mode'))).toEqual([])
    expect(ledger().leanFiles).toEqual(records(sb.paths.claudeDir))
  })

  it('with the memory hook off: refused with a row saying why, and nothing written', () => {
    writeLedger(sb, { consent: 'granted', primerHook: false })
    const r = leanOn()
    expect(r.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: 'claude', action: 'skipped', what: 'Lean mode', error: LEAN_NEEDS_HOOK }),
    ]))
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
    expect(ledger().leanMode).toBeUndefined()
    expect(r.status.leanMode).toBe(false)
    // Asked for with the hook turned off in the same call: the same refusal.
    writeLedger(sb, { consent: 'granted' })
    const both = setAgentIntegration(sb.rt, { connect: true, primerHook: false, leanMode: true } as never)
    expect(both.changes.some((c) => c.what === 'Lean mode' && c.action === 'skipped')).toBe(true)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
  })

  it('declined or never answered: a disconnect request carrying leanMode writes nothing', () => {
    writeLedger(sb)
    const r = setAgentIntegration(sb.rt, { connect: false, leanMode: true } as never)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
    expect(ledger().leanMode).toBeUndefined()
    expect(r.status.leanMode).toBe(false)
    expect(r.status.leanFiles).toEqual([])
  })

  it('saves the ledger before any file: when the ledger cannot be saved, no lean file is written', () => {
    writeLedger(sb, { consent: 'granted' })
    blockWrites(sb.ledgerFile)
    const r = leanOn()
    expect(r.saveError).toMatch(/EISDIR|EPERM|EACCES/)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
    unblockWrites(sb.ledgerFile)
  })

  it("keeps the user's own command of the same name and says so", () => {
    writeLedger(sb, { consent: 'granted' })
    const f = files(sb.paths.claudeDir)
    writeText(f.review, 'My own review.\n')
    const r = leanOn()
    expect(readText(f.review)).toBe('My own review.\n')
    expect(r.changes).toContainEqual({
      agent: 'claude', file: f.review, action: 'skipped', what: 'Lean mode review command',
      error: 'a file with this name is already there; yours is kept',
    })
    expect(ledger().leanFiles.map((x: { path: string }) => x.path)).toEqual([f.skill, f.audit])
  })
})

describe('on by default: no stored choice means on', () => {
  it('a consented ledger with no leanMode is on at boot: files installed in the default folder, recorded, status on', () => {
    writeLedger(sb, { consent: 'granted' })
    const r = bootAgentIntegration(sb.rt)
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
    expect(r.status.leanMode).toBe(true)
    expect(ledger().leanFiles).toEqual(records(sb.paths.claudeDir))
    // The default is not written down as a choice.
    expect(ledger()).not.toHaveProperty('leanMode')
    expect(getAgentIntegrationStatus(sb.paths).leanMode).toBe(true)
  })

  it('a stored null counts as no choice: on', () => {
    writeLedger(sb, { consent: 'granted', leanMode: null })
    expect(bootAgentIntegration(sb.rt).status.leanMode).toBe(true)
  })

  it('an explicit true is on, and is kept as a choice', () => {
    writeLedger(sb, { consent: 'granted', leanMode: true })
    const r = bootAgentIntegration(sb.rt)
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
    expect(r.status.leanMode).toBe(true)
    expect(ledger().leanMode).toBe(true)
    expect(ledger().leanFiles).toEqual(records(sb.paths.claudeDir))
  })

  it.each<[string, unknown]>([['false', false], ['the string "off"', 'off'], ['the string "true"', 'true'], ['1', 1], ['an object', { on: true }]])(
    'a stored leanMode of %s is a choice that is not true: off at boot, no files, status off',
    (_label, value) => {
      writeLedger(sb, { consent: 'granted', leanMode: value })
      const r = bootAgentIntegration(sb.rt)
      expect(installed(sb.paths.claudeDir)).toEqual(NONE)
      expect(r.status.leanMode).toBe(false)
      expect(getAgentIntegrationStatus(sb.paths).leanMode).toBe(false)
    },
  )

  it('with no consent on record, or declined, or the hook off, the default is off and nothing is written', () => {
    writeLedger(sb, { consent: null })
    expect(bootAgentIntegration(sb.rt).status.leanMode).toBe(false)
    writeLedger(sb, { consent: 'declined' })
    expect(bootAgentIntegration(sb.rt).status.leanMode).toBe(false)
    writeLedger(sb, { consent: 'granted', primerHook: false })
    expect(bootAgentIntegration(sb.rt).status.leanMode).toBe(false)
    // An install an older Termpolis connected, not yet reviewed: the review comes first, so no new files.
    writeLedger(sb, { consent: null, legacy: true })
    expect(bootAgentIntegration(sb.rt).status.leanMode).toBe(false)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
  })

  it('an explicit true with no consent, or with the hook off, is off', () => {
    writeLedger(sb, { consent: null, leanMode: true })
    expect(bootAgentIntegration(sb.rt).status.leanMode).toBe(false)
    writeLedger(sb, { consent: 'granted', primerHook: false, leanMode: true })
    expect(bootAgentIntegration(sb.rt).status.leanMode).toBe(false)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
  })

  it('the first start after an update puts the files in every connected account profile too', () => {
    writeLedger(sb, { consent: 'granted' })
    const c = claudeTarget('.claude-codedev')
    sb.rt.profiles = [c]
    const r = bootAgentIntegration(sb.rt)
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
    expect(installed(c.dir)).toEqual(ALL)
    expect(r.changes.filter((x) => x.what.startsWith('Lean mode') && x.action === 'add')).toHaveLength(6)
  })

  it("at that start the user's own command of the same name is kept, and a second start writes nothing more", () => {
    writeLedger(sb, { consent: 'granted' })
    const f = files(sb.paths.claudeDir)
    writeText(f.review, 'My own review.\n')
    const first = bootAgentIntegration(sb.rt)
    expect(readText(f.review)).toBe('My own review.\n')
    expect(first.changes).toContainEqual(expect.objectContaining({ file: f.review, action: 'skipped', what: 'Lean mode review command' }))
    expect(readText(f.skill)).toBe(LEAN_SKILL_TEXT)
    expect(ledger().leanFiles.map((x: { path: string }) => x.path)).toEqual([f.skill, f.audit])
    const second = bootAgentIntegration(sb.rt)
    expect(second.changes.filter((x) => x.what.startsWith('Lean mode') && x.action === 'add')).toEqual([])
  })

  it('a start with lean turned off writes no lean file and leaves the own file of the user alone', () => {
    writeLedger(sb, { consent: 'granted', leanMode: false })
    const f = files(sb.paths.claudeDir)
    writeText(f.review, 'My own review.\n')
    const r = bootAgentIntegration(sb.rt)
    expect(r.changes.filter((x) => x.what.startsWith('Lean mode'))).toEqual([])
    expect(readText(f.review)).toBe('My own review.\n')
  })

  it('a first connect (consent null to granted) with no leanMode in the request turns the default on and writes the files', () => {
    writeLedger(sb)
    const r = setAgentIntegration(sb.rt, { connect: true })
    expect(r.status.leanMode).toBe(true)
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
  })
})

describe('isLeanModeOnAsync, which the memory hook asks at each session start', () => {
  it('is true for a ledger that has lean mode on: not turned off, connected and with the memory hook', async () => {
    writeLedger(sb, { consent: 'granted' })
    expect(await isLeanModeOnAsync(sb.paths)).toBe(true)
    writeLedger(sb, { consent: 'granted', leanMode: true })
    expect(await isLeanModeOnAsync(sb.paths)).toBe(true)
    writeLedger(sb, { consent: 'granted', leanMode: false })
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
    writeLedger(sb, { consent: 'declined' })
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
    writeLedger(sb, { consent: 'granted', primerHook: false, leanMode: true })
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
    writeLedger(sb, { consent: null, leanMode: true })
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
    writeLedger(sb, { consent: 'granted', leanMode: 'true' })
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
    writeLedger(sb, { consent: null })
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
  })

  it('is false, and creates nothing, with no ledger, an unreadable one, one too big, or no absolute userData', async () => {
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
    expect(existsSync(sb.ledgerFile)).toBe(false)
    mkdirSync(sb.paths.userData, { recursive: true })
    writeFileSync(sb.ledgerFile, '{ not json')
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
    writeLedger(sb, { consent: 'granted', leanMode: true })
    // Past the 32 MiB config limit; the extension is a hole, so nothing that size is written.
    truncateSync(sb.ledgerFile, 32 * 1024 * 1024 + 1)
    expect(await isLeanModeOnAsync(sb.paths)).toBe(false)
    writeLedger(sb, { consent: 'granted', leanMode: true })
    expect(await isLeanModeOnAsync({ ...sb.paths, userData: 'relative/userData' })).toBe(false)
  })
})

describe('the ledger keeps only lean records it can trust', () => {
  it('drops a null, a string, a relative path and a file lean mode never writes', () => {
    const good = records(sb.paths.claudeDir)
    writeLedger(sb, {
      consent: 'granted',
      leanFiles: [null, 'x', { path: 'relative/SKILL.md', sha256: good[0].sha256 }, { path: join(sb.home, 'other.md'), sha256: good[0].sha256 }, ...good],
    })
    expect(getAgentIntegrationStatus(sb.paths).leanFiles).toEqual(good.map((r) => r.path))
  })
})

describe('turning it off', () => {
  it('leanMode: false takes the files back and clears the ledger', () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    const r = setAgentIntegration(sb.rt, { connect: true, leanMode: false } as never)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
    expect(existsSync(join(sb.paths.claudeDir, 'skills', 'termpolis-lean'))).toBe(false)
    expect(r.changes.filter((c) => c.what.startsWith('Lean mode')).map((c) => c.action)).toEqual(['remove', 'remove', 'remove'])
    // The choice is kept, so the default does not turn it back on.
    expect(ledger().leanMode).toBe(false)
    expect(ledger().leanFiles).toBeUndefined()
    expect(r.status).toMatchObject({ leanMode: false, leanFiles: [] })
    expect(bootAgentIntegration(sb.rt).status.leanMode).toBe(false)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
  })

  it('leanMode: false on a ledger that never had lean mode written (the default was on) takes the default files back', () => {
    writeLedger(sb, { consent: 'granted' })
    bootAgentIntegration(sb.rt)
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
    const r = setAgentIntegration(sb.rt, { connect: true, leanMode: false } as never)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
    expect(r.status.leanMode).toBe(false)
    expect(ledger().leanMode).toBe(false)
  })

  it('a connect that leaves leanMode out keeps it as it was', () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    const r = setAgentIntegration(sb.rt, { connect: true })
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
    expect(r.status.leanMode).toBe(true)
  })

  it('turning the memory hook off stops lean mode, and turning it back on brings it back', () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    const r = setAgentIntegration(sb.rt, { connect: true, primerHook: false })
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
    expect(r.status.leanMode).toBe(false)
    expect(r.changes.filter((c) => c.what.startsWith('Lean mode')).map((c) => c.action)).toEqual(['remove', 'remove', 'remove'])
    const back = setAgentIntegration(sb.rt, { connect: true, primerHook: true })
    expect(back.status.leanMode).toBe(true)
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
  })

  it('an explicit off stays off when the memory hook goes off and on again', () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    setAgentIntegration(sb.rt, { connect: true, leanMode: false } as never)
    setAgentIntegration(sb.rt, { connect: true, primerHook: false })
    expect(setAgentIntegration(sb.rt, { connect: true, primerHook: true }).status.leanMode).toBe(false)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
  })

  it("a file the user edited after Termpolis wrote it is kept: it is the user's now", () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    const f = files(sb.paths.claudeDir)
    writeText(f.audit, `${LEAN_AUDIT_TEXT}Mine too.\n`)
    const r = setAgentIntegration(sb.rt, { connect: true, leanMode: false } as never)
    expect(readText(f.audit)).toBe(`${LEAN_AUDIT_TEXT}Mine too.\n`)
    expect(r.changes).toContainEqual(expect.objectContaining({ file: f.audit, action: 'skipped', what: 'Lean mode audit command' }))
    expect(existsSync(f.skill)).toBe(false)
  })
})

describe('disconnect', () => {
  it.each<[string, () => void]>([
    ['from Settings', () => { setAgentIntegration(sb.rt, { connect: false }) }],
    ['by --disconnect-agents (the uninstallers)', () => { disconnectAgentIntegration(sb.paths) }],
  ])('%s takes the files back and leaves neither leanMode nor leanFiles in the ledger', (_label, run) => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    run()
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
    expect(ledger()).not.toHaveProperty('leanMode')
    expect(ledger()).not.toHaveProperty('leanFiles')
    expect(getAgentIntegrationStatus(sb.paths)).toMatchObject({ leanMode: false, leanFiles: [] })
  })

  it('a reconnect brings the default (on) back when the user never turned it off', () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    setAgentIntegration(sb.rt, { connect: false })
    const r = setAgentIntegration(sb.rt, { connect: true })
    expect(r.status.leanMode).toBe(true)
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
  })

  it('an explicit off survives a disconnect and a reconnect', () => {
    writeLedger(sb, { consent: 'granted' })
    setAgentIntegration(sb.rt, { connect: true, leanMode: false } as never)
    setAgentIntegration(sb.rt, { connect: false })
    expect(ledger().leanMode).toBe(false)
    const r = setAgentIntegration(sb.rt, { connect: true })
    expect(r.status.leanMode).toBe(false)
    expect(installed(sb.paths.claudeDir)).toEqual(NONE)
  })

  it('a lean file it could not take back stays on record for the next disconnect', () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    const f = files(sb.paths.claudeDir)
    // The file's place is taken by a folder Termpolis cannot remove as a file.
    rmSync(f.review)
    mkdirSync(f.review)
    const recorded = { path: f.review, sha256: sha(LEAN_REVIEW_TEXT) }
    writeLedger(sb, { consent: 'granted', leanMode: true, leanFiles: [recorded] })
    disconnectAgentIntegration(sb.paths)
    expect(ledger()).not.toHaveProperty('leanMode')
    expect(ledger().leanFiles).toEqual([recorded])
  })

  it.each<[string, () => unknown]>([
    ['the next disconnect', () => disconnectAgentIntegration(sb.paths)],
    ['the next apply (a connect with lean mode off)', () => setAgentIntegration(sb.rt, { connect: true })],
    ['the next start', () => bootAgentIntegration(sb.rt)],
  ])('%s tries a lean file it could not take back again, and forgets it once it is gone', (_label, retry) => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    const f = files(sb.paths.claudeDir)
    rmSync(f.review)
    mkdirSync(f.review)
    const recorded = { path: f.review, sha256: sha(LEAN_REVIEW_TEXT) }
    setAgentIntegration(sb.rt, { connect: true, leanMode: false } as never)
    expect(ledger().leanFiles).toEqual([recorded])
    expect(ledger().leanMode).toBe(false)
    // Still blocked: tried again, still on record, nothing else touched.
    retry()
    expect(ledger().leanFiles).toEqual([recorded])
    // The obstacle is gone and the file Termpolis wrote is back in its place: the next try takes it back.
    rmSync(f.review, { recursive: true })
    writeText(f.review, LEAN_REVIEW_TEXT)
    retry()
    expect(existsSync(f.review)).toBe(false)
    expect(ledger()).not.toHaveProperty('leanFiles')
    expect(ledger().leanMode).toBe(false)
  })
})

describe('account profiles', () => {
  it('lean files go into every connected Claude profile, and come back out with off', () => {
    writeLedger(sb, { consent: 'granted' })
    const c = claudeTarget('.claude-codedev')
    sb.rt.profiles = [c]
    const r = leanOn()
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
    expect(installed(c.dir)).toEqual(ALL)
    expect(r.status.leanFiles).toEqual(expect.arrayContaining(Object.values(files(c.dir))))
    setAgentIntegration(sb.rt, { connect: true, leanMode: false } as never)
    expect(installed(c.dir)).toEqual(NONE)
  })

  it('a profile whose skills/ and commands/ link to the default folder gets each file once', () => {
    writeLedger(sb, { consent: 'granted' })
    const c = claudeTarget('.claude-work')
    mkdirSync(join(sb.paths.claudeDir, 'skills'), { recursive: true })
    mkdirSync(join(sb.paths.claudeDir, 'commands'), { recursive: true })
    sb.link(join(sb.paths.claudeDir, 'skills'), join(c.dir, 'skills'))
    sb.link(join(sb.paths.claudeDir, 'commands'), join(c.dir, 'commands'))
    sb.rt.profiles = [c]
    const r = leanOn()
    expect(r.changes.filter((x) => x.what.startsWith('Lean mode') && x.action === 'add')).toHaveLength(3)
    expect(r.changes.filter((x) => x.what.startsWith('Lean mode') && x.action === 'skipped')).toEqual([])
    expect(ledger().leanFiles).toHaveLength(3)
    const off = setAgentIntegration(sb.rt, { connect: true, leanMode: false } as never)
    expect(off.changes.filter((x) => x.what.startsWith('Lean mode')).map((x) => x.action)).toEqual(['remove', 'remove', 'remove'])
  })

  it('connecting an account later adds the lean files there; disconnecting that account takes them back', () => {
    writeLedger(sb, { consent: 'granted' })
    leanOn()
    const c = claudeTarget('.claude-new')
    const rows = connectAccountProfile(sb.rt, c)
    expect(installed(c.dir)).toEqual(ALL)
    expect(rows.filter((x) => x.what.startsWith('Lean mode')).map((x) => x.action)).toEqual(['add', 'add', 'add'])
    expect(ledger().leanFiles).toEqual(expect.arrayContaining(records(c.dir)))
    disconnectAccountProfile(sb.paths, c)
    expect(installed(c.dir)).toEqual(NONE)
    // The default profile's files are Agent Integration's, untouched by an account's disconnect.
    expect(installed(sb.paths.claudeDir)).toEqual(ALL)
  })

  it('lean on by default and not yet applied: connecting an account writes its files and starts the record', () => {
    writeLedger(sb, { consent: 'granted' })
    const c = claudeTarget('.claude-first')
    connectAccountProfile(sb.rt, c)
    expect(installed(c.dir)).toEqual(ALL)
    expect(ledger().leanFiles).toEqual(records(c.dir))
  })

  it('a profile the ledger could not record first gets no lean file (R9 write-ahead), at a start or a connect', () => {
    writeLedger(sb, { consent: 'granted' })
    const c = claudeTarget('.claude-c')
    sb.rt.profiles = [c]
    blockWrites(sb.ledgerFile)
    try {
      bootAgentIntegration(sb.rt)
      expect(connectAccountProfile(sb.rt, c).filter((x) => x.what.startsWith('Lean mode'))).toEqual([])
    } finally {
      unblockWrites(sb.ledgerFile)
    }
    expect(installed(c.dir)).toEqual(NONE)
  })

  it('with lean turned off, connecting an account writes no lean file', () => {
    writeLedger(sb, { consent: 'granted', leanMode: false })
    const c = claudeTarget('.claude-plain')
    connectAccountProfile(sb.rt, c)
    expect(installed(c.dir)).toEqual(NONE)
  })
})

describe('Codex with lean mode', () => {
  let proj: string
  beforeEach(() => {
    proj = join(sb.home, 'proj')
    mkdirSync(proj)
    writeText(sb.files.codex, codexServerToml('node', [sb.adapter]))
  })

  it('on: the launch instruction carries the rule, and the answer-style steering gives way to it', () => {
    writeLedger(sb, { consent: 'granted', leanMode: true })
    expect(prepareCodexLaunch(sb.paths, proj).developerInstructions).toBe(`${CODEX_BASE_INSTRUCTION} ${LEAN_RULE}`)
    expect(prepareCodexLaunch(sb.paths, proj, { steering: 'Keep it short.' }).developerInstructions).toBe(`${CODEX_BASE_INSTRUCTION} ${LEAN_RULE}`)
  })

  it('on by default: a ledger with no leanMode carries the rule too', () => {
    writeLedger(sb, { consent: 'granted' })
    expect(prepareCodexLaunch(sb.paths, proj).developerInstructions).toBe(`${CODEX_BASE_INSTRUCTION} ${LEAN_RULE}`)
  })

  it('off, or on with the hook off: as before', () => {
    writeLedger(sb, { consent: 'granted', leanMode: false })
    expect(prepareCodexLaunch(sb.paths, proj, { steering: 'Keep it short.' }).developerInstructions).toBe(`${CODEX_BASE_INSTRUCTION} Keep it short.`)
    writeLedger(sb, { consent: 'granted', primerHook: false, leanMode: true })
    expect(prepareCodexLaunch(sb.paths, proj).developerInstructions).toBe(CODEX_BASE_INSTRUCTION)
    writeLedger(sb, { consent: 'granted', leanMode: 'true' })
    expect(prepareCodexLaunch(sb.paths, proj).developerInstructions).toBe(CODEX_BASE_INSTRUCTION)
  })

  it("the user's own developer_instructions still win, and the status says lean mode is not added there", () => {
    writeText(sb.files.codex, `developer_instructions = "Be terse."\n\n${codexServerToml('node', [sb.adapter])}`)
    writeLedger(sb, { consent: 'granted', leanMode: true })
    expect(prepareCodexLaunch(sb.paths, proj)).toMatchObject({ developerInstructions: null, skipped: 'user-set' })
    expect(getAgentIntegrationStatus(sb.paths).leanCodexUserSet).toBe(true)
    writeLedger(sb, { consent: 'granted', leanMode: false })
    expect(getAgentIntegrationStatus(sb.paths)).not.toHaveProperty('leanCodexUserSet')
  })

  it('nothing is written to Codex for lean mode: config.toml is as the launch left it with lean off', () => {
    writeLedger(sb, { consent: 'granted', leanMode: false })
    prepareCodexLaunch(sb.paths, proj)
    const off = readText(sb.files.codex)
    writeLedger(sb, { consent: 'granted', leanMode: true })
    prepareCodexLaunch(sb.paths, proj)
    expect(readText(sb.files.codex)).toBe(off)
    expect(readText(sb.files.codex)).not.toContain('Lean mode')
  })
})
