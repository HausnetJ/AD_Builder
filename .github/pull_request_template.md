## Summary of changes
- Files:
- Purpose:
- Design doc / issue:

## Checklist
- [ ] Design doc attached or linked (for anything bigger than a small fix)
- [ ] Unit tests added and passing (`npm test`)
- [ ] Page tests passing (`npm run test:page`)
- [ ] Generated scripts pass parse, PSScriptAnalyzer, harness and undo checks (`npm run check:ps`)
- [ ] `dist/index.html` rebuilt (`npm run build`) and golden files reviewed if they changed
- [ ] New or changed script steps are dry-run by default, plan-locked, idempotent and recorded in the undo manifest
- [ ] Diff reviewed for secrets and client data (none in code, fixtures or golden files)
- [ ] Rollback steps noted below

## Rollback
