// @vitest-environment jsdom
// HOLD-C R8: the card a Windows launch shows when its shell was not ready within main's cap, in the lead's signed-off copy
// (2026-11-30). It is announced as a status, never takes the focus, and hands a focus it held back to the terminal.
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LaunchStallCard } from '../../src/renderer/src/components/TerminalPane/LaunchStallCard'
import { dismissLaunch, untilBaseline, useLaunchStalls } from '../../src/renderer/src/lib/launchStall'

const flush = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }) }

/** A pane with the terminal's own input, as TerminalPane draws it, and the card for it. */
function Pane({ id = 't1' }: { id?: string }) {
  return (
    <div data-terminal-id={id}>
      <textarea aria-label="terminal input" />
      <LaunchStallCard terminalId={id} />
    </div>
  )
}

async function hold(id: string, ask: (id: string) => unknown, agent = 'Claude Code'): Promise<{ result: () => boolean | null }> {
  let result: boolean | null = null
  void untilBaseline(id, agent, ask, undefined, 0).then((r) => { result = r })
  await flush()
  return { result: () => result }
}

afterEach(() => {
  cleanup()
  for (const id of Object.keys(useLaunchStalls.getState().stalls)) dismissLaunch(id)
  useLaunchStalls.setState({ stalls: {} })
})

describe('LaunchStallCard', () => {
  it('draws nothing while no launch is held in its terminal, nor for another terminal\'s', async () => {
    const { container } = render(<Pane />)
    expect(container.querySelector('[data-testid="launch-stall"]')).toBeNull()
    await hold('t2', () => Promise.resolve({ success: true, data: 'timeout' }))
    expect(container.querySelector('[data-testid="launch-stall"]')).toBeNull()
  })

  it('says the agent didn\'t start in the signed-off copy, as a status, without taking the focus', async () => {
    render(<Pane />)
    const input = screen.getByLabelText('terminal input')
    input.focus()
    await hold('t1', () => Promise.resolve({ success: true, data: 'timeout' }), 'OpenAI Codex')
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('OpenAI Codex didn\'t start')
    expect(status).toHaveTextContent('This terminal\'s shell wasn\'t ready in time, so Termpolis didn\'t type anything into it.')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeEnabled()
    expect(screen.queryByTestId('launch-stall-waiting')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('Try again disables itself and shows "Waiting for the shell…" while main is asked; a second timeout enables it again', async () => {
    const answers: Array<(v: unknown) => void> = []
    const ask = vi.fn(() => new Promise((r) => { answers.push(r) }))
    render(<Pane />)
    const held = await hold('t1', ask)
    answers[0]({ success: true, data: 'timeout' })
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await flush()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled()
    expect(screen.getByTestId('launch-stall-waiting')).toHaveTextContent('Waiting for the shell…')
    expect(ask).toHaveBeenCalledTimes(2)
    answers[1]({ success: true, data: 'timeout' })
    await flush()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.queryByTestId('launch-stall-waiting')).toBeNull()
    expect(held.result()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await flush()
    answers[2]({ success: true, data: 'ready' })
    await flush()
    expect(held.result()).toBe(true)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('Dismiss ends the launch and takes the card away, handing the focus it held back to the terminal', async () => {
    render(<Pane />)
    const held = await hold('t1', () => Promise.resolve({ success: true, data: 'timeout' }))
    const dismiss = screen.getByRole('button', { name: 'Dismiss' })
    dismiss.focus()
    fireEvent.click(dismiss)
    await flush()
    expect(held.result()).toBe(false)
    expect(screen.queryByTestId('launch-stall')).toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText('terminal input'))
  })

  it('leaves a focus elsewhere where it is when the card goes', async () => {
    render(<><Pane /><input aria-label="elsewhere" /></>)
    await hold('t1', () => Promise.resolve({ success: true, data: 'timeout' }))
    const elsewhere = screen.getByLabelText('elsewhere')
    elsewhere.focus()
    await act(async () => { dismissLaunch('t1') })
    await flush()
    expect(screen.queryByTestId('launch-stall')).toBeNull()
    expect(document.activeElement).toBe(elsewhere)
  })

  it('hands the focus back to the terminal when nothing had it (the body)', async () => {
    render(<Pane />)
    await hold('t1', () => Promise.resolve({ success: true, data: 'timeout' }))
    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(document.activeElement).toBe(document.body)
    await act(async () => { dismissLaunch('t1') })
    await flush()
    expect(document.activeElement).toBe(screen.getByLabelText('terminal input'))
  })

  it('hands the focus back to the terminal when the document reports no focused element at all', async () => {
    render(<Pane />)
    await hold('t1', () => Promise.resolve({ success: true, data: 'timeout' }))
    const input = screen.getByLabelText('terminal input') as HTMLTextAreaElement
    const focus = vi.spyOn(input, 'focus')
    const spy = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(null)
    try {
      await act(async () => { dismissLaunch('t1') })
      await flush()
    } finally {
      spy.mockRestore()
    }
    expect(focus).toHaveBeenCalled()
  })

  it('while a launch still waits by itself, says the agent is starting, with only Cancel, which ends the launch', async () => {
    render(<Pane />)
    let result: boolean | null = null
    void untilBaseline('t1', 'Claude Code', () => Promise.resolve({ success: true, data: 'timeout' })).then((r) => { result = r })
    await flush()
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Starting Claude Code…')
    expect(status).toHaveTextContent('This terminal\'s shell is slow to get ready, so Termpolis is waiting before it types the command.')
    expect(screen.getByTestId('launch-stall-waiting')).toHaveTextContent('Waiting for the shell…')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await flush()
    expect(result).toBe(false)
    expect(screen.queryByTestId('launch-stall')).toBeNull()
  })
})
