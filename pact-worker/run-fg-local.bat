@echo off
rem FG challans -> PACT robot, for the AWS Windows desktop sukhna-dev-desktop (owner 2026-12-07).
rem Same loop as run-wip-local.bat, but WIP_KIND=fg: it takes FG challans from fg_pact_queue
rem (FG page Submit & Print) and saves each as "FG Receipt from Production" in PACT.
rem The WIP robot on the office PC is a separate program and is not touched by this one.
rem
rem Test mode unless the file ARM_FG exists in this folder: the form is filled and a screenshot
rem is taken, but Post is NEVER pressed. Create ARM_FG only after the first watched real Post.
rem Needs: .env.local (SUPABASE_URL, SUPABASE_SERVICE_KEY), fg-shelf-life.json (owner's list),
rem and a PACT login remembered in the robot Chrome (start-pact-chrome.bat, once).
rem To stop: close this window.
cd /d "%~dp0"
set WIP_KIND=fg
set JOBS_SYNC_ENV=%~dp0.env.local
set PACT_ENV_FILE=%~dp0.env.local
set WIP_ARM_FILE=%~dp0ARM_FG
set WIP_CHROME_CDP=http://127.0.0.1:9222
set PY=C:\Program Files\Python312\python.exe
if not exist "%PY%" set PY=python
if not exist logs mkdir logs
title PACT FG robot - running (log: logs\fg_agent.log)
echo PACT FG robot is running. Progress: %~dp0logs\fg_agent.log
if not exist "%WIP_ARM_FILE%" echo TEST MODE: ARM_FG is missing, nothing is saved in PACT.
echo Close this window to stop the robot.
:loop
"%PY%" wip_agent.py --once >nul 2>&1
timeout /t 15 /nobreak >nul
goto loop
