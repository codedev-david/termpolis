// @vitest-environment jsdom
// AUTORELAY (1.63.6): the fresh-session badge is status only. Every state's text and the buttons each one offers.
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { RelayBadge, relayBadgeText } from '../../src/renderer/src/components/TerminalPane/RelayBadge'
import type { RelayView } from '../../src/renderer/src/lib/autoRelay'

const RESUME = { id: 'mem-1-2-abc', oldSessionId: 'old-session-1', askedAt: 5 }
const BUTTONS = ['model-relay-notnow', 'model-relay-retry', 'model-relay-goback', 'model-relay-dismiss'] as const

// `savingPct` is passed through as given, undefined included (a compaction): a default parameter would turn an
// explicit undefined into 55.
function show(view: RelayView | null, ...rest: [savingPct?: number | undefined, offeredOff?: boolean]) {
  const savingPct = rest.length > 0 ? rest[0] : 55
  const offeredOff = rest[1] ?? false
  const h = { onNotNow: vi.fn(), onRetry: vi.fn(), onGoBack: vi.fn(), onDismiss: vi.fn() }
  const outer = vi.fn()
  const r = render(<div onClick={outer}><RelayBadge view={view} savingPct={savingPct} offeredOff={offeredOff} {...h} /></div>)
  const shown = BUTTONS.filter((b) => screen.queryByTestId(b) !== null)
  return { ...h, outer, r, shown }
}

describe('relayBadgeText', () => {
  it.each<[RelayView, number | undefined, string]>([
    [{ phase: 'not-ready', reason: 'Its memory hook is missing.' }, 55, 'No automatic fresh session. Its memory hook is missing.'],
    [{ phase: 'waiting', why: 'waiting while you type' }, 55, 'Long session: a fresh one saves 55% a turn. Fresh session waiting while you type.'],
    [{ phase: 'waiting', why: 'waiting for background work to finish' }, undefined, 'Compacted. Fresh session waiting for background work to finish.'],
    [{ phase: 'countdown', secondsLeft: 7 }, 61, 'Long session: a fresh one saves 61% a turn. Fresh session in 7 s.'],
    [{ phase: 'countdown', secondsLeft: 10 }, undefined, 'Compacted. Fresh session in 10 s.'],
    [{ phase: 'writing' }, 55, 'Claude is writing the handoff note…'],
    [{ phase: 'switching', id: 'mem-9' }, 55, 'Starting the fresh session from mem-9…'],
    [{ phase: 'verifying', id: 'mem-9' }, 55, 'Checking the fresh session picked up mem-9…'],
    [{ phase: 'done', resume: RESUME }, 55, 'Fresh session started from handoff mem-1-2-abc.'],
    [{ phase: 'failed', reason: 'Claude did not quit.', resume: null, from: 'relay' }, 55, 'Claude did not quit.'],
    [{ phase: 'going-back' }, 55, 'Going back to the old session…'],
    [{ phase: 'back' }, 55, 'Back on the old session.'],
  ])('%o with %s', (view, pct, text) => {
    expect(relayBadgeText(view, pct)).toBe(text)
  })
})

describe('RelayBadge', () => {
  it('shows nothing with no state and no offer', () => {
    const { r } = show(null)
    expect(r.container.innerHTML).toBe('<div></div>')
  })

  it('an offer while Automatic fresh session is off says where to turn it on, and only closes', () => {
    const { shown, onDismiss, outer } = show(null, 55, true)
    const chip = screen.getByTestId('model-relay-chip')
    expect(chip.getAttribute('data-phase')).toBe('off')
    expect(chip.getAttribute('role')).toBe('status')
    expect(chip.className).toContain('border-[#1177bb]')
    expect(chip.getAttribute('title')).toBe("Termpolis starts a fresh Claude session from a handoff note when this one is long or just compacted, at a moment when nothing is running and you aren't typing. Any key or Not now stops it.")
    expect(screen.getByTestId('model-relay-text').textContent).toBe('Long session: a fresh one saves 55% a turn. Automatic fresh session is off (Settings ▸ Token Savings).')
    expect(shown).toEqual(['model-relay-dismiss'])
    const x = screen.getByTestId('model-relay-dismiss')
    expect(x.getAttribute('aria-label')).toBe('Close')
    expect(x.className).toContain('hover:bg-[#3c3c3c]')
    fireEvent.click(x)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })

  it('after a compaction with the setting off it says Compacted', () => {
    show(null, undefined, true)
    expect(screen.getByTestId('model-relay-text').textContent).toBe('Compacted. Automatic fresh session is off (Settings ▸ Token Savings).')
  })

  it('a live state wins over an offer made while off', () => {
    show({ phase: 'writing' }, 55, true)
    expect(screen.getByTestId('model-relay-chip').getAttribute('data-phase')).toBe('writing')
    expect(screen.getByTestId('model-relay-text').textContent).toBe('Claude is writing the handoff note…')
  })

  it.each<[RelayView, string[]]>([
    [{ phase: 'not-ready', reason: 'r' }, ['model-relay-dismiss']],
    [{ phase: 'waiting', why: 'waiting while you type' }, ['model-relay-notnow']],
    [{ phase: 'countdown', secondsLeft: 3 }, ['model-relay-notnow']],
    [{ phase: 'writing' }, []],
    [{ phase: 'switching', id: 'm' }, []],
    [{ phase: 'verifying', id: 'm' }, []],
    [{ phase: 'done', resume: RESUME }, ['model-relay-goback', 'model-relay-dismiss']],
    [{ phase: 'failed', reason: 'r', resume: null, from: 'relay' }, ['model-relay-retry', 'model-relay-dismiss']],
    [{ phase: 'failed', reason: 'r', resume: RESUME, from: 'relay' }, ['model-relay-retry', 'model-relay-goback', 'model-relay-dismiss']],
    [{ phase: 'failed', reason: 'r', resume: RESUME, from: 'go-back' }, ['model-relay-goback', 'model-relay-dismiss']],
    [{ phase: 'going-back' }, []],
    [{ phase: 'back' }, ['model-relay-dismiss']],
  ])('%o offers %o', (view, buttons) => {
    const { shown } = show(view)
    expect(screen.getByTestId('model-relay-chip').getAttribute('data-phase')).toBe(view.phase)
    expect(shown).toEqual(buttons)
  })

  it.each<[RelayView, string]>([
    [{ phase: 'not-ready', reason: 'r' }, 'border-[#c0392b]'],
    [{ phase: 'failed', reason: 'r', resume: null, from: 'relay' }, 'border-[#c0392b]'],
    [{ phase: 'countdown', secondsLeft: 3 }, 'border-[#1177bb]'],
    [{ phase: 'done', resume: RESUME }, 'border-[#1177bb]'],
  ])('%o is drawn with %s', (view, tone) => {
    show(view)
    const cls = screen.getByTestId('model-relay-chip').className
    expect(cls).toContain(tone)
    expect(cls).not.toContain(tone === 'border-[#c0392b]' ? 'border-[#1177bb]' : 'border-[#c0392b]')
  })

  it('Not now calls back once and the click goes no further', () => {
    const { onNotNow, outer } = show({ phase: 'countdown', secondsLeft: 4 })
    const b = screen.getByTestId('model-relay-notnow')
    expect(b.textContent?.trim()).toBe('Not now')
    expect(b.className).toContain('bg-[#0e639c]')
    fireEvent.click(b)
    expect(onNotNow).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })

  it('Retry hands back the failed run\'s resume, and Go back the old session to resume', () => {
    const { onRetry, onGoBack, outer } = show({ phase: 'failed', reason: 'r', resume: RESUME, from: 'relay' })
    const retry = screen.getByTestId('model-relay-retry')
    expect(retry.textContent?.trim()).toBe('Retry')
    expect(retry.className).toContain('bg-[#0e639c]')
    fireEvent.click(retry)
    expect(onRetry).toHaveBeenCalledWith(RESUME)
    const back = screen.getByTestId('model-relay-goback')
    expect(back.textContent?.trim()).toBe('Go back')
    expect(back.className).toContain('bg-[#0e639c]')
    expect(back.getAttribute('title')).toBe('Quit the fresh session and resume the old one (old-session-1).')
    fireEvent.click(back)
    expect(onGoBack).toHaveBeenCalledWith(RESUME)
    expect(outer).not.toHaveBeenCalled()
  })

  it('Retry before the old session was quit hands back no resume', () => {
    const { onRetry } = show({ phase: 'failed', reason: 'r', resume: null, from: 'relay' })
    fireEvent.click(screen.getByTestId('model-relay-retry'))
    expect(onRetry).toHaveBeenCalledWith(null)
  })

  it('Go back after a done relay resumes the old session', () => {
    const { onGoBack, onDismiss, outer } = show({ phase: 'done', resume: RESUME })
    fireEvent.click(screen.getByTestId('model-relay-goback'))
    expect(onGoBack).toHaveBeenCalledWith(RESUME)
    fireEvent.click(screen.getByTestId('model-relay-dismiss'))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })
})
