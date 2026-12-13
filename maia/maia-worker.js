/**
 * Maia 3 im Web Worker (ONNX Runtime Web).
 * Nach dem Vorbild von CSSLab/maia-platform-frontend (public/maia-worker.js, GPLv3).
 *
 * Nachrichten an den Worker:
 *   { type: 'load', url }
 *   { type: 'run', id, tokens (Float32Array 64*12), elo }
 * Nachrichten vom Worker:
 *   { type: 'progress', loaded, total }
 *   { type: 'ready' }
 *   { type: 'result', id, logitsMove, logitsValue }
 *   { type: 'error', message, id? }
 */

// ONNX Runtime reserviert sonst bis zu 4 GB geteilten Speicher, was auf Handys scheitern kann.
const MAX_MEMORY_PAGES = 4096; // je 64 KiB
const NativeMemory = WebAssembly.Memory;
WebAssembly.Memory = function Memory(descriptor) {
  return new NativeMemory(
    descriptor && descriptor.shared && descriptor.maximum > MAX_MEMORY_PAGES
      ? { ...descriptor, maximum: MAX_MEMORY_PAGES }
      : descriptor,
  );
};
WebAssembly.Memory.prototype = NativeMemory.prototype;

importScripts('ort.wasm.min.js');
ort.env.wasm.wasmPaths = new URL('./', self.location.href).href;

const CACHE = 'flosh-maia3-v1';
let session = null;

async function loadModel(url) {
  // Aus dem Browser-Cache, falls schon einmal geladen
  let cache = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) return await hit.arrayBuffer();
  } catch (_) { /* Cache Storage nicht verfügbar */ }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Modell konnte nicht geladen werden (HTTP ${res.status})`);
  const total = +res.headers.get('content-length') || 45683801;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0, lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    const now = Date.now();
    if (now - lastPost > 100) { postMessage({ type: 'progress', loaded, total }); lastPost = now; }
  }
  postMessage({ type: 'progress', loaded: total, total });
  const buf = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  try { if (cache) await cache.put(url, new Response(buf.slice().buffer)); } catch (_) {}
  return buf.buffer;
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      const buffer = await loadModel(m.url);
      session = await ort.InferenceSession.create(new Uint8Array(buffer), { graphOptimizationLevel: 'basic' });
      postMessage({ type: 'ready' });
    } else if (m.type === 'run') {
      if (!session) throw new Error('Maia ist noch nicht geladen');
      const feeds = {
        tokens: new ort.Tensor('float32', new Float32Array(m.tokens), [1, 64, 12]),
        elo_self: new ort.Tensor('float32', Float32Array.from([m.elo]), [1]),
        elo_oppo: new ort.Tensor('float32', Float32Array.from([m.elo]), [1]),
      };
      const r = await session.run(feeds);
      const logitsMove = new Float32Array(r.logits_move.data);
      const logitsValue = new Float32Array(r.logits_value.data);
      postMessage({ type: 'result', id: m.id, logitsMove, logitsValue }, [logitsMove.buffer, logitsValue.buffer]);
    }
  } catch (err) {
    postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
  }
};
