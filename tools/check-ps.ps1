<#
.SYNOPSIS
  PowerShell checks for the generated scripts (runs on Linux or Windows PowerShell 7).
  1. Generates three option sets with tools/gen-sets.js
  2. Parses every script and runs PSScriptAnalyzer (Error + Warning must be zero)
  3. Runs 08, 09 and 09b through the harness: dry run, rehearsal and live pass with fake AD/Windows commands
  4. Undo check: undoes live runs of 05, 07 and 09b from their manifests
#>
#Requires -Version 7.0
[CmdletBinding()]
param([string]$OutDir = (Join-Path ([IO.Path]::GetTempPath()) 'adgen-ps-check'))
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (Test-Path $OutDir) { Remove-Item $OutDir -Recurse -Force }
$null = New-Item -ItemType Directory -Path $OutDir
& node (Join-Path $root 'tools/gen-sets.js') $OutDir
if ($LASTEXITCODE) { throw 'gen-sets.js failed' }
if (-not (Get-Module -ListAvailable PSScriptAnalyzer)) { throw 'PSScriptAnalyzer is not installed: Install-Module PSScriptAnalyzer -Scope CurrentUser' }
$fail = 0
foreach ($set in Get-ChildItem $OutDir -Directory) {
  $files = @(Get-ChildItem $set.FullName -Recurse -Filter *.ps1)
  $parse = 0
  foreach ($f in $files) {
    $t = $null; $e = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$t, [ref]$e)
    foreach ($x in @($e)) { $parse++; Write-Host "  PARSE $($f.Name):$($x.Extent.StartLineNumber) $($x.Message)" }
  }
  $found = @(Invoke-ScriptAnalyzer -Path $set.FullName -Recurse -Severity Error, Warning)
  foreach ($x in $found) { Write-Host "  ANALYZER $($x.ScriptName):$($x.Line) $($x.RuleName) $($x.Message)" }
  Write-Host "$($set.Name): $($files.Count) scripts, $parse parse errors, $($found.Count) analyzer findings"
  if ($parse -or $found.Count) { $fail++ }
  foreach ($s in '08-Join-Client', '09-Entra-Sync-Prep', '09b-Match-Cloud-Users') {
    if (-not (Test-Path (Join-Path $set.FullName "$s.ps1"))) { continue }
    $out = & pwsh -NoProfile -File (Join-Path $root 'tools/harness.ps1') -Dir $set.FullName -Only $s -Live 2>&1 | Out-String
    $line = ($out -split "`n" | Where-Object { $_ -match '\.ps1' } | Select-Object -First 1)
    Write-Host "  harness $line"
    # Expected: dry run Completed with a plan ID, -Execute without the ID refused (NeedsPlanId), same plan ID on rehearsal, live Completed
    if ($LASTEXITCODE -or $line -notmatch '\.ps1\s+Completed\s+([0-9A-F]{8})\b.*NeedsPlanId\s+\1\s+Completed') { $fail++; Write-Host $out }
  }
}
$undo = & pwsh -NoProfile -Command "& '$(Join-Path $root 'tools/undo-check.ps1')' -Dir '$(Join-Path $OutDir 'setA')' -Scripts 05-Users,07-GPOs,09b-Match-Cloud-Users" 2>&1 | Out-String
Write-Host ($undo.Trim() -split "`n" | Select-Object -Last 4 | Out-String)
$undoRuns = @([regex]::Matches($undo, 'undo live: Completed')).Count
if ($LASTEXITCODE -or $undoRuns -lt 3 -or $undo -match 'Failed') { $fail++; Write-Host $undo }
if ($fail) { throw "$fail PowerShell check(s) failed" }
Write-Host 'All PowerShell checks passed'
