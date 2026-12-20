// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { WEB_REMOTE_ONLY_ADDRESS, WEB_REMOTE_URL } from '../../src/shared/webRemote'
import { isAllowedPageOrigin, LOCAL_TEST_HOSTS, WEB_REMOTE_ORIGIN } from '../../web-remote/src/core/origin'

describe('the one address', () => {
  it('is https://remote.termpolis.com, and the desktop shows the same string', () => {
    expect(WEB_REMOTE_URL).toBe('https://remote.termpolis.com')
    expect(WEB_REMOTE_ORIGIN).toBe(WEB_REMOTE_URL)
    expect(WEB_REMOTE_ONLY_ADDRESS).toBe('Only open this address.')
  })
})

describe('isAllowedPageOrigin', () => {
  it('runs at the real address', () => {
    expect(isAllowedPageOrigin('https://remote.termpolis.com')).toBe(true)
  })

  it('refuses termpolis.com itself, its other pages, and lookalikes', () => {
    for (const origin of [
      'https://termpolis.com',
      'https://www.termpolis.com',
      'https://remote.termpolis.com.evil.example',
      'https://evil.example',
      'https://remote.termpo1is.com',
      'https://remote-termpolis.com',
      'https://remote.termpolis.com:8443',
      'https://user@remote.termpolis.com.evil.example',
      'https://termpolis-remote.pages.dev',
    ]) {
      expect(isAllowedPageOrigin(origin), origin).toBe(false)
    }
  })

  it('refuses the real name over plain http, and opaque or odd origins', () => {
    for (const origin of ['http://remote.termpolis.com', 'null', '', 'file://', 'not a url', 'ftp://localhost']) {
      expect(isAllowedPageOrigin(origin), origin).toBe(false)
    }
  })

  it('allows plain http only on the local test hosts, any port', () => {
    expect(LOCAL_TEST_HOSTS).toEqual(['localhost', '127.0.0.1'])
    for (const origin of ['http://localhost', 'http://localhost:5173', 'http://127.0.0.1:4173']) {
      expect(isAllowedPageOrigin(origin), origin).toBe(true)
    }
    for (const origin of ['https://localhost', 'http://localhost.evil.example', 'http://127.0.0.1.evil.example', 'http://192.168.1.5:8080', 'http://[::1]:80', 'http://0.0.0.0']) {
      expect(isAllowedPageOrigin(origin), origin).toBe(false)
    }
  })
})
