import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { escapeOverlay } from '../../e2e/helpers/overlayEscape'

const OVERLAY = 'div.fixed.inset-0:not(.pointer-events-none)'
const TERMINAL = '<div class="xterm"><textarea id="shell"></textarea></div>'
const DIALOG = '<div class="fixed inset-0"><input id="field"></div>'

let heard: string[]
const hear = (e: KeyboardEvent): void => { heard.push(`${e.key} on ${(e.target as HTMLElement).id || (e.target as HTMLElement).tagName}`) }
beforeEach(() => { heard = []; window.addEventListener('keydown', hear) })
afterEach(() => { window.removeEventListener('keydown', hear); document.body.innerHTML = '' })

describe('escapeOverlay', () => {
  it('presses nothing once the dialog is gone: the key would go to the shell of the terminal just opened', () => {
    document.body.innerHTML = TERMINAL
    document.getElementById('shell')!.focus()
    expect(escapeOverlay(OVERLAY)).toBe(false)
    expect(heard).toEqual([])
  })

  it('never presses it in a terminal, also while a dialog shows: the page gets it', () => {
    document.body.innerHTML = TERMINAL + DIALOG
    document.getElementById('shell')!.focus()
    expect(escapeOverlay(OVERLAY)).toBe(true)
    expect(heard).toEqual(['Escape on BODY'])
  })

  it('presses it where the focus is in the dialog', () => {
    document.body.innerHTML = TERMINAL + DIALOG
    document.getElementById('field')!.focus()
    expect(escapeOverlay(OVERLAY)).toBe(true)
    expect(heard).toEqual(['Escape on field'])
  })
})
