/* Is this the same file? Shared by the background, folder mode and the "Check my downloads" page.
 * Copies are only ever deleted after comparing every byte (sameBytes / findCopies). The short fingerprint (print) is
 * only used to skip a download, never to delete anything. */
(function (g) {
  'use strict';
  if (g.BDSame) return;

  // "photo (2).jpg" (Chrome) / "photo(2).jpg" (Firefox) -> { stem: 'photo', n: 2, ext: '.jpg' }; n is 0 for a plain name
  function parts(name) {
    const m = /^(.*?)(\.[^.]*)?$/s.exec(String(name));
    const c = /^(.+?) ?\((\d+)\)$/s.exec(m[1]);
    return { stem: c ? c[1] : m[1], n: c ? +c[2] : 0, ext: m[2] || '' };
  }
  // The number the browser added because the wanted name was taken (0: it wasn't): "a.jpg" saved as "a(1).jpg" -> 1
  function copyNumber(want, got) {
    const cut = (s) => String(s).replace(/\.[^.]*$/, '').toLowerCase();
    const w = cut(want);
    const s = cut(got);
    const m = s.startsWith(w) && /^ ?\((\d+)\)$/.exec(s.slice(w.length));
    return m ? +m[1] : 0;
  }

  function equal(a, b) {
    if (a.byteLength !== b.byteLength) return false;
    const n = a.byteLength >> 2;
    const x = new Int32Array(a, 0, n);
    const y = new Int32Array(b, 0, n);
    for (let i = 0; i < n; i++) if (x[i] !== y[i]) return false;
    const p = new Uint8Array(a, n * 4);
    const q = new Uint8Array(b, n * 4);
    for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
    return true;
  }
  // every byte of two Files / Blobs (stops at the first difference; never holds more than a few MB of either)
  async function sameBytes(a, b) {
    if (a.size !== b.size) return false;
    for (let at = 0, step = 65536; at < a.size; at += step, step = 4194304) {
      const [x, y] = await Promise.all([a.slice(at, at + step).arrayBuffer(), b.slice(at, at + step).arrayBuffer()]);
      if (!x.byteLength || !equal(x, y)) return false;
    }
    return true;
  }

  // The copy worth keeping comes first: a plain name before a numbered one, then the oldest file
  const keepFirst = (a, b) => parts(a.name).n - parts(b.name).n || a.file.lastModified - b.file.lastModified || (a.name < b.name ? -1 : 1);

  /* Files of ONE folder, [{ name, file }] -> [{ keep, copies: [...] }]: only files whose every byte is the same.
   * Empty files are never "copies" of each other. */
  async function findCopies(files, onStep) {
    const bySize = new Map();
    for (const f of files) if (f.file.size) bySize.has(f.file.size) ? bySize.get(f.file.size).push(f) : bySize.set(f.file.size, [f]);
    const out = [];
    for (const list of bySize.values()) {
      if (list.length < 2) continue;
      const groups = [];
      for (const f of list.sort(keepFirst)) {
        let home = null;
        for (const gr of groups)
          if (await sameBytes(gr.keep.file, f.file)) {
            home = gr;
            break;
          }
        if (home) home.copies.push(f);
        else groups.push({ keep: f, copies: [] });
        if (onStep) onStep();
      }
      out.push(...groups.filter((x) => x.copies.length));
    }
    return out;
  }

  /* What a broken-off download leaves behind: an empty file (Firefox reserves the name, then writes "<name>.part").
   * Left alone while it may still be downloading: it, or its .part, changed within the last hour. */
  function emptyLeftovers(files, now) {
    const HOUR = 3600 * 1000;
    const old = (f) => (now || Date.now()) - f.file.lastModified > HOUR;
    const byName = new Map(files.map((f) => [f.name.toLowerCase(), f]));
    return files.filter((f) => {
      const part = byName.get(f.name.toLowerCase() + '.part');
      return !f.file.size && !/\.part$/i.test(f.name) && old(f) && (!part || old(part));
    });
  }

  // Short identity of some media: its size and a hash of its first 64 KB ("123456:ab12...")
  const HEAD = 65536;
  async function print(head, size) {
    if (!(size > 0) || !g.crypto || !g.crypto.subtle) return null;
    const h = new Uint8Array(await g.crypto.subtle.digest('SHA-1', head));
    return size + ':' + Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
  }
  const printOfBlob = async (blob) => print(await blob.slice(0, HEAD).arrayBuffer(), blob.size);

  // What a file really is, from its first bytes: 'gif', 'mp4', 'webm', 'webp', 'jpg', 'png',
  // 'text' (a web page or an error message), '' (something else)
  function kind(head) {
    const b = head instanceof Uint8Array ? head : new Uint8Array(head);
    const s = (from, to) => String.fromCharCode(...b.subarray(from, to));
    if (s(0, 4) === 'GIF8') return 'gif';
    if (s(4, 8) === 'ftyp') return /^(avi[fs]|hei[cfsx]|mif1|msf1)$/.test(s(8, 12)) ? '' : 'mp4';
    if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'webp';
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
    if (b[0] === 0x89 && s(1, 4) === 'PNG') return 'png';
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
    return /^(\xef\xbb\xbf)?\s*(<(!doctype|html|head|body|\?xml|error)|\{\s*")/i.test(s(0, 24)) ? 'text' : '';
  }
  const MEDIA = /\.(gif|jpe?g|png|webp|mp4|m4v|mov|webm)$/i;
  const isMedia = (name) => MEDIA.test(String(name));
  /* The name with the ending that fits, when the ending would keep it from opening: a video called .gif or .jpg, a
   * picture called .mp4, anything but a GIF called .gif. (Programs sort out .jpg / .png / .webp by themselves.) */
  function rightName(name, k) {
    const m = MEDIA.exec(String(name));
    if (!m || !k || k === 'text') return name;
    const ext = m[1].toLowerCase();
    const video = (x) => /^(mp4|m4v|mov|webm)$/.test(x);
    const wrong = video(ext) !== video(k) || (ext === 'gif' && k !== 'gif');
    return wrong ? name.slice(0, m.index) + '.' + k : name;
  }

  /* Take a finished download's file off the disk, and make sure it is gone -> true when it is.
   * Firefox calls a download complete a moment before it has written its "came from the internet" mark, and writing that
   * brings a file deleted too early back, empty. So: wait, delete, and look again until there is nothing left to delete;
   * and, as a busy computer can be later still, once more after one and after four seconds, behind the caller's back.
   * free(): asked before those late looks: false when something new was saved under that name in the meantime. */
  const late = new Set();
  const settled = () => Promise.all([...late]);
  async function removeFile(api, id, free) {
    let gone = false;
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 50 * (gone ? 1 : i + 1)));
      const did = await api.downloads.removeFile(id).then(() => true, () => false);
      if (did) gone = true;
      else if (gone) break; // nothing there any more
    }
    const forget = () => api.downloads.erase({ id }).catch(() => {});
    let firefox = false;
    try {
      firefox = api.runtime.getURL('').startsWith('moz-extension:');
    } catch (e) {}
    if (!firefox) return await forget(), gone;
    const p = (async () => {
      for (const ms of [1000, 3000]) {
        await new Promise((r) => setTimeout(r, ms));
        if (free && !free()) break;
        await api.downloads.removeFile(id).catch(() => {});
      }
      await forget();
    })();
    late.add(p);
    p.finally(() => late.delete(p));
    return gone;
  }

  g.BDSame = { removeFile, settled, parts, copyNumber, sameBytes, findCopies, emptyLeftovers, print, printOfBlob, HEAD, kind, isMedia, rightName };
})(globalThis);
