interface Disposable { dispose: () => void }

/** The parts of an xterm terminal this needs. */
interface SelectableTerminal {
  hasSelection: () => boolean
  clearSelection: () => void
  onSelectionChange: (listener: () => void) => Disposable
  onResize: (listener: () => void) => Disposable
}

/**
 * Takes away a selection nobody made. A plain click leaves xterm (5.5) a selection start with no length, and once the
 * terminal is narrower than the column of the click it reads that as a selection running onto the next row. A selection
 * the user makes is always announced; this one never is, which is how the two are told apart.
 */
export function dropFalseSelections(term: SelectableTerminal): Disposable {
  let made = false
  const changes = term.onSelectionChange(() => { made = term.hasSelection() })
  const resizes = term.onResize(() => { if (!made && term.hasSelection()) term.clearSelection() })
  return { dispose: () => { changes.dispose(); resizes.dispose() } }
}
