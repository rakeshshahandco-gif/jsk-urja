# Restore Messenger, HR and Payroll

Works the same on localhost and on Render. No code change or deployment is needed.

1. Sign in with a System Admin (superadmin) login. In the left menu open **Super Admin → Platform Setup → Company Module Allocation**. Do not refresh that page; it would show "Access Denied".
2. Set `messenger`, `hr` and `payroll` to **ON**. You can restore only one of them. For the HR screens to include payroll, turn on both `hr` and `payroll`.
3. Press **Save Messenger / HR / Payroll only**. Leave the module guard setting as it is.
4. Go to Home, wait up to 30 seconds and refresh the browser.
5. Check that the Messenger menu, header icon and HR menu are back, and that old messages, employees and attendance are visible.

Equivalent API call (Platform Admin):

```http
PUT /api/v1/module-allocation/company/<companyId>
{
  "moduleStates": [
    { "moduleKey": "messenger", "state": "ON" },
    { "moduleKey": "hr", "state": "ON" },
    { "moduleKey": "payroll", "state": "ON" }
  ]
}
```

The update merges by `moduleKey`. Other modules keep their state, and later CRM improvements are not overwritten.

## Data

Never delete `msgthreads`, `msgmessages`, `msgunreads`, `employees`, `attendances`, `shifts`, `holidays`, `salaryworkings` or `hrsettings`.
