const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const DEFAULTS = {
  rootFolder: 'BinDown',
  fileConcurrency: 3,
  postConcurrency: 2,
  pageDelayMs: 1500,
  redgifsQuality: 'hd',
  useProxy: true,
  dedupeMedia: true,
  dedupeSimilar: true,
  removeCopies: true,
  autoRepair: true,
  bdsmlrGifify: true,
  proxies: ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy/?quest={url}'],
};

async function load() {
  const { settings = {} } = await api.storage.local.get('settings');
  const s = { ...DEFAULTS, ...settings };
  $('root').value = s.rootFolder;
  $('fc').value = s.fileConcurrency;
  $('pd').value = s.pageDelayMs;
  $('rq').value = s.redgifsQuality === 'sd' ? 'sd' : 'hd';
  $('px').checked = !!s.useProxy;
  $('pl').value = s.proxies.join('\n');
  $('dd').checked = s.dedupeMedia !== false;
  $('ds').checked = s.dedupeSimilar !== false;
  $('rc').checked = s.removeCopies !== false;
  $('gf').checked = s.bdsmlrGifify !== false;
  $('ar').checked = s.autoRepair !== false;
  BDRecord.counts().then((c) => {
    const n = (x) => x.toLocaleString();
    $('recNow').textContent = `${n(c.ok)} files on record.` + (c.retry + c.ask ? ` ${n(c.retry + c.ask)} failed ones will be tried again.` : '') + (c.gone ? ` ${n(c.gone)} could not be downloaded.` : '');
  }, () => {});
  const { imgs = [] } = await api.storage.local.get('imgs');
  $('imgCount').textContent = imgs.length + ' remembered';
  const { media = {} } = await api.storage.local.get('media');
  $('mediaCount').textContent = Object.keys(media).length + ' remembered';
  await history();
}

$('forgetImgs').addEventListener('click', async () => {
  await api.storage.local.remove('imgs');
  $('imgCount').textContent = '0 remembered';
});
$('forgetMedia').addEventListener('click', async () => {
  const all = await api.storage.local.get(null);
  await api.storage.local.remove(['media', ...Object.keys(all).filter((k) => k.startsWith('files:'))]);
  $('mediaCount').textContent = '0 remembered';
});

// Firefox keeps the sites in the manifest switched off until you allow them: offer a one-click way to allow them all.
(async () => {
  try {
    const origins = api.runtime.getManifest().host_permissions || [];
    if (!origins.length || (await api.permissions.contains({ origins }))) return; // Chrome: already granted
    $('perm').style.display = 'block';
    $('allow').addEventListener('click', async () => {
      try {
        if (await api.permissions.request({ origins })) $('perm').style.display = 'none';
      } catch (e) {
        $('allow').textContent = 'Could not ask the browser: ' + (e.message || e);
      }
    });
  } catch (e) {}
})();

$('clean').addEventListener('click', () => {
  api.tabs.create({ url: api.runtime.getURL('clean/clean.html') });
  window.close();
});
if (typeof showDirectoryPicker !== 'function') $('cleanHint').textContent += ' Firefox lets an extension see and delete by itself only what it saved since Firefox was started, so use this for older files.';
$('rglink').addEventListener('click', () => {
  api.tabs.create({ url: api.runtime.getURL('redgifs/redgifs.html') });
  window.close();
});

$('save').addEventListener('click', async () => {
  const { settings = {} } = await api.storage.local.get('settings');
  const clamp = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);
  // proxy templates must be https and contain {url}
  const proxies = $('pl').value.split('\n').map((x) => x.trim()).filter((x) => /^https:\/\/.+\{url\}/.test(x));
  await api.storage.local.set({
    settings: {
      ...settings,
      rootFolder: $('root').value.trim() || 'BinDown',
      fileConcurrency: clamp($('fc').value, 1, 6, 3),
      pageDelayMs: clamp($('pd').value, 500, 15000, 1500),
      redgifsQuality: $('rq').value,
      useProxy: $('px').checked,
      dedupeMedia: $('dd').checked,
      dedupeSimilar: $('ds').checked,
      removeCopies: $('rc').checked,
      bdsmlrGifify: $('gf').checked,
      autoRepair: $('ar').checked,
      proxies: proxies.length ? proxies : DEFAULTS.proxies,
    },
  });
  $('saved').textContent = 'Saved';
  setTimeout(() => ($('saved').textContent = ''), 1500);
});

async function history() {
  const all = await api.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith('done:'));
  const box = $('hist');
  box.replaceChildren();
  if (!keys.length) {
    const p = document.createElement('p');
    p.textContent = 'Nothing downloaded yet.';
    box.append(p);
    return;
  }
  for (const k of keys.sort()) {
    const [, platform, ...rest] = k.split(':');
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('span');
    label.textContent = `${rest.join(':')} (${platform}) - ${Object.keys(all[k]).length} posts`;
    const btn = document.createElement('button');
    btn.textContent = 'Clear';
    btn.addEventListener('click', async () => {
      await api.storage.local.remove(k);
      history();
    });
    row.append(label, btn);
    box.append(row);
  }
}
load();

// videos being put together in the background (jobs.js), and how the last ones ended
const nowRows = new Map();
async function now() {
  const { jobs = [], done = [] } = (await api.runtime.sendMessage({ type: 'bd:jobs' }).catch(() => null)) || {};
  const list = [...jobs, ...done.filter((j) => Date.now() - j.at < 3600000)];
  $('now').style.display = list.length ? '' : 'none';
  for (const [id, r] of nowRows) if (!list.some((j) => j.id === id)) r.row.remove(), nowRows.delete(id);
  for (const j of list) {
    const going = !['done', 'failed', 'cancelled'].includes(j.state);
    let r = nowRows.get(j.id);
    if (!r || r.going !== going) {
      if (r) r.row.remove();
      r = { going, row: document.createElement('div'), text: document.createElement('span') };
      r.row.className = 'row';
      r.row.append(r.text);
      const add = (label, type) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.addEventListener('click', () => api.runtime.sendMessage({ type, id: j.id }).then(now, now));
        r.row.append(b);
      };
      if (going && j.live) add('Stop and save', 'bd:job:stop');
      if (going) add('Cancel', 'bd:job:cancel');
      nowRows.set(j.id, r);
      $('nowList').append(r.row);
    }
    r.text.textContent = `${j.name}: ${j.text || j.state}`;
  }
}
now();
setInterval(now, 1000);
