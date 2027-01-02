# PACT to Tally: Windows connector

A small program for the PC where TallyPrime runs. It calls the dashboard over HTTPS (outbound only), and talks to Tally only on the same PC.
It listens only on 127.0.0.1:5071, for the PACT menu inside Tally on the same PC. It has a fixed list of jobs: check the company, read names, read vouchers, look for one invoice, post one approved invoice.

## Server, once
1. Supabase, dashboard project: run `sql/pact_tally.sql` (adds new tables only, changes no existing one).
2. The connector key: make a random text of 32 characters or more. Put it in `config.json` on the Tally PC, and only its SHA-256 in `pact_tally_config.connector_key_hash`.
3. `pact_tally_config`: `write_mode` = `off`, `test` or `live`; `company_guid` and `company_name` = the one company a voucher may go to; `approvers` = extra emails that may approve (admins of Production Tracking can already approve).
4. Anyone can view the page. Linking, approving and posting need the email sign-in (`dashboard_tool_emails`) of an approver, for the TEST company too.

## Tally PC
1. Node.js 18 or newer. TallyPrime: F1 > Settings > Connectivity > Client/Server: port 9000. Open the company.
2. Copy this folder to the PC. Copy `config.example.json` to `config.json` and fill in `dashboardUrl`, `token` (same as above), `companyName`, `companyGuid`.
   `self-test.bat` prints the id of the open company. Never send `config.json` to anyone.
3. `writeMode`: `off` = checking only. `test` = only a company whose name contains the word TEST. `live` = a real company. The dashboard must be set to the same mode and the same company, otherwise nothing is posted.
4. Close the old "PACT Import app". While it runs (port 5070) the connector refuses to post.
5. Tally menu: F1 > TDLs & AddOns > F4 > add `AllsurePACTImport.tdl` (this folder, v1.4). Gateway of Tally then has PACT to Tally Import, but only in the company whose id is in `PLCompany` in that file. Load only this one TDL.
6. Run `start-connector.bat` and keep the window open. The page shows Connected within a few seconds.

`self-test.bat` works without the dashboard: it reads Tally and posts the made-up invoices of `test-vouchers.json` into the TEST company, tries each one twice, and writes `selftest-report.txt`.

## Undo
- Stop: close the connector window. Nothing more can reach Tally.
- Posting off: `writeMode` = `off` in `config.json`, or `update pact_tally_config set write_mode = 'off'` in Supabase.
- Remove: delete this folder. Revert the commit of the page. The "Undo" line at the top of `sql/pact_tally.sql` removes the tables.
- Test vouchers: in the TEST company, delete the ones whose narration starts with `[PACT:sales:MOCK-`.

## Going live with the real company
1. Take a Tally backup. 2. Install the connector on the PC that has the real company open. 3. Put that company's name and id in `config.json`, `writeMode` = `live`.
4. In `pact_tally_config` set the same company and `write_mode` = `live`.    Put its id in `PLCompany` in `AllsurePACTImport.tdl`. 5. On the page: confirm a correct Sales voucher, link ledgers and items. 6. Approve and post one invoice, check it in Tally, then continue.

## Demo copy "Allsure PACT Import" (from 29 Dec 2026)
The connector works with one company at a time: `companyName` and `companyGuid` in `config.json`, and the same two in `pact_tally_config`. To go back to PACT Test Company, copy `Backup 2026-12-29/settings/config-pact-test-company.json` over `config.json`, set the same name and id in `pact_tally_config`, and restart `start-connector.bat`.
The copy has the same id as the original company. Posting is possible only when the NAME is "Allsure PACT Import" too, so never rename the original to that.
The dashboard compares PACT with these books (`books` command, about 4 minutes for six months) and blocks invoices that are, or may be, entered already.

## Automatic posting (1.4.0, 30 Dec 2026)
Every minute the connector asks the dashboard for one round of checking (`action: auto`), with or without an open browser. The dashboard decides (`src/lib/pactTally/auto.ts`); the connector only posts what it is given, looks in Tally first, sends once and reads the voucher back, GST ledgers included.
Switch: no longer on the page (removed 31 Dec 2026); an approver changes it with POST /api/pact-tally/auto (table `pact_tally_auto`: `enabled`, `since`, `edu`). Only invoices dated on or after `since`, only a demo company. Set `edu` off after TallyPrime has a licence: without one Tally takes only the 1st, 2nd and 31st.
A failed post is tried again after 2, 5, 15 and 60 minutes, five tries at most. An unclear one is only looked up, never sent again.
Undo: switch it off there, or put back connector 1.3.1 from `Backup 2026-12-30`.

## Many messages, one voucher; Stock Outward (1.6.0, 30 Dec 2026)

- The dashboard keeps one record per PACT document (`pact_tally_records`) and joins every message into it. This PC only ever gets a finished one.
- Two registers may be posted: `sales`, and `outward` (PACTKind "Outward to Outlets", tag `[PACT:outward:<doc>]`). An outlet in our own state is a Branch Transfer without GST, another state is a sale with IGST.
- A correction from PACT after posting is only compared (`reconcile`). A second voucher is never made.

## Ledger mapping (1.5.0, 30 Dec 2026)
The `ledgers` operation reads every ledger with its Tally id (GUID), group, GSTIN and PAN. It only exports; it never writes. The dashboard then decides (`src/lib/pactTally/ledgerMap.ts`) and stores `pact_tally_parties`.
When: every day at 4:00 AM India time (`pact_tally_config.ledger_sync_at`), and at once with "Sync from Tally". One run at a time (`pact_tally_ledger_syncs`). The PC must be on with TallyPrime and this connector open; a missed run starts by itself when they are back.
A person's links are in `pact_tally_settings` (`party:<key>`) and always win; they follow a rename by the ledger's id.

## Every ledger of Tally (1.7.0, 1 Jan 2027)

The `ledgers` operation also reads the ledger's own number (MasterId), its main group and the GST registration type. It only asks Tally for exports. It runs every 15 minutes (only what changed is stored), at 4:00 AM and on Sync again; Ledger Mapping > Total Ledgers lists all of them. Balances, phone numbers and e-mail addresses are not read.
New program files in this folder: the connector starts again by itself between two commands.
