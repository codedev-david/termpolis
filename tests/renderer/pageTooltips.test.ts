// The tooltips drawn in the page, in place of the ones the browser opens a small window of its own for (Windows): the
// title is blank while the mouse is on it, pressed or not, so no window opens, and it is back the moment the mouse leaves.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installPageTooltips } from '../../src/renderer/src/lib/pageTooltips'

let off: () => void
const tip = (): HTMLElement | null => document.querySelector('.page-tooltip')
const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const over = (e: Element, x = 40, y = 40): void => { e.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: x, clientY: y })) }
const move = (e: Element, x = 41, y = 41): void => { e.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y })) }
/** A mutation is reported in a microtask. */
const told = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve() }

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = `
    <div id="row" title="The row"><button id="save" title="Save the file"><i id="icon"></i></button><span id="plain">words</span></div>
    <button id="named" title="Closes it (Esc)">Close</button>
    <button id="labelled" title="Copies it" aria-label="Copy"></button>
    <div title="Outer"><span id="blank" title="">none</span></div>
    <p id="bare">nothing</p>
    <svg id="map"><g><title>Whole map</title><rect id="part"><title>billing</title></rect></g></svg>`
  off = installPageTooltips()
})
afterEach(() => { off(); vi.useRealTimers(); document.body.innerHTML = '' })

describe('page tooltips', () => {
  it('blanks the title at once, shows its words after half a second, and gives the title back when the mouse leaves', () => {
    over(el('icon'))
    expect(el('save').getAttribute('title')).toBe('')
    expect(tip()).toBeNull()
    vi.advanceTimersByTime(499)
    expect(tip()).toBeNull()
    vi.advanceTimersByTime(1)
    expect(tip()).toHaveTextContent('Save the file')
    over(el('bare'))
    expect(tip()).toBeNull()
    expect(el('save').getAttribute('title')).toBe('Save the file')
  })
  it('shows the nearest title, and goes from one to the next', () => {
    over(el('save'))
    over(el('plain'))
    expect(el('save').getAttribute('title')).toBe('Save the file')
    expect(el('row').getAttribute('title')).toBe('')
    vi.advanceTimersByTime(500)
    expect(tip()).toHaveTextContent('The row')
  })
  it('an empty title shows nothing, not even the one around it', () => {
    over(el('blank'))
    vi.advanceTimersByTime(500)
    expect(tip()).toBeNull()
  })
  it('a press puts it away and leaves the title blank, for the browser would open its own; nothing more is shown until the mouse has left', () => {
    over(el('save'))
    vi.advanceTimersByTime(500)
    el('save').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(tip()).toBeNull()
    expect(el('save').getAttribute('title')).toBe('')
    move(el('save'))
    expect(el('save').getAttribute('title')).toBe('')
    vi.advanceTimersByTime(2000)
    expect(tip()).toBeNull()
    over(el('bare'))
    expect(el('save').getAttribute('title')).toBe('Save the file')
    over(el('save'))
    vi.advanceTimersByTime(500)
    expect(tip()).not.toBeNull()
  })
  it('a press that gives the control a new title blanks that one too, and it has it once the mouse leaves', async () => {
    over(el('save'))
    el('save').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    el('save').setAttribute('title', 'Saved')
    await told()
    expect(el('save').getAttribute('title')).toBe('')
    vi.advanceTimersByTime(500)
    expect(tip()).toBeNull()
    over(el('bare'), 90, 90)
    expect(el('save').getAttribute('title')).toBe('Saved')
  })
  it('a control that a press puts under the still mouse is blank and shows nothing until the mouse moves on', () => {
    over(el('save'))
    el('save').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    over(el('named'))
    expect(el('named').getAttribute('title')).toBe('')
    vi.advanceTimersByTime(500)
    expect(tip()).toBeNull()
    over(el('labelled'), 90, 90)
    vi.advanceTimersByTime(500)
    expect(tip()).toHaveTextContent('Copies it')
  })
  it.each([
    ['a key', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))],
    ['the wheel', () => document.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))],
    ['the window losing the focus', () => window.dispatchEvent(new Event('blur'))],
    ['ten seconds', () => vi.advanceTimersByTime(10_000)],
  ])('%s hides it and leaves the title blank under the mouse', (_, act) => {
    over(el('save'))
    vi.advanceTimersByTime(500)
    expect(tip()).not.toBeNull()
    act()
    expect(tip()).toBeNull()
    expect(el('save').getAttribute('title')).toBe('')
  })
  it('the mouse leaving the window hides it and gives the title back', () => {
    over(el('save'))
    vi.advanceTimersByTime(500)
    document.documentElement.dispatchEvent(new MouseEvent('mouseleave'))
    expect(tip()).toBeNull()
    expect(el('save').getAttribute('title')).toBe('Save the file')
  })
  it('a title the app changes under the mouse is the one shown and the one given back', async () => {
    over(el('save'))
    vi.advanceTimersByTime(500)
    el('save').setAttribute('title', 'Saved')
    await told()
    expect(el('save').getAttribute('title')).toBe('')
    expect(tip()).toHaveTextContent('Saved')
    over(el('bare'))
    expect(el('save').getAttribute('title')).toBe('Saved')
  })
  it('a title changed and left before the page heard of it is kept', () => {
    over(el('save'))
    el('save').setAttribute('title', 'Saved')
    over(el('bare'))
    expect(el('save').getAttribute('title')).toBe('Saved')
  })
  it('a title the app takes away under the mouse stays away', async () => {
    over(el('save'))
    vi.advanceTimersByTime(500)
    el('save').removeAttribute('title')
    await told()
    expect(tip()).toBeNull()
    over(el('bare'))
    expect(el('save').hasAttribute('title')).toBe(false)
  })
  it('a title the app empties under the mouse stays empty, heard of or not', async () => {
    over(el('save'))
    el('save').setAttribute('title', '')
    await told()
    over(el('named'))
    el('named').setAttribute('title', '')
    over(el('bare'))
    expect(el('save').getAttribute('title')).toBe('')
    expect(el('named').getAttribute('title')).toBe('')
  })
  it('a finger on the screen is not a mouse: nothing is blanked or shown', () => {
    el('save').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch' }))
    vi.advanceTimersByTime(500)
    expect(tip()).toBeNull()
    expect(el('save').getAttribute('title')).toBe('Save the file')
  })
  it('shows nothing for a control that went away while the mouse rested on it', () => {
    over(el('save'))
    el('save').remove()
    vi.advanceTimersByTime(500)
    expect(tip()).toBeNull()
  })
  it('a control known only by its title keeps its name while the title is blank; one with a name keeps its description', () => {
    over(el('save'))
    expect(el('save')).toHaveAttribute('aria-label', 'Save the file')
    over(el('named'))
    expect(el('save')).not.toHaveAttribute('aria-label')
    expect(el('named')).not.toHaveAttribute('aria-label')
    expect(el('named')).toHaveAttribute('aria-description', 'Closes it (Esc)')
    over(el('labelled'))
    expect(el('named')).not.toHaveAttribute('aria-description')
    expect(el('labelled')).toHaveAttribute('aria-label', 'Copy')
    expect(el('labelled')).toHaveAttribute('aria-description', 'Copies it')
  })
  it('the flat map: a drawn part shows its own title, and has it back after', () => {
    over(el('part'))
    expect(el('part').querySelector('title')!.textContent).toBe('')
    vi.advanceTimersByTime(500)
    expect(tip()).toHaveTextContent('billing')
    over(el('bare'))
    expect(el('part').querySelector('title')!.textContent).toBe('billing')
  })
  it('stays inside the window: left of the right edge, and above the mouse at the bottom', () => {
    const size = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 50 } as DOMRect)
    over(el('save'), window.innerWidth - 10, window.innerHeight - 10)
    vi.advanceTimersByTime(500)
    size.mockRestore()
    expect(parseFloat(tip()!.style.left)).toBe(window.innerWidth - 204)
    expect(parseFloat(tip()!.style.top)).toBe(window.innerHeight - 10 - 50 - 6)
  })
  it('taken off again, it gives the title back and does nothing more', () => {
    over(el('save'))
    off()
    expect(el('save').getAttribute('title')).toBe('Save the file')
    over(el('save'))
    expect(el('save').getAttribute('title')).toBe('Save the file')
  })
})
