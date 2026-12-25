/* A few GIF workers at once: BDGifs.make(blob) -> { status: 'converted' | 'kept' | 'failed', blob?, error? }. Never throws.
 * For BinDown's own pages and Firefox's background (Chrome's background can't start workers). */
(function (g) {
  'use strict';
  if (g.BDGifs) return;
  const api = g.browser ?? g.chrome;
  const size = Math.max(1, Math.min(4, Math.floor((g.navigator.hardwareConcurrency || 2) / 4)));
  const LIMIT = 90000; // a clip that takes longer is stuck
  const idle = [];
  const waiting = [];
  let running = 0;
  let id = 0;
  let nap = 0;
  const run = (w, blob) =>
    new Promise((resolve) => {
      const mine = ++id;
      const done = (r) => {
        clearTimeout(t);
        w.onmessage = w.onerror = null;
        resolve(r);
      };
      const broken = (error) => (w.terminate(), (w.dead = true), done({ status: 'failed', error }));
      const t = setTimeout(() => broken('took too long'), LIMIT);
      w.onmessage = (e) => e.data.id === mine && done(e.data);
      w.onerror = (e) => broken((e && e.message) || 'the converter stopped');
      w.postMessage({ id: mine, blob });
    });
  async function make(blob) {
    if (running >= size) await new Promise((r) => waiting.push(r));
    running++;
    clearTimeout(nap);
    try {
      const w = idle.pop() || new Worker(api.runtime.getURL('content/common/gif-worker.js'));
      const r = await run(w, blob);
      if (!w.dead) idle.push(w);
      return r;
    } catch (e) {
      return { status: 'failed', error: String((e && e.message) || e) };
    } finally {
      running--;
      const next = waiting.shift();
      if (next) next();
      else if (!running) nap = setTimeout(() => idle.splice(0).forEach((w) => w.terminate()), 20000);
    }
  }
  g.BDGifs = { make, size };
})(globalThis);
