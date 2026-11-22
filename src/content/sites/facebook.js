/* Facebook (best effort - Facebook has no stable public API and changes its markup often).
 * Single photos/videos are resolved by reading the media page's embedded data using the logged-in session.
 * "Download all" scrolls the profile/page you are on and collects every post (and every standalone photo/video link)
 * as it loads. Stories: current story, or an auto-save mode that saves each story as it plays. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const U = BD.util;
  const RESERVED = new Set(
    'watch reel reels groups marketplace photo photos video videos events pages gaming stories friends login help settings messages notifications bookmarks hashtag share profile.php permalink.php story.php saved memories fundraisers ads policies privacy business public search home.php l.php dialog plugins tr people places lite live flx pg sharer sharer.php recover r.php checkpoint'.split(' ')
  );

  function refFromHref(h) {
    if (!h) return null;
    let u;
    try {
      u = new URL(h, location.href);
    } catch (e) {
      return null;
    }
    if (!/(^|\.)facebook\.com$/.test(u.hostname)) return null;
    const p = u.pathname;
    const q = u.searchParams;
    let m;
    if ((m = p.match(/^\/reel\/(\d+)/))) return { kind: 'video', id: m[1] };
    if ((p === '/watch/' || p === '/watch') && q.get('v')) return { kind: 'video', id: q.get('v') };
    if (p === '/video.php' && q.get('v')) return { kind: 'video', id: q.get('v') };
    if ((m = p.match(/\/videos\/(?:[^/]+\/)?(\d+)/))) return { kind: 'video', id: m[1] };
    if ((p === '/photo/' || p === '/photo' || p === '/photo.php') && q.get('fbid')) return { kind: 'photo', id: q.get('fbid') };
    if ((m = p.match(/\/photos\/[^/]+\/(\d+)/))) return { kind: 'photo', id: m[1] };
    return null;
  }
  const storyFromPath = (p) => {
    const m = p && p.match(/^\/stories\/(\d+)(?:\/([^/?]+))?/);
    return m ? { bucket: m[1], id: m[2] || null } : null;
  };
  // stable key for a post permalink: /posts/pfbid..., /permalink.php?story_fbid=..., /groups/x/posts/N
  function permKey(href) {
    try {
      const u = new URL(href, location.href);
      const sf = u.searchParams.get('story_fbid') || u.searchParams.get('fbid');
      if (sf) return 'post:' + sf;
      const m = u.pathname.match(/\/(?:posts|permalink)\/([^/?]+)/);
      return m ? 'post:' + m[1] : null;
    } catch (e) {
      return null;
    }
  }

  /* ---- media data: learned from what Facebook's own page loads (see facebook-hook.js) ---- */
  const X = g.__BDFB;
  const photos = new Map(); // id -> { uri, w }   (largest seen)
  const videos = new Map(); // id -> { hd, sd }
  const tpl = { photo: null, video: null }; // the page's own request for a photo / video, repeatable for other ids
  let lastVideo = null; // most recent video seen (used for story videos that are streamed as blobs)
  function learnMedia(m) {
    for (const p of m.photos || []) {
      const old = photos.get(p.id);
      if (!old || old.w < p.w) photos.set(p.id, p);
    }
    for (const v of m.videos || []) {
      videos.set(v.id, Object.assign(videos.get(v.id) || {}, v));
      lastVideo = v.id;
    }
  }
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== window || !d || d.__bindown !== 1 || d.site !== 'fb') return;
      if (d.t === 'media') learnMedia(d);
      else if (d.t === 'tpl' && d.tpl) tpl[d.kind] = d.tpl;
    });
    window.postMessage({ __bindown: 2, site: 'fb' }, location.origin); // ask the hook to replay what it has already seen
  }

  // Repeat the page's own photo/video request for another id (same query, tokens and headers).
  let lastReplay = 0;
  async function replay(t, id) {
    const wait = lastReplay + 700 - Date.now(); // be gentle: ~1 request per 0.7s
    lastReplay = Date.now() + Math.max(0, wait);
    if (wait > 0) await U.sleepLocal(wait);
    const body = t.body.split(t.id).join(id);
    const url = /^https?:/.test(t.url) ? t.url : location.origin + t.url;
    const res = await BD.fetchRetry(url, { method: 'POST', credentials: 'include', headers: t.headers, body });
    for (const line of (await res.text()).split('\n')) {
      if (line[0] !== '{') continue;
      try {
        learnMedia(X.extract(JSON.parse(line)));
      } catch (e) {}
    }
  }

  async function resolveVideo(id) {
    let v = videos.get(id);
    if (!(v && (v.hd || v.sd)) && tpl.video) {
      try {
        await replay(tpl.video, id);
      } catch (e) {}
      v = videos.get(id);
    }
    const url = v && (v.hd || v.sd);
    if (!url) throw new Error('Could not get this video. Open any video on this page once so BinDown can learn how Facebook loads them, then try again (private videos cannot be saved).');
    return { owner: null, files: [{ url, name: `fb_video_${id}.mp4` }] };
  }

  async function resolvePhoto(id, domImg) {
    let p = photos.get(id);
    if ((!p || p.w < 1200) && tpl.photo) {
      try {
        await replay(tpl.photo, id); // upgrade a thumbnail to the full-size photo
      } catch (e) {}
      p = photos.get(id);
    }
    let url = p && p.uri;
    if (!url && domImg) url = domImg.currentSrc || domImg.src;
    if (!url) throw new Error('Could not get this photo. Open any photo on this page once so BinDown can learn how Facebook loads photos, then try again.');
    return { owner: null, files: [{ url, name: `fb_photo_${id}${U.ext(url, '.jpg')}` }] };
  }

  function resolveRef(r, domImg) {
    return r.kind === 'video' ? resolveVideo(r.id) : resolvePhoto(r.id, domImg);
  }

  // Bulk jobs need the page's photo / video requests to repeat. If you haven't opened one yet, open the first of each
  // kind in the page (single-page navigation), wait for the page to load it, then go back.
  async function ensureTemplates(job) {
    for (const kind of ['photo', 'video']) {
      if (tpl[kind]) continue;
      const a = [...document.querySelectorAll('a[href]')].find((x) => {
        const r = refFromHref(x.getAttribute('href'));
        return r && r.kind === kind;
      });
      if (!a) continue;
      BD.step(`learning how Facebook loads ${kind}s`);
      const before = location.href;
      a.click();
      for (let i = 0; i < 14 && !tpl[kind]; i++) {
        await job.gate();
        await U.sleepLocal(600);
      }
      if (location.href !== before) {
        history.back();
        await U.sleepLocal(1500);
      }
    }
  }

  /* ---- stories ---- */
  // The story shown right now: the biggest visible <video>/<img> that isn't a profile picture.
  function storyMedia() {
    const els = [...document.querySelectorAll('video, img')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width >= 220 && r.height >= 300 && r.bottom > 0 && r.top < innerHeight && /^(https?|blob):/.test(el.currentSrc || el.src || '');
    });
    els.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height);
    return els[0] || null;
  }
  async function storyPost(media) {
    const st = storyFromPath(location.pathname) || { bucket: 'unknown', id: null };
    const stamp = Date.now();
    const key = st.id || String(stamp);
    const src = media ? media.currentSrc || media.src : '';
    let files = [];
    if (media && /^https?:/.test(src)) {
      files = [{ url: src, name: `fb_story_${key}${U.ext(src, media.tagName === 'VIDEO' ? '.mp4' : '.jpg')}` }];
    } else if (media && /^blob:/.test(src)) {
      // streamed video: use the progressive mp4 address of the video the page loaded most recently
      const v = lastVideo && videos.get(lastVideo);
      const url = v && (v.hd || v.sd);
      if (url) files = [{ url, name: `fb_story_${key}.mp4` }];
    }
    if (!files.length) throw new Error('Could not get this story (video stories are streamed and may not be saveable). Try the auto-save option or a different story.');
    return { platform: 'facebook', owner: 'story_' + st.bucket, id: 'story:' + key, folder: 'stories/' + st.bucket, files };
  }

  function profileSlug() {
    const p = location.pathname;
    if (p.startsWith('/profile.php')) return new URLSearchParams(location.search).get('id');
    const m = p.match(/^\/([^/]+)/);
    return m && !RESERVED.has(m[1].toLowerCase()) ? m[1] : null;
  }
  function ownerFromArticle(el) {
    const a = el.querySelector('h2 a, h3 a, h4 a, strong a');
    return a ? a.textContent.trim() : null;
  }

  // Every photo/video link inside an element.
  function refsIn(el) {
    const seen = new Set();
    const out = [];
    for (const a of el.querySelectorAll('a[href]')) {
      const r = refFromHref(a.getAttribute('href'));
      if (r && !seen.has(r.kind + r.id)) {
        seen.add(r.kind + r.id);
        out.push(r);
      }
    }
    return out;
  }
  const bigImgs = (el) => [...el.querySelectorAll('img[src*="scontent"],img[src*="fbcdn"]')].filter((i) => (i.naturalWidth || 0) >= 300).map((i) => i.currentSrc || i.src);

  // Resolve a collected post (refs + fallback image urls captured while it was on screen).
  async function resolveCollected(c) {
    const files = [];
    let owner = c.owner;
    for (const r of c.refs) {
      try {
        const res = await resolveRef(r);
        files.push(...res.files);
        owner = owner || res.owner;
      } catch (e) {}
    }
    if (!files.length) c.imgs.forEach((url, i) => files.push({ url, name: `fb_img_${String(c.id).replace(/\W+/g, '_')}_${i + 1}${U.ext(url, '.jpg')}` }));
    return files.length ? { owner, files, id: c.id } : null;
  }
  function collectFrom(el) {
    const refs = refsIn(el);
    const imgs = bigImgs(el);
    if (!refs.length && !imgs.length) return null;
    const pl = el.querySelector('a[href*="/posts/"],a[href*="story_fbid="],a[href*="/permalink"]');
    const id = (pl && permKey(pl.getAttribute('href'))) || (refs[0] ? refs[0].kind + ':' + refs[0].id : 'img:' + imgs[0].replace(/\W+/g, '').slice(-24));
    return { id, refs, imgs, owner: ownerFromArticle(el) };
  }

  function toPost(res, fallbackOwner, id) {
    const owner = res.owner || fallbackOwner || profileSlug() || 'facebook';
    return { platform: 'facebook', owner, id: res.id || id, folder: owner, files: res.files };
  }

  // created once: it keeps its on/off state between panel refreshes
  const storySaver = BD.makeAutoSaver({
    label: 'Auto-save every story as it plays',
    hint: 'Turn on, then let the stories play (or tap through them). Each new one is saved in the background.',
    find: storyMedia,
    toPost: storyPost,
  });

  const site = {
    platform: 'facebook',
    label: 'Facebook',
    // right side has the contacts list and chat bubbles: use the bottom-left, below the left menu
    fab: { left: '14px', bottom: '14px' },
    emptyHint: 'Open a profile or page to download everything, or hover a post / photo / video / story and click the round button.',

    detectTarget(path, e) {
      const media = BD.mediaAt(e, 200);
      if (media && storyFromPath(location.pathname)) return { el: media, ref: { kind: 'story' } };
      const urlRef = refFromHref(location.href);
      const inDialog = path.some((el) => el instanceof Element && el.getAttribute && el.getAttribute('role') === 'dialog');
      const articles = path.filter((el) => el instanceof Element && el.getAttribute('role') === 'article');
      const art = articles[articles.length - 1]; // outermost: inner ones are comments
      if (urlRef && media && (inDialog || !art)) return { el: media, ref: { kind: 'url', ref: urlRef, img: media.tagName === 'IMG' ? media : null } };
      if (art && (art.querySelector('img,video') || refsIn(art).length)) return { el: art, ref: { kind: 'dom', el: art } };
      return null;
    },

    async resolve(ref) {
      if (ref.kind === 'story') return storyPost(storyMedia());
      if (ref.kind === 'dom') {
        const c = collectFrom(ref.el);
        const res = c && (await resolveCollected(c));
        if (!res) throw new Error('No photos or videos found in this post.');
        return toPost(res);
      }
      if (ref.kind === 'url') {
        const res = await resolveRef(ref.ref, ref.img);
        return toPost(res, null, ref.ref.kind + ':' + ref.ref.id);
      }
      const res = await resolveRef(ref);
      return toPost(res, null, ref.kind + ':' + ref.id);
    },

    context() {
      const ctx = {};
      const st = storyFromPath(location.pathname);
      if (st) {
        ctx.single = { label: 'Download this story', ref: { kind: 'story' }, hint: 'Saves the story shown right now' };
        ctx.actions = [storySaver];
        return ctx;
      }
      const r = refFromHref(location.href);
      if (r) ctx.single = { label: r.kind === 'video' ? 'Download this video' : 'Download this photo', ref: { kind: 'url', ref: r, img: null } };
      const slug = profileSlug();
      if (slug && !r) {
        ctx.bulks = [
          {
            id: 'fb-all',
            label: `Download all posts from ${slug}`,
            hint: 'Photos and videos of every post, one by one.',
            platform: 'facebook',
            owner: slug,
            plan: () => bulkPlan(slug),
            warn: 'Experimental: scrolls this page to load posts - keep the tab open and visible. Open the Photos or Videos tab of the profile for the most complete media list.',
          },
        ];
      }
      return ctx;
    },
  };

  async function bulkPlan(slug) {
    return {
      title: slug,
      platform: 'facebook',
      owner: slug,
      folder: slug,
      total: null,
      async *iterate(job) {
        const seenPosts = new Set();
        const seenRefs = new Set();
        let idle = 0;
        await ensureTemplates(job);
        window.scrollTo(0, 0);
        const out = (c) => ({
          id: c.id,
          getPost: async () => {
            const res = await resolveCollected(c);
            if (!res) throw new Error('no media found in this post');
            // force the profile slug so the folder and the "already downloaded" record match the plan
            return { platform: 'facebook', owner: slug, id: c.id, folder: slug, files: res.files };
          },
        });
        for (;;) {
          await job.gate();
          let fresh = 0;
          // 1. posts (outermost articles; inner ones are comments). Collected now, while they are still in the page.
          for (const a of document.querySelectorAll('[role="article"]')) {
            if (a.parentElement && a.parentElement.closest('[role="article"]')) continue;
            const c = collectFrom(a);
            if (!c || seenPosts.has(c.id)) continue;
            seenPosts.add(c.id);
            c.refs.forEach((r) => seenRefs.add(r.kind + ':' + r.id));
            fresh++;
            yield out(c);
          }
          // 2. standalone photo/video links not part of a post we already took (Photos / Videos tabs)
          for (const r of refsIn(document.body)) {
            const key = r.kind + ':' + r.id;
            if (seenRefs.has(key) || seenPosts.has(key)) continue;
            seenRefs.add(key);
            fresh++;
            yield out({ id: key, refs: [r], imgs: [], owner: null });
          }
          const before = document.documentElement.scrollHeight;
          window.scrollTo(0, before);
          await U.sleep(2000 + U.jitter(0, 1000));
          if (fresh === 0 && document.documentElement.scrollHeight === before) {
            if (++idle >= 4) break;
          } else idle = 0;
        }
      },
    };
  }

  site.__test = { refFromHref, storyFromPath, permKey, learnMedia, photos, videos, tpl, resolvePhoto, resolveVideo };
  BD.register(site);
})(globalThis);
