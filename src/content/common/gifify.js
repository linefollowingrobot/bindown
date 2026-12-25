/* Turns a short, silent video file into a real animated GIF, for sites (bdsmlr, for now) that save "GIFs" as a
 * small silent .mp4 to save space. Only converts clips that actually look like a GIF: no audio track, short. Longer
 * or sound-carrying clips are left as the video they are - this is for save-space silent loops, not a video converter. */
(function (g) {
  'use strict';
  const BD = g.BinDown;

  // Does this loaded <video> have an audio track? Checked a few ways, since no single one works in every browser.
  function hasAudio(video) {
    if (typeof video.mozHasAudio === 'boolean') return video.mozHasAudio; // Firefox: direct and reliable
    if (video.audioTracks) return video.audioTracks.length > 0; // Chrome/Edge, when enabled
    if (typeof video.webkitAudioDecodedByteCount === 'number') return video.webkitAudioDecodedByteCount > 0; // Chrome fallback (needs a moment of playback first)
    return null; // couldn't tell - caller treats "unknown" as "don't convert"
  }

  // The definite answer for .mp4/.mov files, straight from the file itself: does it have a sound track? Every track
  // declares its kind in a 'hdlr' box ('vide', 'soun', ...). true/false, or null if this isn't such a file.
  // Needs no playback, so it works in a background tab too (where the playback-based checks below can't).
  function mp4HasAudio(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let sawHandler = false;
    for (let i = 0; i + 16 <= b.length; i++) {
      if (b[i] !== 0x68 || b[i + 1] !== 0x64 || b[i + 2] !== 0x6c || b[i + 3] !== 0x72) continue; // 'hdlr'
      const t = String.fromCharCode(b[i + 12], b[i + 13], b[i + 14], b[i + 15]); // after version/flags + pre_defined
      if (t === 'soun') return true;
      if (t === 'vide') sawHandler = true;
    }
    return sawHandler ? false : null;
  }

  // ---- the older way, for a clip clip.js can't read: a <video> that is moved from frame to frame ----
  // Loads the clip once (from a Blob, so no network address or CORS is involved) and reports what we need to decide.
  // listen: play it for a moment (Firefox doesn't let a video in a background tab start, so only when it's needed)
  function probe(blob, listen) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = url;
      const cleanupTimer = setTimeout(() => fail(new Error('timed out reading the clip')), 12000);
      const fail = (e) => {
        clearTimeout(cleanupTimer);
        URL.revokeObjectURL(url);
        reject(e);
      };
      video.addEventListener('error', () => fail(new Error('could not read this clip')));
      video.addEventListener('loadedmetadata', async () => {
        try {
          if (listen) {
            // a brief muted play lets Chrome's byte-count check (the least reliable of the three) populate
            await video.play().catch(() => {});
            await new Promise((r) => setTimeout(r, 250));
            video.pause();
          }
          clearTimeout(cleanupTimer);
          resolve({ video, url, duration: video.duration, width: video.videoWidth, height: video.videoHeight, audio: hasAudio(video) });
        } catch (e) {
          fail(e);
        }
      });
    });
  }

  // Draws `count` frames, evenly spread across the clip, onto a canvas scaled to at most `maxWidth` wide.
  async function sampleFrames(video, count, maxWidth) {
    const scale = Math.min(1, maxWidth / video.videoWidth);
    const w = Math.max(2, Math.round(video.videoWidth * scale)) & ~1; // even dimensions: friendlier to re-encoders/viewers
    const h = Math.max(2, Math.round(video.videoHeight * scale)) & ~1;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const frames = [];
    const span = Math.max(0.001, video.duration - 0.05);
    for (let i = 0; i < count; i++) {
      const t = (i / count) * span;
      await new Promise((resolve, reject) => {
        const onSeeked = () => {
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked);
        video.currentTime = t;
        setTimeout(() => {
          video.removeEventListener('seeked', onSeeked);
          resolve(); // some frames may not fire 'seeked' cleanly; draw whatever is current rather than hang
        }, 1500);
      });
      ctx.drawImage(video, 0, 0, w, h);
      frames.push(ctx.getImageData(0, 0, w, h).data);
      // yield so a long clip doesn't freeze the page (not with setTimeout: a background tab gets one a second at most)
      await new Promise((r) => {
        const c = new MessageChannel();
        c.port1.onmessage = r;
        c.port2.postMessage(0);
      });
    }
    return { w, h, frames };
  }

  // The rule: a clip with no sound, 10 seconds long or shorter, is a GIF. Sound, or longer, and it stays a video.
  // (Half a second of slack: a "10 second" clip is often 10.0-10.4s once encoded.)
  const MAX_SECONDS = 10;
  const isGifLike = (audio, duration, maxSeconds) => audio === false && duration > 0 && duration <= (maxSeconds || MAX_SECONDS) + 0.5;

  /* file: { url, name, fallbacks? }. opts: { maxSeconds, maxFrames, maxWidth, fps }.
   * -> { status, file }: 'converted' (file is the new .gif, carrying the bytes), 'kept' (has sound / too long / sound
   * unknown - file untouched), or 'failed' (couldn't fetch or read it - file untouched; worth trying again later).
   * Never throws. */
  // A 10-second clip is a few MB at most; a file far bigger than that is a real video, and isn't worth downloading
  // whole just to find that out (bdsmlr videos run to 100 MB). Reads only the size the server announces.
  const MAX_BYTES = 15 * 1024 * 1024;
  async function sizeOf(url) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 15000);
    try {
      const r = await fetch(url, { credentials: 'omit', signal: c.signal });
      const n = Number(r.headers.get('content-length')) || 0;
      c.abort(); // just the headers were wanted
      return r.ok ? n : 0;
    } catch (e) {
      return 0; // unknown: let the normal path decide
    } finally {
      clearTimeout(t);
    }
  }
  async function convert(file, opts) {
    const o = Object.assign({ maxSeconds: MAX_SECONDS, maxFrames: 120, maxWidth: 480, fps: 12, maxBytes: MAX_BYTES }, opts);
    if (file.url && (await sizeOf(file.url)) > o.maxBytes) return { status: 'kept', file };
    const name = file.name.replace(/\.[A-Za-z0-9]+$/, '') + '.gif';
    // key: still the same media as the original address, so "already saved from another post" keeps working
    const key = file.key || (file.url && BD.util.mediaKey(file.url)) || undefined;
    let error = '';
    // the original address first, then any alternate copies of the same clip (the original is sometimes gone)
    for (const u of [file.url, ...(file.fallbacks || []).map((f) => f.url)]) {
      try {
        const r = await fromBlob((await BD.fetchBlob(u, { proxy: true })).blob, o);
        if (r.status === 'kept') return { status: 'kept', file };
        if (r.status === 'converted') return { status: 'converted', file: { ...file, key, name, blob: r.blob, url: undefined, fallbacks: undefined } };
        error = r.error;
      } catch (e) {
        error = (e && e.message) || String(e);
      }
    }
    return { status: 'failed', file, error };
  }
  // The bytes of a clip -> { status: 'converted' | 'kept' | 'failed', blob?, error? }
  async function fromBlob(blob, o) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const info = g.BDClip && g.BDClip.read(bytes);
    if (info && !isGifLike(info.audio, info.duration, o.maxSeconds)) return { status: 'kept' };
    // Firefox: the background has the decoder and can take a Blob (Chrome's can do neither: there, right here)
    let firefox = false;
    try {
      firefox = (g.browser || g.chrome).runtime.getURL('').startsWith('moz-extension:');
    } catch (e) {}
    if (info && firefox) {
      const r = await BD.send({ type: 'bd:toGif', blob }).catch(() => null);
      if (r && (r.status === 'converted' || r.status === 'kept')) return r;
    } else if (info && (await g.BDClip.canDecode(info))) {
      try {
        return { status: 'converted', blob: await g.BDClip.toGif(bytes, info, o) };
      } catch (e) {}
    }
    const known = mp4HasAudio(bytes);
    const seen = await probe(blob, known === null);
    try {
      if (!isGifLike(known === null ? seen.audio : known, seen.duration, o.maxSeconds)) return { status: 'kept' };
      const count = Math.max(2, Math.min(o.maxFrames, Math.round(seen.duration * o.fps)));
      const { w, h, frames } = await sampleFrames(seen.video, count, o.maxWidth);
      return { status: 'converted', blob: BD.gif.encode({ width: w, height: h, frames: frames.map((rgba) => ({ rgba, delayCs: (100 * seen.duration) / count })), loop: true }) };
    } finally {
      URL.revokeObjectURL(seen.url);
    }
  }

  BD.gifify = {
    hasAudio,
    mp4HasAudio,
    isGifLike,
    MAX_SECONDS,
    convert,
    // the converted file, or the SAME file untouched if it isn't GIF-like or anything failed
    async maybeConvert(file, opts) {
      return (await convert(file, opts)).file;
    },
  };
})(globalThis);
