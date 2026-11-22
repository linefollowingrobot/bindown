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
  const isPostHost = (n) => n.tagName === 'POST-FEED-ITEM';

  // blog name from the address: name.bdsmlr.com, or bdsmlr.com/blog/name, or bdsmlr.com/name
  function blogFromLocation(host, path) {
    const m = /^([a-z0-9-]+)\.bdsmlr\.com$/i.exec(host);
    if (m && !/^(www|cdn|ocdn|static|api|media)$/i.test(m[1])) return m[1];
    const p = /^\/(?:blog\/)?([A-Za-z0-9_.-]+)\/?(?:$|[?#])/.exec(path + '');
    return p && !RESERVED.has(p[1].toLowerCase()) ? p[1] : null;
  }
  const postIdFromHref = (h) => {
    const m = h && /\/post\/(\d+)/.exec(h);
    return m ? m[1] : null;
  };
  // from inside one post's shadow tree: who posted it (<a class="blog-name" href="/blog/name">) and the post id
  // (<a class="card-overlay-link" href="/post/12345">).
  function blogOf(root) {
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
  function urlOf(el) {
    let src;
    if (el.tagName === 'VIDEO') src = el.currentSrc || el.getAttribute('src') || (el.querySelector('source[src]') || {}).getAttribute?.('src');
    else src = el.currentSrc || el.getAttribute('src');
    if (!src || /^(data|blob):/.test(src)) return null;
    try {
      return new URL(src, location.href).href;
    } catch (e) {
      return null;
    }
  }
  const nameOf = (url, fallbackExt) => {
    let base = '';
    try {
      base = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch (e) {}
    const ext = (/\.[A-Za-z0-9]{2,5}$/.exec(base) || [fallbackExt])[0].toLowerCase();
    return { stem: U.clean(base.replace(/\.[A-Za-z0-9]{2,5}$/, '')).slice(0, 50), ext };
  };

  // media inside one post's shadow tree -> [{ url, video }], biggest-first, de-duplicated
  function mediaOf(root) {
    const out = [];
    const seen = new Set();
    for (const el of deepQueryAll(root, 'img,video')) {
      if (!isBig(el, 130)) continue; // skips the small poster-blog avatar icon, which lives in the same shadow tree
      const url = urlOf(el);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({ url, video: el.tagName === 'VIDEO' });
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
    const pad = (n) => String(n).padStart(String(media.length).length, '0');
    const files = media.map((m, i) => {
      const { stem, ext } = nameOf(m.url, m.video ? '.mp4' : '.jpg');
      const idx = media.length > 1 ? `_${pad(i + 1)}of${media.length}` : '';
      return { url: m.url, name: `${id}${idx}_${stem}${ext}`.slice(0, 150) };
    });
    return { platform: 'bdsmlr', owner, id, title: `${owner} ${id}`, folder: 'bdsmlr/' + owner, files };
  }

  // every <post-feed-item> currently in the page (any depth of shadow DOM)
  const postHosts = () => deepQueryAll(document, 'post-feed-item');

  async function bulkPlan(blog) {
    return {
      title: `${blog} (bdsmlr)`,
      platform: 'bdsmlr',
      owner: blog,
      folder: 'bdsmlr/' + blog,
      total: null,
      async *iterate(job) {
        const seen = new Set();
        let idle = 0;
        for (let round = 0; round < 1500 && idle < 8; round++) {
          await job.gate();
          let fresh = 0;
          for (const host of postHosts()) {
            let post;
            try {
              post = postFromElement(host, blog);
            } catch (e) {
              continue;
            }
            if (seen.has(post.id)) continue;
            seen.add(post.id);
            fresh++;
            yield { id: post.id, getPost: async () => post };
          }
          idle = fresh ? 0 : idle + 1;
          BD.step(`scrolling the blog (${seen.size} posts found)`);
          window.scrollBy(0, Math.round(innerHeight * 0.9));
          await U.sleepLocal(1100);
        }
      },
    };
  }

  const site = {
    platform: 'bdsmlr',
    label: 'bdsmlr',
    fab: { right: '14px', top: '42%' },
    emptyHint: 'Open a blog to download everything, or hover a picture / video and click the round button.',
    // path = e.composedPath(): every element the cursor is over, shadow boundaries included, deepest first
    detectTarget(path) {
      const media = path.find((el) => el instanceof Element && (el.tagName === 'IMG' || el.tagName === 'VIDEO') && isBig(el, 120));
      if (!media) return null;
      const host = path.find((el) => el instanceof Element && isPostHost(el)) || closestDeep(media, isPostHost);
      if (!host) return null;
      return { el: media, ref: { el: host } };
    },
    resolve: async (ref) => postFromElement(ref.el, blogFromLocation(location.hostname, location.pathname)),
    context() {
      const blog = blogFromLocation(location.hostname, location.pathname);
      if (!blog || /\/post\/\d+/.test(location.pathname)) return {};
      return {
        bulk: {
          label: `Download everything from ${blog}`,
          platform: 'bdsmlr',
          owner: blog,
          plan: () => bulkPlan(blog),
          warn: 'The page will scroll down by itself while BinDown collects the posts.',
        },
      };
    },
  };
  site.__test = { blogFromLocation, postIdFromHref, deepQueryAll, closestDeep, ascend, postFromElement, postHosts, mediaOf, blogOf, postIdOf, isPostHost };
  BD.register(site);
})(globalThis);
