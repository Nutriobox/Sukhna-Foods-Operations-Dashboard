@echo off
rem Stock Inward robot (owner 2026-12-16: post Stock Inward from the web app like WIP, no extension).
rem Checks the dashboard queue every 15 s and posts each bill sent with "Confirm & Post in PACT" as a
rem Stock Inward in PACT web, in the PACT Chrome window (start-pact-chrome.bat, same as the WIP robot).
rem Only posts when the file ARM_SI exists in this folder; without it every run is a test run
rem (PACT filled, nothing saved). To stop the robot: close this window.
cd /d "%~dp0"
if not exist logs mkdir logs
title PACT Stock Inward robot - running (log: pact-worker\logs\si_agent.log)
echo PACT Stock Inward robot is running. Progress: pact-worker\logs\si_agent.log
echo Close this window to stop the robot.
:loop
node --env-file="%~dp0.env.local" si_agent.js --once >nul 2>&1
timeout /t 15 /nobreak >nul
goto loop
