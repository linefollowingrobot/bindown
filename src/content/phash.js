/* Look-alike picture detection. A 64-bit "difference hash" (dHash) of each image: shrink to 9x8 grey pixels and record
 * whether each pixel is brighter than its right neighbour. Re-compressing, resizing or re-saving a picture barely changes
 * these bits, so two copies of the same photo end up a few bits apart while different photos are ~32 bits apart.
 * The background script keeps the list of hashes of pictures BinDown saved, and keeps the best copy (see better()). */
(function (g) {
  'use strict';
  const BD = g.BinDown;

  const toHex = (bits) => {
    let s = '';
    for (let i = 0; i < 64; i += 4) s += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16);
    return s;
  };
  // gray: 72 numbers (9 columns x 8 rows). Returns the hex hash, or null when the picture is nearly flat (hash would be noise).
  function dhashFromGray(gray) {
    let lo = 255, hi = 0;
    for (const v of gray) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (hi - lo < 10) return null;
    const bits = [];
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits.push(gray[y * 9 + x] > gray[y * 9 + x + 1] ? 1 : 0);
    return toHex(bits);
  }
  function hamming(a, b) {
    if (!a || !b || a.length !== b.length) return 64;
    let d = 0;
    for (let i = 0; i < a.length; i++) {
      let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
      while (x) {
        d += x & 1;
        x >>= 1;
      }
    }
    return d;
  }
  // Is `a` a near-copy of `b`? (same look, same shape)
  const THRESHOLD = 6;
  function similar(a, b) {
    if (!a || !b || !a.h || !b.h) return false;
    const ra = a.w / a.hgt, rb = b.w / b.hgt;
    if (!(ra > 0 && rb > 0) || Math.abs(ra - rb) / Math.max(ra, rb) > 0.04) return false;
    return hamming(a.h, b.h) <= THRESHOLD;
  }
  // Which copy is better? More pixels first; when the size is about the same, the bigger file (less compression).
  function better(a, b) {
    const pa = a.w * a.hgt, pb = b.w * b.hgt;
    if (pa > pb * 1.05) return true;
    if (pb > pa * 1.05) return false;
    return a.bytes > b.bytes * 1.1;
  }

  async function grayOf(blob) {
    const bmp = await createImageBitmap(blob);
    try {
      const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(9, 8) : Object.assign(document.createElement('canvas'), { width: 9, height: 8 });
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, 0, 0, 9, 8);
      const d = ctx.getImageData(0, 0, 9, 8).data;
      const gray = [];
      for (let i = 0; i < d.length; i += 4) gray.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      return { gray, w: bmp.width, hgt: bmp.height };
    } finally {
      if (bmp.close) bmp.close();
    }
  }
  // { h, w, hgt, bytes } for an image blob; h is null when it can't be hashed
  async function infoOf(blob) {
    const { gray, w, hgt } = await grayOf(blob);
    return { h: w >= 48 && hgt >= 48 ? dhashFromGray(gray) : null, w, hgt, bytes: blob.size };
  }

  // gif included: a "GIF" bdsmlr saved as a silent .mp4 may already have been re-encoded (see gifify.js) into a real
  // .gif file by the time this runs - that's still a picture whose look-alikes are worth catching, same as a jpeg.
  const IMG_EXT = /\.(jpe?g|png|webp|bmp|gif)(\?|$)/i;
  const isImageFile = (f) => (f.blob ? /^image\/(jpeg|png|webp|bmp|gif)/.test(f.blob.type) : IMG_EXT.test(f.name || ''));

  /* Filter a post's files: look-alikes of pictures saved before are dropped (unless this one is better quality).
   * Returns { files, skipped, upgraded }. Any problem (can't download it, can't decode it) just keeps the file. */
  async function filterFiles(files, fetcher) {
    const out = [];
    let skipped = 0;
    let upgraded = 0;
    for (const f of files) {
      if (!isImageFile(f) || f.optional || f.clip) {
        out.push(f);
        continue;
      }
      try {
        let blob = f.blob;
        if (!blob) blob = (await fetcher(f.url)).blob;
        if (!blob || !/^image\//.test(blob.type) || blob.size < 2000) {
          out.push(blob && /^image\//.test(blob.type) ? { ...f, url: undefined, blob } : f);
          continue;
        }
        const info = await infoOf(blob);
        if (!info.h) {
          out.push({ name: f.name, blob, key: f.key });
          continue;
        }
        const verdict = await BD.send({ type: 'bd:imgSeen', item: { ...info, name: f.name } });
        if (verdict === 'dup') skipped++;
        else {
          if (verdict === 'better') upgraded++;
          out.push({ name: f.name, blob, key: f.key });
        }
      } catch (e) {
        out.push(f);
      }
    }
    return { files: out, skipped, upgraded };
  }

  BD.phash = { dhashFromGray, hamming, similar, better, infoOf, filterFiles, THRESHOLD };
})(globalThis);
