<#
.SYNOPSIS
  Undo a run from its manifest
.DESCRIPTION
  Reverses the changes recorded in a manifest file from any script above, newest first.

  Client: Client. Generated 2026-12-15 09:00:00 by the AD migration script generator v3.0.
  DEFAULT IS A DRY RUN: it only reports what it would do and prints a plan ID.
  To make the changes, run it with -Execute -PlanId <the plan ID from the dry run>.
  Safe to run again: anything already in place is skipped.
  Changes made with -Execute are recorded in logs\*.manifest.json for 99-Undo.ps1.
  Every run writes logs\*.log (transcript) and logs\*.summary.json (status for the progress view).
.EXAMPLE
  .\99-Undo.ps1 -ManifestPath .\logs\05-Users-<run>.manifest.json                         # dry run, prints the plan ID
  .\99-Undo.ps1 -ManifestPath .\logs\05-Users-<run>.manifest.json -Execute -PlanId 1A2B3C4D   # make the changes
#>
#Requires -Version 5.1
#Requires -RunAsAdministrator
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'Coloured console output; everything is also in the transcript')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Scope = 'Function', Target = '*', Justification = 'Dry run is controlled by -Execute and the plan ID')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseDeclaredVarsMoreThanAssignments', '', Justification = 'Variables are used inside the $Main script block, which the analyzer does not follow')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', '', Justification = 'Parameters are used inside the $Main script block, which the analyzer does not follow')]
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$ManifestPath,
  [switch]$Execute,
  [string]$PlanId,
  [string]$LogDir = (Join-Path $PSScriptRoot 'logs')
)
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ScriptName = '99-Undo'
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
  if ($needed.Count -gt 0) { Import-RequiredModule -Name $needed }

  # ---- Main work (runs as a dry run, a rehearsal, or live)
  $Main = {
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
