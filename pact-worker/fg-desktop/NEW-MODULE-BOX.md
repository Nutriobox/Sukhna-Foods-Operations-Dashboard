# One Windows user and robot per module (owner 2026-12-10)

WIP is not part of this (owner 2026-12-10: "not change the WIP"; WIP keeps its Chrome robot).
Each module has its own Windows user, its own PACT login and its own robot, so the modules post at
the same time and a problem in one does not stop the others.

| Module | Code | Folder | Scheduled task | Dashboard page | Robot |
|---|---|---|---|---|---|
| FG receipts | `fg` | `C:\pact-fg` | PACT FG desktop watcher | FG receipts | working |
| Secondary Packing | `sp` | `C:\pact-sp` | PACT SP desktop watcher | Stock Secondary Packing (PACT: Receipt From Production on the carton job, owner 2026-12-11) | being built (2nd user `pact-sp` on the FG box) |
| Material Return to Store | `mr` | `C:\pact-mr` | PACT MR desktop watcher | Material Return to Store | not built yet |

Every module runs the same watcher from its own folder. It reports to its own robot bar on the dashboard
and takes Restart / Update / Roll back / Explore PACT from that bar. Only the `fg` robot reads the FG queue;
the others read no queue until their robot is built. One watcher per module per box (a Windows lock per
module), and the installer only ever stops its own module's watcher.

## Where the users live

* **All users on one box** (the FG box). Windows Server lets only **2** people be signed in at the same time
  without Remote Desktop licences (RDS CALs). FG + one more module works as is. For all 3 modules on one box,
  the box needs the Remote Desktop Session Host role and RDS user licences (bought from Microsoft / through AWS
  License Manager), and more memory (each PACT uses about 1 GB; the box has 8 GB).
* **One box per module** (Lightsail snapshot of the FG box). No licence limit; each box costs its own monthly
  price. Steps below.

Each robot needs its user **signed in** (the RDP tab closed, not signed out), with PACT open.

## Add a module user on a box (done by a person; Claude does not handle passwords)

1. Sign in to the box by RDP as Administrator. **Computer Management > Local Users and Groups > Users >
   New User**: e.g. `pact-sp`, your own password, "Password never expires". Add it to the **Remote Desktop
   Users** group.
2. Sign in by RDP as that user. Open PACT and log in with this module's own PACT user. Leave PACT open.
3. In PowerShell (as that user):

   ```powershell
   iwr 'https://raw.githubusercontent.com/Nutriobox/Sukhna-Foods-Operations-Dashboard/feat/wip-daily-entry/pact-worker/fg-desktop/install-watcher.ps1' -UseBasicParsing -OutFile $env:TEMP\install-watcher.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\install-watcher.ps1 sp
   ```

   (`sp` or `mr`. Leave it off for FG.) It makes `C:\pact-<module>`, copies the dashboard connection
   from `C:\pact-fg`, installs and tests the robot, and creates this user's scheduled task. It ends with
   **Done** (green) or **NOT installed** (red).
4. Close the RDP tab (do not sign out). The module's bar shows **Online** within a minute.

## A separate box for a module (instead of a user on the FG box)

1. **Pause FG posting, then snapshot.** A copy starts the FG watcher as soon as someone signs in to it,
   so the copy must not carry the arm file. When no FG challan is running, on the FG box rename
   `C:\pact-fg\ARM_FG_DESKTOP` to `ARM_FG_DESKTOP.off`; in the **Lightsail console > Snapshots** take a
   snapshot of `sukhna-dev-desktop-ls`; when it shows as created, rename the file back.
2. **Create an instance from that snapshot**, e.g. `sukhna-sp-desktop-ls`. Open RDP (3389) only to the
   office IPs.
3. Sign in by RDP. **Before anything else**, in PowerShell:

   ```powershell
   Remove-Item C:\pact-fg\ARM_FG_DESKTOP, C:\pact-fg\ARM_FG_DESKTOP.off -ErrorAction SilentlyContinue
   Disable-ScheduledTask -TaskName 'PACT FG desktop watcher'
   Stop-Service AmazonSSMAgent; Set-Service AmazonSSMAgent -StartupType Disabled
   ```

   (The last line stops the copied AWS Systems Manager registration, which belongs to the FG box.)
4. Then follow "Add a module user" above on this box.

## Before a module posts

The module's robot must exist and be tested first (Explore PACT read-only, then a no-save dry run, then
one real voucher with the owner watching). Only then put that module's arm file in its folder.

## Speed setting

`wait-scale.txt` in a module's folder sets how long the robot's fixed pauses are: `0.5` (default since
2026-12-10, about half), `1` = the old speed. Every step is still read back and checked either way.

## After a box restarts

Someone signs in once by RDP as each module user and opens PACT, then closes the RDP tab.
