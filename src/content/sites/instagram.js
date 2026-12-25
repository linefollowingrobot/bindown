/* Instagram: posts, reels, carousels, stories, and "download all" for profiles.
 *
 * Instagram's web app now loads everything through GraphQL with rotating query ids and anti-forgery tokens, so we don't
 * call a fixed API. Instead instagram-hook.js (page world) watches the data the page itself loads, and this file:
 *   - looks posts up in that data (falling back to fetching the post page),
 *   - for "Download all", nudges the page to make its first profile-pagination request, then replays that exact
 *     request (same query id, tokens and headers) with each new cursor. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const U = BD.util;
  const X = g.__BDIG;
  const RESERVED = new Set(
    'p reel reels explore stories accounts direct tv about legal developer privacy web challenge emails nametag session oauth api static graphql directory lite topics locations'.split(' ')
  );
  const CDN = /^https:\/\/[^/]+\.(cdninstagram\.com|fbcdn\.net)\//;

  const codeFromPath = (p) => {
    const m = p && p.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/);
    return m ? m[1] : null;
  };
  const storyFromPath = (p) => {
    const m = p && p.match(/^\/stories\/([^/]+)\/(\d+)/);
    return m && m[1] !== 'highlights' ? { username: m[1], storyId: m[2] } : null;
  };
  const profileFromPath = (p) => {
    // with or without trailing slashes: /name, /name/, /name/reels/, /name/tagged
    const m = p.match(/^\/([A-Za-z0-9._]+)\/?(?:(?:reels|tagged|saved)\/?)?$/);
    return m && !RESERVED.has(m[1].toLowerCase()) ? m[1] : null;
  };

  /* ---- data captured from the page ---- */
  const cache = new Map(); // code or pk -> trimmed media item
  const pages = {}; // username(lower) -> { endCursor, hasNext, tpl }
  function remember(it) {
    if (it.code) cache.set(it.code, it);
    if (it.pk) cache.set(String(it.pk), it);
  }
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== window || !d || d.__bindown !== 1) return;
      if (d.t === 'items') for (const it of d.items) remember(it);
      else if (d.t === 'page' && d.page && d.page.username) pages[d.page.username.toLowerCase()] = d.page;
    });
    window.postMessage({ __bindown: 2 }, location.origin); // ask the hook to replay what it has already seen
  }

  // Media item -> Post (only accepts Instagram CDN urls)
  function mediaFromItem(item, ownerOverride) {
    const owner = ownerOverride || (item.user && item.user.username) || 'instagram';
    const prefix = item.taken_at ? U.ymd(new Date(item.taken_at * 1000)) + '_' : '';
    const code = String(item.code || item.pk);
    const best = (arr) => (arr && arr.length ? arr.reduce((a, b) => ((b.width || 0) > (a.width || 0) ? b : a)).url : null);
    const nodes = item.carousel_media && item.carousel_media.length ? item.carousel_media : [item];
    const files = [];
    // carousel-aware names: <date>_<code>_<n>of<total>.<ext>, numbers zero-padded so they sort in order (a mixed photo/video
    // carousel keeps each file's own extension)
    const pad = (n) => String(n).padStart(String(nodes.length).length, '0');
    nodes.forEach((n, i) => {
      const vu = best(n.video_versions);
      const url = vu || best(n.image_versions2 && n.image_versions2.candidates);
      if (!url || !CDN.test(url)) return;
      const idx = nodes.length > 1 ? `_${pad(i + 1)}of${nodes.length}` : '';
      files.push({ url, name: `${prefix}${code}${idx}${U.ext(url, vu ? '.mp4' : '.jpg')}` });
    });
    return { platform: 'instagram', owner, id: code, folder: owner, files };
  }

  const highlightFromPath = (p) => {
    const m = p && p.match(/^\/stories\/highlights\/(\d+)/);
    return m ? m[1] : null;
  };
  const taggedFromPath = (p) => {
    const m = p && p.match(/^\/([A-Za-z0-9._]+)\/tagged\/?$/);
    return m && !RESERVED.has(m[1].toLowerCase()) ? m[1] : null;
  };
  // highlight ids linked on the current page (the profile's highlight tray)
  const highlightIdsOnPage = () => [...new Set([...document.querySelectorAll('a[href*="/stories/highlights/"]')].map((a) => highlightFromPath(new URL(a.href, location.origin).pathname)).filter(Boolean))];

  // Fallback for posts the page hasn't loaded: the public embed page carries the post's data (shortcode_media).
  function embedToItem(sm) {
    if (!sm) return null;
    const mk = (n) => {
      const o = { pk: String(n.id), code: n.shortcode };
      const w = (n.dimensions && n.dimensions.width) || 1;
      if (n.display_url) o.image_versions2 = { candidates: [{ url: n.display_url, width: w }] };
      if (n.video_url) o.video_versions = [{ url: n.video_url, width: w }];
      return o;
    };
    const it = mk(sm);
    it.taken_at = sm.taken_at_timestamp || null;
    if (sm.owner && sm.owner.username) it.user = { username: sm.owner.username };
    const edges = sm.edge_sidecar_to_children && sm.edge_sidecar_to_children.edges;
    if (edges && edges.length) it.carousel_media = edges.map((e) => mk(e.node));
    return it;
  }
  async function loadFromEmbed(code) {
    const res = await BD.fetchRetry(`${location.origin}/p/${code}/embed/captioned/`, { credentials: 'include' });
    const m = (await res.text()).match(/"contextJSON":"((?:[^"\\]|\\.)*)"/);
    if (!m) return null;
    let ctx;
    try {
      ctx = JSON.parse(JSON.parse('"' + m[1] + '"'));
    } catch (e) {
      return null;
    }
    const it = embedToItem(ctx.gql_data && ctx.gql_data.shortcode_media);
    if (it) remember(it);
    return it;
  }

  async function resolve(ref) {
    if (ref.kind === 'story') {
      const it = cache.get(ref.storyId);
      if (!it) throw new Error('This story has not loaded yet - let it play for a second and try again.');
      return mediaFromItem(it, it.user ? it.user.username : ref.username);
    }
    const it = cache.get(ref.code) || (await loadFromEmbed(ref.code));
    if (!it) throw new Error('Could not load this post (private, deleted, or Instagram changed its page).');
    return mediaFromItem(it);
  }

  const site = {
    platform: 'instagram',
    label: 'Instagram',
    // bottom-right holds Instagram's own Messages pill; the right margin at mid-height is empty on profiles and posts
    fab: { right: '14px', top: '42%' },
    emptyHint: 'Open a profile to download everything, or hover a post / reel / story and click the round button.',

    detectTarget(path, e) {
      for (const el of path) {
        if (!(el instanceof Element)) continue;
        if (el.tagName === 'A' && el.querySelector('img,video')) {
          const c = codeFromPath(el.getAttribute('href'));
          // grid tile: Instagram puts its own pin/reel icons top-right, so ours goes top-left
          if (c) return { el, ref: { kind: 'post', code: c }, corner: 'left' };
        }
        if (el.tagName === 'ARTICLE') {
          const a = el.querySelector('a[href*="/p/"],a[href*="/reel/"],a[href*="/tv/"]');
          const c = codeFromPath(a && a.getAttribute('href')) || codeFromPath(location.pathname);
          if (c) return { el, ref: { kind: 'post', code: c } };
        }
      }
      const media = BD.mediaAt(e, 200);
      if (!media) return null;
      const st = storyFromPath(location.pathname);
      if (st) return { el: media, ref: { kind: 'story', ...st } };
      const c = codeFromPath(location.pathname);
      if (c) return { el: media, ref: { kind: 'post', code: c } };
      return null;
    },

    resolve,
    again: (p) => resolve({ kind: 'post', code: p.id }),

    context() {
      const p = location.pathname;
      const ctx = {};
      const st = storyFromPath(p);
      const code = codeFromPath(p);
      if (st) {
        ctx.single = { label: 'Download this story', ref: { kind: 'story', ...st }, hint: 'Saves the story currently shown' };
        ctx.bulks = [
          {
            id: 'ig-stories',
            label: `Download all stories from @${st.username}`,
            hint: 'Every story of this person that the viewer has loaded (they expire after 24 hours).',
            platform: 'instagram',
            owner: st.username,
            plan: () => storyPlan(st.username),
          },
        ];
      } else if (code) ctx.single = { label: 'Download this post', ref: { kind: 'post', code } };
      const hl = highlightFromPath(p);
      const tagged = taggedFromPath(p);
      const prof = profileFromPath(p);
      if (hl) {
        ctx.bulks = [
          { id: 'ig-hl', label: 'Download this highlight', hint: 'Every item of the highlight you have open.', platform: 'instagram', owner: 'highlights', plan: () => highlightPlan([hl]) },
        ];
      } else if (tagged) {
        ctx.bulks = [
          {
            id: 'ig-tagged',
            label: `Download all posts @${tagged} is tagged in`,
            hint: 'Scrolls the Tagged tab and saves each post into a "tagged" folder, named after who posted it.',
            platform: 'instagram',
            owner: tagged + '~tagged',
            plan: () => taggedPlan(tagged),
            warn: 'The page will scroll while BinDown collects the tagged posts.',
          },
        ];
      } else if (prof) {
        ctx.bulks = [
          {
            id: 'ig-posts',
            label: `Download all posts from @${prof}`,
            platform: 'instagram',
            owner: prof,
            plan: () => bulkPlan(prof),
            warn: 'The page will scroll a little at the start while BinDown loads the profile.',
          },
          {
            id: 'ig-highlights',
            label: `Download all highlights of @${prof}`,
            hint: 'Each highlight goes into its own folder: highlights/<title>.',
            platform: 'instagram',
            owner: prof + '~highlights',
            plan: () => highlightPlan(highlightIdsOnPage(), prof),
          },
        ];
      }
      return ctx;
    },
  };

  function postCountFromPage() {
    const t = ((document.querySelector('header') || document.body).innerText || '').slice(0, 600);
    const m = t.match(/([\d.,]+)\s*([KkMm]?)\s+posts?\b/i);
    if (!m) return null;
    let n = parseFloat(m[1].replace(/,/g, ''));
    if (!isFinite(n)) return null;
    const s = m[2].toLowerCase();
    return Math.round(n * (s === 'k' ? 1e3 : s === 'm' ? 1e6 : 1));
  }

  // Replay the page's own profile-pagination request with another cursor.
  async function replay(tpl, after) {
    const p = new URLSearchParams(tpl.body);
    const vars = JSON.parse(p.get('variables') || '{}');
    vars.after = after;
    p.set('variables', JSON.stringify(vars));
    const url = /^https?:/.test(tpl.url) ? tpl.url : location.origin + tpl.url;
    const res = await BD.fetchRetry(url, { method: 'POST', credentials: 'include', headers: tpl.headers, body: p.toString() });
    const text = await res.text();
    for (const line of text.split('\n')) {
      if (line[0] !== '{') continue;
      let j;
      try {
        j = JSON.parse(line);
      } catch (e) {
        continue;
      }
      const conn = X.connection(j);
      if (conn) return { items: X.extract(j), hasNext: !!conn.page_info.has_next_page, endCursor: conn.page_info.end_cursor };
    }
    throw new Error('Instagram sent an unexpected response (you may be rate-limited - try again later).');
  }

  // All stories of a user that the story viewer has already loaded (it loads the whole tray up front).
  async function storyPlan(username) {
    const key = username.toLowerCase();
    const items = () =>
      [...new Set(cache.values())]
        .filter((it) => !it.code && it.pk && it.user && it.user.username.toLowerCase() === key)
        .sort((a, b) => (a.taken_at || 0) - (b.taken_at || 0));
    for (let i = 0; i < 6 && !items().length; i++) await U.sleepLocal(500); // the viewer may still be loading
    const list = items();
    if (!list.length) throw new Error('No stories loaded yet - open the story viewer, let it play for a second, then try again.');
    return {
      title: `@${username} stories (${list.length})`,
      platform: 'instagram',
      owner: username,
      folder: username + '/stories',
      total: list.length,
      async *iterate() {
        for (const it of list) {
          const post = mediaFromItem(it, username);
          post.id = 'story_' + it.pk;
          post.folder = username + '/stories';
          yield { id: post.id, getPost: async () => post };
        }
      },
    };
  }

  // Highlights: ask Instagram for the items of each highlight (the same call its own viewer makes); if that is refused,
  // fall back to whatever highlight items the viewer has already loaded.
  async function highlightPlan(ids, username) {
    if (!ids.length) throw new Error('No highlights found here - open a profile that has highlights (scroll so the circles are visible).');
    const byHl = new Map();
    const take = (it) => {
      if (!it.hl) return;
      remember(it);
      if (!byHl.has(it.hl)) byHl.set(it.hl, new Map());
      byHl.get(it.hl).set(String(it.pk), it);
    };
    let apiErr = null;
    for (let i = 0; i < ids.length; i += 3) {
      const chunk = ids.slice(i, i + 3);
      try {
        const qs = chunk.map((id) => 'reel_ids=' + encodeURIComponent('highlight:' + id)).join('&');
        const res = await BD.fetchRetry(`${location.origin}/api/v1/feed/reels_media/?${qs}`, {
          credentials: 'include',
          headers: { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
        });
        for (const it of X.extract(await res.json())) take(it);
      } catch (e) {
        apiErr = e;
      }
      if (i + 3 < ids.length) await U.sleepLocal(400);
    }
    // anything the viewer itself loaded
    for (const it of cache.values()) if (it.hl && ids.includes(it.hl)) take(it);
    const groups = [...byHl.entries()];
    if (!groups.length) throw new Error('Instagram did not give out the highlight items' + (apiErr ? ` (${apiErr.message || apiErr})` : '') + '. Open the highlight, let it play for a second, then try again.');
    const owner = username || (groups[0][1].values().next().value.user || {}).username || 'instagram';
    const entries = [];
    for (const [hl, m] of groups) {
      const list = [...m.values()].sort((a, b) => (a.taken_at || 0) - (b.taken_at || 0));
      const title = U.clean(list[0].hlTitle || 'highlight').replace(/\s+/g, '_') || 'highlight';
      const folder = `${owner}/highlights/${title}_${hl.slice(-4)}`;
      list.forEach((it, i) => {
        const post = mediaFromItem(it, owner);
        post.id = 'hl_' + it.pk;
        post.owner = owner + '~highlights';
        post.folder = folder;
        post.files.forEach((f) => (f.name = `${String(i + 1).padStart(2, '0')}_${f.name}`)); // keeps the highlight in order
        entries.push({ id: post.id, folder, getPost: async () => post });
      });
    }
    return {
      title: `@${owner} highlights (${entries.length} items in ${groups.length})`,
      platform: 'instagram',
      owner: owner + '~highlights',
      folder: owner + '/highlights',
      total: entries.length,
      async *iterate() {
        for (const e of entries) yield e;
      },
    };
  }

  // Posts @user is tagged in: scroll the Tagged tab, collect the post links, resolve each one.
  async function taggedPlan(username) {
    return {
      title: `@${username} tagged`,
      platform: 'instagram',
      owner: username + '~tagged',
      folder: username + '/tagged',
      total: null,
      async *iterate(job) {
        const seen = new Set();
        let idle = 0;
        for (let round = 0; round < 600 && idle < 6; round++) {
          await job.gate();
          const fresh = [...document.querySelectorAll('a[href*="/p/"],a[href*="/reel/"]')]
            .map((a) => codeFromPath(a.getAttribute('href')))
            .filter((c) => c && !seen.has(c));
          idle = fresh.length ? 0 : idle + 1;
          BD.step(`collecting tagged posts (${seen.size} found so far)`);
          for (const code of [...new Set(fresh)]) {
            seen.add(code);
            yield {
              id: code,
              getPost: async () => {
                const it = cache.get(code) || (await loadFromEmbed(code));
                if (!it) throw new Error('Could not load this tagged post (private or deleted).');
                const post = mediaFromItem(it);
                const poster = post.owner;
                post.owner = username + '~tagged';
                post.folder = username + '/tagged';
                post.files.forEach((f) => (f.name = `${poster}_${f.name}`));
                return post;
              },
            };
          }
          window.scrollBy(0, Math.round(innerHeight * 0.9));
          await U.sleepLocal(1100);
        }
      },
    };
  }

  async function bulkPlan(username) {
    const key = username.toLowerCase();
    return {
      title: `@${username}`,
      platform: 'instagram',
      owner: username,
      folder: username,
      total: postCountFromPage(),
      async *iterate(job) {
        const s = await BD.getSettings();
        const seen = new Set();
        const entry = (it) => {
          const post = mediaFromItem(it, username);
          return { id: post.id, getPost: async () => post };
        };

        // 1. Scroll until the page itself has requested the 2nd page of this profile (gives us the request to replay).
        BD.setNote('Loading the profile...');
        const startY = window.scrollY;
        for (let i = 0; i < 10 && !(pages[key] && pages[key].tpl); i++) {
          await job.gate();
          BD.step(`scrolling to load more posts (${i + 1}/10, ${cache.size} posts seen so far)`);
          window.scrollBy(0, Math.round(innerHeight * 0.9));
          await U.sleepLocal(900);
        }
        BD.step(pages[key] && pages[key].tpl ? 'paging through the profile' : 'only the posts already on screen were found');
        window.scrollTo(0, startY);
        BD.setNote('');

        // 2. Everything the page has already loaded for this profile (newest first).
        const mine = [...new Set(cache.values())]
          .filter((it) => it.code && it.user && it.user.username.toLowerCase() === key)
          .sort((a, b) => (b.taken_at || 0) - (a.taken_at || 0));
        for (const it of mine) {
          if (seen.has(it.code)) continue;
          seen.add(it.code);
          yield entry(it);
        }

        // 3. The rest, page by page.
        const pg = pages[key];
        if (!pg || !pg.tpl || !pg.hasNext) return;
        let cursor = pg.endCursor;
        for (;;) {
          await job.gate();
          await U.sleep(s.pageDelayMs + U.jitter(0, 1200));
          const r = await replay(pg.tpl, cursor);
          for (const it of r.items) {
            if (!it.code || seen.has(it.code)) continue;
            seen.add(it.code);
            yield entry(it);
          }
          if (!r.hasNext || !r.endCursor) break;
          cursor = r.endCursor;
        }
      },
    };
  }

  site.__test = { mediaFromItem, codeFromPath, storyFromPath, profileFromPath, remember, cache, storyPlan, highlightFromPath, taggedFromPath, highlightPlan, taggedPlan };
  BD.register(site);
})(globalThis);
