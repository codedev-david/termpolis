"""Evaluates a head on held-out voices. Usage: python ev.py hey_lumo.onnx"""
import sys, os, numpy as np, random
sys.argv = [sys.argv[0], 'x', '0'] + sys.argv[1:]
import feats as FT
import onnxruntime as ort
sess = ort.InferenceSession(sys.argv[3], providers=['CPUExecutionProvider'])
def scores(E):  # [T,96] -> list of scores per 16-window end index
    n = E.shape[0] - 15
    if n <= 0: return np.zeros(0)
    W = np.stack([E[j:j + 16] for j in range(n)]).astype(np.float32)
    return sess.run(None, {'input': W})[0][:, 0]
FT.NR = np.random.default_rng(99); rng = random.Random(99)
sent = FT.load('sent_test.npz')[0]; 
res = {}
for name in ('pos_test_voices.npz', 'pos_test_libri.npz'):
    clips, meta = FT.load(name); voices = {}
    batch = []
    for c in clips:
        x = FT.augment(c, rng, None); batch.append(FT.make_window(x, rng.uniform(2.2, 3.6), rng, sent))
    E = FT.emb_windows([b[0] for b in batch])
    mx = []
    for (w, e), em in zip(batch, E):
        s = scores(em); ks = [j for j in range(len(s)) if -0.05 <= (FT.emb_time_end(j + 15) - e) / FT.SR <= 0.6]
        mx.append(max(s[ks]) if ks else 0)
    res[name] = np.array(mx)
    print(name, len(mx), 'recall@0.5', np.mean(res[name] >= .5), '@0.7', np.mean(res[name] >= .7), '@0.9', np.mean(res[name] >= .9), flush=True)
# negative streams: concatenate clips with noise into long streams
def stream(pool, hours_s, tag):
    allmax = []; tot = 0.0; i = 0; idx = list(range(len(pool))); rng.shuffle(idx); total_scores = []
    cur = []; cl = 0; buf = []
    while tot < hours_s and i < len(idx) * 3:
        c = pool[idx[i % len(idx)]]; i += 1
        x = FT.augment(c, rng, None); cur.append(x); cl += len(x)
        if cl > 30 * FT.SR:
            sig = np.concatenate(cur)[:60 * FT.SR]; cur = []; cl = 0
            sp = FT.rms(sig); bg = FT.noise(rng, len(sig)); bg *= sp / (10 ** (rng.uniform(5, 30) / 20)) / FT.rms(bg)
            w = sig + bg; pk = np.abs(w).max(); w = w * (0.98 / pk if pk > .98 else 1)
            w16 = (w * 32767).astype(np.int16)
            buf.append(w16); tot += len(sig) / FT.SR
            if len(buf) == 4:
                for E in FT.F.embed_clips(np.stack([np.resize(b, 60 * FT.SR) for b in buf]), batch_size=4, ncpu=4): total_scores.append(scores(E))
                buf = []
    return total_scores, tot
def far(sc, tot, th, k=1):
    ev = 0
    for s in sc:
        q = 0; run = 0
        for v in s:
            if q > 0: q -= 1; continue
            run = run + 1 if v >= th else 0
            if run >= k: ev += 1; q = 25; run = 0
    return ev / (tot / 3600)
for tag, pool in (('sent_test', sent), ('conf_test', FT.load('conf_test.npz')[0])):
    sc, tot = stream(pool, 1e9 if False else 4000, tag)
    print(tag, 'seconds', round(tot), {th: round(far(sc, tot, th), 1) for th in (.3, .5, .7, .8, .9, .95)}, 'k2', {th: round(far(sc, tot, th, 2), 1) for th in (.5, .8, .9, .95)}, 'k3', {th: round(far(sc, tot, th, 3), 1) for th in (.5, .8, .9, .95)}, flush=True)
