// OF-24 P2: with the world open, a key typed in a terminal (the pointer not on the world) holds the world's looping
// motions and slows its frames for TYPING_HOLD_MS after the last key, so the page's thread shows the key first. The
// signal is the page's own keydown, so it is the same on every OS (Windows keys go straight to the pty host and never
// pass main's write handler first).
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTypingHold, TYPING_HOLD_MS } from '../../../src/renderer/src/world/engine/typingHold'

let world: HTMLElement
let term: HTMLElement
let input: HTMLTextAreaElement
let other: HTMLInputElement
beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ''
  world = document.createElement('div')
  term = document.createElement('div')
  term.className = 'xterm'
  input = document.createElement('textarea')
  input.className = 'xterm-helper-textarea'
  term.appendChild(input)
  other = document.createElement('input')
  document.body.append(world, term, other)
})
afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const key = (target: HTMLElement, k = 'a') => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))

describe('createTypingHold', () => {
  it('holds from a key in a terminal until TYPING_HOLD_MS after the last one', () => {
    expect(TYPING_HOLD_MS).toBe(1_000)
    const seen: boolean[] = []
    const t = createTypingHold(document, world, (on) => seen.push(on))
    key(input)
    expect(seen).toEqual([true])
    expect(t.held()).toBe(true)
    vi.advanceTimersByTime(600)
    key(input)
    vi.advanceTimersByTime(TYPING_HOLD_MS - 1)
    expect(seen).toEqual([true]) // one change per hold, not one per key
    vi.advanceTimersByTime(1)
    expect(seen).toEqual([true, false])
    expect(t.held()).toBe(false)
    t.dispose()
  })

  it('a key anywhere else, or with the pointer on the world, does not hold', () => {
    const seen: boolean[] = []
    const t = createTypingHold(document, world, (on) => seen.push(on))
    key(other)
    key(world)
    world.dispatchEvent(new PointerEvent('pointerenter'))
    key(input)
    expect(seen).toEqual([])
    world.dispatchEvent(new PointerEvent('pointerleave'))
    key(input)
    expect(seen).toEqual([true])
    // The pointer coming onto the world lets go at once: the person is looking at it.
    world.dispatchEvent(new PointerEvent('pointerenter'))
    expect(seen).toEqual([true, false])
    t.dispose()
  })

  it('a modifier alone is not typing', () => {
    const seen: boolean[] = []
    const t = createTypingHold(document, world, (on) => seen.push(on))
    for (const k of ['Shift', 'Control', 'Alt', 'Meta']) key(input, k)
    expect(seen).toEqual([])
    t.dispose()
  })

  it('dispose removes every listener and timer, and tells nothing after', () => {
    const seen: boolean[] = []
    const t = createTypingHold(document, world, (on) => seen.push(on))
    key(input)
    t.dispose()
    expect(vi.getTimerCount()).toBe(0)
    key(input)
    vi.advanceTimersByTime(TYPING_HOLD_MS * 2)
    expect(seen).toEqual([true])
  })

  it('dispose twice is the same as once, and a key on a target that is not an element holds nothing', () => {
    const seen: boolean[] = []
    const t = createTypingHold(document, world, (on) => seen.push(on))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) // the target is the document
    expect(t.held()).toBe(false)
    key(input)
    expect(t.held()).toBe(true)
    t.dispose()
    expect(() => t.dispose()).not.toThrow()
    expect(vi.getTimerCount()).toBe(0)
    expect(seen).toEqual([true])
  })

  it('a listener that throws breaks nothing', () => {
    const t = createTypingHold(document, world, () => {
      throw new Error('renderer gone')
    })
    expect(() => key(input)).not.toThrow()
    expect(() => vi.advanceTimersByTime(TYPING_HOLD_MS)).not.toThrow()
    t.dispose()
  })
})
