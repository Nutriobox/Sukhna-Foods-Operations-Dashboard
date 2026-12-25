# Sukhna daily usage report (separate add-on)

Measures how much work goes through the Sukhna Dashboard and the screens compared with direct PACT work,
and builds one report per day for WhatsApp.

**It is separate from the live system.** It only reads (every request is a GET, checked by a test), it
writes only inside its own folder on the PC it runs on, it adds no table, no route, no setting and no
dependency, and nothing in the dashboard, the robots, the print programs or the screens knows it exists.
Switch it off or delete the folder and everything else runs exactly as before.

## What it reads

| For | Source (read only) |
| --- | --- |
| Transactions made by the Dashboard | the posting queues `wip_pact_queue`, `fg_pact_queue`, `sp_pact_queue`, `stock_issue_jobs` (row done + PACT voucher number) |
| Transactions in PACT | PACT's own Process Flow report, which the existing sync saves per date (`pact-reports/<date>/process-flow.csv`): Issue No / PMIssue No, WIP No, FG No, Secondary No |
| Screen printing | `print_requests` (one row = one print job on one screen) and each job's own label file: the number of stickers is the sum of the file's `PRINT` commands |
| Screens online | `print_devices.last_seen` |
| Direct PACT printing | Windows print log (event 307) of the PCs where people print from PACT, read by `pact-print-collector.ps1`. **Not installed yet**: until then the report says Unavailable |

## Rules

- **Dashboard** = a queue row marked done inside the window (one per voucher number).
- **PACT** = a voucher that appeared in PACT inside the window and that no queue row ever recorded.
- **Unknown** = such a voucher on a job + batch where the Dashboard tried and did not record a number.
- Who created a transaction and who printed its stickers are counted separately.
- **Submit & Print** = the sticker job made right after a Dashboard post. **Reprint** = a job by voucher
  number (the Reprint button), a job printed again, or the dashboard's own reprint counter going up.
- What could not be read is written as **Unavailable**, never as 0. Test and calibration prints are left out.

## Running

```
node run.js preview [YYYY-MM-DD]     build and show, sends nothing, saves nothing
node run.js tick                     do whatever is due (meant for a scheduled task every 5 minutes)
node run.js status                   what was sent / is waiting
node --test test                     the tests (made-up data only)
```

`tick` takes a small snapshot at the window start, builds the report after the window, waits up to
`waitForDataMinutes` for a PACT read that is newer than the window end, sends once, tries again on failure
(the same text), and deletes its temporary files only after delivery. State is on disk, so a restart
changes nothing. `config.json` (copy `config.example.json`) holds the window, the send time and the
recipient; changing them needs no code change. Sending is **off** until `send.mode` is set.

## Rollback

Delete the Windows task "Sukhna Usage Report", the Claude scheduled task that sends to WhatsApp, and the folder `C:\SukhnaUsageReport`. Nothing else was touched.

Install on a PC in a plain folder such as `C:\SukhnaUsageReport` (not under `%LOCALAPPDATA%`: a folder made there from the Claude app is not visible to Windows tasks), with `config.json` setting `stateDir` and `pactPrintDir`. Without an administrator the print reader uses the Windows print counters (jobs per run, any program on the TSC queues).
