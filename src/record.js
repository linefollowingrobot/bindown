/* BinDown's record: one row for every file it saves (or finds in the folder), kept in this browser's own database, so
 * that a download that broke off is still known after the tab, the browser or the computer was closed.
 *
 * row: { path (the key: "bindown/reddit/pics/x.gif", lower case), dir, name, state, post ("reddit|abc123"), platform,
 *        id, owner, folder, url, alts, named, redo, rec, run, at, tries, next, error, as, size }
 * state: busy   being saved right now (by the background with the id `run`)
 *        ok     saved
 *        retry  failed; the same address is tried again at `next`
 *        ask    the address is dead or unknown: the site has to be asked for the post again, by a tab of that site
 *        gone   given up; `error` says why
 * redo: what is on the disk under that name is wrong or broken, so it may be written over. */
(function (g) {
  'use strict';
  if (g.BDRecord) return;
  let opened = null;
  const open = () =>
    (opened =
      opened ||
      new Promise((resolve, reject) => {
        const q = g.indexedDB.open('bindown', 1);
        q.onupgradeneeded = () => {
          const s = q.result.createObjectStore('files', { keyPath: 'path' });
          s.createIndex('state', 'state');
          s.createIndex('post', 'post');
        };
        q.onsuccess = () => resolve(q.result);
        q.onerror = () => ((opened = null), reject(q.error));
      }));
  async function use(mode, fn) {
    const t = (await open()).transaction('files', mode);
    const r = fn(t.objectStore('files'));
    await new Promise((resolve, reject) => {
      t.oncomplete = resolve;
      t.onerror = t.onabort = () => reject(t.error);
    });
    return r && r.map ? r.map((q) => q.result) : r && r.result;
  }
  const key = (path) => String(path).replace(/\\/g, '/').toLowerCase();

  // Which site and post a file belongs to, from where it is: "reddit/pics", "abc123_Title_2.gif" -> { platform, id, owner }
  const NAMES = {
    reddit: /^([a-z0-9]{4,10})_/i,
//#full
    bdsmlr: /^(\d{3,})_/,
//#end
    twitter: /_(\d{8,20})(?:_\d+)?$/,
    pinterest: /^(\d{6,})(?:_\d+)?$/,
//#full
    redgifs: /^([a-z0-9]{6,})(?:_sd)?$/i,
//#end
    instagram: /^(?:\d{4}-\d\d-\d\d_)?([\w-]{6,}?)(?:_\d+of\d+)?$/,
  };
  const OTHER = /^(web|facebook|stories|whatsapp|misc)(\/|$)/i;
  function whatIs(folder, name) {
    const [top, ...rest] = String(folder || '').split('/');
    const platform = NAMES[top.toLowerCase()] && rest.length ? top.toLowerCase() : top && !rest.length && !OTHER.test(folder) && !NAMES[top.toLowerCase()] ? 'instagram' : '';
    if (!platform) return null;
    const m = NAMES[platform].exec(String(name).replace(/\.[^.]*$/, '').replace(/ ?\(\d+\)$/, ''));
    return m ? { platform, id: m[1], owner: platform === 'instagram' ? top : rest.join('/') } : null;
  }

  g.BDRecord = {
    key,
    whatIs,
    sites: Object.keys(NAMES), // whose posts can be asked for again
    put: (rows) => use('readwrite', (s) => void rows.forEach((r) => s.put(r))),
    get: (paths) => use('readonly', (s) => paths.map((p) => s.get(key(p)))),
    drop: (paths) => use('readwrite', (s) => void paths.forEach((p) => s.delete(key(p)))),
    list: (state, limit) => use('readonly', (s) => s.index('state').getAll(state, limit || undefined)),
    ofPost: (post) => use('readonly', (s) => s.index('post').getAll(post)),
    clear: () => use('readwrite', (s) => void s.clear()),
    async counts() {
      const states = ['busy', 'ok', 'retry', 'ask', 'gone'];
      const n = await use('readonly', (s) => states.map((x) => s.index('state').count(x)));
      return Object.fromEntries(states.map((x, i) => [x, n[i]]));
    },
  };
})(globalThis);
