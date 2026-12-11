import json, os, subprocess, sys, tempfile
# gpuscore_check.py: eleven made-up copies through gpuscore.py; each must get its expected verdict and failing bar.
here = os.path.dirname(os.path.abspath(__file__))
d = tempfile.mkdtemp()
def mk(name, lagf, sentf=lambda i: 20.0, ra=16563, n=40, pre_none=False, evf=lambda i: 8.0, pollf=lambda i: 10.0, instr=True):
    down = [16447.3 + i * 32 for i in range(n)]
    sent = [sentf(i) for i in range(n)]
    painted = [None if (pre_none and i == 2) else s + lagf(down[i] - ra) for i, s in enumerate(sent)]
    k = {"v": 1, "renderer": "dom", "down": down, "echo": [x + pollf(i) for i, x in enumerate(down)], "remountAt": ra}
    ev = [evf(i) for i in range(n)]
    ins = f"x] INSTR {json.dumps({'v': 1, 'event': ev})}\n" if instr else ""
    p = {"v": 1, "submitted": sent, "painted": painted, "drawn": [5] * n, "dataLoss": False, "named": n}
    open(os.path.join(d, name + '.log'), 'w').write(f"x] KEYS {json.dumps(k)}\nx] PAINTED {json.dumps(p)}\n{ins}")
mk('a_pass', lambda t: 38.0)
mk('b_stall', lambda t: 180.0 if 0 <= t < 100 else 38.0)
mk('c_lasting', lambda t: 38.0 if t < 0 else 90.0)
mk('d_void_pre', lambda t: 38.0, pre_none=True)
mk('e_void_few', lambda t: 38.0, n=20)
mk('f_b2', lambda t: 38.0, sentf=lambda i: 200.0 if 4 <= i < 8 else 20.0)
mk('g_b1_event', lambda t: 38.0, evf=lambda i: 90.0 if i >= 30 else 8.0)
mk('h_poll_only', lambda t: 38.0, pollf=lambda i: 900.0)
mk('i_no_event', lambda t: 38.0, evf=lambda i: None if i == 5 else 8.0)
mk('j_no_instr', lambda t: 38.0, instr=False)
mk('k_event_ok_spread', lambda t: 38.0, evf=lambda i: 60.0 if i == 39 else 8.0)
out = subprocess.run([sys.executable, '-I', os.path.join(here, 'gpuscore.py'), d], capture_output=True, text=True, check=True).stdout
got = {o['file'][:-4]: o for o in (json.loads(l) for l in out.splitlines() if l.startswith('{'))}
want = {'a_pass': ('PASS', None), 'b_stall': ('FAIL', 'B3pass'), 'c_lasting': ('FAIL', 'B3bpass'),
        'd_void_pre': ('VOID', None), 'e_void_few': ('VOID', None), 'f_b2': ('FAIL', 'B2pass'),
        'g_b1_event': ('FAIL', 'B1pass'), 'h_poll_only': ('PASS', None), 'i_no_event': ('FAIL', 'B1pass'),
        'j_no_instr': ('FAIL', 'B1pass'), 'k_event_ok_spread': ('PASS', None)}
bad = [n for n, (v, bar) in want.items() if got[n]['verdict'] != v or (bar and got[n][bar] is not False)]
print('gpuscore_check', 'OK' if not bad else f'FAIL {bad}')
sys.exit(1 if bad else 0)
