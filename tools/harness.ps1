# Runs generated scripts on Linux pwsh with fake Windows/AD commands, to catch runtime errors
# in dry run, rehearsal and live paths. Not shipped to users.
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingConvertToSecureStringWithPlainText', '', Justification = 'Fake passwords for fake AD commands in a test harness')]
param([Parameter(Mandatory)][string]$Dir, [string[]]$Only, [switch]$Live)
$ErrorActionPreference = 'Stop'
$fakeModules = 'ActiveDirectory','DnsServer','DhcpServer','GroupPolicy','SmbShare','Storage','NetTCPIP','DnsClient','ADDSDeployment','Microsoft.PowerShell.LocalAccounts','WindowsServerBackup','PrintManagement','ScheduledTasks','Kds'
$results = @()

function Install-Stubs([string]$path, [string]$osType) {
  # 1) no-op stub for every command the script calls that does not exist here
  $ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$null, [ref]$null)
  $names = $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName() } | Where-Object { $_ } | Sort-Object -Unique
  foreach ($n in $names) {
    if (-not (Get-Command $n -ErrorAction SilentlyContinue)) { Set-Item -Path "function:global:$n" -Value { $global:LASTEXITCODE = 0 } }
  }
  # 2) specific fakes
  $global:FakeOs = $osType
  function global:Get-CimInstance { param([Parameter(Position=0)]$ClassName, $Filter)
    switch ($ClassName) {
      'Win32_OperatingSystem' { if ($global:FakeOs -eq 'Client') { [pscustomobject]@{ ProductType = 1; BuildNumber = '22631'; Caption = 'Microsoft Windows 11 Pro' } } else { [pscustomobject]@{ ProductType = 2; BuildNumber = '20348'; Caption = 'Microsoft Windows Server 2022 Standard' } } }
      'Win32_ComputerSystem' { if ($global:FakeStandalone) { [pscustomobject]@{ DomainRole = 2; PartOfDomain = $false; Domain = 'WORKGROUP'; TotalPhysicalMemory = 8GB } } elseif ($global:FakeOs -eq 'Client') { [pscustomobject]@{ DomainRole = 1; PartOfDomain = $true; Domain = 'ad.client.com'; TotalPhysicalMemory = 8GB } } else { [pscustomobject]@{ DomainRole = 5; PartOfDomain = $true; Domain = 'ad.client.com'; TotalPhysicalMemory = 8GB } } }
    } }
  function global:Get-WindowsFeature { param([Parameter(Position=0)][string[]]$Name) foreach ($n in $Name) { [pscustomobject]@{ Name = $n; DisplayName = $n; Installed = $true } } }
  function global:Get-Module { param([Parameter(Position=0)][string[]]$Name, [switch]$ListAvailable)
    if ($ListAvailable -and $Name) { foreach ($n in $Name) { if ($fakeModules -contains $n) { [pscustomobject]@{ Name = $n } } else { Microsoft.PowerShell.Core\Get-Module -ListAvailable -Name $n } } }
    else { Microsoft.PowerShell.Core\Get-Module @PSBoundParameters } }
  function global:Import-Module { param([Parameter(Position=0)][string[]]$Name) foreach ($n in $Name) { if ($fakeModules -notcontains $n) { Microsoft.PowerShell.Core\Import-Module $n } } }
  function global:Read-Host { param([Parameter(Position=0)]$Prompt, [switch]$AsSecureString)
    if ($AsSecureString) { return (ConvertTo-SecureString 'Harness-Pa55word!' -AsPlainText -Force) }
    if ("$Prompt" -match "Type exactly '(.*)'") { return $Matches[1] }
    return 'x' }
  function global:Get-Credential { [pscredential]::new('CLIENT\admin', (ConvertTo-SecureString 'x' -AsPlainText -Force)) }
  function global:Get-ADDomain { [pscustomobject]@{ ComputersContainer = 'CN=Computers,DC=ad,DC=client,DC=com'; DNSRoot = 'ad.client.com' } }
  function global:Get-ADForest { [pscustomobject]@{ UPNSuffixes = $(if ($global:FakeGroupsExist) { @('client.com') } else { @() }) } }
  function global:New-Item { param([Parameter(Position=0)]$Path, $ItemType, [switch]$Force, $Value)
    if ("$Path" -match '^([A-Za-z]:\\|HKLM:|\\\\)') { return [pscustomobject]@{ FullName = $Path } }
    Microsoft.PowerShell.Management\New-Item @PSBoundParameters }
  function global:New-ItemProperty { [pscustomobject]@{} }
  function global:Get-Item { param([Parameter(Position=0)]$Path, $LiteralPath)
    $p = if ($LiteralPath) { $LiteralPath } else { $Path }
    if ("$p" -match '^[A-Za-z]:\\') { $o = [pscustomobject]@{ FullName = $p }; $o | Add-Member ScriptMethod SetAccessControl { param($a) }; return $o }
    Microsoft.PowerShell.Management\Get-Item -LiteralPath $p }
  function global:Get-Acl { [pscustomobject]@{ Access = @(); AreAccessRulesProtected = $false; Sddl = 'O:BA' } }
  function global:Get-ADOptionalFeature { [pscustomobject]@{ EnabledScopes = @() } }
  function global:Get-ADRootDSE { [pscustomobject]@{ schemaNamingContext = 'CN=Schema,CN=Configuration,DC=ad,DC=client,DC=com'; configurationNamingContext = 'CN=Configuration,DC=ad,DC=client,DC=com' } }
  function global:Get-ADDefaultDomainPasswordPolicy { [pscustomobject]@{ MinPasswordLength = 7; PasswordHistoryCount = 24; ComplexityEnabled = $true; MaxPasswordAge = [timespan]::FromDays(42); LockoutThreshold = 0; LockoutDuration = [timespan]::FromMinutes(10); LockoutObservationWindow = [timespan]::FromMinutes(10) } }
  function global:Get-DnsServerForwarder { [pscustomobject]@{ IPAddress = @() } }
  function global:Get-Volume { [pscustomobject]@{ SizeRemaining = 500GB; Size = 1TB } }
  function global:Get-NetIPConfiguration { [pscustomobject]@{ InterfaceIndex = 4; InterfaceAlias = 'Ethernet'; IPv4DefaultGateway = '192.168.1.1'; NetAdapter = [pscustomobject]@{ Status = 'Up' } } }
  function global:Get-NetIPAddress { [pscustomobject]@{ IPAddress = '192.168.1.10'; PrefixLength = 24; PrefixOrigin = 'Manual' } }
  function global:Get-DnsClientServerAddress { [pscustomobject]@{ ServerAddresses = @('192.168.1.1') } }
  function global:Get-ItemProperty { param([Parameter(Position=0)]$Path, $Name) [pscustomobject]@{ NtpServer = 'time.windows.com,0x9'; Type = 'NT5DS'; InstallationType = 'Server' } }
  function global:Get-ItemPropertyValue { param($Path, $Name) if ($Name -eq 'Release') { 528449 } else { 0 } }
  function global:Resolve-DnsName { [pscustomobject]@{ Name = 'dc' } }
  function global:Test-ADDSForestInstallation { [pscustomobject]@{ Status = 'Success'; Message = '' } }
  function global:Test-ADDSDomainControllerInstallation { [pscustomobject]@{ Status = 'Success'; Message = '' } }
  function global:Install-WindowsFeature { [pscustomobject]@{ Success = $true; RestartNeeded = 'No' } }
  function global:Get-ExecutionPolicy { 'RemoteSigned' }
  function global:Set-Acl { param($LiteralPath, $AclObject) }
  function global:Get-PrinterDriver { param($Name) [pscustomobject]@{ Name = $Name } }
  function global:Export-Csv { param([Parameter(ValueFromPipeline)]$InputObject, $LiteralPath, $Path, [switch]$NoTypeInformation, $Encoding) process { } }
  function global:Set-Content { param($LiteralPath, $Path, [Parameter(ValueFromPipeline)]$Value, $Encoding)
    begin { $all = New-Object System.Collections.Generic.List[object] } process { if ($null -ne $Value) { $all.Add($Value) } }
    end { $p = if ($LiteralPath) { $LiteralPath } else { $Path }; if ("$p" -match '^[A-Za-z]:\\') { return }; Microsoft.PowerShell.Management\Set-Content -LiteralPath $p -Value $all.ToArray() } }
  function global:Get-KdsRootKey { }
  function global:Get-ADOrganizationalUnit { param($Identity) if ($global:FakeOusExist) { [pscustomobject]@{ DistinguishedName = $Identity } } else { throw 'not found' } }
  function global:Get-ADGroup { param([Parameter(Position=0)]$Identity, $Properties) if ($global:FakeGroupsExist) { [pscustomobject]@{ Name = $Identity; DistinguishedName = "CN=$Identity"; GroupScope = 'Global'; Members = @(); SID = [pscustomobject]@{ Value = 'S-1-5-21-1-2-3-1100' } } } else { throw 'not found' } }
  function global:Get-ADUser { param([Parameter(Position=0)]$Identity, $Filter, $Properties, $SearchBase) if ($Identity) { if ($global:FakeUsersExist) { [pscustomobject]@{ SamAccountName = $Identity; 'mS-DS-ConsistencyGuid' = $null; objectGUID = [guid]::NewGuid() } } else { throw 'not found' } } }
  function global:Test-Path { param([Parameter(Position=0)]$Path, $LiteralPath, $PathType)
    $p = if ($LiteralPath) { $LiteralPath } else { $Path }
    if ("$p" -match 'SYSVOL\\[^\\]+\\Policies$') { return $true }
    if ("$p" -like 'HKLM:*') { return $false }
    if ("$p" -match '^[A-Za-z]:\\') { return $false }
    if ("$p" -like '\\*') { return $global:FakeUncExists }
    Microsoft.PowerShell.Management\Test-Path -LiteralPath $p }
  function global:New-Object { param([Parameter(Position=0)][string]$TypeName, [Parameter(Position=1)][object[]]$ArgumentList)
    if ($TypeName -eq 'System.Security.AccessControl.DirectorySecurity' -or $TypeName -eq 'System.Security.AccessControl.FileSecurity') {
      $o = [pscustomobject]@{ Access = New-Object System.Collections.Generic.List[object]; AreAccessRulesProtected = $false }
      $o | Add-Member ScriptMethod SetAccessRuleProtection { param($a, $b) $this.AreAccessRulesProtected = $a }
      $o | Add-Member ScriptMethod AddAccessRule { param($r) $this.Access.Add($r) }
      return $o }
    if ($TypeName -eq 'System.Security.AccessControl.FileSystemAccessRule') {
      return [pscustomobject]@{ IdentityReference = [pscustomobject]@{ Value = $ArgumentList[0] }; FileSystemRights = $ArgumentList[1]; AccessControlType = 'Allow'; InheritanceFlags = $ArgumentList[2]; IsInherited = $false } }
    if ($ArgumentList) { Microsoft.PowerShell.Utility\New-Object -TypeName $TypeName -ArgumentList $ArgumentList } else { Microsoft.PowerShell.Utility\New-Object -TypeName $TypeName } }
  function global:robocopy.exe { $global:LASTEXITCODE = 1 }
  function global:redircmp.exe { $global:LASTEXITCODE = 0; 'ok' }
  function global:w32tm.exe { $global:LASTEXITCODE = 0; 'ok' }
  function global:netsh.exe { $global:LASTEXITCODE = 0 }
  function global:pnputil.exe { $global:LASTEXITCODE = 0 }
  function global:vssadmin.exe { $global:LASTEXITCODE = 0 }
}

$scripts = Get-ChildItem -Path $Dir -Filter *.ps1 | Where-Object { $_.Name -notlike 'Sign-All*' -and $_.Name -notlike '99-*' }
if ($Only) { $scripts = $scripts | Where-Object { $Only -contains $_.BaseName } }
foreach ($s in $scripts) {
  $os = if ($s.Name -like '08-*') { 'Client' } else { 'Server' }
  $env:COMPUTERNAME = if ($os -eq 'Client') { 'DESKTOP-7H2K9' } elseif ($s.Name -like '01b-*') { 'SRV02' } else { 'SRV01' }
  $global:FakeStandalone = $s.Name -like '01b-*'
  $global:FakeOusExist = $s.Name -notlike '03-*'
  $global:FakeGroupsExist = @('05-Users.ps1', '07-GPOs.ps1', '07b-Printers.ps1', '04b-Service-Accounts.ps1', '07c-User-Data.ps1') -contains $s.Name
  $global:FakeUncExists = $true
  $global:FakeUsersExist = $s.Name -like '09b-*'
  Install-Stubs $s.FullName $os
  $logDir = Join-Path ([IO.Path]::GetTempPath()) ("harness-" + $s.BaseName)
  Remove-Item -Recurse -Force $logDir -ErrorAction SilentlyContinue
  $row = [ordered]@{ Script = $s.Name; DryRun = ''; Plan = ''; NoPlanId = ''; Live = ''; Error = '' }
  try {
    $null = & $s.FullName -LogDir $logDir 6>&1 | Out-String
    $sum = Get-ChildItem $logDir -Filter *.summary.json | Sort-Object LastWriteTime | Select-Object -Last 1 | Get-Content -Raw | ConvertFrom-Json
    $row.DryRun = $sum.Status; $row.Plan = "$($sum.PlanId) ($($sum.Planned))"
    if ($sum.Planned -gt 0) {
      $null = & $s.FullName -LogDir $logDir -Execute 6>&1 | Out-String
      $sum2 = Get-ChildItem $logDir -Filter *.summary.json | Sort-Object LastWriteTime | Select-Object -Last 1 | Get-Content -Raw | ConvertFrom-Json
      $row.NoPlanId = "$($sum2.Status) $($sum2.PlanId)"
      if ($Live) {
        $null = & $s.FullName -LogDir $logDir -Execute -PlanId $sum.PlanId 6>&1 | Out-String
        $sum3 = Get-ChildItem $logDir -Filter *.summary.json | Sort-Object LastWriteTime | Select-Object -Last 1 | Get-Content -Raw | ConvertFrom-Json
        $row.Live = "$($sum3.Status) done=$($sum3.Done)"
      }
    }
  }
  catch { $row.Error = $_.Exception.Message + ' @ ' + $_.InvocationInfo.ScriptLineNumber + ': ' + ($_.InvocationInfo.Line).Trim() }
  $results += [pscustomobject]$row
}
$results | Format-Table -AutoSize -Wrap | Out-String -Width 250
