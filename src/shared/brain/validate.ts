// The validator (package BRAIN): the model's phrasing is used only when every check here passes. A cite must be a
// label in the facts it was given; the answer may name no part, file or number the facts and the question do not
// contain; it must be short and plain text. Any failure is a reason string, and the caller says the extractive
// answer instead, so a wrong phrasing never reaches the person. Pure and ES2020.
import { BRAIN_MAX_WORDS } from './config'
import type { PromptFact } from './prompt'

export type RejectReason = 'malformed' | 'no-cite' | 'bad-cite' | 'too-long' | 'too-short' | 'markup' | 'invented-part' | 'invented-name' | 'invented-number' | 'unfaithful'

export type Verdict = { ok: true; answer: string; cites: string[] } | { ok: false; reason: RejectReason }

/** The part names the validator reads. */
export interface NamedParts {
  buildings: Array<{ name: string }>
  externals: Array<{ name: string }>
  districts: Array<{ name: string }>
}

export interface ValidateContext {
  question: string
  facts: PromptFact[]
  /** Every part of the world: its name must not appear in the answer unless the facts or question say it. Only the names are read (a WorldDoc fits; so does the exported page's list of names, which has no document). */
  doc: NamedParts
}

const MIN_WORDS = 3
/** The share of an answer's content words that must come from the facts (or the question). */
export const FAITHFUL_SHARE = 0.5

const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length
/** Letters and numbers only, one case: names compare without punctuation. */
const squash = (s: string): string => ' ' + words(s).join(' ') + ' '

/** The words that carry meaning: no short function words. */
const SMALL = new Set(('the a an and or of to in on for with from by is are was were be been it its this that these those as at not no but so if then than ' +
  'which who what when where how why does do did has have had can will would should could may might there here they them their you your we our i me my he she his her').split(' '))

const parse = (raw: string): { answer: unknown; cites: unknown } | null => {
  let text = raw.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text)
  if (fence) text = fence[1]
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as { answer: unknown; cites: unknown }) : null
  } catch { return null }
}

/** Checks the model's raw output. */
export function validateAnswer(raw: string, ctx: ValidateContext): Verdict {
  const v = parse(raw)
  if (!v || typeof v.answer !== 'string' || !Array.isArray(v.cites)) return { ok: false, reason: 'malformed' }
  const answer = v.answer.replace(/\s+/g, ' ').trim()
  const known = new Set(ctx.facts.map((f) => f.label))
  const cites: string[] = []
  for (const c of v.cites) {
    if (typeof c !== 'string') return { ok: false, reason: 'malformed' }
    const label = c.replace(/^\[|\]$/g, '').trim()
    if (!known.has(label)) return { ok: false, reason: 'bad-cite' }
    if (cites.indexOf(label) < 0) cites.push(label)
  }
  if (cites.length === 0) return { ok: false, reason: 'no-cite' }
  const count = wordCount(answer)
  if (count > BRAIN_MAX_WORDS) return { ok: false, reason: 'too-long' }
  if (count < MIN_WORDS) return { ok: false, reason: 'too-short' }
  // Plain sentences only: no code, links, lists, headings or leftover labels.
  if (/[`<>{}[\]|]|https?:\/\/|^\s*[-*#\d]+[.)]?\s|\*\*|\bE\d+\b/.test(answer)) return { ok: false, reason: 'markup' }

  // Said by the facts or the question: what the answer may repeat.
  const said = squash(ctx.facts.map((f) => `${f.part} ${f.text}`).join(' ') + ' ' + ctx.question)
  const hasSaid = (s: string): boolean => said.indexOf(squash(s)) >= 0
  const ans = squash(answer)

  // A part of the world the facts do not mention.
  const partNames = [...ctx.doc.buildings.map((b) => b.name), ...ctx.doc.externals.map((x) => x.name), ...ctx.doc.districts.map((d) => d.name)]
  for (const name of partNames) {
    const n = squash(name)
    if (n.trim() === '' || n.trim().length < 3) continue
    if (ans.indexOf(n) >= 0 && !hasSaid(name)) return { ok: false, reason: 'invented-part' }
  }
  // A file, path or identifier the facts do not contain.
  const idents = answer.match(/[\w./-]+\.[A-Za-z]{1,5}\b|\b[a-z]+[A-Z]\w*|\b\w+_\w+\b|\b[\w-]+\/[\w./-]+/g) ?? []
  for (const id of idents) if (!hasSaid(id)) return { ok: false, reason: 'invented-name' }
  // A number the facts and question do not contain.
  const numbers = answer.match(/\d[\d,.]*/g) ?? []
  for (const n of numbers) if (!hasSaid(n.replace(/[.,]+$/, ''))) return { ok: false, reason: 'invented-number' }

  // Mostly the facts' own words (a cheap guard against a fluent answer that is about something else).
  const content = words(answer).filter((w) => !SMALL.has(w) && w.length > 2)
  if (content.length > 0) {
    const stem = (w: string): string => w.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '')
    const base = new Set(words(said).map(stem))
    const found = content.filter((w) => base.has(stem(w))).length
    if (found / content.length < FAITHFUL_SHARE) return { ok: false, reason: 'unfaithful' }
  }
  return { ok: true, answer, cites }
}
