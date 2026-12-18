"""Synthesise wake-word spike data with Piper voices (offline, onnxruntime CPU).
python gen.py <out.npz> <set>   set in: pos_train pos_test_libri pos_test_voices conf_train conf_test sent_train sent_test
Clips are 16 kHz int16, saved as an object array plus labels/meta."""
import json, os, re, sys, glob, random
import numpy as np, onnxruntime as ort
from scipy.signal import resample_poly

V = os.environ.get('WAKE_VOICES', 'voices')  # the Piper voices, see README.md
LIBRI = V + '/piper/cards/libritts/en-us-libritts-high.onnx'
OTHERS = [V + '/piper/en-us-amy-low.onnx', V + '/piper/en-us-lessac-medium.onnx', V + '/piper/en-us-ryan-high.onnx',
          V + '/piper2/en-us-danny-low/en-us-danny-low.onnx', V + '/piper2/en-us-kathleen-low/en-us-kathleen-low.onnx',
          V + '/piper2/en-gb-alan-low/en-gb-alan-low.onnx',
          V + '/piper2/en-gb-southern_english_female-low/en-gb-southern_english_female-low.onnx']
HERE = os.path.dirname(os.path.abspath(__file__))

ARPA = {'AA': 'ɑː', 'AE': 'æ', 'AH': 'ʌ', 'AO': 'ɔː', 'AW': 'aʊ', 'AY': 'aɪ', 'B': 'b', 'CH': 'tʃ', 'D': 'd', 'DH': 'ð',
        'EH': 'ɛ', 'ER': 'ɜː', 'EY': 'eɪ', 'F': 'f', 'G': 'ɡ', 'HH': 'h', 'IH': 'ɪ', 'IY': 'iː', 'JH': 'dʒ', 'K': 'k',
        'L': 'l', 'M': 'm', 'N': 'n', 'NG': 'ŋ', 'OW': 'oʊ', 'OY': 'ɔɪ', 'P': 'p', 'R': 'ɹ', 'S': 's', 'SH': 'ʃ', 'T': 't',
        'TH': 'θ', 'UH': 'ʊ', 'UW': 'uː', 'V': 'v', 'W': 'w', 'Y': 'j', 'Z': 'z', 'ZH': 'ʒ'}
HAND = {'lumo': ['lˈuːmoʊ', 'lˈuːmə', 'lˈuːmoʊ'], 'lumopolis': ['luːmˈɑːpəlɪs'], 'hey': ['hˈeɪ', 'hˈeɪ', 'hˌeɪ']}


def load_cmu():
    d = {}
    for line in open(os.path.join(HERE, 'cmudict.dict'), encoding='utf-8'):
        p = line.split('#')[0].split()
        if not p or '(' in p[0]:
            continue
        out = ''
        for ph in p[1:]:
            base, st = re.match(r'([A-Z]+)(\d?)', ph).groups()
            ipa = ARPA[base]
            if base == 'AH' and st == '0':
                ipa = 'ə'
            if base == 'ER' and st == '0':
                ipa = 'ɚ'
            out += ('ˈ' if st == '1' else 'ˌ' if st == '2' else '') + ipa
        d[p[0]] = out
    return d


CMU = None


def word_ipa(w, rng):
    if w in HAND:
        return rng.choice(HAND[w])
    return CMU.get(w)


def phrase_ipa(text, rng):
    parts = []
    for tok in re.findall(r"[a-z']+|[,.?!]", text.lower()):
        if tok in ',.?!':
            parts.append(tok)
            continue
        ipa = word_ipa(tok, rng)
        if ipa is None:
            return None
        parts.append(ipa)
    s = ''
    for p in parts:
        s += p if p in ',.?!' else ((' ' if s else '') + p)
    return s


class Voice:
    def __init__(self, path, threads=4):
        so = ort.SessionOptions(); so.intra_op_num_threads = threads
        self.s = ort.InferenceSession(path, so, providers=['CPUExecutionProvider'])
        cfg = json.load(open(path + '.json', encoding='utf-8'))
        self.map = cfg['phoneme_id_map']; self.sr = cfg['audio']['sample_rate']
        self.nspk = cfg.get('num_speakers', 1)
        self.multi = any(i.name == 'sid' for i in self.s.get_inputs())

    def ids(self, ipa):
        m = self.map; out = m['^'] + m['_']
        for ch in ipa:
            if ch in m:
                out += m[ch] + m['_']
        return out + m['$']

    def synth(self, ipa, sid, ls, ns, nw):
        ids = np.array([self.ids(ipa)], dtype=np.int64)
        feeds = {'input': ids, 'input_lengths': np.array([ids.shape[1]], dtype=np.int64),
                 'scales': np.array([ns, ls, nw], dtype=np.float32)}
        if self.multi:
            feeds['sid'] = np.array([sid], dtype=np.int64)
        y = self.s.run(None, feeds)[0].reshape(-1).astype(np.float32)
        g = np.gcd(16000, self.sr)
        y = resample_poly(y, 16000 // g, self.sr // g)
        y = y / (np.abs(y).max() + 1e-6) * 0.9
        return (y * 32767).astype(np.int16)


POS = ['hey lumo', 'hey lumo', 'hey, lumo', 'hey lumo.', 'hey lumo?', 'hey lumo,']
CONF = ['hey', 'hello', 'hey look', 'hey luke', 'hey lou', 'hey mo', 'hey leo', 'hey lucas', 'hey lemon', 'hey lisa',
        'lumber', 'humor', 'hey you', 'hey joe', 'hey there', 'a limo', 'hey jarvis', 'lumo', 'hey limo', 'hey luna',
        'hey mama', 'hey lou, more', 'hey, look at this', 'they move', 'hey bruno', 'hey google', 'hey siri', 'hey mojo',
        'hey loo', 'hey you know', 'the lumopolis world', 'open lumopolis', 'hey, hello', 'hey yo', 'okay lumo',
        'say lumo', 'hey lew', 'hi lumo', 'hey human', 'hey numa', 'hey lou mo', 'hey lol', 'a hey', 'hayley', 'haley moe']


def corpus():
    root = os.environ.get('WAKE_REPO', os.path.join(HERE, '..', '..'))  # this repository: its docs are the sentence corpus
    files = glob.glob(root + '/docs/**/*.md', recursive=True) + glob.glob(root + '/*.md')
    sents = []
    for f in files:
        t = open(f, encoding='utf-8', errors='ignore').read()
        t = re.sub(r'`[^`]*`|\[[^\]]*\]\([^)]*\)|[#*_>|]', ' ', t)
        for s in re.split(r'[.!?\n]+', t):
            w = re.findall(r"[A-Za-z']+", s)
            if 4 <= len(w) <= 14:
                sents.append(' '.join(w).lower())
    return sorted(set(sents))


def main():
    global CMU
    CMU = load_cmu()
    out, which = sys.argv[1], sys.argv[2]
    seed = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    rng = random.Random(hash(which) % 1000 + seed)
    clips, meta = [], []
    libri_train = list(range(0, 700)); libri_test = list(range(700, 904))

    def go(v, texts, sids, n):
        for i in range(n):
            text = texts[i % len(texts)] if which.startswith('pos') else rng.choice(texts)
            ipa = phrase_ipa(text, rng)
            if ipa is None:
                continue
            sid = rng.choice(sids)
            ls = rng.uniform(0.75, 1.35); ns = rng.uniform(0.4, 0.9); nw = rng.uniform(0.5, 1.0)
            clips.append(v.synth(ipa, sid, ls, ns, nw)); meta.append(f'{text}|{sid}|{ls:.2f}')
            if len(clips) % 200 == 0:
                print(which, len(clips), flush=True)

    sents = corpus()
    half = len(sents) // 2
    if which == 'pos_train':
        go(Voice(LIBRI), POS, libri_train, int(sys.argv[4]) if len(sys.argv) > 4 else 2000)
    elif which == 'pos_test_libri':
        go(Voice(LIBRI), POS, libri_test, 400)
    elif which == 'pos_test_voices':
        for p in OTHERS:
            go(Voice(p), POS, [0], 30)
    elif which == 'conf_train':
        go(Voice(LIBRI), CONF, libri_train, 2500)
    elif which == 'conf_test':
        go(Voice(LIBRI), CONF, libri_test, 300)
        for p in OTHERS:
            go(Voice(p), CONF, [0], 45)
    elif which == 'sent_train':
        go(Voice(LIBRI), sents[:half], libri_train, int(sys.argv[4]) if len(sys.argv) > 4 else 1500)
    elif which == 'sent_test':
        go(Voice(LIBRI), sents[half:], libri_test, 500)
        for p in OTHERS:
            go(Voice(p), sents[half:], [0], 60)
    arr = np.empty(len(clips), dtype=object); arr[:] = clips
    np.savez(out, clips=arr, meta=np.array(meta))
    print('done', which, len(clips), 'audio s', sum(len(c) for c in clips) / 16000, flush=True)


if __name__ == '__main__':
    main()
