<#
.SYNOPSIS
  DNS forwarders, time source, UPN suffix, Recycle Bin, DHCP
.DESCRIPTION
  Sets DNS forwarders and NTP, adds the UPN suffix, enables the AD Recycle Bin, and builds an inactive DHCP scope.

  Client: Client. Generated 2026-12-15 09:00:00 by the AD migration script generator v3.0.
  DEFAULT IS A DRY RUN: it only reports what it would do and prints a plan ID.
  To make the changes, run it with -Execute -PlanId <the plan ID from the dry run>.
  Safe to run again: anything already in place is skipped.
  Changes made with -Execute are recorded in logs\*.manifest.json for 99-Undo.ps1.
  Every run writes logs\*.log (transcript) and logs\*.summary.json (status for the progress view).
.EXAMPLE
  .\02-DNS-DHCP.ps1                         # dry run, prints the plan ID
  .\02-DNS-DHCP.ps1 -Execute -PlanId 1A2B3C4D   # make the changes
#>
#Requires -Version 5.1
#Requires -RunAsAdministrator
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'Coloured console output; everything is also in the transcript')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Scope = 'Function', Target = '*', Justification = 'Dry run is controlled by -Execute and the plan ID')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseDeclaredVarsMoreThanAssignments', '', Justification = 'Variables are used inside the $Main script block, which the analyzer does not follow')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', '', Justification = 'Parameters are used inside the $Main script block, which the analyzer does not follow')]
[CmdletBinding()]
param(
  [switch]$ActivateScope,
  [switch]$Execute,
  [string]$PlanId,
  [string]$LogDir = (Join-Path $PSScriptRoot 'logs')
)
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ScriptName = '02-DNS-DHCP'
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
  $Domain = 'ad.client.com'
  $UpnSuffix = 'client.com'
  $Forwarders = @('1.1.1.1', '8.8.8.8')
  $Ntp = 'time.windows.com,0x8 pool.ntp.org,0x8'
  Assert-Environment -OsType Server
  Assert-DomainController -Domain $Domain
  Assert-Feature -Name @('RSAT-AD-PowerShell', 'RSAT-DNS-Server')
  Import-RequiredModule -Name @('ActiveDirectory', 'DnsServer')

  # ---- Main work (runs as a dry run, a rehearsal, or live)
  $Main = {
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
    }

    # --- DHCP (scope is created INACTIVE; activate it at cutover with -ActivateScope)
    $Dhcp = @{ Name = 'LAN'; Start = '192.168.1.100'; End = '192.168.1.200'; Mask = '255.255.255.0'; ScopeId = '192.168.1.0'; Router = '192.168.1.1'; ServerIp = '192.168.1.10'; Dns = '192.168.1.10'; LeaseDays = 8 }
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
        Set-DhcpServerv4OptionValue -ScopeId $Dhcp.ScopeId -Router $Dhcp.Router -DnsServer $Dhcp.Dns -DnsDomain $Domain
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
    else { Write-Step 'At cutover: turn off router DHCP, then run this script again with -ActivateScope -Execute.' INFO }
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
