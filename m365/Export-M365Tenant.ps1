<#
.SYNOPSIS
  Read-only export of the Microsoft 365 / Entra ID tenant for the AD Update project.
.DESCRIPTION
  Exports users (with on-premises sync details, job title, department, licences and manager),
  domains (managed or federated, with federation settings), devices (Entra joined, hybrid joined
  or registered), licences and the tenant's sync status to CSV files.

  It changes NOTHING in the tenant. It asks only for read permissions.

  Prerequisites (checked every run):
    - Windows PowerShell 5.1 or PowerShell 7, 64-bit
    - Microsoft Graph PowerShell modules: Microsoft.Graph.Authentication, Microsoft.Graph.Users,
      Microsoft.Graph.Identity.DirectoryManagement (and Microsoft.Graph.DeviceManagement with -IncludeIntune)
    - An admin who can consent to read-only Graph permissions (Global Reader is enough to read;
      the first run may need a Global Administrator to grant consent)
  Run once with -InstallPrereqs to install missing modules for the current user (no admin rights needed).

.PARAMETER OutDir
  Folder for the CSV files. Default: .\M365-Export-<date> next to this script.
.PARAMETER InstallPrereqs
  Install missing Graph modules (CurrentUser scope) and the NuGet provider. Without it, the script
  only reports what is missing and stops.
.PARAMETER TenantId
  Tenant ID or primary domain of the tenant to read (e.g. contoso.com). Optional; without it you pick the tenant at sign-in.
.PARAMETER UseDeviceCode
  Sign in with a device code (for servers or sessions without a browser).
.PARAMETER IncludeIntune
  Also export Intune managed devices (needs DeviceManagementManagedDevices.Read.All).
.EXAMPLE
  .\Export-M365Tenant.ps1 -InstallPrereqs                 # first run: install modules, then export
  .\Export-M365Tenant.ps1 -TenantId contoso.com           # later runs; any tenant
#>
#Requires -Version 5.1
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'Coloured console output; everything is also in the transcript')]
[CmdletBinding()]
param(
  [string]$OutDir = (Join-Path $PSScriptRoot ('M365-Export-' + (Get-Date -Format 'yyyy-MM-dd'))),
  [switch]$InstallPrereqs,
  [string]$TenantId,
  [switch]$UseDeviceCode,
  [switch]$IncludeIntune
)
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

function Write-Step {
  param([Parameter(Mandatory)][string]$Message, [ValidateSet('INFO', 'OK', 'WARN', 'DO')][string]$Kind = 'INFO')
  $colour = @{ INFO = 'Gray'; OK = 'Green'; WARN = 'Magenta'; DO = 'Yellow' }[$Kind]
  Write-Host ('[{0,-4}] {1}' -f $Kind, $Message) -ForegroundColor $colour
}
function Get-Prop {
  # Safe property read (some properties are absent depending on licences and permissions)
  param($Object, [string]$Name)
  if ($null -eq $Object) { return $null }
  $p = $Object.PSObject.Properties[$Name]
  if ($p) { return $p.Value }
  return $null
}

$null = New-Item -ItemType Directory -Force -Path $OutDir
$transcript = Join-Path $OutDir 'export-log.txt'
Start-Transcript -Path $transcript | Out-Null
$connected = $false
try {
  # ---------------------------------------------------------------- prerequisites
  if (-not [Environment]::Is64BitProcess) { throw 'Run this in 64-bit PowerShell.' }
  Write-Step "PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition))"
  if ($PSVersionTable.PSEdition -eq 'Desktop') {
    # Windows PowerShell 5.1: make sure TLS 1.2 is on for the PowerShell Gallery and Graph
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $netRelease = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -ErrorAction SilentlyContinue).Release
    if (-not $netRelease -or [int]$netRelease -lt 461808) { throw '.NET Framework 4.7.2 or later is required by the Graph modules. Install it, or use PowerShell 7.' }
  }

  $modules = @('Microsoft.Graph.Authentication', 'Microsoft.Graph.Users', 'Microsoft.Graph.Identity.DirectoryManagement')
  if ($IncludeIntune) { $modules += 'Microsoft.Graph.DeviceManagement' }
  $missing = @($modules | Where-Object { -not (Get-Module -ListAvailable -Name $_) })
  if ($missing.Count -gt 0) {
    if (-not $InstallPrereqs) {
      Write-Step ('Missing modules: ' + ($missing -join ', ')) WARN
      Write-Step 'Run again with -InstallPrereqs to install them for your user account, or install them yourself:' WARN
      Write-Step ('  Install-Module ' + ($missing -join ', ') + ' -Scope CurrentUser') WARN
      throw 'Prerequisites missing.'
    }
    if ($PSVersionTable.PSEdition -eq 'Desktop' -and -not (Get-PackageProvider -ListAvailable -Name NuGet -ErrorAction SilentlyContinue | Where-Object { $_.Version -ge [version]'2.8.5.201' })) {
      Write-Step 'Installing the NuGet package provider (current user)' DO
      $null = Install-PackageProvider -Name NuGet -MinimumVersion 2.8.5.201 -Scope CurrentUser -Force
    }
    foreach ($m in $missing) {
      Write-Step "Installing $m (current user)" DO
      Install-Module -Name $m -Scope CurrentUser -Repository PSGallery -Force -AllowClobber
    }
  }
  foreach ($m in $modules) { Import-Module $m -ErrorAction Stop }
  Write-Step 'Graph modules loaded' OK

  # ---------------------------------------------------------------- sign in (read-only scopes)
  $scopes = @('User.Read.All', 'Domain.Read.All', 'Organization.Read.All', 'Device.Read.All', 'Directory.Read.All', 'AuditLog.Read.All')
  if ($IncludeIntune) { $scopes += 'DeviceManagementManagedDevices.Read.All' }
  $connectArgs = @{ Scopes = $scopes; NoWelcome = $true }
  if ($TenantId) { $connectArgs.TenantId = $TenantId }
  if ($UseDeviceCode) { $connectArgs.UseDeviceCode = $true }
  Write-Step ('Signing in with read-only permissions: ' + ($scopes -join ', '))
  Connect-MgGraph @connectArgs
  $connected = $true
  $ctx = Get-MgContext
  Write-Step "Signed in as $($ctx.Account) to tenant $($ctx.TenantId)" OK

  # ---------------------------------------------------------------- organisation and sync status
  $org = Get-MgOrganization | Select-Object -First 1
  [pscustomobject]@{
    TenantName = $org.DisplayName; TenantId = $org.Id
    OnPremisesSyncEnabled = (Get-Prop $org 'OnPremisesSyncEnabled'); LastDirSync = (Get-Prop $org 'OnPremisesLastSyncDateTime')
    VerifiedDomains = (@($org.VerifiedDomains | ForEach-Object { $_.Name }) -join '; ')
  } | Export-Csv -NoTypeInformation -Encoding UTF8 -Path (Join-Path $OutDir 'tenant-organization.csv')
  Write-Step "Tenant: $($org.DisplayName). Directory sync on: $(Get-Prop $org 'OnPremisesSyncEnabled')" OK

  # ---------------------------------------------------------------- domains (managed or federated)
  $domains = foreach ($d in Get-MgDomain -All) {
    $fed = $null
    if ($d.AuthenticationType -eq 'Federated') {
      $fed = Get-MgDomainFederationConfiguration -DomainId $d.Id -ErrorAction SilentlyContinue | Select-Object -First 1
    }
    [pscustomobject]@{
      Domain = $d.Id; AuthenticationType = $d.AuthenticationType; IsVerified = $d.IsVerified; IsDefault = $d.IsDefault
      SupportedServices = (@($d.SupportedServices) -join '; ')
      FederationIssuerUri = (Get-Prop $fed 'IssuerUri'); FederationSignInUri = (Get-Prop $fed 'PassiveSignInUri'); FederationDisplayName = (Get-Prop $fed 'DisplayName')
    }
  }
  $domains | Export-Csv -NoTypeInformation -Encoding UTF8 -Path (Join-Path $OutDir 'tenant-domains.csv')
  $fedCount = @($domains | Where-Object { $_.AuthenticationType -eq 'Federated' }).Count
  Write-Step "Domains: $(@($domains).Count) ($fedCount federated)" OK

  # ---------------------------------------------------------------- licences
  $skus = @{}
  $licences = foreach ($s in Get-MgSubscribedSku -All) {
    $skus[[string]$s.SkuId] = $s.SkuPartNumber
    [pscustomobject]@{ Sku = $s.SkuPartNumber; SkuId = $s.SkuId; Enabled = $s.PrepaidUnits.Enabled; Assigned = $s.ConsumedUnits }
  }
  $licences | Export-Csv -NoTypeInformation -Encoding UTF8 -Path (Join-Path $OutDir 'tenant-licences.csv')

  # ---------------------------------------------------------------- users
  $userProps = @('Id', 'UserPrincipalName', 'DisplayName', 'GivenName', 'Surname', 'Mail', 'ProxyAddresses', 'JobTitle', 'Department',
    'OfficeLocation', 'CompanyName', 'EmployeeId', 'AccountEnabled', 'UserType', 'CreatedDateTime', 'AssignedLicenses',
    'OnPremisesSyncEnabled', 'OnPremisesDomainName', 'OnPremisesSamAccountName', 'OnPremisesImmutableId',
    'OnPremisesLastSyncDateTime', 'OnPremisesDistinguishedName', 'OnPremisesUserPrincipalName')
  Write-Step 'Reading users (this can take a few minutes for large tenants)'
  $withSignIn = $true
  try { $users = Get-MgUser -All -Property ($userProps + 'SignInActivity') -ExpandProperty Manager -PageSize 500 }
  catch {
    # Sign-in activity needs Entra ID P1 and AuditLog.Read.All; carry on without it
    Write-Step "Last sign-in dates not available ($($_.Exception.Message.Split([char]10)[0])). Exporting without them." WARN
    $withSignIn = $false
    $users = Get-MgUser -All -Property $userProps -ExpandProperty Manager -PageSize 500
  }
  $rows = foreach ($u in $users) {
    $mgr = Get-Prop $u 'Manager'
    $mgrUpn = if ($mgr -and $mgr.AdditionalProperties.ContainsKey('userPrincipalName')) { $mgr.AdditionalProperties['userPrincipalName'] } else { '' }
    $sign = if ($withSignIn) { Get-Prop $u 'SignInActivity' } else { $null }
    $source = if ($u.OnPremisesSyncEnabled) { 'Synced from ' + $(if ($u.OnPremisesDomainName) { $u.OnPremisesDomainName } else { 'on-premises' }) }
              elseif ($u.OnPremisesImmutableId) { 'Cloud (was synced before)' } else { 'Cloud only' }
    [pscustomobject]@{
      UserPrincipalName = $u.UserPrincipalName; DisplayName = $u.DisplayName; GivenName = $u.GivenName; Surname = $u.Surname
      Mail = $u.Mail; ProxyAddresses = (@($u.ProxyAddresses) -join '; '); JobTitle = $u.JobTitle; Department = $u.Department
      OfficeLocation = $u.OfficeLocation; CompanyName = $u.CompanyName; EmployeeId = $u.EmployeeId; Manager = $mgrUpn
      AccountEnabled = $u.AccountEnabled; UserType = $u.UserType; Created = $u.CreatedDateTime
      Licences = (@($u.AssignedLicenses | ForEach-Object { if ($skus.ContainsKey([string]$_.SkuId)) { $skus[[string]$_.SkuId] } else { [string]$_.SkuId } }) -join '; ')
      AccountSource = $source; OnPremisesSyncEnabled = $u.OnPremisesSyncEnabled; OnPremisesDomainName = $u.OnPremisesDomainName
      OnPremisesSamAccountName = $u.OnPremisesSamAccountName; OnPremisesUserPrincipalName = $u.OnPremisesUserPrincipalName
      OnPremisesDistinguishedName = $u.OnPremisesDistinguishedName; OnPremisesImmutableId = $u.OnPremisesImmutableId
      OnPremisesLastSync = $u.OnPremisesLastSyncDateTime
      LastSignIn = (Get-Prop $sign 'LastSignInDateTime'); LastNonInteractiveSignIn = (Get-Prop $sign 'LastNonInteractiveSignInDateTime')
    }
  }
  $rows | Export-Csv -NoTypeInformation -Encoding UTF8 -Path (Join-Path $OutDir 'tenant-users.csv')
  $synced = @($rows | Where-Object { $_.OnPremisesSyncEnabled }).Count
  Write-Step "Users: $(@($rows).Count) ($synced synced from on-premises AD)" OK
  $rows | Where-Object { $_.OnPremisesSyncEnabled } | Group-Object OnPremisesDomainName | Sort-Object Count -Descending |
    Select-Object @{ n = 'OnPremisesDomain'; e = { $_.Name } }, Count |
    Export-Csv -NoTypeInformation -Encoding UTF8 -Path (Join-Path $OutDir 'tenant-synced-domains.csv')

  # ---------------------------------------------------------------- devices (Entra)
  $trust = @{ AzureAd = 'Entra joined'; ServerAd = 'Hybrid joined'; Workplace = 'Entra registered' }
  $devices = foreach ($d in Get-MgDevice -All -PageSize 500) {
    [pscustomobject]@{
      DisplayName = $d.DisplayName; OperatingSystem = $d.OperatingSystem; OSVersion = $d.OperatingSystemVersion
      JoinType = $(if ($d.TrustType -and $trust.ContainsKey($d.TrustType)) { $trust[$d.TrustType] } else { $d.TrustType })
      IsManaged = $d.IsManaged; IsCompliant = $d.IsCompliant; AccountEnabled = $d.AccountEnabled
      LastSignIn = $d.ApproximateLastSignInDateTime; OnPremisesSyncEnabled = $d.OnPremisesSyncEnabled; DeviceId = $d.DeviceId
    }
  }
  $devices | Export-Csv -NoTypeInformation -Encoding UTF8 -Path (Join-Path $OutDir 'tenant-devices.csv')
  Write-Step "Entra devices: $(@($devices).Count)" OK

  if ($IncludeIntune) {
    $managed = foreach ($m in Get-MgDeviceManagementManagedDevice -All) {
      [pscustomobject]@{
        DeviceName = $m.DeviceName; User = $m.UserPrincipalName; OS = $m.OperatingSystem; OSVersion = $m.OsVersion
        JoinType = $m.JoinType; Compliance = $m.ComplianceState; LastSync = $m.LastSyncDateTime; SerialNumber = $m.SerialNumber
        Model = $m.Model; Manufacturer = $m.Manufacturer; AzureAdDeviceId = $m.AzureAdDeviceId
      }
    }
    $managed | Export-Csv -NoTypeInformation -Encoding UTF8 -Path (Join-Path $OutDir 'tenant-intune-devices.csv')
    Write-Step "Intune devices: $(@($managed).Count)" OK
  }

  Write-Step "Done. Files are in $OutDir. Nothing in the tenant was changed." OK
}
catch {
  Write-Step "FAILED: $($_.Exception.Message)" WARN
  throw
}
finally {
  if ($connected) { $null = Disconnect-MgGraph -ErrorAction SilentlyContinue }
  Stop-Transcript | Out-Null
}
