# The relay specs' Claude for the background handoff fork on Windows (1.64.1). The app runs that fork through Windows
# PowerShell, which refuses a .cmd shim for it (an untrusted prompt never goes through cmd.exe), so this script comes
# first on the app's PATH, ahead of ../claude.cmd. It is the same mock; the panes still start ../claude.cmd.
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot '..\..\mocks\mock-claude.cjs') @args
exit $LASTEXITCODE
