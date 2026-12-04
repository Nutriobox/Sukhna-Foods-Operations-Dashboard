@echo off
rem Local Chrome robot for WIP challans (owner 2026-12-04: post from PACT Chrome on this PC).
rem Runs on its own, no Claude needed: checks the dashboard queue every 15 s and posts each
rem submitted challan as "Receipt From Production - WIP" in PACT (only when the ARM_WIP file
rem exists here; without it every run is a test run: filled, not posted).
rem If the PACT Chrome window is closed, it is opened again (start-pact-chrome.bat).
rem The WIP page switch "PACT robot window: Show / Hide" decides if you see the robot working.
rem To stop the robot: close this window. To stop posting but keep testing: delete ARM_WIP.
cd /d "%~dp0"
set JOBS_SYNC_ENV=%~dp0.env.local
set PACT_ENV_FILE=%~dp0.env.local
:loop
curl -s -m 3 http://127.0.0.1:9222/json/version >nul 2>&1
if errorlevel 1 (
  echo %date% %time%  PACT Chrome window not open: opening it
  call "%~dp0start-pact-chrome.bat"
  timeout /t 10 /nobreak >nul
)
python wip_agent.py --once
timeout /t 15 /nobreak >nul
goto loop
