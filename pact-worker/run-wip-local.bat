@echo off
rem Local Chrome robot for WIP challans (owner 2026-12-04: post from PACT Chrome on this PC).
rem Checks the dashboard queue every 15 s; each challan opens a Chrome window, fills the
rem "Receipt From Production - WIP" and posts it (only when the ARM_WIP file exists here;
rem without it every run is a dry run: filled, not posted). One-time login: login-pact-local.bat
cd /d "%~dp0"
set JOBS_SYNC_ENV=%~dp0.env.local
set PACT_ENV_FILE=%~dp0.env.local
:loop
python wip_agent.py --once
timeout /t 15 /nobreak >nul
goto loop
