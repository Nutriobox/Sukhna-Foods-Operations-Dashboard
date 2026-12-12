@echo off
rem Sukhna FG print program: after the FG robot posts in PACT, prints PACT's stickers, then the slip.
rem Printer IPs come from the dashboard (FG page > Print settings). Only one PC prints: if another PC's
rem print program is running, this one waits on STANDBY (see logs\fg_print_agent.log).
rem Needs .env.local here with FG_PRINT_AGENT_KEY=<same text as in Vercel>.
rem Starts with Windows (shortcut "Sukhna FG print program" in the Startup folder). To stop it: close this window.
cd /d "%~dp0"
if not exist logs mkdir logs
set FG_PRINT_STICKERS=1
title Sukhna FG print program - PACT stickers + slip
:loop
if not exist .env.local (
  echo Waiting for .env.local with FG_PRINT_AGENT_KEY ^(see README.txt^). Nothing is printed until then.
  timeout /t 60 /nobreak >nul
  goto loop
)
echo FG print program running on %COMPUTERNAME%. Close this window to stop FG printing.
node fg_print_agent.js >>logs\fg_print_agent.out 2>&1
timeout /t 10 /nobreak >nul
goto loop
