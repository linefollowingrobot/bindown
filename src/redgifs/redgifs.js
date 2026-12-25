/* BinDown RedGIFs link page: paste a link, preview, choose HD/SD, save. Runs as an extension page, so it works even when
 * redgifs.com itself is blocked (it only needs api.redgifs.com / the media host, or the free proxies from the settings). */
const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const DEFAULTS = {
  rootFolder: 'BinDown',
  redgifsQuality: 'hd',
  useProxy: true,
  proxies: ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy/?quest={url}'],
};
const clean = (s) => String(s ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 80) || 'unknown';
const settings = async () => ({ ...DEFAULTS, ...((await api.storage.local.get('settings')).settings || {}) });

let token = null;
let gif = null; // { id, owner, variants }
let current = null;
const blobs = {}; // quality key -> { blob, via }
let dir = null; // chosen folder handle (this page only)

const status = (t, cls) => {
  $('status').textContent = t;
  $('status').className = cls || '';
};

function idFrom(text) {
  const t = String(text).trim();
  const m = t.match(/redgifs\.com\/(?:watch|ifr|i)\/([A-Za-z0-9]+)/i) || t.match(/^([A-Za-z0-9]{6,})$/);
  return m ? m[1].toLowerCase() : null;
}
async function callJson(url, headers) {
  const r = await api.runtime.sendMessage({ type: 'bd:fetchJson', url, headers, proxy: true });
  if (r && r.error) throw new Error(r.error);
  return r;
}
async function getToken() {
  if (token && token.exp > Date.now()) return token.v;
  const j = await callJson('https://api.redgifs.com/v2/auth/temporary');
  if (!j || !j.token) throw new Error('RedGIFs did not give an access token');
  token = { v: j.token, exp: Date.now() + 20 * 60 * 1000 };
  return token.v;
}
async function fetchBlob(url) {
  let err;
  try {
    const r = await fetch(url);
    if (r.ok) return { blob: await r.blob(), via: null };
    err = new Error('HTTP ' + r.status);
  } catch (e) {
    err = e;
  }
  const s = await settings();
  if (!s.useProxy) throw err;
  for (const tpl of s.proxies) {
    try {
      const r = await fetch(tpl.replace('{url}', encodeURIComponent(url)));
      if (!r.ok) continue;
      const b = await r.blob();
      if (b.size > 2000 && !/text|json|html/.test(b.type)) return { blob: b, via: new URL(tpl.replace('{url}', 'x')).hostname };
    } catch (e) {}
  }
  throw err;
}

function play() {
  const video = $('v');
  const t = video.currentTime || 0;
  video.src = blobs[current.key] ? URL.createObjectURL(blobs[current.key].blob) : current.url;
  video.addEventListener('loadedmetadata', () => { try { video.currentTime = t; } catch (e) {} }, { once: true });
  video.muted = false;
  video.play().catch(() => {
    video.muted = true; // autoplay with sound refused: use the speaker icon on the player
    video.play().catch(() => {});
  });
  $('chips').replaceChildren(
    ...gif.variants.map((v) => {
      const b = document.createElement('button');
      b.className = 'chip' + (v.key === current.key ? ' on' : '');
      b.textContent = v.label;
      b.onclick = () => { current = v; play(); };
      return b;
    })
  );
  $('dl').textContent = 'Download ' + current.label;
}

$('v').addEventListener('error', async () => {
  const key = current && current.key;
  if (!key || blobs[key]) return;
  $('note').textContent = 'Could not play it directly (blocked?) - trying a free proxy...';
  try {
    blobs[key] = await fetchBlob(current.url);
    $('note').textContent = blobs[key].via ? `Loaded through the free proxy ${blobs[key].via} (its operator can see this video link).` : '';
    if (current.key === key) play();
  } catch (e) {
    $('note').textContent = 'Preview unavailable (' + (e.message || e) + '). You can still try to download.';
  }
});

async function load() {
  const id = idFrom($('link').value);
  if (!id) return status('That does not look like a RedGIFs link.', 'bad');
  $('result').style.display = 'none';
  status('Loading...');
  try {
    const j = await callJson('https://api.redgifs.com/v2/gifs/' + id, { Authorization: 'Bearer ' + (await getToken()) });
    const u = (j.gif && j.gif.urls) || {};
    const variants = [];
    if (u.hd) variants.push({ key: 'hd', label: 'HD', url: u.hd, name: `${id}.mp4` });
    if (u.sd) variants.push({ key: 'sd', label: 'SD', url: u.sd, name: `${id}_sd.mp4` });
    if (!variants.length) throw new Error('RedGIFs returned no video for this link.');
    gif = { id, owner: clean(j.gif.userName || 'redgifs'), variants, hasAudio: typeof j.gif.hasAudio === 'boolean' ? j.gif.hasAudio : null };
    const want = (await settings()).redgifsQuality;
    current = variants.find((v) => v.key === want) || variants[0];
    for (const k of Object.keys(blobs)) delete blobs[k];
    $('result').style.display = 'block';
    $('note').textContent = gif.hasAudio === true ? 'This clip has sound.' : gif.hasAudio === false ? 'This clip has no audio track (RedGIFs lists it as silent).' : '';
    status('');
    play();
  } catch (e) {
    status(e.message || String(e), 'bad');
  }
}

async function waitDownload(id) {
  return new Promise((resolve) => {
    const done = (d) => resolve(d.state === 'complete' ? { ok: true } : { ok: false, error: d.error || 'interrupted' });
    const l = (delta) => {
      if (delta.id === id && delta.state && delta.state.current !== 'in_progress') {
        api.downloads.onChanged.removeListener(l);
        api.downloads.search({ id }).then(([d]) => done(d));
      }
    };
    api.downloads.onChanged.addListener(l);
    api.downloads.search({ id }).then(([d]) => d && d.state !== 'in_progress' && (api.downloads.onChanged.removeListener(l), done(d)));
  });
}

async function save() {
  const v = current;
  const s = await settings();
  $('dl').disabled = true;
  status('Saving...');
  try {
    if (dir) {
      const { blob } = blobs[v.key] || (await fetchBlob(v.url));
      const sub = await (await dir.getDirectoryHandle('redgifs', { create: true })).getDirectoryHandle(gif.owner, { create: true });
      const w = await (await sub.getFileHandle(v.name, { create: true })).createWritable();
      await w.write(blob);
      await w.close();
      status(`Saved to ${dir.name}/redgifs/${gif.owner}/${v.name}`, 'good');
      return;
    }
    const filename = `${clean(s.rootFolder)}/redgifs/${gif.owner}/${v.name}`;
    const look = await api.runtime.sendMessage({ type: 'bd:onDisk', folder: `redgifs/${gif.owner}`, names: [v.name], fresh: true }).catch(() => null);
    const there = (look && look.names && look.names[v.name]) || {};
    if (there.have) return status(`Already downloaded - it is in Downloads/${filename}`, 'good');
    const attempt = async (url) => {
      let id;
      try {
        id = await api.downloads.download({ url, filename, conflictAction: there.replace ? 'overwrite' : 'uniquify', saveAs: false });
      } catch (e) {
        return { ok: false, error: /cancel/i.test(String(e.message)) ? 'USER_CANCELED' : String(e.message || e) };
      }
      return waitDownload(id);
    };
    let r = await attempt(blobs[v.key] ? URL.createObjectURL(blobs[v.key].blob) : v.url);
    if (!r.ok && r.error !== 'USER_CANCELED' && !blobs[v.key]) {
      status('Direct download failed - trying through a free proxy...');
      blobs[v.key] = await fetchBlob(v.url);
      r = await attempt(URL.createObjectURL(blobs[v.key].blob));
    }
    if (r.ok) status(`Saved to Downloads/${filename}`, 'good');
    else if (r.error === 'USER_CANCELED') status("Chrome asked where to save and it was dismissed. Turn off 'Ask where to save each file' in Chrome's download settings, or use 'Choose save folder...'.", 'bad');
    else status('Download failed: ' + r.error, 'bad');
  } catch (e) {
    status(e.message || String(e), 'bad');
  } finally {
    $('dl').disabled = false;
  }
}

if (typeof showDirectoryPicker === 'function') {
  $('pick').style.display = '';
  $('pick').onclick = async () => {
    try {
      dir = await showDirectoryPicker({ id: 'bindown', mode: 'readwrite', startIn: 'downloads' });
      $('pick').textContent = 'Saving to: ' + dir.name;
    } catch (e) {
      if (e && e.name === 'SecurityError') status("Chrome doesn't allow your Downloads/Documents/Desktop folder itself - make a new folder inside it and pick that.", 'bad');
    }
  };
}
$('load').onclick = load;
$('link').addEventListener('keydown', (e) => e.key === 'Enter' && load());
$('dl').onclick = save;
const q = new URLSearchParams(location.search).get('u');
if (q) {
  $('link').value = q;
  load();
}
