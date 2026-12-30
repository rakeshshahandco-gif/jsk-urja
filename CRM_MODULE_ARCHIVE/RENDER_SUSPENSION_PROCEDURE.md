# Suspend Messenger, HR and Payroll on Render

Deploying this release does **not** suspend anything. Localhost settings are stored in the localhost database and do not move to production. The owner decides when to do this, after the deployment is confirmed healthy.

## Before you start

1. Sign in with a System Admin (superadmin) login.
2. In the left menu open **Super Admin → Platform Setup → Company Module Allocation** and select the JSK company. Always open it from the menu. Refreshing this page, or opening it by a saved link, shows "Access Denied" even to a System Admin. If that happens, go to Home and open it from the menu again.
3. Take a screenshot of the whole page. This is your record of the current settings.
4. If the page says the configuration is locked, stop. Unlocking is a separate owner decision.

## Suspend

1. In **Module states**, set `messenger`, `hr` and `payroll` to **OFF**. Add a remark such as "Suspended by owner" and the date.
2. Press **Save Messenger / HR / Payroll only**.

**Do not press "Save Allocation" or "Apply industry template defaults" for this.** If the company has never had a full allocation, "Save Allocation" blocks every module that is not ticked, including Purchase, Inventory, Accounts and GST. The page warns before doing so. Leave the module guard setting as it is.

## Check straight away

The server can take up to 30 seconds to apply the change. Go to Home, refresh the browser, then check:

- Messenger menu, Messenger header icon and HR menu are gone.
- Sales, Purchase, Inventory, Accounts, GST, TDS and Data Extractor open normally.
- WhatsApp, task chat, account groups and notifications work.

If anything else is missing, set the three states back to **ON**, press the same button, and compare with your screenshot.

No record, permission or setting of these modules is deleted. To bring them back, see `RESTORE_INSTRUCTIONS.md`.
