M365 / Entra export for AD migrations  (read-only: changes nothing in the tenant)
Works with any tenant. Run it once per tenant; offices that share a tenant use the same export.

FIRST RUN (installs what it needs for your user account, no admin rights on the PC needed)
  1. Open 64-bit PowerShell (Windows PowerShell 5.1 or PowerShell 7) in this folder.
  2. Allow the script for this window only:   Set-ExecutionPolicy -Scope Process Bypass
     (or unblock it once: Unblock-File .\Export-M365Tenant.ps1)
  3. Run:   .\Export-M365Tenant.ps1 -InstallPrereqs -TenantId <tenant domain or ID>
     - Installs: NuGet provider (5.1 only), Microsoft.Graph.Authentication, Microsoft.Graph.Users,
       Microsoft.Graph.Identity.DirectoryManagement   (add -IncludeIntune for Microsoft.Graph.DeviceManagement)
     - A browser opens to sign in. Use an account with Global Reader (or higher).
     - The first time, Microsoft asks to approve read-only permissions for "Microsoft Graph Command Line Tools".
       That approval needs a Global Administrator once; after that Global Reader is enough.
       Permissions asked for: User.Read.All, Domain.Read.All, Organization.Read.All, Device.Read.All,
       Directory.Read.All, AuditLog.Read.All (last sign-in dates; needs Entra ID P1, skipped if not available)
  4. No browser on that machine? Add -UseDeviceCode and sign in from another device.

LATER RUNS
  .\Export-M365Tenant.ps1 -TenantId <tenant domain or ID>                 (add -IncludeIntune for Intune devices)

OUTPUT  (folder M365-Export-<date> next to the script)
  tenant-organization.csv    tenant name, whether directory sync is on, last sync time, verified domains
  tenant-domains.csv         each domain: Managed or Federated, with the federation server if federated
  tenant-users.csv           every account: job title, department, manager, licences, and where it comes from
                             (Synced from <old AD domain> / Cloud only / Cloud (was synced before)) with its ImmutableId
  tenant-synced-domains.csv  how many users sync from each on-premises AD domain today
  tenant-devices.csv         Entra devices: Entra joined / Hybrid joined / Entra registered
  tenant-licences.csv        licences bought and assigned
  tenant-intune-devices.csv  (with -IncludeIntune) Intune managed devices with serial numbers
  export-log.txt             transcript of the run

The CSVs contain staff names and email addresses: keep them in this project folder.
USING THE EXPORT
  In the builder page: Settings > Microsoft 365 / Entra > "Load tenant-domains.csv" fills the cloud domain list,
  and Data > Users > "Import tenant-users.csv" fills Cloud UPN, Cloud account and ImmutableId by email.
  For many offices at once: node tools/prep-offices.js ... --tenant-domains tenant-domains.csv --tenant-users tenant-users.csv
