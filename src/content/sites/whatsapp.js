/* WhatsApp Web: statuses (stories), and photos/videos in chats. WhatsApp serves media to the page as in-memory blobs,
 * so BinDown copies the blob from the page. "Auto-save" saves every status as it plays. Nothing leaves your computer. */
(function (g) {
  'use strict';
  const BD = g.BinDown;
  const U = BD.util;

  // the biggest visible <img>/<video> whose source is an in-memory blob
  function bigMedia(min) {
    const els = [...document.querySelectorAll('video, img')].filter((el) => {
      const r = el.getBoundingClientRect();
      const s = el.currentSrc || el.src || '';
      return s.startsWith('blob:') && r.width >= min && r.height >= min && r.bottom > 0 && r.top < innerHeight;
    });
    els.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height);
    return els[0] || null;
  }

  async function toPost(media) {
    const src = media.currentSrc || media.src;
    const blob = await (await fetch(src)).blob();
    const ext = U.extFromMime(blob.type, media.tagName === 'VIDEO' ? '.mp4' : '.jpg');
    const d = new Date();
    const stamp = `${U.ymd(d)}_${U.pad(d.getHours())}${U.pad(d.getMinutes())}${U.pad(d.getSeconds())}`;
    const id = 'wa_' + stamp + '_' + Math.random().toString(36).slice(2, 6);
    return { platform: 'whatsapp', owner: 'status', id, folder: 'whatsapp', files: [{ name: `whatsapp_${stamp}${ext}`, url: src, blob }] };
  }

  // created once so it keeps its on/off state
  const autoSaver = BD.makeAutoSaver({
    label: 'Auto-save every status as it plays',
    hint: 'Open a contact’s status, turn this on, and let it play (or tap through). Each photo/video is saved in the background.',
    find: () => bigMedia(300),
    toPost,
  });

  const site = {
    platform: 'whatsapp',
    label: 'WhatsApp',
    // bottom-right is the message box / send button, left is the chat list and nav rail: sit just under the chat header
    fab: { right: '22px', top: '84px' },
    emptyHint: 'Open a status or a photo/video and click the round button, or turn on auto-save while watching statuses.',
    detectTarget(path, e) {
      const media = BD.mediaAt(e, 200);
      return media && (media.currentSrc || media.src || '').startsWith('blob:') ? { el: media, ref: { el: media } } : null;
    },
    resolve: (ref) => toPost(ref.el),
    context() {
      const ctx = { actions: [autoSaver] };
      const m = bigMedia(250);
      if (m) ctx.single = { label: 'Download what is on screen', ref: { el: m }, hint: 'The status, photo or video that is open now' };
      return ctx;
    },
  };
  site.__test = { toPost };
  BD.register(site);
})(globalThis);
