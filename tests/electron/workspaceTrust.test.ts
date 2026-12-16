// Unit tests for workspaceTrust.
//
// Covers the store (trust/revoke/list/isTrusted), persistence, parent-path
// matching, prompt behavior under test env flags, and the malformed-store
// fallback. Dialog interactions are exercised in the IPC integration suite.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, sep } from 'path'

const { mockShowMessageBox } = vi.hoisted(() => ({
  mockShowMessageBox: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()) },
  BrowserWindow: class {},
  dialog: { showMessageBox: mockShowMessageBox },
}))

async function freshModule() {
  vi.resetModules()
  return await import('../../src/main/workspaceTrust')
}

describe('workspaceTrust store', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tp-trust-'))
    mockShowMessageBox.mockReset()
    delete process.env.TERMPOLIS_TEST_TRUST
    // Skip the icacls spawn in writeSecureFile — otherwise tests that write
    // the store multiple times blow past the 5s vitest timeout on Windows.
    process.env.TERMPOLIS_SKIP_ACL = '1'
  })

  afterEach(() => {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
    delete process.env.TERMPOLIS_SKIP_ACL
  })

  it('isWorkspaceTrusted returns false for unknown paths', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    expect(m.isWorkspaceTrusted(join(dir, 'project-a'))).toBe(false)
  })

  it('trustWorkspace + isWorkspaceTrusted round-trip', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const p = join(dir, 'project-a')
    m.trustWorkspace(p)
    expect(m.isWorkspaceTrusted(p)).toBe(true)
  })

  it('child paths inherit trust from trusted parent', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    m.trustWorkspace(dir)
    expect(m.isWorkspaceTrusted(join(dir, 'nested', 'deep'))).toBe(true)
  })

  it('sibling paths do not inherit trust', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    m.trustWorkspace(join(dir, 'alpha'))
    expect(m.isWorkspaceTrusted(join(dir, 'alpha-evil'))).toBe(false)
  })

  it('revokeWorkspaceTrust removes trust', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const p = join(dir, 'project-a')
    m.trustWorkspace(p)
    m.revokeWorkspaceTrust(p)
    expect(m.isWorkspaceTrusted(p)).toBe(false)
  })

  it('listTrustedWorkspaces returns all trusted paths', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    m.trustWorkspace(join(dir, 'a'))
    m.trustWorkspace(join(dir, 'b'))
    const list = m.listTrustedWorkspaces()
    expect(list).toHaveLength(2)
  })

  it('persists trusted paths to disk', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    m.trustWorkspace(join(dir, 'persist-me'))
    const store = readFileSync(join(dir, 'trusted-workspaces.json'), 'utf-8')
    expect(JSON.parse(store).paths).toContain(join(dir, 'persist-me'))
  })

  it('reloads trusted paths from disk on re-init', async () => {
    const p = join(dir, 'persist-me')
    writeFileSync(
      join(dir, 'trusted-workspaces.json'),
      JSON.stringify({ paths: [p] }),
    )
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    expect(m.isWorkspaceTrusted(p)).toBe(true)
  })

  it('treats a corrupt store as empty (does not throw)', async () => {
    writeFileSync(join(dir, 'trusted-workspaces.json'), 'not json{{{')
    const m = await freshModule()
    expect(() => m.initWorkspaceTrust(dir)).not.toThrow()
    expect(m.listTrustedWorkspaces()).toEqual([])
  })

  it('reads the store through readSecureFile, so one an older ACL locked keeps its list', async () => {
    // The real case is a file plain readFileSync gets EPERM on: the old two-call icacls left it
    // with an empty DACL. readSecureFile's repair is tested in secureFile.test.ts; this pins that
    // the store is read through it rather than read as empty and then saved over.
    const store = join(dir, 'trusted-workspaces.json')
    const p = join(dir, 'locked-but-trusted')
    writeFileSync(store, 'readFileSync cannot open this in the real case')
    const readSecureFile = vi.fn(() => JSON.stringify({ paths: [p] }))
    vi.doMock('../../src/main/secureFile', () => ({ readSecureFile, writeSecureFile: vi.fn() }))
    try {
      const m = await freshModule()
      m.initWorkspaceTrust(dir)
      expect(readSecureFile).toHaveBeenCalledWith(store)
      expect(m.isWorkspaceTrusted(p)).toBe(true)
    } finally {
      vi.doUnmock('../../src/main/secureFile')
    }
  })

  it('ignores non-string entries in paths array', async () => {
    writeFileSync(
      join(dir, 'trusted-workspaces.json'),
      JSON.stringify({ paths: [null, 42, '', join(dir, 'ok')] }),
    )
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const list = m.listTrustedWorkspaces()
    expect(list).toHaveLength(1)
    expect(list[0]).toContain('ok')
  })

  it('50 rapid trust calls all persist (no lost updates)', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const paths = Array.from({ length: 50 }, (_, i) => join(dir, `proj-${i}`))
    for (const p of paths) m.trustWorkspace(p)
    const list = m.listTrustedWorkspaces()
    expect(list).toHaveLength(50)
    // Reload from disk — verify every one hit the store
    const reloaded = await freshModule()
    reloaded.initWorkspaceTrust(dir)
    const fromDisk = new Set(reloaded.listTrustedWorkspaces())
    for (const p of paths) expect(fromDisk.has(p)).toBe(true)
  })

  it('long path (>260 chars) does not break trust check', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    // Windows historically caps at MAX_PATH=260 without LongPathsEnabled.
    // We never open the folder — just store the string — so this should
    // round-trip regardless of OS path-length limits.
    const long = join(dir, 'a'.repeat(120), 'b'.repeat(120), 'c'.repeat(120))
    m.trustWorkspace(long)
    expect(m.isWorkspaceTrusted(long)).toBe(true)
  })

  it('cwd with spaces and unicode persists round-trip', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const weird = join(dir, 'First Last', 'プロジェクト', 'my repo')
    m.trustWorkspace(weird)
    expect(m.isWorkspaceTrusted(weird)).toBe(true)
    const reloaded = await freshModule()
    reloaded.initWorkspaceTrust(dir)
    expect(reloaded.isWorkspaceTrusted(weird)).toBe(true)
  })

  it('rejects non-string cwd gracefully', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    expect(m.isWorkspaceTrusted('' as any)).toBe(false)
    expect(m.isWorkspaceTrusted(null as any)).toBe(false)
    expect(m.isWorkspaceTrusted(undefined as any)).toBe(false)
    expect(m.isWorkspaceTrusted({} as any)).toBe(false)
  })
})

describe('ensureWorkspaceTrust', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tp-trust-'))
    mockShowMessageBox.mockReset()
    delete process.env.TERMPOLIS_TEST_TRUST
    process.env.TERMPOLIS_SKIP_ACL = '1'
  })

  afterEach(() => {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
    delete process.env.TERMPOLIS_TEST_TRUST
    delete process.env.TERMPOLIS_SKIP_ACL
  })

  it('returns true without prompting if already trusted', async () => {
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    m.trustWorkspace(dir)
    const ok = await m.ensureWorkspaceTrust({ cwd: dir, reason: 'test' })
    expect(ok).toBe(true)
    expect(mockShowMessageBox).not.toHaveBeenCalled()
  })

  it('TERMPOLIS_TEST_TRUST=deny returns false without prompting', async () => {
    process.env.TERMPOLIS_TEST_TRUST = 'deny'
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const ok = await m.ensureWorkspaceTrust({ cwd: dir, reason: 'test' })
    expect(ok).toBe(false)
    expect(mockShowMessageBox).not.toHaveBeenCalled()
    expect(m.isWorkspaceTrusted(dir)).toBe(false)
  })

  it('TERMPOLIS_TEST_TRUST=allow trusts and returns true without prompting', async () => {
    process.env.TERMPOLIS_TEST_TRUST = 'allow'
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const ok = await m.ensureWorkspaceTrust({ cwd: dir, reason: 'test' })
    expect(ok).toBe(true)
    expect(mockShowMessageBox).not.toHaveBeenCalled()
    expect(m.isWorkspaceTrusted(dir)).toBe(true)
  })

  it('prompts dialog when untrusted and no test env flag', async () => {
    mockShowMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const ok = await m.ensureWorkspaceTrust({ cwd: dir, reason: 'run tests' })
    expect(ok).toBe(false)
    expect(mockShowMessageBox).toHaveBeenCalledTimes(1)
  })

  it('dialog response=1 grants trust and persists it', async () => {
    mockShowMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false })
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const ok = await m.ensureWorkspaceTrust({ cwd: dir, reason: 'run tests' })
    expect(ok).toBe(true)
    expect(m.isWorkspaceTrusted(dir)).toBe(true)
  })

  it('dialog cancel (response=0) does NOT grant trust', async () => {
    mockShowMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    await m.ensureWorkspaceTrust({ cwd: dir, reason: 'run tests' })
    expect(m.isWorkspaceTrusted(dir)).toBe(false)
  })

  it('a wide folder (home) is allowed for this run but not remembered, and the prompt says so', async () => {
    mockShowMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false })
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    const ok = await m.ensureWorkspaceTrust({ cwd: homedir(), reason: 'run tests' })
    expect(ok).toBe(true)
    expect(m.isWorkspaceTrusted(homedir())).toBe(false)
    expect(mockShowMessageBox.mock.calls[0][0].detail).toContain('this run only')
    await m.ensureWorkspaceTrust({ cwd: homedir(), reason: 'run tests' })
    expect(mockShowMessageBox).toHaveBeenCalledTimes(2)
  })

  it('an ordinary folder prompt says trust covers everything inside it', async () => {
    mockShowMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    await m.ensureWorkspaceTrust({ cwd: dir, reason: 'run tests' })
    expect(mockShowMessageBox.mock.calls[0][0].detail).toContain('everything inside it, now and later')
  })

  it('prompt detail includes cwd and reason', async () => {
    mockShowMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    const m = await freshModule()
    m.initWorkspaceTrust(dir)
    await m.ensureWorkspaceTrust({ cwd: dir, reason: 'UNIQUE_REASON_xyz' })
    const opts = mockShowMessageBox.mock.calls[0][0]
    expect(opts.detail).toContain(dir)
    expect(opts.detail).toContain('UNIQUE_REASON_xyz')
    expect(opts.buttons).toEqual(['Cancel', 'Trust and continue'])
    expect(opts.defaultId).toBe(0)
    expect(opts.cancelId).toBe(0)
  })
})
