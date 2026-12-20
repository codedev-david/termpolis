// @vitest-environment node
//
// Builds the page with Vite and checks the things the hardening brief promises:
// no inline script or style, a hash on every script and stylesheet, the strict
// policy present in the page and in the Apache file (and the two agreeing), no
// request to another site, and a build that comes out the same every time.
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SITE = fileURLToPath(new URL('../../web-remote/', import.meta.url))
const CONFIG = join(SITE, 'vite.config.ts')

function listFiles(root: string, dir: string = root): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listFiles(root, full))
    else out.push(relative(root, full).split('\\').join('/'))
  }
  return out.sort()
}

async function buildInto(outDir: string): Promise<void> {
  await build({
    configFile: CONFIG,
    logLevel: 'silent',
    build: { outDir, emptyOutDir: true },
  })
}

let first = ''
let second = ''

beforeAll(async () => {
  first = mkdtempSync(join(tmpdir(), 'tp-web-a-'))
  second = mkdtempSync(join(tmpdir(), 'tp-web-b-'))
  await buildInto(first)
  await buildInto(second)
}, 240_000)

afterAll(() => {
  for (const dir of [first, second]) if (dir !== '') rmSync(dir, { recursive: true, force: true })
})

const read = (name: string): string => readFileSync(join(first, name), 'utf8')

describe('the built page', () => {
  it('is one page, one script, one stylesheet and the Apache file, with no source maps', () => {
    const files = listFiles(first)
    expect(files).toContain('index.html')
    expect(files).toContain('.htaccess')
    expect(files.filter((f) => f.endsWith('.js'))).toHaveLength(1)
    expect(files.filter((f) => f.endsWith('.css'))).toHaveLength(1)
    expect(files.some((f) => f.endsWith('.map'))).toBe(false)
  })

  it('has the right title and no inline script, style, style attribute or event handler', () => {
    const html = read('index.html')
    expect(html).toContain('<title>Termpolis Remote</title>')
    const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0])
    expect(scripts.length).toBeGreaterThan(0)
    for (const tag of scripts) expect(tag).toMatch(/\bsrc="/)
    expect(html).not.toMatch(/<script\b[^>]*>\s*[^<\s]/)
    expect(html).not.toMatch(/<style\b/i)
    expect(html).not.toMatch(/\sstyle\s*=/i)
    expect(html).not.toMatch(/\son[a-z]+\s*=/i)
    expect(html).not.toMatch(/javascript:/i)
  })

  it('hashes every script and stylesheet, and the hashes match the files', () => {
    const html = read('index.html')
    const tags = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="\.\/([^"]+)"[^>]*>/g)]
    expect(tags.length).toBeGreaterThanOrEqual(2)
    for (const tag of tags) {
      const file = tag[1] as string
      const integrity = /integrity="sha384-([^"]+)"/.exec(tag[0])
      expect(integrity, `${file} has an integrity attribute`).not.toBeNull()
      const digest = createHash('sha384').update(readFileSync(join(first, file))).digest('base64')
      expect(integrity?.[1]).toBe(digest)
    }
  })

  it('loads nothing from another site', () => {
    const html = read('index.html')
    for (const url of html.matchAll(/\b(?:src|href)="([^"]*)"/g)) {
      expect(url[1], 'every reference is relative or an inline data: icon').toMatch(/^(\.\/|data:)/)
    }
    const css = readdirSync(join(first, 'assets'))
      .filter((f) => f.endsWith('.css'))
      .map((f) => readFileSync(join(first, 'assets', f), 'utf8'))
      .join('\n')
    expect(css).not.toMatch(/url\(\s*["']?https?:/i)
    expect(css).not.toMatch(/@import/i)
  })
})

describe('the security policy', () => {
  const html = (): string => read('index.html')
  const meta = (): string => /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html())?.[1] ?? ''
  const header = (): string => /Header always set Content-Security-Policy "([^"]+)"/.exec(read('.htaccess'))?.[1] ?? ''

  it('is strict, in the page', () => {
    const policy = meta()
    expect(policy).toContain("default-src 'none'")
    expect(policy).toContain("script-src 'self'")
    expect(policy).toContain("style-src 'self'")
    expect(policy).toContain('connect-src wss://relay.termpolis.com;')
    expect(policy).toContain("base-uri 'none'")
    expect(policy).toContain("form-action 'none'")
    expect(policy).not.toMatch(/unsafe-inline|unsafe-eval|\*/)
  })

  it('is the same in the Apache file, plus frame-ancestors (which a meta tag cannot carry)', () => {
    expect(header()).toContain("frame-ancestors 'none'")
    expect(header().replace("frame-ancestors 'none'; ", '')).toBe(meta())
  })

  it('has the other hardening headers', () => {
    const htaccess = read('.htaccess')
    expect(htaccess).toContain('Header always set X-Content-Type-Options "nosniff"')
    expect(htaccess).toContain('Header always set Referrer-Policy "no-referrer"')
    expect(htaccess).toMatch(/Header always set Permissions-Policy "[^"]*camera=\(\)[^"]*microphone=\(\)/)
    expect(htaccess).toContain('Options -Indexes')
  })
})

describe('reproducible build', () => {
  it('comes out byte for byte the same twice', () => {
    const a = listFiles(first)
    expect(listFiles(second)).toEqual(a)
    for (const file of a) {
      expect(readFileSync(join(second, file)).equals(readFileSync(join(first, file))), file).toBe(true)
    }
  })
})
