"""Builds augmented 4 s windows and their openWakeWord embeddings. Usage: python feats.py <out.npz> <seed>"""
import sys, os, numpy as np, random
S = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(S, 'pkgs'))
from openwakeword.utils import AudioFeatures
from scipy.signal import fftconvolve, lfilter

SR = 16000
NR = None
WIN = 4 * SR
MEL = os.path.join(S, 'oww', 'melspectrogram.onnx'); EMB = os.path.join(S, 'oww', 'embedding_model.onnx')
F = AudioFeatures(melspec_model_path=MEL, embedding_model_path=EMB, ncpu=int(os.environ.get('NCPU', '4')))

def load(name):
    z = np.load(os.path.join(S, 'data', name), allow_pickle=True)
    return [c for c in z['clips']], [str(m) for m in z['meta']]

def noise(rng, n):
    kind = rng.choice(['white', 'pink', 'brown', 'hum', 'room'])
    w = NR.standard_normal(n).astype(np.float32)
    if kind == 'pink': x = lfilter([0.049922035, -0.095993537, 0.050612699, -0.004408786], [1, -2.494956002, 2.017265875, -0.522189400], w)
    elif kind == 'brown': x = np.cumsum(w); x -= np.convolve(x, np.ones(2000) / 2000, 'same')
    elif kind == 'hum':
        t = np.arange(n) / SR; f = rng.choice([50, 60, 100, 120]); x = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 2 * f * t) + 0.2 * w
    elif kind == 'room': x = lfilter([1], [1, -0.9], w)
    else: x = w
    x = x / (np.sqrt(np.mean(x ** 2)) + 1e-9)
    return x.astype(np.float32)

def rir(rng):
    rt = rng.uniform(0.1, 0.6); n = int(rt * SR)
    t = np.arange(n) / SR
    h = np.random.default_rng(rng.randrange(1 << 30)).standard_normal(n) * np.exp(-6.9 * t / rt)
    h[0] = 1.5
    return (h / np.sqrt(np.sum(h ** 2))).astype(np.float32)

def rms(x): return np.sqrt(np.mean(x.astype(np.float64) ** 2)) + 1e-9

def augment(clip, rng, babble):
    x = clip.astype(np.float32) / 32768.0
    if rng.random() < 0.5:
        x = fftconvolve(x, rir(rng))[:len(x) + 2000].astype(np.float32)
    x *= rng.uniform(0.15, 1.0) / (np.abs(x).max() + 1e-9)
    return x

def make_window(x, end_s, rng, babble_pool):
    """Places x so that it ends at end_s (seconds) in a 4 s noisy window; returns int16 window and the sample where x ends."""
    e = int(end_s * SR); s = e - len(x)
    if s < 0: x = x[-e:]; s = 0
    w = np.zeros(WIN, np.float32); w[s:e] = x[:WIN - s] if e > WIN else x
    snr = rng.uniform(4, 30); sp = rms(x)
    bg = noise(rng, WIN); bg *= sp / (10 ** (snr / 20)) / rms(bg)
    w += bg
    if babble_pool and rng.random() < 0.35:   # quiet background talker
        b = babble_pool[rng.randrange(len(babble_pool))].astype(np.float32) / 32768.0
        b = np.resize(b, WIN) if len(b) < WIN else b[:WIN]
        w += b * (sp / (10 ** (rng.uniform(8, 25) / 20)) / rms(b))
    pk = np.abs(w).max()
    if pk > 0.98: w *= 0.98 / pk
    return (w * 32767).astype(np.int16), e

def emb_windows(batch):
    """int16 [N, WIN] -> embeddings [N, T, 96]"""
    return F.embed_clips(np.stack(batch), batch_size=32, ncpu=int(os.environ.get('NCPU', '4')))

def emb_time_end(k):  # sample index where embedding k's receptive field ends
    return k * 1280 + 76 * 160 + 480

KEEP = {'pos': 0.25, 'conf': 0.45, 'sent': 0.3, 'noise': 0.1}

def main():
    out, seed = sys.argv[1], int(sys.argv[2])
    global NR
    rng = random.Random(seed); NR = np.random.default_rng(seed)
    pos = sum([load(f)[0] for f in ('pos_train_a.npz', 'pos_train_b.npz')], [])
    conf = load('conf_train.npz')[0]
    sent = load('sent_train.npz')[0]
    babble = sent
    X, Y, W, T = [], [], [], []
    def run(batch, lab_fn, tag):
        E = emb_windows([b[0] for b in batch])
        for (win, e), em in zip(batch, E):
            nT = em.shape[0]
            for j in range(0, nT - 15):
                t_end = emb_time_end(j + 15)
                lab = lab_fn(t_end, e)
                if lab is None: continue
                if lab[0] == 0 and rng.random() > KEEP.get(tag, 0.3): continue
                X.append(em[j:j + 16].astype(np.float16)); Y.append(lab[0]); W.append(lab[1]); T.append(tag)
    def pos_lab(t_end, e):
        d = (t_end - e) / SR
        if -0.05 <= d <= 0.4: return (1, 1.0)
        if d < -0.35 or d > 0.8: return (0, 1.0)
        return None
    def neg_lab(t_end, e): return (0, 1.0)
    # positives, 2 passes each, with a random subset of negative windows kept from the same audio
    CH = 64
    for p in range(2):
        idx = list(range(len(pos))); rng.shuffle(idx)
        for i in range(0, len(idx), CH):
            batch = []
            for k in idx[i:i + CH]:
                x = augment(pos[k], rng, None)
                batch.append(make_window(x, rng.uniform(2.2, 3.6), rng, babble))
            run(batch, pos_lab, 'pos'); print('pos', p, i, len(X), flush=True)
    for name, pool, passes, tag in (('conf', conf, 2, 'conf'), ('sent', sent, 2, 'sent')):
        for p in range(passes):
            idx = list(range(len(pool))); rng.shuffle(idx)
            for i in range(0, len(idx), CH):
                batch = []
                for k in idx[i:i + CH]:
                    x = augment(pool[k], rng, None)
                    batch.append(make_window(x, rng.uniform(1.5, 3.8), rng, babble))
                run(batch, neg_lab, tag); print(name, p, i, len(X), flush=True)
    # pure noise / silence windows
    for i in range(0, 1500, CH):
        batch = []
        for _ in range(CH):
            w = noise(rng, WIN) * rng.uniform(0.0005, 0.2)
            batch.append(((w * 32767).astype(np.int16), 0))
        run(batch, neg_lab, 'noise')
    np.savez(out, X=np.stack(X), Y=np.array(Y, np.int8), tag=np.array(T))
    print('saved', len(X), 'pos', int(np.sum(Y)))

if __name__ == '__main__':
    main()
