PACT to Tally: what runs by itself

On the server (no PC, browser or Claude needed)
  4:00 AM  ledger sync, then parties, matching, recheck, pending invoices, and the report at 4:30 AM. Each step waits for the one before.
  Every 5 minutes: PACT, the PACT reader, the connector and Tally are checked. Temporary failures are tried again.
  Report: https://opsdashboard.sukhnafoods.com/pact-to-tally/report

On this PC (Windows Task Scheduler)
  "PACT to Tally - Keep running"         every 5 minutes and at sign-in: starts the connector when it is not running
  "PACT to Tally - Daily browser check"  4:35 AM: Playwright opens the live page in the background and checks it

The PC must be on, signed in to Windows and online, and TallyPrime must be open with PACT Test Company.
A missed run is done as soon as the PC is back on the same day.

setup.bat          makes or repairs the two tasks
run-now.bat        starts both at once
remove-tasks.bat   takes both away
logs               what happened, and a picture when a check failed
