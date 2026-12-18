<#
.SYNOPSIS
  Signs every native Windows binary under a directory tree, so no per-file list has to be kept by hand.

.DESCRIPTION
  release.yml used to sign each native file with its own eSigner step. That list went stale the moment a new
  package shipped a binary (onnxruntime-node and node-llama-cpp landed with about twenty of them, none in the
  list). This script finds them instead:

    1. Walks -Root for every .node, .dll and .exe file.
    2. Leaves alone a file whose Authenticode status is already Valid. That is the third-party binaries that
       arrive signed (Microsoft's onnxruntime and conpty), and a file this script signed on an earlier run.
       It saves eSigner signatures and makes the step safe to run twice.
    3. Copies each of the others into -StageDir as "<NNN>-<name>", adding ".dll" to a .node file, because SSL.com's
       CodeSignTool picks the signer by file extension and refuses ".node". A .node addon is an ordinary PE DLL and
       its signature is embedded in the file, so the signed copy goes back over the original unchanged otherwise.
    4. Signs each staged copy with CodeSignTool (the copy the sslcom/esigner-codesign action installed earlier in
       the job, found through CODE_SIGN_TOOL_PATH), once more after a pause when the first try fails.
    5. Copies every signed file back over its original.

  It exits 1 when any file could not be signed (it still signs and copies back the rest), or when -Root holds no
  native file at all. The workflow marks the step continue-on-error and the verify step after it names every
  failure; this script is not the authority on whether the tree is signed, scripts/verify-windows-signature.ps1 is.

  Compatible with Windows PowerShell 5.1 (the tests run it there) and PowerShell 7 (CI runs it there).

.PARAMETER Root
  Directory to walk. The workflow passes win-unpacked/resources: app.asar.unpacked and extraResources. The
  Electron runtime files at the top of win-unpacked and Termpolis.exe are signed or verified by their own steps.

.PARAMETER StageDir
  Scratch directory for the staged copies. Emptied first.

.PARAMETER CodeSignToolDir
  The CodeSignTool folder (holds jdk-*/ and jar/). Defaults to $env:CODE_SIGN_TOOL_PATH.

.PARAMETER RetryDelaySeconds
  Pause before the second try of a file that failed.

.PARAMETER PlanPath
  Writes what was found, and what was done with each file, as JSON.

.PARAMETER ListOnly
  Finds and classifies the files, writes the plan, and stops: nothing is staged or signed.

.PARAMETER SignerScript
  Test hook: a script called as "& script -InputFile <staged file>" in place of CodeSignTool. It counts as signed
  when its output holds "Code signed successfully".
#>
param(
  [Parameter(Mandatory = $true)][string]$Root,
  [string]$StageDir = 'signing-stage',
  [string]$CodeSignToolDir = $env:CODE_SIGN_TOOL_PATH,
  [int]$RetryDelaySeconds = 10,
  [string]$PlanPath,
  [switch]$ListOnly,
  [string]$SignerScript
)

$ErrorActionPreference = 'Continue'

# Get-AuthenticodeSignature lives in Microsoft.PowerShell.Security. PowerShell 7 can fail to autoload it when
# PSModulePath still carries Windows PowerShell's folders, so import it from $PSHOME as verify-windows-signature.ps1 does.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security') -ErrorAction SilentlyContinue

if (-not (Test-Path -LiteralPath $Root -PathType Container)) {
  Write-Host "::error::$Root does not exist, so the packaging layout changed."
  exit 1
}
# Get-Item, not Resolve-Path: it expands an 8.3 short path (C:\Users\RUNNER~1) the way the children's FullName does, so the
# relative names below are cut at the right place.
$rootFull = (Get-Item -LiteralPath $Root).FullName.TrimEnd('\', '/')

$natives = @(Get-ChildItem -LiteralPath $rootFull -Recurse -File |
  Where-Object { $_.Extension -in '.node', '.dll', '.exe' } |
  Sort-Object FullName)
if ($natives.Count -eq 0) {
  Write-Host "::error::No .node, .dll or .exe file under $Root, so the packaging layout changed."
  exit 1
}

$plan = @()
$i = 0
foreach ($f in $natives) {
  $i++
  $sig = Get-AuthenticodeSignature -LiteralPath $f.FullName
  $signer = ''
  if ($sig.SignerCertificate) { $signer = $sig.SignerCertificate.Subject }
  $action = 'sign'
  if ("$($sig.Status)" -eq 'Valid') { $action = 'skip' }
  $stageName = ('{0:D3}-{1}' -f $i, $f.Name)
  if ($f.Extension -eq '.node') { $stageName = "$stageName.dll" }
  $plan += [pscustomobject]@{
    path   = $f.FullName
    rel    = $f.FullName.Substring($rootFull.Length).TrimStart('\', '/')
    status = "$($sig.Status)"
    signer = $signer
    action = $action
    stage  = $stageName
    result = ''
  }
}

function Save-Plan {
  if ($PlanPath) {
    ConvertTo-Json -InputObject @($plan) -Depth 4 | Set-Content -LiteralPath $PlanPath -Encoding UTF8
  }
}

$toSign = @($plan | Where-Object { $_.action -eq 'sign' })
Write-Host "Found $($plan.Count) native files under ${Root}: $($toSign.Count) to sign, $($plan.Count - $toSign.Count) already validly signed."
foreach ($p in $plan) {
  if ($p.action -eq 'skip') { Write-Host "  skip  $($p.rel)  (already signed: $($p.signer))" }
  else { Write-Host "  sign  $($p.rel)  ($($p.status))" }
}

if ($ListOnly) { Save-Plan; exit 0 }
if ($toSign.Count -eq 0) { Save-Plan; Write-Host 'Nothing to sign.'; exit 0 }

# Work out how to sign before staging anything, so a missing tool fails at once and clearly.
$java = $null
$jar = $null
if (-not $SignerScript) {
  if (-not $CodeSignToolDir -or -not (Test-Path -LiteralPath $CodeSignToolDir -PathType Container)) {
    Write-Host '::error::CodeSignTool is not installed (CODE_SIGN_TOOL_PATH is unset or missing). The "Sign inner Termpolis.exe" step installs it, so it has to run first.'
    exit 1
  }
  $jdk = Get-ChildItem -LiteralPath $CodeSignToolDir -Directory -Filter 'jdk*' | Select-Object -First 1
  $jarFile = Get-ChildItem -LiteralPath (Join-Path $CodeSignToolDir 'jar') -Filter 'code_sign_tool-*.jar' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($jdk) { $java = Join-Path $jdk.FullName 'bin\java.exe' }
  if ($jarFile) { $jar = $jarFile.FullName }
  if (-not $java -or -not (Test-Path -LiteralPath $java) -or -not $jar) {
    Write-Host "::error::CodeSignTool under $CodeSignToolDir has no bundled JDK or jar, so its layout changed."
    exit 1
  }
  foreach ($v in 'SSL_COM_USERNAME', 'SSL_COM_PASSWORD', 'SSL_COM_CREDENTIAL_ID', 'SSL_COM_TOTP_SECRET') {
    if (-not [Environment]::GetEnvironmentVariable($v)) {
      Write-Host "::error::$v is not set for this step."
      exit 1
    }
  }
}

function Invoke-Signer([string]$file) {
  if ($SignerScript) {
    $out = & $SignerScript -InputFile $file 2>&1 | Out-String
  } else {
    # Straight to java rather than through CodeSignTool.bat, so cmd never re-parses the credentials.
    $javaArgs = @(
      '-Xmx1024M', '-jar', $jar, 'sign',
      "-username=$($env:SSL_COM_USERNAME)",
      "-password=$($env:SSL_COM_PASSWORD)",
      "-credential_id=$($env:SSL_COM_CREDENTIAL_ID)",
      "-totp_secret=$($env:SSL_COM_TOTP_SECRET)",
      "-input_file_path=$file",
      '-override=true',
      '-malware_block=false'
    )
    Push-Location -LiteralPath $CodeSignToolDir
    try { $out = '' | & $java @javaArgs 2>&1 | Out-String } finally { Pop-Location }
  }
  if ($out -match 'Code signed successfully') { return $true }
  # Never the command line, only what the tool said about itself (the runner masks the secrets in it anyway).
  Write-Host ($out.Trim())
  return $false
}

if (Test-Path -LiteralPath $StageDir) { Remove-Item -LiteralPath $StageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null
$stageFull = (Resolve-Path -LiteralPath $StageDir).Path

foreach ($p in $toSign) {
  $staged = Join-Path $stageFull $p.stage
  Copy-Item -LiteralPath $p.path -Destination $staged -Force
  $ok = Invoke-Signer $staged
  if (-not $ok) {
    Write-Host "Signing $($p.rel) failed, trying once more in $RetryDelaySeconds s."
    Start-Sleep -Seconds $RetryDelaySeconds
    $ok = Invoke-Signer $staged
  }
  if ($ok) {
    Copy-Item -LiteralPath $staged -Destination $p.path -Force
    $p.result = 'signed'
    Write-Host "signed  $($p.rel)"
  } else {
    $p.result = 'failed'
    Write-Host "::error::Could not sign $($p.rel)."
  }
}

Save-Plan
$failed = @($toSign | Where-Object { $_.result -ne 'signed' })
if ($failed.Count -gt 0) {
  Write-Host "::error::$($failed.Count) of $($toSign.Count) native files could not be signed."
  exit 1
}
Write-Host "Signed $($toSign.Count) native files."
exit 0
