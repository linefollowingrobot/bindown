/* BinDown's background, third part: videos that have to be put together from pieces (grab.js does that). Nothing is
 * opened for it: the page that asked shows a small box with the progress (core.js), the toolbar popup lists them all,
 * and they go on when that page is closed. Same scope as background.js.
 *
 * Firefox's background does the work itself. Chrome's is a service worker, which can't, so it starts an invisible page
 * ("offscreen document") and only does what that page can't: headers and saving. */
(function (g) {
  'use strict';
  const all = new Map(); // id -> the job: { id, kind, url, name, folder, ..., tab, frame, at, tries, shown: last state }
  const ends = new Map(); // id -> called when it is over (until then the background stays awake)
  const over = (s) => ['done', 'failed', 'cancelled'].includes(s.state);
  const session = () => api.storage.session;
  const keep = () => api.storage.local.set({ jobs: [...all.values()].map(({ shown, ...job }) => job) });

  /* ---- where the work is done ---- */
  const OFF = api.offscreen;
  const here = !OFF && g.BDGrab ? g.BDGrab.service({ allow, save, state: onState }) : null;
  let opening = null;
  let closing = 0;
  const openPage = () =>
    (opening =
      opening ||
      OFF.createDocument({ url: 'grab/offscreen.html', reasons: ['BLOBS', 'DOM_PARSER'], justification: 'Puts the pieces of a video together' })
        .catch((e) => {
          if (!/single offscreen/i.test(e.message)) throw e; // (it is open already)
        })
        .finally(() => (opening = null)));
  const tell = (what) => api.runtime.sendMessage({ to: 'bd-offscreen', ...what });
  const work = {
    async start(job) {
      if (here) return void here.start(job);
      clearTimeout(closing);
      await openPage();
      if (all.has(job.id)) await tell({ do: 'start', job }); // (not cancelled in the meantime)
    },
    cancel: async (id) => (here ? here.cancel(id) : tell({ do: 'cancel', id })),
    stop: async (id) => (here ? here.stop(id) : tell({ do: 'stop', id })),
    running: async () => (here ? here.list() : ((await tell({ do: 'list' }).catch(() => null)) || {}).running || []),
  };
  // Chrome: should its page ever crash, its downloads must not look as if they were still going
  let watch = 0;
  const watchPage = () => {
    if (here || watch) return;
    watch = setInterval(async () => {
      if (!all.size) return clearInterval(watch), (watch = 0);
      const before = [...all.keys()];
      const running = await work.running();
      for (const id of before) if (all.has(id) && all.get(id).sent && !running.includes(id)) onState({ id, state: 'failed', text: 'The browser stopped this download. Please start it again.' });
    }, 30000);
  };

  /* ---- starting ---- */
  const secs = (v) => Math.max(0, Math.min(86400, +v || 0));
  async function start({ job }, sender) {
    if (!job || !/^https?:/.test(job.url) || !['hls', 'dash', 'file'].includes(job.kind)) throw new Error('nothing to download');
    await ready;
    const tab = sender && sender.tab ? sender.tab.id : null;
    const row = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), kind: job.kind, url: job.url, pick: job.pick, ext: clean(job.ext || 'mp4'), name: clean(job.name).slice(0, 105), referer: job.referer,
      folder: String(job.folder || 'web'), height: secs(job.height), live: !!job.live, before: secs(job.before), after: secs(job.after), from: secs(job.from), to: secs(job.to), tab, frame: (sender && sender.frameId) || 0, at: Date.now(), tries: 0,
    };
    const what = (x) => [x.url, x.pick, x.from, x.to, x.folder, x.height].join('|');
    const twin = !row.live && [...all.values()].find((x) => !x.live && what(x) === what(row));
    if (twin) {
      Object.assign(twin, { tab, frame: row.frame });
      show(twin);
      return { id: twin.id, already: true };
    }
    launch(row);
    return { id: row.id };
  }
  function launch(row) {
    all.set(row.id, row);
    keep();
    whileAwake(new Promise((resolve) => ends.set(row.id, resolve)));
    onState({ id: row.id, state: 'waiting', text: 'Starting' });
    watchPage();
    work.start(row).then(
      () => (row.sent = true),
      (e) => onState({ id: row.id, state: 'failed', text: (e && e.message) || String(e) })
    );
  }

  /* ---- showing ---- */
  const view = ({ id, name, live, shown }) => ({ id, name, live, ...shown });
  // in the page that asked; if nothing of BinDown is in it (only in an embedded player), in that frame
  async function show(row) {
    if (row.tab == null) return;
    const send = (frameId) => api.tabs.sendMessage(row.tab, { type: 'bd:job', job: view(row) }, { frameId }).catch(() => null);
    const r = await send(0);
    if (row.frame && !(r && r.shown)) await send(row.frame);
  }
  async function cancel(id) {
    await ready;
    if (all.has(id) && !all.get(id).sent) return onState({ id, state: 'cancelled', text: 'Cancelled' }); // not begun yet
    await work.cancel(id);
  }
  async function badge() {
    if (!api.action || !api.action.setBadgeText) return;
    const access = !api.permissions || (await api.permissions.contains(ALL_SITES).catch(() => true));
    const n = all.size;
    if (n && api.action.setBadgeBackgroundColor) api.action.setBadgeBackgroundColor({ color: '#0f766e' });
    else if (!access) api.action.setBadgeBackgroundColor({ color: '#dc2626' });
    api.action.setBadgeText({ text: n ? String(n) : access ? '' : '!' });
  }
  let recent = Promise.resolve();
  function onState(s) {
    const row = all.get(s.id);
    if (!row) return;
    row.shown = { state: s.state, text: s.text, part: s.part };
    if (over(s)) {
      all.delete(s.id);
      keep();
      release(s.id);
      const last = { ...view(row), at: Date.now() };
      if (session()) recent = recent.then(async () => session().set({ jobsDone: [last, ...((await session().get('jobsDone')).jobsDone || [])].slice(0, 5) })).catch(() => {});
      (ends.get(s.id) || (() => {}))();
      ends.delete(s.id);
      if (!all.size && !here) closing = setTimeout(() => all.size || OFF.closeDocument().catch(() => {}), 20000);
    }
    if (over(s) || all.size !== badge.n) (badge.n = all.size), badge();
    show(row);
  }
  async function list() {
    await ready;
    const done = session() ? (await session().get('jobsDone')).jobsDone || [] : [];
    return { jobs: [...all.values()].map(view), done };
  }

  /* ---- saving ---- */
  async function save(id, file) {
    const row = all.get(id);
    if (!row) return { ok: 0, error: 'this download is no longer known' };
    // names from a site's own posts say which video it is; a page's title doesn't
    const r = await handleDownload({ folder: row.folder, named: !/^web(\/|$)/.test(row.folder), files: [file] });
    return { ok: r.ok, already: r.already, error: r.errors[0], dir: r.dir };
  }

  /* ---- Many video servers only answer requests that look like they come from the page the video plays on ----
   * One rule per server, for BinDown's own requests only (no tab: -1), shared by the downloads that use that server. */
  const FIRST = 1000;
  let nextRule = FIRST;
  const rules = new Map(); // server -> { id, origin, users, ready }
  async function allow(id, url) {
    const dnr = api.declarativeNetRequest;
    const row = all.get(id);
    if (!dnr || !row || !/^https?:/.test(row.referer || '')) return;
    const host = new URL(url).hostname;
    const { origin } = new URL(row.referer);
    for (let waited = 0; rules.has(host); waited += 500) {
      const r = rules.get(host);
      // the same server for a video of another website: after that one, or (rather than never) with its Referer
      if (r.origin === origin || r.users.has(id) || waited >= 120000) return r.users.add(id), r.ready;
      await sleepBg(500);
      if (!all.has(id)) return;
    }
    const r = { id: nextRule++, origin, users: new Set([id]) };
    rules.set(host, r);
    r.ready = dnr.updateSessionRules({
      removeRuleIds: [r.id],
      addRules: [
        {
          id: r.id,
          priority: 1,
          action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: row.referer }, { header: 'origin', operation: 'set', value: origin }] },
          condition: { tabIds: [-1], requestDomains: [host], resourceTypes: ['xmlhttprequest'] },
        },
      ],
    });
    await r.ready;
  }
  function release(id) {
    for (const [host, r] of rules) {
      if (!r.users.delete(id) || r.users.size) continue;
      rules.delete(host);
      Promise.resolve(r.ready).catch(() => {}).then(() => api.declarativeNetRequest.updateSessionRules({ removeRuleIds: [r.id] })).catch(() => {});
    }
  }

  /* ---- after the browser (or just this background) was stopped in the middle ----
   * Chrome's page may still be at it; what isn't running any more is started again, at most twice. */
  const ready = (async () => {
    const jobs = (await api.storage.local.get('jobs')).jobs || [];
    const same = session() ? (await session().get('bd:on'))['bd:on'] : true; // the same run of the browser?
    if (session()) await session().set({ 'bd:on': true });
    const running = jobs.length ? await work.running() : [];
    const dnr = api.declarativeNetRequest;
    if (dnr && dnr.getSessionRules)
      for (const r of (await dnr.getSessionRules()).filter((x) => x.id >= FIRST)) {
        nextRule = Math.max(nextRule, r.id + 1);
        if (!running.length) await dnr.updateSessionRules({ removeRuleIds: [r.id] });
        else rules.set(r.condition.requestDomains[0], { id: r.id, origin: r.action.requestHeaders[1].value, users: new Set(running), ready: null });
      }
    for (const row of jobs) {
      if (!same) row.tab = null; // (tab numbers mean nothing after a restart)
      if (running.includes(row.id)) {
        all.set(row.id, { ...row, sent: true, shown: { state: 'running', text: '' } });
        whileAwake(new Promise((resolve) => ends.set(row.id, resolve)));
        watchPage();
      } else if (!row.live && row.tries < 2 && Date.now() - row.at < 24 * 3600 * 1000) launch({ ...row, sent: false, tries: row.tries + 1 });
    }
    if (jobs.length) await keep();
  })().catch((e) => console.warn('BinDown: earlier downloads could not be looked up -', e));

  api.runtime.onMessage.addListener((m, sender, sendResponse) => {
    const run = (p) => {
      Promise.resolve(p).then((r) => sendResponse(r || {}), (e) => sendResponse({ error: String((e && e.message) || e) }));
      return true;
    };
    const own = !!sender && !sender.tab && sender.id === api.runtime.id; // our own page, not a website's
    switch (m && m.type) {
      case 'bd:grab':
        return run(start(m, sender));
      case 'bd:jobs':
        return run(list());
      case 'bd:job:cancel':
        return run(cancel(m.id));
      case 'bd:job:stop':
        return run(ready.then(() => work.stop(m.id)).then(() => null));
      case 'bd:job:allow':
        return own ? run(ready.then(() => allow(m.id, m.url))) : undefined;
      case 'bd:job:save':
        return own ? run(whileAwake(ready.then(() => save(m.id, m.file)))) : undefined;
      case 'bd:job:state':
        return own ? run(ready.then(() => onState(m.state))) : undefined;
    }
  });
  g.BDJobs = { start, list, ready, allow, release, all, rules }; // (for tests)
})(globalThis);
