/* Pinterest: image pins, video pins, GIFs, idea (story) pins - original resolution - and whole boards. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const U = BD.util;
  const PIN_SEL = '[data-test-id="pin"],[data-test-id="pinWrapper"],[data-grid-item="true"]';
  const NOT_USERS = new Set('pin search ideas today explore topics business settings about help news shopping watch videos _ login signup oauth resource create'.split(' '));
  const idFromHref = (h) => {
    // numeric ids, "slug--123" links, and the non-numeric ids of promoted/shopping pins
    const m = h && h.match(/\/pin\/(?:[^/]*--)?([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  };
  // /username/board-name/  (boards only: '_saved', '_created' tabs and sections are not boards)
  const boardFromPath = (p) => {
    const m = p.match(/^\/([^/]+)\/([^/]+)\/?$/);
    return m && !NOT_USERS.has(m[1].toLowerCase()) && !m[2].startsWith('_') && !/^(pins|boards|followers|following)$/i.test(m[2]) ? { user: m[1], slug: m[2] } : null;
  };

  function pickVideo(list) {
    const vids = Object.values(list || {}).filter((v) => v && v.url);
    const mp4 = vids.filter((v) => /\.mp4(\?|$)/i.test(v.url)).sort((a, b) => (b.width || 0) - (a.width || 0))[0];
    if (mp4) return mp4.url;
    const hls = vids.find((v) => /\.m3u8/i.test(v.url));
    // HLS playlists can't be saved directly, but Pinterest keeps an mp4 rendition next to them
    return hls ? hls.url.replace('/hls/', '/720p/').replace(/\.m3u8.*$/, '.mp4') : null;
  }
  function pickImage(images) {
    if (!images) return null;
    if (images.orig && images.orig.url) return images.orig.url;
    const all = Object.values(images).filter((i) => i && i.url);
    all.sort((a, b) => (b.width || 0) - (a.width || 0));
    return all[0] ? all[0].url : null;
  }

  function filesFromPin(d, id) {
    const files = [];
    const add = (url, kind, i) => url && files.push({ url, name: `${id}${i != null ? '_' + (i + 1) : ''}${U.ext(url, kind === 'v' ? '.mp4' : '.jpg')}` });
    const story = d.story_pin_data && d.story_pin_data.pages;
    if (story && story.length) {
      let n = 0;
      for (const page of story)
        for (const b of page.blocks || []) {
          if (b.video && b.video.video_list) add(pickVideo(b.video.video_list), 'v', n++);
          else if (b.image && b.image.images) add(pickImage(b.image.images), 'i', n++);
        }
      if (files.length) return files;
    }
    const v = d.videos && pickVideo(d.videos.video_list);
    if (v) return [{ url: v, name: `${id}${U.ext(v, '.mp4')}` }];
    add(pickImage(d.images), 'i');
    return files;
  }

  // Pinterest's own web API (same-origin, uses your session)
  async function pinApi(resource, options, sourceUrl) {
    const data = JSON.stringify({ options, context: {} });
    const url = `${location.origin}/resource/${resource}/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${encodeURIComponent(data)}&_=${Date.now()}`;
    const res = await BD.fetchRetry(url, {
      credentials: 'include',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*, q=0.01',
        'X-Pinterest-AppState': 'active',
        'X-Pinterest-Source-Url': sourceUrl,
        'X-Pinterest-PWS-Handler': 'www/pin/[id].js',
      },
    });
    const j = await res.json();
    if (!j || !j.resource_response) throw new Error('Pinterest sent an unexpected response');
    return j.resource_response;
  }

  async function resolve(ref) {
    const id = ref.id;
    let d = null;
    try {
      d = (await pinApi('PinResource', { id, field_set_key: 'detailed', noCache: true, fetch_visual_search_objects: false }, `/pin/${id}/`)).data;
    } catch (e) {}
    let files = d ? filesFromPin(d, id) : [];
    if (!files.length) {
      // fallback: og:image on the pin page, upgraded to the original size
      const src = await (await BD.fetchRetry(`${location.origin}/pin/${id}/`, { credentials: 'include' })).text();
      const m = src.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) || src.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/);
      if (!m) throw new Error('Could not find media for this pin.');
      const url = U.decodeEntities(m[1]).replace(/\/\d+x\//, '/originals/');
      files = [{ url, name: `${id}${U.ext(url, '.jpg')}` }];
    }
    const owner = (d && d.pinner && d.pinner.username) || 'pins';
    return { platform: 'pinterest', owner, id, folder: 'pinterest/' + owner, files };
  }

  /* ---- whole board ---- */
  async function boardPlan(user, slug) {
    const src = `/${user}/${slug}/`;
    let info;
    try {
      info = (await pinApi('BoardResource', { username: user, slug, field_set_key: 'detailed' }, src)).data;
    } catch (e) {
      throw new Error("Could not read this board (it may be private, or Pinterest changed its API): " + e.message);
    }
    if (!info || !info.id) throw new Error('Could not read this board (it may be private).');
    const owner = `${user}/${slug}`;
    const folder = `pinterest/${user}/${slug}`;
    return {
      title: `${info.name || slug}${info.pin_count ? ` (${info.pin_count} pins)` : ''}`,
      platform: 'pinterest',
      owner,
      folder,
      total: info.pin_count || null,
      async *iterate(job) {
        const s = await BD.getSettings();
        let bookmark = null;
        for (let page = 0; page < 400; page++) {
          await job.gate();
          const opts = {
            board_id: info.id,
            board_url: src,
            currentFilter: -1,
            field_set_key: 'react_grid_pin',
            filter_section_pins: true,
            sort: 'default',
            layout: 'default',
            page_size: 25,
            redux_normalize_feed: true,
          };
          if (bookmark) opts.bookmarks = [bookmark];
          const rr = await pinApi('BoardFeedResource', opts, src);
          const pins = (rr.data || []).filter((p) => p && p.id && (p.images || p.videos || p.story_pin_data));
          for (const d of pins) {
            const id = String(d.id);
            yield {
              id,
              getPost: async () => {
                let post;
                const files = filesFromPin(d, id);
                post = files.length ? { platform: 'pinterest', owner: user, id, files } : await resolve({ id }); // feed entry too thin: load the full pin
                return Object.assign({}, post, { folder, record: { platform: 'pinterest', owner, id } });
              },
            };
          }
          bookmark = rr.bookmark;
          if (!bookmark || bookmark === '-end-' || !(rr.data || []).length) return;
          await U.sleep(s.pageDelayMs + U.jitter(0, 800));
        }
      },
    };
  }

  const site = {
    platform: 'pinterest',
    label: 'Pinterest',
    // bottom corners hold Pinterest's help / back-to-top controls: use the right margin at mid-height
    fab: { right: '12px', top: '42%' },
    emptyHint: 'Hover over a pin and click the round button. Open a board to download all of it.',
    detectTarget(path, e) {
      for (const el of path) {
        if (!(el instanceof Element)) continue;
        if (el.matches(PIN_SEL)) {
          const a = el.querySelector('a[href*="/pin/"]') || el.closest('a[href*="/pin/"]');
          const id = a && idFromHref(a.getAttribute('href'));
          if (id) return { el, ref: { id } };
        }
        const tid = el.getAttribute && el.getAttribute('data-test-id');
        if (tid && /closeup/i.test(tid)) {
          const id = idFromHref(location.pathname);
          if (id) return { el, ref: { id } };
        }
      }
      const id = idFromHref(location.pathname);
      const media = id && BD.mediaAt(e, 250);
      return media ? { el: media, ref: { id } } : null;
    },
    resolve,
    again: (p) => resolve({ id: p.id }),
    context() {
      const ctx = {};
      const id = idFromHref(location.pathname);
      if (id) ctx.single = { label: 'Download this pin', ref: { id }, hint: 'Original size image or video' };
      const b = boardFromPath(location.pathname);
      if (b && !id)
        ctx.bulks = [
          {
            id: 'pin-board',
            label: `Download whole board: ${b.slug}`,
            hint: 'Every pin on the board at original size. Already-downloaded pins are skipped.',
            platform: 'pinterest',
            owner: `${b.user}/${b.slug}`,
            plan: () => boardPlan(b.user, b.slug),
          },
        ];
      return ctx;
    },
  };
  site.__test = { filesFromPin, pickVideo, idFromHref, boardFromPath };
  BD.register(site);
})(globalThis);
