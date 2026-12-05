// Closes the PACT robot Chrome window (owner 2026-12-05: "Chrome should open only when I click
// Submit and close automatically after the submission is completed").
// Only the robot's own Chrome (start-pact-chrome.bat, profile pact-worker/local-chrome, debugging
// port 9222 on this PC) is closed, the normal way (CDP Browser.close), so the PACT login stays
// remembered for the next run. The owner's everyday Chrome is a different program instance and is
// never touched.
const { chromium } = require('playwright');

(async () => {
  const cdp = process.env.WIP_CHROME_CDP || 'http://127.0.0.1:9222';
  let browser;
  try {
    browser = await chromium.connectOverCDP(cdp, { timeout: 15000 });
  } catch (e) {
    console.log('PACT Chrome already closed');
    return;
  }
  try {
    const s = await browser.newBrowserCDPSession();
    await s.send('Browser.close');
    console.log('PACT Chrome closed');
  } catch (e) {
    console.log('PACT Chrome close: ' + String(e.message || e).split('\n')[0]);
  }
})();
