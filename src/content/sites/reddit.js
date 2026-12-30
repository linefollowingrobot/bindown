//#full
/* Reddit: images, galleries, GIFs, v.redd.it videos (video + separate audio track), RedGIFs links, and bulk download of
 * whole subreddits / user profiles by sort (hot/new/top/rising/controversial), time range, post count or percentage. */
//#store
//~ /* Reddit: images, galleries, GIFs, v.redd.it videos (video + separate audio track), and bulk download of whole
//~  * subreddits / user profiles by sort (hot/new/top/rising/controversial), time range, post count or percentage. */
//#end
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const U = BD.util;
  const IMG = /\.(jpe?g|png|gif|webp)(\?|$)/i;

  const permalinkOf = (el) => {
    let p = el.getAttribute && (el.getAttribute('permalink') || el.getAttribute('data-permalink'));
    if (!p) {
      const a = el.querySelector && el.querySelector('a[slot="full-post-link"], a[data-click-id="body"], a[href*="/comments/"]');
      p = a && a.getAttribute('href');
    }
    if (!p) return null;
    try {
      return new URL(p, location.origin).pathname;
    } catch (e) {
      return null;
    }
  };
  const permalinkFromUrl = () => {
    const m = location.pathname.match(/^\/r\/[^/]+\/comments\/[^/]+(?:\/[^/]*)?/);
    return m ? m[0].replace(/\/?$/, '/') : null;
  };

//#full
  // Reddit keeps its own video copy of many RedGIFs / external GIF posts on v.redd.it. It is hosted by Reddit (not RedGIFs),
  // so it still works when RedGIFs is geo-blocked - usually a bit lower quality, so it is only the fallback.
  function previewCopy(d, stem) {
    const rv = d.preview && d.preview.reddit_video_preview;
    if (rv && rv.fallback_url) return [{ url: rv.fallback_url.replace(/\?.*$/, ''), name: `${stem}_reddit-copy.mp4` }];
    const mp4 = d.preview && d.preview.images && d.preview.images[0] && d.preview.images[0].variants && d.preview.images[0].variants.mp4;
    if (mp4 && mp4.source && mp4.source.url) {
      const url = U.decodeEntities(mp4.source.url);
      return [{ url, name: `${stem}_reddit-copy.mp4` }];
    }
    return [];
  }

//#end
//#full
  // Reddit post JSON -> { owner(sub), id, files[] } or { redgif: id, fallback: files[] }
//#store
//~   // Reddit post JSON -> { owner(sub), id, files[] }
//#end
  function filesFromData(d) {
    if (d.crosspost_parent_list && d.crosspost_parent_list.length) d = d.crosspost_parent_list[0];
    const sub = d.subreddit || 'reddit';
    const base = { platform: 'reddit', owner: sub, id: d.id, title: d.title ? String(d.title).slice(0, 120) : `r/${sub} post ${d.id}`, folder: 'reddit/' + sub };
    const stem = U.clean(`${d.id}_${(d.title || '').slice(0, 40)}`).replace(/\s+/g, '_');
    const files = [];

    if (d.is_gallery && d.gallery_data && d.media_metadata) {
      d.gallery_data.items.forEach((it, i) => {
        const md = d.media_metadata[it.media_id];
        if (!md || md.status === 'failed' || !md.s) return;
        const url = U.decodeEntities(md.s.gif || md.s.mp4 || md.s.u || '');
        if (!url) return;
        const file = { url, name: `${stem}_${i + 1}${U.ext(url, '.jpg')}` };
        // a GIF: Reddit's MP4 version of it only when the GIF itself can't be had. Clips can start with the same
        // picture, so one is never skipped for looking like another (that check only sees the first frame).
        if (md.s.gif) file.clip = true;
        if (md.s.gif && md.s.mp4) file.fallbacks = [{ url: U.decodeEntities(md.s.mp4), name: `${stem}_${i + 1}.mp4` }];
        files.push(file);
      });
      return { ...base, files };
    }
//#full
    {
      // a RedGIFs post: even when Reddit made its own preview video, prefer the real RedGIFs file (HD/SD) and keep the copy as fallback
      const dest0 = U.decodeEntities(d.url_overridden_by_dest || d.url || '');
      const rg0 = BD.redgifs.idFromUrl(dest0) || BD.redgifs.idFromUrl(JSON.stringify((d.media && d.media.oembed) || ''));
      if (rg0) return { ...base, redgif: rg0, fallback: previewCopy(d, stem) };
    }
//#end
    const rv = (d.media && d.media.reddit_video) || (d.secure_media && d.secure_media.reddit_video) || (d.preview && d.preview.reddit_video_preview);
    if (rv && rv.fallback_url) {
      const v = rv.fallback_url.replace(/\?.*$/, '');
      files.push({ url: v, name: `${stem}.mp4` });
      if (rv.has_audio !== false && /\/DASH_/.test(v)) {
        const b = v.replace(/DASH_[^/]*$/, '');
        // Reddit serves audio as a separate stream; one of these names exists. Merge with ffmpeg if you want a single file.
        files.push({ url: b + 'DASH_AUDIO_128.mp4', name: `${stem}_audio.mp4`, optional: true });
        files.push({ url: b + 'DASH_audio.mp4', name: `${stem}_audio2.mp4`, optional: true });
      }
      return { ...base, files };
    }
    const dest = U.decodeEntities(d.url_overridden_by_dest || d.url || '');
//#full
    const rg = BD.redgifs.idFromUrl(dest) || BD.redgifs.idFromUrl(JSON.stringify((d.media && d.media.oembed) || ''));
    if (rg) return { ...base, redgif: rg };
//#end
    if (/\.gifv(\?|$)/i.test(dest)) {
      files.push({ url: dest.replace(/\.gifv/i, '.mp4'), name: `${stem}.mp4` });
      return { ...base, files };
    }
    if (IMG.test(dest) || /^https?:\/\/(i\.redd\.it|i\.imgur\.com)\//i.test(dest)) {
      files.push({ url: dest, name: `${stem}${U.ext(dest, '.jpg')}` });
      return { ...base, files };
    }
    const prev = d.preview && d.preview.images && d.preview.images[0];
    if (prev && prev.variants && prev.variants.mp4) {
      const url = U.decodeEntities(prev.variants.mp4.source.url);
      files.push({ url, name: `${stem}.mp4` });
      return { ...base, files };
    }
    return { ...base, files };
  }

  async function resolve(ref) {
    const path = ref.permalink.replace(/\/?$/, '/');
    const res = await BD.fetchRetry(`${location.origin}${path}.json?raw_json=1`, { credentials: 'include', headers: { Accept: 'application/json' } });
    const j = await res.json();
    const d = j && j[0] && j[0].data && j[0].data.children && j[0].data.children[0] && j[0].data.children[0].data;
    if (!d) throw new Error('Could not read this post.');
    const r = filesFromData(d);
//#full
    if (r.redgif) {
      try {
        return await BD.redgifs.resolve(r.redgif); // has HD/SD variants: BinDown previews it and lets you choose
      } catch (e) {
        if (r.fallback && r.fallback.length) {
          // still offer it in the player: Reddit's own copy of the video (RedGIFs unreachable)
          const f = r.fallback[0];
          return {
            ...r,
            files: r.fallback,
            title: "Reddit's own copy (RedGIFs could not be reached)",
            variants: [{ key: 'reddit', label: 'Reddit copy', url: f.url, name: f.name }],
            notice: `RedGIFs could not be reached (${e.message}). Saved Reddit's own copy instead (may be lower quality).`,
          };
        }
        throw new Error(`RedGIFs could not be reached (${e.message}) and Reddit has no copy of this video.`);
      }
    }
//#end
    if (!r.files.length) throw new Error('No downloadable media in this post (text or external link).');
    return r;
  }

  /* ---------------------------------------------------------- bulk: listings */
  // "r/pics, u/spez, aww" -> [{kind:'r',name:'pics'},{kind:'u',name:'spez'},{kind:'r',name:'aww'}]
  function parseTargets(text) {
    const out = [];
    const seen = new Set();
    for (let raw of String(text || '').split(/[\s,;]+/)) {
      raw = raw.trim().replace(/^https?:\/\/(www\.|old\.|new\.)?reddit\.com/i, '').replace(/^\/+/, '').replace(/\/+$/, '');
      if (!raw) continue;
      let kind = 'r';
      let name = raw;
      let m;
      if ((m = raw.match(/^(?:u|user)\/([^/]+)/i))) {
        kind = 'u';
        name = m[1];
      } else if ((m = raw.match(/^r\/([^/]+)/i))) name = m[1];
      else name = raw.split('/')[0];
      if (!/^[A-Za-z0-9_-]{2,32}$/.test(name)) continue;
      const k = kind + '/' + name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ kind, name });
    }
    return out;
  }
  // "100" -> {n:100}; "10%" -> {pct:10}; "" / "all" -> {all:true}
  function parseLimit(s) {
    s = String(s == null ? '' : s).trim().toLowerCase();
    if (!s || s === 'all') return { all: true };
    const m = s.match(/^(\d+(?:\.\d+)?)\s*%$/);
    if (m) return { pct: Math.min(100, Math.max(0.1, parseFloat(m[1]))) };
    const n = parseInt(s, 10);
    return n > 0 ? { n } : { all: true };
  }
  function listingUrl(origin, target, sort, t, after) {
    const timed = sort === 'top' || sort === 'controversial';
    let u;
    if (target.kind === 'u') {
      const so = sort === 'rising' ? 'hot' : sort;
      u = `${origin}/user/${target.name}/submitted.json?sort=${so}&limit=100&raw_json=1` + (timed ? `&t=${t}` : '');
    } else u = `${origin}/r/${target.name}/${sort}.json?limit=100&raw_json=1` + (timed ? `&t=${t}` : '');
    return u + (after ? `&after=${encodeURIComponent(after)}` : '');
  }
  async function* listing(target, sort, t, job, delay) {
    let after = '';
    for (let page = 0; page < 12; page++) {
      await job.gate();
      let j;
      try {
        const res = await BD.fetchRetry(listingUrl(location.origin, target, sort, t, after), { credentials: 'include', headers: { Accept: 'application/json' } });
        j = await res.json();
      } catch (e) {
        const who = `${target.kind}/${target.name}`;
        if (e.status === 404) throw new Error(`${who}: not found`);
        if (e.status === 403) throw new Error(`${who}: Reddit refused the request (403). It may be private/banned, or Reddit wants you logged in - sign in to reddit.com in this browser and try again.`);
        if (e.status === 429) throw new Error(`${who}: Reddit is rate-limiting you (429). Wait a few minutes and run again - it resumes where it stopped.`);
        throw new Error(`${who}: ${e.message || e}`);
      }
      const data = j && j.data;
      if (!data || !data.children) throw new Error(`${target.kind}/${target.name}: unexpected response from Reddit`);
      for (const c of data.children) if (c.kind === 't3' && c.data) yield c.data;
      after = data.after;
      if (!after) return;
      await U.sleep(delay + U.jitter(0, 800));
    }
  }

  function pageDefaults() {
    const m = location.pathname.match(/^\/r\/([^/]+)(?:\/(hot|new|top|rising|controversial))?/i);
    const u = location.pathname.match(/^\/(?:u|user)\/([^/]+)/i);
    const t = new URLSearchParams(location.search).get('t');
    return {
      targets: m ? 'r/' + m[1] : u ? 'u/' + u[1] : '',
      sort: m && m[2] ? m[2].toLowerCase() : 'hot',
      t: ['hour', 'day', 'week', 'month', 'year', 'all'].includes(t) ? t : 'week',
    };
  }

  async function bulkPlan(vals) {
    const targets = parseTargets(vals.targets);
    if (!targets.length) throw new Error('Type at least one subreddit (like r/pics) or profile (like u/name).');
    const sort = vals.sort || 'hot';
    const t = vals.t || 'week';
    const L = parseLimit(vals.limit);
    const minScore = Number(vals.minScore) || 0;
    const s = await BD.getSettings();
//#full
    const rgQuality = s.redgifsQuality === 'sd' ? 'sd' : 'hd'; // 'ask' can't prompt 1000 times: use HD
//#end
    const label = targets.length === 1 ? `${targets[0].kind}/${targets[0].name}` : `${targets.length} subreddits / profiles`;
    const timed = sort === 'top' || sort === 'controversial';
//#full
    let rgFails = 0; // circuit breaker: if RedGIFs keeps failing, stop waiting on it for every post
//#end

    const entryFor = (d, target) => {
      const r = filesFromData(d);
//#full
      if (!r.redgif && !r.files.length) return null; // text / link posts: nothing to download
//#store
//~       if (!r.files.length) return null; // text / link posts: nothing to download
//#end
      const key = (target.kind === 'u' ? 'u_' : 'r_') + target.name.toLowerCase();
      const id = `${key}/${d.id}`;
      return {
        id,
//#full
        folder: r.redgif ? '' : target.kind === 'u' ? 'reddit/u_' + target.name : 'reddit/' + (r.owner || 'reddit'),
//#store
//~         folder: target.kind === 'u' ? 'reddit/u_' + target.name : 'reddit/' + (r.owner || 'reddit'),
//#end
        getPost: async () => {
//#full
          let post = r;
          if (r.redgif) {
            const copy = r.fallback && r.fallback.length ? { ...r, files: r.fallback } : null;
            if (rgFails >= 2) {
              if (!copy) throw new Error('RedGIFs is not reachable (skipped)');
              post = copy; // RedGIFs has failed repeatedly: use Reddit's own copy straight away
            } else {
              try {
                post = BD.pickVariant(await BD.redgifs.resolve(r.redgif), rgQuality);
                rgFails = 0;
              } catch (e) {
                rgFails++;
                if (!copy) throw e;
                post = copy;
              }
            }
          }
//#store
//~           const post = r;
//#end
          const sub = r.owner || 'reddit';
          return Object.assign({}, post, {
            folder: target.kind === 'u' ? 'reddit/u_' + target.name : 'reddit/' + sub,
            record: { platform: 'reddit', owner: 'reddit', id },
          });
        },
      };
    };

    return {
      title: `${label} - ${sort}${timed ? ' (' + t + ')' : ''}`,
      platform: 'reddit',
      owner: 'reddit',
      folder: '',
      total: targets.length === 1 && L.n ? L.n : null,
      async *iterate(job) {
        for (const target of targets) {
          BD.step(`reading ${target.kind}/${target.name}`);
          try {
            let list = [];
            if (L.pct) {
              // a percentage needs the whole listing first (Reddit shows at most ~1000 per sort)
              for await (const d of listing(target, sort, t, job, s.pageDelayMs)) list.push(d);
              list = list.slice(0, Math.max(1, Math.ceil((list.length * L.pct) / 100)));
              BD.step(`${target.kind}/${target.name}: top ${L.pct}% = ${list.length} of the listing`);
            }
            let count = 0;
            const source = L.pct ? list : listing(target, sort, t, job, s.pageDelayMs);
            for await (const d of source) {
              if (minScore && (d.score || 0) < minScore) continue;
              const e = entryFor(d, target);
              if (!e) continue;
              yield e;
              if (L.n && ++count >= L.n) break;
            }
          } catch (e) {
            if (e && e.cancelled) throw e;
            job.errors.push(e.message || String(e)); // one bad subreddit shouldn't stop the others
          }
        }
      },
    };
  }

  const SORTS = [
    { value: 'hot', label: 'Hot' },
    { value: 'new', label: 'New' },
    { value: 'top', label: 'Top' },
    { value: 'rising', label: 'Rising' },
    { value: 'controversial', label: 'Controversial' },
  ];
  const TIMES = [
    { value: 'hour', label: 'Past hour' },
    { value: 'day', label: 'Past 24 hours' },
    { value: 'week', label: 'Past week' },
    { value: 'month', label: 'Past month' },
    { value: 'year', label: 'Past year' },
    { value: 'all', label: 'All time' },
  ];

  const site = {
    platform: 'reddit',
    label: 'Reddit',
    // the right side is the sidebar / chat widget: use the bottom-left, below the left menu
    fab: { left: '14px', bottom: '14px' },
    emptyHint: 'Hover a post with an image, video or gallery and click the round button.',
    detectTarget(path) {
      for (const el of path) {
        if (!(el instanceof Element)) continue;
        if (el.tagName === 'SHREDDIT-POST' || el.matches('div.thing[data-permalink]')) {
          const p = permalinkOf(el);
          // the post's top-right corner holds Reddit's "..." menu (save, hide, report): put our button on the media instead,
          // or - for posts without media - a little lower than the header
          const media = el.querySelector && el.querySelector('[slot="post-media-container"]');
//#full
          // videos / GIFs / RedGIFs get a second (preview) button so Download can just download
          const attr = (n) => ((el.getAttribute && (el.getAttribute(n) || '')) || '').toLowerCase();
          const preview = /redgifs/.test(attr('domain') + attr('content-href') + attr('data-domain') + attr('data-url')) || ['video', 'gif'].includes(attr('post-type')) || /redgifs/.test(attr('post-type'));
//#store
//~           // videos / GIFs get a second (preview) button so Download can just download
//~           const attr = (n) => ((el.getAttribute && (el.getAttribute(n) || '')) || '').toLowerCase();
//~           const preview = ['video', 'gif'].includes(attr('post-type'));
//#end
          // old.reddit: the post row spans the whole column, so a right-corner button ends up far from the post. Cap it.
          const oldReddit = el.tagName !== 'SHREDDIT-POST';
          if (p) return { el: media || el, ref: { permalink: p }, dy: media ? 0 : oldReddit ? 4 : 56, preview, maxWidth: oldReddit ? 600 : undefined };
        }
      }
      return null;
    },
    resolve,
    again: (p) => resolve({ permalink: `/comments/${p.id}/` }),
    context() {
      const p = permalinkFromUrl();
      const d = pageDefaults();
      const ctx = {
        bulks: [
          {
            id: 'reddit-bulk',
            label: 'Download subreddits / profiles',
            hint: 'Every image, gallery, GIF and video in the chosen posts. Already-downloaded posts are skipped.',
            platform: 'reddit',
            owner: 'reddit',
            options: [
              { key: 'targets', type: 'textarea', label: 'Subreddits or profiles (one per line or comma-separated)', placeholder: 'r/pics\nr/aww\nu/someone', default: d.targets },
              { key: 'sort', type: 'select', label: 'Sort by', options: SORTS, default: d.sort },
              { key: 't', type: 'select', label: 'Time range', options: TIMES, default: d.t, showIf: (v) => v.sort === 'top' || v.sort === 'controversial' },
              // defaults to "all": the button is labelled "download subreddits/profiles", so clicking it as-is should
              // mean everything (up to what Reddit itself will list), not a quiet 100-post cap the user never asked for
              { key: 'limit', type: 'text', label: 'How many posts', placeholder: '100, or 10%, or all', default: 'all', hint: 'A number (100), a percentage of the listing (10% = the top tenth), or "all" (the default). Reddit lists at most about 1000 posts per sort.' },
              { key: 'minScore', type: 'number', label: 'Minimum score (optional)', placeholder: '0', default: '' },
            ],
            plan: (job, vals) => bulkPlan(vals),
          },
        ],
      };
      if (p) {
        ctx.single = { label: 'Download this post’s media', ref: { permalink: p } };
        ctx.preview = { label: 'Preview the video (choose HD or SD)', ref: { permalink: p } };
      }
      return ctx;
    },
  };
  site.__test = { filesFromData, parseTargets, parseLimit, listingUrl };
  BD.register(site);
})(globalThis);
