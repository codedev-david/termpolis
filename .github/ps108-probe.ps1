# PS108 diag (wip/ps108-diag only, never lands): one machine-state line for the at-event probe in primerPointerShell.test.ts.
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
Write-Output (Get-Machine)
