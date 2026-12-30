/* BinDown's background, second part: keeps the record (record.js) of every file being saved, and sees to it that what
 * failed is tried again - by itself, also after the browser was closed. Runs in the same scope as background.js.
 *
 * Every quarter of an hour, and a minute after the browser starts:
 *   - downloads that were cut off (browser closed, connection lost) are looked up, and tried again if need be;
 *   - an address that no longer works (Instagram's, for example, expire within a day or so) can't be renewed from here:
 *     such files wait until a tab of that site is open, whose BinDown asks the site for the post again (see core.js).
 * A file you deleted yourself is never brought back: only what failed is tried again. */
const Rec = globalThis.BDRecord;
const RUN = Math.random().toString(36).slice(2); // this run of the background
const MINUTE = 60000;
const CHECK_MINUTES = 15;
const RETRIES = 6; // tries of one address
const quietly = (p) => Promise.resolve(p).catch(() => {}); // the record must never get in the way of a download

/* ---- keeping the record ---- */
// Files about to be saved -> their rows (what was known about them before is kept in `was`)
async function trackStart(dir, folder, files, { record, named, post }) {
  try {
    const before = await Rec.get(files.map((f) => `${dir}/${clean(f.name)}`));
    const rows = files.map((f, i) => {
      const old = before[i] || {};
      const it = Rec.whatIs(folder, f.name) || {};
      const platform = (post && post.platform) || it.platform || '';
      const id = (post && post.id) || it.id || '';
      return {
        path: Rec.key(`${dir}/${clean(f.name)}`), dir, folder: folder || 'misc', name: clean(f.name), state: 'busy', run: RUN, at: Date.now(),
        platform, id: String(id), owner: (post && post.owner) || it.owner || '', post: `${platform}|${id}`,
        url: f.url || '', alts: f.fallbacks, named: !!(named && f.named !== false), redo: !!f.redo, rec: record || old.rec, tries: old.tries || 0, asks: old.asks || 0,
        was: old.state && old.state !== 'ok' && old.state !== 'busy' ? { ...old, was: undefined } : undefined,
      };
    });
    await Rec.put(rows.filter((_, i) => !files[i].optional));
    return rows;
  } catch (e) {
    return [];
  }
}
// What came of one of them. r: { ok } | { already } | { error }
async function trackEnd(row, f, r) {
  if (!row) return;
  if (r.ok || r.already) {
    const as = r.landed && r.landed !== row.name ? r.landed : undefined;
    // the broken file this one stands in for (another ending: x.mp4 for x.gif) is taken away
    const old = f.was && clean(f.was) !== (as || row.name) ? clean(f.was) : f.redo && as && !Same.copyNumber(row.name, as) ? row.name : null;
    if (old) {
      await quietly(removeByName(`${row.dir}/${old}`));
      if (old !== row.name) await quietly(Rec.drop([`${row.dir}/${old}`]));
    }
    // (a "<name>.part" left beside it would make a good file look broken off the next time)
    if (f.part && r.ok) await quietly(removeByName(`${row.dir}/${row.name}.part`));
    return quietly(Rec.put([{ ...row, state: 'ok', as, was: undefined, redo: undefined, error: undefined, url: undefined, alts: undefined, at: Date.now() }]));
  }
  if (f.optional) return;
  if (/^(ABORTED|USER_)/.test(r.error || '')) return quietly(row.was ? Rec.put([row.was]) : Rec.drop([row.path])); // you stopped it: not a failure
  return quietly(Rec.put([afterFailure(row, r.error)]));
}
function afterFailure(row, error) {
  const n = (row.tries || 0) + 1;
  const next = Date.now() + Math.min(12 * 60, 5 * 2 ** (n - 1)) * MINUTE; // 5 min, 10, 20 ... 12 hours
  const out = { ...row, was: undefined, tries: n, error: String(error || 'failed'), at: Date.now(), next };
  if (row.url && !isServerAnswer(error) && n <= RETRIES) return { ...out, state: 'retry' };
  return afterAsking(out, !(row.id && Rec.sites.includes(row.platform)));
}
// Ask the site for the post (again): at once the first time, then after 1, 2, 4 hours; then give up
function afterAsking(row, final) {
  const asks = (row.asks || 0) + 1;
  return { ...row, asks, tries: 0, state: final || asks > 4 ? 'gone' : 'ask', next: Date.now() + (asks > 1 ? 30 * 2 ** (asks - 1) * MINUTE : 0) };
}
// Delete Downloads/<path>, whoever saved it. Firefox: an empty file is "downloaded" over it, and that download removed.
// (Chrome can only delete what is in its own history.)
async function removeByName(path) {
  if (isFirefox) {
    const url = URL.createObjectURL(new Blob([]));
    try {
      const r = await downloadOnce(url, path, { overwrite: true });
      return r.ok ? discard(r.id, path) : false;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const at = path.lastIndexOf('/');
  const name = path.slice(at + 1).toLowerCase();
  for (const d of await historyOf(path.slice(0, at), true)) if (d.exists !== false && baseName(d.filename).toLowerCase() === name) return discard(d.id, path);
  return false;
}
// All files of a post are there now: "Download all" can skip it
async function postDone(row) {
  if (!row.rec) return;
  if ((await Rec.ofPost(row.post)).every((r) => r.state === 'ok')) await markDone(row.rec);
}

/* ---- trying again ---- */
let checking = null;
const checkNow = () => (checking = checking || whileAwake(check()).catch(() => ({})).finally(() => (checking = null)));
async function check() {
  if ((await getSettings()).autoRepair === false) return { tried: 0, saved: 0 };
  // cut off: this background was stopped or the browser closed while they were being saved
  for (const row of await Rec.list('busy')) {
    if (row.run === RUN) continue;
    const known = row.url ? (await api.downloads.search({ url: row.url }).catch(() => [])).filter((d) => Same.parts(baseName(d.filename)).stem.toLowerCase() === Same.parts(row.name).stem.toLowerCase()) : [];
    if (known.some((d) => d.state === 'in_progress')) continue; // the browser is still at it
    if (known.some((d) => d.state === 'complete' && d.exists !== false && d.fileSize !== 0)) await Rec.put([{ ...row, state: 'ok' }]);
    else if (row.url) await Rec.put([{ ...row, state: 'retry', next: 0, error: 'cut off' }]);
    else await Rec.put([{ ...afterFailure(row, 'cut off') }]);
  }
  const due = (await Rec.list('retry')).filter((r) => !(r.next > Date.now())).slice(0, 200);
  let saved = 0;
  const worker = async () => {
    for (let row = due.shift(); row; row = due.shift()) if (await quietly(again(row))) saved++;
  };
  const tried = due.length;
  await Promise.all([worker(), worker()]);
  return { tried, saved };
}
async function again(row) {
  let look = {};
  if (!row.redo && row.named) {
    look = (await lookOnDisk(row.dir, [row.name], true)).names[row.name] || {};
    if (look.have) return Rec.put([{ ...row, state: 'ok' }]).then(() => postDone(row)); // there after all
  }
  const f = { name: row.name, url: row.url, fallbacks: row.alts, redo: row.redo, replace: row.named, part: look.part, named: row.named, once: true };
  const r = await handleDownload({ folder: row.folder, files: [f], named: row.named, post: { platform: row.platform, id: row.id, owner: row.owner } });
  if (!r.ok && !r.already) return false;
  await postDone(row);
  return true;
}

/* ---- files that need the site's help: handed to a tab of that site, a few posts at a time ---- */
async function repairsFor({ platforms }) {
  if ((await getSettings()).autoRepair === false) return { posts: [] };
  const now = Date.now();
  const posts = new Map();
  const taken = [];
  for (const row of await Rec.list('ask')) {
    if (row.next > now || !(platforms || []).includes(row.platform)) continue;
    const k = row.post + '|' + row.dir;
    if (!posts.has(k)) {
      if (posts.size >= 8) continue;
      posts.set(k, { platform: row.platform, id: row.id, owner: row.owner, folder: row.folder, record: row.rec, names: [] });
    }
    posts.get(k).names.push(row.name);
    taken.push({ ...row, next: now + 15 * MINUTE }); // (so that a second tab doesn't do the same)
  }
  await Rec.put(taken);
  return { posts: [...posts.values()] };
}
// The site was asked, and couldn't give these files. final: it said the post is gone.
async function repairFailed({ folder, names, error, final }) {
  const dir = await dirOf(folder);
  const rows = (await Rec.get((names || []).map((n) => `${dir}/${clean(n)}`))).filter((r) => r && r.state !== 'ok');
  await Rec.put(rows.map((r) => afterAsking({ ...r, asks: r.asks || 1, error: String(error || 'not found'), at: Date.now() }, final)));
}
// Files another part saved by itself (Chrome's folder mode): [{ name, ok, error, as }]
async function tracked({ dir, folder, files, record, post }) {
  const rows = await trackStart(dir, folder, files, { record, named: true, post });
  // (only that tab can write into the chosen folder: what failed waits for a tab of the site; `was` is dealt with already)
  for (let i = 0; i < files.length; i++) await trackEnd(rows[i] && { ...rows[i], url: '' }, { ...files[i], was: undefined }, files[i].ok ? { ok: true, landed: files[i].as } : { error: files[i].error });
}

/* ---- the browser's own download history, read once: what failed before there was a record ----
 * Chrome keeps all of it; Firefox only shows an extension what was downloaded since it started. */
async function readBrowserHistory() {
  const s = await getSettings();
  const root = '/' + clean(s.rootFolder).toLowerCase() + '/';
  const best = new Map();
  for (const d of await api.downloads.search({ limit: 0 })) {
    const f = String(d.filename || '').replace(/\\/g, '/');
    const at = f.toLowerCase().lastIndexOf(root);
    if (at < 0 || !/^https?:/.test(d.url || '')) continue;
    const rel = f.slice(at + root.length);
    const cut = rel.lastIndexOf('/');
    if (cut < 0) continue;
    const p = Same.parts(rel.slice(cut + 1));
    const path = `${clean(s.rootFolder)}/${rel.slice(0, cut)}/${p.stem}${p.ext}`;
    const good = d.state === 'complete' && d.fileSize !== 0;
    if (!best.has(path) || good) best.set(path, { d, good, folder: rel.slice(0, cut), name: p.stem + p.ext });
  }
  const paths = [...best.keys()];
  const known = await Rec.get(paths);
  const rows = [];
  paths.forEach((path, i) => {
    const { d, good, folder, name } = best.get(path);
    if (known[i] || d.state === 'in_progress' || /^USER_/.test(d.error || '')) return;
    const it = Rec.whatIs(folder, name) || { platform: '', id: '', owner: '' };
    const row = { path: Rec.key(path), dir: path.slice(0, path.lastIndexOf('/')), folder, name, ...it, post: `${it.platform}|${it.id}`, named: !!it.platform, at: Date.now(), tries: 0 };
    rows.push(good ? { ...row, state: 'ok', size: d.fileSize } : { ...row, state: 'retry', url: d.url, next: 0, error: d.error || 'empty file' });
  });
  await Rec.put(rows);
  return { found: rows.length, failed: rows.filter((r) => r.state !== 'ok').length };
}
async function firstLook() {
  const { mapped } = await api.storage.local.get('mapped');
  if (mapped) return;
  await readBrowserHistory();
  await api.storage.local.set({ mapped: Date.now() });
}

/* ---- waking up ---- */
if (api.alarms) {
  api.alarms.onAlarm.addListener((a) => a.name === 'bd-check' && quietly(firstLook()).then(checkNow));
  api.alarms.get('bd-check').then((a) => a || api.alarms.create('bd-check', { delayInMinutes: 1, periodInMinutes: CHECK_MINUTES }));
}
