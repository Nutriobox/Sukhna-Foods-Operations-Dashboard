@echo off
rem One-time setup of the PACT Stock Inward helper on a PC (owner 2026-12-16: "the PACT worker must
rem work on every PC, even when the desktop is off"). Double-click once per PC. It installs Node.js if
rem missing, installs the helper, and makes the helper start by itself (hidden) every time this PC is
rem switched on. After this nobody has to start anything: Post to PACT on the Stock Inward page opens
rem PACT on this PC. To remove: delete "PACT Stock Inward helper.vbs" from the Windows Startup folder.
cd /d "%~dp0"
title Installing the PACT Stock Inward helper
set PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
where node >nul 2>&1
if not errorlevel 1 goto havenode
echo Installing Node.js (one time, a few minutes)...
winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
set "PATH=%PATH%;%ProgramFiles%\nodejs"
where node >nul 2>&1
if not errorlevel 1 goto havenode
echo.
echo Node.js could not be installed automatically. Install it from https://nodejs.org (LTS), then run this file again.
pause
exit /b 1
:havenode
if exist node_modules\playwright goto haveplay
echo Installing the helper (about a minute)...
call npm install --no-audit --no-fund playwright
:haveplay
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\PACT Stock Inward helper.vbs"
> "%VBS%" echo CreateObject("WScript.Shell").Run """%~dp0run-si-helper.bat""", 0, False
wscript "%VBS%"
echo.
echo Done. The PACT helper is running and will start by itself whenever this PC is switched on.
echo Open the Stock Inward page: the top bar should show "PACT on this PC".
echo First post: log in to PACT once in the window that opens, with Remember me ticked.
pause
