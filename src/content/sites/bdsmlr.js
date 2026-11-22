/* bdsmlr.com (a Tumblr-style microblogging site): photos and videos in the posts you see, and "download this whole blog".
 * bdsmlr needs a login to view, so this reads the media straight from the page you are looking at (no private API):
 * every post's pictures/videos are found in the page, and the whole-blog download scrolls the page to load more posts. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const U = BD.util;

  const RESERVED = new Set('login register password logout settings dashboard explore search tag tags blogs followers following inbox messages notifications help about terms privacy dmca contact post posts api'.split(' '));
  const IMG_EXT = /\.(jpe?g|png|webp|gif)(\?|$)/i;
  const VID_EXT = /\.(mp4|webm|mov|m4v)(\?|$)/i;
  const SKIP_AREA = '[class*="avatar" i],[class*="profile-pic" i],[class*="emoji" i],[class*="logo" i],nav,header,footer';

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

  // the biggest address in a srcset
  function bestSrcset(s) {
    let best = null;
    let w = -1;
    for (const part of String(s || '').split(',')) {
      const [u, d] = part.trim().split(/\s+/);
      if (!u) continue;
      const n = parseFloat(d) || 1;
      if (n > w) {
        w = n;
        best = u;
      }
    }
    return best;
  }
  const abs = (u) => {
    try {
      return new URL(u, location.href).href;
    } catch (e) {
      return null;
    }
  };

  // The full-size address of an <img>: a link around it that points to an image, else the biggest candidate it carries.
  function imageUrl(img) {
    const a = img.closest && img.closest('a[href]');
    if (a && IMG_EXT.test(a.getAttribute('href'))) return abs(a.getAttribute('href'));
    const cands = [bestSrcset(img.getAttribute('srcset')), bestSrcset(img.getAttribute('data-srcset')), img.getAttribute('data-full'), img.getAttribute('data-original'), img.getAttribute('data-src'), img.currentSrc, img.getAttribute('src')];
    return abs(cands.find((c) => c && !/^data:/.test(c)));
  }
  function videoUrl(v) {
    const src = v.currentSrc || v.getAttribute('src') || (v.querySelector('source[src]') || { getAttribute: () => null }).getAttribute('src');
    return src && !/^blob:/.test(src) ? abs(src) : null;
  }
  const isBig = (el, min) => {
    const r = el.getBoundingClientRect();
    const nw = el.naturalWidth || el.videoWidth || 0;
    return Math.max(r.width, nw) >= min && (r.width >= 80 || nw >= min);
  };

  // media inside one post element -> [{ url, video }]
  function mediaOf(post) {
    const out = [];
    const seen = new Set();
    for (const el of post.querySelectorAll('img,video')) {
      if (el.closest(SKIP_AREA)) continue;
      if (!isBig(el, 150)) continue;
      const url = el.tagName === 'VIDEO' ? videoUrl(el) : imageUrl(el);
      if (!url || seen.has(url) || !/^https?:/.test(url)) continue;
      seen.add(url);
      out.push({ url, video: el.tagName === 'VIDEO' });
    }
    return out;
  }
  // the element that holds one whole post (the smallest ancestor with an id/data-id, a /post/ link, or <article>)
  function postElement(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      if (n.matches && n.matches('article,[data-post-id],[data-postid],[data-id],[id^="post" i],[class~="post"],[class*="post-" i],[class*="-post" i]') && mediaOf(n).length) return n;
    }
    return null;
  }
  function idOfPost(post, media) {
    const direct = post.getAttribute('data-post-id') || post.getAttribute('data-postid') || post.getAttribute('data-id') || (/^post[-_]?(\d+)$/i.exec(post.id || '') || [])[1];
    if (direct && /^\d+$/.test(direct)) return direct;
    const a = post.querySelector('a[href*="/post/"]');
    const fromLink = a && postIdFromHref(a.getAttribute('href'));
    if (fromLink) return fromLink;
    if (/\/post\/(\d+)/.test(location.pathname)) return /\/post\/(\d+)/.exec(location.pathname)[1];
    return 'm' + (U.mediaKey ? String(U.mediaKey(media[0].url)).replace(/[^A-Za-z0-9]/g, '').slice(-16) : String(media[0].url).slice(-16));
  }
  const nameOf = (url, fallbackExt) => {
    let base = '';
    try {
      base = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch (e) {}
    const ext = (/\.[A-Za-z0-9]{2,5}$/.exec(base) || [fallbackExt])[0].toLowerCase();
    return { stem: U.clean(base.replace(/\.[A-Za-z0-9]{2,5}$/, '')).slice(0, 50), ext };
  };

  // post element -> Post (several files = several pictures in one post, numbered like a carousel)
  function postFromElement(el, blog) {
    const media = mediaOf(el);
    if (!media.length) throw new Error('No picture or video found in this post.');
    const id = idOfPost(el, media);
    const pad = (n) => String(n).padStart(String(media.length).length, '0');
    const files = media.map((m, i) => {
      const { stem, ext } = nameOf(m.url, m.video ? '.mp4' : '.jpg');
      const idx = media.length > 1 ? `_${pad(i + 1)}of${media.length}` : '';
      return { url: m.url, name: `${id}${idx}_${stem}${ext}`.slice(0, 150) };
    });
    return { platform: 'bdsmlr', owner: blog, id, title: `${blog} ${id}`, folder: 'bdsmlr/' + blog, files };
  }

  // every post element currently on the page
  function postElements() {
    const set = new Set();
    for (const el of document.querySelectorAll('img,video')) {
      if (el.closest(SKIP_AREA) || !isBig(el, 150)) continue;
      const p = postElement(el);
      if (p) set.add(p);
    }
    // drop containers that merely wrap several posts
    const all = [...set];
    return all.filter((p) => !all.some((q) => q !== p && p.contains(q)));
  }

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
          for (const el of postElements()) {
            let post;
            try {
              post = postFromElement(el, blog);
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
    detectTarget(path, e) {
      const media = BD.mediaAt(e, 150);
      if (!media || media.closest(SKIP_AREA)) return null;
      const post = postElement(media);
      return post ? { el: media, ref: { el: post } } : null;
    },
    resolve: async (ref) => {
      const blog = blogFromLocation(location.hostname, location.pathname) || 'blog';
      return postFromElement(ref.el, blog);
    },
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
  site.__test = { blogFromLocation, postIdFromHref, bestSrcset, mediaOf, postFromElement, postElements, postElement, idOfPost };
  BD.register(site);
})(globalThis);
