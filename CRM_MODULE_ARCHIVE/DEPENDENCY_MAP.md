# Dependency map — Messenger and HR / Payroll

Archive references only. The source remains in this release.

## Messenger

| Area | Depends on | Must stay active when Messenger is OFF |
| --- | --- | --- |
| Messenger UI `/messenger` | `MessengerPage`, `MessengerProvider`, `/api/v1/messenger` | No |
| Header icon | `useMessenger()`, menu id `messenger` | Hidden when OFF |
| Provider polling | `/messenger/threads`, `/messenger/unread` every 60s | Stopped when OFF |
| Socket.IO | Shared `socket.js` | Yes — used by WhatsApp, tasks, notifications |
| Task chat | `/api/v1/task-chats` | Yes |
| Notifications | `createNotification`, header bell | Yes |
| Account groups | `/api/v1/accounts/masters/groups` | Yes |
| Legacy task groups | `/groups`, `/api/v1/groups` | Yes — previously mis-mapped to Messenger |
| WhatsApp groups | `/api/v1/whatsapp-settings/groups`, `/api/v1/wechat/groups` | Yes |

Incorrect historical mapping: Messenger `apiPrefixes` were `/groups` and `/task-chat`. Those prefixes are not the Messenger API. Correct prefix is `/messenger`.

## HR Management and payroll

| Area | Depends on | Must stay active when HR is OFF |
| --- | --- | --- |
| HR pages `/hr/*` | Eager/lazy HR pages, `/api/v1/hr` | No |
| Payroll UI `/hr/payroll` | `/api/v1/payroll` | No |
| Employee / attendance / salary collections | Historical records | Yes — never delete |
| User Master | `/users` | Yes |
| Department Master | `/users/departments` | Yes |
| Login and permissions | Auth / RBAC | Yes |
| Production | Work orders / production sheets | Yes |
| BOM labour costing | BOM rate field, not payroll | Yes |

No HR startup cron was found. Backend HR/payroll routers stay mounted so restoration is a state change, not a code reload of deleted files.

## Allocation

Company `moduleStates` already override ON/OFF even when `moduleGuardEnabled` is false. This suspension uses that existing rule for `messenger`, `hr`, and `payroll` only. Phase 2 pilot keys remain `tasks`, `crm`, `sales`. Global `moduleGuardEnabled` is not turned on.

## Out of scope

WhatsApp, Data Extractor, shared PDF/Puppeteer services, GST, TDS, TCS, Taxation home, Sales Invoice safety files.
