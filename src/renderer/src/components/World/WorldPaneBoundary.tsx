import { Component, createRef, type ComponentProps } from 'react'
import type { WorldView } from './WorldView'
import {
  WORLD_OPENING_BACKGROUND, WorldPaneOpening, worldPaneStyle, type WorldPaneOverlay,
} from './worldPane'
import { WORLD_OPEN_SLOW_MS, worldOpenEvidence, type WorldLoader } from './worldChunk'

type Loaded = { default: typeof WorldView }

type Props = ComponentProps<typeof WorldView> & {
  load: (() => Promise<Loaded>) & { asked?: WorldLoader['asked'] }
  width: number
  overlay: WorldPaneOverlay | null
}

interface State {
  failed: boolean
  /** The load has run past WORLD_OPEN_SLOW_MS (OF-3): the pane says so and offers Try again. */
  slow: boolean
  /** The slow heading takes the focus: the focus was in the opening, or nowhere. Otherwise the status says it. */
  slowFocus: boolean
  /** The world's pane, once a load arrives. Not a lazy() in a <Suspense>: that one never shows on a page that keeps updating (lazyPanel). */
  View: typeof WorldView | null
  /** The focus was in the failure when the pane started over: the opening's Close takes it, so it is not lost. */
  refocus: boolean
}

const SLOW_HEADING = 'Lumopolis is taking longer than usual to open'
const SLOW_LINE = 'It may be stuck. Try again starts it over. Your terminals keep working.'

export class WorldPaneBoundary extends Component<Props, State> {
  /** The first load to arrive, from any attempt: every attempt opens that one (OF-3). */
  private loaded: typeof WorldView | null = null
  private attempts = 0
  private wait: ReturnType<typeof setTimeout> | undefined
  private panel = createRef<HTMLDivElement>()
  state: State = { failed: false, slow: false, slowFocus: false, View: null, refocus: false }

  // React logs the caught error to console.error when it commits this fallback.
  static getDerivedStateFromError(): Pick<State, 'failed'> {
    return { failed: true }
  }

  componentDidMount(): void {
    this.startWait()
    this.attempt()
  }

  componentDidUpdate(prev: Props): void {
    if (!this.state.failed) return
    // A load that failed is not slow.
    this.stopWait()
    // A pane stuck on "couldn't open" tries again when another world or terminal is asked for.
    if (prev.request !== this.props.request || prev.root !== this.props.root) this.retry()
  }

  componentWillUnmount(): void {
    this.stopWait()
  }

  /** The pane opens with the first load of any attempt to arrive, and fails only when the latest attempt's own load does. */
  private attempt(): void {
    const n = ++this.attempts
    this.props.load().then(this.won, (error: unknown) => {
      if (n !== this.attempts || this.loaded) return
      console.error('[lumopolis] could not be loaded:', error)
      this.setState({ failed: true })
    })
  }

  private won = (loaded: Loaded): void => {
    this.loaded ??= loaded.default
    // A pane that shows it could not open stays so until Try again.
    if (this.state.failed) return
    this.stopWait()
    this.setState({ View: this.loaded })
  }

  private startWait(): void {
    this.stopWait()
    const started = performance.now()
    this.wait = setTimeout(() => {
      this.wait = undefined
      const now = performance.now()
      console.warn(worldOpenEvidence(now - started, this.props.load.asked?.() ?? [], now))
      const focused = document.activeElement
      const slowFocus = !focused || focused === document.body || focused.closest('[data-testid="world-view-opening"]') !== null
      this.setState({ slow: true, slowFocus })
    }, WORLD_OPEN_SLOW_MS)
  }

  private stopWait = (): void => {
    clearTimeout(this.wait)
    this.wait = undefined
  }

  private retry = (): void => {
    const refocus = this.panel.current?.contains(document.activeElement) === true
    this.setState({ failed: false, slow: false, View: this.loaded, refocus })
    if (this.loaded) return
    this.startWait()
    this.attempt()
  }

  private focusHeading = (heading: HTMLHeadingElement | null): void => {
    heading?.focus()
  }

  private buttons(onClose: () => void): JSX.Element {
    return (
      <div className="flex gap-3">
        <button type="button" className="rounded bg-[#0078d4] px-3 py-1.5 text-xs text-white hover:bg-[#106ebe]" onClick={this.retry}>Try again</button>
        <button type="button" className="rounded bg-[#3c3c3c] px-3 py-1.5 text-xs hover:bg-[#4c4c4c]" onClick={onClose}>Close</button>
      </div>
    )
  }

  render(): JSX.Element {
    const { load: _load, ...viewProps } = this.props
    const { width, overlay, onClose } = viewProps
    const { failed, slow, slowFocus, View, refocus } = this.state
    if (failed) {
      // The heading takes the focus and is read with the line under it (A11Y M2): no alert as well, which a screen
      // reader would read a second time.
      return (
        <div style={worldPaneStyle(WORLD_OPENING_BACKGROUND, width, overlay)}>
          <div ref={this.panel} data-testid="world-pane-failed" className="m-auto flex flex-col items-center gap-3 p-4 text-center">
            <h2 tabIndex={-1} ref={this.focusHeading} aria-describedby="world-pane-failed-text" className="text-lg font-semibold">
              Lumopolis couldn't open
            </h2>
            <p id="world-pane-failed-text" className="text-sm text-[#9ca3af]">Something stopped Lumopolis from loading. Your terminals are fine.</p>
            {this.buttons(onClose)}
          </div>
        </div>
      )
    }

    // Slow swaps only the panel: the pending load goes on, and still opens the world if it arrives first.
    const panel = slow
      ? (
        <div style={worldPaneStyle(WORLD_OPENING_BACKGROUND, width, overlay)}>
          <div ref={this.panel} data-testid="world-pane-slow" className="m-auto flex flex-col items-center gap-3 p-4 text-center">
            <h2 tabIndex={-1} ref={slowFocus ? this.focusHeading : undefined} aria-describedby="world-pane-slow-text" className="text-lg font-semibold">
              {SLOW_HEADING}
            </h2>
            <p id="world-pane-slow-text" className="text-sm text-[#9ca3af]">{SLOW_LINE}</p>
            {this.buttons(onClose)}
          </div>
        </div>
      )
      : <WorldPaneOpening width={width} overlay={overlay} onClose={onClose} takeFocus={refocus} />
    // The status is there, empty, from the pane's first render, and stays as the opening gives way to the slow
    // panel, so a screen reader hears the text that fills it when the heading did not take the focus (a region
    // inserted with its text may go unheard). It goes with the fallback when the world opens.
    const fallback = (
      <>
        <div role="status" data-testid="world-pane-status" className="sr-only">
          {slow && !slowFocus ? `${SLOW_HEADING}. ${SLOW_LINE}` : ''}
        </div>
        {panel}
      </>
    )
    return View ? <View {...viewProps} /> : fallback
  }
}
