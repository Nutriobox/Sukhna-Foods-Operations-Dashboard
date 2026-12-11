@echo off
rem FG robot for the PACT desktop app on THIS PC (owner 2026-12-09: "Create the FG command line script
rem for my local PC (not AWS). It should run where PACT is installed on my PC").
rem Same robot as the AWS box (fg_desktop.py / fg_watch.py), run from this folder.
rem
rem   fg-local setup              install the robot's Python packages into .venv (once)
rem   fg-local check              read-only: packages, PACT open, Windows OCR, queue reachable, modes
rem   fg-local test   DASH-FG-n   read-only walk of one challan (stops at Link Info, saves nothing)
rem   fg-local dry    DASH-FG-n   no-save check of the save steps (finds every button, presses none)
rem   fg-local post   DASH-FG-n   REAL post of one pending challan (needs "arm")
rem   fg-local watch              keep posting pending challans one by one (needs "arm"); Ctrl+C stops
rem   fg-local arm | disarm       allow / stop real posting from this PC
rem   fg-local packing-test on|off   on = at "Packing Material Consumptions" press Cancel, not Ok
rem
rem Needs: PACT desktop open and logged in on this PC; ..\.env.local (Supabase keys, not printed).
rem While a run is going, do not touch the mouse or keyboard: the robot clicks in PACT.
rem The AWS robot reads the same queue: if both are armed either one may take a challan.
setlocal
cd /d "%~dp0"
set "PY=%~dp0.venv\Scripts\python.exe"
set "JOBS_SYNC_ENV=%~dp0..\.env.local"
set "PYTHONPATH=%~dp0..;%~dp0"
set "FG_DESK_SHOTS=%~dp0desktop-shots"
set "FG_DESK_ARM_FILE=%~dp0ARM_FG_DESKTOP"
set "FG_DESK_PACK_TEST_FILE=%~dp0PACKING_TEST"
set "CMD=%~1"
set "REF=%~2"

if /i "%CMD%"=="setup" goto setup
if not exist "%PY%" (
  echo Python packages are not installed yet. Run:  fg-local setup
  exit /b 1
)
if not exist "%JOBS_SYNC_ENV%" (
  echo Missing %JOBS_SYNC_ENV% ^(Supabase settings^). Nothing done.
  exit /b 1
)
if /i "%CMD%"=="check" goto check
if /i "%CMD%"=="test" goto test
if /i "%CMD%"=="dry" goto dry
if /i "%CMD%"=="post" goto post
if /i "%CMD%"=="watch" goto watch
if /i "%CMD%"=="arm" goto arm
if /i "%CMD%"=="disarm" goto disarm
if /i "%CMD%"=="packing-test" goto packtest
echo Usage: fg-local setup ^| check ^| test REF ^| dry REF ^| post REF ^| watch ^| arm ^| disarm ^| packing-test on^|off
exit /b 1

:setup
if not exist "%PY%" python -m venv "%~dp0.venv" || exit /b 1
"%PY%" -m pip install -q pywinauto pillow winrt-runtime winrt-Windows.Foundation winrt-Windows.Foundation.Collections winrt-Windows.Globalization winrt-Windows.Graphics.Imaging winrt-Windows.Media.Ocr winrt-Windows.Storage.Streams || exit /b 1
if not exist "%FG_DESK_PACK_TEST_FILE%" echo packing test: press Cancel at Packing Material Consumptions> "%FG_DESK_PACK_TEST_FILE%"
echo Setup done. Next:  fg-local check
exit /b 0

:check
"%PY%" -c "import pywinauto, PIL, winrt.windows.media.ocr; print('packages: ok')" || exit /b 1
tasklist /FI "IMAGENAME eq PACT.VIEW.exe" /NH | find /i "PACT.VIEW" >nul && (echo PACT desktop: open) || (echo PACT desktop: NOT open - open and log in to PACT first)
"%PY%" -c "import desk_lib as D; w=D.pact_window(); r=w.rectangle(); print('PACT window: found (%%dx%%d)' %% (r.width(), r.height())); print('Windows OCR: ' + ('ok' if D._ocr_engine() else 'MISSING (add the English language pack)'))"
"%PY%" -c "import jobs_sync as js; rows=js.sb('GET','fg_pact_queue?select=ref&status=eq.pending&order=id.asc'); print('queue: reachable, %%d pending %%s' %% (len(rows), [r['ref'] for r in rows][:5]))"
if exist "%FG_DESK_ARM_FILE%" (echo real posting: ARMED on this PC) else (echo real posting: off ^(fg-local arm to allow^))
if exist "%FG_DESK_PACK_TEST_FILE%" (echo packing test: ON - Cancel at Packing Material Consumptions, nothing posted) else (echo packing test: off - Ok at Packing Material Consumptions posts the receipt)
exit /b 0

:test
if "%REF%"=="" (echo Give the challan ref, e.g.  fg-local test DASH-FG-148 & exit /b 1)
"%PY%" fg_desktop.py --ref %REF%
exit /b %errorlevel%

:dry
if "%REF%"=="" (echo Give the challan ref, e.g.  fg-local dry DASH-FG-148 & exit /b 1)
"%PY%" fg_desktop.py --ref %REF% --check-save
exit /b %errorlevel%

:post
if "%REF%"=="" (echo Give the challan ref, e.g.  fg-local post DASH-FG-148 & exit /b 1)
if not exist "%FG_DESK_ARM_FILE%" (echo Not armed: nothing posted. Run  fg-local arm  first. & exit /b 1)
if exist "%FG_DESK_PACK_TEST_FILE%" echo Packing test is ON: the robot presses Cancel at Packing Material Consumptions ^(nothing posted^).
echo Posting %REF% in PACT on this PC. Do not touch the mouse or keyboard until it ends.
"%PY%" fg_desktop.py --save --ref %REF%
exit /b %errorlevel%

:watch
if not exist "%FG_DESK_ARM_FILE%" echo Not armed: the watcher waits and posts nothing until  fg-local arm.
if exist "%FG_DESK_PACK_TEST_FILE%" echo Packing test is ON: every run presses Cancel at Packing Material Consumptions ^(nothing posted^).
echo FG watcher running on this PC. Log: %~dp0fg-watch.log   Stop: Ctrl+C
title PACT FG robot (this PC)
"%PY%" fg_watch.py
exit /b %errorlevel%

:arm
echo armed on this PC> "%FG_DESK_ARM_FILE%"
echo Real posting allowed from this PC. Stop with:  fg-local disarm
exit /b 0

:disarm
if exist "%FG_DESK_ARM_FILE%" del "%FG_DESK_ARM_FILE%"
echo Real posting stopped on this PC.
exit /b 0

:packtest
if /i "%REF%"=="on" (echo packing test: press Cancel at Packing Material Consumptions> "%FG_DESK_PACK_TEST_FILE%" & echo Packing test ON: nothing gets posted. & exit /b 0)
if /i not "%REF%"=="off" goto packusage
if exist "%FG_DESK_PACK_TEST_FILE%" del "%FG_DESK_PACK_TEST_FILE%"
echo Packing test OFF: Ok at Packing Material Consumptions posts the receipt.
exit /b 0
:packusage
echo Use:  fg-local packing-test on   or   fg-local packing-test off
exit /b 1
