/* redgifs.com: watch pages and feed tiles. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const idFromHref = (h) => {
    const m = h && h.match(/\/watch\/([A-Za-z0-9]+)/);
    return m ? m[1].toLowerCase() : null;
  };
  // media.redgifs.com/<GifId>-mobile.mp4 / -poster.jpg / -silent.mp4 ...
  const idFromMediaUrl = (u) => {
    const m = String(u || '').match(/redgifs\.com\/([A-Za-z0-9]+)(?:-[A-Za-z0-9_-]+)?\.(?:mp4|m4s|jpg|jpeg|webp|png|gif)/i);
    return m ? m[1].toLowerCase() : null;
  };
  // The id of the gif a given element belongs to, read from the element itself (the feed keeps the first gif's id in the
  // address bar while you scroll to later ones, so the address is only a last resort).
  function idFromElement(el) {
    for (let n = el, i = 0; n && n.nodeType === 1 && i < 12; n = n.parentElement, i++) {
      const m = /^gif_([A-Za-z0-9]+)$/i.exec(n.id || '');
      if (m) return m[1].toLowerCase();
      if (n.tagName === 'A') {
        const id = idFromHref(n.getAttribute('href'));
        if (id) return id;
      }
      const a = n.querySelector && n.querySelector('a[href*="/watch/"]');
      // only trust a link inside this container when the container holds a single gif
      if (a && n.querySelectorAll('a[href*="/watch/"]').length === 1) {
        const id = idFromHref(a.getAttribute('href'));
        if (id) return id;
      }
      const src = n.querySelector && n.querySelector('video[src], video source[src], video[poster], img[src*="redgifs.com"]');
      if (src) {
        const id = idFromMediaUrl(src.currentSrc || src.getAttribute('src') || src.getAttribute('poster'));
        if (id) return id;
      }
    }
    return null;
  }
  const site = {
    platform: 'redgifs',
    label: 'RedGIFs',
    fab: { right: '12px', top: '42%' },
    emptyHint: 'Hover a GIF and click the round button, or open a gif page.',
    __test: { idFromElement, idFromMediaUrl, idFromHref },
    detectTarget(path, e) {
      for (const el of path) {
        if (!(el instanceof Element)) continue;
        const id = el.tagName === 'A' ? idFromHref(el.getAttribute('href')) : el.matches('[class*="GifPreview"]') ? idFromElement(el) : null;
        if (id) return { el, ref: { id }, preview: true };
      }
      const media = BD.mediaAt(e, 200);
      const id = (media && idFromElement(media)) || idFromHref(location.pathname);
      return media && id ? { el: media, ref: { id }, preview: true } : null;
    },
    resolve: (ref) => BD.redgifs.resolve(ref.id),
    context() {
      const id = idFromHref(location.pathname);
      return id
        ? { single: { label: 'Download this video', ref: { id }, hint: 'Saves the quality chosen in BinDown settings (HD by default)' }, preview: { label: 'Preview the video (choose HD or SD)', ref: { id } } }
        : {};
    },
  };
  BD.register(site);
})(globalThis);
