// AI Security Center — outbound prompt redaction + cloud-bound audit log.
//
// The premise: every AI agent that Termpolis launches reads from its terminal
// PTY. Any secret the user types is forwarded to the agent's network call.
// The provider's commercial-tier ToS already excludes API traffic from training,
// but a leaked AWS key or .env still got *transmitted*. Redaction + audit log
// give security-conscious teams a verifiable record (and, optionally, a way to
// detect well-shaped secrets in the prompt path).
//
// Storage: JSONL file in userData with size-bounded rotation. Settings are a
// small JSON file alongside it. Both are local-only — no network.

// v1.26 — NAMESPACE import, deliberately, NOT `import { app } from 'electron'`.
//
// swarmMemory -> memoryAudit -> this module, and swarmMemory now runs in a utilityProcess. That
// child's `electron` exports ONLY { default, net, systemPreferences } — no `app`. Under CJS a missing
// export is just `undefined`; under ESM (this app is "type": "module") a missing NAMED export is a
// link-time SyntaxError that kills the child before a line of it runs. The memory host would then die
// on every launch and fall back to the main thread forever — silently, which is the worst kind.
//
// A namespace import LINKS in both processes (verified against a real Electron 30.5.1 fork): main
// gets a working `electron.app`, the child gets `undefined` — and that is fine, because the only use
// is inside initAiSecurity(), which main calls and the child never does. Only scanText (a pure regex
// function) is reachable from the memory graph. A DEFAULT import would also link, but it would break
// the ~40 suites that mock electron as `vi.mock('electron', () => ({ app: … }))` with no `default`.
// Guarded by tests/electron/memoryHostImportGraph.test.ts.
import * as electron from 'electron'
import { promises as fs, existsSync, mkdirSync } from 'fs'
import { join } from 'path'
import { atomicWriteText } from './agentConfigIO'
import { offMainFiles } from './offMainFiles'
import { detectorStart, headless, keySpans, type KeySpan } from './keyMaterial'
import { RULES, forEachMatch, requiredLiteral, scanText, type RedactionRule, type ScanResult } from './secretScan'

// The scanner is in secretScan.ts (electron-free, so the world host can run it); these are the names callers always imported from here.
export { RULES, requiredLiteral, scanText } from './secretScan'
export type { ScanResult } from './secretScan'

const SETTINGS_FILE = 'ai-security-settings.json'
const AUDIT_FILE = 'ai-security-audit.jsonl'
const AUDIT_PREV = 'ai-security-audit.prev.jsonl'
const MAX_AUDIT_BYTES = 10 * 1024 * 1024

export interface AiSecuritySettings {
  // NOTE: `redactionEnabled` is gone. It tried to REDACT a prompt before it reached the PTY,
  // which meant withholding keystrokes — and the handler then never wrote them, so typing
  // "hello<CR>" delivered only "\r". It also could not have worked: against a TUI agent the
  // text is already in the agent's own line buffer by the time you hit Enter. Replaced by
  // always-on WATCH: forward every byte untouched, and record what went out.
  auditEnabled: boolean
  strictGeminiPaidOnly: boolean
  /** Block `git commit` / `git push` when the staged diff or unpushed patch carries a secret. */
  commitShield: boolean
  /** Flag agent network traffic to hosts outside the known AI-provider allowlist. */
  egressGuard: boolean
  /** Redact secrets out of a memory BEFORE it is persisted to the brain. */
  memoryScrub: boolean
}

export interface AuditEntry {
  ts: string
  agent: string
  event:
    | 'terminal_open'
    | 'terminal_close'
    | 'redaction_hit' // legacy: only ever appears in logs written before v1.25.2
    | 'prompt_secret_sent' // a secret WAS sent to a model. Names + rule ids only, never values.
    | 'code_chunk_sent'
    | 'env_dump_sent'
    | 'manual_scan'
    | 'sensitive_file_read'
    | 'commit_scan'
    | 'commit_blocked'
    | 'push_blocked'
    // The shield tried to scan and COULD NOT. Recorded because a security control whose failure is
    // indistinguishable from success is the worst kind of control: you go on believing you are
    // protected. Fail-open stays (git must never wedge) — but it stops being silent.
    | 'shield_scan_failed'
    | 'egress_violation'
    | 'import_scan'
    | 'import_blocked'
    | 'memory_scrub'
    // Linked machines (screenText): a credential taken out of a prompt or an answer on its way
    // between two computers, or a possible one left in. Rule ids and counts only, never values.
    | 'linked_secret_removed'
    | 'linked_secret_flagged'
  terminalId?: string
  byteCount?: number
  hitCount?: number
  notes?: string
}

let userDataDir = ''
let settings: AiSecuritySettings = {
  auditEnabled: true,
  strictGeminiPaidOnly: false,
  commitShield: true,
  egressGuard: true,
  memoryScrub: true,
}
let initialized = false

function settingsPath(): string { return join(userDataDir, SETTINGS_FILE) }
function auditPath(): string { return join(userDataDir, AUDIT_FILE) }
function auditPrevPath(): string { return join(userDataDir, AUDIT_PREV) }

export function initAiSecurity(): void {
  if (initialized) return
  // Main-process only — see the default-import note at the top of this file. Never reached from the
  // memory utilityProcess, which imports this module solely for scanText.
  userDataDir = electron.app.getPath('userData')
  if (!existsSync(userDataDir)) {
    try { mkdirSync(userDataDir, { recursive: true }) } catch {}
  }
  try {
    if (existsSync(settingsPath())) {
      const raw = require('fs').readFileSync(settingsPath(), 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        settings = {
          strictGeminiPaidOnly: parsed.strictGeminiPaidOnly === true,
          // Default-ON gates. An ABSENT key means "never configured", so it keeps the
          // secure default — existing installs get the protection on upgrade. Only an
          // explicit `false` (the user turned it off) opts out.
          auditEnabled: parsed.auditEnabled !== false,
          commitShield: parsed.commitShield !== false,
          egressGuard: parsed.egressGuard !== false,
          memoryScrub: parsed.memoryScrub !== false,
        }
      }
    }
  } catch {}
  initialized = true
}

function persist(): void {
  try { atomicWriteText(settingsPath(), JSON.stringify(settings, null, 2)) } catch {}
}

export function getSettings(): AiSecuritySettings {
  if (!initialized) initAiSecurity()
  return { ...settings }
}

export function setAuditEnabled(value: boolean): AiSecuritySettings {
  if (!initialized) initAiSecurity()
  settings.auditEnabled = value === true
  persist()
  return getSettings()
}

export function setStrictGeminiPaidOnly(value: boolean): AiSecuritySettings {
  if (!initialized) initAiSecurity()
  settings.strictGeminiPaidOnly = value === true
  persist()
  return getSettings()
}

export function setCommitShield(value: boolean): AiSecuritySettings {
  if (!initialized) initAiSecurity()
  settings.commitShield = value === true
  persist()
  return getSettings()
}

export function setEgressGuard(value: boolean): AiSecuritySettings {
  if (!initialized) initAiSecurity()
  settings.egressGuard = value === true
  persist()
  return getSettings()
}

export function setMemoryScrub(value: boolean): AiSecuritySettings {
  if (!initialized) initAiSecurity()
  settings.memoryScrub = value === true
  persist()
  return getSettings()
}

//
// This used to try to REDACT a prompt before it reached the PTY, which meant withholding
// keystrokes ('stage') until submit. That was broken twice over:
//
//   1. The handler returned on 'stage' WITHOUT writing to the PTY, and 'flush' only ever
//      wrote the newest chunk — so typing "hello<CR>" delivered just "\r". Your text was
//      silently eaten and never echoed. (Invisible only because the toggle defaulted off.)
//   2. It cannot work anyway. Against a TUI agent like Claude Code the text lives in the
//      AGENT'S OWN line buffer by the time you press Enter; writing a "redacted" version to
//      the PTY would APPEND to it, not replace it. You cannot un-send what the agent holds.
//
// So we no longer pretend. Every byte is forwarded IMMEDIATELY and UNMODIFIED — the
// `writeChunk === data` invariant below is the entire "don't touch" contract, and it is
// pinned by tests. We scan a shadow copy on submit/paste purely to RECORD what went out.
// Detection, not prevention — and honest about which it is.
//
// Cost: the scan never runs per keystroke, only on Enter or paste. ~0.05 ms for a typical
// prompt (0.3% of a 60fps frame); 2.8 ms for a 100 KB paste. The WASM embedder that once
// caused typing lag was 100-300 ms — three orders of magnitude more.
//
//   action: 'pass'     — nothing to report (mid-typing, non-AI terminal, or a clean submit)
//           'observed' — a secret was found in what was just sent. Already forwarded.
export interface OutboundDecision {
  action: 'pass' | 'observed'
  /** ALWAYS identical to `data`. Never withheld, never rewritten. This is the contract. */
  writeChunk: string
  newStaging: string
  scan?: ScanResult
  codeChunk?: CodeChunkSignals
  envDump?: EnvDumpSignals
  isSubmit: boolean
  isPaste: boolean
}

export interface OutboundOptions {
  isAiTerminal: boolean
  pasteThreshold?: number
  stageCap?: number
}

const DEFAULT_PASTE_THRESHOLD = 32
const DEFAULT_STAGE_CAP = 64 * 1024

// A paste reaches the PTY the way any terminal sends one: each line break is \r (what Enter
// sends), and the whole paste is wrapped in bracketed-paste markers whenever the program asked
// for them — every agent TUI does, and so do bash and zsh. The markers are framing, not text.
// Every pattern here is written against plain lines, so it must look past them: a `^`-anchored
// rule cannot match the first line of a paste through ESC[200~, and an env dump that arrives as
// one marker-led, \r-separated line counts as zero variables.
const PASTE_MARKERS = /\x1b\[20[01]~/g
export function stripPasteMarkers(data: string): string {
  return data.replace(PASTE_MARKERS, '')
}

export function processOutboundChunk(
  prevStaging: string,
  data: string,
  opts: OutboundOptions,
): OutboundDecision {
  const pasteThreshold = opts.pasteThreshold ?? DEFAULT_PASTE_THRESHOLD
  const stageCap = opts.stageCap ?? DEFAULT_STAGE_CAP
  if (typeof data !== 'string' || data.length === 0) {
    return { action: 'pass', writeChunk: data ?? '', newStaging: prevStaging, isSubmit: false, isPaste: false }
  }
  if (!opts.isAiTerminal) {
    return { action: 'pass', writeChunk: data, newStaging: '', isSubmit: false, isPaste: false }
  }
  let buf = (prevStaging || '') + data
  if (buf.length > stageCap) buf = buf.slice(-stageCap)
  const isSubmit = /[\r\n]/.test(data)
  const isPaste = data.length >= pasteThreshold

  // Mid-typing: forward the keystroke straight through and keep a shadow copy for context.
  // We do NOT scan per keystroke — only what is actually submitted or pasted.
  if (!isSubmit && !isPaste) {
    return { action: 'pass', writeChunk: data, newStaging: buf, isSubmit, isPaste }
  }

  // Scan the TEXT: framing stripped, every line break a plain \n (see stripPasteMarkers).
  const text = stripPasteMarkers(buf).replace(/\r\n?/g, '\n')
  const scan = scanText(text)
  const codeChunk = detectCodeChunk(text)
  const envDump = detectEnvDump(text)
  const newStaging = isSubmit ? '' : buf

  if (scan.hitCount > 0) {
    return {
      action: 'observed',
      writeChunk: data, // unmodified — it has already gone to the agent; we only record it
      newStaging,
      scan,
      codeChunk: codeChunk.isCode ? codeChunk : undefined,
      envDump: envDump.isEnvDump ? envDump : undefined,
      isSubmit,
      isPaste,
    }
  }
  return {
    action: 'pass',
    writeChunk: data,
    newStaging,
    scan,
    codeChunk: codeChunk.isCode ? codeChunk : undefined,
    envDump: envDump.isEnvDump ? envDump : undefined,
    isSubmit,
    isPaste,
  }
}

// Result of inspecting an outbound prompt for code-shaped or env-shaped content.
// We surface this *as a hint* — never as a hard block — because legitimate
// "explain this snippet" prompts are exactly the workflow Termpolis exists to
// support. The renderer is expected to show a one-time confirm UI when this
// fires, log the user's choice, and proceed. Defaults are conservative
// (>2 KB AND multiple structural signals) to avoid alert fatigue.
export interface CodeChunkSignals {
  isCode: boolean
  byteSize: number
  lineCount: number
  signals: string[]
}

const CODE_KEYWORDS = [
  'function', 'class', 'import', 'export', 'const ', 'let ', 'var ',
  'def ', 'return', 'public ', 'private ', 'package ', 'interface ',
  'struct ', 'fn ', 'async ', 'await ', '=>', '<?php', '#include',
]

export function detectCodeChunk(text: string, byteThreshold = 2048): CodeChunkSignals {
  const out: CodeChunkSignals = { isCode: false, byteSize: 0, lineCount: 0, signals: [] }
  if (typeof text !== 'string' || !text) return out
  out.byteSize = Buffer.byteLength(text, 'utf8')
  const lines = text.split(/\r?\n/)
  out.lineCount = lines.length
  if (out.byteSize < byteThreshold) return out
  const indented = lines.filter((l) => /^[ \t]{2,}\S/.test(l)).length
  if (indented >= 5 && indented / Math.max(lines.length, 1) >= 0.2) out.signals.push('indentation')
  const braces = (text.match(/[{}();]/g) || []).length
  if (braces / Math.max(text.length, 1) >= 0.02) out.signals.push('punctuation')
  const lower = text.toLowerCase()
  const kwHits = CODE_KEYWORDS.reduce((n, kw) => (lower.includes(kw) ? n + 1 : n), 0)
  if (kwHits >= 3) out.signals.push('keywords')
  if (/^\s*(import|from|using|package|#include)\b/m.test(text)) out.signals.push('module-decl')
  out.isCode = out.signals.length >= 2
  return out
}

// Detect a shell-style env dump (KEY=VALUE lines) — the catch-all for "user
// pasted their .env into the prompt". Per-line regex hits aren't enough alone;
// require N+ lines of UPPER_SNAKE=value to fire so unrelated `export FOO=1`
// snippets don't trip it.
export interface EnvDumpSignals {
  isEnvDump: boolean
  varCount: number
  variableNames: string[]
}

export function detectEnvDump(text: string, threshold = 5): EnvDumpSignals {
  const out: EnvDumpSignals = { isEnvDump: false, varCount: 0, variableNames: [] }
  if (typeof text !== 'string' || !text) return out
  const lines = text.split(/\r?\n/)
  const re = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,})\s*=\s*\S/
  for (const ln of lines) {
    const m = re.exec(ln)
    if (m) {
      out.varCount++
      if (out.variableNames.length < 20) out.variableNames.push(m[1])
    }
  }
  out.isEnvDump = out.varCount >= threshold
  return out
}

/** What screenText found, by rule id: how many matches. */
/** What screenText is told of where `input` starts (its `cutStart`): at no cut, or at a cut another
 *  computer made before screening (`true`) or after screening with this screen (`'screened'`). */
export type CutStart = boolean | 'screened'

export interface SecretScreen {
  /** The text with every credential it removed replaced by `[REDACTED:<rule>]`: a high-precision
   *  rule's match, or a private key its bytes show to be one (keyMaterial). Nothing else in it
   *  changes: what only looks like a credential is left exactly as it was. */
  text: string
  /** The rules, and how many credentials each took out. A JWK's or an RSAKeyValue's private
   *  members are one credential. */
  removed: Record<string, number>
  /** The rules that matched what only looks like a credential, and how many times: the heuristic
   *  rules, and anything key-shaped that is no key (a BEGIN line with no key under it, a made-up
   *  body, a public key under a private BEGIN line, a placeholder). One that overlaps a removed
   *  match isn't counted: the credential in it went with that. */
  flagged: Record<string, number>
  /** Where in `text` each marker this screen put there starts and ends (`[start, end)`), in order.
   *  Only those: text that only reads like a marker, one an earlier screen wrote included, is the
   *  text's own. What cuts the text to its end keeps these whole (linkedJobs' keepEnd). */
  markers: Array<[number, number]>
}

interface Span {
  rule: string
  from: number
  to: number
}

/** What screenText takes out (`remove`) or leaves in and reports (`flag`): a rule's match, or what
 *  a key detector found (keyMaterial's KeySpan). */
type Finding = Span & Pick<KeySpan, 'cls' | 'group'>

/** The rules that take a private-key block by how its lines are laid out. */
const KEY_BLOCK_RULES: ReadonlySet<string> = new Set(['private_key', 'gpg_block', 'ssh_dsa_pubkey'])

/** The rules screenText runs: all but the three key-block rules. Text that crosses to another
 *  computer is screened for private keys by what their bytes decode to instead (keyMaterial). Taken
 *  by its layout, a key in a listing, a log, string literals or a diff crossed, and ordinary text
 *  between a BEGIN and an END mention was removed. The three stay in RULES for every other
 *  consumer: the commit and push shield, the git hook, the prompt watch, the MCP gateway and the
 *  memory scrub. */
export const SCREEN_RULES: readonly RedactionRule[] = RULES.filter((rule) => !KEY_BLOCK_RULES.has(rule.id))

/** Text that crosses to another computer (Linked machines), screened in two tiers. A credential
 *  whose own shape names it is removed: a high-precision rule's match (RedactionRule.precision), or
 *  a private key, recognised by what its bytes decode to (keyMaterial). Anything that only looks
 *  like one is reported and left alone, because the text is usually code and a removed fixture or
 *  example would corrupt it. Values are never returned: only rule ids and counts.
 *
 *  The other computer controls this text, so it runs in linear time: the output is built in one
 *  pass over what was found, where scanText rewrites the whole text once per match. Overlapping
 *  finds (an Anthropic key is an OpenAI-shaped one too) are taken once, under the first in table
 *  order, the key detectors after the rules.
 *
 *  `keep`, for text that is cut to its tail: `input` is screened, and what comes back is what that
 *  made of its last `keep` characters, counting only what is in them. Cut first, a credential the
 *  cut ran through would lose its start (a key block its BEGIN line, a token its prefix) and match
 *  nothing, and the rest of it would go out as it is. A credential the cut runs through is taken
 *  whole, and the tail starts with its marker. Where each marker is comes back too (`markers`): a
 *  tail cut again (keepEnd) keeps those whole, and cuts what the text spelled like one as text.
 *
 *  `lookback`, with `keep`: how much of `input` before the tail the rules look at with it, however
 *  long `input` is; all of it without. A match is looked for from there as in the whole text, where
 *  a \b or a lookbehind sees what comes before. Sliced off instead, the text there would start as a
 *  word does, and a rule could start a match in the middle of one. The key detectors look further
 *  back, each for its own opener (keyMaterial's detectorStart): a BEGIN line up to 256 KB back when
 *  the cut falls among key lines. A longer key is taken from its END line.
 *
 *  `cutStart`: `input` is itself an end another computer cut. `true`: maybe before screening it, or
 *  with a screen that took keys by their layout (a version before 1.60.1): a key's tail at its start
 *  is removed with its END line however few of its lines the cut left, and a run of key lines there
 *  with no END line below it is reported. `'screened'`: after screening it with this screen (1.60.1
 *  or later), which took whole any key its cut ran through: nothing at its start is a key's tail,
 *  so random lines there above an END line (a dump, a list of hashes, a test key's made-up body)
 *  are only reported, as in the middle of a text. */
export function screenText(input: string, keep?: number, lookback?: number, cutStart?: CutStart): SecretScreen {
  const removed: Record<string, number> = {}
  const flagged: Record<string, number> = {}
  if (typeof input !== 'string' || !input) return { text: input ?? '', removed, flagged, markers: [] }
  const from = keep !== undefined && input.length > keep ? input.length - Math.max(0, keep) : 0
  const start = lookback !== undefined ? Math.max(0, from - Math.max(0, lookback)) : 0
  const found: Finding[] = []
  forEachMatch(
    input,
    (rule, m) => found.push({ rule: rule.id, cls: rule.precision === 'high' ? 'remove' : 'flag', from: m.index, to: m.index + m[0].length }),
    start,
    SCREEN_RULES,
  )
  const keysFrom = lookback !== undefined ? detectorStart(input, from, Math.max(0, lookback)) : 0
  const keys = keySpans(input, keysFrom, cutStart === true)
  // One at a time: spread into push(), a few hundred thousand finds overflow the call stack.
  for (const span of keys.spans) found.push(span)
  // Where the tail starts, unless a removal runs through it, a key's tail can sit right under it
  // with its head out of view; a text another computer cut starts at 0.
  const straddled = found.some((f) => f.cls === 'remove' && f.from < from && f.to > from)
  const cutAt = cutStart === true ? 0 : from > 0 && !straddled ? from : undefined
  for (const span of headless(input, keys.blocks, { start: keysFrom, cutAt, screenedStart: cutStart === 'screened' })) found.push(span)
  // Sorted by start; a stable sort keeps table order among those that start together.
  const taken = found.filter((f) => f.cls === 'remove').sort((a, b) => a.from - b.from)
  const cuts: Finding[] = []
  for (const t of taken) {
    const last = cuts[cuts.length - 1]
    if (last && t.from < last.to) last.to = Math.max(last.to, t.to)
    else cuts.push({ ...t })
  }
  let text = ''
  let at = from
  const markers: Array<[number, number]> = []
  // A JWK's or an RSAKeyValue's private members, each taken out, are counted as their one key.
  const groups = new Set<string>()
  for (const cut of cuts) {
    // Wholly before the tail: not in what is kept.
    if (cut.to <= from) continue
    text += input.slice(at, Math.max(at, cut.from))
    const marker = `[REDACTED:${cut.rule}]`
    markers.push([text.length, text.length + marker.length])
    text += marker
    at = cut.to
    const group = cut.group === undefined ? undefined : `${cut.rule}@${cut.group}`
    if (group === undefined || !groups.has(group)) removed[cut.rule] = (removed[cut.rule] ?? 0) + 1
    if (group !== undefined) groups.add(group)
  }
  text += input.slice(at)
  for (const look of found) {
    if (look.cls !== 'flag' || look.to <= from || overlapsCut(cuts, look)) continue
    // Text screened once already is screened again where it arrives, and `KEY=[REDACTED:gh_pat]`
    // looks like an assignment: a match around a marker is about a value that is gone.
    if (input.slice(look.from, look.to).includes('[REDACTED:')) continue
    flagged[look.rule] = (flagged[look.rule] ?? 0) + 1
  }
  return { text, removed, flagged, markers }
}

/** A private-key BEGIN line, which maskForDisplay takes to the end of its line. */
const PRIVATE_BEGIN_RE = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----/g

/** `input` for showing, not sending: every match of every rule replaced by `[REDACTED:<rule>]`, the
 *  heuristic ones too, and every key the detectors find, whatever they made of it. For the few
 *  words of a job that are written to a local log or shown on screen (a notification can show on a
 *  lock screen): there nobody needs the code to stay usable, and a possible credential is as well
 *  left out. From a private-key BEGIN line to the end of its line goes too, whatever follows it: a
 *  key on one line, or its lines joined by escapes, is all on the line a summary shows. Linear, as
 *  screenText is. */
export function maskForDisplay(input: string): string {
  if (typeof input !== 'string' || !input) return input ?? ''
  const spans: Span[] = []
  forEachMatch(input, (rule, m) => spans.push({ rule: rule.id, from: m.index, to: m.index + m[0].length }))
  const keys = keySpans(input)
  for (const span of keys.spans) spans.push(span)
  for (const span of headless(input, keys.blocks)) spans.push(span)
  const begin = new RegExp(PRIVATE_BEGIN_RE.source, 'g')
  // (each line's end is looked for once: BEGIN lines that share a line share it)
  let eol = -2
  for (let m = begin.exec(input); m !== null; m = begin.exec(input)) {
    if (eol !== -1 && eol < m.index) eol = input.indexOf('\n', m.index)
    spans.push({ rule: 'private_key', from: m.index, to: eol === -1 ? input.length : eol })
  }
  // Sorted by start; a stable sort names a cut after the first in table order that starts it.
  spans.sort((a, b) => a.from - b.from)
  let text = ''
  let at = 0
  for (const span of spans) {
    // One that starts inside a cut already made widens it: none of it is shown.
    if (span.from < at) {
      at = Math.max(at, span.to)
      continue
    }
    text += `${input.slice(at, span.from)}[REDACTED:${span.rule}]`
    at = span.to
  }
  return text + input.slice(at)
}

/** Whether `span` overlaps one of `cuts`, which are sorted and disjoint: only the last cut that
 *  starts before the span ends can. */
function overlapsCut(cuts: Span[], span: Span): boolean {
  let lo = 0
  let hi = cuts.length - 1
  let last = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cuts[mid].from < span.to) {
      last = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return last >= 0 && cuts[last].to > span.from
}

/** How big the live audit file is, as far as this process knows (-1: not measured yet). The old code asked the
 *  file system (existsSync + statSync) for it before EVERY append, on the main thread, and an append is
 *  made when someone types the name of an agent, pastes code, or closes a terminal. */
let auditBytes = -1

async function auditFileSize(path: string): Promise<number> {
  try { return (await fs.stat(path)).size } catch { return 0 }
}

/** Past the cap the live file becomes the previous one, replacing the one before it. */
async function rotateAuditIfNeeded(path: string): Promise<void> {
  if (auditBytes < 0) auditBytes = await auditFileSize(path)
  if (auditBytes < MAX_AUDIT_BYTES) return
  auditBytes = await auditFileSize(path) // confirm with the disk before moving anything
  if (auditBytes < MAX_AUDIT_BYTES) return
  try {
    await fs.unlink(auditPrevPath())
  } catch { /* none to replace */ }
  try {
    await fs.rename(path, auditPrevPath())
    auditBytes = 0
  } catch { /* locked: the next append tries again */ }
}

export async function appendAudit(entry: Omit<AuditEntry, 'ts'>): Promise<void> {
  if (!initialized) initAiSecurity()
  if (!settings.auditEnabled) return
  const full: AuditEntry = { ts: new Date().toISOString(), ...entry }
  const line = JSON.stringify(full) + '\n'
  const path = auditPath()
  try {
    // One operation at a time per file, in the order asked, through the bounded queue of offMainFiles: a flood
    // of audit lines is shed and counted there, it cannot pile up here.
    await offMainFiles.run(path, async () => {
      await rotateAuditIfNeeded(path)
      await fs.appendFile(path, line, 'utf8')
      auditBytes += Buffer.byteLength(line, 'utf8')
    })
  } catch {}
}

export async function getRecentAudit(limit = 200): Promise<AuditEntry[]> {
  if (!initialized) initAiSecurity()
  try {
    const raw = await fs.readFile(auditPath(), 'utf8')
    const lines = raw.split(/\r?\n/).filter(Boolean)
    const tail = lines.slice(Math.max(0, lines.length - limit))
    const out: AuditEntry[] = []
    for (const line of tail) {
      try { out.push(JSON.parse(line)) } catch {}
    }
    return out.reverse()
  } catch {
    return []
  }
}

export async function clearAudit(): Promise<void> {
  if (!initialized) initAiSecurity()
  const path = auditPath()
  await offMainFiles.run(path, async () => {
    try { await fs.unlink(path) } catch {}
    try { await fs.unlink(auditPrevPath()) } catch {}
    auditBytes = 0
  }).catch(() => {})
}

export function getAuditPath(): string {
  if (!initialized) initAiSecurity()
  return auditPath()
}

// Static facts surfaced in the security panel. These reflect the public,
// commercial-tier terms of service for each provider's API as of 2026-05-05.
// They're shipped as a JSON literal, not fetched, so the user can audit
// exactly what claims the panel is making. Update with each ToS change.
export interface AgentDataFact {
  agentId: string
  agentName: string
  trainingOptOut: 'default-off' | 'opt-out-required' | 'unknown'
  retentionDays: number | 'configurable' | 'unknown'
  privacyDocUrl: string
  consoleUrl: string
  notes: string
}

// Gemini account-mode detection. Gemini is the one mainstream agent where
// the *free* tier (OAuth-only login to a personal Google account) sends
// prompts to Google for product improvement — only paid surfaces (Vertex AI,
// Code Assist license, paid AI Studio API key) are contractually excluded
// from training. We can't *force* paid use, but we can tell the user, with
// evidence, which surface they're on.
export type GeminiMode =
  | 'paid-vertex'
  | 'paid-code-assist'
  | 'paid-api-key'
  | 'free-oauth'
  | 'unknown'

export interface GeminiAccountStatus {
  mode: GeminiMode
  safeForTraining: boolean
  evidence: string[]
  recommendation: string
}

export function detectGeminiAccount(env: NodeJS.ProcessEnv = process.env): GeminiAccountStatus {
  const evidence: string[] = []
  const has = (k: string) => typeof env[k] === 'string' && env[k]!.length > 0
  const truthy = (k: string) => has(k) && /^(1|true|yes)$/i.test(String(env[k]))

  if (has('GOOGLE_APPLICATION_CREDENTIALS') && has('GOOGLE_CLOUD_PROJECT')) {
    evidence.push('GOOGLE_APPLICATION_CREDENTIALS + GOOGLE_CLOUD_PROJECT set')
    return {
      mode: 'paid-vertex',
      safeForTraining: true,
      evidence,
      recommendation: 'Vertex AI / service-account credentials detected. Inputs/outputs are excluded from training under Google Cloud Customer Data terms.',
    }
  }
  if (truthy('GOOGLE_GENAI_USE_GCA')) {
    evidence.push('GOOGLE_GENAI_USE_GCA=true')
    return {
      mode: 'paid-code-assist',
      safeForTraining: true,
      evidence,
      recommendation: 'Gemini Code Assist license detected. Code and prompts are excluded from training per the Code Assist terms.',
    }
  }
  if (has('GEMINI_API_KEY') || has('GOOGLE_API_KEY')) {
    evidence.push((has('GEMINI_API_KEY') ? 'GEMINI_API_KEY' : 'GOOGLE_API_KEY') + ' set')
    return {
      mode: 'paid-api-key',
      safeForTraining: true,
      evidence,
      recommendation: 'Paid Gemini API key detected. Per Google AI Studio paid-tier terms, prompts on a billed key are not used to improve Google products.',
    }
  }
  return {
    mode: 'free-oauth',
    safeForTraining: false,
    evidence: ['No paid-tier env vars detected — Gemini CLI will fall back to personal Google OAuth.'],
    recommendation: 'WARNING: Free-tier OAuth login. Google may use your prompts and code to improve their products. To switch: set GEMINI_API_KEY (paid AI Studio), or GOOGLE_GENAI_USE_GCA=true (Code Assist license), or GOOGLE_APPLICATION_CREDENTIALS + GOOGLE_CLOUD_PROJECT (Vertex AI).',
  }
}

export const AGENT_FACTS: AgentDataFact[] = [
  {
    agentId: 'claude',
    agentName: 'Claude Code',
    trainingOptOut: 'default-off',
    retentionDays: 30,
    privacyDocUrl: 'https://www.anthropic.com/legal/commercial-terms',
    consoleUrl: 'https://console.anthropic.com/settings/privacy',
    notes: 'Anthropic Commercial Terms exclude API inputs/outputs from training by default. 30-day retention for abuse review unless zero-retention is enabled for eligible accounts.',
  },
  {
    agentId: 'codex',
    agentName: 'OpenAI Codex',
    trainingOptOut: 'default-off',
    retentionDays: 30,
    privacyDocUrl: 'https://openai.com/enterprise-privacy',
    consoleUrl: 'https://platform.openai.com/settings/organization/data-controls',
    notes: 'Since March 2023, API data is not used to train OpenAI models by default. 30-day retention for abuse monitoring; ZDR available for enterprise.',
  },
  {
    agentId: 'gemini',
    agentName: 'Gemini CLI',
    trainingOptOut: 'opt-out-required',
    retentionDays: 'configurable',
    privacyDocUrl: 'https://ai.google.dev/gemini-api/terms',
    consoleUrl: 'https://aistudio.google.com/app/apikey',
    notes: 'Free tier (AI Studio) WILL use prompts to improve Google products unless you switch to a paid Gemini API key. Paid Gemini API: prompts not used for training.',
  },
]
