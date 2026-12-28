/* Chrome only: the invisible page that puts videos together (see grab.js). It can't save files or set headers itself,
 * so it asks the background (jobs.js) for that. */
(function () {
  'use strict';
  const ask = async (msg) => {
    for (let n = 1; ; n++) {
      try {
        const r = await chrome.runtime.sendMessage(msg);
        if (r && r.error && msg.type !== 'bd:job:save') throw Object.assign(new Error(r.error), { answered: true });
        return r || {};
      } catch (e) {
        if (e.answered || n >= 3) throw e; // (the background may just be starting again)
        await new Promise((r) => setTimeout(r, 300 * n));
      }
    }
  };
  const service = BDGrab.service({
    allow: (id, url) => ask({ type: 'bd:job:allow', id, url }),
    state: (state) => ask({ type: 'bd:job:state', state }).catch(() => {}),
    async save(id, { blob, name }) {
      const url = URL.createObjectURL(blob);
      try {
        return await ask({ type: 'bd:job:save', id, file: { dataUrl: url, name } });
      } finally {
        URL.revokeObjectURL(url);
      }
    },
  });
  chrome.runtime.onMessage.addListener((m, sender, sendResponse) => {
    if (!m || m.to !== 'bd-offscreen') return;
    if (m.do === 'start') service.start(m.job);
    if (m.do === 'cancel') service.cancel(m.id);
    if (m.do === 'stop') service.stop(m.id);
    sendResponse({ running: service.list() });
  });
})();
