import sys, os, re, json, glob
# gpuscore.py <dir>: terminal-gpu-stuck, per copy, raw, the LEAD's OF-41 bars (ledger 2026-12-11T09:46:27Z):
#   B1 buffer p95 < 50 ms; B2 frame-sent p95 < 50 ms;
#   B1 RE-SPECIFIED (LEAD ruling 2026-12-11, INSTR rule): the buffer time is keydown -> xterm onWriteParsed, stamped in
#   the handler (the spec's INSTR line, 'event'); a key with no event time fails; a copy with no INSTR line fails B1.
#   The old timer-poll time (KEYS 'echo') is printed as B1poll, never scored: the poll's setTimeout was held for up to
#   ~1.4 s while the keys were already parsed (NR1 copies, maxAbsDiff 619-1472 ms).
#   B3 every remount-window key's presentation lag (presented - sent) <= the copy's steady lag p95 + 16.7 ms;
#   B3b the steady lag p95 <= the max lag of pre-remount keys 1-3 (key 0 excluded: PSReadLine) + 16.7 ms.
# Window (ledger 2026-12-11, B3 accepted as proposed): keys whose sent frame is at or after remountAt and whose keydown
# is before remountAt + 500 ms; steady = keys with keydown at or after remountAt + 500 ms. A window key with no lag fails.
# VOID (not passed): fewer than 10 steady keys, or any of keys 1-3 without a lag. p95 is the spec's (nearest rank, ceil(0.95 n) - 1; a missing time = inf).
BUDGET, FRAME, MIN_STEADY, B3_WINDOW_MS = 50.0, 16.7, 10, 500.0
d = sys.argv[1]
INF = float('inf')
def p95(xs):
    v = sorted(INF if x is None else x for x in xs)
    return v[min(len(v) - 1, -(-len(v) * 95 // 100) - 1)] if v else None
def r1(x):
    return None if x is None else (x if x == INF else round(x, 1))
def score(k, p, ins=None):
    down, echo = k['down'], k.get('echo', [])
    buf = [None if e is None else e - dn for dn, e in zip(down, echo)]
    ev = ins.get('event') if ins else None
    b1 = p95(ev) if ev and len(ev) == len(down) else None
    miss = [i for i, x in enumerate(ev or []) if x is None]
    out = {'renderer': k.get('renderer'), 'keys': len(down), 'B1': r1(b1),
           'B1pass': b1 is not None and b1 < BUDGET and not miss, 'B1missing': miss,
           'B1src': 'event' if b1 is not None else 'NO INSTR LINE (B1 fails)', 'B1poll': r1(p95(buf))}
    if not p:
        out.update(B2=None, B2pass=False, B3='NO PAINTED LINE', B3pass=False, verdict='FAIL'); return out
    sent, shown = p['submitted'], p['painted']
    b2 = p95(sent)
    out.update(B2=r1(b2), B2pass=b2 is not None and b2 < BUDGET, dataLoss=p.get('dataLoss'), named=p.get('named'),
               undrawn=sum(1 for x in p['drawn'] if x is None), untraced=sum(1 for x in sent if x is None),
               presentedP95=r1(p95(shown)))
    lag = [None if (s is None or q is None) else q - s for s, q in zip(sent, shown)]
    ra = k.get('remountAt')
    if ra is None:
        out.update(B3='VOID no remountAt', B3pass=None, verdict='VOID'); return out
    end = ra + B3_WINDOW_MS
    win = [i for i, dn in enumerate(down) if dn < end and (dn >= ra or (sent[i] is not None and dn + sent[i] >= ra))]
    steady = [i for i, dn in enumerate(down) if dn >= end]
    sl = p95([lag[i] for i in steady]) if steady else None
    out.update(steadyKeys=len(steady), steadyLagP95=r1(sl), windowKeys=win,
               windowLag=[[i, r1(lag[i])] for i in win])
    pre = [lag[i] if i < len(lag) else None for i in (1, 2, 3)]
    out['preLag'] = [r1(x) for x in pre]
    if len(steady) < MIN_STEADY:
        out.update(B3=f'VOID {len(steady)} steady keys', B3pass=None, B3bpass=None, verdict='VOID'); return out
    if any(x is None for x in pre) or any(down[i] >= ra for i in (1, 2, 3)):
        out.update(B3='VOID keys 1-3 lack a pre-remount lag', B3pass=None, B3bpass=None, verdict='VOID'); return out
    b3b = max(pre) + FRAME
    out.update(B3bLimit=r1(b3b), B3bpass=sl <= b3b)
    lim = sl + FRAME
    bad = [[i, r1(lag[i])] for i in win if lag[i] is None or lag[i] > lim]
    out.update(B3limit=r1(lim), B3over=bad, B3pass=not bad and bool(win) and sl != INF)
    if not win: out['B3'] = 'no window keys'
    ok = out['B1pass'] and out['B2pass'] and out['B3pass'] and out['B3bpass'] and not p.get('dataLoss') and out['undrawn'] == 0 and out['untraced'] == 0
    out['verdict'] = 'PASS' if ok else 'FAIL'
    return out
rows = []
for f in sorted(glob.glob(os.path.join(d, '*.log'))):
    t = open(f, encoding='utf-8', errors='replace').read()
    km = re.search(r'\] KEYS (\{.*\})\s*$', t, re.M)
    if not km: continue
    pm = re.search(r'\] PAINTED (\{.*\})\s*$', t, re.M)
    fails = sorted(set(re.findall(r'Error: (p95[^:\n]*|every key[^:\n]*|the trace[^:\n]*|too few[^:\n]*)', t)))
    im = re.search(r'\] INSTR (\{.*\})\s*$', t, re.M)
    o = {'file': os.path.basename(f), **score(json.loads(km.group(1)), json.loads(pm.group(1)) if pm else None,
                                              json.loads(im.group(1)) if im else None), 'specFails': fails}
    gm = re.search(r'\] GPUPATHS (\{.*\})\s*$', t, re.M)
    if gm:  # diag heads only: the GPU paths the run took (feature status)
        st = json.loads(gm.group(1)).get('status') or {}
        o['gpuPaths'] = {k: st.get(k) for k in ('skia_graphite', 'rasterization', 'gpu_compositing')} if st else json.loads(gm.group(1))
    rm_ = re.search(r'\] RASTER (\{.*\})\s*$', t, re.M)
    if rm_: o['raster'] = json.loads(rm_.group(1))  # diag heads only: GPU DoEndRasterCHROMIUM pre / window / steady
    rows.append(o)
    print(json.dumps(o))
v = [r['verdict'] for r in rows]
print(f"SUMMARY copies {len(rows)} PASS {v.count('PASS')} FAIL {v.count('FAIL')} VOID {v.count('VOID')} "
      f"B1fail {[r['file'] for r in rows if not r['B1pass']]} B2fail {[r['file'] for r in rows if not r.get('B2pass')]} "
      f"B3fail {[r['file'] for r in rows if r.get('B3pass') is False]} B3bfail {[r['file'] for r in rows if r.get('B3bpass') is False]}")
