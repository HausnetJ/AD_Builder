// Generate scripts for three option sets (own tenant + hybrid + federation, shared tenant + Cloud Sync + Entra join, no tenant)
// Usage: node tools/gen-sets.js <outDir>   -> <outDir>/setA, setB, setC
const fs=require('fs'),path=require('path');const G=require('../src/adgen.js');const {SAMPLE_CSV}=require('../test/fixtures.js');
const B64=Buffer.from('00112233445566778899aabbccddeeff','hex').toString('base64');
const users=['First name,Last name,Display name,Username (sAMAccountName),UPN / Email,Department,Job title,Role,Manager,Primary PC,Existing M365 account?,Cloud UPN,Cloud account,ImmutableId,Notes',
`Jane,Smith,Jane Smith,jane.smith,jane.smith@client.com,Accounts,Accounts Manager,Accounts - Manager,,CLT-PC01,Yes,jane.smith@client.com,Synced from old.local,${B64},`,
'Tom,Brown,Tom Brown,tom.brown,tom.brown@client.com,Accounts,Bookkeeper,Accounts - Staff,Jane Smith,CLT-PC02,Yes,tom.brown@client.com,Cloud only,,',
'Ana,Lopez,Ana Lopez,ana.lopez,ana.lopez@client.com,Sales,Sales Rep,Sales - Staff,Jane Smith,CLT-PC03,No,,,,'].join('\n');
const sets={
 A:{tenantMode:'own',syncTool:'connect',cloudMatch:'hard',pcJoin:'hybrid',federationPlan:'managed',cloudDomains:"client.com, Federated, ADFS, https://sts.client.com/adfs/ls/\nclient.onmicrosoft.com, Managed"},
 B:{tenantMode:'shared',syncTool:'cloudSync',cloudMatch:'hard',pcJoin:'entra',tenantDomain:'group.com',cloudDomains:"group.com, Federated, Okta\nclient.com, Managed"},
 C:{tenantMode:'none',syncTool:'none',cloudMatch:'none'}};
for(const [k,o] of Object.entries(sets)){const s=Object.assign(G.defaultSettings(),{tenantId:'11111111-2222-3333-4444-555555555555'},o);
 const iss=G.validateSettings(s);const d={};for(const t in SAMPLE_CSV)d[t]=G.mapTab(t,SAMPLE_CSV[t]).rows;d.users=G.mapTab('users',users).rows;
 const r=G.buildModel(s,d);const errs=iss.concat(r.issues).filter(i=>i.level=='error');if(errs.length)throw new Error(k+JSON.stringify(errs));
 const dir=require('path').join(process.argv[2]||require('os').tmpdir(),'set'+k);fs.rmSync(dir,{recursive:true,force:true});fs.mkdirSync(dir+'/Tests',{recursive:true});
 for(const f of G.generateAll(r.model,{generatedAt:'2026-12-15 00:00:00'}))fs.writeFileSync(path.join(dir,f.file),f.content);
 console.log(k, fs.readdirSync(dir).filter(f=>/^0[89]|99/.test(f)).join(' '), '| warnings:', iss.filter(i=>i.level=='warn').map(i=>i.msg.slice(0,70)).join(' / '));}
