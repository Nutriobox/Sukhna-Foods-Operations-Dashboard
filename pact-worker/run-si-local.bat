@echo off
rem Stock Inward robot (owner 2026-12-16): when someone presses "Confirm & Post in PACT" on the
rem Stock Inward page, a NEW Chrome window opens on this PC within ~2 seconds and posts that bill in
rem PACT. Several bills (up to 10) are posted at the same time, each in its own window: nobody waits.
rem Uses the PACT Chrome window (start-pact-chrome.bat) and its remembered PACT login, like the WIP robot.
rem Only posts when the file ARM_SI exists in this folder; without it every run is a test run
rem (PACT filled, nothing saved). To stop the robot: close this window.
cd /d "%~dp0"
if not exist logs mkdir logs
title PACT Stock Inward robot - running (log: pact-worker\logs\si_agent.log)
echo PACT Stock Inward robot is running. Progress: pact-worker\logs\si_agent.log
echo Close this window to stop the robot.
:loop
rem --watch runs all day; if it ever stops (network, PC sleep) it starts again after 5 s.
node --env-file="%~dp0.env.local" si_agent.js --watch >nul 2>&1
timeout /t 5 /nobreak >nul
goto loop
