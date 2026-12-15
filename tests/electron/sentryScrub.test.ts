import { describe, it, expect } from 'vitest'
import {
  HOME_TOKEN,
  PATH_TOKEN,
  USER_TOKEN,
  makeScrubber,
  scrubText,
  stripQuery,
  toAppPath,
  scrubEvent,
  scrubBreadcrumb,
  normalizeUpdaterSignature,
} from '../../src/shared/sentryScrub'

describe('scrubText — every user-path form, any case', () => {
  const cases: Array<[string, string]> = [
    ['open C:\\Users\\jdoe\\AppData\\x.json', 'open <home>\\AppData\\x.json'],
    ['{"p":"C:\\\\Users\\\\jdoe\\\\AppData"}', '{"p":"<home>\\\\AppData"}'],
    ['at C:/Users/jdoe/repos/a.ts', 'at <home>/repos/a.ts'],
    ['at /C:/Users/jdoe/repos/a.ts', 'at <home>/repos/a.ts'],
    ['file:///C:/Users/jdoe/AppData/index.html', '<home>/AppData/index.html'],
    ['file:///Users/jdoe/Library/x', '<home>/Library/x'],
    ['cd /Users/jdoe/code', 'cd <home>/code'],
    ['open /home/jdoe/.config/x', 'open <home>/.config/x'],
    ['c:\\USERS\\JDoe\\x', '<home>\\x'],
    ['FILE:///c:/users/jdoe/x', '<home>/x'],
    ['/USERS/jdoe', '<home>'],
    ['/HOME/jdoe', '<home>'],
    ['git bash /c/Users/jdoe/x', 'git bash <home>/x'],
    ['wsl /mnt/c/Users/jdoe/x', 'wsl <home>/x'],
    ['C:\\Documents and Settings\\jdoe\\x', '<home>\\x'],
    ["C:\\Users\\o'brien\\x", '<home>\\x'],
  ]
  for (const [input, expected] of cases) {
    it(`scrubs ${JSON.stringify(input)}`, () => {
      expect(scrubText(input)).toBe(expected)
    })
  }

  it('keeps a name with spaces whole when a separator follows, and prose when none does', () => {
    expect(scrubText('C:\\Users\\Jane Doe\\AppData')).toBe('<home>\\AppData')
    expect(scrubText('C:\\Users\\jane is read-only')).toBe('<home> is read-only')
  })

  it('leaves look-alikes alone: mid-word drives, URL paths, other roots', () => {
    expect(scrubText('xC:\\Users\\y')).toBe('xC:\\Users\\y')
    expect(scrubText('https://example.com/home/page')).toBe('https://example.com/home/page')
    expect(scrubText('/usr/local/bin')).toBe('/usr/local/bin')
  })

  it('returns text with no separator untouched, and tolerates non-strings', () => {
    expect(scrubText('plain message')).toBe('plain message')
    expect(scrubText('')).toBe('')
    expect(makeScrubber()(undefined as unknown as string)).toBeUndefined()
  })

  it('exports stable tokens', () => {
    expect(HOME_TOKEN).toBe('<home>')
    expect(USER_TOKEN).toBe('<user>')
  })
})

describe('scrubText — absolute paths outside home (privacy audit B6)', () => {
  // Outside home there is no telling which folder names the person (C:\work\jdoe, a client's
  // name, a share on the company's server), so every folder of the path goes; the file name stays.
  const cases: Array<[string, string]> = [
    ['EPERM D:\\Projects\\x.ts', 'EPERM <path>\\x.ts'],
    ['open C:\\work\\jdoe\\acme-client\\a.ts', 'open <path>\\a.ts'],
    ['at fn (E:\\My Work\\Acme (old)\\b.js:1:2)', 'at fn (<path>\\b.js:1:2)'],
    ['{"p":"D:\\\\jdoe\\\\x.json"}', '{"p":"<path>\\\\x.json"}'],
    ['at D:/repos/jdoe/a.ts', 'at <path>/a.ts'],
    ['at /D:/repos/jdoe/a.ts', 'at <path>/a.ts'],
    ['file:///D:/repos/jdoe/index.html', '<path>/index.html'],
    ['D:\\Users\\jdoe\\x', '<home>\\x'],
    ['copy \\\\fileserver\\home$\\jdoe\\notes.txt', 'copy <path>\\notes.txt'],
    ['"\\\\\\\\corp-nas\\\\share\\\\x.txt"', '"<path>\\\\x.txt"'],
    ['\\\\wsl$\\Ubuntu\\home\\jdoe\\x', '<path>'],
    ["ENOENT: open '/srv/jdoe/data/x.json'", "ENOENT: open '<path>/x.json'"],
    ['/media/jdoe/USB/x', '<path>'],
    ['/run/media/jdoe/disk/x', '<path>'],
    ['/Volumes/Jane Doe Drive/x', '<path>'],
    ['/var/home/jdoe/x', '<path>'],
    ['/root/.config/x', '<path>'],
    ['/mnt/d/acme/x', '<path>'],
    ['cwd:/opt2/acme/x', 'cwd:<path>'],
    ['file:///srv/acme/x.html', '<path>/x.html'],
  ]
  for (const [input, expected] of cases) {
    it(`scrubs ${JSON.stringify(input)}`, () => {
      expect(scrubText(input)).toBe(expected)
    })
  }

  it('leaves system folders, URLs, app paths, relative paths and single-name paths alone', () => {
    for (const keep of [
      'C:\\Windows\\System32\\x.dll',
      'C:\\Program Files\\Termpolis\\x.exe',
      'C:\\Program Files (x86)\\x\\y.dll',
      'C:\\ProgramData\\x\\y',
      '/usr/lib/x.so',
      '/tmp',
      '/var/log/syslog',
      '/var/lib/x/y.db',
      '/private/etc/hosts',
      'C:\\Windows\\Temp',
      '/Applications/Termpolis.app/Contents/x',
      '/opt/homebrew/bin/x',
      '/dev/null',
      'https://example.com/a/b/c',
      'app:///out/main/index.js',
      'webpack-internal:///./src/a/b.ts',
      'src/main/a/b.ts',
      './a/b/c',
      '../a/b/c',
      '~/a/b/c',
      'E:\\x',
      '/b',
      'and/or w/o TCP/IP',
      'line1\\\\nline2\\\\nline3',
      '\\\\.\\pipe\\termpolis\\x',
      '\\\\?\\pipe',
    ]) {
      expect(scrubText(keep)).toBe(keep)
    }
  })

  it('never scrubs what home already replaced, and scrubs every path in a line', () => {
    expect(scrubText('C:\\Users\\jdoe\\AppData\\Local\\x')).toBe('<home>\\AppData\\Local\\x')
    expect(scrubText('{"p":"C:\\\\Users\\\\jdoe\\\\AppData\\\\Local\\\\x"}')).toBe('{"p":"<home>\\\\AppData\\\\Local\\\\x"}')
    expect(scrubText('/home/jdoe/a/b')).toBe('<home>/a/b')
    expect(scrubText('copy D:\\a\\b to /srv/c/d and \\\\nas\\s\\e')).toBe('copy <path> to <path> and <path>')
    expect(PATH_TOKEN).toBe('<path>')
  })

  it('a stack frame outside the app keeps only its file name', () => {
    expect(toAppPath('D:\\tools\\node\\lib\\x.js', makeScrubber())).toBe('<path>\\x.js')
  })
})

describe('scrubText — the last part of a path, and the shapes B6 missed (privacy audit B6, review)', () => {
  // The last part goes too unless it is a file name (it has an extension); what follows the path stays.
  const cases: Array<[string, string]> = [
    ['C:\\clients\\acme', '<path>'],
    ['/srv/acme-client', '<path>'],
    ['\\\\fileserver\\share', '<path>'],
    ["open 'C:\\clients\\Jane Doe'", "open '<path>'"],
    ['EPERM C:\\clients\\acme is locked', 'EPERM <path> is locked'],
    ['(C:\\clients\\acme)', '(<path>)'],
    ['C:\\clients\\[acme]', '<path>'],
    ["'C:\\clients\\Jane [Doe]', x", "'<path>', x"],
    ["'C:\\a\\b' and 'c'", "'<path>' and 'c'"],
    ['at (C:\\clients\\{x}\\v(2))', 'at (<path>)'],
    ['missing C:\\clients\\acme.', 'missing <path>.'],
    ['at C:\\clients\\acme\\b.js, line 3', 'at <path>\\b.js, line 3'],
    // A folder name may hold a comma, equals sign, bracket or brace.
    ['C:\\clients\\Smith, John\\proj\\f.js', '<path>\\f.js'],
    ['C:\\work\\[client]\\x', '<path>'],
    ['C:\\work\\{0F3A-11}\\a=b\\x.log', '<path>\\x.log'],
    // ...and a semicolon, except where another path follows it.
    ['PATH=C:\\a\\b;D:\\c\\d', 'PATH=<path>;<path>'],
    ['C:\\work\\acme;old\\x.log', '<path>\\x.log'],
    // Long-path and forward-slash UNC.
    ['\\\\?\\UNC\\server\\share\\x', '<path>'],
    ['\\\\?\\UNC\\server\\share\\x.txt', '<path>\\x.txt'],
    ['\\\\?\\C:\\clients\\acme', '\\\\?\\<path>'],
    ['//server/share/dir/x.txt', '<path>/x.txt'],
    // Temp folders: the system one, the user's, and macOS's per-user one.
    ['C:\\Windows\\Temp\\acme-setup\\x.log', '<path>\\x.log'],
    ['C:\\Users\\jdoe\\AppData\\Local\\Temp\\acme\\x.log', '<home>\\AppData\\Local\\Temp\\<path>\\x.log'],
    ['C:\\Users\\jdoe\\AppData\\Local\\Temp\\acme', '<home>\\AppData\\Local\\Temp\\<path>'],
    ['%TEMP%\\acme\\x.log', '%TEMP%\\<path>\\x.log'],
    ['/var/folders/ab/cd/T/acme/x.zip', '<path>/x.zip'],
    ['/private/var/folders/ab/T/acme', '<path>'],
    ['/var/tmp/acme/x', '<path>'],
    ['/tmp/acme/x.sock', '<path>/x.sock'],
    ['/tmp/x/y', '<path>'],
  ]
  for (const [input, expected] of cases) {
    it(`scrubs ${JSON.stringify(input)}`, () => {
      expect(scrubText(input)).toBe(expected)
    })
  }

  it('leaves a file straight inside the user temp folder, and the path of a URL, alone', () => {
    for (const keep of [
      'C:\\Users\\jdoe\\AppData\\Local\\Temp\\x.log',
      '%TMP%\\x.log',
      'GET https://api.example.com/v1/users/123',
      'http://localhost:8080/a/b',
      'http://[::1]:3000/a/b',
    ]) {
      expect(scrubText(keep).replace('C:\\Users\\jdoe', '<home>')).toBe(keep.replace('C:\\Users\\jdoe', '<home>'))
    }
  })

  it('stays linear: 200k characters of the shapes that make a regex backtrack take well under the bound', () => {
    const n = 100_000
    const inputs = [
      `C:\\${'a '.repeat(n)}`,
      `/${'a'.repeat(2 * n)}`,
      '/a a'.repeat(n / 2),
      ' /a'.repeat(n / 2),
      `\\\\${'a\\'.repeat(n)}`,
      `C:${'\\a'.repeat(n)}`,
      `C:\\a\\${';'.repeat(2 * n)}`,
      `/x/y${')'.repeat(2 * n)}`,
      '//a'.repeat(n / 2),
      `'C:\\a\\${'b '.repeat(n)}`,
      `%TEMP%${'\\a'.repeat(n)}`,
      'C:\\a;'.repeat(n / 3),
      `'C:\\x\\a b${']'.repeat(2 * n)}c`,
      `C:\\x\\${'a '.repeat(n)}'`,
    ]
    for (const input of inputs) {
      const started = performance.now()
      scrubText(input)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  })
})

describe('scrubText — main-process home directory and user name', () => {
  it('replaces a literal home the shapes miss, in either separator and any case', () => {
    const opts = { homeDir: 'D:\\Profiles\\jdoe\\' }
    expect(scrubText('D:\\Profiles\\jdoe\\x', opts)).toBe('<home>\\x')
    expect(scrubText('d:/profiles/JDOE/x', opts)).toBe('<home>/x')
    expect(scrubText('"D:\\\\Profiles\\\\jdoe\\\\x"', opts)).toBe('"<home>\\\\x"')
  })

  it('never takes the prefix of a longer name', () => {
    // Not <home>x\\y: the home stopped short, and the folders went as any path outside home's do.
    expect(scrubText('D:\\Profiles\\jdoex\\y', { homeDir: 'D:\\Profiles\\jdoe' })).toBe('<path>')
    expect(scrubText('/opt/jdoex/y', { homeDir: '/opt/jdoe' })).toBe('/opt/jdoex/y')
  })

  it('keeps the scheme slashes of a file URL to a POSIX home', () => {
    const opts = { homeDir: '/var/home/jdoe' }
    expect(scrubText('file:///var/home/jdoe/x', opts)).toBe('file://<home>/x')
    expect(scrubText('/var/home/jdoe', opts)).toBe('<home>')
  })

  it('ignores a home too short to be real', () => {
    expect(scrubText('/usr/y', { homeDir: '/' })).toBe('/usr/y')
    expect(scrubText('C:\\x', { homeDir: 'C:\\' })).toBe('C:\\x')
  })

  it('replaces the user name only as a path segment', () => {
    const opts = { userName: 'jdoe' }
    expect(scrubText('/opt/jdoe/x', opts)).toBe('/opt/<user>/x')
    expect(scrubText('E:\\JDOE', opts)).toBe('E:\\<user>')
    expect(scrubText('E:\\share\\jdoe\\x', opts)).toBe('<path>')
    expect(scrubText('hello jdoe /x', opts)).toBe('hello jdoe /x')
    expect(scrubText('/opt/jdoe2/x', opts)).toBe('/opt/jdoe2/x')
  })

  it('ignores a one-letter user name', () => {
    expect(scrubText('/opt/j/x', { userName: 'j' })).toBe('/opt/j/x')
  })
})

describe('stripQuery', () => {
  it('drops the query string and fragment', () => {
    expect(stripQuery('https://a.test/b?token=1#frag')).toBe('https://a.test/b')
    expect(stripQuery('https://a.test/b#frag')).toBe('https://a.test/b')
    expect(stripQuery('https://a.test/b')).toBe('https://a.test/b')
  })
})

describe('toAppPath', () => {
  const scrub = makeScrubber()

  it('keeps paths that already name nothing on disk', () => {
    for (const p of ['app:///out/main/index.js', 'node:internal/x', 'internal/modules/cjs/loader.js', 'native', '<anonymous>']) {
      expect(toAppPath(p, scrub)).toBe(p)
    }
  })

  it('rewrites packaged and dev builds to the path inside the app', () => {
    expect(toAppPath('C:\\Users\\jdoe\\AppData\\Local\\Programs\\termpolis\\resources\\app.asar\\out\\main\\index.js', scrub))
      .toBe('app:///out/main/index.js')
    expect(toAppPath('/Applications/Termpolis.app/Contents/Resources/app.asar.unpacked/node_modules/x.node', scrub))
      .toBe('app:///node_modules/x.node')
    expect(toAppPath('file:///C:/Users/jdoe/repos/termpolis/out/renderer/assets/index.js', scrub))
      .toBe('app:///out/renderer/assets/index.js')
    expect(toAppPath('/home/jdoe/termpolis/out/preload/index.js', scrub)).toBe('app:///out/preload/index.js')
  })

  it('scrubs anything else outside the app', () => {
    expect(toAppPath('/home/jdoe/.nvm/lib/x.js', scrub)).toBe('<home>/.nvm/lib/x.js')
  })
})

describe('scrubEvent', () => {
  function sampleEvent(): Record<string, any> {
    return {
      message: 'failed to open C:\\Users\\jdoe\\secret.txt',
      server_name: 'JDOE-LAPTOP',
      user: { id: 'u', ip_address: '1.2.3.4' },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'ENOENT /Users/jdoe/x',
            stacktrace: {
              frames: [
                {
                  filename: 'C:\\Users\\jdoe\\AppData\\Local\\Programs\\termpolis\\resources\\app.asar\\out\\main\\index.js',
                  abs_path: 'file:///C:/Users/jdoe/AppData/Local/Programs/termpolis/resources/app.asar/out/main/index.js',
                  vars: { secret: 'x' },
                  pre_context: ['a'],
                  context_line: 'b',
                  post_context: ['c'],
                },
                null,
              ],
            },
          },
          { type: 'NoStack' },
        ],
      },
      threads: { values: [{ stacktrace: { frames: [{ filename: '/home/jdoe/lib/t.js' }] } }] },
      stacktrace: { frames: [{ abs_path: '/Users/jdoe/top.js' }] },
      request: {
        url: 'file:///C:/Users/jdoe/AppData/Local/Programs/termpolis/resources/app.asar/out/renderer/index.html?x=1#/settings',
        cookies: { a: 'b' },
        query_string: 'x=1',
        data: 'body',
        headers: { Referer: 'file:///Users/jdoe/x.html' },
      },
      breadcrumbs: [
        { category: 'console', message: 'user typed a secret' },
        { category: 'fetch', data: { url: 'https://api.test/x?token=abc' } },
        { category: 'navigation', data: { from: 'file:///home/jdoe/a.html#x', to: '/b?y=1' } },
        { category: 'ui.click', message: 'div > span' },
      ],
      extra: { 'C:\\Users\\jdoe\\key': 'value at /home/jdoe/v', list: ['/Users/jdoe/a', 3] },
      contexts: { app: { cwd: '/home/jdoe/proj' } },
      tags: { path: 'C:/Users/jdoe/x' },
      sdkProcessingMetadata: { raw: 'C:\\Users\\jdoe\\keep-internal' },
    }
  }

  it('rewrites frames and drops locals and source lines', () => {
    const e = scrubEvent(sampleEvent())
    const frame = e.exception.values[0].stacktrace.frames[0]
    expect(frame.filename).toBe('app:///out/main/index.js')
    expect(frame.abs_path).toBe('app:///out/main/index.js')
    expect(frame).not.toHaveProperty('vars')
    expect(frame).not.toHaveProperty('pre_context')
    expect(frame).not.toHaveProperty('context_line')
    expect(frame).not.toHaveProperty('post_context')
    expect(e.threads.values[0].stacktrace.frames[0].filename).toBe('<home>/lib/t.js')
    expect(e.stacktrace.frames[0].abs_path).toBe('<home>/top.js')
    expect(e.exception.values[0].value).toBe('ENOENT <home>/x')
  })

  it('reduces the request to a query-less app URL and drops identifying fields', () => {
    const e = scrubEvent(sampleEvent())
    expect(e.request.url).toBe('app:///out/renderer/index.html')
    expect(e.request).not.toHaveProperty('cookies')
    expect(e.request).not.toHaveProperty('query_string')
    expect(e.request).not.toHaveProperty('data')
    expect(e.request.headers.Referer).toBe('<home>/x.html')
    expect(e).not.toHaveProperty('server_name')
    expect(e).not.toHaveProperty('user')
  })

  it('drops console breadcrumbs and strips URLs from request and navigation crumbs', () => {
    const e = scrubEvent(sampleEvent())
    expect(e.breadcrumbs.map((b: any) => b.category)).toEqual(['fetch', 'navigation', 'ui.click'])
    expect(e.breadcrumbs[0].data.url).toBe('https://api.test/x')
    expect(e.breadcrumbs[1].data.from).toBe('<home>/a.html')
    expect(e.breadcrumbs[1].data.to).toBe('/b')
  })

  it('scrubs message, extra (keys too), contexts and tags, but not SDK-internal metadata', () => {
    const e = scrubEvent(sampleEvent())
    expect(e.message).toBe('failed to open <home>\\secret.txt')
    expect(e.extra).toEqual({ '<home>\\key': 'value at <home>/v', list: ['<home>/a', 3] })
    expect(e.contexts.app.cwd).toBe('<home>/proj')
    expect(e.tags.path).toBe('<home>/x')
    expect(e.sdkProcessingMetadata.raw).toBe('C:\\Users\\jdoe\\keep-internal')
  })

  it('applies the main-process home and user name', () => {
    const e = scrubEvent(
      { message: 'D:\\Profiles\\jdoe\\x and /opt/jdoe/y and /srv/jdoe/z' },
      { homeDir: 'D:\\Profiles\\jdoe', userName: 'jdoe' },
    )
    expect(e.message).toBe('<home>\\x and /opt/<user>/y and <path>')
  })

  it('survives cycles, shared references and very deep nesting', () => {
    const shared = { p: '/home/jdoe/s' }
    const cyclic: Record<string, any> = { p: '/Users/jdoe/c' }
    cyclic.self = cyclic
    let deep: Record<string, any> = { leaf: '/home/jdoe/deep' }
    for (let i = 0; i < 50; i++) deep = { next: deep }
    const e = scrubEvent({ extra: { a: shared, b: shared, cyclic, deep } })
    expect(e.extra.a.p).toBe('<home>/s')
    expect(e.extra.b).toBe(e.extra.a)
    expect(e.extra.cyclic.p).toBe('<home>/c')
    expect(e.extra.cyclic.self).toBe(e.extra.cyclic)
    let node = e.extra.deep
    let truncated = false
    for (let i = 0; i < 60 && node && typeof node === 'object'; i++) node = node.next
    if (node === '[Truncated]') truncated = true
    expect(truncated).toBe(true)
  })

  it('returns non-objects unchanged', () => {
    expect(scrubEvent(null)).toBeNull()
    expect(scrubEvent('x' as unknown as object)).toBe('x')
  })

  it('tolerates a request without a URL', () => {
    const e = scrubEvent({ request: { cookies: 'c' } } as Record<string, any>)
    expect(e.request).toEqual({})
  })
})

describe('scrubBreadcrumb', () => {
  it('drops console breadcrumbs', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'x' })).toBeNull()
  })

  it('strips and scrubs URL fields of request crumbs', () => {
    const crumb = scrubBreadcrumb({ category: 'electron.net', data: { url: 'file:///Users/jdoe/x?q=1', method: 'GET' } })
    expect(crumb).toEqual({ category: 'electron.net', data: { url: '<home>/x', method: 'GET' } })
  })

  it('scrubs other crumbs in full, and leaves URL fields of non-request crumbs to the walk', () => {
    const crumb = scrubBreadcrumb(
      { category: 'updater', message: 'C:\\Users\\jdoe\\x', data: { url: 'https://a.test/?q=1' } },
      { userName: 'jdoe' },
    )
    expect(crumb).toEqual({ category: 'updater', message: '<home>\\x', data: { url: 'https://a.test/?q=1' } })
  })

  it('ignores request crumbs whose data is not an object, and non-object crumbs', () => {
    expect(scrubBreadcrumb({ category: 'http', data: 'x' })).toEqual({ category: 'http', data: 'x' })
    expect(scrubBreadcrumb({ category: 'http', data: { url: 42 } })).toEqual({ category: 'http', data: { url: 42 } })
    expect(scrubBreadcrumb(null)).toBeNull()
    expect(scrubBreadcrumb(7 as unknown as object)).toBe(7)
  })
})

describe('normalizeUpdaterSignature', () => {
  it('replaces URLs and numbers', () => {
    expect(normalizeUpdaterSignature(
      'Cannot download "https://github.com/o/r/releases/download/v1.48.0/Termpolis-Setup-1.48.0.exe", status 404',
    )).toBe('Cannot download "<url>", status <n>')
  })

  it('makes the same failure on two machines one signature', () => {
    const a = normalizeUpdaterSignature("ENOENT: no such file or directory, open 'C:\\Users\\alice\\AppData\\Local\\termpolis-updater\\pending\\x.json'")
    const b = normalizeUpdaterSignature("ENOENT: no such file or directory, open 'c:\\users\\bob\\AppData\\Local\\termpolis-updater\\pending\\y.json'")
    expect(a).toBe(b)
    expect(a).toBe("ENOENT: no such file or directory, open '<path>'")
  })

  it('replaces drive, UNC, POSIX and already-scrubbed ~ paths', () => {
    expect(normalizeUpdaterSignature('EPERM D:\\Apps\\x.exe')).toBe('EPERM <path>')
    expect(normalizeUpdaterSignature("EBUSY open '~\\AppData\\Local\\termpolis-updater\\pending\\Setup 1.2.exe'"))
      .toBe("EBUSY open '<path> <n>.exe'")
    expect(normalizeUpdaterSignature('ENOSPC ~/Library/Caches/com.termpolis.ShipIt/x')).toBe('ENOSPC <path>')
    expect(normalizeUpdaterSignature('EACCES \\\\server\\share\\x')).toBe('EACCES <path>')
    expect(normalizeUpdaterSignature('ditto: /private/var/folders/ab/T/x.zip: No space left')).toBe('ditto: <path>: No space left')
  })

  it('replaces base64 hashes, hex ids and 0x values', () => {
    expect(normalizeUpdaterSignature('sha512 checksum mismatch, expected LS7sJ2Q9aZk3xY0pQ1wE8r== got abc'))
      .toBe('sha<n> checksum mismatch, expected <hash> got abc')
    expect(normalizeUpdaterSignature('request id deadbeef12 failed code 0x80070005'))
      .toBe('request id <hex> failed code <hex>')
    expect(normalizeUpdaterSignature('AlphabetOnlyLongWordHere stays')).toBe('AlphabetOnlyLongWordHere stays')
  })

  it('keeps only the first line, collapses whitespace and caps the length', () => {
    expect(normalizeUpdaterSignature('boom   here\nHeaders: {"set-cookie":"x"}')).toBe('boom here')
    expect(normalizeUpdaterSignature('x'.repeat(500))).toHaveLength(200)
  })

  it('falls back to "unknown" for empty input', () => {
    expect(normalizeUpdaterSignature('')).toBe('unknown')
    expect(normalizeUpdaterSignature('   ')).toBe('unknown')
    expect(normalizeUpdaterSignature(undefined as unknown as string)).toBe('unknown')
  })
})
