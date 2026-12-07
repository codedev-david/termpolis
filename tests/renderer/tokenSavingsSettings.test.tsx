// @vitest-environment jsdom
import React from 'react'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TokenSavingsSettings } from '../../src/renderer/src/components/SettingsPane/TokenSavingsSettings'
import { billBreakdown } from '../../src/main/headroom/effectiveUnits'
import { AUTO_RELAY_KEY, autoRelayOn } from '../../src/renderer/src/lib/autoRelay'

const proxyTotals = (over: Record<string, number> = {}) => ({
  requests: 40, textOrigTokens: 200000, textSavedTokens: 100000, savedPct: 50,
  images: 3, imageOrigBytes: 0, imageSavedBytes: 0,
  cacheReadTokens: 900000, cacheCreationTokens: 20000, inputTokens: 500, outputTokens: 8000, retrieves: 0, givebackTokens: 0, ...over,
})

const unifiedTotals = (over: Record<string, number> = {}) => {
  const t = {
    requests: 40, wireOrigTokens: 200000, wireSavedTokens: 100000,
    images: 3, imageOrigBytes: 0, imageSavedBytes: 0,
    toolOrigTokens: 0, toolSavedTokens: 0, toolEvents: 0, byTool: {},
    retrieves: 0, givebackTokens: 0, grossSavedTokens: 100000, netSavedTokens: 100000, savedPct: 50,
    cacheReadTokens: 900000, cacheCreationTokens: 20000, inputTokens: 500, outputTokens: 8000,
    retrieveMisses: 0,
    sysTokensPerRequest: 0, toolsTokensPerRequest: 0, tpToolsTokensPerRequest: 0, toolCount: 0,
    steeredRequests: 0, unsteeredRequests: 0, steeredAvgOutput: 0, unsteeredAvgOutput: 0,
    ...over,
  }
  // Derived, not hand-written: an override that moves a token counter has to move the bill too,
  // or the fixture would assert against a breakdown the counters never could have produced.
  return { ...t, bill: billBreakdown(t, t.netSavedTokens) }
}

beforeEach(() => {
  ;(window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis = {
    tokenSavingsGetSettings: vi.fn().mockResolvedValue({ success: true, data: { enabled: true, mode: 'balanced', steering: true, thinkingCap: 0, adaptiveSteering: true, floorControl: true, prefixDecay: false } }),
    tokenSavingsSetSettings: vi.fn().mockResolvedValue({ success: true, data: { enabled: false, mode: 'balanced', steering: true, thinkingCap: 0, adaptiveSteering: true, floorControl: true, prefixDecay: false } }),
    tokenSavingsGetReceipt: vi.fn().mockResolvedValue({ success: true, data: { session: { netSaved: 12345, events: 3, byTool: {} }, cumulative: { netSaved: 99999, events: 40, byTool: {} } } }),
    tokenSavingsGetProxyReceipt: vi.fn().mockResolvedValue({ success: true, data: { session: proxyTotals({ savedPct: 50, textSavedTokens: 100000 }), cumulative: proxyTotals({ savedPct: 47, textSavedTokens: 2500000 }) } }),
    tokenSavingsGetUnifiedReceipt: vi.fn().mockResolvedValue({ success: true, data: { session: unifiedTotals({ netSavedTokens: 100000 }), cumulative: unifiedTotals({ netSavedTokens: 2400000, grossSavedTokens: 2500000, givebackTokens: 100000, retrieves: 12, savedPct: 47 }) } }),
  }
})

describe('TokenSavingsSettings', () => {
  it('shows the Claude proxy compression headline (% saved + tokens + cache health)', async () => {
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-session-pct')).toHaveTextContent('50%'))
    expect(screen.getByTestId('hr-proxy-cumulative-pct')).toHaveTextContent('47%')
    expect(screen.getByTestId('hr-proxy-cumulative-saved')).toHaveTextContent('2,500,000')
    expect(screen.getByTestId('hr-proxy-cache-health')).toHaveTextContent('healthy')
  })

  it('scopes the headline % to tool output and shows the honest share of TOTAL input', async () => {
    render(<TokenSavingsSettings />)
    // The big % is explicitly captioned as tool-output shrink, NOT total spend.
    await waitFor(() => expect(screen.getByTestId('hr-proxy-session-pct')).toHaveTextContent('50%'))
    expect(screen.getByTestId('hr-proxy-session-pct').parentElement).toHaveTextContent('of compressible wire text · this session')
    // Honest denominator: session textSaved 100000 over ingested (500 + 900000 + 20000 + 100000) ≈ 10%;
    // cumulative textSaved 2500000 over (500 + 900000 + 20000 + 2500000) ≈ 73%. Far below the 50% headline.
    const share = screen.getByTestId('hr-proxy-share-total')
    expect(share).toHaveTextContent('≈10% of all input tokens you sent this session')
    expect(share).toHaveTextContent('≈73% all-time')
  })

  it('hides the share-of-total line until real usage is captured (no bogus 100%)', async () => {
    ;(window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis.tokenSavingsGetProxyReceipt =
      vi.fn().mockResolvedValue({
        success: true,
        data: {
          session: proxyTotals({ inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }),
          cumulative: proxyTotals({ inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }),
        },
      })
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-session-pct')).toBeTruthy())
    expect(screen.queryByTestId('hr-proxy-share-total')).toBeNull()
  })

  it('still renders the tool-output receipt and toggle', async () => {
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-session-saved')).toHaveTextContent('12,345'))
    expect(screen.getByTestId('hr-cumulative-saved')).toHaveTextContent('99,999')
  })

  it('toggling tool-output compression calls setSettings with the inverse', async () => {
    render(<TokenSavingsSettings />)
    await waitFor(() => screen.getByTestId('hr-toggle-enabled'))
    fireEvent.click(screen.getByTestId('hr-toggle-enabled'))
    await waitFor(() => expect(
      (window as unknown as { termpolis: { tokenSavingsSetSettings: ReturnType<typeof vi.fn> } }).termpolis.tokenSavingsSetSettings,
    ).toHaveBeenCalledWith({ enabled: false }))
  })

  it('gives the aggressiveness select an explicit dark bg + light text (readable contrast, not grey-on-white)', async () => {
    render(<TokenSavingsSettings />)
    const sel = await screen.findByTestId('hr-mode')
    // An unstyled native select inherited light-grey text on the OS-default light background.
    expect(sel.className).toContain('bg-[#2d2d2d]')
    expect(sel.className).toContain('text-[#d4d4d4]')
    // Options carry the dark bg too so the OPEN dropdown list stays legible on Electron/Windows.
    sel.querySelectorAll('option').forEach((o) => expect(o.className).toContain('bg-[#2d2d2d]'))
  })
})

/**
 * The receipt's job is to be believed, which means it has to be checkable. A single percentage —
 * whichever one flatters most — is what turned this dashboard into a claim rather than a
 * measurement. These tests pin the three denominators, the per-surface split, and the per-request
 * floor evidence, because each one is a different way for the headline to be quietly wrong.
 */
describe('TokenSavingsSettings — honest reporting', () => {
  const withData = (proxyOver: Record<string, number> = {}, unifiedOver: Record<string, number> = {}) => {
    const api = (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
    api.tokenSavingsGetProxyReceipt = vi.fn().mockResolvedValue({
      success: true,
      data: { session: proxyTotals(proxyOver), cumulative: proxyTotals(proxyOver) },
    })
    api.tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({
      success: true,
      data: { session: unifiedTotals(unifiedOver), cumulative: unifiedTotals(unifiedOver) },
    })
  }

  it('states all three denominators, not just the flattering one', async () => {
    withData()
    render(<TokenSavingsSettings />)
    const d = await screen.findByTestId('hr-denominators')
    expect(d).toHaveTextContent('50%') // of compressible text
    // Each number is captioned with what it is a fraction OF, so none of them can be read as "my
    // bill dropped by half".
    expect(d).toHaveTextContent('of every input token you sent')
    expect(d).toHaveTextContent('of what the conversation actually cost')
  })

  it('reports the effective-cost share as the SMALLEST of the three', async () => {
    // Headroom removes tokens from the input side, and most input arrives as cache reads billed at
    // a tenth of rate. If this figure ever came out largest, the weighting would be inverted.
    withData()
    render(<TokenSavingsSettings />)
    const cost = Number((await screen.findByTestId('hr-denom-cost')).textContent!.replace('%', ''))
    const wire = Number(screen.getByTestId('hr-denom-wire').textContent!.replace('%', ''))
    const input = Number(screen.getByTestId('hr-denom-input').textContent!.replace('%', ''))
    expect(cost).toBeLessThanOrEqual(input)
    expect(input).toBeLessThanOrEqual(wire)
  })

  it('shows the worst single request, not just the average', async () => {
    withData({}, { worstSavedPct: 18, belowFloorRequests: 7, floorEligibleRequests: 400 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-floor-worst')).toHaveTextContent('18%')
    expect(screen.getByTestId('hr-floor-below')).toHaveTextContent('7')
    expect(screen.getByTestId('hr-floor-evidence')).toHaveTextContent('of 400 substantial requests')
  })

  it('states the prefix it cannot reach, and how much of it is our own', async () => {
    withData({}, { sysTokensPerRequest: 3100, toolsTokensPerRequest: 9400, tpToolsTokensPerRequest: 2200, toolCount: 38 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-prefix-head')).toHaveTextContent('3,100 tokens of system prompt')
    expect(screen.getByTestId('hr-prefix-tp')).toHaveTextContent('2,200')
  })

  it('stays silent about the prefix head until a request has actually been measured', async () => {
    withData({}, {})
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-denominators')
    expect(screen.queryByTestId('hr-prefix-head')).toBeNull()
  })

  it('reports steering as two observed means rather than a saving', async () => {
    withData({}, { steeredRequests: 900, unsteeredRequests: 120, steeredAvgOutput: 640, unsteeredAvgOutput: 1180 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-steer-on')).toHaveTextContent('640')
    expect(screen.getByTestId('hr-steer-off')).toHaveTextContent('1,180')
    expect(screen.getByTestId('hr-steering-observed')).toHaveTextContent('not a controlled comparison')
  })

  it('shows one row per lever, and "measured" only for a comparison that cleared 99%', async () => {
    const api = (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
    api.tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({
      success: true,
      data: {
        session: unifiedTotals({}), cumulative: unifiedTotals({}),
        levers: [
          { id: 'late-elision', label: 'Late elision', detail: 'Cost.', status: { kind: 'collecting', n: 1200, of: 500 } },
          { id: 'lean-output', label: 'Lean output', detail: 'Means.', status: { kind: 'measured', deltaPct: -9, marginPct: 4 } },
          { id: 'routing', label: 'Routing', detail: 'Shares.', status: { kind: 'measured', deltaPct: 3, marginPct: 2 } },
          { id: 'relay', label: 'Relay', detail: 'Count.', status: { kind: 'no-clear-difference', deltaPct: 2, marginPct: 5 } },
          { id: 'graph-first', label: 'Graph first', detail: 'Offered.', status: { kind: 'no-clear-difference', deltaPct: -1, marginPct: 5 } },
          { id: 'focused-recall', label: 'Focused recall', detail: 'Sessions.', status: { kind: 'observed' } },
        ],
      },
    })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-lever-late-elision')).toHaveTextContent('Late elision: collecting (1,200 of 500). Cost.')
    expect(screen.getByTestId('hr-lever-lean-output')).toHaveTextContent('measured against the holdout: -9% ± 4 (99%)')
    expect(screen.getByTestId('hr-lever-routing')).toHaveTextContent('+3% ± 2')
    expect(screen.getByTestId('hr-lever-relay')).toHaveTextContent('no clear difference yet: +2% ± 5')
    expect(screen.getByTestId('hr-lever-graph-first')).toHaveTextContent('no clear difference yet: -1% ± 5')
    expect(screen.getByTestId('hr-lever-focused-recall')).toHaveTextContent('Focused recall: observed. Sessions.')
  })

  it('will not compare steering against an arm with no requests in it', async () => {
    withData({}, { steeredRequests: 900, unsteeredRequests: 0, steeredAvgOutput: 640 })
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-denominators')
    expect(screen.queryByTestId('hr-steering-observed')).toBeNull()
  })

  it('raises an alarm when content this app had cached was destroyed', async () => {
    withData({}, { retrieveMisses: 3 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-retrieve-misses')).toHaveTextContent(
      '3 retrieve_full calls asked for content this app had cached and then dropped'
    )
  })

  it('does NOT raise the alarm for a handle it has no record of issuing', async () => {
    // The reported defect. Tokens are content hashes, so a typo of a live token is the same shape
    // as the real one; reading shape as proof of issuance put "should never happen" in front of
    // four calls that had destroyed nothing. These belong in the quiet line, alarm dark.
    withData({}, { retrieveUnknownTokens: 4, retrieveBadTokens: 1 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-retrieve-bad-tokens')).toHaveTextContent(
      '5 retrieve_full calls used a handle this app has no record of issuing'
    )
    expect(screen.queryByTestId('hr-retrieve-misses')).toBeNull()
  })

  it('raises the alarm on a destroyed record even before anyone asks for it back', async () => {
    // An unbacked eviction is the same broken promise caught a step earlier: the store dropped the
    // only copy. Waiting for a retrieve_full to fail would report the loss only if someone happened
    // to ask, which is the difference between a measurement and a coincidence.
    withData({}, { unbackedEvictions: 2 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-unbacked-evictions')).toHaveTextContent(
      '2 cached originals were dropped this session with no copy on disk behind them'
    )
  })

  it('reports content the cache aged out as gone, without telling anyone to report it', async () => {
    // A bounded cache doing its job is not a defect. Wording this like the loss alarm would send
    // the user to file a bug about the 200 MB limit working exactly as specified.
    withData({}, { retrieveExpired: 3 })
    render(<TokenSavingsSettings />)
    const el = await screen.findByTestId('hr-retrieve-expired')
    expect(el).toHaveTextContent('3 retrieve_full calls asked for content the cache had already aged out')
    expect(el.textContent).not.toMatch(/[Rr]eport this/)
  })

  it('says nothing about retrieval when every token resolved', async () => {
    withData({}, {})
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-denominators')
    expect(screen.queryByTestId('hr-retrieve-misses')).toBeNull()
  })

  it('hides the floor evidence entirely rather than claiming a perfect 100% on no data', async () => {
    withData({}, { floorEligibleRequests: 0 })
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-denominators')
    expect(screen.queryByTestId('hr-floor-evidence')).toBeNull()
  })

  it('drops the tool-input row when no earlier version compressed a tool call', async () => {
    // Since v1.49 tool_use inputs are never rewritten, so a fresh ledger has no tool-input
    // savings; a row reading "0 of 0" would suggest the proxy is still trying.
    withData({ textOrigTokens: 200000, textSavedTokens: 100000, toolUseOrigTokens: 0, toolUseSavedTokens: 0 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-surface-tr')).toHaveTextContent('100,000')
    expect(screen.getByTestId('hr-surface-split')).not.toHaveTextContent(/Tool inputs/)
    expect(screen.queryByTestId('hr-surface-tu')).toBeNull()
  })

  it('labels tool-input savings as history from before v1.49', async () => {
    withData({ textOrigTokens: 200000, textSavedTokens: 100000, toolUseOrigTokens: 80000, toolUseSavedTokens: 60000 })
    render(<TokenSavingsSettings />)
    const split = await screen.findByTestId('hr-surface-split')
    expect(split).toHaveTextContent('Tool inputs, before v1.49 (no longer compressed): 60,000 of 80,000 tokens removed')
  })

  it('breaks the two wire surfaces apart so neither can hide behind the other', async () => {
    withData({ textOrigTokens: 200000, textSavedTokens: 100000, toolUseOrigTokens: 80000, toolUseSavedTokens: 60000 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-surface-tr')).toHaveTextContent('100,000')
    expect(screen.getByTestId('hr-surface-tu')).toHaveTextContent('60,000')
  })

  it('offers the max tier the floor controller escalates into', async () => {
    render(<TokenSavingsSettings />)
    const sel = await screen.findByTestId('hr-mode')
    expect([...sel.querySelectorAll('option')].map((o) => o.getAttribute('value')))
      .toEqual(['conservative', 'balanced', 'aggressive', 'max'])
  })

  it('exposes floor control ON and prefix decay OFF, and can toggle each', async () => {
    render(<TokenSavingsSettings />)
    const floor = await screen.findByTestId('hr-toggle-floor') as HTMLInputElement
    const decay = screen.getByTestId('hr-toggle-decay') as HTMLInputElement
    expect(floor.checked).toBe(true)
    // Driven by the mocked settings above, not by the shipped default — which is ON as of
    // v1.36.0. What is pinned here is that the box mirrors settings and sends the inverse.
    expect(decay.checked).toBe(false)
    fireEvent.click(decay)
    await waitFor(() => expect(
      (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis.tokenSavingsSetSettings,
    ).toHaveBeenCalledWith({ prefixDecay: true }))
  })
})

/**
 * Session depth is the one figure on this receipt that is about the conversation rather than
 * about the bytes, so it has to be legible on its own terms: what a turn costs now, what the
 * same user shallow sessions cost, and the caveat that makes the comparison honest.
 */
describe('TokenSavingsSettings - session depth advisory', () => {
  const withDepth = (depth: unknown) => {
    const api = (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
    api.tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({
      success: true,
      data: { session: unifiedTotals(), cumulative: unifiedTotals(), depth },
    })
  }

  it('prices the turn at both depths and keeps the caveat next to the number', async () => {
    withDepth({ messages: 412, bandIndex: 6, unitsPerTurnNow: 41375, unitsPerTurnFresh: 19200, savingPerTurn: 22175, savingPct: 54, requestsNow: 900, requestsFresh: 120 })
    render(<TokenSavingsSettings />)
    const el = await screen.findByTestId('hr-session-depth')
    expect(el).toHaveTextContent('412 messages deep')
    expect(screen.getByTestId('hr-depth-now')).toHaveTextContent('41,375')
    expect(screen.getByTestId('hr-depth-fresh')).toHaveTextContent('19,200')
    expect(screen.getByTestId('hr-depth-pct')).toHaveTextContent('54')
    expect(el).toHaveTextContent('22,175')
    // The write is inside the fresh figure - without that line the number reads as free money.
    expect(el).toHaveTextContent('already includes the cost of writing a new prefix')
    expect(el).toHaveTextContent('not a controlled comparison')
  })


  it('shows nothing at all rather than a placeholder when the curve cannot support advice', async () => {
    withDepth(null)
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-session-pct')).toBeTruthy())
    expect(screen.queryByTestId('hr-session-depth')).toBeNull()
  })
})

// ===========================================================================
// The write path: every control on this pane, and what it actually sends.
// ===========================================================================

type Api = Record<string, ReturnType<typeof vi.fn>>
const tpApi = (): Api => (window as unknown as { termpolis: Api }).termpolis

const BASE_SETTINGS = {
  enabled: true, mode: 'balanced' as const, steering: true,
  thinkingCap: 0, adaptiveSteering: true, floorControl: true, prefixDecay: false,
}

/**
 * The real handler merges the patch into the stored settings and hands the whole record back, so
 * the pane re-renders from what was actually persisted. The default mock at the top of this file
 * resolves to a FIXED object instead, which cannot tell "the box mirrors the write" from "the box
 * mirrors a constant" — and it would mask the failure mode that matters here, a control sending a
 * whole-settings overwrite that silently reverts its neighbours. So these tests write against a
 * store that really applies the patch.
 */
const echoSettings = (): void => {
  let current: Record<string, unknown> = { ...BASE_SETTINGS }
  tpApi().tokenSavingsGetSettings = vi.fn().mockResolvedValue({ success: true, data: { ...current } })
  tpApi().tokenSavingsSetSettings = vi.fn(async (patch: Record<string, unknown>) => {
    current = { ...current, ...patch }
    return { success: true, data: { ...current } }
  })
}

const lastPatch = (): Record<string, unknown> => {
  const calls = tpApi().tokenSavingsSetSettings.mock.calls
  return calls[calls.length - 1][0] as Record<string, unknown>
}

describe('TokenSavingsSettings — what each control writes', () => {
  it('sends only the changed tier, and shows the tier that came back', async () => {
    echoSettings()
    render(<TokenSavingsSettings />)
    const sel = (await screen.findByTestId('hr-mode')) as HTMLSelectElement
    expect(sel.value).toBe('balanced')

    fireEvent.change(sel, { target: { value: 'aggressive' } })

    await waitFor(() => expect(tpApi().tokenSavingsSetSettings).toHaveBeenCalled())
    // A partial patch, not the whole record: main merges, so sending the rest would race any
    // change the floor controller made since this pane last read the store.
    expect(lastPatch()).toEqual({ mode: 'aggressive' })
    await waitFor(() => expect((screen.getByTestId('hr-mode') as HTMLSelectElement).value).toBe('aggressive'))
  })

  it('sends the inverse of the floor box without disturbing the other toggles', async () => {
    echoSettings()
    render(<TokenSavingsSettings />)
    const floor = (await screen.findByTestId('hr-toggle-floor')) as HTMLInputElement
    expect(floor.checked).toBe(true)

    fireEvent.click(floor)

    await waitFor(() => expect(tpApi().tokenSavingsSetSettings).toHaveBeenCalledWith({ floorControl: false }))
    await waitFor(() => expect((screen.getByTestId('hr-toggle-floor') as HTMLInputElement).checked).toBe(false))
    // The neighbours are read back from the SAME response — a control that shipped the whole
    // settings object would have reset these to its own stale copy.
    expect((screen.getByTestId('hr-toggle-enabled') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByTestId('hr-toggle-steering') as HTMLInputElement).checked).toBe(true)
  })

  it('turning steering off greys out the adaptive-strength box that depends on it', async () => {
    echoSettings()
    render(<TokenSavingsSettings />)
    const steering = (await screen.findByTestId('hr-toggle-steering')) as HTMLInputElement
    expect((screen.getByTestId('hr-toggle-adaptive') as HTMLInputElement).disabled).toBe(false)

    fireEvent.click(steering)

    await waitFor(() => expect(tpApi().tokenSavingsSetSettings).toHaveBeenCalledWith({ steering: false }))
    // Adapting the strength of steering that is off is not a setting, it is a contradiction.
    await waitFor(() => expect((screen.getByTestId('hr-toggle-adaptive') as HTMLInputElement).disabled).toBe(true))
    expect((screen.getByTestId('hr-toggle-steering') as HTMLInputElement).checked).toBe(false)
  })

  it('sends the inverse of the adaptive-steering box while steering is on', async () => {
    echoSettings()
    render(<TokenSavingsSettings />)
    const adaptive = (await screen.findByTestId('hr-toggle-adaptive')) as HTMLInputElement
    expect(adaptive.checked).toBe(true)

    fireEvent.click(adaptive)

    await waitFor(() => expect(tpApi().tokenSavingsSetSettings).toHaveBeenCalledWith({ adaptiveSteering: false }))
    await waitFor(() => expect((screen.getByTestId('hr-toggle-adaptive') as HTMLInputElement).checked).toBe(false))
  })

  it('sends the thinking cap as a NUMBER, not the string the select hands over', async () => {
    echoSettings()
    render(<TokenSavingsSettings />)
    const cap = (await screen.findByTestId('hr-thinking-cap')) as HTMLSelectElement
    expect(cap.value).toBe('0') // 0 = off, the shipped default

    fireEvent.change(cap, { target: { value: '8000' } })

    await waitFor(() => expect(tpApi().tokenSavingsSetSettings).toHaveBeenCalled())
    // The wire clamp compares this against Anthropic's 1024 floor. A string '8000' would sort
    // wrong there and serialise into the request body as a string, so the conversion is the
    // whole job of this handler.
    expect(lastPatch()).toEqual({ thinkingCap: 8000 })
    expect(typeof lastPatch().thinkingCap).toBe('number')
    await waitFor(() => expect((screen.getByTestId('hr-thinking-cap') as HTMLSelectElement).value).toBe('8000'))
  })

  it('offers off plus four ceilings, none of them under Anthropic own 1024 floor', async () => {
    echoSettings()
    render(<TokenSavingsSettings />)
    const cap = (await screen.findByTestId('hr-thinking-cap')) as HTMLSelectElement
    const values = [...cap.querySelectorAll('option')].map((o) => Number(o.getAttribute('value')))
    expect(values).toEqual([0, 16000, 8000, 4000, 2000])
    // Anything between 1 and 1023 would be silently raised by the wire clamp, so listing it
    // would promise a budget the proxy never applies.
    expect(values.filter((v) => v > 0 && v < 1024)).toEqual([])
  })
})

// ===========================================================================
// Receipts from a main process older than one of the counters.
//
// Every figure on this pane arrives over IPC from a main process that may predate the counter
// being rendered — an app updated while a receipt was already on disk is the ordinary case, not
// a hypothetical. The `?? 0` arms are the whole of what stands between that and a dashboard
// reading "undefined tokens" or "NaN%", so they are asserted on rendered text.
// ===========================================================================

/** Spread into a fixture to OMIT a counter rather than zero it: `undefined` is what an older
 *  main process sends, and it is the only input that reaches the fallback arms at all. */
const partial = (over: Record<string, unknown>): Record<string, number> => over as Record<string, number>

const withReceipts = (o: {
  proxySession?: Record<string, unknown>
  proxyCumulative?: Record<string, unknown>
  unifiedSession?: Record<string, unknown>
  unifiedCumulative?: Record<string, unknown>
}): void => {
  tpApi().tokenSavingsGetProxyReceipt = vi.fn().mockResolvedValue({
    success: true,
    data: {
      session: proxyTotals(partial(o.proxySession ?? {})),
      cumulative: proxyTotals(partial(o.proxyCumulative ?? {})),
    },
  })
  tpApi().tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({
    success: true,
    data: {
      session: unifiedTotals(partial(o.unifiedSession ?? {})),
      cumulative: unifiedTotals(partial(o.unifiedCumulative ?? {})),
    },
  })
}

describe('TokenSavingsSettings — counters an older receipt never wrote', () => {
  it('renders the floor evidence with zeros when the per-request columns are missing', async () => {
    withReceipts({ unifiedCumulative: { floorEligibleRequests: 400 } }) // worst/below never written
    render(<TokenSavingsSettings />)

    const ev = await screen.findByTestId('hr-floor-evidence')
    expect(screen.getByTestId('hr-floor-worst')).toHaveTextContent('0%')
    expect(screen.getByTestId('hr-floor-below')).toHaveTextContent('0')
    expect(ev).toHaveTextContent('of 400 substantial requests')
    expect(ev.textContent).not.toMatch(/undefined|NaN/)
  })

  it('renders the untouched-prefix line with zeros for the fields an older receipt omits', async () => {
    withReceipts({
      unifiedCumulative: {
        toolsTokensPerRequest: 9400,
        sysTokensPerRequest: undefined,
        tpToolsTokensPerRequest: undefined,
        toolCount: undefined,
      },
    })
    render(<TokenSavingsSettings />)

    const head = await screen.findByTestId('hr-prefix-head')
    expect(head).toHaveTextContent('about 0 tokens of system prompt')
    expect(head).toHaveTextContent('9,400 tokens of tool schemas')
    expect(head).toHaveTextContent('0 tools')
    expect(screen.getByTestId('hr-prefix-tp')).toHaveTextContent('0')
    expect(head.textContent).not.toMatch(/undefined|NaN/)
  })

  it('renders both steering means as 0 when the averages are missing but the arms are not', async () => {
    withReceipts({
      unifiedCumulative: {
        steeredRequests: 900, unsteeredRequests: 120,
        steeredAvgOutput: undefined, unsteeredAvgOutput: undefined,
      },
    })
    render(<TokenSavingsSettings />)

    expect(await screen.findByTestId('hr-steer-on')).toHaveTextContent('0')
    expect(screen.getByTestId('hr-steer-off')).toHaveTextContent('0')
    const obs = screen.getByTestId('hr-steering-observed')
    expect(obs).toHaveTextContent('across 900')
    expect(obs).toHaveTextContent('across 120')
    expect(obs.textContent).not.toMatch(/undefined|NaN/)
  })

  it('says "call", singular, for exactly one destroyed retrieve, and 0 for a session that never counted', async () => {
    // One lost original is the whole point of this alarm — it must not read "1 ... calls asked".
    withReceipts({ unifiedCumulative: { retrieveMisses: 1 }, unifiedSession: { retrieveMisses: undefined } })
    render(<TokenSavingsSettings />)

    const el = await screen.findByTestId('hr-retrieve-misses')
    expect(el).toHaveTextContent('1 retrieve_full call asked for content this app had cached and then dropped')
    expect(el.textContent).not.toMatch(/\bcalls\b/)
    expect(el).toHaveTextContent('(0 this session)')
  })

  it('says "original was", singular, for exactly one unbacked eviction', async () => {
    withReceipts({ unifiedSession: { unbackedEvictions: 1 } })
    render(<TokenSavingsSettings />)

    const el = await screen.findByTestId('hr-unbacked-evictions')
    expect(el).toHaveTextContent('1 cached original was dropped this session with no copy on disk behind them')
    expect(el.textContent).not.toMatch(/originals were/)
  })

  it('says "call asked", singular, for one expired retrieve — and still does not tell anyone to report it', async () => {
    withReceipts({ unifiedCumulative: { retrieveExpired: 1 } })
    render(<TokenSavingsSettings />)

    const el = await screen.findByTestId('hr-retrieve-expired')
    expect(el).toHaveTextContent('1 retrieve_full call asked for content the cache had already aged out')
    expect(el).toHaveTextContent('working as designed')
    expect(el.textContent).not.toMatch(/[Rr]eport this/)
  })

  it('counts a lone bad-token call when the unknown-token counter was never written', async () => {
    // The two columns are summed. Missing one must not take the other down with it, or a
    // mistyped-handle report disappears the moment either counter is absent.
    withReceipts({ unifiedCumulative: { retrieveBadTokens: 1, retrieveUnknownTokens: undefined } })
    render(<TokenSavingsSettings />)

    const el = await screen.findByTestId('hr-retrieve-bad-tokens')
    expect(el).toHaveTextContent('1 retrieve_full call used a handle this app has no record of issuing')
    expect(el.textContent).not.toMatch(/\bcalls\b/)
    // Still not lost content — the alarm stays dark.
    expect(screen.queryByTestId('hr-retrieve-misses')).toBeNull()
  })

  it('counts unknown-token calls when the bad-token counter was never written', async () => {
    withReceipts({ unifiedCumulative: { retrieveUnknownTokens: 2, retrieveBadTokens: undefined } })
    render(<TokenSavingsSettings />)

    expect(await screen.findByTestId('hr-retrieve-bad-tokens'))
      .toHaveTextContent('2 retrieve_full calls used a handle this app has no record of issuing')
    expect(screen.queryByTestId('hr-retrieve-misses')).toBeNull()
  })

  it('reports 0 KB rather than NaN when images were counted but their bytes were not', async () => {
    withReceipts({ proxyCumulative: { images: 3, imageSavedBytes: undefined } })
    render(<TokenSavingsSettings />)

    const kb = await screen.findByTestId('hr-image-bytes')
    expect(kb).toHaveTextContent('0 KB of upload saved')
    expect(kb.textContent).not.toMatch(/NaN/)
  })

  it('still splits the two wire surfaces when only the tool-input columns exist', async () => {
    // tool_result counters absent, tool_use present (a ledger from before v1.49): the split has
    // to keep showing the half it has rather than hiding both.
    withReceipts({
      proxyCumulative: {
        textOrigTokens: undefined, textSavedTokens: undefined,
        toolUseOrigTokens: 80000, toolUseSavedTokens: 60000,
      },
    })
    render(<TokenSavingsSettings />)

    const split = await screen.findByTestId('hr-surface-split')
    expect(screen.getByTestId('hr-surface-tr')).toHaveTextContent('0')
    expect(split).toHaveTextContent('0 of 0 tokens removed')
    expect(screen.getByTestId('hr-surface-tu')).toHaveTextContent('60,000')
    expect(split).toHaveTextContent('60,000 of 80,000 tokens removed')
    expect(split.textContent).not.toMatch(/undefined|NaN/)
  })
})


describe('TokenSavingsSettings — the proxy master switch and what it reports', () => {
  const status = (over: Record<string, unknown>) => ({ success: true, data: { enabled: true, running: true, healthy: true, bypassVar: null, selectedMode: 'balanced', effectiveMode: 'balanced', ...over } })

  it('turns the proxy off with a one-key patch, then shows it off', async () => {
    tpApi().tokenSavingsGetProxyStatus = vi.fn()
      .mockResolvedValueOnce(status({}))
      .mockResolvedValueOnce(status({ enabled: false }))
    tpApi().tokenSavingsSetSettings = vi.fn().mockResolvedValue({ success: true, data: { enabled: true, wireProxy: false, mode: 'balanced', steering: true, thinkingCap: 0, adaptiveSteering: true, floorControl: true, prefixDecay: false } })
    render(<TokenSavingsSettings />)
    const sw = (await screen.findByTestId('hr-toggle-proxy')) as HTMLInputElement
    await waitFor(() => expect(sw.disabled).toBe(false))
    expect(sw.checked).toBe(true)
    fireEvent.click(sw)
    await waitFor(() => expect(tpApi().tokenSavingsSetSettings).toHaveBeenCalledWith({ wireProxy: false }))
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Off — new Claude Code sessions go straight to Anthropic.'))
    expect((screen.getByTestId('hr-toggle-proxy') as HTMLInputElement).checked).toBe(false)
  })

  it('turns it back on when it is off', async () => {
    tpApi().tokenSavingsGetSettings = vi.fn().mockResolvedValue({ success: true, data: { enabled: true, wireProxy: false, mode: 'balanced', steering: true, thinkingCap: 0, adaptiveSteering: true, floorControl: true, prefixDecay: false } })
    render(<TokenSavingsSettings />)
    const sw = (await screen.findByTestId('hr-toggle-proxy')) as HTMLInputElement
    await waitFor(() => expect(sw.checked).toBe(false))
    fireEvent.click(sw)
    await waitFor(() => expect(tpApi().tokenSavingsSetSettings).toHaveBeenCalledWith({ wireProxy: true }))
  })

  it("says when it has stepped aside for the user's own routing, naming the variable", async () => {
    tpApi().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue(status({ bypassVar: 'ANTHROPIC_BASE_URL' }))
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Stepping aside — ANTHROPIC_BASE_URL is set'))
  })

  it('shows the tier actually in force, and says when the floor raised it', async () => {
    tpApi().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue(status({ selectedMode: 'aggressive', effectiveMode: 'max' }))
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Running at the Maximum tier (raised from Aggressive by the savings floor).'))
  })

  it('shows a plain running line when nothing raised the tier', async () => {
    tpApi().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue(status({}))
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Running at the Balanced tier.'))
    expect(screen.getByTestId('hr-proxy-status')).not.toHaveTextContent('raised')
  })

  it('falls back to the raw tier name for a tier it has no label for', async () => {
    tpApi().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue(status({ selectedMode: 'turbo', effectiveMode: 'hyper' }))
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Running at the hyper tier (raised from turbo by the savings floor).'))
  })

  it('says it is not running when the child is down or unhealthy', async () => {
    tpApi().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue(status({ healthy: false }))
    const { unmount } = render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Not running right now'))
    unmount()
    tpApi().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue(status({ running: false }))
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Not running right now'))
  })

  it('shows no status line when the status call fails or is missing', async () => {
    tpApi().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue({ success: false, error: 'x' })
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-toggle-proxy')
    await waitFor(() => expect(tpApi().tokenSavingsGetProxyStatus).toHaveBeenCalled())
    expect(screen.queryByTestId('hr-proxy-status')).toBeNull()
  })

  it('no longer claims the proxy is always on or rewrites what the agent writes', async () => {
    render(<TokenSavingsSettings />)
    const sw = await screen.findByTestId('hr-toggle-proxy')
    const card = sw.closest('.hr-proxy-receipt') as HTMLElement
    expect(card).not.toHaveTextContent('always on')
    expect(card).toHaveTextContent('forwarded byte-for-byte')
    expect(card).toHaveTextContent('api.anthropic.com and nowhere else')
  })
})

/**
 * R1: the headline is billed units avoided NET of the turns that fetched elided text. The old
 * headline was net tokens and a percentage of the text the compressor was allowed to touch, which
 * is how a feature gets quoted as a bill cut it never delivered. The fixture's bill is worked out
 * by hand: cache reads 900,000 x 0.1 = 90,000; cache writes 20,000 x 1.25 = 25,000; input 500;
 * output 8,000 x 5 = 40,000; the bill is 155,500 units; prefix weight (90,000 + 25,000) / 920,000
 * = 0.125, so 100,000 tokens kept off the wire are worth 12,500 units.
 */
describe('TokenSavingsSettings - billed units avoided, net of retrieval turns', () => {
  const withTurns = (over: Record<string, number>) => {
    const api = (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
    api.tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({
      success: true,
      data: { session: unifiedTotals(over), cumulative: unifiedTotals(over) },
    })
  }

  it('leads with the units avoided and shows what the retrieval turns took off', async () => {
    withTurns({ retrievalTurns: 12, retrievalTurnUnits: 3000 })
    render(<TokenSavingsSettings />)
    const head = await screen.findByTestId('hr-bill-avoided')
    expect(head).toHaveTextContent('9,500') // 12,500 kept off the bill - 3,000 spent on retrieval turns
    expect(screen.getByTestId('hr-bill-gross')).toHaveTextContent('12,500')
    expect(screen.getByTestId('hr-bill-turn-units')).toHaveTextContent('3,000')
    expect(screen.getByTestId('hr-bill-turns')).toHaveTextContent('12')
    expect(screen.getByTestId('hr-bill-pct')).toHaveTextContent('5.8%') // 9,500 / (155,500 + 9,500)
    expect(screen.getByTestId('hr-bill-parts')).toHaveTextContent('spent on 12 turns that only fetched elided text')
  })

  it('gives the bill denominator as the same net percentage as the headline, not a gross one', async () => {
    // Net: 9,500 / (155,500 + 9,500) = 5.76%, which the headline shows to a decimal and the caption rounds
    // to 6. A gross figure would be 12,500 / (155,500 + 12,500) = 7.4%, which rounds to 7.
    withTurns({ retrievalTurns: 12, retrievalTurnUnits: 3000 })
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-bill-avoided')
    expect(screen.getByTestId('hr-bill-pct')).toHaveTextContent('5.8%')
    expect(screen.getByTestId('hr-denom-cost')).toHaveTextContent('6%')
  })

  it('and when the turns cost more than the elision saved, the bill denominator goes negative with the headline', async () => {
    withTurns({ retrievalTurns: 40, retrievalTurnUnits: 20_000 })
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-bill-negative')
    expect(screen.getByTestId('hr-bill-pct')).toHaveTextContent('-5.1%')
    expect(screen.getByTestId('hr-denom-cost')).toHaveTextContent('-5%')
  })

  it('says in words that it is net of the retrieval turns and what a unit is', async () => {
    withTurns({})
    render(<TokenSavingsSettings />)
    const card = (await screen.findByTestId('hr-bill-avoided')).closest('.hr-unified-receipt') as HTMLElement
    expect(card).toHaveTextContent('Billed units avoided')
    expect(card).toHaveTextContent('net of the turns that fetched elided text')
    expect(screen.getByTestId('hr-bill-note')).toHaveTextContent('cache reads count 0.1')
  })

  it('reads a negative honestly, with the reason, instead of rounding up to zero', async () => {
    withTurns({ retrievalTurns: 40, retrievalTurnUnits: 20_000 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-bill-avoided')).toHaveTextContent('-7,500') // 12,500 - 20,000
    expect(screen.getByTestId('hr-bill-pct')).toHaveTextContent('-5.1%') // -7,500 / (155,500 - 7,500)
    expect(screen.getByTestId('hr-bill-negative')).toHaveTextContent('cost more than eliding them saved')
    // The card that says which kinds of result are asked back sits below the headline in the tab.
    expect(screen.getByTestId('hr-bill-negative')).toHaveTextContent('the Elision health card below shows which kinds of result are being asked back')
    expect(screen.getByTestId('hr-bill-negative')).not.toHaveTextContent('card above')
  })

  it('has no negative note when the turns cost less than the elision saved', async () => {
    withTurns({ retrievalTurns: 12, retrievalTurnUnits: 3000 })
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-bill-avoided')
    expect(screen.queryByTestId('hr-bill-negative')).toBeNull()
  })

  it('counts a single retrieval turn in the singular', async () => {
    withTurns({ retrievalTurns: 1, retrievalTurnUnits: 500 })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-bill-parts')).toHaveTextContent('spent on 1 turn that only fetched elided text')
  })

  it('keeps the token figures as a reconciliation line, not as the headline', async () => {
    withTurns({ grossSavedTokens: 2_500_000, netSavedTokens: 2_400_000, givebackTokens: 100_000, retrieves: 12, savedPct: 47 })
    render(<TokenSavingsSettings />)
    const line = await screen.findByTestId('hr-unified-tokens')
    expect(screen.getByTestId('hr-unified-net')).toHaveTextContent('2,400,000')
    expect(screen.getByTestId('hr-unified-gross')).toHaveTextContent('2,500,000')
    expect(screen.getByTestId('hr-unified-giveback')).toHaveTextContent('100,000')
    expect(screen.getByTestId('hr-unified-pct')).toHaveTextContent('47%')
    expect(line).toHaveTextContent('given back by 12')
  })

  it('shows this session beside the lifetime figure', async () => {
    const api = (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
    api.tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({
      success: true,
      data: { session: unifiedTotals({ retrievalTurnUnits: 2000 }), cumulative: unifiedTotals({ retrievalTurnUnits: 3000 }) },
    })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-unified-session')).toHaveTextContent('this session: 10,500 units')
  })

  it('renders nothing odd while there is no receipt yet', async () => {
    const api = (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
    api.tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({ success: false, error: 'no handler' })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-bill-avoided')).toHaveTextContent('0')
    expect(screen.getByTestId('hr-bill-pct')).toHaveTextContent('0%')
    expect(screen.queryByTestId('hr-bill-negative')).toBeNull()
  })

  it('survives a receipt from a main process that has no bill breakdown at all', async () => {
    const api = (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
    const bare = { ...unifiedTotals({}), bill: undefined }
    api.tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({ success: true, data: { session: bare, cumulative: bare } })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-bill-avoided')).toHaveTextContent('0')
    expect(screen.getByTestId('hr-bill-parts')).toHaveTextContent('0 kept off the bill')
  })
})

describe('TokenSavingsSettings — when to shorten a tool result (the first-sight policy)', () => {
  const tp = () => (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
  const settingsWith = (over: Record<string, unknown> = {}) => ({
    success: true,
    data: { enabled: true, wireProxy: true, mode: 'aggressive', steering: true, thinkingCap: 0, adaptiveSteering: true, floorControl: true, prefixDecay: true, ...over },
  })
  const statusWith = (over: Record<string, unknown> = {}) => ({
    success: true,
    data: { enabled: true, running: true, healthy: true, bypassVar: null, selectedMode: 'aggressive', effectiveMode: 'aggressive', selectedFirstSight: 'late', effectiveFirstSight: 'late', ...over },
  })
  const serve = (settings = settingsWith(), status = statusWith()): void => {
    tp().tokenSavingsGetSettings = vi.fn().mockResolvedValue(settings)
    tp().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue(status)
  }

  it('offers Late, recommended, and Legacy, in that order', async () => {
    serve(settingsWith({ firstSightElision: 'late' }))
    render(<TokenSavingsSettings />)
    const sel = (await screen.findByTestId('hr-first-sight-select')) as HTMLSelectElement
    expect([...sel.querySelectorAll('option')].map((o) => o.getAttribute('value'))).toEqual(['late', 'legacy'])
    expect(sel.querySelector('option[value="late"]')).toHaveTextContent('recommended')
    expect(sel.querySelector('option[value="late"]')).toHaveTextContent('40,000')
    expect(sel.querySelector('option[value="legacy"]')).toHaveTextContent('Legacy')
  })

  it('shows Late for settings that do not carry the field, which is what the app does for them', async () => {
    serve(settingsWith())
    render(<TokenSavingsSettings />)
    expect(((await screen.findByTestId('hr-first-sight-select')) as HTMLSelectElement).value).toBe('late')
  })

  it('shows what the settings hold', async () => {
    serve(settingsWith({ firstSightElision: 'legacy' }), statusWith({ selectedFirstSight: 'legacy', effectiveFirstSight: 'legacy' }))
    render(<TokenSavingsSettings />)
    expect(((await screen.findByTestId('hr-first-sight-select')) as HTMLSelectElement).value).toBe('legacy')
  })

  it('sends the choice alone, as a one-key patch', async () => {
    serve(settingsWith({ firstSightElision: 'late' }))
    tp().tokenSavingsSetSettings = vi.fn().mockResolvedValue(settingsWith({ firstSightElision: 'legacy' }))
    render(<TokenSavingsSettings />)
    fireEvent.change(await screen.findByTestId('hr-first-sight-select'), { target: { value: 'legacy' } })
    await waitFor(() => expect(tp().tokenSavingsSetSettings).toHaveBeenCalledWith({ firstSightElision: 'legacy' }))
    expect(tp().tokenSavingsSetSettings).toHaveBeenCalledTimes(1)
    expect(((await screen.findByTestId('hr-first-sight-select')) as HTMLSelectElement).value).toBe('legacy')
  })

  it('says honestly what it does, what is modeled, who measured it and what it cannot see', async () => {
    serve(settingsWith({ firstSightElision: 'late' }))
    render(<TokenSavingsSettings />)
    const n = await screen.findByTestId('hr-first-sight-note')
    // Whose figures: one machine's, and the model they differ by.
    expect(n).toHaveTextContent('On the author’s machine, since late August')
    expect(n).toHaveTextContent('about two thirds')
    expect(n).toHaveTextContent('about 69% on Opus 5.5 and 44% on Sonnet 5.5')
    expect(n).toHaveTextContent('whole extra turn')
    expect(n).toHaveTextContent('40,000 characters')
    // What it is worth: about 10%, where the model asks that often, less where it asks less, a cost below.
    expect(n).toHaveTextContent('saves about 10% of the bill where the model asks that often')
    expect(n).toHaveTextContent('It saves less where the model asks for fewer results back, and it costs a little below roughly a third to a half')
    expect(n).toHaveTextContent('a modeled figure from one person’s history, not a promise for your work')
    expect(n).not.toHaveTextContent('11.7%')
    expect(n).toHaveTextContent('repeats are still collapsed')
    expect(n).toHaveTextContent('retrieve_full')
    expect(n).toHaveTextContent('cannot measure')
    expect(n).toHaveTextContent('quality')
    // What the model sees: at least as much as under Legacy, and all of anything under the floor the first
    // time it appears. Not "the whole of every result under 40,000 characters": a repeat is a reference, a
    // near-repeat a patch, and old history ages out, under Late as under Legacy.
    expect(n).toHaveTextContent('at least as much of every result as under Legacy, and every result under 40,000 characters whole the first time it appears')
    expect(n).toHaveTextContent('a repeat of one already shown is a reference to it, a near-repeat a patch against it, and old history in a long conversation ages out, as under Legacy')
    expect(n).not.toHaveTextContent('the whole of every result')
    expect(n).not.toHaveTextContent('never less')
    // What the tier still does under Late, and the part of the result sizes it actually reaches. It is NOT "only"
    // the cut of the big results: the tier's floor also sets the size from which a repeat becomes a reference and a
    // near-repeat a patch (tests/electron/headroomLatePolicy.test.ts holds that sentence to the rewriter).
    expect(n).toHaveTextContent('Under Late the Aggressiveness setting still decides how hard a result of 40,000 characters or more is cut, and the size from which a repeat becomes a reference and a near-repeat a patch')
    expect(n).not.toHaveTextContent('only changes how hard')
    expect(n).not.toHaveTextContent('setting only')
    expect(n).toHaveTextContent('Claude Code already trims long command output to about 30,000 characters itself, so in practice Late mostly shortens large file reads and fetched pages')
    // The holdout, as it really is chosen, and where the card is.
    expect(n).toHaveTextContent('one distinct opening message in ten')
    // Where it is: in the receipt section, which is not "just under the headline" (three more blocks come first).
    expect(n).toHaveTextContent('Elision health card, in the receipt section near the top of this tab, above the proxy settings')
    expect(n).not.toHaveTextContent('just under the headline')
    expect(n).not.toHaveTextContent('card below')
    expect(n).toHaveTextContent('next time Termpolis starts')
  })

  // The note and the guide say where the Elision health card is: in the receipt section near the top of the tab, above
  // the proxy settings. It is not "just under the headline": the denominators, the floor check, the cache and depth lines
  // and the store-health notices come between them, so the order is held, and the sentence says no more than the order.
  it('puts the Elision health card under the headline receipt and above the proxy settings, where the note says', async () => {
    serve(settingsWith({ firstSightElision: 'late' }))
    const { container } = render(<TokenSavingsSettings />)
    const card = await screen.findByTestId('hr-elision-health')
    const proxyNote = await screen.findByTestId('hr-proxy-note')
    const headline = container.querySelector('.hr-unified-receipt') as HTMLElement
    expect(headline).not.toBeNull()
    const before = (a: Node, b: Node): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    expect(before(headline, card)).toBe(true)
    expect(before(card, proxyNote)).toBe(true)
  })

  // Two checkboxes sit under the Late/Legacy select. Their notes used to say "the setting above" (which is
  // now Shorten tool results, not Aggressiveness) and "Everything else here is free" (switching Late and
  // Legacy also costs a one-off prompt-cache rebuild for a resumed session).
  it('names the setting the savings-floor checkbox is relative to, and does not call everything else on the page free', async () => {
    serve()
    render(<TokenSavingsSettings />)
    const floor = (await screen.findByTestId('hr-toggle-floor')).closest('label') as HTMLElement
    expect(floor).toHaveTextContent('Only ever compresses harder than the Aggressiveness setting, never softer')
    expect(floor).not.toHaveTextContent('the setting above')
    const decay = screen.getByTestId('hr-toggle-decay').closest('label') as HTMLElement
    expect(decay).toHaveTextContent('Most of the rest here is free; this one pays a one-off prompt-cache rebuild')
    expect(decay).not.toHaveTextContent('Everything else here is free')
  })

  it('lists what the proxy shortens without leading with Bash, which Claude Code already trims, and gives the size from which under each policy', async () => {
    serve(settingsWith({ firstSightElision: 'late' }))
    render(<TokenSavingsSettings />)
    const n = await screen.findByTestId('hr-proxy-note')
    expect(n).toHaveTextContent('large file reads, fetched pages, search dumps and MCP results, and command output where Claude Code has not already trimmed it, which it does at about 30,000 characters')
    expect(n).toHaveTextContent('from 40,000 characters under Late, the default, and from the size of the tier under Legacy')
    expect(n).not.toHaveTextContent('Read/Bash')
  })

  // The Late/Legacy select measured 359 px, wider than the 360 px pane at the narrowest window with the sidebar open (and
  // wider than the room beside its label). It may not be wider than the label it sits in: it shrinks and shows the chosen
  // option cut off. jsdom lays nothing out, so what is held is the class that carries the limit.
  it('cannot be wider than the pane it sits in', async () => {
    serve(settingsWith({ firstSightElision: 'late' }))
    render(<TokenSavingsSettings />)
    const select = await screen.findByTestId('hr-first-sight-select')
    expect(select.className.split(/\s+/)).toContain('max-w-full')
  })

  it('says what is running when it matches what is chosen', async () => {
    serve()
    render(<TokenSavingsSettings />)
    const s = await screen.findByTestId('hr-first-sight-status')
    expect(s).toHaveTextContent('Running: Late.')
    expect(s).not.toHaveTextContent('next time')
    // A change of what is running is announced to a screen reader, and the status says whether it is waiting.
    expect(s.getAttribute('role')).toBe('status')
    expect(s.getAttribute('data-pending')).toBe('false')
  })

  it('says what is running and what will run when a change is waiting for the next start', async () => {
    serve(settingsWith({ firstSightElision: 'legacy' }), statusWith({ selectedFirstSight: 'legacy', effectiveFirstSight: 'late' }))
    render(<TokenSavingsSettings />)
    const s = await screen.findByTestId('hr-first-sight-status')
    expect(s).toHaveTextContent('Running: Late.')
    expect(s).toHaveTextContent('Legacy applies the next time Termpolis starts')
    expect(s.getAttribute('data-pending')).toBe('true')
  })

  it('says it the other way round too', async () => {
    serve(settingsWith({ firstSightElision: 'late' }), statusWith({ selectedFirstSight: 'late', effectiveFirstSight: 'legacy' }))
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-first-sight-status')).toHaveTextContent('Late applies the next time Termpolis starts')
  })

  it('shows no status for a main process that does not report one, or for a failed read', async () => {
    serve(settingsWith(), { success: true, data: { enabled: true, running: true, healthy: true, bypassVar: null, selectedMode: 'aggressive', effectiveMode: 'aggressive' } } as never)
    const { unmount } = render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-first-sight-select')
    expect(screen.queryByTestId('hr-first-sight-status')).toBeNull()
    unmount()
    serve(settingsWith(), { success: false, error: 'nope' } as never)
    render(<TokenSavingsSettings />)
    await screen.findByTestId('hr-first-sight-select')
    expect(screen.queryByTestId('hr-first-sight-status')).toBeNull()
  })

  it('says on the proxy card which sizes of result are shortened', async () => {
    serve()
    render(<TokenSavingsSettings />)
    const card = (await screen.findByTestId('hr-toggle-proxy')).closest('.hr-proxy-receipt') as HTMLElement
    expect(card).toHaveTextContent('from 40,000 characters')
    expect(card).not.toHaveTextContent('shrinks tool-result text (large')
  })

  it('says on the status line that tool results are left whole until the floor, when Late is what runs', async () => {
    serve(settingsWith(), statusWith())
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Running at the Aggressive tier'))
    expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('left whole until 40,000 characters (Late)')
  })

  it('says it differently when Legacy is what runs', async () => {
    serve(settingsWith({ firstSightElision: 'legacy' }), statusWith({ selectedFirstSight: 'legacy', effectiveFirstSight: 'legacy' }))
    render(<TokenSavingsSettings />)
    await waitFor(() => expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('Running at the Aggressive tier'))
    expect(screen.getByTestId('hr-proxy-status')).toHaveTextContent('shortened from the size of the tier (Legacy)')
  })

  it('no longer promises a 50% savings floor without saying it is Legacy only', async () => {
    serve()
    render(<TokenSavingsSettings />)
    const box = (await screen.findByTestId('hr-toggle-floor')).closest('label') as HTMLElement
    expect(box).toHaveTextContent('Legacy')
    expect(box).toHaveTextContent('Late removes less tool text on purpose')
    expect(box.textContent).not.toMatch(/^\s*Hold a 50% savings floor —/)
  })

  it('says the floor check counts only the requests that ran the old behavior', async () => {
    tp().tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({
      success: true,
      data: { session: unifiedTotals(), cumulative: unifiedTotals({ worstSavedPct: 18, belowFloorRequests: 7, floorEligibleRequests: 400 }) },
    })
    serve()
    render(<TokenSavingsSettings />)
    const f = await screen.findByTestId('hr-floor-evidence')
    expect(f).toHaveTextContent('Legacy')
    expect(f).toHaveTextContent('holdout')
    expect(f).toHaveTextContent('Late is not held to a floor')
    expect(f).toHaveTextContent('of 400 substantial requests')
  })
})

describe('TokenSavingsSettings — the first-sight policy when the proxy is not acting', () => {
  const tp = () => (window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis
  const settings = (over: Record<string, unknown> = {}) => ({
    success: true,
    data: { enabled: true, wireProxy: true, mode: 'aggressive', steering: true, thinkingCap: 0, adaptiveSteering: true, floorControl: true, prefixDecay: true, firstSightElision: 'late', ...over },
  })
  const status = (over: Record<string, unknown> = {}) => ({
    success: true,
    data: { enabled: true, running: true, healthy: true, bypassVar: null, selectedMode: 'aggressive', effectiveMode: 'aggressive', selectedFirstSight: 'late', effectiveFirstSight: 'late', ...over },
  })
  const serve = (s: ReturnType<typeof settings>, st: ReturnType<typeof status>): void => {
    tp().tokenSavingsGetSettings = vi.fn().mockResolvedValue(s)
    tp().tokenSavingsGetProxyStatus = vi.fn().mockResolvedValue(st)
  }

  it.each([
    ['the proxy is switched off', { enabled: false }],
    ['it has stepped aside for the user\u2019s own route', { bypassVar: 'ANTHROPIC_BASE_URL' }],
    ['it is not running', { running: false }],
    ['it is not healthy', { healthy: false }],
  ])('does not say Late is running when %s: there is nothing for it to act on', async (_why, over) => {
    serve(settings(), status(over))
    render(<TokenSavingsSettings />)
    const s = await screen.findByTestId('hr-first-sight-status')
    expect(s).toHaveTextContent('Not in effect right now')
    expect(s).toHaveTextContent('off, stepping aside or not running')
    expect(s).not.toHaveTextContent('Running:')
    expect(s.getAttribute('data-live')).toBe('false')
    expect(s.getAttribute('data-pending')).toBe('false')
  })

  it('still says a change is waiting for the next start while the proxy is not acting', async () => {
    serve(settings({ firstSightElision: 'legacy' }), status({ enabled: false, selectedFirstSight: 'legacy', effectiveFirstSight: 'late' }))
    render(<TokenSavingsSettings />)
    const s = await screen.findByTestId('hr-first-sight-status')
    expect(s).toHaveTextContent('Not in effect right now')
    expect(s).toHaveTextContent('Legacy applies the next time Termpolis starts')
    expect(s.getAttribute('data-pending')).toBe('true')
  })

  it('says Running when it is acting, and marks it live', async () => {
    serve(settings(), status())
    render(<TokenSavingsSettings />)
    const s = await screen.findByTestId('hr-first-sight-status')
    expect(s).toHaveTextContent('Running: Late.')
    expect(s.getAttribute('data-live')).toBe('true')
  })
})

describe('TokenSavingsSettings — the retrieval notices in the singular', () => {
  it('says "call" and "original was" when there is exactly one of each', async () => {
    ;(window as unknown as { termpolis: Record<string, ReturnType<typeof vi.fn>> }).termpolis.tokenSavingsGetUnifiedReceipt = vi.fn().mockResolvedValue({
      success: true,
      data: {
        session: unifiedTotals({ unbackedEvictions: 1 }),
        cumulative: unifiedTotals({ retrieveMisses: 1, retrieveExpired: 1, retrieveUnknownTokens: 0, retrieveBadTokens: 0 }),
      },
    })
    render(<TokenSavingsSettings />)
    expect(await screen.findByTestId('hr-retrieve-misses')).toHaveTextContent('1 retrieve_full call asked')
    expect(screen.getByTestId('hr-unbacked-evictions')).toHaveTextContent('1 cached original was dropped')
    expect(screen.getByTestId('hr-retrieve-expired')).toHaveTextContent('1 retrieve_full call asked')
  })
})

describe('TokenSavingsSettings — Automatic fresh session', () => {
  afterEach(() => { localStorage.removeItem(AUTO_RELAY_KEY) })

  it('is on by default and says what it does and how to stop it', async () => {
    localStorage.removeItem(AUTO_RELAY_KEY)
    render(<TokenSavingsSettings />)
    const box = await screen.findByTestId('hr-toggle-auto-relay') as HTMLInputElement
    expect(box.checked).toBe(true)
    const note = screen.getByTestId('hr-auto-relay-note')
    expect(note).toHaveTextContent('counts down 10 seconds. Typing never stops your work: a key only makes it wait until you step away, and Not now stops it')
    expect(note).toHaveTextContent('Go back')
    expect(note).toHaveTextContent('never in a swarm')
  })

  it('turning it off and on again is remembered for every terminal', async () => {
    render(<TokenSavingsSettings />)
    const box = await screen.findByTestId('hr-toggle-auto-relay') as HTMLInputElement
    fireEvent.click(box)
    expect(box.checked).toBe(false)
    expect(localStorage.getItem(AUTO_RELAY_KEY)).toBe('off')
    expect(autoRelayOn()).toBe(false)
    fireEvent.click(box)
    expect(box.checked).toBe(true)
    expect(localStorage.getItem(AUTO_RELAY_KEY)).toBe('on')
    expect(autoRelayOn()).toBe(true)
  })

  it('opens unchecked when it was turned off before', async () => {
    localStorage.setItem(AUTO_RELAY_KEY, 'off')
    render(<TokenSavingsSettings />)
    expect((await screen.findByTestId('hr-toggle-auto-relay') as HTMLInputElement).checked).toBe(false)
  })
})
