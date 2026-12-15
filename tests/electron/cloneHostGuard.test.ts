// S4 (signoff-decisions.md): a clone or update whose host is, or resolves to, loopback, private, link-local, CGNAT,
// ULA or .local needs the person's yes in a main-owned dialog before git runs with this computer's login.
import { describe, expect, it, vi } from 'vitest'
import {
  cloneHostOf,
  createCloneHostGuard,
  dialogConfirm,
  guardSource,
  HOST_DECLINED_MESSAGE,
  hostAskBox,
  LOOKUP_TIMEOUT_MS,
  type HostAsk
} from '../../src/main/world/cloneHostGuard'
import { CANCELLED_MESSAGE } from '../../src/main/world/gitSource'

const addrs = (...a: string[]): Array<{ address: string; family: number }> => a.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))

const make = (resolved: Record<string, string[]>, answer: boolean | (() => Promise<boolean>) = false) => {
  const lookup = vi.fn(async (host: string) => {
    const r = resolved[host]
    if (!r) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' })
    return addrs(...r)
  })
  const confirm = vi.fn(async (_ask: HostAsk) => (typeof answer === 'function' ? answer() : answer))
  return { lookup, confirm, guard: createCloneHostGuard({ lookup, confirm }) }
}

describe('cloneHostOf', () => {
  it.each([
    ['https://github.com/a/b.git', 'github.com'],
    ['https://GitHub.com:443/a/b.git', 'github.com'],
    ['https://user:pw@10.0.0.5/a.git', '10.0.0.5'],
    ['https://a@b@evil.example/x', 'evil.example'],
    ['https://[::1]:8443/a.git', '::1'],
    ['https://[fe80::1%25eth0]/a.git', 'fe80::1%25eth0'],
    ['https://host?x', 'host'],
    ['https://host#x', 'host'],
    ['ssh://git@192.168.1.4:2222/r.git', '192.168.1.4'],
    ['ssh://gitlab.corp/r.git', 'gitlab.corp'],
    ['git@github.com:a/b.git', 'github.com'],
    ['git@[::1]:a/b.git', '::1'],
    ['git@printer.local:r.git', 'printer.local']
  ])('%s → %s', (url, host) => {
    expect(cloneHostOf(url)).toBe(host)
  })

  it.each(['https:///a.git', 'https://:443/a', 'git@:a.git', 'file:///etc', 'ftp://h/x'])('%s has no host', (url) => {
    expect(cloneHostOf(url)).toBeNull()
  })
})

describe('createCloneHostGuard', () => {
  it('asks for a private literal host, before any lookup, and Cancel refuses', async () => {
    const { guard, lookup, confirm } = make({})
    await expect(guard.allow('https://10.0.0.5/team/repo.git', 'clone')).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][0]).toEqual({ host: '10.0.0.5', action: 'clone', why: 'private' })
    expect(lookup).not.toHaveBeenCalled()
  })

  it.each([
    'https://127.0.0.1/r.git',
    'https://[::1]/r.git',
    'https://[::ffff:a00:1]/r.git',
    'ssh://git@100.100.1.1/r.git',
    'git@[fd00::5]:r.git',
    'https://nas.local/r.git',
    'https://localhost:3000/r.git',
    'https://0.0.0.0/r.git'
  ])('asks for the private literal %s', async (url) => {
    const { guard, confirm } = make({})
    await guard.allow(url, 'clone')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][0].why).toBe('private')
  })

  it('asks for a public name that resolves to 10.x (DNS rebinding), and resolves with all: true', async () => {
    const { guard, lookup, confirm } = make({ 'innocent.example': ['10.1.2.3'] })
    await expect(guard.allow('https://innocent.example/r.git', 'clone')).resolves.toBe(false)
    expect(lookup).toHaveBeenCalledWith('innocent.example')
    expect(confirm).toHaveBeenCalledWith({ host: 'innocent.example', action: 'clone', why: 'private' })
  })

  it('asks when ANY resolved address is private, even with a public one first', async () => {
    const { guard, confirm } = make({ 'mixed.example': ['140.82.112.3', '2606:4700::1111', 'fe80::9'] })
    await guard.allow('https://mixed.example/r.git', 'clone')
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('lets a public host through with no dialog', async () => {
    const { guard, confirm } = make({ 'github.com': ['140.82.112.3', '2606:50c0:8000::154'] })
    await expect(guard.allow('https://github.com/a/b.git', 'clone')).resolves.toBe(true)
    await expect(guard.allow('git@github.com:a/b.git', 'update')).resolves.toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('Clone lets it run, and the yes holds for that host for the rest of the session (an update does not ask again)', async () => {
    const { guard, confirm, lookup } = make({ 'gitlab.corp': ['10.9.9.9'] }, true)
    await expect(guard.allow('https://gitlab.corp/r.git', 'clone')).resolves.toBe(true)
    await expect(guard.allow('https://GITLAB.corp/other.git', 'update')).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('a Cancel is not remembered: the next try asks again', async () => {
    const { guard, confirm } = make({}, false)
    await guard.allow('https://192.168.0.2/r.git', 'clone')
    await guard.allow('https://192.168.0.2/r.git', 'clone')
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('a name that will not resolve is asked about (fail closed), as unresolved', async () => {
    const { guard, confirm } = make({})
    await expect(guard.allow('https://nowhere.example/r.git', 'update')).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledWith({ host: 'nowhere.example', action: 'update', why: 'unresolved' })
  })

  it('an empty or odd lookup answer is asked about too', async () => {
    const confirm = vi.fn(async () => false)
    const empty = createCloneHostGuard({ lookup: async () => [], confirm })
    await empty.allow('https://a.example/r.git', 'clone')
    const odd = createCloneHostGuard({ lookup: async () => [{ address: 5 } as unknown as { address: string }], confirm })
    await odd.allow('https://a.example/r.git', 'clone')
    const notList = createCloneHostGuard({ lookup: async () => null as unknown as Array<{ address: string }>, confirm })
    await notList.allow('https://a.example/r.git', 'clone')
    expect(confirm.mock.calls.map((c) => (c as unknown as [HostAsk])[0].why)).toEqual(['unresolved', 'private', 'unresolved'])
  })

  it('a lookup that hangs is given up after the timeout and asked about', async () => {
    vi.useFakeTimers()
    try {
      const confirm = vi.fn(async () => true)
      const guard = createCloneHostGuard({ lookup: () => new Promise(() => undefined), confirm })
      const p = guard.allow('https://slow.example/r.git', 'clone')
      await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS)
      await expect(p).resolves.toBe(true)
      expect(confirm).toHaveBeenCalledWith({ host: 'slow.example', action: 'clone', why: 'unresolved' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a lookup that answers in time clears its timer', async () => {
    vi.useFakeTimers()
    try {
      const guard = createCloneHostGuard({ lookup: async () => addrs('8.8.8.8'), confirm: async () => false, timeoutMs: 50 })
      await expect(guard.allow('https://ok.example/r.git', 'clone')).resolves.toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a URL with no host it can name is asked about with the URL (no login in it), and a yes is not remembered', async () => {
    const { guard, confirm } = make({}, true)
    await expect(guard.allow('https://me:pw@:443/r.git', 'clone')).resolves.toBe(true)
    await guard.allow('https://me:pw@:443/r.git', 'clone')
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(confirm.mock.calls[0][0]).toEqual({ host: 'https://:443/r.git', action: 'clone', why: 'unresolved' })
  })

  it('a dialog that fails, or answers anything but true, refuses', async () => {
    const throws = createCloneHostGuard({ lookup: async () => [], confirm: async () => Promise.reject(new Error('gone')) })
    await expect(throws.allow('https://10.0.0.1/r.git', 'clone')).resolves.toBe(false)
    const truthy = createCloneHostGuard({ lookup: async () => [], confirm: async () => 1 as unknown as boolean })
    await expect(truthy.allow('https://10.0.0.1/r.git', 'clone')).resolves.toBe(false)
  })

  it('shows a very long host cut short', async () => {
    const { guard, confirm } = make({})
    const long = 'a'.repeat(300) + '.local'
    await guard.allow(`https://${long}/r.git`, 'clone')
    expect(confirm.mock.calls[0][0].host.length).toBeLessThanOrEqual(201)
  })
})

describe('guardSource', () => {
  it('a declined clone never starts and says why; an allowed one passes every argument through', async () => {
    const { guard } = make({ 'github.com': ['140.82.112.3'] }, false)
    const clone = vi.fn(async (url: string, ref?: string, access?: { mode: 'machine' }) => ({ ok: true as const, root: `${url}|${ref}|${access?.mode}` }))
    const guarded = guardSource(guard, 'clone', clone)
    await expect(guarded('https://10.0.0.5/r.git', 'main', { mode: 'machine' })).resolves.toEqual({ ok: false, error: HOST_DECLINED_MESSAGE })
    expect(clone).not.toHaveBeenCalled()
    await expect(guarded('https://github.com/a/b.git', 'dev', { mode: 'machine' })).resolves.toEqual({ ok: true, root: 'https://github.com/a/b.git|dev|machine' })
    expect(clone).toHaveBeenCalledWith('https://github.com/a/b.git', 'dev', { mode: 'machine' })
  })

  it('a declined update answers as a stopped run (the saved copy stays, quietly), and never starts', async () => {
    const { guard } = make({})
    const update = vi.fn(async () => ({ ok: true as const, changed: true }))
    await expect(guardSource(guard, 'update', update)('git@10.0.0.5:r.git')).resolves.toEqual({ ok: false, error: CANCELLED_MESSAGE })
    expect(update).not.toHaveBeenCalled()
  })
})

describe('hostAskBox and dialogConfirm', () => {
  it('words the box plainly, with Cancel first and the default', () => {
    const box = hostAskBox({ host: '10.0.0.5', action: 'clone', why: 'private' })
    expect(box.message).toBe('Clone from 10.0.0.5?')
    expect(box.detail).toContain('10.0.0.5 is on this computer or on a private network')
    expect(box.detail).toContain('git sign-in')
    expect(box.buttons).toEqual(['Cancel', 'Clone'])
    expect(box.defaultId).toBe(0)
    expect(box.cancelId).toBe(0)
    expect(box.noLink).toBe(true)
    const upd = hostAskBox({ host: 'x.example', action: 'update', why: 'unresolved' })
    expect(upd.message).toBe('Update from x.example?')
    expect(upd.detail).toContain("couldn't check where x.example points")
    expect(upd.buttons).toEqual(['Cancel', 'Update'])
  })

  it('shows the box on the owning window; only the second button is a yes', async () => {
    const win = { isDestroyed: () => false }
    const show = vi.fn(async () => ({ response: 1 }))
    const ask: HostAsk = { host: '10.0.0.5', action: 'clone', why: 'private' }
    await expect(dialogConfirm(show, () => win)(ask)).resolves.toBe(true)
    expect(show).toHaveBeenCalledWith(win, hostAskBox(ask))
    show.mockResolvedValueOnce({ response: 0 })
    await expect(dialogConfirm(show, () => win)(ask)).resolves.toBe(false)
  })

  it('no window, or a closed one, is a Cancel (nothing shows, nothing runs)', async () => {
    const show = vi.fn(async () => ({ response: 1 }))
    const ask: HostAsk = { host: '10.0.0.5', action: 'clone', why: 'private' }
    await expect(dialogConfirm(show, () => null)(ask)).resolves.toBe(false)
    await expect(dialogConfirm(show, () => ({ isDestroyed: () => true }))(ask)).resolves.toBe(false)
    expect(show).not.toHaveBeenCalled()
  })
})
