/* BinDown download page: fetches an HLS / DASH stream (or a file a plain download was refused) piece by piece, puts
 * it together and saves it. Runs as its own tab because a long download would outlive the background script. */
(function (g) {
  'use strict';
  const api = g.browser ?? g.chrome;
  const S = g.BDStreams;
  const $ = (id) => document.getElementById(id);
  const abort = new AbortController();
  const PARALLEL = 5;

  const status = (text, bad) => {
    $('status').textContent = text;
    $('status').className = bad ? 'bad' : '';
  };

  async function get(url, range, as) {
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await fetch(url, { credentials: 'include', headers: range ? { Range: range } : {}, signal: abort.signal });
        if (!r.ok) throw Object.assign(new Error(`the server answered HTTP ${r.status}`), { status: r.status });
        if (as === 'text') return await r.text();
        if (as === 'blob') return await r.blob();
        return new Uint8Array(await r.arrayBuffer());
      } catch (e) {
        if (abort.signal.aborted || attempt >= 4 || (e.status >= 400 && e.status < 500 && e.status !== 429)) throw e;
        await new Promise((res) => setTimeout(res, 2000 * attempt));
      }
    }
  }

  const keys = new Map();
  async function decrypt(bytes, key, seq) {
    if (!keys.has(key.uri)) keys.set(key.uri, get(key.uri).then((raw) => crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt'])));
    const iv = new Uint8Array(16);
    if (key.iv) {
      const hex = key.iv.replace(/^0x/i, '').padStart(32, '0');
      for (let i = 0; i < 16; i++) iv[i] = parseInt(hex.substr(i * 2, 2), 16);
    } else new DataView(iv.buffer).setUint32(12, seq);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, await keys.get(key.uri), bytes));
  }

  // [{ url, range, key, seq }] -> calls take(index, bytes) for each, a few at a time
  async function fetchPieces(pieces, take, tick) {
    let next = 0;
    const worker = async () => {
      while (next < pieces.length) {
        const i = next++;
        const p = pieces[i];
        let bytes = await get(p.url, p.range);
        if (p.key) bytes = await decrypt(bytes, p.key, p.seq);
        take(i, bytes);
        tick(bytes.length);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  }

  // init segment(s) go in front of the first piece that needs them
  function piecesOf(playlist) {
    const out = [];
    let last = null;
    for (const s of playlist.segments) {
      const init = s.init || playlist.init;
      const id = init ? init.url + (init.range || '') : null;
      if (init && id !== last) out.push({ url: init.url, range: init.range, key: init.key && init.key.iv ? init.key : null });
      last = id;
      out.push(s);
    }
    return out;
  }

  const isMp4 = (bytes) => ['ftyp', 'styp', 'moof', 'moov', 'sidx', 'emsg', 'prft'].includes(String.fromCharCode(...bytes.subarray(4, 8)));

  const isAac = (bytes) => (bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xf0) || String.fromCharCode(...bytes.subarray(0, 3)) === 'ID3';
  // what one track has collected: parts[i] is a Blob; the container is read off the first one
  const holder = (webm) => ({ parts: [], ext: webm ? 'webm' : 'ts' });
  function keep(held, i, bytes) {
    if (i === 0) held.ext = isMp4(bytes) ? 'mp4' : isAac(bytes) ? 'aac' : held.ext;
    held.parts[i] = new Blob([bytes]);
  }

  // [video, audio?] holders -> [{ blob, suffix, ext }]
  async function pack(held) {
    held = held.filter((h) => h.parts.length);
    if (held.length && held.every((h) => h.ext === 'mp4')) {
      try {
        const joiner = S.Joiner();
        for (let n = 0; n < held.length; n++) for (let i = 0; i < held[n].parts.length; i++) joiner.add(n, i, new Uint8Array(await held[n].parts[i].arrayBuffer()));
        return [{ blob: joiner.finish(), suffix: '', ext: 'mp4' }];
      } catch (e) {
        console.warn('BinDown: keeping the pieces as they are -', e.message);
      }
    }
    return held.map((t, n) => ({ blob: new Blob(t.parts), suffix: n ? '_audio' : '', ext: n && t.ext === 'mp4' ? 'm4a' : t.ext }));
  }

  /* tracks: [{ pieces }] - video first, optional audio second */
  async function assemble(tracks, progress) {
    const total = tracks.reduce((n, t) => n + t.pieces.length, 0);
    let done = 0;
    let size = 0;
    const tick = (n) => {
      done++;
      size += n;
      progress(done, total, size);
    };
    const held = [];
    for (const t of tracks) {
      const h = holder(t.webm);
      await fetchPieces(t.pieces, (i, bytes) => keep(h, i, bytes), tick);
      held.push(h);
    }
    return pack(held);
  }

  // the segments that overlap [from, to) seconds (cuts fall on segment edges, usually a few seconds apart)
  function clip(segments, from, to) {
    if (!from && !(to > 0)) return segments;
    if (segments.some((s) => !(s.duration > 0))) throw new Error('This stream has no timing information, so only the whole video can be saved.');
    let t = 0;
    const out = segments.filter((s) => {
      const start = t;
      t += s.duration;
      return t > from && !(to > 0 && start >= to);
    });
    if (!out.length) throw new Error('That start time is past the end of the video.');
    return out;
  }

  /* A live stream: keep the last `before` seconds the server still has, then collect new pieces until `after` more
   * seconds have arrived (or stopped() says so, or the stream ends).
   * readers: [async () -> { segments, target, ended }] - video first, optional audio second. */
  async function recordLive(readers, { before, after }, { stopped, progress, sleep }) {
    sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const idOf = (s) => (s.seq !== undefined ? 's' + s.seq : s.url + (s.range || ''));
    const tracks = readers.map((read) => ({ read, held: holder(), seen: new Set(), got: 0, count: 0, initId: null, first: true, quiet: 0, done: false }));
    let size = 0;
    const add = async (t, s) => {
      const init = s.init;
      const initId = init ? init.url + (init.range || '') : null;
      const pieces = init && initId !== t.initId ? [{ url: init.url, range: init.range, key: init.key && init.key.iv ? init.key : null }, s] : [s];
      const got = [];
      for (const p of pieces) {
        let bytes = await get(p.url, p.range);
        if (p.key) bytes = await decrypt(bytes, p.key, p.seq);
        got.push(bytes);
      }
      for (const bytes of got) {
        keep(t.held, t.count++, bytes);
        size += bytes.length;
      }
      t.initId = initId;
    };
    while (!stopped() && tracks.some((t) => !t.done)) {
      let wait = 4;
      for (const t of tracks) {
        if (t.done) continue;
        let list;
        try {
          list = await t.read();
        } catch (e) {
          if (++t.quiet > 5) {
            t.done = true;
            if (!t.count) throw e;
          }
          continue;
        }
        const fresh = list.segments.filter((s) => !t.seen.has(idOf(s)));
        for (const s of fresh) t.seen.add(idOf(s));
        if (t.first) {
          t.first = false;
          let kept = 0;
          let from = fresh.length;
          while (from > 0 && kept < before) kept += fresh[--from].duration || 0;
          for (const s of fresh.slice(from)) await add(t, s);
        } else
          for (const s of fresh) {
            if (t.got >= after || stopped()) break;
            try {
              await add(t, s);
            } catch (e) {
              console.warn('BinDown: a live piece was missed -', e.message);
            }
            t.got += s.duration || list.target || 1;
          }
        t.quiet = fresh.length ? 0 : t.quiet + 1;
        if (t.got >= after || list.ended || t.quiet > 20) t.done = true;
        wait = Math.min(wait, Math.max(1, (list.target || 4) / 2));
        progress(Math.min(t.got, after), after, size);
      }
      if (tracks.some((t) => !t.done)) await sleep(wait * 1000);
    }
    if (!tracks[0].count) throw new Error('Nothing was captured.');
    return pack(tracks.map((t) => t.held));
  }

  const refuse = (p) => {
    if (p.drm) throw new Error('This video is copy-protected (DRM). BinDown does not download protected streams.');
  };

  async function hlsPlaylists(job) {
    let url = job.url;
    let list = S.parseM3U8(await get(url, null, 'text'), url);
    refuse(list);
    let audioUrl = null;
    if (list.type === 'master') {
      const v = list.variants.find((x) => x.url === job.pick) || list.variants.find((x) => job.height && x.height <= job.height) || list.variants[0];
      const group = list.audios.filter((a) => a.group === v.audio);
      const audio = group.find((a) => a.def) || group[0];
      audioUrl = audio && audio.url !== v.url ? audio.url : null;
      url = v.url;
      list = S.parseM3U8(await get(url, null, 'text'), url);
    }
    const out = [{ url, list }];
    if (audioUrl) out.push({ url: audioUrl, list: S.parseM3U8(await get(audioUrl, null, 'text'), audioUrl) });
    for (const p of out) {
      refuse(p.list);
      if (!p.list.segments || !p.list.segments.length) throw new Error('The playlist has no video in it.');
    }
    return out;
  }

  async function dashPicked(job) {
    const mpd = S.parseMPD(await get(job.url, null, 'text'), job.url);
    refuse(mpd);
    const video = mpd.videos.find((v) => v.id === job.pick) || mpd.videos[0];
    const picked = [video, mpd.audios[0]].filter(Boolean);
    if (!picked.length) throw new Error('The manifest has nothing BinDown can download.');
    return { mpd, picked };
  }

  const hlsTracks = async (job) => (await hlsPlaylists(job)).map((p) => ({ pieces: piecesOf({ ...p.list, segments: clip(p.list.segments, job.from, job.to) }) }));
  const dashTracks = async (job) => (await dashPicked(job)).picked.map((r) => ({ pieces: piecesOf({ ...r, segments: clip(r.segments, job.from, job.to) }), webm: /webm/.test(r.mime) }));

  async function liveReaders(job) {
    if (job.kind === 'hls')
      return (await hlsPlaylists(job)).map((p) => async () => {
        const list = S.parseM3U8(await get(p.url, null, 'text'), p.url);
        return { segments: list.segments, target: list.target, ended: !list.live };
      });
    const { picked } = await dashPicked(job);
    return picked.map((r) => async () => {
      const { mpd } = await dashPicked(job);
      const now = [...mpd.videos, ...mpd.audios].find((x) => x.id === r.id && x.mime === r.mime);
      return { segments: now ? now.segments.map((s) => ({ ...s, init: now.init })) : [], target: mpd.target || (now && now.segments[0] && now.segments[0].duration), ended: !mpd.live };
    });
  }

  // -> false when the folder already has this very video (then nothing is saved)
  async function save(blob, filename) {
    const dir = filename.slice(0, filename.lastIndexOf('/'));
    const print = await g.BDSame.printOfBlob(blob).catch(() => null);
    const ask = (msg) => api.runtime.sendMessage(msg).catch(() => null);
    if (print && ((await ask({ type: 'bd:sameSaved', dir, print })) || {}).name) return false;
    const url = URL.createObjectURL(blob);
    const id = await api.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
    for (;;) {
      const [d] = await api.downloads.search({ id });
      if (!d || d.state === 'complete') {
        if (d && print) await ask({ type: 'bd:remember', dir, print, name: d.filename.replace(/\\/g, '/').split('/').pop() });
        break;
      }
      if (d.state === 'interrupted') throw new Error('saving failed: ' + (d.error || 'interrupted'));
      await new Promise((r) => setTimeout(r, 500));
    }
    URL.revokeObjectURL(url);
    return true;
  }

  // Many video servers only answer requests that look like they come from the page the video plays on.
  async function setReferer(referer) {
    const dnr = api.declarativeNetRequest;
    if (!dnr || !referer) return () => {};
    const tab = await api.tabs.getCurrent();
    const id = (tab.id % 1000000) + 1000;
    const origin = new URL(referer).origin;
    await dnr.updateSessionRules({
      removeRuleIds: [id],
      addRules: [
        {
          id,
          priority: 1,
          action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: referer }, { header: 'origin', operation: 'set', value: origin }] },
          condition: { tabIds: [tab.id], resourceTypes: ['xmlhttprequest'] },
        },
      ],
    });
    return () => dnr.updateSessionRules({ removeRuleIds: [id] });
  }

  async function run(job) {
    $('title').textContent = job.name;
    document.title = 'Downloading ' + job.name;
    const cleanup = await setReferer(job.referer);
    try {
      let files;
      if (job.kind === 'file') {
        status('Downloading the file...');
        files = [{ blob: await get(job.url, null, 'blob'), suffix: '', ext: job.ext || 'mp4' }];
      } else if (job.live) {
        let stop = false;
        $('stop').hidden = false;
        $('stop').onclick = () => (stop = true);
        status('Reading the live stream...');
        files = await recordLive(await liveReaders(job), { before: job.before, after: job.after }, {
          stopped: () => stop || abort.signal.aborted,
          progress: (got, after, size) => {
            $('fill').style.width = after ? Math.round((got / after) * 100) + '%' : '100%';
            status(`Recording: ${Math.round(got)} of ${after} s ahead · ${(size / 1048576).toFixed(1)} MB`);
          },
        });
        $('stop').hidden = true;
      } else {
        status('Reading the stream...');
        const tracks = job.kind === 'dash' ? await dashTracks(job) : await hlsTracks(job);
        files = await assemble(tracks, (done, total, size) => {
          $('fill').style.width = Math.round((done / total) * 100) + '%';
          status(`${done} / ${total} pieces · ${(size / 1048576).toFixed(1)} MB`);
        });
      }
      status('Saving...');
      let saved = 0;
      for (const f of files) saved += await save(f.blob, `${job.dir}/${job.name}${f.suffix}.${f.ext}`);
      $('fill').style.width = '100%';
      if (!saved) status(`Already downloaded - it is in Downloads/${job.dir}`);
      else status(`Saved to Downloads/${job.dir}` + (files.length > 1 ? ' - video and audio are separate files (they could not be joined).' : '') + (files[0].ext === 'ts' ? ' (.ts file: plays in VLC and most players)' : ''));
      document.title = 'Saved ' + job.name;
      $('cancel').textContent = 'Close';
    } finally {
      await cleanup();
    }
  }

  g.BDGrab = { assemble, piecesOf, hlsTracks, dashTracks, clip, recordLive }; // for tests

  const id = new URLSearchParams(g.location.search).get('job');
  if (!id) return;
  $('cancel').onclick = () => {
    abort.abort();
    window.close();
  };
  (async () => {
    const key = 'job:' + id;
    const job = (await api.storage.local.get(key))[key];
    if (!job) throw new Error('This download is no longer known - start it again from the page with the video.');
    await run(job);
    await api.storage.local.remove(key);
  })().catch((e) => {
    abort.abort();
    status(e.message || String(e), true);
    $('cancel').textContent = 'Close';
    $('cancel').onclick = () => window.close();
  });
})(globalThis);
