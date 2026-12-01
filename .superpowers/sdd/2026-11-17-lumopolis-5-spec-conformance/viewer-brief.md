# VIEWER: world-viewer.js must stand alone again (main regression from batch 2)

## Symptom
On main 23977fb8, CI e2e `e2e/world-engine.spec.ts:61` "draws the world on a canvas that fills its container" fails on all 3 OSes with "world-viewer.js must be standalone (no import statements)". The whole serial file is skipped behind it. It passed at 0abe6cab.

## Cause (controller found it)
- ee1148a8 added `src/shared/world/safeColor.ts`, which is imported by both `src/shared/world/validate.ts` and `src/renderer/src/world/engine/cards.ts`.
- `vite.world.config.ts` builds two lib entries in one pass: world-viewer (engine/index.ts) and world-validate (validate.ts). Its `privateValidateCopy` plugin gives the viewer a private copy of validate.ts only. The copy's own `./safeColor` import resolves to the real module, which both entries share, so Rollup splits it into `dist-world/safeColor-<hash>.js`.
- The viewer bundle now starts with `import { s as Yf, i as iu } from "./safeColor-DxMXfLIl.js";`.
- Reproduce on the laptop: `node node_modules/vite/bin/vite.js build -c vite.world.config.ts`.

## Wanted
Both world-viewer.js and world-validate.js are single self-contained files, with no chunk files in dist-world. This must hold for ANY future shared module, not only safeColor. Patching safeColor alone would break again on the next shared import.
- Preferred: build each entry in its own vite pass, so Rollup can never share a chunk between them. Delete the private-copy plugin if it is no longer needed.
- Keep the outputs, formats, file names, es2020 target and the export pass exactly as they are.
- If `emptyOutDir` ordering matters (only the first pass may empty dist-world), keep that right and say how.
- Update the build:world-viewer script in package.json, and the config header comment.
- Add a cheap guard that fails the build when dist-world holds any .js other than world-viewer.js, world-validate.js and world-export.js, or when world-viewer.js / world-validate.js has an import statement or an import(). Extend scripts/checkWorldExportBundle.cjs, or add a sibling script.
- A unit test of the guard is welcome if the repo pattern supports it (check tests/ for one covering checkWorldExportBundle).

## Proof
- Run the build and list dist-world. Confirm no `^import` in either file.
- `node node_modules/@playwright/test/cli.js test e2e/world-engine.spec.ts` on the laptop. It launches Electron via the harness. The laptop's Electron is 30.5.1 against a pin of 43; if that alone stops it, say so and rely on the build checks.
- termpolis-web loads world-viewer.js on its own. Do not touch that repo.

## Where
- Worktree `C:\Users\DavidEngelhart\repos\termpolis-agt`, branch t21/viewer at 23977fb8.
- Commit there. Do not push.

## Rules
- Commit messages start with "lumopolis: ", end with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>", use LF line endings, and go through `git commit -F <file>`.
- Stage by explicit path. Never `git add -f`, never git stash, never commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js or .superpowers/.
- Never npm install, never npx; run tools via `node node_modules/...`.
- Do not dispatch subagents.
- This is a monitored laptop: no process listing, no netstat, no reads of credential stores, and never put words like password, credential, token, secret, oauth or keyring on a command line.

## Report
Write `viewer-report.md` next to this brief. Return only: status, commits, a one-line proof summary.
