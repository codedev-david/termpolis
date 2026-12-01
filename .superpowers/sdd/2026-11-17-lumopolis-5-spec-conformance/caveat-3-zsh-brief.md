# Caveat 3 addendum: zsh and fish get shell integration, including `lumopolis`

David, 2026-11-20, verbatim: "and lets fix the zsh thing as well". zsh is the macOS default, so a Mac user typing `lumopolis` today gets "command not found". Fish has the same gap, so fix it the same way.

## Today
- src/main/shellIntegration.ts (around line 228) leaves zsh and fish out on purpose. The comment's reason is that integrating them needs real files "in the user's world".
- That objection does not hold for files Termpolis owns: PowerShell and cmd already get integration files written under userData (terminalManager `integrationScriptState`, `needsScriptFile`).
- terminalManager.getShellArgs gives zsh `--login`.

## Requirements
1. **zsh** uses the ZDOTDIR pattern that VS Code, kitty and Ghostty use.
   - Point ZDOTDIR at a Termpolis-owned directory under userData. Write it the same way as the existing integration files.
   - It holds `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin`.
   - Each file sources the user's own matching file from their original ZDOTDIR, or `$HOME` when they had none. Pass the original through a Termpolis env var so a user ZDOTDIR is honoured.
   - Restore ZDOTDIR to the user's value before the user's `.zshrc` runs, so their config and any later `exec zsh` behave exactly as before.
   - The user's files run first, in the normal zsh order. Ours adds:
     - a `precmd` hook that emits OSC 7, with the same format bash uses;
     - the `lumopolis` function, with the same behaviour and the same OSC as the bash one: validation message, path resolution, `-h`.
   - Use `add-zsh-hook` (or append to `precmd_functions`) so oh-my-zsh, powerlevel10k and starship hooks keep working.
   - Never overwrite a user's precmd.
2. **fish** gets the same two things: a `fish_prompt` event or `--on-variable PWD` OSC 7 emitter, and a `lumopolis` function.
   - Load them via `--init-command 'source <termpolis file>'` in getShellArgs, or via an XDG_DATA_DIRS vendor_conf.d dir that Termpolis owns.
   - Pick one and state why.
3. **Off switch.** Integration-disabled (`integrationDisabled`) turns both off exactly as it does for the other shells.
   - When the integration file cannot be written (a read-only userData), the shell starts normally with no integration and no error. The same fallback as today.
4. **Remove the "deliberately absent" comment** and update docs/help that say zsh or fish lack the command, including the C3 report concern.
5. **Same security posture as bash.** Main accepts the OSC only from Termpolis's own pty, with the same per-run check value handling. Nothing in the zsh or fish files starts a network call or a process beyond builtins: no `curl`, `ps` or `pgrep`.

## Tests (TDD)
- Generated zsh files source the user's files in order, honour a pre-set user ZDOTDIR, restore ZDOTDIR, use add-zsh-hook, and emit the exact OSC 7 and lumopolis sequences (string assertions).
- The same for the fish file.
- getShellArgs and env for zsh and fish carry the integration. Disabled means none. A write failure means a plain shell.
- If zsh or fish is on PATH (Linux/mac CI; skip on Windows when absent), spawn a real `zsh -i` or `fish -i` with the generated files and assert that the OSC 7 and the lumopolis OSC appear in the output after `cd /tmp` and `lumopolis`. Guard it with an availability check, never a silent false green: log the skip reason.
- Coverage gates as in the main brief.

## Done means
The same as caveat-3-brief.md. CI is green on all platforms.
