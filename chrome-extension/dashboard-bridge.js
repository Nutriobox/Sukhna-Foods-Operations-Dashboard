// Runs on the Sukhna Ops Dashboard. Lets the page talk to the extension:
//   page -> window.postMessage({ sukhnaPact: 'post', job })      start a Stock Inward
//   page -> window.postMessage({ sukhnaPact: 'ping' })           is the extension here?
//   ext  -> window.postMessage({ sukhnaPactReply: 'status', jobId, ... })   progress / result
// The page also sees <html data-sukhna-pact="1.0.0"> as soon as this loads.
(function () {
  const VERSION = chrome.runtime.getManifest().version;
  try { document.documentElement.dataset.sukhnaPact = VERSION; } catch (e) { /* ignore */ }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || !ev.data.sukhnaPact) return;
    const m = ev.data;
    if (m.sukhnaPact === 'ping') {
      window.postMessage({ sukhnaPactReply: 'pong', version: VERSION }, '*');
      return;
    }
    if (m.sukhnaPact === 'post' && m.job) {
      chrome.runtime.sendMessage({ type: 'post', job: m.job }, (res) => {
        const err = chrome.runtime.lastError;
        window.postMessage({
          sukhnaPactReply: 'status', jobId: m.job.jobId,
          state: err ? 'failed' : (res && res.state) || 'queued',
          message: err ? 'Extension error: ' + err.message : (res && res.message) || 'Queued',
        }, '*');
      });
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'status') window.postMessage({ sukhnaPactReply: 'status', ...msg.status }, '*');
  });
})();
