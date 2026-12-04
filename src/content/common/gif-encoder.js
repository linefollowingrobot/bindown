/* A small, dependency-free GIF89a encoder (palette quantisation + LZW), used to turn a short silent video clip into
 * a real animated GIF file. No external library: the whole extension has no build step that could fetch one, so this
 * implements the (public, decades-old) GIF file format directly from its own published structure.
 *   - medianCut: picks up to 256 representative colours from the frames' actual pixels.
 *   - a small lookup table maps any colour to its nearest palette entry in O(1), so quantising a frame is fast.
 *   - lzwEncode: the standard variable-width LZW coder GIF uses for each frame's pixel data. */
(function (g) {
  'use strict';
  const BD = g.BinDown;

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

  // RGBA pixels (from canvas ImageData) -> one palette index per pixel.
  function toIndices(rgba, lut) {
    const n = rgba.length / 4;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      out[i] = lut[lutIndex(rgba[o], rgba[o + 1], rgba[o + 2])];
    }
    return out;
  }

  // ---- LZW (GIF's own variant: codes grow as the table fills, with an explicit clear code to reset it) ----
  function lzwEncode(indices, minCodeSize) {
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    let codeSize = minCodeSize + 1;
    let next = eoi + 1;
    let dict = new Map();
    const resetDict = () => {
      dict = new Map();
      for (let i = 0; i < clear; i++) dict.set(String(i), i);
      next = eoi + 1;
      codeSize = minCodeSize + 1;
    };
    resetDict();

    const bytes = [];
    let bitBuf = 0,
      bitCount = 0;
    const emit = (code) => {
      bitBuf |= code << bitCount;
      bitCount += codeSize;
      while (bitCount >= 8) {
        bytes.push(bitBuf & 0xff);
        bitBuf >>= 8;
        bitCount -= 8;
      }
    };

    emit(clear);
    let w = String(indices[0]);
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const wk = w + ',' + k;
      if (dict.has(wk)) {
        w = wk;
      } else {
        emit(dict.get(w));
        if (next < 4096) {
          dict.set(wk, next++);
          if (next - 1 === 1 << codeSize && codeSize < 12) codeSize++;
        } else {
          emit(clear);
          resetDict();
        }
        w = String(k);
      }
    }
    emit(dict.get(w));
    emit(eoi);
    if (bitCount > 0) bytes.push(bitBuf & 0xff);

    // GIF splits the compressed stream into sub-blocks of at most 255 bytes, each preceded by its own length byte.
    const out = [];
    for (let i = 0; i < bytes.length; i += 255) {
      const chunk = bytes.slice(i, i + 255);
      out.push(chunk.length, ...chunk);
    }
    out.push(0); // block terminator
    return out;
  }

  // frames: [{ rgba: Uint8ClampedArray, delayCs }]. Returns a Blob (image/gif).
  function encode({ width, height, frames, loop }) {
    // one shared palette for the whole clip, built from a spread of pixels across several frames
    const samples = [];
    const step = Math.max(1, Math.floor(frames.length / 6));
    for (let f = 0; f < frames.length; f += step) {
      const d = frames[f].rgba;
      const px = Math.max(1, Math.floor(d.length / 4 / 600)); // ~600 sample pixels per sampled frame
      for (let i = 0; i < d.length; i += 4 * px) samples.push([d[i], d[i + 1], d[i + 2]]);
    }
    const palette = medianCut(samples, 256);
    while (palette.length < 2) palette.push([0, 0, 0]);
    let bits = 1;
    while (1 << bits < palette.length) bits++;
    const lut = buildLUT(palette);

    const bytes = [];
    const push = (...a) => bytes.push(...a);
    const u16 = (n) => [n & 0xff, (n >> 8) & 0xff];
    const str = (s) => {
      for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
    };

    str('GIF89a');
    push(...u16(width), ...u16(height), 0xf0 | (bits - 1), 0, 0); // global colour table, no sort, size = 2^bits
    for (let i = 0; i < 1 << bits; i++) {
      const p = palette[i] || [0, 0, 0];
      push(p[0], p[1], p[2]);
    }
    if (loop !== false) {
      push(0x21, 0xff, 0x0b);
      str('NETSCAPE2.0');
      push(3, 1, 0, 0, 0);
    }
    for (const f of frames) {
      push(0x21, 0xf9, 4, 0x04, ...u16(Math.max(2, f.delayCs | 0)), 0, 0); // disposal: restore to background
      push(0x2c, 0, 0, 0, 0, ...u16(width), ...u16(height), 0);
      push(bits);
      push(...lzwEncode(toIndices(f.rgba, lut), bits));
    }
    push(0x3b);
    return new Blob([new Uint8Array(bytes)], { type: 'image/gif' });
  }

  BD.gif = { encode, medianCut, buildLUT, lzwEncode };
})(globalThis);
