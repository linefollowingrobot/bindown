/* Shared by the X/Twitter page-world hook and the extension-world module.
 * Finds tweets (with their photos / videos / GIFs) inside X's GraphQL responses and the public syndication data. */
(function (g) {
  'use strict';
  if (g.__BDX) return;

  // media entities -> [{ type: 'photo'|'video'|'animated_gif', url, variants:[{url, bitrate}] }]
  function mediaOf(list) {
    return (list || [])
      .map((m) => ({
        type: m.type,
        url: m.media_url_https || m.media_url,
        variants: ((m.video_info && m.video_info.variants) || []).filter((v) => v.content_type === 'video/mp4' && v.url).map((v) => ({ url: v.url, bitrate: v.bitrate || 0 })),
      }))
      .filter((m) => m.url);
  }
  const legacyMedia = (l) => mediaOf((l.extended_entities && l.extended_entities.media) || (l.entities && l.entities.media));
  function screenName(t) {
    const u = t.core && t.core.user_results && t.core.user_results.result;
    return u ? (u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name) || null : null;
  }

  // GraphQL response -> [{ id, user, created, media, rtOf }]  (rtOf: id of the tweet this one retweets)
  function extract(root) {
    const out = new Map();
    (function walk(o, d) {
      if (!o || typeof o !== 'object' || d > 60) return;
      if (Array.isArray(o)) {
        for (const v of o) walk(v, d + 1);
        return;
      }
      if (o.rest_id && o.legacy && typeof o.legacy === 'object' && (o.legacy.extended_entities || o.legacy.entities)) {
        const media = legacyMedia(o.legacy);
        const rt = o.legacy.retweeted_status_result && o.legacy.retweeted_status_result.result;
        const rtId = rt ? (rt.tweet && rt.tweet.rest_id) || rt.rest_id || null : null;
        const id = String(o.rest_id);
        if ((media.length || rtId) && !out.has(id)) out.set(id, { id, user: screenName(o), created: o.legacy.created_at || null, media, rtOf: rtId ? String(rtId) : null });
      }
      for (const k in o) walk(o[k], d + 1);
    })(root, 0);
    return Array.from(out.values());
  }

  // old-style (v1.1 / syndication) tweet object -> same shape. A retweet becomes its original tweet.
  function fromLegacyV1(t) {
    if (!t) return null;
    if (t.retweeted_status) t = t.retweeted_status;
    const list = (t.extended_entities && t.extended_entities.media) || t.mediaDetails || (t.entities && t.entities.media);
    const media = mediaOf(list);
    if (!media.length) return null;
    return { id: String(t.id_str || t.id), user: (t.user && t.user.screen_name) || null, created: t.created_at || null, media, rtOf: null };
  }

  g.__BDX = { extract, fromLegacyV1, mediaOf };
})(globalThis);
