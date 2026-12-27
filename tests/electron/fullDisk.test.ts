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
})
