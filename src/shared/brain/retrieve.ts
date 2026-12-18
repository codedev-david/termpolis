// Retrieval for the brain (package BRAIN): the existing Ask index (BM25, the bge meaning scores when the caller has
// them, and the name fit) picks the parts that answer a question. The same ranking the exported page uses; nothing
// here is the model's. Pure and ES2020.
import { askEntries, bm25Scores, buildBm25, nameFit, rankAsk, tokenize, type AskEntry, type AskHit, type Bm25 } from '../world/askIndex'
import type { WorldDoc } from '../world/types'
import { BRAIN_MAX_PARTS } from './config'

/** The best keyword score below which nothing was found with confidence. The Termpolis fixture world's 15 questions
 *  all score above it for the parts they name; a question no part answers scored 0.24 (the spike's M06). */
export const KEYWORD_FLOOR = 1.0

/** A world's index, built once per world (the entries and their keyword index). */
export interface BrainIndex { entries: AskEntry[]; ix: Bm25 }

export const buildIndex = (doc: WorldDoc): BrainIndex => {
  const entries = askEntries(doc)
  return { entries, ix: buildBm25(entries.map((e) => e.text)) }
}

export interface Retrieval {
  hits: AskHit[]
  /** The best keyword score over every entry. */
  topKeyword: number
  /** The best name fit (WHOLE_NAME is 2): the question says a part's name. */
  topName: number
  /** The question's content words, and how many of them no entry of the world uses. */
  words: number
  missing: number
  /** The content words no entry of the world uses. */
  missingWords: string[]
  /** A hit that is found with confidence: a name the question says, or a keyword score above the floor. */
  confident: boolean
}

/** Words that give a question its shape and say nothing about the world. */
const SHAPE = new Set(('explain tell describe show give list work works working happen happens happening mean means ' +
  'kind sort way part parts thing things happen').split(' '))

/** The question's words as the index spells them. */
const contentWords = (question: string): string[] => Array.from(new Set(tokenize(question))).filter((w) => !SHAPE.has(w))

/**
 * The best parts for a question, with the numbers the hand-off decides on. `smart` is one meaning score per entry
 * (the caller's bge cosine against the entries' vectors), or absent: the keyword ranking and the name fit then stand alone.
 */
export function retrieve(index: BrainIndex, question: string, smart?: number[], limit = BRAIN_MAX_PARTS): Retrieval {
  const { entries, ix } = index
  const keyword = bm25Scores(ix, question)
  const named = nameFit(entries, question)
  const hits = entries.length === 0 ? [] : rankAsk(entries, { keyword, named, ...(smart && smart.length === entries.length ? { smart } : {}) }, limit)
  const topKeyword = keyword.reduce((m, x) => Math.max(m, x), 0)
  const topName = named.reduce((m, x) => Math.max(m, x), 0)
  const words = contentWords(question)
  const missingWords = words.filter((w) => ix.df[w] === undefined)
  return { hits, topKeyword, topName, words: words.length, missing: missingWords.length, missingWords, confident: hits.length > 0 && (topName >= 1 || topKeyword >= KEYWORD_FLOOR) }
}
