@echo off
rem Sukhna WIP print program: after the WIP robot posts in PACT, prints one slip per challan on the
rem printer set on the WIP page (Print settings). Only one PC prints: if another PC's WIP print program
rem is running, this one waits on STANDBY (see logs\wip_print_agent.log). A second copy on this PC
rem cannot start (the lock below). Print key: FG_PRINT_AGENT_KEY in .env.local here, or the FG print
rem program's own C:\pact-fg-print\.env.local.
rem Starts with Windows (shortcut "Sukhna WIP print program" in the Startup folder). To stop: close this window.
cd /d "%~dp0"
if not exist logs mkdir logs
rem one copy per PC: the lock file stays open while this window runs; a second window ends at once
2>nul (
  9>logs\run.lock (
    call :run
  )
) || (
  echo The WIP print program is already running on this PC. This window closes.
  timeout /t 5 /nobreak >nul
)
exit /b

:run
title Sukhna WIP print program - slip after PACT post
:loop
echo WIP print program running on %COMPUTERNAME%. Close this window to stop WIP printing.
node wip_print_agent.js >>logs\wip_print_agent.out 2>&1
timeout /t 10 /nobreak >nul
goto loop
