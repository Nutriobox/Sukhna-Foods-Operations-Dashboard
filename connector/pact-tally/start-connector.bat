@echo off
title PACT to Tally connector
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 18 or newer is not installed on this PC. & pause & exit /b 1)
:run
node connector.js
if %errorlevel%==1 (pause & exit /b 1)
if %errorlevel%==3 exit /b 3
echo Stopped. Starting again in 15 seconds. Close this window to stop it.
timeout /t 15 /nobreak >nul
goto run
