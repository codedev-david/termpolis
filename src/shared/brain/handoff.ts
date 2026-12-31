// When a question goes to the person's own agent instead of being answered on this computer (package BRAIN). Every
// rule here is deterministic and says why: the model never decides it. A question goes on to the agent when it asks
// for a change to the code, for a diagnosis or the history of the project, for what is live right now, when nothing
// the world records answers it with confidence, or when it uses words the world never records. Pure and ES2020.
import type { Retrieval } from './retrieve'

export type HandoffReason =
  | 'change' | 'diagnosis' | 'speed' | 'history' | 'live' | 'not-found' | 'unknown-word' | 'no-facts'
  | 'ambiguous' | 'no-route' | 'unclear'

/** The plain words the answer's note gives for each reason ("Answered by your agent: ..."). */
export const HANDOFF_WORDS: Record<HandoffReason, string> = {
  change: 'it changes the code, which only your agent does',
  diagnosis: 'it asks what is wrong, which needs your agent to look',
  speed: 'it asks what is slow or failing, which your agent weighs up',
  history: 'it asks about the project\'s history, which the map does not keep',
  live: 'it asks about something live, which the map does not see',
  'not-found': 'the map does not say',
  'unknown-word': 'it uses words the map does not have',
  'no-facts': 'the map has nothing written down about it',
  ambiguous: 'more than one part fits what you named',
  'no-route': 'the map shows no route between those parts',
  unclear: 'the map could not pin down what you meant'
}

/** A verb that asks for the code to be changed, at the start of the question (after a polite opening) or after "how do I". */
const OPENING = '(?:(?:please|hey|ok|okay|so|now)[ ,]+)*(?:(?:can|could|would|will) you(?: please)?|i (?:want|need|would like) you to|let\'?s|you should|go ahead and|help me|how (?:do|can|should|would|could) (?:i|we)|i (?:want|need) to|how to)?\\s*'
const CHANGE_VERBS = 'add|change|fix|implement|refactor|rename|delete|remove|write|update|create|make|build|migrate|upgrade|install|rewrite|replace|move|split|merge|deploy|commit|push|run|debug|optimi[sz]e|generate|patch|revert|set up|configure|turn (?:on|off)|enable|disable'
const CHANGE = new RegExp(`^\\s*${OPENING}(?:${CHANGE_VERBS})\\b`, 'i')
/** "how do I fix", "how would we add": the verb after the opening. */
const CHANGE_LATER = new RegExp(`\\bhow (?:do|can|should|would|could|to) (?:i |we |you )?(?:${CHANGE_VERBS})\\b`, 'i')

const DIAGNOSIS = /\b(?:why (?:is|are|does|did|was|were|isn'?t|aren'?t|won'?t|doesn'?t|didn'?t|can'?t|am i)\b[^.?!]*\b(?:fail\w*|broken|break\w*|slow|crash\w*|error\w*|bug\w*|wrong|stuck|hang\w*|freez\w*|lag\w*|not working|(?:isn'?t|doesn'?t|won'?t|not) work\w*)|what'?s wrong|what is wrong|not working|doesn'?t work|isn'?t working|stack ?trace|exception|error message|failing|keeps? (?:failing|crashing)|root cause)\b/i
/** What is slow, or fails most: what was found in the code and what the cloud measured go with a question to the agent only. */
const SPEED = /\b(?:slow(?:er|est|ly|ness)?|bottle-?necks?|latency|response times?|(?:performance|speed) (?:issues?|problems?)|(?:most|many) errors|(?:error|failure) rates?)\b/i
const HISTORY = /\b(?:who (?:wrote|changed|added|made|broke|touched|owns)|when (?:was|did|were)|last (?:commit|change|release|deploy|time)|history|blame|changelog|since (?:when|which|what version)|which (?:commit|pr|pull request|version|release)|git log|regress\w*|used to)\b/i
const LIVE = /\b(?:right now|currently running|is it running|is (?:the )?(?:build|ci|pipeline|server|service|app) (?:up|down|running|green|red|passing|failing|broken)|status of|how many (?:users|requests|people)|uptime|in production|ci (?:status|result)|build status|latest (?:build|run|release|version))\b/i

/** What the cloud view reads: what is up, deployed or failing. Asked about the code instead ("how is the app shut down"), it stays. */
const CLOUD = /(?:^(?:so |and )?(?:is|are|what'?s|(?:what|which)(?: [\w.-]+){0,4} (?:is|are)) (?:[\w.-]+ ){0,4}(?:(?<!set |shut )(?:up|down)|offline|degraded|deployed)\b|\b(?:(?:un)?healthy|outages?|(?:runs?|running|deployed|hosted|live) (?:in|on) (?:the )?(?:cloud|azure|aws)|(?:cloud|azure|aws) (?:services|resources)|how many (?:failures|exceptions)|today|yesterday|last (?:night|\d+ (?:hours|days)))\b)/i

/** Why the question's own words send it to the agent (change, diagnosis, history, live), or null. */
export function askKind(question: string): HandoffReason | null {
  const q = question.replace(/\s+/g, ' ').trim()
  if (CHANGE.test(q) || CHANGE_LATER.test(q)) return 'change'
  if (DIAGNOSIS.test(q)) return 'diagnosis'
  if (SPEED.test(q)) return 'speed'
  if (HISTORY.test(q)) return 'history'
  if (LIVE.test(q) || CLOUD.test(q)) return 'live'
  return null
}

/** The share of a question's content words no part of the world uses, from which the words are "not in the map". */
export const UNKNOWN_SHARE = 0.5

/** A word that reads as code: a file name, a path, a camelCase or snake_case name, a call. */
const CODE_WORD = /(?:\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|py|go|rs|java|kt|cs|rb|php|swift|md|ya?ml|toml|css|html|sh)\b|\b[a-z]+[A-Z]\w*|\b\w+_\w+\b|\w+\(\))/

/** The route for a question that was retrieved for, or the reason it goes to the agent. */
export function routeOf(question: string, r: Retrieval, hasFacts: boolean): { route: 'local' } | { route: 'agent'; reason: HandoffReason } {
  const kind = askKind(question)
  if (kind) return { route: 'agent', reason: kind }
  if (r.hits.length === 0 || !r.confident) return { route: 'agent', reason: 'not-found' }
  // Most of what was asked is not in the map, or a name written like code is not in it: the map cannot answer it.
  if (r.words > 0 && r.missing / r.words >= UNKNOWN_SHARE) return { route: 'agent', reason: 'unknown-word' }
  if (CODE_WORD.test(question) && r.missing > 0) return { route: 'agent', reason: 'unknown-word' }
  if (!hasFacts) return { route: 'agent', reason: 'no-facts' }
  return { route: 'local' }
}
