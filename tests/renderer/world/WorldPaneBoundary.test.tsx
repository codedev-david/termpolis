import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorldPaneBoundary } from '../../../src/renderer/src/components/World/WorldPaneBoundary'
import { WORLD_OPEN_SLOW_MS } from '../../../src/renderer/src/components/World/worldChunk'

const props = { root: '', width: 420, overlay: null }

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('WorldPaneBoundary', () => {
  it('contains a render error, focuses its heading, and leaves its sibling usable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = new Error('private render error')
    const BrokenView = (): never => { throw error }
    const onClose = vi.fn()
    const onTerminalClick = vi.fn()
    render(
      <>
        <button onClick={onTerminalClick}>Terminal</button>
        <WorldPaneBoundary {...props} onClose={onClose} load={async () => ({ default: BrokenView })} />
      </>,
    )

    const alert = await screen.findByTestId('world-pane-failed')
    expect(alert.parentElement).toHaveStyle({ width: '420px' })
    expect(alert).toHaveTextContent('Something stopped Lumopolis from loading. Your terminals are fine.')
    expect(alert).not.toHaveTextContent(error.message)
    const heading = within(alert).getByRole('heading', { name: "Lumopolis couldn't open" })
    expect(heading).toHaveFocus()
    // Read once (A11Y M2): the focused heading with its line as its description, and no alert that says it again.
    expect(heading).toHaveAccessibleDescription('Something stopped Lumopolis from loading. Your terminals are fine.')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }))
    expect(onTerminalClick).toHaveBeenCalledOnce()
    fireEvent.click(within(alert).getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('calls the loader again after rejection and renders the view when it succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockResolvedValueOnce({ default: () => <div>World map</div> })
    render(<WorldPaneBoundary {...props} onClose={vi.fn()} load={load} />)

    const alert = await screen.findByTestId('world-pane-failed')
    expect(load).toHaveBeenCalledOnce()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('World map')).toBeVisible()
    expect(screen.queryByTestId('world-pane-failed')).toBeNull()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('Try again gives the focus to the Close of the opening, never to nothing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockReturnValueOnce(new Promise(() => {}))
    render(
      <>
        <button>Terminal</button>
        <WorldPaneBoundary {...props} onClose={vi.fn()} load={load} />
      </>,
    )
    const failed = await screen.findByTestId('world-pane-failed')
    const again = within(failed).getByRole('button', { name: 'Try again' })
    again.focus()
    fireEvent.click(again)
    expect(await screen.findByText('Opening Lumopolis…')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus()
  })

  it('an opening after a failure the focus had left takes no focus', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValueOnce(new Error('down')).mockReturnValue(new Promise(() => {}))
    const { rerender } = render(<><button>Terminal</button><WorldPaneBoundary {...props} onClose={vi.fn()} load={load} /></>)
    await screen.findByTestId('world-pane-failed')
    screen.getByRole('button', { name: 'Terminal' }).focus()
    rerender(<><button>Terminal</button><WorldPaneBoundary {...props} root="/next" onClose={vi.fn()} load={load} /></>)
    expect(await screen.findByText('Opening Lumopolis…')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Terminal' })).toHaveFocus()
  })

  it('tries again by itself when the request or the terminal changes while it shows the error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockResolvedValueOnce({ default: () => <div>World map</div> })
    const { rerender } = render(<WorldPaneBoundary {...props} onClose={vi.fn()} load={load} />)
    await screen.findByTestId('world-pane-failed')
    rerender(<WorldPaneBoundary {...props} request={{ folder: '/other', seq: 1 }} onClose={vi.fn()} load={load} />)
    expect(await screen.findByText('World map')).toBeVisible()
    expect(screen.queryByTestId('world-pane-failed')).toBeNull()

    const broken = vi.fn().mockRejectedValue(new Error('down'))
    const second = render(<WorldPaneBoundary {...props} onClose={vi.fn()} load={broken} />)
    await screen.findAllByTestId('world-pane-failed')
    second.rerender(<WorldPaneBoundary {...props} root="/next" onClose={vi.fn()} load={broken} />)
    await act(async () => {})
    expect(broken).toHaveBeenCalledTimes(2)
    second.rerender(<WorldPaneBoundary {...props} root="/next" width={300} onClose={vi.fn()} load={broken} />)
    await act(async () => {})
    expect(broken).toHaveBeenCalledTimes(2)
  })

  it('calls close while the view is still loading', async () => {
    const onClose = vi.fn()
    await act(async () => {
      render(<WorldPaneBoundary {...props} overlay={{ left: 240 }} onClose={onClose} load={() => new Promise(() => {})} />)
    })
    expect(within(screen.getByTestId('world-view-opening')).getByRole('status')).toHaveTextContent('Opening Lumopolis…')
    expect(screen.getByTestId('world-view-opening')).toHaveStyle({ position: 'absolute', left: '240px' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

type Loaded = { default: () => JSX.Element }

function deferred(): { promise: Promise<Loaded>; resolve: (v: Loaded) => void; reject: (e: unknown) => void } {
  let resolve!: (v: Loaded) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<Loaded>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

const never = (): Promise<Loaded> => new Promise(() => {})
const flush = (): Promise<void> => act(async () => {})
const pass = (ms: number): Promise<void> => act(async () => { vi.advanceTimersByTime(ms) })

const SLOW_HEADING = 'Lumopolis is taking longer than usual to open'
const SLOW_LINE = 'It may be stuck. Try again starts it over. Your terminals keep working.'

/** A world that counts its mounts. */
function countingWorld(label: string): { module: Loaded; mounts: () => number } {
  let mounts = 0
  const World = (): JSX.Element => {
    useEffect(() => { mounts++ }, [])
    return <div>{label}</div>
  }
  return { module: { default: World }, mounts: () => mounts }
}

/** Every data-testid ever added under `root`, in order, so a state that showed for one frame is still seen. */
function watchAdded(root: HTMLElement): string[] {
  const seen: string[] = []
  new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach((n) => {
        if (!(n instanceof HTMLElement)) return
        for (const el of [n, ...n.querySelectorAll('[data-testid]')]) {
          const id = el.getAttribute('data-testid')
          if (id) seen.push(id)
        }
      })
    }
  }).observe(root, { childList: true, subtree: true })
  return seen
}

async function renderPane(load: () => Promise<Loaded>): Promise<ReturnType<typeof render> & { onClose: () => void }> {
  const onClose = vi.fn()
  let utils!: ReturnType<typeof render>
  await act(async () => {
    utils = render(
      <>
        <button>Terminal</button>
        <WorldPaneBoundary {...props} onClose={onClose} load={load} />
      </>,
    )
  })
  return { ...utils, onClose }
}

describe('WorldPaneBoundary: a load that hangs', () => {
  const useClock = (): void => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) }

  it('says the load is slow once the wait is over, offers Try again and Close, and logs the wait once', async () => {
    useClock()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const load = vi.fn(never)
    const { onClose } = await renderPane(load)

    await pass(WORLD_OPEN_SLOW_MS - 1)
    expect(screen.getByText('Opening Lumopolis…')).toBeVisible()
    expect(screen.queryByTestId('world-pane-slow')).toBeNull()
    expect(warn).not.toHaveBeenCalled()

    await pass(1)
    const slow = screen.getByTestId('world-pane-slow')
    expect(slow.parentElement).toHaveStyle({ width: '420px' })
    expect(within(slow).getByRole('heading', { name: SLOW_HEADING })).toHaveAccessibleDescription(SLOW_LINE)
    expect(slow).toHaveTextContent(SLOW_LINE)
    expect(screen.queryByText('Opening Lumopolis…')).toBeNull()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]).toHaveLength(1)
    expect(warn.mock.calls[0][0]).toMatch(/^\[lumopolis\] still opening after 10000 ms; world chunk: .*; document (loading|interactive|complete)$/)

    fireEvent.click(within(slow).getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
    await pass(60_000)
    expect(warn).toHaveBeenCalledOnce()
    expect(load).toHaveBeenCalledOnce()
  })

  it("the log line carries the loader's record of what it asked for, read at the wait's end", async () => {
    useClock()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const at = performance.now()
    const asked = vi.fn(() => [{ n: 0, at, held: false }])
    await renderPane(Object.assign(vi.fn(never), { asked }))
    await pass(WORLD_OPEN_SLOW_MS - 1)
    expect(asked).not.toHaveBeenCalled()
    await pass(1)
    expect(warn.mock.calls[0][0]).toMatch(/; world chunk: attempt 0 \(lumopolis-world\.js\) asked 10000 ms ago, not settled; document /)
  })

  it('Try again starts a fresh load and a new wait, and the world opens when that load arrives', async () => {
    useClock()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const retry = deferred()
    const world = countingWorld('World map')
    const load = vi.fn<() => Promise<Loaded>>().mockImplementationOnce(never).mockReturnValueOnce(retry.promise)
    await renderPane(load)
    await pass(WORLD_OPEN_SLOW_MS)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await flush()
    expect(load).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Opening Lumopolis…')).toBeVisible()
    expect(screen.queryByTestId('world-pane-slow')).toBeNull()
    await pass(WORLD_OPEN_SLOW_MS - 1)
    expect(screen.queryByTestId('world-pane-slow')).toBeNull()

    retry.resolve(world.module)
    await flush()
    expect(screen.getByText('World map')).toBeVisible()
    expect(world.mounts()).toBe(1)
    await pass(WORLD_OPEN_SLOW_MS * 3)
    expect(screen.queryByTestId('world-pane-slow')).toBeNull()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('a retry that hangs as well says so again after a full new wait', async () => {
    useClock()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const load = vi.fn(never)
    await renderPane(load)
    await pass(WORLD_OPEN_SLOW_MS + 5_000)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await pass(WORLD_OPEN_SLOW_MS - 1)
    expect(screen.queryByTestId('world-pane-slow')).toBeNull()
    await pass(1)
    expect(screen.getByTestId('world-pane-slow')).toBeVisible()
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[1][0]).toMatch(/^\[lumopolis\] still opening after 10000 ms;/)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('the abandoned load arriving after Try again opens the world once, with no flash, and the retry arriving later changes nothing', async () => {
    useClock()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = deferred()
    const retry = deferred()
    const world = countingWorld('World map')
    const other = countingWorld('Other map')
    const load = vi.fn<() => Promise<Loaded>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
    const { container } = await renderPane(load)
    await pass(WORLD_OPEN_SLOW_MS)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await flush()
    const added = watchAdded(container)

    first.resolve(world.module)
    await flush()
    expect(screen.getByText('World map')).toBeVisible()
    expect(screen.queryByText('Opening Lumopolis…')).toBeNull()
    expect(world.mounts()).toBe(1)

    retry.resolve(other.module)
    await flush()
    await pass(WORLD_OPEN_SLOW_MS * 3)
    expect(screen.getByText('World map')).toBeVisible()
    expect(screen.queryByText('Other map')).toBeNull()
    expect(world.mounts()).toBe(1)
    expect(other.mounts()).toBe(0)
    expect(added).not.toContain('world-pane-slow')
    expect(added).not.toContain('world-pane-failed')
    expect(error).not.toHaveBeenCalled()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('the abandoned load failing after Try again is ignored: the retry still opens the world', async () => {
    useClock()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = deferred()
    const retry = deferred()
    const world = countingWorld('World map')
    const load = vi.fn<() => Promise<Loaded>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
    const { container } = await renderPane(load)
    await pass(WORLD_OPEN_SLOW_MS)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await flush()
    const added = watchAdded(container)

    first.reject(new Error('late failure'))
    await flush()
    expect(screen.getByText('Opening Lumopolis…')).toBeVisible()
    retry.resolve(world.module)
    await flush()
    expect(screen.getByText('World map')).toBeVisible()
    expect(world.mounts()).toBe(1)
    expect(added).not.toContain('world-pane-failed')
    expect(error).not.toHaveBeenCalled()
  })

  it('the retry failing shows the failure; the abandoned load arriving then changes nothing until Try again, which opens it at once', async () => {
    useClock()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = deferred()
    const world = countingWorld('World map')
    const load = vi.fn<() => Promise<Loaded>>()
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockImplementation(never)
    await renderPane(load)
    await pass(WORLD_OPEN_SLOW_MS)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await flush()
    expect(screen.getByTestId('world-pane-failed')).toBeVisible()

    first.resolve(world.module)
    await flush()
    expect(screen.getByTestId('world-pane-failed')).toBeVisible()
    expect(world.mounts()).toBe(0)

    fireEvent.click(within(screen.getByTestId('world-pane-failed')).getByRole('button', { name: 'Try again' }))
    await flush()
    expect(screen.getByText('World map')).toBeVisible()
    expect(world.mounts()).toBe(1)
  })

  it('a world that opens before the wait is over never says it is slow', async () => {
    useClock()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const first = deferred()
    await renderPane(vi.fn(() => first.promise))
    await pass(WORLD_OPEN_SLOW_MS - 1)
    first.resolve(countingWorld('World map').module)
    await flush()
    await pass(WORLD_OPEN_SLOW_MS * 3)
    expect(screen.getByText('World map')).toBeVisible()
    expect(screen.queryByTestId('world-pane-slow')).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it('a load that failed is not called slow when the wait runs out', async () => {
    useClock()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await renderPane(vi.fn().mockRejectedValueOnce(new Error('down')))
    await flush()
    await pass(WORLD_OPEN_SLOW_MS * 2)
    expect(screen.getByTestId('world-pane-failed')).toBeVisible()
    expect(screen.queryByTestId('world-pane-slow')).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it('after a failure, Try again starts a new wait', async () => {
    useClock()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await renderPane(vi.fn<() => Promise<Loaded>>().mockRejectedValueOnce(new Error('down')).mockImplementation(never))
    await pass(WORLD_OPEN_SLOW_MS - 1)
    fireEvent.click(within(screen.getByTestId('world-pane-failed')).getByRole('button', { name: 'Try again' }))
    await pass(WORLD_OPEN_SLOW_MS - 1)
    expect(screen.queryByTestId('world-pane-slow')).toBeNull()
    await pass(1)
    expect(screen.getByTestId('world-pane-slow')).toBeVisible()
  })

  it('a pane closed while waiting never logs or changes after it is gone', async () => {
    useClock()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { unmount } = await renderPane(vi.fn(never))
    unmount()
    await pass(WORLD_OPEN_SLOW_MS * 2)
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  describe('focus', () => {
    it('the slow heading takes the focus from the pane, and is read once', async () => {
      useClock()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await renderPane(vi.fn(never))
      within(screen.getByTestId('world-view-opening')).getByRole('button', { name: 'Close' }).focus()
      await pass(WORLD_OPEN_SLOW_MS)
      expect(screen.getByRole('heading', { name: SLOW_HEADING })).toHaveFocus()
      // The focused heading is read with its line; a status saying it as well would read it twice (A11Y M2).
      expect(screen.getByTestId('world-pane-status')).toHaveTextContent(/^$/)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('the slow heading takes the focus when nothing has it', async () => {
      useClock()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await renderPane(vi.fn(never))
      ;(document.activeElement as HTMLElement | null)?.blur()
      expect(document.activeElement).toBe(document.body)
      await pass(WORLD_OPEN_SLOW_MS)
      expect(screen.getByRole('heading', { name: SLOW_HEADING })).toHaveFocus()
      expect(screen.getByTestId('world-pane-status')).toHaveTextContent(/^$/)
    })

    it('with the focus in a terminal, the focus stays there and the status says it', async () => {
      useClock()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await renderPane(vi.fn(never))
      const terminal = screen.getByRole('button', { name: 'Terminal' })
      terminal.focus()
      await pass(WORLD_OPEN_SLOW_MS)
      expect(terminal).toHaveFocus()
      expect(screen.getByTestId('world-pane-status')).toHaveTextContent(`${SLOW_HEADING}. ${SLOW_LINE}`)
    })

    it('the status is in the page, empty, from the first render, and the same node gets the text when the pane turns slow', async () => {
      useClock()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const load = vi.fn(never)
      await renderPane(load)
      const terminal = screen.getByRole('button', { name: 'Terminal' })
      terminal.focus()
      const status = screen.getByTestId('world-pane-status')
      expect(status).toHaveAttribute('role', 'status')
      expect(status).toHaveTextContent(/^$/)
      expect(status.closest('[data-testid="world-view-opening"]')).toBeNull()
      await pass(WORLD_OPEN_SLOW_MS - 1)
      expect(screen.getByTestId('world-pane-status')).toBe(status)
      expect(status).toHaveTextContent(/^$/)
      await pass(1)
      expect(screen.getByTestId('world-pane-slow')).toBeVisible()
      expect(screen.getByTestId('world-pane-status')).toBe(status)
      expect(status).toBeInTheDocument()
      expect(status).toHaveTextContent(`${SLOW_HEADING}. ${SLOW_LINE}`)

      // Try again leaves it in the page, empty, for the next wait.
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await flush()
      expect(screen.getByTestId('world-pane-status')).toHaveTextContent(/^$/)
    })

    it('the status goes when the world opens', async () => {
      useClock()
      const arrive = deferred()
      await renderPane(() => arrive.promise)
      expect(screen.getByTestId('world-pane-status')).toBeInTheDocument()
      arrive.resolve(countingWorld('World map').module)
      await flush()
      expect(screen.getByText('World map')).toBeVisible()
      expect(screen.queryByTestId('world-pane-status')).toBeNull()
    })

    it("Try again from the slow pane gives the focus to the opening's Close", async () => {
      useClock()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await renderPane(vi.fn(never))
      await pass(WORLD_OPEN_SLOW_MS)
      const again = screen.getByRole('button', { name: 'Try again' })
      again.focus()
      fireEvent.click(again)
      await flush()
      expect(within(screen.getByTestId('world-view-opening')).getByRole('button', { name: 'Close' })).toHaveFocus()
    })

    it('Try again clicked with the focus elsewhere leaves the focus where it is', async () => {
      useClock()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await renderPane(vi.fn(never))
      const terminal = screen.getByRole('button', { name: 'Terminal' })
      terminal.focus()
      await pass(WORLD_OPEN_SLOW_MS)
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await flush()
      expect(screen.getByText('Opening Lumopolis…')).toBeVisible()
      expect(terminal).toHaveFocus()
    })
  })
})
