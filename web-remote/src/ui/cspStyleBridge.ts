/** xterm.js draws its colours and cell sizes with <style> elements it creates at
 *  run time and with `style="..."` attributes on the cells that use an RGB colour.
 *  This page's CSP (`style-src 'self'`) refuses both, and the page keeps that
 *  policy strict instead of adding 'unsafe-inline'.
 *
 *  What the policy does allow is CSSOM: constructable stylesheets and setting
 *  properties through `element.style`. This bridge watches the terminal's host
 *  element and re-applies, by those routes, whatever xterm tried to inject. It
 *  carries no input from outside the page: the CSS text is xterm's own output.
 *
 *  Where adoptedStyleSheets does not exist (an old browser) the terminal still
 *  works, with the stock monochrome look. */

type StyleDocument = Document & { adoptedStyleSheets?: CSSStyleSheet[] }

export function bridgeInlineStyles(host: HTMLElement): () => void {
  const doc = host.ownerDocument as StyleDocument
  const canAdopt = typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype
  const sheet = canAdopt ? new CSSStyleSheet() : null
  if (sheet !== null) doc.adoptedStyleSheets = [...(doc.adoptedStyleSheets ?? []), sheet]

  const mirrorSheets = (): void => {
    if (sheet === null) return
    const text = Array.from(host.querySelectorAll('style'))
      .map((el) => el.textContent ?? '')
      .join('\n')
    sheet.replaceSync(text)
  }

  const reapply = (el: Element): void => {
    if (!(el instanceof HTMLElement)) return
    const raw = el.getAttribute('style')
    // A refused attribute leaves the element with no parsed declarations.
    if (raw !== null && el.style.cssText === '') el.style.cssText = raw
  }

  const observer = new MutationObserver((records) => {
    let styleChanged = false
    for (const record of records) {
      if (record.type === 'attributes') {
        reapply(record.target as Element)
        continue
      }
      if (record.target instanceof HTMLStyleElement || record.target.parentNode instanceof HTMLStyleElement) {
        styleChanged = true
      }
      record.addedNodes.forEach((node) => {
        if (node instanceof HTMLStyleElement) styleChanged = true
        if (node instanceof Element) {
          reapply(node)
          node.querySelectorAll('[style]').forEach(reapply)
        }
      })
      if (record.removedNodes.length > 0) styleChanged = true
    }
    if (styleChanged) mirrorSheets()
  })
  observer.observe(host, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['style'],
  })
  mirrorSheets()

  return () => {
    observer.disconnect()
    if (sheet !== null) {
      doc.adoptedStyleSheets = (doc.adoptedStyleSheets ?? []).filter((s) => s !== sheet)
    }
  }
}
