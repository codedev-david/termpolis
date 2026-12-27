import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { KeyBatcher, pasteData } from '../core/keys'
import type { RemoteClient } from '../core/remoteClient'
import { tailEditWrite, type OutputOp } from '../core/termBuffer'
import { h } from './dom'
import { dropFalseSelections } from '../../../src/shared/falseSelection'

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
  /** Something typed reached the computer. */
  onSent(): void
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
  dropFalseSelections(term)

  const batcher = new KeyBatcher({
    send: (text) => {
      client.write(terminalId, text).then(deps.onSent, (e: unknown) => {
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

  // A status line that redraws in place (an agent's spinner, ten times a second)
  // arrives as a rewrite. Clearing the terminal and writing everything again for
  // each one made the screen flicker, so a rewrite is applied as an edit of the
  // bottom lines instead, and only starts over when it cannot be.
  //
  // Placing that edit means reading where xterm's cursor is, which is only right
  // once everything written before it has been parsed. So output goes to xterm in
  // order with one write in flight at a time; appends waiting together go as one.
  const pending: OutputOp[] = []
  let inFlight = false
  let startOver = false
  let disposed = false

  const nextWrite = (): string => {
    if (!startOver) {
      let appended = ''
      for (let op = pending[0]; op?.kind === 'append'; op = pending[0]) {
        pending.shift()
        appended += op.text
      }
      if (appended !== '' || pending.length === 0) return appended
      const op = pending.shift() as Extract<OutputOp, { kind: 'rewrite' }>
      const edit = op.tail === null ? null : tailEditWrite(term.buffer.active, op.tail)
      if (edit !== null) return edit
    }
    // Start over from what the page holds, which already includes everything
    // still queued. Clearing in the same write as the text, not with reset(),
    // means no blank frame is drawn in between.
    startOver = false
    pending.length = 0
    return `\x1b[0m\x1b[H\x1b[2J\x1b[3J${client.buffer(terminalId).snapshot()}`
  }

  const pump = (): void => {
    if (inFlight || disposed) return
    const data = nextWrite()
    if (data === '') return
    inFlight = true
    term.write(data, () => {
      inFlight = false
      pump()
    })
  }

  const first = client.buffer(terminalId).snapshot()
  if (first !== '') pending.push({ kind: 'append', text: first })
  pump()
  const unsubscribe = client.onOutput((id, op) => {
    if (id !== terminalId) return
    // Far behind (a burst while the tab was in the background): one start-over
    // is cheaper than working through the queue.
    if (pending.length >= 200) startOver = true
    else pending.push(op)
    pump()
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
      disposed = true
      unsubscribe()
      observer.disconnect()
      typing.dispose()
      batcher.clear()
      host.removeEventListener('paste', onPaste, true)
      term.dispose()
    },
  }
}
