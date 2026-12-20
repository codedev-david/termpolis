// @vitest-environment jsdom
import React from 'react'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PairingModal } from '../../src/renderer/src/components/SettingsPane/PairingModal'
import { buildQrPath } from '../../src/renderer/src/lib/qrPath'
import { WEB_REMOTE_URL } from '../../src/shared/webRemote'

/** Fixed clock: the countdown is the point of this component, and a real one
 *  makes "2:00" flake to "1:59" whenever the machine is busy. */
const NOW = 1_780_000_000_000

const offer = (over: Partial<{ qrPayload: string; expiresAt: number }> = {}) => ({
  qrPayload: JSON.stringify({ v: 2, pk: 'a'.repeat(64), room: 'b'.repeat(32), s: 'c'.repeat(64) }),
  expiresAt: NOW + 120_000,
  ...over,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('buildQrPath', () => {
  it('encodes a payload as one path over a square module grid', () => {
    const built = buildQrPath('hello termpolis')
    expect(built).not.toBeNull()
    expect(built!.size).toBeGreaterThan(20)
    // Every module is four path commands; a grid this size cannot be blank.
    expect(built!.d).toMatch(/^M\d+ \d+h1v1h-1z/)
  })

  it('gives up rather than throwing when the payload outgrows version 40', () => {
    expect(buildQrPath('x'.repeat(4000))).toBeNull()
  })
})

describe('PairingModal', () => {
  it('draws the live offer and counts down', () => {
    render(<PairingModal pairing={offer()} awaiting={false} paired={null} onClose={() => {}} />)
    const path = screen.getByTestId('pairing-qr').querySelector('path')
    expect(path?.getAttribute('d')?.length ?? 0).toBeGreaterThan(200)
    expect(screen.getByTestId('pairing-countdown').textContent).toContain('2:00')
    expect(screen.queryByTestId('pairing-expired')).toBeNull()
  })

  it('ticks the countdown down and pads the seconds', () => {
    render(<PairingModal pairing={offer()} awaiting={false} paired={null} onClose={() => {}} />)
    act(() => { vi.advanceTimersByTime(61_000) })
    expect(screen.getByTestId('pairing-countdown').textContent).toContain('0:59')
    act(() => { vi.advanceTimersByTime(54_000) })
    expect(screen.getByTestId('pairing-countdown').textContent).toContain('0:05')
  })

  it('replaces the code with an explanation once it expires', () => {
    render(<PairingModal pairing={offer()} awaiting={false} paired={null} onClose={() => {}} />)
    act(() => { vi.advanceTimersByTime(121_000) })
    expect(screen.getByTestId('pairing-expired')).toBeTruthy()
    // A dead code is worse than none: scanning it just gets the phone refused.
    expect(screen.queryByTestId('pairing-qr')).toBeNull()
  })

  it('shows the expired state when there is no offer at all', () => {
    render(<PairingModal pairing={null} awaiting={false} paired={null} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-expired')).toBeTruthy()
    expect(screen.queryByTestId('pairing-qr')).toBeNull()
  })

  it('falls back to the raw payload when the code cannot be drawn', () => {
    render(<PairingModal pairing={offer({ qrPayload: 'x'.repeat(4000) })} paired={null} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-qr-fallback')).toBeTruthy()
    expect(screen.queryByTestId('pairing-qr')).toBeNull()
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'x'.repeat(4000))
    expect(screen.getByTestId('pairing-copy')).toBeTruthy()
  })

  describe('the pairing text under the code (1.60)', () => {
    const writeText = vi.fn()
    beforeEach(() => {
      writeText.mockReset()
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    })

    it('always shows the text a phone can paste, small, under the code', () => {
      const o = offer()
      render(<PairingModal pairing={o} awaiting={false} paired={null} onClose={() => {}} />)
      expect(screen.getByTestId('pairing-qr')).toBeTruthy()
      expect(screen.getByTestId('pairing-text-value').textContent).toBe(o.qrPayload)
      expect(screen.getByTestId('pairing-text').textContent).toContain('Camera off?')
    })

    it('copies it with one click', async () => {
      writeText.mockResolvedValue(undefined)
      const o = offer()
      render(<PairingModal pairing={o} awaiting={false} paired={null} onClose={() => {}} />)
      await act(async () => { fireEvent.click(screen.getByTestId('pairing-copy')) })
      expect(writeText).toHaveBeenCalledWith(o.qrPayload)
      expect(screen.getByTestId('pairing-copy').textContent).toBe('Copied')
    })

    it('leaves the text on screen when the clipboard refuses', async () => {
      writeText.mockRejectedValue(new Error('denied'))
      render(<PairingModal pairing={offer()} awaiting={false} paired={null} onClose={() => {}} />)
      await act(async () => { fireEvent.click(screen.getByTestId('pairing-copy')) })
      expect(screen.getByTestId('pairing-copy').textContent).toBe('Copy')
      expect(screen.getByTestId('pairing-text-value')).toBeTruthy()
    })

    it('copies the fallback text too', async () => {
      writeText.mockResolvedValue(undefined)
      render(<PairingModal pairing={offer({ qrPayload: 'x'.repeat(4000) })} awaiting={false} paired={null} onClose={() => {}} />)
      await act(async () => { fireEvent.click(screen.getByTestId('pairing-copy')) })
      expect(writeText).toHaveBeenCalledWith('x'.repeat(4000))
    })
  })

  describe('confirming the words (1.60)', () => {
    const paired = { deviceId: 'dev-1', label: 'Pixel', phrase: 'a b c d' }

    it('asks whether the words match, and says what happens until then', () => {
      const onConfirm = vi.fn()
      const onReject = vi.fn()
      render(
        <PairingModal pairing={null} awaiting={false} paired={paired} onConfirm={onConfirm} onReject={onReject} onClose={() => {}} />,
      )
      expect(screen.getByTestId('pairing-confirm').textContent).toContain('can do nothing')
      fireEvent.click(screen.getByTestId('pairing-words-match'))
      expect(onConfirm).toHaveBeenCalledWith('dev-1')
      fireEvent.click(screen.getByTestId('pairing-words-differ'))
      expect(onReject).toHaveBeenCalledWith('dev-1')
    })

    it('does nothing on click when no handler is given', () => {
      render(<PairingModal pairing={null} awaiting={false} paired={paired} onClose={() => {}} />)
      fireEvent.click(screen.getByTestId('pairing-words-match'))
      fireEvent.click(screen.getByTestId('pairing-words-differ'))
      expect(screen.getByTestId('pairing-confirm')).toBeTruthy()
    })

    it('shows the outcome in place of the question', () => {
      const { rerender } = render(
        <PairingModal pairing={null} awaiting={false} paired={paired} confirmState="confirmed" onClose={() => {}} />,
      )
      expect(screen.getByTestId('pairing-confirmed')).toBeTruthy()
      expect(screen.queryByTestId('pairing-confirm')).toBeNull()
      rerender(<PairingModal pairing={null} awaiting={false} paired={paired} confirmState="rejected" onClose={() => {}} />)
      expect(screen.getByTestId('pairing-rejected')).toBeTruthy()
      expect(screen.queryByTestId('pairing-confirm')).toBeNull()
    })

    it('asks nothing when it does not know which device paired', () => {
      render(<PairingModal pairing={null} awaiting={false} paired={{ label: 'Pixel', phrase: 'a b c d' }} onClose={() => {}} />)
      expect(screen.queryByTestId('pairing-confirm')).toBeNull()
    })
  })

  it('shows the safety words to compare once a phone has paired', () => {
    render(
      <PairingModal
        pairing={offer()}
        paired={{ label: 'Pixel', phrase: 'anchor basil cobra delta' }}
        onClose={() => {}}
      />,
    )
    expect(screen.getByTestId('pairing-phrase').textContent).toBe('anchor basil cobra delta')
    expect(screen.getByTestId('pairing-paired').textContent).toContain('Pixel is paired')
    expect(screen.getByText(/Compare these words with the ones on your phone/)).toBeTruthy()
    // The offer is spent, so the code is gone even though it has not timed out.
    expect(screen.queryByTestId('pairing-qr')).toBeNull()
  })

  it('closes from the header and from the footer', () => {
    const onClose = vi.fn()
    render(<PairingModal pairing={offer()} awaiting={false} paired={null} onClose={onClose} />)
    fireEvent.click(screen.getByTestId('pairing-close'))
    fireEvent.click(screen.getByTestId('pairing-dismiss'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('labels the footer Done once paired', () => {
    render(
      <PairingModal pairing={null} awaiting={false} paired={{ label: 'Pixel', phrase: 'a b c d' }} onClose={() => {}} />,
    )
    expect(screen.getByTestId('pairing-dismiss').textContent).toBe('Done')
  })
  it('says it is asking the desktop rather than claiming the code expired', () => {
    // Same null offer, opposite meaning. The bridge mints the code in a forked
    // child, so there is always a round trip between opening this dialog and
    // having something to draw -- and "this pairing code has expired" during
    // that gap sends the user back to the button that just worked.
    render(<PairingModal pairing={null} awaiting={true} paired={null} onClose={() => {}} />)

    expect(screen.getByTestId('pairing-waiting')).toBeTruthy()
    expect(screen.queryByTestId('pairing-expired')).toBeNull()
  })

  it('draws the code as soon as one exists, waiting flag or not', () => {
    render(<PairingModal pairing={offer()} awaiting={true} paired={null} onClose={() => {}} />)

    expect(screen.getByTestId('pairing-qr')).toBeTruthy()
    expect(screen.queryByTestId('pairing-waiting')).toBeNull()
  })

  it('shows the safety words even if a code request was still outstanding', () => {
    // The phone can answer an offer before the desktop's own status round trip
    // lands. Pairing succeeded; nothing here should still be asking for a code.
    render(
      <PairingModal
        pairing={null}
        awaiting={true}
        paired={{ label: 'Pixel', phrase: 'a b c d' }}
        onClose={() => {}}
      />,
    )

    expect(screen.getByTestId('pairing-paired')).toBeTruthy()
    expect(screen.queryByTestId('pairing-waiting')).toBeNull()
  })
})

describe('PairingModal for a browser', () => {
  const WEB_CODE = 'termpolis-web:' + 'Q'.repeat(300)
  const browserOffer = (over: Partial<{ qrPayload: string; expiresAt: number; webCode: string }> = {}) => ({
    qrPayload: '',
    expiresAt: NOW + 180_000,
    webCode: WEB_CODE,
    ...over,
  })
  const writeText = vi.fn()
  beforeEach(() => {
    writeText.mockReset()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  })

  it('labels the browser dialog Beta, and leaves the phone dialog without it', () => {
    const { unmount } = render(<PairingModal browser pairing={browserOffer()} awaiting={false} paired={null} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-beta').textContent).toBe('Beta')
    unmount()
    render(<PairingModal pairing={offer()} awaiting={false} paired={null} onClose={() => {}} />)
    expect(screen.queryByTestId('pairing-beta')).toBeNull()
  })

  it('shows the code as text with a three-minute countdown, and no QR', () => {
    render(<PairingModal browser pairing={browserOffer()} awaiting={false} paired={null} onClose={() => {}} />)
    expect(screen.getByText('Pair a browser')).toBeTruthy()
    expect(screen.getByTestId('pairing-browser')).toBeTruthy()
    expect(screen.getByTestId('pairing-text-value').textContent).toBe(WEB_CODE)
    expect(screen.getByTestId('pairing-countdown').textContent).toContain('3:00')
    expect(screen.queryByTestId('pairing-qr')).toBeNull()
    expect(screen.queryByTestId('pairing-qr-fallback')).toBeNull()
    expect(screen.getByTestId('pairing-dismiss').textContent).toBe('Cancel')
  })

  it('shows the one real address with a copy button and the only-this-address line', async () => {
    writeText.mockResolvedValue(undefined)
    render(<PairingModal browser pairing={browserOffer()} awaiting={false} paired={null} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-web-address-value').textContent).toBe(WEB_REMOTE_URL)
    expect(screen.getByTestId('pairing-web-address').textContent).toContain('Only open this address.')
    await act(async () => { fireEvent.click(screen.getByTestId('pairing-copy-address')) })
    expect(writeText).toHaveBeenCalledWith(WEB_REMOTE_URL)
    expect(screen.getByTestId('pairing-copy-address').textContent).toBe('Copied')
    // The code's own copy button is a different button and still says Copy.
    expect(screen.getByTestId('pairing-copy').textContent).toBe('Copy')
  })

  it('leaves the address on screen when the clipboard refuses it', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render(<PairingModal browser pairing={browserOffer()} awaiting={false} paired={null} onClose={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByTestId('pairing-copy-address')) })
    expect(screen.getByTestId('pairing-copy-address').textContent).toBe('Copy address')
    expect(screen.getByTestId('pairing-web-address-value').textContent).toBe(WEB_REMOTE_URL)
  })

  it('shows no address in a phone dialog', () => {
    render(<PairingModal pairing={offer()} awaiting={false} paired={null} onClose={() => {}} />)
    expect(screen.queryByTestId('pairing-web-address')).toBeNull()
  })

  it('says what the browser claims and how long ago the code was made, at the words', () => {
    const paired = { deviceId: 'dev-9', label: 'Desk', claimedLabel: 'Chrome on Windows', phrase: 'a b c d', codeAgeSeconds: 42 }
    const { rerender } = render(
      <PairingModal browser pairing={null} awaiting={false} paired={paired} onClose={() => {}} />,
    )
    expect(screen.getByTestId('pairing-claimed').textContent).toContain('as reported by the browser')
    expect(screen.getByTestId('pairing-claimed-name').textContent).toBe('Chrome on Windows')
    expect(screen.getByTestId('pairing-code-age').textContent).toBe('This code was made 42 seconds ago.')
    // The words are still shown and still asked for.
    expect(screen.getByTestId('pairing-phrase').textContent).toBe('a b c d')
    rerender(<PairingModal browser pairing={null} awaiting={false} paired={{ ...paired, codeAgeSeconds: 1 }} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-code-age').textContent).toBe('This code was made 1 second ago.')
    rerender(<PairingModal browser pairing={null} awaiting={false} paired={{ ...paired, codeAgeSeconds: 61 }} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-code-age').textContent).toBe('This code was made 1 minute ago.')
    rerender(<PairingModal browser pairing={null} awaiting={false} paired={{ ...paired, codeAgeSeconds: 125 }} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-code-age').textContent).toBe('This code was made 2 minutes ago.')
  })

  it('cuts a very long browser name and leaves out the age when it is not known', () => {
    const paired = { deviceId: 'dev-9', label: 'Desk', claimedLabel: 'B'.repeat(200), phrase: 'a b c d' }
    render(<PairingModal browser pairing={null} awaiting={false} paired={paired} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-claimed-name').textContent).toBe(`${'B'.repeat(80)}…`)
    expect(screen.queryByTestId('pairing-code-age')).toBeNull()
  })

  it('shows the claimed name of a browser in full when it is short', () => {
    render(<PairingModal browser pairing={null} awaiting={false} paired={{ deviceId: 'd', label: 'Desk', claimedLabel: 'Firefox', phrase: 'a b' }} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-claimed-name').textContent).toBe('Firefox')
  })

  it('shows the claim apart from the name the user typed, and in an isolated run', () => {
    render(
      <PairingModal
        browser
        pairing={null}
        awaiting={false}
        paired={{ deviceId: 'd', label: 'My own label', claimedLabel: 'Safari', phrase: 'a b' }}
        onClose={() => {}}
      />,
    )
    // The user's own label is in the headline; the claim box holds only the browser's words.
    expect(screen.getByTestId('pairing-paired').textContent).toContain('My own label is paired.')
    expect(screen.getByTestId('pairing-claimed').textContent).not.toContain('My own label')
    expect(screen.getByTestId('pairing-claimed-name').textContent).toBe('Safari')
    // <bdi> keeps a right-to-left name from reordering the sentence around it.
    expect(screen.getByTestId('pairing-claimed-name').tagName).toBe('BDI')
  })

  it('says so when the browser did not name itself, instead of showing the user label as a claim', () => {
    render(
      <PairingModal browser pairing={null} awaiting={false} paired={{ deviceId: 'd', label: 'Desk', phrase: 'a b' }} onClose={() => {}} />,
    )
    expect(screen.getByTestId('pairing-claimed-name').textContent).toBe('The browser did not say what it is.')
    expect(screen.getByTestId('pairing-claimed').textContent).not.toContain('Desk')
  })

  it('shows no claim box for a phone', () => {
    render(<PairingModal pairing={null} awaiting={false} paired={{ deviceId: 'd', label: 'Pixel', phrase: 'a b' }} onClose={() => {}} />)
    expect(screen.queryByTestId('pairing-claimed')).toBeNull()
  })

  it('copies the browser code with one click', async () => {
    writeText.mockResolvedValue(undefined)
    render(<PairingModal browser pairing={browserOffer()} awaiting={false} paired={null} onClose={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByTestId('pairing-copy')) })
    expect(writeText).toHaveBeenCalledWith(WEB_CODE)
    expect(screen.getByTestId('pairing-copy').textContent).toBe('Copied')
  })

  it('leaves the code on screen when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render(<PairingModal browser pairing={browserOffer()} awaiting={false} paired={null} onClose={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByTestId('pairing-copy')) })
    expect(screen.getByTestId('pairing-copy').textContent).toBe('Copy')
    expect(screen.getByTestId('pairing-text-value').textContent).toBe(WEB_CODE)
  })

  it('copies an empty string rather than throwing if the code is missing', async () => {
    writeText.mockResolvedValue(undefined)
    render(
      <PairingModal browser pairing={{ qrPayload: '', expiresAt: NOW + 60_000 }} awaiting={false} paired={null} onClose={() => {}} />,
    )
    expect(screen.getByTestId('pairing-text-value').textContent).toBe('')
    await act(async () => { fireEvent.click(screen.getByTestId('pairing-copy')) })
    expect(writeText).toHaveBeenCalledWith('')
  })

  it('counts down and then says the code expired, in browser words', () => {
    render(<PairingModal browser pairing={browserOffer()} awaiting={false} paired={null} onClose={() => {}} />)
    act(() => { vi.advanceTimersByTime(121_000) })
    expect(screen.getByTestId('pairing-countdown').textContent).toContain('0:59')
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(screen.getByTestId('pairing-expired').textContent).toContain('Pair a browser again')
    expect(screen.queryByTestId('pairing-text-value')).toBeNull()
  })

  it('says it is asking the desktop while the code is on its way', () => {
    render(<PairingModal browser pairing={null} awaiting paired={null} onClose={() => {}} />)
    expect(screen.getByTestId('pairing-waiting')).toBeTruthy()
  })

  it('asks for the safety words in browser words, before anything is allowed', () => {
    const onConfirm = vi.fn()
    render(
      <PairingModal
        browser
        pairing={null}
        awaiting={false}
        paired={{ deviceId: 'dev-9', label: 'Chrome on Windows', phrase: 'a b c d' }}
        onConfirm={onConfirm}
        onClose={() => {}}
      />,
    )
    expect(screen.getByTestId('pairing-paired').textContent).toContain('Chrome on Windows is paired')
    expect(screen.getByText(/Compare these words with the ones on your browser/)).toBeTruthy()
    expect(screen.getByTestId('pairing-confirm').textContent).toContain('The browser can do nothing')
    fireEvent.click(screen.getByTestId('pairing-words-match'))
    expect(onConfirm).toHaveBeenCalledWith('dev-9')
    expect(screen.getByTestId('pairing-dismiss').textContent).toBe('Done')
  })

  it('says what happened to the browser once the words are answered', () => {
    const paired = { deviceId: 'dev-9', label: 'Chrome', phrase: 'a b c d' }
    const { rerender } = render(
      <PairingModal browser pairing={null} awaiting={false} paired={paired} confirmState="confirmed" onClose={() => {}} />,
    )
    expect(screen.getByTestId('pairing-confirmed').textContent).toContain('The browser can now')
    rerender(<PairingModal browser pairing={null} awaiting={false} paired={paired} confirmState="rejected" onClose={() => {}} />)
    expect(screen.getByTestId('pairing-rejected').textContent).toContain('The browser was removed')
  })
})
