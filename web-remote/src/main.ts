import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { openIdbStore } from './core/idb'
import { DEFAULT_KDF } from './core/vault'
import type { SocketLike } from './core/wire'
import { App, type BrowserEnv } from './ui/app'
import { h } from './ui/dom'

function fatal(root: HTMLElement, title: string, body: string): void {
  root.appendChild(h('div', { class: 'page' }, h('div', { class: 'card' }, h('h2', {}, title), h('p', {}, body))))
}

async function main(): Promise<void> {
  const root = document.getElementById('app')
  if (root === null) return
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
