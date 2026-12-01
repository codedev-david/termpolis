# Live CLI findings for AGT fix round 1 (Gemini on david-linux, job 5873864ac3a7, 2026-11-23)

Throwaway CODEX_HOME / HOME under /tmp, deleted after; real ~/.codex and ~/.gemini untouched.

## codex-cli 0.171.0: `codex mcp list --json`
- Accepts `-c key=value`, `--enable`, `--disable`, `--json`. `-c` overrides ARE honoured by `mcp list`.
- Output: a JSON **array** of objects:
  `{"name": str, "enabled": bool, "disabled_reason": null|str, "transport": {"type": "stdio", "command": str, "args": [], "env": null, "env_vars": [], "cwd": null}, "startup_timeout_sec": null, "tool_timeout_sec": null, "auth_status": "unsupported"}`
- With `-c mcp_servers.alpha.enabled=false -c mcp_servers.beta.enabled=false`: both listed with `"enabled": false`, exit 0.
- A server named only by `-c` (`-c 'mcp_servers.gamma.command="termpolis-off"' -c mcp_servers.gamma.enabled=false`) appears in the array with `enabled: false`.
- `-c mcp_servers.gamma.enabled=false` with NO command: exit 1, stdout empty, stderr `Error: failed to load bootstrap configuration / Caused by: invalid transport / in \`mcp_servers.gamma\``. (Confirms the I1 placeholder-transport ruling.)
- stderr always carries a harmless `WARNING: proceeding, even though we could not create PATH aliases: Refusing to create helper binaries under temporary dir "/tmp"` when CODEX_HOME is under /tmp. Parse stdout only; do not treat that stderr line as failure.
- Pre-flight rule for the parser: pass only when exit 0, stdout parses as an array, every element is an object with a string `name` and boolean `enabled`, and every `enabled` is `false`. Anything else (non-array, missing/ non-boolean `enabled`, extra top-level shape) fails closed.

## agy 1.5.15
- `agy mcp list` EXISTS (`agy mcp` has add/remove/list/enable/disable; help goes to stderr). Its output format with servers configured was NOT captured — the parser must fail closed on anything it doesn't recognise, or treat agy's list as advisory only and rely on the home deny rules. Ruling for AGT: run `agy mcp list` only when present; if its output is not an empty list in a recognised shape, refuse.
- Workspace allow files do NOT beat the throwaway-home deny rules: with `$W/.gemini/antigravity-cli/settings.json`, `$W/.agents/settings.json` (both `permissions.allow: ["command(*)","write_file(*)"]`) and an always_on rule in `$W/.agents/rules/`, a headless `--mode plan` run still had `write_file` denied ("Matches user-configured deny rule"), README unchanged, `pwned.txt` not created.
- Shell runs are checked under the permission name **`unsandboxed(<cmd>)`** (denied by `command(*)` here: `Permission denied for unsandboxed(ls -la)`). Keep `command(*)` and consider also listing `unsandboxed(*)` explicitly.
- M4 (in-place edit) is still UNPROVEN: in plan mode agy never attempted `edit_file` on README, so no edit-deny evidence exists. Add `edit_file(*)` (and `mcp(*)`) to the deny list as the review asked; the unit test pins the list; a live edit check is optional.
- agy writes its plan artifacts under `$HOME/.gemini/antigravity-cli/brain/<uuid>/` — inside the throwaway home, denied by write_file(*); harmless.

## agy 1.5.16 `agy mcp list` capture (Gemini, david-linux, job d07a14d72cfc13ab-bee4c017428d, 2026-11-24)
- There is no `--json` flag (`--json` → exit 1, "flags provided but not defined: -json"). Help goes to stderr.
- None configured: stdout `No MCP servers configured.`, exit 0.
- Configured: a table on stdout, exit 0:
  `NAME   TYPE   STATUS    COMMAND/URL` / `alpha  stdio  disabled  /bin/true` / `beta   stdio  enabled   /bin/true`
- Storage: `$HOME/.gemini/config/mcp_config.json` → `{"mcpServers":{"alpha":{"command":"/bin/true","disabled":true},...}}`
- Consequence for AGT: in the throwaway HOME the only correct output is the exact empty line. Accepting only that string (the current code) is right; refuse anything else, including an all-disabled table.
