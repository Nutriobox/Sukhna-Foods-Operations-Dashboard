# WIP robot on AWS Lightsail: plan (2026-12-11, draft for the owner)

Goal: operators press **Submit** on the dashboard WIP page; a robot on the Lightsail box posts the
"Receipt From Production - WIP" voucher (RFP) in the PACT desktop app; the WIP page shows each
challan's status with **Retry**, and a robot bar (Online / version / Restart / Update / Roll back /
Explore PACT), the same as FG.

## 1. How the two robots work today

| | WIP today (office PC) | FG (Lightsail) |
|---|---|---|
| Queue | `wip_pact_queue` (`/api/wip-inbox`, switch `WIP_PACT_QUEUE=on`) | `fg_pact_queue` (`/api/fg-inbox`) |
| Loop | `run-wip-local.bat` -> `wip_agent.py --once` every 15 s | Windows task -> `fg_watch.py` (poll 3 s, one challan at a time) |
| PACT | PACT **web** in Chrome, `wip_post.js` (Playwright, network guard `lib/pact-web-guard.js`) | PACT **desktop** `PACT.VIEW.exe`, `fg_desktop.py` (pywinauto + OCR, press-budget guard) |
| Arm | `ARM_WIP` next to the robot (no file = test run, form filled, no Post) | `C:\pact-fg\ARM_FG_DESKTOP` |
| Claim | conditional PATCH `status=eq.pending -> processing` | same (inside `fg_desktop.py`) |
| Stale | processing > 15 min -> failed "check PACT before Retry" | watcher: row left processing after the run -> failed |
| Duplicates | `pact_doc` on the row; `hand_entered()` (batch already has a hand-made RFP in `pact_wip_receipts`) -> linked, not posted | receipt number range + confirm from `pact_fg_receipts` |
| Qty edit after post | robot opens its own RFP and re-posts it with the new qty | not done by the robot (by hand in PACT) |
| Lot | "Generate Batch Numbers": PACT fills the lot no.; Mfg = challan date, Exp = Mfg + **6 days**; an existing listed lot -> the latest is used | own lot name rule, Exp = Mfg + 364 |
| Material not issued | "no MaterialCost" -> Failed "post the SIP, then Retry" | "Issue voucher posting process has not been completed" -> Failed |
| Status on page | Queued / Posting / Done RFP-.. / Failed + Retry, Edit | same + robot bar + "What the robot saw" |
| Remote control | none (someone at the office PC) | robot bar: status.json / command.json in Storage `fg-robot/_robot/<module>/` |

## 2. What gets built

1. **Watcher module `wip`** in `fg_watch.py` `ROBOTS`: queue `wip_pact_queue`, script `wip_desktop.py`,
   arm file `ARM_WIP_DESKTOP`. `module.txt` = `wip`. Own mutex, own status/command folder
   `_robot/wip/`. `robot_admin.MODULES`, `/api/fg-robot` and `fg-robot.js` learn `wip`, so the WIP page
   (`#wip`) gets the same robot bar.
2. **`wip_desktop.py`** (new, desktop PACT): same steps the office robot does on the web form, done on
   the desktop form the FG robot already drives: open "Receipts From Production - WIP" -> Pending List
   **Search by job name** (never scroll) -> Link Info: Stage 1, tick the WIP item, Add Rows -> Batch
   Allocation "Batch N" -> Qty -> lot window (Mfg = production date, Exp = +6 days; Save & Add only when
   no lot is listed) -> Narration `Entered by AI - DASH-WIP-<id>` -> Post. Reuses `desk_lib.py` and the
   FG robot's tested helpers (search, lot window, doc state, press budget). The screen details come
   from **Explore PACT (read-only)** with module `wip` first; nothing is guessed.
   The Secondary Packing robot needs the same voucher on another job (owner 2026-12-11), so the shared
   part is written once for both.
3. **Safety, same as FG**: without `--save` + arm file it is a **test run**: fills the voucher and stops
   before Save & Add / Post (press budget 0 for Save/Post/Ok/Delete). No claim, no queue change.
4. **Duplicates**: before posting, the robot keeps the office rules: `pact_doc` set -> "already in PACT";
   `hand_entered()` (batch has a hand-made RFP in `pact_wip_receipts`) -> linked, not posted.
5. **Qty edit after post** (the page's Edit on a Done challan): **open question A** below.
6. **Dashboard**: WIP page gets the robot bar; challan badges unchanged (Queued / Posting / Done /
   Failed + Retry); "What the robot saw" for failed WIP challans (run report in `fg-robot/<ref>/`).
   A **Test run (no save)** command in the bar (watcher command `dry` + ref) so the no-save run needs no RDP.
7. **Tests**: pure functions only (lot dates +6, narration/ref checks, row action, handover rule, module
   map), in `test_wip_desktop.py`, `test_fg_watch.py`, `tests/test_wip_agent.py`.

## 3. Handover: never both robots on one challan

* **One switch decides who posts**: new column `wip_robot_settings.poster` = `office` (default) | `aws`
  (`sql/wip_robot_handover.sql`). Set by the owner in the Supabase SQL editor
  (`update wip_robot_settings set poster = 'aws' where id = 1;`), not from the page; the WIP robot
  bar shows which robot posts.
* Office robot (`wip_agent.py`): claims a row only while `poster = office` (missing column = office, so
  nothing changes until the SQL is run).
  AWS watcher: claims only while `poster = aws` **and** `ARM_WIP_DESKTOP` exists.
* Both still claim with the conditional PATCH (`pending -> processing`), and record `claimed_by`
  (`office` | `aws`) on the row, so a row is never taken twice even during the switch-over minute.
* The office PC only follows the switch after it has the new `wip_agent.py`. Until then the rule is:
  **delete `ARM_WIP` on the office PC first, then set poster = aws** (and the reverse to go back).
* Each robot keeps its own arm file: office `ARM_WIP`, AWS `ARM_WIP_DESKTOP`. Either can be paused alone.

## 4. Order of work

1. Owner agrees this plan + answers A-C.
2. Code + tests (this branch `feat/wip-desktop-robot`, built on `feat/sp-robot`). Office robot keeps
   running unchanged; `poster` stays `office`.
3. Push the branch (owner OK). The FG watcher must run this code first (PACT turn lock, section 5):
   FG robot bar **Update** with `C:\pact-fg\update-branch.txt` = this branch (or after a merge). Then, signed
   in as the FG Windows user, `install-watcher.ps1 wip` with `C:\pact-wip\update-branch.txt` = this branch.
   No arm file.
4. **Explore PACT (read-only)** from the WIP robot bar -> fill in the screen steps of `wip_desktop.py`.
5. **Test run (no save)** on a real pending challan -> report + screenshots, stops before Save & Add.
6. **One watched real post**: owner watching. Owner deletes office `ARM_WIP`, sets poster = aws, puts
   `ARM_WIP_DESKTOP`; one challan Retry/Submit; check the RFP in PACT. Then back to poster = office
   (or keep aws if the owner says so).
7. Office robot off: only when the owner says so after real challans posted correctly on AWS.

## Open questions for the owner

* **A. Qty edit after a challan is posted.** Office robot re-opens its RFP and re-posts it. For the AWS
  robot: (1) same (more PACT steps to learn, done after the first posts work), or (2) for now the
  challan goes Failed "change RFP-.. in PACT by hand" like FG.
* **B. Where the WIP robot runs. ANSWERED 2026-12-11: (3) share the FG user's PACT** (see section 5).
  The options were: The Lightsail box allows 2 signed-in users without RDS licences
  (FG + Secondary Packing already planned). Options: (1) its own box from a snapshot of the FG box
  (own monthly cost, no licence), (2) a 3rd user on the FG box (needs RDS licences + more memory),
  (3) WIP and FG share the FG user's PACT, taking turns (no extra cost; a WIP challan waits while an
  FG one posts and vice versa).
* **C. PACT login**: settled by B: the WIP robot uses the PACT already open for the FG robot (same login).

## Built on this branch (2026-12-11, nothing run on the box, nothing in PACT)

* `sql/wip_robot_handover.sql` (not run yet): `wip_robot_settings.poster`, `wip_pact_queue.claimed_by`.
* `wip_agent.py` (office): idles unless poster = office (missing column = office, unreadable = idle);
  `claim(row, by=)` records `claimed_by` only for the AWS robot. Tests in `tests/test_wip_agent.py`.
* `fg_watch.py`: module `wip` (queue `wip_pact_queue`, `wip_desktop.py`, `ARM_WIP_DESKTOP`), waits while
  poster is not `aws`; heartbeat reports `poster`; command `dry` (+ ref) = test run of one challan.
* `wip_desktop.py`: queue rules from `wip_agent.py` (claim as aws, hand RFP, already posted, finish),
  lot dates +6 days, narration, refusals. PACT screen steps: `SCREENS_READY = False` until Explore PACT;
  a save run then refuses before claiming and the watcher backs off 60 s. Qty edit after post ->
  Failed "change the RFP in PACT by hand" (question A).
* `robot_admin.py`: module `wip`; its folder also gets `wip_agent.py` from the repo (FG box untouched).
  `install-watcher.ps1 wip` (also copies `jobs_sync.py` from `C:\pact-fg`).
* Dashboard: `/api/fg-robot` + `fg-robot.js` know `wip`; the bar shows on the WIP page only once the
  AWS WIP robot has sent a heartbeat; buttons incl. **Test run (no save)** and **Explore PACT**.
* Still to do after the owner's answers: the desktop screen steps (after Explore), run report upload
  for `DASH-WIP-` refs ("What the robot saw"), then steps 5-7 of the order of work.

## 5. Sharing the FG user's PACT (owner 2026-12-11)

* Two watchers, one Windows user (the FG one), one PACT window: `C:\pact-fg` (module fg) and `C:\pact-wip`
  (module wip), each with its own scheduled task, status, commands, arm file and updates.
* **PACT turn lock**: a named Windows mutex `Global\PactDesktopTurn`. Each watcher holds it for a whole
  challan run, an Explore and a Test run; the other waits (up to 8 min, then tries next round). A WIP
  challan waits while an FG one posts and the other way round.
* The FG watcher reports `pact_turn: true` in its status. The WIP watcher posts, explores or test-runs only
  while that FG status is fresh (< 2 min) and has `pact_turn`, so an old FG watcher without the lock (or an
  FG watcher that is down) never shares PACT with it: the WIP robot just waits.
* Each robot leaves PACT as it found it: its own voucher tabs closed at the end of every run (the WIP screen
  steps must do this, as `fg_desktop.py` does with `close_fg_tabs`).
* Memory: one PACT, no extra Windows user, no Remote Desktop licence.
