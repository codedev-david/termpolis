"""Builds the test recordings from HELD-OUT clips (never in training): python mkfix.py out_dir"""
import sys, wave, numpy as np
out = sys.argv[1]; sys.argv = ['feats.py', 'x', '0']
import feats as FT
def wr(name, x):
    w = wave.open(out + '/' + name, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(x.astype(np.int16).tobytes()); w.close()
def pad(c, pre=1.2, post=2.2): return np.concatenate([np.zeros(int(pre * 16000), np.int16), c, np.zeros(int(post * 16000), np.int16)])
pos = FT.load('pos_test_libri.npz')[0]; sent = FT.load('sent_test.npz')[0]; conf = FT.load('conf_test.npz')[0]
wr('hey-lumo.wav', pad(pos[3], 1.6, 2.4))
wr('not-hey-lumo-1.wav', pad(np.concatenate([sent[5], sent[9]]), 1.0, 1.0))
wr('not-hey-lumo-2.wav', pad(np.concatenate([conf[2], conf[4], conf[7]]), 1.0, 1.0))
wr('silence.wav', np.zeros(5 * 16000, np.int16))
print('ok')
