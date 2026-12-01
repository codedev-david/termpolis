# viewer report

Status: DONE. Branch t21/viewer, one commit on top of 23977fb8. Not pushed.

Change
- vite.world.config.ts: three single-entry passes (default = viewer, --mode validate, --mode export). A lone entry cannot be split, so any future shared module stays inlined. privateValidateCopy plugin deleted. Formats, file names, es2020 and the export pass are unchanged. Header comment updated.
- emptyOutDir: only the default (viewer) pass empties dist-world, so it must run first; validate and export pass emptyOutDir false.
- package.json build:world-viewer: viewer, then validate, then export, then checkWorldExportBundle, then checkWorldStandalone.
- scripts/checkWorldStandalone.cjs (new): fails on any .js/.mjs in dist-world (any depth) other than the three bundles, a missing bundle, or in world-viewer.js / world-validate.js a line-start import or export-from, or an import( call. Line-start match because minified prose like "imports code" appears inside strings.
- tests/scripts/checkWorldStandalone.test.ts (new), 10 cases.

Proof
- Build: dist-world holds only world-export.js, world-validate.js, world-viewer.js; grep ^import is 0 in both ESM files; both check scripts pass.
- vitest: checkWorldStandalone, checkWorldExportBundle, worldExportOrtPlugin = 28 passed.
- Playwright e2e/world-engine.spec.ts on the laptop: 8 passed (including :61). Electron launched fine.
- Note: tsc -p tsconfig.node.json --noEmit shows TS6307 errors in src/renderer/src/lib files; unrelated to this change (not in files I touched).
