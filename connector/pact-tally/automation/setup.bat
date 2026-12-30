@echo off
cd /d "%~dp0"
node setup.js
timeout /t 5 >nul
