/* Shared by the Facebook page-world hook and the extension-world module.
 * Finds photos and videos inside Facebook's GraphQL responses (the page no longer embeds media addresses in its HTML). */
(function (g) {
  'use strict';
  if (g.__BDFB) return;

  // -> { photos: [{id, uri, w, h}], videos: [{id, hd, sd}] }
  function extract(root) {
    const photos = [];
    const videos = [];
    (function walk(o, ctx, d) {
      if (!o || typeof o !== 'object' || d > 40) return;
      if (Array.isArray(o)) {
        for (const v of o) walk(v, ctx, d + 1);
        return;
      }
      let c = ctx;
      if (o.__typename === 'Video' && o.id) c = { video: String(o.id) };
      if (o.__typename === 'Photo' && o.id) {
        const im = o.image || o.photo_image || o.viewer_image;
        if (im && typeof im.uri === 'string') photos.push({ id: String(o.id), uri: im.uri, w: im.width || 0, h: im.height || 0 });
      }
      // progressive (video+audio) mp4 addresses sit in a delivery object under the Video node
      const hd = o.browser_native_hd_url || o.playable_url_quality_hd;
      const sd = o.browser_native_sd_url || o.playable_url;
      if ((hd || sd) && c.video) videos.push({ id: c.video, hd: hd || null, sd: sd || null });
      for (const k in o) walk(o[k], c, d + 1);
    })(root, {}, 0);
    return { photos, videos };
  }

  g.__BDFB = { extract };
})(globalThis);
