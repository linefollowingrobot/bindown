/* BinDown background: performs downloads, tracks what has been downloaded, proxies cross-origin JSON. */
const api = globalThis.browser ?? globalThis.chrome;

const DEFAULTS = {
  rootFolder: 'BinDown',
  fileConcurrency: 3,
  postConcurrency: 2,
  pageDelayMs: 1500,
  redgifsQuality: 'hd',
  useProxy: true,
  dedupeMedia: true,
  dedupeSimilar: true,
  proxies: ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy/?quest={url}'],
};
async function getSettings() {
  const { settings = {} } = await api.storage.local.get('settings');
  return { ...DEFAULTS, ...settings };
}
const clean = (s) =>
  String(s ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .slice(0, 120) || 'unknown';

/* ---- global concurrency limiter for file downloads ---- */
let active = 0;
const queue = [];
async function acquire(max) {
  if (active >= max) await new Promise((r) => queue.push(r));
  active++;
}
function release() {
  active--;
  const next = queue.shift();
  if (next) next();
}

/* ---- download + wait for completion ---- */
const waiters = new Map();
const live = new Set(); // download ids we started that haven't finished
let epoch = 0; // bumped by abortAll(): queued files from an older epoch are skipped
function finish(d) {
  live.delete(d.id);
  const w = waiters.get(d.id);
  if (!w) return;
  waiters.delete(d.id);
  w(d.state === 'complete' ? { ok: true } : { ok: false, error: d.error || 'interrupted' });
}
// Stop everything queued or in progress (used when the user cancels, or dismisses a Save dialog).
function abortAll() {
  epoch++;
  for (const id of Array.from(live)) api.downloads.cancel(id).catch(() => {});
}
api.downloads.onChanged.addListener((delta) => {
  if (delta.state && delta.state.current !== 'in_progress') {
    api.downloads.search({ id: delta.id }).then(([d]) => d && finish(d));
  }
});
async function downloadFile(url, filename) {
  let id;
  try {
    id = await api.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
  } catch (e) {
    const msg = String((e && e.message) || e);
    // Chrome rejects with "Download canceled by the user" when a Save dialog is dismissed
    return { ok: false, error: /cancel/i.test(msg) ? 'USER_CANCELED' : msg };
  }
  live.add(id);
  return new Promise((resolve) => {
    waiters.set(id, resolve);
    api.downloads.search({ id }).then(([d]) => d && d.state !== 'in_progress' && finish(d));
  });
}

/* ---- "already downloaded" store: done:<platform>:<owner> -> { postId: 1 } ---- */
let chain = Promise.resolve();
function markDone({ platform, owner, id }) {
  chain = chain
    .then(async () => {
      const k = `done:${platform}:${owner}`;
      const o = (await api.storage.local.get(k))[k] || {};
      o[id] = 1;
      await api.storage.local.set({ [k]: o });
    })
    .catch(() => {});
  return chain;
}
async function getDone({ platform, owner }) {
  const k = `done:${platform}:${owner}`;
  return Object.keys((await api.storage.local.get(k))[k] || {});
}

async function handleDownload({ folder, files, record }) {
  const s = await getSettings();
  const dir = [s.rootFolder, ...String(folder || 'misc').split('/')].map(clean).join('/');
  const myEpoch = epoch;
  const results = await Promise.all(
    files.map(async (f) => {
      await acquire(Math.max(1, Math.min(6, s.fileConcurrency)));
      try {
        if (myEpoch !== epoch) return { ok: false, error: 'ABORTED', optional: true }; // job was cancelled while queued
        const target = `${dir}/${clean(f.name)}`;
        let r = await downloadFile(f.url, target);
        if (r.error === 'USER_CANCELED') {
          abortAll(); // a Save dialog was dismissed: stop everything, never re-prompt
          return { ...r, optional: false };
        }
        if (!r.ok && !f.optional && myEpoch === epoch) r = await downloadFile(f.url, target); // one retry
        return { ...r, optional: !!f.optional };
      } finally {
        release();
      }
    })
  );
  const ok = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok && !r.optional);
  const canceled = results.some((r) => r.error === 'USER_CANCELED');
  if (record && failed.length === 0 && ok > 0) await markDone(record);
  if (failed.length === 0 && ok > 0) {
    const keys = files.filter((f, i) => f.key && results[i].ok).map((f) => f.key);
    if (keys.length) await mediaMark({ keys });
  }
  return { ok, failed: failed.length, errors: failed.map((f) => f.error), dir, canceled };
}

/* ---- look-alike pictures: [{ h, w, hgt, bytes, name }] (hash of what was saved; see content/phash.js) ---- */
let imgChain = Promise.resolve();
const hexDist = (a, b) => {
  if (!a || !b || a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
};
const imgSimilar = (a, b) => {
  const ra = a.w / a.hgt, rb = b.w / b.hgt;
  return ra > 0 && rb > 0 && Math.abs(ra - rb) / Math.max(ra, rb) <= 0.04 && hexDist(a.h, b.h) <= 6;
};
const imgBetter = (a, b) => {
  const pa = a.w * a.hgt, pb = b.w * b.hgt;
  if (pa > pb * 1.05) return true;
  if (pb > pa * 1.05) return false;
  return a.bytes > b.bytes * 1.1;
};
// -> 'new' | 'dup' | 'better'. New and better pictures are remembered (the better one replaces the entry, the older file stays on disk).
function imgSeen({ item }) {
  const run = imgChain.then(async () => {
    if (!item || typeof item.h !== 'string' || !(item.w > 0) || !(item.hgt > 0)) return 'new';
    const { imgs = [] } = await api.storage.local.get('imgs');
    const i = imgs.findIndex((x) => imgSimilar(item, x));
    if (i >= 0 && !imgBetter(item, imgs[i])) return 'dup';
    const entry = { h: item.h, w: item.w, hgt: item.hgt, bytes: item.bytes, name: String(item.name || '').slice(0, 160) };
    if (i >= 0) imgs[i] = entry;
    else imgs.push(entry);
    if (imgs.length > 30000) imgs.splice(0, imgs.length - 30000);
    await api.storage.local.set({ imgs });
    return i >= 0 ? 'better' : 'new';
  });
  imgChain = run.catch(() => {});
  return run;
}
// a save failed: forget the pictures we had just remembered so a re-run saves them
function imgForget({ names }) {
  imgChain = imgChain
    .then(async () => {
      const { imgs = [] } = await api.storage.local.get('imgs');
      const set = new Set(names || []);
      await api.storage.local.set({ imgs: imgs.filter((x) => !set.has(x.name)) });
    })
    .catch(() => {});
  return imgChain;
}

/* ---- "same media already saved" memory (reposts / retweets): media -> { key: 1 } ---- */
let mediaChain = Promise.resolve();
async function mediaSeen({ keys }) {
  const { media = {} } = await api.storage.local.get('media');
  return (keys || []).filter((k) => media[k]);
}
function mediaMark({ keys }) {
  mediaChain = mediaChain
    .then(async () => {
      const { media = {} } = await api.storage.local.get('media');
      for (const k of keys || []) media[k] = 1;
      await api.storage.local.set({ media });
    })
    .catch(() => {});
  return mediaChain;
}

/* ---- public (login-free) fetches for other sites' APIs ----
 * Only these hosts, never with cookies. If one can't be reached directly (blocked / geo-restricted), the configured free
 * proxies are tried. Your logged-in requests are never sent through a proxy. */
const PUBLIC_HOSTS = new Set(['api.redgifs.com', 'cdn.syndication.twimg.com', 'syndication.twitter.com']);
// fetch that gives up instead of hanging (geo-blocked hosts often just never answer)
function timedFetch(url, opts, ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return fetch(url, { ...opts, signal: c.signal }).finally(() => clearTimeout(t));
}
async function fetchPublic({ url, headers, proxy, as }) {
  const parse = async (res) => (as === 'text' ? res.text() : res.json());
  const host = new URL(url).hostname;
  let first;
  try {
    const res = await timedFetch(url, { headers: headers || {}, credentials: 'omit' }, 9000);
    if (res.ok) return await parse(res);
    first = new Error(`HTTP ${res.status} from ${host}`);
    // 404/410/429... are real answers from the site; only 403/451/5xx or a network failure look like a block
    if (res.status !== 403 && res.status !== 451 && res.status < 500) throw first;
  } catch (e) {
    if (e === first && first && !/HTTP (403|451|5\d\d)/.test(first.message)) throw first;
    first = first || (e && e.name === 'AbortError' ? new Error(`${host} did not answer within 9 seconds (blocked or geo-restricted?)`) : e);
  }
  const s = await getSettings();
  if (!proxy || !s.useProxy || !PUBLIC_HOSTS.has(host) || !s.proxies.length) throw first;
  // try all configured proxies at once; first usable answer wins (each gives up after 9s)
  try {
    return await Promise.any(
      s.proxies.map(async (tpl) => {
        const res = await timedFetch(tpl.replace('{url}', encodeURIComponent(url)), { headers: headers || {}, credentials: 'omit' }, 9000);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const out = await parse(res);
        if (!(as === 'text' ? typeof out === 'string' && out.length > 200 : out && typeof out === 'object')) throw new Error('empty');
        return out;
      })
    );
  } catch (e) {
    throw new Error(`${first.message || first} - and none of the free proxies could reach it either`);
  }
}
const handleFetchJson = (m) => fetchPublic({ ...m, as: 'json' });
const handleFetchText = (m) => fetchPublic({ ...m, as: 'text' });

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const run = (p) => {
    p.then((r) => sendResponse(r === undefined ? {} : r)).catch((e) => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  };
  switch (msg && msg.type) {
    case 'bd:download':
      return run(handleDownload(msg));
    case 'bd:markDone':
      return run(markDone(msg.record));
    case 'bd:abort':
      abortAll();
      sendResponse({});
      return;
    case 'bd:getDone':
      return run(getDone(msg));
    case 'bd:fetchJson':
      return run(handleFetchJson(msg));
    case 'bd:fetchText':
      return run(handleFetchText(msg));
    case 'bd:mediaSeen':
      return run(mediaSeen(msg));
    case 'bd:mediaMark':
      return run(mediaMark(msg));
    case 'bd:imgSeen':
      return run(imgSeen(msg));
    case 'bd:imgForget':
      return run(imgForget(msg));
    case 'bd:sleep':
      setTimeout(() => sendResponse({}), Math.min(msg.ms || 0, 120000));
      return true;
  }
});
