@echo off
title PACT to Tally self-test (TEST company only)
cd /d "%~dp0"
node connector.js --selftest --post
pause
