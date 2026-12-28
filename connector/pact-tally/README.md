# PACT to Tally: Windows connector

A small program for the PC where TallyPrime runs. It calls the dashboard over HTTPS (outbound only), and talks to Tally only on the same PC.
It opens no port, and has a fixed list of jobs: check the company, read names, read vouchers, look for one invoice, post one TEST invoice.

## Server, once
1. Supabase, dashboard project, SQL editor: run `sql/pact_tally.sql` (adds five new tables, changes no existing one).
2. Vercel, project `sukhna-foods-operations-dashboard`, Environment Variables, **Preview only** for now:
   - `PACT_TALLY_CONNECTOR_TOKEN` = a new random secret, 32 characters or more
   - `PACT_TALLY_WRITE_MODE` = `test`, and `PACT_TALLY_TEST_COMPANY_GUID` = the id of the TEST company. Leave both out for read-only.
   - `PACT_TALLY_APPROVERS` = emails that may approve, comma separated (admins of Production Tracking can already approve)
   - `AIFI_SUPABASE_URL`, `AIFI_SUPABASE_SERVICE_KEY` = the values already used in Production, if Preview does not have them
3. Everyone who opens the page must be in `dashboard_tool_emails` (the same list as Factory Costing and Salary Structure).

## Tally PC
1. Node.js 18 or newer. TallyPrime: F1 > Settings > Connectivity > Client/Server: port 9000. Open the company.
2. Copy this folder to the PC. Copy `config.example.json` to `config.json` and fill in `dashboardUrl`, `token` (same as above), `companyName`, `companyGuid`.
   `self-test.bat` prints the id of the open company. Never send `config.json` to anyone.
3. Keep `writeMode` as `off` for read-only. `test` works only when the company name contains the word TEST.
4. Close the old "PACT Import app". While it runs (port 5070) the connector refuses to post.
5. Run `start-connector.bat` and keep the window open. The page shows Connected within a few seconds.

`self-test.bat` works without the dashboard: it reads Tally and posts the made-up invoices of `test-vouchers.json` into the TEST company, tries each one twice, and writes `selftest-report.txt`.

## Undo
- Stop: close the connector window. Nothing more can reach Tally.
- Posting off: `writeMode` = `off` in `config.json`, or remove `PACT_TALLY_WRITE_MODE` in Vercel.
- Remove: delete this folder. Revert the commit of the page. The "Undo" line at the top of `sql/pact_tally.sql` removes the tables.
- Test vouchers: in the TEST company, delete the ones whose narration starts with `[PACT:sales:MOCK-`.
