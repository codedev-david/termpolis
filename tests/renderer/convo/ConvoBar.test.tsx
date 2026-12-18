import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ConvoBar, WAKE_LIGHT_LABEL } from '../../../src/renderer/src/components/World/ConvoBar'
import { CONVO_LABELS, CONVO_PHASES } from '../../../src/renderer/src/lib/convo/convoMachine'

describe('ConvoBar', () => {
  it('shows nothing when idle, no light and no notice', () => {
    const { container } = render(<ConvoBar phase="idle" notice={null} wakeListening={false} onStop={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })
  it.each(CONVO_PHASES.filter((p) => p !== 'idle'))('says which state it is in: %s', (phase) => {
    render(<ConvoBar phase={phase} notice={null} wakeListening={false} onStop={vi.fn()} />)
    expect(screen.getByTestId('convo-state')).toHaveAttribute('data-phase', phase)
    expect(screen.getByTestId('convo-state')).toHaveTextContent(CONVO_LABELS[phase])
    expect(screen.getByTestId('convo-status')).toHaveTextContent(CONVO_LABELS[phase])
  })
  it('has a Stop button that is the hard off switch', () => {
    const onStop = vi.fn()
    render(<ConvoBar phase="speaking" notice={null} wakeListening={false} onStop={onStop} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop the conversation' }))
    expect(onStop).toHaveBeenCalledTimes(1)
  })
  it('shows the Listening for Hey Lumo light only while the wake microphone is open and no conversation runs', () => {
    const { rerender } = render(<ConvoBar phase="idle" notice={null} wakeListening onStop={vi.fn()} />)
    expect(screen.getByTestId('wake-light')).toHaveTextContent(WAKE_LIGHT_LABEL)
    expect(WAKE_LIGHT_LABEL).toBe('Listening for Hey Lumo')
    expect(screen.getByTestId('convo-status')).toHaveTextContent(WAKE_LIGHT_LABEL)
    rerender(<ConvoBar phase="listening" notice={null} wakeListening onStop={vi.fn()} />)
    expect(screen.queryByTestId('wake-light')).toBeNull()
  })
  it('shows a notice, with no state pill', () => {
    render(<ConvoBar phase="idle" notice="I did not catch that." wakeListening={false} onStop={vi.fn()} />)
    expect(screen.getByTestId('convo-notice')).toHaveTextContent('I did not catch that.')
    expect(screen.queryByTestId('convo-state')).toBeNull()
  })
})
