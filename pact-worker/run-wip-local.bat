@echo off
rem Local Chrome robot for WIP challans (owner 2026-12-04: post from PACT Chrome on this PC).
rem Runs on its own, no Claude needed: checks the dashboard queue every 15 s and posts each
rem submitted challan as "Receipt From Production - WIP" in PACT (only when the ARM_WIP file
rem exists here; without it every run is a test run: filled, not posted).
rem PACT Chrome (owner 2026-12-05): opened only when a submitted challan is due, closed again by
rem the robot when the submission is done (wip_agent.py open_chrome / close-pact-chrome.js).
rem The WIP page switch "PACT robot window: Show / Hide" decides if you see the robot working.
rem To stop the robot: close this window. To stop posting but keep testing: delete ARM_WIP.
cd /d "%~dp0"
set JOBS_SYNC_ENV=%~dp0.env.local
set PACT_ENV_FILE=%~dp0.env.local
rem 2026-12-05: Python writes only to logs\wip_agent.log (crashes too), never to this
rem window: a click inside a console window pauses any program writing to it, which froze the
rem robot at 12:54. So nothing is printed here while it runs.
if not exist logs mkdir logs
title PACT WIP robot - running (log: pact-worker\logs\wip_agent.log)
echo PACT WIP robot is running. Progress: pact-worker\logs\wip_agent.log
echo Close this window to stop the robot.
:loop
rem Output to nul, not a file: the robot Chrome inherited a log file handle and locked it (13:07).
python wip_agent.py --once >nul 2>&1
timeout /t 15 /nobreak >nul
goto loop
