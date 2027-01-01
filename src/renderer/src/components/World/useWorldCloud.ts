// What the window knows of the cloud layer for one world (docs/superpowers/specs/2026-12-30-cloud-layer-design.md). Held by
// the pane, so a refresh goes on while its popup is shut. Nothing here runs on its own: every cloud command follows a click.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CloudChoices, CloudId, CloudInfo, CloudPlace, CloudSnapshot } from '../../../../shared/world/cloud'
import type { IpcResponse } from '../../types'

/** How often a refresh started before the pane was opened is looked at again. */
const WAIT_MS = 2000
const BROKEN = 'That did not work. Try again.'

interface State {
  /** The world the rest is about: right after a switch it is still the one before. */
  of: string | null
  info: CloudInfo | null
  /** The cloud a place is being chosen in, and the subscription or profile, and the region, picked so far. */
  choosing: CloudId | null
  account: string
  region: string
  choices: CloudChoices | null
  loading: boolean
  /** The cloud being read now. */
  reading: CloudId | null
  error: string | null
  /** The first reading of a place the person just chose, not a refresh of it or one read before the pane was opened. */
  fresh: CloudSnapshot | null
}
const NOT_CHOOSING = { choosing: null, account: '', region: '', choices: null, loading: false }
const NOTHING: State = { of: null, info: null, ...NOT_CHOOSING, reading: null, error: null, fresh: null }

export interface WorldCloud extends State {
  /** What was last read, while its cloud is on. */
  snapshot: CloudSnapshot | null
  /** Runs no command by itself: turning it on only shows the way to choose. */
  turn(cloud: CloudId, on: boolean): void
  /** Lists the subscriptions or profiles, and the regions and groups of the one picked. */
  choose(cloud: CloudId, account?: string, region?: string): void
  stopChoosing(): void
  /** Reads the place again, or a new one. */
  refresh(place?: CloudPlace): void
  cancel(): void
}

const asked = async <T,>(call: () => Promise<IpcResponse<T>>): Promise<{ data: T } | { error: string }> => {
  try {
    const r = await call()
    return r.success ? { data: r.data as T } : { error: r.error || BROKEN }
  } catch { return { error: BROKEN } }
}

export function useWorldCloud(root: string | null): WorldCloud {
  const [held, setState] = useState<State>(NOTHING)
  const state = held.of === root ? held : NOTHING
  // Each kind of question has its own turn: only the answer to the newest one is used, and a new world ends them all. Each cloud is turned on and off on its own.
  const turns = useRef({ info: 0, choose: 0, refresh: 0, azure: 0, aws: 0 })
  const latest = useCallback((what: keyof typeof turns.current): (() => boolean) => {
    const mine = ++turns.current[what]
    return () => turns.current[what] === mine
  }, [])
  const endAll = useCallback(() => { const t = turns.current; t.info++; t.choose++; t.refresh++ }, [])
  const patch = useCallback((p: Partial<State>) => setState((s) => ({ ...s, ...p })), [])

  useEffect(() => {
    setState({ ...NOTHING, of: root })
    if (root === null) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const mine = latest('info')
    const read = async (): Promise<void> => {
      const r = await asked(() => window.termpolis.worldCloudInfo(root))
      if (!mine()) return
      if ('error' in r) { patch({ error: r.error, reading: null }); return }
      patch({ info: r.data, reading: r.data.busy })
      if (r.data.busy) timer = setTimeout(() => void read(), WAIT_MS)
    }
    void read()
    return () => { clearTimeout(timer); endAll(); turns.current.azure++; turns.current.aws++ }
  }, [root, latest, endAll, patch])

  const choose = useCallback((cloud: CloudId, account?: string, region?: string): void => {
    const mine = latest('choose')
    // The groups listed so far belong to what was picked before, and so do the regions of another account.
    setState((s) => ({
      ...s, choosing: cloud, account: account ?? '', region: region ?? '', loading: true, error: null,
      choices: s.choices && { ...s.choices, ...(s.account === account ? {} : { regions: [] }), region: '', groups: [], problems: [] },
    }))
    void asked(() => window.termpolis.worldCloudChoices({ cloud, account, region })).then((r) => {
      if (!mine()) return
      patch('error' in r ? { loading: false, error: r.error } : { loading: false, choices: r.data })
    })
  }, [latest, patch])

  const stopChoosing = useCallback((): void => {
    turns.current.choose++
    patch({ ...NOT_CHOOSING, error: null })
  }, [patch])

  const turn = useCallback((cloud: CloudId, on: boolean): void => {
    endAll()
    const mine = latest(cloud)
    patch({ ...NOT_CHOOSING, reading: null, error: null })
    void asked(() => window.termpolis.worldCloudOn(cloud, on)).then((r) => {
      if (!mine()) return
      if ('error' in r) { patch({ error: r.error }); return }
      setState((s) => (s.info ? {
        ...s, info: { ...s.info, clouds: s.info.clouds.map((c) => (c.id === cloud ? { ...c, on } : c)), snapshot: !on && s.info.snapshot?.cloud === cloud ? null : s.info.snapshot },
      } : s))
    })
  }, [endAll, latest, patch])

  const refresh = useCallback((place?: CloudPlace): void => {
    if (root === null) return
    turns.current.info++ // an earlier refresh that was waited for is replaced by this one
    const mine = latest('refresh')
    setState((s) => ({ ...s, reading: (place ?? s.info?.place)?.cloud ?? null, error: null }))
    void asked(() => window.termpolis.worldCloudRefresh({ root, ...place })).then((r) => {
      if (!mine()) return
      if ('error' in r) { patch({ reading: null, error: r.error }); return }
      turns.current.choose++
      setState((s) => ({ ...s, ...NOT_CHOOSING, reading: null, fresh: place ? r.data : s.fresh, info: s.info && { ...s.info, snapshot: r.data, place: place ?? s.info.place } }))
    })
  }, [root, latest, patch])

  const cancel = useCallback((): void => {
    if (root !== null) void asked(() => window.termpolis.worldCloudCancel(root))
  }, [root])

  const { clouds = [], snapshot = null } = state.info ?? {}
  return { ...state, snapshot: clouds.some((c) => c.on && c.id === snapshot?.cloud) ? snapshot : null, turn, choose, stopChoosing, refresh, cancel }
}
