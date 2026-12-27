import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Component, useEffect, useLayoutEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { lazyPanel } from '../../src/renderer/src/lib/lazyPanel'
import { WorldPaneBoundary } from '../../src/renderer/src/components/World/WorldPaneBoundary'

// React puts what a <Suspense> waited for on screen at its lowest priority, and that one has no time limit: a page that
// keeps updating (terminals at work) starts it over each time, and the map stayed on "Opening Lumopolis…" for as long as
// the terminals were busy, its code loaded all along (found by e2e "Everything taken away", on all three systems).

const env = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
let was: boolean | undefined
let root: Root
let box: HTMLDivElement
beforeEach(() => {
  was = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = false
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(() => {
  root.unmount()
  box.remove()
  env.IS_REACT_ACT_ENVIRONMENT = was
  vi.restoreAllMocks()
})

const busy = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); }
const Slow = (): JSX.Element => { busy(4); return <i /> }
/** Takes longer to draw than the page goes between two updates. */
const Big = (): JSX.Element => <div data-testid="big">{Array.from({ length: 25 }, (_, i) => <Slow key={i} />)}</div>
/** The rest of the page, never at rest. */
function Busy(): JSX.Element {
  const [n, setN] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setN((v) => v + 1), 15)
    return () => clearInterval(t)
  }, [])
  return <b data-testid="ticks">{n}</b>
}
class Catch extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error): { error: Error } { return { error } }
  render(): ReactNode { return this.state.error ? <p data-testid="caught">{this.state.error.message}</p> : this.props.children }
}
const shown = (id: string): Element | null => box.querySelector(`[data-testid="${id}"]`)

describe('what is loaded when first opened, on a page that never rests', () => {
  it('a panel shows', async () => {
    const Panel = lazyPanel(() => Promise.resolve({ default: Big }))
    root.render(<><Busy /><Panel /></>)
    await vi.waitFor(() => expect(shown('big')).not.toBeNull(), { timeout: 2_000 })
  })

  it('the map shows', async () => {
    const load = (() => Promise.resolve({ default: Big })) as unknown as ComponentProps<typeof WorldPaneBoundary>['load']
    const props = { load, root: '/p', width: 400, overlay: null, onClose: () => {} } as unknown as ComponentProps<typeof WorldPaneBoundary>
    root.render(<><Busy /><WorldPaneBoundary {...props} /></>)
    await vi.waitFor(() => expect(shown('big')).not.toBeNull(), { timeout: 2_000 })
  })
})

describe('lazyPanel', () => {
  it('shows what stands in for it until it is there, and what is beside it all along', async () => {
    let arrive!: (m: { default: () => JSX.Element }) => void
    const Panel = lazyPanel(() => new Promise<{ default: () => JSX.Element }>((r) => { arrive = r }), <p data-testid="wait" />)
    root.render(<><u data-testid="beside" /><Panel /></>)
    await vi.waitFor(() => expect(shown('wait')).not.toBeNull())
    expect(shown('beside')).not.toBeNull()
    arrive({ default: () => <p data-testid="there" /> })
    await vi.waitFor(() => expect(shown('there')).not.toBeNull())
    expect(shown('wait')).toBeNull()
  })

  it('is loaded once, and is there at once the next time', async () => {
    const load = vi.fn(() => Promise.resolve({ default: ({ say }: { say: string }) => <p data-testid="there">{say}</p> }))
    const Panel = lazyPanel(load, <p data-testid="wait" />)
    root.render(<><Panel say="a" /><Panel say="b" /></>)
    await vi.waitFor(() => expect(box.textContent).toBe('ab'))
    const seen: boolean[] = []
    const Again = (): JSX.Element => { useEffect(() => { seen.push(shown('wait') !== null) }, []); return <Panel say="c" /> }
    root.render(<Again />)
    await vi.waitFor(() => expect(box.textContent).toBe('c'))
    expect(seen).toEqual([false])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('closed before it is there: nothing comes of it', async () => {
    let arrive!: (m: { default: () => JSX.Element }) => void
    let fail!: (e: Error) => void
    const A = lazyPanel(() => new Promise<{ default: () => JSX.Element }>((r) => { arrive = r }))
    const B = lazyPanel(() => new Promise<{ default: () => JSX.Element }>((_, r) => { fail = r }))
    root.render(<><A /><B /><p data-testid="open" /></>)
    await vi.waitFor(() => expect(shown('open')).not.toBeNull())
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'))
    root.render(<p data-testid="closed" />)
    await vi.waitFor(() => expect(shown('closed')).not.toBeNull())
    arrive({ default: () => <p data-testid="there" /> })
    fail(new Error('late'))
    await new Promise((r) => setTimeout(r, 30))
    expect(shown('there')).toBeNull()
    expect(shown('closed')).not.toBeNull()
  })

  it('one whose code comes just as it is drawn again shows, and does not stay on what stands in for it', async () => {
    let come!: (m: { default: () => JSX.Element }) => void
    const Panel = lazyPanel(() => new Promise<{ default: () => JSX.Element }>((r) => { come = r }), <p data-testid="wait" />)
    root.render(<Panel />)
    await vi.waitFor(() => expect(come).toBeTypeOf('function'))
    root.render(null)
    await vi.waitFor(() => expect(box.innerHTML).toBe(''))
    const Now = (): null => { useLayoutEffect(() => { busy(20); come({ default: () => <i data-testid="in" /> }) }, []); return null }
    root.render(<><Panel /><Now /></>)
    await vi.waitFor(() => expect(box.querySelector('[data-testid="in"]')).not.toBeNull())
  })

  it('one that cannot be loaded goes to the error boundary around it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const Panel = lazyPanel(() => Promise.reject(new Error('no such file')))
    root.render(<><p data-testid="page" /><Catch><Panel /></Catch></>)
    await vi.waitFor(() => expect(shown('caught')?.textContent).toBe('no such file'))
    expect(shown('page')).not.toBeNull()
  })
})
