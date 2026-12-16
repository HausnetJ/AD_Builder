<#
.SYNOPSIS
  Check users and server are ready for Entra Connect
.DESCRIPTION
  Reports UPN, mail, proxy address and federated-domain problems and checks the sync host. -Execute only turns on TLS 1.2 for .NET.

  Client: Client. Generated 2026-12-15 09:00:00 by the AD migration script generator v3.0.
  DEFAULT IS A DRY RUN: it only reports what it would do and prints a plan ID.
  To make the changes, run it with -Execute -PlanId <the plan ID from the dry run>.
  Safe to run again: anything already in place is skipped.
  Changes made with -Execute are recorded in logs\*.manifest.json for 99-Undo.ps1.
  Every run writes logs\*.log (transcript) and logs\*.summary.json (status for the progress view).
.EXAMPLE
  .\09-Entra-Sync-Prep.ps1                         # dry run, prints the plan ID
  .\09-Entra-Sync-Prep.ps1 -Execute -PlanId 1A2B3C4D   # make the changes
#>
#Requires -Version 5.1
#Requires -RunAsAdministrator
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'Coloured console output; everything is also in the transcript')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Scope = 'Function', Target = '*', Justification = 'Dry run is controlled by -Execute and the plan ID')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseDeclaredVarsMoreThanAssignments', '', Justification = 'Variables are used inside the $Main script block, which the analyzer does not follow')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', '', Justification = 'Parameters are used inside the $Main script block, which the analyzer does not follow')]
[CmdletBinding()]
param(
  [switch]$Execute,
  [string]$PlanId,
  [string]$LogDir = (Join-Path $PSScriptRoot 'logs')
)
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ScriptName = '09-Entra-Sync-Prep'
$ClientName = 'Client'
$PlanLock = $true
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
    Generator = 'v3.0'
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
  # Readiness check before installing Microsoft Entra Connect Sync. Run it on the server that will host it.
  # It changes nothing in AD. With -Execute it only turns on TLS 1.2 for .NET if that is missing.
  $Domain = 'ad.client.com'
  $UpnSuffix = 'client.com'
  $UsersOu = 'OU=Users,OU=Client,DC=ad,DC=client,DC=com'
  $SyncTool = 'connect'
  $TenantMode = 'own'
  $TenantId = ''
  $TenantDomain = ''
  $PcJoin = 'ad'
  $FederationPlan = 'keep'
  $CloudDomains = @()
  Assert-Environment -OsType Server
  Assert-DomainController -Domain $Domain -AllowMember
  Assert-Feature -Name @('RSAT-AD-PowerShell')
  Import-RequiredModule -Name @('ActiveDirectory')
  if (-not $TenantId) { Write-Step 'Tenant ID is not set in the builder. Fill it in so the sign-in goes to the right tenant.' WARN }

  # ---- Main work (runs as a dry run, a rehearsal, or live)
  $Main = {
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
