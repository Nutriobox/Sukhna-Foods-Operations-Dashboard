@echo off
schtasks /run /tn "PACT to Tally - Keep running"
schtasks /run /tn "PACT to Tally - Daily browser check"
timeout /t 5 >nul
