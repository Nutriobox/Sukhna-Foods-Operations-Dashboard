@echo off
cd /d "%~dp0"
node setup.js --remove
timeout /t 10 >nul
