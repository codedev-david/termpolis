// The "by meaning" half of finding the parts of the world a question is about: each part's text embedded once (in the
// background, with the bundled bge model the project memory already uses) and compared with the question. Until those
// vectors exist the question is matched by words and names alone, which the retrieval is built to do on its own.

export type EmbedFn = (texts: string[], opts?: { isQuery?: boolean }) => Promise<(number[] | null)[]>

export interface SmartScorer {
  /** Starts embedding the parts of this world in the background, unless it already has (or is). */
  warm(key: string, texts: string[]): void
  /** Cosine scores of every part against the question, or undefined when the vectors are not ready within `waitMs` or any failed. */
  scores(key: string, texts: string[], question: string, waitMs: number): Promise<number[] | undefined>
}

const cosine = (a: number[], b: number[]): number => {
  let dot = 0
  let na = 0
  let nb = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb)
}

export function createSmartScorer(embed: EmbedFn): SmartScorer {
  /** Only the latest world is kept: one open world at a time. */
  let cached: { key: string; vectors: Promise<number[][] | null> } | null = null

  const vectorsOf = (key: string, texts: string[]): Promise<number[][] | null> => {
    if (cached?.key === key) return cached.vectors
    const vectors = embed(texts, { isQuery: false }).then(
      (rows) => (rows.length === texts.length && rows.every((r): r is number[] => Array.isArray(r)) ? rows : null),
      () => null,
    )
    const entry = { key, vectors }
    cached = entry
    // A failed try is not kept: the worker may be back by the next question.
    void vectors.then((v) => { if (v === null && cached === entry) cached = null })
    return vectors
  }

  return {
    warm(key, texts) { void vectorsOf(key, texts) },
    async scores(key, texts, question, waitMs) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs) })
      try {
        const rows = await Promise.race([vectorsOf(key, texts), late])
        if (!rows) return undefined
        const [q] = await embed([question], { isQuery: true }).catch(() => [null])
        return q ? rows.map((r) => cosine(q, r)) : undefined
      } catch {
        return undefined
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
