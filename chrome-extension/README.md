# Sukhna PACT Poster (Chrome extension)

Posts Stock Inward entries from the Sukhna Ops Dashboard into **PACT web**, in a Chrome tab on the same PC. You can watch every step.

## Install (once per PC, about 1 minute)

1. Download `sukhna-pact-extension.zip` from the dashboard (Stock Inward → Upload to PACT shows the link) and unzip it to a folder you will keep, for example `Documents\sukhna-pact-extension`.
2. In Chrome open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder.
5. Reload the dashboard tab.

## How it works

1. On the dashboard, open a bill → **Upload to PACT** → **Confirm & Post in PACT** (or **Dry run in PACT** to fill without saving).
2. The extension opens PACT web in a tab (or uses the open one). If PACT asks you to log in, log in; it carries on by itself.
3. It opens Flows → Stock Inward and fills: supplier (exact name, checked against the supplier code), bill no, bill date, delivery date, then each line: product by PACT code (name read back), unit level L1/L2/L3, quantity, and the batch (manufactured date; PACT fills expiry).
4. It presses **Post** once and waits for PACT to confirm. Any PACT "Error!" box stops it with PACT's own message.
5. The result (voucher number, or the reason it stopped) shows on the dashboard.

## Safety

- **Dry run** never creates a batch and never presses Post.
- A bill (supplier + bill no) that this PC has already posted is refused a second time.
- Post is never retried automatically. If a run stops after Post, check the voucher in PACT before sending again.
- Only one entry is posted at a time.

## Files

- `manifest.json` — permissions: tabs, scripting, storage; PACT and the dashboard only.
- `background.js` — opens/reuses the PACT tab, waits for login, runs the filler, reports back.
- `pact-filler.js` — the steps on the PACT Stock Inward screen.
- `dashboard-bridge.js`, `pact-bridge.js` — pass messages between the pages and the extension.

After changing these files, rebuild the download: `npm run build:extension`.
