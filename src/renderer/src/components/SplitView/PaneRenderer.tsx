import { useCallback, useEffect, useRef, useState } from 'react'
import { useTerminalStore } from '../../store/terminalStore'
import { TerminalSlot } from '../TerminalHosts/TerminalHosts'
import { SplitDivider } from './SplitDivider'
import { paneMinPx } from '../../lib/splitRatio'
import { extractBuffer, generateFilename } from '../../lib/exportTerminal'
import { splitPane, type SplitDirection } from '../../lib/paneCommands'
import type { PaneNode } from '../../types'
import { TERMINAL_DRAG_TYPE, isTerminalDrag } from '../../lib/terminalOrder'

interface Props {
  node: PaneNode
  onSplitRatioChange?: (path: number[], ratio: number) => void
  path?: number[]
}

function TerminalPaneWrapper({ terminalId }: { terminalId: string }) {
  const terminal = useTerminalStore(s => s.terminals.find(t => t.id === terminalId))
  const activeTerminalId = useTerminalStore(s => s.activeTerminalId)
  const setActiveTerminal = useTerminalStore(s => s.setActiveTerminal)
  const removeTerminal = useTerminalStore(s => s.removeTerminal)
  const swapPanes = useTerminalStore(s => s.swapPanes)
  const termInstanceRef = useRef<any>(null)
  // A pane header is being dragged over this pane: dropping it here swaps the two (1.65.0).
  const [dropHere, setDropHere] = useState(false)
  // However the drag ends (dropped anywhere, Esc), the highlight goes: Chromium also sends this pane
  // a dragleave then, but a highlight stuck on a pane is not worth trusting that to.
  useEffect(() => {
    if (!dropHere) return
    const clear = () => setDropHere(false)
    window.addEventListener('dragend', clear, true)
    window.addEventListener('drop', clear, true)
    return () => {
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('drop', clear, true)
    }
  }, [dropHere])

  // The drag listeners are native, on the pane's own element, not React props: the terminal below is rendered
  // by TerminalHosts (kept alive across view switches) and only placed in this pane's DOM, so React sends a
  // drag over it to the terminal's handlers, never to this component. Native capture on the pane sees it
  // either way. The terminal takes every drop as files to paste and stops it there, so a pane dragged onto
  // it is caught on the way down; anything that is not a terminal drag (a file, text) goes on as before.
  const paneRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = paneRef.current
    if (!el) return
    const onDragOver = (e: DragEvent) => {
      if (!isTerminalDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer!.dropEffect = 'move'
      setDropHere(true)
    }
    const onDragLeave = (e: DragEvent) => {
      if (!el.contains(e.relatedTarget as Node | null)) setDropHere(false)
    }
    const onDrop = (e: DragEvent) => {
      if (!isTerminalDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      setDropHere(false)
      const dragged = e.dataTransfer!.getData(TERMINAL_DRAG_TYPE)
      if (dragged && dragged !== terminalId) swapPanes(dragged, terminalId)
    }
    el.addEventListener('dragover', onDragOver, true)
    el.addEventListener('dragleave', onDragLeave)
    el.addEventListener('drop', onDrop, true)
    return () => {
      el.removeEventListener('dragover', onDragOver, true)
      el.removeEventListener('dragleave', onDragLeave)
      el.removeEventListener('drop', onDrop, true)
    }
  }, [terminalId, swapPanes, !!terminal])

  // Clicking in the terminal makes its pane the active one. The pane's onClick below still does it for the
  // header; a click in the terminal never reaches it (it is not this component's React child), so the
  // terminal area listens natively. The header's buttons stop their click and stay outside this area.
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const onClick = () => setActiveTerminal(terminalId)
    el.addEventListener('click', onClick)
    return () => el.removeEventListener('click', onClick)
  }, [terminalId, setActiveTerminal, !!terminal])

  const handleTerminalReady = useCallback((term: any) => {
    termInstanceRef.current = term
  }, [])

  const handleExport = useCallback(() => {
    const term = termInstanceRef.current
    if (!term || !terminal) return
    const content = extractBuffer(term)
    const defaultFilename = generateFilename(terminal.name)
    window.termpolis.exportTerminal({ content, defaultFilename })
  }, [terminal])

  const handleClose = useCallback(() => {
    window.termpolis.killTerminal(terminalId)
    removeTerminal(terminalId)
  }, [terminalId, removeTerminal])

  // Shared with the command palette (lib/paneCommands), so both split the same way.
  const handleSplit = useCallback(
    (direction: SplitDirection) => { void splitPane(terminalId, direction) },
    [terminalId]
  )

  if (!terminal) return null

  const isActive = activeTerminalId === terminalId

  return (
    <div
      className={`relative flex flex-col h-full w-full overflow-hidden ${isActive ? 'ring-1 ring-[#007acc]' : ''}`}
      onClick={() => setActiveTerminal(terminalId)}
      data-pane={terminalId}
      ref={paneRef}
    >
      {dropHere && (
        <div aria-hidden="true" data-pane-drop className="pointer-events-none absolute inset-0 z-30 border-2 border-[#22D3EE] bg-[#22D3EE]/10" />
      )}
      {/* Header bar: drag it onto another pane and the two swap places. */}
      <div
        className="flex items-center gap-2 px-2 py-1 bg-[#2d2d2d] shrink-0 cursor-grab absolute top-0 left-0 right-0 z-10" // OF41-NR1 (probe only): the header takes no height"
        style={{ borderLeft: `3px solid ${terminal.color}` }}
        draggable
        data-pane-header={terminalId}
        title="Drag onto another pane to swap them"
        onDragStart={e => {
          if (e.target !== e.currentTarget) return // the header itself, not something inside it
          e.dataTransfer.setData(TERMINAL_DRAG_TYPE, terminalId)
          e.dataTransfer.effectAllowed = 'move'
        }}
        onDragEnd={() => setDropHere(false)}
      >
        <span className="text-xs font-medium truncate flex-1">{terminal.name}</span>
        <button
          onClick={(e) => { e.stopPropagation(); handleSplit('vertical') }}
          className="text-[#9ca3af] hover:text-white text-xs px-1"
          title="Split Right"
        >
          <i className="fa-solid fa-columns"></i>
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); handleSplit('horizontal') }}
          className="text-[#9ca3af] hover:text-white text-xs px-1"
          title="Split Down"
        >
          <i className="fa-solid fa-grip-lines"></i>
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); handleExport() }}
          className="text-[#9ca3af] hover:text-white text-xs px-1"
          title="Export terminal output"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
            <path d="M13 11v3H3v-3H1v3a2 2 0 002 2h10a2 2 0 002-2v-3h-2zM8 0L4 4h3v6h2V4h3L8 0z" transform="rotate(180 8 8)" />
          </svg>
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); handleClose() }}
          className="text-[#9ca3af] hover:text-white text-xs px-1"
          aria-label={`Close ${terminal.name}`}
        >&#x2715;</button>
      </div>
      {/* Terminal */}
      <div ref={bodyRef} className="flex-1 min-h-0 overflow-hidden relative">
        {/* The pane lives in TerminalHosts (kept alive across view switches); this is where split view shows it. */}
        <TerminalSlot terminalId={terminal.id} visible split onTerminalReady={handleTerminalReady} />
      </div>
    </div>
  )
}

export function PaneRenderer({ node, onSplitRatioChange, path = [] }: Props) {
  // All hooks must run in the same order on every render — do not place any
  // hook call after a conditional early return, otherwise a node transitioning
  // from terminal → split (e.g. after clicking Split Right) changes the hook
  // count and React tears down the tree with "Rendered more hooks" error.
  const splitContainerRef = useRef<HTMLDivElement>(null)
  const handleDrag = useCallback(
    (ratio: number) => {
      onSplitRatioChange?.(path, ratio)
    },
    [onSplitRatioChange, path]
  )

  if (node.type === 'terminal') {
    // Keyed by terminal: when two panes swap, each spot mounts the terminal now in it instead of
    // handing the old pane a different terminalId.
    return <TerminalPaneWrapper key={node.terminalId} terminalId={node.terminalId} />
  }

  const isHorizontal = node.direction === 'horizontal'

  return (
    <div
      ref={splitContainerRef}
      className={`flex ${isHorizontal ? 'flex-col' : 'flex-row'} w-full h-full`}
    >
      <div style={{ flex: `${node.ratio} 1 0%`, minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        <PaneRenderer
          node={node.children[0]}
          onSplitRatioChange={onSplitRatioChange}
          path={[...path, 0]}
        />
      </div>
      <SplitDivider
        direction={node.direction}
        onDrag={handleDrag}
        parentRef={splitContainerRef}
        minPx={paneMinPx(node.direction)}
      />
      <div style={{ flex: `${1 - node.ratio} 1 0%`, minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
        <PaneRenderer
          node={node.children[1]}
          onSplitRatioChange={onSplitRatioChange}
          path={[...path, 1]}
        />
      </div>
    </div>
  )
}
