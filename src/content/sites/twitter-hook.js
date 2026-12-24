/* Runs in the PAGE's own JavaScript world on x.com / twitter.com (document_start).
 * Passively watches the data X's web app loads for itself and forwards the posts' media to the extension via
 * window.postMessage:
 *  - the GraphQL answers the page fetches (timelines, posts);
 *  - the answers X's server can run ahead and stream into the page with its HTML (server rendering: off for logged-out
 *    visitors, so most likely what logged-in pages get): the page decodes those itself with JSON.parse, so the decoded
 *    text is looked at too;
 *  - the address of the HLS playlist X's player loads for each video (the only address a video has on the page when
 *    its post's data was never seen).
 * It never alters requests, responses or decoded values, and it never sends anything anywhere else. */
(function (g) {
  'use strict';
  if (g.__bdXHook || !g.__BDX) return;
  g.__bdXHook = true;
  const X = g.__BDX;
  const _parse = JSON.parse; // the original, for this script's own use
  const seen = new Map(); // id -> tweet (for the replay when the extension starts later)
  const order = []; // [{id, op}] in arrival order
  const playlists = new Map(); // media key -> HLS playlist address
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
  function notePlaylist(url) {
    const key = X.playlistKey(url);
    if (!key || playlists.get(key) === url) return;
    playlists.set(key, url);
    post({ t: 'playlists', list: [[key, url]] });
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
    try {
      if (x.__bdU && interesting(x.__bdU)) {
        const op = opOf(x.__bdU);
        x.addEventListener('load', () => {
          try {
            if (typeof x.responseText === 'string') ingest(_parse(x.responseText), op);
          } catch (e) {}
        });
      } else if (x.__bdU) notePlaylist(x.__bdU);
    } catch (e) {}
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
      } else if (url) notePlaylist(url);
    } catch (e) {}
    return p;
  };
  // Server-rendered pages: X decodes each streamed answer with JSON.parse(text). The page gets back exactly what it
  // would have got; text that may hold posts with media is read a moment later, outside the page's own work.
  JSON.parse = function parse(text, reviver) {
    const value = Reflect.apply(_parse, this, arguments);
    try {
      if (X.mayHoldPosts(text)) setTimeout(() => ingest(value, 'page'), 0);
    } catch (e) {}
    return value;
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
    if (playlists.size) post({ t: 'playlists', list: Array.from(playlists) });
  });
})(globalThis);
