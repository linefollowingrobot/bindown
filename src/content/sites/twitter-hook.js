/* Runs in the PAGE's own JavaScript world on x.com / twitter.com (document_start).
 * Passively watches the timelines X's web app loads for itself and forwards the tweets' media to the extension via
 * window.postMessage. It never alters requests or responses, and it never sends anything anywhere else. */
(function (g) {
  'use strict';
  if (g.__bdXHook || !g.__BDX) return;
  g.__bdXHook = true;
  const X = g.__BDX;
  const seen = new Map(); // id -> tweet (for the replay when the extension starts later)
  const order = []; // [{id, op}] in arrival order
  const post = (m) => {
    try {
      g.postMessage(Object.assign({ __bindown: 1, site: 'x' }, m), location.origin);
    } catch (e) {}
  };
  const opOf = (u) => {
    const m = String(u).match(/\/graphql\/[^/]+\/([A-Za-z0-9_]+)/);
    return m ? m[1] : '';
  };
  function ingest(json, op) {
    try {
      const tweets = X.extract(json);
      if (!tweets.length) return;
      for (const t of tweets) {
        seen.set(t.id, t);
        order.push({ id: t.id, op });
      }
      post({ t: 'tweets', op, tweets });
    } catch (e) {}
  }
  const interesting = (u) => /\/i\/api\/graphql\/|\/graphql\//.test(String(u));

  const _open = XMLHttpRequest.prototype.open;
  const _send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__bdU = String(u);
    return _open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const x = this;
    if (x.__bdU && interesting(x.__bdU)) {
      const op = opOf(x.__bdU);
      x.addEventListener('load', () => {
        try {
          if (typeof x.responseText === 'string') ingest(JSON.parse(x.responseText), op);
        } catch (e) {}
      });
    }
    return _send.apply(this, arguments);
  };
  const _fetch = g.fetch;
  g.fetch = function (input) {
    const p = _fetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      if (url && interesting(url)) {
        const op = opOf(url);
        p.then((res) => res.clone().json().then((j) => ingest(j, op))).catch(() => {});
      }
    } catch (e) {}
    return p;
  };

  g.addEventListener('message', (e) => {
    if (e.source !== g || !e.data || e.data.__bindown !== 2 || e.data.site !== 'x') return;
    // replay in arrival order, grouped by op
    let cur = null;
    let batch = [];
    const flush = () => batch.length && post({ t: 'tweets', op: cur, tweets: batch });
    for (const { id, op } of order) {
      if (op !== cur) {
        flush();
        cur = op;
        batch = [];
      }
      batch.push(seen.get(id));
    }
    flush();
  });
})(globalThis);
