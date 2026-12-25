/* "Clean up duplicates": deletes byte-for-byte copies inside each folder BinDown saved into.
 * Chrome: the page gets the chosen folder itself (File System Access API). Firefox has no such API: choosing a folder
 * only lets the page read it. There, a file is deleted by letting Firefox "download" an empty file over it and then
 * removing that download - which works only inside Downloads/<root folder>, so the page first makes sure that the chosen
 * folder really is that one. */
(function (g) {
  'use strict';
  const api = g.browser ?? g.chrome;
  const Same = g.BDSame;
  const $ = (id) => document.getElementById(id);
  const picker = typeof g.showDirectoryPicker === 'function';
  const LEDGER = 'bindown-downloaded.txt';
  const n = (x, one, many) => `${x.toLocaleString()} ${x === 1 ? one : many || one + 's'}`;
  const size = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(b / 1e6, 0.1).toFixed(1) + ' MB');
  const status = (t, bad) => {
    $('status').textContent = t;
    $('status').className = bad ? 'bad' : '';
  };
  const progress = (part) => {
    $('bar').hidden = part == null;
    if (part != null) $('fill').style.width = Math.round(part * 100) + '%';
  };
  const rootFolder = async () => ((await api.storage.local.get('settings')).settings || {}).rootFolder || 'BinDown';

  /* ---- finding ---- */
  // files: [{ folder, name, file }] -> { extras: [{ folder, name, size, keep, print }], empty: [{ folder, name }] }
  async function scan(files, onProgress) {
    const byFolder = new Map();
    for (const f of files) {
      if (f.name === LEDGER) continue;
      if (!byFolder.has(f.folder)) byFolder.set(f.folder, []);
      byFolder.get(f.folder).push(f);
    }
    const extras = [];
    const empty = [];
    let done = 0;
    const todo = [...byFolder];
    const worker = async () => {
      for (let x = todo.shift(); x; x = todo.shift()) {
        const [folder, list] = x;
        for (const group of await Same.findCopies(list)) for (const c of group.copies) extras.push({ folder, name: c.name, size: c.file.size, keep: group.keep });
        for (const f of Same.emptyLeftovers(list)) empty.push({ folder, name: f.name });
        done += list.length;
        if (onProgress) onProgress(done / files.length);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return { extras, empty };
  }

  /* ---- Chrome: the folder itself ---- */
  async function fromHandle(root) {
    const files = [];
    const dirs = new Map();
    await (async function walk(dir, path) {
      dirs.set(path, dir);
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') await walk(h, path ? path + '/' + name : name);
        else files.push({ folder: path, name, file: await h.getFile() });
      }
    })(root, '');
    return { files, remove: (folder, name) => dirs.get(folder).removeEntry(name), base: null };
  }

  /* ---- Firefox: read the chosen folder, delete through the download list ---- */
  const lower = (p) => String(p).replace(/\\/g, '/').toLowerCase();
  // put a small file at Downloads/<path>, replacing what is there -> the finished download
  async function put(path, text) {
    const url = URL.createObjectURL(new Blob([text]));
    try {
      const id = await api.downloads.download({ url, filename: path, conflictAction: 'overwrite', saveAs: false });
      for (;;) {
        const [d] = await api.downloads.search({ id });
        if (!d || d.state === 'interrupted') throw new Error((d && d.error) || 'interrupted');
        if (d.state === 'complete') return d;
        await new Promise((r) => setTimeout(r, 10));
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function take(d) {
    if (!(await Same.removeFile(api, d.id))) throw new Error('it is in use by another program');
  }
  async function removeViaDownloads(path) {
    const d = await put(path, '');
    const right = lower(d.filename).endsWith('/' + lower(path));
    await take(d);
    if (!right) throw new Error('Firefox does not accept this file name');
  }
  // list: the File objects of the chosen folder; mark: name of the marker file BinDown had just put into its own folder
  function fromList(list, root, mark) {
    const files = [];
    let ours = false;
    for (const file of list) {
      const p = file.webkitRelativePath.split('/').slice(1);
      const name = p.pop();
      if (name === mark) {
        ours = ours || !p.length;
        continue;
      }
      files.push({ folder: p.join('/'), name, file });
    }
    if (!ours) throw new Error(`That is not the folder BinDown saves into. Choose "${root}" inside your Downloads folder.`);
    return { files, remove: (folder, name) => removeViaDownloads([root, folder, name].filter(Boolean).join('/')), base: root };
  }

  /* ---- the page ---- */
  let found = null;
  let source = null;
  async function show(src) {
    source = src;
    $('del').hidden = true;
    $('list').replaceChildren();
    status(`Comparing ${n(src.files.length, 'file')}...`);
    progress(0);
    found = await scan(src.files, progress);
    progress(null);
    const { extras, empty } = found;
    const total = extras.reduce((a, x) => a + x.size, 0);
    if (!extras.length && !empty.length) return status(`No duplicates among ${n(src.files.length, 'file')}.`);
    const also = empty.length ? `${n(empty.length, 'empty file')} left by broken-off downloads` : '';
    status(extras.length ? `Found ${n(extras.length, 'duplicate')} (${size(total)})${also ? ', and ' + also : ''}.` : `No duplicates, but ${also}.`);
    const per = new Map();
    for (const x of extras) per.set(x.folder, (per.get(x.folder) || 0) + 1);
    const top = [...per].sort((a, b) => b[1] - a[1]);
    for (const [folder, count] of top.slice(0, 12)) row(folder || '(the folder itself)', n(count, 'duplicate'));
    if (top.length > 12) row(`and ${n(top.length - 12, 'more folder')}`, '');
    $('del').textContent = extras.length ? `Delete ${n(extras.length, 'duplicate')}` + (empty.length ? ' and the empty files' : '') : `Delete ${n(empty.length, 'empty file')}`;
    $('del').hidden = false;
  }
  function row(a, b) {
    const tr = document.createElement('tr');
    for (const t of [a, b]) tr.append(Object.assign(document.createElement('td'), { textContent: t }));
    $('list').append(tr);
  }

  async function clean() {
    const { extras, empty } = found;
    const todo = [...extras, ...empty];
    let done = 0;
    let removed = 0;
    let bytes = 0;
    const errors = [];
    progress(0);
    const worker = async () => {
      for (let x = todo.shift(); x; x = todo.shift()) {
        try {
          await source.remove(x.folder, x.name);
          removed++;
          bytes += x.size || 0;
        } catch (e) {
          errors.push(`${x.name}: ${(e && e.message) || e}`);
        }
        done++;
        progress(done / (extras.length + empty.length));
        if (done % 20 === 0) status(`Deleting... ${done.toLocaleString()} of ${(extras.length + empty.length).toLocaleString()}`);
      }
    };
    await Promise.all(Array.from({ length: 12 }, worker));
    await remember(extras).catch(() => {});
    progress(null);
    $('list').replaceChildren();
    status(`Deleted ${n(removed, 'file')} (${size(bytes)} freed).` + (errors.length ? ` ${n(errors.length, 'file')} could not be deleted, for example ${errors[0]}` : ''), errors.length > 0);
    return { removed, errors };
  }
  // The media that had copies is what gets re-uploaded: note its fingerprint, so another re-upload isn't saved again
  async function remember(extras) {
    if (!source.base) return;
    const per = new Map();
    for (const x of extras) {
      if (!per.has(x.folder)) per.set(x.folder, new Set());
      per.get(x.folder).add(x.keep);
    }
    for (const [folder, keeps] of per) {
      const key = 'files:' + [source.base, folder].filter(Boolean).join('/').toLowerCase();
      const o = (await api.storage.local.get(key))[key] || {};
      for (const k of keeps) {
        const print = await Same.printOfBlob(k.file);
        if (print) o[print] = k.name;
      }
      await api.storage.local.set({ [key]: o });
    }
  }

  g.BDClean = { scan, fromList, fromHandle, show, clean, put, take }; // for tests

  const run = (fn) => async () => {
    $('pick').disabled = $('del').disabled = true;
    try {
      await fn();
    } catch (e) {
      progress(null);
      if (!e || e.name !== 'AbortError') status((e && e.message) || String(e), true);
    }
    $('pick').disabled = $('del').disabled = false;
  };
  (async () => {
    const root = await rootFolder();
    $('how').textContent = picker
      ? `Choose the folder your BinDown downloads are in (normally "${root}" inside Downloads).`
      : `Choose the "${root}" folder inside your Downloads folder. Firefox will say "upload", but nothing leaves your computer. Deleted copies do not go to the Recycle Bin.`;
    if (picker) $('how').textContent += ' Deleted copies do not go to the Recycle Bin.';
    let mark = null;
    const unmark = async () => {
      if (mark) await take(mark.d).catch(() => {});
      mark = null;
    };
    $('pick').onclick = run(async () => {
      if (picker) return show(await fromHandle(await g.showDirectoryPicker({ id: 'bindown-clean', mode: 'readwrite', startIn: 'downloads' })));
      await unmark();
      const name = `bindown-check-${Math.random().toString(36).slice(2, 10)}.txt`;
      mark = { name, d: await put(`${root}/${name}`, 'BinDown: safe to delete') };
      $('dir').value = '';
      $('dir').click();
    });
    $('dir').addEventListener('cancel', unmark);
    $('dir').onchange = run(async () => {
      const list = [...$('dir').files];
      const name = mark && mark.name;
      await unmark();
      await show(fromList(list, root, name));
    });
    $('del').onclick = run(async () => {
      $('del').hidden = true;
      await clean();
    });
    g.BDClean.ready = true;
  })();
})(globalThis);
