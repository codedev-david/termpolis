import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { KeyBatcher, pasteData } from '../core/keys'
import type { RemoteClient } from '../core/remoteClient'
import { h } from './dom'

/** One terminal on screen.
 *
 *  What the desktop sends is the terminal's output flattened to text plus colour
 *  codes (the same stream the phone app draws), not the raw byte stream of a
 *  full-screen program. Ordinary output, agent conversations and build logs read
 *  fine. A program that repaints the whole screen in place shows its latest
 *  frame, redrawn from the held text, rather than a pixel-exact copy. */

export interface TerminalViewDeps {
  client: RemoteClient
  terminalId: string
  onError(message: string): void
}

export interface MountedTerminal {
  element: HTMLElement
  /** Call when the screen goes away. */
  dispose(): void
}

const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"

export function mountTerminal(deps: TerminalViewDeps): MountedTerminal {
  const { client, terminalId } = deps
  const host = h('div', { class: 'termhost' })
  const wrap = h('div', { class: 'termwrap' }, host)

  const term = new Terminal({
    fontFamily: FONT,
    fontSize: 14,
    cursorBlink: true,
    scrollback: 5000,
    convertEol: false,
    theme: { background: '#000000' },
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(host)

  const batcher = new KeyBatcher({
    send: (text) => {
      client.write(terminalId, text).catch((e: unknown) => {
        deps.onError(e instanceof Error ? e.message : 'Could not send that to the terminal.')
      })
    },
    now: () => Date.now(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (t) => window.clearTimeout(t as number),
  })

  // The desktop owns echo: nothing typed is drawn here until it comes back.
  const typing = term.onData((data) => batcher.push(data))

  // Paste is handled here, not by xterm, because this page cannot know whether
  // the program on the far side asked for bracketed paste.
  const onPaste = (event: ClipboardEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    const text = event.clipboardData?.getData('text/plain') ?? ''
    if (text !== '') batcher.push(pasteData(text))
  }
  host.addEventListener('paste', onPaste, true)

  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true
    const mod = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    // Let the browser do its own paste, and copy when something is selected.
    if (mod && key === 'v') return false
    if (mod && key === 'c' && term.hasSelection()) return false
    return true
  })

  let rewriteQueued = false
  const redraw = (): void => {
    rewriteQueued = false
    term.reset()
    term.write(client.buffer(terminalId).snapshot())
  }
  const first = client.buffer(terminalId).snapshot()
  if (first !== '') term.write(first)
  const unsubscribe = client.onOutput((id, op) => {
    if (id !== terminalId) return
    if (op.kind === 'append') {
      if (!rewriteQueued) term.write(op.text)
      return
    }
    if (!rewriteQueued) {
      rewriteQueued = true
      window.requestAnimationFrame(redraw)
    }
  })

  const refit = (): void => {
    try {
      fit.fit()
    } catch {
      // The host has no size yet (the screen is still being laid out).
    }
  }
  const observer = new ResizeObserver(refit)
  observer.observe(host)
  window.setTimeout(refit, 0)
  term.focus()

  const key = (label: string, sequence: string): HTMLElement =>
    h('button', { type: 'button', onclick: () => batcher.push(sequence) }, label)
  const copy = (text: string): void => {
    if (text === '') return
    navigator.clipboard.writeText(text).catch(() => {
      deps.onError('Your browser did not allow copying.')
    })
  }
  const toolbar = h(
    'div',
    { class: 'row termtools' },
    key('Esc', '\x1b'),
    key('Tab', '\t'),
    key('Ctrl+C', '\x03'),
    h('button', { type: 'button', onclick: () => copy(term.getSelection()) }, 'Copy selection'),
    h('button', { type: 'button', onclick: () => copy(client.buffer(terminalId).text) }, 'Copy all'),
  )

  const element = h('div', { class: 'termscreen' }, wrap, toolbar)

  return {
    element,
    dispose: () => {
      unsubscribe()
      observer.disconnect()
      typing.dispose()
      batcher.clear()
      host.removeEventListener('paste', onPaste, true)
      term.dispose()
    },
  }
}
