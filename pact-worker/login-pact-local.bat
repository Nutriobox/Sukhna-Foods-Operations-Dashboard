@echo off
rem One-time PACT login for the local Chrome robot: log in, tick "Remember me".
cd /d "%~dp0"
node --env-file=.env.local wip_local_login.js
pause
