<#
.SYNOPSIS
  Create users, set attributes, groups and managers
.DESCRIPTION
  Creates or updates user accounts, adds them to groups and sets managers.

  Client: Client. Generated 2026-12-15 09:00:00 by the AD migration script generator v3.0.
  DEFAULT IS A DRY RUN: it only reports what it would do and prints a plan ID.
  To make the changes, run it with -Execute -PlanId <the plan ID from the dry run>.
  Safe to run again: anything already in place is skipped.
  Changes made with -Execute are recorded in logs\*.manifest.json for 99-Undo.ps1.
  Every run writes logs\*.log (transcript) and logs\*.summary.json (status for the progress view).
.EXAMPLE
  .\05-Users.ps1                         # dry run, prints the plan ID
  .\05-Users.ps1 -Execute -PlanId 1A2B3C4D   # make the changes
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
$ScriptName = '05-Users'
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
  $NetBios = 'CLIENT'
  $Users = @(
    @{ Sam = 'jane.smith'; First = 'Jane'; Last = 'Smith'; Display = 'Jane Smith'; Upn = 'jane.smith@client.com'; Mail = 'jane.smith@client.com'; Dept = 'Accounts'; Title = 'Accounts Manager'; Ou = 'OU=Accounts,OU=Users,OU=Client,DC=ad,DC=client,DC=com'; Groups = @('GG_Accounts_Staff', 'GG_Accounts_Managers'); Manager = '' },
    @{ Sam = 'tom.brown'; First = 'Tom'; Last = 'Brown'; Display = 'Tom Brown'; Upn = 'tom.brown@client.com'; Mail = 'tom.brown@client.com'; Dept = 'Accounts'; Title = 'Bookkeeper'; Ou = 'OU=Accounts,OU=Users,OU=Client,DC=ad,DC=client,DC=com'; Groups = @('GG_Accounts_Staff', 'GG_Accounts_Users'); Manager = 'jane.smith' },
    @{ Sam = 'ana.lopez'; First = 'Ana'; Last = 'Lopez'; Display = 'Ana Lopez'; Upn = 'ana.lopez@client.com'; Mail = 'ana.lopez@client.com'; Dept = 'Sales'; Title = 'Sales Rep'; Ou = 'OU=Sales,OU=Users,OU=Client,DC=ad,DC=client,DC=com'; Groups = @('GG_Sales_Staff', 'GG_Sales_Users'); Manager = 'jane.smith' }
  )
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
  }

  # ---- Main work (runs as a dry run, a rehearsal, or live)
  $Main = {
    $script:InitialPassword = $null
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
    }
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
    Write-Step 'Give each user their initial password securely (in person or by phone, not by email).' INFO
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
