/* RedGIFs resolver (shared by redgifs.com and reddit.com).
 * API calls go through the background script (cross-origin). If RedGIFs is blocked on your network, the background
 * retries through the free proxies in Settings. Returns a post with HD and SD variants so you can preview and choose. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  let tok = null;
  async function token() {
    if (tok && tok.exp > Date.now()) return tok.v;
    const j = await BD.bgFetchJson('https://api.redgifs.com/v2/auth/temporary', null, true);
    if (!j || !j.token) throw new Error('RedGIFs did not give an access token');
    tok = { v: j.token, exp: Date.now() + 20 * 60 * 1000 };
    return tok.v;
  }
  BD.redgifs = {
    idFromUrl(u) {
      const m = String(u).match(/redgifs\.com\/(?:watch|ifr|i)\/([A-Za-z0-9]+)/i);
      return m ? m[1].toLowerCase() : null;
    },
    variantsFromGif(gif, id) {
      const urls = (gif && gif.urls) || {};
      const out = [];
      if (urls.hd) out.push({ key: 'hd', label: 'HD', url: urls.hd, name: `${id}.mp4` });
      if (urls.sd) out.push({ key: 'sd', label: 'SD', url: urls.sd, name: `${id}_sd.mp4` });
      return out;
    },
    async resolve(id) {
      id = id.toLowerCase();
      const j = await BD.bgFetchJson('https://api.redgifs.com/v2/gifs/' + id, { Authorization: 'Bearer ' + (await token()) }, true);
      const gif = j && j.gif;
      const variants = BD.redgifs.variantsFromGif(gif, id);
      if (!variants.length) throw new Error('RedGIFs returned no video for ' + id);
      const owner = (gif.userName || 'redgifs').toString();
      return {
        platform: 'redgifs',
        owner,
        id,
        title: `RedGIFs ${id}` + (gif.userName ? ` by ${gif.userName}` : ''),
        hasAudio: typeof gif.hasAudio === 'boolean' ? gif.hasAudio : null, // does the clip have a sound track? (shown in the preview)
        folder: 'redgifs/' + owner,
        variants,
        files: [{ url: variants[0].url, name: variants[0].name }],
        proxyFallback: true, // if the video address is blocked, fetch it through a free proxy and save the bytes
      };
    },
  };
})(globalThis);
