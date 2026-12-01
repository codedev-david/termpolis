# WP1 review: every file a person can see is mapped (commit 9a721717)

Reviewer: fresh review, read-only. Inputs: wp1-brief.md, edge-matrix.md, wp1-report.md, wp1-review.diff, and the code at 9a721717.

## Verdicts

- **Spec compliance: mostly compliant.** Every brief item is implemented and has a test: untracked files, `-z` with `core.quotepath=false`, the non-git walk with its skip list, the 20,000 cap and its pane note, submodule recursion, the wider IGNORED_DIRS and suffixes, and the git-missing message. Two gaps remain:
  - P07 names "submodule **or nested repo**", but only submodules are handled. A nested repo that is not a submodule silently disappears (I2), and no Ruling covers it.
  - F04 asked for a skipped name to come with a note. The drop is silent (M3).
- **Quality: Changes needed.** There are two Important findings:
  - I1 is a regression WP1 introduced (`--others` pulls unignored dependency folders into reads and the code index).
  - I2 is a silent hole in the "every file I can see" promise.

  Everything else is Minor.

**Counts: Critical 0, Important 2, Minor 11.**

## What I verified

- **Unit tests.** I ran them per the brief, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git's cmd folder prepended to PATH, and coverage scoped to the touched files.
  - Files run: repoFileList, worldFolderWalk, worldHost, worldGroup, worldCompile, worldScenarios, codeIngest, worldValidate, worldNotes, WorldView, endpointActivityGuard and worldHostImports.
  - Result: **12 files, 463 tests, all passed.**
  - Scoped coverage: statements 98.19%, branches 97.80%, functions 97.61%, lines 98.57%. repoFileList.ts, folderWalk.ts, fileSnapshot.ts, group.ts, compile.ts, worldHost.ts, validate.ts and worldNotes.ts are all at 100%.
  - codeIngest.ts is at 94.28% lines. The uncovered lines (129-140) are the pre-existing prune path in runCodeIngest, not WP1 code.
  - WorldView.tsx is at 93.75% in this partial run. The `World/**` 100% threshold error comes from scoping the run to 12 files, not from a WP1 gap. CI runs the full suite and was green.
  - No main* suites were touched, so none needed running alone.
- **CI.** Run 45010893214 at head 9a721717 has every job green, including the macOS Lumopolis job.
- **e2e wiring.** I did not run it (the lock is shared). `e2e/world-scenarios.spec.ts` is picked up on all three OSes:
  - Linux: e2e-full shards the whole folder (`.github/workflows/test.yml:542`).
  - Windows: e2e-windows runs the whole folder (`test.yml:634`).
  - macOS: e2e-lumopolis runs `playwright test e2e/world`, which matches the file by prefix (`test.yml:791`).
  - `playwright.config` ignores only `**/manual/**`.
- **e2e shape.** The spec is table-driven (`ROWS`, spec.ts:35-45). Each row asserts `toContain` per file, absence per prefix, no `world-error`, and finally no console or page errors. A missing building does fail it (but see M8).
- **Fixture generator** (`tests/e2e/fixtures/worldScenarios.ts`):
  - It is network-free. Git runs through `execFile` only, and the submodule comes from a local bare repo with `protocol.file.allow=always`.
  - Every extra (the symlink target, the submodule origin) is created inside the mkdtemp base, and the helper's cleanup removes that base.
  - It does not isolate git from the user's global config (M10).
- **Constraints.**
  - No `.at(`, `findLast` or other post-ES2020 API appears in the added renderer or shared lines.
  - No MCP tool registration was added.
  - The only spawns added are `git` (fileSnapshot through captureExec, codeIngest through safeGitAsync, and the tests and fixtures through execFile). There is no process or network enumeration anywhere, fixtures and spec included.
  - `endpointActivityGuard.test.ts` and `worldHostImports.test.ts` pass.
- **`-z` parsing** (`src/main/repoFileList.ts:50-55`):
  - An empty listing gives `[]`. A trailing NUL gives `''`, which is filtered out.
  - Names with a newline, a quote, spaces or non-ASCII letters are kept as written.
  - A leading dash is harmless because names are never put on a command line.
  - Windows separators: git always prints `/`, and `safeRelative` normalises `\`.
  - A deleted-but-tracked file is still listed by `--cached`, but the read fails, so it is simply absent. That is correct.
  - Chunk boundaries are safe: captureExec joins the Buffers before decoding.
  - Output over 64 MiB, or a timeout, gives code ≠ 0, then `null`, then the walk.
- **Walk** (`src/main/world/folderWalk.ts`):
  - It is async (`fs/promises` readdir), runs in the world host utility process (not main), and is breadth-first and sorted.
  - Links are never followed: a symlink or junction is neither `isDirectory()` nor `isFile()` from readdir. So there are no loops and nothing from outside the project.
  - An unreadable folder lists nothing.
  - The cap is applied after `keep`.
- **WorldView edit** (`WorldView.tsx:60,174`): one import and one effect, which is minimal.
  - On a world switch, the note is cleared. `openWorld` sets the notice to null (`:613`), the doc effect sets the doc to null (`:305`), `filesCapped` becomes undefined, and `nextCappedNotice` clears a capped note.
  - Two capped worlds in a row also work, because the null doc in between makes the effect run again.
  - The note does not survive a switch. It can vanish too early, though (M7).

## Findings

### Important

**I1. `--others` brings unignored dependency and virtual-environment folders into the snapshot's reads and into main's code index.**

Where:
- `src/main/world/fileSnapshot.ts:151-157`
- `src/main/codeIngest.ts:177-184` (`discoverRepoFiles`)

Before WP1 only tracked files were listed, so an installed but untracked `node_modules` never reached either path. Now every untracked file the ignore files allow is listed. In the snapshot, each listed file that passes `isSourceFile` is read and parsed in sequence. `isIgnored` (group.ts:119) only removes these files later, at grouping time. `discoverRepoFiles` feeds them straight to main's code graph and to memory ingest, which has no node_modules filter at all.

Failure scenarios:
- A monorepo whose `.gitignore` says `/node_modules`, which covers only the root, with workspace packages that have their own `packages/*/node_modules`.
- A Python project whose `.venv` was made with an older `python -m venv`, which writes no inner `.gitignore`.
- A repository where someone ran `npm install` before writing `.gitignore`.

In each case the first map reads and parses tens of thousands of dependency `.js` and `.py` files in the world host. That adds minutes to the first impression on a Windows laptop with Defender. Main's code graph and memory index also fill with third-party code (code_search and code_callers then answer from node_modules).

Fix: drop listed paths with a segment in `WALK_SKIP_DIRS` or `IGNORED_DIRS` (and the min/bundle suffixes) before the read loop and in `discoverRepoFiles`. Add a `vendored-untracked` scenario to `worldScenarios.test.ts`.

**I2. A nested git repository that is not a submodule silently disappears from the map (P07 "or nested repo").**

Where: `src/main/world/fileSnapshot.ts:127-130` (`safeRelative`), which receives git's `--others` output.

`git ls-files --others` lists an untracked nested repository as one entry with a trailing slash (`nested/`). I reproduced this with real git in a scratch folder. `safeRelative` rejects the empty last segment, so none of the nested repo's files reach the world, and nothing tells the user.

Failure scenario: a person clones a helper repo into `tools/sdk/` inside their project without adding it as a submodule. They see `tools/sdk/*.ts` in their editor, and Lumopolis maps the project with no trace of them.

The edge matrix names this case in P07, but the report's Ruling 1 covers only submodules, and no test covers it.

Excluding nested repos may well be right: `.worktrees/` checkouts would otherwise double the map. But that needs a Ruling. Either list each nested repo with its own `-C <nested> ls-files` (applying the same safety flags), or keep it excluded and say so (a pane note naming the skipped folders). Add a scenario row either way.

### Minor

**M1. A git listing that succeeds but is empty never falls back to the walk** (`fileSnapshot.ts:108-110`).

When git exits 0 with an empty listing, `listSourceFiles` returns `[]`. This happens with a home-folder dotfiles repo using a `*` ignore rule, or a project folder that sits entirely under an ignored path of an outer repo.

The user opens a folder full of code and gets "no source files found". A walk fallback on an empty, non-null listing (or a note saying the folder is ignored by git) would fix it.

**M2. Submodule recursion checks `.gitmodules` only in the listing root** (`fileSnapshot.ts:68`, `codeIngest.ts:182`).

For a folder chosen in a dialog that is a subfolder of a repository (WorldView.tsx:290 uses a dialog folder as it is), `.gitmodules` lives at the repository top. The recursion is therefore skipped, and the submodule shows only as its gitlink, which is filtered out. I confirmed this with real git.

Failure scenario: the user picks `repo/services` in Open folder, and `repo/services/vendor-lib` (a submodule) is missing. Checking `git rev-parse --show-toplevel`'s `.gitmodules`, or always running the recursed listing, fixes it.

**M3. F04: non-UTF-8 names are dropped silently, as is any name that really contains U+FFFD** (`repoFileList.ts:53`).

This is the user's Concern 6. The matrix asked for "skipped with a note". On Windows (NTFS) and macOS (APFS), invalid-UTF-8 names cannot occur, so this is a Linux-only edge and Minor.

The same filter also drops a legal UTF-8 name that contains the replacement character itself.

Suggestion: count the dropped names and show them in the same notice slot ("2 files with names Lumopolis can't read were left out"), or record a Ruling that silence is accepted.

**M4. The walk does not read `.gitignore`, and its skip names apply at any depth** (`folderWalk.ts:13-18`, `:55`).

A downloaded ZIP of a repository (no `.git`) is walked with `env/`, `.tox/`, `.gradle/`, `obj/`, `bin/` and `.mypy_cache/` included, and these become districts. group.ts IGNORED_DIRS does not cover them either.

The reverse also happens: a real source package named `build/`, `out/` or `vendor/` (Go's `vendor` is often committed and intended) is never entered. This is consistent with group.ts, but worth a line in the Rulings.

**M5. One huge folder is read whole before the entry limit applies** (`folderWalk.ts:49-51`).

`readdir(withFileTypes)` materialises every Dirent of a single folder before `seen > limit` is checked. A flat folder of a few million files allocates them all in the world host. It is bounded by the host, not main, so it is Minor; `fs.opendir` iteration would bound it.

**M6. The cap note's number is files listed, not files mapped, and the entry-limit stop shows a surprising number** (`fileSnapshot.ts:164`).

`filesCapped` is `listing.files.length`. Files over `MAX_SNAPSHOT_FILE_CHARS`, unreadable files and files the extractor rejects are counted in the note but are not parts.

When the 200,000-entry limit triggers first (a folder of mostly non-source files), the note reads, for example, "Showing the first 3,412 files in this folder.", which looks like an arbitrary cut. Wording that covers both stops ("Lumopolis stopped after reading part of this folder") needs David's sign-off anyway.

**M7. The cap note is lost after Re-layout or an export and does not return while the world stays the same** (`WorldView.tsx:631`, `:752`, with the effect at `:174`).

`relayout()` and `onSaved()` set the notice to null. The new doc carries the same `filesCapped`, so the effect's dependency does not change and the note is not restored. The world is still truncated, but the pane no longer says so. Tie the note to the doc identity, or re-derive it whenever the notice clears.

**M8. The e2e's vendored row is weaker than it looks** (`e2e/world-scenarios.spec.ts:42`, header `:3-4`).

- `site.min.css` can never be a member, because CSS is not an extracted language, so that absence check cannot fail.
- `node_modules/` and `dist/` were excluded before WP1. Only `.venv/` and `target/` exercise the new IGNORED_DIRS.
- `.bundle.js`, `__pycache__`, `.next`, `coverage`, `bower_components` and `venv` are not in the e2e fixture. They are covered in unit tests only.
- The header says each scenario "is opened as the Open folder button opens a folder", but the spec calls `world:map-project`. The button goes through `world:open-folder` (ipc.ts:416-425, kind `folder`, no git-root resolution). The brief asked for map-project, so this is informational, but the comment should say what is actually exercised.

**M9. The `huge` scenario is never run, and P12 is unmeasured** (`tests/electron/worldScenarios.test.ts:120-129`).

The test asserts only that `huge` refuses without `WORLD_SCENARIO_HUGE=1`. The report's "huge fixture is opt-in" reads as if the scenario had been exercised. It has not been run with or without git, so there is no number for WP4 to plan against. Run it once (with `git: true`) and record the time and the host's peak memory in the report.

**M10. The fixture's git commands inherit the developer's global and system git config** (`tests/e2e/fixtures/worldScenarios.ts`, the `git` helper; also `tests/electron/codeIngest.test.ts:+37`).

A global `core.hooksPath`, `init.templateDir` with hooks, or `commit.template` runs during fixture creation on a developer machine. CI is unaffected. Setting `GIT_CONFIG_GLOBAL` to an empty file and `GIT_CONFIG_NOSYSTEM=1` in the helper's env makes fixtures hermetic.

**M11. The submodule-listing failure branch in `discoverRepoFiles` is untested** (`codeIngest.ts:183`, the `() => []` rejection handler; this is the report's own concern 7).

If the recursed listing fails (a broken submodule checkout), the own listing must still be returned. No test drives that branch; it is the one uncovered function in the WP1 lines of codeIngest.ts. A one-case test with a `.gitmodules` pointing at a missing path would cover it.

## The user's concerns

**Concern 4 (report concern 3): P12, no cap on a git listing.**

It is right that WP1 does not cap git listings. A cap changes which parts appear and needs its own Ruling, and progress, timeout and cancel belong to WP4.

What happens today on a 50,000-file repository:
- **Time.** `ls-files -z` takes well under a second. The world host then reads and parses source files one at a time, which on a Windows laptop with Defender is tens of seconds of first-map time. Main's `buildCodeGraph` over the same files is pre-existing and yields every 16 files.
- **Memory.** The listing is about 3 MB. The snapshot holds only per-file imports, not contents, so memory stays small.
- **Frame.** The grouping caps hold (12 districts, 60 buildings), so the picture is fine.

Two qualifications:
- I1 makes P12 bite on ordinary repositories, not just huge ones (an installed but unignored `node_modules` is the 50k-file case).
- The hand-off should be written into WP4's brief with a measured number (M9), not left as a concern in the report.

**Concern 5: submodule gaps.**

- **Accepted as recorded:**
  - untracked files inside a submodule are not listed (`--recurse-submodules` works only with `--cached`);
  - there is no live refresh when a submodule changes.
- **Harmless:** an uninitialised submodule's gitlink entry is removed by `isSourceFile`.
- **Not recorded and should be:**
  - the root-only `.gitmodules` check (M2);
  - nested non-submodule repositories (I2), which P07 names explicitly.

**Concern 6 (report concern 4): F04 drops non-UTF-8 names silently.** This is Minor (M3). The case is Linux-only, and the matrix's "with a note" is unmet. Either add a count to the notice or write a Ruling accepting silence.

## Wording for David's sign-off (unchanged from the report)

- Cap note: "Showing the first {n} files in this folder." (see M6 for the entry-limit case).
- Git missing: the existing NO_GIT_MESSAGE, "Lumopolis needs git to open a repository, and git was not found on this computer.", shown under "Lumopolis could not map this project."
