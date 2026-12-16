// Runs on PACT web. The filler (injected into the page itself) reports each step
// with window.postMessage({ sukhnaPactStep }); this forwards them to the extension.
window.addEventListener('message', (ev) => {
  if (ev.source !== window || !ev.data || !ev.data.sukhnaPactStep) return;
  try { chrome.runtime.sendMessage({ type: 'step', step: ev.data.sukhnaPactStep }); } catch (e) { /* extension reloaded */ }
});
