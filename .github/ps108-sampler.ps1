# PS108 diag sampler (wip/ps108-diag only, never lands; runs on the CI runner only). Started in the background
# before the full unit suite. Every 15 s: times cmd /c exit, a Windows PowerShell Write-Output, and the
# unknown-command spawn :108 makes (each capped at 120 s). Every 60 s: CPU, disk and Defender status.
param([string]$Out = (Join-Path $env:RUNNER_TEMP 'ps108-sampler.log'))
$ErrorActionPreference = 'Continue'
$win = $env:SystemRoot
$ps = Join-Path $win 'System32\WindowsPowerShell\v1.0\powershell.exe'
$cmd = Join-Path $win 'System32\cmd.exe'

function Measure-Spawn([string]$exe, [string]$argline, [string]$stdin) {
  try {
    $psi = [System.Diagnostics.ProcessStartInfo]::new($exe, $argline)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.WorkingDirectory = $env:RUNNER_TEMP
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p = [System.Diagnostics.Process]::Start($psi)
    $null = $p.StandardOutput.ReadToEndAsync()
    $null = $p.StandardError.ReadToEndAsync()
    if ($stdin) { $p.StandardInput.Write($stdin) }
    $p.StandardInput.Close()
    $done = $p.WaitForExit(120000)
    if (-not $done) { try { $p.Kill($true) } catch {} }
    $sw.Stop()
    if ($done) { return [string]$sw.ElapsedMilliseconds }
    return "$($sw.ElapsedMilliseconds)KILLED"
  } catch {
    return "ERR:$($_.Exception.Message -replace '\s+', ' ')"
  }
}

function Get-Machine {
  $now = [DateTime]::UtcNow.ToString('o')
  try {
    $c = Get-Counter -Counter '\Processor(_Total)\% Processor Time', '\PhysicalDisk(_Total)\% Disk Time', '\PhysicalDisk(_Total)\Avg. Disk Queue Length' -SampleInterval 1 -MaxSamples 1 -ErrorAction Stop
    $v = $c.CounterSamples | ForEach-Object { [math]::Round($_.CookedValue, 1) }
    $load = "cpu=$($v[0]) disk=$($v[1]) dq=$($v[2])"
  } catch { $load = "load-err=$($_.Exception.Message -replace '\s+', ' ')" }
  try {
    $m = Get-CimInstance -Namespace 'root/Microsoft/Windows/Defender' -ClassName 'MSFT_MpComputerStatus' -ErrorAction Stop
    $t = { param($d) if ($d) { ([DateTime]$d).ToUniversalTime().ToString('o') } else { '-' } }
    $def = "av=$(& $t $m.AntivirusSignatureLastUpdated) avv=$($m.AntivirusSignatureVersion) as=$(& $t $m.AntispywareSignatureLastUpdated) asv=$($m.AntispywareSignatureVersion) nis=$(& $t $m.NISSignatureLastUpdated) eng=$($m.AMEngineVersion) prod=$($m.AMProductVersion) rtp=$($m.RealTimeProtectionEnabled) svc=$($m.AMServiceEnabled)"
  } catch { $def = "def-err=$($_.Exception.Message -replace '\s+', ' ')" }
  return "PS108M $now $load $def"
}

Add-Content -Path $Out -Value "PS108START $([DateTime]::UtcNow.ToString('o')) pid=$PID ps=$ps"
$nextM = [DateTime]::MinValue
while ($true) {
  $tick = [DateTime]::UtcNow
  $c = Measure-Spawn $cmd '/c exit' $null
  $w = Measure-Spawn $ps '-NoProfile -Command Write-Output 1' $null
  $u = Measure-Spawn $ps '-NoProfile -NonInteractive -Command -' "Termpolis memory: diag`r`n"
  Add-Content -Path $Out -Value "PS108S $($tick.ToString('o')) cmd=$c ps=$w unk=$u"
  if ([DateTime]::UtcNow -ge $nextM) {
    $nextM = [DateTime]::UtcNow.AddSeconds(60)
    Add-Content -Path $Out -Value (Get-Machine)
  }
  $wait = 15 - ([DateTime]::UtcNow - $tick).TotalSeconds
  if ($wait -gt 0) { Start-Sleep -Milliseconds ([int]($wait * 1000)) }
}
