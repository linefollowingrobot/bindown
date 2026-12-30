/* BinDown video player. Runs as an extension page inside an iframe on the site you are on, so the site's own security
 * rules (which often block video from other servers) don't apply, and it can fetch the video without CORS limits.
 * Talks to the page's BinDown script only through postMessage: init in, choose / cancel out. */
const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
//#full
const DEFAULT_PROXIES = ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy/?quest={url}'];
//#end

let post = null;
let current = null;
const blobs = {}; // quality key -> { blob, via }
let stall = 0;

const send = (m) => window.parent.postMessage({ __bindownPlayer: 1, ...m }, '*');
const setNote = (t, bad) => {
  $('note').textContent = t || '';
  $('note').className = bad ? 'bad' : '';
};

//#full
async function settings() {
  try {
    return (await api.storage.local.get('settings')).settings || {};
  } catch (e) {
    return {};
  }
}
//#end
const timed = (u, opts, ms) => {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return fetch(u, { ...opts, signal: c.signal }).finally(() => clearTimeout(t));
};

// What does the server actually answer for this video address? (the browser only says "format not supported")
async function probe(url) {
  try {
    const r = await timed(url, { headers: { Range: 'bytes=0-1' }, credentials: 'omit' }, 8000);
    return { status: r.status, type: r.headers.get('content-type') || 'unknown' };
  } catch (e) {
    return { err: e && e.name === 'AbortError' ? 'no answer within 8 seconds (blocked or geo-restricted?)' : (e && e.message) || String(e) };
  }
}

async function fetchBlob(url) {
//#full
  const s = await settings();
//#end
  let err;
  try {
    const r = await timed(url, { credentials: 'omit' }, 15000);
    if (r.ok) {
      const b = await r.blob();
      if (b.size > 2000 && !/text|json|html/.test(b.type)) return { blob: b, via: null };
      err = new Error('the server sent ' + (b.type || 'something that is not a video'));
    } else err = new Error('HTTP ' + r.status);
  } catch (e) {
    err = e && e.name === 'AbortError' ? new Error('no answer within 15 seconds') : e;
  }
//#full
  const proxies = s.useProxy === false ? [] : s.proxies || DEFAULT_PROXIES;
  if (!proxies.length) throw err;
  try {
    return await Promise.any(
      proxies.map(async (tpl) => {
        const r = await timed(tpl.replace('{url}', encodeURIComponent(url)), { credentials: 'omit' }, 15000);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const b = await r.blob();
        if (!(b.size > 2000 && !/text|json|html/.test(b.type))) throw new Error('not a video');
        return { blob: b, via: new URL(tpl.replace('{url}', 'x')).hostname };
      })
    );
  } catch (e) {
    throw err;
  }
//#store
//~   throw err;
//#end
}

function play() {
  const video = $('v');
  const t = video.currentTime || 0;
  clearTimeout(stall);
  stall = setTimeout(() => {
    if (video.readyState < 2 && !blobs[current.key]) onFail();
  }, 8000);
  video.addEventListener('loadeddata', () => clearTimeout(stall), { once: true });
  video.src = blobs[current.key] ? URL.createObjectURL(blobs[current.key].blob) : current.url;
  video.addEventListener('loadedmetadata', () => { try { video.currentTime = t; } catch (e) {} }, { once: true });
  video.muted = false;
  video.play().catch(() => {
    video.muted = true; // autoplay with sound refused: use the speaker icon on the player
    video.play().catch(() => {});
  });
  $('chips').replaceChildren(
    ...post.variants.map((v) => {
      const b = document.createElement('button');
      b.className = v.key === current.key ? 'on' : '';
      b.textContent = v.label;
      b.onclick = () => { current = v; play(); };
      return b;
    })
  );
  $('dl').textContent = 'Download ' + current.label;
}

async function onFail() {
  const key = current.key;
  if (blobs[key]) return;
  setNote('The video could not be played directly - checking why...');
  const p = await probe(current.url);
  const why = p.err ? p.err : p.status >= 400 ? `the server answered HTTP ${p.status}` : /video|octet/.test(p.type) ? `the server sent a video (${p.type}) but this browser can't play it` : `the server sent ${p.type}, not a video`;
//#full
  setNote(`Could not play it directly: ${why}. Trying a free proxy...`, true);
//#store
//~   setNote(`Could not play it directly: ${why}. Loading it another way...`, true);
//#end
  try {
    blobs[key] = await fetchBlob(current.url);
//#full
    setNote(blobs[key].via ? `Loaded through the free proxy ${blobs[key].via} (its operator can see this video link).` : 'Loaded.');
//#store
//~     setNote('Loaded.');
//#end
    if (current.key === key) play();
  } catch (e) {
    setNote(`Preview unavailable: ${why}. You can still try Download, or switch quality.`, true);
  }
}
$('v').addEventListener('error', onFail);

//#full
$('proxy').onclick = async () => {
  const key = current.key;
  setNote('Loading through a free proxy...');
  try {
    const s = await settings();
    const proxies = s.proxies || DEFAULT_PROXIES;
    blobs[key] = await Promise.any(
      proxies.map(async (tpl) => {
        const r = await timed(tpl.replace('{url}', encodeURIComponent(current.url)), { credentials: 'omit' }, 20000);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const b = await r.blob();
        if (!(b.size > 2000 && !/text|json|html/.test(b.type))) throw new Error('not a video');
        return { blob: b, via: new URL(tpl.replace('{url}', 'x')).hostname };
      })
    ).catch(() => {
      throw new Error('none of the free proxies could load it (they are unreliable; you can add your own in the BinDown popup)');
    });
    setNote(`Loaded through the free proxy ${blobs[key].via}.`);
    if (current.key === key) play();
  } catch (e) {
    setNote(e.message || String(e), true);
  }
};

//#end
//#full
$('dl').onclick = () => send({ type: 'choose', key: current.key, blob: blobs[current.key] ? blobs[current.key].blob : null, remember: $('rem').checked });
//#store
//~ $('dl').onclick = () => send({ type: 'choose', key: current.key, blob: blobs[current.key] ? blobs[current.key].blob : null });
//#end
$('cancel').onclick = () => send({ type: 'cancel' });

window.addEventListener('message', (e) => {
  const d = e.data;
  if (e.source !== window.parent || !d || d.__bindownPlayer !== 2 || d.type !== 'init' || !Array.isArray(d.variants) || !d.variants.length) return;
  post = { variants: d.variants.filter((v) => typeof v.url === 'string' && /^https:\/\//.test(v.url)) };
  if (!post.variants.length) return;
  current = post.variants[0];
  $('title').textContent = d.title || 'Preview';
  $('info').textContent = d.hasAudio === true ? 'This clip has sound. If a quality has no sound, try the other one.' : d.hasAudio === false ? 'This clip has no audio track.' : '';
  play();
});
send({ type: 'ready' });
