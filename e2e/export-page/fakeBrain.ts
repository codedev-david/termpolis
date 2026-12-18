// A stand-in for the on-page AI's runtime (dist-world/world-brain.js), for the export-page specs: CI has no weights, so
// the page is exported with this script, a few bytes of "wasm" and a "model" whose only content is the mode below. It
// defines globalThis.TermpolisBrain exactly as the real bundle does (start() resolves to a session with complete() and
// dispose()), so everything around it is the real page: the blocks, the CSP, the state row, the Stop button, the
// validator and the fall back to the search answer. What it adds is a classic Worker from a blob URL answering once,
// which proves the page's CSP lets the real runtime's worker start. It makes no request of any kind.
//
// The model file's text picks what the fake does:
//   hold           loads when the spec calls window.__openBrain(), then answers from the first part, citing it
//   bad-cite       answers citing a part that was not supplied (the validator refuses it)
//   complete-fails the runtime throws while answering
//   start-fails    the runtime cannot start
export const FAKE_BRAIN_MODES = ['hold', 'bad-cite', 'complete-fails', 'start-fails'] as const
export type FakeBrainMode = (typeof FAKE_BRAIN_MODES)[number]

export const FAKE_BRAIN_JS = `(function () {
  var g = globalThis;
  function workerRoundTrip() {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(new Blob(['onmessage=function(e){postMessage(e.data+1)}'], { type: 'text/javascript' }));
      var w = new Worker(url);
      w.onmessage = function (e) {
        w.terminate();
        URL.revokeObjectURL(url);
        if (e.data === 42) resolve(); else reject(new Error('worker answered wrongly'));
      };
      w.onerror = function () { reject(new Error('worker could not start')); };
      w.postMessage(41);
    });
  }
  function session(mode) {
    return {
      complete: function (req) {
        if (mode === 'complete-fails') return Promise.reject(new Error('fake runtime failed'));
        var m = /^\\[E1\\] [^\\n]*?: ([^\\n]*)$/m.exec(req.prompt);
        // The fact, said again until it is the three words BRAIN's validator wants (a short fact is a few words).
        var said = m ? m[1] : '';
        while (said !== '' && said.split(/\\s+/).length < 3) said += ' ' + m[1];
        var out = JSON.stringify({ answer: said, cites: [mode === 'bad-cite' ? 'E9' : 'E1'] });
        if (req.onText) req.onText(out);
        return new Promise(function (resolve) { setTimeout(function () { resolve(out); }, 20); });
      },
      dispose: function () { return Promise.resolve(); }
    };
  }
  g.TermpolisBrain = {
    start: function (opts) {
      return opts.model.text().then(function (text) {
        var mode = text.trim();
        g.__fakeBrain = { mode: mode, wasmBytes: opts.wasm.length, modelBytes: opts.model.size, contextTokens: opts.contextTokens };
        if (mode === 'start-fails') throw new Error('fake runtime cannot start');
        var held = mode === 'hold' ? new Promise(function (resolve) { g.__openBrain = resolve; }) : Promise.resolve();
        return held.then(workerRoundTrip).then(function () { return session(mode); });
      });
    }
  };
})();`
