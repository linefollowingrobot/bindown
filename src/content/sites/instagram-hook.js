/* Runs in the PAGE's own JavaScript world on instagram.com (document_start).
 * Passively watches the data Instagram's web app loads for itself - posts, reels, stories, profile pages -
 * and forwards the trimmed media objects to the extension via window.postMessage. It never alters requests or responses. */
(function (g) {
  'use strict';
  if (g.__bdIgHook || !g.__BDIG) return;
  g.__bdIgHook = true;
  const X = g.__BDIG;
  const items = new Map();
  const pages = {}; // username(lower) -> { username, endCursor, hasNext, tpl }
  const post = (m) => {
    try {
      g.postMessage(Object.assign({ __bindown: 1 }, m), location.origin);
    } catch (e) {}
  };

  function ingest(json, req) {
    try {
      const its = X.extract(json);
      if (its.length) {
        for (const it of its) items.set(it.code || it.pk, it);
        post({ t: 'items', items: its });
      }
      const conn = req && X.connection(json);
      if (conn) {
        let vars = {};
        try {
          vars = JSON.parse(new URLSearchParams(req.body).get('variables') || '{}');
        } catch (e) {}
        if (vars.username) {
          const k = String(vars.username).toLowerCase();
          const pg = (pages[k] = Object.assign(pages[k] || {}, {
            username: vars.username,
            endCursor: conn.page_info.end_cursor,
            hasNext: !!conn.page_info.has_next_page,
          }));
          if (!pg.tpl) pg.tpl = { url: req.url, headers: req.headers, body: req.body };
          post({ t: 'page', page: pg });
        }
      }
    } catch (e) {}
  }
  function ingestText(text, req) {
    for (const line of String(text).split('\n')) {
      if (line.length < 2 || line[0] !== '{') continue;
      try {
        ingest(JSON.parse(line), req);
      } catch (e) {}
    }
  }
  const interesting = (u) => /\/api\/graphql|\/graphql\/query|\/api\/v1\//.test(u);

  // XMLHttpRequest
  const _open = XMLHttpRequest.prototype.open;
  const _set = XMLHttpRequest.prototype.setRequestHeader;
  const _send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__bdU = String(u);
    this.__bdH = {};
    return _open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    if (this.__bdH) this.__bdH[k] = v;
    return _set.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (b) {
    const x = this;
    if (x.__bdU && interesting(x.__bdU)) {
      const req = { url: x.__bdU, headers: x.__bdH, body: typeof b === 'string' ? b : '' };
      x.addEventListener('load', () => {
        try {
          if (typeof x.responseText === 'string') ingestText(x.responseText, req);
        } catch (e) {}
      });
    }
    return _send.apply(this, arguments);
  };

  // fetch
  const _fetch = g.fetch;
  g.fetch = function (input, init) {
    const p = _fetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      if (url && interesting(url)) {
        const h = init && init.headers ? (init.headers instanceof Headers ? Object.fromEntries(init.headers) : Object.assign({}, init.headers)) : {};
        const req = { url: String(url), headers: h, body: init && typeof init.body === 'string' ? init.body : '' };
        p.then((res) => res.clone().text().then((t) => ingestText(t, req))).catch(() => {});
      }
    } catch (e) {}
    return p;
  };

  // Data embedded in the page HTML (first posts of a profile, the post you opened directly, ...)
  function scanDom() {
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      if (s.__bdScanned) continue;
      s.__bdScanned = true;
      try {
        ingest(JSON.parse(s.textContent));
      } catch (e) {}
    }
  }
  document.addEventListener('DOMContentLoaded', scanDom);
  g.addEventListener('load', scanDom);

  // The extension-world script asks for everything seen so far when it starts (it loads later than this hook).
  g.addEventListener('message', (e) => {
    if (e.source !== g || !e.data || e.data.__bindown !== 2) return;
    scanDom();
    if (items.size) post({ t: 'items', items: Array.from(items.values()) });
    for (const k of Object.keys(pages)) post({ t: 'page', page: pages[k] });
  });
})(globalThis);
