import { useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTerminalStore } from '../../store/terminalStore'
import { TerminalPane } from '../TerminalPane/TerminalPane'

export function TabView() {
  // Select only what we render. A bare useTerminalStore() re-runs this on EVERY store write —
  // including ones that touch neither terminals nor the active id — and re-maps every pane element.
  const { terminals, activeTerminalId } = useTerminalStore(
    useShallow(s => ({ terminals: s.terminals, activeTerminalId: s.activeTerminalId })),
  )
  // The order the panes were first shown in (the list's order at launch, then each new one last).
  const mountOrder = useRef<string[]>([])

  if (terminals.length === 0) {
    return (
      <div className="flex items-center justify-center h-full text-[#9ca3af]">
        <p>No terminals open. Click <strong className="text-[#d4d4d4]">+ Add Terminal</strong> to get started.</p>
      </div>
    )
  }

  // Stacked in the order they were first shown, not the list order: the panes are stacked, so their DOM
  // order never shows, and a reorder in the sidebar (1.65.0) would otherwise make React move their nodes.
  // A moved node loses its scroll position, and xterm does not put it back while the line count and
  // size stay the same, so the next wheel turn jumped to the top of the scrollback. First-shown order is
  // also creation order, which the hidden-pane e2e spec counts on (an order by id was neither: ids are random).
  const shown = terminals.filter(t => !t.hidden)
  const byId = new Map(shown.map(t => [t.id, t]))
  const order = mountOrder.current.filter(id => byId.has(id))
  for (const t of shown) if (!order.includes(t.id)) order.push(t.id)
  mountOrder.current = order
  const panes = order.map(id => byId.get(id)!)

  return (
    <div className="relative w-full h-full">
      {panes.map(t => (
        <TerminalPane
          key={t.id}
          terminalId={t.id}
          terminalName={t.name}
          shellType={t.shellType}
          cwd={t.cwd}
          isVisible={t.id === activeTerminalId}
          fontSize={t.fontSize}
          theme={t.theme}
          fontFamily={t.fontFamily}
        />
      ))}
    </div>
  )
}
