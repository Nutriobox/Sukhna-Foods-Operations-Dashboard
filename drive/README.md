# Bills in Google Drive

`bill-drive.gs` runs in the Google account that owns the Drive folder "Sukhna Purchase" (shayali@nutriobox.com) every 5
minutes and saves each new bill as a PDF: `Sukhna Purchase / 2026-12-23 / <invoice no> - <vendor>.pdf`. The folder is the
day the bill was received. The same invoice entered twice is saved once; a corrected invoice number renames the file.
The items of the same bills are listed in the Google Sheet "Sukhna Purchase data" in that folder, one row per item. Its tab
"Bills" is rewritten when a bill changes, so notes belong in another tab.
Bills received before 2026-12-23 are not copied (`DRIVE_FROM` in src/lib/billDrive.ts).

Setup, signed in as that account: script.google.com > project "Sukhna Purchase bills" with both files of this folder
(Project Settings > show appsscript.json) > choose **setup** > **Run** > allow access.

The server accepts only that account and the first script that called it. For a new script project, empty the table
`bill_drive_client`. To stop: the project > Triggers > delete the trigger. Errors: the project > Executions.
