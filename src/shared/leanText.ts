// LEANMODE (1.64.0): the texts lean mode ships, and its Settings copy.
//
// Lean mode shipped opt-in in 1.64.0 and is ON BY DEFAULT from 1.64.1 for anyone who has connected their agents: it stays
// on until the user turns it off (Settings > Agent Integration), and an explicit off is kept. On, Claude Code gets the
// always-on rule through the SessionStart memory hook (hookContext.joinWithin3) plus the skill and two commands
// below in skills/ and commands/ of each connected profile (leanFiles.ts); Codex gets the rule in its launch
// instructions (codexParity.buildCodexInstruction). Gemini and agy get nothing.
//
// FROZEN (C6): every text here is v1, pinned by size and sha256 in tests/electron/leanText.test.ts. A change is a
// new version: bump the file marker, add the new hashes to LEAN_SHIPPED_HASHES and keep the old ones, so files an
// older Termpolis wrote are still recognised as ours and updated or taken back.

/** Every rule starts with this: BENCH and the e2e specs look for it in a session's SessionStart context. */
export const LEAN_RULE_MARK = 'Lean mode (on in Termpolis):'
/** The rule's limit in UTF-8 bytes: the longest handoff (about 8,192 B) + 2 + this stays within the 9,000 B budget. */
export const LEAN_RULE_MAX_BYTES = 600

/** The always-on rule: one line in the shell-safe alphabet [A-Za-z0-9 .,:;()_/-], since it goes on Codex's command line too. */
export const LEAN_RULE =
  `Lean mode (on in Termpolis): read and trace the real code first; be thorough reading, sparing writing. Use the first option that works: not needed, already in this codebase, standard library, a platform feature, an installed dependency, one line; only then the least new code. Never cut validation, error handling, security or accessibility. Logic with branches, loops, parsing, money or security gets one small test. Batch reads and edits; no restated plans or repeat summaries. Search Termpolis memory before re-deriving a fix. After each task, list what you skipped or did not verify.`
/** sha256 of LEAN_RULE (UTF-8). */
export const LEAN_RULE_SHA256 = '3ef8b3b792566d33f115f2e7a859700ce07be99ef94366d1c31833640bf418ea'

/** The last line of every file lean mode writes. Ownership is by sha256 (LEAN_SHIPPED_HASHES), never by this alone. */
export const LEAN_FILE_MARKER = '<!-- termpolis-lean v1 -->'

/** skills/termpolis-lean/SKILL.md: the method, loaded on demand. */
export const LEAN_SKILL_TEXT = `---
name: termpolis-lean
description: Lean engineering method from Termpolis lean mode. Use when planning or making a code change, to pick the smallest correct solution and keep the work to few turns.
---

# Lean engineering

Aim: the smallest change that is correct, verified and safe, reached in as few turns as the work allows.
Being lean is about what you write, never about what you read or check.

## 1. Read before you decide
- Find the code that really runs: entry point, the function, its callers, its tests. Read them; do not guess
  from names.
- Read in batches: open everything you already know you need in one step.
- Check Termpolis memory (memory_search) for an earlier fix, decision or convention on the same thing before
  working it out again.

## 2. Choose the least that works
Go down this ladder and stop at the first rung that solves the problem:
1. Nothing: the change is not needed, or the request is already met.
2. Something this codebase already has: a helper, a component, a pattern used elsewhere.
3. The language's standard library.
4. A built-in feature of the platform or framework.
5. A dependency the project already installs.
6. A one-line change.
7. Only now: new code, as little as does the job, in the style of the code around it.
Do not add a dependency, an abstraction, a config option or a file the task does not need.

## 3. What is never cut
- Input validation and error handling on every path you touch.
- Security: authorisation, escaping, secrets kept out of code and logs.
- Accessibility of any UI you touch.
- Tests: logic with branches, loops, parsing, money or security gets at least one small test that would fail
  without your change. Run it.

## 4. Fewer turns
- Do not restate the plan or the request; start the work.
- Make related edits together. Do not summarise what the user can already see.
- Ask only when a wrong guess would be costly to undo.

## 5. Finish
End the task with a short list: what you skipped, what you did not verify, and anything left for the user.
If nothing was skipped, say so in one line.

<!-- termpolis-lean v1 -->
`

/** commands/termpolis-lean-review.md: the current diff and the code it touches. Runs only when typed. */
export const LEAN_REVIEW_TEXT = `---
description: Review the current changes and the code they touch (Termpolis lean mode)
argument-hint: "[git ref or range, default: uncommitted changes against HEAD]"
disable-model-invocation: true
---

Review a change. Target: $ARGUMENTS (if empty: staged and unstaged changes against HEAD, plus new untracked
files). Do not edit anything; report only.

1. Get the diff (git diff, plus git status for untracked files). Read every changed function or block in full,
   not just the changed lines, and one level of its callers and callees.
2. Check, in this order:
   - Bugs: wrong logic, missed edge cases (empty, null, zero, very large, unicode, concurrency), error paths
     that swallow or leak failures, broken contracts with callers.
   - Security: unvalidated input, injection (shell, SQL, path, HTML), secrets in code or logs, missing
     authorisation, unsafe defaults.
   - Untested risky logic: new or changed branches, loops, parsing, money or security code with no test that
     would fail without the change.
   - Slow paths: work inside loops that could be done once, repeated I/O, unbounded reads, blocking calls on a
     hot or UI path.
   - Needless code: code that duplicates something the codebase, the standard library or an installed
     dependency already provides; dead code; options or abstractions nothing uses.
3. Report each finding as: severity (high, medium, low), file:line, what is wrong, why it matters, and the
   smallest fix. Highest severity first. Say plainly when there are no findings in a category.
4. End with what you did not check (files not read, behaviour not run).

<!-- termpolis-lean v1 -->
`

/** commands/termpolis-lean-audit.md: the whole project, ranked by priority. Runs only when typed. */
export const LEAN_AUDIT_TEXT = `---
description: Audit the whole project and rank the problems by priority (Termpolis lean mode)
argument-hint: "[folder or area to focus on, optional]"
disable-model-invocation: true
---

Audit this repository. Focus: $ARGUMENTS (if empty: the whole repository). Do not edit anything; report only.

1. Map it first: the manifests, entry points, main modules, the test layout, and the files changed most often
   recently (git log). Check Termpolis memory (memory_search) for known problems and earlier decisions.
2. Read the places where problems cost the most: trust boundaries (input from users, network, files, other
   processes), authentication and secrets, parsing, money, concurrency, data writes and deletes, and the hottest
   paths. Read real code; do not judge files by name.
3. Look for:
   - Bugs and fragile error handling.
   - Security problems (injection, missing authorisation, secrets, unsafe defaults, risky dependencies).
   - Risky logic with no tests (branches, loops, parsing, money, security).
   - Slow paths (repeated or unbounded work, blocking I/O on hot paths).
   - Needless code: duplicates of what the codebase, standard library or installed dependencies already do,
     dead code, unused dependencies, abstractions with one user.
4. Rank the findings P0 (fix now: data loss, security hole, crash on a common path) to P3 (tidy-up). For each:
   priority, file:line, the problem, the evidence you read, and the smallest fix. At most 20 findings; say how
   many more of each priority you left out.
5. End with what you did not read or could not check.

<!-- termpolis-lean v1 -->
`

export interface LeanFile {
  /** Relative to a Claude Code config folder, with forward slashes. */
  rel: string
  text: string
}

export const LEAN_FILES: readonly LeanFile[] = [
  { rel: 'skills/termpolis-lean/SKILL.md', text: LEAN_SKILL_TEXT },
  { rel: 'commands/termpolis-lean-review.md', text: LEAN_REVIEW_TEXT },
  { rel: 'commands/termpolis-lean-audit.md', text: LEAN_AUDIT_TEXT },
]

/** sha256 of every file text any Termpolis has shipped (v1 below). A file whose hash is here is ours to update or remove. */
export const LEAN_SHIPPED_HASHES: readonly string[] = [
  '85327095849c44857d71a8e4c48d93d91e380e44ff067800b19d9e9ee69994b0',
  '75263ef8779d3c244b84024f435a6917368c91499834181de8bfc289f15e84e0',
  '436726749d7e1e4bc9cee11bb27a7cb38f34623ce6f7fc8501060cc7e036e8cf',
]

// ── Settings copy (design 3.3; C3) ──

export const LEAN_MODE_LABEL = 'Lean mode (on by default; turn it off here)'
export const LEAN_MODE_HELP =
  'On by default once your agents are connected. Asks Claude Code and Codex to keep their changes small: read the code first, reuse what is already there, and ' +
  'write as little new code as the job needs. It still keeps input checks, error handling, security and tests. ' +
  'Each session gets a short note at the start (about 600 characters). Claude Code also gets a lean skill and two ' +
  'commands: /termpolis-lean-review checks your current changes, and /termpolis-lean-audit reviews the whole ' +
  'project. Turning it off here removes all of it and keeps it off. If you already have a skill or command with one of these names, ' +
  'Termpolis leaves yours alone and skips its own. It applies to sessions started after you change it.'
export const LEAN_NEEDS_CONNECT = 'Connect your agents first (above).'
/** Names the real checkbox (AgentWritesList PRIMER_HOOK_LABEL). */
export const LEAN_NEEDS_HOOK = "Needs 'Also load project memory when any Claude Code session starts' turned on."
export const LEAN_CODEX_USER_SET = 'Codex: your own developer_instructions are in use, so lean mode is not added there.'

// ── "What is written" rows, shown while lean mode is on or would be on once the agents are connected ──

export const LEAN_RULE_DESCRIPTION =
  "Lean mode, on by default (turn it off in Settings): adds a short lean-mode note to each Claude Code session's start (through the SessionStart hook already listed)"
export const LEAN_FILES_DESCRIPTION =
  'Lean mode: adds the termpolis-lean skill and the /termpolis-lean-review and /termpolis-lean-audit commands to Claude Code ' +
  '(skills/ and commands/ in each connected profile)'
export const LEAN_CODEX_DESCRIPTION =
  "Adds the lean-mode note to Codex's launch instructions. With lean mode on, this replaces Codex's default answer-style note."
