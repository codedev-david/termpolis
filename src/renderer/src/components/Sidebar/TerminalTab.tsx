import React, { useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { TabPopover } from '../TabPopover/TabPopover'
import { TerminalGitDot } from './TerminalGitDot'
import type { TerminalSession } from '../../types'
import { TERMINAL_DRAG_TYPE, isTerminalDrag } from '../../lib/terminalOrder'

const SHELL_ICON: Record<string, string> = {
  bash: '$', zsh: '%', cmd: '>', powershell: 'PS', gitbash: '$',
}

interface Props {
  terminal: TerminalSession
  index: number
  isActive: boolean
  onClick: () => void
  onClose: () => void
  onUpdate: (patch: Partial<Omit<TerminalSession, 'id'>>) => void
  /** How many rows the list has, for the popover's Move buttons. */
  count?: number
  /** Move this row to list position `to` (the popover's Move buttons). */
  onMove?: (to: number) => void
  /** A terminal row is being dragged over this one: drop above it (false) or below it (true). */
  onDragOverRow?: (after: boolean) => void
  /** The terminal `draggedId` was dropped on this row, above it (false) or below it (true). */
  onDropRow?: (draggedId: string, after: boolean) => void
  /** The drag that started on this row is over (dropped anywhere, or cancelled). */
  onDragEndRow?: () => void
  /** Where the drop line shows while a row is dragged over this one. */
  dropMark?: 'before' | 'after' | null
}

/** Below the middle of the row means "drop after it". */
function lowerHalf(e: React.DragEvent<HTMLElement>): boolean {
  const r = e.currentTarget.getBoundingClientRect()
  return e.clientY > r.top + r.height / 2
}

export function TerminalTab({ terminal, index, isActive, onClick, onClose, onUpdate, count, onMove, onDragOverRow, onDropRow, onDragEndRow, dropMark }: Props) {
  const [popoverOpen, setPopoverOpen] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)

  return (
    <div
      ref={rowRef}
      className={`relative flex items-center gap-2 px-3 py-2 cursor-pointer select-none group ${isActive ? 'bg-[#37373d]' : 'hover:bg-[#2a2d2e]'}`}
      style={{ borderLeft: `3px solid ${terminal.color}` }}
      onClick={onClick}
      onContextMenu={e => { e.preventDefault(); setPopoverOpen(true) }}
      // Drag a row up or down the list to reorder terminals (1.65.0). Only a terminal drag counts: a
      // file or text dragged over the sidebar passes by.
      draggable
      data-terminal-row={terminal.id}
      onDragStart={e => {
        // Only a drag of the row itself. React bubbles events up through portals, so text dragged
        // inside the popover (portaled out of this row) would otherwise turn into a terminal drag.
        if (e.target !== e.currentTarget) return
        e.dataTransfer.setData(TERMINAL_DRAG_TYPE, terminal.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={e => {
        // Not over the popover, which React bubbles here from its portal: it is no drop target.
        if (!e.currentTarget.contains(e.target as Node)) { e.stopPropagation(); return }
        if (!isTerminalDrag(e.dataTransfer)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        onDragOverRow?.(lowerHalf(e))
      }}
      onDrop={e => {
        if (!e.currentTarget.contains(e.target as Node)) { e.stopPropagation(); return }
        if (!isTerminalDrag(e.dataTransfer)) return
        e.preventDefault()
        e.stopPropagation()
        const dragged = e.dataTransfer.getData(TERMINAL_DRAG_TYPE)
        if (dragged) onDropRow?.(dragged, lowerHalf(e))
      }}
      onDragEnd={() => onDragEndRow?.()}
    >
      {dropMark && (
        <span
          aria-hidden="true"
          data-drop-mark={dropMark}
          className={`pointer-events-none absolute left-0 right-0 h-0.5 bg-[#22D3EE] ${dropMark === 'before' ? 'top-0' : 'bottom-0'}`}
        />
      )}
      {index < 9 && (
        <span className="text-[#888] text-[10px] w-3 text-center font-mono" title={`Alt+${index + 1}`}>{index + 1}</span>
      )}
      <span className="text-[#9ca3af] text-xs w-4 text-center font-mono">
        {SHELL_ICON[terminal.shellType] ?? '$'}
      </span>
      <span className="flex-1 text-sm truncate" title={index < 9 ? `${terminal.name} — Alt+${index + 1} to switch` : terminal.name}>{terminal.name}</span>
      {/* Always visible, unlike ✎ — a dot you have to hover to find cannot be an
          indicator. It renders nothing when this terminal is not in a repo. */}
      <TerminalGitDot terminalId={terminal.id} cwd={terminal.cwd} />
      <button
        onClick={e => { e.stopPropagation(); setPopoverOpen(true) }}
        className="opacity-0 group-hover:opacity-100 text-[#9ca3af] hover:text-white text-xs px-1"
        aria-label="Edit terminal"
      >✎</button>
      <button
        onClick={e => { e.stopPropagation(); onClose() }}
        className="text-[#9ca3af] hover:text-white text-xs px-1"
        aria-label={`Close ${terminal.name}`}
      >✕</button>
      {popoverOpen && createPortal(
        <TabPopover
          name={terminal.name}
          color={terminal.color}
          fontSize={terminal.fontSize}
          theme={terminal.theme}
          fontFamily={terminal.fontFamily}
          anchorEl={rowRef.current}
          position={onMove && count !== undefined ? { index, count, onMove } : undefined}
          onSave={patch => { onUpdate(patch); setPopoverOpen(false) }}
          onClose={() => setPopoverOpen(false)}
        />,
        document.body
      )}
    </div>
  )
}
