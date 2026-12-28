@echo off
title PACT to Tally connector
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 18 or newer is not installed on this PC. & pause & exit /b 1)
node connector.js
pause
