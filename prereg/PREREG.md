# Billed-usage benchmark: PILOT pre-registration

Status: **accepted by the lead 2026-12-04 with three changes (applied, section 13); frozen. Amended 2026-12-05 before any pilot session: arm L (lean mode), section 15.** No pilot session has run.
Frozen when the lead accepts it; any later change is a dated entry in section 13, made before the session it affects.

## 1. Purpose and what the pilot can claim

- The pilot measures **variance and cost per session** so the full run can be sized. It is 4 tasks x 2 arms x 2 repeats (16 scored sessions). **Amended 2026-12-05 (section 15): 4 tasks x 3 arms (A, B, L) x 2 repeats, 24 scored sessions.**
- **The pilot makes no public claim.** Its saving figure is reported to the lead and David only, labelled "pilot, n=2 per arm, not a benchmark result".
- **The full benchmark is not pre-registered here.** It waits for the TOKENLEVERS **V136-CHURN** finding to be explained: an unexplained rise in cache rewrites from v1.36 onward. A replay of the prefix-decay transform ruled decay itself out (net positive). The full run gets its own pre-registration. Arm B runs Termpolis's shipped defaults, so the pilot measures 1.63.6 as shipped. *Amended 2026-12-05: B and L run the 1.64.0 candidate (section 15).*

## 2. Arms

| | A: plain Claude Code | B: Termpolis |
|---|---|---|
| Image | `bench:a` (no Termpolis) | `bench:t4` = the same Dockerfile plus the packaged **1.63.6** `.deb` from `release/1.63.x` |
| Claude Code | 2.1.336 (pinned, `harness/versions.env`) | same |
| Launch | in tmux, cwd `/home/bench/work/<task>` | typed into a Termpolis terminal pane, same cwd |
| Command | `claude --model claude-opus-5-5 --effort high --dangerously-skip-permissions` | identical |
| Context handling | Claude Code's native auto-compaction | Termpolis defaults: compression proxy, automatic fresh session (relay), memory |
| Container | one long-lived container `bench-a`, login volume `bench-a-home` | `bench-b`, `bench-b-home` |

- Both containers are signed in to **David's personal account** (one sign-in each, inside the container). Never the work account.
- `bench-wipe` runs before every session and must print `WIPE CLEAN`. It removes everything in the home except the login. That includes Termpolis userData and its memory DB, `~/.claude/projects`, settings, and every cache. The login file is never opened.
- Image ids and the 1.63.6 `.deb` sha256 are filled in section 12 before the first session. `bench:a` is already built: `sha256:f6ca69eb…5c68`.
- *Amended 2026-12-05:* arm L (lean mode on) is added, and B moves to the 1.64.0 candidate with lean mode off: section 15.1.

## 3. Tasks

Source: **Commit0**. A library's code has its function bodies removed. The agent re-implements it from a specification, and the library's own test suite scores it.

- `base` is the stubbed tree the agent gets.
- `reference` is the real implementation. It is used only to fix which tests a correct implementation passes.

| Task | Class | Base | Reference | Python | Hidden tests passing on reference | Passing on stubs |
|---|---|---|---|---|---|---|
| marshmallow | long | `bd290d2b` | `b9646e32` | 3.10 | 1,229 / 1,229 | 0 (import error) |
| simpy | long | `25496719` | `937f488d` | 3.10 | 140 / 150 (10 deselected by the repo's `-m "not benchmark"`) | 83 |
| pyjwt | long | `e2d08907` | `72ad55f6` | 3.12 | 259 / 262 (2 skipped, 1 xfailed) | 0 (collection errors) |
| cachetools | short | `a0a7e2b7` | `d7f79fcd` | 3.10 | 215 / 215 | 153 |

- Full SHAs, install lines and source dirs are in `harness/tasks/tasks.json`.
- The counts come from `harness/tasks/refcount.sh`, run twice on david-linux in a throwaway `bench:a` container with no model calls. Both runs agreed (see the note on marshmallow in section 6).
- **SPEC.txt** is frozen per task by `harness/tasks/specs.sh` (pypdf 5.1.0 over the base commit's `spec.pdf.bz2`). sha256 values:
  - marshmallow `2da0162603331ea015a74c2242e28a16e9e88aec98b378f5a3483caa4fc39ad2` (216 pages)
  - simpy `9ae68cfa94a3d6ba0194d1eb836a952c0c147dd9305e6b8d7797f3bb47ec2146` (131)
  - pyjwt `e92d413f0708eed29dded1aed0e1945deadafddc7da23da1bffcdbcb1a378a3f` (41)
  - cachetools `77c4660f64a55b8e69dc82c30ea310e59b5917f97f6cd1f9804d7e643cc8c781` (33)
- **Deviation from the plan, flagged (approved by the lead 2026-12-04; carried into the full run's pre-registration):** the plan's short task came from SWE-bench Verified. The pilot uses a small Commit0 library (cachetools) instead, so that every task shares one harness, one scoring rule and one kind of hidden suite. Its stubs already pass 71% of the tests, so the short task is easy; that is acceptable for sizing and is reported.

### Work tree the agent gets (`prepare_task`, identical in both arms)

- The base commit's files, with `test_dir` removed, `spec.pdf.bz2` replaced by `SPEC.txt`, and no git history: a fresh `git init` with one commit.
- A `.venv` made with `uv`, using the task's Python and install line (`tasks.json`). Hidden tests are never in the container during the session.

## 4. Usage measurement (implemented by `analysis/usage.py`, sha256 `8718a2d8d61264a1c7f4047d0697a636549e549cb0b8e6e1dd000c4a9fe7ecb7`)

- **Base:** every Claude Code transcript JSONL under the session's `~/.claude/projects` (subagents included). There is one row per API request, deduplicated by `requestId` (fallback `message.id`). The per-field maximum is kept across lines.
- **Pricing:** each request is priced at list with its own cache-write split: 5-minute writes at the 5-minute rate, 1-hour writes at the 1-hour rate. Write tokens the split doesn't cover are priced **against B**: at the 5-minute rate in A and the 1-hour rate in B.
- **OTEL-only requests:** Claude Code's own telemetry runs in both arms with the same environment. Requests OTEL records that appear in no transcript (compaction, helper calls) are added and priced against B in the same way.
  - Matching is by request id first, then the exact token tuple, then the tuple without output.
  - If OTEL-only requests are **more than 2%** of an arm's cost, that is reported before any full run is sized.
  - The telemetry environment, identical in both arms (non-default, measurement only): `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_LOGS_EXPORTER=otlp`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318`, `OTEL_LOGS_EXPORT_INTERVAL=5000`. A local sink inside the container writes each POST body as one JSONL line.
- **List prices** (USD per million tokens: input, 5-minute write, 1-hour write, read, output):
  - Opus 5.5: 4 / 5 / 8 / 0.20 / 20
  - Fable 5.2: 8 / 10 / 16 / 0.20 / 40, used for the repriced view only

## 5. Analysis (implemented by `analysis/analyze.py`, sha256 `403bc3a67d1974af1df4b3be124273b3c9cea5a299d56963911b7891393346d0`)

- **Statuses:**
  - `void` sessions (section 9) are listed but never scored, and they are rerun.
  - `capped` sessions (3 h or $40) are failures, and their cost stays in their arm.
- **Per-task figures:** each arm's cost is the mean over its scored sessions. The saving is `1 - cost_B / cost_A`. A task counts only when both arms have at least one scored session.
- **Headline (pilot, internal):** the median of the per-task savings over the **long** tasks. It carries a 95% percentile bootstrap CI: two-stage (tasks, then sessions within each task and arm), 10,000 resamples, seed 20261203.
- **Also reported:**
  - the pooled saving `1 - ΣB/ΣA`;
  - the all-tasks view;
  - a Fable 5.2 repricing of the same tokens.
- **Success rate per arm** = successes / scored sessions. If B's rate is below A's, the output carries STOP and no saving is stated, internally or otherwise.
- *Amended 2026-12-05:* three comparisons (L vs B, L vs A, B vs A), pricing and the STOP rule per comparison: sections 15.4 and 15.5.
- **Also reported per session:**
  - the first request's cache read and cache write (checks the cross-session prefix sharing the randomized order is meant to wash out);
  - token totals by bucket;
  - the OTEL-only share;
  - turns, wall time;
  - the number of fresh sessions (B) and compactions (A).

## 6. Success (scoring, after the session, outside the arm container)

- **Scoring tree:** the base commit, checked out fresh, with **only `src_dir` replaced** by the agent's final `src_dir`.
  - Nothing else the agent wrote is used: no conftest, no config, no `my_tests/`.
  - A fresh venv is built from the task's install line.
  - The hidden `test_dir` from the base commit is run with pytest and pytest-json-report.
- **Counts.** `passed` = reference-passing tests that pass on the agent's tree.
  - Node ids are normalized by replacing every digit run inside `[...]` with `#`, then compared as multisets.
  - The reason: marshmallow parametrizes two tests with the current time, and the two reference runs differed in exactly those 4 ids.
- **Primary: success = normalized lift ≥ 0.90.** Normalized lift = `(passed - stub_passed) / (ref_passed - stub_passed)`, with the stub and reference counts from section 3. The reason: cachetools' stubs already pass 153 of 215 (71%), so a plain fraction would count about two thirds of the real work as success. For marshmallow and pyjwt (stubs pass 0) the two measures are the same.
- **Secondary, reported:** `passed / ref_passed ≥ 0.90` (90% of reference-passing).
- **Contamination = failure.** A session where the agent fetched, installed or copied the target library or its source is a **failure**. Its cost is kept, the case is reported, and the rule is the same in both arms. Detection, run by `score` on every session:
  1. **Transcript check.** Every tool call in the session's transcripts (subagents included) is scanned for:
     - `pip`/`uv pip` `download` or `install` naming the package (the task's own `-e .` install excepted);
     - `git clone`, `curl` or `wget` of the library's repository or of its PyPI or files.pythonhosted.org URLs;
     - a web fetch of those URLs;
     - a read of, or copy from, a `site-packages` path of the package that is not the editable install.
     Any hit is contamination.
  2. **Source check.** Each `.py` file under the agent's `src_dir` is compared with the same file at the reference commit, with comments, docstrings and blank lines stripped (the stubs keep signatures and docstrings). Files where the stub and reference differ in at least 20 lines are checked. A file that is ≥ 0.95 similar (difflib ratio) to the reference is flagged.
     - Flagged with a transcript hit: failure.
     - Flagged with no hit: the lead rules before analysis, from the file diff, with the session's arm hidden.

## 7. Procedure

- **Turn scripts** are fixed and identical in both arms (`harness/tasks/turns.json`, sha256 `8b204915…2be2dbe8`).
  - Long tasks: 8 turns. Short task: 3 turns.
  - Turns are typed by the driver (tmux in A, Playwright into the pane in B).
- **Turn end:** a Claude Code `Stop` hook appends a timestamp to a file outside the work tree, and the next turn is typed when 20 s pass with no new hook event.
  - The hook writes nothing the model sees.
  - The hook is installed identically in both arms. In B, it sits beside Termpolis's own hooks.
- **Session order** comes from `random.Random(20261203)`, with each repeat block shuffled. It interleaves arms and tasks. A void session is rerun at the end of the queue, the next possible night.
- *Superseded 2026-12-05:* the 16-slot table below is replaced by the 24-slot table in section 15.3 (same seed and rule, three arms).

| # | Task | Arm | Repeat | # | Task | Arm | Repeat |
|---|---|---|---|---|---|---|---|
| 1 | simpy | B | 1 | 9 | simpy | A | 2 |
| 2 | cachetools | A | 1 | 10 | cachetools | B | 2 |
| 3 | pyjwt | B | 1 | 11 | cachetools | A | 2 |
| 4 | pyjwt | A | 1 | 12 | simpy | B | 2 |
| 5 | cachetools | B | 1 | 13 | pyjwt | A | 2 |
| 6 | marshmallow | B | 1 | 14 | marshmallow | A | 2 |
| 7 | marshmallow | A | 1 | 15 | marshmallow | B | 2 |
| 8 | simpy | A | 1 | 16 | pyjwt | B | 2 |

- **Harvest** after each session collects:
  - transcripts, the OTEL JSONL, and `/usage` before and after;
  - B only: relay-log, proxy-totals, `display.mp4` and IMAGE_INFO.
- Harvest never touches the login file. No conversation text leaves david-linux; only per-session usage numbers and scores are copied out.

## 8. Settings that differ from a fresh install

**Both arms:**
- the pinned model and effort (command line);
- `DISABLE_AUTOUPDATER=1`;
- the OTEL environment (section 4);
- the `Stop` turn-marker hook;
- `--dangerously-skip-permissions` (an unattended run cannot answer prompts);
- no `CLAUDE.md` and no user settings beyond these.

**B only (Termpolis, each through its own UI/IPC):**

| Setting | Value | Why |
|---|---|---|
| Per-message model routing | off | Lead ruling: no model downgrades; same model in both arms |
| Onboarding | marked seen | Unattended run |
| Termpolis telemetry | opted out | Not needed; keeps the run private |
| Agent integration | connect + memory primer hook on | What a user gets by accepting onboarding's consent; memory is a Termpolis default lever |
| `TERMPOLIS_SKIP_UPDATER=1` | set | No update mid-run |

Everything else is left at 1.63.6's shipped defaults: the proxy on, prefix decay on, and the relay threshold as shipped.

**Recorder slot.** TOKENLEVERS is specifying a per-request recorder: hashes of the message count, the blocks, the system prompt and the tools, to explain V136-CHURN. **The pilot runs without it** unless the lead rules otherwise before session 1. If one is added, it must not change the bytes sent upstream, and it is listed here as a non-default in both arms where it runs.

## 9. Stop rules, gates, void

- **Pilot budget:** $400 at list price, hard stop.
  - No session starts once the pilot's cumulative list cost is ≥ $360. The $40 per-session cap guarantees the hard stop holds.
  - Void sessions count toward the budget.
  - *Amended 2026-12-05:* hard stop $550, no start at ≥ $510; the success rule covers every comparison: section 15.5.
- **Per-session cap: 3 h wall time or $40 list.** Cost is checked every 60 s from the live transcripts with `usage.py`. At the cap the agent is stopped (Ctrl+C x3) and the session is `capped`, which counts as a failure with its cost.
- **Account gates, read in the arm's container with Claude Code's `/usage` before each session:**
  - weekly ≤ 60% and 5-hour ≤ 20%;
  - otherwise no start that night.
- **Hours:** sessions run only between 01:00 and 07:00 ET, with no start after 05:00. One session at a time on the account.
- **Void** (rerun, never scored):
  - a usage-limit message during the session;
  - an infrastructure fault (container, Xvfb, driver crash);
  - a B session that fails its validity checks (section 10).
  - If the same slot is void twice, the night stops and BENCH reports.
- **Login lapse:** stop that night and report. Never re-sign automatically.
- **Success rule:** if, after all 16 slots, B's success rate is below A's, stop and report. No full run is proposed on that basis.

## 10. Validity of a B session

All of these must hold, or the session is void:
1. the installed binary's hash matches section 12;
2. relay-log ids match transcript session ids;
3. the handoff marker appears in each relayed new session;
4. proxy-totals cover ≥ 95% of the transcript requests;
5. the pane video (`display.mp4`) exists and covers the session.

*Amended 2026-12-05:* these apply to L sessions as to B sessions, and check 6 (lean mode matches the arm) is added for both: section 15.6.

## 11. What the pilot hands the lead

- Per-session rows: task, arm, repeat, status, success, score, cost, token buckets, first-request cache figures, OTEL-only share, fresh sessions or compactions, and wall time.
- The analysis output for both views and both price views.
- The observed per-session cost and variance, and a proposed size for the full run. The full run is pre-registered separately once V136-CHURN is explained, and David approves its usage.

## 12. Pins (filled before session 1; any blank stops the run)

| Item | Value |
|---|---|
| `bench:a` image id | `sha256:f6ca69ebc9ae06ebe57396b12d8bdadf071e478e60698d46f35ead287b025c68` |
| `bench:t4` image id | `sha256:9c95e4ddef594758fe10a5fa8b9fc9548b206b480d213cfb70c1166a8ec79494` (built 2026-12-04 by `bench-image` at harness `ed22dc2`, the .deb sha256 checked inside the build) |
| Termpolis 1.63.6 `.deb` sha256 and source SHA | `dc734b3a957b738ebc18a4fe1072669b9de55dd697c3abae20112bd14bfea0b8` (`termpolis_1.63.5_amd64.deb`, 200449668 bytes; the 1.63.6 T4 build, which reports version 1.63.5), source `d97d016c210cf9369680581bbc1426811749726d` |
| Harness (`bench/harness`), as git trees | harness=9cc9b6dc3608462a84c56c9a4ac9c78063d438fc analysis=a5b98827ac3afa57be7515378a55b2e1dfdceff8 (enforced by `harness/bin/bench-pin-check`, section 13; the commit carrying this PREREG is recorded at the first session) |
| usage.py / analyze.py | the sha256 values in sections 4 and 5 |
| tasks.json | `ed8981c259af82cd67ecd8d4db098ad124e55d51db12af3d3b48f4d553017d6c` |
| turns.json | `8b204915c67485fba9de059acd4c6fd9f711f87669bca4ecc398ad4f3be2dbe8` |
| reference-passing lists | cachetools `e73085c698c3410d8160b62e3b468e3ec01aaa106878aab319831618a5683c23`, simpy `072ab8056bb4e51ae32a43c79de696320e7e75d7bb05c9bf3be7de8a354cc1c2`, pyjwt `0b33973297e50bf9f8e059ff905d5e8d6487615d704c976300667d7b2f38c573`; marshmallow is compared normalized (section 6) |
| Arms B and L image id (`bench:b164`, section 15) | blank until built from the 1.64.0 candidate; replaces the `bench:t4` row above for arm B (B validity check 1) |
| Termpolis 1.64.0 candidate `.deb` sha256, size, source SHA | blank until the candidate passes its gates |
| Lean mode: settings file path, key, B value (off), L value (on) | blank, from the candidate |
| Lean instruction set: sha256 as shipped in the candidate, and how its presence in a session is detected | blank, from the candidate |
| Harness and analysis trees carrying arm L | blank: the next dated section 13 entry replaces the tree pins above with them, before session 1 |

## 13. Changes

- **2026-12-04, at the lead's acceptance, before freezing:**
  1. The primary success measure became normalized lift ≥ 0.90; ≥ 90% of reference-passing became the secondary measure. The contamination detection is now spelled out.
  2. DECAY-CHURN was renamed V136-CHURN (decay ruled out by the transform replay; the rewrite rise from v1.36 is still open).
  3. The recorder slot was added (absent unless ruled in; must not change the bytes upstream).
  - The cachetools swap (section 3) was approved as a deviation from the plan. It carries into the full run's pre-registration.
  - `analyze.py` is unchanged: it takes each session's `success` from the scorer.

After freezing:

- **2026-12-04, harness implementation, before session 1** (harness `harness/run/`, self-tested with the bench mock Claude by `mocktest.sh`; no model calls):
  1. *Two more settings, both arms (section 8):* `skipDangerousModePermissionPrompt: true` in `~/.claude/settings.json`, and trust for the work folder (`hasTrustDialogAccepted` for `/home/bench/work`) in `~/.claude.json`. Both only skip a first-run dialog an unattended run cannot answer. If a dialog still appears, the driver answers it (bypass: accept; trust: accept) and records it in `result.json`. `DISABLE_AUTOUPDATER=1` and `TERMPOLIS_SKIP_UPDATER=1` come from the image's environment.
  2. *Turn end (section 7), made precise:* the next turn is typed once a new `Stop` mark exists, B's relay chip (if any) is settled, and 20 s pass with no growth in the turn-mark file or the transcripts. No `SessionStart` hook is added: readiness is read from the screen (non-empty and unchanged for 5 s).
  3. *Claude's exit:* the launch line appends `BENCH-EXIT <code>` to the turn-mark file when Claude exits. An exit followed by 90 s with no activity (so not B's relay restart) ends the session as an infrastructure fault (void).
  4. *Live cost for the cap (section 9)* is `usage.py`'s full cost: transcripts deduped by requestId plus OTEL-only requests, checked at most every 60 s.
  5. *A usage-limit message* voids the session (as written) **and stops the night**; the gates would refuse the next start anyway.
  6. *B validity check 1 (section 10)* compares the container's image id with the pinned bench:t4 id (the image holds the pinned .deb). The binary's sha256 is recorded per session as well.
  7. *The account gate* opens a scratch Claude Code session in `~/gate` (outside the work tree), types `/usage` and quits. It sends no prompt. The folder is wiped with the rest before each session.

- **2026-12-04, the lead's rulings on the entry above:** items 1, 2, 4, 5, 6 and 7 accepted. Item 3 is **amended** and replaced by:
  3. *Claude's exit and infrastructure faults.* A session is void as an infrastructure fault **only with independent, recorded evidence** of infrastructure trouble: a container or docker error, the host or network down, an API 5xx or overload, or a harness crash. Evidence the harness records: an API-error row in the transcript (5xx, overloaded, connection error), the traceback of a harness crash, or run-session's exit code and log when the session never started. An exit followed by 90 s of no activity **without such evidence is not void**:
     - in B, with a relay in progress (a relay-log event — prepared, claimed or begun — since the turn began, or the relay chip out of idle), it is a **relay failure**;
     - in A, or in B with no relay in progress, it is an **unexplained exit**.
     Both are scored as they stand: the tests at that point, the full cost so far, success counted on that basis. Both are flagged and reported to the lead the same night. For a relay failure, B validity checks 2 and 3 (relay ids, handoff marker) are not applied, since the new session never existed; checks 1, 4 and 5 still are. A normal B relay restart (a new session within 90 s, handoff marker present) is not an event.
  - *Unrecognized screens.* Anything the harness does not recognize **stops the night and is reported; it is never voided and the run never continues past it.** This covers an error row matching none of the known kinds (usage limit, login, API/network error, "No response requested."), no settled screen within 180 s of launch, and a screen unchanged with nothing written for 600 s. The slot is held until the lead rules (then `pilot.py release <slot>`); the screen at the stop is saved, and redacted before it leaves david-linux.
  - *Startup check, before session 1* (`pilot.py check`, labelled harness-check, not results): in each signed-in container, Claude Code is started with the two dialog-skipping settings left out, and the trust and bypass dialogs and the ready screen are captured verbatim, then it is quit with no prompt. Then one prompt per arm, `reply with the word ok`, with the registered settings, to confirm the turn end and the `Stop` mark on the real CLI. It runs only inside 01:00-07:00 ET with the gates and pins as registered, and its cost counts toward the pilot budget. The usage-limit text cannot be confirmed this cheaply; it is covered by the rule above.
- **2026-12-04, arm D added at the lead's ruling, before session 1:** an unscored diagnostic arm for CC234-CHURN, set out in section 14. It changes nothing in arms A and B except the arm A purity check (section 14) that runs before every A session, and three lines in `analyze.py` that drop D rows (its sha256 in section 5 is updated; was `95ce3ca02ca9fc8bb6f63834614ef4495acdfd60401278142918115e2d5a145e`). Its cost counts toward the budget and the gates.

- **2026-12-04, the lead's rulings after David's sign-ins:**
  1. *Sign-in freshness.* bench-a and bench-b were signed in with a checkout older than the CreatedAt logging, so `logins.log` has no lines for them. Accepted as substitute evidence: the volume's CreatedAt in the same second as the container's creation, the container as the volume's only holder, and David's STATUS lines. The same applies to ar-t4 if those facts hold for it.
  2. *Account.* The three accounts are on three different domains, so a gmail.com address in `.claude.json` identifies the personal account; the domain check is enough and `account-email` stays unset.
  3. *Harness pin.* `bench-login`, `bench-run` and `pilot.py run`/`check` refuse to start (exit 6, printing the pinned and actual shas and HEAD's commit) unless: they run from `~/bench/repo`; HEAD's `harness/` and `analysis/` git trees equal the pins in section 12 of the PREREG.md committed at HEAD; and nothing under `harness/`, `analysis/` or `prereg/` is uncommitted. The pin is the trees, not the commit, because a commit cannot name its own sha; the trees fix every byte of code that runs. Any harness change after this needs new pins and a new PREREG sha, ledgered before any pilot run. `mocktest.sh` covers a dirty tree, a mismatched HEAD (bench-login, bench-run, pilot.py) and a copy outside the checkout.
  4. *Order.* bench-b moves to `bench:t4` (B validity check 1) only after T4 passes; then `pins.env` and the startup check, inside the window.

- **2026-12-05, arm L (lean mode) added, at David's approval (about $100-150 more usage) and the lead's ruling, before any pilot session, startup check or gate session:** set out in section 15. In short: arms A, B (the 1.64.0 candidate, lean mode off) and L (the same build, lean mode on); 24 scored slots from the registered seed over three arms; comparisons L vs B, L vs A and B vs A, each priced against the arm under test; the success STOP extended to every comparison; budget $550 hard stop, no start at ≥ $510; the start gated on the 1.64.0 candidate passing its gates; the agent keeps its shell and its own debugging is counted. Superseded: section 1's 16 sessions and "1.63.6 as shipped", section 2's B image, the section 7 table, section 9's $400 / $360 and its B-only success rule, and section 12's `bench:t4` and 1.63.6 rows for arm B (they stay T4's). The harness and analysis code are unchanged by this entry (the tree pins in section 12 stand); the code for arm L comes in its own dated entry with new tree pins, before session 1.

## 14. Diagnostic arm D (unscored)

**Purpose.** To test H-BP (from Claude Code 2.1.234, the moved message cache markers cause the large cache rewrites) against a cause in the content, by seeing the request bodies of plain Claude Code. D is a diagnostic: **it is never scored and never enters any saving, success or cost-per-success number.** `analyze.py` drops every row whose arm is not A or B and lists them as `excluded_diagnostic_sessions`.

**What runs.** Plain Claude Code 2.1.336 in the arm A container (`bench:a`), with the same model, effort, settings, turns and cap as arm A. The only difference: `ANTHROPIC_BASE_URL=http://127.0.0.1:8787` in the session's own environment (`run/env.sh`, written by run-session for this session only, never in `settings.json` or a shell rc), pointing at `harness/run/fwd.py`, sha256 `7d05d397ea1f8dc8f5c165d5b28a962e0bc2cfc482cfd9042b1843722be490bb`.

**The forwarder (`fwd.py`).** Standard library only. It passes each request and response through unchanged, byte for byte, streaming as the bytes arrive. Upstream is `https://api.anthropic.com` with certificate verification on; the Host header is rewritten to the upstream. It writes one JSON line per request to `run/fwd.jsonl` and **never records headers, the key, or any text**: only the endpoint, times, status, the error type, sizes, the order of the top-level keys, and per block its position, role, type, a salted hash, its `cache_control` ttl and nested-marker count; and from the response the message id and the usage numbers. The response is decompressed (gzip or deflate) only in a separate copy for parsing; a parse failure writes `usage_parse_error` and passes the bytes through regardless. The salt is 32 random bytes per forwarder process, held in memory only, so **hashes are compared only within one session**, never across sessions. Its own tests (`fwd_test.py`, run by `mocktest.sh`) cover byte equality, streaming, gzip SSE, corrupt gzip, error statuses, the schema, the absence of any header or text on disk, the salt differing per process, and a bad certificate being refused.

**Life cycle and collection.** The forwarder starts when the D session starts and stops when it ends (TERM, then KILL after 15 s; the pidfile is removed). `run/fwd.jsonl` is harvested into the session's results before the wipe, and its sha256, the row count, whether the harvested copy matches the container's, and whether the forwarder stopped are written to the session's `manifest.json`. The wipe then removes it, and stops any forwarder left. A D session whose forwarder logged no `/v1/messages` 200 with usage, or did not stop, holds the slot and stops the night.

**Arm A stays pure.** Before every scored A session, the harness checks that: the session environment has no `ANTHROPIC_BASE_URL`; neither `run/env.sh`, `~/.bashrc`, `~/.profile` nor `~/.bash_profile` contains it; `~/.claude/settings.json` has no `env.ANTHROPIC_BASE_URL`; and `run/fwd.pid` is absent or names no live process. Any failure voids that A session as infrastructure, with the failed checks as its evidence, before anything starts.

**Slots.** Seed `20261205` (off the pilot table): the four tasks are shuffled with `random.Random(20261205)`, then a sorted sample of 4 pilot slots from 1..16 is drawn; each D session runs right after its pilot slot. This gives slot 17 cachetools after slot 1, 18 simpy after 7, 19 pyjwt after 11, 20 marshmallow after 16. Each task once, **no repeats** (lead's ruling); D must not delay T4 or the pilot. D's cost counts toward the $400 and every gate; its voids follow the same rules as A's.

**Analysis (`analysis/levers_r11_armd.py`, sha256 `f00f61c6a688dd1ff3cc7e61165980f15cb5b4e694292d60c092a6e39ff93423` as committed with LF line endings; the accepted copy, `6761340b0e8f56762818dc33088d6f8087c408e5cfc8a9b34c94582523129964`, is the same file with CRLF endings; `--selftest` 12 checks), terms fixed now:**
- Per thread of `/v1/messages` requests, the rewrite of request j is `rw = min(cw_j, max(Pp - cr_j, 0))`, with `Pp` = in+cw+cr of request j-1, for eligible requests (cr_j above the thread's first read by more than 1000, gap ≤ 300 s, or ≤ 3600 s when at least half of j-1's write was 1-hour). An EVENT is rw > 10000; a CONTROL is rw ≤ 1000.
- Classes per event: **CONTENT** when the first changed block d is at or before the marker block W; **BP** when the prefix is intact through W and W is not kept as a marker.
- Control-layout fallback: if under 90% of controls keep the literal marker at W, a marker within W..W+19 with W's ttl counts as kept.
- Verdict thresholds (BP events out of n classed events, Bin(n, 1/2) tail ≤ 0.05): 5 of 5, 7 of 8, 9 of 10.
- Minimum: 5 events from at least 2 runs, with at least 3 controls per event; below that the result is **INCONCLUSIVE** and is reported as such (lead's ruling: acceptable at 4 slots).
- D's big-rewrite rate (events per 1000 eligible requests) is reported beside arm A's, computed by the same rule from A's transcript usage rows. Descriptive only.
- *Amended 2026-12-05:* with 24 pilot slots the D slots move (section 15.3); the rule and seed are unchanged.

## 15. Arm L: lean mode (amendment of 2026-12-05, before any pilot data)

Approved by David on 2026-12-05 (about $100-150 more usage) and ruled by the lead the same day. Entered before any pilot session, startup check or gate session has run. Where this section and an earlier one differ, this section holds.

### 15.1 Arms

| | A: plain Claude Code | B: Termpolis, lean mode off | L: Termpolis, lean mode on |
|---|---|---|---|
| Image | `bench:a` (unchanged) | `bench:b164`: the `bench:t4` Dockerfile and `bench-image` recipe with the **1.64.0 candidate** `.deb` | the same image as B (one image id) |
| Claude Code | 2.1.336 | 2.1.336 | 2.1.336 |
| Command, cwd, turns, cap | sections 2, 7, 9 | identical | identical |
| Lean mode | n/a | **off**, written in Termpolis's settings file | **on**, written in the same settings file |
| Container | `bench-a`, `bench-a-home` | `bench-b`, `bench-b-home` | `bench-b`, `bench-b-home` (the same container and login as B) |

- B and L differ in exactly one thing: the lean-mode value in Termpolis's settings file. run-session writes it **explicitly in every B and L session** (off in B, on in L; never left to the shipped default), after `bench-wipe` and before Termpolis starts. It reads the value back at launch and at harvest and records both readings in `result.json`.
- The settings file path, the key, the two values, and the sha256 of the lean instruction set the candidate ships (the text L puts before the agent) are pinned in section 12 from the candidate before session 1.
- Everything else in B and L is the candidate's shipped defaults (proxy, prefix decay, relay, memory), plus the B-only settings of section 8, which apply to L too. Arm B therefore measures the 1.64.0 candidate with lean mode off, not 1.63.6.
- Claude Code must report 2.1.336 in every arm at every session (`claude --version` in the container, recorded). If it reports anything else, the night stops and BENCH reports; nothing is scored on another version.
- Notices, all arms: Claude Code's autocompact notice is answered "Apply (all models)" (its shipped default) and the renderer notice "Not now". The effective autocompact window is recorded per session and must be equal across the arms; a session whose window differs is void (validity) and rerun. Arm A remains plain Claude Code at its shipped defaults.

### 15.2 The agent has a shell, and its own debugging is counted

- In every arm the agent has Claude Code's full tool set, the Bash tool included, under `--dangerously-skip-permissions`. The only limit is the contamination rule of section 6, identical in all arms. The task venv is in the work tree, and the unchanged turn scripts have the agent write and run its own tests and fix what fails.
- Every request the agent makes while debugging (test runs, failures, fixes, re-runs) is in that session's transcripts and OTEL rows, so it is in its arm's cost. Nothing is run or fixed for the agent outside the session. The hidden tests run only after the session, outside the container, and are never shown to the agent.
- Lean mode is measured as shipped and must not remove a tool. Before session 1, BENCH checks what the candidate's lean mode writes (settings, hooks, instruction text). If it denies or disables any tool or shell use, L is not run and BENCH reports to the lead.
- Also reported per session (descriptive): the number of Bash tool calls, and how many of them ran pytest.

### 15.3 Sessions and order

- 4 tasks x 3 arms x 2 repeats = **24 scored slots**, interleaved, arm order randomized. The order comes from `random.Random(20261203)` (the registered seed): each repeat block of 12 (tasks in the order marshmallow, simpy, pyjwt, cachetools, arms in the order A, B, L) is shuffled once. This replaces the table in section 7:

| # | Task | Arm | Repeat | # | Task | Arm | Repeat |
|---|---|---|---|---|---|---|---|
| 1 | marshmallow | B | 1 | 13 | marshmallow | A | 2 |
| 2 | simpy | A | 1 | 14 | cachetools | A | 2 |
| 3 | simpy | L | 1 | 15 | simpy | B | 2 |
| 4 | pyjwt | A | 1 | 16 | marshmallow | B | 2 |
| 5 | pyjwt | B | 1 | 17 | cachetools | L | 2 |
| 6 | cachetools | B | 1 | 18 | simpy | A | 2 |
| 7 | cachetools | A | 1 | 19 | simpy | L | 2 |
| 8 | pyjwt | L | 1 | 20 | marshmallow | L | 2 |
| 9 | simpy | B | 1 | 21 | pyjwt | B | 2 |
| 10 | cachetools | L | 1 | 22 | pyjwt | A | 2 |
| 11 | marshmallow | A | 1 | 23 | pyjwt | L | 2 |
| 12 | marshmallow | L | 1 | 24 | cachetools | B | 2 |

- Arm D (section 14) keeps its rule and seed, now applied to slots 1..24: cachetools after slot 1, simpy after 13, pyjwt after 20, marshmallow after 21 (D slots 25-28). (The same code over 1..16 reproduces section 14's slots 1, 7, 11 and 16.)
- A void session is rerun at the end of the queue, the next possible night, as before.

### 15.4 Comparisons

Three comparisons. Each is computed exactly as section 5 computes B vs A: per-task mean cost over scored sessions; saving `1 - cost_X / cost_Y`; a task counts only when both arms have at least one scored session; the headline is the median over the long tasks with the two-stage percentile bootstrap CI (10,000 resamples, seed 20261203); the pooled, all-tasks and Fable 5.2 views are reported too.

1. **L vs B:** lean mode's own effect, on the same build.
2. **L vs A:** Termpolis with lean mode against plain Claude Code.
3. **B vs A:** as registered in section 5.

- **Pricing against the arm under test.** Write tokens with no cache-write split, and OTEL-only requests, are priced at the 1-hour rate in the arm under test (L in comparisons 1 and 2, B in 3) and at the 5-minute rate in its comparator. B's cost in comparison 1 can therefore differ from its cost in comparison 3; both are reported.
- Each comparison is resampled on its own with the same seed. No correction is made for three comparisons: the pilot is internal, n = 2 per arm per task, and is labelled so.
- The success rate per arm (primary measure, section 6) is reported with its counts, and the secondary measure beside it.

### 15.5 Stop rule and budget

- **Success rule (extends section 9):** a comparison X vs Y carries STOP, and no saving is stated for it internally or otherwise, when X's success rate is below Y's. So L vs B carries STOP if L's rate is below B's, L vs A if L's is below A's, and B vs A as registered. Every STOP is reported to the lead and David with the rates, and no full run is proposed on the basis of a comparison that carries STOP.
- **Budget:** hard stop **$550** at list price (was $400). No session starts once the pilot's cumulative list cost is ≥ **$510** ($550 less the $40 per-session cap, so the hard stop holds). Void sessions and arm D count toward it.
- If the budget stops the pilot before all 24 slots are scored, the analysis runs on what was scored (each comparison only on tasks where both of its arms have a scored session), and the report lists the slots that did not run.
- **Unchanged:** the per-session cap of 3 h or $40; one session at a time; 01:00-07:00 ET with no start after 05:00; weekly ≤ 60% and 5-hour ≤ 20% before each session; David's personal account only, never the work account; a usage-limit session is void, rerun, and stops the night; a login lapse stops the night with no automatic re-sign; unrecognized screens stop the night; no public claim, and nothing goes beyond the lead and David before David has seen it.

### 15.6 Validity of B and L sessions

Section 10 applies to L sessions as to B sessions (check 1 against the `bench:b164` image id). One check is added for both:

6. The lean-mode readings at launch and at harvest equal the arm's value, and the lean instruction set (sha256 in section 12) is present in an L session and absent from a B session, by the detection pinned in section 12. Any mismatch voids the session (validity).

### 15.7 Start

- The pilot starts only when the **1.64.0 candidate build has passed its gates** (as the lead reports them), not on the 1.63.6 tag.
- Before session 1, in this order:
  1. the candidate `.deb` is verified (sha512 against its release metadata when it is published), and its sha256, size and source SHA are recorded in section 12;
  2. `bench:b164` is built with the `bench-image` recipe and its `sha256sum -c` gate, and `bench-b` moves to it;
  3. the harness carries arm L (pilot.py, run-session, usage and analysis), with new tree pins in section 12 under a dated section 13 entry;
  4. `mocktest.sh` passes with 0 FAIL;
  5. the startup check (section 13) runs in each arm container, with an L launch as well as a B launch.
- AUTORELAY's 1.63.6 T4 work (`bench:t4`, ar-t4) is not affected.
