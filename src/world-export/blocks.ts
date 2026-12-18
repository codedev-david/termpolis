// The data an exported world page carries: <script type="application/octet-stream" id="<id>" data-enc="gz64">
// blocks, each gzip then base64, written by the export in main. The browser decodes them itself
// (DecompressionStream), so the page needs no library and makes no request to read its own data.
import { askEntries, type AskEntry, type PackedVectors } from '../shared/world/askIndex'
import type { WorldDoc } from '../shared/world/types'

/** Base64 text to bytes (white space, as a line-wrapped block may hold, is ignored). */
function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text.replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Every chunk a stream gives, joined into one array. */
async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.length
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

const ignore = (): void => undefined

/** gzip bytes to the bytes they hold. A stream that is not valid gzip rejects. */
async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const gz = new DecompressionStream('gzip')
  const writer = gz.writable.getWriter()
  // Not awaited: the writer waits for the reader below, and a broken block rejects that read instead.
  writer.write(bytes).catch(ignore)
  writer.close().catch(ignore)
  return readAll(gz.readable)
}

/** The bytes of block `id`, or null when the page has no such block. A block that is not valid gzip rejects. */
export async function readBlock(id: string): Promise<Uint8Array | null> {
  const el = document.getElementById(id)
  if (!el || el.getAttribute('data-enc') !== 'gz64') return null
  return gunzip(fromBase64(String(el.textContent)))
}

/** Characters of base64 decoded between two yields: 4 MB of text, a few milliseconds of work. */
export const SLICE_CHARS = 4 * 1024 * 1024
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Like readBlock, for a block of tens of megabytes (the on-page AI's weights): the base64 is decoded in slices with a
 * yield between them, so the 3D view keeps drawing, and the block's text is dropped from the page once it is read, so
 * the page does not keep both the text and the bytes. The block must be plain base64 with no white space (the export
 * writes it so). Null when the page has no such block.
 */
export async function readBlockSliced(id: string): Promise<Uint8Array | null> {
  const el = document.getElementById(id)
  if (!el || el.getAttribute('data-enc') !== 'gz64') return null
  const text = String(el.textContent)
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  const out = new Uint8Array((text.length / 4) * 3 - pad)
  let at = 0
  for (let i = 0; i < text.length; i += SLICE_CHARS) {
    const bin = atob(text.slice(i, i + SLICE_CHARS))
    for (let j = 0; j < bin.length; j++) out[at + j] = bin.charCodeAt(j)
    at += bin.length
    if (i + SLICE_CHARS < text.length) await nextTask()
  }
  el.textContent = ''
  return gunzip(out)
}

/** Block `id` parsed as UTF-8 JSON, or null when the page has no such block. */
export async function readJsonBlock<T>(id: string): Promise<T | null> {
  const bytes = await readBlock(id)
  return bytes === null ? null : (JSON.parse(new TextDecoder().decode(bytes)) as T)
}

/** The `ask` block: the entries the export indexed and, on a smart page, how its `askvec` rows are packed. */
interface AskBlock { version: number; entries: AskEntry[]; dim: number; scales: number[] }

/** A block that cannot be read counts as missing: the Ask index is an extra, the world can show without it. */
const orNull = <T>(read: Promise<T | null>): Promise<T | null> => read.catch(() => null)

/**
 * The export's Ask index (`ask`, and `askvec` on a smart page). A missing or damaged `ask` block falls back to an
 * index built from the world itself, keyword only; `askvec` is used only when its size matches the entries.
 */
export async function readAskIndex(doc: WorldDoc): Promise<{ entries: AskEntry[]; vectors: PackedVectors | null }> {
  const ask = await orNull(readJsonBlock<AskBlock>('ask'))
  if (!ask || !Array.isArray(ask.entries) || !ask.entries.every((e) => typeof e?.id === 'string' && typeof e.text === 'string')) {
    return { entries: askEntries(doc), vectors: null }
  }
  const bytes = await orNull(readBlock('askvec'))
  const n = ask.entries.length
  const fits = bytes !== null && Array.isArray(ask.scales) && ask.scales.length === n && bytes.byteLength === n * ask.dim
  return { entries: ask.entries, vectors: fits ? { dim: ask.dim, scales: ask.scales, data: new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) } : null }
}
