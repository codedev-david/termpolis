"""Hard-negative mining: scores long continuous streams with the current head and keeps the windows it gets wrong.
Usage: python mine.py <head.onnx> <out.npz> <seed> <n_streams>"""
import sys, os, glob, wave, numpy as np, random
head, out, seed, nstreams = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
sys.argv = ['feats.py', 'x', str(seed)]
import feats as FT
import onnxruntime as ort
from scipy.signal import resample_poly
sess = ort.InferenceSession(head, providers=['CPUExecutionProvider'])
FT.NR = np.random.default_rng(seed); rng = random.Random(seed)
def scores(E):
    n = E.shape[0] - 15
    if n <= 0: return np.zeros(0), np.zeros((0, 16, 96), np.float32)
    W = np.stack([E[j:j + 16] for j in range(n)]).astype(np.float32)
    return sess.run(None, {'input': W})[0][:, 0], W
sent = FT.load('sent_train.npz')[0]; conf = FT.load('conf_train.npz')[0]
sysw = []
for f in glob.glob('C:/Windows/Media/*.wav'):
    try:
        w = wave.open(f); sr = w.getframerate(); ch = w.getnchannels(); d = np.frombuffer(w.readframes(w.getnframes()), np.int16 if w.getsampwidth() == 2 else np.uint8)
        if w.getsampwidth() != 2: continue
        d = d.reshape(-1, ch).mean(1) if ch > 1 else d.astype(np.float32)
        d = resample_poly(d, 16000, sr) if sr != 16000 else d
        sysw.append(d.astype(np.int16))
    except Exception: pass
print('system sounds', len(sysw), flush=True)
def make_stream():
    parts = []; n = 0
    while n < 60 * FT.SR:
        r = rng.random()
        if r < 0.62: x = FT.augment(sent[rng.randrange(len(sent))], rng, None)
        elif r < 0.84: x = FT.augment(conf[rng.randrange(len(conf))], rng, None)
        elif r < 0.9 and sysw: x = FT.augment(sysw[rng.randrange(len(sysw))], rng, None)
        else: x = np.zeros(int(rng.uniform(0.5, 6) * FT.SR), np.float32)
        gap = np.zeros(int(rng.uniform(0.05, 1.2) * FT.SR), np.float32)
        parts += [x, gap]; n += len(x) + len(gap)
    sig = np.concatenate(parts)[:60 * FT.SR]
    sp = max(FT.rms(sig), 1e-3); bg = FT.noise(rng, len(sig)); bg *= sp / (10 ** (rng.uniform(3, 30) / 20)) / FT.rms(bg)
    w = sig + bg; pk = np.abs(w).max(); w = w * (0.98 / pk if pk > .98 else 1)
    return (w * 32767).astype(np.int16)
X, S = [], []; tot = 0
for b in range(0, nstreams, 4):
    ss = [make_stream() for _ in range(4)]
    E = FT.F.embed_clips(np.stack(ss), batch_size=4, ncpu=int(os.environ.get('NCPU', '4')))
    for e in E:
        s, W = scores(e); tot += 60
        keep = (s > 0.05) | (np.random.default_rng(rng.randrange(1 << 30)).random(len(s)) < 0.04)
        X.append(W[keep].astype(np.float16)); S.append(s[keep])
    print(b, tot, sum(len(x) for x in X), flush=True)
X = np.concatenate(X); S = np.concatenate(S)
np.savez(out, X=X, Y=np.zeros(len(X), np.int8), tag=np.array(['mined'] * len(X)), S=S)
print('saved', len(X), 'hard>0.5', int((S > .5).sum()), 'seconds', tot)
