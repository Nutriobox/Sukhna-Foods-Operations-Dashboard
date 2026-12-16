@echo off
rem Stock Inward robot (owner 2026-12-16): when someone presses "Confirm & Post in PACT" on the
rem Stock Inward page, a NEW Chrome window opens on this PC within ~2 seconds and posts that bill in
rem PACT. Several bills (up to 10) are posted at the same time, each in its own window: nobody waits.
rem Uses its own Stock Inward Chrome window (start-si-chrome.bat, port 9223), apart from the WIP robot.
rem Only posts when the file ARM_SI exists in this folder; without it every run is a test run
rem (PACT filled, nothing saved). To stop the robot: close this window.
cd /d "%~dp0"
if not exist logs mkdir logs
title PACT Stock Inward robot - running (log: pact-worker\logs\si_agent.log)
echo PACT Stock Inward robot is running. Progress: pact-worker\logs\si_agent.log
echo Close this window to stop the robot.
:loop
rem --watch runs all day; if it ever stops (network, PC sleep) it starts again after 5 s.
rem .env (optional) = PACT_USER / PACT_PASSWORD for the PACT login; .env.local = SUPABASE_URL, SUPABASE_ANON_KEY, SI_ROBOT_TOKEN
if exist "%~dp0.env" (node --env-file="%~dp0.env" --env-file="%~dp0.env.local" si_agent.js --watch >>logs\si_agent.out 2>&1) else (node --env-file="%~dp0.env.local" si_agent.js --watch >>logs\si_agent.out 2>&1)
timeout /t 5 /nobreak >nul
goto loop
