import json, os, subprocess, sys, tempfile
# gpuscore_check.py: six made-up copies through gpuscore.py; each must get its expected verdict and failing bar.
here = os.path.dirname(os.path.abspath(__file__))
d = tempfile.mkdtemp()
def mk(name, lagf, sentf=lambda i: 20.0, ra=16563, n=40, pre_none=False):
    down = [16447.3 + i * 32 for i in range(n)]
    sent = [sentf(i) for i in range(n)]
    painted = [None if (pre_none and i == 2) else s + lagf(down[i] - ra) for i, s in enumerate(sent)]
    k = {"v": 1, "renderer": "dom", "down": down, "echo": [x + 10 for x in down], "remountAt": ra}
    p = {"v": 1, "submitted": sent, "painted": painted, "drawn": [5] * n, "dataLoss": False, "named": n}
    open(os.path.join(d, name + '.log'), 'w').write(f"x] KEYS {json.dumps(k)}\nx] PAINTED {json.dumps(p)}\n")
mk('a_pass', lambda t: 38.0)
mk('b_stall', lambda t: 180.0 if 0 <= t < 100 else 38.0)
mk('c_lasting', lambda t: 38.0 if t < 0 else 90.0)
mk('d_void_pre', lambda t: 38.0, pre_none=True)
mk('e_void_few', lambda t: 38.0, n=20)
mk('f_b2', lambda t: 38.0, sentf=lambda i: 200.0 if 4 <= i < 8 else 20.0)
out = subprocess.run([sys.executable, '-I', os.path.join(here, 'gpuscore.py'), d], capture_output=True, text=True, check=True).stdout
got = {o['file'][:-4]: o for o in (json.loads(l) for l in out.splitlines() if l.startswith('{'))}
want = {'a_pass': ('PASS', None), 'b_stall': ('FAIL', 'B3pass'), 'c_lasting': ('FAIL', 'B3bpass'),
        'd_void_pre': ('VOID', None), 'e_void_few': ('VOID', None), 'f_b2': ('FAIL', 'B2pass')}
bad = [n for n, (v, bar) in want.items() if got[n]['verdict'] != v or (bar and got[n][bar] is not False)]
print('gpuscore_check', 'OK' if not bad else f'FAIL {bad}')
sys.exit(1 if bad else 0)
