/* PowerShell generators. Each takes the model from buildModel() and returns script text.
 * Code blocks use String.raw so Windows paths and regexes stay literal. */
(function (install) {
  if (typeof module !== 'undefined' && module.exports) module.exports = install;
  else install(self.ADGen);
})(function install(G) {
  'use strict';
  const ps = String.raw;
  const BS = '\\';
  const VERSION = 'v3.0';
  const { intToIp, ipToInt, maskInt, splitList } = G._util;

  // ---------------- PowerShell literal helpers ----------------
  const psq = (s) => "'" + String(s == null ? '' : s).replace(/['\u2018\u2019\u201A\u201B]/g, (m) => m + m) + "'";
  function psv(v) {
    if (v === null || v === undefined) return '$null';
    if (v === true) return '$true';
    if (v === false) return '$false';
    if (typeof v === 'number') return String(v);
    if (Array.isArray(v)) return '@(' + v.map(psv).join(', ') + ')';
    return psq(v);
  }
  const psHash = (o) => '@{ ' + Object.entries(o).map(([k, v]) => k + ' = ' + psv(v)).join('; ') + ' }';
  const psList = (rows) => (rows.length ? '@(\n' + rows.map((r) => '  ' + psHash(r)).join(',\n') + '\n)' : '@()');
  const indent = (text, n) => text.split('\n').map((l) => (l ? ' '.repeat(n) + l : l)).join('\n');

  // deterministic GUID-shaped id from a string (FNV-1a), for Drives.xml uid
  function pseudoGuid(s) {
    let out = '';
    for (let k = 0; k < 4; k++) {
      let h = 0x811c9dc5 ^ k;
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
      out += h.toString(16).padStart(8, '0');
    }
    out = out.toUpperCase();
    return '{' + out.slice(0, 8) + '-' + out.slice(8, 12) + '-' + out.slice(12, 16) + '-' + out.slice(16, 20) + '-' + out.slice(20, 32) + '}';
  }

  // ---------------- shared header / footer ----------------
  function wrap(meta, body, opts) {
    opts = opts || {};
    const extraParams = (opts.params || []).map((p) => '  ' + p + ',\n').join('');
    const pre = String(opts.pre || '').trim();
    return ps`<#
.SYNOPSIS
  ${meta.title}
.DESCRIPTION
${meta.description.split('\n').map((l) => '  ' + l).join('\n')}

  Client: ${meta.client}. Generated ${meta.generatedAt} by the AD migration script generator ${VERSION}.
  DEFAULT IS A DRY RUN: it only reports what it would do and prints a plan ID.
  ${meta.planLock ? 'To make the changes, run it with -Execute -PlanId <the plan ID from the dry run>.' : 'Add -Execute to make the changes.'}
  Safe to run again: anything already in place is skipped.
  Changes made with -Execute are recorded in logs\*.manifest.json for 99-Undo.ps1.
  Every run writes logs\*.log (transcript) and logs\*.summary.json (status for the progress view).
.EXAMPLE
  .${BS}${meta.file}${(opts.exampleArgs || '')}                         # dry run, prints the plan ID
  .${BS}${meta.file}${(opts.exampleArgs || '')} -Execute${meta.planLock ? ' -PlanId 1A2B3C4D' : ''}   # make the changes
#>
#Requires -Version 5.1
${opts.noAdmin ? '' : '#Requires -RunAsAdministrator\n'}[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'Coloured console output; everything is also in the transcript')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Scope = 'Function', Target = '*', Justification = 'Dry run is controlled by -Execute and the plan ID')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseDeclaredVarsMoreThanAssignments', '', Justification = 'Variables are used inside the $Main script block, which the analyzer does not follow')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', '', Justification = 'Parameters are used inside the $Main script block, which the analyzer does not follow')]
[CmdletBinding()]
param(
${extraParams}  [switch]$Execute,
  [string]$PlanId,
  [string]$LogDir = (Join-Path $PSScriptRoot 'logs')
)
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ScriptName = '${meta.file.replace(/\.ps1$/, '')}'
$ClientName = ${psq(meta.client)}
$PlanLock = ${meta.planLock ? '$true' : '$false'}
$RunId = '{0:yyyyMMdd-HHmmss}-{1}' -f (Get-Date), ([guid]::NewGuid().ToString('N').Substring(0, 8))
$Mode = if ($Execute) { 'EXECUTE' } else { 'DRY RUN' }
$Started = Get-Date
$null = New-Item -ItemType Directory -Force -Path $LogDir
$LogFile = Join-Path $LogDir "$ScriptName-$RunId.log"
$ManifestFile = Join-Path $LogDir "$ScriptName-$RunId.manifest.json"
$SummaryFile = Join-Path $LogDir "$ScriptName-$RunId.summary.json"
Start-Transcript -Path $LogFile | Out-Null
$script:Manifest = New-Object System.Collections.Generic.List[object]
$script:Counts = @{ Planned = 0; Done = 0; Skipped = 0; Warnings = 0 }
$script:PlanLines = New-Object System.Collections.Generic.List[string]
$script:Status = 'Failed'
$script:ErrorText = ''
$script:CurrentPlanId = ''
# Live is true only while changes are really being made. Prerequisite installs run live under -Execute.
$script:Live = [bool]$Execute
$script:IsDryRun = -not $Execute

function Write-Step {
  param([Parameter(Mandatory)][string]$Message, [ValidateSet('INFO', 'PLAN', 'DO', 'SKIP', 'WARN', 'OK')][string]$Kind = 'INFO')
  $colour = @{ INFO = 'Gray'; PLAN = 'Cyan'; DO = 'Yellow'; SKIP = 'DarkGray'; WARN = 'Magenta'; OK = 'Green' }[$Kind]
  Write-Host ('[{0}] [{1,-4}] {2}' -f $RunId, $Kind, $Message) -ForegroundColor $colour
  if ($Kind -eq 'WARN') { $script:Counts.Warnings++ }
}
function Write-Plan {
  # A change that would be made. Each planned line feeds the plan ID.
  param([Parameter(Mandatory)][string]$Description)
  Write-Step "WOULD $Description" PLAN
  $script:PlanLines.Add($Description)
  $script:Counts.Planned++
}
function Get-PlanId {
  $text = [string]::Join([string][char]10, $script:PlanLines.ToArray())
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text)) } finally { $sha.Dispose() }
  return (($hash[0..3] | ForEach-Object { $_.ToString('X2') }) -join '')
}
function Reset-Run {
  $script:PlanLines.Clear()
  $script:Counts.Planned = 0; $script:Counts.Done = 0; $script:Counts.Skipped = 0
}
function Invoke-Change {
  # Dry run and rehearsal: report only. Live: run the action and record how to undo it.
  param([Parameter(Mandatory)][string]$Description, [Parameter(Mandatory)][scriptblock]$Action, [hashtable]$Undo)
  if (-not $script:Live) { Write-Plan $Description; return }
  Write-Step $Description DO
  & $Action
  if ($Undo) { $Undo['At'] = (Get-Date).ToString('s'); $script:Manifest.Add([pscustomobject]$Undo) }
  $script:Counts.Done++
}
function Skip-Step { param([Parameter(Mandatory)][string]$Description) Write-Step $Description SKIP; $script:Counts.Skipped++ }
function Get-OrNull { param([Parameter(Mandatory)][scriptblock]$Query) try { & $Query } catch { $null } }
function Confirm-Typed {
  param([Parameter(Mandatory)][string]$Prompt, [Parameter(Mandatory)][string]$Expected)
  if (-not $script:Live) { return }
  Write-Host $Prompt -ForegroundColor Yellow
  $answer = Read-Host "Type exactly '$Expected' to continue"
  if ($answer -cne $Expected) { throw 'Confirmation did not match. Nothing more was changed.' }
}
function Save-Manifest {
  if ($Execute -and $script:Manifest.Count -gt 0) {
    ConvertTo-Json -InputObject $script:Manifest.ToArray() -Depth 6 | Set-Content -Path $ManifestFile -Encoding UTF8
    Write-Step "Undo manifest: $ManifestFile" INFO
  }
}
function Save-Summary {
  $summary = [ordered]@{
    Script = $ScriptName; RunId = $RunId; Mode = $(if ($Execute) { 'Execute' } else { 'DryRun' }); Status = $script:Status
    PlanId = $script:CurrentPlanId; Planned = $script:Counts.Planned; Done = $script:Counts.Done; Skipped = $script:Counts.Skipped
    Warnings = $script:Counts.Warnings; Error = $script:ErrorText; Computer = $env:COMPUTERNAME; User = "$env:USERDOMAIN\$env:USERNAME"
    Client = $ClientName; Started = $Started.ToString('s'); Finished = (Get-Date).ToString('s'); Manifest = $(if ($script:Manifest.Count -gt 0) { Split-Path -Leaf $ManifestFile } else { '' })
    Generator = '${VERSION}'
  }
  ConvertTo-Json -InputObject $summary | Set-Content -Path $SummaryFile -Encoding UTF8
}

# ---- Prerequisite helpers
$script:Ready = $true
function Test-Prereq {
  # Missing prerequisite: -Execute stops here. A dry run reports it; -Blocking ones end the dry run before the main work.
  param([Parameter(Mandatory)][bool]$Ok, [Parameter(Mandatory)][string]$Message, [switch]$Blocking)
  if ($Ok) { return }
  if ($Execute) { throw "Prerequisite missing: $Message" }
  Write-Step "Prerequisite missing: $Message" WARN
  if ($Blocking) { $script:Ready = $false }
}
function Test-Ready {
  if ($script:Ready) { Write-Step 'Prerequisites checked' OK; return $true }
  Write-Step 'Dry run stopped before the main work. Fix the prerequisites above (an -Execute run installs missing Windows features), then run again.' WARN
  return $false
}
function Assert-Environment {
  param([ValidateSet('Server', 'Client', 'Any')][string]$OsType = 'Server', [int]$MinBuild = 17763)
  if (-not [Environment]::Is64BitProcess) { throw 'Run this in 64-bit Windows PowerShell, not Windows PowerShell (x86).' }
  if ($PSVersionTable.PSEdition -ne 'Desktop') { Write-Step "Running in PowerShell $($PSVersionTable.PSVersion). Use Windows PowerShell 5.1: the AD, DNS, DHCP and Group Policy modules are built for it." WARN }
  $os = Get-CimInstance Win32_OperatingSystem
  if ($OsType -eq 'Server' -and $os.ProductType -eq 1) { throw "This script runs on Windows Server; this is $($os.Caption)." }
  if ($OsType -eq 'Client' -and $os.ProductType -ne 1) { throw "This script runs on a client PC; this is $($os.Caption)." }
  if ([int]$os.BuildNumber -lt $MinBuild) { throw "$($os.Caption) build $($os.BuildNumber) is too old; build $MinBuild or later is needed." }
  Write-Step "OS: $($os.Caption) (build $($os.BuildNumber)), PowerShell $($PSVersionTable.PSVersion)" INFO
}
function Assert-Feature {
  # Windows Server features this script needs. Dry run: reported. -Execute: installed before the plan check.
  param([Parameter(Mandatory)][string[]]$Name, [switch]$IncludeManagementTools)
  $withTools = [bool]$IncludeManagementTools
  foreach ($n in $Name) {
    $f = Get-WindowsFeature -Name $n
    if (-not $f) { throw "Windows feature $n is not available on this server." }
    if ($f.Installed) { Write-Step "Feature installed: $n" INFO; continue }
    $featureName = $n
    Invoke-Change "install Windows feature $n ($($f.DisplayName))" {
      $r = Install-WindowsFeature -Name $featureName -IncludeManagementTools:$withTools
      if (-not $r.Success) { throw "Installing feature $featureName failed." }
      if ([string]$r.RestartNeeded -eq 'Yes') { Write-Step "A restart is needed to finish installing $featureName." WARN }
    } @{ Type = 'Info'; Description = "Installed Windows feature $n (remove with Uninstall-WindowsFeature $n)." }
  }
}
function Import-RequiredModule {
  param([Parameter(Mandatory)][string[]]$Name)
  foreach ($n in $Name) {
    if (Get-Module -ListAvailable -Name $n) { Import-Module $n -ErrorAction Stop -WarningAction SilentlyContinue -Verbose:$false; Write-Step "Module loaded: $n" INFO }
    else { Test-Prereq -Ok $false -Blocking -Message "PowerShell module $n is not installed (it comes with its Windows feature or update)" }
  }
}
function Assert-DomainController {
  # -AllowMember: a domain member server is enough (file server, Entra Connect host).
  param([Parameter(Mandatory)][string]$Domain, [switch]$AllowMember)
  $cs = Get-CimInstance Win32_ComputerSystem
  if ($AllowMember) {
    Test-Prereq -Ok ([bool]$cs.PartOfDomain) -Blocking -Message "$env:COMPUTERNAME is not in a domain yet. Run 01-Install-ADDS.ps1 on the DC first."
  }
  else {
    Test-Prereq -Ok ($cs.DomainRole -ge 4) -Blocking -Message "$env:COMPUTERNAME is not a domain controller yet. Run 01-Install-ADDS.ps1 -Execute and restart first."
  }
  if ($cs.PartOfDomain) { Test-Prereq -Ok ($cs.Domain -eq $Domain) -Blocking -Message "this server is in $($cs.Domain), not $Domain" }
}

Write-Step "$ScriptName starting in $Mode mode on $env:COMPUTERNAME (log: $LogFile)" INFO
try {
  # ---- Prerequisites
${indent(pre, 2)}

  # ---- Main work (runs as a dry run, a rehearsal, or live)
  $Main = {
${indent(body.trim(), 4)}
  }
  # ---- End of main work

  if (-not (Test-Ready)) { $script:Status = 'StoppedAtPrerequisites' }
  elseif (-not $Execute) {
    $script:Live = $false
    Reset-Run
    & $Main
    $script:CurrentPlanId = Get-PlanId
    $script:Status = 'Completed'
    if ($script:Counts.Planned -eq 0) { Write-Step 'Dry run: nothing to change, everything is already in place.' OK }
    elseif ($PlanLock) { Write-Step ('Dry run only. Plan ID {0} ({1} changes). To make exactly these changes: .\{2}.ps1 -Execute -PlanId {0}' -f $script:CurrentPlanId, $script:Counts.Planned, $ScriptName) OK }
    else { Write-Step 'Dry run only. Review the plan above, then run again with -Execute.' OK }
  }
  else {
    $goLive = $true
    if ($PlanLock) {
      # Rehearsal: the same checks as the dry run, nothing changes. The plan must match what was reviewed.
      $script:Live = $false
      Reset-Run
      Write-Step 'Rehearsing the plan before making changes' INFO
      & $Main
      $current = Get-PlanId
      $script:CurrentPlanId = $current
      if ($script:Counts.Planned -eq 0) { $goLive = $false; $script:Status = 'Completed'; Write-Step 'Nothing to change: everything is already in place.' OK }
      elseif (-not $PlanId) {
        $goLive = $false
        $script:Status = 'NeedsPlanId'
        Write-Step ('Plan ID for these {0} changes is {1}. Review them above, then run: .\{2}.ps1 -Execute -PlanId {1}' -f $script:Counts.Planned, $current, $ScriptName) WARN
      }
      elseif ($PlanId -ne $current) {
        $script:Status = 'PlanMismatch'
        $script:ErrorText = "Plan ID $PlanId does not match the current plan $current."
        throw "Plan ID $PlanId does not match the current plan $current. Something changed since the dry run: run the dry run again and review it."
      }
      else { Write-Step "Plan $current matches. Making the changes." OK }
    }
    if ($goLive) {
      Reset-Run
      $script:Live = $true
      & $Main
      $script:Live = $false
      $script:Status = 'Completed'
    }
  }
  Write-Step ('Finished: {0} done, {1} planned, {2} already in place, {3} warnings' -f $script:Counts.Done, $script:Counts.Planned, $script:Counts.Skipped, $script:Counts.Warnings) OK
}
catch {
  if ($script:Status -ne 'PlanMismatch') { $script:Status = 'Failed' }
  $script:ErrorText = $_.Exception.Message
  Write-Step "FAILED: $($_.Exception.Message)" WARN
  if ($script:Manifest.Count -gt 0) { Write-Step "Changes made before the failure can be rolled back with: .\99-Undo.ps1 -ManifestPath '$ManifestFile'" WARN }
  throw
}
finally {
  $script:Live = $false
  Save-Manifest
  try { Save-Summary } catch { Write-Step "Could not write the run summary: $($_.Exception.Message)" WARN }
  Stop-Transcript | Out-Null
}
`;
  }

  // ---------------- 00 Prepare server ----------------
  function gen00(m, meta) {
    const s = m.settings;
    const driveLetter = s.sharesRoot[0].toUpperCase();
    const totalGb = m.shares.reduce((a, x) => a + (Number(x.sizeGb) || 0), 0);
    const pre = ps`
$Want = ${psHash({ Name: s.dcName, Ip: s.dcIp, Prefix: Number(s.prefixLength), Gateway: s.gateway })}
$SharesDrive = ${psq(driveLetter)}
$DataGb = ${totalGb}
Assert-Environment -OsType Server
Import-RequiredModule -Name @('NetTCPIP', 'DnsClient', 'Storage')
$installType = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').InstallationType
if ($installType -eq 'Server Core') { Write-Step 'This is Server Core. The scripts work, but Entra Connect later needs Desktop Experience.' WARN }`;
    return wrap(meta, ps`
$cs = Get-CimInstance Win32_ComputerSystem
if ($cs.PartOfDomain) { Write-Step "Already a member of domain $($cs.Domain). These scripts expect a new forest." WARN }

$pendingCbs = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
$pendingWu = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'
$pending = $pendingCbs -or $pendingWu
if ($pending) { Write-Step 'A reboot is pending. Reboot before running the next script.' WARN }
Write-Step "Time zone: $((Get-TimeZone).DisplayName). Set it now if it is wrong." INFO

$vol = Get-OrNull { Get-Volume -DriveLetter $SharesDrive }
if (-not $vol) { Write-Step "Drive $($SharesDrive): for the shares was not found. Add the data volume first." WARN }
else {
  $freeGb = [math]::Round($vol.SizeRemaining / 1GB, 1)
  Write-Step "Drive $($SharesDrive): has $freeGb GB free; listed share data is $DataGb GB" INFO
  if ($freeGb -lt ($DataGb * 1.2)) { Write-Step 'Less than 20% headroom over the data to migrate.' WARN }
}

# --- Static IP
$nic = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
if (-not $nic) { throw 'No connected network adapter with a default gateway was found.' }
$ifIndex = $nic.InterfaceIndex
$current = Get-NetIPAddress -InterfaceIndex $ifIndex -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1
if ($current -and $current.PrefixOrigin -eq 'Manual' -and $current.IPAddress -eq $Want.Ip -and $current.PrefixLength -eq $Want.Prefix) {
  Skip-Step "Static IP $($Want.Ip)/$($Want.Prefix) already set on $($nic.InterfaceAlias)"
}
else {
  $was = if ($current) { "$($current.IPAddress)/$($current.PrefixLength) $($current.PrefixOrigin)" } else { 'none' }
  Write-Step "Changing the IP can drop a remote session. Work from the console, or reconnect to $($Want.Ip)." WARN
  $keepDns = @((Get-DnsClientServerAddress -InterfaceIndex $ifIndex -AddressFamily IPv4).ServerAddresses)
  Invoke-Change "set static IP $($Want.Ip)/$($Want.Prefix), gateway $($Want.Gateway) on $($nic.InterfaceAlias) (was $was)" {
    Set-NetIPInterface -InterfaceIndex $ifIndex -Dhcp Disabled
    Get-NetIPAddress -InterfaceIndex $ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Remove-NetIPAddress -Confirm:$false
    Get-NetRoute -InterfaceIndex $ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Remove-NetRoute -Confirm:$false
    $null = New-NetIPAddress -InterfaceIndex $ifIndex -IPAddress $Want.Ip -PrefixLength $Want.Prefix -DefaultGateway $Want.Gateway
    if ($keepDns.Count -gt 0) { Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ServerAddresses $keepDns }
  } @{ Type = 'Info'; Description = "IP changed on $($nic.InterfaceAlias); it was $was. Restore by hand if needed." }
}

# --- Computer name
if ($env:COMPUTERNAME -eq $Want.Name) { Skip-Step "Computer name is already $($Want.Name)" }
elseif ($cs.PartOfDomain) { Write-Step "Not renaming a domain member. Rename $env:COMPUTERNAME by hand if needed." WARN }
else {
  Invoke-Change "rename computer $env:COMPUTERNAME to $($Want.Name) (takes effect after restart)" {
    Rename-Computer -NewName $Want.Name -Force
  } @{ Type = 'Info'; Description = "Renamed from $env:COMPUTERNAME to $($Want.Name). Rename back by hand if needed." }
  if ($script:Live) { Write-Step 'Restart the server now, then run 01-Install-ADDS.ps1.' WARN }
}
Write-Step 'Before 01-Install-ADDS: take a VM snapshot or full backup, and fully patch the server.' INFO
`, { pre });
  }

  // ---------------- 01 AD DS ----------------
  function gen01(m, meta) {
    const s = m.settings;
    const pre = ps`
$Domain = ${psq(s.domainFqdn)}
$NetBios = ${psq(s.netbios)}
$ServerName = ${psq(s.dcName)}
Assert-Environment -OsType Server
$cs = Get-CimInstance Win32_ComputerSystem
$isDc = $cs.DomainRole -ge 4
if (-not $isDc) {
  Test-Prereq -Ok ($env:COMPUTERNAME -eq $ServerName) -Blocking -Message "computer name is $env:COMPUTERNAME, expected $ServerName (run 00-Prepare-Server.ps1 -Execute and restart)"
  Test-Prereq -Ok (-not $cs.PartOfDomain) -Blocking -Message "this server is joined to $($cs.Domain); these scripts build a new forest"
  $static = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.PrefixOrigin -eq 'Manual' -and $_.IPAddress -notlike '127.*' })
  Test-Prereq -Ok ($static.Count -gt 0) -Blocking -Message 'no static IPv4 address (run 00-Prepare-Server.ps1 -Execute)'
  $pendingReboot = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
  Test-Prereq -Ok (-not $pendingReboot) -Blocking -Message 'a restart is pending; restart the server first'
  Assert-Feature -Name @('AD-Domain-Services') -IncludeManagementTools
}`;
    return wrap(meta, ps`
if ($isDc) {
  Skip-Step "This server is already a domain controller for $($cs.Domain)"
}
else {
  Write-Step 'Creating a forest CANNOT be undone by script. Take a VM snapshot or full backup first.' WARN
  Invoke-Change "create new forest $Domain (NetBIOS $NetBios) with DNS, then restart" {
    Confirm-Typed -Prompt "About to create the NEW forest '$Domain' on $env:COMPUTERNAME." -Expected $Domain
    $dsrm = Read-Host -AsSecureString 'Directory Services Restore Mode (DSRM) password - save it in your password vault'
    Import-RequiredModule -Name @('ADDSDeployment')
    Write-Step 'Running the forest prerequisite test' INFO
    $forestArgs = @{
      DomainName = $Domain; DomainNetbiosName = $NetBios; InstallDns = $true
      ForestMode = 'WinThreshold'; DomainMode = 'WinThreshold'; SafeModeAdministratorPassword = $dsrm
    }
    $check = Test-ADDSForestInstallation @forestArgs -WarningAction SilentlyContinue
    if ($check.Status -ne 'Success') { throw "Prerequisite test failed: $($check.Message)" }
    $null = Install-ADDSForest @forestArgs -NoRebootOnCompletion:$true -Force -WarningAction SilentlyContinue
  } @{ Type = 'Irreversible'; Description = "Created forest $Domain. To undo: demote with Uninstall-ADDSDomainController, or restore the snapshot." }
  if ($script:Live) { Write-Step 'Forest created. Restart the server now (Restart-Computer), log in as NETBIOS\Administrator, then run 02-DNS-DHCP.ps1.' WARN }
  else { Write-Step 'When the changes are made you will be asked to type the domain name and a DSRM password.' INFO }
}
`, { pre });
  }

  // ---------------- 02 DNS / NTP / UPN / Recycle Bin / DHCP ----------------
  function gen02(m, meta) {
    const s = m.settings;
    const ntp = splitList(s.ntpServers).map((x) => x + ',0x8').join(' ');
    let dhcp = '';
    if (s.dhcpEnabled) {
      const mask = maskInt(Number(s.prefixLength));
      const scopeId = intToIp((ipToInt(s.dhcpStart) & mask) >>> 0);
      dhcp = ps`

# --- DHCP (scope is created INACTIVE; activate it at cutover with -ActivateScope)
$Dhcp = ${psHash({ Name: s.dhcpScopeName, Start: s.dhcpStart, End: s.dhcpEnd, Mask: intToIp(mask), ScopeId: scopeId, Router: s.gateway, ServerIp: s.dcIp, Dns: s.secondDcEnabled ? [s.dcIp, s.dc2Ip] : s.dcIp, LeaseDays: Number(s.dhcpLeaseDays) })}
$dcFqdn = ("$env:COMPUTERNAME.$Domain").ToLower()
if ((Get-WindowsFeature DHCP).Installed) { Skip-Step 'DHCP role is already installed' }
else {
  Invoke-Change 'install the DHCP role and tools' {
    $null = Install-WindowsFeature DHCP -IncludeManagementTools
    $null = & netsh.exe dhcp add securitygroups
    Restart-Service dhcpserver
    Set-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\ServerManager\Roles\12' -Name ConfigurationState -Value 2 -ErrorAction SilentlyContinue
  } @{ Type = 'Info'; Description = 'Installed the DHCP feature (remove with Uninstall-WindowsFeature DHCP).' }
}
if ((Get-WindowsFeature DHCP).Installed) { Import-RequiredModule -Name @('DhcpServer') }
$haveDhcpCmds = [bool](Get-Command Get-DhcpServerInDC -ErrorAction SilentlyContinue)
$authorised = $haveDhcpCmds -and [bool](Get-OrNull { Get-DhcpServerInDC | Where-Object { $_.DnsName -eq $dcFqdn } })
if ($authorised) { Skip-Step "DHCP server $dcFqdn is already authorised" }
else {
  Invoke-Change "authorise DHCP server $dcFqdn in AD" {
    Add-DhcpServerInDC -DnsName $dcFqdn -IPAddress $Dhcp.ServerIp
  } @{ Type = 'DhcpAuth'; DnsName = $dcFqdn; Ip = $Dhcp.ServerIp }
}
$scope = if ($haveDhcpCmds) { Get-OrNull { Get-DhcpServerv4Scope -ScopeId $Dhcp.ScopeId } } else { $null }
if ($scope) { Skip-Step "DHCP scope $($Dhcp.ScopeId) exists (state: $($scope.State))" }
else {
  Invoke-Change "create DHCP scope '$($Dhcp.Name)' $($Dhcp.Start)-$($Dhcp.End), INACTIVE until cutover" {
    Add-DhcpServerv4Scope -Name $Dhcp.Name -StartRange $Dhcp.Start -EndRange $Dhcp.End -SubnetMask $Dhcp.Mask -LeaseDuration (New-TimeSpan -Days $Dhcp.LeaseDays) -State InActive
    Set-DhcpServerv4OptionValue -ScopeId $Dhcp.ScopeId -Router $Dhcp.Router -DnsServer $Dhcp.Dns -DnsDomain $Domain${s.secondDcEnabled ? ' -Force' : ''}
  } @{ Type = 'DhcpScope'; ScopeId = $Dhcp.ScopeId }
}
if ($ActivateScope) {
  $scope = Get-OrNull { Get-DhcpServerv4Scope -ScopeId $Dhcp.ScopeId }
  if ($scope -and $scope.State -eq 'Active') { Skip-Step 'DHCP scope is already active' }
  else {
    Write-Step 'Turn OFF DHCP on the router before activating, or clients get two DHCP servers.' WARN
    Invoke-Change "activate DHCP scope $($Dhcp.ScopeId)" {
      Confirm-Typed -Prompt 'Router DHCP must be off before this scope is activated.' -Expected 'ROUTER DHCP IS OFF'
      Set-DhcpServerv4Scope -ScopeId $Dhcp.ScopeId -State Active
    } @{ Type = 'DhcpScopeState'; ScopeId = $Dhcp.ScopeId; Old = 'InActive' }
  }
}
else { Write-Step 'At cutover: turn off router DHCP, then run this script again with -ActivateScope -Execute.' INFO }`;
    }
    const pre = ps`
$Domain = ${psq(s.domainFqdn)}
$UpnSuffix = ${psq(s.upnSuffix)}
$Forwarders = ${psv(splitList(s.dnsForwarders))}
$Ntp = ${psq(ntp)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('RSAT-AD-PowerShell', 'RSAT-DNS-Server')
Import-RequiredModule -Name @('ActiveDirectory', 'DnsServer')`;
    return wrap(meta, ps`
# --- DNS forwarders
$fw = Get-DnsServerForwarder
$currentFw = @($fw.IPAddress | Where-Object { $_ } | ForEach-Object { $_.ToString() })
if (($currentFw -join ',') -eq ($Forwarders -join ',')) { Skip-Step "DNS forwarders already $($Forwarders -join ', ')" }
else {
  Invoke-Change "set DNS forwarders to $($Forwarders -join ', ') (were: $($currentFw -join ', '))" {
    $null = Set-DnsServerForwarder -IPAddress $Forwarders -PassThru
  } @{ Type = 'DnsForwarders'; Old = $currentFw }
}

# --- Time source (this DC holds the PDC emulator role)
$w32 = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\W32Time\Parameters'
if ($w32.NtpServer -eq $Ntp -and $w32.Type -eq 'NTP') { Skip-Step "Time source already $Ntp" }
else {
  Invoke-Change "set time source to '$Ntp' (was '$($w32.NtpServer)', $($w32.Type))" {
    $out = & w32tm.exe /config "/manualpeerlist:$Ntp" /syncfromflags:manual /reliable:yes /update
    if ($LASTEXITCODE -ne 0) { throw "w32tm failed: $out" }
    Restart-Service w32time
  } @{ Type = 'Ntp'; OldPeers = [string]$w32.NtpServer; OldType = [string]$w32.Type }
}

# --- UPN suffix (users sign in as name@$UpnSuffix; needed for Entra Connect)
if ($UpnSuffix -eq $Domain) { Skip-Step 'UPN suffix is the AD domain name; nothing to add' }
else {
  $forest = Get-ADForest
  if ($forest.UPNSuffixes -contains $UpnSuffix) { Skip-Step "UPN suffix $UpnSuffix already added" }
  else {
    Invoke-Change "add UPN suffix $UpnSuffix to the forest" {
      Set-ADForest -Identity $forest -UPNSuffixes @{ Add = $UpnSuffix }
    } @{ Type = 'UpnSuffix'; Suffix = $UpnSuffix }
  }
}

# --- AD Recycle Bin
$rb = Get-ADOptionalFeature -Filter "Name -eq 'Recycle Bin Feature'"
if (@($rb.EnabledScopes).Count -gt 0) { Skip-Step 'AD Recycle Bin is already enabled' }
else {
  Invoke-Change 'enable the AD Recycle Bin (cannot be turned off again)' {
    Enable-ADOptionalFeature -Identity $rb -Scope ForestOrConfigurationSet -Target $Domain -Confirm:$false
  } @{ Type = 'Irreversible'; Description = 'Enabled the AD Recycle Bin (permanent, harmless).' }
}${dhcp}
`, { pre, params: s.dhcpEnabled ? ['[switch]$ActivateScope'] : [] });
  }

  // ---------------- 03 OUs ----------------
  function gen03(m, meta) {
    const pre = ps`
$Domain = ${psq(m.settings.domainFqdn)}
# Parents are listed before children.
$OUs = ${psv(m.ous)}
$ComputersOu = ${psq(m.ou.computers)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('RSAT-AD-PowerShell', 'RSAT-ADDS-Tools')
Import-RequiredModule -Name @('ActiveDirectory')
Test-Prereq -Ok ([bool](Get-Command redircmp.exe -ErrorAction SilentlyContinue)) -Blocking -Message 'redircmp.exe not found (it comes with RSAT-ADDS-Tools)'`;
    return wrap(meta, ps`
foreach ($dn in $OUs) {
  $parts = $dn -split ',', 2
  $name = $parts[0].Substring(3)
  $parent = $parts[1]
  if (Get-OrNull { Get-ADOrganizationalUnit -Identity $dn }) { Skip-Step "OU exists: $dn" }
  else {
    Invoke-Change "create OU $dn" {
      New-ADOrganizationalUnit -Name $name -Path $parent -ProtectedFromAccidentalDeletion $true
    } @{ Type = 'OU'; DN = $dn }
  }
}

# New computer accounts (domain joins) land in our Computers OU instead of CN=Computers
$currentContainer = (Get-ADDomain).ComputersContainer
if ($currentContainer -eq $ComputersOu) { Skip-Step "New computers already go to $ComputersOu" }
else {
  Invoke-Change "send new computer accounts to $ComputersOu (was $currentContainer)" {
    $out = & redircmp.exe $ComputersOu
    if ($LASTEXITCODE -ne 0) { throw "redircmp failed: $out" }
  } @{ Type = 'ComputersContainer'; Old = $currentContainer }
}
`, { pre });
  }

  // ---------------- 04 Groups ----------------
  function gen04(m, meta) {
    const groups = m.groups.map((g) => ({ Name: g.name, Scope: g.scope, Description: g.description }));
    const nesting = m.nesting.map((n) => ({ Member: n.member, Group: n.group }));
    const pre = ps`
$Domain = ${psq(m.settings.domainFqdn)}
$GroupsOu = ${psq(m.ou.groups)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('RSAT-AD-PowerShell')
Import-RequiredModule -Name @('ActiveDirectory')
if ($script:Ready) {
  Test-Prereq -Ok ([bool](Get-OrNull { Get-ADOrganizationalUnit -Identity $GroupsOu })) -Message "OU $GroupsOu does not exist. Run 03-OUs.ps1 -Execute first."
}`;
    return wrap(meta, ps`
# AGDLP: users go in Global role/department groups; Global groups go in Domain Local
# share groups; only Domain Local groups get NTFS permissions.
$Groups = ${psList(groups)}
$Nesting = ${psList(nesting)}

foreach ($g in $Groups) {
  $existing = Get-OrNull { Get-ADGroup -Identity $g.Name }
  if ($existing) {
    if ([string]$existing.GroupScope -ne $g.Scope) { Write-Step "Group $($g.Name) exists but is $($existing.GroupScope), expected $($g.Scope). Fix it by hand." WARN }
    else { Skip-Step "Group exists: $($g.Name)" }
  }
  else {
    Invoke-Change "create $($g.Scope) security group $($g.Name)" {
      New-ADGroup -Name $g.Name -SamAccountName $g.Name -GroupScope $g.Scope -GroupCategory Security -Path $GroupsOu -Description $g.Description
    } @{ Type = 'Group'; Name = $g.Name }
  }
}

foreach ($n in $Nesting) {
  $parent = Get-OrNull { Get-ADGroup -Identity $n.Group -Properties Members }
  $child = Get-OrNull { Get-ADGroup -Identity $n.Member }
  if ($parent -and $child -and (@($parent.Members) -contains $child.DistinguishedName)) { Skip-Step "$($n.Member) is already in $($n.Group)" }
  else {
    Invoke-Change "add group $($n.Member) to $($n.Group)" {
      Add-ADGroupMember -Identity $n.Group -Members $n.Member
    } @{ Type = 'GroupMember'; Group = $n.Group; Member = $n.Member }
  }
}
`, { pre });
  }

  // Initial password handling for 05-Users
  const SHARED_FNS = ps`$script:InitialPassword = $null
function Get-InitialPassword {
  param($User)
  $null = $User
  # Asked once, only when the first new user is actually created. Never written to disk.
  if (-not $script:InitialPassword) {
    $p1 = Read-Host -AsSecureString 'Initial password for NEW users (they must change it at first logon)'
    $p2 = Read-Host -AsSecureString 'Type it again'
    $b1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($p1)
    $b2 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($p2)
    try { $same = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b1) -ceq [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b2) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b1); [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b2) }
    if (-not $same) { throw 'The two passwords did not match.' }
    $script:InitialPassword = $p1
  }
  return $script:InitialPassword
}`;
  const RANDOM_FNS = ps`$script:Secrets = New-Object System.Collections.Generic.List[object]
function New-RandomPassword {
  param([int]$Length)
  $sets = @('ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!#%+=?@')
  $all = -join $sets
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $bytes = New-Object byte[] 4
    $chars = New-Object System.Collections.Generic.List[char]
    foreach ($set in $sets) { $rng.GetBytes($bytes); $chars.Add($set[[int]([BitConverter]::ToUInt32($bytes, 0) % $set.Length)]) }
    while ($chars.Count -lt $Length) { $rng.GetBytes($bytes); $chars.Add($all[[int]([BitConverter]::ToUInt32($bytes, 0) % $all.Length)]) }
    for ($i = $chars.Count - 1; $i -gt 0; $i--) {
      $rng.GetBytes($bytes)
      $j = [int]([BitConverter]::ToUInt32($bytes, 0) % ($i + 1))
      $tmp = $chars[$i]; $chars[$i] = $chars[$j]; $chars[$j] = $tmp
    }
    return (-join $chars)
  }
  finally { $rng.Dispose() }
}
function Get-InitialPassword {
  # A random password per new user. Kept in memory until the protected files are written at the end.
  param($User)
  $plain = New-RandomPassword -Length __LEN__
  $secure = New-Object System.Security.SecureString
  foreach ($ch in $plain.ToCharArray()) { $secure.AppendChar($ch) }
  $secure.MakeReadOnly()
  $script:Secrets.Add([pscustomobject]@{ Name = $User.Display; SignIn = $User.Upn; Username = ($NetBios + '\' + $User.Sam); Password = $plain; Drives = ($User.Drives -join '; ') })
  return $secure
}
function Protect-SecretFile {
  # Only Administrators and SYSTEM can read it.
  param([string]$Path)
  $fileAcl = New-Object System.Security.AccessControl.FileSecurity
  $fileAcl.SetAccessRuleProtection($true, $false)
  foreach ($id in 'BUILTIN\Administrators', 'NT AUTHORITY\SYSTEM') { $fileAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($id, 'FullControl', 'Allow'))) }
  Set-Acl -LiteralPath $Path -AclObject $fileAcl
}
function New-WelcomeSheet {
  param($People)
  $pages = foreach ($p in $People) {
    $drives = if ($p.Drives) { '<p>Your shared drives: ' + [System.Net.WebUtility]::HtmlEncode($p.Drives) + '</p>' } else { '' }
    '<section><h1>Welcome, ' + [System.Net.WebUtility]::HtmlEncode($p.Name) + '</h1><p>Your sign-in for the office computers:</p><table>' +
    '<tr><th>Sign in as</th><td>' + [System.Net.WebUtility]::HtmlEncode($p.SignIn) + '</td></tr>' +
    '<tr><th>or</th><td>' + [System.Net.WebUtility]::HtmlEncode($p.Username) + '</td></tr>' +
    '<tr><th>Temporary password</th><td class="pw">' + [System.Net.WebUtility]::HtmlEncode($p.Password) + '</td></tr></table>' +
    '<p>You will be asked to choose a new password the first time you sign in: at least __MIN__ characters, mixing upper and lower case letters, numbers and symbols.</p>' +
    $drives + '<p>Help: ______________________________</p></section>'
  }
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Welcome sheets</title><style>body{font-family:Segoe UI,Arial,sans-serif}section{page-break-after:always;padding:32px}th{text-align:left;padding:6px 16px 6px 0}.pw{font-family:Consolas,monospace;font-size:22px}</style></head><body>' + ($pages -join '') + '</body></html>'
}`;
  const RANDOM_END = ps`if ($script:Secrets.Count -gt 0) {
  $pwFile = Join-Path $LogDir "initial-passwords-$RunId.csv"
  $sheetFile = Join-Path $LogDir "welcome-sheets-$RunId.html"
  Invoke-Change "write initial passwords and welcome sheets for $($script:Secrets.Count) new users (Administrators only)" {
    foreach ($f in @($pwFile, $sheetFile)) { $null = New-Item -ItemType File -Path $f -Force; Protect-SecretFile -Path $f }
    $script:Secrets | Select-Object Name, SignIn, Username, Password | Export-Csv -NoTypeInformation -LiteralPath $pwFile -Encoding UTF8
    Set-Content -LiteralPath $sheetFile -Value (New-WelcomeSheet $script:Secrets) -Encoding UTF8
  } @{ Type = 'SecretFile'; Paths = @($pwFile, $sheetFile) }
  Write-Step "Print the welcome sheets and hand them out in person, then DELETE both files: $pwFile and $sheetFile" WARN
}
elseif ($script:Live) { Write-Step 'No new users were created, so no passwords were generated.' INFO }`;

  // ---------------- 05 Users ----------------
  function gen05(m, meta) {
    const random = m.settings.passwordMode === 'random';
    const drivesFor = (u) => {
      const dls = new Set(m.nesting.filter((n) => u.groups.includes(n.member)).map((n) => n.group));
      const rw = m.shares.filter((sh) => sh.drive && dls.has(sh.rwGroup));
      const ro = m.shares.filter((sh) => sh.drive && sh.roGroup && dls.has(sh.roGroup) && !rw.includes(sh));
      return rw.concat(ro).map((sh) => sh.drive + ' ' + sh.unc);
    };
    const users = m.users.map((u) => Object.assign({
      Sam: u.sam, First: u.first, Last: u.last, Display: u.display, Upn: u.upn, Mail: u.mail,
      Dept: u.dept, Title: u.title, Ou: u.ou, Groups: u.groups, Manager: u.managerSam || '',
    }, random ? { Drives: drivesFor(u) } : {}));
    const pwLen = Math.max(Number(m.settings.pwMinLength) || 12, 14);
    const randomFns = RANDOM_FNS.replace('__LEN__', String(pwLen)).replace('__MIN__', String(Number(m.settings.pwMinLength)));
    const pre = ps`
$Domain = ${psq(m.settings.domainFqdn)}
$NetBios = ${psq(m.settings.netbios)}
$Users = ${psList(users)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('RSAT-AD-PowerShell')
Import-RequiredModule -Name @('ActiveDirectory')
if ($script:Ready) {
  foreach ($o in @($Users | ForEach-Object { $_.Ou } | Sort-Object -Unique)) {
    Test-Prereq -Ok ([bool](Get-OrNull { Get-ADOrganizationalUnit -Identity $o })) -Message "OU $o does not exist. Run 03-OUs.ps1 -Execute first."
  }
  foreach ($g in @($Users | ForEach-Object { $_.Groups } | Sort-Object -Unique)) {
    Test-Prereq -Ok ([bool](Get-OrNull { Get-ADGroup -Identity $g })) -Message "Group $g does not exist. Run 04-Groups.ps1 -Execute first."
  }
  $knownSuffixes = @((Get-ADForest).UPNSuffixes) + @($Domain)
  foreach ($sfx in @($Users | ForEach-Object { ($_.Upn -split '@')[1] } | Sort-Object -Unique)) {
    Test-Prereq -Ok ($knownSuffixes -contains $sfx) -Message "UPN suffix @$sfx is not registered in the forest. Run 02-DNS-DHCP.ps1 -Execute first."
  }
}`;
    return wrap(meta, ps`
${random ? randomFns : SHARED_FNS}
# --- Accounts and attributes
foreach ($u in $Users) {
  $existing = Get-OrNull { Get-ADUser -Identity $u.Sam -Properties Department, Title, EmailAddress, DisplayName, proxyAddresses }
  if (-not $existing) {
    $clash = Get-OrNull { Get-ADUser -Filter "UserPrincipalName -eq '$($u.Upn)'" }
    if ($clash) { Write-Step "UPN $($u.Upn) is already used by $($clash.SamAccountName); skipping $($u.Sam)" WARN; continue }
    Invoke-Change "create user $($u.Sam) ($($u.Display)) in $($u.Ou)" {
      $newUser = @{
        Name = $u.Display; SamAccountName = $u.Sam; UserPrincipalName = $u.Upn; GivenName = $u.First; Surname = $u.Last
        DisplayName = $u.Display; EmailAddress = $u.Mail; Path = $u.Ou; Enabled = $true
        AccountPassword = (Get-InitialPassword $u); ChangePasswordAtLogon = $true
        OtherAttributes = @{ proxyAddresses = @("SMTP:$($u.Mail)") }
      }
      if ($u.Dept) { $newUser.Department = $u.Dept }
      if ($u.Title) { $newUser.Title = $u.Title }
      New-ADUser @newUser
    } @{ Type = 'User'; Sam = $u.Sam }
  }
  else {
    $changes = @{}; $old = @{}
    foreach ($pair in @(@('Department', 'Dept'), @('Title', 'Title'), @('EmailAddress', 'Mail'), @('DisplayName', 'Display'))) {
      $want = [string]$u[$pair[1]]
      $have = [string]$existing.($pair[0])
      if ($want -and $have -ne $want) { $changes[$pair[0]] = $want; $old[$pair[0]] = $have }
    }
    if ($changes.Count -eq 0) { Skip-Step "User exists and matches: $($u.Sam)" }
    else {
      $what = ($changes.Keys | ForEach-Object { '{0} ''{1}'' -> ''{2}''' -f $_, $old[$_], $changes[$_] }) -join ', '
      Invoke-Change "update $($u.Sam): $what" { Set-ADUser -Identity $u.Sam @changes } @{ Type = 'UserAttr'; Sam = $u.Sam; Old = $old }
    }
    if (@($existing.proxyAddresses).Count -eq 0) {
      Invoke-Change "set primary SMTP address of $($u.Sam) to $($u.Mail)" {
        Set-ADUser -Identity $u.Sam -Replace @{ proxyAddresses = @("SMTP:$($u.Mail)") }
      } @{ Type = 'UserProxy'; Sam = $u.Sam }
    }
  }
}

# --- Group membership
foreach ($u in $Users) {
  $acct = Get-OrNull { Get-ADUser -Identity $u.Sam -Properties MemberOf }
  foreach ($g in $u.Groups) {
    $grp = Get-OrNull { Get-ADGroup -Identity $g }
    if ($acct -and $grp -and (@($acct.MemberOf) -contains $grp.DistinguishedName)) { Skip-Step "$($u.Sam) is already in $g" }
    else {
      Invoke-Change "add $($u.Sam) to $g" { Add-ADGroupMember -Identity $g -Members $u.Sam } @{ Type = 'GroupMember'; Group = $g; Member = $u.Sam }
    }
  }
}

# --- Managers (after all accounts exist)
foreach ($u in @($Users | Where-Object { $_.Manager })) {
  $acct = Get-OrNull { Get-ADUser -Identity $u.Sam -Properties Manager }
  $mgr = Get-OrNull { Get-ADUser -Identity $u.Manager }
  if ($acct -and $mgr -and $acct.Manager -eq $mgr.DistinguishedName) { Skip-Step "Manager of $($u.Sam) is already $($u.Manager)" }
  else {
    $oldManager = if ($acct) { [string]$acct.Manager } else { '' }
    Invoke-Change "set manager of $($u.Sam) to $($u.Manager)" {
      Set-ADUser -Identity $u.Sam -Manager $u.Manager
    } @{ Type = 'UserAttr'; Sam = $u.Sam; Old = @{ Manager = $oldManager } }
  }
}
${random ? RANDOM_END : ps`Write-Step 'Give each user their initial password securely (in person or by phone, not by email).' INFO`}
`, { pre });
  }

  // ---------------- 06 Shares ----------------
  function gen06(m, meta) {
    const s = m.settings;
    const shares = m.shares.map((x) => ({ Name: x.name, Path: x.path, Rw: x.rwGroup, Ro: x.roGroup || '', Abe: x.abe }));
    const pre = ps`
$Domain = ${psq(s.domainFqdn)}
$NetBios = ${psq(s.netbios)}
$Root = ${psq(s.sharesRoot.replace(/\\+$/, ''))}
$Shares = ${psList(shares)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain -AllowMember
Assert-Feature -Name @('FS-FileServer')
Import-RequiredModule -Name @('SmbShare', 'Storage')
if ($script:Ready) {
  $letters = @(@($Root) + @($Shares | ForEach-Object { $_.Path }) | ForEach-Object { $_.Substring(0, 1).ToUpper() } | Sort-Object -Unique)
  foreach ($dl in $letters) {
    Test-Prereq -Ok ([bool](Get-OrNull { Get-Volume -DriveLetter $dl })) -Blocking -Message "drive $($dl): does not exist. Add the data volume first."
  }
}`;
    return wrap(meta, ps`
function New-FolderAcl {
  # Inheritance off; SYSTEM + Administrators full; Domain Local groups Modify / Read.
  param([string[]]$Modify = @(), [string[]]$Read = @())
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $rules = @(@('NT AUTHORITY\SYSTEM', 'FullControl'), @('BUILTIN\Administrators', 'FullControl'))
  foreach ($id in $Modify) { $rules += , @($id, 'Modify') }
  foreach ($id in $Read) { $rules += , @($id, 'ReadAndExecute') }
  foreach ($r in $rules) {
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($r[0], $r[1], 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
  }
  return $acl
}
function Get-AclSignature {
  param($Acl)
  $explicit = @($Acl.Access | Where-Object { -not $_.IsInherited } | ForEach-Object {
      '{0}|{1}|{2}|{3}' -f $_.IdentityReference.Value.ToLower(), ($_.FileSystemRights -band -bnot [System.Security.AccessControl.FileSystemRights]::Synchronize), $_.AccessControlType, $_.InheritanceFlags
    } | Sort-Object)
  return ('{0}:{1}' -f $Acl.AreAccessRulesProtected, ($explicit -join ';'))
}
function Set-FolderAcl {
  param([string]$Path, $Desired)
  $exists = Test-Path -LiteralPath $Path
  if ($exists -and (Get-AclSignature (Get-Acl -LiteralPath $Path)) -eq (Get-AclSignature $Desired)) { Skip-Step "Permissions already correct on $Path"; return }
  $oldSddl = if ($exists) { (Get-Acl -LiteralPath $Path).Sddl } else { $null }
  $who = ($Desired.Access | ForEach-Object { '{0}={1}' -f $_.IdentityReference.Value, $_.FileSystemRights }) -join '; '
  Invoke-Change "set NTFS permissions on $Path (inheritance off): $who" {
    Set-Acl -LiteralPath $Path -AclObject $Desired
  } @{ Type = 'Acl'; Path = $Path; OldSddl = $oldSddl }
}
function New-FolderIfMissing {
  param([string]$Path)
  if (Test-Path -LiteralPath $Path) { Skip-Step "Folder exists: $Path" }
  else { Invoke-Change "create folder $Path" { $null = New-Item -ItemType Directory -Path $Path } @{ Type = 'Folder'; Path = $Path } }
}

# --- Root folder: admins only (users reach data through the shares below it)
New-FolderIfMissing $Root
Set-FolderAcl -Path $Root -Desired (New-FolderAcl)

foreach ($s in $Shares) {
  New-FolderIfMissing $s.Path
  $modify = @("$NetBios\$($s.Rw)")
  $read = if ($s.Ro) { @("$NetBios\$($s.Ro)") } else { @() }
  $allIds = @($modify) + @($read)
  # NTFS rules need the groups to exist (04-Groups.ps1) before they can be built
  $missing = @($allIds | Where-Object { $id = $_; -not (Get-OrNull { ([System.Security.Principal.NTAccount]$id).Translate([System.Security.Principal.SecurityIdentifier]) }) })
  if ($missing.Count -gt 0) {
    if ($script:Live) { throw "Groups not found: $($missing -join ', '). Run 04-Groups.ps1 -Execute first." }
    Write-Plan "set NTFS permissions on $($s.Path) (inheritance off): Modify $($modify -join ', '); Read $($read -join ', ') - groups do not exist yet"
  }
  else { Set-FolderAcl -Path $s.Path -Desired (New-FolderAcl -Modify $modify -Read $read) }

  $abeMode = if ($s.Abe) { 'AccessBased' } else { 'Unrestricted' }
  $existing = Get-OrNull { Get-SmbShare -Name $s.Name }
  if (-not $existing) {
    Invoke-Change "share $($s.Path) as \\$env:COMPUTERNAME\$($s.Name) (enumeration: $abeMode)" {
      $null = New-SmbShare -Name $s.Name -Path $s.Path -FullAccess 'BUILTIN\Administrators' -ChangeAccess 'NT AUTHORITY\Authenticated Users' -FolderEnumerationMode $abeMode -CachingMode Manual
    } @{ Type = 'SmbShare'; Name = $s.Name }
  }
  elseif ($existing.Path -ne $s.Path) { Write-Step "Share $($s.Name) already exists but points to $($existing.Path), not $($s.Path). Fix it by hand." WARN }
  elseif ([string]$existing.FolderEnumerationMode -ne $abeMode) {
    Invoke-Change "set enumeration on share $($s.Name) to $abeMode" {
      Set-SmbShare -Name $s.Name -FolderEnumerationMode $abeMode -Force
    } @{ Type = 'SmbShareAbe'; Name = $s.Name; Old = [string]$existing.FolderEnumerationMode }
  }
  else { Skip-Step "Share exists: \\$env:COMPUTERNAME\$($s.Name)" }
}
Write-Step 'Next: turn on Shadow Copies (Previous Versions) for the data volume, then copy data with 06b-Copy-Data.ps1.' INFO
`, { pre });
  }

  // ---------------- 06b Copy data ----------------
  function gen06b(m, meta) {
    const copies = m.shares.filter((x) => x.source).map((x) => ({ Name: x.name, Source: x.source, Dest: x.path }));
    const pre = ps`
$Copies = ${psList(copies)}
Assert-Environment -OsType Server
Test-Prereq -Ok ([bool](Get-Command robocopy.exe -ErrorAction SilentlyContinue)) -Blocking -Message 'robocopy.exe not found'`;
    return wrap(meta, ps`
# Copies data and timestamps only (/COPY:DAT): files take the new share's permissions.
# Never deletes anything at the destination (/E only) and never overwrites a newer file on the server (/XO).
# Run once ahead of cutover, then again at cutover to pick up changes. Dry run uses robocopy /L (list only).
if ($Copies.Count -eq 0) { Write-Step 'No shares have a Current source location. Nothing to copy.' INFO }
foreach ($c in $Copies) {
  if (-not (Test-Path -LiteralPath $c.Source)) {
    Write-Step "Source not reachable: $($c.Source). If the old NAS or PC needs its own login, connect first, e.g.: net use $($c.Source) /user:NAS\admin" WARN
    continue
  }
  if (-not (Test-Path -LiteralPath $c.Dest)) { Write-Step "Destination $($c.Dest) does not exist. Run 06-Shares.ps1 -Execute first." WARN; continue }
  $rcLog = Join-Path $LogDir "robocopy-$($c.Name)-$RunId.log"
  $rcArgs = @($c.Source, $c.Dest, '/E', '/COPY:DAT', '/DCOPY:DAT', '/XO', '/XJ', '/R:1', '/W:1', '/MT:16', '/NP', '/NDL', "/LOG:$rcLog")
  if ($script:IsDryRun) {
    # Plain dry run only: list what would be copied (robocopy /L changes nothing)
    $listArgs = $rcArgs + '/L'
    $null = & robocopy.exe @listArgs
    if ($LASTEXITCODE -ge 8) { Write-Step "robocopy list of $($c.Name) failed with exit code $LASTEXITCODE. See $rcLog" WARN }
    else { Write-Step "Files that would be copied for $($c.Name) are listed in $rcLog" INFO }
  }
  Invoke-Change "copy $($c.Source) -> $($c.Dest) (new and changed files only)" {
    $null = & robocopy.exe @rcArgs
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $($c.Name) with exit code $LASTEXITCODE. See $rcLog" }
    Write-Step "Copy log: $rcLog" INFO
  } @{ Type = 'Info'; Description = "Copied $($c.Source) to $($c.Dest). Copies are not removed by undo." }
}
`, { pre });
  }

  // Group Policy helpers shared by the GPO scripts (07, 07b, 07c).
  const GPO_HELPERS = ps`
function Set-GpoBound {
  # Create the GPO if needed and link it to the target OU.
  param([string]$Name, [string]$Target, [string]$Comment)
  $gpoName = $Name; $gpoComment = $Comment; $linkTarget = $Target
  if (Get-OrNull { Get-GPO -Name $gpoName }) { Skip-Step "GPO exists: $gpoName" }
  else { Invoke-Change "create GPO '$gpoName'" { $null = New-GPO -Name $gpoName -Comment $gpoComment } @{ Type = 'Gpo'; Name = $gpoName } }
  $links = Get-OrNull { (Get-GPInheritance -Target $linkTarget).GpoLinks }
  if (@($links | Where-Object { $null -ne $_ } | Where-Object { $_.DisplayName -eq $gpoName }).Count -gt 0) { Skip-Step "GPO '$gpoName' is already linked to $linkTarget" }
  else { Invoke-Change "link GPO '$gpoName' to $linkTarget" { $null = New-GPLink -Name $gpoName -Target $linkTarget -LinkEnabled Yes } @{ Type = 'GpLink'; Name = $gpoName; Target = $linkTarget } }
}
function Set-GpoValue {
  param([string]$Gpo, [string]$Key, [string]$ValueName, [string]$ValueType, $Value)
  $g = $Gpo; $k = $Key; $vn = $ValueName; $vt = $ValueType; $v = $Value
  $cur = Get-OrNull { Get-GPRegistryValue -Name $g -Key $k -ValueName $vn }
  if ($cur -and ([string]$cur.Value) -eq ([string]$v)) { Skip-Step "$($g): $vn is already $v"; return }
  $old = if ($cur) { $cur.Value } else { $null }
  Invoke-Change "$($g): set $k\$vn = $v" {
    $null = Set-GPRegistryValue -Name $g -Key $k -ValueName $vn -Type $vt -Value $v
  } @{ Type = 'GpoRegistry'; Gpo = $g; Key = $k; ValueName = $vn; ValueType = $vt; Old = $old }
}
function ConvertTo-XmlText { param([string]$Text) [System.Security.SecurityElement]::Escape($Text) }
function Get-GppGroupFilter {
  # Item-level targeting: show the item to members of any of these groups. Returns nothing if a group is missing.
  param([string[]]$Groups)
  $filters = ''
  $first = $true
  foreach ($gn in $Groups) {
    $grp = Get-OrNull { Get-ADGroup -Identity $gn }
    if (-not $grp) { return }
    $bool = if ($first) { 'AND' } else { 'OR' }
    $first = $false
    $filters += '<FilterGroup bool="' + $bool + '" not="0" name="' + (ConvertTo-XmlText "$NetBios\$gn") + '" sid="' + $grp.SID.Value + '" userContext="1" primaryGroup="0" localGroup="0"/>'
  }
  return '<Filters>' + $filters + '</Filters>'
}
function Set-GppXml {
  # Write a Group Policy Preferences XML file into a GPO, register its client-side extension and bump the user version.
  param([string]$GpoName, [string]$RelativePath, [scriptblock]$BuildXml, [string]$Extensions, [string]$What)
  $gName = $GpoName; $ext = $Extensions; $label = $What
  $gpo = Get-OrNull { Get-GPO -Name $gName }
  if (-not $gpo) { Write-Plan "write $label into '$gName' once it exists"; return }
  $xml = & $BuildXml
  if (-not $xml) {
    if ($script:Live) { throw "Groups for $label not found. Run 04-Groups.ps1 -Execute first." }
    Write-Plan "write $label into '$gName' once its groups exist"
    return
  }
  $gpoId = '{' + $gpo.Id.ToString().ToUpper() + '}'
  $gpoPath = "\\$Domain\SYSVOL\$Domain\Policies\$gpoId"
  $xmlPath = Join-Path $gpoPath $RelativePath
  $oldXml = if (Test-Path -LiteralPath $xmlPath) { [IO.File]::ReadAllText($xmlPath) } else { $null }
  if ($oldXml -eq $xml) { Skip-Step "$label already up to date in '$gName'"; return }
  Invoke-Change "write $label into '$gName'" {
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $xmlPath)
    [IO.File]::WriteAllText($xmlPath, $xml, (New-Object System.Text.UTF8Encoding($true)))
    $adGpo = Get-ADObject -Identity "CN=$gpoId,CN=Policies,CN=System,$DomainDn" -Properties gPCUserExtensionNames, versionNumber
    $newVersion = [int]$adGpo.versionNumber + 65536
    Set-ADObject -Identity $adGpo -Replace @{ gPCUserExtensionNames = $ext; versionNumber = $newVersion }
    $gptIni = Join-Path $gpoPath 'GPT.INI'
    $ini = [IO.File]::ReadAllText($gptIni) -replace '(?m)^Version=\d+', "Version=$newVersion"
    [IO.File]::WriteAllText($gptIni, $ini, [Text.Encoding]::ASCII)
  } @{ Type = 'GpoFile'; Gpo = $gName; Path = $xmlPath; Old = $oldXml }
}`;
  // Prerequisite variables shared by the GPO scripts
  const gpoPre = (m, generatedAt) => ps`
$Domain = ${psq(m.settings.domainFqdn)}
$DomainDn = ${psq(m.domainDn)}
$NetBios = ${psq(m.settings.netbios)}
$UsersOu = ${psq(m.ou.users)}
$ComputersOu = ${psq(m.ou.computers)}
$Generated = ${psq(generatedAt)}`;

  // ---------------- 07 GPOs ----------------
  function gen07(m, meta) {
    const s = m.settings;
    const prefix = s.rootOu;
    const drives = m.shares.filter((x) => x.drive).map((x) => ({
      Letter: x.drive[0], Path: x.unc, Label: x.name, Groups: [x.rwGroup, x.roGroup].filter(Boolean), Uid: pseudoGuid(s.domainFqdn + '|' + x.name),
    }));
    const lapsBlock = s.lapsEnabled ? ps`

# --- Windows LAPS: unique local admin password per PC, stored in AD
$lapsGpo = ${psq(prefix + ' - LAPS')}
$schemaNc = (Get-ADRootDSE).schemaNamingContext
$hasSchema = [bool](Get-OrNull { Get-ADObject -SearchBase $schemaNc -Filter "lDAPDisplayName -eq 'msLAPS-Password'" })
if ($hasSchema) { Skip-Step 'Windows LAPS schema is already in place' }
else {
  Invoke-Change 'extend the AD schema for Windows LAPS (permanent)' {
    Confirm-Typed -Prompt 'Schema changes are permanent and forest-wide.' -Expected 'UPDATE SCHEMA'
    Update-LapsADSchema -Confirm:$false
  } @{ Type = 'Irreversible'; Description = 'Extended the schema for Windows LAPS (permanent, harmless).' }
}
Invoke-Change "let computers in $ComputersOu write their own LAPS password" {
  $null = Set-LapsADComputerSelfPermission -Identity $ComputersOu
} @{ Type = 'Info'; Description = "Granted LAPS self-permission on $ComputersOu (leave in place)." }
Set-GpoBound -Name $lapsGpo -Target $ComputersOu -Comment 'Windows LAPS, back up to AD'
$lapsKey = 'HKLM\Software\Microsoft\Policies\LAPS'
Set-GpoValue $lapsGpo $lapsKey 'BackupDirectory' DWord 2
Set-GpoValue $lapsGpo $lapsKey 'PasswordAgeDays' DWord 30
Set-GpoValue $lapsGpo $lapsKey 'PasswordLength' DWord 14
Set-GpoValue $lapsGpo $lapsKey 'PasswordComplexity' DWord 4` : '';
    const lapsPre = s.lapsEnabled ? ps`
Test-Prereq -Ok ([bool](Get-Command Update-LapsADSchema -ErrorAction SilentlyContinue)) -Blocking -Message 'Windows LAPS cmdlets not found. Install the April 2023 or later cumulative update on this DC.'` : '';
    const pre = gpoPre(m, meta.generatedAt) + ps`
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('RSAT-AD-PowerShell', 'GPMC')
Import-RequiredModule -Name @('ActiveDirectory', 'GroupPolicy')${lapsPre}
if ($script:Ready) {
  foreach ($o in @($UsersOu, $ComputersOu)) {
    Test-Prereq -Ok ([bool](Get-OrNull { Get-ADOrganizationalUnit -Identity $o })) -Message "OU $o does not exist. Run 03-OUs.ps1 -Execute first."
  }
  Test-Prereq -Ok (Test-Path -LiteralPath "\\$Domain\SYSVOL\$Domain\Policies") -Blocking -Message "SYSVOL is not reachable at \\$Domain\SYSVOL. Check the Netlogon and DFS Replication services; restart if the forest was just created."
}`;
    return wrap(meta, ps`
${GPO_HELPERS}

# --- 1. Password and lockout policy (Default Domain Policy)
$WantPolicy = @{
  MinPasswordLength = ${Number(s.pwMinLength)}; PasswordHistoryCount = ${Number(s.pwHistory)}; ComplexityEnabled = $true
  MaxPasswordAge = (New-TimeSpan -Days ${Number(s.pwMaxAgeDays)}); LockoutThreshold = ${Number(s.lockoutThreshold)}
  LockoutDuration = (New-TimeSpan -Minutes ${Number(s.lockoutMinutes)}); LockoutObservationWindow = (New-TimeSpan -Minutes ${Number(s.lockoutMinutes)})
}
$curPolicy = Get-ADDefaultDomainPasswordPolicy -Identity $Domain
$policyChanges = @{}; $policyOld = @{}
foreach ($k in $WantPolicy.Keys) {
  if ([string]$curPolicy.$k -ne [string]$WantPolicy[$k]) { $policyChanges[$k] = $WantPolicy[$k]; $policyOld[$k] = [string]$curPolicy.$k }
}
if ($policyChanges.Count -eq 0) { Skip-Step 'Password and lockout policy already as planned' }
else {
  $what = ($policyChanges.Keys | Sort-Object | ForEach-Object { '{0} {1} -> {2}' -f $_, $policyOld[$_], $policyChanges[$_] }) -join ', '
  Invoke-Change "set domain password policy: $what" {
    Set-ADDefaultDomainPasswordPolicy -Identity $Domain @policyChanges
  } @{ Type = 'PasswordPolicy'; Old = $policyOld }
}

# --- 2. Drive maps (Group Policy Preferences, shown only to members of the share's groups)
$DriveMaps = ${psList(drives)}
$driveGpoName = ${psq(prefix + ' - Drive Maps')}
if ($DriveMaps.Count -eq 0) { Write-Step 'No shares have a drive letter; skipping drive maps.' INFO }
else {
  Set-GpoBound -Name $driveGpoName -Target $UsersOu -Comment 'Mapped drives by group membership'
  $buildDrives = {
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($d in $DriveMaps) {
      $filter = Get-GppGroupFilter -Groups $d.Groups
      if (-not $filter) { return }
      $parts.Add('<Drive clsid="{935D1B74-9CB8-4e3c-9914-7DD559B7A417}" name="' + $d.Letter + ':" status="' + $d.Letter + ':" image="2" changed="' + $Generated + '" uid="' + $d.Uid + '" bypassErrors="1">' +
        '<Properties action="U" thisDrive="NOCHANGE" allDrives="NOCHANGE" userName="" path="' + (ConvertTo-XmlText $d.Path) + '" label="' + (ConvertTo-XmlText $d.Label) + '" persistent="0" useLetter="1" letter="' + $d.Letter + '"/>' +
        $filter + '</Drive>')
    }
    '<?xml version="1.0" encoding="utf-8"?>' + [Environment]::NewLine + '<Drives clsid="{8FDDCC1A-0C3C-43cd-A6B4-71A6DF20DA8C}">' + ($parts -join '') + '</Drives>'
  }
  Set-GppXml -GpoName $driveGpoName -RelativePath 'User\Preferences\Drives\Drives.xml' -BuildXml $buildDrives -What "$($DriveMaps.Count) drive maps" -Extensions '[{00000000-0000-0000-0000-000000000000}{2EA1A81B-48E5-45E9-8BB7-A6E3AC170006}][{5794DAFD-BE60-433F-88A2-1A31939AC01F}{2EA1A81B-48E5-45E9-8BB7-A6E3AC170006}]'
}

# --- 3. Security baseline for PCs
$baseGpo = ${psq(prefix + ' - Security Baseline')}
Set-GpoBound -Name $baseGpo -Target $ComputersOu -Comment 'Screen lock, SMBv1 off, firewall on, Windows Update'
Set-GpoValue $baseGpo 'HKLM\Software\Microsoft\Windows\CurrentVersion\Policies\System' 'InactivityTimeoutSecs' DWord ${Number(s.screenLockSeconds)}
Set-GpoValue $baseGpo 'HKLM\SYSTEM\CurrentControlSet\Services\LanmanServer\Parameters' 'SMB1' DWord 0
foreach ($fwProfile in 'DomainProfile', 'PrivateProfile', 'PublicProfile') {
  Set-GpoValue $baseGpo "HKLM\SOFTWARE\Policies\Microsoft\WindowsFirewall\$fwProfile" 'EnableFirewall' DWord 1
}
$wu = 'HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'
Set-GpoValue $baseGpo $wu 'NoAutoUpdate' DWord 0
Set-GpoValue $baseGpo $wu 'AUOptions' DWord 4
Set-GpoValue $baseGpo $wu 'ScheduledInstallDay' DWord 0
Set-GpoValue $baseGpo $wu 'ScheduledInstallTime' DWord 3${lapsBlock}

# --- Back up all GPOs
if ($script:Live) {
  $backupDir = Join-Path $PSScriptRoot "gpo-backups\$RunId"
  $null = New-Item -ItemType Directory -Force -Path $backupDir
  $null = Backup-GPO -All -Path $backupDir
  Write-Step "All GPOs backed up to $backupDir" OK
}
else { Write-Step 'Will back up all GPOs (Backup-GPO -All) after the changes' INFO }
Write-Step 'Printers are not automated: deploy them with Print Management or a GPO by hand.' INFO
`, { pre });
  }

  // ---------------- 08 Join client ----------------
  function gen08(m, meta) {
    const s = m.settings;
    if (s.pcJoin === 'entra') return gen08Entra(m, meta);
    const profwiz = s.profileTool === 'forensitCorporate';
    const pcs = m.pcs.map((p) => Object.assign({ Current: p.currentName, New: p.newName, User: p.user }, profwiz ? { Local: p.localUser || '', UserSam: p.userSam || '' } : {}));
    const profwizPre = profwiz ? ps`
$csNow = Get-CimInstance Win32_ComputerSystem
if ($csNow.PartOfDomain -and $csNow.Domain -eq $Domain) {
  # Second run (after the join): the profile migration needs Profwiz
  Test-Prereq -Ok (Test-Path -LiteralPath $ProfwizPath) -Message "Profwiz.exe not found at $ProfwizPath. Copy Profwiz.exe and your Profwiz.config licence file there."
}` : '';
    const profileStep = profwiz ? ps`
  # --- Profile migration with ForensiT User Profile Wizard (Corporate Edition, migration only: the PC is already joined)
  $doneMarker = Join-Path $LogDir ('profwiz-' + $pc.New + '.done')
  if (-not $pc.Local -or -not $pc.UserSam) { Write-Step 'No local username or no matching domain user for this PC on the PCs tab; migrate the profile by hand.' WARN }
  elseif (Test-Path -LiteralPath $doneMarker) { Skip-Step "Profile already migrated ($doneMarker)" }
  else {
    Invoke-Change "migrate local profile '$($pc.Local)' to $NetBios\$($pc.UserSam) with Profwiz, then disable the local account" {
      $pwLog = Join-Path $LogDir ('profwiz-' + $pc.New + '-' + $RunId + '.log')
      $pwArgs = @('/DOMAIN', $NetBios, '/TARGETACCOUNT', $pc.UserSam, '/SOURCEACCOUNT', $pc.Local, '/NOJOIN', '/NOREBOOT', '/DISABLE', '/LOG', ('"' + $pwLog + '"'))
      $proc = Start-Process -FilePath $ProfwizPath -ArgumentList $pwArgs -Wait -PassThru
      if ($proc.ExitCode -ne 0) { throw "Profwiz ended with code $($proc.ExitCode). See $pwLog" }
      Set-Content -LiteralPath $doneMarker -Value (Get-Date).ToString('s')
      Write-Step 'Profile migrated. Restart the PC, then have the user sign in with their domain account.' WARN
    } @{ Type = 'Info'; Description = "Migrated profile $($pc.Local) to $NetBios\$($pc.UserSam) with Profwiz. To undo: re-enable the local account and restore the profile backup." }
  }` : ps`
  Write-Step 'Next: move the local profile to the domain profile (for example with ForensiT User Profile Wizard), then have the user log in and check drives, printers, email and apps.' INFO`;
    const lapsCheck = s.lapsEnabled ? ps`
if (-not (Get-Command Get-LapsDiagnostics -ErrorAction SilentlyContinue)) { Write-Step 'Windows LAPS is not on this PC yet. Install the April 2023 or later cumulative update so the LAPS policy applies.' WARN }` : '';
    const pre = ps`
# Run on EACH PC as a local administrator: once to join (then restart), then again after restart.
$Domain = ${psq(s.domainFqdn)}
$NetBios = ${psq(s.netbios)}
$ComputersOu = ${psq(m.ou.computers)}
$LocalAdminGroup = ${psq(s.localAdminGroup)}
$Pcs = ${psList(pcs)}
Assert-Environment -OsType Client
Import-RequiredModule -Name @('Microsoft.PowerShell.LocalAccounts', 'DnsClient')${profwizPre}
$os = Get-CimInstance Win32_OperatingSystem
Test-Prereq -Ok ($os.Caption -notmatch 'Home') -Blocking -Message "$($os.Caption) cannot join a domain. Upgrade to Pro first."
$pendingReboot = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
if ($pendingReboot) { Write-Step 'A restart is pending on this PC. Restart before joining.' WARN }${lapsCheck}`;
    return wrap(meta, ps`
if ($os.Caption -match 'Home') { throw "$($os.Caption) cannot join a domain. Upgrade to Pro first." }
$me = $env:COMPUTERNAME
$pc = $Pcs | Where-Object { $_.Current -eq $me -or $_.New -eq $me } | Select-Object -First 1
if (-not $pc) { throw "$me is not on the PCs list. Add it to the PCs tab and generate the scripts again." }
Write-Step "This PC: $me -> $($pc.New) (user: $($pc.User)); $($os.Caption)" INFO

$cs = Get-CimInstance Win32_ComputerSystem
$joined = $cs.PartOfDomain -and $cs.Domain -eq $Domain
if ($joined) { Skip-Step "Already joined to $Domain" }
elseif ($cs.PartOfDomain) { throw "This PC is joined to another domain ($($cs.Domain)). Handle it by hand." }
else {
  $srv = Get-OrNull { Resolve-DnsName -Name "_ldap._tcp.dc._msdcs.$Domain" -Type SRV -DnsOnly }
  if (-not $srv) { throw "Cannot find a domain controller for $Domain in DNS. Point this PC's DNS at the DC (DHCP option or static)." }
  $bl = Get-OrNull { Get-BitLockerVolume -MountPoint $env:SystemDrive }
  if ($bl -and [string]$bl.ProtectionStatus -eq 'On') { Write-Step 'BitLocker is on. Check the recovery key is saved before you continue.' WARN }
  Write-Step "Back up the user's profile and data before joining." WARN
  Invoke-Change "join $Domain as $($pc.New) in $ComputersOu (restart needed)" {
    $cred = Get-Credential -Message "Account allowed to join $Domain (for example $NetBios\Administrator)"
    $join = @{ DomainName = $Domain; OUPath = $ComputersOu; Credential = $cred; Force = $true }
    if ($me -ne $pc.New) { $join.NewName = $pc.New }
    Add-Computer @join
  } @{ Type = 'Info'; Description = "Joined $Domain as $($pc.New). To undo: Remove-Computer, then rename back." }
  if ($script:Live) { Write-Step 'Restart the PC, log in as a local admin, then run this script again with -Execute.' WARN }
}

if ($joined) {
  $member = "$NetBios\$LocalAdminGroup"
  $has = Get-OrNull { Get-LocalGroupMember -Group 'Administrators' | Where-Object { $_.Name -eq $member } }
  if ($has) { Skip-Step "$member is already a local administrator" }
  else {
    Invoke-Change "add $member to the local Administrators group" {
      Add-LocalGroupMember -Group 'Administrators' -Member $member
    } @{ Type = 'LocalGroupMember'; Group = 'Administrators'; Member = $member }
  }
${profileStep}${s.pcJoin === 'hybrid' ? HYBRID_CHECK : ''}
}
`, { pre, exampleArgs: '', params: profwiz ? [ps`[string]$ProfwizPath = ${psq(s.profwizPath)}`] : [] });
  }

  // Hybrid join happens by itself after the computer object syncs; this only reports the state.
  const HYBRID_CHECK = ps`
  $dsreg = (dsregcmd /status | Out-String)
  if ($dsreg -match 'AzureAdJoined\s*:\s*YES') { Write-Step 'Entra hybrid join: done' OK }
  else { Write-Step 'Entra hybrid join: not yet. It completes on its own after the computer syncs (up to 30 minutes) and a user signs in. Check later with: dsregcmd /status' INFO }`;

  // Entra join instead of AD join: rename the PC, check the join state, print the join steps.
  function gen08Entra(m, meta) {
    const s = m.settings;
    const pcs = m.pcs.map((p) => ({ Current: p.currentName, New: p.newName, User: p.user }));
    const pre = ps`
# Run on EACH PC as a local administrator. This PC joins Microsoft Entra ID, not the AD domain:
# Group Policy does not reach it; manage it with Intune.
$TenantId = ${psq(s.tenantId || '')}
$TenantDomain = ${psq(s.tenantDomain || s.upnSuffix)}
$Pcs = ${psList(pcs)}
Assert-Environment -OsType Client
$os = Get-CimInstance Win32_OperatingSystem
Test-Prereq -Ok ($os.Caption -notmatch 'Home') -Blocking -Message "$($os.Caption) cannot join Microsoft Entra ID. Upgrade to Pro first."
Test-Prereq -Ok ([bool](Get-Command dsregcmd -ErrorAction SilentlyContinue)) -Blocking -Message 'dsregcmd is missing; this Windows version cannot join Entra ID.'`;
    return wrap(meta, ps`
$me = $env:COMPUTERNAME
$pc = $Pcs | Where-Object { $_.Current -eq $me -or $_.New -eq $me } | Select-Object -First 1
if (-not $pc) { throw "$me is not on the PCs list. Add it to the PCs tab and generate the scripts again." }
Write-Step "This PC: $me -> $($pc.New) (user: $($pc.User)); $($os.Caption)" INFO
$cs = Get-CimInstance Win32_ComputerSystem
if ($cs.PartOfDomain) { Write-Step "This PC is joined to the AD domain $($cs.Domain). Entra join needs it out of the domain first (Remove-Computer), done by hand." WARN }

$dsreg = (dsregcmd /status | Out-String)
$joined = $dsreg -match 'AzureAdJoined\s*:\s*YES'
if ($me -ne $pc.New) {
  Invoke-Change "rename this PC to $($pc.New) (restart needed)" {
    Rename-Computer -NewName $pc.New -Force
  } @{ Type = 'Info'; Description = "Renamed $me to $($pc.New). To undo: Rename-Computer -NewName $me" }
} else { Skip-Step "PC is already named $($pc.New)" }

if ($joined) { Skip-Step 'Already joined to Microsoft Entra ID' }
else {
  $bl = Get-OrNull { Get-BitLockerVolume -MountPoint $env:SystemDrive }
  if ($bl -and [string]$bl.ProtectionStatus -eq 'On') { Write-Step 'BitLocker is on. Check the recovery key is saved before you continue.' WARN }
  Write-Step "Back up the user's profile and data first." WARN
  Write-Step "Join by hand (it needs the user's sign-in): Settings > Accounts > Access work or school > Connect > Join this device to Microsoft Entra ID, then sign in as the user (@$TenantDomain)." INFO
  Write-Step 'Or enrol with Windows Autopilot or a provisioning package from Intune. Then run this script again to confirm: AzureAdJoined should be YES.' INFO
}
Write-Step 'Next: move the local profile to the new Entra profile, then have the user sign in and check OneDrive, email, printers and apps.' INFO
`, { pre, exampleArgs: '' });
  }

  // ---------------- 09 Entra sync prep (Entra Connect or Cloud Sync, any tenant) ----------------
  function cloudDomainList(s) {
    return G.parseCloudDomains(s.cloudDomains).map((d) => ({ Domain: d.domain, Auth: d.auth, Idp: d.idp, SignInUrl: d.signInUrl }));
  }
  function gen09(m, meta) {
    const s = m.settings;
    const toolName = s.syncTool === 'cloudSync' ? 'Microsoft Entra Cloud Sync (provisioning agent)' : 'Microsoft Entra Connect Sync';
    const pre = ps`
# Readiness check before installing ${toolName}. Run it on the server that will host it.
# It changes nothing in AD. With -Execute it only turns on TLS 1.2 for .NET if that is missing.
$Domain = ${psq(s.domainFqdn)}
$UpnSuffix = ${psq(s.upnSuffix)}
$UsersOu = ${psq(m.ou.users)}
$SyncTool = ${psq(s.syncTool)}
$TenantMode = ${psq(s.tenantMode)}
$TenantId = ${psq(s.tenantId || '')}
$TenantDomain = ${psq(s.tenantDomain || '')}
$PcJoin = ${psq(s.pcJoin)}
$FederationPlan = ${psq(s.federationPlan)}
$CloudDomains = ${psList(cloudDomainList(s))}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain -AllowMember
Assert-Feature -Name @('RSAT-AD-PowerShell')
Import-RequiredModule -Name @('ActiveDirectory')
if (-not $TenantId) { Write-Step 'Tenant ID is not set in the builder. Fill it in so the sign-in goes to the right tenant.' WARN }`;
    return wrap(meta, ps`
Write-Step "Sync tool: $SyncTool. Tenant: $(if ($TenantDomain) { $TenantDomain } else { $TenantId }) ($TenantMode)" INFO

# --- Host requirements
$installType = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').InstallationType
if ($SyncTool -eq 'connect' -and $installType -eq 'Server Core') { Write-Step 'Entra Connect needs Windows Server with Desktop Experience, not Server Core.' WARN }
$netRelease = Get-OrNull { Get-ItemPropertyValue 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -Name Release }
if (-not $netRelease -or [int]$netRelease -lt 461808) { Write-Step '.NET Framework 4.7.2 or later is needed. Install it from Windows Update.' WARN } else { Write-Step ".NET Framework release $netRelease is OK" INFO }
$memGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
if ($memGb -lt 4) { Write-Step "This server has $memGb GB RAM; the sync software needs at least 4 GB." WARN }
$policy = Get-ExecutionPolicy -Scope LocalMachine
if ([string]$policy -in 'Restricted', 'AllSigned') { Write-Step "Execution policy is $policy. The installer needs RemoteSigned or Unrestricted: Set-ExecutionPolicy RemoteSigned -Scope LocalMachine" WARN }
if ($SyncTool -eq 'cloudSync') {
  # The provisioning agent creates a gMSA, which needs a KDS root key
  $kds = Get-OrNull { Get-KdsRootKey }
  if (-not $kds) { Write-Step 'No KDS root key: the Cloud Sync agent needs one for its gMSA. Create it first: Add-KdsRootKey -EffectiveImmediately (then wait 10 hours, or follow Microsoft guidance for a single-DC domain).' WARN }
  else { Write-Step 'KDS root key exists (needed for the Cloud Sync agent gMSA)' INFO }
  Write-Step 'Cloud Sync needs outbound HTTPS (443) to *.msappproxy.net and *.servicebus.windows.net from this server.' INFO
}
foreach ($netKey in 'HKLM:\SOFTWARE\Microsoft\.NETFramework\v4.0.30319', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\.NETFramework\v4.0.30319') {
  foreach ($valueName in 'SchUseStrongCrypto', 'SystemDefaultTlsVersions') {
    $have = Get-OrNull { Get-ItemPropertyValue -Path $netKey -Name $valueName }
    if ($have -eq 1) { Skip-Step "TLS 1.2 setting $valueName already on in $netKey" }
    else {
      Invoke-Change "turn on TLS 1.2 for .NET: set $netKey $valueName = 1" {
        if (-not (Test-Path -LiteralPath $netKey)) { $null = New-Item -Path $netKey -Force }
        $null = New-ItemProperty -Path $netKey -Name $valueName -Value 1 -PropertyType DWord -Force
      } @{ Type = 'RegistryValue'; Path = $netKey; Name = $valueName; Old = $have }
    }
  }
}

# --- Users to sync
$users = @(Get-ADUser -SearchBase $UsersOu -Filter * -Properties mail, proxyAddresses, displayName)
Write-Step "$($users.Count) users found under $UsersOu" INFO
$domainFor = @{}
foreach ($d in $CloudDomains) { $domainFor[$d.Domain.ToLower()] = $d }
$report = foreach ($u in $users) {
  $problems = @()
  if (-not $u.UserPrincipalName) { $problems += 'no UPN' }
  else {
    $suffix = ($u.UserPrincipalName -split '@')[-1].ToLower()
    if ($u.UserPrincipalName -notlike "*@$UpnSuffix") { $problems += "UPN is not @$UpnSuffix" }
    if ($u.UserPrincipalName -match '[^A-Za-z0-9.@_''+-]') { $problems += 'UPN has characters Entra will reject' }
    if ($CloudDomains.Count -gt 0 -and -not $domainFor.ContainsKey($suffix)) { $problems += "@$suffix is not a verified domain in the tenant (they would sign in as @onmicrosoft.com)" }
  }
  if (-not $u.mail) { $problems += 'no mail attribute' }
  if (@($u.proxyAddresses | Where-Object { $_ -clike 'SMTP:*' }).Count -ne 1) { $problems += 'needs exactly one primary SMTP: proxy address' }
  if (-not $u.displayName) { $problems += 'no display name' }
  [pscustomobject]@{ SamAccountName = $u.SamAccountName; UPN = $u.UserPrincipalName; Mail = $u.mail; Problems = ($problems -join '; ') }
}
$dupes = @($users | ForEach-Object { $_.proxyAddresses } | Where-Object { $_ } | Group-Object { $_.ToLower() } | Where-Object { $_.Count -gt 1 })
foreach ($d in $dupes) { Write-Step "Proxy address $($d.Name) is used by more than one user" WARN }
$bad = @($report | Where-Object { $_.Problems })
foreach ($b in $bad) { Write-Step "$($b.SamAccountName): $($b.Problems)" WARN }
if ($bad.Count -eq 0 -and $dupes.Count -eq 0) { Write-Step 'All users look ready to sync' OK }
$csv = Join-Path $LogDir "entra-readiness-$RunId.csv"
$report | Export-Csv -NoTypeInformation -Path $csv
Write-Step "Report: $csv" INFO

# --- Federated domains: sign-in goes to the federation server, not Entra
$bySuffix = @($users | Where-Object { $_.UserPrincipalName } | Group-Object { ($_.UserPrincipalName -split '@')[-1].ToLower() })
foreach ($g in $bySuffix) {
  $d = $domainFor[$g.Name]
  if ($d -and $d.Auth -eq 'Federated') {
    $idp = if ($d.Idp) { $d.Idp } else { 'its identity provider' }
    Write-Step "$($g.Count) users are on @$($g.Name), which is federated to $idp$(if ($d.SignInUrl) { " ($($d.SignInUrl))" }). Their Microsoft 365 sign-in goes there: the account in $idp must match (ImmutableId / UPN claim) or sign-in fails after sync." WARN
    if ($FederationPlan -eq 'managed') { Write-Step "Plan: move @$($g.Name) to managed sign-in (Password Hash Sync) after these users sync. See README." INFO }
  }
}

# --- Hybrid join: the service connection point must exist
if ($PcJoin -eq 'hybrid') {
  $configNc = (Get-ADRootDSE).configurationNamingContext
  $scp = Get-OrNull { Get-ADObject -Identity "CN=62a0ff2e-97b9-4513-943f-0d221bd30080,CN=Device Registration Configuration,CN=Services,$configNc" -Properties keywords }
  if ($scp) { Write-Step "Hybrid join service connection point found: $(@($scp.keywords) -join ', ')" OK }
  else { Write-Step 'Hybrid join is not set up yet: in the Entra Connect wizard choose Configure device options > Configure Hybrid Microsoft Entra join, and sync the Computers OU.' WARN }
}

# --- Next steps
Write-Step 'Existing cloud users: they must have the same UPN or primary SMTP address (soft match), or run 09b first (hard match), so accounts match instead of duplicating.' INFO
if ($SyncTool -eq 'cloudSync') {
  Write-Step "Then install the Microsoft Entra provisioning agent from Entra admin centre > Entra Connect > Cloud Sync, sign in to the tenant, and create a configuration for $Domain scoped to the OU $UsersOu with Password Hash Sync on." INFO
  if ($TenantMode -eq 'shared') { Write-Step 'Shared tenant: each office gets its own Cloud Sync configuration. Check no other office uses the same UPN suffix for different people.' INFO }
} else {
  Write-Step "Then install Entra Connect Sync from the Entra admin centre with Password Hash Sync, filtered to the OU $UsersOu. Only one active Entra Connect server is allowed per tenant. A restart is needed after the TLS change." INFO
}
`, { pre });
  }

  // ---------------- 09b Match existing cloud users (hard match) ----------------
  function gen09b(m, meta) {
    const s = m.settings;
    const list = m.users.filter((u) => u.immutableId).map((u) => ({ Sam: u.sam, Upn: u.upn, CloudUpn: u.cloudUpn || '', Anchor: u.immutableId }));
    const pre = ps`
# Hard match: copy each existing cloud account's ImmutableId into the new AD user's mS-DS-ConsistencyGuid,
# so the first sync takes over that cloud account instead of making a new one. Run BEFORE the first sync.
# Users without an ImmutableId are left to match by email (soft match).
$Domain = ${psq(s.domainFqdn)}
$Users = ${psList(list)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain -AllowMember
Assert-Feature -Name @('RSAT-AD-PowerShell')
Import-RequiredModule -Name @('ActiveDirectory')`;
    return wrap(meta, ps`
Write-Step "$($Users.Count) users have an ImmutableId to stamp" INFO
Write-Step 'Before the first sync from this forest, the old sync for these users must stop without deleting them in the cloud (for example, switch their source of authority to the cloud). Otherwise both directories fight over the same account.' WARN
foreach ($u in $Users) {
  $adUser = Get-OrNull { Get-ADUser -Identity $u.Sam -Properties 'mS-DS-ConsistencyGuid', objectGUID }
  if (-not $adUser) { Write-Step "$($u.Sam) is not in AD yet. Run 05 first." WARN; continue }
  $want = [Convert]::FromBase64String($u.Anchor)
  $have = $adUser.'mS-DS-ConsistencyGuid'
  $haveText = if ($have) { [Convert]::ToBase64String([byte[]]$have) } else { '' }
  if ($haveText -eq $u.Anchor) { Skip-Step "$($u.Sam) already carries anchor $($u.Anchor)" ; continue }
  if ($haveText) { Write-Step "$($u.Sam) already has a different anchor ($haveText). It may have synced already; not changed. Check it by hand." WARN; continue }
  Invoke-Change "set mS-DS-ConsistencyGuid on $($u.Sam) to $($u.Anchor) (takes over cloud account $($u.CloudUpn))" {
    Set-ADUser -Identity $u.Sam -Replace @{ 'mS-DS-ConsistencyGuid' = $want }
  } @{ Type = 'ConsistencyGuid'; Sam = $u.Sam; Old = $haveText }
}
Write-Step 'After the first sync, check each matched user in the Entra admin centre shows "On-premises sync enabled: Yes" with no duplicate account. If the tenant blocks takeover by hard match, the sync reports an error for that user instead of making a duplicate.' INFO
`, { pre });
  }

  // ---------------- 99 Undo ----------------
  function gen99(m, meta) {
    const pre = ps`
Assert-Environment -OsType Any
Test-Prereq -Ok (Test-Path -LiteralPath $ManifestPath) -Blocking -Message "manifest $ManifestPath not found"
$parsed = if (Test-Path -LiteralPath $ManifestPath) { Get-Content -Raw -LiteralPath $ManifestPath | ConvertFrom-Json } else { @() }
$entries = @(foreach ($item in $parsed) { $item })   # Windows PowerShell 5.1 returns a JSON array as one object
# Load only the modules this manifest needs
$moduleFor = @{
  OU = 'ActiveDirectory'; ComputersContainer = 'ActiveDirectory'; Group = 'ActiveDirectory'; GroupMember = 'ActiveDirectory'
  User = 'ActiveDirectory'; UserAttr = 'ActiveDirectory'; UserProxy = 'ActiveDirectory'; UpnSuffix = 'ActiveDirectory'; PasswordPolicy = 'ActiveDirectory'
  SmbShare = 'SmbShare'; SmbShareAbe = 'SmbShare'; DnsForwarders = 'DnsServer'
  DhcpAuth = 'DhcpServer'; DhcpScope = 'DhcpServer'; DhcpScopeState = 'DhcpServer'
  Gpo = 'GroupPolicy'; GpLink = 'GroupPolicy'; GpoRegistry = 'GroupPolicy'; LocalGroupMember = 'Microsoft.PowerShell.LocalAccounts'
  ServiceAccount = 'ActiveDirectory'; Printer = 'PrintManagement'; PrinterPort = 'PrintManagement'; DhcpReservation = 'DhcpServer'
  WBPolicy = 'WindowsServerBackup'; ScheduledTask = 'ScheduledTasks'; ConsistencyGuid = 'ActiveDirectory'
}
$needed = @($entries | ForEach-Object { $moduleFor[[string]$_.Type] } | Where-Object { $_ } | Sort-Object -Unique)
if ($needed.Count -gt 0) { Import-RequiredModule -Name $needed }`;
    return wrap(meta, ps`
[array]::Reverse($entries)
Write-Step "$($entries.Count) recorded changes in $ManifestPath; undoing newest first" INFO
foreach ($e in $entries) { Write-Step ("  {0} {1}" -f $e.Type, (($e.PSObject.Properties | Where-Object { $_.Name -notin 'Type', 'Old', 'OldSddl', 'At', 'Paths' } | ForEach-Object { '{0}={1}' -f $_.Name, $_.Value }) -join ' ')) INFO }
Confirm-Typed -Prompt 'This reverses the changes listed above.' -Expected 'I CONFIRM CHANGE'

$ldapName = @{ Department = 'department'; Title = 'title'; EmailAddress = 'mail'; DisplayName = 'displayName'; Manager = 'manager' }
foreach ($e in $entries) {
  try {
    switch ($e.Type) {
      'OU' {
        Invoke-Change "remove OU $($e.DN) (only if empty)" {
          Set-ADObject -Identity $e.DN -ProtectedFromAccidentalDeletion $false
          Remove-ADOrganizationalUnit -Identity $e.DN -Confirm:$false
        }
      }
      'ComputersContainer' { Invoke-Change "send new computers back to $($e.Old)" { $null = & redircmp.exe $e.Old; if ($LASTEXITCODE -ne 0) { throw 'redircmp failed' } } }
      'Group' { Invoke-Change "delete group $($e.Name)" { Remove-ADGroup -Identity $e.Name -Confirm:$false } }
      'GroupMember' { Invoke-Change "remove $($e.Member) from $($e.Group)" { Remove-ADGroupMember -Identity $e.Group -Members $e.Member -Confirm:$false } }
      'User' { Invoke-Change "delete user $($e.Sam)" { Remove-ADUser -Identity $e.Sam -Confirm:$false } }
      'ConsistencyGuid' {
        if ($e.Old) { Invoke-Change "set mS-DS-ConsistencyGuid on $($e.Sam) back to $($e.Old)" { Set-ADUser -Identity $e.Sam -Replace @{ 'mS-DS-ConsistencyGuid' = [Convert]::FromBase64String([string]$e.Old) } } }
        else { Invoke-Change "clear mS-DS-ConsistencyGuid on $($e.Sam)" { Set-ADUser -Identity $e.Sam -Clear 'mS-DS-ConsistencyGuid' } }
      }
      'UserAttr' {
        foreach ($p in $e.Old.PSObject.Properties) {
          $attrName = $p.Name; $attrValue = [string]$p.Value
          if (-not $attrValue) { Invoke-Change "clear $attrName on $($e.Sam)" { Set-ADUser -Identity $e.Sam -Clear $ldapName[$attrName] } }
          elseif ($attrName -eq 'Manager') { Invoke-Change "set manager of $($e.Sam) back to $attrValue" { Set-ADUser -Identity $e.Sam -Manager $attrValue } }
          else { Invoke-Change "set $attrName on $($e.Sam) back to '$attrValue'" { $restore = @{ $attrName = $attrValue }; Set-ADUser -Identity $e.Sam @restore } }
        }
      }
      'UserProxy' { Invoke-Change "clear proxyAddresses on $($e.Sam)" { Set-ADUser -Identity $e.Sam -Clear proxyAddresses } }
      'Folder' {
        if (Get-ChildItem -LiteralPath $e.Path -Force -ErrorAction SilentlyContinue | Select-Object -First 1) { Write-Step "Folder $($e.Path) is not empty; left in place" WARN }
        else { Invoke-Change "delete empty folder $($e.Path)" { Remove-Item -LiteralPath $e.Path } }
      }
      'Acl' {
        if (-not $e.OldSddl) { Write-Step "No earlier permissions recorded for $($e.Path)" WARN }
        else {
          Invoke-Change "restore earlier permissions on $($e.Path)" {
            $acl = Get-Acl -LiteralPath $e.Path
            $acl.SetSecurityDescriptorSddlForm($e.OldSddl, 'Access')
            Set-Acl -LiteralPath $e.Path -AclObject $acl
          }
        }
      }
      'SmbShare' { Invoke-Change "remove share $($e.Name) (data stays)" { Remove-SmbShare -Name $e.Name -Force } }
      'SmbShareAbe' { Invoke-Change "set enumeration on $($e.Name) back to $($e.Old)" { Set-SmbShare -Name $e.Name -FolderEnumerationMode $e.Old -Force } }
      'DnsForwarders' {
        $oldFw = @($e.Old | Where-Object { $_ })
        if ($oldFw.Count -gt 0) { Invoke-Change "set DNS forwarders back to $($oldFw -join ', ')" { $null = Set-DnsServerForwarder -IPAddress $oldFw -PassThru } }
        else { Invoke-Change 'remove DNS forwarders' { Get-DnsServerForwarder | ForEach-Object { $_.IPAddress } | Where-Object { $_ } | ForEach-Object { Remove-DnsServerForwarder -IPAddress $_ -Force } } }
      }
      'Ntp' {
        $sync = if ($e.OldType -eq 'NT5DS') { 'domhier' } else { 'manual' }
        Invoke-Change "set time source back to '$($e.OldPeers)' ($($e.OldType))" {
          $null = & w32tm.exe /config "/manualpeerlist:$($e.OldPeers)" "/syncfromflags:$sync" /update
          Restart-Service w32time
        }
      }
      'UpnSuffix' { Invoke-Change "remove UPN suffix $($e.Suffix)" { Set-ADForest -Identity (Get-ADForest) -UPNSuffixes @{ Remove = $e.Suffix } } }
      'DhcpAuth' { Invoke-Change "unauthorise DHCP server $($e.DnsName)" { Remove-DhcpServerInDC -DnsName $e.DnsName -IPAddress $e.Ip } }
      'DhcpScope' { Invoke-Change "delete DHCP scope $($e.ScopeId)" { Remove-DhcpServerv4Scope -ScopeId $e.ScopeId -Force } }
      'DhcpScopeState' { Invoke-Change "set DHCP scope $($e.ScopeId) back to $($e.Old)" { Set-DhcpServerv4Scope -ScopeId $e.ScopeId -State $e.Old } }
      'PasswordPolicy' {
        $restore = @{}
        foreach ($p in $e.Old.PSObject.Properties) {
          $restore[$p.Name] = switch -Regex ($p.Name) {
            'Age|Duration|Window' { [TimeSpan]::Parse([string]$p.Value) }
            'Complexity' { [bool]::Parse([string]$p.Value) }
            default { [int]$p.Value }
          }
        }
        Invoke-Change 'restore the earlier domain password policy' { Set-ADDefaultDomainPasswordPolicy -Identity (Get-ADDomain).DNSRoot @restore }
      }
      'Gpo' { Invoke-Change "delete GPO '$($e.Name)'" { Remove-GPO -Name $e.Name -Confirm:$false } }
      'GpLink' { Invoke-Change "unlink GPO '$($e.Name)' from $($e.Target)" { $null = Remove-GPLink -Name $e.Name -Target $e.Target } }
      'GpoRegistry' {
        if ($null -eq $e.Old) { Invoke-Change "remove $($e.ValueName) from GPO '$($e.Gpo)'" { $null = Remove-GPRegistryValue -Name $e.Gpo -Key $e.Key -ValueName $e.ValueName } }
        else { Invoke-Change "set $($e.ValueName) in GPO '$($e.Gpo)' back to $($e.Old)" { $null = Set-GPRegistryValue -Name $e.Gpo -Key $e.Key -ValueName $e.ValueName -Type $e.ValueType -Value $e.Old } }
      }
      'GpoFile' {
        if ($null -eq $e.Old) { Invoke-Change "delete $($e.Path)" { if (Test-Path -LiteralPath $e.Path) { Remove-Item -LiteralPath $e.Path } } }
        else { Invoke-Change "restore earlier $($e.Path)" { [IO.File]::WriteAllText($e.Path, $e.Old, (New-Object System.Text.UTF8Encoding($true))) } }
      }
      'RegistryValue' {
        if ($null -eq $e.Old) { Invoke-Change "remove $($e.Name) from $($e.Path)" { Remove-ItemProperty -Path $e.Path -Name $e.Name } }
        else { Invoke-Change "set $($e.Path) $($e.Name) back to $($e.Old)" { Set-ItemProperty -Path $e.Path -Name $e.Name -Value $e.Old } }
      }
      'SecretFile' {
        foreach ($sp in @($e.Paths)) { if (Test-Path -LiteralPath $sp) { $secretPath = $sp; Invoke-Change "delete $secretPath" { Remove-Item -LiteralPath $secretPath -Force } } }
      }
      'ServiceAccount' { Invoke-Change "delete gMSA $($e.Name)" { Remove-ADServiceAccount -Identity $e.Name -Confirm:$false } }
      'Printer' { Invoke-Change "remove printer $($e.Name)" { Remove-Printer -Name $e.Name } }
      'PrinterPort' { Invoke-Change "remove printer port $($e.Name)" { Remove-PrinterPort -Name $e.Name } }
      'DhcpReservation' { Invoke-Change "remove DHCP reservation $($e.Ip)" { Remove-DhcpServerv4Reservation -IPAddress $e.Ip } }
      'WBPolicy' { Invoke-Change 'remove the Windows Server Backup schedule' { Remove-WBPolicy -All -Force } }
      'ScheduledTask' { Invoke-Change "remove scheduled task $($e.Name)" { Unregister-ScheduledTask -TaskName $e.Name -Confirm:$false } }
      'LocalGroupMember' { Invoke-Change "remove $($e.Member) from local $($e.Group)" { Remove-LocalGroupMember -Group $e.Group -Member $e.Member } }
      'Info' { Write-Step "Not undone automatically: $($e.Description)" WARN }
      'Irreversible' { Write-Step "Cannot be undone by script: $($e.Description)" WARN }
      default { Write-Step "Unknown change type '$($e.Type)'; skipped" WARN }
    }
  }
  catch { Write-Step "Could not undo $($e.Type): $($_.Exception.Message)" WARN }
}
`, { pre, params: ['[Parameter(Mandatory)][string]$ManifestPath'], exampleArgs: " -ManifestPath .\\logs\\05-Users-<run>.manifest.json" });
  }

  // ---------------- 01b Second DC (optional) ----------------
  function gen01b(m, meta) {
    const s = m.settings;
    const pre = ps`
$Domain = ${psq(s.domainFqdn)}
$NetBios = ${psq(s.netbios)}
$ServerName = ${psq(s.dc2Name)}
$FirstDcIp = ${psq(s.dcIp)}
Assert-Environment -OsType Server
$cs = Get-CimInstance Win32_ComputerSystem
$isDc = $cs.DomainRole -ge 4
if (-not $isDc) {
  Test-Prereq -Ok ($env:COMPUTERNAME -eq $ServerName) -Blocking -Message "computer name is $env:COMPUTERNAME, expected $ServerName (rename it and restart)"
  $static = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.PrefixOrigin -eq 'Manual' -and $_.IPAddress -notlike '127.*' })
  Test-Prereq -Ok ($static.Count -gt 0) -Blocking -Message 'no static IPv4 address; set ${s.dc2Ip} on this server first'
  $pendingReboot = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
  Test-Prereq -Ok (-not $pendingReboot) -Blocking -Message 'a restart is pending; restart the server first'
  Test-Prereq -Ok ([bool](Get-OrNull { Resolve-DnsName -Name $Domain -Server $FirstDcIp -DnsOnly })) -Blocking -Message "cannot reach DNS on the first DC ($FirstDcIp)"
  Assert-Feature -Name @('AD-Domain-Services') -IncludeManagementTools
}`;
    return wrap(meta, ps`
if ($isDc) { Skip-Step "This server is already a domain controller for $($cs.Domain)" }
else {
  $nic = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
  if (-not $nic) { throw 'No connected network adapter with a default gateway was found.' }
  $ifIndex = $nic.InterfaceIndex
  $dnsNow = @((Get-DnsClientServerAddress -InterfaceIndex $ifIndex -AddressFamily IPv4).ServerAddresses)
  if ($dnsNow.Count -gt 0 -and $dnsNow[0] -eq $FirstDcIp) { Skip-Step "DNS already points at the first DC ($FirstDcIp)" }
  else {
    Invoke-Change "point this server's DNS at the first DC $FirstDcIp (was $($dnsNow -join ', '))" {
      Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ServerAddresses @($FirstDcIp)
    } @{ Type = 'Info'; Description = "DNS on $($nic.InterfaceAlias) changed to $FirstDcIp; it was $($dnsNow -join ', ')." }
  }
  Write-Step 'Promoting a domain controller CANNOT be undone by script. Take a VM snapshot first.' WARN
  Invoke-Change "promote $ServerName to an additional domain controller for $Domain (DNS and Global Catalog), then restart" {
    Confirm-Typed -Prompt "About to make $env:COMPUTERNAME a domain controller for '$Domain'." -Expected $Domain
    $cred = Get-Credential -Message "Domain admin for $Domain (for example $NetBios\Administrator)"
    $dsrm = Read-Host -AsSecureString 'DSRM password for this DC - save it in your password vault'
    Import-RequiredModule -Name @('ADDSDeployment')
    $dcArgs = @{ DomainName = $Domain; Credential = $cred; InstallDns = $true; SafeModeAdministratorPassword = $dsrm; ReplicationSourceDC = ${psq(s.dcName + '.' + s.domainFqdn)} }
    $check = Test-ADDSDomainControllerInstallation @dcArgs -WarningAction SilentlyContinue
    if ($check.Status -ne 'Success') { throw "Prerequisite test failed: $($check.Message)" }
    $null = Install-ADDSDomainController @dcArgs -NoRebootOnCompletion:$true -Force -WarningAction SilentlyContinue
  } @{ Type = 'Irreversible'; Description = "Promoted $ServerName to a DC for $Domain. To undo: Uninstall-ADDSDomainController, or restore the snapshot." }
  if ($script:Live) { Write-Step 'Restart this server now. Then set the first DC to use this one as its second DNS server.' WARN }
}
`, { pre });
  }

  // ---------------- 04b Service accounts (optional) ----------------
  function gen04b(m, meta) {
    const s = m.settings;
    const accts = m.serviceAccounts.map((a) => ({ Name: a.name, Type: a.type, Description: a.description, Hosts: a.hosts, Groups: a.groups }));
    const hasGmsa = m.serviceAccounts.some((a) => a.type === 'gMSA');
    const pre = ps`
$Domain = ${psq(s.domainFqdn)}
$ServiceOu = ${psq(m.ou.service)}
$Accounts = ${psList(accts)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('RSAT-AD-PowerShell')
Import-RequiredModule -Name @(${hasGmsa ? "'ActiveDirectory', 'Kds'" : "'ActiveDirectory'"})
if ($script:Ready) {
  Test-Prereq -Ok ([bool](Get-OrNull { Get-ADOrganizationalUnit -Identity $ServiceOu })) -Message "OU $ServiceOu does not exist. Run 03-OUs.ps1 -Execute first."
  foreach ($g in @($Accounts | ForEach-Object { $_.Groups } | Sort-Object -Unique)) {
    Test-Prereq -Ok ([bool](Get-OrNull { Get-ADGroup -Identity $g })) -Message "Group $g does not exist. Run 04-Groups.ps1 -Execute first."
  }
}`;
    return wrap(meta, ps`
# --- KDS root key (needed once per forest before any gMSA can be created)
$kdsReady = $true
if (@($Accounts | Where-Object { $_.Type -eq 'gMSA' }).Count -gt 0) {
  $keys = @(Get-OrNull { Get-KdsRootKey } | Where-Object { $null -ne $_ })
  $usable = @($keys | Where-Object { $_.EffectiveTime -le (Get-Date).AddHours(-10) })
  if ($keys.Count -eq 0) {
    Invoke-Change 'create the KDS root key that gMSAs need (usable after 10 hours)' {
      $null = Add-KdsRootKey -EffectiveImmediately
    } @{ Type = 'Irreversible'; Description = 'Created a KDS root key (permanent, harmless).' }
    $kdsReady = $false
  }
  elseif ($usable.Count -eq 0) { $kdsReady = $false; Write-Step 'The KDS root key is less than 10 hours old. gMSAs are skipped until then; run this script again later.' WARN }
  else { Skip-Step 'A usable KDS root key exists' }
}

foreach ($a in $Accounts) {
  $memberId = if ($a.Type -eq 'gMSA') { $a.Name + '$' } else { $a.Name }
  if ($a.Type -eq 'gMSA') {
    if (Get-OrNull { Get-ADServiceAccount -Identity $a.Name }) { Skip-Step "gMSA exists: $($a.Name)" }
    elseif (-not $kdsReady) { Write-Step "Skipping gMSA $($a.Name) until the KDS root key is usable." WARN; continue }
    else {
      Invoke-Change "create gMSA $($a.Name), usable by $($a.Hosts -join ', ')" {
        $hostAccounts = @(foreach ($h in $a.Hosts) { Get-ADComputer -Identity $h })
        New-ADServiceAccount -Name $a.Name -DNSHostName ($a.Name + '.' + $Domain) -Path $ServiceOu -Description $a.Description -PrincipalsAllowedToRetrieveManagedPassword $hostAccounts -Enabled $true
      } @{ Type = 'ServiceAccount'; Name = $a.Name }
    }
  }
  else {
    if (Get-OrNull { Get-ADUser -Identity $a.Name }) { Skip-Step "Service account exists: $($a.Name)" }
    else {
      Invoke-Change "create service account $($a.Name) (password never expires)" {
        $pw = Read-Host -AsSecureString "Password for service account $($a.Name) - save it in your password vault"
        $acct = @{
          Name = $a.Name; SamAccountName = $a.Name; UserPrincipalName = ($a.Name + '@' + $Domain); Path = $ServiceOu
          AccountPassword = $pw; Enabled = $true; PasswordNeverExpires = $true; CannotChangePassword = $true
        }
        if ($a.Description) { $acct.Description = $a.Description }
        New-ADUser @acct
      } @{ Type = 'User'; Sam = $a.Name }
    }
  }
  foreach ($g in $a.Groups) {
    $grp = Get-OrNull { Get-ADGroup -Identity $g -Properties Members }
    $obj = Get-OrNull { Get-ADObject -Filter "sAMAccountName -eq '$memberId'" }
    if ($grp -and $obj -and (@($grp.Members) -contains $obj.DistinguishedName)) { Skip-Step "$memberId is already in $g" }
    else {
      Invoke-Change "add $memberId to $g" { Add-ADGroupMember -Identity $g -Members $memberId } @{ Type = 'GroupMember'; Group = $g; Member = $memberId }
    }
  }
}
Write-Step 'For each gMSA, on each host run: Install-ADServiceAccount <name>; Test-ADServiceAccount <name>. Then set the service to log on as DOMAIN\<name>$ with a blank password.' INFO
`, { pre });
  }

  // ---------------- 06c Backup and shadow copies (optional) ----------------
  function gen06c(m, meta) {
    const s = m.settings;
    const vols = Array.from(new Set(m.shares.map((x) => x.path.slice(0, 2).toUpperCase()).concat([s.sharesRoot.slice(0, 2).toUpperCase()]))).sort();
    const unc = /^\\\\/.test(s.backupTarget);
    const targetLine = unc
      ? ps`$cred = Get-Credential -Message "Account that can write to $Target"
    $wbTarget = New-WBBackupTarget -NetworkPath $Target -Credential $cred`
      : ps`$wbTarget = New-WBBackupTarget -VolumePath $Target`;
    const pre = ps`
$Volumes = ${psv(vols)}
$Target = ${psq(s.backupTarget)}
$BackupTime = ${psq(s.backupTime)}
$VssTimes = ${psv(splitList(s.vssTimes))}
Assert-Environment -OsType Server
Assert-Feature -Name @('Windows-Server-Backup')
Import-RequiredModule -Name @('WindowsServerBackup', 'ScheduledTasks')
${unc ? '' : ps`if ($script:Ready) { Test-Prereq -Ok ([bool](Get-OrNull { Get-Volume -DriveLetter $Target.Substring(0, 1) })) -Blocking -Message "backup target drive $Target does not exist" }`}`;
    return wrap(meta, ps`
# --- Windows Server Backup: daily system state, bare metal recovery and the data volumes
$sources = @($Volumes | Where-Object { $_ -ne $Target })
if ($sources.Count -lt $Volumes.Count) { Write-Step "Backup target $Target is also a data volume; it is left out of the backup." WARN }
$existing = Get-OrNull { Get-WBPolicy }
if ($existing) { Skip-Step 'A backup schedule already exists; left as it is. Review it in Windows Server Backup.' }
else {
  Invoke-Change "schedule a daily backup at $BackupTime to $Target (system state, bare metal recovery, $($sources -join ', '))" {
    $policy = New-WBPolicy
    Add-WBSystemState -Policy $policy
    Add-WBBareMetalRecovery -Policy $policy
    $wbVolumes = @(foreach ($v in $sources) { Get-WBVolume -VolumePath $v })
    if ($wbVolumes.Count -gt 0) { Add-WBVolume -Policy $policy -Volume $wbVolumes }
    ${targetLine}
    $null = Add-WBBackupTarget -Policy $policy -Target $wbTarget
    $null = Set-WBSchedule -Policy $policy -Schedule $BackupTime
    Set-WBPolicy -Policy $policy -Force
  } @{ Type = 'WBPolicy' }
}

# --- Shadow copies (Previous Versions) on each data volume
foreach ($v in $Volumes) {
  $storage = (& vssadmin.exe list shadowstorage "/for=$v" 2>&1) -join ' '
  if ($storage -match 'Shadow Copy Storage') { Skip-Step "Shadow copy storage already set for $v" }
  else {
    Invoke-Change "reserve up to 10% of $v for shadow copies" {
      $out = & vssadmin.exe add shadowstorage "/for=$v" "/on=$v" '/maxsize=10%'
      if ($LASTEXITCODE -ne 0) { throw "vssadmin failed: $out" }
    } @{ Type = 'Info'; Description = "Shadow copy storage on $v (remove with vssadmin delete shadowstorage /for=$v)." }
  }
  $taskName = 'ShadowCopy-' + $v.TrimEnd(':')
  if (Get-OrNull { Get-ScheduledTask -TaskName $taskName }) { Skip-Step "Scheduled task exists: $taskName" }
  else {
    Invoke-Change "schedule shadow copies of $v daily at $($VssTimes -join ', ')" {
      $action = New-ScheduledTaskAction -Execute 'vssadmin.exe' -Argument "create shadow /for=$v"
      $triggers = @(foreach ($t in $VssTimes) { New-ScheduledTaskTrigger -Daily -At $t })
      $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
      $null = Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Principal $principal -Description 'Previous Versions for the file shares'
    } @{ Type = 'ScheduledTask'; Name = $taskName }
  }
}
Write-Step 'After the first backup runs: check it with Get-WBBackupSet, and do a test restore of one file from Windows Server Backup.' INFO
`, { pre });
  }

  // ---------------- 07b Printers (optional) ----------------
  function gen07b(m, meta) {
    const s = m.settings;
    const a = ipToInt(s.dhcpStart), b = ipToInt(s.dhcpEnd);
    const scopeId = s.dhcpEnabled ? intToIp((ipToInt(s.dhcpStart) & maskInt(Number(s.prefixLength))) >>> 0) : '';
    const printers = m.printers.map((p) => {
      const ip = ipToInt(p.ip);
      const reserve = s.dhcpEnabled && p.mac && ip >= a && ip <= b;
      return { Name: p.name, Share: p.share, Ip: p.ip, Mac: reserve ? p.mac : '', Driver: p.driver, Inf: p.inf || '', Location: p.location, Groups: p.groups, Default: p.isDefault, Uid: pseudoGuid(s.domainFqdn + '|printer|' + p.share) };
    });
    const mods = ["'ActiveDirectory'", "'GroupPolicy'", "'PrintManagement'"].concat(s.dhcpEnabled ? ["'DhcpServer'"] : []).join(', ');
    const pre = gpoPre(m, meta.generatedAt) + ps`
$Printers = ${psList(printers)}
$ScopeId = ${psq(scopeId)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('Print-Server')
Assert-Feature -Name @('RSAT-AD-PowerShell', 'GPMC')
Import-RequiredModule -Name @(${mods})`;
    return wrap(meta, ps`
${GPO_HELPERS}

foreach ($p in $Printers) {
  # --- Driver
  if (Get-OrNull { Get-PrinterDriver -Name $p.Driver }) { Skip-Step "Driver installed: $($p.Driver)" }
  elseif ($p.Inf) {
    Invoke-Change "add printer driver '$($p.Driver)' from $($p.Inf)" {
      $out = & pnputil.exe /add-driver $p.Inf /install
      if ($LASTEXITCODE -ne 0) { throw "pnputil failed: $out" }
      Add-PrinterDriver -Name $p.Driver
    } @{ Type = 'Info'; Description = "Added printer driver $($p.Driver) (remove with Remove-PrinterDriver)." }
  }
  else {
    if (-not $script:IsDryRun) { throw "Printer driver '$($p.Driver)' is not installed and no INF path is listed for $($p.Name)." }
    Write-Step "Driver '$($p.Driver)' is not installed and no INF path is listed. Install it first, or add the INF path to the Printers tab." WARN
  }
  # --- Port
  $portName = 'IP_' + $p.Ip
  if (Get-OrNull { Get-PrinterPort -Name $portName }) { Skip-Step "Port exists: $portName" }
  else { Invoke-Change "add TCP/IP port $portName" { Add-PrinterPort -Name $portName -PrinterHostAddress $p.Ip } @{ Type = 'PrinterPort'; Name = $portName } }
  # --- Shared printer
  $existing = Get-OrNull { Get-Printer -Name $p.Name }
  if ($existing) {
    if ($existing.ShareName -ne $p.Share) { Write-Step "Printer $($p.Name) exists but is shared as '$($existing.ShareName)', not '$($p.Share)'. Fix it by hand." WARN }
    else { Skip-Step "Printer exists: $($p.Name)" }
  }
  else {
    Invoke-Change "add printer '$($p.Name)' shared as \\$env:COMPUTERNAME\$($p.Share)" {
      Add-Printer -Name $p.Name -DriverName $p.Driver -PortName $portName -Shared -ShareName $p.Share -Location $p.Location -Published
    } @{ Type = 'Printer'; Name = $p.Name }
  }
  # --- DHCP reservation (only for printers with a MAC address inside the DHCP range)
  if ($p.Mac) {
    if (Get-OrNull { Get-DhcpServerv4Reservation -IPAddress $p.Ip }) { Skip-Step "DHCP reservation exists for $($p.Ip)" }
    else {
      Invoke-Change "reserve $($p.Ip) for $($p.Name) ($($p.Mac))" {
        Add-DhcpServerv4Reservation -ScopeId $ScopeId -IPAddress $p.Ip -ClientId $p.Mac -Name $p.Share -Description $p.Name
      } @{ Type = 'DhcpReservation'; ScopeId = $ScopeId; Ip = $p.Ip }
    }
  }
  else { Write-Step "$($p.Name): no DHCP reservation; set $($p.Ip) on the printer itself." INFO }
}

# --- Deploy to users by group (Group Policy Preferences)
$printerGpo = ${psq(s.rootOu + ' - Printers')}
Set-GpoBound -Name $printerGpo -Target $UsersOu -Comment 'Shared printers by group membership'
$buildPrinters = {
  $parts = New-Object System.Collections.Generic.List[string]
  foreach ($p in $Printers) {
    $filter = Get-GppGroupFilter -Groups $p.Groups
    if (-not $filter) { return }
    $unc = '\\' + $env:COMPUTERNAME + '\' + $p.Share
    $isDefault = if ($p.Default) { '1' } else { '0' }
    $parts.Add('<SharedPrinter clsid="{9A5E9697-9095-436d-A0EE-4D128FDFBCE5}" name="' + (ConvertTo-XmlText $p.Share) + '" status="' + (ConvertTo-XmlText $p.Share) + '" image="2" changed="' + $Generated + '" uid="' + $p.Uid + '" bypassErrors="1">' +
      '<Properties action="U" comment="" path="' + (ConvertTo-XmlText $unc) + '" location="" default="' + $isDefault + '" skipLocal="0" deleteAll="0" persistent="0" deleteMaps="0" port=""/>' +
      $filter + '</SharedPrinter>')
  }
  '<?xml version="1.0" encoding="utf-8"?>' + [Environment]::NewLine + '<Printers clsid="{1F577D12-3D1B-471e-A1B7-060317597B9C}">' + ($parts -join '') + '</Printers>'
}
Set-GppXml -GpoName $printerGpo -RelativePath 'User\Preferences\Printers\Printers.xml' -BuildXml $buildPrinters -What "$($Printers.Count) printers" -Extensions '[{00000000-0000-0000-0000-000000000000}{A8C42CEA-CDB8-4388-97F4-5831F933DA84}][{BC75B1ED-5833-4858-9BB8-CBF0B166DF9D}{A8C42CEA-CDB8-4388-97F4-5831F933DA84}]'
Write-Step 'Check on a pilot PC: gpupdate /force, sign out and in, then confirm the printers appear.' INFO
`, { pre });
  }

  // ---------------- 07c User data (optional) ----------------
  function gen07c(m, meta) {
    const s = m.settings;
    if (s.userData === 'oneDriveKfm') {
      const pre = gpoPre(m, meta.generatedAt) + ps`
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('RSAT-AD-PowerShell', 'GPMC')
Import-RequiredModule -Name @('ActiveDirectory', 'GroupPolicy')`;
      return wrap(meta, ps`
${GPO_HELPERS}

# --- OneDrive Known Folder Move: Desktop, Documents and Pictures go to each user's OneDrive
$kfmGpo = ${psq(s.rootOu + ' - OneDrive Known Folders')}
Set-GpoBound -Name $kfmGpo -Target $ComputersOu -Comment 'OneDrive silent sign-in and Known Folder Move'
$od = 'HKLM\SOFTWARE\Policies\Microsoft\OneDrive'
Set-GpoValue $kfmGpo $od 'SilentAccountConfig' DWord 1
Set-GpoValue $kfmGpo $od 'FilesOnDemandEnabled' DWord 1
Set-GpoValue $kfmGpo $od 'KFMSilentOptIn' String '${s.tenantId}'
Set-GpoValue $kfmGpo $od 'KFMSilentOptInWithNotification' DWord 1
Write-Step 'PCs need the OneDrive sync app, and users need Microsoft 365 accounts that match their AD sign-in (Entra Connect). Check one pilot PC before everyone.' INFO
`, { pre });
    }
    const shareRoot = s.sharesRoot.replace(/\\+$/, '');
    const path = shareRoot + '\\' + s.redirectShare.replace(/\$$/, '');
    const unc = '\\\\' + s.dcName + '\\' + s.redirectShare + '\\%USERNAME%';
    const pre = gpoPre(m, meta.generatedAt) + ps`
$RedirectShare = ${psq(s.redirectShare)}
$RedirectPath = ${psq(path)}
Assert-Environment -OsType Server
Assert-DomainController -Domain $Domain
Assert-Feature -Name @('RSAT-AD-PowerShell', 'GPMC', 'FS-FileServer')
Import-RequiredModule -Name @('ActiveDirectory', 'GroupPolicy', 'SmbShare')`;
    return wrap(meta, ps`
${GPO_HELPERS}

# --- Folder for redirected folders: users can create their own folder and see only it
if (Test-Path -LiteralPath $RedirectPath) { Skip-Step "Folder exists: $RedirectPath" }
else { Invoke-Change "create folder $RedirectPath" { $null = New-Item -ItemType Directory -Path $RedirectPath } @{ Type = 'Folder'; Path = $RedirectPath } }
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$rules = @(
  @('NT AUTHORITY\SYSTEM', 'FullControl', 'ContainerInherit,ObjectInherit', 'None'),
  @('BUILTIN\Administrators', 'FullControl', 'ContainerInherit,ObjectInherit', 'None'),
  @('CREATOR OWNER', 'FullControl', 'ContainerInherit,ObjectInherit', 'InheritOnly'),
  @('NT AUTHORITY\Authenticated Users', 'ListDirectory, CreateDirectories, ReadAttributes, Traverse', 'None', 'None')
)
foreach ($r in $rules) { $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($r[0], $r[1], $r[2], $r[3], 'Allow'))) }
$aclSignature = { param($a) (@($a.Access | Where-Object { -not $_.IsInherited } | ForEach-Object { '{0}|{1}|{2}|{3}' -f $_.IdentityReference.Value.ToLower(), ($_.FileSystemRights -band -bnot [System.Security.AccessControl.FileSystemRights]::Synchronize), $_.InheritanceFlags, $_.PropagationFlags } | Sort-Object) -join ';') + '|' + $a.AreAccessRulesProtected }
$folderExists = Test-Path -LiteralPath $RedirectPath
if ($folderExists -and (& $aclSignature (Get-Acl -LiteralPath $RedirectPath)) -eq (& $aclSignature $acl)) { Skip-Step "Permissions already correct on $RedirectPath" }
else {
  $oldSddl = if ($folderExists) { (Get-Acl -LiteralPath $RedirectPath).Sddl } else { $null }
  Invoke-Change "set folder redirection permissions on $RedirectPath (SYSTEM, Administrators, CREATOR OWNER, users create their own folder)" {
    Set-Acl -LiteralPath $RedirectPath -AclObject $acl
  } @{ Type = 'Acl'; Path = $RedirectPath; OldSddl = $oldSddl }
}
if (Get-OrNull { Get-SmbShare -Name $RedirectShare }) { Skip-Step "Share exists: $RedirectShare" }
else {
  Invoke-Change "share $RedirectPath as \\$env:COMPUTERNAME\$RedirectShare (hidden, no offline caching)" {
    $null = New-SmbShare -Name $RedirectShare -Path $RedirectPath -FullAccess 'NT AUTHORITY\Authenticated Users' -FolderEnumerationMode AccessBased -CachingMode None
  } @{ Type = 'SmbShare'; Name = $RedirectShare }
}

# --- GPO for the redirection settings
$frGpo = ${psq(s.rootOu + ' - Folder Redirection')}
Set-GpoBound -Name $frGpo -Target $UsersOu -Comment 'Folder Redirection: Documents and Desktop'
Write-Step "Folder Redirection settings are not scripted (their file format is not documented). In GPMC, edit '$frGpo':" WARN
Write-Step ('  User Configuration > Policies > Windows Settings > Folder Redirection > Documents: Basic, redirect to ' + ${psq(unc + '\\Documents')}) INFO
Write-Step ('  Same for Desktop: ' + ${psq(unc + '\\Desktop')} + '. Leave "Grant the user exclusive rights" on and "Move the contents" on.') INFO
Write-Step 'Then test on one pilot PC (gpupdate /force, sign out and in twice) before everyone.' INFO
`, { pre });
  }

  // ---------------- Sign-All (optional) ----------------
  function genSign(m, meta) {
    const s = m.settings;
    const pre = ps`
$Thumbprint = ${psq(String(s.signingThumbprint || '').replace(/\s/g, '').toUpperCase())}
$TimestampServer = ${psq(s.timestampServer)}
Assert-Environment -OsType Any -MinBuild 10240
$stores = @('Cert:\CurrentUser\My', 'Cert:\LocalMachine\My')
$cert = if ($Thumbprint) {
  Get-ChildItem -Path $stores | Where-Object { $_.Thumbprint -eq $Thumbprint } | Select-Object -First 1
} else {
  Get-ChildItem -Path $stores -CodeSigningCert | Where-Object { $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } | Sort-Object NotAfter -Descending | Select-Object -First 1
}
Test-Prereq -Ok ([bool]$cert) -Blocking -Message 'no usable code-signing certificate (with its private key) found in CurrentUser or LocalMachine\My'
if ($cert) { Write-Step "Signing certificate: $($cert.Subject), expires $($cert.NotAfter.ToString('yyyy-MM-dd')), thumbprint $($cert.Thumbprint)" INFO }`;
    return wrap(meta, ps`
# Signing changes the files, so SHA256SUMS.txt no longer matches. A new SHA256SUMS-signed.txt is written.
$files = @(Get-ChildItem -Path $PSScriptRoot -Filter '*.ps1') + @(Get-ChildItem -Path (Join-Path $PSScriptRoot 'Tests') -Filter '*.ps1' -ErrorAction SilentlyContinue)
foreach ($file in $files) {
  $sig = Get-AuthenticodeSignature -FilePath $file.FullName
  if ($sig.Status -eq 'Valid' -and $sig.SignerCertificate.Thumbprint -eq $cert.Thumbprint) { Skip-Step "Already signed: $($file.Name)"; continue }
  $path = $file.FullName
  Invoke-Change "sign $($file.Name)" {
    $r = Set-AuthenticodeSignature -FilePath $path -Certificate $cert -TimestampServer $TimestampServer -HashAlgorithm SHA256 -IncludeChain NotRoot
    if ($r.Status -ne 'Valid') { throw "Signing $path failed: $($r.StatusMessage)" }
  } @{ Type = 'Info'; Description = "Signed $($file.Name). Download the scripts again to get unsigned copies." }
}
if ($script:Live) {
  $sums = foreach ($file in $files) { '{0}  {1}' -f (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash, $file.Name }
  $sums | Set-Content -Path (Join-Path $PSScriptRoot 'SHA256SUMS-signed.txt') -Encoding ASCII
  Write-Step 'Wrote SHA256SUMS-signed.txt. Clients can now use the AllSigned execution policy if they trust this certificate.' OK
}
`, { pre, noAdmin: true });
  }

  // ---------------- Pester test pack (optional) ----------------
  function genPester() {
    return ps`#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0.0' }
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseDeclaredVarsMoreThanAssignments', '', Justification = 'Pester shares variables between blocks')]
param()
<#
  Checks for the generated AD migration scripts. Changes nothing.
  Run from the scripts folder:   Invoke-Pester .\Tests -Output Detailed
  Each script must parse, have no PSScriptAnalyzer errors (if PSScriptAnalyzer is installed),
  be a dry run unless -Execute is given, take a -PlanId, and never hold a password in plain text.
#>
BeforeDiscovery {
  $root = Split-Path -Parent $PSScriptRoot
  $scripts = @(Get-ChildItem -Path $root -Filter '*.ps1' | ForEach-Object { @{ Name = $_.Name; Path = $_.FullName } })
}

Describe '<Name>' -ForEach $scripts {
  BeforeAll {
    $text = Get-Content -Raw -LiteralPath $Path
  }
  It 'parses without errors' {
    $tokens = $null
    $parseErrors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$parseErrors)
    $parseErrors | Should -BeNullOrEmpty
  }
  It 'has no PSScriptAnalyzer errors' -Skip:(-not (Get-Module -ListAvailable -Name PSScriptAnalyzer)) {
    Invoke-ScriptAnalyzer -Path $Path -Severity Error | Should -BeNullOrEmpty
  }
  It 'is a dry run unless -Execute is given, and takes a plan ID' {
    $names = (Get-Command -Name $Path).Parameters.Keys
    $names | Should -Contain 'Execute'
    $names | Should -Contain 'PlanId'
  }
  It 'never holds a password in plain text' {
    $text | Should -Not -Match '-AsPlain[T]ext'
    $text | Should -Not -Match 'ConvertTo-Secure[S]tring'
  }
  It 'logs a transcript and a run summary' {
    $text | Should -Match 'Start-Transcript'
    $text | Should -Match 'summary\.json'
  }
}
`;
  }

  // ---------------- README ----------------
  function genReadme(m, files, meta) {
    const s = m.settings;
    const lines = [];
    lines.push('AD MIGRATION SCRIPTS - ' + s.clientName);
    lines.push('Generated ' + meta.generatedAt + '. Domain ' + s.domainFqdn + ' (' + s.netbios + '), DC ' + s.dcName + ' ' + s.dcIp + '.');
    lines.push('Users: ' + m.users.length + '   Groups: ' + m.groups.length + '   Shares: ' + m.shares.length + '   PCs: ' + m.pcs.length);
    lines.push('');
    lines.push('HOW EVERY SCRIPT WORKS');
    lines.push('  .\\NN-Name.ps1            Dry run. Shows what it WOULD do and prints a plan ID. Changes nothing.');
    if (s.planLock !== false) {
      lines.push('  .\\NN-Name.ps1 -Execute -PlanId 1A2B3C4D');
      lines.push('                           Makes exactly the changes you reviewed. It rehearses first, and stops if');
      lines.push('                           the plan has changed since the dry run (run the dry run again, review it).');
      lines.push('                           Missing Windows features are installed before the rehearsal.');
    }
    else lines.push('  .\\NN-Name.ps1 -Execute   Makes the changes. Skips anything already in place.');
    lines.push('  Logs and undo manifests go to .\\logs. Roll back a run with:');
    lines.push('  .\\99-Undo.ps1 -ManifestPath .\\logs\\<script>-<run>.manifest.json   (dry run first, then -Execute)');
    lines.push('  Check the files match SHA256SUMS.txt: Get-FileHash *.ps1 -Algorithm SHA256');
    lines.push('  Every run also writes logs\\<script>-<run>.summary.json. Drop the logs folder onto the builder page to see progress.');
    if (s.pesterEnabled !== false) lines.push('  Self-check before use (needs Pester 5): Invoke-Pester .\\Tests -Output Detailed');
    if (s.signingEnabled) lines.push('  Sign the scripts first: .\\Sign-All.ps1, then .\\Sign-All.ps1 -Execute -PlanId <id>. This changes the files; use SHA256SUMS-signed.txt after.');
    lines.push('');
    lines.push('PREREQUISITES FOR ALL SCRIPTS');
    lines.push('  - 64-bit Windows PowerShell 5.1, run as Administrator (PowerShell 7 works but is not recommended).');
    lines.push('  - Unblock the downloaded scripts once: Get-ChildItem *.ps1 | Unblock-File');
    lines.push('    or allow them for this window only: Set-ExecutionPolicy -Scope Process Bypass');
    lines.push('  - Each script checks its own prerequisites first. A dry run lists anything missing;');
    lines.push('    -Execute installs missing Windows features itself and stops on anything else.');
    lines.push('  - Server: Windows Server 2019 or later, patched, with internet access for Windows Update.');
    lines.push('  - Accounts: Enterprise Admin for 01' + (s.lapsEnabled ? ' and the LAPS schema step in 07' : '') + '; Domain Admin for 02-07 and 09; a local admin on each PC for 08.');
    lines.push('');
    lines.push('PREREQUISITES BY SCRIPT');
    for (const f of files) {
      if (!f.prereqs || !f.prereqs.length) continue;
      lines.push('  ' + f.file);
      for (const p of f.prereqs) lines.push('    - ' + p);
    }
    lines.push('');
    lines.push('BEFORE YOU START');
    lines.push('  [ ] Test the whole run on a lab VM first.');
    lines.push('  [ ] Lint: Install-Module PSScriptAnalyzer; Invoke-ScriptAnalyzer -Path . ');
    lines.push('  [ ] Take a VM snapshot or full backup of the server before each -Execute.');
    lines.push('');
    lines.push('RUN ORDER');
    for (const f of files) if (f.file.endsWith('.ps1') && !f.file.startsWith('99')) lines.push('  ' + f.file.padEnd(26) + ' on ' + f.runOn.padEnd(9) + ' ' + f.title);
    lines.push('');
    lines.push('RESTART POINTS');
    lines.push('  After 00 (if renamed), after 01 (forest created), and on each PC after the first run of 08.');
    lines.push('');
    lines.push('CUTOVER');
    lines.push('  1. Run 06b-Copy-Data.ps1 -Execute again for the final copy; set old shares read-only.');
    if (s.dhcpEnabled) lines.push('  2. Turn off DHCP on the router, then: .\\02-DNS-DHCP.ps1 -ActivateScope -Execute');
    else lines.push('  2. Point client DNS at ' + s.dcIp + ' (router DHCP DNS option).');
    lines.push('  3. Run 08-Join-Client.ps1 on each PC (twice: before and after restart).');
    lines.push('');
    lines.push('OPTIONS IN THIS SET');
    lines.push('  Plan lock: ' + (s.planLock !== false ? 'on' : 'off') + '   Initial passwords: ' + (s.passwordMode === 'random' ? 'random per user, with welcome sheets' : 'one shared password, asked when run'));
    lines.push('  Profile migration: ' + (s.profileTool === 'forensitCorporate' ? 'ForensiT User Profile Wizard Corporate (08, second run)' : 'by hand'));
    if (s.passwordMode === 'random') lines.push('  05-Users writes welcome sheets and a password file to .\\logs (Administrators only). Print, hand out, then delete both.');
    lines.push('');
    if (s.tenantMode !== 'none') {
      const doms = G.parseCloudDomains(s.cloudDomains);
      lines.push('MICROSOFT 365 / ENTRA');
      lines.push('  Tenant: ' + (s.tenantDomain || '(domain not set)') + '  ID ' + (s.tenantId || '(not set)') + (s.tenantMode === 'shared' ? '  (shared parent tenant: several offices sync into it)' : ''));
      lines.push('  Sync: ' + ({ none: 'none', connect: 'Entra Connect Sync', cloudSync: 'Entra Cloud Sync (one agent and configuration per office forest)' })[s.syncTool]
        + '   Existing cloud accounts: ' + ({ none: 'none', soft: 'match by email / UPN', hard: 'hard match by ImmutableId (09b)' })[s.cloudMatch]
        + '   PCs: ' + ({ ad: 'AD join', hybrid: 'AD join + Entra hybrid join', entra: 'Entra join (no AD join, no Group Policy)' })[s.pcJoin]);
      for (const d of doms) lines.push('  ' + d.domain.padEnd(30) + ' ' + d.auth + (d.idp ? ' to ' + d.idp : '') + (d.signInUrl ? ' (' + d.signInUrl + ')' : ''));
      const fed = doms.filter((d) => d.auth === 'Federated');
      if (fed.length && s.federationPlan === 'managed') {
        lines.push('  Moving federated domains to managed sign-in (by hand, after users sync and Password Hash Sync has run):');
        lines.push('    1. Check every user on the domain has synced and Password Hash Sync is on (Entra admin centre > Entra Connect).');
        lines.push('    2. Try Staged Rollout for a test group first (Entra Connect > Enable staged rollout for managed user sign-in).');
        lines.push('    3. In a change window, as a Hybrid Identity Administrator:');
        lines.push('         Connect-MgGraph -Scopes Domain-InternalFederation.ReadWrite.All, Domain.ReadWrite.All');
        for (const d of fed) lines.push('         Update-MgDomain -DomainId ' + d.domain + ' -AuthenticationType Managed     # was ' + (d.idp || 'federated'));
        lines.push('    4. Test sign-in, then retire the relying party for Microsoft 365 in ' + Array.from(new Set(fed.map((d) => d.idp || 'the identity provider'))).join(', ') + '.');
        lines.push('    Rollback: re-federate the domain with the identity provider\'s own steps (keep its settings exported before step 3).');
      } else if (fed.length) {
        lines.push('  Federated domains stay federated: users on them sign in at ' + Array.from(new Set(fed.map((d) => d.idp || 'their identity provider'))).join(', ') + ', which must know their new accounts.');
      }
      lines.push('');
    }
    lines.push('STILL DONE BY HAND');
    if (!s.printersEnabled) lines.push('  - Printers (Print Management or GPO), or switch on the Printers option.');
    if (!s.backupEnabled) lines.push('  - Shadow Copies (Previous Versions) and server backup, or switch on the Backup option.');
    if (s.profileTool !== 'forensitCorporate') lines.push('  - Moving each local profile to the domain profile (e.g. ForensiT User Profile Wizard).');
    else lines.push('  - Buy a ForensiT Corporate licence for each PC; the free edition is for personal use only.');
    if (s.userData === 'folderRedirection') lines.push('  - Folder Redirection settings in the GPO (07c prints the exact steps).');
    lines.push('  - A test restore from the first backup.');
    if (s.tenantMode !== 'none' && s.syncTool !== 'none') lines.push('  - Installing ' + (s.syncTool === 'cloudSync' ? 'the Entra Cloud Sync agent and its configuration' : 'Entra Connect Sync') + ' (run 09 first to check readiness).');
    if (s.pcJoin === 'entra') lines.push('  - Joining each PC to Microsoft Entra ID (08 renames the PC and prints the steps).');
    lines.push('  - Storing the DSRM, admin and service account passwords in your vault.');
    return lines.join('\n') + '\n';
  }

  // ---------------- orchestration ----------------
  const PLAN = [
    ['00-Prepare-Server.ps1', 'Server', 'Check the server; set static IP and computer name', 'Checks OS, pending reboot and disk space, then sets the static IP and renames the server.', gen00,
      ['Windows Server 2019 or later, 64-bit', 'Data volume for the shares attached', 'Run from the console: the IP change can drop RDP', 'Modules: NetTCPIP, DnsClient, Storage (built in)']],
    ['01-Install-ADDS.ps1', 'Server', 'Install AD DS and create the new forest', 'Installs the AD DS role and creates the forest with DNS. Asks you to type the domain name to confirm.', gen01,
      ['00 done and the server restarted', 'Static IP set, no restart pending', 'Local Administrator has a strong password', 'Installs feature: AD-Domain-Services with management tools', 'Module: ADDSDeployment (comes with the feature)', 'VM snapshot or full backup taken']],
    ['01b-Add-Second-DC.ps1', 'Second DC', 'Add a second domain controller', 'Points DNS at the first DC and promotes this server to an additional DC with DNS and Global Catalog.', gen01b,
      ['02 done on the first DC', 'Windows Server 2019 or later, renamed and with its static IP', 'DNS reaches the first DC', 'Installs feature: AD-Domain-Services with management tools', 'A domain admin account', 'VM snapshot or backup taken'], (s) => s.secondDcEnabled],
    ['02-DNS-DHCP.ps1', 'DC', 'DNS forwarders, time source, UPN suffix, Recycle Bin, DHCP', 'Sets DNS forwarders and NTP, adds the UPN suffix, enables the AD Recycle Bin, and builds an inactive DHCP scope.', gen02,
      ['Run on the new DC after 01 and a restart', 'Log in as a domain admin', 'Installs features: RSAT-AD-PowerShell, RSAT-DNS-Server, DHCP (if used)', 'Modules: ActiveDirectory, DnsServer, DhcpServer', 'Internet access for DNS forwarders and NTP']],
    ['03-OUs.ps1', 'DC', 'Create the OU structure', 'Creates the client OU tree and sends new computer accounts to the Computers OU.', gen03,
      ['02 done', 'Installs features: RSAT-AD-PowerShell, RSAT-ADDS-Tools (redircmp)', 'Module: ActiveDirectory']],
    ['04-Groups.ps1', 'DC', 'Create security groups and nesting (AGDLP)', 'Creates role, department and share groups, and nests role groups into share groups.', gen04,
      ['03 done (Groups OU)', 'Module: ActiveDirectory']],
    ['04b-Service-Accounts.ps1', 'DC', 'Create service accounts (standard and gMSA)', 'Creates service accounts in the Service Accounts OU, the KDS root key for gMSAs, and their group memberships.', gen04b,
      ['03 done (Service Accounts OU), 04 done (groups)', 'gMSAs: the KDS root key must be 10 hours old; the script creates it and asks you to run again', 'Standard accounts: you set each password when asked; store it in your vault', 'Modules: ActiveDirectory, Kds'], (s) => s.serviceAccountsEnabled],
    ['05-Users.ps1', 'DC', 'Create users, set attributes, groups and managers', 'Creates or updates user accounts, adds them to groups and sets managers.', gen05,
      ['02 done (UPN suffix), 03 done (OUs), 04 done (groups)', 'An initial password that meets the password policy', 'Module: ActiveDirectory']],
    ['06-Shares.ps1', 'DC', 'Create share folders, NTFS permissions and SMB shares', 'Creates folders, sets NTFS permissions to the Domain Local groups and publishes the SMB shares.', gen06,
      ['04 done (share groups)', 'Domain controller or domain member server', 'Data volume(s) for the share paths exist', 'Installs feature: FS-FileServer', 'Modules: SmbShare, Storage (built in)']],
    ['06b-Copy-Data.ps1', 'DC', 'Copy data from the old locations (robocopy)', 'Copies data from each share\'s current source location. Dry run lists files only.', gen06b,
      ['06 done (destination folders)', 'Old NAS or PC shares reachable from the server; connect with net use first if they need their own login', 'robocopy (built in)']],
    ['06c-Backup-ShadowCopies.ps1', 'DC', 'Server backup and shadow copies', 'Schedules Windows Server Backup (system state, bare metal, data volumes) and Previous Versions snapshots.', gen06c,
      ['06 done (data volumes in use)', 'A backup disk or share, separate from the data volumes', 'Installs feature: Windows-Server-Backup', 'Modules: WindowsServerBackup, ScheduledTasks'], (s) => s.backupEnabled],
    ['07-GPOs.ps1', 'DC', 'Password policy, drive maps, security baseline', 'Sets the password policy and creates drive-map and security-baseline GPOs, then backs up all GPOs.', gen07,
      ['03 done (OUs), 04 done (groups for drive maps)', 'SYSVOL reachable', 'Installs features: RSAT-AD-PowerShell, GPMC', 'Modules: ActiveDirectory, GroupPolicy']],
    ['07b-Printers.ps1', 'DC', 'Shared printers deployed by group', 'Installs drivers, ports and shared printers, adds DHCP reservations, and deploys printers to users by group.', gen07b,
      ['04 done (groups), 07 done', 'Printer drivers installed, or an INF path for each', 'Printers reachable on their IP addresses', 'Installs features: Print-Server, RSAT-AD-PowerShell, GPMC', 'Modules: ActiveDirectory, GroupPolicy, PrintManagement, DhcpServer'], (s) => s.printersEnabled],
    ['07c-User-Data.ps1', 'DC', 'User data: OneDrive Known Folder Move or Folder Redirection', 'Sets up OneDrive Known Folder Move by policy, or the Folder Redirection share, permissions and GPO.', gen07c,
      ['03 done (OUs)', 'OneDrive: the Microsoft 365 tenant ID, and the OneDrive app on PCs', 'Folder Redirection: space on the shares volume; settings finished in GPMC', 'Installs features: RSAT-AD-PowerShell, GPMC', 'Modules: ActiveDirectory, GroupPolicy'], (s) => s.userData !== 'none'],
    ['08-Join-Client.ps1', 'Each PC', 'Join a PC to the domain and set local admins', 'Checks the PC, joins it to the domain with its new name, and after restart adds the local admin group.', gen08,
      ['Windows 10 or 11 Pro/Enterprise, 64-bit, version 1809 or later', 'A local admin account on the PC', 'PC DNS points at the DC (server DHCP scope active, or set by hand)', 'A domain account that can join PCs', 'Profile and data backed up; BitLocker key saved', 'Module: Microsoft.PowerShell.LocalAccounts (built in)']],
    ['09-Entra-Sync-Prep.ps1', 'Sync server', 'Check users and server are ready for directory sync', 'Reports UPN, mail, proxy address and federated-domain problems and checks the sync host. -Execute only turns on TLS 1.2 for .NET.', gen09,
      ['05 done', 'Run on the server that will host the sync software (DC or domain member)', 'Checks: .NET 4.7.2+, TLS 1.2, 4 GB RAM, execution policy', 'Installs feature: RSAT-AD-PowerShell', 'Module: ActiveDirectory', 'Microsoft 365 tenant with the domain verified and a Hybrid Identity Administrator account'], (s) => s.tenantMode !== 'none' && s.syncTool !== 'none'],
    ['09b-Match-Cloud-Users.ps1', 'DC', 'Hard match existing cloud accounts', 'Copies each existing cloud account\'s ImmutableId into the AD user\'s mS-DS-ConsistencyGuid so the first sync takes it over. Run before the first sync.', gen09b,
      ['05 done (users exist)', 'ImmutableId column filled from the M365 export (tenant-users.csv)', 'The old sync for these users stopped without deleting them in the cloud', 'Installs feature: RSAT-AD-PowerShell', 'Module: ActiveDirectory'], (s) => s.tenantMode !== 'none' && s.syncTool !== 'none' && s.cloudMatch === 'hard'],
    ['99-Undo.ps1', 'Where run', 'Undo a run from its manifest', 'Reverses the changes recorded in a manifest file from any script above, newest first.', gen99,
      ['Run on the machine where the original script ran', 'The manifest file from .\\logs', 'Loads only the modules that manifest needs']],
  ];

  function generateAll(model, opts) {
    opts = opts || {};
    const generatedAt = opts.generatedAt || new Date().toISOString().slice(0, 19).replace('T', ' ');
    const s = model.settings;
    const files = PLAN.filter((x) => !x[6] || x[6](s)).map(([file, runOn, title, description, fn, prereqs]) => {
      prereqs = prereqs.slice();
      if (file === '07-GPOs.ps1' && s.lapsEnabled) {
        title = 'Password policy, drive maps, security baseline, LAPS';
        prereqs.push('Windows LAPS: April 2023 or later cumulative update on the DC and PCs; extends the schema (Schema Admins)');
      }
      if (file === '09-Entra-Sync-Prep.ps1') {
        title = s.syncTool === 'cloudSync' ? 'Check users and server are ready for Entra Cloud Sync' : 'Check users and server are ready for Entra Connect';
        prereqs.push(s.syncTool === 'cloudSync' ? 'Cloud Sync: Windows Server 2016+, domain joined, KDS root key for the agent gMSA, outbound 443' : 'Entra Connect: Desktop Experience; only one active server per tenant');
      }
      if (file === '08-Join-Client.ps1' && s.pcJoin === 'entra') { title = 'Prepare a PC for Entra join (no AD join)'; prereqs = ['Windows 10 or 11 Pro/Enterprise', 'A local admin account on the PC', 'The user\'s Microsoft 365 account, synced from this AD', 'Profile and data backed up; BitLocker key saved', 'Intune (or another MDM) for policy: Group Policy does not apply']; }
      if (file === '08-Join-Client.ps1' && s.pcJoin === 'hybrid') prereqs.push('Hybrid join: Entra Connect device options configured (09 checks the service connection point)');
      if (file === '07c-User-Data.ps1') title = s.userData === 'oneDriveKfm' ? 'User data: OneDrive Known Folder Move' : 'User data: Folder Redirection share and GPO';
      if (file === '08-Join-Client.ps1' && s.profileTool === 'forensitCorporate') prereqs.push('Profwiz.exe and its Corporate licence file (Profwiz.config) in ' + s.profwizPath.replace(/\\[^\\]+$/, ''));
      if (file === '05-Users.ps1' && s.passwordMode === 'random') prereqs.push('Random passwords: the welcome sheets and password file are written to .\\logs (Administrators only); delete them after handing out');
      if (file === '05-Users.ps1') prereqs.splice(1, 0, 'UPN suffixes used: ' + Array.from(new Set(model.users.map((u) => '@' + u.upn.split('@')[1]))).join(', '));
      const meta = { file, title, description, client: s.clientName, generatedAt, planLock: s.planLock !== false };
      return { file, runOn, title, description, prereqs, content: fn(model, meta) };
    });
    if (s.signingEnabled) {
      const meta = { file: 'Sign-All.ps1', title: 'Sign every script with your code-signing certificate', description: 'Signs all scripts (and the tests) with Authenticode and a timestamp, then writes SHA256SUMS-signed.txt.', client: s.clientName, generatedAt, planLock: s.planLock !== false };
      files.push({ file: meta.file, runOn: 'Your PC', title: meta.title, description: meta.description, prereqs: ['A code-signing certificate with its private key in your certificate store', 'Run before copying the scripts to the client', 'Internet access to the timestamp server'], content: genSign(model, meta) });
    }
    if (s.pesterEnabled !== false) {
      files.push({ file: 'Tests/AD-Scripts.Tests.ps1', runOn: 'Your PC', title: 'Pester checks for every script', description: 'Run Invoke-Pester .\\Tests from the scripts folder.', prereqs: ['Pester 5 (Install-Module Pester)', 'PSScriptAnalyzer for the analyzer check (optional)'], content: genPester() });
    }
    files.push({ file: 'README.txt', runOn: '-', title: 'Run order, prerequisites and manual steps', description: '', prereqs: [], content: genReadme(model, files, { generatedAt }) });
    return files;
  }

  // ---------------- download helpers ----------------
  function toDownloadBytes(f) {
    const text = f.content.replace(/\r?\n/g, '\r\n');
    const body = new TextEncoder().encode(text);
    if (!/\.ps1$/i.test(f.file)) return body;
    const out = new Uint8Array(body.length + 3);
    out.set([0xef, 0xbb, 0xbf]); out.set(body, 3);
    return out;
  }

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  // Stored (uncompressed) zip; enough for a handful of text files.
  function makeZip(entries) {
    const enc = new TextEncoder();
    const chunks = [], central = [];
    let offset = 0;
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const e of entries) {
      const name = enc.encode(e.name), data = e.bytes, crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      chunks.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((a, c) => a + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = [...chunks, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
    let p = 0;
    for (const c of all) { out.set(c, p); p += c.length; }
    return out;
  }

  // Read the *.summary.json files the scripts write. Newest first; latest run per script.
  function summarizeRuns(texts) {
    const runs = [];
    let bad = 0;
    for (const t of texts) {
      try {
        const r = JSON.parse(String(t).replace(/^\uFEFF/, ''));
        if (!r || typeof r.Script !== 'string' || typeof r.Status !== 'string') { bad++; continue; }
        runs.push(r);
      } catch (e) { bad++; }
    }
    runs.sort((a, b) => String(b.Finished || '').localeCompare(String(a.Finished || '')));
    const latest = {};
    for (const r of runs) if (!latest[r.Script]) latest[r.Script] = r;
    return { runs, latest, bad };
  }

  Object.assign(G, { generateAll, toDownloadBytes, makeZip, summarizeRuns, _ps: { psq, psv, psHash, pseudoGuid } });
  return G;
});
