# Verification report

Date: 2026-12-30. Tested on localhost with throwaway copies of the development database. Nothing was tested on Render, and no production data was read or changed.

The release was tested on two kinds of company: one with a full module allocation (like localhost) and one that never had one.

| Check | Result on both |
| --- | --- |
| Messenger, HR and Payroll APIs after OFF | 403 |
| 30 other API checks, including Sales, Purchase, Stock, Accounts, GST, TDS, WhatsApp, task chat, account groups, notifications and Data Extractor | Same answer as before |
| Module guard and "allocation configured" flag | Unchanged |
| Messenger and HR records, roles and users | Same counts |
| Data Extractor setting | Unchanged |
| WhatsApp OFF through this control | Refused (400) |
| After ON | Every API back to its original answer |

## Problem found and corrected before release

"Save Allocation" on a company that never had a full allocation also blocked Purchase, Stock, Accounts, GST and others. The page now has a separate **Save Messenger / HR / Payroll only** button, and "Save Allocation" warns first in that case.

## Memory

Suspension on localhost did not measurably reduce backend memory. It stops the 60-second Messenger polling per signed-in user, and the Messenger and HR pages now load only when opened.
