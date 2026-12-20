/** Tiny element builder. Everything the desktop sends (terminal names, folder
 *  names, status summaries) reaches the page through here as a text node, never
 *  as markup: there is deliberately no way to pass HTML, and `style` is refused
 *  because the page's CSP has no inline styles. */

export type Child = Node | string | null | false | undefined
export type Props = Record<string, string | boolean | ((event: Event) => void) | undefined>

const REFUSED = new Set(['style', 'innerhtml', 'outerhtml', 'srcdoc'])

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || REFUSED.has(name.toLowerCase())) continue
    if (typeof value === 'function') {
      el.addEventListener(name.replace(/^on/, '').toLowerCase(), value)
    } else if (typeof value === 'boolean') {
      if (value) el.setAttribute(name, '')
    } else {
      el.setAttribute(name, value)
    }
  }
  append(el, children)
  return el
}

export function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === false || child === undefined) continue
    parent.appendChild(typeof child === 'string' ? document.createTextNode(child) : child)
  }
}

export function replaceChildren(parent: Element, ...children: Child[]): void {
  while (parent.firstChild !== null) parent.removeChild(parent.firstChild)
  append(parent, children)
}
