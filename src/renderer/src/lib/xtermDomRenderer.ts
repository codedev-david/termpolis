import type { Terminal } from '@xterm/xterm'

// @xterm/addon-webgl 0.19 is built for xterm 6. Its dispose puts xterm's DOM renderer back only after reading
// `_core._store._isDisposed`, and xterm 5.5 has no `_store`: the read throws, so the DOM renderer never comes back and
// the pane stays on the disposed GPU renderer, drawing nothing. Every pane that gives its context back or loses it went
// blank until it took a new one. This does the addon's last step itself.

interface RenderInternals {
  _core?: {
    _isDisposed?: boolean
    _createRenderer?: () => unknown
    _renderService?: {
      _renderer?: { value?: unknown }
      setRenderer: (renderer: unknown) => void
      handleResize: (cols: number, rows: number) => void
    }
  }
}

/**
 * Put xterm's DOM renderer back after a WebGL addon was disposed, when the addon left `gpu` (its own renderer, taken
 * before the dispose) in place. Does nothing when the addon did it itself, when the terminal is gone, or when the
 * internals are not there to read.
 */
export function restoreDomRenderer(term: Terminal, gpu: unknown): void {
  const core = (term as unknown as RenderInternals)._core
  const service = core?._renderService
  if (!gpu || !core || !service || core._isDisposed || !core._createRenderer) return
  if (service._renderer?.value !== gpu) return
  service.setRenderer(core._createRenderer())
  service.handleResize(term.cols, term.rows)
}
