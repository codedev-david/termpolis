# Fail the release when a Windows binary we are about to ship is unsigned.
#
# An unsigned Termpolis.exe is not a cosmetic downgrade. Defender's cloud ML
# calls it Trojan:Win32/Cinjo.O!cl and quarantines it, along with the Start
# menu and desktop shortcuts, the moment it is installed. v1.49.1 went out that
# way on 2026-10-01: the app vanished mid-update and its shortcut answered
# "The parameter is incorrect".
#
# This reads the signature on the file itself instead of trusting the eSigner
# action's outcome, which is only a string match over CodeSignTool's console
# output.
#
# Usage (release.yml, after each eSigner step):
#   pwsh -File scripts/verify-windows-signature.ps1 -Path <file> -Label <name> [-EnforcePublisher]
#
# -EnforcePublisher also fails the file unless its signer's CN is one of
# package.json build.win.signtoolOptions.publisherName. That is the list the
# updater's app-update.yml carries (scripts/writeAppUpdateYml.cjs), so a build
# signed by anyone else would pass here and then be refused by every installed
# client's update check. -PackageJson points at another package.json (tests).
#
# -AllowValidThirdParty is for the bundled native files only (never Termpolis.exe or
# the installer). With -EnforcePublisher it lets a file through whose signer is not
# listed, as long as the runner reports the signature Valid: onnxruntime and node-pty
# ship Microsoft-signed DLLs, and re-signing them would only spend eSigner signatures.
# A file signed by anyone else, but not Valid (altered, untrusted chain), still fails.
#
# Exit 1 when the file carries no usable signature (unsigned, altered after
# signing, not a signable file). Any other non-Valid status is a warning: the
# signature is there, and only this runner's trust store can't vouch for it.

param(
    [Parameter(Mandatory = $true)][string]$Path,
    [string]$Label = '',
    [switch]$EnforcePublisher,
    [string]$PackageJson = '',
    [switch]$AllowValidThirdParty
)

$ErrorActionPreference = 'Stop'
if (-not $Label) { $Label = Split-Path -Leaf $Path }

if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    Write-Host "::error::$Label not found at $Path, so there is nothing to verify."
    exit 1
}

# Load the cmdlet from this PowerShell's own copy of the module. Windows
# PowerShell started by a process that itself runs under PowerShell 7 (vitest
# on the CI runner) inherits 7's PSModulePath, and autoloading then fails with
# "the module could not be loaded".
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security')

$sig = Get-AuthenticodeSignature -LiteralPath $Path
$status = [string]$sig.Status
$fatal = @('NotSigned', 'HashMismatch', 'NotSupportedFileFormat')

if (($fatal -contains $status) -or ($null -eq $sig.SignerCertificate)) {
    Write-Host "::error::$Label is NOT signed (Authenticode status: $status). Shipping it would get Termpolis.exe quarantined by Defender, so this build stops here and the release stays an unpublished draft. The eSigner step above has the cause. Once it is fixed, resume with: gh run rerun <run-id> --failed"
    exit 1
}

$signer = $sig.SignerCertificate.Subject
if ($status -ne 'Valid') {
    Write-Host "::warning::$Label is signed by $signer, but this runner reports '$status': $($sig.StatusMessage)"
} else {
    Write-Host "$Label is signed by $signer."
}

if ($EnforcePublisher) {
    # $PSScriptRoot is empty in a parameter default on Windows PowerShell 5.1, so the default is set here.
    if (-not $PackageJson) { $PackageJson = Join-Path (Split-Path -Parent $PSCommandPath) '..\package.json' }
    $pkg = Get-Content -LiteralPath $PackageJson -Raw | ConvertFrom-Json
    $allowed = @($pkg.build.win.signtoolOptions.publisherName | Where-Object { $_ })
    if ($allowed.Count -eq 0) {
        Write-Host "::error::-EnforcePublisher needs build.win.signtoolOptions.publisherName in $PackageJson, and it has none."
        exit 1
    }
    # The CN of the subject: a plain value, or a quoted one when it holds a comma.
    $cn = $null
    if ($signer -match '(?:^|,\s*)CN=(?:"((?:[^"]|"")*)"|([^,]*))') {
        $cn = if ($null -ne $Matches[1] -and $Matches[1] -ne '') { $Matches[1] -replace '""', '"' } else { $Matches[2] }
    }
    $listed = ($null -ne $cn) -and ($allowed -contains $cn.Trim())
    if ((-not $listed) -and $AllowValidThirdParty -and ($status -eq 'Valid')) {
        Write-Host "Signer '$signer' is not a Termpolis publisher, but its signature is Valid and this file is third-party, so it is accepted."
    } elseif (-not $listed) {
        Write-Host "::error::$Label is signed by '$signer', whose CN is not one of the publisherName entries in package.json ($($allowed -join ', ')). Every installed Termpolis would refuse an update signed by it."
        exit 1
    } else {
        Write-Host "Signer CN '$cn' is a listed publisher."
    }
}

if ($null -eq $sig.TimeStamperCertificate) {
    Write-Host "::warning::$Label has no timestamp, so its signature stops validating when the certificate expires."
} else {
    Write-Host "Timestamped by $($sig.TimeStamperCertificate.Subject)."
}
exit 0
