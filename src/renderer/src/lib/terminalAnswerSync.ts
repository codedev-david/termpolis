// TERMQUERY: what main's models answer a terminal's queries with, kept in step with the store. The models live with the
// ptys (pty host, answer host), not in a pane, so a terminal no pane shows is answered too; the colours it reports are
// its own theme's, and a mouse-mode query follows the app's setting, as the pane's own handling of them does.
//
// Sent on change only: a palette sent again would undo a colour the program set for itself (OSC 4/10/11/12).
import { useTerminalStore } from '../store/terminalStore'
import { getTheme } from '../themes/terminalThemes'
import { resolvePalette, type AnswerPalette } from '../../../shared/terminalQueries'

export interface TerminalAnswerSyncApi {
  setTerminalAnswerPalette(id: string, palette: AnswerPalette | null): void
  setTerminalAnswerAppMouse(allow: boolean): void
}

interface Slice {
  terminals: ReadonlyArray<{ id: string; theme: string }>
  allowAppMouseControl: boolean
}

/** Starts sending; returns the stop. */
export function syncTerminalAnswers(
  api: TerminalAnswerSyncApi | undefined = (window as unknown as { termpolis?: TerminalAnswerSyncApi }).termpolis,
  store: { getState(): Slice; subscribe(cb: (s: Slice) => void): () => void } = useTerminalStore,
): () => void {
  if (!api || typeof api.setTerminalAnswerPalette !== 'function' || typeof api.setTerminalAnswerAppMouse !== 'function') return () => {}
  const sent = new Map<string, string>()
  let appMouse: boolean | null = null
  const apply = (s: Slice): void => {
    const seen = new Set<string>()
    for (const t of s.terminals) {
      seen.add(t.id)
      if (sent.get(t.id) === t.theme) continue
      sent.set(t.id, t.theme)
      api.setTerminalAnswerPalette(t.id, resolvePalette(getTheme(t.theme)))
    }
    for (const id of [...sent.keys()]) {
      if (seen.has(id)) continue
      sent.delete(id)
      api.setTerminalAnswerPalette(id, null)
    }
    if (s.allowAppMouseControl !== appMouse) {
      appMouse = s.allowAppMouseControl
      api.setTerminalAnswerAppMouse(appMouse)
    }
  }
  apply(store.getState())
  return store.subscribe(apply)
}
