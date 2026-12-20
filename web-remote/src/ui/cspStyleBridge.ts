/** xterm.js draws its colours and cell sizes with <style> elements it creates and
 *  inserts at run time, and with `style="..."` attributes on the cells that use an
 *  RGB colour. This page's CSP (`style-src 'self'`) refuses both, and the page
 *  keeps that policy strict instead of adding 'unsafe-inline'.
 *
 *  What the policy does allow is CSSOM: constructable stylesheets and setting
 *  properties through `element.style`. Refusing a style element or attribute AFTER
 *  it is in the page still makes the browser report a violation, and that report
 *  is a console error, so mirroring after the fact is not enough. This guard acts
 *  BEFORE the browser sees anything inline:
 *
 *   - `setAttribute('style', text)` on an HTML element sets `element.style.cssText`
 *     instead, which is the same declarations by a route the policy allows;
 *   - a <style> element handed to `appendChild` or `insertBefore` is NOT inserted.
 *     Its text is parsed into a constructable stylesheet and adopted by the
 *     document, and kept in step with the element (xterm sets the text after the
 *     insert) until the element is removed.
 *
 *  It is installed once, before the terminal is built, and is for this page's own
 *  code and xterm only: nothing from the desktop or the relay is ever fed to it
 *  (the page's own helper `h()` refuses `style` and never builds <style>). It
 *  carries no input from outside the page; the CSS text is xterm's own output.
 *
 *  Where adoptedStyleSheets does not exist (an old browser) nothing is patched and
 *  the terminal still works, with the stock monochrome look and console noise. */

type StyleDocument = Document & { adoptedStyleSheets?: CSSStyleSheet[] }
type PageWindow = Window & typeof globalThis

const installed = new WeakSet<object>()

/** Installs the guard on `win`. Returns false (and does nothing) where the browser
 *  cannot adopt stylesheets. Calling it again on the same window is harmless. */
export function installCspStyleBridge(win: PageWindow = window): boolean {
  const doc = win.document as StyleDocument
  if (installed.has(win)) return true
  const canAdopt = typeof win.CSSStyleSheet !== 'undefined' && 'replaceSync' in win.CSSStyleSheet.prototype
  if (!canAdopt || doc.adoptedStyleSheets === undefined) return false
  installed.add(win)

  const sheets = new WeakMap<HTMLStyleElement, { sheet: CSSStyleSheet; watch: MutationObserver }>()

  const sync = (el: HTMLStyleElement, sheet: CSSStyleSheet): void => {
    sheet.replaceSync(el.textContent ?? '')
  }

  const adopt = (el: HTMLStyleElement): void => {
    if (sheets.has(el)) return
    const sheet = new win.CSSStyleSheet()
    sync(el, sheet)
    const watch = new win.MutationObserver(() => sync(el, sheet))
    watch.observe(el, { childList: true, characterData: true, subtree: true })
    sheets.set(el, { sheet, watch })
    doc.adoptedStyleSheets = [...(doc.adoptedStyleSheets ?? []), sheet]
  }

  const release = (el: HTMLStyleElement): boolean => {
    const entry = sheets.get(el)
    if (entry === undefined) return false
    entry.watch.disconnect()
    doc.adoptedStyleSheets = (doc.adoptedStyleSheets ?? []).filter((s) => s !== entry.sheet)
    sheets.delete(el)
    return true
  }

  const isStyle = (node: unknown): node is HTMLStyleElement => node instanceof win.HTMLStyleElement

  const nativeSetAttribute = win.Element.prototype.setAttribute
  win.Element.prototype.setAttribute = function (this: Element, name: string, value: string): void {
    if (this instanceof win.HTMLElement && String(name).toLowerCase() === 'style') {
      this.style.cssText = String(value)
      return
    }
    nativeSetAttribute.call(this, name, value)
  }

  const nativeAppendChild = win.Node.prototype.appendChild
  win.Node.prototype.appendChild = function <T extends Node>(this: Node, child: T): T {
    if (isStyle(child)) {
      adopt(child)
      return child
    }
    return nativeAppendChild.call(this, child) as T
  }

  const nativeInsertBefore = win.Node.prototype.insertBefore
  win.Node.prototype.insertBefore = function <T extends Node>(this: Node, child: T, before: Node | null): T {
    if (isStyle(child)) {
      adopt(child)
      return child
    }
    return nativeInsertBefore.call(this, child, before) as T
  }

  const nativeRemoveChild = win.Node.prototype.removeChild
  win.Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (isStyle(child) && release(child)) return child
    return nativeRemoveChild.call(this, child) as T
  }

  const nativeRemove = win.Element.prototype.remove
  win.Element.prototype.remove = function (this: Element): void {
    if (isStyle(this) && release(this)) return
    nativeRemove.call(this)
  }

  return true
}
