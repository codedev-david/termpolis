import { describe, expect, it } from 'vitest'
import {
  AI_CHUNK_BYTES, BRAIN_META_ID, BRAIN_WASM_ID, MAX_AI_PAGE_BYTES, base64Length, brainBlockId, brainMeta, chunkCount, isBrainMeta, pageFits, splitModel,
} from '../../../../src/shared/world/ask/pageAiBlocks'

describe('the model blocks', () => {
  it('keeps every block far under the limits: 48 MB of bytes is 64 MB of text, and the page ceiling is 480 MB', () => {
    expect(base64Length(AI_CHUNK_BYTES)).toBe(64 * 1024 * 1024)
    expect(base64Length(AI_CHUNK_BYTES)).toBeLessThan(MAX_AI_PAGE_BYTES / 6)
    expect(MAX_AI_PAGE_BYTES).toBe(480 * 1024 * 1024)
  })

  it('names the blocks with plain letters and digits, which the page accepts as ids', () => {
    expect([brainBlockId(0), brainBlockId(12), BRAIN_META_ID, BRAIN_WASM_ID]).toEqual(['brain0', 'brain12', 'brain', 'brainwasm'])
    for (const id of [brainBlockId(0), brainBlockId(12), BRAIN_META_ID, BRAIN_WASM_ID]) expect(id).toMatch(/^[a-z][a-z0-9]*$/)
  })

  it('cuts a model into blocks of at most the chunk size, as views of the same bytes', () => {
    const model = new Uint8Array(10).map((_, i) => i)
    const parts = splitModel(model, 4)
    expect(parts.map((p) => p.length)).toEqual([4, 4, 2])
    expect(Array.from(parts[2])).toEqual([8, 9])
    expect(parts[0].buffer).toBe(model.buffer)
    expect(chunkCount(10, 4)).toBe(3)
    expect(splitModel(new Uint8Array(8), 4).map((p) => p.length)).toEqual([4, 4])
  })

  it('leaves an empty model with no blocks, and defaults to 48 MB blocks', () => {
    expect(splitModel(new Uint8Array(0), 4)).toEqual([])
    expect(splitModel(new Uint8Array(5)).length).toBe(1)
    expect(chunkCount(AI_CHUNK_BYTES + 1)).toBe(2)
  })

  it('refuses a chunk that is not a positive whole number', () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => splitModel(new Uint8Array(3), bad)).toThrow(/not a positive whole number/)
  })

  it('says whether a page is one browsers still open', () => {
    expect(pageFits(MAX_AI_PAGE_BYTES)).toBe(true)
    expect(pageFits(MAX_AI_PAGE_BYTES + 1)).toBe(false)
  })

  it('writes and reads the brain block, and refuses a damaged one', () => {
    const meta = brainMeta('smollm2-135m', 3, 100)
    expect(meta).toEqual({ v: 1, id: 'smollm2-135m', chunks: 3, bytes: 100 })
    expect(isBrainMeta(meta)).toBe(true)
    for (const bad of [null, 'x', 7, { ...meta, v: 2 }, { ...meta, id: 3 }, { ...meta, chunks: 0 }, { ...meta, chunks: 1.5 }, { ...meta, bytes: 0 }, { ...meta, bytes: 'x' }]) {
      expect(isBrainMeta(bad)).toBe(false)
    }
  })
})
