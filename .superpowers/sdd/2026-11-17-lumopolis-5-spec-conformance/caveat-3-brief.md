# Caveat 3: Lumopolis is easy to find, and any folder or repo can be mapped from where you are

David, 2026-11-18, verbatim: "where will this sit again within the Termpolis app? it must be easy to find." and "maybe some type of icon like we have in the sidebar like you said but we need to have a way to call it when we are in a directory or repo to have it mapped as well."

## Today
- Lumopolis opens on the active terminal's project. That is the git root of the terminal's folder, or the folder itself (WorldView.tsx header). The folder comes from shell integration (src/main/shellIntegration.ts, OSC 7 / OSC 9;9).
- Ways in today:
  - an unlabelled globe icon in the sidebar's icon row (Sidebar.tsx:201-207, testid `sidebar-open-world`, dispatches `termpolis:openWorld`)
  - Ctrl+Shift+R
  - Command Palette "Open Lumopolis" (CommandPalette.tsx:41)
  - one line in the StatusBar help
- The home (WorldHome) can open any folder or git URL.

## Requirements: all real, polished in-app UI (David's rule: never "a terminal opens, type a command" as the only path)
1. **A labelled sidebar entry.** Add a clearly visible "Lumopolis" row or button in the sidebar body: the globe icon plus the word, with a small "New" badge until it has been opened once.
   - Keep the existing icon too.
   - It opens on the active terminal's folder, exactly like the icon.
   - Persist "opened once" in the app's existing settings store, not localStorage, if one exists for UI flags.
2. **A globe button on every terminal pane's header or title bar.**
   - It maps that terminal's current folder (the shell-integration cwd, which follows `cd`).
   - Tooltip: `Map <folder name> in Lumopolis`.
   - When Lumopolis is already showing that folder, the button brings it forward.
   - Clicking it opens Lumopolis on that terminal's folder even if another terminal is active. Pass the folder explicitly, for example via the `termpolis:openWorld` event detail, or whatever useOpenWorld needs. Do not fake it by changing the active terminal.
3. **The `lumopolis` command inside every Termpolis terminal.**
   - Through the existing shell integration, inject a shell function or alias named `lumopolis` for every shell Termpolis integrates: bash, zsh, fish, PowerShell, and cmd via doskey if the integration covers cmd.
   - `lumopolis` maps the current folder. `lumopolis <path>` maps that folder, resolved against the cwd.
   - It works by printing a private OSC sequence that the main process recognises. It must not need a CLI on PATH or a network call.
   - The main side:
     - accepts the sequence only from Termpolis's own pty output
     - resolves and validates that the path exists and is a directory
     - never treats it as an instruction to run anything
     - opens the World pane on it
   - Strip the sequence from the visible output.
   - Unknown or invalid paths print one short readable line in the terminal, for example `lumopolis: no such folder: <path>`, through the shell function itself, before emitting anything.
   - Follow the security posture of the existing OSC handling.
   - Document the command in the StatusBar help next to Ctrl+Shift+R.
4. **The file tree context menu.** If Termpolis has a file or folder tree panel, add "Map in Lumopolis" on folders. If it has none, skip this and say so.
5. **A one-time "New in 2.0" hint.** On the first launch after update, show a small dismissible callout pointing at the sidebar entry: "Lumopolis: see any project as a 3D city. Open it here, click the globe on a terminal, or type lumopolis." It never shows again after dismissal or after Lumopolis has been opened once. Persist it as in item 1.
6. Keep `aria-label`s and test ids. The Command Palette entry and Ctrl+Shift+R are unchanged.

## Tests (TDD)
- **Sidebar:** the labelled entry renders, opens Lumopolis, the badge is shown until it is opened once, and the hint shows once and then never.
- **Terminal header button:** it dispatches the open with that terminal's cwd, not the active one's, and the tooltip names the folder.
- **OSC:** parse a valid sequence → open with the resolved folder; strip it from output; reject a missing path, a file, a relative path without cwd and an over-long payload; a malformed sequence is ignored.
- **Shell functions:** the generated integration text for each shell contains the `lumopolis` function, and it emits the exact sequence (snapshot or string assertions).
- **e2e:** extend the world e2e. Type `lumopolis` in a terminal and the World pane opens on that folder. Click a terminal's globe and it opens on that terminal's folder.

## Done means
- Coverage: 100% on Lumopolis files. Every other touched file keeps the repo gates (lines 97 / functions 96 / branches 95 / statements 96) and never goes lower.
- tsc and eslint are clean.
- The world e2e passes locally (tw3.sh / tw4.sh swap; restore before commit).
- The endpointActivityGuard and installer-update CI gates still pass.
- Commits to main named `lumopolis: <plain sentence>`, staged by explicit path, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. `git pull --rebase` if the push is rejected; never force.
- CI is green.
