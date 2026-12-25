/* Short silent .mp4 -> animated GIF, without playing it: reads the file's own frame list and hands the frames to the
 * browser's video decoder (WebCodecs). No page, no <video> and no timers involved, so it is as quick in a background
 * tab or a worker as in the front one (seeking a <video> frame by frame took minutes there, or never ended).
 * Needs gif-encoder.js. Used by gifify.js, the background (Firefox) and the "Check my downloads" page. */
(function (g) {
  'use strict';
  if (g.BDClip) return;

  // The frame list of a plain .mp4 / .mov -> { duration, audio, codec, description, samples: [{ at, size, us, key }] }.
  // null: not such a file, or one this can't handle (fragmented, turned sideways...).
  function read(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const type = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    const u64 = (o) => v.getUint32(o) * 4294967296 + v.getUint32(o + 4);
    // boxes between two offsets -> [{ t, from, to }] (from: after the header)
    const boxes = (from, to) => {
      const out = [];
      for (let o = from; o + 8 <= to; ) {
        let size = v.getUint32(o);
        let head = 8;
        if (size === 1) (size = u64(o + 8)), (head = 16);
        if (size === 0) size = to - o;
        if (size < head) break;
        out.push({ t: type(o + 4), from: o + head, to: Math.min(to, o + size) });
        o += size;
      }
      return out;
    };
    const find = (list, t) => list.find((x) => x.t === t);
    try {
      const moov = find(boxes(0, b.length), 'moov');
      if (!moov) return null;
      const top = boxes(moov.from, moov.to);
      if (find(top, 'mvex')) return null; // fragmented: the frame list is elsewhere
      let audio = false;
      let video = null;
      for (const trak of top.filter((x) => x.t === 'trak')) {
        const tb = boxes(trak.from, trak.to);
        const mdia = find(tb, 'mdia');
        const mb = mdia ? boxes(mdia.from, mdia.to) : [];
        const hdlr = find(mb, 'hdlr');
        const kind = hdlr ? type(hdlr.from + 8) : '';
        if (kind === 'soun') audio = true;
        if (kind === 'vide' && !video) video = { tb, mb };
      }
      if (!video) return null;
      const mdhd = find(video.mb, 'mdhd');
      const long = b[mdhd.from] === 1;
      const scale = v.getUint32(mdhd.from + (long ? 20 : 12));
      const duration = (long ? u64(mdhd.from + 24) : v.getUint32(mdhd.from + 16)) / scale;
      const tkhd = find(video.tb, 'tkhd');
      const info = { duration, audio, w: v.getUint16(tkhd.to - 8), h: v.getUint16(tkhd.to - 4), codec: '', description: null, samples: [] };
      const m = tkhd.from + (b[tkhd.from] === 1 ? 52 : 40);
      if (v.getInt32(m) !== 65536 || v.getInt32(m + 4) || v.getInt32(m + 12) || v.getInt32(m + 16) !== 65536) return info; // turned or mirrored
      const minf = find(video.mb, 'minf');
      const stbl = find(boxes(minf.from, minf.to), 'stbl');
      const sb = boxes(stbl.from, stbl.to);
      const stsd = find(sb, 'stsd');
      const entry = boxes(stsd.from + 8, stsd.to)[0];
      const avcC = (entry.t === 'avc1' || entry.t === 'avc3') && find(boxes(entry.from + 78, entry.to), 'avcC');
      if (!avcC) return info; // another codec
      info.codec = 'avc1.' + [1, 2, 3].map((i) => b[avcC.from + i].toString(16).padStart(2, '0')).join('');
      info.description = b.slice(avcC.from, avcC.to);
      const table = (t) => {
        const x = find(sb, t);
        return x ? { o: x.from + 8, n: v.getUint32(x.from + 4), ver: b[x.from] } : null;
      };
      const stts = table('stts');
      const ctts = table('ctts');
      const stss = table('stss');
      const stsc = table('stsc');
      const stco = table('stco');
      const co64 = table('co64');
      const stsz = find(sb, 'stsz');
      const fixed = v.getUint32(stsz.from + 4);
      const count = v.getUint32(stsz.from + 8);
      const keys = stss && new Set(Array.from({ length: stss.n }, (_, i) => v.getUint32(stss.o + i * 4) - 1));
      // run-length tables -> one value per frame
      const spread = (x, signed) => {
        const out = [];
        for (let i = 0; i < x.n; i++) {
          const val = signed ? v.getInt32(x.o + i * 8 + 4) : v.getUint32(x.o + i * 8 + 4);
          for (let k = v.getUint32(x.o + i * 8); k > 0 && out.length < count; k--) out.push(val);
        }
        return out;
      };
      const steps = spread(stts);
      const shifts = ctts ? spread(ctts, true) : [];
      const chunks = stco || co64;
      let n = 0;
      let dts = 0;
      for (let c = 0, run = 0; c < chunks.n && n < count; c++) {
        while (run + 1 < stsc.n && v.getUint32(stsc.o + (run + 1) * 12) <= c + 1) run++;
        let at = stco ? v.getUint32(chunks.o + c * 4) : u64(chunks.o + c * 8);
        for (let k = v.getUint32(stsc.o + run * 12 + 4); k > 0 && n < count; k--, n++) {
          const size = fixed || v.getUint32(stsz.from + 12 + n * 4);
          info.samples.push({ at, size, us: Math.round(((dts + (shifts[n] || 0)) / scale) * 1e6), key: !keys || keys.has(n) });
          at += size;
          dts += steps[n] || 0;
        }
      }
      const last = info.samples[info.samples.length - 1];
      if (last && last.at + last.size > b.length) info.samples = []; // cut off
      const first = info.samples.reduce((a, s) => Math.min(a, s.us), Infinity);
      for (const s of info.samples) s.us -= first;
      return info;
    } catch (e) {
      return null;
    }
  }

  // Length, sound and size of a clip on the disk, without reading all of it -> like read(), but samples may be empty
  async function peek(file) {
    for (let at = 0; at + 8 <= file.size; ) {
      const v = new DataView(await file.slice(at, at + 16).arrayBuffer());
      let size = v.getUint32(0);
      if (size === 1) size = v.getUint32(8) * 4294967296 + v.getUint32(12);
      if (size === 0) size = file.size - at;
      if (size < 8) return null;
      if (v.getUint32(4) === 0x6d6f6f76) return size > 2e7 ? null : read(await file.slice(at, at + size).arrayBuffer()); // 'moov'
      at += size;
    }
    return null;
  }

  // What toGif() will make of it, roughly -> { frames, w, h, bytes }
  function guess(info, opts) {
    const o = Object.assign({ maxFrames: 120, maxWidth: 480, fps: 12 }, opts);
    const scale = Math.min(1, o.maxWidth / (info.w || o.maxWidth));
    const [w, h] = [Math.round((info.w || 480) * scale), Math.round((info.h || 270) * scale)];
    const frames = Math.max(2, Math.min(o.maxFrames, Math.round(info.duration * o.fps)));
    return { frames, w, h, bytes: Math.round(w * h * frames * 0.34) };
  }

  const canDecode = async (info) => {
    if (!info || !info.codec || !info.samples.length || typeof g.VideoDecoder !== 'function' || typeof g.OffscreenCanvas !== 'function') return false;
    try {
      return (await g.VideoDecoder.isConfigSupported({ codec: info.codec, description: info.description })).supported === true;
    } catch (e) {
      return false;
    }
  };

  /* -> Blob (image/gif), or an Error. Which frames: `fps` a second, at most `maxFrames`, spread evenly. */
  async function toGif(bytes, info, opts) {
    const o = Object.assign({ maxFrames: 120, maxWidth: 480, fps: 12 }, opts);
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const times = info.samples.map((s) => s.us).sort((x, y) => x - y);
    const count = Math.max(2, Math.min(o.maxFrames, Math.round(info.duration * o.fps)));
    const want = new Map(); // time of a frame -> for how many steps it stays on screen
    for (let i = 0, k = 0; i < count; i++) {
      const t = (i / count) * info.duration * 1e6 + 1000;
      while (k + 1 < times.length && times[k + 1] <= t) k++;
      want.set(times[k], (want.get(times[k]) || 0) + 1);
    }
    const step = (100 * info.duration) / count;
    let gif = null;
    let ctx = null;
    let failed = null;
    const draw = (frame) => {
      const n = want.get(frame.timestamp);
      if (!n || failed) return;
      if (!gif) {
        const scale = Math.min(1, o.maxWidth / frame.displayWidth);
        const w = Math.max(2, Math.round(frame.displayWidth * scale)) & ~1;
        const h = Math.max(2, Math.round(frame.displayHeight * scale)) & ~1;
        ctx = new g.OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
        gif = g.BinDown.gif.writer({ width: w, height: h, loop: true });
      }
      ctx.drawImage(frame, 0, 0, gif.width, gif.height);
      gif.add(ctx.getImageData(0, 0, gif.width, gif.height).data, n * step);
    };
    const dec = new g.VideoDecoder({
      output(frame) {
        try {
          draw(frame);
        } catch (e) {
          failed = e;
        }
        frame.close();
      },
      error: (e) => (failed = e),
    });
    try {
      dec.configure({ codec: info.codec, description: info.description, optimizeForLatency: false });
      for (const s of info.samples) {
        dec.decode(new g.EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: s.us, data: b.subarray(s.at, s.at + s.size) }));
        if (dec.decodeQueueSize > 30) await new Promise((r) => (dec.addEventListener('dequeue', r, { once: true }), setTimeout(r, 1000)));
        if (failed) throw failed;
      }
      await dec.flush();
      if (failed) throw failed;
      if (!gif) throw new Error('no picture in this clip');
      return gif.finish();
    } finally {
      try {
        dec.close();
      } catch (e) {}
    }
  }

  g.BDClip = { read, peek, guess, canDecode, toGif };
})(globalThis);
