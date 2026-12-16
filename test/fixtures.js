// Sample data shared by the tests and the page's "Load sample data" button.
'use strict';

const SAMPLE_CSV = {
  users: [
    'First name,Last name,Display name,Username (sAMAccountName),UPN / Email,Department,Job title,Role,Manager,Primary PC,Existing M365 account?,Notes',
    'Jane,Smith,Jane Smith,jane.smith,jane.smith@client.com,Accounts,Accounts Manager,Accounts - Manager,,CLT-PC01,Yes,',
    'Tom,Brown,Tom Brown,tom.brown,tom.brown@client.com,Accounts,Bookkeeper,Accounts - Staff,Jane Smith,CLT-PC02,Yes,',
    'Ana,Lopez,Ana Lopez,ana.lopez,ana.lopez@client.com,Sales,Sales Rep,Sales - Staff,Jane Smith,CLT-PC03,No,"Starts Monday, needs laptop"',
  ].join('\r\n'),
  departments: [
    'Department,Dept manager,OU path,Dept security group,Dept share,Drive letter,Notes',
    'Accounts,Jane Smith,,GG_Accounts_Staff,Accounts,S:,',
    'Sales,Jane Smith,,GG_Sales_Staff,Sales,T:,',
  ].join('\n'),
  roles: [
    'Role,Department,Role group (Global),Shares - Read/Write,Shares - Read only,Apps needed,Local admin?,Notes',
    'Accounts - Manager,Accounts,GG_Accounts_Managers,"Accounts, Company",Sales,Xero,No,',
    'Accounts - Staff,Accounts,GG_Accounts_Users,"Accounts, Company",,Xero,No,',
    'Sales - Staff,Sales,GG_Sales_Users,"Sales, Company",,CRM,Yes,',
  ].join('\n'),
  shares: [
    'Share name,Server path,UNC path,Drive letter,Owner dept,RW group (Domain Local),RO group (Domain Local),Current source location,Data size (GB),Access-based enum?,Notes',
    'Accounts,,,S:,Accounts,DL_Accounts_RW,DL_Accounts_RO,\\\\NAS01\\accounts,45,Yes,',
    'Sales,,,T:,Sales,DL_Sales_RW,DL_Sales_RO,\\\\NAS01\\sales,12,Yes,',
    'Company,E:\\Data\\Company,,P:,Accounts,DL_Company_RW,DL_Company_RO,\\\\NAS01\\public,80,No,',
  ].join('\n'),
  pcs: [
    'Current PC name,New PC name,Assigned user,Windows edition,Local username,Pro/Enterprise?,Local admin pwd known?,BitLocker key saved?,Profile backed up?,Domain joined?,Profile migrated?,User verified?,Notes',
    'DESKTOP-7H2K9,CLT-PC01,Jane Smith,Windows 11 Pro,jane,TRUE,TRUE,TRUE,FALSE,FALSE,FALSE,FALSE,',
    'LAPTOP-AB12,CLT-PC02,Tom Brown,Windows 11 Pro,Tom,TRUE,TRUE,FALSE,FALSE,FALSE,FALSE,FALSE,',
    'DESKTOP-ZZ01,CLT-PC03,Ana Lopez,Windows 10 Pro,Owner,TRUE,FALSE,FALSE,FALSE,FALSE,FALSE,FALSE,',
  ].join('\n'),
};

// Tabs for optional features (used when those features are switched on).
const SAMPLE_V2 = {
  printers: [
    'Printer name,Share name,IP address,MAC address,Driver name,Driver INF path,Location,Groups,Default?,Notes',
    'Office MFP,Office-MFP,192.168.1.150,AA:BB:CC:00:11:22,HP Universal Printing PCL 6,,Reception,"GG_Accounts_Staff, GG_Sales_Staff",Yes,',
    'Accounts printer,Accounts-LJ,192.168.1.51,,HP Universal Printing PCL 6,C:\\Drivers\\HP\\hpcu.inf,Accounts office,GG_Accounts_Staff,No,',
  ].join('\n'),
  serviceAccounts: [
    'Account name,Type,Description,Hosts allowed,Groups,Shares - Read/Write,Notes',
    'svc-scan,Standard,Scan to folder from the MFP,,,Accounts,',
    'gmsa-backup,gMSA,Backup software service,SRV01,,,',
  ].join('\n'),
};

if (typeof module !== 'undefined') module.exports = { SAMPLE_CSV, SAMPLE_V2 };
