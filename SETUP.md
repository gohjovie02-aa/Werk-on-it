# Sales visit app: setup (about 10 minutes)

## 1. Put the script in the TEST COPY of your sheet
1. Open the test copy: https://docs.google.com/spreadsheets/d/13nx1mz7AjJffWw262kP62oH5jABFniXtjTPN8w6yO64/edit
2. Menu **Extensions > Apps Script**.
3. Delete what is in `Code.gs`, paste the whole of `apps-script/Code.gs`, press Save.
4. At the top, pick the function **setup** and press **Run**. Allow the permissions Google asks for (it is your own script).
5. Open **Execution log**. Copy the line "Access key for the app: ...". That is your key.
   setup adds the tabs APP_PLAN, APP_FOLLOWUPS, CLINIC_INFO, APP_LOG after the last tab, and headers VISIT TIME, CONTACT NAME, NOTES in columns Q to S of AREAS (NEW). Nothing else is changed.

## 2. Publish the script as a web app
1. **Deploy > New deployment**, type **Web app**.
2. Execute as: **Me**. Who has access: **Anyone**. (The access key is what keeps others out.)
3. Press Deploy and copy the **Web app URL** (ends in `/exec`).

## 3. Open the app on your iPhone
1. Open the app link in **Safari**.
2. On the Settings screen paste the Web app URL and the access key, tap **Save and connect**.
3. Share button > **Add to Home Screen**.

## Later: switch to your real sheet
Repeat steps 1 and 2 inside the real sheet, then change the URL and key in the app's Settings.

## Good to know
- New visits are inserted directly under that clinic's rows. A new clinic goes at the end of its area's rows.
- Each save has an ID, so a retry or double tap can never add the same visit twice.
- No signal: the visit is kept on the phone and sent the next time the app is open with internet.
- Edits you make in the sheet show up in the app within about a minute, or when you reopen it.
- If you change Code.gs later: Deploy > Manage deployments > edit > Version: New version. The URL stays the same.
