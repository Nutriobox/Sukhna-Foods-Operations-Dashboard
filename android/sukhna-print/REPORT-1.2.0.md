# Sukhna Print 1.2.0 – keeps printing in the background, recovers after any stop, never prints twice

Date: 28 Dec 2026. Status: **built and tested on this PC. Not installed anywhere, not committed, nothing live changed.**

- APK: `android/sukhna-print/build/SukhnaPrintAndroid.apk` in the worktree. A copy is in the session notes folder as
  `SukhnaPrint-1.2.0.apk`.
  - Package com.sukhnafoods.print, versionCode 6.
  - SHA-256: 1e65c661166148e5e601b1dd8fd2fac41fdeea3be2d5a642360e2fcec589ae30.
  - Signed with the same key as 1.1.0 / 1.1.1, so it installs over them and the screen stays paired.
- Source: worktree `.claude/worktrees/print-app-recovery`, branch `feat/print-app-recovery` (made from 1.1.1,
  8bf6685), folder `android/sukhna-print`. Not committed.

## 1. What I found (how it works today)

1. The dashboard (or the robot) puts a print job in the queue for one screen.
2. The app on that screen asks for its jobs every 5 s.
3. The server marks a job "sending" when it hands it out. It **hands it out again after 10 minutes** if the app has
   not reported a result.
4. The app sends the whole file to Sukhna Print Bridge, then reports printed / failed.
5. The app keeps its only memory of what it already printed in memory. That memory is lost when the app restarts.

How a print can be lost or doubled today:
1. **Printed twice:** the app is killed, updated, or the screen restarts after the stickers went to the printer but
   before the result reached the dashboard. After 10 minutes the dashboard hands the job out again. The restarted app
   does not remember it and prints it again.
2. **Printed twice:** the result cannot be sent (no network), and the app never tries again. If the app restarts
   before the job comes back, it prints the job again.
3. **Printed twice by a reprint:** the printer stops part way. 12 jobs in the queue failed with "stopped accepting
   data at byte …". The stickers before that point did print, but the whole job is marked failed, so a reprint
   prints them all again.
4. **Reported printed but not printed:** on the old doors 9100 / 9101 the bridge never answers. So the app calls
   every job sent there "printed".
5. **Failed at once:** a network drop while getting the file, or a printer unplugged for a moment.
6. Nothing on the screen shows a job running, and nothing stops a second print while one is running.
7. In the live queue (read only), 18 jobs were handed out 2 to 6 times. Nothing records whether they printed twice.

## 2. What changed (app only: no dashboard, robot, PACT, bridge or database change)

- **A record on the screen's own storage.** The app writes down every job it gets, and which sticker it is on,
  **before** it sends anything. It saves the record again after every confirmed sticker.
- **Sticker by sticker.** A sticker job for a chosen printer (door 9104) is sent one sticker at a time, and the
  bridge confirms each one. All the pieces together are exactly the same bytes as the file. The sticker design, the
  sizes and the printer choice do not change. Slips, and jobs that go through the old doors, are still sent whole as
  before.
- **Background work.** One background worker does the printing. It keeps running:
  - when the app is refreshed, minimised or closed;
  - when the app is swiped away (it starts again after 2 s);
  - when the screen is off (it keeps the CPU awake while a job runs);
  - after the screen restarts, and right after an app update.
- **Recovery.** When the app starts again, it carries on from the next sticker that was not confirmed. It sends the
  sticker size again first. If the app stopped **while a sticker was being sent**, it never guesses. The screen asks
  *"Did sticker N come out? Then switch the printer OFF and ON, and answer"*, with two buttons: **It came out** and
  **It did not come out**.
- **Lock.** While a job is running, a dark panel covers the page. It shows:
  - the job;
  - **"7 of 20 printed, 13 left"** and a progress bar;
  - what the app is doing;
  - how many jobs are waiting.

  The page underneath cannot be touched, so no second print can be started. Jobs are done one at a time. The panel
  goes away only when the job is finished or stopped. When you reopen the app, the panel shows again at once.
- **Printer problems.**
  - Printer unplugged or switched off (nothing sent): the app waits and tries again every 10 s, for up to 15 minutes.
    Then it reports failed with exactly what printed, for example *"1 of 4 stickers printed, 3 not printed …"*.
  - Printer stopped in the middle of a sticker: the screen asks to switch the printer off and on, then press
    **Continue**.
  - Several printers and the job does not say which one: refused at once, as before.
- **Network problems.**
  - Printing goes on without the network, because the bridge is on the same screen.
  - The app sends the result again and again until the dashboard takes it.
  - If the file cannot be downloaded, the job waits. When the dashboard hands the job out again, the app uses the new
    link.
  - A job that is handed out again is never printed again.
- **Stop.** A **Stop this job** button (with "Are you sure?") shows only while the job waits for the printer, the
  operator or the file. Stopping reports the job failed, with what printed.
- No change to the pairing screen, the dashboard page, the address the app opens, or how printers are reported.

## 3. Tests (all on this PC, with a stand-in dashboard and a stand-in bridge; no real printer, no live queue)

| Case | Result |
|---|---|
| Normal job: every sticker once and in order, reported printed, screen unlocked at the end | PASS |
| App killed after "sticker 3 being sent" was saved, before anything was sent. Screen asks; answer "did not come out". Each sticker once | PASS |
| App killed just after sticker 3 went out. Screen asks; answer "came out". Sticker 3 not repeated | PASS |
| App refreshed, reopened or killed between stickers (7 times in one job). No question asked, each sticker once, size sent again | PASS |
| Printer unplugged, then plugged back. App waits and carries on by itself | PASS |
| Printer away more than 15 minutes. Reported failed with "1 of 4 printed, 3 not printed"; screen unlocked | PASS |
| Printer stopped in the middle of a sticker. Off/on + Continue. No garbled sticker, each sticker once | PASS |
| Bridge gave no answer. Screen asks. Each sticker once | PASS |
| Network down during the job. Printing goes on; result sent when the network is back; the job handed out again is not reprinted | PASS |
| Dashboard hands out the same job again while the screen waits for the operator. Nothing extra printed; the second job waits | PASS |
| Two jobs. The second waits and the screen says "1 more job waits"; both printed once, in order | PASS |
| File link ran out (network down). The new link is used; printed once | PASS |
| WIP / FG slip, app killed after it went out. Screen asks. One slip only | PASS |
| Stop pressed while waiting for the printer. Reported failed with "2 of 4 printed, 2 not printed"; screen unlocked | PASS |
| Several printers and no printer named. Refused at once, with the same reason as 1.1.1 | PASS |
| Dashboard does not take the result. Asked again later; nothing reprinted | PASS |
| App killed while getting the file. Job kept, printed once | PASS |
| Power cut while the record was being saved. Record read back | PASS |
| Random test: 400 runs, 10,732 stickers and slips, about 1,870 random app kills, random printer and network faults, truthful operator | PASS: in all 400 runs every sticker printed exactly once |
| **Real-process test:** the print engine runs as a separate program with the real bridge code and real disk writes. It was force-killed 60 + 150 + 150 times at random moments, with real-size stickers (55 KB each), dashboard outages and printer faults | PASS: every sticker and slip exactly once, all reported printed (3 runs: 168, 173 and 144 stickers and slips) |
| 11 real job files from the queue (FG big and small, Secondary, SI, slips, GAPDETECT, sample) | PASS: cut correctly, and joined back they are the same bytes |

The pretend printer really reads the sticker data. The test fails if a sticker prints twice, a sticker is missing,
or a sticker is garbled (for example when the printer is left in the middle of a command).

To run the tests again: `powershell -File android\sukhna-print\test\run-tests.ps1 -Kills 60`

## 4. Not tested, and things to know (each needs your OK or a device)

- **Not run on Android.** The emulator on this PC does not start. It needs Windows "Hypervisor Platform" switched on
  (needs admin and a restart), or a spare Android test device. So these Android parts are built but not seen
  working:
  - the panel on the screen;
  - starting again after a swipe-away, after a screen restart and after an update;
  - keeping awake with the screen off.
- **No real printer and no real bridge.** The bridge's answers were copied from bridge 4.0's code.
- **One kill case is covered only by the in-process test.** The real-process test never happened to kill the app in
  the middle of sending a sticker (the pieces are small and local). That case (half a sticker sent, then killed) is
  covered only by the in-process test.
- **What still depends on the operator:**
  - The answer to "did it come out?". A wrong answer gives one sticker extra or one sticker missing.
  - On the old doors (slips, or one printer with no printer chosen), a job is sent whole. If the app is killed in the
    middle of such a job, part of it may have printed, but the answer can only be "came out" or "did not come out".
- **Before installing:**
  - Install only when the screen has no job running. 1.1.x keeps no record, so 1.2.0 cannot know about a job that
    1.1.x was printing at that moment.
- **How it behaves:**
  - The panel also locks the screen for stickers sent there from somewhere else (for example Secondary stickers from
    the robot to Cold Section), while they print.
  - A reprint from the dashboard still reprints the whole job (the dashboard is not changed). The failure note now
    says how many stickers printed.
- **Momo Area:** not touched, as you said on 25 Dec. It stays on 1.1.0 unless you say otherwise.

## 5. Next steps (each needs your word)

1. Commit and push the branch.
2. Switch on hardware acceleration on this PC, or give me one spare Android device, so I can run the Android checks.
3. Install on ONE screen by USB (for example MIS Section), with no job running. Then do one real test print with you
   watching: a small job, with the app swiped away and the screen locked in the middle.
4. Then the other screens.

**Rollback:** install the old APK again (`Claude outputs/mis-screen-printers/SukhnaPrint-1.1.1.apk`, or 1.1.0). A
lower version needs an uninstall first, and then the screen must be paired again.

---

# Sukhna Print 1.3.0 – one APK, updated from one place (28 Dec 2026)

Status: **built and tested on this PC. Not installed anywhere, not committed, nothing published on the live site.**
1.3.0 is 1.2.0 (above) plus the two things below. It replaces 1.2.0: install 1.3.0, not 1.2.0.

- APK: `android/sukhna-print/build/SukhnaPrint-1.3.0.apk` (versionCode 7, same signing key,
  SHA-256 120c421585c0585b7432031c53fc42171b393ddedb959dab6e4b168c71fdffda). The same file is for all three screens.

## What is new

1. **Dashboard page changes show by themselves.** The page inside the app always came from the dashboard site, but a
   screen kept its old copy until someone reloaded it. Now the app checks every 2 minutes whether the page changed.
   If it changed, the app loads it again, but only when no print job is open and nobody touched the screen for
   5 minutes, so a half-typed entry is never lost. If the page cannot load (no network), it tries again every 10 s.
2. **The app updates itself.** A new app version is put in ONE place: two files in the dashboard's `public` folder
   (`apps/sukhna-print/latest.json` and the APK). Every screen's app reads that file every 30 minutes.
   - It downloads a newer version and checks its size and SHA-256. Android also refuses any file not signed with
     this app's own key.
   - It installs only when no print job is open and nobody touched the screen for 10 minutes.
   - `latest.json` can name the screens that get a version first ("only"), so a version can go to one screen first.
   - A version that does not install is tried 3 times, then once a day. An update problem never stops printing.
   - `publish-update.ps1` makes the two files. It does not commit, push or deploy.

## What still needs a hand on each screen

- **One last manual install** of 1.3.0 on each screen (pen drive or USB). 1.1.x cannot update itself.
- **One tap, once per screen:** the first time the app updates itself, Android asks to allow Sukhna Print to
  install apps. After that, Android 12 and newer should install later updates with no tap. If the screens' Android
  does not allow that, each update shows Android's own "Update?" box and needs one tap. No pen drive or USB again.
- **After an app update the app closes once.** Printing in the background starts again by itself. Someone taps the
  Sukhna Print icon (or its notification) to see the page again. The app tries to come back by itself, but Android
  may not allow it.

## Tests

- Update rules (version, file place, size + SHA-256, "only" list, quiet time, retries, page reload): PASS.
- All 1.2.0 tests again on 1.3.0 (18 cases, 400 random runs, 40 forced kills): PASS.
- `publish-update.ps1` tried into a scratch folder: files correct. The live site has no update file (404), so no
  screen will update until one is published.

## Not tested

- **Nothing of 1.3.0 has run on Android.** The self-update, the page reload and the "allow" tap are not seen
  working. The first screen is the real test.
- Also changed for the self-update: the app now targets Android 11 rules (target 30, was 28). I expect no visible
  change on the screens' Android 13, but it is not seen on a device.
- The first real self-update can only be tried after 1.3.0 is on a screen AND a later version (1.3.1) is published
  on the live site. Publishing needs a push to main, with your word.
