// How the model's bytes are laid out in an exported page: several data blocks (brain0, brain1 ...) instead of one, so
// no single block, and no single string main builds, comes near the engines' limits (V8's longest string is about 512
// million characters; the BRAIN spike found a 600 MB page does not open at all, and 150 to 400 MB opens in seconds).
// Pure and ES2020: shared by the export (main) and the page's runtime.

/** The raw bytes of one model block. Base64 makes it a third larger, so a block is at most about 64 MB of text. */
export const AI_CHUNK_BYTES = 48 * 1024 * 1024
/** The page, all of it, stays under this (the spike's ceiling for a page that still opens). */
export const MAX_AI_PAGE_BYTES = 480 * 1024 * 1024
/** The ids of the page's AI blocks besides the model's pieces: `brain` (what the pieces add up to) and `brainwasm`. */
export const BRAIN_META_ID = 'brain'
export const BRAIN_WASM_ID = 'brainwasm'

/** The id of model block `i`: brain0, brain1 ... (a block id is plain letters and digits). */
export const brainBlockId = (i: number): string => `brain${i}`

/** The `brain` block's content: which model the pieces are, how many there are and how many bytes they add up to. */
export interface BrainMeta { v: 1; id: string; chunks: number; bytes: number }

/** The model cut into blocks of at most `chunk` bytes (views, never copies). An empty model is no blocks. */
export function splitModel(model: Uint8Array, chunk: number = AI_CHUNK_BYTES): Uint8Array[] {
  if (!Number.isInteger(chunk) || chunk < 1) throw new Error(`splitModel: chunk ${chunk} is not a positive whole number`)
  const out: Uint8Array[] = []
  for (let at = 0; at < model.length; at += chunk) out.push(model.subarray(at, Math.min(at + chunk, model.length)))
  return out
}

/** How many blocks a model of `bytes` takes. */
export const chunkCount = (bytes: number, chunk: number = AI_CHUNK_BYTES): number => Math.ceil(bytes / chunk)

/** The base64 length of `n` bytes. */
export const base64Length = (n: number): number => Math.ceil(n / 3) * 4

/** Whether a page of `bytes` is one browsers still open. */
export const pageFits = (bytes: number): boolean => bytes <= MAX_AI_PAGE_BYTES

/** The `brain` block for a model cut into `chunks` pieces. */
export const brainMeta = (id: string, chunks: number, bytes: number): BrainMeta => ({ v: 1, id, chunks, bytes })

/** Whether a parsed `brain` block is one this runtime can read. */
export function isBrainMeta(m: unknown): m is BrainMeta {
  if (typeof m !== 'object' || m === null) return false
  const x = m as Record<string, unknown>
  return x.v === 1 && typeof x.id === 'string' && Number.isInteger(x.chunks) && (x.chunks as number) >= 1 && Number.isInteger(x.bytes) && (x.bytes as number) >= 1
}
