# Lumopolis deferral audit

Date: 2026-11-24 (after David dropped the deadline). Read-only audit of the SDD folder for plan 2026-11-17-lumopolis-5-spec-conformance: progress.md (all 552 lines), the review, re-review and report files, the codex, gemini and verifier reviews.

Classes: TIME = chosen for the schedule or to save rounds. PRINCIPLED = a design, safety or spec ruling that stands without a deadline. OWNED = routed to another WP that is still queued. DAVID = waits on his sign-off. UNCLEAR = the ledger gives no reason (a fifth class I added rather than guess).

Notes on method: items already fixed in a later round are not listed. Items routed to an in-flight WP are listed once. Where a ledger line says 'routed to X' without a plan for X being dispatched (DSN, ASK, A11Y, WP4b, WP4c, WP-SRC, integration holder), the item is only as safe as that WP actually getting dispatched; these are marked OWNED and the recommendation says so. Reviews by Codex and Gemini marked 'unverified' in the ledger (A11Y Y1-Y10, designer D1-D10) are taken at the ledger's routing, not re-checked against code.

## Main table (108 items, most user impact first)

| # | id and WP | what the user sees | reason given | class | impact if shipped | recommendation |
|---|---|---|---|---|---|---|
| 1 | WPS githook bare git (termpolis-githook.cjs:85) | The Commit Shield hook runs a bare 'git'; a planted git.exe in a repo that has the hook installed runs on commit. | 'accepted for this wave (pre-existing, opt-in per repo, invoked by user's own git)'; follow-up promised | TIME | security | do in 2.0 (WPS owner or integration holder: resolve git by absolute path with the shared binPath helper) |
| 2 | SEC-1 Second Opinion / termpolis exec (AGT, out of WP) | A 'read-only' Second Opinion or exec run still leaves Codex MCP servers on, and agy --disable-slash-commands defeats --mode plan, so it can reach the user's MCP servers. | 'pre-existing and outside Lumopolis' (queued for the integration holder) | OWNED | security | do in 2.0 (integration holder; it ships in the same release and the fix pattern already exists in AGT) |
| 3 | Security S4 (codex-review-security) | A clone the renderer starts can use the machine's git login against private or loopback hosts with no trusted user step. | 'renderer-only findings ... a compromised renderer already drives ptys', parked as post-2.0 hardening | PRINCIPLED | security | do in 2.0 (WP4c / WP-SRC owner: main-side check of non-public hosts). The threat-model ruling is weaker here, because main acts with the user's credentials; David may overrule |
| 4 | Security S1 (absolute roots) | Compile, relayout, get and Ask accept any root path the renderer sends. | same renderer-only threat-model ruling (relative-root part is routed to WP4c) | PRINCIPLED | security | keep deferred (adds no power a compromised renderer lacks); relative-root gate stays with WP4c |
| 5 | Security S7 (IPC size limits) | IPC inputs have no size limits. | same ruling; the unbounded .gitignore read part is routed to WP4c | PRINCIPLED | security | keep deferred (IPC side); .gitignore bound stays in WP4c |
| 6 | Security S8 | Annotation text from the renderer is stored as a verified claim with person evidence. | same ruling | PRINCIPLED | security | keep deferred (the pane legitimately writes person evidence; spec reserves it for people, gateway already refuses it) |
| 7 | Security S2 + .gitignore bound + relative-root gate -> WP4c | A local project's reads follow symlinks out of the project; .gitignore read is unbounded. | routed: 'S2 + .gitignore bound + relative-root gate -> WP4c' | OWNED | security | do in 2.0 (WP4c, queued; make sure it is dispatched) |
| 8 | WPS older safetyFlags callers | repoFileList, fileSnapshot, gitSource and world/gitLogin still use the older safety flags, not gitSafety. | 'ls-files, rev-parse and config reads that load no blobs' | PRINCIPLED | security | keep deferred only if a harness case proves those reads cannot run a planted fsmonitor or ssh command; otherwise route through gitSafety |
| 9 | WPS GIT_CONFIG in the environment | With GIT_CONFIG set, the filter scan reads that file only and could miss a repo's filters. | 'already noted in round 1' (no ruling) | CLOSED (fixed in WPS fix round 3, C1+S5: INHERITED_GIT_DROP, gitSafety.ts:155; verified 11-25) | security | needs a look in the WPS follow-up; reason not given |
| 10 | Export S9 folder swap (EXP concern 4) | A racing local attacker could redirect an export save by swapping the folder. | 'needs a handle-based write, risky on Windows ... local-only' | PRINCIPLED | security | keep deferred (local attacker already has file access; risk of the fix outweighs it) |
| 11 | WPS user-initiated mutating git (add, commit, pull, push) | Stage/Commit/Pull/Push in Termpolis run the repo's own filters and hooks, with no trust prompt. | 'matches every git GUI'; blanking a clean filter would commit raw content into an LFS repo | PRINCIPLED | security | keep deferred (correctness reason, no deadline involved); tell David, the ledger says 'To be told to David' |
| 12 | DSN D3 (no undo/redo in the Designer) | A removed populated district is saved at once and cannot be brought back; the person rebuilds it by hand. | 'the spec has no undo or redo requirement; this is a feature, not a defect'; 'Flag this to David' | DAVID | data loss | needs David (a confirm-before-remove would be a cheap middle road) |
| 13 | DSN D1 (annotation save vs design edit) | An annotation save can roll back a design edit, because two locks guard the same file. | queued: 'DSN WP, dispatched after UI and WP5 land' | OWNED | data loss | do in 2.0 (DSN WP; make sure it is really scheduled, it is only a ledger line) |
| 14 | DSN D2 (refine overwrites newer edits) | A refinement applied after the person edited the design overwrites those edits. | same DSN routing | OWNED | data loss | do in 2.0 (DSN WP) |
| 15 | DSN D4 (single-file rename orphans annotations) | Renaming a one-file building's file gives it a new id and its notes disappear. | 'depends on the id work in WP5'; WP5 later copied annotations on migration | OWNED | data loss | do in 2.0 (DSN WP: verify against WP5's id migration, may already be solved) |
| 16 | WP3 concern 3 (newer world file) | A world saved by a newer Termpolis: the in-memory compile is lost at restart and design edits over a newer design file are not persisted. | 'flagged to David' | DAVID | data loss | needs David |
| 17 | WP5 N1 (failed annotation copy never retried) | If copying notes to the new key fails on first open (Linux), the notes do not show and it is never retried. | 'Minors -> integration holder' | OWNED | data loss | do in 2.0 (integration holder; notes are hidden, old entries stay) |
| 18 | ASK A3 (brain-only decisions cannot be cited) | An Ask answer cannot cite a decision that exists only in saved memory, though the memory shaped the answer. | 'waits for AGT, UI and WPA2 to land' (ASK WP, all three edit askRunner.ts); verifier rated it Critical R1 | OWNED | first-run impression | do in 2.0 (ASK WP, highest priority there); needs the 5.6 wording line from David |
| 19 | ASK A4 (the question never reaches memory search) | Memory is searched with a fixed 'recent work and decisions' query, not with what the person asked. | routed to ASK WP | OWNED | first-run impression | do in 2.0 (ASK WP) |
| 20 | ASK A8 (desktop Ask ignores the ranked index) | The in-app Ask matches words by substring, so it finds less than the export's smart Ask. | routed to ASK WP, 'needs EXP (askIndex.ts)' | OWNED | first-run impression | do in 2.0 (ASK WP) |
| 21 | ASK A10 (an invented [E99] counts as cited) | An answer with a made-up citation marker is treated as cited, not flagged. | routed to ASK WP | OWNED | first-run impression | do in 2.0 (ASK WP; honesty rule) |
| 22 | ASK A11 (raw failure text in the Ask bar) | CLI stderr (stack traces, auth prompts, paths) can appear in the Ask bar. | routed to ASK WP | OWNED | first-run impression | do in 2.0 (ASK WP) |
| 23 | UI F-R3 (re-picking the open world) | Choosing the already open world in the switcher leaves 'Opening Lumopolis...' on screen for good. | routed to the UI agent | OWNED | first-run impression | do in 2.0 (UI agent) |
| 24 | WP4b / WP-SRC (first-run review F-R5, F-R6, F-R7, F-R9) | Clone Cancel and token dialog leave silent failures; mapping and sign-in cannot be cancelled; stale saved clones show no note; empty, unsupported and unreadable folders all give the raw 'no source files found'. | routed to WP4b; WP-SRC 'not yet dispatched' | OWNED | first-run impression | do in 2.0 (WP4b, split lifecycle / scale if large; dispatch WP-SRC) |
| 25 | F-R8 (https 404 strands a private-repo user) | A private repo on https says 'Repository not found' with no sign-in choice. | gitSource: 'deferred, not done in gitSource alone' (needs ipc.ts); deliberate so a typo never asks for sign-in | UNCLEAR | first-run impression | do in 2.0 (WP-SRC; owner is not named in the ledger) |
| 26 | Edge matrix: gh status stage | A hanging or offline gh holds 'Mapping... 55%' up to 20 s. | 'consider a shorter gh budget or drawing the map before CI results' | OWNED | first-run impression | do in 2.0 (WP4b) |
| 27 | Integration holder F9 (Code graph toast over the pane on first open) | A toast covers the Lumopolis pane on first open. | 'parked for the integration-holder WP' | OWNED | first-run impression | do in 2.0 (integration holder) |
| 28 | C3 stale-record catch (terminalSpawnPrep ~:274) | After a partial write (disk full or EIO) a truncated .ps1 or .zshenv can be sourced; 'lumopolis' is missing or broken until restart. | 'needs a mid-write EIO / full disk'; 'top priority' in the integration-holder WP | OWNED | first-run impression | do in 2.0 (integration holder, first item) |
| 29 | C3 /etc/zsh/zshenv sets ZDOTDIR | zsh integration is cancelled while the hint still tells the person to type 'lumopolis'. | 'deferred to edge-matrix WPs' | OWNED | first-run impression | do in 2.0 (integration holder; either fix or hide the hint) |
| 30 | WPS: Linux 4K world canvas painted nothing | On Linux/xvfb the 4K map once stayed blank for 8-13 minutes. | 'not accepted as a flake without proof' (CI triage open) | OWNED | first-run impression | do in 2.0 (CI triage; a blank map on weak GPUs blocks release) |
| 31 | world-responsive:850 settle flake | 165 tiles still moving 30 s after open on a slow runner: the world may not settle on slow machines. | 'a REAL item, not a timeout bump' (integration holder) | OWNED | first-run impression | do in 2.0 (integration holder or WP2) |
| 32 | A11Y Y1, Y3 (keyboard access) | 2D map items and card chips cannot be used with the keyboard. | 'A11Y WP after UI lands' (Gemini, unverified) | OWNED | first-run impression | do in 2.0 (A11Y WP) |
| 33 | A11Y Y2 = D9 (2D mode) | In 2D or without WebGL, Ask is disabled and tours do nothing. | 'merges with D9', A11Y after UI | OWNED | first-run impression | do in 2.0 (A11Y/UI) |
| 34 | A11Y Y4 (no focus trap in the 7 dialogs) | A keyboard user can tab out of a modal. | ledger: 'release-blocking (enterprise quality)' | OWNED | first-run impression | do in 2.0 (A11Y WP) |
| 35 | Export E4 (browser floor) | Old Safari and old browsers cannot open an exported world; message wording is pending. | 'wording pending David'; 'no new dep' | DAVID | first-run impression | needs David (wording, and whether 2023+ browsers is the floor) |
| 36 | WPS M7 (Commit Shield install follows core.hooksPath) | The shield may be installed in the wrong hooks folder when core.hooksPath is set. | 'predates WPS', parked to the integration holder | OWNED | annoying | do in 2.0 (integration holder) |
| 37 | WP5 M4 / N3 (annotate under an old id after rename) | Old claims can show on a different building that later gets the old id. | 'Deferred, as ruled'; 'accepted' | OWNED | annoying | do in 2.0 (integration holder) if cheap, otherwise keep deferred; reason for deferral unclear |
| 38 | WP5 macOS case-sensitive APFS volume | Two folders differing only in case share memory and one world on a case-sensitive Mac volume. | 'case-sensitive APFS volumes are rare'; probe result not persisted | PRINCIPLED | annoying | keep deferred (a per-volume persisted probe is a design change; pre-existing behaviour) |
| 39 | ASK A5 (closing the window does not stop an Ask) | The agent keeps running after the window closes, and on macOS after the window-all-closed. | routed to ASK WP | OWNED | annoying | do in 2.0 (ASK WP) |
| 40 | ASK A1 (Cancel during the settings await) | Cancel pressed in the first instant does not stop the Ask. | A1 routed to the UI agent; main-side tombstone to ASK | OWNED | annoying | do in 2.0 (UI agent, then ASK WP) |
| 41 | ASK A9 (a chip can open the wrong item) | A citation chip can open the file's building instead of the cited edge or symbol. | routed to ASK WP | OWNED | annoying | do in 2.0 (ASK WP) |
| 42 | F-R4 / F-R12 / F-R13 (first-run Minors) | An older open can override a newer choice; recents can be stale; clone and token dialogs lack autofocus and focus return. | Minor, in codex-review-firstrun-verified.md | UNCLEAR | annoying | do in 2.0 (WP-SRC / A11Y; no routing recorded) |
| 43 | Integration holder: Esc inside a home dialog | Esc in a Lumopolis home dialog closes the whole pane, not just the dialog. | 'pre-existing'; parked to the integration holder | OWNED | annoying | do in 2.0 (integration holder) |
| 44 | C3 holder time limit | A spawn that holds the integration lock and never settles blocks every later spawn of that shell. | 'older than C3, needs a hung disk write to bite'; separate 15 s cap planned | OWNED | annoying | do in 2.0 (integration holder) |
| 45 | C3 fish body without builtin | fish aliases could shadow test, string, contains, set inside the integration. | 'deferred to edge-matrix WPs' | OWNED | annoying | do in 2.0 (integration holder) |
| 46 | C3 slow-queue degradation | While a scanner refuses the rename, waiters past 4 s open without integration. | 'accepted as designed' | PRINCIPLED | annoying | keep deferred (design trade-off against hanging a terminal) |
| 47 | Mac Spotlight typing lag | On a real Mac, a big repo's first compile into Application Support might lag typing. | 'no evidence'; 'goes to the edge matrix as a measured check. Not built' | OWNED | annoying | do in 2.0 (measure on the macOS runner with Spotlight on; no Mac in hand) |
| 48 | Linux: Electron does not exit at close within 120 s | Worker teardown timeouts after world-ask and world-platform; could be the app failing to quit. | 'watch for this' | UNCLEAR | annoying | do in 2.0 (investigate; may be the harness) |
| 49 | WPA no priority raise on Unix / wake-up latency under load | On a busy Mac or Linux box the memory lookup can wait up to 10 s, then the Ask shows the 'no memory' note. | 'accepted: capped by 10 s + note' | PRINCIPLED | annoying | keep deferred (explicit trade-off, note is honest) |
| 50 | WPA exec/linked primer unchanged | Exec and linked-machine runs still use the old slow primer path. | '-> integration holder' | OWNED | annoying | do in 2.0 (integration holder) or keep deferred if linked runs are not Lumopolis |
| 51 | Job Object for Windows Cancel (PRC A2 a/d, WPA2 I3 Windows half) | After Cancel on Windows, an agent CLI that detached a grandchild can leave an orphan process running; no late answer appears. | 'needs a new signed native helper exe or an FFI dependency, a release-signing and EDR risk this close to 2.0'; un-parked 11-24 pending a design study | TIME | annoying | do in 2.0 (PRC follow-up) if the design study finds a signing-safe route (native helper or FFI); otherwise keep deferred on the signing risk |
| 52 | Linux cgroup for setsid escapes (PRC gap c) | A CLI that setsid-escapes survives Cancel on POSIX. | same, 'a rare orphaned agent process' | TIME | annoying | keep deferred (rare; group kill covers normal CLIs); decide with the Job Object study |
| 53 | Tours T3 (play, pause, next, previous) | The tour has only a start picker; nothing to pause or step. | 'new scope ... the design spec never asks for transport controls' | DAVID | annoying | needs David (WP-TOUR is about one WP; a tour you cannot stop is a first-run gripe) |
| 54 | Tours T3 2D part, T4, T6, T7, T8 wiring -> UI | In 2D the tour picker does nothing; Esc does not stop an answer tour; speech can stay 'speaking'. | routed to the UI agent (t12/ui) | OWNED | annoying | do in 2.0 (UI agent) |
| 55 | Tours T5 live region | Screen readers get no caption update during a tour. | 'A11Y queue += T5 live region' | OWNED | annoying | do in 2.0 (A11Y WP) |
| 56 | Voice M7 (30 s deadline vs 5-minute upload) | On a slow uplink a long dictation can time out and be lost. | 'David's call: both values come from the brief' | DAVID | annoying | needs David |
| 57 | Voice M1 optional queued start | A start pressed while an abandoned start is draining is ignored. | 'needs a pending-start state machine, the reviewer marked it optional' | TIME | annoying | do in 2.0 (low priority, UI owner) |
| 58 | Voice M3 (terminal status clobber, pre-existing) | In a terminal, an earlier clip's result can set the status to idle over a live mic. | 'pre-existing, the parity rule keeps terminal behaviour' | PRINCIPLED | annoying | do in 2.0 as the status-only follow-up the report describes (mic state shown wrong is privacy-visible) |
| 59 | Voice sink-mode focus (useVoiceInput.ts:202) and WorldAsk notice line | Focus may jump to the terminal; the voice cap note is not shown in the Ask bar. | routed to A11Y queue and UI | OWNED | annoying | do in 2.0 (A11Y / UI) |
| 60 | A11Y Y5-Y10 and WP-SHELL M2 | No live region for answers or progress; focus rings; reduced-motion tours; zoom clipping; low contrast; missing labels; double announce after error. | A11Y WP queue | OWNED | annoying | do in 2.0 (A11Y WP) |
| 61 | DSN D5 (late annotation reply for the old world) | A slow reply can replace the map after the person switched worlds. | DSN WP queue | OWNED | annoying | do in 2.0 (DSN WP) |
| 62 | WP1 wording and Go vendor/ | 'Showing the first {n} files in this folder.', the unreadable-names note, and whether a committed Go vendor/ or a real build/ folder should show. | 'goes to David as a grouping question'; new copy for David | DAVID | annoying | needs David |
| 63 | WP1: tracked files inside skip folders reach main's code graph | Files in skip folders appear in the code graph. | 'predates WP1, out of scope' (no owner) | UNCLEAR | annoying | do in 2.0 (check with WP4a / WP7 owner) |
| 64 | WP4a first map regroups | Buildings may move to another district when the full map arrives. | 'self-heals via structureHash' | PRINCIPLED | annoying | keep deferred |
| 65 | WP3 raw write errors | Write failures still show raw error text. | 'out of brief (report concern 12)' | UNCLEAR | annoying | do in 2.0 (WP-SRC / WP4b) |
| 66 | WP7 regex audit (18 patterns over 100 ms) and N1 | A whitespace-heavy file can stall a compile for seconds. | routed to WP7 round 2 | OWNED | annoying | do in 2.0 (WP7 round 2, in flight) |
| 67 | C1 minors M3, M4, M7, N1-N3 | N3: a model that answers '{}' costs 8 calls per compile; others test or log nits. | 'deferred' (no reason) | UNCLEAR | annoying | do in 2.0 for N3 (token cost); the rest keep deferred |
| 68 | e76152b4: export layout audit on Electron's Chromium only | Edge and Chrome layout of the exported page is not tested. | 'Edge cost 3-4 min per size and broke the 30 min job' | TIME | annoying | do in 2.0 (run the Edge/Chrome audit as its own CI job) |
| 69 | WP5 bookmark card-id remapping | A bookmark whose item id changed restores the view without a card. | 'Minor and deferred' | UNCLEAR | cosmetic | keep deferred |
| 70 | WP5 M6 (new collision renames a sibling) | A newly colliding id renames a sibling building; saved notes follow through idRenames. | 'to the ledger' (integration holder) | OWNED | cosmetic | keep deferred (notes follow) |
| 71 | ASK A7 (memory refs cited without excerpt) | The model never sees the memory text behind a memory label, and the card shows none. | routed to ASK WP | OWNED | cosmetic | do in 2.0 (ASK WP) together with A3 |
| 72 | ASK E6 (in-app Ask tokenizer) | The in-app Ask tokenizes differently from the export's. | 'in-app Ask E6 tokenizer -> ASK queue' | OWNED | cosmetic | do in 2.0 (ASK WP) |
| 73 | C3 N4 / N5 and pins (TERMPOLIS_ZSH_DIR leak, repeat-notice wording, gaveUp and stalled pins, unref guard, Windows path-with-space spawn test) | Harmless env leak, wording of the repeat notice, and missing pin tests. | 'harmless'; 'only the pinning is missing' | OWNED | cosmetic | do in 2.0 (integration holder; pins and the space-in-path test are cheap) |
| 74 | C3 M1 (sync fallback re-blocks up to 200 ms per spawn) | A brief hitch on a scanner-locked machine while the fallback runs. | 'accepted: the sync path is the rare fallback' | PRINCIPLED | cosmetic | keep deferred |
| 75 | Tours T1 (skip stops with absent targets silently) | A tour may be a stop shorter without telling the person. | 'a skipped stop is invisible, a marked one needs copy' | PRINCIPLED | cosmetic | keep deferred |
| 76 | Tours T11 | Not stated in the ledger (Minor). | 'T11 deferred (Minor)' | UNCLEAR | cosmetic | read the verified review row, then decide |
| 77 | Tours T9/T10 strings and 2D tour-card wording | New copy used pending sign-off. | 'pending David's sign-off, one constant each' | DAVID | cosmetic | needs David |
| 78 | Voice 3 new strings | New notice strings for the voice cap and errors. | 'pending David' (voice-report.md) | DAVID | cosmetic | needs David |
| 79 | WP-SHELL M1, M3, M5, M6; load-then-fail without auto-retry | A failed chunk import stays cached (retry helps render errors only); other minors unnamed. | 'minor (deferred)'; 'Try again covers it' | UNCLEAR | cosmetic | keep deferred |
| 80 | DSN D6, D7, D10 | setRuntimeNames [null] clears names; prompt build is quadratic on the main thread; some raw error text. | DSN WP queue | OWNED | cosmetic | do in 2.0 (DSN WP) |
| 81 | DSN D8 / D9 | A recompile during a tour leaves its caption; the tour picker does nothing in 2D. | routed to WP2 / UI | OWNED | cosmetic | do in 2.0 (WP2 / UI) |
| 82 | Export-page smart Ask budget (Edge runner) | On a cold runner Edge needs 6309 ms against a 6000 ms budget. | 'budget from parsed is a spec question for David' if it repeats | DAVID | cosmetic | needs David only if it repeats |
| 83 | WP3 placeholder string (newer world) | Copy 'This world was saved by a newer Termpolis, so this version shows a copy and leaves the saved one as it is.' | 'stays pending David's line' | DAVID | cosmetic | needs David |
| 84 | F-R10 shell copy, WPA 3 note strings, AGT strings and M5 sentence | Proposed new user-facing strings in the World shell, memory notes and agent isolation messages. | 'pending David's sign-off' | DAVID | cosmetic | needs David (one batch) |
| 85 | WP4a: 2 new strings | Two new strings on the first-map path. | '2 new strings for David' | DAVID | cosmetic | needs David |
| 86 | Spec section 5.6 line on memory evidence | Spec wording that memory hits are labelled evidence. | 'wording for David' | DAVID | cosmetic | needs David (tied to ASK A3) |
| 87 | WP1 F2 / F3 (nested-repo re-sweep, names with line breaks) | Extra CPU when a gitignored folder holds many clones; odd file names. | 'bounded and rare' -> integration holder | OWNED | cosmetic | do in 2.0 (integration holder) if cheap |
| 88 | WP4a re-review minors (about 7) | Progress rules, stale runPct, drawFirst comment, filesRead, readCap sort. | not tracked after round 2 in the ledger | UNCLEAR | cosmetic | verify they were fixed in fix round 2 |
| 89 | WP7 N2, N3, N5 (Rust attrs, Kotlin top-level, annotation cap) | A rare wrong import line, a missed Kotlin declaration, or a function with 9+ annotations missing. | 'N2, N4, N5 deferred' (no reason; N4 was later pulled into round 2) | UNCLEAR | cosmetic | do in 2.0 (WP7 round 2, same files) |
| 90 | LBL minors M-a, M-b, M-c, NM1 | Label token waste and a first-batch check by ids only. | 'deferred to final sweep' | OWNED | cosmetic | do in 2.0 (final sweep) |
| 91 | C2 size note noisy and 'dense imports' wording | A one-building project with 20+ files always shows the size note. | 'true, slightly noisy' | UNCLEAR | cosmetic | keep deferred |
| 92 | Final-wave residual Minors (WASD bookmark flight, '(from a test report)' excerpt, binPath.ts header) | WASD does not cancel a bookmark flight; an agent note may carry a test-report excerpt; a header says 'everywhere'. | 'no second fix wave per final-review rule; all cosmetic' | TIME | cosmetic | do in 2.0 (integration holder, all small) |
| 93 | Film bugs round 6c Minors | Greedy drop not maximal; old ring positions fall back to layout slots; hand-placed test wireframes. | 'all fall back to a valid layout slot, no regression' | PRINCIPLED | cosmetic | keep deferred |
| 94 | WPS M5 (read forms of write-classed commands) | No caller today, but a future caller could add an unguarded read form. | 'parked by ruling' to the integration holder | OWNED | none | keep deferred (no callers); cheap guard test in the holder |
| 95 | C3 env nonce readable by child programs | The terminal integration nonce can be read from the environment by any program in that terminal. | 'any program in that terminal can already read the nonce'; stripping would change the shared output buffer | PRINCIPLED | none | keep deferred |
| 96 | WPA partial cancel of an in-flight rerank batch; 2 s linger | A cancelled rerank batch finishes; the memory host lingers 2 s. | 'accepted' | PRINCIPLED | none | keep deferred |
| 97 | WPA coverage: index.ts below 100% | index.ts is held to repo gates, not the 100% world gate. | 'index.ts at 100% is not achievable this release' | TIME | none | keep deferred (pre-existing; the repo gates still apply and CI enforces them) |
| 98 | WPA2 8 deferred Minors (M1 Job-Object comment, M2 stale askRunner comment, ...) | Missing and stale comments around the cancel path. | '8 Minors deferred per wpa2-review.md' | UNCLEAR | none | do in 2.0 (trivial, same files) |
| 99 | WPA2 optional warm-up skip | Skip the open-time warm-up when an Ask is already queued. | 'Not worth doing now' | PRINCIPLED | none | keep deferred |
| 100 | Voice M4 (terminal parity) | Terminal dictation keeps its old cancel semantics. | 'parity ruling, a test pins it' | PRINCIPLED | none | keep deferred |
| 101 | Website: browser-floor docs and Plan 3 demo page | Staged but not pushed; the site auto-deploys. | 'pushed only on David's OK' | DAVID | none | needs David |
| 102 | WP3 controls.ts safeColor move | Export controls keep their own safeColor. | 'integration holder' | OWNED | none | keep deferred |
| 103 | WP7 test gaps (multi-source-root Java, TYPE_CHECKING) | Coverage gaps only. | 'Still not covered' | UNCLEAR | none | do in 2.0 (cheap) |
| 104 | C2 M6 (world_propose description lacks twoWay) | Agents are not told the tool derives twoWay. | 'MCP tool-description budget nearly full' | PRINCIPLED | none | keep deferred |
| 105 | C4 M2 (keyMaterial.ts:618 release-note line) | Behaviour change needs a release note. | 'carried to release notes' | OWNED | none | do in 2.0 (at release) |
| 106 | Flaky load-sensitive tests and landing m1/m2 | mainDisconnectAgentsExit, worldGitHttps, accountsChooserE2eMock; a weak card-close e2e guard; a latent WorldCard observer gap. | 'pass alone and in CI'; 'neither affects today's behaviour' -> integration holder | OWNED | none | do in 2.0 (integration holder) |
| 107 | CI test-env items (world-platform record opt-in, git-dot.spec:252, macOS intro 4643 ms) | Harness gaps on Linux and slow runners. | 'HARNESS'; 'runner' | OWNED | none | do in 2.0 (integration holder) |
| 108 | Edge matrix leftovers | 209 rows, 23 'no' and 46 'partly' at audit time; only the WP-routed rows are tracked in the ledger. | ledger tracks WPs, not rows | UNCLEAR | unclear | re-check the matrix against shipped code before release |

## Appendix: the final review's ACCEPTed minors (56 items)

The final review (final-review.md, deferred-minor triage) judged each of these on its merits and accepted it; the ledger's FIX rows were fixed. All are Plan 5 task minors, kept separate so the table above stays readable. Most are PRINCIPLED merit calls; the TIME-class ones are those whose own reason says 'after 2.0' or 'for 2.0'.

| # | id and WP | what the user sees | reason given | class | impact if shipped | recommendation |
|---|---|---|---|---|---|---|
| 1 | T1 retarget camera step | Camera retarget step is slightly abrupt | 'Visual smoothness only' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 2 | T1 close refits framing | Closing a card leaves the framing where it is | 'the rig's documented rule' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 3 | T1 label over clear line strip | A label can overlap the clear line strip | 'Cosmetic ... the strip is rare' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 4 | T1 card closed mid-flight | The flight still finishes | 'never flies back into its close-up' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 5 | T1 glide() no rebase | Re-aim mid-flight keeps the curve start | 'Visible only on extreme panel changes' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 6 | T1 up never cleared | Unused camera field | 'No code path tilts up' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 7 | T1 132 px card | Tiny card shows title and one section | 'Intended small-viewport behaviour' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 8 | T1 tube beats nearby building | A click on a conduit can win over a near building | 'A pick-priority taste call' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 9 | T2 fog accepts district/edge ids | Only buildings fog; other ids are no-ops | 'Harmless no-op ids' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 10 | T2 empty-ids fog lifts fog | Fog nothing equals clear | 'Matches the reading' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 11 | T2 local e2e on Tailwind 3 | Local-only drift | 'CI runs the real build' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 12 | T3 thrown LLM call counts tokens | Cost line over-counts | 'safe direction' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 13 | T3 settings read failure shows cost line | Cost line shown on a settings error | 'Defaults are ON anyway' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 14 | T4 isMissingCli matches ENOENT in stderr | Only changes which message shows | 'No action is taken' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 15 | T4 designer imports helpers from askRunner | Layering nit | 'when a third caller appears' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 16 | T5 generatedAt bump | Cosmetic timestamp | 'Cosmetic' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 17 | T5 confirm vs designer save | File copy misses a confirm until next read | 'merges on both load and save' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 18 | T6 memory query name, no relevance floor | Label context can include weak notes | 'A floor can come later' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 19 | T6 context hook sequential | Slower labelling | 'Latency only' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 20 | T6 field vs claim strictness | Display fields less strict than claims | 'Claims are the cited surface' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 21 | T7 designer measures chars | Conservative prompt budget | 'conservative' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 22 | T8 unmarked steps out of order | Last sentence's unmarked steps may play out of order | 'Cosmetic' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 23 | T8 12000-char assertion | Test uses chars, not tokens | 'Revisit with the token counter' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 24 | T9 paused 2D viewer settle | Settles on next frame | 'Not user-visible' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 25 | T10 'No proposal' drops tag; one proposal at a time | Only one design proposal can show at once | 'A deliberate 2.0 scope' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 26 | T10 report wording | Copy polish | 'Copy polish' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 27 | T10 scene-pause fade loop | Bounded loop | 'stops on pause' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 28 | T10 sources e2e fixed 8 s wait | Test flake risk | 'when it flakes' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 29 | T10 planned tech never named stays outlined | Stays planned until named | 'Truthful' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 30 | T11 trivial ring/fog e2e | Weak e2e | 'Unit tests cover the logic' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 31 | T11 edge claim set includes how/why | Consistent with isMostlyInferred | 'Spec allows' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 32 | T11 type-only import | Concern did not apply at HEAD | 'does not apply' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 33 | t3fix ray budget guard | Guarded | 'Guarded' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 34 | t3fix framing e2e only | Framing helpers unit-tested | 'viewMath unit-tested' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 35 | t3fix scout copies near/far | Correct | 'Correct behaviour' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 36 | T12 slab outline z-fight | Possible shimmer at grazing angles | 'polygonOffset after 2.0' | TIME | cosmetic | do in 2.0 (cheap, with the next touch of that file) |
| 37 | T12 dust motes depth | Motes hidden under buildings at high quality | 'Cosmetic' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 38 | T12 diff tooling | Workspace only | 'Not shipped' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 39 | T13 planAt-only staleness | Plan staleness shown only via planAt | 'Good enough for 2.0' | TIME | cosmetic | keep deferred (planAt is honest; revisit only if users report stale plans) |
| 40 | T14 differs.add for huge files | Re-label every incremental run | 'Errs toward changed' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 41 | T14 first-world heuristic import reader | First map uses a simpler reader | 'Replaced by the code graph' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 42 | T15 Codex/Gemini transcripts not listed | Test evidence from Codex/Gemini sessions is missing | 'Claude transcripts only for 2.0' | TIME | annoying | do in 2.0 only if Codex and Gemini transcript formats are stable; otherwise state it in the docs |
| 43 | T15 manifestNames re-globs | Host-side cost | 'bounded' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 44 | T15 acceptance edges are import edges | Weak acceptance evidence | 'Spec-allowed approximation' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 45 | T15 root package.json name on one building | Arbitrary attribution | 'hand-editable' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 46 | T15 setRuntimeNames vs older annotation | No stale win found | 'ordered by store append' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 47 | T16 null gh cached 10 min | Installing gh shows up within 10 minutes | 'Documented' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 48 | T16 ghOnPath lambda untested | Composes tested helpers | 'outside the World gate' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 49 | T17 M1 stale test name | Trivial | 'Fix when touched' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 50 | T17 M3 pickFocus name | Naming | 'Naming' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 51 | T17 M4 setCardReserve assertion | Covered by line coverage | 'nice-to-have' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 52 | T17 M5 post-dispose keydown assertion | Asserted elsewhere | 'asserted elsewhere' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 53 | T17 M6 trackListeners identity | Test helper | 'Test helper' | PRINCIPLED | none | keep deferred (reviewer's merit ruling stands) |
| 54 | T17 M8 draw-call bound 40..150 | Loose e2e guard | 'Tighten after 2.0 if needed' | TIME | none | do in 2.0 (cheap, with the next touch of that file) |
| 55 | R36 early-timer wording | Slightly confusing early message | 'Copy' | PRINCIPLED | cosmetic | keep deferred (reviewer's merit ruling stands) |
| 56 | R36 ssh BatchMode | Passphrase key waits up to 5 minutes | 'Outside Lumopolis scope (linked machines)' | PRINCIPLED | annoying | keep deferred, track in linked-machines work |

## Counts by reason class

| class | main table | appendix | total |
|---|---|---|---|
| TIME | 7 | 4 | 11 |
| PRINCIPLED | 20 | 52 | 72 |
| OWNED | 51 | 0 | 51 |
| DAVID | 14 | 0 | 14 |
| UNCLEAR | 16 | 0 | 16 |
| all | 108 | 56 | 164 |

## TIME items recommended for 2.0

- WPS githook bare git (termpolis-githook.cjs:85): do in 2.0 (WPS owner or integration holder: resolve git by absolute path with the shared binPath helper)
- Job Object for Windows Cancel (PRC A2 a/d, WPA2 I3 Windows half): do in 2.0 (PRC follow-up) if the design study finds a signing-safe route (native helper or FFI); otherwise keep deferred on the signing risk
- Voice M1 optional queued start: do in 2.0 (low priority, UI owner)
- e76152b4: export layout audit on Electron's Chromium only: do in 2.0 (run the Edge/Chrome audit as its own CI job)
- Final-wave residual Minors (WASD bookmark flight, '(from a test report)' excerpt, binPath.ts header): do in 2.0 (integration holder, all small)
- T12 slab outline z-fight: do in 2.0 (cheap, with the next touch of that file)
- T15 Codex/Gemini transcripts not listed: do in 2.0 only if Codex and Gemini transcript formats are stable; otherwise state it in the docs
- T17 M8 draw-call bound 40..150: do in 2.0 (cheap, with the next touch of that file)

TIME items I recommend leaving deferred: Linux cgroup for setsid escapes (PRC gap c); WPA coverage: index.ts below 100%; T13 planAt-only staleness.

## Items that need David

- DSN D3 (no undo/redo in the Designer): A removed populated district is saved at once and cannot be brought back; the person rebuilds it by hand.
- WP3 concern 3 (newer world file): A world saved by a newer Termpolis: the in-memory compile is lost at restart and design edits over a newer design file are not persisted.
- Export E4 (browser floor): Old Safari and old browsers cannot open an exported world; message wording is pending.
- Tours T3 (play, pause, next, previous): The tour has only a start picker; nothing to pause or step.
- Voice M7 (30 s deadline vs 5-minute upload): On a slow uplink a long dictation can time out and be lost.
- WP1 wording and Go vendor/: 'Showing the first {n} files in this folder.', the unreadable-names note, and whether a committed Go vendor/ or a real build/ folder should show.
- Tours T9/T10 strings and 2D tour-card wording: New copy used pending sign-off.
- Voice 3 new strings: New notice strings for the voice cap and errors.
- Export-page smart Ask budget (Edge runner): On a cold runner Edge needs 6309 ms against a 6000 ms budget.
- WP3 placeholder string (newer world): Copy 'This world was saved by a newer Termpolis, so this version shows a copy and leaves the saved one as it is.'
- F-R10 shell copy, WPA 3 note strings, AGT strings and M5 sentence: Proposed new user-facing strings in the World shell, memory notes and agent isolation messages.
- WP4a: 2 new strings: Two new strings on the first-map path.
- Spec section 5.6 line on memory evidence: Spec wording that memory hits are labelled evidence.
- Website: browser-floor docs and Plan 3 demo page: Staged but not pushed; the site auto-deploys.
- To be told, no sign-off needed: WPS 'no trust prompt for mutating git buttons' (PRINCIPLED ruling; ledger says tell David).
- Judgement calls where my recommendation differs from the ledger ruling: Security S4 (do in 2.0), Voice M3 (do in 2.0), Job Object (do in 2.0 if a signing-safe route exists; the signing and EDR risk is David's to accept).
