// typingHold.ts (OF-24 P2, typing priority)
//
// The world's frames and the terminal's typed keys are drawn on the same page thread. While a person types in a
// terminal with the world open beside it, a key must reach the screen before the city's next looping frame. So a key
// typed in a terminal (an `.xterm` element; the page's own keydown, the same on every OS) with the pointer not on the
// world holds the world: its looping motions stand where they are and changes are drawn at a slower pace
// (threeRenderer.setTypingHold). TYPING_HOLD_MS after the last key, or as soon as the pointer comes onto the world,
// it lets go. It never reads which key was typed beyond telling a lone modifier from typing.

/** The world stays held this long after the last key typed in a terminal. */
export const TYPING_HOLD_MS = 1_000

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'])

export interface TypingHold {
  held(): boolean
  dispose(): void
}

export function createTypingHold(doc: Document, world: HTMLElement, onChange: (held: boolean) => void): TypingHold {
  let held = false
  let pointerOn = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  const set = (on: boolean): void => {
    if (on === held || disposed) return
    held = on
    try {
      onChange(on)
    } catch {
      // the view is going: nothing to hold
    }
  }
  const release = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    set(false)
  }
  const onKey = (e: KeyboardEvent): void => {
    if (pointerOn || MODIFIERS.has(e.key)) return
    const t = e.target as Element | null
    if (!t || typeof t.closest !== 'function' || !t.closest('.xterm')) return
    set(true)
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(release, TYPING_HOLD_MS)
  }
  const onEnter = (): void => {
    pointerOn = true
    release()
  }
  const onLeave = (): void => {
    pointerOn = false
  }
  doc.addEventListener('keydown', onKey, true)
  world.addEventListener('pointerenter', onEnter)
  world.addEventListener('pointerleave', onLeave)
  return {
    held: () => held,
    dispose() {
      if (disposed) return
      if (timer !== null) clearTimeout(timer)
      timer = null
      disposed = true
      doc.removeEventListener('keydown', onKey, true)
      world.removeEventListener('pointerenter', onEnter)
      world.removeEventListener('pointerleave', onLeave)
    },
  }
}
