# AD_Builder: AD migration script builder

Builds PowerShell scripts that move a workgroup office to an on-premises Active Directory domain with Group Policy, file shares and optional Microsoft 365 sync. Every script is a dry run first, and nothing changes until you re-run it with the plan ID that dry run printed.

The builder is one self-contained web page, `dist/index.html`. Open it in a browser (or the hosted copy in claude.ai), fill in the client, and download the scripts as a zip. It works offline; saved clients and group standards stay in that browser.

## Using it

1. **Group standard (optional, for a group of similar offices).** Set up one office, then *Save as group standard*: every group setting, the department, role and share templates, and naming patterns such as `{site}-{CODE}-DC01`. Export it (`.adgen-standard.json`) to share with other techs.
2. **New client.** It starts from the last standard used. The guided setup asks for the office code, site number, email domain and subnet, and fills in names and addresses from the patterns. Anything you type yourself is kept.
3. **Data.** Upload the project workbook (or CSVs) for users and PCs. Import `tenant-users.csv` from the M365 export to fill each user's cloud account and ImmutableId.
4. **Check, then download.** Fix every error under Check, then download the zip. It holds the scripts, a README with the run order, `SHA256SUMS.txt` and `project.json`.

### How every generated script runs

```powershell
.\NN-Name.ps1                          # dry run: lists every change and prints a plan ID
.\NN-Name.ps1 -Execute -PlanId <ID>    # rehearses, refuses if anything changed since the dry run, then applies
.\99-Undo.ps1 -ManifestPath .\logs\<script>-<run>.manifest.json   # reverse a run (dry run first, too)
```

Scripts are idempotent, check their prerequisites and modules first, and log every run with a run ID (`logs\*.summary.json` feeds the builder's Progress view).

| Script | Runs on | Does |
| --- | --- | --- |
| 00-Prepare-Server | new server | static IP, name |
| 01-Install-ADDS / 01b-Add-Second-DC | server | new forest / second DC |
| 02-DNS-DHCP | DC | forwarders, time, UPN suffix, Recycle Bin, DHCP scope (inactive until cutover) |
| 03-OUs, 04-Groups, 04b-Service-Accounts | DC | OU tree, AGDLP groups, gMSAs |
| 05-Users | DC | users (shared or random first passwords) |
| 06-Shares, 06b-Copy-Data, 06c-Backup-ShadowCopies | file server | shares and NTFS, robocopy, backup and VSS |
| 07-GPOs, 07b-Printers, 07c-User-Data | DC | baseline GPOs, drive and printer maps, OneDrive KFM or Folder Redirection |
| 08-Join-Client | each PC | AD join (optionally hybrid join), or Entra join; optional ForensiT profile move |
| 09-Entra-Sync-Prep, 09b-Match-Cloud-Users | sync server / DC | Entra Connect or Cloud Sync readiness; hard match of existing cloud accounts |
| 99-Undo | any | reverses a run from its manifest |

Microsoft 365 settings work for any tenant: none, the client's own, or a shared parent tenant (Cloud Sync is required then), with managed or federated domains.

### Other tools

- `m365/Export-M365Tenant.ps1`: a read-only export of a tenant's domains (managed or federated), users (sync source, ImmutableId, job title, department), devices and licences. See `m365/README-M365.txt`.
- `tools/prep-offices.js`: turns staff lists and an RMM device export into per-office CSVs and project files made from one group standard.

  ```
  node tools/prep-offices.js <lms.xlsx> <workvivo.xlsx> <outDir> [devices.csv] --group-domain group.com --tenant-mode shared --standard-name "Group" [--overrides overrides.json] [--tenant-domains tenant-domains.csv] [--tenant-users tenant-users.csv]
  ```

  Client-specific fixes for RMM organisation names go in an overrides file kept outside the repo: `{ "orgToOffice": { "<RMM org>": "<office>" }, "skipOrgs": ["<RMM org>"] }`.

## Client data

None in this repo. User lists, RMM exports, tenant exports, overrides, standards and project files are git-ignored, and CI fails if one is committed. The page stores clients only in the browser that uses it; scripts ask for passwords when they run.

## Developing

```
npm ci
npm run build        # src/ -> dist/index.html (library, generators and sample data inlined)
npm test             # unit tests: model, checks, generators, golden files, standards, CSV/xlsx
npm run test:page    # the built page in jsdom: clients, guided setup, standards, imports, every download
npm run check:ps     # needs pwsh + PSScriptAnalyzer: parse and analyze generated scripts for three option sets,
                     # run 08/09/09b through dry run, rehearsal and live with fake AD commands, then undo
```

Layout: `src/adgen.js` (CSV/xlsx parsing, settings, checks, model, standards), `src/generators.js` (PowerShell generators), `src/app.js` + `src/page.html` (the page), `golden/` (expected scripts for the sample client; refresh with `UPDATE_GOLDEN=1 npm test` and review the diff), `tools/harness.ps1` (fake Windows/AD commands).

Changes go through a pull request: design note for anything non-trivial, tests first, and CI green (unit tests, dependency audit, dist up to date, page tests, PowerShell checks). Commit `dist/index.html` with the source change that produced it.
