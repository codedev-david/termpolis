import { describe, expect, it, vi } from 'vitest'
import { PROGRESS_PACE_MS } from '../../src/main/world/progressPace'
import { projectKeyOf } from '../../src/main/projectKey'
import { ANNOTATE_FAILED, DESIGN_FAILED, SETTINGS_FAILED, SETTINGS_LOAD_FAILED, registerWorldIpc, type WorldAsker, type WorldDesigner, type WorldIpcClient } from '../../src/main/world/ipc'
import { DESIGN_NOT_FOUND, DESIGN_SAVE_FAILED, DesignFailure } from '../../src/main/world/designer'
import type { WorldDoc, WorldProgressEvent, WorldUpdatedEvent } from '../../src/shared/world/types'
import type { WorldSettings, WorldSettingsStore } from '../../src/main/world/worldSettings'
import { shownAsIs, shownError, WORLD_CALL_FAILED } from '../../src/main/world/windowError'
import { WORLD_SAVE_FAILED, WORLD_SAVED_BY_NEWER } from '../../src/main/world/worldStore'

const DOC = { projectKey: 'k', version: 1 } as unknown as WorldDoc

type Win = { webContents: { send: (...a: unknown[]) => void } }

function fakeSettings(): WorldSettingsStore & { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> } {
  let current: WorldSettings = { worldLabelling: true }
  return {
    get: vi.fn(() => ({ ...current })),
    set: vi.fn((patch: Partial<WorldSettings>) => {
      current = { ...current, ...patch }
      return { ...current }
    })
  }
}

function setup(win: () => Win | null | undefined = () => null, settings = fakeSettings(), asker?: WorldAsker, designer?: WorldDesigner) {
  const handlers = new Map<string, (e: unknown, args?: unknown) => unknown>()
  const ipc = {
    handle: vi.fn((ch: string, fn: (e: unknown, args?: unknown) => unknown) => {
      handlers.set(ch, fn)
    })
  }
  const progress = new Set<(e: WorldProgressEvent) => void>()
  const updated = new Set<(e: WorldUpdatedEvent) => void>()
  const client: WorldIpcClient = {
    get: vi.fn(async (root: string) => (root === 'C:/none' ? null : DOC)),
    compile: vi.fn(async (root: string) => {
      if (root === 'C:/bad') throw new Error('graph missing')
      if (root === 'C:/odd') throw 'odd failure'
      return DOC
    }),
    relayout: vi.fn(async () => DOC),
    applySettings: vi.fn(),
    annotate: vi.fn(async () => DOC),
    onProgress: (cb) => {
      progress.add(cb)
      return () => {
        progress.delete(cb)
      }
    },
    onUpdated: (cb) => {
      updated.add(cb)
      return () => {
        updated.delete(cb)
      }
    }
  }
  const off = registerWorldIpc(ipc, client, win, settings, asker, designer)
  const invoke = (ch: string, args?: unknown) => (handlers.get(ch) as (e: unknown, a?: unknown) => Promise<unknown>)({}, args)
  return { handlers, client, off, invoke, progress, updated, settings }
}

describe('registerWorldIpc', () => {
  it('registers world:get, world:compile, world:relayout the annotation and the settings pair', () => {
    expect([...setup().handlers.keys()]).toEqual(['world:get', 'world:compile', 'world:compile-cancel', 'world:relayout', 'world:attach', 'world:annotate', 'world:settings-get', 'world:settings-set'])
  })

  it('world:settings-get answers the stored settings', async () => {
    const { invoke } = setup()
    expect(await invoke('world:settings-get')).toEqual({ success: true, data: { worldLabelling: true } })
  })

  it('world:settings-get answers only once the settings file has loaded, never the defaults before it', async () => {
    const settings = fakeSettings()
    let loaded!: () => void
    let fromFile = false
    settings.get.mockImplementation(() => ({ worldLabelling: true, worldOpened: fromFile }))
    const ready = vi.fn(() => new Promise<void>((r) => { loaded = () => { fromFile = true; r() } }))
    const { invoke } = setup(() => null, Object.assign(settings, { ready }))
    const answer = invoke('world:settings-get')
    await Promise.resolve()
    expect(settings.get).not.toHaveBeenCalled()
    loaded()
    expect(await answer).toEqual({ success: true, data: { worldLabelling: true, worldOpened: true } })
    expect(ready).toHaveBeenCalledTimes(1)
  })

  it('world:settings-get answers an error when loading the settings fails', async () => {
    const settings = Object.assign(fakeSettings(), { ready: vi.fn(async () => { throw new Error('disk gone') }) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      // #65: the raw reason goes to the log only; the window gets fixed words.
      // M4: a read that failed says it could not load them, never that a setting could not change.
      expect(await setup(() => null, settings).invoke('world:settings-get')).toEqual({ success: false, error: SETTINGS_LOAD_FAILED })
      expect(warn).toHaveBeenCalledWith('[world] the Lumopolis settings failed:', expect.objectContaining({ message: 'disk gone' }))
    } finally {
      warn.mockRestore()
    }
    expect(SETTINGS_FAILED).toBe("Lumopolis couldn't change that setting. Try again.")
    expect(SETTINGS_LOAD_FAILED).toBe("Lumopolis couldn't load its settings. Try again.")
  })

  it('#65: world:settings-set answers fixed words when saving the change fails, and logs why', async () => {
    const settings = fakeSettings()
    settings.set.mockImplementationOnce(() => { throw new Error('EPERM C:/Users/x/settings.json') })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(await setup(() => null, settings).invoke('world:settings-set', { worldLabelling: false })).toEqual({ success: false, error: SETTINGS_FAILED })
      expect(warn).toHaveBeenCalledWith('[world] the Lumopolis settings failed:', expect.objectContaining({ message: 'EPERM C:/Users/x/settings.json' }))
    } finally {
      warn.mockRestore()
    }
  })

  it('world:settings-set applies only the allowlisted field and answers the new settings', async () => {
    const { invoke, settings } = setup()
    expect(await invoke('world:settings-set', { worldLabelling: false, evil: 'x' })).toEqual({ success: true, data: { worldLabelling: false } })
    expect(settings.set).toHaveBeenLastCalledWith({ worldLabelling: false })
    // A wrong type or an unknown field is dropped: set() runs with nothing to change.
    expect(await invoke('world:settings-set', { worldLabelling: 'no' })).toEqual({ success: true, data: { worldLabelling: false } })
    expect(settings.set).toHaveBeenLastCalledWith({})
  })

  it('world:settings-set allowlists worldSpeakAnswers alone or with worldLabelling', async () => {
    const { invoke, settings } = setup()
    await invoke('world:settings-set', { worldSpeakAnswers: true })
    expect(settings.set).toHaveBeenLastCalledWith({ worldSpeakAnswers: true })
    await invoke('world:settings-set', { worldSpeakAnswers: false, worldLabelling: false, evil: 1 })
    expect(settings.set).toHaveBeenLastCalledWith({ worldSpeakAnswers: false, worldLabelling: false })
    await invoke('world:settings-set', { worldSpeakAnswers: 'yes' })
    expect(settings.set).toHaveBeenLastCalledWith({})
  })

  it('world:settings-set allowlists worldCiResults: a boolean passes, anything else is dropped', async () => {
    const { invoke, settings } = setup()
    await invoke('world:settings-set', { worldCiResults: true })
    expect(settings.set).toHaveBeenLastCalledWith({ worldCiResults: true })
    await invoke('world:settings-set', { worldCiResults: 'yes' })
    expect(settings.set).toHaveBeenLastCalledWith({})
  })

  it('world:settings-set allowlists worldAgent: a known agent passes, anything else is dropped', async () => {
    const { invoke, settings } = setup()
    await invoke('world:settings-set', { worldAgent: 'codex' })
    expect(settings.set).toHaveBeenLastCalledWith({ worldAgent: 'codex' })
    await invoke('world:settings-set', { worldAgent: 'llama' })
    expect(settings.set).toHaveBeenLastCalledWith({})
  })

  it('world:settings-set allowlists the Lumopolis UI flags worldOpened and worldHintDismissed', async () => {
    const { invoke, settings } = setup()
    await invoke('world:settings-set', { worldOpened: true, worldHintDismissed: false })
    expect(settings.set).toHaveBeenLastCalledWith({ worldOpened: true, worldHintDismissed: false })
    await invoke('world:settings-set', { worldOpened: 'yes', worldHintDismissed: 1 })
    expect(settings.set).toHaveBeenLastCalledWith({})
  })

  it('world:settings-set allowlists Show frame rate (showFrameRate) as a boolean', async () => {
    const { invoke, settings } = setup()
    await invoke('world:settings-set', { showFrameRate: true })
    expect(settings.set).toHaveBeenLastCalledWith({ showFrameRate: true })
    await invoke('world:settings-set', { showFrameRate: 'yes' })
    expect(settings.set).toHaveBeenLastCalledWith({})
  })

  it('world:settings-set allowlists the Quality menu (quality) as auto or a tier', async () => {
    const { invoke, settings } = setup()
    for (const q of ['auto', 'high', 'low', 'flat']) {
      await invoke('world:settings-set', { quality: q })
      expect(settings.set).toHaveBeenLastCalledWith({ quality: q })
    }
    await invoke('world:settings-set', { quality: 'ultra' })
    expect(settings.set).toHaveBeenLastCalledWith({})
    await invoke('world:settings-set', { quality: true })
    expect(settings.set).toHaveBeenLastCalledWith({})
  })

  it('world:settings-set hands the new setting to the live world host after storing it', async () => {
    const { invoke, settings, client } = setup()
    await invoke('world:settings-set', { worldLabelling: false })
    expect(client.applySettings).toHaveBeenCalledTimes(1)
    const stored = settings.set.mock.invocationCallOrder[0]
    expect((client.applySettings as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]).toBeGreaterThan(stored)
    // A refused patch, or a store that throws, tells the host nothing.
    await invoke('world:settings-set', 'nope')
    settings.set.mockImplementation(() => {
      throw new Error('disk gone')
    })
    await invoke('world:settings-set', { worldLabelling: true })
    expect(client.applySettings).toHaveBeenCalledTimes(1)
  })

  it('world:settings-set refuses a patch that is not an object', async () => {
    const { invoke, settings } = setup()
    for (const args of [undefined, null, 'off', 5, [true]]) {
      expect(await invoke('world:settings-set', args)).toEqual({ success: false, error: 'settings patch required' })
    }
    expect(settings.set).not.toHaveBeenCalled()
  })

  it('the settings handlers answer err() when the store throws', async () => {
    const settings = fakeSettings()
    settings.get.mockImplementation(() => {
      throw new Error('disk gone')
    })
    settings.set.mockImplementation(() => {
      throw 'odd'
    })
    const { invoke } = setup(() => null, settings)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(await invoke('world:settings-get')).toEqual({ success: false, error: SETTINGS_LOAD_FAILED })
      expect(await invoke('world:settings-set', { worldLabelling: true })).toEqual({ success: false, error: SETTINGS_FAILED })
      settings.get.mockImplementation(() => {
        throw 'odd get'
      })
      settings.set.mockImplementation(() => {
        throw new Error('read only')
      })
      expect(await invoke('world:settings-get')).toEqual({ success: false, error: SETTINGS_LOAD_FAILED })
      expect(await invoke('world:settings-set', { worldLabelling: true })).toEqual({ success: false, error: SETTINGS_FAILED })
      expect(warn).toHaveBeenCalledWith('[world] the Lumopolis settings failed:', 'odd get')
    } finally {
      warn.mockRestore()
    }
  })

  // WP4b F-R6: Stop mapping.
  it('world:compile-cancel stops the mapping of that root and answers whether one ran; a client without it answers false', async () => {
    const { invoke, client } = setup()
    expect(await invoke('world:compile-cancel', { root: 'C:/repo' })).toEqual({ success: true, data: false })
    const cancelCompile = vi.fn(async (root: string) => root === 'C:/repo')
    Object.assign(client, { cancelCompile })
    expect(await invoke('world:compile-cancel', { root: 'C:/repo' })).toEqual({ success: true, data: true })
    expect(await invoke('world:compile-cancel', { root: 'C:/other' })).toEqual({ success: true, data: false })
    expect(cancelCompile.mock.calls).toEqual([['C:/repo'], ['C:/other']])
    expect(await invoke('world:compile-cancel', {})).toEqual({ success: false, error: 'root required' })
  })

  it('handlers return ok() shapes', async () => {
    const { invoke, client } = setup()
    expect(await invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
    expect(await invoke('world:get', { root: 'C:/none' })).toEqual({ success: true, data: null })
    // The pane's get may be answered with the first map drawn from the listing (fix round 1, I1).
    expect(client.get).toHaveBeenCalledWith('C:/repo', { provisional: true })
    expect(await invoke('world:compile', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
    expect(await invoke('world:relayout', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
    expect(client.relayout).toHaveBeenCalledWith('C:/repo', { run: expect.any(Number) })
    expect(client.compile).toHaveBeenCalledWith('C:/repo', { run: expect.any(Number) })
  })

  it('opening a world warms the asker (its memory primer) for that root, without waiting on it; a throwing warm is ignored (WPA)', async () => {
    const warm = vi.fn()
    const asker: WorldAsker = { ask: vi.fn(), cancel: vi.fn(), warm }
    const { invoke } = setup(() => null, fakeSettings(), asker)
    expect(await invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
    expect(warm).toHaveBeenCalledWith('C:/repo')
    warm.mockImplementation(() => { throw new Error('no memory') })
    expect(await invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
    expect(await invoke('world:get', {})).toEqual({ success: false, error: 'root required' })
    expect(warm).toHaveBeenCalledTimes(2)
  })

  it('opening a world readies its annotations first (WPA fix M2): the read waits for prepare, and a failing prepare is ignored', async () => {
    const order: string[] = []
    const prepare = vi.fn(async () => { order.push('prepare') })
    const asker: WorldAsker = { ask: vi.fn(), cancel: vi.fn(), prepare }
    const { invoke, client } = setup(() => null, fakeSettings(), asker)
    ;(client.get as ReturnType<typeof vi.fn>).mockImplementation(async () => { order.push('get'); return DOC })
    expect(await invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
    expect(prepare).toHaveBeenCalledWith('C:/repo')
    expect(order).toEqual(['prepare', 'get'])
    prepare.mockRejectedValueOnce(new Error('disk'))
    expect(await invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
  })

  it('WP5 fix I5: the older keys prepare adopted from go back with the world, never with no world nor when there are none', async () => {
    const prepare = vi.fn(async (): Promise<string[] | void> => ['k-old'])
    const asker: WorldAsker = { ask: vi.fn(), cancel: vi.fn(), prepare }
    const { invoke, client } = setup(() => null, fakeSettings(), asker)
    ;(client.get as ReturnType<typeof vi.fn>).mockResolvedValue(DOC)
    expect(await invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: { ...DOC, aliasKeys: ['k-old'] } })
    prepare.mockResolvedValueOnce([])
    expect(await invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
    ;(client.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null)
    expect(await invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: null })
  })

  it('handlers return err() shapes for a missing root or a failure', async () => {
    const { invoke, client } = setup()
    for (const args of [undefined, null, 'C:/repo', {}, { root: '   ' }, { root: 5 }]) {
      expect(await invoke('world:get', args)).toEqual({ success: false, error: 'root required' })
    }
    expect(client.get).not.toHaveBeenCalled()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(await invoke('world:compile', { root: 'C:/bad' })).toEqual({ success: false, error: WORLD_CALL_FAILED })
      expect(await invoke('world:compile', { root: 'C:/odd' })).toEqual({ success: false, error: WORLD_CALL_FAILED })
      expect(warn.mock.calls.map((c) => c[1])).toEqual([new Error('graph missing'), 'odd failure'])
    } finally {
      warn.mockRestore()
    }
  })

  describe('a failure main meets before the host call is logged and shown as fixed text (WP3 round 3)', () => {
    // As git's own failure in headOf reads: the command line names the project folder.
    const gitFailed = (): Error => Object.assign(new Error('Command failed: git -C C:\\Users\\someone\\private-repo rev-parse HEAD'), { code: 128, cmd: 'git' })
    for (const channel of ['world:get', 'world:compile', 'world:relayout'] as const) {
      const fn = channel === 'world:get' ? 'get' : channel === 'world:compile' ? 'compile' : 'relayout'

      it(`${channel}: an unmarked error goes out as WORLD_CALL_FAILED, with no path, and the log gets it as it was`, async () => {
        const { invoke, client } = setup()
        const raw = gitFailed()
        vi.mocked(client[fn]).mockRejectedValueOnce(raw)
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
          const res = (await invoke(channel, { root: 'C:/repo' })) as { success: boolean; error: string }
          expect(res).toEqual({ success: false, error: WORLD_CALL_FAILED })
          expect(res.error).not.toContain('someone')
          expect(warn).toHaveBeenCalledTimes(1)
          expect(warn.mock.calls[0][1]).toBe(raw)
        } finally {
          warn.mockRestore()
        }
      })

      it(`${channel}: a host failure and main's own fixed text go out as they are, with nothing logged`, async () => {
        const { invoke, client } = setup()
        const host = shownAsIs(Object.assign(new Error("Lumopolis couldn't save this world's map. Try again in a moment."), { name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' }))
        vi.mocked(client[fn]).mockRejectedValueOnce(host).mockRejectedValueOnce(shownError('Lumopolis host is shut down'))
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
          expect(await invoke(channel, { root: 'C:/repo' })).toEqual({ success: false, error: host.message })
          expect(await invoke(channel, { root: 'C:/repo' })).toEqual({ success: false, error: 'Lumopolis host is shut down' })
          expect(warn).not.toHaveBeenCalled()
        } finally {
          warn.mockRestore()
        }
      })
    }
  })

  it('forwards progress and updated to the window, survives no window or a dead one, and stops on off()', () => {
    const send = vi.fn()
    let current: Win | null = null
    const s = setup(() => current)
    const p: WorldProgressEvent = { root: 'C:/repo', projectKey: 'k', stage: 'layout', pct: 50 }
    const u: WorldUpdatedEvent = { root: 'C:/repo', projectKey: 'k' }
    for (const cb of s.progress) cb({ ...p, projectKey: 'k0' }) // no window: nothing happens (another project, as progress is paced per project)
    current = { webContents: { send } }
    for (const cb of s.progress) cb(p)
    for (const cb of s.updated) cb(u)
    expect(send.mock.calls).toEqual([
      ['world:progress', p],
      ['world:updated', u]
    ])
    send.mockImplementation(() => {
      throw new Error('Object has been destroyed')
    })
    expect(() => [...s.progress].forEach((cb) => cb(p))).not.toThrow()
    expect(() => [...s.updated].forEach((cb) => cb(u))).not.toThrow()
    s.off()
    expect(s.progress.size).toBe(0)
    expect(s.updated.size).toBe(0)
  })

  // TYPEFLAKE: a compile posts up to 1,400 progress events a second; each was an IPC and a render of the world pane.
  it('paces progress to the window: the first at once, then the latest each interval, and nothing after off()', () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn()
      const s = setup(() => ({ webContents: { send } }))
      const at = (pct: number): WorldProgressEvent => ({ root: 'C:/repo', projectKey: 'k', stage: 'structure', pct })
      for (let i = 0; i < 40; i++) for (const cb of s.progress) cb(at(5 + i / 20))
      expect(send.mock.calls).toEqual([['world:progress', at(5)]])
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([['world:progress', at(5)], ['world:progress', at(5 + 39 / 20)]])
      for (const cb of s.progress) cb(at(8))
      for (const cb of s.progress) cb(at(9))
      s.off()
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send).toHaveBeenCalledTimes(2) // 8 and 9 fell inside the interval and went with off()
    } finally {
      vi.useRealTimers()
    }
  })
})

// FLAKES R1 (FR-1) and R2 (FX-1): progress is paced per run. A call's run settles before its answer goes, dropping what
// its lane held, so no progress of a run reaches the page after the run's answer or its world's updated message. The
// run's id goes to the client with the call and comes back on the host's progress: the pacer routes by it alone.
describe('registerWorldIpc progress runs (FR-1, FX-1)', () => {
  const at = (pct: number, run?: number, stage = 'structure'): WorldProgressEvent => ({ root: 'C:/repo', projectKey: 'k', stage, pct, ...(run !== undefined ? { run } : {}) })
  const emit = (s: ReturnType<typeof setup>, e: WorldProgressEvent) => {
    for (const cb of s.progress) cb(e)
  }
  const paced = async (body: (send: ReturnType<typeof vi.fn>, s: ReturnType<typeof setup>) => Promise<void>) => {
    vi.useFakeTimers()
    try {
      const send = vi.fn()
      await body(send, setup(() => ({ webContents: { send } })))
    } finally {
      vi.useRealTimers()
    }
  }
  /** A deferred answer: the promise and the function that settles it. */
  const later = () => {
    let settle!: (d: typeof DOC) => void
    const done = new Promise<typeof DOC>((r) => (settle = r))
    return { done, settle }
  }

  // Codex probe (progress.test.ts).
  it('does not replay progress after an error response or update', async () => {
    await paced(async (send, s) => {
      let run = -1
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root, o) => {
        run = o?.run as number
        emit(s, at(5, run))
        emit(s, at(6, run))
        throw new Error('graph missing')
      })
      expect(await s.invoke('world:compile', { root: 'C:/repo' })).toMatchObject({ success: false })
      for (const cb of s.updated) cb({ root: 'C:/repo', projectKey: 'k' })
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls.at(-1)?.[0]).toBe('world:updated')
      expect(send.mock.calls).toEqual([['world:progress', at(5, run)], ['world:updated', { root: 'C:/repo', projectKey: 'k' }]])
    })
  })

  // Codex probe (progress.test.ts).
  it('sends the first event of a new same-stage run immediately', async () => {
    await paced(async (send, s) => {
      const runs: number[] = []
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root, o) => {
        runs.push(o?.run as number)
        emit(s, at(0, o?.run))
        emit(s, at(1, o?.run))
        throw new Error('graph missing')
      })
      await s.invoke('world:compile', { root: 'C:/repo' })
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root, o) => {
        runs.push(o?.run as number)
        emit(s, at(0, o?.run))
        return DOC
      })
      await s.invoke('world:compile', { root: 'C:/repo' })
      expect(runs[0]).not.toBe(runs[1])
      expect(send.mock.calls).toEqual([['world:progress', at(0, runs[0])], ['world:progress', at(0, runs[1])]])
    })
  })

  // Opus F1: an event held inside the interval when the call answers was sent after the answer.
  it.each(['world:compile', 'world:relayout'] as const)('%s: an event held when the call settles is never sent after it, nor a late one', async (ch) => {
    await paced(async (send, s) => {
      let run = -1
      const work = async (_root: string, o?: { run?: number }) => {
        run = o?.run as number
        emit(s, at(5, run))
        emit(s, at(6, run))
        return DOC
      }
      vi.mocked(s.client.compile).mockImplementationOnce(work)
      vi.mocked(s.client.relayout).mockImplementationOnce(work)
      expect(await s.invoke(ch, { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
      emit(s, at(7, run)) // late: the run has settled
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([['world:progress', at(5, run)]])
    })
  })

  it("the pane's get is a run too (none of its progress after it), and asks the client for no run of its own", async () => {
    await paced(async (send, s) => {
      emit(s, at(5))
      emit(s, at(6)) // the project's lane with no run: held
      expect(await s.invoke('world:get', { root: 'C:/repo' })).toEqual({ success: true, data: DOC })
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([['world:progress', at(5)]])
      expect(s.client.get).toHaveBeenCalledWith('C:/repo', { provisional: true })
    })
  })

  // Codex R2 High (progressPace.ts:71): compile A of a project still emitting when re-layout B of it begins.
  it("a compile's progress while a re-layout of its project runs stays the compile's: never shown as the re-layout's, none after its answer (Codex R2)", async () => {
    await paced(async (send, s) => {
      const a = later()
      const b = later()
      let ra = -1
      let rb = -1
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root, o) => {
        ra = o?.run as number
        return a.done
      })
      vi.mocked(s.client.relayout).mockImplementationOnce(async (_root, o) => {
        rb = o?.run as number
        return b.done
      })
      const ca = s.invoke('world:compile', { root: 'C:/repo' })
      await Promise.resolve()
      emit(s, at(5, ra))
      const cb = s.invoke('world:relayout', { root: 'C:/repo' })
      await Promise.resolve()
      expect(rb).not.toBe(ra)
      emit(s, at(6, ra)) // the compile's own lane, inside its interval: held there
      emit(s, at(0, rb)) // the re-layout's lane: at once
      a.settle(DOC)
      await ca // the compile's held 6 goes with it
      emit(s, at(7, ra)) // a late event of the settled compile opens no lane
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([['world:progress', at(5, ra)], ['world:progress', at(0, rb)]])
      b.settle(DOC)
      await cb
      emit(s, at(1, rb))
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send).toHaveBeenCalledTimes(2)
    })
  })

  it('progress naming a run that is not open is dropped, even while another run of the project is', async () => {
    await paced(async (send, s) => {
      let first = -1
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root, o) => {
        first = o?.run as number
        return DOC
      })
      await s.invoke('world:compile', { root: 'C:/repo' })
      const next = later()
      vi.mocked(s.client.compile).mockImplementationOnce(async () => next.done)
      const going = s.invoke('world:compile', { root: 'C:/repo' })
      await Promise.resolve()
      emit(s, at(9, first))
      emit(s, at(9, 999))
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send).not.toHaveBeenCalled()
      next.settle(DOC)
      await going
    })
  })

  // FLAKES R3 (FR3-1): the page's number for the call it waits on rides on that run's progress, so the page shows only
  // the run it waits on; a number that is not a positive whole one is no number. Progress no run claims, while a run of
  // its project is open, is not that run's: dropped, never queued to go after it (Opus L4).
  it.each([
    ['world:compile', 7, 7],
    ['world:relayout', 9, 9],
    ['world:compile', 0, undefined],
    ['world:compile', -2, undefined],
    ['world:relayout', 1.5, undefined],
    ['world:compile', '7', undefined],
    ['world:relayout', Number.MAX_SAFE_INTEGER + 1, undefined]
  ] as const)("%s with ask %s: the run's progress carries %s", async (ch, ask, carried) => {
    await paced(async (send, s) => {
      const going = later()
      let run = -1
      const work = async (_root: string, o?: { run?: number }) => {
        run = o?.run as number
        return going.done
      }
      vi.mocked(s.client.compile).mockImplementationOnce(work)
      vi.mocked(s.client.relayout).mockImplementationOnce(work)
      const call = s.invoke(ch, { root: 'C:/repo', ask })
      await Promise.resolve()
      emit(s, at(5, run))
      emit(s, at(50)) // no run claims it, the project's run is open: dropped
      going.settle(DOC)
      await call
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([['world:progress', { ...at(5, run), ...(carried !== undefined ? { ask: carried } : {}) }]])
    })
  })

  it("a call for a folder with no project key (a bare name) still carries the page's ask on its run's progress", async () => {
    await paced(async (send, s) => {
      const going = later()
      let run = -1
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root: string, o?: { run?: number }) => {
        run = o?.run as number
        return going.done
      })
      const call = s.invoke('world:compile', { root: 'shop', ask: 3 })
      await Promise.resolve()
      const e = (): WorldProgressEvent => ({ root: 'shop', projectKey: '', stage: 'structure', pct: 5, run })
      emit(s, e())
      going.settle(DOC)
      await call
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(run).toBeGreaterThan(0)
      expect(send.mock.calls).toEqual([['world:progress', { ...e(), ask: 3 }]])
    })
  })

  it("a cancel is not a run: it leaves the project's lane alone", async () => {
    await paced(async (send, s) => {
      emit(s, at(5))
      emit(s, at(6))
      await s.invoke('world:compile-cancel', { root: 'C:/repo' })
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([['world:progress', at(5)], ['world:progress', at(6)]])
    })
  })

  it("an updated message drops what the project's lane held before it goes", async () => {
    await paced(async (send, s) => {
      emit(s, at(5))
      emit(s, at(6))
      for (const cb of s.updated) cb({ root: 'C:/repo', projectKey: 'k' })
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([['world:progress', at(5)], ['world:updated', { root: 'C:/repo', projectKey: 'k' }]])
    })
  })

  // FLAKES R4 (FR4-1): every message that changes the page's world carries the run that made it, and the page's ask for
  // that run; a pane opening while a run of its project is open asks for it and is told when it is over (Opus L3).
  it("a run's updated message carries the page's ask for it; another run's, or one no run claims, carries none", async () => {
    await paced(async (send, s) => {
      const going = later()
      let run = -1
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root: string, o?: { run?: number }) => {
        run = o?.run as number
        return going.done
      })
      const call = s.invoke('world:compile', { root: 'C:/repo', ask: 6 })
      await Promise.resolve()
      const up = (extra: Partial<WorldUpdatedEvent>): WorldUpdatedEvent => ({ root: 'C:/repo', projectKey: 'k', ...extra })
      for (const cb of s.updated) cb(up({ run, provisional: true }))
      for (const cb of s.updated) cb(up({ run: run + 100, error: 'other failed' }))
      for (const cb of s.updated) cb(up({}))
      going.settle(DOC)
      await call
      expect(send.mock.calls).toEqual([
        ['world:updated', up({ run, provisional: true, ask: 6 })],
        ['world:updated', up({ run: run + 100, error: 'other failed' })],
        ['world:updated', up({})]
      ])
    })
  })

  it("world:attach gives the project's open run and says when it ends; null when none is open; a root is required", async () => {
    await paced(async (send, s) => {
      expect(await s.invoke('world:attach', {})).toEqual({ success: false, error: 'root required' })
      expect(await s.invoke('world:attach', { root: 'C:/repo' })).toEqual({ success: true, data: null })
      const going = later()
      let run = -1
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root: string, o?: { run?: number }) => {
        run = o?.run as number
        return going.done
      })
      const call = s.invoke('world:compile', { root: 'C:/repo', ask: 2 })
      await Promise.resolve()
      expect(await s.invoke('world:attach', { root: 'C:/repo' })).toEqual({ success: true, data: run })
      going.settle(DOC)
      await call
      expect(send.mock.calls).toEqual([['world:progress', { root: 'C:/repo', projectKey: projectKeyOf('C:/repo'), stage: '', pct: 100, run, ask: 2, done: true }]])
      expect(await s.invoke('world:attach', { root: 'C:/repo' })).toEqual({ success: true, data: null })
    })
  })

  // FLAKES R5 (changed-line coverage, ipc.ts world:attach `?? ''`): a folder with no project key (a bare name) is its own
  // lane, so a pane of it attaches to its open run all the same.
  it('world:attach finds the open run of a folder with no project key (a bare name)', async () => {
    await paced(async (_send, s) => {
      const going = later()
      let run = -1
      vi.mocked(s.client.compile).mockImplementationOnce(async (_root: string, o?: { run?: number }) => {
        run = o?.run as number
        return going.done
      })
      const call = s.invoke('world:compile', { root: 'shop', ask: 4 })
      await Promise.resolve()
      expect(run).toBeGreaterThan(0)
      expect(await s.invoke('world:attach', { root: 'shop' })).toEqual({ success: true, data: run })
      going.settle(DOC)
      await call
      expect(await s.invoke('world:attach', { root: 'shop' })).toEqual({ success: true, data: null })
    })
  })
})

describe('registerWorldIpc ask handlers', () => {
  const GOOD = { askId: 'a1', root: 'C:/repo', question: 'What?', selection: ['b1'], cameraRegion: [], summary: 'S' }
  const result = { askId: 'a1', ok: true, answer: { text: 'x', actions: [], evidence: [], dropped: 0 }, summary: 'S2' }
  const fakeAsker = () => ({ ask: vi.fn(async () => result as never), cancel: vi.fn() }) as WorldAsker & { ask: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> }

  it('registers the ask pair only when an asker is given', () => {
    expect([...setup().handlers.keys()]).not.toContain('world:ask')
    expect([...setup(undefined, undefined, fakeAsker()).handlers.keys()].slice(-2)).toEqual(['world:ask', 'world:ask-cancel'])
  })

  it('world:ask returns ok(AskResult) and defaults summary to an empty string', async () => {
    const asker = fakeAsker()
    const s = setup(undefined, undefined, asker)
    expect(await s.invoke('world:ask', GOOD)).toEqual({ success: true, data: result })
    expect(asker.ask).toHaveBeenCalledWith(GOOD)
    const { summary: _s, ...noSummary } = GOOD
    await s.invoke('world:ask', noSummary)
    expect(asker.ask).toHaveBeenLastCalledWith({ ...GOOD, summary: '' })
  })

  it('world:ask passes a safe model on and drops an unsafe one', async () => {
    const asker = fakeAsker()
    const s = setup(undefined, undefined, asker)
    await s.invoke('world:ask', { ...GOOD, model: 'gpt-5.5-mini' })
    expect(asker.ask).toHaveBeenLastCalledWith({ ...GOOD, model: 'gpt-5.5-mini' })
    await s.invoke('world:ask', { ...GOOD, model: 'x; rm' })
    expect(asker.ask).toHaveBeenLastCalledWith(GOOD)
  })

  it('world:ask passes a short proposalId on and drops any other', async () => {
    const asker = fakeAsker()
    const s = setup(undefined, undefined, asker)
    await s.invoke('world:ask', { ...GOOD, proposalId: 'p1' })
    expect(asker.ask).toHaveBeenLastCalledWith({ ...GOOD, proposalId: 'p1' })
    for (const bad of ['', 'x'.repeat(129), 7, null]) {
      await s.invoke('world:ask', { ...GOOD, proposalId: bad })
      expect(asker.ask).toHaveBeenLastCalledWith(GOOD)
    }
    await s.invoke('world:ask', { ...GOOD, proposalId: 'x'.repeat(128) })
    expect(asker.ask).toHaveBeenLastCalledWith({ ...GOOD, proposalId: 'x'.repeat(128) })
  })

  it.each([
    ['not an object', 'nope', 'ask request required'],
    ['missing args', undefined, 'ask request required'],
    ['empty askId', { ...GOOD, askId: ' ' }, 'askId required'],
    ['empty root', { ...GOOD, root: '' }, 'root required'],
    ['relative root', { ...GOOD, root: 'src/app' }, 'root required'],
    ['no question', { ...GOOD, question: 5 }, 'question required (up to 4000 characters)'],
    ['blank question', { ...GOOD, question: '  ' }, 'question required (up to 4000 characters)'],
    ['too long question', { ...GOOD, question: 'x'.repeat(4001) }, 'question required (up to 4000 characters)'],
    ['selection not strings', { ...GOOD, selection: [1] }, 'selection and cameraRegion must be string arrays'],
    ['camera not an array', { ...GOOD, cameraRegion: 'b' }, 'selection and cameraRegion must be string arrays'],
    ['summary not a string', { ...GOOD, summary: 3 }, 'summary must be a string']
  ])('world:ask rejects a bad shape: %s', async (_n, args, error) => {
    const asker = fakeAsker()
    expect(await setup(undefined, undefined, asker).invoke('world:ask', args)).toEqual({ success: false, error })
    expect(asker.ask).not.toHaveBeenCalled()
  })

  it('accepts a question of exactly 4000 characters', async () => {
    const asker = fakeAsker()
    expect(await setup(undefined, undefined, asker).invoke('world:ask', { ...GOOD, question: 'x'.repeat(4000) })).toMatchObject({ success: true })
  })

  it('world:ask cleans the question first (U9): control characters but tab go, and the limit counts what is left', async () => {
    const asker = fakeAsker()
    const s = setup(undefined, undefined, asker)
    await s.invoke('world:ask', { ...GOOD, question: ' Why\u0000 is\tit\u001b slow?\n' })
    expect(asker.ask).toHaveBeenLastCalledWith({ ...GOOD, question: 'Why is\tit slow?' })
    expect(await s.invoke('world:ask', { ...GOOD, question: 'x'.repeat(4000) + '\u0007'.repeat(10) })).toMatchObject({ success: true })
    expect(await s.invoke('world:ask', { ...GOOD, question: '\u0000\u0007' })).toEqual({ success: false, error: 'question required (up to 4000 characters)' })
  })

  it('world:ask turns a thrown asker into plain copy, never the raw error', async () => {
    const asker = fakeAsker()
    asker.ask.mockRejectedValueOnce(new Error('Lumopolis host call "get" timed out')).mockRejectedValueOnce('odd')
    const s = setup(undefined, undefined, asker)
    const copy = { success: false, error: "Lumopolis couldn't answer that question. Try again." }
    expect(await s.invoke('world:ask', GOOD)).toEqual(copy)
    expect(await s.invoke('world:ask', GOOD)).toEqual(copy)
  })

  it('world:ask takes an absolute root in either form', async () => {
    const asker = fakeAsker()
    const s = setup(undefined, undefined, asker)
    for (const root of ['C:\\repo', '/home/me/repo']) {
      expect(await s.invoke('world:ask', { ...GOOD, root })).toMatchObject({ success: true })
    }
  })

  it('world:ask-cancel cancels by askId and validates it', async () => {
    const asker = fakeAsker()
    const s = setup(undefined, undefined, asker)
    expect(await s.invoke('world:ask-cancel', { askId: 'a1' })).toEqual({ success: true, data: true })
    expect(asker.cancel).toHaveBeenCalledWith('a1')
    expect(await s.invoke('world:ask-cancel', { askId: '' })).toEqual({ success: false, error: 'askId required' })
    expect(await s.invoke('world:ask-cancel', 'a1')).toEqual({ success: false, error: 'askId required' })
    expect(await s.invoke('world:ask-cancel')).toEqual({ success: false, error: 'askId required' })
  })
})

describe('registerWorldIpc design handlers', () => {
  const draftResult = { key: 'design:d1', doc: DOC, text: 'A plan.' }
  const refineResult = { doc: DOC, text: 'Done.', applied: 1, skipped: 0, summary: 'Q: x, A: Done.' }
  const fakeDesigner = () =>
    ({ draft: vi.fn(async () => draftResult), refine: vi.fn(async () => refineResult) }) as WorldDesigner & {
      draft: ReturnType<typeof vi.fn>
      refine: ReturnType<typeof vi.fn>
    }
  const withDesigner = (d: WorldDesigner) => setup(undefined, undefined, undefined, d)

  it('registers the design handlers only when a designer is passed, after the rest', () => {
    expect([...setup().handlers.keys()]).not.toContain('world:design-draft')
    expect([...withDesigner(fakeDesigner()).handlers.keys()].slice(-3)).toEqual(['world:design-draft', 'world:design-refine', 'world:design-cancel'])
  })

  it('world:design-draft passes the description through', async () => {
    const d = fakeDesigner()
    expect(await withDesigner(d).invoke('world:design-draft', { description: 'A shop' })).toEqual({ success: true, data: draftResult })
    expect(d.draft).toHaveBeenCalledWith('A shop', undefined, undefined)
  })

  it('world:design-draft and world:design-refine pass a safe model on and drop an unsafe one', async () => {
    const d = fakeDesigner()
    const s = withDesigner(d)
    await s.invoke('world:design-draft', { description: 'A shop', cancelKey: 'draft:t1', model: 'gpt-5.5-mini' })
    expect(d.draft).toHaveBeenLastCalledWith('A shop', 'draft:t1', 'gpt-5.5-mini')
    await s.invoke('world:design-draft', { description: 'A shop', model: 'x; rm' })
    expect(d.draft).toHaveBeenLastCalledWith('A shop', undefined, undefined)
    await s.invoke('world:design-refine', { key: 'design:d1', message: 'm', model: 'opus' })
    expect(d.refine).toHaveBeenLastCalledWith('design:d1', 'm', '', 'opus')
    await s.invoke('world:design-refine', { key: 'design:d1', message: 'm', model: '--bad' })
    expect(d.refine).toHaveBeenLastCalledWith('design:d1', 'm', '', undefined)
  })

  it.each([undefined, 'A shop', {}, { description: '' }, { description: '   ' }, { description: 7 }, { description: 'x'.repeat(4001) }])(
    'world:design-draft rejects %j',
    async (args) => {
      const d = fakeDesigner()
      expect(await withDesigner(d).invoke('world:design-draft', args)).toEqual({ success: false, error: 'description required (up to 4000 characters)' })
      expect(d.draft).not.toHaveBeenCalled()
    }
  )

  it('world:design-refine passes key, message and summary through; summary defaults to empty', async () => {
    const d = fakeDesigner()
    const s = withDesigner(d)
    expect(await s.invoke('world:design-refine', { key: 'design:d1', message: 'Add a cache', summary: 'Q: a' })).toEqual({ success: true, data: refineResult })
    expect(d.refine).toHaveBeenCalledWith('design:d1', 'Add a cache', 'Q: a', undefined)
    await s.invoke('world:design-refine', { key: 'design:d1', message: 'x'.repeat(4000) })
    expect(d.refine).toHaveBeenLastCalledWith('design:d1', 'x'.repeat(4000), '', undefined)
    // The design change comes from the same field, so it is cleaned the same way (U9).
    await s.invoke('world:design-refine', { key: 'design:d1', message: ' Add\u0000 a\tcache\n' })
    expect(d.refine).toHaveBeenLastCalledWith('design:d1', 'Add a\tcache', '', undefined)
  })

  it.each([
    [undefined, 'design request required'],
    ['design:d1', 'design request required'],
    [{ message: 'm' }, 'design key required'],
    [{ key: 'C:/repo', message: 'm' }, 'design key required'],
    [{ key: 7, message: 'm' }, 'design key required'],
    [{ key: 'design:..', message: 'm' }, 'design key required'],
    [{ key: 'design:a/b', message: 'm' }, 'design key required'],
    [{ key: 'design:d1' }, 'message required (up to 4000 characters)'],
    [{ key: 'design:d1', message: ' ' }, 'message required (up to 4000 characters)'],
    [{ key: 'design:d1', message: 'x'.repeat(4001) }, 'message required (up to 4000 characters)'],
    [{ key: 'design:d1', message: 'm', summary: 3 }, 'summary must be a string']
  ])('world:design-refine rejects %j', async (args, error) => {
    const d = fakeDesigner()
    expect(await withDesigner(d).invoke('world:design-refine', args)).toEqual({ success: false, error })
    expect(d.refine).not.toHaveBeenCalled()
  })

  it('shows a designer failure as it is and hides anything else', async () => {
    const d = fakeDesigner()
    const s = withDesigner(d)
    d.draft.mockRejectedValueOnce(new DesignFailure(DESIGN_NOT_FOUND))
    expect(await s.invoke('world:design-draft', { description: 'A shop' })).toEqual({ success: false, error: DESIGN_NOT_FOUND })
    d.draft.mockRejectedValueOnce(new Error('spawn ENOENT C:/Users/me/tool.exe'))
    expect(await s.invoke('world:design-draft', { description: 'A shop' })).toEqual({ success: false, error: DESIGN_FAILED })
    d.refine.mockRejectedValueOnce(new DesignFailure(DESIGN_SAVE_FAILED))
    expect(await s.invoke('world:design-refine', { key: 'design:d1', message: 'm' })).toEqual({ success: false, error: DESIGN_SAVE_FAILED })
    d.refine.mockRejectedValueOnce('odd')
    expect(await s.invoke('world:design-refine', { key: 'design:d1', message: 'm' })).toEqual({ success: false, error: DESIGN_FAILED })
  })
})

describe('world:annotate', () => {
  const annotated = (s: ReturnType<typeof setup>) => s.client as unknown as { annotate: ReturnType<typeof vi.fn> }

  it('stores a verified claim with person evidence and answers the doc', async () => {
    const s = setup()
    expect(await s.invoke('world:annotate', { key: 'k', itemId: 'b1', text: '  Keeps the DB out of the UI  ' })).toEqual({ success: true, data: DOC })
    expect(annotated(s).annotate).toHaveBeenCalledWith('k', 'b1', {
      text: 'Keeps the DB out of the UI', state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }]
    })
  })

  it('answers "No part with that id." for an unknown id, and a plain line for an unknown world', async () => {
    const s = setup()
    annotated(s).annotate.mockRejectedValueOnce(new Error('No part with that id.'))
    expect(await s.invoke('world:annotate', { key: 'k', itemId: 'nope', text: 'x' })).toEqual({ success: false, error: 'No part with that id.' })
    annotated(s).annotate.mockRejectedValueOnce(new Error('No world with that key.'))
    expect(await s.invoke('world:annotate', { key: 'zz', itemId: 'b1', text: 'x' })).toEqual({ success: false, error: 'No world with that key.' })
  })

  it('never shows a raw failure: any other failure reads as a reason after the pane prefix "Couldn\'t confirm:"', async () => {
    const s = setup()
    annotated(s).annotate.mockRejectedValueOnce(new Error('EACCES: C:\secret\path'))
    expect(await s.invoke('world:annotate', { key: 'k', itemId: 'b1', text: 'x' })).toEqual({ success: false, error: ANNOTATE_FAILED })
    annotated(s).annotate.mockRejectedValueOnce('odd')
    expect(await s.invoke('world:annotate', { key: 'k', itemId: 'b1', text: 'x' })).toEqual({ success: false, error: ANNOTATE_FAILED })
    // A coded save failure from the host is still one Try again answers: the same fixed reason.
    annotated(s).annotate.mockRejectedValueOnce(Object.assign(shownError(WORLD_SAVE_FAILED), { code: 'WORLD_SAVE_FAILED' }))
    expect(await s.invoke('world:annotate', { key: 'k', itemId: 'b1', text: 'x' })).toEqual({ success: false, error: ANNOTATE_FAILED })
    expect(ANNOTATE_FAILED).toBe("Lumopolis couldn't save it just now. Try again.")
  })

  it('#65: a world a newer Termpolis saved says so (by its code), since trying again would not help', async () => {
    const s = setup()
    annotated(s).annotate.mockRejectedValueOnce(Object.assign(shownError('the host words'), { code: 'WORLD_SAVED_BY_NEWER' }))
    expect(await s.invoke('world:annotate', { key: 'k', itemId: 'b1', text: 'x' })).toEqual({ success: false, error: WORLD_SAVED_BY_NEWER })
    // The code alone is not enough: an error main never marked fit to show (it did not come from the host) is fixed text.
    annotated(s).annotate.mockRejectedValueOnce(Object.assign(new Error('raw'), { code: 'WORLD_SAVED_BY_NEWER' }))
    expect(await s.invoke('world:annotate', { key: 'k', itemId: 'b1', text: 'x' })).toEqual({ success: false, error: ANNOTATE_FAILED })
  })

  it('rejects a missing key, a non-string id, and blank or non-string text', async () => {
    const s = setup()
    for (const args of [undefined, {}, { key: '', itemId: 'b', text: 'x' }, { key: 'k', itemId: 3, text: 'x' }, { key: 'k', itemId: 'b', text: '   ' }, { key: 'k', itemId: 'b', text: 7 }]) {
      expect(await s.invoke('world:annotate', args)).toEqual({ success: false, error: 'key, itemId and text required' })
    }
    expect(annotated(s).annotate).not.toHaveBeenCalled()
  })
})
