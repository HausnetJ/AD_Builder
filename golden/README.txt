AD MIGRATION SCRIPTS - Client
Generated 2026-12-15 09:00:00. Domain ad.client.com (CLIENT), DC SRV01 192.168.1.10.
Users: 3   Groups: 12   Shares: 3   PCs: 3

HOW EVERY SCRIPT WORKS
  .\NN-Name.ps1            Dry run. Shows what it WOULD do and prints a plan ID. Changes nothing.
  .\NN-Name.ps1 -Execute -PlanId 1A2B3C4D
                           Makes exactly the changes you reviewed. It rehearses first, and stops if
                           the plan has changed since the dry run (run the dry run again, review it).
                           Missing Windows features are installed before the rehearsal.
  Logs and undo manifests go to .\logs. Roll back a run with:
  .\99-Undo.ps1 -ManifestPath .\logs\<script>-<run>.manifest.json   (dry run first, then -Execute)
  Check the files match SHA256SUMS.txt: Get-FileHash *.ps1 -Algorithm SHA256
  Every run also writes logs\<script>-<run>.summary.json. Drop the logs folder onto the builder page to see progress.
  Self-check before use (needs Pester 5): Invoke-Pester .\Tests -Output Detailed

PREREQUISITES FOR ALL SCRIPTS
  - 64-bit Windows PowerShell 5.1, run as Administrator (PowerShell 7 works but is not recommended).
  - Unblock the downloaded scripts once: Get-ChildItem *.ps1 | Unblock-File
    or allow them for this window only: Set-ExecutionPolicy -Scope Process Bypass
  - Each script checks its own prerequisites first. A dry run lists anything missing;
    -Execute installs missing Windows features itself and stops on anything else.
  - Server: Windows Server 2019 or later, patched, with internet access for Windows Update.
  - Accounts: Enterprise Admin for 01; Domain Admin for 02-07 and 09; a local admin on each PC for 08.

PREREQUISITES BY SCRIPT
  00-Prepare-Server.ps1
    - Windows Server 2019 or later, 64-bit
    - Data volume for the shares attached
    - Run from the console: the IP change can drop RDP
    - Modules: NetTCPIP, DnsClient, Storage (built in)
  01-Install-ADDS.ps1
    - 00 done and the server restarted
    - Static IP set, no restart pending
    - Local Administrator has a strong password
    - Installs feature: AD-Domain-Services with management tools
    - Module: ADDSDeployment (comes with the feature)
    - VM snapshot or full backup taken
  02-DNS-DHCP.ps1
    - Run on the new DC after 01 and a restart
    - Log in as a domain admin
    - Installs features: RSAT-AD-PowerShell, RSAT-DNS-Server, DHCP (if used)
    - Modules: ActiveDirectory, DnsServer, DhcpServer
    - Internet access for DNS forwarders and NTP
  03-OUs.ps1
    - 02 done
    - Installs features: RSAT-AD-PowerShell, RSAT-ADDS-Tools (redircmp)
    - Module: ActiveDirectory
  04-Groups.ps1
    - 03 done (Groups OU)
    - Module: ActiveDirectory
  05-Users.ps1
    - 02 done (UPN suffix), 03 done (OUs), 04 done (groups)
    - UPN suffixes used: @client.com
    - An initial password that meets the password policy
    - Module: ActiveDirectory
  06-Shares.ps1
    - 04 done (share groups)
    - Domain controller or domain member server
    - Data volume(s) for the share paths exist
    - Installs feature: FS-FileServer
    - Modules: SmbShare, Storage (built in)
  06b-Copy-Data.ps1
    - 06 done (destination folders)
    - Old NAS or PC shares reachable from the server; connect with net use first if they need their own login
    - robocopy (built in)
  07-GPOs.ps1
    - 03 done (OUs), 04 done (groups for drive maps)
    - SYSVOL reachable
    - Installs features: RSAT-AD-PowerShell, GPMC
    - Modules: ActiveDirectory, GroupPolicy
  08-Join-Client.ps1
    - Windows 10 or 11 Pro/Enterprise, 64-bit, version 1809 or later
    - A local admin account on the PC
    - PC DNS points at the DC (server DHCP scope active, or set by hand)
    - A domain account that can join PCs
    - Profile and data backed up; BitLocker key saved
    - Module: Microsoft.PowerShell.LocalAccounts (built in)
  09-Entra-Sync-Prep.ps1
    - 05 done
    - Run on the server that will host the sync software (DC or domain member)
    - Checks: .NET 4.7.2+, TLS 1.2, 4 GB RAM, execution policy
    - Installs feature: RSAT-AD-PowerShell
    - Module: ActiveDirectory
    - Microsoft 365 tenant with the domain verified and a Hybrid Identity Administrator account
    - Entra Connect: Desktop Experience; only one active server per tenant
  99-Undo.ps1
    - Run on the machine where the original script ran
    - The manifest file from .\logs
    - Loads only the modules that manifest needs
  Tests/AD-Scripts.Tests.ps1
    - Pester 5 (Install-Module Pester)
    - PSScriptAnalyzer for the analyzer check (optional)

BEFORE YOU START
  [ ] Test the whole run on a lab VM first.
  [ ] Lint: Install-Module PSScriptAnalyzer; Invoke-ScriptAnalyzer -Path . 
  [ ] Take a VM snapshot or full backup of the server before each -Execute.

RUN ORDER
  00-Prepare-Server.ps1      on Server    Check the server; set static IP and computer name
  01-Install-ADDS.ps1        on Server    Install AD DS and create the new forest
  02-DNS-DHCP.ps1            on DC        DNS forwarders, time source, UPN suffix, Recycle Bin, DHCP
  03-OUs.ps1                 on DC        Create the OU structure
  04-Groups.ps1              on DC        Create security groups and nesting (AGDLP)
  05-Users.ps1               on DC        Create users, set attributes, groups and managers
  06-Shares.ps1              on DC        Create share folders, NTFS permissions and SMB shares
  06b-Copy-Data.ps1          on DC        Copy data from the old locations (robocopy)
  07-GPOs.ps1                on DC        Password policy, drive maps, security baseline
  08-Join-Client.ps1         on Each PC   Join a PC to the domain and set local admins
  09-Entra-Sync-Prep.ps1     on Sync server Check users and server are ready for Entra Connect
  Tests/AD-Scripts.Tests.ps1 on Your PC   Pester checks for every script

RESTART POINTS
  After 00 (if renamed), after 01 (forest created), and on each PC after the first run of 08.

CUTOVER
  1. Run 06b-Copy-Data.ps1 -Execute again for the final copy; set old shares read-only.
  2. Turn off DHCP on the router, then: .\02-DNS-DHCP.ps1 -ActivateScope -Execute
  3. Run 08-Join-Client.ps1 on each PC (twice: before and after restart).

OPTIONS IN THIS SET
  Plan lock: on   Initial passwords: one shared password, asked when run
  Profile migration: by hand

MICROSOFT 365 / ENTRA
  Tenant: (domain not set)  ID (not set)
  Sync: Entra Connect Sync   Existing cloud accounts: match by email / UPN   PCs: AD join

STILL DONE BY HAND
  - Printers (Print Management or GPO), or switch on the Printers option.
  - Shadow Copies (Previous Versions) and server backup, or switch on the Backup option.
  - Moving each local profile to the domain profile (e.g. ForensiT User Profile Wizard).
  - A test restore from the first backup.
  - Installing Entra Connect Sync (run 09 first to check readiness).
  - Storing the DSRM, admin and service account passwords in your vault.
