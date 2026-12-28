# Bills by email

The scanner emails each scan (from `allsure159`) to mayank@nutriobox.com. `bill-mailer.gs` runs inside that
mailbox every 5 minutes and sends new PDFs to the dashboard, where every page is read as a separate bill and
appears in **Bills entered here** marked **From email**. Nothing is posted to PACT automatically.

## 1. Dashboard (once)

1. Load the purchase history into Supabase: run `sql/stock_inward_history.sql` in the SQL Editor, then
   `node scripts/import-stock-history.js "<Excel file>" --supabase`.
2. Make a secret: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`
3. In Vercel > Settings > Environment Variables, set `INGEST_SECRET` (the value from step 2), `SUPABASE_SERVICE_KEY`
   and `DEEPSEEK_API_KEY`.
4. Deploy.

## 2. Mailbox (once, signed in as mayank@nutriobox.com)

1. Open https://script.google.com > **New project**, and name it "Bill mailer".
2. Replace everything in the editor with the contents of `bill-mailer.gs`, and save.
3. **Project Settings** (gear) > **Script properties**, add:
   - `DASHBOARD_URL`: the live dashboard address, starting with https://
   - `INGEST_SECRET`: the same value as in Vercel
4. Back in the editor, choose the function **setup**, press **Run**, and allow access when Google asks.

Bills received from that day onwards are sent. Older emails are left alone.

## 3. "Fetch Email" in the Add a bill form

Simplest: create an app password at https://myaccount.google.com/apppasswords (signed in to the mailbox, 2-Step
Verification on) and set `GMAIL_USER` and `GMAIL_APP_PASSWORD` in `.env.local`, and in Vercel for the live site.
An app password opens the whole mailbox, so never put it in code or chat; delete it on the same page to cut access.

The Google script below is the alternative when app passwords are not allowed.

Lists the scanner's PDFs and images of the last 30 days, to pick one by hand. It needs no live site, so it also works on
`localhost`. In mayank@'s "Bill mailer" project (steps 1 to 3 above; for this part only `INGEST_SECRET` is needed):

1. **Deploy > New deployment** > gear > **Web app**.
2. **Execute as: Me**, **Who has access: Anyone**. Press **Deploy**, allow access, and copy the **Web app URL** (ends in `/exec`).
   "Anyone" is needed for the dashboard to reach it; without the secret it answers nothing. If "Anyone" is missing, the
   Google Workspace admin has to allow it.
3. Put it in `.env.local` (and in Vercel for the live site) as `GMAIL_SCRIPT_URL=<Web app URL>`. The `INGEST_SECRET` there
   must be the same as in the script properties.
4. Restart the app.

On the live site "Fetch Email" needs the same email-code sign-in as Costing and Salary (src/lib/tools-session.ts), because it
reads a mailbox.

After changing the script: **Deploy > Manage deployments > Edit > New version**.

## 4. Copies in Google Drive

Every bill opened with "Fetch Email" is also copied into the folders **Scan_Bill** and **Sukhna Purchase** in My Drive.
A file that is already there is not copied again. Do this once, signed in to the Google account that owns the folders:

1. https://script.google.com > **New project**, name it "Drive saver", and replace everything with `drive-saver.gs`.
2. **Project Settings** > **Script properties**, add `INGEST_SECRET` with the same value as in `.env.local` / Vercel.
3. Choose the function **setup**, press **Run**, and allow access. The log must show both folders.
4. **Deploy > New deployment** > gear > **Web app**. **Execute as: Me**, **Who has access: Anyone**. Copy the **Web app URL**.
5. Set `DRIVE_SCRIPT_URL=<Web app URL>` in `.env.local` (and in Vercel for the live site), and restart the app.

Optional: `drive/README.md` already files every bill (emailed or not) by date and invoice number in Sukhna Purchase.
With both on, that folder holds each emailed scan twice.

## 5. Added bills in a Google Drive folder

Every bill added in the dashboard is saved in the PC folder (`BILL_INVOICE_ROOT_LOCATION`) and in the Drive folder whose
share link is in `BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE`. Google refuses a user name and password for Drive, so a script does it:

1. Share the folder with the account that will run the script, as **Editor**, and sign in to that account.
2. https://script.google.com > **New project**, replace everything with `bill-folder.gs`.
3. **Project Settings** > **Script properties**: `INGEST_SECRET` with the value of `.env.local`.
4. Choose **setup** > **Run** > allow access. The log says "Ready".
5. **Deploy > New deployment** > gear > **Web app**. **Execute as: Me**, **Who has access: Anyone**. Copy the Web app URL.
6. Set `GOOGLE_DRIVE_SCRIPT_URL=<Web app URL>` in `.env.local`.

The same script also gives the **Online Bill Library** (Add a bill) its files: `list`, `recent`, `get`, `thumbs`. They only read, and
only inside the bills folder. After changing `bill-folder.gs`: paste it, then **Deploy > Manage deployments > edit > New version**, so
that the address stays the same. On Vercel the three settings `BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE`, `GOOGLE_DRIVE_SCRIPT_URL` and
`INGEST_SECRET` are needed. The index is kept in the tables `bill_library_files` and `bill_library_state` (Supabase, server only).

With `IS_INVOICE_QA_TEST_DATA=YES` the bills go to `QA_TESTING_DATA` inside that folder; with anything else to the folder itself.

Use this or `drive/bill-drive.gs` for one folder, not both: each would save its own copy.

## What the Gmail labels mean

- **Bill sent**: every page is in the dashboard.
- **Bill - check by hand**: a page was not a bill, or could not be read after about an hour of trying. Open the PDF
  and add that page with **Add bill** if needed.

No label after 10 minutes: open the project > **Executions** to see the reason. While the dashboard is down the script
keeps trying, and sends the bills when it is back.

To stop it: the project > **Triggers** > delete the trigger.

Bills are filed as `FY 2026-27 / Vendor / December / date_invoice`. Bills saved before 26/12/2026 are in the old order
(vendor first): paste the new `bill-folder.gs`, choose **arrange** at the top and press **Run** once. No new deployment is needed for that.
