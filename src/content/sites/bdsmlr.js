/* bdsmlr.com: photos and videos in the posts you see, and "download this whole blog".
 *
 * bdsmlr's whole app is built from nested, OPEN Shadow DOM web components (<post-feed-item>, <media-renderer>, ...),
 * not plain HTML - a post's picture is several shadow boundaries below document.body. So two things that work on
 * ordinary sites don't work here:
 *   - document.querySelectorAll() never sees inside a shadow root: scanning the page for "download everything"
 *     needs a shadow-piercing query (deepQueryAll below).
 *   - closest()/parentElement stop dead at a shadow root's edge: finding "the post this picture belongs to" needs
 *     a version of that walk which, on hitting a shadow root, continues from its host element (closestDeep below).
 * Hovering still works the ordinary way, because a mouse event's composedPath() already lists every element the
 * cursor is over, shadow boundaries included - so detectTarget just reads it off that path. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const U = BD.util;

  const RESERVED = new Set('login register password logout settings dashboard explore search tag tags blog blogs followers following inbox messages notifications help about terms privacy dmca contact post posts feed api'.split(' '));

  // Every element under `root`, and under the (open) shadow root of every custom element inside it, matching `sel`.
  function deepQueryAll(root, sel, out) {
    out = out || [];
    for (const el of root.querySelectorAll(sel)) out.push(el);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) deepQueryAll(el.shadowRoot, sel, out);
    return out;
  }
  // parentElement, except when that's null because we're at the top of a shadow root - then its host element.
  function ascend(n) {
    if (n.parentElement) return n.parentElement;
    const root = n.getRootNode && n.getRootNode();
    return root && root.host ? root.host : null;
  }
  function closestDeep(el, pred) {
    for (let n = el; n; n = ascend(n)) if (pred(n)) return n;
    return null;
  }
  // A post's boundary, found by what it contains rather than by its tag name: bdsmlr renders a post as
  // <post-feed-item> in the normal feed, but also bundles several SEPARATE posts together as a grid of
  // <activity-item> (e.g. a "people you follow liked/reblogged these" block) - each one is its own real post, with
  // its own /post/<id> link and its own picture, just shaped differently. Any element whose own shadow root holds
  // both of those together is a post, whatever it's called.
  const isPostHost = (n) => !!(n instanceof Element && n.shadowRoot && n.shadowRoot.querySelector('a[href*="/post/"]') && n.shadowRoot.querySelector('media-renderer'));
  const MIN_MEDIA = 90; // big enough to be a real picture (a profile avatar is much smaller); small enough for a grid thumbnail

  // blog name from the address: name.bdsmlr.com, or bdsmlr.com/blog/name, or bdsmlr.com/archive/name (every post,
  // via its own infinite scroll - the one place "download everything" is guaranteed not to miss older posts the
  // main blog page may not surface), or bdsmlr.com/name
  function blogFromLocation(host, path) {
    const m = /^([a-z0-9-]+)\.bdsmlr\.com$/i.exec(host);
    if (m && !/^(www|cdn|ocdn|static|api|media)$/i.test(m[1])) return m[1];
    const p = /^\/(?:blog\/|archive\/)?([A-Za-z0-9_.-]+)\/?(?:$|[?#])/.exec(path + '');
    return p && !RESERVED.has(p[1].toLowerCase()) ? p[1] : null;
  }
  const postIdFromHref = (h) => {
    const m = h && /\/post\/(\d+)/.exec(h);
    return m ? m[1] : null;
  };
  // from inside one post's shadow tree: who posted it, and the post id (<a class="card-overlay-link" href="/post/12345">).
  // The normal feed's <post-feed-item> links straight to /blog/name; the <activity-item> grid doesn't - it only
  // carries a <blog-identity> element, whose own `.blogName` property has the real name regardless.
  function blogOf(root) {
    const bi = root.querySelector('blog-identity');
    if (bi) {
      try {
        if (bi.blogName) return String(bi.blogName);
      } catch (e) {}
    }
    const a = deepQueryAll(root, 'a[href^="/blog/"]')[0];
    const m = a && /^\/blog\/([A-Za-z0-9_.-]+)/.exec(a.getAttribute('href'));
    return m ? m[1] : null;
  }
  function postIdOf(root) {
    const a = deepQueryAll(root, 'a[href*="/post/"]')[0];
    return (a && postIdFromHref(a.getAttribute('href'))) || postIdFromHref(location.pathname);
  }

  const isBig = (el, min) => {
    const r = el.getBoundingClientRect();
    const nw = el.naturalWidth || el.videoWidth || 0;
    return Math.max(r.width, nw) >= min;
  };
  // Fallback only: read the address straight off whatever <img>/<video> the renderer currently shows internally.
  // Normally unused - see mediaUrlOf, which reads the renderer's own true-original address instead.
  function domUrlOf(el) {
    const m = el.shadowRoot && el.shadowRoot.querySelector('img,video');
    if (!m) return null;
    const src = m.currentSrc || m.getAttribute('src') || (m.tagName === 'VIDEO' && (m.querySelector('source[src]') || {}).getAttribute?.('src'));
    if (!src || /^(data|blob):/.test(src)) return null;
    try {
      return new URL(src, location.href).href;
    } catch (e) {
      return null;
    }
  }
  // bdsmlr re-encodes GIFs (and some stills) into an autoplay-friendly .mp4 and shows THAT in the page - but the
  // <media-renderer> custom element always keeps the true original file address (.gif/.jpg/.webp/...) on its own
  // `.src` property, whether or not it's the one currently on screen. Reading that, instead of whatever <img>/<video>
  // happens to be rendered inside, is what makes "download as GIF" actually save the GIF rather than the video bdsmlr
  // generated for smoother playback. It's also set as soon as the element exists in the page, even far off-screen,
  // so posts bdsmlr hasn't rendered pixels for yet are no longer invisible to BinDown either.
  function mediaUrlOf(el) {
    let src;
    try {
      src = el.src;
    } catch (e) {}
    if (typeof src === 'string' && src && !/^(data|blob):/.test(src)) {
      try {
        return new URL(src, location.href).href;
      } catch (e) {}
    }
    return domUrlOf(el);
  }
  const nameOf = (url, fallbackExt) => {
    let base = '';
    try {
      base = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch (e) {}
    const ext = (/\.[A-Za-z0-9]{2,5}$/.exec(base) || [fallbackExt])[0].toLowerCase();
    return { stem: U.clean(base.replace(/\.[A-Za-z0-9]{2,5}$/, '')).slice(0, 50), ext };
  };
  const isVideoUrl = (url) => /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url);

  // Every other address the renderer knows for the same picture/video: its re-encoded/alternate copies, and
  // whatever it is actually showing right now. The true original (mediaUrlOf) is sometimes gone from bdsmlr's
  // servers (404, "SERVER_BAD_CONTENT") while these still work - the background tries them in order if it is.
  function altUrlsOf(el, primary) {
    const out = [];
    const add = (u) => {
      if (typeof u !== 'string' || !u || /^(data|blob):/.test(u)) return;
      try {
        u = new URL(u, location.href).href;
      } catch (e) {
        return;
      }
      if (u !== primary && !out.includes(u)) out.push(u);
    };
    for (const k of ['alternateVideoSrc', 'fallbackSrc']) {
      try {
        add(el[k]);
      } catch (e) {}
    }
    add(domUrlOf(el));
    return out;
  }

  // media inside one post's shadow tree -> [{ url, video, alts }], de-duplicated. One entry per <media-renderer>
  // (a post with several pictures has several of them), each the true original file plus its fallback addresses.
  function mediaOf(root) {
    const out = [];
    const seen = new Set();
    for (const el of deepQueryAll(root, 'media-renderer')) {
      if (!isBig(el, MIN_MEDIA)) continue; // skips the small poster-blog avatar, which lives in the same shadow tree
      const url = mediaUrlOf(el);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({ url, video: isVideoUrl(url), alts: altUrlsOf(el, url) });
    }
    return out;
  }

  // <post-feed-item> host element -> Post (several files = several pictures in one post, numbered like a carousel)
  function postFromElement(host, blog) {
    const root = host.shadowRoot || host;
    const media = mediaOf(root);
    if (!media.length) throw new Error('No picture or video found in this post.');
    const owner = blogOf(root) || blog || 'blog';
    const id = postIdOf(root) || 'm' + U.mediaKey(media[0].url).replace(/[^A-Za-z0-9]/g, '').slice(-16);
    return buildPost(id, owner, media);
  }
  // One post as bdsmlr's own API describes it (list-blog-activity) -> Post, or null for a post with no media (text).
  // Each media item has its true original file plus alternates (re-encoded .mp4 copies of GIFs, which are sometimes
  // missing from the server - kept only as fallbacks).
  // A repost (reblog) -> the post it reposts: { owner, id } of the original - or null for a blog's own post, and for
  // a repost whose original blog/post is gone (that one stays with the blog it was found on).
  function originOf(p) {
    if (!p || p.originPostId == null || !p.originBlogName || String(p.originPostId) === String(p.id)) return null;
    if (p.originBlogGone || p.originPostMissing) return null;
    return { owner: String(p.originBlogName), id: String(p.originPostId) };
  }
  const isRepost = (p) => !!p && p.originPostId != null && String(p.originPostId) !== String(p.id);
  // A repost is saved as its original: in the original blog's folder, under the original post's id - exactly where
  // (and as) downloading that blog itself would put it, so the two never save it twice.
  function postFromApi(p, blog) {
    const media = [];
    const seenFile = new Set();
    for (const it of (p.mediaRepresentation && p.mediaRepresentation.items) || []) {
      const urls = [];
      for (const u of [it.original && it.original.url, ...(it.alternates || []).map((a) => a && a.url)]) if (typeof u === 'string' && u && !urls.includes(u)) urls.push(u);
      if (!urls.length || seenFile.has(urls[0].split('?')[0])) continue;
      seenFile.add(urls[0].split('?')[0]);
      media.push({ url: urls[0], video: isVideoUrl(urls[0]), alts: urls.slice(1) });
    }
    if (!media.length) return null;
    const o = originOf(p);
    return o ? buildPost(o.id, o.owner, media) : buildPost(String(p.id), p.blogName || blog || 'blog', media);
  }
  function buildPost(id, owner, media) {
    const pad = (n) => String(n).padStart(String(media.length).length, '0');
    const files = media.map((m, i) => {
      const idx = media.length > 1 ? `_${pad(i + 1)}of${media.length}` : '';
      const fileName = (u, video) => {
        const { stem, ext } = nameOf(u, video ? '.mp4' : '.jpg');
        return `${id}${idx}_${stem}${ext}`.slice(0, 150);
      };
      // gifCandidate: this file's real address is itself a video (bdsmlr sometimes saves a "GIF" post as a small,
      // silent .mp4 to save space, with no separate GIF ever existing). withGifConversion() checks it and, only if
      // it's actually short and silent, re-encodes it into a real .gif before it's saved.
      const f = { url: m.url, name: fileName(m.url, m.video), gifCandidate: m.video };
      if (m.alts && m.alts.length) f.fallbacks = m.alts.map((u) => ({ url: u, name: fileName(u, isVideoUrl(u)) }));
      return f;
    });
    return { platform: 'bdsmlr', owner, id, title: `${owner} ${id}`, folder: 'bdsmlr/' + owner, files };
  }

  // Re-encodes any gifCandidate files that turn out to be short and silent into real .gif files. Everything else
  // (has sound, too long, or the probe failed) is returned unchanged. Off entirely if the setting is turned off.
  async function withGifConversion(post) {
    if (!post.files.some((f) => f.gifCandidate) || !BD.gifify) return post;
    try {
      const s = await BD.getSettings();
      if (s.bdsmlrGifify === false) return post;
    } catch (e) {}
    const files = await Promise.all(post.files.map((f) => (f.gifCandidate ? BD.gifify.maybeConvert(f) : f)));
    return { ...post, files };
  }

  // every distinct post currently in the page, found via its pictures/videos (any depth of shadow DOM) - works
  // whatever container bdsmlr wraps it in (<post-feed-item>, an <activity-item> grid, ...), see isPostHost above.
  function postHosts() {
    const hosts = new Set();
    for (const el of deepQueryAll(document, 'media-renderer')) {
      const host = closestDeep(el, isPostHost);
      if (host) hosts.add(host);
    }
    return [...hosts];
  }

  // Walk up from a post toward <body>, returning the first ancestor that actually scrolls (its content overflows
  // it, and overflow-y is auto/scroll) - or the whole page if none does. bdsmlr can put its real scrollbar on the
  // page itself at narrow/mobile widths and on an inner content pane at wider ones, so blindly scrolling `window`
  // only works on the first layout - on the other, nothing ever moves and no further posts ever load.
  function scrollableAncestor(el) {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = ascend(n)) {
      if (n instanceof Element && n.scrollHeight - n.clientHeight > 40 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) return n;
    }
    return document.scrollingElement || document.documentElement;
  }
  const isPage = (el) => el === document.scrollingElement || el === document.documentElement;
  function scrollDown(container) {
    if (isPage(container)) window.scrollBy(0, Math.round(innerHeight * 0.9));
    else container.scrollBy(0, Math.round(container.clientHeight * 0.9));
  }
  // bdsmlr's archive view has its own "∞ scroll" toggle (<infinite-scroll-toggle>), off by default in some view
  // modes and switchable by the person browsing in others - when it's off, the page shows a plain prev/next pager
  // instead of auto-loading, and scrolling alone does nothing forever. Turn it back on rather than guess from the
  // pager's own markup, which can vary by view mode. A SECOND click would turn it back OFF, so only ever click it
  // while it is confirmed inactive.
  function ensureInfiniteScroll() {
    // NOT deepQueryAll(document, 'infinite-scroll-toggle button') - a compound selector like that can never match
    // across a shadow boundary (each shadow root re-applies the WHOLE selector fresh, so "infinite-scroll-toggle"
    // never matches inside its own shadow root, where the button actually lives). Find the host, then its button.
    for (const host of deepQueryAll(document, 'infinite-scroll-toggle')) {
      const btn = host.shadowRoot && host.shadowRoot.querySelector('button');
      if (btn && /infinite scroll/i.test(btn.getAttribute('aria-label') || btn.textContent || '') && !btn.classList.contains('active') && btn.getAttribute('aria-pressed') !== 'true') btn.click();
    }
  }
  // Belt-and-suspenders for whatever that toggle doesn't cover (a view with no such toggle at all, still paginated):
  // a visible, enabled "next/older/load more"-looking control, if the page happens to show one instead of - or
  // alongside - auto-loading. Clicking it is harmless when nothing like it is on the page.
  function clickNextIfPresent() {
    for (const el of deepQueryAll(document, 'a, button')) {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || closestDeep(el, (n) => n.tagName === 'INFINITE-SCROLL-TOGGLE')) continue;
      const label = (el.getAttribute('aria-label') || el.textContent || '').trim();
      if (/^(next|older|show more|load more)\b/i.test(label)) {
        el.click();
        return true;
      }
    }
    return false;
  }

  /* ---- "download everything" through bdsmlr's own API (what its archive page itself calls) ----
   * The page only loads its next 20 posts when an off-screen marker scrolls into view, and Chrome stops checking
   * that in a tab you aren't looking at - scrolling a background tab gets the first 20 and nothing more. Asking the
   * API directly works whether the tab is visible or not, and gives each post's real original file address.
   * One listing only ever returns its newest 500 results (page 26 comes back empty), so past that the blog is read
   * one year at a time - and a year with more than 500 posts one month at a time, a month one day at a time. */
  const API = 'https://api-prod.bdsmlr.com/v2/api/';
  const API_WINDOW = 500;
  const API_PAGE = 20;
  const FIRST_YEAR = 2007; // the earliest year bdsmlr's own archive date picker offers
  async function apiCall(endpoint, body, maxTries) {
    for (let a = 1; ; a++) {
      let res = null;
      let err = null;
      // a request that never answers (or answers and then stalls) counts as a dropped connection after 25 seconds
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 25000);
      let data;
      try {
        res = await fetch(API + endpoint, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: c.signal });
        if (res.ok) data = await res.json();
      } catch (e) {
        err = e && e.name === 'AbortError' ? new Error('no answer within 25 seconds') : e;
        res = null;
      } finally {
        clearTimeout(t);
      }
      if (res && res.ok) return data;
      const retry = !res || res.status === 429 || res.status >= 500; // dropped connection / busy server: worth another try
      if (!retry || a >= (maxTries || 5)) {
        const e = new Error(res ? `bdsmlr's API answered HTTP ${res.status}` : `bdsmlr's API could not be reached (${(err && err.message) || err})`);
        e.status = res && res.status;
        throw e;
      }
      await U.sleep(Math.min(30000, 2000 * 2 ** (a - 1)));
    }
  }
  // Is this page really from the period asked for? While bdsmlr is still "warming" its index for a blog (the first
  // time anyone opens it in a while), it ignores both the page number and the date and hands back the newest 20 posts
  // every time - which would make a whole blog look like 20 posts. A page of nothing but posts already seen in this
  // listing, or none from the period asked for, is that; wait for the index and ask again.
  const dayOf = (p) => (p && p.createdAtUnix ? new Date(p.createdAtUnix * 1000).toISOString().slice(0, 10) : '');
  const stalePage = (posts, page, when, rangeIds) =>
    (page > 1 && posts.every((p) => rangeIds.has(String(p.id)))) || (!!when && posts.every((p) => p.createdAtUnix && !dayOf(p).startsWith(when)));
  // Every post in one listing ('when' = undefined, 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD'), as bdsmlr's API gives it.
  // Returns true if the listing hit the 500-result ceiling - i.e. there may be more in this period than it would show.
  // (Own posts and reposts come in ONE listing: asking for own posts alone gets a listing that ignores the page number.)
  // `source`: a blog name (its whole archive), or { endpoint, body, label } for another listing (search results).
  const sourceOf = (source) =>
    typeof source === 'string' ? { endpoint: 'list-blog-activity', body: { blog_name: source, activity_kinds: ['post', 'reblog'] }, label: source } : source;
  async function* apiRange(source, when, job, counter, wait) {
    const src = sourceOf(source);
    const blog = src.label;
    let got = 0;
    const rangeIds = new Set();
    for (let page = 1; page <= API_WINDOW / API_PAGE + 1; page++) {
      await job.gate();
      let posts = [];
      for (let tries = 1; ; tries++) {
        const j = await apiCall(src.endpoint, { ...src.body, sort_field: 1, order: 2, post_types: [1, 2, 3, 4, 5, 6, 7], when, page, page_size: API_PAGE });
        posts = (j && j.posts) || [];
        if (!posts.length || !stalePage(posts, page, when, rangeIds)) break;
        if (tries >= 10) throw new Error(`bdsmlr kept sending the same posts for ${blog}${when ? ' (' + when + ')' : ''} page ${page} - its index may still be warming up; run it again in a few minutes`);
        BD.step(`bdsmlr is still preparing ${blog} - waiting for it (${tries})...`);
        await (wait || U.sleep)(Math.min(30000, 3000 * tries));
        await job.gate();
      }
      // an empty page is the only reliable end: the API's own "hasMore" says true even for a day with two posts
      if (!posts.length) break;
      got += posts.length;
      for (const p of posts) {
        rangeIds.add(String(p.id));
        yield p;
      }
      BD.step(`reading ${blog}${when ? ' (' + when + ')' : ''} - ` + (counter.search ? `${counter.own} posts with media found` : `${counter.own} own posts, ${counter.reposts} reposts found`));
      if (posts.length < API_PAGE) break;
    }
    return got >= API_WINDOW;
  }
  // Every post of the blog, newest first: the whole listing in 500-post windows (years, then months, then days).
  async function* apiPosts(blog, job, counter, wait) {
    const pad = (n) => String(n).padStart(2, '0');
    if (!(yield* apiRange(blog, undefined, job, counter, wait))) return; // up to 500 posts: that was all of it
    for (let y = new Date().getUTCFullYear(); y >= FIRST_YEAR; y--) {
      if (!(yield* apiRange(blog, String(y), job, counter, wait))) continue;
      for (let m = 12; m >= 1; m--) {
        const ym = `${y}-${pad(m)}`;
        if (!(yield* apiRange(blog, ym, job, counter, wait))) continue;
        for (let d = new Date(Date.UTC(y, m, 0)).getUTCDate(); d >= 1; d--) {
          if (yield* apiRange(blog, `${ym}-${pad(d)}`, job, counter, wait)) job.errors.push(`${ym}-${pad(d)}: more than 500 posts on one day - bdsmlr only lists 500 of them`);
        }
      }
    }
  }

  // What's already in a download folder (cached for a few minutes - asking Downloads-mode history is slowish)
  const namesCache = new Map();
  function namesIn(folder) {
    const k = String(folder).toLowerCase();
    const c = namesCache.get(k);
    if (c && Date.now() - c.at < 5 * 60000) return c.names;
    const names = BD.saved.names(folder).catch(() => new Map());
    namesCache.set(k, { at: Date.now(), names });
    return names;
  }
  const VIDEO_NAME = /\.(mp4|m4v|mov|webm)$/i;
  // A post downloaded earlier, maybe with a short silent clip saved as .mp4 (before GIF conversion, or before the
  // 10-second rule). For each such clip still in the folder: make the GIF, save it next to the mp4, and only once that
  // save has succeeded, delete the mp4. `places`: the post as it would be saved now, then any older location of the
  // same media (reposts used to be saved in the reposting blog's folder). Returns how many were redone.
  async function upgradeToGif(places) {
    const cur = places[0];
    let n = 0;
    for (let i = 0; i < cur.files.length; i++) {
      const f = cur.files[i];
      if (!f.gifCandidate) continue;
      const key = 'gifcheck:' + (U.mediaKey(f.url) || f.url);
      if (((await BD.send({ type: 'bd:mediaSeen', keys: [key] })) || []).length) continue; // checked on an earlier run
      let where = null;
      for (const p of places) {
        const g = p.files[i];
        if (!g) continue;
        const names = await namesIn(p.folder);
        for (const name of [g.name, ...(g.fallbacks || []).map((x) => x.name)]) {
          const hit = VIDEO_NAME.test(name) && names.get(name.toLowerCase());
          if (hit && hit.exists) {
            where = { folder: p.folder, name: hit.name };
            break;
          }
        }
        if (where) break;
      }
      if (!where) continue; // not there (never saved as a video, or you deleted it): leave it alone
      BD.step(`checking ${where.name} - GIF or video?`);
      const r = await BD.gifify.convert(f);
      if (r.status === 'failed') continue; // couldn't read it right now: try again on the next run
      if (r.status === 'converted') {
        const res = await BD.saveFiles({ platform: 'bdsmlr', folder: where.folder, files: [{ ...r.file, name: where.name.replace(/\.[A-Za-z0-9]+$/, '.gif') }] });
        // (a GIF of it already there: leave both files, and don't convert it again on every run)
        if (res && res.already && !res.failed) await BD.send({ type: 'bd:mediaMark', keys: [key] }).catch(() => {});
        if (!res || !res.ok || res.failed || res.canceled || res.stop) continue; // the GIF didn't save: keep the mp4
        await BD.saved.remove(where.folder, where.name);
        namesCache.delete(String(where.folder).toLowerCase());
        n++;
      }
      await BD.send({ type: 'bd:mediaMark', keys: [key] }).catch(() => {});
    }
    return n;
  }

  // One API post -> one bulk entry (or null: no media). A repost carries `also`: the original post, which counts as
  // already downloaded if it was saved before (from its own blog or another repost of it), and is saved as.
  const REFRESH_AFTER_MS = 6 * 3600 * 1000; // bdsmlr's file addresses are signed for about a day
  function entryFor(p, blog) {
    const post = postFromApi(p, blog);
    if (!post) return null;
    const o = originOf(p);
    const at = Date.now();
    const e = {
      id: String(p.id),
      getPost: async () => {
        let use = post;
        if (Date.now() - at > REFRESH_AFTER_MS) {
          // held a long time (reposts wait for every own post first): get fresh file addresses
          try {
            const j = await apiCall('get-post-detail', { post_id: Number(p.id) }, 2);
            use = (j && j.post && postFromApi(j.post, blog)) || post;
          } catch (err) {}
        }
        return withGifConversion(use);
      },
    };
    const places = [post];
    if (o) {
      e.also = { owner: o.owner, id: o.id, folder: 'bdsmlr/' + o.owner };
      places.push(postFromApi({ ...p, originPostId: p.id }, blog)); // where older versions saved it: this blog, its repost id
    }
    if (post.files.some((f) => f.gifCandidate)) e.upgrade = () => upgradeToGif(places);
    return e;
  }

  // The blog's own posts first, as the listing finds them; its reposts are held and come after every own post.
  async function* apiEntries(blog, job, wait) {
    const seen = new Set();
    const counter = { own: 0, reposts: 0 };
    const held = [];
    for await (const p of apiPosts(blog, job, counter, wait)) {
      const id = String(p.id);
      if (seen.has(id)) continue;
      seen.add(id);
      const e = entryFor(p, blog);
      if (!e) continue;
      if (isRepost(p)) {
        counter.reposts++;
        held.push(e);
      } else {
        counter.own++;
        yield e;
      }
    }
    let i = 0;
    for (const e of held) {
      BD.step(`all ${counter.own} own posts done - now the reposts (${++i} of ${held.length}), each into its original blog's folder`);
      yield e;
    }
  }

  /* ---- "download everything" from search results ----
   * Every post the search finds, each saved the proper way - into its own blog's folder (a repost into its original
   * blog's), under its own post id - and counted as done for THAT blog, so downloading the blog later skips it too. */
  // the search on the current page: /search?q=word (variants=original: only original posts, not reposts of them)
  function searchFromLocation(path, search) {
    const params = new URLSearchParams(search || '');
    let q = /^\/search\/?$/.test(path || '') ? params.get('q') : null;
    if (!q) {
      const m = /^\/tags?\/([^/?#]+)/.exec(path || '');
      if (m) q = decodeURIComponent(m[1]);
    }
    q = (q || '').trim().replace(/^#/, '');
    if (!q) return null;
    const v = (params.get('variants') || 'original').toLowerCase();
    return { q, variants: v === 'original' ? [1] : /^reblogs?$/.test(v) ? [2] : [1, 2] };
  }
  async function* searchEntries(s, job, wait) {
    const seen = new Set();
    const counter = { own: 0, reposts: 0, search: true };
    const source = { endpoint: 'search-posts-by-tag', body: { tag_name: s.q, variants: s.variants }, label: `search "${s.q}"` };
    for await (const p of apiPosts(source, job, counter, wait)) {
      const id = String(p.id);
      if (seen.has(id)) continue;
      seen.add(id);
      const e = entryFor(p, p.blogName || 'blog');
      if (!e) continue;
      counter.own++;
      const post = postFromApi(p, p.blogName || 'blog');
      e.also = { owner: post.owner, id: String(post.id), folder: post.folder }; // done = done for the blog it belongs to
      yield e;
    }
  }
  async function searchPlan(s, wait) {
    const name = U.clean(s.q).slice(0, 60);
    return {
      title: `search "${s.q}" (bdsmlr)`,
      platform: 'bdsmlr',
      owner: 'search-' + name,
      folder: 'bdsmlr',
      total: null,
      recordPlatform: 'bdsmlr',
      ledger: { idFromName: (n) => (/^(\d{3,})_/.exec(n) || [])[1] || null },
      iterate: (job) => searchEntries(s, job, wait),
    };
  }

  async function bulkPlan(blog, wait) {
    return {
      title: `${blog} (bdsmlr)`,
      platform: 'bdsmlr',
      owner: blog,
      folder: 'bdsmlr/' + blog,
      total: null,
      recordPlatform: 'bdsmlr', // remember finished posts, so running it again only fetches what's new
      // and a text file in each folder saying which posts went into it (core.js): "123456_..." -> 123456
      ledger: { idFromName: (name) => (/^(\d{3,})_/.exec(name) || [])[1] || null },
      async *iterate(job) {
        let viaApi = 0;
        try {
          for await (const e of apiEntries(blog, job, wait)) {
            viaApi++;
            yield e;
          }
          return;
        } catch (err) {
          if (err && err.cancelled) throw err;
          job.errors.push(`${err.message || err} - ${viaApi ? 'continuing' : 'falling back'} by scrolling the page instead`);
        }
        yield* scrollEntries(blog, job);
      },
    };
  }

  // A post clicked on the page -> the WHOLE post. The archive and search-results grids show only a post's first
  // picture, so reading the page alone would save just that one; bdsmlr's own post-detail answer has every picture and
  // video in it. Falls back to what the page shows if the API can't be reached.
  async function postFromHost(host, blog) {
    const id = postIdOf(host.shadowRoot || host);
    if (id) {
      try {
        const j = await apiCall('get-post-detail', { post_id: Number(id) }, 2);
        const post = j && j.post && postFromApi(j.post, blog);
        if (post) return post;
      } catch (e) {}
    }
    return postFromElement(host, blog);
  }

  // The older way, kept as a fallback if the API ever stops answering: scroll the page and collect what it shows.
  async function* scrollEntries(blog, job) {
    const seen = new Set();
    // bdsmlr's own infinite scroll is sometimes quick and sometimes genuinely slow to fetch the next batch (tens of
    // seconds, not just one or two) - so "no new post THIS round" must not mean "done". Only truly stop once nothing
    // has happened - no new post AND the page itself hasn't grown - for a good long while.
    const IDLE_LIMIT_MS = 45000;
    let lastProgressAt = Date.now();
    let lastHeight = 0;
    for (let round = 0; round < 3000 && Date.now() - lastProgressAt < IDLE_LIMIT_MS; round++) {
      await job.gate();
      if (document.hidden) {
        // a hidden tab never loads more posts here (see the API comment above) - wait for it, don't count it as idle
        BD.step(`paused - bring this tab back to the front to continue (${seen.size} posts found so far)`);
        await U.sleepLocal(1000);
        lastProgressAt = Date.now();
        continue;
      }
      const hosts = postHosts();
      let fresh = 0;
      for (const host of hosts) {
        let post;
        try {
          post = postFromElement(host, blog);
        } catch (e) {
          continue;
        }
        if (seen.has(post.id)) continue;
        seen.add(post.id);
        fresh++;
        yield { id: post.id, getPost: async () => withGifConversion(post) };
      }
      const container = scrollableAncestor(hosts[0] || document.body);
      const height = container.scrollHeight;
      // the page growing counts as progress too, even with no new resolvable post yet - the site may still be
      // rendering (or still fetching the next page) what that growth already made room for.
      if (fresh || height > lastHeight) lastProgressAt = Date.now();
      lastHeight = height;
      const waitedMs = Date.now() - lastProgressAt;
      BD.step(waitedMs > 5000 ? `waiting for more posts to load (${seen.size} found so far, ${Math.round(waitedMs / 1000)}s with nothing new)...` : `scrolling the blog (${seen.size} posts found)`);
      ensureInfiniteScroll(); // in case it got switched off - otherwise this round's scroll alone is a no-op
      scrollDown(container);
      clickNextIfPresent(); // some view modes only ever offer a pager, never auto-load - this is a no-op elsewhere
      await U.sleepLocal(1100);
    }
  }

  /* ---- a button on every post, not just one that follows the cursor ----
   * The single floating button (core.js) still works here (tested against this exact markup), but on an endless,
   * fast-scrolling feed like this one it's easy to miss that it's following you rather than staying put. So on
   * bdsmlr every loaded picture/video gets its own small button, kept positioned over it as the page scrolls. These
   * are plain fixed-position elements appended to the page (not inside the site's own shadow roots), so the site's
   * own re-renders can never wipe them out, and clicking one downloads only that post, same as the floating button. */
  const BTN = 34;
  const dlIcon = () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const look = { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    for (const [k, v] of Object.entries(look)) svg.setAttribute(k, v);
    path.setAttribute('d', 'M12 3v12m0 0-5-5m5 5 5-5M5 20h14');
    svg.append(path);
    return svg;
  };
  const tracked = new Map(); // media element -> its button
  let overlay = null;
  function overlayRoot() {
    if (overlay && overlay.isConnected) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'bindown-bdsmlr-overlay';
    overlay.dataset.instance = BD.instance;
    overlay.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483000;';
    (document.body || document.documentElement).appendChild(overlay);
    return overlay;
  }
  function makeButton(media) {
    const btn = document.createElement('button');
    btn.title = 'Download this picture/video';
    btn.style.cssText = `all:initial;position:fixed;box-sizing:border-box;width:${BTN}px;height:${BTN}px;border-radius:50%;border:2px solid rgba(255,255,255,.9);background:linear-gradient(135deg,#14b8a6,#0f766e);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,.45);pointer-events:auto;`;
    btn.replaceChildren(dlIcon());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      downloadOne(btn, media);
    });
    return btn;
  }
  // At most this long making GIFs for one click; past it, the post is saved as it is (a video stays a video) rather
  // than leaving the button spinning.
  const CLICK_GIF_LIMIT_MS = 90000;
  function withGifConversionCapped(post, ms) {
    let t;
    const timeout = new Promise((resolve) => (t = setTimeout(() => resolve(post), ms)));
    return Promise.race([withGifConversion(post).catch(() => post), timeout]).finally(() => clearTimeout(t));
  }
  const spinner = () => {
    const el = document.createElement('span');
    el.style.cssText = 'all:initial;display:block;box-sizing:border-box;width:16px;height:16px;border:3px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:bindown-spin .7s linear infinite';
    return el;
  };
  function ensureSpinStyle() {
    if (document.getElementById('bindown-spin-style')) return;
    const s = document.createElement('style');
    s.id = 'bindown-spin-style';
    s.dataset.instance = BD.instance;
    s.textContent = '@keyframes bindown-spin{to{transform:rotate(360deg)}}';
    (document.head || document.documentElement).appendChild(s);
  }
  async function downloadOne(btn, media) {
    if (btn.disabled) return;
    btn.disabled = true;
    ensureSpinStyle();
    btn.replaceChildren(spinner()); // working - not just greyed out
    try {
      if (BD.alive && !BD.alive()) throw new Error(BD.RELOADED_MSG);
      const host = closestDeep(media, isPostHost);
      if (!host) throw new Error('This post is no longer on the page.');
      BD.toast('Getting the post...');
      let post = await postFromHost(host, blogFromLocation(location.hostname, location.pathname));
      if (post.files.some((f) => f.gifCandidate)) BD.toast('Checking whether the clip should be a GIF...');
      post = await withGifConversionCapped(post, CLICK_GIF_LIMIT_MS);
      BD.toast(`Saving ${post.files.length} file${post.files.length === 1 ? '' : 's'}...`);
      if (post.variants) post = await BD.chooseVariant(post);
      const res = await BD.saveFiles(post);
      if (res.canceled || res.stop) throw new Error(res.stop || BD.SAVE_DIALOG_MSG);
      if (res.failed && !res.ok) throw new Error(res.errors[0] || 'Download failed');
      btn.style.background = '#16a34a';
      BD.toast(BD.savedText(res));
    } catch (e) {
      btn.style.background = '#dc2626';
      BD.toast(e.message || String(e), true);
    }
    btn.replaceChildren(dlIcon());
    setTimeout(() => {
      btn.style.background = 'linear-gradient(135deg,#14b8a6,#0f766e)';
      btn.style.opacity = '';
      btn.disabled = false;
    }, 2200);
  }
  // What is actually on screen at (x, y), looking inside open shadow roots (document.elementFromPoint alone stops at
  // the outermost custom element).
  function hitTest(x, y) {
    let hit = document.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }
  // Top-right corner of the part of the picture you can actually see - below anything pinned over it (bdsmlr's sticky
  // header), never clamped above the picture onto the page's own controls. null = not enough of it is visible.
  // (Only the post itself counts as "visible": its own clickable card overlay covers the picture and is fine.)
  function buttonSpot(el, host, r) {
    const left = r.right - BTN - 8;
    const bottom = Math.min(r.bottom, innerHeight) - 8;
    const onPost = (y) => !!closestDeep(hitTest(left + BTN / 2, y), (n) => n === host);
    for (let top = Math.max(r.top, 0) + 8; top + BTN <= bottom; top += 8) {
      if (onPost(top + 3) && onPost(top + BTN - 3)) return { top, left }; // both its top and bottom edge on the picture
    }
    return null;
  }
  // A newer copy of BinDown has taken over this tab (the extension was reloaded or updated while the page stayed open -
  // see claimPage in core.js): stop, and take this copy's buttons with it rather than leave them on screen.
  let syncTimer = 0;
  function teardown() {
    clearInterval(syncTimer);
    removeEventListener('scroll', syncButtons, true);
    removeEventListener('resize', syncButtons);
    for (const btn of tracked.values()) btn.remove();
    tracked.clear();
    if (overlay) overlay.remove();
    overlay = null;
  }

  // Find every loaded picture/video, give each one a button (creating it once), and keep all of them positioned over
  // their picture as the page scrolls - dropping buttons for media that scrolled out of the DOM (virtualized away).
  function syncButtons() {
    if (!BD.isCurrent()) return teardown();
    const live = new Set();
    const hostOf = new Map();
    for (const host of postHosts()) {
      const root = host.shadowRoot || host;
      for (const el of deepQueryAll(root, 'media-renderer')) {
        if (!isBig(el, MIN_MEDIA) || !mediaUrlOf(el)) continue;
        live.add(el);
        hostOf.set(el, host);
        if (!tracked.has(el)) {
          const btn = makeButton(el);
          overlayRoot().appendChild(btn);
          tracked.set(el, btn);
        }
      }
    }
    // our own buttons would answer the "what's on screen here" checks - step out of the way for the length of this
    // (synchronous) pass; nothing is painted in between, so they don't flicker
    const ov = tracked.size ? overlayRoot() : null;
    if (ov) ov.style.display = 'none';
    for (const [el, btn] of tracked) {
      if (!live.has(el) || !el.isConnected) {
        btn.remove();
        tracked.delete(el);
        continue;
      }
      if (btn.parentNode !== ov) ov.appendChild(btn); // the overlay itself was wiped by a page re-render: re-home it
      const r = el.getBoundingClientRect();
      const spot = r.width < 60 || r.height < 60 || r.bottom < 0 || r.top > innerHeight ? null : buttonSpot(el, hostOf.get(el), r);
      if (!spot) {
        btn.style.display = 'none';
        continue;
      }
      btn.style.display = 'flex';
      btn.style.top = spot.top + 'px';
      btn.style.left = Math.max(spot.left, 4) + 'px';
    }
    if (ov) ov.style.display = '';
  }
  let syncStarted = false;
  function startButtonSync() {
    if (syncStarted || typeof document === 'undefined') return;
    syncStarted = true;
    BD.claimPage(); // and clears any buttons an older copy of BinDown left in this tab
    const init = () => {
      syncButtons();
      syncTimer = setInterval(syncButtons, 600); // catches posts the feed lazily swaps in as you scroll
      addEventListener('scroll', syncButtons, true);
      addEventListener('resize', syncButtons);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  const site = {
    platform: 'bdsmlr',
    label: 'bdsmlr',
    fab: { right: '14px', top: '42%' },
    emptyHint: 'Open a blog to download everything. Every picture/video also gets its own small download button.',
    // path = e.composedPath(): every element the cursor is over, shadow boundaries included, deepest first
    detectTarget(path) {
      const media = path.find((el) => el instanceof Element && el.tagName === 'MEDIA-RENDERER' && isBig(el, MIN_MEDIA) && mediaUrlOf(el));
      if (!media) return null;
      // it already has its own button (syncButtons): showing the cursor-following one too stacks a second, slightly
      // offset button on the same picture
      if (tracked.has(media)) return null;
      const host = path.find((el) => el instanceof Element && isPostHost(el)) || closestDeep(media, isPostHost);
      if (!host) return null;
      return { el: media, ref: { el: host } };
    },
    again: async (p) => {
      const j = await apiCall('get-post-detail', { post_id: Number(p.id) }, 2);
      const post = j && j.post && postFromApi(j.post, p.owner);
      if (!post) throw Object.assign(new Error('bdsmlr no longer has this post'), { gone: true });
      return withGifConversion(post);
    },
    resolve: async (ref) => withGifConversionCapped(await postFromHost(ref.el, blogFromLocation(location.hostname, location.pathname)), CLICK_GIF_LIMIT_MS),
    context() {
      const s = location.hostname.replace(/^www\./, '') === 'bdsmlr.com' && searchFromLocation(location.pathname, location.search);
      if (s) {
        return {
          bulk: {
            label: `Download everything found for "${s.q}"`,
            platform: 'bdsmlr',
            owner: 'search-' + U.clean(s.q).slice(0, 60),
            plan: () => searchPlan(s),
            warn: "Every post this search finds, each saved into its own blog's folder (a repost into its original blog's). Posts you already have are skipped. You can switch tabs while it runs; keep this one open.",
          },
        };
      }
      const blog = blogFromLocation(location.hostname, location.pathname);
      if (!blog || /\/post\/\d+/.test(location.pathname)) return {};
      return {
        bulk: {
          label: `Download everything from ${blog}`,
          platform: 'bdsmlr',
          owner: blog,
          plan: () => bulkPlan(blog),
          warn: 'BinDown reads the whole blog straight from bdsmlr (newest first), so you can switch to another tab while it runs. Keep this tab open.',
        },
      };
    },
  };
  site.__test = { blogFromLocation, postIdFromHref, deepQueryAll, closestDeep, ascend, postFromElement, postHosts, mediaOf, mediaUrlOf, isVideoUrl, blogOf, postIdOf, isPostHost, syncButtons, tracked, withGifConversion, scrollableAncestor, ensureInfiniteScroll, clickNextIfPresent, postFromApi, bulkPlan, originOf, postFromHost, entryFor, apiEntries, upgradeToGif, searchFromLocation, searchPlan, withGifConversionCapped };
  BD.register(site);
  startButtonSync();
})(globalThis);
