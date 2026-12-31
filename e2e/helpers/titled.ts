import type { Locator } from '@playwright/test'

// A control under the mouse has a blank title, or the browser would open its own tooltip window for it
// (src/renderer/src/lib/pageTooltips.ts). Its words stand in aria-label or aria-description until the mouse leaves.

/** CSS for a control by its title, whether or not the mouse is on it: `button${titled('Settings')}`. */
export const titled = (text: string, how: '' | '^' | '*' = ''): string =>
  `:is(${['title', 'aria-label', 'aria-description'].map((name) => `[${name}${how}=${JSON.stringify(text)}]`).join(', ')})`

/** A control's title, whether or not the mouse is on it. */
export const titleOf = (control: Locator): Promise<string> =>
  control.evaluate((el) => el.getAttribute('title') || el.getAttribute('aria-description') || el.getAttribute('aria-label') || '')
