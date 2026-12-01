# Caveat 5: Lumopolis proven on macOS and Linux, with pictures to inspect

There is no Mac or Linux machine here. CI has macos-latest and ubuntu runners (the unit job already runs on macOS).

## Requirements
1. **A CI job (in the existing Tests workflow, or a new workflow triggered on push to main)** that builds the app and runs the Lumopolis e2e (e2e/world*.spec.ts) on macos-latest and ubuntu-latest.
   - Ubuntu needs xvfb (`xvfb-run -a`) and possibly `--no-sandbox` handling that already exists for Linux e2e. Look at how existing e2e jobs run on Linux, if any. ⛔ Never set no-sandbox from JS (project rule); use the existing launch path.
   - WebGL on headless CI may fall back to SwiftShader or the 2D list. Record which one ran, and assert that the pane works either way.
2. **Screenshots and a short video as artifacts.** The world spec saves screenshots at key moments: opened, district zoom, building card, line card, floors, tour, design world, and the 2D fallback if used. Upload them with `actions/upload-artifact` (keep 14 days), named per OS.
3. **The job is blocking** once green twice in a row. Start it as `continue-on-error: true`, verify two green runs, then make it blocking in a follow-up commit (same session).
4. **Platform checks inside the spec:**
   - path separators in card text and ids (no backslashes on mac/Linux)
   - case-sensitive file names (two files differing only in case on Linux)
   - a project under a path with spaces
   - the `lumopolis` shell command (caveat 3) in bash/zsh on mac and Linux
5. After the green runs, download the artifacts with `gh run download` into the SDD workspace folder `ci-shots/`. Write a short visual check: what each picture shows, and anything wrong (layout, fonts, missing labels, black canvas).

## Done means
- Both OS jobs are green and blocking.
- The artifacts are downloaded and checked, with findings written to caveat-5-report.md.
- Any platform bug found is fixed with a test.
- Commits staged by explicit path, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- The installer-update and endpointActivityGuard gates are untouched.
