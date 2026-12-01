# Task 6 review (spec + quality)

## Spec compliance: PASS (with one gap flagged below)
- Every listed field is `{value, evidence}` via citedText/citedOf/citedList (label.ts validBuilding/validEdge/validDistrict, glossary in applyReply). An uncited field is omitted, so the code-derived value stays; an uncited glossary line is dropped. Verified.
- Cited rename sets `nameInferred = name !== b.name` (label.ts validBuilding); compile uses `nameState: l.nameInferred ? 'inferred' : 'observed'` (compile.ts:420); incremental fromPrevious preserves it.
- Context hook (labelContext.ts): git argv is exactly `log -n 5 --format=%h%x09%s -- <first 3 members>` via the injected `git`, wired to `safeGitAsync` with a 5 s timeout in index.ts. A non-git folder throws, which gives []. Caps: 5 commits, 3 docs, 3 memories. Overall timeout 8 s. Budget enforced in collectExcerpts against BATCH_EXCERPT_BUDGET. Hook throw is caught, so labelling falls back to file excerpts; the host also resolves [] after 10 s.
- Docs scan: async fs only (fsp.readdir/open), skips node_modules/.git/out/dist (plus more), caps 200 files, 64 KB/file, 2000 dirs, case-sensitive whole-word regex with escaped names. Symlinks are not followed (only isFile/isDirectory entries).
- Memory: correctedSearch({kind:'decision', limit:3}); a throw gives none.
- worldClient relays context / context-result and honours the labelling flag; the host sanitises the reply with cleanEvidence.
- Cache key = sha(version + prompt). The prompt contains every context ref, kind and text, so the hash includes the refs. LABEL_PROMPT_VERSION is bumped to v2.
- Citations must be ids in the batch: citations() filters on evidenceOf.
- Safety: no sync fs in main or host; the git path is after `--` and nothing is shell-interpolated (safeGitAsync passes argv). No process enumeration or credential reads, and no credential words.

## Strengths
Context logic isolated in a unit-tested module with injected deps; failures degrade to "no evidence" everywhere; clean mirrored relay pattern (llm to context); tests cover each binding requirement, including a cache-key-per-commit test.

## Issues
### Important
None.

### Minor
1. Edge `label` and edge `tech` are still uncited (label.ts validEdge textField/strList). Spec s.4 line 138 says "every output must cite" and lists technology chips and edge descriptions. The brief's field list excludes them, so this is spec-adjacent, not a brief failure. Recommend a follow-up task or an explicit decision. Only `stack` and `techLabel` on buildings are cited today.
2. citations() accepts a field when at least one id is valid, while claimsFrom drops a claim if any id is invalid (label.ts, citations vs claimsFrom). Inconsistent strictness. Acceptable, but pick one rule.
3. Memory query = codeNameOf(members) (labelContext.ts:523). A building whose members share only `src` or `components` queries "src", and the top-3 semantic hits are returned with no relevance floor, so irrelevant decisions can become citable evidence. The brief's hook signature carries no building name, so this follows the brief; mitigate by a score floor or by passing b.name.
4. The hook is awaited once per building sequentially in collectExcerpts. With a slow git it is up to 8 s x buildings of a batch before the llm call. A bounded parallel map would be safer. The docs cache already amortises the scan.
5. After the 8 s timeout the gather promises keep running (git and docs, bounded by their own caps) and docCache is never evicted per root. Negligible.
6. Git pathspec magic in a member name starting with ":" is theoretically interpreted by git. Members come from the repo so risk is negligible; `:(literal)` or `--literal-pathspecs` would close it.

## Judging the implementer's concerns
- index.ts wiring covered by typecheck only: acceptable. It is 11 lines of glue; the logic is in labelContext.ts at 100%. Optional e2e smoke later.
- Memory name from members: see Minor 3; follows the brief.
- Edge label and tech uncited: see Minor 1.

## Verdict
Spec compliant: yes. Task quality: Approved (no Critical or Important findings).
