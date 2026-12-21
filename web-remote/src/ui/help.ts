import { h } from './dom'

/** The plain "how this works and what it keeps" panel. */
export function helpPanel(): HTMLElement {
  return h(
    'div',
    { class: 'card' },
    h('h2', {}, 'How to use this'),
    h(
      'p',
      {},
      'Termpolis Remote shows the terminals on your own computer in this browser. You can watch them, type into them, open new ones and start an agent in a folder.',
    ),
    h(
      'p',
      {},
      'To connect, open Termpolis on your computer, go to Settings, Remote, and choose Pair a browser. Paste the code here within three minutes. Check that the words shown here match the ones on your computer, then confirm there.',
    ),
    h(
      'p',
      {},
      'To add another computer, choose Settings here, then Pair another computer. Once two or more are paired, their names sit in the top bar: click one to switch to it.',
    ),
    h('h2', {}, 'What we collect'),
    h(
      'p',
      {},
      'Nothing. This page has no analytics, no cookies and no sign-in, and it never talks to any server except the Termpolis relay, which only passes along encrypted data it cannot read.',
    ),
    h(
      'p',
      { class: 'muted small' },
      'The keys that pair this browser with your computer are kept in this browser only, locked with your passphrase. If you forget the passphrase, forget the computer here and pair again.',
    ),
    h('h2', {}, 'How strong the lock is'),
    h(
      'p',
      {},
      'If someone copies the saved data out of this browser (from a shared computer, or one with malware on it), they can try passphrases against it on their own machine, as fast as it will go. This page makes each try slow, but it cannot stop them. A copied vault is only as strong as its passphrase, so use five random words or longer, and not one you use anywhere else.',
    ),
  )
}
