/**
 * Click handler for the terminal's web links (xterm's WebLinksAddon).
 *
 * The addon's own default calls `window.open()`, which the main process denies
 * (`setWindowOpenHandler`), so a clicked link did nothing. This hands the address to
 * the main process instead, which opens http(s) addresses only in the default browser.
 * Like VS Code and Windows Terminal, only Ctrl+click (Cmd+click on a Mac) opens one: a
 * plain click is how text is selected, and in a full-screen agent it belongs to the app.
 */
export function openTerminalLink(event: MouseEvent, uri: string): void {
  if (!event.ctrlKey && !event.metaKey) return
  void Promise.resolve(window.termpolis.openExternal(uri)).catch(() => { /* no browser to hand it to */ })
}
