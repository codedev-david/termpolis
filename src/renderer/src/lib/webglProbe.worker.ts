// The page's GPU questions, asked off the page's main thread (webglSupport.ts, BUILDFLAKE and OPENHANG): a context
// made on an OffscreenCanvas here waits on a busy or stuck GPU process without freezing the page. Posts the terminals'
// answer (the WebGL2 renderer's name, '' when the host hides it, null when there is no WebGL2 context) and the World's
// (whether any WebGL context could be made), from the same context.
//
// OF41-A (diag, never lands): the worker does NO GL. It makes no OffscreenCanvas context, so it opens no command
// buffer and makes no GL call on the GPU process. It still posts one reply (no WebGL2, no context), which the e2e GPU
// stand-in holds as it holds the real one in C0t. Every getContext asked in this worker is counted (glContexts, a
// wrapper on OffscreenCanvas.prototype.getContext installed before anything else runs here) and sent with the reply,
// so a run can prove the worker made no GL context and therefore no GL call.
let glContexts = 0
const proto = (globalThis as unknown as { OffscreenCanvas?: { prototype: { getContext: (...a: unknown[]) => unknown } } }).OffscreenCanvas?.prototype
if (proto) {
  const get = proto.getContext
  proto.getContext = function (this: unknown, ...a: unknown[]) { glContexts++; return get.apply(this, a) }
}

postMessage({ renderer: null, any: false, of41a: { v: 1, noGl: true, glContexts, hasOffscreenCanvas: !!proto } })
