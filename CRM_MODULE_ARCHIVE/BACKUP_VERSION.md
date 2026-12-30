# Backup version

| Item | Value |
| --- | --- |
| Date | 2026-12-30 |
| Release branch | `release/crm-safety-memory-optimization-2026-12-30` |
| Previous live SHA | `cd193b1b210dcc0476ba2ca126a43de8ce6feb00` |
| Rollback branch | `release/inventory-reports-export-2026-12-28` (same SHA) |

Messenger, HR and Payroll source is not deleted or moved. It remains in this release, so restoring is a setting change and needs no old code.

## Files that make suspension possible

- `backend/src/constants/moduleRegistry.constants.js`
- `backend/src/constants/moduleState.constants.js`
- `backend/src/controllers/moduleAllocation.controller.js`
- `src/config/menuModuleMap.js`
- `src/utils/moduleAccessDecision.js`
- `src/contexts/MessengerContext.jsx`
- `src/components/layout/Header.jsx`
- `src/App.jsx`
- `src/features/settings/CompanyModuleAllocationPage.jsx`
