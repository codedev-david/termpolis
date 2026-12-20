import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { openIdbStore } from './core/idb'
import { isAllowedPageOrigin, WEB_REMOTE_ORIGIN } from './core/origin'
import { DEFAULT_KDF } from './core/vault'
import type { SocketLike } from './core/wire'
import { App, type BrowserEnv } from './ui/app'
import { installCspStyleBridge } from './ui/cspStyleBridge'
import { h } from './ui/dom'

function fatal(root: HTMLElement, title: string, body: string): void {
  root.appendChild(h('div', { class: 'page' }, h('div', { class: 'card' }, h('h2', {}, title), h('p', {}, body))))
}

/** This page never runs a service worker: its policy forbids one, and a worker
 *  registered on this origin could outlive an update. If one is somehow here,
 *  remove it. Best effort, and never allowed to stop the page. */
function dropServiceWorkers(): void {
  try {
    const sw = navigator.serviceWorker
    if (sw === undefined) return
    void sw
      .getRegistrations()
      .then((all) => all.forEach((registration) => void registration.unregister()))
      .catch(() => undefined)
  } catch {
    // No service workers in this browser, or a private window: nothing to remove.
  }
}

async function main(): Promise<void> {
  const root = document.getElementById('app')
  if (root === null) return
  dropServiceWorkers()
  // Before any terminal is built: xterm's inline styles must reach the page by routes
  // the strict policy allows (see the file).
  installCspStyleBridge()
  // Before anything else, before storage is touched: a copy of this page served
  // from any other address is a lookalike, and it must not ask for a pairing code
  // or a passphrase. The check is the address, not how the page looks. It stops an
  // unmodified copy only: a page someone wrote themselves does not run this. The
  // protection against that is the address in the desktop dialog, the safety words
  // and capabilities that default to none (DEPLOY.md, wire format section 14.1).
  if (!isAllowedPageOrigin(window.location.origin)) {
    root.appendChild(
      h(
        'div',
        { class: 'page' },
        h(
          'div',
          { class: 'card' },
          h('h2', {}, 'This is not the real Termpolis Remote'),
          h(
            'p',
            {},
            'Termpolis Remote only runs at one address. This page is somewhere else, so it will not ask for a pairing code or a passphrase.',
          ),
          h('p', {}, `The real address is ${WEB_REMOTE_ORIGIN}`),
          h('p', { class: 'muted small' }, 'Type that address yourself, or copy it from Termpolis on your computer.'),
        ),
      ),
    )
    return
  }
  if (typeof indexedDB === 'undefined' || typeof crypto === 'undefined' || crypto.subtle === undefined) {
    fatal(
      root,
      'This browser cannot run Termpolis Remote',
      'It needs a current version of Chrome, Edge, Firefox or Safari, on a secure (https) page.',
    )
    return
  }
  const env: BrowserEnv = {
    vaultDeps: {
      subtle: crypto.subtle,
      randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
      kdf: DEFAULT_KDF,
    },
    open: (url) => {
      const socket = new WebSocket(url)
      socket.binaryType = 'arraybuffer'
      // The relay socket only uses the handlers and send/close that SocketLike
      // names; the DOM's event-typed handlers are narrower than its own.
      return socket as unknown as SocketLike
    },
    now: () => Date.now(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (t) => window.clearTimeout(t as number),
    userAgent: navigator.userAgent,
  }
  try {
    const store = await openIdbStore(indexedDB)
    await new App(root, store, env).start()
  } catch {
    fatal(
      root,
      "Could not open this browser's storage",
      'Private windows in some browsers do not allow it. Try a normal window.',
    )
  }
}

void main()
