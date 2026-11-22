/* X / Twitter: photos, videos and GIFs of single posts, and "download all media" for a profile.
 *  - A page-world hook (twitter-hook.js) learns tweets from the timelines X's own page loads.
 *  - Single post not loaded yet (or withheld on your connection): the public syndication endpoint, which needs no login,
 *    optionally through the free proxies in Settings. Your logged-in X requests are never sent through a proxy.
 *  - Retweets / quote posts share the original's media, and BinDown's media memory saves each picture/video only once. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const U = BD.util;
  const X = g.__BDX;
  const RESERVED = new Set(
    'home explore notifications messages i search settings compose tos privacy login signup jobs hashtag bookmarks lists communities premium verified about intent share account download'.split(' ')
  );
  const CDN = /^https:\/\/(pbs|video)\.twimg\.com\//;

  const statusFromPath = (p) => {
    const m = p && p.match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
    return m ? { user: m[1], id: m[2] } : null;
  };
  const profileFromPath = (p) => {
    const m = p.match(/^\/([A-Za-z0-9_]{1,15})(?:\/(?:media|with_replies|highlights|likes|articles))?\/?$/);
    return m && !RESERVED.has(m[1].toLowerCase()) ? m[1] : null;
  };

  /* ---- tweets learned from the page ---- */
  const tweets = new Map(); // id -> { id, user, created, media, rtOf }
  const timeline = []; // [{ id, op }] in arrival order
  const rtIds = new Set(); // ids that appeared as somebody's retweet
  function learn(op, list) {
    for (const t of list) {
      const old = tweets.get(t.id);
      tweets.set(t.id, Object.assign({}, old, t, { user: t.user || (old && old.user) || null }));
      if (t.rtOf) rtIds.add(t.rtOf);
      timeline.push({ id: t.id, op: op || '' });
    }
  }
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== window || !d || d.__bindown !== 1 || d.site !== 'x') return;
      if (d.t === 'tweets') learn(d.op, d.tweets || []);
    });
    window.postMessage({ __bindown: 2, site: 'x' }, location.origin); // ask the hook to replay what it has already seen
  }

  // tweet -> Post (originals only; photos at full size, videos at the best mp4 quality)
  function tweetToPost(t, folder) {
    let prefix = '';
    try {
      const d = t.created ? new Date(t.created) : null;
      if (d && !isNaN(d)) prefix = U.ymd(d) + '_';
    } catch (e) {}
    const user = t.user || 'unknown';
    const files = [];
    t.media.forEach((m, i) => {
      const n = t.media.length > 1 ? '_' + (i + 1) : '';
      if (m.type === 'photo') {
        const fmt = ((m.url.match(/\.(jpg|jpeg|png|webp)$/i) || [])[1] || 'jpg').toLowerCase();
        const base = m.url.replace(/\.(jpg|jpeg|png|webp)$/i, '');
        const url = `${base}?format=${fmt}&name=orig`; // the original, not the 680px preview
        if (CDN.test(url)) files.push({ url, name: `${prefix}${user}_${t.id}${n}.${fmt}` });
      } else {
        const best = m.variants.slice().sort((a, b) => b.bitrate - a.bitrate)[0];
        if (best && CDN.test(best.url)) files.push({ url: best.url, name: `${prefix}${user}_${t.id}${n}.mp4` });
      }
    });
    return { platform: 'twitter', owner: user, id: t.id, folder: folder || 'twitter/' + user, files };
  }

  // Public syndication endpoint (what embedded tweets use): no login, works for many posts the page didn't load.
  const synToken = (id) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  async function fetchPublicTweet(id) {
    const j = await BD.bgFetchJson(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${synToken(id)}`, null, true);
    const t = X.fromLegacyV1(j);
    if (!t) throw new Error('This post has no photos or videos (or it is protected / deleted).');
    return t;
  }

  async function resolve(ref) {
    let t = tweets.get(ref.id);
    // a retweet wrapper points at the original: save the original's media
    if (t && t.rtOf && tweets.get(t.rtOf)) t = tweets.get(t.rtOf);
    if (!t || !t.media.length) {
      try {
        t = await fetchPublicTweet(ref.id);
      } catch (e) {
        throw new Error(`Could not load this post: ${e.message}`);
      }
    }
    const post = tweetToPost(t);
    if (!post.files.length) throw new Error('No downloadable media in this post.');
    return post;
  }

  /* ---- whole profile ---- */
  async function waitFor(cond, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (cond()) return true;
      await U.sleepLocal(300);
    }
    return cond();
  }
  async function gotoTab(user, scan, job) {
    const want = scan === 'media' ? `/${user}/media` : `/${user}`;
    const here = location.pathname.replace(/\/$/, '').toLowerCase();
    const mark = timeline.length;
    if (here !== want.toLowerCase()) {
      BD.step(scan === 'media' ? 'opening the Media tab' : 'opening the Posts tab');
      const a = [...document.querySelectorAll('a[href]')].find((x) => x.getAttribute('href').replace(/\/$/, '').toLowerCase() === want.toLowerCase());
      if (a) a.click();
      else {
        history.pushState({}, '', want);
        window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
      }
      await job.gate();
      await waitFor(() => timeline.length > mark, 8000); // X may also serve the tab from its own cache without a request
    }
    window.scrollTo(0, 0);
    return 0; // everything captured so far counts; the per-tweet author/retweet filter keeps other profiles out
  }

  async function bulkPlan(user, vals) {
    const scan = vals.scan === 'media' ? 'media' : 'posts';
    const rtMode = vals.retweets === 'skip' ? 'skip' : 'include';
    const me = user.toLowerCase();
    // (rtIds is kept for reference; the author / wrapper checks below are what filter)
    // X names its media-tab query differently over time (UserMedia, UserVideoTimeline, ...), so match loosely
    let relaxed = false; // fallback: if the expected queries produced nothing, take any tweet authored by this user
    const opOk = scan === 'media' ? (op) => relaxed || /^User(Media|VideoTimeline|PhotoTimeline|Photos|Videos|Highlights)/i.test(op) : (op) => relaxed || op === 'UserTweets';
    return {
      title: `@${user} (${scan === 'media' ? 'Media tab' : 'Posts tab'})`,
      platform: 'twitter',
      owner: user,
      recordPlatform: 'twitter',
      folder: 'twitter/' + user,
      total: null,
      async *iterate(job) {
        let idx = await gotoTab(user, scan, job);
        const seen = new Set();
        const viaMe = new Set(); // originals this profile retweeted
        let idle = 0;
        let yielded = 0;
        for (;;) {
          await job.gate();
          let fresh = 0;
          while (idx < timeline.length) {
            const { id, op } = timeline[idx++];
            if (!opOk(op) || seen.has(id)) continue;
            const t = tweets.get(id);
            if (!t) continue;
            const mine = (t.user || '').toLowerCase() === me;
            if (t.rtOf && mine) viaMe.add(t.rtOf); // the retweet wrapper: its original is listed on its own
            if (t.rtOf || !t.media.length) continue;
            // only this profile's own posts, or (Posts tab) what it retweeted - never another profile visited earlier
            const fromMe = mine || !t.user;
            const viaRetweet = scan === 'posts' && viaMe.has(id);
            if (!fromMe && !(viaRetweet && rtMode === 'include')) continue;
            seen.add(id);
            yielded++;
            fresh++;
            yield {
              id,
              getPost: async () => {
                const post = tweetToPost(t, 'twitter/' + user);
                if (!post.files.length) throw new Error('no downloadable media');
                return post;
              },
            };
          }
          window.scrollBy(0, Math.round(innerHeight * 0.9));
          await U.sleep(1300 + U.jitter(0, 700));
          if (fresh === 0) {
            // nothing matched the expected queries: take any tweet by this user instead (X renamed the query?)
            if (!relaxed && !yielded && idle >= 3) {
              relaxed = true;
              idx = 0;
            }
            if (++idle >= 10) break; // nothing new for ~15 seconds: end of the timeline
          } else idle = 0;
        }
      },
    };
  }

  // Latest ~100 public posts without logging in (X's embedded-timeline page), optionally through the free proxies.
  async function publicPlan(user) {
    const url = `https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(user)}?showReplies=false`;
    let html;
    try {
      html = await BD.bgFetchText(url, null, true);
    } catch (e) {
      throw new Error(`Could not reach X's public timeline for @${user}: ${e.message}`);
    }
    const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    let entries = [];
    try {
      entries = JSON.parse(m[1]).props.pageProps.timeline.entries || [];
    } catch (e) {}
    const list = [];
    const seen = new Set();
    for (const en of entries) {
      const t = X.fromLegacyV1(en && en.content && en.content.tweet);
      if (t && !seen.has(t.id)) {
        seen.add(t.id);
        list.push(t);
      }
    }
    if (!list.length) throw new Error(`X returned no public posts with media for @${user} (the account may be protected, empty, or X now requires login for it). Use "Download all media" while logged in instead.`);
    return {
      title: `@${user} (public timeline, ${list.length} posts with media)`,
      platform: 'twitter',
      owner: user,
      recordPlatform: 'twitter',
      folder: 'twitter/' + user,
      total: list.length,
      async *iterate() {
        for (const t of list) yield { id: t.id, getPost: async () => tweetToPost(t, 'twitter/' + user) };
      },
    };
  }

  const site = {
    platform: 'twitter',
    label: 'X (Twitter)',
    // bottom-left is the account switcher, the right column is search/trends and the DM drawer: sit just above the drawer
    fab: { right: '14px', bottom: '84px' },
    emptyHint: 'Open a profile to download all its media, or hover a post with a photo/video and click the round button.',

    detectTarget(path) {
      for (const el of path) {
        if (!(el instanceof Element) || el.tagName !== 'ARTICLE' || el.getAttribute('data-testid') !== 'tweet') continue;
        const link = el.querySelector('a[href*="/status/"] time');
        const a = link && link.closest('a');
        const s = a && statusFromPath(new URL(a.href, location.href).pathname);
        const media = el.querySelector('[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"]');
        if (s && media) return { el: media, ref: { id: s.id } };
      }
      return null;
    },
    resolve,

    context() {
      const ctx = {};
      const s = statusFromPath(location.pathname);
      if (s) ctx.single = { label: 'Download this post’s media', ref: { id: s.id }, hint: 'Photos, videos and GIFs at full quality' };
      const prof = profileFromPath(location.pathname);
      if (prof && !s) {
        ctx.bulks = [
          {
            id: 'x-profile',
            label: `Download all media from @${prof}`,
            hint: 'Scrolls the profile for you and saves every photo, video and GIF. A picture or video that was reposted/retweeted is saved only once.',
            platform: 'twitter',
            owner: prof,
            options: [
              { key: 'scan', type: 'select', label: 'What to scan', options: [{ value: 'posts', label: 'Posts tab: photos, videos, GIFs and retweets (most complete)' }, { value: 'media', label: 'Media tab (X now often shows only videos there)' }], default: 'posts' },
              { key: 'retweets', type: 'select', label: 'Retweets of other people’s posts', options: [{ value: 'include', label: 'Include (each media saved once)' }, { value: 'skip', label: 'Skip' }], default: 'include', showIf: (v) => v.scan === 'posts' },
            ],
            plan: (job, vals) => bulkPlan(prof, vals),
            warn: 'You must be logged in to X. Keep this tab open and visible while it scrolls. X only exposes roughly the latest 3,000 posts of a timeline.',
          },
          {
            id: 'x-public',
            label: `Public timeline of @${prof} (no login needed)`,
            hint: 'The latest ~100 posts with media from X’s public embedded timeline. If X is blocked or geo-restricted for you, it retries through the free proxies (Settings). Nothing from your X session is sent through a proxy.',
            platform: 'twitter',
            owner: prof,
            plan: () => publicPlan(prof),
          },
        ];
      }
      return ctx;
    },
  };
  site.__test = { tweetToPost, statusFromPath, profileFromPath, synToken, learn, tweets, timeline, publicPlan, resolve };
  BD.register(site);
})(globalThis);
