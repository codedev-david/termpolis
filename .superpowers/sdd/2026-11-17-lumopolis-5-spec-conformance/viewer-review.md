### Spec Compliance
- Spec compliant. Verified: three single-entry passes (vite.world.config.ts esmPass/exportPass), privateValidateCopy plugin deleted, only the viewer pass has emptyOutDir true and runs first in build:world-viewer (package.json), formats/names/es2020 unchanged, export pass untouched, header comment updated, guard added (scripts/checkWorldStandalone.cjs) with a unit test under tests/scripts (matches checkWorldExportBundle.test.ts pattern).
- Ran `npm run build:world-viewer` once: dist-world holds exactly world-export.js, world-validate.js, world-viewer.js; `^import` count 0 in both ESM files; both check scripts pass. e2e spec still calls `npm run build:world-viewer`; CI workflows and packagingWorldBuild.test only call the npm script, so no other caller depends on the old two-pass shape. Guard uses path.join/readdir, separator safe.

### Strengths
- Fix is structural (a lone entry cannot be chunked), not a safeColor patch. Guard also catches stray .js at any depth and export-from, and the line-start rule avoids prose false positives. Tests cover chunk, import forms, missing files and main().

### Issues
#### Critical
None.
#### Important
None.
#### Minor
- scripts/checkWorldStandalone.cjs:58 `\bimport\s*\(` is unanchored, so a future dependency string like "import (" in minified text could false-fail the build; the failure is loud and fixable, so only noted.
- The validate/export passes assume the viewer pass ran first (emptyOutDir); running them alone leaves stale files, which the new guard would catch only if run. Documented in the header; acceptable.
- Test uses a hand-written ALLOWED import but never asserts it against the config; low value to add.

### Assessment
**Task quality:** Approved
**Reasoning:** Minimal, correct, verified by an actual build; constraints on bundle set, ESM standalone and export IIFE checks all hold.
