/* Shared by the Instagram page-world hook and the extension-world module.
 * Finds Instagram media objects inside any JSON (GraphQL responses, embedded page data) and trims them. */
(function (g) {
  'use strict';
  if (g.__BDIG) return;

  function trim(n) {
    const o = { code: n.code, pk: n.pk != null ? String(n.pk) : n.id != null ? String(n.id) : undefined, taken_at: n.taken_at, media_type: n.media_type };
    const u = (n.user && n.user.username) || (n.owner && n.owner.username);
    if (u) o.user = { username: u };
    if (n.image_versions2 && n.image_versions2.candidates) o.image_versions2 = { candidates: n.image_versions2.candidates.map((c) => ({ url: c.url, width: c.width })) };
    if (n.video_versions) o.video_versions = n.video_versions.map((v) => ({ url: v.url, width: v.width }));
    if (n.carousel_media) o.carousel_media = n.carousel_media.map(trim);
    return o;
  }

  function isMedia(o) {
    return (typeof o.code === 'string' || o.pk != null) && o.taken_at != null && (o.image_versions2 || o.video_versions || o.carousel_media);
  }

  function extract(root) {
    const out = [];
    const seen = new WeakSet();
    (function walk(o, d) {
      if (!o || typeof o !== 'object' || d > 16 || seen.has(o)) return;
      seen.add(o);
      if (Array.isArray(o)) {
        for (const v of o) walk(v, d + 1);
        return;
      }
      // a highlight reel: { id: 'highlight:123', title, user, items: [...] } - remember which highlight each item is from
      if (typeof o.id === 'string' && /^highlight:\d+$/.test(o.id) && Array.isArray(o.items)) {
        for (const it of o.items) {
          if (!it || typeof it !== 'object' || !isMedia(it)) continue;
          const t = trim(it);
          t.hl = o.id.slice(10);
          if (o.title) t.hlTitle = String(o.title).slice(0, 80);
          if (!t.user && o.user && o.user.username) t.user = { username: o.user.username };
          out.push(t);
        }
        return;
      }
      if (isMedia(o)) {
        out.push(trim(o));
        return; // don't descend: carousel children belong to this post
      }
      for (const k in o) walk(o[k], d + 1);
    })(root, 0);
    return out;
  }

  // GraphQL profile timeline connection: data.<...>user_timeline_graphql_connection -> { edges, page_info }
  function connection(json) {
    const d = json && json.data;
    if (!d || typeof d !== 'object') return null;
    for (const k of Object.keys(d)) if (/user_timeline_graphql_connection$/.test(k) && d[k] && d[k].page_info) return d[k];
    return null;
  }

  g.__BDIG = { extract, connection, trim };
})(globalThis);
