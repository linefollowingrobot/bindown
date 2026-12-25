/* Makes GIFs off the main thread. In: { id, blob }. Out: { id, status: 'converted' | 'kept' | 'failed', blob?, error? } */
importScripts('gif-encoder.js', 'clip.js');
const MAX_SECONDS = 10.5; // "10 seconds" is often 10.0-10.4 once encoded (the rule is in gifify.js)
onmessage = async ({ data: { id, blob } }) => {
  const say = (r) => postMessage({ id, ...r });
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const info = BDClip.read(bytes);
    if (info && (info.audio || info.duration > MAX_SECONDS)) return say({ status: 'kept' });
    if (!(await BDClip.canDecode(info))) return say({ status: 'failed', error: 'this browser cannot read the clip' });
    say({ status: 'converted', blob: await BDClip.toGif(bytes, info) });
  } catch (e) {
    say({ status: 'failed', error: String((e && e.message) || e) });
  }
};
