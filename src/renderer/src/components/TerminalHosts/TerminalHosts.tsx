// Keep-alive (TYPEP95-2): one TerminalPane per terminal, from the terminal's first show to its close.
//
// A view (TabView, SplitView's PaneRenderer) no longer renders a TerminalPane. It renders a <TerminalSlot>, and the pane
// lives here, portalled into a host div that belongs to the terminal and not to any view. The slot's layout effect moves
// that host into the slot; when the slot goes (a tabs/split switch, Settings opened, the terminal hidden), the host goes
// back to the parking div. So a view switch moves the pane's DOM and nothing else: the same xterm Terminal, no second
// replay from main, no WebGL lease given up and taken again. Before, every switch rebuilt every pane, and the rebuild's
// main-thread work landed on the keys typed next (the :154 slow-key window).
//
// The parking div stays attached to the document (CTXEVICT's page-wide GPU forgetting listens only to canvases in the
// document), hidden with display:none, aria-hidden and inert. A parked pane is told so (`parked`): it does not fit or
// resize its pty, takes no shortcut, and is not visible to the WebGL budget, which then keeps or releases its context.
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useTerminalStore } from '../../store/terminalStore'
import { TerminalPane } from '../TerminalPane/TerminalPane'
import { splitPane } from '../../lib/paneCommands'

interface Slot {
  el: HTMLElement
  visible: boolean
  split: boolean
  /** Bumped each time the terminal's host is put into a slot, so the shown pane takes focus again. */
  placement: number
  onReady: { current: ((term: unknown) => void) | undefined }
}

const slots = new Map<string, Slot>()
const hosts = new Map<string, HTMLDivElement>()
const readyTerms = new Map<string, unknown>()
const listeners = new Set<() => void>()
let version = 0
let placements = 0
let parking: HTMLDivElement | null = null

function notify(): void {
  version++
  for (const l of listeners) l()
}
function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
const snapshot = (): number => version

/** The terminal's host: a box-less div the pane is portalled into, moved between slots and the parking div. */
function hostFor(id: string): HTMLDivElement {
  let host = hosts.get(id)
  if (!host) {
    host = document.createElement('div')
    host.style.display = 'contents'
    host.dataset.terminalHost = id
    hosts.set(id, host)
  }
  return host
}

function park(host: HTMLDivElement): void {
  if (parking) parking.appendChild(host)
  else host.remove()
}

interface SlotProps {
  terminalId: string
  /** The pane is on screen in this slot (false: a TabView tab that is not the active one). */
  visible: boolean
  /** The pane's context menu offers Split Right / Split Down (split view). */
  split?: boolean
  /** Called with the pane's xterm Terminal once it exists, and again on each placement in this slot. */
  onTerminalReady?: (term: unknown) => void
}

/** Where a view shows a terminal. Box-less: the pane inside lays out against the view's own positioned element. */
export function TerminalSlot({ terminalId, visible, split = false, onTerminalReady }: SlotProps) {
  const ref = useRef<HTMLDivElement>(null)
  const onReady = useRef(onTerminalReady)
  onReady.current = onTerminalReady

  useLayoutEffect(() => {
    const el = ref.current as HTMLDivElement // set by the commit this layout effect runs in
    const host = hostFor(terminalId)
    el.appendChild(host)
    slots.set(terminalId, { el, visible, split, placement: ++placements, onReady })
    const term = readyTerms.get(terminalId)
    if (term !== undefined) onReady.current?.(term)
    notify()
    return () => {
      if (slots.get(terminalId)?.el === el) {
        slots.delete(terminalId)
        notify()
      }
      if (host.parentElement === el) park(host)
    }
    // visible and split are kept current by the effect below; a placement is per slot element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId])

  useLayoutEffect(() => {
    const s = slots.get(terminalId)
    if (!s || s.el !== ref.current || (s.visible === visible && s.split === split)) return
    s.visible = visible
    s.split = split
    notify()
  }, [terminalId, visible, split])

  return <div ref={ref} data-terminal-slot={terminalId} style={{ display: 'contents' }} />
}

const splitRight = new Map<string, () => void>()
const splitDown = new Map<string, () => void>()
const readyFns = new Map<string, (term: unknown) => void>()
function callbacksFor(id: string): { right: () => void; down: () => void; ready: (term: unknown) => void } {
  let right = splitRight.get(id)
  if (!right) { right = () => { void splitPane(id, 'vertical') }; splitRight.set(id, right) }
  let down = splitDown.get(id)
  if (!down) { down = () => { void splitPane(id, 'horizontal') }; splitDown.set(id, down) }
  let ready = readyFns.get(id)
  if (!ready) {
    ready = (term: unknown) => {
      readyTerms.set(id, term)
      slots.get(id)?.onReady.current?.(term)
    }
    readyFns.set(id, ready)
  }
  return { right, down, ready }
}

/** Every open terminal's pane, each in its own host. Rendered once, by App, outside the views. */
export function TerminalHosts() {
  useSyncExternalStore(subscribe, snapshot)
  const terminals = useTerminalStore(s => s.terminals)
  // A pane is made when a view first shows its terminal (as before: a terminal no view has asked for has no pane), and
  // kept until the terminal closes or is hidden from the views.
  const kept = useRef(new Set<string>())
  const live = new Set<string>()
  for (const t of terminals) {
    if (t.hidden) continue
    if (slots.has(t.id)) kept.current.add(t.id)
    if (kept.current.has(t.id)) live.add(t.id)
  }
  for (const id of kept.current) if (!live.has(id)) kept.current.delete(id)

  const parkingRef = useCallback((el: HTMLDivElement | null) => {
    if (el) {
      el.setAttribute('inert', '')
      parking = el
      for (const host of hosts.values()) if (!host.parentElement) el.appendChild(host)
    } else {
      parking = null
    }
  }, [])

  // A closed (or hidden) terminal's host goes with its pane.
  useLayoutEffect(() => {
    for (const [id, host] of hosts) {
      if (live.has(id) || slots.has(id)) continue
      host.remove()
      hosts.delete(id)
      readyTerms.delete(id)
      splitRight.delete(id)
      splitDown.delete(id)
      readyFns.delete(id)
    }
  })
  useLayoutEffect(() => () => {
    for (const host of hosts.values()) host.remove()
    hosts.clear()
    readyTerms.clear()
  }, [])

  return (
    <>
      <div ref={parkingRef} data-terminal-parking="" aria-hidden="true" style={{ display: 'none' }} />
      {terminals.filter(t => live.has(t.id)).map(t => {
        const slot = slots.get(t.id)
        const cb = callbacksFor(t.id)
        return createPortal(
          <TerminalPane
            terminalId={t.id}
            terminalName={t.name}
            shellType={t.shellType}
            cwd={t.cwd}
            isVisible={!!slot && slot.visible}
            parked={!slot}
            placement={slot?.placement ?? 0}
            fontSize={t.fontSize}
            theme={t.theme}
            fontFamily={t.fontFamily}
            onTerminalReady={cb.ready}
            onSplitRight={slot?.split ? cb.right : undefined}
            onSplitDown={slot?.split ? cb.down : undefined}
          />,
          hostFor(t.id),
          t.id,
        )
      })}
    </>
  )
}
