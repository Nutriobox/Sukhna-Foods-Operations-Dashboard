@echo off
rem Stock Inward Chrome window (owner 2026-12-16: a separate Chrome window for Stock Inward).
rem Its own profile (pact-worker\si-chrome) and its own local debugging port 9223, apart from the WIP
rem robot window (9222) and from your everyday Chrome. The Stock Inward robot (run-si-local.bat)
rem opens it by itself when a bill is sent and posts each bill in a new window of it.
rem The port listens on this PC only (127.0.0.1).
set PROFILE=%~dp0si-chrome
set CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe
start "" "%CHROME%" --remote-debugging-port=9223 --remote-debugging-address=127.0.0.1 --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows "http://140.245.255.130:8443/PACTALLUSUREWEB/#/login"
