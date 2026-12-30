/* BinDown core: shared helpers, hover button, floating panel, option forms, video preview, bulk-download runner.
 * Site modules (content/sites/*.js) call BinDown.register(site) - see README for the site contract. */
(function (g) {
  'use strict';
  const BD = (g.BinDown = g.BinDown || {});
  if (BD.core) return;
  BD.core = true;
  BD.sites = BD.sites || {};
  const api = g.browser && g.browser.runtime ? g.browser : g.chrome;
  BD.api = api;

  /* One id per copy of BinDown running in this tab. Reloading or updating the extension while a page stays open starts
   * a second copy next to the old one - which doesn't stop: its buttons stay on screen (frozen in Firefox, still
   * running in Chrome, where it even keeps putting them back). The newest copy owns the page: everything BinDown
   * adds is tagged with the copy that made it, anything from another copy is removed the moment it appears, and an
   * older copy that notices it has been replaced takes its own things down and goes quiet. */
  BD.instance = Math.random().toString(36).slice(2);
  BD.isCurrent = () => document.documentElement.dataset.bindown === BD.instance;
  let pageClaimed = false;
  function claimPage() {
    if (pageClaimed) return;
    pageClaimed = true;
    document.documentElement.dataset.bindown = BD.instance;
    const sweep = (nodes) => {
      for (const n of nodes) if (n.nodeType === 1 && /^bindown-/.test(n.id) && n.dataset.instance !== BD.instance) n.remove();
    };
    sweep(document.querySelectorAll('[id^="bindown-"]'));
    // BinDown only ever adds its things directly to <body> (or <html> before there is one): watching just those two
    // stays cheap even on pages that rebuild themselves constantly
    const mo = new MutationObserver((muts) => {
      if (!BD.isCurrent()) return mo.disconnect();
      for (const m of muts) sweep(m.addedNodes);
    });
    mo.observe(document.documentElement, { childList: true });
    const watchBody = () => document.body && mo.observe(document.body, { childList: true });
    if (document.body) watchBody();
    else document.addEventListener('DOMContentLoaded', watchBody);
  }
  BD.claimPage = claimPage;

  /* ---------------------------------------------------------------- utils */
  // Rejects instead of hanging forever if the background script never answers.
  function withTimeout(p, ms, what) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${what} timed out - is the extension's background script running? (Reload the extension and this page.)`)), ms);
      p.then(
        (v) => (clearTimeout(t), resolve(v)),
        (e) => (clearTimeout(t), reject(e))
      );
    });
  }
  // The browser's own wording when this page can't reach BinDown's background - turned into something actionable.
  const LOST_LINK = /could not establish connection|receiving end does not exist|message port closed|message channel closed|extension context invalidated/i;
  function sendOnce(msg) {
//#full
    const long = /^bd:(download|sleep|removeCopies|onDisk|tracked|toGif)$/.test(msg.type);
//#store
//~     const long = /^bd:(download|sleep|removeCopies|onDisk|tracked)$/.test(msg.type);
//#end
    const ms = long ? 10 * 60 * 1000 : /^bd:fetch/.test(msg.type) ? 45000 : 20000; // fetches are tried more than once
    return withTimeout(Promise.resolve(api.runtime.sendMessage(msg)), ms, msg.type).then((r) => {
      if (r && r.error) throw new Error(r.error);
      return r;
    });
  }
  async function send(msg) {
    if (!BD.alive()) throw new Error(BD.RELOADED_MSG);
    try {
      return await sendOnce(msg);
    } catch (e) {
      const text = String((e && e.message) || e);
      if (!LOST_LINK.test(text)) throw e;
      if (!BD.alive()) throw new Error(BD.RELOADED_MSG);
      // the background was asleep / restarting: give it a moment and ask once more (nothing was started yet if it
      // never answered - but a download that lost its answer mid-way may already be saved, so don't repeat those)
      if (msg.type !== 'bd:download' || /could not establish|receiving end/i.test(text)) {
        await new Promise((r) => setTimeout(r, 1500));
        try {
          return await sendOnce(msg);
        } catch (e2) {
          if (!LOST_LINK.test(String((e2 && e2.message) || e2))) throw e2;
        }
      }
      throw new Error("BinDown's background stopped answering (Chrome restarted it, or the extension was reloaded). The file may still have been saved - check your downloads. If this keeps happening, refresh this page.");
    }
  }
  BD.send = send;
  // false once the extension was reloaded/updated while this page stayed open: this copy can no longer save anything
  // (and the browser doesn't put the new copy into pages that were already open)
  BD.alive = () => {
    try {
      return !!(api.runtime && api.runtime.id);
    } catch (e) {
      return false;
    }
  };
  BD.RELOADED_MSG = 'BinDown was updated or reloaded since this page opened - refresh this page (F5) to download from it.';
  BD.step = (t) => {
    if (BD.job) BD.job.step = t;
    render();
  };

  const U = (BD.util = {
    sleepLocal: (ms) => new Promise((r) => setTimeout(r, ms)),
    // Long sleeps go through the background script so hidden-tab timer throttling can't stall bulk jobs.
    sleep(ms) {
      return ms < 800 ? U.sleepLocal(ms) : send({ type: 'bd:sleep', ms }).catch(() => U.sleepLocal(ms));
    },
    jitter: (a, b) => a + Math.random() * (b - a),
    pad: (n) => String(n).padStart(2, '0'),
    ymd(d) {
      return d.getFullYear() + '-' + U.pad(d.getMonth() + 1) + '-' + U.pad(d.getDate());
    },
    ext(url, fallback) {
      try {
        const u = new URL(url);
        if (u.searchParams.get('format') === 'mp4') return '.mp4'; // Reddit: ".../x.gif?format=mp4" is a video, not a GIF
        const m = u.pathname.match(/\.([a-z0-9]{2,4})$/i);
        const e = m && m[1].toLowerCase();
        if (e && ['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4', 'mov', 'webm', 'heic'].includes(e)) return '.' + e;
      } catch (e) {}
      return fallback.startsWith('.') ? fallback : '.' + fallback;
    },
    extFromMime(mime, fallback) {
      const m = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' }[String(mime).split(';')[0]];
      return m || fallback;
    },
    clean(s) {
      return (
        String(s == null ? '' : s)
          .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
          .replace(/[. ]+$/, '')
          .slice(0, 80) || 'unknown'
      );
    },
    key: (s) => U.clean(s).toLowerCase(),
    // Identity of the media behind a file address, so the same picture/video posted or reposted in several posts
    // (Reddit reposts, retweets, repins) is recognised. null = unknown host: never treated as a duplicate.
    mediaKey(url) {
      let u;
      try {
        u = new URL(url);
      } catch (e) {
        return null;
      }
      const h = u.hostname;
      const p = u.pathname;
      let m;
      if (h === 'i.redd.it' || h === 'preview.redd.it') return (m = p.match(/\/([A-Za-z0-9_-]+)\.[A-Za-z0-9]+$/)) ? 'reddit:img:' + m[1].toLowerCase() : null;
      if (h === 'v.redd.it') return (m = p.match(/^\/([A-Za-z0-9]+)\//)) ? 'reddit:vid:' + m[1] : null;
      if (h === 'i.imgur.com') return (m = p.match(/^\/([A-Za-z0-9]+)\./)) ? 'imgur:' + m[1] : null;
      if (h === 'pbs.twimg.com') return (m = p.match(/^\/media\/([A-Za-z0-9_-]+)/)) ? 'x:img:' + m[1] : null;
      if (h === 'video.twimg.com') {
        m = p.match(/\/(?:ext_tw_video|amplify_video)\/(\d+)\//) || p.match(/\/tweet_video\/([A-Za-z0-9_-]+)\./);
        return m ? 'x:vid:' + m[1] : null;
      }
      if (h.endsWith('pinimg.com')) return (m = p.match(/\/([0-9a-f]{20,})\.[A-Za-z0-9]+$/i)) ? 'pin:' + m[1].toLowerCase() : null;
//#full
      // bdsmlr: a reblog shows the SAME uploaded file (served from its shared CDN, not the blog's own subdomain) under the
      // same /uploads/... path regardless of which blog's page it's viewed on - so this is what makes reblogs dedupe.
      if (h.endsWith('.bdsmlr.com') && /^\/uploads\//i.test(p)) return 'bdsmlr:' + p.toLowerCase();
//#end
      return null;
    },
    unescapeJson(s) {
      try {
        return JSON.parse('"' + s + '"');
      } catch (e) {
        return s;
      }
    },
    decodeEntities(s) {
      return String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x2F;/g, '/').replace(/&#39;/g, "'");
    },
  });

  BD.DEFAULT_SETTINGS = {
    rootFolder: 'BinDown',
    fileConcurrency: 3,
    postConcurrency: 2,
    pageDelayMs: 1500,
//#full
    redgifsQuality: 'hd', // quality the Download button saves: 'hd' | 'sd' (the preview button lets you choose each time)
//#end
    dedupeMedia: true, // bulk jobs: save the same picture/video only once even when several posts (reposts, retweets) contain it
    autoRepair: true, // try failed downloads again by itself, in the background
//#full
    removeCopies: true, // delete byte-for-byte copies from a folder when it is used again
//#store
//~     removeCopies: false, // delete byte-for-byte copies from a folder when it is used again
//#end
    dedupeSimilar: true, // bulk jobs: skip look-alike pictures (same photo re-compressed/resized); a better copy is still saved
//#full
    bdsmlrGifify: true, // bdsmlr: re-encode a short, silent "GIF" that bdsmlr saved as an .mp4 back into a real .gif
    useProxy: true, // fallback only: used when a RedGIFs / public X address can't be reached directly
    proxies: ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy/?quest={url}'],
//#end
  };
  BD.getSettings = async function () {
    const { settings = {} } = await withTimeout(Promise.resolve(api.storage.local.get('settings')), 10000, 'reading settings');
    return Object.assign({}, BD.DEFAULT_SETTINGS, settings);
  };
  BD.saveSetting = async function (patch) {
    const { settings = {} } = await api.storage.local.get('settings');
    await api.storage.local.set({ settings: Object.assign({}, settings, patch) });
  };

  // fetch with retry on 429/5xx. Throws Error with .status on a final failure.
  BD.fetchRetry = async function (url, opts, tries) {
    tries = tries || 4;
    for (let a = 1; ; a++) {
      let res;
      try {
        res = await fetch(url, opts);
      } catch (e) {
        if (a >= tries) throw e;
        await U.sleep(2000 * a);
        continue;
      }
      if (res.ok) return res;
      if ((res.status === 429 || res.status >= 500) && a < tries) {
        const wait = res.status === 429 ? 30 * a : 5 * a;
        BD.setNote(`Server said ${res.status} - waiting ${wait}s before retrying...`);
        await U.sleep(wait * 1000);
        BD.setNote('');
        continue;
      }
      const err = new Error('HTTP ' + res.status);
      err.status = res.status;
      throw err;
    }
  };
//#full
  // JSON from another site, fetched by the background script. proxy:true allows the proxy fallback (RedGIFs only).
  BD.bgFetchJson = (url, headers, proxy) => send({ type: 'bd:fetchJson', url, headers, proxy: !!proxy });
  BD.bgFetchText = (url, headers, proxy) => send({ type: 'bd:fetchText', url, headers, proxy: !!proxy });

//#store
//~   // JSON from another site, fetched by the background script.
//~   BD.bgFetchJson = (url, headers) => send({ type: 'bd:fetchJson', url, headers });
//~   BD.bgFetchText = (url, headers) => send({ type: 'bd:fetchText', url, headers });
//#end
//#full
  // Fetch a file as a Blob. Direct first; with proxy:true and the setting on, falls back to the configured free proxies.
//#store
//~   // Fetch a file as a Blob.
//#end
  BD.fetchBlob = async function (url, opts) {
//#full
    const proxy = opts && opts.proxy;
//#end
    // The time limit covers the WHOLE download, not just the server's first answer: a file server that answers and
    // then stalls mid-file would otherwise hang this forever. `ms` is for the answer; after that, any 30 seconds
    // without a single new byte gives up (a big file that keeps arriving is fine, however long it takes).
    const timed = async (u, ms) => {
      const c = new AbortController();
      let t = setTimeout(() => c.abort(), ms);
      try {
        const r = await fetch(u, { credentials: 'omit', signal: c.signal });
        if (!r.ok || !r.body) {
          clearTimeout(t);
          return { ok: r.ok, status: r.status, blob: async () => r.blob() };
        }
        const reader = r.body.getReader();
        const parts = [];
        const idle = () => {
          clearTimeout(t);
          t = setTimeout(() => c.abort(), (opts && opts.idleMs) || 30000);
        };
        idle();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          idle();
        }
        clearTimeout(t);
        const blob = new Blob(parts, { type: r.headers.get('content-type') || '' });
        return { ok: true, status: r.status, blob: async () => blob };
      } catch (e) {
        clearTimeout(t);
        throw e;
      }
    };
    let err;
    // A connection reset or stall is usually transient - retry the direct address a few times, waiting longer and
    // allowing a longer timeout each time, before giving up on it.
    const tries = (opts && opts.tries) || 3;
    for (let a = 1; a <= tries; a++) {
      const ms = 12000 + (a - 1) * 8000; // 12s, 20s, 28s
      try {
        const r = await timed(url, ms);
        if (r.ok) return { blob: await r.blob(), via: null };
        err = new Error('HTTP ' + r.status);
        break; // a real HTTP error status isn't a network hiccup - don't retry it the same way
      } catch (e) {
        err = e && e.name === 'AbortError' ? new Error(`no answer within ${ms / 1000} seconds (blocked or geo-restricted?)`) : e;
        if (a < tries && (e instanceof TypeError || (e && e.name === 'AbortError'))) await U.sleep(2500 * a);
        else break;
      }
    }
//#full
    const s = await BD.getSettings();
    if (!proxy || !s.useProxy || !s.proxies.length) throw err;
    try {
      return await Promise.any(
        s.proxies.map(async (tpl) => {
          const r = await timed(tpl.replace('{url}', encodeURIComponent(url)), 15000);
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const b = await r.blob();
          if (!(b.size > 2000 && !/text|json|html/.test(b.type))) throw new Error('not a video');
          return { blob: b, via: new URL(tpl.replace('{url}', 'x')).hostname };
        })
      );
    } catch (e) {
      throw new Error((err && err.message) || String(err));
    }
//#store
//~     throw err;
//#end
  };

  BD.setNote = function (t) {
    if (BD.job) {
      BD.job.note = t;
      render();
    }
  };

  /* ------------------------------------------------------------ downloading */
  // post.record overrides which "already downloaded" list a post is tracked in: { platform, owner, id }
  function recordFor(post) {
    if (post.record) return { platform: post.record.platform, owner: U.key(post.record.owner), id: String(post.record.id) };
    return post.id && (post.platform === 'instagram' || post.platform === 'facebook') ? { platform: post.platform, owner: U.key(post.owner), id: String(post.id) } : null;
  }
  BD.recordFor = recordFor;

  const SAVE_HINT =
    "Waiting on Chrome... if a 'Save as' window is showing, turn off 'Ask where to save each file before downloading' in chrome://settings/downloads (Firefox: Settings > Files and Applications > 'Always ask you where to save files').";
  const SAVE_DIALOG_MSG =
    "Chrome asked where to save a file, so BinDown stopped. For hands-free downloading, turn off 'Ask where to save each file before downloading' in chrome://settings/downloads (Firefox: Settings > Files and Applications > uncheck 'Always ask you where to save files'). Then run Download all again - it resumes where it stopped.";
  BD.SAVE_DIALOG_MSG = SAVE_DIALOG_MSG;

  const blobToDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('could not read the file made in the page'));
      r.readAsDataURL(blob);
    });
  BD.blobToDataUrl = blobToDataUrl;
  /* On these sites a file's name is made from the site's own post id, so the same name in the same folder is the same
   * picture/video. (Not the names Facebook stories and unnamed pictures get, or names taken from a web page's title.) */
//#full
  const ID_SITES = new Set(['instagram', 'facebook', 'twitter', 'reddit', 'redgifs', 'pinterest', 'bdsmlr']);
//#store
//~   const ID_SITES = new Set(['instagram', 'facebook', 'twitter', 'reddit', 'pinterest']);
//#end
  BD.namedById = (post, f) => ID_SITES.has(post.platform) && !/^fb_(story|img)_/.test((f && f.name) || '');
  // Files of a post may carry a Blob (WhatsApp statuses, for example).
  const saveFilesRaw = async (post) => {
    // Folder mode (Chrome): write straight into the folder you picked - silent, no Save dialogs.
    if (BD.fs && (await BD.fs.active())) {
      try {
        return await BD.fs.save(post);
      } catch (e) {
        if (!e.fallback) throw e; // otherwise fall through to the Downloads folder for this post
      }
    }
    // A Blob goes to the background AS A BLOB (sendMessage can carry one). It must NOT be turned into a blob: URL here:
    // such a URL only resolves inside the page that created it, and chrome.downloads.download() runs in the
    // background - handed a content-script blob: URL, Chrome refuses it with "Access denied". The background turns
    // it into its own blob: URL right before downloading, in its own context, where the download API can read it.
    // (Chrome's messaging can't carry a Blob at all - it arrives as an empty {} - so there it goes as a data: URL.)
    // told apart by the extension's own address: newer Chrome / Edge also have a `browser` object
    let asData = true;
    try {
      asData = !api.runtime.getURL('').startsWith('moz-extension:');
    } catch (e) {}
    const files = await Promise.all(post.files.map(async (f) => {
      if (!f.blob) return f;
      const { name, optional, key, replace, part, redo, was } = f;
      return { name, optional, key, replace, part, redo, was, ...(asData ? { dataUrl: await blobToDataUrl(f.blob) } : { blob: f.blob }) };
    }));
    files.forEach((f, i) => !BD.namedById(post, f) && (files[i] = { ...f, named: false }));
    const t = setTimeout(() => BD.setNote(SAVE_HINT), 8000);
    try {
      const res = await send({ type: 'bd:download', folder: post.folder, files, record: recordFor(post), named: ID_SITES.has(post.platform), post: { platform: post.platform, id: post.id, owner: post.owner } });
//#full
      if (res.failed && !res.canceled && post.proxyFallback) {
        // direct address unreachable (blocked?) -> fetch through a free proxy, then save the bytes ourselves
        try {
          const loaded = [];
          for (const f of post.files) {
            const r = f.blob ? { blob: f.blob } : await BD.fetchBlob(f.url, { proxy: true });
            loaded.push({ name: f.name, blob: r.blob, optional: f.optional, replace: f.replace, redo: f.redo, was: f.was });
          }
          return await BD.saveFiles({ ...post, files: loaded, proxyFallback: false });
        } catch (e) {
          /* keep the original failure */
        }
      }
//#end
      return res;
    } finally {
      clearTimeout(t);
      if (BD.job && BD.job.note === SAVE_HINT) BD.setNote('');
    }
  };

  // Media already saved earlier (any post/run) - plus ones being saved right now by parallel workers.
  const reservedMedia = new Set();
  /* Every save, a single click included, first looks at what is really in the folder and leaves out what is there: a
   * file you deleted can be downloaded again, one you have never is.
   * opts.dedupe (bulk jobs): also skip media saved before into any folder (see U.mediaKey, or file.key). */
  BD.saveFiles = async (post, opts) => {
    await tidy(post.folder, post.platform);
    const all = post.files;
    // (redo: what is there under that name is broken or wrong, and is to be replaced)
    const byId = all.filter((f) => !f.redo && BD.namedById(post, f));
    const look = await BD.onDisk(post, byId.map((f) => f.name), !(opts && opts.dedupe));
    // (when a file's own address was refused, it is there under the name of the address that worked: x.mp4 for x.gif)
    const others = (f) => (f.fallbacks || []).map((x) => x.name).filter((n) => n && n !== f.name);
    const more = byId.filter((f) => !(look.names[f.name] || {}).have).flatMap(others);
    const alt = more.length ? (await BD.onDisk(post, more)).names : {};
    const have = (f) => (look.names[f.name] || {}).have || others(f).some((n) => (alt[n] || {}).have);
    const already = all.filter(have).length;
    if (already && opts && opts.dedupe) await learn(post, all.filter(have));
    let files = all.filter((f) => !have(f)).map((f) => ((look.names[f.name] || {}).replace ? { ...f, replace: true, part: look.names[f.name].part } : f));
    let skipped = 0;
    let imgNames = [];
    let mine = [];
    if (opts && opts.dedupe && files.length) {
      files = files.map((f) => ({ ...f, key: f.key || U.mediaKey(f.url) || undefined }));
      const wanted = files.map((f) => f.key).filter(Boolean);
      const seen = new Set((wanted.length && (await send({ type: 'bd:mediaSeen', keys: wanted }))) || []);
      const fresh = files.filter((f) => !f.key || !(seen.has(f.key) || reservedMedia.has(f.key)));
      skipped = files.length - fresh.length;
      files = fresh;
      mine = files.map((f) => f.key).filter(Boolean);
      mine.forEach((k) => reservedMedia.add(k));
    }
    try {
      // look-alike pictures (same photo re-compressed / resized): skip them, or save the better copy
      if (opts && opts.similar && BD.phash && files.length) {
        const replace = new Map(files.filter((f) => f.replace).map((f) => [f.name, f.part]));
        const sim = await BD.phash.filterFiles(files, (u) => BD.fetchBlob(u));
        skipped += sim.skipped;
        files = sim.files.map((f) => (replace.has(f.name) ? { ...f, replace: true, part: replace.get(f.name) } : f));
        imgNames = files.filter((f) => f.blob).map((f) => f.name);
      }
      if (!files.length) {
        // all of it is here already (or was saved from another post): nothing to download, and the post counts as done
        const rec = recordFor(post);
        if (rec) await send({ type: 'bd:markDone', record: rec }).catch(() => {});
        return { ok: 0, failed: 0, errors: [], dir: look.dir || post.folder, duplicate: true, skippedFiles: skipped, already, copies: look.copies };
      }
      const res = await saveFilesRaw({ ...post, files });
      if (imgNames.length && (res.failed || res.canceled || res.stop)) await send({ type: 'bd:imgForget', names: imgNames }).catch(() => {});
      res.skippedFiles = skipped;
      res.already = (res.already || 0) + already;
      res.copies = look.copies;
      return res;
    } finally {
      mine.forEach((k) => reservedMedia.delete(k));
    }
  };
  // Files found in the folder that this BinDown knows nothing about (another browser saved them): remember which media
  // they are, so the same picture/video in another post - a repost, a re-upload - is recognised too.
//#full
  const REPOST_SITES = new Set(['reddit', 'twitter', 'pinterest', 'bdsmlr']);
//#store
//~   const REPOST_SITES = new Set(['reddit', 'twitter', 'pinterest']);
//#end
  async function learn(post, files) {
    if (!REPOST_SITES.has(post.platform)) return;
    const keys = files.map((f) => f.key || U.mediaKey(f.url)).filter(Boolean);
    if (keys.length) await send({ type: 'bd:mediaMark', keys }).catch(() => {});
    if (!(await viaFolder())) await send({ type: 'bd:learn', folder: post.folder, files: files.filter((f) => f.url).map((f) => ({ url: f.url, name: f.name })) }).catch(() => {});
  }
  // -> { names: { <name>: { have } | { replace } }, copies }. Not being able to look never stops a download.
  BD.onDisk = async (post, names, fresh) => {
    const none = { names: {}, copies: 0 };
    if (!names.length) return none;
    try {
      const r = (await viaFolder()) ? await BD.fs.onDisk(post.folder, names) : await send({ type: 'bd:onDisk', folder: post.folder, names, fresh });
      return r && r.names ? r : none;
    } catch (e) {
      return none;
    }
  };
  // Extra copies left in a folder by earlier runs are deleted the first time the folder is used from this page.
  const tidied = new Map(); // folder -> Promise<how many were removed>
  function tidy(folder, platform) {
    if (!folder) return Promise.resolve(0);
    const k = String(folder).toLowerCase();
    if (!tidied.has(k))
      tidied.set(
        k,
        (async () => {
          try {
            if ((await BD.getSettings()).removeCopies === false) return 0;
            const named = ID_SITES.has(platform) && !/^stories\//.test(k);
            const r = (await viaFolder()) ? await BD.fs.removeCopies(folder) : await send({ type: 'bd:removeCopies', folder, named });
            const n = (r && r.removed) || 0;
            if (n && BD.job) BD.job.stats.removed = (BD.job.stats.removed || 0) + n;
            else if (n) toast(`Deleted ${n} duplicate file${n === 1 ? '' : 's'} from ${folder}`);
            return n;
          } catch (e) {
            return 0;
          }
        })()
      );
    return tidied.get(k);
  }
  BD.tidy = tidy;
  BD.forgetTidied = () => tidied.clear();
  // What to tell after a click: "Saved 2 files to ...", "Already downloaded: ..."
  BD.savedText = (res) => {
    const n = (x, word) => `${x} ${word}${x === 1 ? '' : 's'}`;
    const old = res.copies ? `. This folder has duplicates from before: BinDown's toolbar icon > Check my downloads` : '';
    if (!res.ok && res.already) return `Already downloaded - ${res.already === 1 ? 'it is' : 'all ' + res.already + ' files are'} in ${res.dir}${old}`;
    return `Saved ${n(res.ok, 'file')} to ${res.dir}` + (res.already ? ` (${res.already} already there)` : '') + (res.failed ? ` (${res.failed} failed)` : '') + old;
  };

  /* ---- what's already on disk in a download folder, either way BinDown saves ----
   * Folder mode reads the folder itself. Downloads mode can't see the disk, only the browser's download history
   * (which still lists files deleted since - for "already downloaded", that's exactly right). */
  const viaFolder = async () => !!(BD.fs && (await BD.fs.active()));
  BD.saved = {
    // -> Map(lower-case name -> { name, exists })
    async names(folder) {
      const list = (await viaFolder()) ? await BD.fs.names(folder) : (await send({ type: 'bd:savedNames', folder })) || [];
      const m = new Map();
      for (const x of Array.isArray(list) ? list : []) {
        const k = String(x.name).toLowerCase();
        if (!m.has(k) || x.exists) m.set(k, x); // a later re-download of a deleted file: it exists
      }
      return m;
    },
    async remove(folder, name) {
      return (await viaFolder()) ? BD.fs.remove(folder, name) : send({ type: 'bd:removeSaved', folder, name });
    },
    // null in Downloads mode: an extension can't read a file back from the Downloads folder
    async readText(folder, name) {
      return (await viaFolder()) ? BD.fs.readText(folder, name) : null;
    },
    async writeText(folder, name, text) {
      return (await viaFolder()) ? BD.fs.writeText(folder, name, text) : send({ type: 'bd:writeText', folder, name, text });
    },
  };

  /* ---- the record kept inside each download folder: which posts were downloaded into it ----
   * A plain text file, one post id per line, so deleting a post's files from the folder never brings them back on the
   * next run - and it survives BinDown being reinstalled. Without the file, the ids in the folder's file names count.
   * (Downloads mode can write the file but never read it back; there the ids come from BinDown's own memory and the
   * download history instead.) */
  const LEDGER = 'bindown-downloaded.txt';
  const LEDGER_HEAD = '# BinDown: posts downloaded into this folder, one id per line. Posts listed here are never downloaded again,\n# even if you delete their files. Remove a line to allow that post again.\n';
  BD.LEDGER = LEDGER;
  BD.parseLedger = (text) =>
    String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => l.split(/\s/)[0]);
  function makeLedgers(idFromName) {
    const book = new Map(); // folder (lower case) -> { folder, ids: Set, dirty, loading }
    let flushT = 0;
    const load = (folder, extraIds) => {
      const k = String(folder).toLowerCase();
      if (!book.has(k)) {
        const entry = { folder, ids: new Set(), dirty: false, names: null };
        entry.loading = (async () => {
          try {
            const text = await BD.saved.readText(folder, LEDGER);
            BD.parseLedger(text).forEach((id) => entry.ids.add(id));
          } catch (e) {}
          try {
            entry.names = await BD.saved.names(folder);
            for (const x of entry.names.values()) {
              const id = idFromName(x.name);
              if (id) entry.ids.add(id);
            }
          } catch (e) {
            entry.names = new Map();
          }
          for (const id of (extraIds && (await extraIds())) || []) entry.ids.add(String(id));
        })();
        book.set(k, entry);
      }
      const e = book.get(k);
      return e.loading.then(() => e);
    };
    const flush = async () => {
      clearTimeout(flushT);
      flushT = 0;
      for (const e of book.values()) {
        if (!e.dirty) continue;
        e.dirty = false;
        try {
          await BD.saved.writeText(e.folder, LEDGER, LEDGER_HEAD + [...e.ids].join('\n') + '\n');
        } catch (err) {
          e.dirty = true;
        }
      }
    };
    return {
      load,
      async has(folder, id, extraIds) {
        return (await load(folder, extraIds)).ids.has(String(id));
      },
      async add(folder, id, slow) {
        const e = await load(folder);
        if (e.ids.has(String(id))) return;
        e.ids.add(String(id));
        e.dirty = true;
        // written at most every few seconds (Downloads mode: once a minute - each write there is a download)
        if (!flushT) flushT = setTimeout(flush, slow ? 60000 : 2500);
      },
      flush,
    };
  }
  BD.makeLedgers = makeLedgers;

//#full
  // Posts with several qualities (RedGIFs): pick one without asking.
  const variantFile = (post, v) => ({ url: v.url, name: v.name, key: post.platform === 'redgifs' ? `redgifs:${post.id}:${v.key}` : undefined });
//#store
//~   // Posts with several qualities: pick one without asking.
//~   const variantFile = (post, v) => ({ url: v.url, name: v.name });
//#end
  BD.pickVariant = function (post, quality) {
    const vs = post.variants;
    if (!vs || !vs.length) return post;
    const v = vs.find((x) => x.key === quality) || vs[0];
    post.files = [variantFile(post, v)];
    return post;
  };
//#full
  // ...or ask: honours the saved choice (Settings > RedGIFs quality), otherwise shows the preview dialog.
  // The Download button never opens a dialog: it saves the quality chosen in Settings (HD by default).
  BD.chooseVariant = async function (post) {
    if (!post.variants || !post.variants.length) return post;
    const s = await BD.getSettings();
    return BD.pickVariant(post, s.redgifsQuality === 'sd' ? 'sd' : 'hd');
  };
//#store
//~   BD.chooseVariant = async (post) => BD.pickVariant(post, 'hd');
//#end
  // After the player: apply the quality (and the already-loaded bytes, if there are any) the user picked.
  BD.applyChoice = function (post, choice) {
    const v = post.variants.find((x) => x.key === choice.key) || post.variants[0];
    post.files = [choice.blob ? { ...variantFile(post, v), blob: choice.blob } : variantFile(post, v)];
    return post;
  };

  // "Save every one as it plays" toggle for viewers that auto-advance (Facebook / WhatsApp stories).
  //   find():   the <img>/<video> currently shown, or null
  //   toPost(media): async -> Post for it (or null to skip)
  BD.makeAutoSaver = function ({ label, hint, find, toPost }) {
    let on = false;
    let timer = 0;
    let busy = false;
    const seen = new Set();
    let saved = 0;
    const tick = async () => {
      if (busy) return;
      let media = null;
      try {
        media = find();
      } catch (e) {}
      const key = media && (media.currentSrc || media.src);
      if (!key || seen.has(key)) return;
      seen.add(key);
      busy = true;
      try {
        const post = await toPost(media);
        if (post && post.files.length) {
          const res = await BD.saveFiles(post);
          if (res.canceled || res.stop) throw new Error(res.stop || SAVE_DIALOG_MSG);
          if (res.ok) {
            saved++;
            toast(`Auto-saved #${saved} to ${res.dir}`);
          }
        }
      } catch (e) {
        toast(e.message || String(e), true);
      }
      busy = false;
    };
    return {
      label: () => (on ? `Auto-save: ON (${saved} saved) - click to stop` : label),
      hint,
      run() {
        on = !on;
        clearInterval(timer);
        if (on) {
          saved = 0;
          timer = setInterval(tick, 1200);
          tick();
        }
      },
    };
  };

  /* ------------------------------------------------------------ bulk runner */
  const CANCEL = { cancelled: true };

  async function runBulk(bulk, values) {
    if (BD.job && (BD.job.status === 'running' || BD.job.status === 'starting')) return;
    let ledgers = null;
    const job = (BD.job = {
      title: bulk.label,
      status: 'starting',
      paused: false,
      cancelled: false,
      note: '',
      folder: '',
      known: 0,
      stats: { total: null, seen: 0, done: 0, skipped: 0, failed: 0, files: 0, dupes: 0, gifs: 0, have: 0, removed: 0 },
      errors: [],
    });
    job.gate = async () => {
      while (job.paused && !job.cancelled) await U.sleepLocal(400);
      if (job.cancelled) throw CANCEL;
    };
    openPanel(true);
    render();
    try {
      // Ask for a save folder first - this must happen right inside the click (needs a user gesture).
      if (BD.fs && BD.fs.supported) {
        const r = await BD.fs.ready(true);
        if (r.error) throw new Error(r.error);
      }
      job.where = BD.fs && (await BD.fs.active()) ? BD.fs.name + '/' : 'Downloads/' + (await BD.getSettings()).rootFolder + '/';
      BD.step('reading the page');
      const plan = await bulk.plan(job, values || {});
      job.title = plan.title;
      job.stats.total = plan.total || null;
      job.folder = plan.folder || '';
      job.status = 'running';
      BD.step('checking what is already downloaded');
      const recPlatform = plan.recordPlatform || plan.platform;
      const doneSet = new Set((await send({ type: 'bd:getDone', platform: recPlatform, owner: U.key(plan.owner) })) || []);
      // other owners' "already downloaded" lists (a repost counts as done if its original post was downloaded)
      const doneOf = new Map([[U.key(plan.owner), Promise.resolve(doneSet)]]);
      const doneFor = (owner) => {
        const k = U.key(owner);
        if (!doneOf.has(k)) doneOf.set(k, send({ type: 'bd:getDone', platform: recPlatform, owner: k }).then((a) => new Set(a || []), () => new Set()));
        return doneOf.get(k);
      };
      const slowLedger = !(await viaFolder());
      ledgers = plan.ledger ? makeLedgers(plan.ledger.idFromName) : null;
      if (ledgers) {
        BD.step('reading the download folder');
        await ledgers.load(plan.folder, async () => [...doneSet]);
      }
      // (after the record of the folder was read: the ids in the names of deleted copies still count as downloaded)
      BD.step('looking for duplicates in the download folder');
      await tidyUp(plan.folder, plan.platform);
      job.known = ledgers ? (await ledgers.load(plan.folder)).ids.size : doneSet.size;
      BD.step('loading settings');
      const it = plan.iterate(job);
      const settings = await BD.getSettings();
      const conc = Math.max(1, Math.min(4, settings.postConcurrency));
      const dedupe = settings.dedupeMedia !== false;
      BD.step('collecting posts');

      async function tidyUp(folder, platform) {
        if (!folder) return;
        const entry = ledgers && (await ledgers.load(folder));
        if ((await tidy(folder, platform)) && entry) entry.dirty = true;
      }
      const isDone = async (e) => {
        const id = String(e.id);
        if (doneSet.has(id)) return true;
        if (ledgers && (await ledgers.has(plan.folder, id))) return true;
        const a = e.also; // { owner, id, folder }: the original of a repost
        if (!a) return false;
        if ((await doneFor(a.owner)).has(String(a.id))) return true;
        return !!(ledgers && a.folder && (await ledgers.has(a.folder, a.id, async () => [...(await doneFor(a.owner))])));
      };
      const handle = async (e) => {
        if (e.folder) await tidyUp(e.folder, plan.platform);
        if (await isDone(e)) {
          job.stats.skipped++;
          job.stats.seen++;
//#full
          // downloaded before - but maybe as an .mp4 that should now be a GIF: redo just that file, then drop the mp4
          if (e.upgrade && settings.bdsmlrGifify !== false) {
            try {
              job.stats.gifs = (job.stats.gifs || 0) + ((await e.upgrade()) || 0);
            } catch (err) {
              if (err === CANCEL) throw err;
              job.errors.push(`${e.id}: could not redo as a GIF - ${err.message || err}`);
            }
          }
//#end
          return;
        }
        try {
          const post = await e.getPost();
          if (!post || !post.files.length) throw new Error('no downloadable media found');
          if (!post.record && plan.recordPlatform) post.record = { platform: plan.recordPlatform, owner: plan.owner, id: e.id };
          await tidyUp(post.folder, post.platform);
          const res = await BD.saveFiles(post, { dedupe, similar: dedupe && settings.dedupeSimilar !== false });
          job.stats.files += res.ok;
          job.stats.dupes += res.skippedFiles || 0;
          job.stats.have += res.already || 0;
          job.copies = (job.copies || 0) + (res.copies || 0);
          if (res.duplicate) {
            doneSet.add(String(e.id)); // all of it is in the folder, or was saved from another post (repost / retweet)
            job.stats.seen++;
            return;
          }
          if (res.canceled || res.stop) {
            // a Save dialog was dismissed / folder access lost: stop the whole job instead of looping
            job.fatal = res.stop || SAVE_DIALOG_MSG;
            job.cancelled = true;
            throw CANCEL;
          }
          if (res.failed) {
            job.stats.failed++;
            job.errors.push(`${e.id}: ${res.errors[0] || 'download failed'}`);
          } else {
            job.stats.done++;
            doneSet.add(String(e.id));
            if (e.also) {
              (await doneFor(e.also.owner)).add(String(e.also.id));
              await send({ type: 'bd:markDone', record: { platform: recPlatform, owner: U.key(e.also.owner), id: String(e.also.id) } }).catch(() => {});
            }
            if (ledgers && post.folder) await ledgers.add(post.folder, post.id, slowLedger);
          }
        } catch (err) {
          if (err === CANCEL) throw err;
          job.stats.failed++;
          job.errors.push(`${e.id}: ${err.message}`);
        }
        job.stats.seen++;
      };
      const worker = async () => {
        for (;;) {
          await job.gate();
          const r = await it.next();
          if (r.done) return;
          await handle(r.value);
          render();
        }
      };
      const results = await Promise.allSettled(Array.from({ length: conc }, worker));
      const fatal = results.find((r) => r.status === 'rejected' && r.reason !== CANCEL);
      if (fatal) throw fatal.reason;
      job.status = job.cancelled ? 'cancelled' : 'finished';
      if (it.return) it.return();
    } catch (err) {
      if (err === CANCEL) job.status = 'cancelled';
      else {
        job.status = 'error';
        job.errors.push(err.message || String(err));
        job.fatal = err.message || String(err);
      }
    }
    if (ledgers) await ledgers.flush().catch(() => {});
    job.note = '';
    render();
  }

  /* --------------------------------------------------------------------- UI */
  const CSS = `
:host{all:initial}
*{box-sizing:border-box;font-family:-apple-system,"Segoe UI",Roboto,Inter,Helvetica,Arial,sans-serif}
.hb{position:fixed;z-index:2147483647;width:38px;height:38px;border-radius:50%;border:2px solid rgba(255,255,255,.9);
  background:linear-gradient(135deg,#14b8a6,#0f766e);color:#fff;cursor:pointer;display:none;align-items:center;justify-content:center;
  box-shadow:0 2px 10px rgba(0,0,0,.45);padding:0;transition:transform .12s}
.hb:hover{transform:scale(1.1)}
.hb svg{width:20px;height:20px}
.hb.err{background:#dc2626}.hb.ok{background:#16a34a}
.hb.pb{background:linear-gradient(135deg,#6366f1,#4338ca)}.hb.pb svg{width:18px;height:18px;margin-left:2px}.hb.pb.busy svg{opacity:.4}
.spin{width:18px;height:18px;border:3px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;animation:s .7s linear infinite}
@keyframes s{to{transform:rotate(360deg)}}
.fab{position:fixed;z-index:2147483646;width:44px;height:44px;border-radius:14px;border:0;cursor:pointer;
  background:linear-gradient(135deg,#14b8a6,#0f766e);color:#fff;box-shadow:0 4px 16px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;padding:0;opacity:.82}
.fab:hover,.fab.busy{opacity:1}.fab svg{width:24px;height:24px;flex:none}
.fab.wide{width:auto;padding:0 16px 0 12px;gap:8px;opacity:1;font:600 14px -apple-system,"Segoe UI",Roboto,sans-serif}
.panel{position:fixed;z-index:2147483646;width:340px;max-height:78vh;overflow:auto;background:#111827;color:#f3f4f6;
  border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.55);border:1px solid #1f2937;padding:14px;font-size:13px;line-height:1.4;display:none}
.panel.open{display:block}
.hd{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.hd b{font-size:15px}.hd .site{color:#9ca3af;flex:1}
.x{background:none;border:0;color:#9ca3af;font-size:18px;cursor:pointer;padding:0 4px}
.rng{display:flex;gap:8px;margin-bottom:8px}.rng label{flex:1;color:#9ca3af;font-size:11.5px}
.rec{position:fixed;left:18px;top:18px;z-index:2147483647;background:#111827;color:#f9fafb;padding:10px 14px;border-radius:12px;font-size:13px;border-left:4px solid #dc2626;display:flex;gap:12px;align-items:center}
.rec .act{margin:0;width:auto}
.act:disabled{opacity:.55;cursor:default}
.act{display:block;width:100%;text-align:left;margin:6px 0;padding:10px 12px;border-radius:10px;border:1px solid #374151;background:#1f2937;color:#f9fafb;cursor:pointer;font-size:13px}
.act:hover{background:#273244}.act.primary{background:#0f766e;border-color:#14b8a6}.act.primary:hover{background:#0d9488}
.act small{display:block;color:#a7b0bd;margin-top:2px;font-size:11.5px}
.mut{color:#9ca3af;font-size:12px;margin:6px 0}
.sec{border-top:1px solid #1f2937;margin-top:10px;padding-top:6px}
.lb{display:block;color:#9ca3af;font-size:11.5px;margin:7px 0 2px}
.fld{display:block;width:100%;padding:6px 8px;background:#1f2937;color:#f3f4f6;border:1px solid #374151;border-radius:8px;font-size:12.5px}
textarea.fld{min-height:52px;resize:vertical}
.bar{height:10px;background:#1f2937;border-radius:6px;overflow:hidden;margin:10px 0 6px}
.fill{height:100%;background:linear-gradient(90deg,#14b8a6,#2dd4bf);transition:width .3s}
.ind .fill{width:35%!important;animation:ind 1.2s ease-in-out infinite alternate}
@keyframes ind{from{margin-left:0}to{margin-left:65%}}
.row{display:flex;gap:8px}.row .act{text-align:center;margin:8px 0 0}
.bad{color:#fca5a5}.good{color:#86efac}
.log{margin-top:8px;max-height:90px;overflow:auto;font-size:11px;color:#fca5a5;word-break:break-all}
.toast{position:fixed;right:18px;bottom:72px;z-index:2147483647;background:#111827;color:#f9fafb;padding:10px 14px;border-radius:10px;font-size:13px;
  box-shadow:0 6px 24px rgba(0,0,0,.5);border-left:4px solid #14b8a6;max-width:320px;display:none}
.toast.bad{border-color:#dc2626}.toast.show{display:block}
.jobs{position:fixed;left:18px;bottom:18px;z-index:2147483647;display:flex;flex-direction:column;gap:8px;width:290px;max-width:calc(100vw - 36px)}
.job{background:#111827;color:#f9fafb;padding:10px 14px;border-radius:12px;font-size:12.5px;box-shadow:0 6px 24px rgba(0,0,0,.5);border-left:4px solid #14b8a6}
.job.failed{border-color:#dc2626}.job b{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.job .top{display:flex;align-items:center;gap:6px}.job .bar{height:6px;margin:7px 0 5px}.job .row .act{padding:6px 10px;margin:7px 0 0;font-size:12px}
.modal{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:16px}
.card{background:#111827;color:#f3f4f6;border:1px solid #1f2937;border-radius:16px;padding:16px;width:min(520px,100%);max-height:92vh;overflow:auto;font-size:13px}
.card.wide{padding:0;width:min(560px,100%);overflow:hidden}
.pframe{display:block;width:100%;height:min(86vh,720px);border:0;background:#111827}
.card h3{margin:0 0 10px;font-size:15px}
.card video{width:100%;max-height:52vh;background:#000;border-radius:10px;display:block}
.chips{display:flex;gap:8px;margin:10px 0}
.chip{padding:6px 14px;border-radius:999px;border:1px solid #374151;background:#1f2937;color:#f3f4f6;cursor:pointer;font-size:12.5px}
.chip.on{background:#0f766e;border-color:#14b8a6}
.chk{display:flex;align-items:center;gap:6px;color:#9ca3af;font-size:12px;margin-top:8px}
`;
  // round icons, drawn as elements
  const SVG = 'http://www.w3.org/2000/svg';
  const LINE = { fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  const icon = (d, look) => {
    const el = document.createElementNS(SVG, 'svg');
    const path = document.createElementNS(SVG, 'path');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', ...look })) el.setAttribute(k, v);
    path.setAttribute('d', d);
    el.append(path);
    return el;
  };
  const ICON = () => icon('M12 3v12m0 0-5-5m5 5 5-5M5 20h14', { ...LINE, 'stroke-width': '2.4' });
  const CHECK = () => icon('M5 12.5l4.5 4.5L19 7.5', { ...LINE, 'stroke-width': '3' });
  const CROSS = () => icon('M6 6l12 12M18 6L6 18', { ...LINE, 'stroke-width': '3' });
  const PLAY = () => icon('M8 5.5v13l11-6.5z', { fill: 'currentColor' });

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
    return el;
  }

  let site = null;
  let ui = null;
  let cur = null; // current hover target {el, ref}
  let hideT = 0;
  let panelOpen = false;
  BD.formValues = {};
  // There is ONE floating button (nearly everywhere), repositioned to sit over whichever post you're hovering - it's
  // not a separate button per post. A download/preview is async, so by the time one finishes, the mouse may well be
  // over a DIFFERENT post, and that different post's button must not suddenly show the first one's spinner or
  // result. This tracks each post's own last known status so the button only ever displays the status of the post
  // it is CURRENTLY sitting over, never a stale result bleeding over from whatever post started it.
  const opState = new Map(); // target element -> 'busy' | 'ok' | 'err'

  function buildUI() {
    const host = document.createElement('div');
    host.id = 'bindown-root';
    host.dataset.instance = BD.instance;
    const root = host.attachShadow({ mode: 'open' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch (e) {
      root.append(h('style', {}, CSS));
    }
    const hb = h('button', { class: 'hb', title: 'Download' });
    hb.append(ICON());
    // second round button, only on videos/GIFs: watch it first (sound, HD/SD) instead of downloading right away
    const pb = h('button', { class: 'hb pb', title: 'Preview: watch it and choose HD or SD' });
    pb.append(PLAY());
    const fab = h('button', { class: 'fab', title: 'BinDown' });
    fab.append(ICON());
    const panel = h('div', { class: 'panel' });
    const toast = h('div', { class: 'toast' });
    root.append(hb, pb, fab, panel, toast);
    if (site && site.noFab) fab.style.display = 'none';
    (document.body || document.documentElement).append(host);
    ui = { host, root, hb, pb, fab, panel, toast };

    hb.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (cur) downloadTarget(cur);
    });
    pb.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (cur) previewTarget(cur);
    });
    // The corner button: a per-site default position that stays clear of the site's own controls, draggable anywhere.
    let drag = null;
    let suppressClick = false;
    applyFab();
    fab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = fab.getBoundingClientRect();
      drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
      try { fab.setPointerCapture(e.pointerId); } catch (err) {}
    });
    fab.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      const f = fab.style;
      f.right = f.bottom = '';
      f.left = drag.ox + dx + 'px';
      f.top = drag.oy + dy + 'px';
      clampFab();
      positionPanel();
      hideBtn();
    });
    fab.addEventListener('pointerup', () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      if (moved) {
        suppressClick = true;
        setTimeout(() => (suppressClick = false), 0);
        const r = fab.getBoundingClientRect();
        try { localStorage.setItem('bindown-fab', JSON.stringify({ x: r.left / innerWidth, y: r.top / innerHeight })); } catch (err) {}
      }
    });
    fab.addEventListener('dblclick', () => {
      try { localStorage.removeItem('bindown-fab'); } catch (err) {}
      applyFab();
      positionPanel();
    });
    fab.addEventListener('click', () => {
      if (!suppressClick) openPanel(!panelOpen);
    });
    const onOut = () => scheduleHide();
    const onResize = () => {
      place();
      clampFab();
      positionPanel();
    };
    document.addEventListener('mouseover', onOver, true);
    document.addEventListener('mouseout', onOut, true);
    // sites that watch movement too: media can appear (or finish loading) under an already-inside pointer
    let moved = 0;
    const onMove = (e) => {
      if (Date.now() - moved < 120) return;
      moved = Date.now();
      onOver(e);
    };
    if (site && site.trackMove) window.addEventListener('mousemove', onMove, true);
    addEventListener('scroll', place, true);
    addEventListener('resize', onResize);
    let lastHref = location.href;
    updateFab();
    const tick = setInterval(() => {
      if (!BD.isCurrent()) {
        // a newer copy of BinDown has taken over this tab (see claimPage): take everything of ours down and go quiet
        clearInterval(tick);
        clearTimeout(hideT);
        document.removeEventListener('mouseover', onOver, true);
        document.removeEventListener('mouseout', onOut, true);
        window.removeEventListener('mousemove', onMove, true);
        removeEventListener('scroll', place, true);
        removeEventListener('resize', onResize);
        host.remove();
        ui = null;
        return;
      }
      if (location.href !== lastHref) {
        lastHref = location.href;
        hideBtn();
        if (panelOpen) render();
      }
      updateFab();
      if (!host.isConnected) (document.body || document.documentElement).append(host);
    }, 1000);
  }

  // Where the button sits: your dragged position if you moved it, else the site's default (site.fab), else bottom-right.
  function applyFab() {
    if (!ui) return;
    const f = ui.fab.style;
    f.left = f.right = f.top = f.bottom = '';
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem('bindown-fab') || 'null');
    } catch (e) {}
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      f.left = Math.round(saved.x * innerWidth) + 'px';
      f.top = Math.round(saved.y * innerHeight) + 'px';
      clampFab();
    } else {
      const pos = (site && site.fab) || { right: '18px', bottom: '18px' };
      for (const k of Object.keys(pos)) f[k] = pos[k];
    }
  }
  // keep a dragged button fully on screen (also after a label change widens it)
  function clampFab() {
    if (!ui || !ui.fab.style.left) return;
    const r = ui.fab.getBoundingClientRect();
    const f = ui.fab.style;
    f.left = Math.min(Math.max(r.left, 6), Math.max(6, innerWidth - r.width - 6)) + 'px';
    f.top = Math.min(Math.max(r.top, 6), Math.max(6, innerHeight - r.height - 6)) + 'px';
  }
  // the panel opens next to the button, on the side with room
  function positionPanel() {
    if (!ui || !panelOpen) return;
    const r = ui.fab.getBoundingClientRect();
    const p = ui.panel.style;
    p.left = p.right = p.top = p.bottom = '';
    if (r.top < innerHeight / 2) {
      p.top = Math.round(r.bottom + 10) + 'px';
      p.maxHeight = Math.max(220, innerHeight - r.bottom - 26) + 'px';
    } else {
      p.bottom = Math.round(innerHeight - r.top + 10) + 'px';
      p.maxHeight = Math.max(220, r.top - 26) + 'px';
    }
    if (r.left + r.width / 2 < innerWidth / 2) p.left = Math.max(8, Math.round(r.left)) + 'px';
    else p.right = Math.max(8, Math.round(innerWidth - r.right)) + 'px';
  }

  const bulksOf = (ctx) => ctx.bulks || (ctx.bulk ? [ctx.bulk] : []);

  // The corner button says what it will do on this page ("Download all" on a profile).
  function updateFab() {
    if (!ui || !site) return;
    let ctx = {};
    try {
      ctx = site.context() || {};
    } catch (e) {}
    const job = BD.job;
    const running = job && (job.status === 'running' || job.status === 'starting');
    // reloaded/updated since this page opened (on a site that never reloads its page, that's easy to miss)
    const label = !BD.alive() ? 'Refresh page to use' : running ? 'Downloading...' : bulksOf(ctx).length ? 'Download all' : ctx.single ? 'Download' : '';
    if (ui.fabLabel === label) return;
    ui.fabLabel = label;
    ui.fab.replaceChildren(ICON(), ...(label ? [h('span', {}, label)] : []));
    ui.fab.classList.toggle('wide', !!label);
    clampFab();
    positionPanel();
  }

  function onOver(e) {
    if (!site || !ui) return;
    const path = e.composedPath();
    if (path.includes(ui.host)) {
      clearTimeout(hideT);
      return;
    }
    let t = null;
    try {
      t = site.detectTarget(path, e);
    } catch (err) {}
    if (!t) return scheduleHide();
    clearTimeout(hideT);
    // show THIS post's own status (idle, or still busy/just-finished if a click on it is still in flight) - never
    // blindly 'idle', which would stomp on a genuinely in-progress or just-completed download for this exact post.
    if (!cur || cur.el !== t.el) setBtn(opState.get(t.el) || 'idle');
    cur = t;
    place();
  }
  function scheduleHide() {
    clearTimeout(hideT);
    hideT = setTimeout(hideBtn, 350);
  }
  function hideBtn() {
    cur = null;
    if (ui) ui.hb.style.display = ui.pb.style.display = 'none';
  }
  function place() {
    if (!ui) return;
    if (!cur || !cur.el.isConnected) return hideBtn();
    const r = cur.el.getBoundingClientRect();
    if (r.bottom < 50 || r.top > innerHeight - 20 || r.width < 60 || r.height < 60) return hideBtn();
    const spot = spotFor(r);
    ui.hb.style.display = 'flex';
    ui.hb.style.top = spot.top + 'px';
    ui.hb.style.left = spot.left + 'px';
    // the preview button sits beside the download button (towards the inside of the item)
    if (cur.preview) {
      ui.pb.style.display = 'flex';
      ui.pb.style.top = spot.top + 'px';
      ui.pb.style.left = spot.pbLeft + 'px';
    } else ui.pb.style.display = 'none';
  }

  /* ---- where on the item the round button(s) go ----
   * The site's preferred corner (top-right unless it asks for the left), 10px in. Lightboxes and players often keep
   * their own close x, arrows or "..." menu in exactly that corner, and our button sits above everything: so the
   * other top corner, then the bottom ones, then spots further down the preferred side are tried, and the first one
   * with nothing small of the page's own drawn over the item there wins. Failing that, the first one that at least
   * covers no clickable control (only a label such as "1 / 9"); failing that, the usual corner. A layer as big as the
   * item (a link or play area covering the whole picture) is the item's own click area and doesn't count. */
  const BTN = 38; // .hb size
  const PB_GAP = 44; // preview button offset
  const SMALL = 120; // bigger than this (either way) isn't an icon / label sized thing
  const CLICKABLE = 'button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="switch"], input, select, textarea, label, summary, [onclick]';
  function spots(r) {
    const rightEdge = cur.maxWidth ? Math.min(r.right, r.left + cur.maxWidth) : r.right; // old Reddit: keep near the content
    const top = Math.min(Math.max(r.top, 0) + 10 + (cur.dy || 0), innerHeight - 50);
    const bottom = Math.max(Math.min(r.bottom, innerHeight) - 10 - BTN, top);
    const right = Math.max(Math.min(rightEdge, innerWidth) - 50, 4);
    const left = Math.max(Math.max(r.left, 0) + 10, 4);
    const R = (t) => ({ top: t, left: right, pbLeft: Math.max(right - PB_GAP, 4) });
    const L = (t) => ({ top: t, left, pbLeft: left + PB_GAP });
    const side = cur.corner === 'left' ? L : R;
    const list = cur.corner === 'left' ? [L(top), R(top), L(bottom), R(bottom)] : [R(top), L(top), R(bottom), L(bottom)];
    const step = Math.max(12, (bottom - top) / 10); // at most ~10 more spots, however tall the item
    for (let t = top + step; t < bottom; t += step) list.push(side(Math.round(t)));
    return list;
  }
  // the element a hand cursor comes from - unless that is the item's own clickable box (a card that is one big link)
  function pointerOrigin(el, item) {
    let c = null;
    for (let p = el; p && p.nodeType === 1 && getComputedStyle(p).cursor === 'pointer'; p = p.parentElement) c = p;
    return c && !c.contains(item) ? c : null;
  }
  // What of the page's own is drawn over the item at (x, y): 0 nothing, 1 a small label or badge, 2 a small control
  function coverAt(x, y) {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return 0;
    const item = cur.el;
    const ir = item.getBoundingClientRect();
    const small = (q) => q.width <= SMALL && q.height <= SMALL && q.width * q.height < ir.width * ir.height * 0.4;
    let level = 0;
    let n = 0;
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === ui.host) continue; // our own buttons
      if (el === item || el.contains(item) || ++n > 12) break; // reached the item: the rest is underneath it
      let c = el.closest(CLICKABLE);
      if (c && c.contains(item)) c = null; // a link around the picture is the picture's own
      c = c || pointerOrigin(el, item);
      if (c && small(c.getBoundingClientRect())) return 2;
      if (!c && small(el.getBoundingClientRect())) level = 1;
    }
    return level;
  }
  // points checked for each (round) button: its middle, just outside its four edges (a small gap to anything), and
  // the four diagonals of its rim
  const PROBES = [[BTN / 2, BTN / 2], [BTN / 2, -2], [BTN / 2, BTN + 2], [-2, BTN / 2], [BTN + 2, BTN / 2], [5, 5], [BTN - 5, 5], [5, BTN - 5], [BTN - 5, BTN - 5]];
  function coverOf(s) {
    let worst = 0;
    for (const x of cur.preview ? [s.left, s.pbLeft] : [s.left])
      for (const [dx, dy] of PROBES) if ((worst = Math.max(worst, coverAt(x + dx, s.top + dy))) === 2) return 2;
    return worst;
  }
  // Checking costs a few hit tests, and place() runs on every scroll event: while the same item keeps moving, keep
  // the spot already chosen for it and check again once it settles.
  let spotMemo = { el: null, at: 0, i: 0 };
  let recheckT = 0;
  function spotFor(r) {
    const list = spots(r);
    const now = Date.now();
    if (spotMemo.el === cur.el && now - spotMemo.at < 150) {
      clearTimeout(recheckT);
      recheckT = setTimeout(() => {
        spotMemo.at = 0;
        place();
      }, 160);
      return list[Math.min(spotMemo.i, list.length - 1)];
    }
    let i = 0;
    try {
      let best = 2;
      for (let k = 0; k < list.length && best > 0; k++) {
        const c = coverOf(list[k]);
        if (c < best) [i, best] = [k, c];
      }
      if (best === 2) i = 0; // a control everywhere: the usual corner, as before
    } catch (e) {}
    spotMemo = { el: cur.el, at: now, i };
    return list[i];
  }
  function setBtn(state) {
    if (!ui) return;
    ui.hb.className = 'hb' + (state === 'err' ? ' err' : state === 'ok' ? ' ok' : '');
    if (state === 'busy') ui.hb.replaceChildren(h('div', { class: 'spin' }));
    else ui.hb.replaceChildren((state === 'ok' ? CHECK : state === 'err' ? CROSS : ICON)());
  }
  let toastT = 0;
  function toast(text, bad) {
    if (!ui) return;
    ui.toast.textContent = text;
    ui.toast.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toastT);
    toastT = setTimeout(() => (ui.toast.className = 'toast'), bad ? 6000 : 4000);
  }
  BD.toast = toast;

  /* ---- videos the background is putting together (jobs.js): a small box each, bottom left ---- */
  const jobBoxes = new Map(); // id -> { el, hidden, timer }
  const jobAsk = (type, id) => send({ type, id }).catch((e) => toast(e.message, true));
  BD.showJob = function (j) {
    if (!ui) return false;
    let box = jobBoxes.get(j.id);
    if (!box) {
      if (j.state === 'cancelled') return true;
      jobBoxes.set(j.id, (box = { el: h('div', { class: 'job' }) }));
      if (!ui.jobs || !ui.jobs.isConnected) ui.root.append((ui.jobs = h('div', { class: 'jobs' })));
      ui.jobs.append(box.el);
    }
    const drop = () => {
      box.el.remove();
      jobBoxes.delete(j.id);
    };
    const over = ['done', 'failed', 'cancelled'].includes(j.state);
    if (j.state === 'cancelled') return drop(), true;
    if (over) box.hidden = false; // (closing the box only hid the progress)
    box.el.hidden = !!box.hidden;
    box.el.style.display = box.hidden ? 'none' : '';
    box.el.className = 'job ' + j.state;
    const can = j.state === 'running' || j.state === 'waiting';
    // (the buttons stay the same elements while only the numbers change: a click must not fall between two updates)
    if (box.shape !== j.state) {
      box.shape = j.state;
      box.fill = h('div', { class: 'fill' });
      box.bar = h('div', { class: 'bar' }, box.fill);
      box.text = h('div', { class: j.state === 'failed' ? 'bad' : j.state === 'done' ? 'good' : 'mut' });
      const close = h('button', { class: 'x', title: over ? 'Close' : 'Hide (the download goes on)', onclick: () => (over ? drop() : ((box.hidden = true), (box.el.style.display = 'none'))) }, '\u00d7');
      box.el.replaceChildren(
        ...[
          h('div', { class: 'top' }, h('b', { title: j.name }, j.name), close),
          over ? null : box.bar,
          box.text,
          can && h('div', { class: 'row' }, j.live && j.state === 'running' ? h('button', { class: 'act', onclick: () => jobAsk('bd:job:stop', j.id) }, 'Stop now and save') : null, h('button', { class: 'act', onclick: () => jobAsk('bd:job:cancel', j.id) }, 'Cancel')),
        ].filter(Boolean)
      );
      clearTimeout(box.timer);
      if (over) box.timer = setTimeout(drop, j.state === 'failed' ? 30000 : 8000);
    }
    box.bar.classList.toggle('ind', j.part == null);
    if (j.part != null) box.fill.style.width = Math.round(j.part * 100) + '%';
    box.text.textContent = j.text || '';
    return true;
  };
  if (api && api.runtime && api.runtime.onMessage && typeof document !== 'undefined')
    api.runtime.onMessage.addListener((m, sender, sendResponse) => {
      if (m && m.type === 'bd:job' && m.job && BD.isCurrent()) sendResponse({ shown: BD.showJob(m.job) });
    });

  async function downloadTarget(t) {
    const el = t.el;
    if (opState.get(el) === 'busy') return; // already downloading this exact post - a stray double click shouldn't start a second save
    opState.set(el, 'busy');
    if (cur && cur.el === el) setBtn('busy');
    let state = 'ok';
    try {
      if (!BD.alive()) throw new Error(BD.RELOADED_MSG);
      let post = await site.resolve(t.ref);
      if (post && post.handled) {
        // the site module did the whole job itself (or the user closed its quality list)
        if (post.notice) toast(post.notice);
        opState.delete(el);
        if (cur && cur.el === el) setBtn('idle');
        return;
      }
      if (post && post.variants) post = await BD.chooseVariant(post);
      if (!post || !post.files.length) throw new Error('No downloadable media found here.');
      const res = await BD.saveFiles(post);
      if (res.canceled) throw new Error(SAVE_DIALOG_MSG);
      if (res.stop) throw new Error(res.stop);
      if (res.failed && !res.ok) throw new Error(res.errors[0] || 'Download failed');
      toast(BD.savedText(res) + (post.notice && res.ok ? ' - ' + post.notice : ''));
    } catch (e) {
      state = 'err';
      toast(e.message || String(e), true);
    }
    opState.set(el, state);
    if (cur && cur.el === el) setBtn(state);
    setTimeout(() => {
      if (opState.get(el) === state) opState.delete(el); // only clear it if a newer click on this same post hasn't already replaced it
      if (cur && cur.el === el) setBtn(opState.get(el) || 'idle');
    }, 2500);
  }

  const previewing = new Set(); // target elements with a preview request already in flight (pre-modal)
  // The preview button: open the player for what is under the cursor, and save the pick.
  async function previewTarget(t) {
    const el = t.el;
    if (previewing.has(el)) return; // a stray double click shouldn't resolve this same post twice
    previewing.add(el);
    const showBusy = (on) => {
      if (ui && cur && cur.el === el) ui.pb.classList.toggle('busy', on); // only while this exact post is the one being hovered
    };
    showBusy(true);
    try {
      let post = await site.resolve(t.ref);
      if (!post.variants) {
        const f = post.files.find((x) => /\.(mp4|webm|mov)(\?|$)/i.test(x.url) || /\.(mp4|webm|mov)$/i.test(x.name || ''));
        if (!f) throw new Error('Nothing to preview here (no video).');
        post.variants = [{ key: 'video', label: 'Video', url: f.url, name: f.name }];
      }
      showBusy(false);
      const choice = await BD.previewVideo(post);
      if (!choice) return;
//#full
      if (choice.remember) await BD.saveSetting({ redgifsQuality: choice.key === 'sd' ? 'sd' : 'hd' }).catch(() => {});
//#end
      post = BD.applyChoice(post, choice);
      const res = await BD.saveFiles(post);
      if (res.canceled) throw new Error(SAVE_DIALOG_MSG);
      if (res.stop) throw new Error(res.stop);
      if (res.failed && !res.ok) throw new Error(res.errors[0] || 'Download failed');
      toast(BD.savedText(res) + (post.notice && res.ok ? ' - ' + post.notice : ''));
    } catch (e) {
      toast(e.message || String(e), true);
    } finally {
      showBusy(false);
      previewing.delete(el);
    }
  }
  BD.previewTarget = previewTarget;

//#full
  // (older in-page player below)
  // Preview a video in a player and pick HD or SD. Resolves { key, blob?, remember } or null if cancelled.
  // In-page fallback player (used only if the extension-owned player can't be shown). The host page's security rules may
  // block video from other servers here, which is why the extension player below is preferred.
  const previewInPage = function (post) {
    return new Promise((resolve) => {
      if (!ui) return resolve({ key: post.variants[0].key });
      const vs = post.variants;
      let current = vs[0];
      const blobs = {}; // key -> { blob, via } when a proxy was needed
      const video = h('video', { controls: '', loop: '', playsinline: '' });
      const note = h('div', { class: 'mut' }, '');
      const audioNote = post.hasAudio === true ? 'This clip has sound.' : post.hasAudio === false ? 'This clip has no audio track (RedGIFs lists it as silent).' : '';
      const chips = h('div', { class: 'chips' });
      const remember = h('input', { type: 'checkbox', checked: '' }); // on by default
      const dl = h('button', { class: 'act primary' }, '');
      const objUrls = [];
      const finish = (val) => {
        clearTimeout(stall);
        objUrls.forEach((u) => URL.revokeObjectURL(u));
        video.pause();
        video.removeAttribute('src');
        modal.remove();
        resolve(val);
      };
      let stall = 0;
      function play() {
        const t = video.currentTime || 0;
        // geo-blocked hosts often never answer: if nothing has loaded after 8s, treat it as an error and try the proxy
        clearTimeout(stall);
        stall = setTimeout(() => {
          if (video.readyState < 2 && !blobs[current.key]) video.dispatchEvent(new Event('error'));
        }, 8000);
        video.addEventListener('loadeddata', () => clearTimeout(stall), { once: true });
        let src = current.url;
        if (blobs[current.key]) {
          src = URL.createObjectURL(blobs[current.key].blob);
          objUrls.push(src);
        }
        video.src = src;
        video.addEventListener('loadedmetadata', () => { try { video.currentTime = t; } catch (e) {} }, { once: true });
        // play with sound (this dialog opens from your click); if the browser refuses, play muted - use the speaker icon
        video.muted = false;
        video.play().catch(() => {
          video.muted = true;
          if (!note.textContent) note.textContent = (audioNote ? audioNote + ' ' : '') + 'Playing muted - use the speaker icon on the player to hear it.';
          video.play().catch(() => {});
        });
        chips.replaceChildren(
          ...vs.map((v) =>
            h('button', { class: 'chip' + (v.key === current.key ? ' on' : ''), onclick: () => { current = v; play(); } }, v.label)
          )
        );
        dl.firstChild && dl.firstChild.remove();
        dl.append('Download ' + current.label);
      }
      video.addEventListener('error', async () => {
        if (blobs[current.key]) return;
        const key = current.key;
        note.textContent = 'Could not load it directly (blocked?) - trying a free proxy...';
        try {
          const r = await BD.fetchBlob(current.url, { proxy: true });
          blobs[key] = r;
          note.textContent = r.via ? `Loaded through the free proxy ${r.via} (the proxy operator can see this video link).` : '';
          if (current.key === key) play();
        } catch (e) {
          note.textContent = 'Preview unavailable (' + (e.message || e) + '). You can still pick a quality and download.';
        }
      });
      dl.addEventListener('click', () => finish({ key: current.key, blob: blobs[current.key] && blobs[current.key].blob, remember: remember.checked }));
      const modal = h(
        'div',
        { class: 'modal' },
        h(
          'div',
          { class: 'card' },
          h('h3', {}, post.title || 'Preview'),
          video,
          chips,
          audioNote ? h('div', { class: 'mut' }, audioNote + ' If a quality has no sound, try the other one (HD is the full file).') : null,
          note,
          dl,
          h('label', { class: 'chk' }, remember, 'Remember my choice (change it later in the BinDown toolbar popup)'),
          h('button', { class: 'act', onclick: () => finish(null) }, 'Cancel')
        )
      );
      modal.addEventListener('click', (e) => e.target === modal && finish(null));
      ui.root.append(modal);
      play();
    });
  };

//#end
  // Preview a video and pick a quality. Plays inside an extension-owned player (an iframe of the extension's own page), so
  // the site's security rules can't block the video and the fetch isn't limited by the site's CORS rules.
  // Resolves { key, blob?, remember } or null if cancelled.
  BD.previewVideo = function (post) {
    return new Promise((resolve) => {
      if (!ui) return resolve({ key: post.variants[0].key });
      if (ui.root.querySelector('.modal')) return resolve(null); // a preview is already open: don't stack a second one
      let src;
      try {
        src = api.runtime.getURL('player/player.html');
      } catch (e) {
//#full
        return resolve(previewInPage(post));
//#store
//~         toast('The preview cannot be shown on this page. The download button still works.', true);
//~         return resolve(null);
//#end
      }
      const frame = h('iframe', { src, allow: 'autoplay; fullscreen', class: 'pframe' });
      const modal = h('div', { class: 'modal' }, h('div', { class: 'card wide' }, frame));
      let ready = false;
      const cleanup = () => {
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        modal.remove();
      };
      // the player page didn't answer (blocked by the site / unsupported): use the in-page player instead
      const timer = setTimeout(() => {
        if (!ready) {
          cleanup();
//#full
          resolve(previewInPage(post));
//#store
//~           toast('The preview cannot be shown on this page. The download button still works.', true);
//~           resolve(null);
//#end
        }
      }, 3500);
      function onMsg(e) {
        const d = e.data;
        if (!d || d.__bindownPlayer !== 1 || e.source !== frame.contentWindow) return;
        if (d.type === 'ready') {
          ready = true;
          clearTimeout(timer);
          frame.contentWindow.postMessage(
            { __bindownPlayer: 2, type: 'init', title: post.title, hasAudio: post.hasAudio, variants: post.variants.map((v) => ({ key: v.key, label: v.label, url: v.url, name: v.name })) },
            '*'
          );
        } else if (d.type === 'choose') {
          if (!post.variants.some((v) => v.key === d.key)) return; // only qualities we offered
          const blob = d.blob instanceof Blob && d.blob.size < 300 * 1024 * 1024 ? d.blob : null;
          cleanup();
          resolve({ key: d.key, blob, remember: !!d.remember });
        } else if (d.type === 'cancel') {
          cleanup();
          resolve(null);
        }
      }
      window.addEventListener('message', onMsg);
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          cleanup();
          resolve(null);
        }
      });
      ui.root.append(modal);
    });
  };

  BD.h = h;
  BD.overlay = (el) => {
    ui.root.append(el);
  };
  // a card in the middle of the page; returns close(). onDismiss runs when the user clicks outside it.
  BD.modal = function (card, onDismiss) {
    const modal = h('div', { class: 'modal' }, card);
    const close = () => modal.remove();
    modal.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target === modal) {
        close();
        if (onDismiss) onDismiss();
      }
    });
    ui.root.append(modal);
    return close;
  };

  function openPanel(open) {
    panelOpen = open;
    if (!ui) return;
    ui.panel.classList.toggle('open', open);
    if (open) {
      render();
      positionPanel();
    }
  }
  BD.openPanel = openPanel;

  function render() {
    if (!ui || !panelOpen) return;
    // don't rebuild the panel under the user's hands while they are typing in a form
    if (!BD.job && ui.panel.contains(ui.root.activeElement) && ui.root.activeElement && /INPUT|TEXTAREA|SELECT/.test(ui.root.activeElement.tagName)) return;
    const p = ui.panel;
    const body = [];
    const job = BD.job;
    ui.fab.classList.toggle('busy', !!job && (job.status === 'running' || job.status === 'starting'));
    updateFab();
    body.push(
      h('div', { class: 'hd' }, h('b', {}, 'BinDown'), h('span', { class: 'site' }, site.label), h('button', { class: 'x', title: 'Close', onclick: () => openPanel(false) }, '×'))
    );
    if (job) body.push(...renderJob(job));
    else body.push(...renderContext());
    p.replaceChildren(...body);
    positionPanel();
  }

  function renderBulk(bulk) {
    const out = [];
    const id = bulk.id || bulk.label;
    const vals = (BD.formValues[id] = BD.formValues[id] || {});
    const opts = bulk.options || [];
    const rows = [];
    const refresh = () => rows.forEach(({ o, row }) => (row.style.display = !o.showIf || o.showIf(vals) ? '' : 'none'));
    for (const o of opts) {
      if (vals[o.key] === undefined) vals[o.key] = typeof o.default === 'function' ? o.default() : o.default !== undefined ? o.default : '';
      let ctl;
      if (o.type === 'select') {
        ctl = h('select', { class: 'fld' }, o.options.map((x) => h('option', { value: x.value }, x.label)));
        ctl.value = vals[o.key];
      } else if (o.type === 'textarea') {
        ctl = h('textarea', { class: 'fld', placeholder: o.placeholder || '' });
        ctl.value = vals[o.key];
      } else {
        ctl = h('input', { class: 'fld', type: o.type === 'number' ? 'number' : 'text', placeholder: o.placeholder || '' });
        ctl.value = vals[o.key];
      }
      const upd = () => {
        vals[o.key] = ctl.value;
        refresh();
      };
      ctl.addEventListener('input', upd);
      ctl.addEventListener('change', upd);
      const row = h('div', {}, h('label', { class: 'lb' }, o.label), ctl, o.hint ? h('div', { class: 'mut' }, o.hint) : null);
      rows.push({ o, row });
      out.push(row);
    }
    refresh();
    const known = h('small', {}, bulk.hint || 'Saves into a folder named after the profile. Already-downloaded posts are skipped.');
    out.push(h('button', { class: 'act' + (opts.length ? ' primary' : ''), onclick: () => runBulk(bulk, vals) }, bulk.label, known));
    if (bulk.platform)
      send({ type: 'bd:getDone', platform: bulk.platform, owner: U.key(bulk.owner) })
        .then((a) => {
          if (a && a.length) known.textContent = `${a.length} posts already downloaded - they will be skipped.`;
        })
        .catch(() => {});
    if (bulk.warn) out.push(h('div', { class: 'mut' }, bulk.warn));
    return out;
  }

  function renderContext() {
    const out = [];
    let ctx = {};
    try {
      ctx = site.context() || {};
    } catch (e) {}
    if (ctx.single)
      out.push(h('button', { class: 'act primary', onclick: () => downloadTarget({ ref: ctx.single.ref }) }, ctx.single.label, h('small', {}, ctx.single.hint || 'Downloads all photos/videos in it')));
    if (ctx.preview)
      out.push(h('button', { class: 'act', onclick: () => previewTarget({ ref: ctx.preview.ref }) }, ctx.preview.label || 'Preview (watch it, choose HD or SD)', h('small', {}, ctx.preview.hint || 'Plays it with sound first; then download the quality you pick')));
    for (const a of ctx.actions || []) {
      out.push(
        h(
          'button',
          {
            class: 'act',
            onclick: async () => {
              try {
                await a.run();
              } catch (e) {
                toast(e.message || String(e), true);
              }
              render();
            },
          },
          typeof a.label === 'function' ? a.label() : a.label,
          a.hint ? h('small', {}, a.hint) : null
        )
      );
    }
    const bulks = bulksOf(ctx);
    bulks.forEach((b, i) => {
      if (i || ctx.single) out.push(h('div', { class: 'sec' }));
      out.push(...renderBulk(b));
    });
    if (bulks.length)
      out.push(
        h(
          'div',
          { class: 'mut' },
          BD.fs && BD.fs.supported
            ? 'You will be asked once to pick a folder (a new empty one, not Downloads/Documents itself). After that everything saves silently in the background.'
            : "Saves to your Downloads folder. For hands-free saving, turn off 'Ask where to save each file' in your browser's download settings."
        )
      );
    if (!ctx.single && !bulks.length && !(ctx.actions || []).length) out.push(h('div', { class: 'mut' }, (site.emptyHint || 'Hover over a photo or video and click the round download button.') + `  (BinDown sees this page as: ${location.pathname})`));
    else out.push(h('div', { class: 'mut' }, 'Tip: you can also hover over any post and click the round button.'));
    return out;
  }

  function renderJob(job) {
    const s = job.stats;
    const active = job.status === 'running' || job.status === 'starting';
    const out = [];
    out.push(h('div', {}, h('b', {}, job.title || 'Download all')));
    const pct = s.total ? Math.min(100, Math.round((s.seen / s.total) * 100)) : null;
    const fill = h('div', { class: 'fill' });
    if (pct != null || !active) fill.style.width = (job.status === 'finished' ? 100 : pct || 0) + '%';
    out.push(h('div', { class: 'bar' + (pct == null && active ? ' ind' : '') }, fill));
    out.push(
      h('div', {}, s.total ? `${s.seen} / ${s.total} posts (${pct}%)` : `${s.seen} posts checked`),
      h('div', { class: 'mut' }, `${s.files} files saved · ${s.done} new posts · ${s.skipped} skipped (already had)` + (s.have ? ` · ${s.have} files were already in the folder` : '') + (s.removed ? ` · ${s.removed} old duplicates deleted` : '') + (s.dupes ? ` · ${s.dupes} repeat files skipped (same media in another post)` : '') + (s.gifs ? ` · ${s.gifs} old MP4s redone as GIFs` : "") + ` · ${s.failed} failed`)
    );
    if (job.folder || job.where) out.push(h('div', { class: 'mut' }, 'Saving to: ' + (job.where || 'Downloads/') + (job.folder || '')));
    if (job.status === 'starting') out.push(h('div', { class: 'mut' }, 'Starting...'));
    if (active && job.step) out.push(h('div', { class: 'mut' }, 'Step: ' + job.step));
    if (job.status === 'running' && job.paused) out.push(h('div', { class: 'mut' }, 'Paused'));
    if (job.note) out.push(h('div', { class: 'mut' }, job.note));
    if (job.copies)
      out.push(
        h('button', { class: 'act', onclick: () => send({ type: 'bd:openCleaner' }).catch((e) => toast(e.message, true)) }, 'Check my downloads', h('small', {}, `At least ${job.copies} duplicate files from before are in this folder`))
      );
    if (job.status === 'finished') out.push(h('div', { class: 'good' }, 'Done.'));
    if (job.status === 'cancelled' && !job.fatal) out.push(h('div', { class: 'mut' }, 'Cancelled. Run again to continue where you left off.'));
    if (job.fatal) out.push(h('div', { class: 'bad' }, 'Stopped: ' + job.fatal + ' - run again later to continue.'));
    if (job.errors.length) out.push(h('div', { class: 'log' }, job.errors.slice(-6).map((e) => h('div', {}, e))));
    const row = h('div', { class: 'row' });
    if (active) {
      row.append(
        h('button', { class: 'act', onclick: () => ((job.paused = !job.paused), render()) }, job.paused ? 'Resume' : 'Pause'),
        h(
          'button',
          {
            class: 'act',
            onclick: () => {
              job.cancelled = true;
              send({ type: 'bd:abort' }).catch(() => {}); // also stops files already queued in the background
              render();
            },
          },
          'Cancel'
        )
      );
    } else row.append(h('button', { class: 'act', onclick: () => ((BD.job = null), render()) }, 'Close'));
    out.push(row);
    return out;
  }

  /* ------------------------------------------------------------- registration */
  BD.runBulk = runBulk; // (for tests - the panel's buttons are the normal way in)
  /* ---- repairing downloads that failed earlier (see repair.js) ----
   * Addresses of pictures and videos expire, so the background can't fetch every failed file again by itself. A tab of
   * the site can: it asks the site for the post again, by its id (site.again), and saves just the files that are missing.
   * Quietly, a few posts at a time, and never while a "Download all" runs in this tab. */
  let repairing = false;
  const stemOf = (name) => String(name).replace(/\.[^.]*$/, '').toLowerCase();
  BD.repairHere = async function () {
    const jobRuns = () => BD.job && !['finished', 'cancelled', 'error'].includes(BD.job.status);
    if (repairing || jobRuns() || !site || !BD.alive() || !BD.isCurrent()) return;
//#full
    const help = { ...(site.again ? { [site.platform]: site.again } : {}), ...(BD.redgifs ? { redgifs: (p) => BD.redgifs.resolve(p.id) } : {}) };
//#store
//~     const help = site.again ? { [site.platform]: site.again } : {};
//#end
    if (!Object.keys(help).length) return;
    repairing = true;
    let fixed = 0;
    try {
      for (;;) {
        const { posts } = await send({ type: 'bd:repairs', platforms: Object.keys(help) });
        if (!posts || !posts.length) break;
        for (const p of posts) {
          if (jobRuns() || !BD.alive()) return;
          const failed = (names, e) => send({ type: 'bd:repairFailed', folder: p.folder, names, error: (e && e.message) || String(e), final: !!e && (e.status === 404 || e.status === 410 || e.gone === true) });
          try {
            const post = await help[p.platform](p);
            const all = [...post.files, ...(post.variants || [])];
            const files = [];
            const missing = [];
            for (const name of p.names) {
              // the same name, or the same with another ending (a clip that is a GIF now, a GIF only there as a video)
              const f = all.find((x) => x.name === name) || all.find((x) => stemOf(x.name) === stemOf(name));
              if (f) files.push({ ...f, label: undefined, optional: undefined, redo: true, was: name });
              else missing.push(name);
            }
            if (missing.length) await failed(missing, Object.assign(new Error('the post no longer has this file'), { gone: true }));
            if (files.length) {
              const res = await BD.saveFiles({ ...post, folder: p.folder, files, variants: undefined, record: p.record || undefined });
              if (res.canceled || res.stop) return;
              fixed += res.ok;
            }
          } catch (e) {
            await failed(p.names, e);
            if (e && (e.status === 429 || e.status === 401 || e.status === 403)) return; // the site wants a rest, or a login
          }
          await U.sleep(1500 + U.jitter(0, 1000));
        }
      }
    } catch (e) {
      /* the next round tries again */
    } finally {
      repairing = false;
      if (fixed) toast(`BinDown repaired ${fixed} file${fixed === 1 ? '' : 's'} that had failed earlier`);
    }
  };

  BD.register = function (s) {
    BD.sites[s.platform] = s;
    if (typeof document === 'undefined') return; // unit tests
    site = s;
    claimPage();
    const init = () => {
      if (!BD.isCurrent()) return; // a newer copy already owns this page
      if (!ui) buildUI();
      else applyFab();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
    if (g.__BD_TEST) return;
    setTimeout(BD.repairHere, 5000);
    setInterval(BD.repairHere, 5 * 60000);
  };

  // helper for sites: biggest <img>/<video> under the cursor
  BD.mediaAt = function (e, min) {
    min = min || 200;
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      if ((el.tagName === 'IMG' || el.tagName === 'VIDEO') && el.getBoundingClientRect().width >= min) return el;
    }
    return null;
  };
})(globalThis);
