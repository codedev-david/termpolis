import { WEB_REMOTE_URL } from '../../../src/shared/webRemote'

/** The one address this page may run at: https://remote.termpolis.com, from the
 *  constant the desktop's pairing dialog shows too. */
export const WEB_REMOTE_ORIGIN = new URL(WEB_REMOTE_URL).origin

/** Hosts where the page may also run over plain http, for development and the
 *  automated tests only. A page on one of these is on the person's own machine, so
 *  nobody can make it a lookalike for somebody else. This is the only list. */
export const LOCAL_TEST_HOSTS: readonly string[] = ['localhost', '127.0.0.1']

/** May the pairing and unlock screens run at this origin (`location.origin`)?
 *  Anything else, including a lookalike name, another port or scheme, and the
 *  opaque origin of a sandboxed or file page, is refused. */
export function isAllowedPageOrigin(origin: string): boolean {
  if (origin === WEB_REMOTE_ORIGIN) return true
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  return url.protocol === 'http:' && LOCAL_TEST_HOSTS.includes(url.hostname) && url.origin === origin
}
