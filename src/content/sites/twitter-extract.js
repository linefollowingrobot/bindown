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
  // X's current data (late 2026) lists a post's media in media_entities2 (its legacy.entities.media is left with bare
  // links and no addresses); older responses only have legacy.extended_entities
  function tweetMedia(o) {
    const now = mediaOf(o.media_entities2);
    return now.length || !o.legacy ? now : legacyMedia(o.legacy);
  }
  function screenName(t) {
    const u = t.core && t.core.user_results && t.core.user_results.result;
    return u ? (u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name) || null : null;
  }
  // id of the tweet a retweet wraps (X renamed retweeted_status_result to retweeted_status_results)
  function retweetOf(o) {
    const l = o.legacy || {};
    const box = l.retweeted_status_results || l.retweeted_status_result || o.retweeted_status_results || o.retweeted_status_result;
    const rt = box && box.result;
    const id = rt ? (rt.tweet && rt.tweet.rest_id) || rt.rest_id || null : null;
    return id ? String(id) : null;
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
      if (o.rest_id && (Array.isArray(o.media_entities2) || (o.legacy && typeof o.legacy === 'object'))) {
        const media = tweetMedia(o);
        const rtId = retweetOf(o);
        const id = String(o.rest_id);
        const created = (o.legacy && o.legacy.created_at) || (o.details && o.details.created_at_ms) || null;
        if ((media.length || rtId) && !out.has(id)) out.set(id, { id, user: screenName(o), created, media, rtOf: rtId });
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

  // The main HLS playlist X's player loads for a video -> the media key of the video's poster picture (as twitter.js
  // mediaKeyOf gives it): video.twimg.com/amplify_video/<id>/pl/<x>.m3u8 -> amplify_video_thumb/<id>, and the older
  // ext_tw_video/<id>/pu/pl/<x>.m3u8 -> ext_tw_video_thumb/<id>. Its qualities (/pl/avc1/...) are not main playlists.
  const PLAYLIST = /^https:\/\/video\.twimg\.com\/(amplify_video|ext_tw_video)\/(\d+)\/(?:[a-z]{2}\/)?pl\/[^/?#]+\.m3u8(?:[?#]|$)/;
  function playlistKey(url) {
    const m = PLAYLIST.exec(String(url || ''));
    return m ? `${m[1]}_thumb/${m[2]}` : null;
  }
  // JSON text from X's page that may hold posts with photos/videos (checked before it's worth reading)
  const mayHoldPosts = (s) => typeof s === 'string' && s.length > 300 && s.indexOf('"rest_id"') !== -1 && (s.indexOf('"media_entities2"') !== -1 || s.indexOf('"extended_entities"') !== -1);

  g.__BDX = { extract, fromLegacyV1, mediaOf, playlistKey, mayHoldPosts };
})(globalThis);
