// A disk with no room left. An ordinary write empties the file first and only then finds there is no room, so what it
// held is gone: here every write does that. What the user cannot get back must still be there afterwards.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const disk = vi.hoisted(() => ({ full: false, dir: '', held: null as Promise<void> | null }))

vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>()
  const noRoom = (): Error => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  const writeFileSync = (file: string, ...rest: [string]): void => {
    if (!disk.full) return real.writeFileSync(file, ...rest)
    real.writeFileSync(file, '')
    throw noRoom()
  }
  const writeFile = async (file: string, ...rest: [string]): Promise<void> => {
    if (disk.full) {
      await real.promises.writeFile(file, '')
      throw noRoom()
    }
    await real.promises.writeFile(file, ...rest)
    await disk.held
  }
  const promises = { ...real.promises, writeFile }
  return { ...real, writeFileSync, promises, default: { ...real, writeFileSync, promises } }
})
vi.mock('electron', () => ({ app: { getPath: () => disk.dir, getVersion: () => '2.0.0' } }))

const { loadRemoteDevices, saveRemoteDevices } = await import('../../src/main/remoteDeviceStore')
const { loadRemoteSettings, saveRemoteSettings } = await import('../../src/main/remoteSettings')
const { loadLinkedSettings, saveLinkedSettings } = await import('../../src/main/linkedSettings')
const { loadSession, saveSession, _resetSessionCacheForTests } = await import('../../src/main/sessionStore')
const { writeConfigFile } = await import('../../src/main/configFileManager')
const { initAiSecurity, setEgressGuard, setCommitShield } = await import('../../src/main/aiSecurity')
const { initMcpGateway, addGatewayServer } = await import('../../src/main/mcpGatewayRuntime')
const swarmMemory = await import('../../src/main/swarmMemory')
const { offMainFiles } = await import('../../src/main/offMainFiles')
const { appendCommand, flushHistorySync, resetHistoryCache } = await import('../../src/main/historyStore')
const { writeSecret, readSecret } = await import('../../src/main/secureKeyStore')
const { TriggerSupervisor } = await import('../../src/main/workflow/triggers')

const session = (name: string) => ({ ...loadSession(), workspaces: [{ id: 'w', name, terminals: [] }] }) as unknown as Parameters<typeof saveSession>[0]
/** What the next launch reads. */
const nextLaunch = (): string[] => {
  _resetSessionCacheForTests()
  return loadSession().workspaces.map((w) => w.name)
}

beforeEach(() => {
  disk.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-full-disk-'))
  _resetSessionCacheForTests()
})
afterEach(async () => {
  disk.full = false
  disk.held = null
  await offMainFiles.idle()
  fs.rmSync(disk.dir, { recursive: true, force: true })
})

describe('a save on a full disk leaves what was saved before', () => {
  it('the paired phones and browsers', () => {
    const phone = { id: 'd1', name: 'Phone', publicKey: 'k', sessionRoomId: 'r' } as unknown as Parameters<typeof saveRemoteDevices>[1][number]
    saveRemoteDevices(disk.dir, [phone])
    disk.full = true
    saveRemoteDevices(disk.dir, [phone, { ...phone, id: 'd2' }])
    expect(loadRemoteDevices(disk.dir).map((d) => d.id)).toEqual(['d1'])
  })

  it('the Remote switch and the linked machines switch', () => {
    saveRemoteSettings(disk.dir, { enabled: true })
    saveLinkedSettings(disk.dir, { enabled: true })
    disk.full = true
    saveRemoteSettings(disk.dir, { allowBrowser: true })
    saveLinkedSettings(disk.dir, { enabled: false })
    expect(loadRemoteSettings(disk.dir).enabled).toBe(true)
    expect(loadLinkedSettings(disk.dir).enabled).toBe(true)
  })

  it('the shell config being edited in Settings, and says the save failed', () => {
    const rc = path.join(disk.dir, '.bashrc')
    writeConfigFile(rc, 'alias mine=1')
    disk.full = true
    expect(() => writeConfigFile(rc, 'alias mine=2')).toThrow(/ENOSPC/)
    expect(fs.readFileSync(rc, 'utf8')).toBe('alias mine=1')
  })

  it('the security choices', () => {
    initAiSecurity()
    setEgressGuard(false)
    disk.full = true
    setCommitShield(false)
    expect(JSON.parse(fs.readFileSync(path.join(disk.dir, 'ai-security-settings.json'), 'utf8'))).toMatchObject({ egressGuard: false, commitShield: true })
  })

  it('the MCP gateway servers', () => {
    initMcpGateway(disk.dir)
    const saved = (): string[] => fs.readdirSync(disk.dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('gateway.json')).map((f) => fs.readFileSync(path.join(disk.dir, f), 'utf8'))
    addGatewayServer({ name: 'first', command: 'node', args: [] } as unknown as Parameters<typeof addGatewayServer>[0])
    const before = saved()
    expect(before.join()).toContain('first')
    disk.full = true
    addGatewayServer({ name: 'second', command: 'node', args: [] } as unknown as Parameters<typeof addGatewayServer>[0])
    expect(saved()).toEqual(before)
  })

  it('which memories were deleted', async () => {
    swarmMemory.initSwarmMemory(disk.dir)
    try {
      const [a, b] = [await swarmMemory.memoryWrite({ content: 'one thing to forget' } as never), await swarmMemory.memoryWrite({ content: 'and quite another' } as never)]
      swarmMemory.memoryDelete(a.id)
      disk.full = true
      swarmMemory.memoryDelete(b.id)
      expect(JSON.parse(fs.readFileSync(path.join(disk.dir, 'memory-deletes.json'), 'utf8')).tombstones).toEqual([a.id])
    } finally {
      disk.full = false
      await swarmMemory._resetForTests()
    }
  })

  it('the command history, when the app quits', () => {
    appendCommand('npm test', 't1', 'shell')
    flushHistorySync()
    const before = fs.readFileSync(path.join(disk.dir, 'history.json'), 'utf8')
    expect(before).toContain('npm test')
    disk.full = true
    appendCommand('git push', 't1', 'shell')
    flushHistorySync()
    resetHistoryCache()
    expect(fs.readFileSync(path.join(disk.dir, 'history.json'), 'utf8')).toBe(before)
  })

  it('the saved voice key', () => {
    const file = path.join(disk.dir, 'voice.key')
    writeSecret(file, 'first')
    disk.full = true
    expect(() => writeSecret(file, 'second')).toThrow(/ENOSPC/)
    expect(readSecret(file)).toBe('first')
  })

  it('what each workflow trigger has seen', async () => {
    const cwd = path.join(disk.dir, 'project')
    const t = new TriggerSupervisor({ fs, fsAsync: fs.promises, log: () => undefined } as unknown as ConstructorParameters<typeof TriggerSupervisor>[0])
    const save = (state: object): Promise<void> => {
      ;(t as unknown as { flushState(p: object): void }).flushState({ cwd, stateDirty: true, state })
      return offMainFiles.idle()
    }
    await save({ a: { lastSha: 'one' } })
    const files = (): string[] => fs.readdirSync(cwd, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(cwd, f), 'utf8'))
    const before = files()
    expect(before.join()).toContain('one')
    disk.full = true
    await save({ a: { lastSha: 'two' } })
    expect(files()).toEqual(before)
  })

  // Both are handed their file calls by index.ts, which no test here can load: what it hands them is read instead.
  it('a workflow, and a git hook the user already had', () => {
    const index = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
    expect(index).toMatch(/const wfFs = \{[^}]*writeFileSync: atomicWriteText[^}]*\}/)
    expect(index.slice(index.indexOf('const realHookDeps')).slice(0, 400)).toMatch(/writeFile: .*atomicWriteText\(p, d\)/)
  })

  it('the saved workspaces, while the app runs and when it quits; and no half-made copy stays behind', async () => {
    saveSession(session('mine'))
    await offMainFiles.idle()
    disk.full = true
    saveSession(session('newer'))
    await offMainFiles.idle()
    expect(nextLaunch()).toEqual(['mine'])
    saveSession(session('at quit'))
    offMainFiles.flushSync()
    expect(nextLaunch()).toEqual(['mine'])
    expect(fs.readdirSync(disk.dir)).toEqual(['session.json'])
  })
})

describe('the session at quit', () => {
  it('a save already on its way is finished, and never lands on top of a newer one', async () => {
    let release = (): void => undefined
    const hold = (): void => { disk.held = new Promise((r) => { release = r }) }
    const running = () => vi.waitFor(() => expect(offMainFiles.stats().inFlight).toBe(1))
    hold()
    saveSession(session('on its way'))
    void offMainFiles.idle()
    await running()
    offMainFiles.flushSync()
    expect(nextLaunch()).toEqual(['on its way'])
    release()
    await offMainFiles.idle()

    hold()
    saveSession(session('older'))
    void offMainFiles.idle()
    await running()
    saveSession(session('newest'))
    offMainFiles.flushSync()
    release()
    await offMainFiles.idle()
    expect(nextLaunch()).toEqual(['newest'])
  })

  it('quitting flushes more than once: an older save still on its way is not written over the newest', async () => {
    let release = (): void => undefined
    disk.held = new Promise((r) => { release = r })
    saveSession(session('older'))
    void offMainFiles.idle()
    await vi.waitFor(() => expect(offMainFiles.stats().inFlight).toBe(1))
    saveSession(session('newest'))
    offMainFiles.flushSync()
    offMainFiles.flushSync()
    expect(nextLaunch()).toEqual(['newest'])
    release()
    await offMainFiles.idle()
    expect(nextLaunch()).toEqual(['newest'])
  })
})
