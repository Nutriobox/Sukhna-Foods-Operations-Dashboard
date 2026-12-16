@echo off
rem PACT Stock Inward helper for THIS PC (owner 2026-12-16: "Post to PACT opens Chrome on the same PC,
rem no server, no other system, no extension").
rem The Stock Inward page (opsdashboard.sukhnafoods.com) in this PC's Chrome talks to this helper on
rem 127.0.0.1:8791 only. When you press Confirm & Post in PACT, the helper opens the Stock Inward Chrome
rem window on this PC (start-si-chrome.bat), posts the bill in PACT web and presses Save & Barcode on
rem the saved voucher, so PACT prints the labels here. It also reads PACT's Stock Inward list for the
rem "PACT Stock Inward" screen. Keep this window open (minimised is fine). Close it to stop.
cd /d "%~dp0"
title PACT Stock Inward helper - keep this window open
where node >nul 2>&1 || (echo Node.js is not installed on this PC. Install it from https://nodejs.org ^(LTS^), then run this again. & pause & exit /b 1)
if not exist node_modules\playwright (echo First run on this PC: installing the helper ^(one time, about a minute^)... & call npm install --no-audit --no-fund playwright)
if not exist logs mkdir logs
echo PACT Stock Inward helper is running on this PC. Keep this window open.
echo First time: in the PACT window that opens, log in once with "Remember me" ticked.
:loop
if exist "%~dp0.env" (node --env-file="%~dp0.env" si_agent.js --local >>logs\si_helper.out 2>&1) else (node si_agent.js --local >>logs\si_helper.out 2>&1)
if errorlevel 3 (echo The helper is already running on this PC in another window. & timeout /t 10 /nobreak >nul & exit /b 0)
timeout /t 3 /nobreak >nul
goto loop
