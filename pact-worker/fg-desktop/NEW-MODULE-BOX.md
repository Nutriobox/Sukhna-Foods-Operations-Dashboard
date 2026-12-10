# One Lightsail box per module (owner 2026-12-10)

Each module has its own Windows box, its own Windows sign-in and its own PACT login, so the
modules post at the same time and a problem in one does not stop the others.

| Module | `module.txt` | Dashboard page | Robot |
|---|---|---|---|
| FG receipts | `fg` | FG receipts (`#fg`) | working: `sukhna-dev-desktop-ls` |
| Secondary Packing | `sp` | Stock Secondary Packing (`#sp`) | not built yet |
| Material Return to Store | `mr` | Material Return to Store (`#mr`) | not built yet |

Every box runs the same watcher (`C:\pact-fg\fg_watch.py`). It reports to the dashboard bar of its
module (`fg-robot` bucket, `_robot/<module>/status.json`) and takes Restart / Update / Roll back from
that bar. Only a box whose `module.txt` is `fg` (or missing) reads the FG queue; `sp` and `mr` boxes
read no queue until their robot is built.

## Make a new module box (done by a person; Claude does not type passwords)

1. **Pause FG posting, then snapshot.** A copy starts the FG watcher as soon as someone signs in to it,
   so the copy must not carry the arm file. When no FG challan is running, on the FG box rename
   `C:\pact-fg\ARM_FG_DESKTOP` to `ARM_FG_DESKTOP.off`; in the **Lightsail console → Snapshots** take a
   snapshot of `sukhna-dev-desktop-ls`; when the snapshot shows as created, rename the file back.
   (Challans submitted meanwhile wait as pending and are posted after.)
   The snapshot already has Python, PACT, the robot, and the scheduled tasks (watcher,
   keep-screen-on-disconnect, console screen size).
2. **Create an instance from that snapshot** with the same plan. Name it after the module,
   e.g. `sukhna-sp-desktop-ls`. Open RDP (3389) only to the office IPs, like the FG box.
3. **Sign in by RDP** and set the Windows password for this box (each box has its own).
4. **Before anything else**, open PowerShell and run these lines (they stop the copied FG robot from
   posting and set the module):

   ```powershell
   Remove-Item C:\pact-fg\ARM_FG_DESKTOP, C:\pact-fg\ARM_FG_DESKTOP.off, C:\pact-fg\VERSION.json, C:\pact-fg\last-command*.* -ErrorAction SilentlyContinue
   Set-Content C:\pact-fg\module.txt sp
   Stop-Service AmazonSSMAgent; Set-Service AmazonSSMAgent -StartupType Disabled
   ```

   (`sp` for Secondary Packing, `mr` for Material Return.) The last line stops the copied AWS Systems
   Manager registration, which belongs to the FG box; two boxes with one registration would fight.
5. **Open PACT and sign in** with this module's own PACT user. Leave PACT open.
6. **Install the watcher once:**

   ```powershell
   iwr 'https://raw.githubusercontent.com/Nutriobox/Sukhna-Foods-Operations-Dashboard/feat/wip-daily-entry/pact-worker/fg-desktop/install-watcher.ps1' -UseBasicParsing -OutFile C:\pact-fg\install-watcher.ps1; powershell -ExecutionPolicy Bypass -File C:\pact-fg\install-watcher.ps1
   ```

7. **Close the RDP tab** (do not sign out). The module's bar on the dashboard shows **Online** within a
   minute. From then on use **Update robot** on that page.

## Before a module posts

The module's robot must exist and be tested first (read-only, then one challan with the owner
watching). Only then put the arm file back on that box.

## After a box restarts

Someone signs in once by RDP and opens PACT, then closes the RDP tab. (Windows auto-sign-in is
possible with Microsoft's Autologon tool, set up by a person; Claude does not handle the password.)
