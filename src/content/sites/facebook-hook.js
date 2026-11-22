/* Runs in the PAGE's own JavaScript world on facebook.com (document_start).
 * Passively watches the data Facebook's web app loads for itself and forwards the photo / video addresses it finds to the
 * extension via window.postMessage. It also remembers the page's own photo and video requests, so the extension can
 * repeat them for other ids. It never alters requests or responses. */
(function (g) {
  'use strict';
  if (g.__bdFbHook || !g.__BDFB) return;
  g.__bdFbHook = true;
  const X = g.__BDFB;
  const post = (m) => {
    try {
      g.postMessage(Object.assign({ __bindown: 1, site: 'fb' }, m), location.origin);
    } catch (e) {}
  };
  const photos = new Map();
  const videos = new Map();
  const tpl = { photo: null, video: null };

  function ingest(json, req) {
    try {
      const m = X.extract(json);
      if (m.photos.length) {
        for (const p of m.photos) if (!photos.has(p.id) || photos.get(p.id).w < p.w) photos.set(p.id, p);
        post({ t: 'media', photos: m.photos });
      }
      if (m.videos.length) {
        for (const v of m.videos) videos.set(v.id, Object.assign(videos.get(v.id) || {}, v));
        post({ t: 'media', videos: m.videos });
      }
      if (req && req.body) {
        // a request whose answer was a big photo / a video, and which names that id: usable as a template
        const p = m.photos.find((x) => x.w >= 900 && req.body.includes(x.id));
        if (p) post({ t: 'tpl', kind: 'photo', tpl: { url: req.url, headers: req.headers, body: req.body, id: p.id } }), (tpl.photo = { url: req.url, headers: req.headers, body: req.body, id: p.id });
        const v = m.videos.find((x) => req.body.includes(x.id));
        if (v) post({ t: 'tpl', kind: 'video', tpl: { url: req.url, headers: req.headers, body: req.body, id: v.id } }), (tpl.video = { url: req.url, headers: req.headers, body: req.body, id: v.id });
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
  const interesting = (u) => /\/api\/graphql|\/graphql\/?(\?|$)/.test(u);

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

  // The extension-world script loads later than this hook: it asks for everything seen so far.
  g.addEventListener('message', (e) => {
    if (e.source !== g || !e.data || e.data.__bindown !== 2 || e.data.site !== 'fb') return;
    if (photos.size) post({ t: 'media', photos: Array.from(photos.values()) });
    if (videos.size) post({ t: 'media', videos: Array.from(videos.values()) });
    if (tpl.photo) post({ t: 'tpl', kind: 'photo', tpl: tpl.photo });
    if (tpl.video) post({ t: 'tpl', kind: 'video', tpl: tpl.video });
  });
})(globalThis);
