/* Every other website (and embedded players inside any page): a download button over any picture or video.
 * Videos: the element's own file / <source> list, plus the HLS / DASH / file addresses the background saw this frame
 * load (players built on MediaSource only expose a blob: address). Sites with their own module are left to it. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  // sites with their own module (in the page itself; their embedded frames still get this one), whichever loads first
//#full
  const OWN = /(^|\.)(instagram\.com|facebook\.com|pinterest\.[a-z.]+|reddit\.com|redgifs\.com|x\.com|twitter\.com|bdsmlr\.com)$|^web\.whatsapp\.com$/i;
//#store
//~   const OWN = /(^|\.)(instagram\.com|facebook\.com|pinterest\.[a-z.]+|reddit\.com|x\.com|twitter\.com)$|^web\.whatsapp\.com$/i;
//#end
  const top = (() => {
    try {
      return g.top === g;
    } catch (e) {
      return false;
    }
  })();
  if (!BD || (typeof document !== 'undefined' && !g.__BD_TEST && (Object.keys(BD.sites).length || (top && OWN.test(location.hostname))))) return;
//#store
//~   // the store edition does not work on YouTube at all: neither on its pages nor in players embedded elsewhere
//~   if (/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(location.hostname)) return;
//#end
  const U = BD.util;
  const S = g.BDStreams;
  const IMG_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'svg', 'bmp', 'heic', 'ico', 'tif', 'tiff'];
  const VID_EXT = ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv', 'ogg', 'flv', 'mp3', 'm4a'];
//#full
  const onYouTube = () => /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(location.hostname);
//#end

  const extOf = (url) => {
    try {
      const u = new URL(url);
      if (u.searchParams.get('format') === 'mp4') return 'mp4'; // ".../x.gif?format=mp4" is a video
      const m = u.pathname.match(/\.([a-z0-9]{2,4})$/i);
      const e = m ? m[1].toLowerCase() : String(u.searchParams.get('format') || u.searchParams.get('fm') || '').toLowerCase();
      return IMG_EXT.includes(e) || VID_EXT.includes(e) ? e : '';
    } catch (e) {
      return '';
    }
  };
  const absolute = (u) => {
    try {
      return new URL(u, document.baseURI).href;
    } catch (e) {
      return null;
    }
  };
  const stem = (url) => {
    try {
      const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
      return last.replace(/\.[a-z0-9]{2,5}$/i, '');
    } catch (e) {
      return '';
    }
  };
  const folder = () => 'web/' + U.clean(location.hostname.replace(/^www\./, '') || 'page');

  /* ------------------------------------------------------------- finding media under the cursor */
  // closed shadow roots are open to extensions
  const shadowOf = (el) => {
    try {
      return el.shadowRoot || (g.chrome && g.chrome.dom && el instanceof HTMLElement && g.chrome.dom.openOrClosedShadowRoot(el)) || el.openOrClosedShadowRoot || null;
    } catch (e) {
      return el.shadowRoot || null;
    }
  };
  // everything at a point, topmost first, looking inside shadow roots too
  function stackAt(x, y) {
    const out = [];
    const seen = new Set();
    const walk = (root) => {
      for (const el of root.elementsFromPoint(x, y)) {
        if (seen.has(el)) continue;
        seen.add(el);
        const inner = shadowOf(el);
        if (inner) walk(inner);
        out.push(el);
      }
    };
    walk(document);
    return out;
  }
  const bigEnough = (el, w, hgt) => {
    const r = el.getBoundingClientRect();
    return r.width >= w && r.height >= hgt;
  };
  const urlIn = (css) => {
    const m = String(css).match(/url\(["']?(.*?)["']?\)/);
    return m ? m[1] : null;
  };
  // the element's background picture, or the one its ::before / ::after draws
  const backgroundUrl = (el) => urlIn(getComputedStyle(el).backgroundImage) || urlIn(getComputedStyle(el, '::before').backgroundImage) || urlIn(getComputedStyle(el, '::after').backgroundImage);

  const isVideo = (el) => el.tagName === 'VIDEO' && bigEnough(el, 80, 50);
  function isPicture(el) {
    const tag = el.tagName;
    if (tag === 'IMG') return !!(el.currentSrc || el.getAttribute('src') || el.getAttribute('data-src')) && bigEnough(el, 60, 60);
    if (tag === 'CANVAS' || tag === 'image' || (tag === 'svg' && !el.closest('button,a'))) return bigEnough(el, 90, 90);
    if (tag === 'EMBED' || tag === 'OBJECT') return /^image\//.test(el.type || '') && bigEnough(el, 60, 60);
    return false;
  }
  // media the browser's hit test never reports (pointer-events: none): find it by position
  function underPoint(x, y, stack) {
    const roots = [document, ...stack.map(shadowOf).filter(Boolean)];
    const out = [];
    for (const root of roots)
      for (const el of root.querySelectorAll('video,img,canvas')) {
        const r = el.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
        if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        out.push(el);
      }
    return out.reverse();
  }
  function findMedia(stack, x, y) {
    // a video wins even when a player lays its controls (or a poster) on top of it
    const video = stack.find(isVideo);
    if (video) return { el: video, kind: 'video' };
    for (const el of stack) {
      if (isPicture(el)) return { el, kind: 'image' };
      if (el !== document.body && el !== document.documentElement && bigEnough(el, 90, 60) && backgroundUrl(el)) {
        // a see-through click layer may sit over a real video that can't be hit-tested
        const hidden = x === undefined ? null : underPoint(x, y, stack).find(isVideo);
        return hidden ? { el: hidden, kind: 'video' } : { el, kind: 'background' };
      }
    }
    if (x === undefined) return null;
    const under = underPoint(x, y, stack);
    const found = under.find(isVideo) || under.find(isPicture);
    return found ? { el: found, kind: found.tagName === 'VIDEO' ? 'video' : 'image' } : null;
  }

  /* ------------------------------------------------------------- pictures */
  // "a.jpg 1x, b.jpg 800w" -> [{ url, size }]
  function parseSrcset(value) {
    const out = [];
    const re = /\s*([^\s,][^\s]*[^\s,]|[^\s,])(?:\s+([\d.]+)([wx]))?\s*(?:,|$)/g;
    let m;
    while ((m = re.exec(value || '')) && m[0]) out.push({ url: m[1], size: m[2] ? +m[2] * (m[3] === 'x' ? 1000 : 1) : 1 });
    return out;
  }
  // -> addresses of this picture, best first
  function imageCandidates(el) {
    const list = [];
    const add = (url, size) => {
      const u = url && absolute(url);
      if (u && /^(https?|data|blob):/.test(u)) list.push({ url: u, size });
    };
    // a thumbnail that links to the full picture
    const link = el.closest && el.closest('a[href]');
    if (link && IMG_EXT.includes(extOf(link.href))) add(link.href, 1e9);
    if (!el.currentSrc || /^data:/.test(el.currentSrc)) for (const name of ['data-src', 'data-lazy-src']) add(el.getAttribute(name), 1e7);
    for (const name of ['data-full', 'data-full-src', 'data-original', 'data-zoom-src', 'data-large', 'data-hires']) add(el.getAttribute(name), 1e8);
    const sets = [el.getAttribute('srcset'), el.getAttribute('data-srcset')];
    if (el.parentElement && el.parentElement.tagName === 'PICTURE') for (const s of el.parentElement.querySelectorAll('source')) if (!s.media || matchMedia(s.media).matches) sets.push(s.getAttribute('srcset'));
    for (const set of sets) for (const c of parseSrcset(set)) add(c.url, c.size);
    add(el.currentSrc, el.naturalWidth || 2);
    add(el.getAttribute('src'), 1);
    list.sort((a, b) => b.size - a.size);
    return [...new Set(list.map((x) => x.url))];
  }

  async function imagePost(el, kind) {
    let urls = [];
    let blob = null;
    let label = (el.getAttribute('alt') || el.getAttribute('title') || '').trim();
    if (el.tagName === 'CANVAS') {
      blob = await new Promise((resolve, reject) => {
        try {
          el.toBlob(resolve, 'image/png');
        } catch (e) {
          reject(new Error("This drawing can't be read: the page filled it with pictures from another site."));
        }
      });
      if (!blob) throw new Error('This drawing is empty.');
    } else if (el.tagName === 'svg') {
      const copy = el.cloneNode(true);
      copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      blob = new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' });
    } else if (kind === 'background') urls = [absolute(backgroundUrl(el))].filter(Boolean);
    else if (el.tagName === 'image') urls = [absolute(el.getAttribute('href') || el.getAttribute('xlink:href'))].filter(Boolean);
    else urls = imageCandidates(el);

    if (!blob) {
      if (!urls.length) throw new Error('No picture address found here.');
      if (/^(data|blob):/.test(urls[0])) {
        blob = await (await fetch(urls[0])).blob();
        urls = [];
      }
    }
    const mimeExt = (mime) => ({ 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/x-icon': 'ico' })[mime] || (/^image\/(\w+)/.exec(mime) || [])[1] || '';
    const nameFor = async (url) => {
      let ext = url ? extOf(url) : mimeExt(blob.type);
      if (!ext && url) {
        const r = await BD.send({ type: 'bd:mediaType', url, referer: location.href }).catch(() => null);
        ext = mimeExt((r && r.mime) || '');
      }
      const base = (url && stem(url)) || label || document.title || 'picture';
      return `${U.clean(base)}.${ext || 'jpg'}`;
    };
    if (blob) return { platform: 'web', folder: folder(), files: [{ blob, name: await nameFor(null) }] };
    const [first, ...rest] = urls;
    return {
      platform: 'web',
      folder: folder(),
      files: [{ url: first, name: await nameFor(first), fallbacks: rest.slice(0, 3).filter((u) => /^https?:/.test(u)).map((u) => ({ url: u, name: `${U.clean(stem(u) || 'picture')}.${extOf(u) || 'jpg'}` })) }],
    };
  }

  /* ------------------------------------------------------------- videos */
  // -> [{ label, detail, kind: 'file'|'hls'|'dash', url, pick?, ext?, disabled? }]
  async function videoOptions(video, found, fetchText) {
    const options = [];
    const files = new Map(); // url -> label
    const streams = new Map(); // url -> 'hls' | 'dash'
    const addUrl = (raw, label) => {
      const url = raw && absolute(raw);
      if (!url || !/^https?:/.test(url)) return;
      if (/\.m3u8($|\?)/i.test(url)) streams.set(url, 'hls');
      else if (/\.mpd($|\?)/i.test(url)) streams.set(url, 'dash');
      else if (!files.has(url)) files.set(url, label || '');
    };
    addUrl(video.currentSrc || video.src, 'Playing now');
    for (const s of video.querySelectorAll('source')) {
      const res = s.getAttribute('label') || s.getAttribute('res') || s.getAttribute('size') || s.getAttribute('data-res') || '';
      const url = s.getAttribute('src') && absolute(s.getAttribute('src'));
      if (url && files.has(url) && res) files.set(url, /^\d+$/.test(res) ? res + 'p' : res);
      else addUrl(url, /^\d+$/.test(res) ? res + 'p' : res);
    }
    // a player that hasn't been started yet may only name its file in an attribute
    if (!files.size && !streams.size) {
      for (const el of [video, video.parentElement].filter(Boolean))
        for (const a of el.attributes) if (/^data-/.test(a.name) && /^(https?:)?\/?\/[^\s"{}]+\.(mp4|webm|m3u8|mpd|mov|m4v)(\?\S*)?$/i.test(a.value)) addUrl(a.value);
      // Wikipedia / Wikimedia: the original's address follows from the poster's
      const wiki = /\/\/(?:upload|thumb)\.wikimedia\.org\/(wikipedia\/[a-z-]+)\/thumb\/(\w\/\w\w\/[^/?]+\.(?:webm|ogv|ogg|mp4))\//i.exec(video.getAttribute('poster') || '');
      if (wiki) addUrl(`https://upload.wikimedia.org/${wiki[1]}/${wiki[2]}`, 'Original file');
    }
    // the element plays a plain file of its own: nothing else the page loaded belongs to it
    const ownFile = /^https?:/.test(video.currentSrc || '') && !streams.size;
    if (!ownFile) for (const m of found) m.kind === 'file' ? !files.has(m.url) && files.set(m.url, '') : streams.set(m.url, m.kind);

    const parsed = [];
    for (const [url, kind] of streams) {
      try {
        const text = await fetchText(url);
        parsed.push({ url, kind, data: kind === 'dash' ? S.parseMPD(text, url) : S.parseM3U8(text, url) });
      } catch (e) {
        parsed.push({ url, kind, error: e.message || String(e) });
      }
    }
    // playlists that a master playlist already lists are its qualities, not separate videos
    const listed = new Set();
    for (const p of parsed) if (p.data && p.data.type === 'master') for (const x of [...p.data.variants, ...p.data.audios]) listed.add(x.url);

    // the video whose length matches what's on screen comes first
    const length = Number.isFinite(video.duration) ? video.duration : 0;
    const distance = (p) => (length && p.data && p.data.duration ? Math.abs(p.data.duration - length) : 1e6);
    parsed.sort((a, b) => distance(a) - distance(b));

    for (const p of parsed) {
      if (listed.has(p.url) || p.error) continue;
      const d = p.data;
      const name = p.kind === 'dash' ? 'DASH stream' : 'HLS stream';
      const bad = d.drm ? 'copy-protected (DRM) - cannot be downloaded' : '';
      // a master playlist doesn't say whether it is live: ask one of its qualities
      let live = !!d.live;
      if (!bad && d.type === 'master' && d.variants[0]) {
        try {
          live = !!S.parseM3U8(await fetchText(d.variants[0].url), d.variants[0].url).live;
        } catch (e) {}
      }
      const add = (label, pick) => options.push({ label, detail: bad || `${live ? 'LIVE · ' : ''}${name} · ${stem(p.url) || 'video'}`, kind: p.kind, url: p.url, pick, live, disabled: !!bad });
      if (p.kind === 'dash') {
        if (d.videos.length) d.videos.forEach((v) => add(S.qualityLabel(v), v.id));
        else if (d.audios.length) add('Audio only');
      } else if (d.type === 'master') d.variants.forEach((v) => add(S.qualityLabel(v), v.url));
      else if (d.segments.length) add(d.duration ? `Video (${Math.floor(d.duration / 60)}:${U.pad(Math.round(d.duration % 60) % 60)})` : 'Video');
    }
    const sizes = new Map(found.map((m) => [m.url, m.size]));
    for (const [url, label] of files) {
      const size = sizes.get(url);
      options.push({ label: label || stem(url) || 'Video file', detail: `${(extOf(url) || 'video').toUpperCase()} file` + (size ? ` · ${(size / 1048576).toFixed(1)} MB` : ''), kind: 'file', url, ext: extOf(url) || 'mp4' });
    }
    return options;
  }

  // "90", "1:30" or "1:02:03" -> seconds; blank or nonsense -> 0
  const seconds = (text) => {
    const parts = String(text || '').trim().split(':').map(Number);
    return parts.some((n) => !Number.isFinite(n) || n < 0) ? 0 : parts.reduce((t, n) => t * 60 + n, 0);
  };
  const clock = (s) => `${Math.floor(s / 60)}:${U.pad(Math.floor(s % 60))}`;

  // -> { option, from, to, before, after } or null
  function choose(options, video) {
    return new Promise((resolve) => {
      const h = BD.h;
      let close = () => {};
      const live = options.some((o) => o.live) || video.duration === Infinity;
      const field = (label, value, hint) => {
        const input = h('input', { class: 'fld', type: 'text', value, placeholder: hint || '' });
        return { input, row: h('label', {}, label, input) };
      };
      const a = live ? field('Seconds before now', '30') : field('From (m:ss)', '', 'start');
      const b = live ? field('Seconds after now', '30') : field('To (m:ss)', '', video.currentTime > 1 ? 'end (now at ' + clock(video.currentTime) + ')' : 'end');
      const pick = (option) => {
        close();
        if (!option) return resolve(null);
        resolve(live ? { option, before: seconds(a.input.value), after: seconds(b.input.value), from: 0, to: 0 } : { option, before: 0, after: 0, from: seconds(a.input.value), to: seconds(b.input.value) });
      };
      const card = h(
        'div',
        { class: 'card' },
        h('h3', {}, live ? 'Live: how much, and which quality?' : 'Choose what to download'),
        h('div', { class: 'rng' }, a.row, b.row),
        h('div', { class: 'mut' }, live ? 'Only what the server still keeps can be taken from before now.' : 'Leave the times empty for the whole video. Parts are cut at the nearest few seconds.'),
        options.map((o) => h('button', { class: 'act', disabled: o.disabled ? '' : null, onclick: () => !o.disabled && pick(o) }, o.label, h('small', {}, o.detail))),
        h('button', { class: 'act', onclick: () => pick(null) }, 'Cancel')
      );
      close = BD.modal(card, () => resolve(null));
    });
  }

  /* ---- last resort for any source that isn't protected: record the picture and sound as they play ---- */
  function record(video, name, limit) {
    if (video.mediaKeys) throw new Error('This video is copy-protected (DRM), so it cannot be recorded.');
    let stream;
    try {
      stream = (video.captureStream || video.mozCaptureStream).call(video);
    } catch (e) {
      throw new Error("The browser doesn't allow recording this video (it comes from another site without permission).");
    }
    const type = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    video.play().catch(() => {});
    const recorder = new MediaRecorder(stream, { mimeType: type });
    const chunks = [];
    const h = BD.h;
    const label = h('span', {}, 'Recording 0:00');
    const bar = h('div', { class: 'rec' }, label, h('button', { class: 'act', onclick: () => recorder.state !== 'inactive' && recorder.stop() }, 'Stop and save'));
    let elapsed = 0;
    const timer = setInterval(() => {
      if (recorder.state !== 'recording') return;
      label.textContent = 'Recording ' + clock(++elapsed);
      if ((limit && elapsed >= limit) || video.ended) recorder.stop();
    }, 1000);
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      clearInterval(timer);
      bar.remove();
      try {
        const blob = new Blob(chunks, { type: type.split(';')[0] });
        if (!blob.size) throw new Error('Nothing was recorded - the video has to be playing.');
        const file = `${name}_recording.${/mp4/.test(type) ? 'mp4' : 'webm'}`;
        // too big to hand to the background in one message (Chrome's limit is 64 MB): save it from the page
        if (blob.size > 40 * 1048576 && !(BD.fs && (await BD.fs.active()))) {
          const link = h('a', { href: URL.createObjectURL(blob), download: file });
          BD.overlay(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(link.href), 60000);
          return BD.toast('Saved to your Downloads folder');
        }
        const res = await BD.saveFiles({ platform: 'web', folder: folder(), files: [{ blob, name: file }] });
        BD.toast(res.ok || res.already ? BD.savedText(res) : res.errors[0] || 'Saving failed', !res.ok && !res.already);
      } catch (e) {
        BD.toast(e.message || String(e), true);
      }
    };
    recorder.start(1000);
    BD.overlay(bar);
  }

  // addresses the page itself remembers loading (covers requests made before the extension was watching)
  const fromTimeline = () =>
    performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((u) => /\.(m3u8|mpd)($|\?)/i.test(u))
      .slice(-6)
      .map((url) => ({ url, kind: /\.mpd($|\?)/i.test(url) ? 'dash' : 'hls' }));

  async function videoPost(video) {
    const media = (await BD.send({ type: 'bd:mediaList' })) || {};
    const fetchText = (url) => BD.send({ type: 'bd:fetchText', url, media: true, referer: location.href });
//#full
    const youtube = onYouTube();
//#end
    const title = media.title || document.title;
    let options = [];
//#full
    // YouTube's streams can't be fetched from outside its own player, so it is recorded instead
    if (!youtube) {
//#store
//~     {
//#end
      const seen = media.items || [];
      options = await videoOptions(video, [...seen, ...fromTimeline().filter((t) => !seen.some((x) => x.url === t.url))], fetchText);
    }
    if (video.mediaKeys && !options.some((o) => !o.disabled)) throw new Error('This video is copy-protected (DRM), so it cannot be downloaded.');

    const direct = options.length === 1 && options[0].kind === 'file';
    if (!direct && !video.mediaKeys) options.push({ label: 'Record it while it plays', detail: 'Plays at normal speed and saves what you see and hear, in the quality now playing', kind: 'record' });

    const choice = direct ? { option: options[0], from: 0, to: 0 } : await choose(options, video);
    if (!choice) return { handled: true };
    const o = choice.option;
    const base = U.clean(title || stem(o.url || location.href) || 'video');
    const height = o.height || +(/^(\d+)p/.exec(o.label) || [])[1] || 0;
    const name = height ? `${base}_${height}p` : base;
    if (choice.to && choice.to <= choice.from) throw new Error('The end time has to be after the start time.');
    if (o.kind === 'record') {
      const live = video.duration === Infinity || options.some((x) => x.live);
      // a part of a recorded video: jump to its start first
      if (!live && (choice.from || choice.to)) video.currentTime = choice.from;
      record(video, base, live ? choice.after : choice.to ? choice.to - choice.from : 0);
      return { handled: true, notice: 'Recording started' };
    }
    if (o.kind === 'file') {
      if (choice.from || choice.to) throw new Error('A plain video file can\'t be cut here. Leave the times empty, or use "Record it while it plays".');
      const res = await BD.saveFiles({ platform: 'web', folder: folder(), files: [{ url: o.url, name: `${name}.${o.ext}` }] });
      if (res.ok || res.already) return { handled: true, notice: BD.savedText(res) };
      if (res.canceled) throw new Error(BD.SAVE_DIALOG_MSG);
      // refused: some servers only serve the player's own page - the background asks the way the player does
    }
    const job = { kind: o.kind, url: o.url, pick: o.pick, ext: o.ext, height, name: o.live ? `${name}_live_${Date.now()}` : name, folder: folder(), referer: location.href, live: !!o.live, before: choice.before, after: choice.after, from: choice.from, to: choice.to };
    const { already } = (await BD.send({ type: 'bd:grab', job })) || {};
    return { handled: true, notice: already ? 'This is being downloaded already' : 'Downloading in the background' };
  }

  BD.register({
    platform: 'web',
    label: 'this site',
    noFab: true,
    trackMove: true,
    context: () => ({}),
    detectTarget(path, e) {
      const m = findMedia(stackAt(e.clientX, e.clientY), e.clientX, e.clientY);
      return m && { el: m.el, ref: m, corner: 'right' };
    },
    resolve: (ref) => (ref.kind === 'video' ? videoPost(ref.el) : imagePost(ref.el, ref.kind)),
    __test: { parseSrcset, imageCandidates, videoOptions, findMedia, stackAt, imagePost, extOf, seconds },
  });
})(globalThis);
