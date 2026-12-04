/* HLS (.m3u8) and DASH (.mpd) parsing, plus joining a separate fragmented-MP4 video track and audio track into one
 * file. No extension APIs here: used by the page script, the download page and the tests. DRM-protected streams are
 * reported as such and never downloaded. */
(function (g) {
  'use strict';
  const abs = (u, base) => new URL(u, base).href;

  // KEY=VALUE,KEY="quoted, value"
  function attrs(line) {
    const out = {};
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m;
    while ((m = re.exec(line.slice(line.indexOf(':') + 1)))) out[m[1]] = m[2].replace(/^"|"$/g, '');
    return out;
  }

  function parseM3U8(text, url) {
    const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines[0] || !lines[0].startsWith('#EXTM3U')) throw new Error('not an HLS playlist');
    const variants = [];
    const audios = [];
    const segments = [];
    let pending = null;
    let key = null;
    let init = null;
    let range = null;
    let nextOffset = 0;
    let seq = 0;
    let duration = 0;
    let ended = false;
    let drm = false;
    let length = 0;
    let target = 0;
    // "<length>[@<offset>]"
    const byteRange = (v) => {
      const [len, at] = String(v).split('@');
      const start = at !== undefined ? +at : nextOffset;
      nextOffset = start + +len;
      return `bytes=${start}-${nextOffset - 1}`;
    };
    for (const line of lines) {
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const a = attrs(line);
        const [w, hgt] = (a.RESOLUTION || '').split('x').map(Number);
        pending = { width: w || 0, height: hgt || 0, bandwidth: +a.BANDWIDTH || 0, codecs: a.CODECS || '', audio: a.AUDIO || '' };
      } else if (line.startsWith('#EXT-X-MEDIA:')) {
        const a = attrs(line);
        if (a.TYPE === 'AUDIO' && a.URI) audios.push({ group: a['GROUP-ID'], name: a.NAME || a.LANGUAGE || 'audio', def: a.DEFAULT === 'YES', url: abs(a.URI, url) });
      } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = +line.split(':')[1] || 0;
      else if (line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-SESSION-KEY:')) {
        const a = attrs(line);
        const plain = !a.KEYFORMAT || a.KEYFORMAT === 'identity';
        if (a.METHOD === 'NONE') key = null;
        else if (a.METHOD === 'AES-128' && plain) key = { uri: abs(a.URI, url), iv: a.IV || null };
        else drm = true; // SAMPLE-AES / FairPlay / Widevine / PlayReady
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const a = attrs(line);
        init = { url: abs(a.URI, url), range: a.BYTERANGE ? byteRange(a.BYTERANGE) : null, key };
      } else if (line.startsWith('#EXT-X-BYTERANGE:')) range = byteRange(line.split(':')[1]);
      else if (line.startsWith('#EXTINF:')) duration += length = parseFloat(line.slice(8)) || 0;
      else if (line.startsWith('#EXT-X-TARGETDURATION:')) target = +line.split(':')[1] || 0;
      else if (line === '#EXT-X-ENDLIST') ended = true;
      else if (line[0] !== '#') {
        if (pending) {
          variants.push({ ...pending, url: abs(line, url) });
          pending = null;
        } else {
          segments.push({ url: abs(line, url), range, key, seq: seq++, init, duration: length });
          range = null;
        }
      }
    }
    if (variants.length) {
      variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
      return { type: 'master', variants, audios, drm };
    }
    return { type: 'media', segments, duration, target, live: !ended, drm };
  }

  const isoSeconds = (s) => {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(s || '');
    return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
  };
  const kids = (el, name) => Array.from(el ? el.children : []).filter((c) => c.localName === name);
  const kid = (el, name) => kids(el, name)[0] || null;

  // $RepresentationID$, $Number%05d$, $Time$, $Bandwidth$, $$
  const fill = (tpl, vars) => tpl.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (m, name, width) => (name === '' ? '$' : vars[name] === undefined ? m : String(vars[name]).padStart(+width || 0, '0')));

  function parseMPD(text, url) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const mpd = doc.documentElement;
    if (!mpd || mpd.localName !== 'MPD') throw new Error('not a DASH manifest');
    const drm = doc.getElementsByTagNameNS('*', 'ContentProtection').length > 0;
    const live = mpd.getAttribute('type') === 'dynamic';
    const periods = kids(mpd, 'Period');
    const period = periods[0];
    const duration = isoSeconds(period && period.getAttribute('duration')) || isoSeconds(mpd.getAttribute('mediaPresentationDuration'));
    const videos = [];
    const audios = [];
    const baseOf = (el, base) => {
      const b = kid(el, 'BaseURL');
      return b ? abs(b.textContent.trim(), base) : base;
    };
    const periodBase = baseOf(period, baseOf(mpd, url));
    for (const set of kids(period, 'AdaptationSet')) {
      const setBase = baseOf(set, periodBase);
      for (const rep of kids(set, 'Representation')) {
        const a = (n) => rep.getAttribute(n) || set.getAttribute(n) || '';
        const mime = a('mimeType');
        const type = set.getAttribute('contentType') || mime.split('/')[0] || (a('width') ? 'video' : 'audio');
        if (type !== 'video' && type !== 'audio') continue;
        const base = baseOf(rep, setBase);
        const vars = { RepresentationID: rep.getAttribute('id'), Bandwidth: rep.getAttribute('bandwidth') };
        // SegmentTemplate attributes / timeline may sit on the period, the set or the representation (inner wins)
        const levels = (name) => [period, set, rep].map((el) => kid(el, name)).filter(Boolean);
        const templates = levels('SegmentTemplate');
        const lists = levels('SegmentList');
        let init = null;
        const segments = [];
        if (templates.length) {
          const t = (n) => templates.reduce((v, el) => el.getAttribute(n) || v, null);
          const timeline = templates.reduce((v, el) => kid(el, 'SegmentTimeline') || v, null);
          const media = t('media');
          const scale = +t('timescale') || 1;
          let number = t('startNumber') === null ? 1 : +t('startNumber');
          if (t('initialization')) init = { url: abs(fill(t('initialization'), vars), base) };
          const add = (time, d) => segments.push({ url: abs(fill(media, { ...vars, Number: number++, Time: time }), base), duration: d / scale });
          if (media && timeline) {
            let time = 0;
            const entries = kids(timeline, 'S');
            entries.forEach((s, i) => {
              if (s.hasAttribute('t')) time = +s.getAttribute('t');
              const d = +s.getAttribute('d');
              let repeat = +s.getAttribute('r') || 0;
              if (repeat < 0) {
                const next = entries[i + 1] && entries[i + 1].getAttribute('t');
                repeat = Math.ceil(((next ? +next : duration * scale) - time) / d) - 1;
              }
              for (let r = 0; r <= repeat && segments.length < 20000; r++, time += d) add(time, d);
            });
          } else if (media && +t('duration')) {
            const d = +t('duration');
            let first = 0;
            let count = Math.min(20000, Math.ceil(duration / (d / scale)));
            if (live) {
              // numbered by the clock: what is complete now, going back as far as the server keeps it
              const start = Date.parse(mpd.getAttribute('availabilityStartTime') || '') || 0;
              const done = Math.floor(((Date.now() - start) / 1000 - isoSeconds(period.getAttribute('start'))) / (d / scale));
              const depth = isoSeconds(mpd.getAttribute('timeShiftBufferDepth')) || 60;
              count = Math.max(0, Math.min(done, Math.ceil(depth / (d / scale)), 2000));
              first = done - count;
              number += first;
            }
            for (let i = 0; i < count; i++) add((first + i) * d, d);
          }
        } else if (lists.length) {
          const list = lists[lists.length - 1];
          const i = kid(list, 'Initialization');
          if (i) init = { url: abs(i.getAttribute('sourceURL') || base, base), range: i.getAttribute('range') ? 'bytes=' + i.getAttribute('range') : null };
          for (const s of kids(list, 'SegmentURL')) segments.push({ url: abs(s.getAttribute('media') || base, base), range: s.getAttribute('mediaRange') ? 'bytes=' + s.getAttribute('mediaRange') : null });
        } else if (base !== url) segments.push({ url: base }); // one whole file
        if (!segments.length) continue;
        (type === 'video' ? videos : audios).push({
          id: rep.getAttribute('id'),
          width: +a('width') || 0,
          height: +a('height') || 0,
          bandwidth: +rep.getAttribute('bandwidth') || 0,
          mime,
          lang: set.getAttribute('lang') || '',
          init,
          segments,
        });
      }
    }
    videos.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
    audios.sort((a, b) => b.bandwidth - a.bandwidth);
    return { videos, audios, duration, live, drm, periods: periods.length, target: isoSeconds(mpd.getAttribute('minimumUpdatePeriod')) };
  }

  function qualityLabel(v) {
    const parts = [];
    if (v.height) parts.push(v.height + 'p');
    if (v.width && v.height) parts.push(`${v.width}×${v.height}`);
    if (v.bandwidth) parts.push((v.bandwidth / 1e6).toFixed(v.bandwidth < 1e6 ? 2 : 1) + ' Mbps');
    return parts.join(' · ') || 'Default quality';
  }

  /* ------------------------------------------------ fragmented MP4: join video + audio */
  const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const put32 = (b, o, v) => {
    b[o] = v >>> 24;
    b[o + 1] = v >>> 16;
    b[o + 2] = v >>> 8;
    b[o + 3] = v;
  };
  const type4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  // boxes directly inside [from, to)
  function boxes(b, from, to) {
    const out = [];
    let o = from || 0;
    const end = to === undefined ? b.length : to;
    while (o + 8 <= end) {
      let size = u32(b, o);
      let head = 8;
      if (size === 1) {
        size = u32(b, o + 8) * 4294967296 + u32(b, o + 12);
        head = 16;
      } else if (size === 0) size = end - o;
      if (size < head || o + size > end) break;
      out.push({ type: type4(b, o + 4), start: o, body: o + head, end: o + size });
      o += size;
    }
    return out;
  }
  const child = (b, box, type) => box && boxes(b, box.body, box.end).find((x) => x.type === type);
  const slice = (b, box) => b.subarray(box.start, box.end);
  function makeBox(type, parts) {
    const size = 8 + parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(size);
    put32(out, 0, size);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    let o = 8;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  // One downloaded piece (init segment, media segment, or a whole file) -> what it contains
  function splitFmp4(bytes) {
    const out = { ftyp: null, moov: null, fragments: [] };
    let frag = null;
    for (const box of boxes(bytes)) {
      if (box.type === 'ftyp') out.ftyp = slice(bytes, box).slice();
      else if (box.type === 'moov') out.moov = slice(bytes, box).slice();
      else if (box.type === 'moof') out.fragments.push((frag = { moof: slice(bytes, box).slice(), mdat: [] }));
      else if (box.type === 'mdat' && frag) frag.mdat.push(slice(bytes, box));
    }
    return out;
  }

  // -> { trak, trex, mvhd, timescale } of the (single) track in a moov box, with its id changed to `id`
  function trackOf(moov, id) {
    const copy = moov.slice();
    const root = boxes(copy)[0];
    const trak = child(copy, root, 'trak');
    const tkhd = child(copy, trak, 'tkhd');
    const mdhd = child(copy, child(copy, trak, 'mdia'), 'mdhd');
    const trex = child(copy, child(copy, root, 'mvex'), 'trex');
    if (!trak || !tkhd || !mdhd || !trex) throw new Error('not a fragmented MP4');
    put32(copy, tkhd.body + (copy[tkhd.body] === 1 ? 20 : 12), id);
    put32(copy, trex.body + 4, id);
    return {
      mvhd: slice(copy, child(copy, root, 'mvhd')).slice(),
      trak: slice(copy, trak).slice(),
      trex: slice(copy, trex).slice(),
      timescale: u32(copy, mdhd.body + (copy[mdhd.body] === 1 ? 20 : 12)) || 1,
    };
  }
  function joinInit(video, audio) {
    const v = trackOf(video.moov, 1);
    const a = trackOf(audio.moov, 2);
    put32(v.mvhd, v.mvhd.length - 4, 3); // next_track_ID
    const moov = makeBox('moov', [v.mvhd, v.trak, a.trak, makeBox('mvex', [v.trex, a.trex])]);
    return { head: [video.ftyp || new Uint8Array(0), moov], scales: [v.timescale, a.timescale] };
  }
  // give a fragment its track number; -> its start time in the track's own units
  function retarget(moof, id) {
    const root = boxes(moof)[0];
    const trafs = boxes(moof, root.body, root.end).filter((x) => x.type === 'traf');
    if (trafs.length !== 1) throw new Error('unexpected fragment layout');
    const tfhd = child(moof, trafs[0], 'tfhd');
    if (moof[tfhd.body + 3] & 1) throw new Error('fragment uses absolute file positions');
    if (id) put32(moof, tfhd.body + 4, id);
    const tfdt = child(moof, trafs[0], 'tfdt');
    if (!tfdt) return 0;
    return moof[tfdt.body] === 1 ? u32(moof, tfdt.body + 4) * 4294967296 + u32(moof, tfdt.body + 8) : u32(moof, tfdt.body + 4);
  }
  // move a fragment `by` track units earlier
  function shift(moof, by) {
    const tfdt = child(moof, child(moof, boxes(moof)[0], 'traf'), 'tfdt');
    if (!tfdt || !(by > 0)) return;
    const wide = moof[tfdt.body] === 1;
    const old = wide ? u32(moof, tfdt.body + 4) * 4294967296 + u32(moof, tfdt.body + 8) : u32(moof, tfdt.body + 4);
    const now = Math.max(0, Math.round(old - by));
    if (wide) {
      put32(moof, tfdt.body + 4, Math.floor(now / 4294967296));
      put32(moof, tfdt.body + 8, now >>> 0);
    } else put32(moof, tfdt.body + 4, now);
  }
  const sequence = (moof, n) => {
    const mfhd = child(moof, boxes(moof)[0], 'mfhd');
    if (mfhd) put32(moof, mfhd.body + 4, n);
  };

  // Collects the two tracks piece by piece, then writes one MP4. Fragment data is parked in Blobs so a long video
  // doesn't have to sit in memory.
  function Joiner() {
    const tracks = [
      { ftyp: null, moov: null, fragments: [] },
      { ftyp: null, moov: null, fragments: [] },
    ];
    return {
      // track: 0 = video, 1 = audio; `order` keeps pieces that finish out of order in their place
      add(track, order, bytes) {
        const p = splitFmp4(bytes);
        const t = tracks[track];
        t.ftyp = t.ftyp || p.ftyp;
        t.moov = t.moov || p.moov;
        p.fragments.forEach((f, i) => t.fragments.push({ order, i, moof: f.moof, data: new Blob(f.mdat) }));
      },
      finish() {
        const [v, a] = tracks;
        const two = !!(a.moov || a.fragments.length);
        if (!v.moov || !v.fragments.length || (two && (!a.moov || !a.fragments.length))) throw new Error('these tracks cannot be joined (not fragmented MP4)');
        const { head, scales } = two ? joinInit(v, a) : { head: [v.ftyp || new Uint8Array(0), v.moov], scales: [trackOf(v.moov, 1).timescale] };
        const all = [];
        tracks.slice(0, two ? 2 : 1).forEach((t, n) => {
          t.fragments.sort((x, y) => x.order - y.order || x.i - y.i);
          for (const f of t.fragments) all.push({ n, f, time: retarget(f.moof, two ? n + 1 : null) / scales[n] });
        });
        const base = Math.min(...all.map((x) => x.time));
        for (const x of all) shift(x.f.moof, base * scales[x.n]);
        all.sort((x, y) => x.time - y.time || x.n - y.n); // interleaved by playing time
        const parts = [...head];
        all.forEach(({ f }, i) => {
          sequence(f.moof, i + 1);
          parts.push(f.moof, f.data);
        });
        return new Blob(parts, { type: 'video/mp4' });
      },
    };
  }

  g.BDStreams = { parseM3U8, parseMPD, qualityLabel, splitFmp4, Joiner };
})(globalThis);
