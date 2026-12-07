FG robot files for the AWS desktop sukhna-dev-desktop (C:\pact-fg). FG only.

Owner 2026-12-07: "not change the WIP, only work on the FG". The office PC's WIP robot runs
pact-worker\wip_post.js and pact-worker\lib\pact-web-guard.js; those stay as they are.
The FG robot on the AWS desktop runs the copies in this folder instead:

  wip_post.js             -> C:\pact-fg\wip_post.js
  lib\pact-web-guard.js   -> C:\pact-fg\lib\pact-web-guard.js
  ..\fg-shelf-life.json   -> C:\pact-fg\fg-shelf-life.json  (180 days for every FG code, owner: 6 months)
  test_wip_post.js        tests incl. the FG save / lot rules (copy of tests\test_wip_post.js + FG cases)

What these copies add for FG (all only when WIP_KIND=fg):
  - real Post of "FG Receipt from Production" (doc 41043) when C:\pact-fg\ARM_FG exists
  - guard: save allowed only for a NEW 41043 voucher; lot Save & Add only for this lot shape
    ([0,false,"<ALIAS>/<ddmmyy><nn>",mfg,exp,...], e.g. F2B042/07122601), up to 9 tries
  - PACT "Issue voucher posting process has not been completed" -> clear note, nothing saved
  - "Duplicate batch number" -> tries ...02, ...03 (owner's rule) - BUT the Batch Number field is a
    disabled label in PACT, so this stops with "cannot be typed in" until we learn how staff change it
  - logs PACT's answer to the lot call and the Batch Number field's layout when it stops
  - no edit of a saved FG receipt (done by hand in PACT)

Runs as Windows task "PACT FG robot" (at logon of Administrator), loop = run-fg-local.bat.
