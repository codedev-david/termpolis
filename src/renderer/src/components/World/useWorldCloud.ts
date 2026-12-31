// What the window knows of the cloud layer for one world (docs/superpowers/specs/2026-12-30-cloud-layer-design.md). Held by
// the pane, so a refresh goes on while its popup is shut. Nothing here runs on its own: every cloud command follows a click.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CloudChoices, CloudInfo, CloudSnapshot } from '../../../../shared/world/cloud'
import type { IpcResponse } from '../../types'

/** How often a refresh started before the pane was opened is looked at again. */
const WAIT_MS = 2000
const BROKEN = 'That did not work. Try again.'

interface State {
  /** The world the rest is about: right after a switch it is still the one before. */
  of: string | null
  info: CloudInfo | null
  choices: CloudChoices | null
  /** The subscription picked while choosing. */
  picked: string
  loading: boolean
  busy: boolean
  error: string | null
}
const NOTHING: State = { of: null, info: null, choices: null, picked: '', loading: false, busy: false, error: null }

export interface WorldCloud extends State {
  snapshot: CloudSnapshot | null
  /** Runs no command by itself: turning it on only shows the way to choose. */
  turn(on: boolean): void
  /** Lists the subscriptions, and the groups of the one picked. */
  choose(subscription?: string): void
  stopChoosing(): void
  /** Reads the place again, or a new one. */
  refresh(place?: { subscription: string; groups: string[] }): void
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
  // Each kind of question has its own turn: only the answer to the newest one is used, and a new world or Turn off ends them all.
  const turns = useRef({ info: 0, choose: 0, refresh: 0 })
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
      if ('error' in r) { patch({ error: r.error, busy: false }); return }
      patch({ info: r.data, busy: r.data.busy })
      if (r.data.busy) timer = setTimeout(() => void read(), WAIT_MS)
    }
    void read()
    return () => { clearTimeout(timer); endAll() }
  }, [root, latest, endAll, patch])

  const choose = useCallback((subscription?: string): void => {
    const mine = latest('choose')
    patch({ picked: subscription ?? '', loading: true, error: null })
    void asked(() => window.termpolis.worldCloudChoices(subscription)).then((r) => {
      if (!mine()) return
      patch('error' in r ? { loading: false, error: r.error } : { loading: false, choices: r.data })
    })
  }, [latest, patch])

  const stopChoosing = useCallback((): void => {
    turns.current.choose++
    patch({ choices: null, picked: '', loading: false, error: null })
  }, [patch])

  const turn = useCallback((on: boolean): void => {
    endAll()
    const mine = latest('info')
    patch({ busy: false, loading: false, choices: null, picked: '', error: null })
    void asked(() => window.termpolis.worldCloudOn(on)).then((r) => {
      if (!mine()) return
      if ('error' in r) { patch({ error: r.error }); return }
      setState((s) => (s.info ? { ...s, info: { ...s.info, on, snapshot: on ? s.info.snapshot : null, busy: false } } : s))
    })
  }, [endAll, latest, patch])

  const refresh = useCallback((place?: { subscription: string; groups: string[] }): void => {
    if (root === null) return
    turns.current.info++ // an earlier refresh that was waited for is replaced by this one
    const mine = latest('refresh')
    patch({ busy: true, error: null })
    void asked(() => window.termpolis.worldCloudRefresh({ root, ...place })).then((r) => {
      if (!mine()) return
      if ('error' in r) { patch({ busy: false, error: r.error }); return }
      turns.current.choose++
      setState((s) => ({ ...s, busy: false, loading: false, choices: null, picked: '', info: s.info && { ...s.info, snapshot: r.data, place: place ?? s.info.place } }))
    })
  }, [root, latest, patch])

  const cancel = useCallback((): void => {
    if (root !== null) void asked(() => window.termpolis.worldCloudCancel(root))
  }, [root])

  return { ...state, snapshot: state.info?.on ? state.info.snapshot : null, turn, choose, stopChoosing, refresh, cancel }
}
