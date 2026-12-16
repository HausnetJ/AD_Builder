<#
.SYNOPSIS
  Password policy, drive maps, security baseline
.DESCRIPTION
  Sets the password policy and creates drive-map and security-baseline GPOs, then backs up all GPOs.

  Client: Client. Generated 2026-12-15 09:00:00 by the AD migration script generator v3.0.
  DEFAULT IS A DRY RUN: it only reports what it would do and prints a plan ID.
  To make the changes, run it with -Execute -PlanId <the plan ID from the dry run>.
  Safe to run again: anything already in place is skipped.
  Changes made with -Execute are recorded in logs\*.manifest.json for 99-Undo.ps1.
  Every run writes logs\*.log (transcript) and logs\*.summary.json (status for the progress view).
.EXAMPLE
  .\07-GPOs.ps1                         # dry run, prints the plan ID
  .\07-GPOs.ps1 -Execute -PlanId 1A2B3C4D   # make the changes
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
$ScriptName = '07-GPOs'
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
  $DomainDn = 'DC=ad,DC=client,DC=com'
  $NetBios = 'CLIENT'
  $UsersOu = 'OU=Users,OU=Client,DC=ad,DC=client,DC=com'
  $ComputersOu = 'OU=Computers,OU=Client,DC=ad,DC=client,DC=com'
  $Generated = '2026-12-15 09:00:00'
  Assert-Environment -OsType Server
  Assert-DomainController -Domain $Domain
  Assert-Feature -Name @('RSAT-AD-PowerShell', 'GPMC')
  Import-RequiredModule -Name @('ActiveDirectory', 'GroupPolicy')
  if ($script:Ready) {
    foreach ($o in @($UsersOu, $ComputersOu)) {
      Test-Prereq -Ok ([bool](Get-OrNull { Get-ADOrganizationalUnit -Identity $o })) -Message "OU $o does not exist. Run 03-OUs.ps1 -Execute first."
    }
    Test-Prereq -Ok (Test-Path -LiteralPath "\\$Domain\SYSVOL\$Domain\Policies") -Blocking -Message "SYSVOL is not reachable at \\$Domain\SYSVOL. Check the Netlogon and DFS Replication services; restart if the forest was just created."
  }

  # ---- Main work (runs as a dry run, a rehearsal, or live)
  $Main = {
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
    }

    # --- 1. Password and lockout policy (Default Domain Policy)
    $WantPolicy = @{
      MinPasswordLength = 12; PasswordHistoryCount = 12; ComplexityEnabled = $true
      MaxPasswordAge = (New-TimeSpan -Days 0); LockoutThreshold = 10
      LockoutDuration = (New-TimeSpan -Minutes 15); LockoutObservationWindow = (New-TimeSpan -Minutes 15)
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
    $DriveMaps = @(
      @{ Letter = 'S'; Path = '\\SRV01\Accounts'; Label = 'Accounts'; Groups = @('DL_Accounts_RW', 'DL_Accounts_RO'); Uid = '{014123F6-19A0-CCC7-DD18-AAA4082B460D}' },
      @{ Letter = 'T'; Path = '\\SRV01\Sales'; Label = 'Sales'; Groups = @('DL_Sales_RW', 'DL_Sales_RO'); Uid = '{2DE087EA-0021-0FB9-E8A8-0318DFA66207}' },
      @{ Letter = 'P'; Path = '\\SRV01\Company'; Label = 'Company'; Groups = @('DL_Company_RW', 'DL_Company_RO'); Uid = '{F78EDC85-75C0-3EE2-F0FC-3307325ED28C}' }
    )
    $driveGpoName = 'Client - Drive Maps'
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
    $baseGpo = 'Client - Security Baseline'
    Set-GpoBound -Name $baseGpo -Target $ComputersOu -Comment 'Screen lock, SMBv1 off, firewall on, Windows Update'
    Set-GpoValue $baseGpo 'HKLM\Software\Microsoft\Windows\CurrentVersion\Policies\System' 'InactivityTimeoutSecs' DWord 900
    Set-GpoValue $baseGpo 'HKLM\SYSTEM\CurrentControlSet\Services\LanmanServer\Parameters' 'SMB1' DWord 0
    foreach ($fwProfile in 'DomainProfile', 'PrivateProfile', 'PublicProfile') {
      Set-GpoValue $baseGpo "HKLM\SOFTWARE\Policies\Microsoft\WindowsFirewall\$fwProfile" 'EnableFirewall' DWord 1
    }
    $wu = 'HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'
    Set-GpoValue $baseGpo $wu 'NoAutoUpdate' DWord 0
    Set-GpoValue $baseGpo $wu 'AUOptions' DWord 4
    Set-GpoValue $baseGpo $wu 'ScheduledInstallDay' DWord 0
    Set-GpoValue $baseGpo $wu 'ScheduledInstallTime' DWord 3

    # --- Back up all GPOs
    if ($script:Live) {
      $backupDir = Join-Path $PSScriptRoot "gpo-backups\$RunId"
      $null = New-Item -ItemType Directory -Force -Path $backupDir
      $null = Backup-GPO -All -Path $backupDir
      Write-Step "All GPOs backed up to $backupDir" OK
    }
    else { Write-Step 'Will back up all GPOs (Backup-GPO -All) after the changes' INFO }
    Write-Step 'Printers are not automated: deploy them with Print Management or a GPO by hand.' INFO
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
