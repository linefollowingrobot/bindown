/* BinDown background: performs downloads, tracks what has been downloaded, fetches what a page may not. */
const api = globalThis.browser ?? globalThis.chrome;
// Chrome's background is a service worker that loads its helpers itself; Firefox lists them in the manifest
if (!globalThis.BDSame && typeof importScripts === 'function') importScripts('content/common/same.js', 'record.js');
const Same = globalThis.BDSame;

const DEFAULTS = {
  rootFolder: 'BinDown',
  fileConcurrency: 3,
  postConcurrency: 2,
  pageDelayMs: 1500,
//#full
  redgifsQuality: 'hd',
  useProxy: true,
//#end
  dedupeMedia: true,
  dedupeSimilar: true,
//#full
  removeCopies: true,
//#store
//~   removeCopies: false, // deleting files is something to switch on yourself
//#end
  autoRepair: true,
//#full
  bdsmlrGifify: true,
  proxies: ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy/?quest={url}'],
//#end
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
const sleepBg = (ms) => new Promise((r) => setTimeout(r, ms));
// A connection reset, "could not connect", timeout, or similar - worth retrying. A bad/missing file, a cancelled
// Save dialog, or disk/permission trouble is not: retrying those again would just fail the same way.
const isNetworkError = (err) => /^(NETWORK_|SERVER_FAILED|SERVER_UNREACHABLE|SERVER_SERVER_DOWN)/i.test(err || '') || /network|connection|reset|refused|disconnect|timed? ?out/i.test(err || '');
// The server answered, and the answer was no: missing file, refused, needs a login...
const isServerAnswer = (err) => /^SERVER_(BAD_CONTENT|FORBIDDEN|UNAUTHORIZED|CERT_PROBLEM|CROSS_ORIGIN_REDIRECT)/.test(err || '');
// Chrome's interrupt codes -> something a person can act on (the raw code is kept at the end for reference)
const ERROR_TEXT = {
  SERVER_BAD_CONTENT: 'the server no longer has this file (404)',
  SERVER_FORBIDDEN: 'the server refused it (403) - the link may have expired; reload the page and try again',
  SERVER_UNAUTHORIZED: 'the server wants you logged in (401)',
  FILE_NO_SPACE: 'the disk is full',
  FILE_ACCESS_DENIED: 'no permission to write to the download folder',
  FILE_NAME_TOO_LONG: 'the file name is too long for this folder',
};
const explainError = (err) => (ERROR_TEXT[err] ? `${ERROR_TEXT[err]} (${err})` : err);

/* ---- staying awake while there's work ----
 * Chrome stops an extension's background (a service worker) after ~30 seconds with no extension events - even in
 * the middle of waiting for a big download to finish. The page asking for that download then gets "could not
 * establish connection" / "message port closed" instead of an answer, although the file itself downloads fine. Any
 * extension API call resets that timer, so while work is pending, make a harmless one every 20 seconds. */
let busy = 0;
let awakeTimer = 0;
function workStarted() {
  if (busy++ === 0) awakeTimer = setInterval(() => {
      try {
        api.runtime.getPlatformInfo().catch(() => {});
      } catch (e) {}
    }, 20000);
}
function workEnded() {
  if (--busy <= 0) {
    busy = 0;
    clearInterval(awakeTimer);
  }
}
async function whileAwake(p) {
  workStarted();
  try {
    return await p;
  } finally {
    workEnded();
  }
}

/* ---- download + wait for completion ---- */
const waiters = new Map();
const naming = new Map(); // download id -> told the file name the browser settled on
const live = new Set(); // download ids we started that haven't finished
let epoch = 0; // bumped by abortAll(): queued files from an older epoch are skipped
function finish(d) {
  live.delete(d.id);
  naming.delete(d.id);
  const w = waiters.get(d.id);
  if (!w) return;
  waiters.delete(d.id);
  w(d.state === 'complete' ? { ok: true } : { ok: false, error: d.error || 'interrupted' }, d);
}
// Stop everything queued or in progress (used when the user cancels, or dismisses a Save dialog).
function abortAll() {
  epoch++;
  for (const id of Array.from(live)) api.downloads.cancel(id).catch(() => {});
}
api.downloads.onChanged.addListener((delta) => {
  if (delta.filename && delta.filename.current && naming.has(delta.id)) naming.get(delta.id)(delta.filename.current);
  if (delta.state && delta.state.current !== 'in_progress') {
    api.downloads.search({ id: delta.id }).then(([d]) => d && finish(d));
  }
});
const baseName = (p) => String(p).replace(/\\/g, '/').split('/').pop();
// Delete a finished download again. `path` (as given to downloads.download): something else may be saved under that name
// soon after, which must not be deleted by the late looks of removeFile
const savedAt = new Map(); // path (lower case) -> when a real file was last sent there
const discard = (id, path) => {
  const k = path && path.toLowerCase();
  const t0 = Date.now();
  return Same.removeFile(api, id, () => !k || !((savedAt.get(k) || 0) >= t0));
};
/* One try. -> { ok, error?, landed?: the file name it got, already?: true }
 * skipIfThere: the name says which picture/video this is, so when the browser has to number it ("x (1).jpg") the file
 * is already in the folder - whoever saved it: this browser, another one, or a BinDown that has since been removed.
 * The download is stopped and its numbered copy taken away. */
async function downloadOnce(url, filename, { overwrite, skipIfThere } = {}) {
  let id;
  if (savedAt.size > 5000) savedAt.clear();
  savedAt.set(filename.toLowerCase(), Date.now());
  try {
    id = await api.downloads.download({ url, filename, conflictAction: overwrite ? 'overwrite' : 'uniquify', saveAs: false });
  } catch (e) {
    const msg = String((e && e.message) || e);
    // Chrome rejects with "Download canceled by the user" when a Save dialog is dismissed
    return { ok: false, error: /cancel/i.test(msg) ? 'USER_CANCELED' : msg };
  }
  live.add(id);
  return new Promise((resolve) => {
    let landed = null;
    let there = false;
    const named = (full) => {
      if (!full || landed) return;
      landed = baseName(full);
      savedAt.set(filename.slice(0, filename.lastIndexOf('/') + 1).toLowerCase() + landed.toLowerCase(), Date.now());
      if (!skipIfThere || !Same.copyNumber(baseName(filename), landed)) return;
      there = true;
      api.downloads.cancel(id).catch(() => {}); // (too late for a small file: then it is removed below)
    };
    naming.set(id, named);
    waiters.set(id, async (r, d) => {
      named(d && d.filename);
      if (!there) return resolve({ ...r, landed, id });
      if (r.ok) await discard(id, filename.slice(0, filename.lastIndexOf('/') + 1) + landed);
      else await api.downloads.erase({ id }).catch(() => {});
      resolve({ ok: false, already: true });
    });
    api.downloads.search({ id }).then(([d]) => {
      if (!d) return;
      named(d.filename);
      if (d.state !== 'in_progress') finish(d);
    });
  });
}
/* A flaky connection (reset, refused, timed out...) is retried several times with a growing wait between tries,
 * instead of giving up (or only trying once more) like a real file problem would deserve.
 * file: { named: the name identifies the media, replace: whatever holds the name is not a whole file, tried: Map }.
 * A failed try can leave an empty file under the name it got: the next one replaces that instead of saving "x (1)". */
async function downloadFile(url, filename, file, tries) {
  tries = tries || 4;
  file = file || {};
  file.tried = file.tried || new Map();
  for (let a = 1; ; a++) {
    const mine = file.tried.get(filename);
    const target = mine ? filename.slice(0, filename.lastIndexOf('/') + 1) + mine : filename;
    const overwrite = !!(mine || file.replace);
    const r = await downloadOnce(url, target, { overwrite, skipIfThere: file.named && !overwrite });
    if (r.landed) file.tried.set(filename, r.landed);
    if (r.ok || r.already || r.error === 'USER_CANCELED' || a >= tries || !isNetworkError(r.error)) return r;
    await sleepBg(Math.min(45000, 4000 * 2 ** (a - 1))); // 4s, 8s, 16s, 32s...
  }
}

/* ---- what is on the disk right now ----
 * BinDown's own lists only know what THIS browser saved, and are gone when the add-on is removed: the disk decides.
 * An extension can't look into the Downloads folder, but it can ask for a name and see whether the browser had to
 * number it. Firefox does that with an empty file that is removed at once (about a tenth of a second); in Chrome,
 * where each such file would pop up in the download bubble, its download history answers here, and downloadOnce()
 * catches the rest. */
const isFirefox = (() => {
  try {
    return api.runtime.getURL('').startsWith('moz-extension:');
  } catch (e) {
    return false;
  }
})();
// -> how many files hold that name: 0 none, 1 "x.jpg", 2 "x.jpg" and "x(1).jpg"...
async function takenTimes(path) {
  const url = URL.createObjectURL(new Blob([]));
  try {
    const id = await api.downloads.download({ url, filename: path, conflictAction: 'uniquify', saveAs: false });
    const d = await new Promise((resolve) => {
      waiters.set(id, (r, item) => resolve(item));
      api.downloads.search({ id }).then(([x]) => x && x.state !== 'in_progress' && finish(x));
    });
    const n = Same.copyNumber(baseName(path), baseName(d.filename));
    await discard(id, path.slice(0, path.lastIndexOf('/') + 1) + baseName(d.filename));
    return n;
  } finally {
    URL.revokeObjectURL(url);
  }
}
const busyPaths = new Set(); // being saved right now (lower case)
/* Firefox: what holds this name -> { times, part }. Asked twice at the same moment (a post and its repost), the second
 * test would see the first one's empty test file "<name>.part", and take a whole file for a broken-off one: so both get
 * one answer. Such a test file can also come back for a moment after it was removed: a ".part" that was not there a
 * few seconds ago is ours. */
const probing = new Map(); // path (lower case) -> the answer on its way
const noPart = new Map(); // path (lower case) -> when it had no ".part"
function probe(path) {
  const k = path.toLowerCase();
  if (!probing.has(k))
    probing.set(k, (async () => {
      const times = await takenTimes(path);
      if (!times || Date.now() - (noPart.get(k) || 0) < 6000) return { times, part: false };
      const part = (await takenTimes(path + '.part')) > 0;
      if (noPart.size > 5000) noPart.clear();
      if (!part) noPart.set(k, Date.now());
      return { times, part };
    })().finally(() => probing.delete(k)));
  return probing.get(k);
}
// names in a folder -> { name: { have: true } | { replace: true } }, plus copies: how many numbered copies turned up.
// replace: nothing is there, or only a broken-off download (its "<name>.part" still exists) - save under exactly that
// name. A name that is left out: can't tell (always so in Chrome for a file its history doesn't know).
async function lookOnDisk(dir, names, fresh) {
  const out = {};
  let copies = 0;
  if (!isFirefox) {
    const there = new Set((await historyOf(dir, fresh)).filter((d) => d.exists !== false && d.fileSize !== 0).map((d) => baseName(d.filename).toLowerCase()));
    for (const n of names) if (there.has(clean(n).toLowerCase())) out[n] = { have: true };
    return { names: out, copies, dir };
  }
  const todo = names.slice();
  const worker = async () => {
    for (let n = todo.shift(); n !== undefined; n = todo.shift()) {
      const path = `${dir}/${clean(n)}`;
      try {
        if (busyPaths.has(path.toLowerCase())) {
          out[n] = { have: true };
          continue;
        }
        const { times, part } = await probe(path);
        copies += Math.max(times - 1, 0);
        out[n] = times && !part ? { have: true } : part ? { replace: true, part } : { replace: true };
      } catch (e) {} // can't tell: download it (downloadOnce still notices a taken name)
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { names: out, copies, dir };
}
async function onDisk({ folder, names, fresh }) {
  const dir = await dirOf(folder);
  const r = await lookOnDisk(dir, names || [], fresh);
  // saved under another ending than asked for (a video called .gif)? The record knows
  const not = (names || []).filter((n) => !(r.names[n] || {}).have);
  const rows = not.length && globalThis.BDRecord ? await BDRecord.get(not.map((n) => `${dir}/${clean(n)}`)).catch(() => []) : [];
  const other = new Map();
  rows.forEach((x, i) => x && x.state === 'ok' && x.as && other.set(not[i], x.as));
  if (other.size) {
    const there = (await lookOnDisk(dir, [...other.values()], fresh)).names;
    for (const [n, as] of other) if ((there[as] || {}).have) r.names[n] = { have: true };
  }
  return r;
}

/* ---- the same picture/video under another name in the same folder (a re-upload, a repost) ----
 * files:<folder> -> { fingerprint: file name }. Only trusted while that file is really still there. */
let printChain = Promise.resolve();
const printKey = (dir) => 'files:' + dir.toLowerCase();
function rememberPrint(dir, print, name) {
  printChain = printChain
    .then(async () => {
      const k = printKey(dir);
      const o = (await api.storage.local.get(k))[k] || {};
      o[print] = name;
      await api.storage.local.set({ [k]: o });
    })
    .catch(() => {});
  return printChain;
}
// -> the name this media already has in the folder, or null
async function sameInFolder(dir, print) {
  if (!print) return null;
  const k = printKey(dir);
  const name = ((await api.storage.local.get(k))[k] || {})[print];
  return name && ((await lookOnDisk(dir, [name], true)).names[name] || {}).have ? name : null;
}
// Fingerprint of a file about to be saved, and what it really is ('gif', 'mp4'...), whatever its address says. For an
// address only its first 64 KB is asked for. print: null: can't tell.
const NOTHING = { print: null, kind: '' };
async function headOf(f) {
  try {
    const blob = f.blob || (f.dataUrl && (await (await fetch(f.dataUrl)).blob()));
    if (blob) return { print: await Same.printOfBlob(blob), kind: Same.kind(await blob.slice(0, 32).arrayBuffer()) };
    if (!/^https?:/.test(f.url)) return NOTHING;
    const stop = new AbortController();
    const t = setTimeout(() => stop.abort(), 8000);
    try {
      const res = await fetch(f.url, { headers: { Range: `bytes=0-${Same.HEAD - 1}` }, credentials: 'omit', signal: stop.signal });
      const total = res.status === 206 ? (/\/(\d+)\s*$/.exec(res.headers.get('content-range') || '') || [])[1] : res.status === 200 && !res.headers.get('content-encoding') && res.headers.get('content-length');
      if (!+total || !res.body) return NOTHING;
      const want = Math.min(Same.HEAD, +total);
      const head = new Uint8Array(want);
      const reader = res.body.getReader();
      let n = 0;
      while (n < want) {
        const { done, value } = await reader.read();
        if (done) return NOTHING;
        head.set(value.subarray(0, want - n), n);
        n += value.length;
      }
      return { print: await Same.print(head.buffer, +total), kind: Same.kind(head) };
    } finally {
      clearTimeout(t);
      stop.abort();
    }
  } catch (e) {
    return NOTHING;
  }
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

// Note the fingerprints of files that are in the folder already (from their addresses: 64 KB each)
async function learnPrints({ folder, files }) {
  const dir = await dirOf(folder);
  for (const f of files || []) {
    const { print } = await headOf(f);
    if (print) await rememberPrint(dir, print, clean(f.name));
  }
}
const saving = new Map(); // folder + fingerprint -> settles when that file is done
// named: file names identify the media (they carry the site's own post id), so a taken name means "already saved"
async function handleDownload({ folder, files, record, named, post }) {
  const s = await getSettings();
  const dir = [s.rootFolder, ...String(folder || 'misc').split('/')].map(clean).join('/');
  const myEpoch = epoch;
  const rows = await trackStart(dir, folder, files, { record, named, post });
  const results = await Promise.all(
    files.map(async (f, i) => {
      const r = await saveOne(f).catch((e) => ({ ok: false, error: String((e && e.message) || e), optional: !!f.optional }));
      await trackEnd(rows[i], f, r);
      return r;
    })
  );
  async function saveOne(f) {
      await acquire(Math.max(1, Math.min(6, s.fileConcurrency)));
      // A file carrying a Blob (not a url) must become a blob: URL HERE, in the background's own context - one
      // created in a content script's page can't be read back by chrome.downloads.download(), which runs here.
      let objUrl = null;
      let path = null;
      let turn = null;
      try {
        if (myEpoch !== epoch) return { ok: false, error: 'ABORTED', optional: true }; // job was cancelled while queued
        const { print, kind } = await headOf(f);
        // a web page (an error, a login) instead of the picture or video: as good as "no longer there"
        const junk = kind === 'text' && Same.isMedia(f.name);
        const target = `${dir}/${Same.rightName(clean(f.name), kind)}`;
        if (print && !f.redo && !junk) {
          // the same media twice at the same moment: the second waits for the first, then finds it
          const key = printKey(dir) + '|' + print;
          while (saving.has(key)) await saving.get(key);
          let done;
          saving.set(key, new Promise((r) => (done = r)));
          turn = () => (saving.delete(key), done());
          if (await sameInFolder(dir, print)) return { ok: false, already: true, optional: !!f.optional };
        }
        path = target.toLowerCase();
        busyPaths.add(path);
        const file = { named: named && f.named !== false, replace: !!(f.replace || f.redo) };
        // made in the page (a converted GIF...): Chrome's messaging can't carry a Blob, so it arrives as a data: URL;
        // Firefox's can, and a Blob gets a blob: URL here (Chrome's service worker has no URL.createObjectURL)
        const url = f.dataUrl || (f.blob ? (objUrl = URL.createObjectURL(f.blob)) : f.url);
        let r = junk ? { ok: false, error: 'SERVER_BAD_CONTENT' } : await downloadFile(url, target, file, f.once ? 1 : 0); // (once: the check comes back to it later)
        if (r.error === 'USER_CANCELED') {
          abortAll(); // a Save dialog was dismissed: stop everything, never re-prompt
          return { ...r, optional: false };
        }
        // downloadFile already retried a flaky connection several times; this is one more try for anything else
        // (a transient disk/permission hiccup). Not for a definite answer from the server (404, 403...): asking
        // again for the same address just gets the same answer.
        if (!r.ok && !r.already && !f.optional && !f.once && myEpoch === epoch && !isNetworkError(r.error) && !isServerAnswer(r.error)) r = await downloadFile(url, target, file);
        // Other addresses for the same picture/video (the original file is sometimes gone, while the copy
        // the page actually shows still exists) - tried in order, only after the main address has failed.
        for (const alt of (!f.blob && !f.dataUrl && f.fallbacks) || []) {
          if (r.ok || r.already || r.error === 'USER_CANCELED' || myEpoch !== epoch) break;
          r = await downloadFile(alt.url, `${dir}/${clean(alt.name || f.name)}`, file);
        }
        if (r.ok && print && r.landed) await rememberPrint(dir, print, r.landed);
        return { ...r, optional: !!f.optional };
      } finally {
        if (path) busyPaths.delete(path);
        if (turn) turn();
        release();
        if (objUrl) setTimeout(() => URL.revokeObjectURL(objUrl), 60000); // downloads.download() reads it asynchronously
      }
  }
  const ok = results.filter((r) => r.ok).length;
  const already = results.filter((r) => r.already).length;
  const failed = results.filter((r) => !r.ok && !r.already && !r.optional);
  const canceled = results.some((r) => r.error === 'USER_CANCELED');
  if (record && failed.length === 0 && ok + already > 0) await markDone(record);
  if (failed.length === 0 && ok + already > 0) {
    const keys = files.filter((f, i) => f.key && (results[i].ok || results[i].already)).map((f) => f.key);
    if (keys.length) await mediaMark({ keys });
  }
  return { ok, already, failed: failed.length, errors: failed.map((f) => explainError(f.error)), dir, canceled };
}

/* ---- files saved earlier through Downloads (when no folder was picked) ----
 * The browser's download history is the only view an extension gets of what's on disk here: what was saved into a
 * folder (even files deleted since, which still count as "already downloaded"), whether one still exists, and
 * deleting one BinDown saved. Paths are matched by their end: <rootFolder>/<folder>/<name>, any case, any separator. */
const dirOf = async (folder) => {
  const s = await getSettings();
  return [s.rootFolder, ...String(folder || 'misc').split('/')].map(clean).join('/');
};
const normPath = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
const historyIn = async (folder) => historyOf(await dirOf(folder), true);
const lately = new Map(); // folder -> { at, list }: during a long job the history is read again at most once a minute
async function historyOf(path, fresh) {
  const c = lately.get(path);
  if (!fresh && c && Date.now() - c.at < 60000) return c.list;
  const list = readHistory(path);
  lately.set(path, { at: Date.now(), list });
  return list;
}
async function readHistory(path) {
  const dir = '/' + normPath(path);
  const last = path.split('/').pop();
  const find = () => api.downloads.search({ query: [last], limit: 0 });
  const inDir = (d) => {
    const f = normPath(d.filename);
    return f.slice(0, f.lastIndexOf('/')).endsWith(dir);
  };
  // Chrome only re-checks whether files still exist when asked (and answers the first ask from what it knew before):
  // ask, give it a moment, ask again
  await find();
  await sleepBg(400);
  return (await find()).filter((d) => d.state === 'complete' && d.filename && inDir(d));
}
// -> [{ name, exists }] for everything ever saved into that folder
async function savedNames({ folder }) {
  return (await historyIn(folder)).map((d) => ({ name: baseName(d.filename), exists: d.exists !== false }));
}
async function removeSaved({ folder, name }) {
  const want = String(name).toLowerCase();
  let removed = 0;
  for (const d of await historyIn(folder)) {
    if (baseName(d.filename).toLowerCase() !== want || d.exists === false) continue;
    try {
      await api.downloads.removeFile(d.id);
      removed++;
    } catch (e) {}
    try {
      await api.downloads.erase({ id: d.id });
    } catch (e) {}
  }
  return { removed };
}
/* Numbered copies this browser itself saved earlier ("x.jpg", "x (1).jpg"), found in its download history, are deleted
 * when the folder is used again. Nothing can be read back here, so all of this has to hold: the plain-named file still
 * exists, the copy has exactly its size, and the name identifies the media (or both came from the same address).
 * (Firefox forgets its list on every restart: there, and for copies saved by another browser, the "Check my downloads" page.) */
async function removeKnownCopies({ folder, named }) {
  if ((await getSettings()).removeCopies === false) return { removed: 0 };
  const files = new Map();
  for (const d of await historyIn(folder)) if (d.exists !== false && d.fileSize > 0) files.set(baseName(d.filename).toLowerCase(), d);
  let removed = 0;
  for (const [name, d] of files) {
    const p = Same.parts(name);
    const first = p.n && files.get(p.stem + p.ext);
    if (!first || first.fileSize !== d.fileSize || !(named || (first.url && first.url === d.url))) continue;
    if (await discard(d.id, `${await dirOf(folder)}/${baseName(d.filename)}`)) removed++;
  }
  return { removed };
}
// A small text file written (overwritten) in place, then dropped from the download list so it doesn't clutter it.
async function writeText({ folder, name, text }) {
  const url = 'data:text/plain;charset=utf-8,' + encodeURIComponent(text);
  let id;
  try {
    id = await api.downloads.download({ url, filename: `${await dirOf(folder)}/${clean(name)}`, conflictAction: 'overwrite', saveAs: false });
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  const r = await new Promise((resolve) => {
    waiters.set(id, resolve);
    api.downloads.search({ id }).then(([d]) => d && d.state !== 'in_progress' && finish(d));
  });
  try {
    await api.downloads.erase({ id });
  } catch (e) {}
  return r;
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
//#full
 * Only these hosts, never with cookies. If one can't be reached directly (blocked / geo-restricted), the configured free
 * proxies are tried. Your logged-in requests are never sent through a proxy. */
const PUBLIC_HOSTS = new Set(['api.redgifs.com', 'cdn.syndication.twimg.com', 'syndication.twitter.com']);
//#store
//~  * Never with cookies. */
//#end
// fetch that gives up instead of hanging (geo-blocked hosts often just never answer)
function timedFetch(url, opts, ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return fetch(url, { ...opts, signal: c.signal }).finally(() => clearTimeout(t));
}
// The direct request itself, retried a few times with a longer timeout each try - a connection reset or a stall
// is often just transient, so don't treat it as "blocked" on the first hiccup.
async function fetchDirectRetry(url, headers, tries) {
  tries = tries || 3;
  for (let a = 1; ; a++) {
    const ms = 9000 + (a - 1) * 6000; // 9s, 15s, 21s...
    try {
      return await timedFetch(url, { headers: headers || {}, credentials: 'omit' }, ms);
    } catch (e) {
      const timedOut = e && e.name === 'AbortError';
      if (!(timedOut || e instanceof TypeError) || a >= tries) throw timedOut ? new Error(`did not answer within ${ms / 1000} seconds`) : e;
      await sleepBg(2500 * a);
    }
  }
}
//#full
async function fetchPublic({ url, headers, proxy, as }) {
//#store
//~ async function fetchPublic({ url, headers, as }) {
//#end
  const parse = async (res) => (as === 'text' ? res.text() : res.json());
  const host = new URL(url).hostname;
  let first;
  try {
    const res = await fetchDirectRetry(url, headers, 3);
    if (res.ok) return await parse(res);
    first = new Error(`HTTP ${res.status} from ${host}`);
    // 404/410/429... are real answers from the site; only 403/451/5xx or a network failure look like a block
    if (res.status !== 403 && res.status !== 451 && res.status < 500) throw first;
  } catch (e) {
    if (e === first && first && !/HTTP (403|451|5\d\d)/.test(first.message)) throw first;
    first = first || (/^did not answer/.test((e && e.message) || '') ? new Error(`${host} ${e.message} (blocked or geo-restricted?)`) : e);
  }
//#full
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
//#store
//~   throw first;
//#end
}
const handleFetchJson = (m) => fetchPublic({ ...m, as: 'json' });
const handleFetchText = (m) => fetchPublic({ ...m, as: 'text' });

/* ---- any website: which video addresses each tab has loaded ----
 * Players built on MediaSource only give the page a blob: address, so the real one is noted as it is requested.
 * Kept in memory and in session storage (this script is stopped when idle). Nothing is sent anywhere. */
const tabMedia = new Map(); // tabId -> Promise<[{ url, kind, size, frameId }]>
const sessionStore = () => api.storage.session;
function mediaOf(tabId) {
  if (!tabMedia.has(tabId)) {
    const key = 'seen:' + tabId;
    tabMedia.set(tabId, sessionStore() ? sessionStore().get(key).then((o) => o[key] || [], () => []) : Promise.resolve([]));
  }
  return tabMedia.get(tabId);
}
const keepMedia = (tabId, list) => sessionStore() && sessionStore().set({ ['seen:' + tabId]: list }).catch(() => {});
function forgetTab(tabId) {
  tabMedia.set(tabId, Promise.resolve([]));
  if (sessionStore()) sessionStore().remove('seen:' + tabId).catch(() => {});
}
// -> 'hls' | 'dash' | 'file' | null for a response
function mediaKind(url, mime, size) {
  let path;
  try {
    const u = new URL(url);
    if (/(^|\.)googlevideo\.com$/.test(u.hostname)) return null;
    path = u.pathname.toLowerCase();
  } catch (e) {
    return null;
  }
  mime = String(mime || '').split(';')[0].trim().toLowerCase();
  if (/mpegurl/.test(mime) || path.endsWith('.m3u8')) return 'hls';
  if (mime === 'application/dash+xml' || path.endsWith('.mpd')) return 'dash';
  if (/\.(ts|m4s|aac|vtt)$/.test(path) || mime === 'video/mp2t') return null; // pieces of a stream
  if (/^video\//.test(mime) || /\.(mp4|webm|mov|m4v)$/.test(path)) return size && size < 200 * 1024 ? null : /html|json|image/.test(mime) ? null : 'file';
  return null;
}
function noteResponse(d) {
  if (d.tabId < 0 || d.statusCode >= 400) return;
  const header = (name) => ((d.responseHeaders || []).find((x) => x.name.toLowerCase() === name) || {}).value;
  const range = /\/(\d+)\s*$/.exec(header('content-range') || '');
  const size = range ? +range[1] : +header('content-length') || 0;
  const kind = mediaKind(d.url, header('content-type'), size);
  if (!kind) return;
  mediaOf(d.tabId).then((list) => {
    if (list.some((x) => x.url === d.url && x.frameId === d.frameId)) return;
    list.push({ url: d.url, kind, size: kind === 'file' ? size : 0, frameId: d.frameId });
    if (list.length > 60) list.shift();
    keepMedia(d.tabId, list);
  });
}
if (api.webRequest) {
  api.webRequest.onHeadersReceived.addListener(noteResponse, { urls: ['http://*/*', 'https://*/*'], types: ['media', 'xmlhttprequest', 'other', 'object'] }, ['responseHeaders']);
  api.webRequest.onBeforeRequest.addListener((d) => d.tabId >= 0 && forgetTab(d.tabId), { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] });
  api.tabs.onRemoved.addListener(forgetTab);
}
async function mediaList(sender) {
  if (!sender.tab) return { items: [] };
  const all = await mediaOf(sender.tab.id);
  const mine = all.filter((x) => x.frameId === sender.frameId);
  // a player may load its video from a different frame than the one showing it
  return { items: (mine.length ? mine : all).slice(-12).reverse(), title: sender.tab.title || '' };
}
// Ask for a file the way the page showing it would (many video/picture servers check the Referer).
let refererChain = Promise.resolve();
function withReferer(url, referer, run) {
  const job = refererChain.then(async () => {
    const dnr = api.declarativeNetRequest;
    let added = false;
    if (dnr && /^https?:/.test(referer || '')) {
      const ref = new URL(referer);
      const value = new URL(url).origin === ref.origin ? ref.href : ref.origin + '/';
      await dnr.updateSessionRules({
        removeRuleIds: [1],
        addRules: [{ id: 1, priority: 1, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value }] }, condition: { tabIds: [-1], requestDomains: [new URL(url).hostname], resourceTypes: ['xmlhttprequest'] } }],
      });
      added = true;
    }
    try {
      return await run();
    } finally {
      if (added) await dnr.updateSessionRules({ removeRuleIds: [1] });
    }
  });
  refererChain = job.catch(() => {});
  return job;
}
// A playlist / manifest this tab really loaded (never an arbitrary address a page asks for)
async function fetchMediaText({ url, referer }, sender) {
  const seen = sender.tab ? await mediaOf(sender.tab.id) : [];
  const own = seen.some((x) => x.url === url) || new URL(url).origin === new URL(referer).origin;
  return withReferer(url, referer, async () => {
    const res = await timedFetch(url, { credentials: own ? 'include' : 'omit' }, 15000);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    if (!/^\s*(#EXTM3U|<\?xml|<MPD)/.test(text)) throw new Error('not a playlist');
    return text;
  });
}
const mediaType = ({ url, referer }) =>
  withReferer(url, referer, async () => {
    const res = await timedFetch(url, { method: 'HEAD', credentials: 'omit' }, 8000);
    return { mime: (res.headers.get('content-type') || '').split(';')[0] };
  });
/* ---- access to websites, and starting on tabs that are already open ----
 * Firefox leaves newly requested website access switched OFF (always so when an older BinDown is updated or reloaded),
 * and then nothing of BinDown appears on any page: say so, with a page that asks for it. */
const ALL_SITES = { origins: ['<all_urls>'] };
//#full
const OWN_MODULES = /^https?:\/\/([^/]*\.)?(instagram|facebook|pinterest|reddit|redgifs|twitter|x|bdsmlr)\.[a-z.]+\/|^https?:\/\/web\.whatsapp\.com\//i;
//#store
//~ const OWN_MODULES = /^https?:\/\/([^/]*\.)?(instagram|facebook|pinterest|reddit|twitter|x)\.[a-z.]+\/|^https?:\/\/web\.whatsapp\.com\//i;
//#end
async function startOnOpenTabs() {
  if (!api.scripting) return;
  for (const tab of await api.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
    if (OWN_MODULES.test(tab.url || '')) continue;
    api.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content/common/same.js', 'content/core.js', 'content/fs.js', 'content/common/streams.js', 'content/sites/generic.js'] }).catch(() => {});
  }
}
async function checkAccess(ask) {
  if (!api.permissions || !api.action) return;
  const has = await api.permissions.contains(ALL_SITES);
  api.action.setBadgeText({ text: has ? '' : '!' });
  if (has) return startOnOpenTabs();
  api.action.setBadgeBackgroundColor({ color: '#dc2626' });
  if (ask) await api.tabs.create({ url: api.runtime.getURL('popup/allow.html') });
}
if (api.runtime.onInstalled) {
  api.runtime.onInstalled.addListener(() => checkAccess(true));
  if (api.runtime.onStartup) api.runtime.onStartup.addListener(() => checkAccess(false));
  if (api.permissions && api.permissions.onAdded) api.permissions.onAdded.addListener(() => checkAccess(false));
}

/* ---- right-click > Download with BinDown (needs no website access) ---- */
function mediaName(url) {
  let name = '';
  let host = 'page';
  let ext = '';
  try {
    const u = new URL(url);
    host = u.hostname.replace(/^www\./, '') || host;
    name = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    ext = (u.searchParams.get('format') || u.searchParams.get('fm') || '').toLowerCase();
    if (ext === 'mp4') name = name.replace(/\.[a-z0-9]{2,4}$/i, ''); // Reddit: ".../x.gif?format=mp4" is a video, not a GIF
  } catch (e) {}
  return { host, name, ext: /^[a-z0-9]{2,4}$/.test(ext) ? ext : '' };
}
async function saveFromMenu(info) {
  const url = info.srcUrl || '';
  if (!/^https?:/.test(url)) return { ok: 0 };
//#store
//~   if (/^https?:\/\/([^/]*\.)?(youtube\.com|youtube-nocookie\.com|youtu\.be)\//.test(info.frameUrl || info.pageUrl || '')) return { ok: 0 };
//#end
  const { host, name, ext } = mediaName(url);
  const fallback = info.mediaType === 'video' ? 'mp4' : info.mediaType === 'audio' ? 'mp3' : 'jpg';
  const file = /\.[a-z0-9]{2,4}$/i.test(name) ? name : `${name || info.mediaType || 'file'}.${ext || fallback}`;
  return whileAwake(handleDownload({ folder: 'web/' + host, files: [{ url, name: file }] }));
}
if (api.contextMenus) {
  api.runtime.onInstalled.addListener(() => {
    api.contextMenus.removeAll(() => api.contextMenus.create({ id: 'bindown-save', title: 'Download with BinDown', contexts: ['image', 'video', 'audio'] }));
  });
  api.contextMenus.onClicked.addListener(async (info) => {
    const r = await saveFromMenu(info).catch(() => ({ ok: 0 }));
    // a player that hides the real address (blob:) can't be saved this way
    if (!r.ok && !r.already && api.action) {
      api.action.setBadgeText({ text: 'x' });
      setTimeout(() => checkAccess(false), 4000);
    }
  });
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const run = (p) => {
    p.then((r) => sendResponse(r === undefined ? {} : r)).catch((e) => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  };
  switch (msg && msg.type) {
    case 'bd:download':
      return run(whileAwake(handleDownload(msg)));
    case 'bd:markDone':
      return run(markDone(msg.record));
    case 'bd:abort':
      abortAll();
      sendResponse({});
      return;
    case 'bd:getDone':
      return run(getDone(msg));
    case 'bd:fetchJson':
      return run(whileAwake(handleFetchJson(msg)));
    case 'bd:fetchText':
      return run(whileAwake(msg.media ? fetchMediaText(msg, sender) : handleFetchText(msg)));
    case 'bd:mediaList':
      return run(mediaList(sender));
    case 'bd:mediaType':
      return run(whileAwake(mediaType(msg)));
    case 'bd:mediaSeen':
      return run(mediaSeen(msg));
    case 'bd:mediaMark':
      return run(mediaMark(msg));
    case 'bd:onDisk':
      return run(whileAwake(onDisk(msg)));
    case 'bd:removeCopies':
      return run(whileAwake(removeKnownCopies(msg)));
    case 'bd:sameSaved':
      return run(whileAwake(sameInFolder(msg.dir, msg.print).then((name) => ({ name }))));
    case 'bd:remember':
      return run(rememberPrint(msg.dir, msg.print, msg.name));
    case 'bd:learn':
      return run(whileAwake(learnPrints(msg)));
//#full
    case 'bd:toGif': // Firefox: the page hands over the clip, the background's workers convert it
      return run(whileAwake(globalThis.BDGifs ? BDGifs.make(msg.blob) : Promise.resolve({ status: 'failed', error: 'no converter here' })));
//#end
    case 'bd:repairs':
      return run(repairsFor(msg));
    case 'bd:repairFailed':
      return run(repairFailed(msg));
    case 'bd:tracked':
      return run(whileAwake(tracked(msg)));
    case 'bd:check':
      return run(whileAwake((async () => ({ ...(msg.history ? await readBrowserHistory() : {}), ...(await checkNow()) }))()));
    case 'bd:openCleaner':
      return run(api.tabs.create({ url: api.runtime.getURL('clean/clean.html') }).then(() => ({})));
    case 'bd:savedNames':
      return run(savedNames(msg));
    case 'bd:removeSaved':
      return run(removeSaved(msg));
    case 'bd:writeText':
      return run(whileAwake(writeText(msg)));
    case 'bd:imgSeen':
      return run(imgSeen(msg));
    case 'bd:imgForget':
      return run(imgForget(msg));
    case 'bd:sleep':
      setTimeout(() => sendResponse({}), Math.min(msg.ms || 0, 120000));
      return true;
  }
});
// (last: it uses what is defined above)
if (typeof importScripts === 'function') importScripts('repair.js', 'jobs.js');
