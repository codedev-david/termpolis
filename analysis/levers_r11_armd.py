"""TOKENLEVERS round 11: analysis of BENCH arm D (hash-only passthrough forwarder, plain Claude Code 2.1.336).
Tests H-BP (2.1.234+ moved where Claude Code puts its message cache markers) against a content-change cause.

Usage:  python -I levers_r11_armd.py D1.jsonl [D2.jsonl ...]     analyse arm D records
        python -I levers_r11_armd.py --selftest                  synthetic records with known answers
        python -I levers_r11_armd.py --plan                      events needed / eligible requests needed

RECORD SCHEMA (one JSON line per /v1/messages request; hashes, positions, sizes and usage only; no headers, no text)
  v      1
  run    harness label of the task run, e.g. "D-T1" (one Claude Code process per run = one session)
  uid    first 16 hex of sha256(body.metadata.user_id) or null (splits sessions if a run ever holds two)
  seq    0,1,2,... order the forwarder received requests within the run
  t0,t1  epoch seconds (float): request received / response fully streamed
  ep     "messages" | "count_tokens" | other path tail (only "messages" is analysed)
  ccv    Claude Code version from `claude --version` recorded by the harness per run (not from headers)
  model  body.model
  stream body.stream (bool)
  status HTTP status (int); err = error.type string or null (no message text)
  keys   sorted list of top-level body key NAMES
  top_cc null | "5m" | "1h"   top-level body.cache_control (automatic caching), ttl default "5m"
  nmsg   len(body.messages)
  blocks ordered list in cache-prefix order: tools, then system, then every message's content blocks:
         {"s": "t"|"s"|"m", "mi": message index (-1 for t/s), "r": "user"|"assistant"|"",
          "ty": block type ("tool" for tools; "text" for a string system/content),
          "h":  first 16 hex of sha256(canonical JSON of the block with every cache_control key removed, recursively;
                json.dumps(sort_keys=True, separators=(",",":"), ensure_ascii=False), utf-8),
          "n":  utf-8 byte length of that canonical JSON,
          "nb": number of nested content items (tool_result content list length; else 0),
          "cc": null | "5m" | "1h"  (cache_control on the block itself; ttl default "5m"),
          "ccn": 1 if a cache_control sits on a nested item inside this block, else 0}
  usage  from the response (message_start merged with the final message_delta):
         {"in": input_tokens, "cw": cache_creation_input_tokens, "cr": cache_read_input_tokens, "out": output_tokens,
          "cw5": cache_creation.ephemeral_5m_input_tokens, "cw1": cache_creation.ephemeral_1h_input_tokens}

EVENT / CONTROL (rounds 7-9, levers_r7_ver.py / levers_churn3.py):
  thread = same run+uid, same model, same hash of messages[0] block 0 (main thread vs subagents / side calls);
  j-1 = previous request of the thread. Eligible j: status 200 both; j is not a turn start (j's last message holds a
  tool_result); in+cw+cr of j >= 0.6*Pp with Pp = in+cw+cr of j-1; cr_j > cr(first request of thread) + 1000;
  gap = t0_j - t1_(j-1) <= 300 s, or <= 3600 s when cw1/cw of j-1 >= 0.5.  rw = min(cw_j, max(Pp - cr_j, 0)).
  EVENT rw > 10000; CONTROL rw <= 1000.
PER PAIR: marker positions (flat block index:ttl) at j-1 and j; W = j-1's last marker (its last write position);
  d = first flat index where j's hashes differ from j-1's (None = j-1 is an unchanged prefix of j);
  markW = j has a marker exactly at W; reach = nearest marker of j at or after W (distance, LB=20 lookback);
  rs = where j's read stopped (exact when cr_j equals an earlier request's cr+cw at that one's last marker with
  matching prefix; else estimated from byte sizes calibrated on j-1, snapped to earlier markers).
CLASS: CONTENT if d <= W; BP if prefix intact through W and j does not keep W; KEPT otherwise.
  keep(W) is PRE-REGISTERED as: markW (literal, as briefed). If < 90% of controls have markW, keep(W) switches to
  "a marker of j within W..W+19 with W's ttl" (lookback-aware), decided before looking at events.
VERDICT (pre-registered): n events >= 5 from >= 2 runs, >= 3 controls per event; k = smallest count with
  P(Bin(n, 0.5) >= k) <= 0.05 (n=5 -> 5/5, n=8 -> 7, n=10 -> 9).
  SUPPORTED  BP >= k and >= 90% of controls keep W.
  FALSIFIED  CONTENT >= k and >= k events share a control marker layout; the cause is named by the modal block
             (section/role/type) at d.
  otherwise INCONCLUSIVE with the reason.
"""
import sys, json, math, hashlib, collections, random

LB = 20
MIN_N, MIN_RUNS, CTRL_PER_EVENT, CTRL_KEEP = 5, 2, 3, 0.90


def binom_tail(n, k, p=0.5):
    return sum(math.comb(n, i) * p ** i * (1 - p) ** (n - i) for i in range(k, n + 1))


def kmin(n, alpha=0.05):
    for k in range(n + 1):
        if binom_tail(n, k) <= alpha: return k
    return None


def load(paths):
    out = []
    for p in paths:
        with open(p, encoding='utf-8') as fh:
            for line in fh:
                line = line.strip()
                if line: out.append(json.loads(line))
    return out


def markers(rec):
    m = [(i, b['cc']) for i, b in enumerate(rec['blocks']) if b.get('cc') or b.get('ccn')]
    m = [(i, c or '5m') for i, c in m]
    if rec.get('top_cc') and rec['blocks'] and all(i != len(rec['blocks']) - 1 for i, _ in m):
        m.append((len(rec['blocks']) - 1, rec['top_cc']))
    return m


def chain(rec):
    h, out = '', []
    for b in rec['blocks']:
        h = hashlib.sha256((h + b['h']).encode()).hexdigest()[:16]; out.append(h)
    return out


def layout(rec):
    nb = len(rec['blocks']); sig = []
    for i, ttl in markers(rec):
        b = rec['blocks'][i]
        if b['s'] == 'm': sig.append(('m', nb - 1 - i, ttl))
        else: sig.append((b['s'], sum(1 for x in rec['blocks'][:i] if x['s'] == b['s']), ttl))
    return (tuple(sig), rec.get('top_cc'))


def turn_start(rec):
    last = max((b['mi'] for b in rec['blocks'] if b['s'] == 'm'), default=-1)
    return not any(b['s'] == 'm' and b['mi'] == last and b['ty'] == 'tool_result' for b in rec['blocks'])


def btype(rec, i):
    if i is None or i >= len(rec['blocks']): return 'truncated'
    b = rec['blocks'][i]; return '%s/%s/%s' % (b['s'], b['r'] or '-', b['ty'])


def threads(recs):
    T = collections.OrderedDict()
    for r in sorted((r for r in recs if r.get('ep', 'messages') == 'messages'), key=lambda r: (r['run'], r['seq'])):
        m0 = next((b['h'] for b in r.get('blocks', []) if b['s'] == 'm'), None)
        T.setdefault((r['run'], r.get('uid'), r['model'], m0), []).append(r)
    return T


def tot(u): return u['in'] + u['cw'] + u['cr']


def read_stop(hist, j):
    """hist = earlier requests of the thread (oldest first, includes j-1); returns (pos, method)."""
    cr = j['usage']['cr']
    if cr == 0: return (-1, 'none')
    cj = chain(j); cand = {}
    for k in hist:
        if k.get('status') != 200: continue
        ck = chain(k); mk = markers(k)
        for p, _ in mk:
            if p < len(cj) and ck[p] == cj[p]: cand.setdefault(p, None)
        if mk:
            L = mk[-1][0]
            if L < len(cj) and ck[L] == cj[L] and k['usage']['cr'] + k['usage']['cw'] == cr: return (L, 'exact')
    prev = hist[-1]; mp = markers(prev)
    if not mp or not cand: return (None, 'unresolved')
    nb = [b['n'] for b in j['blocks']]; cum = [sum(nb[:i + 1]) for i in range(len(nb))]
    pb = [b['n'] for b in prev['blocks']]; L = mp[-1][0]
    ratio = (prev['usage']['cr'] + prev['usage']['cw']) / max(sum(pb[:L + 1]), 1)
    p = min(cand, key=lambda q: abs(ratio * cum[q] - cr)); return (p, 'est')


def analyse(recs):
    rows = []
    for key, th in threads(recs).items():
        ok = [r for r in th if r.get('status') == 200 and r.get('usage')]
        if not ok: continue
        cr0 = ok[0]['usage']['cr']
        for a in range(1, len(ok)):
            p, j = ok[a - 1], ok[a]; up, uj = p['usage'], j['usage']; Pp = tot(up)
            if tot(uj) < 0.6 * Pp or turn_start(j) or uj['cr'] <= cr0 + 1000: continue
            gap = j['t0'] - p['t1']; f1 = (up.get('cw1') or 0) / up['cw'] if up['cw'] else 0.0
            if gap > 3600 or (gap > 300 and f1 < 0.5): continue
            rw = min(uj['cw'], max(Pp - uj['cr'], 0))
            kind = 'event' if rw > 10000 else 'control' if rw <= 1000 else None
            if kind is None: continue
            mp, mj = markers(p), markers(j)
            if not mp: continue
            W, wttl = mp[-1]
            hp, hj = [b['h'] for b in p['blocks']], [b['h'] for b in j['blocks']]
            d = next((i for i in range(min(len(hp), len(hj))) if hp[i] != hj[i]), None)
            if d is None and len(hj) < len(hp): d = len(hj)
            pos_j = {i: t for i, t in mj}
            after = [i for i, _ in mj if i >= W]
            near = min(after) if after else None
            reach = near is not None and near - W < LB
            reach_ttl = reach and pos_j[near] == wttl
            nested = None
            if near is not None:  # distance counting nested tool_result items as blocks
                nested = sum(max(1, b.get('nb', 0)) for b in j['blocks'][W + 1:near + 1])
            rs = read_stop(ok[:a], j)
            rows.append(dict(run=key[0], uid=key[1], model=key[2], seq_p=p['seq'], seq=j['seq'], kind=kind, rw=rw,
                             gap=round(gap, 1), Mp=mp, Mj=mj, W=W, d=d, prefix_ok=d is None or d > W,
                             markW=W in pos_j, reach=reach, reach_ttl=reach_ttl, near=near, nested=nested,
                             rs=rs, at_d=(btype(p, d), btype(j, d)) if d is not None else None,
                             lay=layout(j), added=len(hj) - len(hp)))
    return rows


def classify(rows):
    ctrl = [r for r in rows if r['kind'] == 'control']
    lit = sum(r['markW'] for r in ctrl) / len(ctrl) if ctrl else 0.0
    rule = 'literal' if lit >= CTRL_KEEP else 'lookback'
    for r in rows:
        r['keep'] = r['markW'] if rule == 'literal' else r['reach_ttl']
        r['cls'] = 'CONTENT' if not r['prefix_ok'] else ('KEPT' if r['keep'] else 'BP')
        rs = r['rs'][0]
        r['rs_vs'] = ('none' if rs == -1 else '?' if rs is None else 'at W' if rs == r['W'] else
                      'past W' if rs > r['W'] else 'before d' if r['d'] is not None and rs < r['d'] else
                      'd..W (hash says changed but cache hit)' if r['d'] is not None and rs >= r['d'] else 'before W')
    return rule, lit


def verdict(rows):
    rule, lit = classify(rows)
    ev = [r for r in rows if r['kind'] == 'event']; ct = [r for r in rows if r['kind'] == 'control']
    n = len(ev); runs = len({(r['run'], r['uid']) for r in ev}); k = kmin(n) if n else None
    c = collections.Counter(r['cls'] for r in ev)
    keep = sum(r['keep'] for r in ct) / len(ct) if ct else 0.0
    clay = {r['lay'] for r in ct}; same = sum(r['lay'] in clay for r in ev)
    info = dict(n_events=n, runs=runs, n_controls=len(ct), k=k, classes=dict(c), keep_rule=rule,
                ctrl_markW=round(lit, 3), ctrl_keep=round(keep, 3), events_same_layout=same)
    if n < MIN_N: return 'INCONCLUSIVE', 'n events %d < %d' % (n, MIN_N), info
    if runs < MIN_RUNS: return 'INCONCLUSIVE', 'events from %d run(s) < %d' % (runs, MIN_RUNS), info
    if len(ct) < CTRL_PER_EVENT * n: return 'INCONCLUSIVE', 'controls %d < %d' % (len(ct), CTRL_PER_EVENT * n), info
    if c['BP'] >= k and keep >= CTRL_KEEP:
        return 'SUPPORTED', 'BP %d/%d >= %d, controls keep W %.0f%%' % (c['BP'], n, k, 100 * keep), info
    if c['CONTENT'] >= k and same >= k:
        mod = collections.Counter(r['at_d'][1] for r in ev if r['cls'] == 'CONTENT').most_common(1)[0]
        return 'FALSIFIED', 'CONTENT %d/%d, same layout %d; changed block = %s (%d)' % (c['CONTENT'], n, same, mod[0], mod[1]), info
    return 'INCONCLUSIVE', 'no class reaches k=%d (%s)' % (k, dict(c)), info


def report(rows):
    v, why, info = verdict(rows)
    for r in rows:
        print('%-6s %s seq %d->%d rw %6d gap %5.0fs +blk %3d | Mp %s | Mj %s | W %d d %s at_d %s | markW %s near %s nest %s | rs %s %s (%s) | %s' % (
            r['kind'], r['run'], r['seq_p'], r['seq'], r['rw'], r['gap'], r['added'],
            ','.join('%d:%s' % m for m in r['Mp']), ','.join('%d:%s' % m for m in r['Mj']), r['W'], r['d'], r['at_d'],
            r['markW'], r['near'], r['nested'], r['rs'][0], r['rs'][1], r['rs_vs'], r['cls']))
    print('INFO', json.dumps(info)); print('VERDICT H-BP:', v, '-', why); return v, why, info


# ---------------------------------------------------------------- synthetic records with known answers
class Sim:
    """Cache model: an entry per (prefix hash at a marker); a read takes the longest hit found by looking back up to
    lb blocks from each marker; writes go to every marker past the hit."""
    def __init__(self, lb): self.lb, self.store = lb, set()

    def send(self, blocks, tok, top=None):
        ch = chain({'blocks': blocks}); mk = [i for i, b in enumerate(blocks) if b['cc']]
        hit = -1
        for p in mk:
            for q in range(p, max(p - self.lb, -1), -1):
                if ch[q] in self.store: hit = max(hit, q); break
        cr = sum(tok[:hit + 1]); L = mk[-1] if mk else -1
        cw = sum(tok[hit + 1:L + 1]) if L > hit else 0
        for p in mk:
            if p > hit: self.store.add(ch[p])
        ttl1 = cw if mk and blocks[L]['cc'] == '1h' else 0
        return {'in': sum(tok) - cr - cw, 'cw': cw, 'cr': cr, 'out': 300, 'cw5': cw - ttl1, 'cw1': ttl1}


def hx(s): return hashlib.sha256(s.encode()).hexdigest()[:16]


def blk(s, mi, r, ty, key, tok, nb=0): return dict(s=s, mi=mi, r=r, ty=ty, h=hx(key), n=4 * tok, nb=nb, cc=None, ccn=0), tok


def session(sim, run, steps, plan, seed, model='claude-opus-x', t=1.0e9):
    """plan: step -> 'bp' (marker moved back one turn), 'content' (an older tool_result rewritten),
    'turnstart' (user text turn + content change), 'gap' (4000 s pause + content change), 'big' (25-block batch)."""
    rnd = random.Random(seed); base = []
    for i in range(3): base.append(blk('t', -1, '', 'tool', 'tool%d' % i, 3000))
    base.append(blk('s', -1, '', 'text', 'sys0', 5000)); base.append(blk('s', -1, '', 'text', 'sys1', 26000))
    msgs = [[blk('m', 0, 'user', 'text', run + 'remind', 3000), blk('m', 0, 'user', 'text', run + 'ask', 200)]]
    recs = []; prevtail = None; tails = []
    for step in range(steps):
        kind = plan.get(step)
        if step:
            na = 25 if kind == 'big' else 1
            msgs.append([blk('m', len(msgs), 'assistant', 'text', '%s a%d' % (run, step), 100)] +
                        [blk('m', len(msgs), 'assistant', 'tool_use', '%s u%d.%d' % (run, step, q), 150) for q in range(na)])
            if kind == 'turnstart':
                msgs.append([blk('m', len(msgs), 'user', 'text', '%s q%d' % (run, step), 300)])
            else:
                msgs.append([blk('m', len(msgs), 'user', 'tool_result', '%s r%d.%d' % (run, step, q), rnd.randint(11000, 14000), nb=1)
                             for q in range(na)])
        if kind in ('content', 'turnstart', 'gap'):  # rewrite the tool_result two turns back
            mi = len(msgs) - 5; b, tk = msgs[mi][0]; msgs[mi][0] = (dict(b, h=hx(b['h'] + 'edited')), tk)
        flat = [dict(b) for b, _ in base] + [dict(b) for m in msgs for b, _ in m]
        tok = [tk for _, tk in base] + [tk for m in msgs for _, tk in m]
        flat[4]['cc'] = '1h'; tail = len(flat) - 1
        keepW = tails[-2] if kind == 'bp' and len(tails) >= 2 else prevtail
        if keepW is not None: flat[keepW]['cc'] = '1h'
        flat[tail]['cc'] = '1h'
        if kind == 'gap': t += 4000
        u = sim.send(flat, tok); t0 = t; t += 20
        recs.append(dict(v=1, run=run, uid=None, seq=step, t0=t0, t1=t0 + 10, ep='messages', ccv='2.1.336', model=model,
                         stream=True, status=200, err=None, keys=['messages', 'model', 'system', 'tools'], top_cc=None,
                         nmsg=len(msgs), blocks=flat, usage=u))
        tails.append(tail)
        prevtail = tail
        if step % 4 == 2:  # an interleaved side call on another model must not disturb the thread
            side = [dict(b) for b, _ in base[:2]] + [dict(blk('m', 0, 'user', 'text', run + 'title%d' % step, 50)[0])]
            recs.append(dict(recs[-1], seq=step + 1000, model='claude-haiku-x', blocks=side, nmsg=1,
                             usage={'in': 9050, 'cw': 0, 'cr': 0, 'out': 20, 'cw5': 0, 'cw1': 0}))
    return recs


def selftest():
    fails = []

    def check(name, cond):
        print('  %-62s %s' % (name, 'ok' if cond else 'FAIL'))
        if not cond: fails.append(name)
    print('kmin:', {n: kmin(n) for n in range(5, 13)})
    check('kmin(5)=5, kmin(8)=7, kmin(10)=9', (kmin(5), kmin(8), kmin(10)) == (5, 7, 9))
    # World 1: exact-marker cache (lb=1): moving the marker off W loses the read -> BP events.
    sim = Sim(1)
    A = session(sim, 'A', 16, {5: 'bp', 9: 'bp', 13: 'bp'}, 1); B = session(sim, 'B', 14, {6: 'bp', 11: 'bp'}, 2)
    rows = analyse(A + B); v, why, info = report(rows)
    ev = [r for r in rows if r['kind'] == 'event']
    check('BP world: 5 events, all BP, read stops exactly at W-3', len(ev) == 5 and all(
        r['cls'] == 'BP' and r['rs'] == (r['W'] - 3, 'exact') and r['d'] is None for r in ev))
    check('BP world: verdict SUPPORTED', v == 'SUPPORTED')
    check('BP world: side calls on another model never paired', all(r['model'] == 'claude-opus-x' for r in rows))
    v3, _, _ = verdict([r for r in rows if r['kind'] == 'control'] + ev[:3])
    check('3 BP events: INCONCLUSIVE (small n)', v3 == 'INCONCLUSIVE')
    v1, why1, _ = verdict([r for r in rows if r['run'] == 'A'] + [r for r in ev if r['run'] == 'B'][:0] +
                          [dict(r, run='A') for r in ev if r['run'] == 'B'])
    check('5 BP events from one run: INCONCLUSIVE', v1 == 'INCONCLUSIVE' and 'run' in why1)
    # World 2: lookback cache (lb=20): an older tool_result is rewritten -> CONTENT events, same layout as controls.
    sim = Sim(20)
    C = session(sim, 'C', 16, {5: 'content', 7: 'turnstart', 10: 'content', 12: 'gap', 14: 'content'}, 3)
    D = session(sim, 'D', 14, {6: 'content', 11: 'content'}, 4)
    rows2 = analyse(C + D); v2, why2, _ = report(rows2)
    ev2 = [r for r in rows2 if r['kind'] == 'event']
    check('content world: turn-start and 4000 s gap excluded', sorted((r['run'], r['seq']) for r in ev2) ==
          [('C', 5), ('C', 10), ('C', 14), ('D', 6), ('D', 11)])
    check('content world: d = W-3 tool_result, read stop at W-6 (before d)', all(
        r['cls'] == 'CONTENT' and r['d'] == r['W'] - 3 and r['at_d'][1] == 'm/user/tool_result'
        and r['rs'][0] == r['W'] - 6 and r['rs_vs'] == 'before d' for r in ev2))
    check('read stop: 4 exact, 1 byte-estimated (W-6 was a non-last marker after an edit)',
          collections.Counter(r['rs'][1] for r in ev2) == {'exact': 4, 'est': 1})
    check('content world: verdict FALSIFIED naming m/user/tool_result', v2 == 'FALSIFIED' and 'm/user/tool_result' in why2)
    # World 3: the big 25-block batch with lookback 20 and the marker kept at W -> read at W, not an event.
    sim = Sim(20); E = session(sim, 'E', 8, {4: 'big'}, 5); rows3 = analyse(E); classify(rows3)
    r4 = [r for r in rows3 if r['seq'] == 4]
    check('25-block batch with W kept: control, near=W, read at W', len(r4) == 1 and r4[0]['kind'] == 'control'
          and r4[0]['rs'][0] == r4[0]['W'])
    mix = [r for r in rows if r['kind'] == 'control'] + [r for r in rows2 if r['kind'] == 'control'] + ev[:3] + ev2[:2]
    vm, whym, _ = verdict(mix)
    check('3 BP + 2 CONTENT events: INCONCLUSIVE', vm == 'INCONCLUSIVE')
    print('SELFTEST', 'PASS' if not fails else 'FAIL %s' % fails)
    return not fails


def plan():
    print('min n: %d events from >= %d runs, >= %d controls per event; k(n) = %s' % (
        MIN_N, MIN_RUNS, CTRL_PER_EVENT, {n: kmin(n) for n in range(5, 13)}))
    # post-Aug-17 eligible requests and events per version, from levers_r11_ver.txt (count = req * per1000 / 1000)
    for v, req, rate in [('2.1.331', 829, 34.98), ('2.1.332', 1151, 20.85), ('2.1.333', 1401, 2.86),
                         ('2.1.334', 192, 10.42), ('2.1.335', 55, 0.00)]:
        ev = round(req * rate / 1000); lo, hi = poisson_ci(ev)
        print('  %s eligible %5d events %3d per1000 %6.2f  95%% CI %.2f-%.2f' % (v, req, ev, rate, 1000 * lo / req, 1000 * hi / req))
    for name, rate in [('2.1.331-332 pooled', 53 / 1980 * 1000), ('2.1.333-335 pooled', 6 / 1648 * 1000), ('old 2.1.234+', 10.0)]:
        lam = 0.0
        while sum(math.exp(-lam) * lam ** i / math.factorial(i) for i in range(MIN_N)) > 0.10: lam += 0.01
        print('  at %-20s %6.2f/1000: %5.0f eligible requests for P(>= %d events) >= 0.9' % (name, rate, 1000 * lam / rate, MIN_N))


def poisson_ci(k, a=0.05):
    def cdf(lam, k): return sum(math.exp(-lam) * lam ** i / math.factorial(i) for i in range(k + 1))
    def solve(f, lo, hi):
        for _ in range(100):
            m = (lo + hi) / 2
            if f(m): hi = m
            else: lo = m
        return (lo + hi) / 2
    lo = 0.0 if k == 0 else solve(lambda m: 1 - cdf(m, k - 1) >= a / 2, 0, 200)
    hi = solve(lambda m: cdf(m, k) <= a / 2, 0, 200)
    return lo, hi


if __name__ == '__main__':
    if sys.argv[1:] == ['--selftest']: sys.exit(0 if selftest() else 1)
    if sys.argv[1:] == ['--plan']: plan(); sys.exit(0)
    report(analyse(load(sys.argv[1:])))
