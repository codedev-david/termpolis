import { describe, expect, it } from 'vitest'
import { PAGE_AI_MODEL } from '../../../../src/shared/world/ask/pageAiModel'
import { AI_OPTION_HINT, AI_OPTION_LABEL, AI_TOO_BIG, AI_UNAVAILABLE, aiDialogLine, aiExtraBytes, aiMb } from '../../../../src/shared/world/ask/pageAiCopy'

const MB = 1024 * 1024

describe('the on-page AI words', () => {
  it('names the option as the person sees it, in plain words', () => {
    expect(AI_OPTION_LABEL).toBe('Include on-page AI')
    for (const s of [AI_OPTION_HINT, AI_UNAVAILABLE, AI_TOO_BIG]) expect(s).not.toMatch(/token|GGUF|wasm|model weights|error/i)
  })

  it('states sizes to the nearest 5 MB from 50 up, to the nearest MB below, and never 0', () => {
    expect(aiMb(195 * MB)).toBe(195)
    expect(aiMb(197.4 * MB)).toBe(195)
    expect(aiMb(198 * MB)).toBe(200)
    expect(aiMb(50 * MB)).toBe(50)
    expect(aiMb(12.4 * MB)).toBe(12)
    expect(aiMb(10)).toBe(1)
  })

  it('adds the weights (gzip share, then base64) to the fixed part', () => {
    const extra = aiExtraBytes(100 * MB, { gzipShare: 0.97 }, 4 * MB)
    expect(extra).toBe(Math.ceil(Math.ceil(100 * MB * 0.97) / 3) * 4 + 4 * MB)
  })

  it('writes the dialog row from the size and the model answer time', () => {
    expect(aiDialogLine(195 * MB, { answerSeconds: [10, 30] })).toBe('Adds about 195 MB. The page answers in 10 to 30 seconds.')
    expect(aiDialogLine(300 * MB, { answerSeconds: [20, 30] })).toBe('Adds about 300 MB. The page answers in 20 to 30 seconds.')
  })

  it('the default model keeps its page under the ceiling and its prompt within the grammar', () => {
    expect(PAGE_AI_MODEL.maxParts).toBeLessThanOrEqual(9)
    expect(PAGE_AI_MODEL.answerSeconds[0]).toBeLessThan(PAGE_AI_MODEL.answerSeconds[1])
    expect(PAGE_AI_MODEL.credits.join(' ')).toMatch(/Apache-2\.0/)
    expect(PAGE_AI_MODEL.credits.join(' ')).toMatch(/wllama/)
    expect(PAGE_AI_MODEL.file).toMatch(/\.gguf$/)
  })
})
