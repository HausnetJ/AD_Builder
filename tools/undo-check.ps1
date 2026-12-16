param([string]$Dir, [string[]]$Scripts = @('05-Users', '07-GPOs'))
$ErrorActionPreference = 'Stop'
$src = Get-Content -Raw (Join-Path $PSScriptRoot 'harness.ps1')
$fnText = ($src -split '\$scripts = Get-ChildItem')[0] -replace 'param\(\[Parameter\(Mandatory\)\]\[string\]\$Dir, \[string\[\]\]\$Only, \[switch\]\$Live\)', ''
. ([scriptblock]::Create($fnText))
$log = Join-Path ([IO.Path]::GetTempPath()) 'undo-check'
Remove-Item -Recurse -Force $log -ErrorAction SilentlyContinue
$env:COMPUTERNAME = 'SRV01'; $global:FakeOusExist = $true; $global:FakeGroupsExist = $true; $global:FakeUncExists = $true; $global:FakeStandalone = $false
foreach ($name in $Scripts) {
  if (-not (Test-Path (Join-Path $Dir "$name.ps1"))) { continue }
  $global:FakeUsersExist = $name -like '09b-*'
  $file = Join-Path $Dir "$name.ps1"
  Install-Stubs $file 'Server'
  $null = & $file -LogDir $log 6>&1
  $sum = Get-ChildItem $log -Filter "$name-*.summary.json" | Sort-Object LastWriteTime | Select-Object -Last 1 | Get-Content -Raw | ConvertFrom-Json
  $null = & $file -LogDir $log -Execute -PlanId $sum.PlanId 6>&1
}
$undo = Join-Path $Dir '99-Undo.ps1'
Install-Stubs $undo 'Server'
foreach ($m in Get-ChildItem $log -Filter '*.manifest.json') {
  $null = & $undo -ManifestPath $m.FullName -LogDir $log 6>&1 | Out-String
  $sum = Get-ChildItem $log -Filter '99-Undo-*.summary.json' | Sort-Object LastWriteTime | Select-Object -Last 1 | Get-Content -Raw | ConvertFrom-Json
  $entries = @((Get-Content -Raw $m.FullName | ConvertFrom-Json)).Count
  "{0}: {1} entries -> undo dry run {2}, plan {3} ({4} steps)" -f $m.Name, $entries, $sum.Status, $sum.PlanId, $sum.Planned
  $null = & $undo -ManifestPath $m.FullName -LogDir $log -Execute -PlanId $sum.PlanId 6>&1
  $sum2 = Get-ChildItem $log -Filter '99-Undo-*.summary.json' | Sort-Object LastWriteTime | Select-Object -Last 1 | Get-Content -Raw | ConvertFrom-Json
  "    undo live: {0}, done {1}, warnings {2}" -f $sum2.Status, $sum2.Done, $sum2.Warnings
}
