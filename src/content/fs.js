/* Folder mode (Chrome/Edge): you pick a folder once, then BinDown writes files straight into it - no Save dialogs,
 * no dependence on the browser's "Ask where to save each file" setting. Uses the File System Access API.
 * The folder handle is kept only in memory in this page (never in the page's storage, where the site's own scripts
 * could reach it), so it is asked for again after a page reload. Firefox has no such API and keeps using Downloads. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  if (!BD || BD.fs) return;
  const U = BD.util;
  const Same = g.BDSame;
  const supported = typeof g.showDirectoryPicker === 'function';
  let root = null;

  const granted = async (h) => {
    try {
      return (await h.queryPermission({ mode: 'readwrite' })) === 'granted';
    } catch (e) {
      return false;
    }
  };

  async function dirFor(path) {
    let d = root;
    for (const part of String(path || 'misc').split('/')) d = await d.getDirectoryHandle(U.clean(part), { create: true });
    return d;
  }
  async function findDir(path) {
    if (!root) return null;
    let d = root;
    try {
      for (const part of String(path || 'misc').split('/')) d = await d.getDirectoryHandle(U.clean(part));
      return d;
    } catch (e) {
      if (e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return null;
      throw e;
    }
  }
  async function uniqueName(dir, name) {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 0; ; i++) {
      const n = i ? `${stem} (${i})${ext}` : name;
      try {
        await dir.getFileHandle(n);
      } catch (e) {
        if (e.name === 'NotFoundError') return n;
        throw e;
      }
    }
  }
  const fileIn = async (dir, name) => {
    try {
      return await (await dir.getFileHandle(name)).getFile();
    } catch (e) {
      if (e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return null;
      throw e;
    }
  };
  // Every file of a folder and its size, read once per page and kept up to date as BinDown saves into it
  const listings = new Map(); // folder path (lower case) -> Promise<Map(name -> size)>
  const listingOf = (folder, dir) => {
    const k = String(folder || 'misc').toLowerCase();
    if (!listings.has(k))
      listings.set(
        k,
        (async () => {
          const m = new Map();
          for await (const [name, h] of dir.entries()) if (h.kind === 'file') m.set(name, (await h.getFile()).size);
          return m;
        })()
      );
    return listings.get(k);
  };
  // -> { was: 'saved' | 'already', name } (already: the folder has it, by name, or - whatever its name - by every byte of it)
  async function writeOne(dir, f, folder, named) {
    let body = null;
    let fileName = f.name;
    if (!f.blob) {
      // other addresses for the same picture/video (a lower quality...) are tried in order when the server refuses one
      let status = 0;
      for (const alt of [f, ...(f.fallbacks || [])]) {
        const res = await fetch(alt.url, { credentials: 'omit' });
        if (res.ok) {
          body = res.body;
          // a video called .gif gets the ending that fits
          fileName = Same.rightName(alt.name || f.name, { 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/gif': 'gif' }[(res.headers.get('content-type') || '').split(';')[0]]);
          break;
        }
        status = status || res.status;
        if (res.body) res.body.cancel().catch(() => {});
      }
      if (!body) throw new Error('HTTP ' + status);
    }
    const plain = U.clean(fileName);
    const there = await fileIn(dir, plain);
    if (named && there && there.size && !f.redo) {
      if (body) body.cancel().catch(() => {});
      return { was: 'already', name: plain };
    }
    // (an empty file is what a broken-off download left: it is replaced)
    const name = there && (!there.size || f.redo) ? plain : await uniqueName(dir, plain);
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    try {
      if (f.blob) {
        await w.write(f.blob);
        await w.close();
      } else await body.pipeTo(w);
    } catch (e) {
      try {
        await w.abort();
      } catch (_) {}
      try {
        await dir.removeEntry(name);
      } catch (_) {}
      throw e;
    }
    if (f.redo) {
      // the broken file this one stands in for, if that had another ending
      const old = U.clean(f.was || f.name);
      if (old !== name) await dir.removeEntry(old).catch(() => {});
      return { was: 'saved', name };
    }
    // the same picture/video may be here under another name (a re-upload, a repost): then this one goes again
    const listing = await listingOf(folder, dir);
    const mine = await fileIn(dir, name);
    for (const [other, size] of listing) {
      if (!mine || !mine.size || size !== mine.size || other === name) continue;
      const twin = await fileIn(dir, other);
      if (!twin || !(await Same.sameBytes(twin, mine))) continue;
      await dir.removeEntry(name);
      return { was: 'already', name: other };
    }
    if (mine) listing.set(name, mine.size);
    return { was: 'saved', name };
  }

  BD.fs = {
    supported,
    get name() {
      return root ? root.name : null;
    },
    // true when files can be written right now without any prompt
    async active() {
      return !!root && (await granted(root));
    },
    // Call from a click handler. Re-uses the chosen folder, or asks for one. Returns { ok, error? }.
    async ready(askIfMissing) {
      if (!supported) return { ok: false };
      if (root) {
        if (await granted(root)) return { ok: true };
        try {
          if ((await root.requestPermission({ mode: 'readwrite' })) === 'granted') return { ok: true };
        } catch (e) {}
        root = null;
      }
      if (!askIfMissing) return { ok: false };
      try {
        listings.clear();
        root = await g.showDirectoryPicker({ id: 'bindown', mode: 'readwrite', startIn: 'downloads' });
        return { ok: true };
      } catch (e) {
        if (e && e.name === 'SecurityError')
          return {
            ok: false,
            error:
              "Chrome doesn't allow choosing your Downloads, Documents or Desktop folder itself. Make a new folder inside it (for example Downloads\\BinDown), run Download all again and pick that one.",
          };
        return { ok: false }; // dialog closed: fall back to the normal Downloads folder
      }
    },
    forget() {
      root = null;
      listings.clear();
    },

    // ---- reading back what is already in a folder (never creates the folder just to look) ----
    // -> [{ name, exists: true }] of the files directly inside root/<folder>, [] if there is no such folder
    async names(folder) {
      const d = await findDir(folder);
      const out = [];
      if (d) for await (const [name, h] of d.entries()) if (h.kind === 'file') out.push({ name, exists: true });
      return out;
    },
    // which of these names the folder already has (an empty file doesn't count) -> { name: { have: true } }
    async onDisk(folder, names) {
      const d = await findDir(folder);
      const out = {};
      for (const n of (d && names) || []) {
        const file = await fileIn(d, U.clean(n));
        if (file && file.size) out[n] = { have: true };
      }
      return { names: out, copies: 0, dir: `${root.name}/${folder}` };
    },
    // Delete files whose every byte is the same as another file's in this folder (the plain-named / oldest one stays)
    async removeCopies(folder) {
      const d = await findDir(folder);
      if (!d) return { removed: 0 };
      const files = [];
      for await (const [name, h] of d.entries()) if (h.kind === 'file' && name !== BD.LEDGER) files.push({ name, file: await h.getFile() });
      let removed = 0;
      for (const group of await Same.findCopies(files))
        for (const c of group.copies)
          try {
            await d.removeEntry(c.name);
            removed++;
          } catch (e) {}
      if (removed) listings.delete(String(folder || 'misc').toLowerCase());
      return { removed };
    },
    async readText(folder, name) {
      const d = await findDir(folder);
      if (!d) return null;
      try {
        return await (await (await d.getFileHandle(name)).getFile()).text();
      } catch (e) {
        if (e && e.name === 'NotFoundError') return null;
        throw e;
      }
    },
    async writeText(folder, name, text) {
      const w = await (await (await dirFor(folder)).getFileHandle(name, { create: true })).createWritable();
      await w.write(new Blob([text], { type: 'text/plain' }));
      await w.close();
      return { ok: true };
    },
    async remove(folder, name) {
      const d = await findDir(folder);
      if (!d) return { removed: 0 };
      try {
        await d.removeEntry(name);
        return { removed: 1 };
      } catch (e) {
        return { removed: 0 };
      }
    },

    // Same result shape as the background 'bd:download': { ok, failed, errors, dir }.
    // Throws an error with .fallback = true when files can't be fetched from this page (e.g. CORS) so the caller can use Downloads.
    async save(post) {
      if (!root) throw Object.assign(new Error('no folder'), { fallback: true });
      let dir;
      try {
        dir = await dirFor(post.folder);
      } catch (e) {
        return { ok: 0, failed: 1, errors: [e.message], dir: '', stop: 'BinDown lost access to the folder - run Download all again and re-select it.' };
      }
      let ok = 0;
      let already = 0;
      let net = false;
      const errors = [];
      const told = []; // for the record of all downloads
      const tell = (f, r) => told.push({ name: f.name, url: f.url, fallbacks: f.fallbacks, was: f.was, ...r });
      for (const f of post.files) {
        try {
          const r = await writeOne(dir, f, post.folder, BD.namedById(post, f));
          if (r.was === 'already') already++;
          else ok++;
          tell(f, { ok: true, as: r.name });
        } catch (e) {
          if (f.optional) continue;
          tell(f, { error: (e && e.message) || String(e) });
          if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError'))
            return { ok, already, failed: 1, errors: [e.message], dir: '', stop: 'BinDown lost permission to write to the folder - run Download all again and re-select it.' };
          if (e instanceof TypeError) net = true; // fetch blocked / network
          errors.push((e && e.message) || String(e));
        }
      }
      if (net && ok + already === 0) throw Object.assign(new Error(errors[0] || 'fetch failed'), { fallback: true });
      const rec = BD.recordFor(post);
      await BD.send({ type: 'bd:tracked', dir: `${root.name}/${post.folder}`, folder: post.folder, files: told, record: rec, post: { platform: post.platform, id: post.id, owner: post.owner } }).catch(() => {});
      if (rec && !errors.length && ok + already > 0) await BD.send({ type: 'bd:markDone', record: rec }).catch(() => {});
      if (!errors.length && ok + already > 0) {
        // remember which media we saved, so the same picture/video in another post (repost, retweet) isn't saved twice
        const keys = post.files.map((f) => f.key || BD.util.mediaKey(f.url)).filter(Boolean);
        if (keys.length) await BD.send({ type: 'bd:mediaMark', keys }).catch(() => {});
      }
      return { ok, already, failed: errors.length ? 1 : 0, errors, dir: `${root.name}/${post.folder}` };
    },
  };
})(globalThis);
