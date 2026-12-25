/* X / Twitter: photos, videos and GIFs of single posts, and "download all media" for a profile.
 *  - A page-world hook (twitter-hook.js) learns tweets from the data X's own page loads (also what X's server streams
 *    into the page with its HTML), and the HLS playlist X's player loads for each video.
 *  - Single post not in what the page loaded: what the page itself shows - its pictures at full size, its GIFs, and its
 *    videos from the playlist the player loaded (joined in a BinDown tab) - else the public syndication endpoint, which
 *    needs no login, optionally through the free proxies in Settings. Your logged-in X requests are never sent through
 *    a proxy.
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

  // The picture/video id inside a twimg address, the same in X's data and on the page:
  // pbs.twimg.com/media/<key>.jpg (or ?format=), /ext_tw_video_thumb/<id>/..., /amplify_video_thumb/<id>/..., /tweet_video_thumb/<key>.jpg
  const MEDIA_PATH = /^\/(media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\/([^/?#]+)/;
  function mediaKeyOf(url) {
    try {
      const u = new URL(url, 'https://x.com/');
      const m = /(^|\.)twimg\.com$/.test(u.hostname) && u.pathname.match(MEDIA_PATH);
      return m ? m[1] + '/' + m[2].replace(/\.[a-z0-9]+$/i, '') : null;
    } catch (e) {
      return null;
    }
  }

  /* ---- tweets learned from the page ---- */
  const tweets = new Map(); // id -> { id, user, created, media, rtOf }
  const timeline = []; // [{ id, op }] in arrival order
  const rtIds = new Set(); // ids that appeared as somebody's retweet
  const byMedia = new Map(); // media key -> id of the tweet it was posted in (an original, not a retweet wrapper)
  const playlists = new Map(); // media key of a video -> the HLS playlist X's player loaded for it
  // (the page's own record of what it loaded covers anything requested before the hook was running)
  function playlistFor(key) {
    if (!key) return null;
    if (!playlists.has(key)) {
      try {
        for (const e of performance.getEntriesByType('resource')) if (X.playlistKey(e.name) === key) playlists.set(key, e.name);
      } catch (e) {}
    }
    return playlists.get(key) || null;
  }
  function learn(op, list) {
    for (const t of list) {
      const old = tweets.get(t.id);
      tweets.set(t.id, Object.assign({}, old, t, { user: t.user || (old && old.user) || null }));
      if (t.rtOf) rtIds.add(t.rtOf);
      timeline.push({ id: t.id, op: op || '' });
      for (const m of t.media || []) {
        const k = mediaKeyOf(m.url);
        const had = k && byMedia.get(k);
        if (k && (!had || (!t.rtOf && (tweets.get(had) || {}).rtOf))) byMedia.set(k, t.id);
      }
    }
  }

  /* ---- which post a picture/video on the page belongs to ----
   * X rebuilt its page in late 2026: no more data-testid labels or <time> links. What both the old and the new page
   * have: one <article> per post, its pictures/videos served from pbs.twimg.com, and a "/user/status/<id>/photo/<n>"
   * link on each picture (in the new page an overlay beside the <img>, in the old one around it). */
  const STATUS_LINK = /^\/([A-Za-z0-9_]+)\/status\/(\d+)(?:\/(photo|video)\/(\d+))?\/?$/;
  function linkStatus(a) {
    try {
      const m = new URL(a.getAttribute('href'), location.href).pathname.match(STATUS_LINK);
      return m ? { user: m[1], id: m[2], kind: m[3] || null, n: m[4] ? +m[4] : 0 } : null;
    } catch (e) {
      return null;
    }
  }
  // the box a picture/video fills: its highest ancestor no bigger than it (bigger means the surrounding post);
  // boxless wrappers (display: contents, an inline link) are passed through but never become the box
  const tiles = new WeakMap();
  function tileOf(m, stop) {
    if (tiles.has(m)) return tiles.get(m);
    const r = m.getBoundingClientRect();
    let el = m;
    for (let p = m.parentElement; p && p !== stop; p = p.parentElement) {
      const q = p.getBoundingClientRect();
      if (q.width > r.width + 2 || q.height > r.height + 2) break;
      if (q.width >= 60 && q.height >= 60) el = p;
    }
    tiles.set(m, el);
    return el;
  }
  // the photos / videos / GIFs shown in a post, in page order: [{ tile, key, video }]
  function mediaIn(art) {
    const out = [];
    const seen = new Map();
    for (const m of art.querySelectorAll('img, video')) {
      const video = m.tagName === 'VIDEO';
      const key = mediaKeyOf(video ? m.getAttribute('poster') || '' : m.currentSrc || m.getAttribute('src') || '');
      if (!video && !key) continue; // avatars, emoji, link-card images
      const r = m.getBoundingClientRect();
      if (r.width < 60 || r.height < 60) continue;
      const tile = tileOf(m, art);
      // a GIF plays straight from its file; a video only from a blob: address
      const file = video && /^https:\/\/video\.twimg\.com\//.test(m.currentSrc || m.src || '') ? m.currentSrc || m.src : null;
      const had = seen.get(tile); // a video and its poster picture share one box
      if (had) {
        had.video = had.video || video || !/^media\//.test(key || '');
        had.key = had.key || key;
        had.file = had.file || file;
        continue;
      }
      const it = { tile, key, video: video || !/^media\//.test(key), src: video ? null : m.currentSrc || m.getAttribute('src'), file };
      seen.set(tile, it);
      out.push(it);
    }
    return out;
  }
  // -> { id, user } of the post a media box belongs to (a quoted post's own media is that post's, not the quoting one's)
  function postOf(it, art) {
    // 1. the picture's own link
    let s;
    for (const a of [it.tile.closest('a[href*="/status/"]'), it.tile.querySelector('a[href*="/status/"]')]) {
      if (a && (s = linkStatus(a)) && s.kind) return s;
    }
    // 2. X's data says which post this picture/video was posted in (videos have no link of their own on the new page)
    const id = it.key && byMedia.get(it.key);
    if (id) return { id, user: (tweets.get(id) || {}).user || null };
    // 3. the nearest post link around it: a quoted post's, or else the post's own
    for (let p = it.tile.parentElement; p; p = p.parentElement) {
      for (const a of p.querySelectorAll('a[href*="/status/"]')) if ((s = linkStatus(a))) return s;
      if (p === art) break;
    }
    return null;
  }

  // A post's media read off the page itself, for when its data was never seen: pictures at full size, GIFs from their
  // file, videos from the playlist X's player loaded (a video plays only from a blob: address on the new page).
  // -> { tweet, missing } or null; missing: videos with no address yet (not played, so no playlist was loaded)
  const idTime = (id) => {
    try {
      return id.length >= 15 ? Number(BigInt(id) >> 22n) + 1288834974657 : null; // a post id (since late 2010) carries its own time
    } catch (e) {
      return null;
    }
  };
  function fromPage(id) {
    const media = [];
    const keys = new Set();
    let user = null;
    let missing = 0;
    for (const art of document.querySelectorAll('article')) {
      if (!art.querySelector(`a[href*="/status/${id}"]`)) continue;
      for (const it of mediaIn(art)) {
        const s = postOf(it, art);
        if (!s || s.id !== id || (it.key && keys.has(it.key))) continue;
        if (it.key) keys.add(it.key);
        user = user || s.user;
        if (it.video) {
          const poster = it.key ? `https://pbs.twimg.com/${it.key}.jpg` : '';
          const gif = /^tweet_video_thumb\/(.+)$/.exec(it.key || '');
          const file = it.file || (gif ? `https://video.twimg.com/tweet_video/${gif[1]}.mp4` : null);
          const hls = !file && playlistFor(it.key);
          if (file) media.push({ type: gif ? 'animated_gif' : 'video', url: poster, variants: [{ url: file, bitrate: 0 }] });
          else if (hls) media.push({ type: 'video', url: poster, variants: [], hls });
          else missing++;
          continue;
        }
        let fmt = 'jpg';
        try {
          fmt = (new URL(it.src, location.href).searchParams.get('format') || (it.src.match(/\.(jpe?g|png|webp)(\?|$)/i) || [])[1] || 'jpg').toLowerCase();
        } catch (e) {}
        media.push({ type: 'photo', url: `https://pbs.twimg.com/${it.key}.${fmt}`, variants: [] });
      }
    }
    return media.length || missing ? { tweet: { id, user, created: idTime(id), media, rtOf: null }, missing } : null;
  }
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== window || !d || d.__bindown !== 1 || d.site !== 'x') return;
      if (d.t === 'tweets') learn(d.op, d.tweets || []);
      if (d.t === 'playlists') for (const [key, url] of d.list || []) if (X.playlistKey(url) === key) playlists.set(key, url);
    });
    window.postMessage({ __bindown: 2, site: 'x' }, location.origin); // ask the hook to replay what it has already seen
  }

  // tweet -> Post (originals only; photos at full size, videos at the best mp4 quality, the lower ones kept as fallbacks).
  // post.streams: videos known only by their HLS playlist, for the BinDown download tab
  function tweetToPost(t, folder) {
    let prefix = '';
    try {
      const d = t.created ? new Date(t.created) : null;
      if (d && !isNaN(d)) prefix = U.ymd(d) + '_';
    } catch (e) {}
    const user = t.user || 'unknown';
    const files = [];
    const streams = [];
    t.media.forEach((m, i) => {
      const n = t.media.length > 1 ? '_' + (i + 1) : '';
      if (m.type === 'photo') {
        const fmt = ((m.url.match(/\.(jpg|jpeg|png|webp)$/i) || [])[1] || 'jpg').toLowerCase();
        const base = m.url.replace(/\.(jpg|jpeg|png|webp)$/i, '');
        const url = `${base}?format=${fmt}&name=orig`; // the original, not the 680px preview
        if (CDN.test(url)) files.push({ url, name: `${prefix}${user}_${t.id}${n}.${fmt}` });
      } else {
        const [best, ...rest] = m.variants.filter((v) => CDN.test(v.url)).sort((a, b) => b.bitrate - a.bitrate);
        const name = `${prefix}${user}_${t.id}${n}`;
        if (best) files.push(Object.assign({ url: best.url, name: name + '.mp4' }, rest.length ? { fallbacks: rest.map((v) => ({ url: v.url })) } : {}));
        else if (m.hls && /^https:\/\/video\.twimg\.com\//.test(m.hls)) streams.push({ url: m.hls, name });
      }
    });
    return { platform: 'twitter', owner: user, id: t.id, folder: folder || 'twitter/' + user, files, streams };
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
    let notice = '';
    if (!t || !t.media.length) {
      // not in what the page loaded: what the page shows, else X's public embed data
      const page = fromPage(ref.id);
      if (page && page.tweet.media.length && !page.missing) t = page.tweet;
      else {
        try {
          t = await fetchPublicTweet(ref.id);
        } catch (e) {
          // say which service refused: a 403 from X's embed service is not the video file being refused
          const why = `X's page has not loaded this post's details, and X's public embed service could not help either (${e.message})`;
          if (!page) throw new Error(`Could not load this post: ${why}. Refresh the page and try again.`);
          if (!page.tweet.media.length) throw new Error(`Could not read this post's video yet: ${why}. Play the video for a moment (so X loads it), then try again.`);
          t = page.tweet;
          notice = page.missing ? `${page.missing === 1 ? 'one video' : page.missing + ' videos'} could not be read yet - play ${page.missing === 1 ? 'it' : 'them'} for a moment, then try again` : '';
        }
      }
    }
    const post = tweetToPost(t);
    if (!post.files.length && !post.streams.length) throw new Error('No downloadable media in this post.');
    // videos known only by the playlist X's player loaded: their pieces are fetched and joined in a BinDown tab
    const have = (await BD.onDisk(post, post.streams.map((s) => s.name + '.mp4'), true)).names;
    const got = post.streams.filter((s) => (have[s.name + '.mp4'] || {}).have).length;
    post.streams = post.streams.filter((s) => !(have[s.name + '.mp4'] || {}).have);
    if (got && !post.streams.length && !post.files.length) return { handled: true, notice: `Already downloaded - it is in ${post.folder}` };
    for (const s of post.streams) await BD.send({ type: 'bd:grab', job: { kind: 'hls', url: s.url, name: s.name, ext: 'mp4', folder: post.folder, referer: location.href } });
    const streaming = post.streams.length ? `${post.streams.length === 1 ? 'the video is' : 'the videos are'} downloading in the new BinDown tab` : '';
    notice = [streaming, notice].filter(Boolean).join('; ');
    if (!post.files.length) return { handled: true, notice: notice.charAt(0).toUpperCase() + notice.slice(1) };
    if (notice) post.notice = notice;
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
    // 'page': what X's server streamed in with a page opened directly (the profile's first posts); the author checks
    // below keep other profiles' posts out of it
    const opOk = scan === 'media' ? (op) => relaxed || op === 'page' || /^User(Media|VideoTimeline|PhotoTimeline|Photos|Videos|Highlights)/i.test(op) : (op) => relaxed || op === 'page' || op === 'UserTweets';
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
      const art = path.find((el) => el instanceof Element && el.tagName === 'ARTICLE');
      if (!art) return null;
      const items = mediaIn(art);
      if (!items.length) return null;
      // the picture/video under the pointer; on the post's text, its first one
      const on = new Set(path);
      const it = items.find((x) => on.has(x.tile)) || items[0];
      const s = postOf(it, art);
      return s ? { el: it.tile, ref: { id: s.id } } : null;
    },
    resolve,
    again: async (p) => {
      const t = tweets.get(p.id);
      return tweetToPost(t && t.media.length ? t : await fetchPublicTweet(p.id));
    },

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
  site.__test = { tweetToPost, statusFromPath, profileFromPath, synToken, learn, tweets, timeline, publicPlan, resolve, mediaKeyOf, fromPage, idTime, playlists, playlistFor };
  BD.register(site);
})(globalThis);
