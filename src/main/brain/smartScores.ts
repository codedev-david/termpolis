// The "by meaning" half of finding the parts of the world a question is about: each part's text embedded once (in the
// background, with the bundled bge model the project memory already uses) and compared with the question. Until those
// vectors exist the question is matched by words and names alone, which the retrieval is built to do on its own.

export type EmbedFn = (texts: string[], opts?: { isQuery?: boolean }) => Promise<(number[] | null)[]>

export interface SmartScorer {
  /** Starts embedding the parts of this world in the background, unless it already has (or is). */
  warm(key: string, texts: string[]): void
  /** Cosine scores of every part against the question, or undefined when they are not there within `waitMs` or any failed. */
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

/** How many texts go to the embedder at once: how much is still done for a world that has changed meanwhile. */
const PIECE = 16

export function createSmartScorer(embed: EmbedFn): SmartScorer {
  type Entry = { key: string; vectors: Promise<number[][] | null> }
  /** Only the latest world is kept: one open world at a time. */
  let cached: Entry | null = null
  /** The vectors so far, by text. A world's key changes with every build of it, and nearly all of its texts do not: embedding
   *  them all again took a whole processor for a minute or more, just as the map was being drawn. */
  let kept = new Map<string, number[]>()

  /** Embeds the texts not embedded yet, a piece at a time; null when one failed or a newer world took over. */
  const fill = async (entry: Entry, texts: string[], before: Promise<unknown> | undefined): Promise<number[][] | null> => {
    await before // the world before this one stops after the piece it is on, and what it did is kept
    const missing = [...new Set(texts)].filter((t) => !kept.has(t))
    for (let i = 0; i < missing.length; i += PIECE) {
      if (cached !== entry) return null
      const piece = missing.slice(i, i + PIECE)
      const rows = await embed(piece, { isQuery: false }).catch(() => [])
      piece.forEach((t, n) => { const row = rows[n]; if (Array.isArray(row)) kept.set(t, row) })
      if (!piece.every((t) => kept.has(t))) return null
    }
    if (cached !== entry) return null
    const rows = texts.map((t) => kept.get(t) as number[])
    kept = new Map(texts.map((t, i) => [t, rows[i]]))
    return rows
  }

  const vectorsOf = (key: string, texts: string[]): Promise<number[][] | null> => {
    if (cached?.key === key) return cached.vectors
    const before = cached?.vectors
    const entry: Entry = { key, vectors: Promise.resolve(null) }
    cached = entry
    entry.vectors = fill(entry, texts, before)
    // A failed try is not kept: the worker may be back by the next question.
    void entry.vectors.then((v) => { if (v === null && cached === entry) cached = null })
    return entry.vectors
  }

  return {
    warm(key, texts) { void vectorsOf(key, texts) },
    async scores(key, texts, question, waitMs) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs) })
      try {
        const rows = await Promise.race([vectorsOf(key, texts), late])
        if (!rows) return undefined
        // Under the same limit: on a busy computer the question can wait a minute for its turn on the embedder.
        const asked = await Promise.race([embed([question], { isQuery: true }).catch(() => [null]), late])
        const q = asked?.[0]
        return q ? rows.map((r) => cosine(q, r)) : undefined
      } catch {
        return undefined
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
