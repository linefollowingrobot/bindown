/* A small, dependency-free GIF89a encoder (palette quantisation + LZW), used to turn a short silent video clip into
 * a real animated GIF file. No external library: the whole extension has no build step that could fetch one, so this
 * implements the (public, decades-old) GIF file format directly from its own published structure.
 *   - medianCut: picks up to 256 representative colours from the frames' actual pixels.
 *   - a small lookup table maps any colour to its nearest palette entry in O(1), so quantising a frame is fast.
 *   - lzwEncode: the standard variable-width LZW coder GIF uses for each frame's pixel data. */
(function (g) {
  'use strict';
  const BD = (g.BinDown = g.BinDown || {});

  // ---- palette: median-cut over a sample of pixels from across the clip ----
  function medianCut(samples, maxColors) {
    // samples: Array<[r,g,b]>. Start with one box holding everything, repeatedly split the box with the largest
    // range along its longest channel, until we have enough boxes (or can't usefully split further).
    if (!samples.length) return [[0, 0, 0]];
    let boxes = [samples];
    while (boxes.length < maxColors) {
      let bi = -1,
        brange = -1,
        bch = 0;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (b.length < 2) continue;
        for (let ch = 0; ch < 3; ch++) {
          let lo = 255,
            hi = 0;
          for (const p of b) {
            if (p[ch] < lo) lo = p[ch];
            if (p[ch] > hi) hi = p[ch];
          }
          if (hi - lo > brange) {
            brange = hi - lo;
            bi = i;
            bch = ch;
          }
        }
      }
      if (bi < 0 || brange <= 0) break; // every box is a single colour now
      const box = boxes[bi];
      box.sort((a, b) => a[bch] - b[bch]);
      const mid = box.length >> 1;
      boxes.splice(bi, 1, box.slice(0, mid), box.slice(mid));
    }
    return boxes.map((b) => {
      let r = 0,
        gg = 0,
        bl = 0;
      for (const p of b) {
        r += p[0];
        gg += p[1];
        bl += p[2];
      }
      return [Math.round(r / b.length), Math.round(gg / b.length), Math.round(bl / b.length)];
    });
  }

  // 32x32x32 lookup (5 bits/channel): for any coarse colour, the palette index closest to it, computed once per clip.
  function buildLUT(palette) {
    const lut = new Uint8Array(32 * 32 * 32);
    for (let r = 0; r < 32; r++)
      for (let gg = 0; gg < 32; gg++)
        for (let b = 0; b < 32; b++) {
          const R = (r << 3) | (r >> 2),
            G = (gg << 3) | (gg >> 2),
            B = (b << 3) | (b >> 2);
          let best = 0,
            bestD = Infinity;
          for (let i = 0; i < palette.length; i++) {
            const p = palette[i];
            const d = (p[0] - R) * (p[0] - R) + (p[1] - G) * (p[1] - G) + (p[2] - B) * (p[2] - B);
            if (d < bestD) {
              bestD = d;
              best = i;
            }
          }
          lut[(r << 10) | (gg << 5) | b] = best;
        }
    return lut;
  }
  const lutIndex = (r, g, b) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

  // ---- LZW (GIF's own variant: codes grow as the table fills, with an explicit clear code to reset it) ----
  // Bytes are collected in a buffer that grows (a detailed frame is far too long to pass around as arguments).
  function sink() {
    let buf = new Uint8Array(1 << 16);
    let n = 0;
    const room = (k) => {
      if (n + k <= buf.length) return;
      const more = new Uint8Array(Math.max(buf.length * 2, n + k));
      more.set(buf.subarray(0, n));
      buf = more;
    };
    return {
      push(...a) {
        room(a.length);
        for (const x of a) buf[n++] = x;
      },
      bytes(a) {
        room(a.length);
        buf.set(a, n);
        n += a.length;
      },
      done: () => buf.subarray(0, n),
    };
  }
  const HASH = 1 << 14; // table slots for (code, next pixel) pairs; at most 4096 are in use
  const slotKey = new Int32Array(HASH);
  const slotCode = new Uint16Array(HASH);
  // indices: one palette index per pixel -> the frame's data blocks (each up to 255 bytes, preceded by its length)
  function lzwEncode(indices, minCodeSize) {
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    let codeSize = minCodeSize + 1;
    let next = eoi + 1;
    slotKey.fill(-1);
    let raw = new Uint8Array(Math.max(1024, indices.length >> 1));
    let len = 0;
    let bitBuf = 0;
    let bitCount = 0;
    const emit = (code) => {
      bitBuf |= code << bitCount;
      bitCount += codeSize;
      while (bitCount >= 8) {
        if (len === raw.length) {
          const more = new Uint8Array(raw.length * 2);
          more.set(raw);
          raw = more;
        }
        raw[len++] = bitBuf & 0xff;
        bitBuf >>= 8;
        bitCount -= 8;
      }
    };
    emit(clear);
    let w = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (w << 8) | k;
      let s = ((key * 40503) >>> 6) & (HASH - 1);
      while (slotKey[s] !== -1 && slotKey[s] !== key) s = (s + 1) & (HASH - 1);
      if (slotKey[s] === key) {
        w = slotCode[s];
        continue;
      }
      emit(w);
      if (next < 4096) {
        slotKey[s] = key;
        slotCode[s] = next++;
        if (next - 1 === 1 << codeSize && codeSize < 12) codeSize++;
      } else {
        emit(clear);
        slotKey.fill(-1);
        next = eoi + 1;
        codeSize = minCodeSize + 1;
      }
      w = k;
    }
    emit(w);
    emit(eoi);
    if (bitCount > 0) {
      codeSize = 8 - bitCount; // fill the last byte up
      emit(0);
    }
    const out = new Uint8Array(len + Math.ceil(len / 255) + 1); // (ends with a 0: no more blocks)
    for (let i = 0, o = 0; i < len; i += 255) {
      const n = Math.min(255, len - i);
      out[o++] = n;
      out.set(raw.subarray(i, i + n), o);
      o += n;
    }
    return out;
  }

  /* A GIF written frame by frame: add(rgba, hundredths of a second), then finish() -> Blob (image/gif).
   * Frames are kept at 5 bits a colour (all the palette lookup uses anyway) until the palette for the whole clip can be
   * chosen. After the first frame only what changed is stored; the rest is transparent, which makes the file smaller. */
  function writer({ width, height, loop }) {
    const kept = []; // { px: Uint16Array, cs }
    const samples = [];
    const every = Math.max(1, Math.floor((width * height) / 600)) | 1;
    function add(rgba, cs) {
      const px = new Uint16Array(width * height);
      for (let i = 0, o = 0; i < px.length; i++, o += 4) px[i] = lutIndex(rgba[o], rgba[o + 1], rgba[o + 2]);
      for (let i = 0; i < px.length; i += every) samples.push([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
      kept.push({ px, cs });
    }
    function finish() {
      const some = Math.max(1, Math.floor(samples.length / 6000));
      const palette = medianCut(some > 1 ? samples.filter((_, i) => i % some === 0) : samples, 255);
      const none = palette.length; // the index that means "as before"
      let bits = 2;
      while (1 << bits < palette.length + 1) bits++;
      const lut = buildLUT(palette);
      const out = sink();
      const u16 = (n) => [n & 0xff, (n >> 8) & 0xff];
      const str = (s) => out.push(...[...s].map((c) => c.charCodeAt(0)));
      str('GIF89a');
      out.push(...u16(width), ...u16(height), 0xf0 | (bits - 1), 0, 0); // global colour table, no sort, size = 2^bits
      for (let i = 0; i < 1 << bits; i++) out.push(...(palette[i] || [0, 0, 0]));
      if (loop !== false) {
        out.push(0x21, 0xff, 0x0b);
        str('NETSCAPE2.0');
        out.push(3, 1, 0, 0, 0);
      }
      const shown = new Uint8Array(width * height);
      let clock = 0; // rounding each delay on its own would make the clip run fast or slow
      let told = 0;
      for (let f = 0; f < kept.length; f++) {
        const { px, cs } = kept[f];
        clock += cs;
        const delay = Math.max(2, Math.round(clock - told));
        told += delay;
        let x0 = 0;
        let y0 = 0;
        let x1 = width - 1;
        let y1 = height - 1;
        let idx = new Uint8Array(px.length);
        if (!f) {
          for (let i = 0; i < px.length; i++) idx[i] = shown[i] = lut[px[i]];
        } else {
          (x0 = width), (y0 = height), (x1 = y1 = -1);
          for (let y = 0, i = 0; y < height; y++)
            for (let x = 0; x < width; x++, i++) {
              const c = lut[px[i]];
              if (c === shown[i]) {
                idx[i] = none;
                continue;
              }
              idx[i] = shown[i] = c;
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
              if (y < y0) y0 = y;
              y1 = y;
            }
          if (x1 < 0) x0 = y0 = x1 = y1 = 0; // nothing changed: one transparent pixel
          const w = x1 - x0 + 1;
          if (w < width || y1 - y0 + 1 < height) {
            const part = new Uint8Array(w * (y1 - y0 + 1));
            for (let y = y0; y <= y1; y++) part.set(idx.subarray(y * width + x0, y * width + x1 + 1), (y - y0) * w);
            idx = part;
          }
        }
        kept[f] = null;
        out.push(0x21, 0xf9, 4, 0x04 | (f ? 1 : 0), ...u16(delay), f ? none : 0, 0); // stays on screen; what is transparent shows the frame before
        out.push(0x2c, ...u16(x0), ...u16(y0), ...u16(x1 - x0 + 1), ...u16(y1 - y0 + 1), 0);
        out.push(bits);
        out.bytes(lzwEncode(idx, bits));
      }
      out.push(0x3b);
      return new Blob([out.done()], { type: 'image/gif' });
    }
    return { width, height, add, finish };
  }

  // frames: [{ rgba: Uint8ClampedArray, delayCs }]. Returns a Blob (image/gif).
  function encode({ width, height, frames, loop }) {
    const w = writer({ width, height, loop });
    for (const f of frames) w.add(f.rgba, f.delayCs);
    return w.finish();
  }

  BD.gif = { encode, writer, medianCut, buildLUT, lzwEncode };
})(globalThis);
