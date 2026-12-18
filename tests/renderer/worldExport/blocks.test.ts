// The exported page's data blocks: gzip then base64, decoded in the browser with DecompressionStream.
import { randomBytes } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { SLICE_CHARS, readBlock, readBlockSliced, readJsonBlock } from '../../../src/world-export/blocks'
import { addBlock, ensureDecompressionStream } from './helpers'

beforeAll(ensureDecompressionStream)
afterEach(() => { document.body.innerHTML = '' })

describe('readBlock', () => {
  it('round-trips a block made with gzipSync and then base64', async () => {
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 31) % 256)
    addBlock('model', bytes)
    expect(Array.from((await readBlock('model')) as Uint8Array)).toEqual(Array.from(bytes))
  })

  it('reads a base64 block that is wrapped over several lines', async () => {
    const el = document.createElement('script')
    el.type = 'application/octet-stream'
    el.id = 'meta'
    el.setAttribute('data-enc', 'gz64')
    el.textContent = '\n' + (Buffer.from(gzipSync(Buffer.from('hello world'))).toString('base64').match(/.{1,8}/g) as string[]).join('\n  ') + '\n'
    document.body.appendChild(el)
    expect(new TextDecoder().decode((await readBlock('meta')) as Uint8Array)).toBe('hello world')
  })

  it('returns null for a missing id', async () => {
    expect(await readBlock('nothing-here')).toBeNull()
    expect(await readJsonBlock('nothing-here')).toBeNull()
  })

  it('returns null for an element that is not a gz64 block', async () => {
    addBlock('world', { a: 1 }, 'plain')
    expect(await readBlock('world')).toBeNull()
  })

  it('rejects a block that is not gzip', async () => {
    const el = document.createElement('script')
    el.type = 'application/octet-stream'
    el.id = 'bad'
    el.setAttribute('data-enc', 'gz64')
    el.textContent = Buffer.from('not gzip at all').toString('base64')
    document.body.appendChild(el)
    await expect(readBlock('bad')).rejects.toBeTruthy()
  })

  it('rejects a gzip block cut short (the realistic damage: half the base64 is gone)', async () => {
    const el = addBlock('cut', new TextEncoder().encode(JSON.stringify({ text: 'x'.repeat(4000), n: Array.from({ length: 500 }, (_, i) => i) })))
    const text = String(el.textContent)
    el.textContent = text.slice(0, Math.floor(text.length / 2) & ~3)
    await expect(readBlock('cut')).rejects.toBeTruthy()
  })

  it('rejects a block whose text is not base64', async () => {
    const el = addBlock('notb64', new Uint8Array([1, 2, 3]))
    el.textContent = '%%%not*base64!!'
    await expect(readBlock('notb64')).rejects.toBeTruthy()
  })
})

describe('readJsonBlock', () => {
  it('parses a JSON block as UTF-8', async () => {
    addBlock('meta', { project: 'Café ✓', head7: 'abc1234' })
    expect(await readJsonBlock('meta')).toEqual({ project: 'Café ✓', head7: 'abc1234' })
  })
})

describe('readBlockSliced', () => {
  it.each([[1], [2], [3], [100_001]])('round-trips %i bytes, whatever padding the base64 ends in', async (n) => {
    const bytes = new Uint8Array(n).map((_, i) => (i * 7 + 3) % 256)
    addBlock('brain0', bytes)
    expect(Array.from((await readBlockSliced('brain0')) as Uint8Array)).toEqual(Array.from(bytes))
  })

  it('decodes a block longer than one slice, and drops the text from the page afterwards', async () => {
    const bytes = new Uint8Array(randomBytes(4_500_000))
    addBlock('brain1', bytes)
    const el = document.getElementById('brain1') as HTMLElement
    expect((el.textContent as string).length).toBeGreaterThan(SLICE_CHARS)
    const got = (await readBlockSliced('brain1')) as Uint8Array
    expect(got.length).toBe(bytes.length)
    expect(Buffer.from(got).equals(Buffer.from(bytes))).toBe(true)
    expect(el.textContent).toBe('')
  })

  it('returns null for a missing id and for an element that is not a gz64 block', async () => {
    expect(await readBlockSliced('nothing-here')).toBeNull()
    addBlock('world', { a: 1 }, 'plain')
    expect(await readBlockSliced('world')).toBeNull()
  })

  it('rejects a block that is not gzip', async () => {
    const el = document.createElement('script')
    el.type = 'application/octet-stream'
    el.id = 'bad'
    el.setAttribute('data-enc', 'gz64')
    el.textContent = Buffer.from('not gzip at all').toString('base64')
    document.body.appendChild(el)
    await expect(readBlockSliced('bad')).rejects.toBeDefined()
  })
})
