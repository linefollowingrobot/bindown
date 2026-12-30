/* "Check my downloads": looks at every file in the folder BinDown saves into, writes it into BinDown's record, and
 * repairs what is wrong:
 *   copies   byte-for-byte copies inside one folder             -> deleted, one always stays
 *   wrong    a video called .gif and the like                   -> the real GIF from the site; else the right ending
 *   broken   empty files, and error pages saved as a picture    -> downloaded again; gone from the site: deleted
//#full
 *   clips    short silent bdsmlr videos that should be GIFs     -> made into GIFs here, from the file on the disk
//#end
 * Chrome: the page gets the chosen folder itself (File System Access API). Firefox has no such API: choosing a folder
 * only lets the page read it. There a file is written by "downloading" it, and deleted by letting Firefox download an
 * empty file over it and then removing that download - which works only inside Downloads/<root folder>, so the page
 * first makes sure that the chosen folder really is that one. */
(function (g) {
  'use strict';
  const api = g.browser ?? g.chrome;
  const Same = g.BDSame;
//#full
  const Clip = g.BDClip;
//#end
  const Rec = g.BDRecord;
  const $ = (id) => document.getElementById(id);
  const picker = typeof g.showDirectoryPicker === 'function';
  const LEDGER = 'bindown-downloaded.txt';
//#full
  const HOME = { reddit: 'https://www.reddit.com/', instagram: 'https://www.instagram.com/', bdsmlr: 'https://bdsmlr.com/', twitter: 'https://x.com/home', pinterest: 'https://www.pinterest.com/', redgifs: 'https://www.redgifs.com/' };
  const LABEL = { reddit: 'Reddit', instagram: 'Instagram', bdsmlr: 'bdsmlr', twitter: 'X', pinterest: 'Pinterest', redgifs: 'RedGIFs' };
//#store
//~   const HOME = { reddit: 'https://www.reddit.com/', instagram: 'https://www.instagram.com/', twitter: 'https://x.com/home', pinterest: 'https://www.pinterest.com/' };
//~   const LABEL = { reddit: 'Reddit', instagram: 'Instagram', twitter: 'X', pinterest: 'Pinterest' };
//#end
  const PATIENCE = { seconds: 120 }; // a site tab that saved nothing for so long is not going to
//#full
  const MAX_SECONDS = 10.5; // the GIF rule (see gifify.js): no sound, 10 seconds or shorter
//#end
  const n = (x, one, many) => `${x.toLocaleString()} ${x === 1 ? one : many || one + 's'}`;
  const size = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(b / 1e6, 0.1).toFixed(1) + ' MB');
  const span = (s) => (s < 90 ? 'about a minute' : s < 5400 ? `about ${Math.round(s / 60)} minutes` : `about ${Math.round(s / 3600)} hours`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const stemOf = (name) => name.replace(/\.[^.]*$/, '');
  const extOf = (name) => (/\.([^.]*)$/.exec(name) || ['', ''])[1].toLowerCase();
  const status = (t, bad) => {
    $('status').textContent = t;
    $('status').className = bad ? 'bad' : '';
  };
  const progress = (part) => {
    $('bar').hidden = part == null;
    if (part != null) $('fill').style.width = Math.round(part * 100) + '%';
  };
  const rootFolder = async () => ((await api.storage.local.get('settings')).settings || {}).rootFolder || 'BinDown';
  // the same work for every item, `k` at a time; ends early when stop() says so
  async function each(items, k, fn, stop) {
    const todo = items.slice();
    await Promise.all(Array.from({ length: k }, async () => {
      while (todo.length && !(stop && stop())) await fn(todo.shift());
    }));
  }

  /* ---- finding ---- */
  // files: [{ folder, name, file }] -> { extras: [{ folder, name, size, keep }], empty: [{ folder, name }] }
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
    await each([...byFolder], 4, async ([folder, list]) => {
      for (const group of await Same.findCopies(list)) for (const c of group.copies) extras.push({ folder, name: c.name, size: c.file.size, keep: group.keep, file: c.file });
      for (const f of Same.emptyLeftovers(list)) empty.push({ folder, name: f.name, file: f.file });
      done += list.length;
      if (onProgress) onProgress(done / files.length);
    });
    return { extras, empty };
  }
  // What the files really are -> { wrong: [{ ..., to }], junk: [...], clips: [{ ..., info }] }
  async function inspect(files, skip, onProgress) {
    const names = new Set(files.map((f) => (f.folder + '/' + f.name).toLowerCase()));
    const out = { wrong: [], junk: [], clips: [] };
    let done = 0;
    await each(files, 12, async (f) => {
      if (onProgress && ++done % 200 === 0) onProgress(done / files.length);
      if (skip.has(f) || !f.file.size || !Same.isMedia(f.name)) return;
      try {
        const kind = Same.kind(await f.file.slice(0, 32).arrayBuffer());
        if (kind === 'text' && f.file.size < 1e6) return void out.junk.push(f);
        const to = Same.rightName(f.name, kind);
        if (to !== f.name) return void out.wrong.push({ ...f, to, kind });
//#full
        if (kind !== 'mp4' || !/^bdsmlr\//i.test(f.folder) || f.file.size > 15 * 1048576) return;
        if (names.has((f.folder + '/' + stemOf(f.name) + '.gif').toLowerCase())) return; // made already
        const info = await Clip.peek(f.file);
        if (info && info.audio === false && info.duration > 0 && info.duration <= MAX_SECONDS) out.clips.push({ ...f, info: { duration: info.duration, w: info.w, h: info.h } });
//#end
      } catch (e) {} // can't be read right now: left alone
    });
    return out;
  }

  /* ---- Chrome: the folder itself ---- */
  async function fromHandle(root, base) {
    const files = [];
    const dirs = new Map();
    await (async function walk(dir, path) {
      dirs.set(path, dir);
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') await walk(h, path ? path + '/' + name : name);
        else files.push({ folder: path, name, file: await h.getFile() });
      }
    })(root, '');
    return {
      files,
      remove: (folder, name) => dirs.get(folder).removeEntry(name),
      async write(folder, name, blob) {
        const w = await (await dirs.get(folder).getFileHandle(name, { create: true })).createWritable();
        await w.write(blob);
        await w.close();
      },
      async has(folder, name) {
        try {
          return (await (await dirs.get(folder).getFileHandle(name)).getFile()).size > 0;
        } catch (e) {
          return false;
        }
      },
      base: root.name,
      ours: !base || root.name.toLowerCase() === base.toLowerCase(), // is it where BinDown saves by itself?
    };
  }

  /* ---- Firefox: read the chosen folder, write and delete through the download list ---- */
  const lower = (p) => String(p).replace(/\\/g, '/').toLowerCase();
  // put a file at Downloads/<path>, replacing what is there -> the finished download
  const wrote = new Map(); // path (lower case) -> when a file was last put there
  async function put(path, content) {
    wrote.set(lower(path), Date.now());
    const url = URL.createObjectURL(new Blob([content]));
    try {
      const id = await api.downloads.download({ url, filename: path, conflictAction: 'overwrite', saveAs: false });
      for (;;) {
        const [d] = await api.downloads.search({ id });
        if (!d || d.state === 'interrupted') throw new Error((d && d.error) || 'interrupted');
        if (d.state === 'complete') return d;
        await wait(10);
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function take(d, path) {
    const t0 = Date.now();
    if (!(await Same.removeFile(api, d.id, () => !path || !((wrote.get(lower(path)) || 0) > t0)))) throw new Error('it is in use by another program');
  }
  async function removeViaDownloads(path) {
    const d = await put(path, '');
    const right = lower(d.filename).endsWith('/' + lower(path));
    await take(d, right ? path : null);
    if (!right) throw new Error('Firefox does not accept this file name');
  }
  async function writeViaDownloads(path, blob) {
    const d = await put(path, blob);
    if (!lower(d.filename).endsWith('/' + lower(path))) {
      await take(d);
      throw new Error('Firefox does not accept this file name');
    }
    await api.downloads.erase({ id: d.id }).catch(() => {}); // (off the list, not off the disk)
    if (d.fileSize >= 0 && d.fileSize !== blob.size) throw new Error('it was not saved completely');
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
    const at = (folder, name) => [root, folder, name].filter(Boolean).join('/');
    return { files, remove: (folder, name) => removeViaDownloads(at(folder, name)), write: (folder, name, blob) => writeViaDownloads(at(folder, name), blob), base: root, ours: true };
  }

  /* ---- the record ---- */
  const dirOf = (folder) => [source.base, folder].filter(Boolean).join('/');
  function rowOf(f, more) {
    const it = Rec.whatIs(f.folder, f.name) || { platform: '', id: '', owner: '' };
    const dir = dirOf(f.folder);
    return { path: Rec.key(dir + '/' + f.name), dir, folder: f.folder, name: f.name, ...it, post: `${it.platform}|${it.id}`, named: !!it.platform, at: Date.now(), tries: 0, size: f.file ? f.file.size : undefined, ...more };
  }
  const canAsk = (f) => source.ours && !!Rec.whatIs(f.folder, f.name);
  async function writeRecord(files, bad) {
    for (let i = 0; i < files.length; i += 2000) await Rec.put(files.slice(i, i + 2000).filter((f) => !bad.has(f) && f.name !== LEDGER && !/\.part$/i.test(f.name)).map((f) => rowOf(f, { state: 'ok' })));
  }

  /* ---- the page ---- */
  let found = null;
  let source = null;
  let stopped = false;
  const isOn = (id) => !!($('do-' + id) && $('do-' + id).checked);
  async function show(src) {
    source = src;
    $('del').hidden = true;
    $('list').replaceChildren();
    $('finds').replaceChildren();
    status(`Comparing ${n(src.files.length, 'file')}...`);
    progress(0);
    const { extras, empty } = await scan(src.files, (p) => progress(p / 2));
    status('Looking at what each file really is...');
    const copies = new Set(extras.map((x) => x.file));
    const { wrong, junk, clips } = await inspect(src.files, new Set(src.files.filter((f) => copies.has(f.file))), (p) => progress(0.5 + p / 2));
    found = { extras, empty, wrong, junk, clips };
    const bad = new Set([...extras, ...empty, ...wrong, ...junk].map((x) => x.file));
    await writeRecord(src.files.filter((f) => !bad.has(f.file)), bad).catch(() => {});
    progress(null);
    const broken = empty.length + junk.length;
    const folders = new Set(src.files.map((f) => f.folder)).size;
    status(`${n(src.files.length, 'file')} in ${n(folders, 'folder')}. ` + (extras.length || broken || wrong.length || clips.length ? 'This is wrong with them:' : 'Everything is fine.'));
    const sites = (list) => [...new Set(list.filter(canAsk).map((f) => LABEL[Rec.whatIs(f.folder, f.name).platform]))].join(', ');
    if (extras.length) find('copies', `${n(extras.length, 'exact copy', 'exact copies')} of files in the same folder (${size(extras.reduce((a, x) => a + x.size, 0))})`, 'They are deleted for good, not put in the Recycle Bin. One of each always stays.', true);
    if (wrong.length) {
      const ask = sites(wrong.filter((f) => extOf(f.name) === 'gif'));
      find('wrong', `${n(wrong.length, 'file')} with the wrong ending, such as a video called .gif`, (ask ? `The real GIF is fetched from ${ask}, in a tab BinDown opens. Where there is none, the` : 'The') + ' file gets the ending that fits, so it opens.', true);
    }
    if (broken) {
      const ask = sites([...empty, ...junk]);
      find('broken', `${n(broken, 'empty or broken download')}`, ask ? `They are downloaded again from ${ask}, in a tab BinDown opens. What the site no longer has is deleted.` : 'They are deleted.', true);
    }
//#full
    if (clips.length) {
      const g2 = clips.reduce((a, f) => a + Clip.guess(f.info).bytes, 0);
      const secs = clips.reduce((a, f) => a + 0.3 + Clip.guess(f.info).bytes / 0.34 / 1.1e7, 0) / g.BDGifs.size;
      const more = Math.max(0, g2 - clips.reduce((a, f) => a + f.file.size, 0));
      find('clips', `${n(clips.length, 'short silent bdsmlr video')} that should be GIFs`, `Makes each into a GIF, and deletes the .mp4 once its GIF is saved. GIFs are much bigger: this needs about ${size(more)} more disk space, and ${span(secs)}. You can stop and go on another time.`, false);
      const keep = document.createElement('label');
      keep.className = 'mut';
      keep.append(Object.assign(document.createElement('input'), { type: 'checkbox', id: 'keepClips' }), ' Keep the .mp4 files too');
      $('finds').lastChild.lastChild.append(keep);
    }
//#end
    const per = new Map();
    for (const x of [...extras, ...empty, ...wrong, ...junk, ...clips]) per.set(x.folder, (per.get(x.folder) || 0) + 1);
    const top = [...per].sort((a, b) => b[1] - a[1]);
    for (const [folder, count] of top.slice(0, 12)) row($('list'), folder || '(the folder itself)', n(count, 'file'));
    if (top.length > 12) row($('list'), `and ${n(top.length - 12, 'more folder')}`, '');
    label();
    await showRecord();
  }
  function find(id, title, text, on) {
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'do-' + id, checked: on });
    const l = Object.assign(document.createElement('label'), { textContent: title, htmlFor: 'do-' + id });
    const div = document.createElement('div');
    div.append(l, Object.assign(document.createElement('small'), { textContent: text }));
    const line = Object.assign(document.createElement('div'), { className: 'find' });
    line.append(box, div);
    box.onchange = label;
    $('finds').append(line);
  }
  function label() {
    const f = found;
    const k = f ? (isOn('copies') ? f.extras.length : 0) + (isOn('wrong') ? f.wrong.length : 0) + (isOn('broken') ? f.empty.length + f.junk.length : 0) + (isOn('clips') ? f.clips.length : 0) : 0;
    $('del').textContent = `Fix ${n(k, 'file')}`;
    $('del').hidden = !k;
  }
  function row(table, a, b) {
    const tr = document.createElement('tr');
    for (const t of [a, b]) tr.append(Object.assign(document.createElement('td'), { textContent: t }));
    table.append(tr);
  }

  /* ---- repairing ---- */
  async function clean() {
    stopped = false;
    const errors = [];
    const said = [];
    const fail = (f, e) => errors.push(`${f.name}: ${(e && e.message) || e}`);
    const on = { copies: isOn('copies'), wrong: isOn('wrong'), broken: isOn('broken'), clips: isOn('clips') };
//#full
    const keep = !!($('keepClips') && $('keepClips').checked);
//#end
    const { extras, empty, wrong, junk, clips } = found;
    let removed = 0;
    const deleted = new Set();
    if (on.copies) {
      let bytes = 0;
      let done = 0;
      await each(extras, 12, async (x) => {
        try {
          await source.remove(x.folder, x.name);
          deleted.add((x.folder + '/' + x.name).toLowerCase());
          await Rec.drop([dirOf(x.folder) + '/' + x.name]).catch(() => {});
          removed++;
          bytes += x.size;
        } catch (e) {
          fail(x, e);
        }
        progress(++done / extras.length);
        if (done % 20 === 0) status(`Deleting copies... ${done.toLocaleString()} of ${extras.length.toLocaleString()}`);
      }, () => stopped);
      await remember(extras).catch(() => {});
      said.push(`deleted ${n(removed, 'copy', 'copies')} (${size(bytes)} freed)`);
    }
    const lines = { site: '', clips: '' };
    const say = () => status([lines.site, lines.clips].filter(Boolean).join(' - '));
    const jobs = [];
    if (!stopped && (on.wrong || on.broken)) jobs.push(viaSites(on.wrong ? wrong : [], on.broken ? [...empty, ...junk] : [], deleted, fail, (t) => ((lines.site = t), say())).then((t) => (lines.site = '', said.push(...t))));
//#full
    if (!stopped && on.clips) jobs.push(makeGifs(clips, keep, fail, (t) => ((lines.clips = t), say())).then((t) => (lines.clips = '', said.push(t))));
//#end
    await Promise.all(jobs);
    await Same.settled();
    progress(null);
    $('list').replaceChildren();
    $('finds').replaceChildren();
    const text = said.join('; ');
    status((stopped ? 'Stopped. ' : 'Done. ') + text.charAt(0).toUpperCase() + text.slice(1) + '.' + (errors.length ? ` ${n(errors.length, 'file')} could not be fixed, for example ${errors[0]}` : ''), errors.length > 0);
    found = null;
    await showRecord();
    return { removed, errors, said };
  }

  // Files the site has to be asked for: noted in the record, and a tab of each site does the work (core.js, repairHere)
  async function viaSites(wrong, broken, deleted, fail, say) {
    const asked = [...wrong.filter((f) => extOf(f.name) === 'gif'), ...broken].filter(canAsk);
    const rows = asked.map((f) => rowOf(f, { state: 'ask', redo: true, next: 0 }));
    await Rec.put(rows);
    const tabs = [];
    const platforms = new Set(rows.map((r) => r.platform));
//#full
    if (platforms.has('reddit')) platforms.delete('redgifs'); // (a Reddit tab does those as well)
//#end
    for (const p of platforms) tabs.push(await api.tabs.create({ url: HOME[p], active: false }).catch(() => null));
    const now = async () => (rows.length ? await Rec.get(rows.map((r) => r.path)) : []);
    let settled = 0;
    for (let quiet = 0; rows.length && !stopped && quiet < PATIENCE.seconds; quiet += 2) {
      const k = (await now()).filter((r) => !r || r.state === 'ok' || r.state === 'gone').length;
      if (k > settled) (settled = k), (quiet = 0);
      say(`Asking ${[...new Set(rows.map((r) => LABEL[r.platform]))].join(', ')}: ${settled.toLocaleString()} of ${rows.length.toLocaleString()} files`);
      if (settled === rows.length) break;
      await wait(2000);
    }
    for (const t of tabs) if (t) await api.tabs.remove(t.id).catch(() => {});
    const state = new Map((await now()).map((r, i) => [asked[i], r]));
    let fetched = 0;
    for (const f of asked) if ((state.get(f) || { state: 'ok' }).state === 'ok') fetched++;
    // Chrome can't delete a file by its name alone (see removeByName): where the site only had the video, saved as .mp4,
    // the bad .gif is still there
    if (source.has)
      for (const f of asked) {
        const r = state.get(f);
        const as = r ? r.state === 'ok' && r.as : f.to;
        if (as && as !== f.name && (await source.has(f.folder, as))) await source.remove(f.folder, f.name).catch(() => {});
      }
    // what the site couldn't give: a video gets its right ending; an empty file goes
    let renamed = 0;
    let gone = 0;
    let waiting = 0;
    const left = (f) => !state.has(f) || (state.get(f) && state.get(f).state !== 'ok');
    const all = new Set(source.files.map((f) => (f.folder + '/' + f.name).toLowerCase()).filter((p) => !deleted.has(p)));
    if (!stopped)
      await each([...wrong, ...broken].filter(left), 6, async (f) => {
        const r = state.get(f);
        try {
          // the site works but wants a rest: a tab of that site gets the real GIF later, by itself
          if (f.to && fetched && r && r.state === 'ask') waiting++;
          else if (f.to) {
            if (all.has((f.folder + '/' + f.to).toLowerCase())) throw new Error(`there is another file called ${f.to}`);
            await source.write(f.folder, f.to, f.file);
            await source.remove(f.folder, f.name);
            await Rec.drop([dirOf(f.folder) + '/' + f.name]);
            await Rec.put([rowOf({ ...f, name: f.to }, { state: 'ok' })]);
            renamed++;
          } else if (!r || r.state === 'gone') {
            await source.remove(f.folder, f.name);
            if (all.has((f.folder + '/' + f.name + '.part').toLowerCase())) await source.remove(f.folder, f.name + '.part');
            gone++;
          } else waiting++;
        } catch (e) {
          fail(f, e);
        }
      });
    return [fetched ? `downloaded ${n(fetched, 'file')} again` : '', renamed ? `gave ${n(renamed, 'file')} the right ending` : '', gone ? `deleted ${n(gone, 'broken file')} the site no longer has` : '', waiting ? `${n(waiting, 'file')} will be tried again while you use the site` : ''].filter(Boolean);
  }

//#full
  async function makeGifs(clips, keep, fail, say) {
    let made = 0;
    let asIs = 0;
    let done = 0;
    let bytes = 0;
    let row = 0; // failures in a row: the disk is full, or the folder can't be written to
    const t0 = Date.now();
    await each(clips, g.BDGifs.size + 1, async (f) => {
      const r = await g.BDGifs.make(f.file);
      if (r.status === 'converted') {
        try {
          const name = stemOf(f.name) + '.gif';
          await source.write(f.folder, name, r.blob);
          bytes += r.blob.size;
          made++;
          row = 0;
          if (!keep) {
            await source.remove(f.folder, f.name);
            await Rec.drop([dirOf(f.folder) + '/' + f.name]);
          }
          await Rec.put([rowOf({ folder: f.folder, name, file: r.blob }, { state: 'ok' })]);
        } catch (e) {
          fail(f, e);
          if (++row >= 5) stopped = true;
        }
      } else if (r.status === 'kept') asIs++;
      else fail(f, r.error);
      done++;
      progress(done / clips.length);
      if (!stopped) say(`Making GIFs: ${done.toLocaleString()} of ${clips.length.toLocaleString()} (${size(bytes)}), ${span(((Date.now() - t0) / done / 1000) * (clips.length - done))} left`);
    }, () => stopped);
    return `made ${n(made, 'GIF')} (${size(bytes)})` + (asIs ? `, left ${n(asIs, 'clip')} as a video` : '');
  }

//#end
  // The media that had copies is what gets re-uploaded: note its fingerprint, so another re-upload isn't saved again
  async function remember(extras) {
    if (!source.base) return;
    const per = new Map();
    for (const x of extras) {
      if (!per.has(x.folder)) per.set(x.folder, new Set());
      per.get(x.folder).add(x.keep);
    }
    for (const [folder, keeps] of per) {
      const key = 'files:' + dirOf(folder).toLowerCase();
      const o = (await api.storage.local.get(key))[key] || {};
      for (const k of keeps) {
        const print = await Same.printOfBlob(k.file);
        if (print) o[print] = k.name;
      }
      await api.storage.local.set({ [key]: o });
    }
  }

  /* ---- what the record says failed ---- */
  async function showRecord() {
    const c = await Rec.counts().catch(() => null);
    if (!c) return;
    const later = c.retry + c.ask;
    $('rec').hidden = !(later + c.gone);
    $('recSum').textContent = [later ? `${n(later, 'file')} will be tried again by themselves${c.ask ? ` (${c.ask.toLocaleString()} of them need a tab of their site to be open)` : ''}.` : '', c.gone ? `${n(c.gone, 'file')} could not be downloaded.` : ''].filter(Boolean).join(' ');
    $('recList').replaceChildren();
    for (const r of await Rec.list('gone', 40)) row($('recList'), `${r.folder}/${r.name}`, r.error || '');
  }
  async function tryAll() {
    const rows = [...(await Rec.list('gone')), ...(await Rec.list('retry')), ...(await Rec.list('ask'))];
    await Rec.put(rows.map((r) => ({ ...r, tries: 0, asks: 0, next: 0, state: r.state === 'gone' ? (r.url ? 'retry' : r.id && Rec.sites.includes(r.platform) ? 'ask' : 'gone') : r.state })));
    status('Trying them again...');
    const r = await api.runtime.sendMessage({ type: 'bd:check' });
    status(`Tried ${n((r && r.tried) || 0, 'file')} again, ${((r && r.saved) || 0).toLocaleString()} of them saved.`);
    await showRecord();
  }

  g.BDClean = { HOME, PATIENCE, scan, inspect, fromList, fromHandle, show, clean, put, take, showRecord }; // for tests

  const run = (fn) => async () => {
    for (const id of ['pick', 'del', 'again']) $(id).disabled = true;
    try {
      await fn();
    } catch (e) {
      progress(null);
      if (!e || e.name !== 'AbortError') status((e && e.message) || String(e), true);
    }
    for (const id of ['pick', 'del', 'again']) $(id).disabled = false;
    $('stop').hidden = true;
  };
  (async () => {
    const root = await rootFolder();
    $('how').textContent = picker
      ? `Choose the folder your BinDown downloads are in (normally "${root}" inside Downloads).`
      : `Choose the "${root}" folder inside your Downloads folder. Firefox will say "upload", but nothing leaves your computer.`;
    let mark = null;
    const unmark = async () => {
      if (mark) await take(mark.d).catch(() => {});
      mark = null;
    };
    $('pick').onclick = run(async () => {
      if (picker) return show(await fromHandle(await g.showDirectoryPicker({ id: 'bindown-clean', mode: 'readwrite', startIn: 'downloads' }), root));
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
      $('stop').hidden = false;
      await clean();
    });
    $('stop').onclick = () => {
      stopped = true;
      $('stop').hidden = true;
      status('Stopping after the files in progress...');
    };
    $('again').onclick = run(tryAll);
    await showRecord();
    g.BDClean.ready = true;
  })();
})(globalThis);
