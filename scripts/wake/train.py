"""Trains the "hey lumo" classifier head on openWakeWord embeddings. Usage: python train.py out.pt feat1.npz [feat2.npz ...]"""
import sys, numpy as np, torch, torch.nn as nn
torch.manual_seed(0); np.random.seed(0)
out = sys.argv[1]
Xs, Ys, Ts = [], [], []
for f in sys.argv[2:]:
    z = np.load(f, allow_pickle=True); Xs.append(z['X']); Ys.append(z['Y']); Ts.append(z['tag'])
X = torch.from_numpy(np.concatenate(Xs).astype(np.float32)); Y = torch.from_numpy(np.concatenate(Ys).astype(np.float32)); T = np.concatenate(Ts)
print('windows', len(X), 'pos', int(Y.sum()), {t: int((T == t).sum()) for t in set(T)})
class Head(nn.Module):
    def __init__(s, h=64):
        super().__init__()
        s.net = nn.Sequential(nn.Flatten(), nn.Linear(16 * 96, h), nn.LayerNorm(h), nn.ReLU(), nn.Linear(h, h), nn.LayerNorm(h), nn.ReLU(), nn.Linear(h, 1), nn.Sigmoid())
    def forward(s, x): return s.net(x)
m = Head(); opt = torch.optim.Adam(m.parameters(), 1e-3, weight_decay=1e-5)
perm = torch.randperm(len(X)); nv = len(X) // 10
vi, ti = perm[:nv], perm[nv:]
wneg = torch.ones(len(X)); wneg[T == 'conf'] = 2.0; wneg[T == 'mined'] = 3.0
EP = 25; B = 256
sched = torch.optim.lr_scheduler.OneCycleLR(opt, 3e-3, total_steps=EP * ((len(ti) + B - 1) // B))
bce = nn.BCELoss(reduction='none')
for ep in range(EP):
    m.train(); p = ti[torch.randperm(len(ti))]; tl = 0
    for i in range(0, len(p), B):
        b = p[i:i + B]; pr = m(X[b]).squeeze(1)
        w = torch.where(Y[b] > 0.5, torch.full_like(Y[b], 1.0), wneg[b])
        l = (bce(pr, Y[b]) * w).mean(); opt.zero_grad(); l.backward(); opt.step(); sched.step(); tl += l.item() * len(b)
    m.eval()
    with torch.no_grad(): pv = m(X[vi]).squeeze(1)
    yv = Y[vi]; tpr = ((pv > .5) & (yv > .5)).sum().item() / max(1, (yv > .5).sum().item()); fpr = ((pv > .5) & (yv < .5)).sum().item() / max(1, (yv < .5).sum().item())
    print(f'ep {ep} loss {tl/len(p):.4f} val tpr {tpr:.3f} fpr {fpr:.5f}', flush=True)
torch.save(m.state_dict(), out)
m.eval()
torch.onnx.export(m, torch.zeros(1, 16, 96), out.replace('.pt', '.onnx'), input_names=['input'], output_names=['output'], opset_version=13, dynamo=False, dynamic_axes={'input': {0: 'batch'}, 'output': {0: 'batch'}})
print('exported')
