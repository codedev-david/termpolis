// The tooltips of every `title`, drawn in the page. The browser draws its own in a small window it opens and closes each
// time; on Windows, with every processor busy, the thread that draws the whole app waited for such a window to go, and the
// picture stood still for seconds. So the title under the mouse is blanked, which opens no window, its words are shown
// here, and it is given back as soon as the mouse leaves. A press gives nothing back: the browser would open its own for a
// title that comes back under a resting mouse.

const SHOW_MS = 500
const HIDE_MS = 10_000
const GAP = 4

/** The <title> an SVG part carries as its first child, which counts as its title. */
const titleChild = (el: Element): Element | null =>
  el instanceof SVGElement && el.firstElementChild?.tagName.toLowerCase() === 'title' ? el.firstElementChild : null
const read = (el: Element): string | null => titleChild(el)?.textContent ?? el.getAttribute('title')
const write = (el: Element, text: string): void => {
  const child = titleChild(el)
  if (child) child.textContent = text
  else el.setAttribute('title', text)
}
/** The nearest element with a title, an empty one included: that one says "none here", as the browser takes it. */
function titled(from: EventTarget | null): Element | null {
  let el = from instanceof Element ? from : null
  while (el && read(el) === null) el = el.parentElement
  return el
}
/** Whether a screen reader has a name for it besides the title. */
const named = (el: Element): boolean =>
  el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || !!el.textContent?.trim() || !!(el as HTMLInputElement).labels?.length

/** Starts drawing them; returns the way to stop. */
export function installPageTooltips(): () => void {
  /** The element under the mouse whose title is blank now, and the title it gets back. */
  let host: Element | null = null
  let text = ''
  /** What stands in for the blank title, for a screen reader. */
  let aria: 'aria-label' | 'aria-description' | null = null
  /** Pressed, or put away by a key: nothing is shown until the mouse has left. */
  let done = false
  let x = 0
  let y = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let bubble: HTMLElement | null = null

  const hide = (): void => {
    clearTimeout(timer)
    bubble?.remove()
    bubble = null
  }
  const show = (): void => {
    hide()
    if (!host?.isConnected) return
    bubble = document.createElement('div')
    bubble.className = 'page-tooltip'
    // The control says these words itself.
    bubble.setAttribute('aria-hidden', 'true')
    bubble.textContent = text
    document.body.append(bubble)
    const { width, height } = bubble.getBoundingClientRect()
    const below = y + 20
    bubble.style.left = `${Math.max(GAP, Math.min(x, window.innerWidth - width - GAP))}px`
    bubble.style.top = `${below + height + GAP <= window.innerHeight ? below : Math.max(GAP, y - height - 6)}px`
    timer = setTimeout(() => { done = true; hide() }, HIDE_MS)
  }

  const dropAria = (): void => {
    if (host && aria && host.getAttribute(aria) === text) host.removeAttribute(aria)
    aria = null
  }
  const blank = (el: Element, title: string): void => {
    text = title
    const as = named(el) ? 'aria-description' : 'aria-label'
    if (!el.hasAttribute(as)) { el.setAttribute(as, title); aria = as }
    write(el, '')
    changes.takeRecords()
  }
  // The app gave the control another title, or took it away, while the mouse was on it. (blank()'s own change never comes
  // here: it takes its record back.)
  const changes = new MutationObserver(() => {
    if (!host) return
    dropAria()
    const now = read(host)
    if (!now) { text = ''; hide(); return }
    blank(host, now)
    if (bubble) show()
  })
  /** Gives the title back, unless the app has changed it since. */
  const giveBack = (): void => {
    if (!host) return
    const changed = changes.takeRecords().length > 0
    changes.disconnect()
    dropAria()
    if (!changed && text !== '' && read(host) === '') write(host, text)
    host = null
    text = ''
  }
  const leave = (): void => { hide(); giveBack(); done = false }

  const onMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return
    const still = e.clientX === x && e.clientY === y
    x = e.clientX
    y = e.clientY
    const el = titled(e.target)
    if (el === host) return
    // What a press puts under a mouse that has not moved stays quiet too.
    const quiet = done && still
    leave()
    done = quiet
    const title = el && read(el)
    if (!el || !title) return
    host = el
    changes.observe(el, { attributes: true, attributeFilter: ['title'] })
    blank(el, title)
    if (!done) timer = setTimeout(show, SHOW_MS)
  }
  const putAway = (): void => { done = true; hide() }

  // Pointer events, which a disabled control gets too.
  const on = { capture: true, passive: true }
  document.addEventListener('pointerover', onMove, on)
  document.addEventListener('pointermove', onMove, on)
  document.addEventListener('pointerdown', putAway, on)
  document.addEventListener('keydown', putAway, on)
  document.addEventListener('wheel', putAway, on)
  document.documentElement.addEventListener('mouseleave', leave)
  window.addEventListener('blur', putAway)
  return () => {
    leave()
    document.removeEventListener('pointerover', onMove, on)
    document.removeEventListener('pointermove', onMove, on)
    document.removeEventListener('pointerdown', putAway, on)
    document.removeEventListener('keydown', putAway, on)
    document.removeEventListener('wheel', putAway, on)
    document.documentElement.removeEventListener('mouseleave', leave)
    window.removeEventListener('blur', putAway)
  }
}
