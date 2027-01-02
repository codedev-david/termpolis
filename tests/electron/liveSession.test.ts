import { describe, it, expect } from 'vitest'

import { createLiveSession, type CreatedTerminal, type LivePage } from '../../src/main/liveSession'
import type { SessionData } from '../../src/main/types'

const stored = { terminals: [{ id: 'saved' }], workspaces: [], viewMode: 'tabs' } as unknown as SessionData
const page = (...ids: string[]): LivePage => ({ terminals: ids.map((id) => ({ id, name: `T ${id}` })), swarmActive: true })
const worker = (id: string): CreatedTerminal => ({ id, name: 'Codex (Docs)', shell: 'bash', cwd: '/repo' })
const always = (): boolean => true

describe('createLiveSession', () => {
  it('leaves the first load of a run as it was: nothing was noted yet', () => {
    expect(createLiveSession().restore(stored, always)).toBe(stored)
  })

  it('gives a page loaded again the terminals the last one showed, hidden ones too, and the rest of what it noted', () => {
    const live = createLiveSession()
    live.note(page('a'))
    live.note(page('a', 'worker', 'just-opened'))
    const session = live.restore(stored, always)
    expect(session.terminals.map((t) => t.id)).toEqual(['a', 'worker', 'just-opened'])
    expect(session.viewMode).toBe('tabs')
    expect(session.live).toEqual({ page: page('a', 'worker', 'just-opened'), created: [] })
  })

  it('leaves out a terminal that ended', () => {
    const live = createLiveSession()
    live.note(page('a', 'ended'))
    live.created(worker('ended-too'))
    const session = live.restore(stored, (id) => id === 'a')
    expect(session.terminals.map((t) => t.id)).toEqual(['a'])
    expect(session.live?.created).toEqual([])
  })

  it('holds a terminal an agent opened until a page has noted it, whatever older notes arrive meanwhile', () => {
    const live = createLiveSession()
    live.created(worker('w1'))
    live.created(worker('w2'))
    live.note(page('a'))
    live.note(page('a', 'w1'))
    const session = live.restore(stored, always)
    expect(session.terminals.map((t) => t.id)).toEqual(['a', 'w1'])
    expect(session.live?.created).toEqual([worker('w2')])
  })

  it('keeps the stored terminals when a page died before it noted any, and still gives what an agent opened', () => {
    const live = createLiveSession()
    live.created(worker('w1'))
    expect(live.restore(stored, always)).toEqual({ ...stored, live: { page: null, created: [worker('w1')] } })
  })

  it('names once the running terminals the last page had asked for and never showed', () => {
    const live = createLiveSession()
    live.note(page('a'))
    for (const id of ['a', 'shown', 'unshown', 'ended']) live.opened(id)
    live.note(page('a', 'shown'))
    live.restore(stored, always)
    const running = (id: string): boolean => id !== 'ended'
    expect(live.takeLost(running)).toEqual(['unshown'])
    expect(live.takeLost(running)).toEqual([])
    live.restore(stored, always)
    expect(live.takeLost(running)).toEqual([])
  })

  it('ignores a note that is not one', () => {
    const live = createLiveSession()
    for (const bad of [undefined, null, 'x', {}, { terminals: 'x' }]) live.note(bad as unknown as LivePage)
    expect(live.restore(stored, always)).toBe(stored)
  })

  it('counts a page that took over from another, and not the first one', () => {
    const live = createLiveSession()
    live.restore(stored, always)
    expect(live.reloads()).toBe(0)
    live.note(page('a'))
    live.restore(stored, always)
    expect(live.reloads()).toBe(1)
  })
})
