@echo off
rem Opens the ONE Chrome window used for both the Sukhna dashboard and PACT (owner 2026-12-04).
rem Log in to PACT here once (tick Remember me). When you press Submit on the WIP page, the robot
rem opens its own tab in THIS window, reuses your PACT login, fills the receipt and closes its tab.
rem The debugging port listens on this PC only (127.0.0.1); keep this window for Sukhna/PACT work.
set PROFILE=%~dp0local-chrome
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir="%PROFILE%" --no-first-run --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows "https://sukhna-foods-operations-dashboard.vercel.app/wip" "http://140.245.255.130:8443/PACTALLUSUREWEB/#/login"
