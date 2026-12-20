/** The one address Termpolis Remote in a browser is served from.
 *
 *  Both sides read it from here: the desktop's pairing dialog shows it as the
 *  only address to open, and the page itself refuses to run its pairing or
 *  unlock screens anywhere else (web-remote/src/core/origin.ts). A lookalike
 *  page on another address cannot be told apart from the real one by its look,
 *  so the address is the check, and it is the same string in both places.
 *
 *  The page is deployed as its own site at this address, never as a folder of
 *  termpolis.com: browser storage and scripts are shared per origin, and the
 *  keys held by this page must not sit beside any other page's code. */
export const WEB_REMOTE_URL = 'https://remote.termpolis.com'

/** The line the pairing dialog puts beside the address. */
export const WEB_REMOTE_ONLY_ADDRESS = 'Only open this address.'

/** How long a browser pairing code lives: three minutes. The desktop makes the
 *  code, the dialog works out how long ago that was from its expiry, and
 *  `remoteBridge/webCode.ts` takes its lifetime from here so the two never drift. */
export const WEB_CODE_LIFETIME_MS = 3 * 60_000
