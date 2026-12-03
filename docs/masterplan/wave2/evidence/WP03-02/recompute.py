# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""WP03-02 golden-case recomputation. Independent Decimal implementation, cross-checked against the
v0.9 reference oracle. Run: python3 -I recompute.py   (proposal only; not production code)."""
import importlib.util, json, math, itertools
from fractions import Fraction as F
from decimal import Decimal as D, ROUND_HALF_UP, ROUND_HALF_EVEN, InvalidOperation
from pathlib import Path

HERE = Path(__file__).resolve().parent
ORACLE = HERE.parents[2] / 'v0.9' / 'reference' / 'hpdi_reference.py'
spec = importlib.util.spec_from_file_location('oracle', ORACLE); oracle = importlib.util.module_from_spec(spec); spec.loader.exec_module(oracle)

SUPP = {'P': {D('.33'), D('.66'), D('1')}, 'D': {D('0'), D('.5'), D('1')}, 'I': {D('0'), D('.33'), D('.66'), D('1')}}
CEIL = {'H': D(100), 'P': D(30), 'D': D(30), 'I': D(30)}
ST = ('verified', 'missing', 'error', 'not_applicable', 'stale')

def share_raw(a, m, s):
    """Exact rational a*supp*30/m (multiply first, divide last: Decimal a/m is truncated and breaks ties)."""
    a, m, s = D(str(a)), D(str(m)), D(str(s))
    if not (a.is_finite() and m.is_finite() and s.is_finite()) or m <= 0 or a < 0 or a > m: raise ValueError('axis input')
    return F(a) * F(s) * 30 / F(m)

def round1(x, mode=ROUND_HALF_UP):
    """x: Fraction >= 0 -> Decimal with one digit."""
    q = x * 10
    if mode == ROUND_HALF_UP: n = math.floor(q + F(1, 2))
    else:
        n = math.floor(q); r = q - n
        n = n + 1 if r > F(1, 2) or (r == F(1, 2) and n % 2) else n
    return (D(n) / 10).quantize(D('.1'))

def compute(axes, formula_approved=True, catalog_approved=True, mode=ROUND_HALF_UP):
    """axes: {'P':(a,m,supp,status),...}. Returns None (no official score) or dict."""
    if not (formula_approved and catalog_approved) or set(axes) != set(SUPP) or any(axes[k][3] != 'verified' for k in axes): return None
    raw = {}
    for k in 'PDI':
        a, m, s, _ = axes[k]
        if s is None:
            if D(str(a)) != 0: raise ValueError('supp required when achieved > 0')
        elif D(str(s)) not in SUPP[k]: raise ValueError('supp not allowed for axis ' + k)
        raw[k] = share_raw(a, m, D(0) if s is None else s)
    rnd = {k: round1(v, mode) for k, v in raw.items()}
    h = D('100.0') - sum(rnd.values())
    h_raw_rounded = round1(100 - sum(raw.values()), mode)
    return {'H': h, **rnd, 'raw': raw, 'H_if_rounded_from_raw': h_raw_rounded,
            'radius': {k: (({'H': h, **rnd})[k] / CEIL[k]) for k in 'HPDI'}}

def mini(*answers):
    if len(answers) != 3: raise ValueError('mini needs exactly 3 answers')
    p, d, i = answers
    for x in (p, d, i):
        if type(x) is not int or x not in (0, 10, 20, 30): raise ValueError('mini option')
    h = 100 - p - d - i
    return h, 1 if h >= 80 else 2 if h >= 60 else 3 if h >= 40 else 4 if h >= 20 else 5

def coverage(states):
    """states: item statuses of one axis. -> (numerator, denominator, officially_computable)."""
    assert all(s in ST for s in states)
    den = [s for s in states if s != 'not_applicable']
    num = sum(1 for s in den if s == 'verified')
    return num, len(den), bool(den) and num == len(den)

def fx(p=(100, 100, '.33'), d=(0, 100, '0'), i=(0, 100, '0')):
    return {k: (*v, 'verified') for k, v in zip('PDI', (p, d, i))}

fails = 0
def check(name, actual, expected):
    global fails
    ok = actual == expected
    fails += (not ok)
    print(('PASS ' if ok else 'FAIL ') + name, '->', actual, '' if ok else f'(expected {expected})')

def rej(name, f):
    global fails
    try: f()
    except (ValueError, InvalidOperation): print('PASS', name, '-> rejected'); return
    fails += 1; print('FAIL', name, 'not rejected')

def hpdi(r): return [r[k] for k in 'HPDI']
def L(*x): return [D(v) for v in x]

print('== A. FULL arithmetic (same inputs as oracle; cross-check) ==')
cases = {
 'GC01 HP01 P max supp .33': (fx(), L('90.1', '9.9', '0.0', '0.0')),
 'GC02 HP02 all max': (fx((100, 100, 1), (100, 100, 1), (100, 100, 1)), L('10.0', '30.0', '30.0', '30.0')),
 'GC03 HP06 rounding': (fx((1, 3, '.66'), (1, 7, '.5'), (1, 9, '.33')), L('90.2', '6.6', '2.1', '1.1')),
 'GC04 all achieved 0 (P supp null: no technology)': ({'P': (0, 100, None, 'verified'), 'D': (0, 100, 0, 'verified'), 'I': (0, 100, 0, 'verified')}, L('100.0', '0.0', '0.0', '0.0')),
 'GC05 tie 0.25 half-up': (fx((0, 100, '.33'), (1, 60, '.5'), (0, 100, 0)), L('99.7', '0.0', '0.3', '0.0')),
 'GC06 tie 1.25 half-up': (fx((0, 100, '.33'), (1, 12, '.5'), (0, 100, 0)), L('98.7', '0.0', '1.3', '0.0')),
 'GC08 exact tie 0.55 (1/18*.33*30): oracle-order Decimal gives 0.5': (fx((1, 18, '.33'), (0, 100, 0), (0, 100, 0)), L('99.4', '0.6', '0.0', '0.0')),
 'GC09 exact tie 1.35 (3/22*.33*30): float Math.round gives 1.3': (fx((3, 22, '.33'), (0, 100, 0), (0, 100, 0)), L('98.6', '1.4', '0.0', '0.0')),
 'GC16 H from rounded axes: P raw 1.65 -> 1.7, H 98.3 (round of raw H would be 98.4)': (fx((1, 6, '.33'), (0, 100, 0), (0, 100, 0)), L('98.3', '1.7', '0.0', '0.0')),
 'GC07 D supp .5 achieved max': (fx((0, 100, '.33'), (100, 100, '.5'), (0, 100, 0)), L('85.0', '0.0', '15.0', '0.0')),
}
for name, (axes, exp) in cases.items():
    r = compute(axes); check(name, hpdi(r), exp)
    if all(len(v) == 4 and v[3] == 'verified' and v[2] is not None for v in axes.values()):
        o = oracle.compute(axes); check('   oracle agrees', [D(str(x)) for x in o], exp) if not name.startswith('GC08') else print('   oracle DISAGREES (known defect, a/m*supp*30 order):', [str(x) for x in o])
print('half-even on GC05 would give D =', compute(cases['GC05 tie 0.25 half-up'][0], mode=ROUND_HALF_EVEN)['D'], '(half-up gives 0.3)')
print('half-even on GC06 would give D =', compute(cases['GC06 tie 1.25 half-up'][0], mode=ROUND_HALF_EVEN)['D'], '(half-up gives 1.3)')

print('== B. Not official / invalid ==')
a = fx(); a['D'] = (0, 100, 0, 'error');   check('GC10 D error -> no total', compute(a), None)
a = fx(); a['D'] = (0, 100, 0, 'missing'); check('GC11 D missing -> no total', compute(a), None)
a = fx(); a['D'] = (0, 100, 0, 'stale');   check('GC12 D stale -> no total', compute(a), None)
a = fx(); a['D'] = (0, 100, 0, 'not_applicable'); check('GC13 D N/A axis -> no total', compute(a), None)
check('GC14 formula method not approved', compute(fx(), False), None)
check('GC17 formula approved + catalog draft -> no total', compute(fx(), True, False), None)
check('GC15 axis missing from input', compute({'P': fx()['P'], 'I': fx()['I']}), None)
rej('GC20 max = 0', lambda: compute(fx((0, 0, '.33'))))
rej('GC21 achieved > max', lambda: compute(fx((101, 100, '.33'))))
rej('GC22 achieved < 0', lambda: compute(fx((-1, 100, '.33'))))
rej('GC23 P supp .5', lambda: compute(fx((100, 100, '.5'))))
rej('GC24 D supp .33', lambda: compute(fx(d=(100, 100, '.33'))))
rej('GC25 I supp .5', lambda: compute(fx(i=(100, 100, '.5'))))
rej('GC26 P supp 0 with achieved>0', lambda: compute(fx((50, 100, '0'))))
rej('GC27 NaN', lambda: compute(fx((D('NaN'), 100, '.33'))))
rej('GC28 Infinity max', lambda: compute(fx((1, D('Infinity'), '.33'))))
rej('GC29 P supp null with achieved>0', lambda: compute({'P': (50, 100, None, 'verified'), 'D': (0, 100, 0, 'verified'), 'I': (0, 100, 0, 'verified')}))

print('== C. Radar radius = value / own ceiling (H 100, P/D/I 30) ==')
r = compute(fx((100, 100, 1), (100, 100, 1), (100, 100, 1)))
check('GC30 diamond radii H,P,D,I', [r['radius'][k] for k in 'HPDI'], L('0.1', '1', '1', '1'))
r = compute(fx())
check('GC31 HP01 radii', [str(r['radius'][k]) for k in 'HPDI'], ['0.901', '0.33', '0.0', '0.0'])

print('== D. Mini-DTI ==')
for args, exp in [((20, 10, 10), (60, 2)), ((0, 0, 0), (100, 1)), ((30, 30, 30), (10, 5)), ((20, 0, 0), (80, 1)), ((30, 0, 0), (70, 2)),
                  ((30, 10, 0), (60, 2)), ((30, 20, 0), (50, 3)), ((30, 30, 0), (40, 3)), ((30, 30, 10), (30, 4)), ((30, 30, 20), (20, 4))]:
    check('GC40 mini %s' % (args,), mini(*args), exp)
for bad in [(20, 10), (), (15, 10, 10), (True, 10, 10), (None, 10, 10), (10.0, 10, 10), (-10, 0, 0), (40, 0, 0)]:
    rej('GC41 mini invalid %r' % (bad,), lambda b=bad: mini(*b))
dist = {}
for p, d_, i in itertools.product((0, 10, 20, 30), repeat=3):
    h, lv = mini(p, d_, i); dist.setdefault(lv, set()).add(h)
print('mini: 64 combinations; reachable H by level:', {k: sorted(v) for k, v in sorted(dist.items())})
check('GC42 min H over 64 combos', min(h for v in dist.values() for h in v), 10)
check('GC43 book 5-level mean H (90,70,50,30,10) fall in mini levels 1..5', [mini(*(lambda h: ({90: (10, 0, 0), 70: (20, 10, 0), 50: (30, 10, 10), 30: (30, 30, 10), 10: (30, 30, 30)}[h]))(h))[1] for h in (90, 70, 50, 30, 10)], [1, 2, 3, 4, 5])

print('== E. Coverage / N/A ==')
check('GC50 4 verified + 1 missing', coverage(['verified'] * 4 + ['missing']), (4, 5, False))
check('GC51 4 verified + 1 N/A (approved rule)', coverage(['verified'] * 4 + ['not_applicable']), (4, 4, True))
check('GC52 3 verified + 1 error + 1 N/A', coverage(['verified'] * 3 + ['error', 'not_applicable']), (3, 4, False))
check('GC53 all N/A -> not computable', coverage(['not_applicable'] * 3), (0, 0, False))
check('GC54 1 stale', coverage(['verified', 'stale']), (1, 2, False))
check('GC55 observed zero counts as verified (num and den)', coverage(['verified']), (1, 1, True))

print('== F. Float versus Decimal (why Decimal) ==')
def jsround1(x): return math.floor(x * 10 + 0.5) / 10      # Math.round(x*10)/10 as in hpdi-maturity.ts
div = []
for supp in ('0.33', '0.66', '0.5', '1'):
    for m in range(1, 61):
        for a in range(0, m + 1):
            exact = round1(share_raw(a, m, supp))
            fl = jsround1(a / m * float(supp) * 30)
            axes = {'P': (0, 100, '.33', 'verified'), 'D': (0, 100, 0, 'verified'), 'I': (0, 100, 0, 'verified')}
            ax = 'D' if supp == '0.5' else 'P'
            axes[ax] = (a, m, supp, 'verified')
            o = oracle.compute(axes)                       # the shipped oracle, called as is
            o_val = D(str(o[1 if ax == 'P' else 2]))
            div.append((a, m, supp, str(exact), fl, str(o_val)))
bad_f = [x for x in div if D(str(x[4])) != D(x[3])]; bad_d = [x for x in div if D(x[5]) != D(x[3])]
print('grid points', len(div), '| float Math.round(x*10)/10 on a/m*supp*30 differs from exact half-up:', len(bad_f), '| shipped hpdi_reference.compute differs from exact:', len(bad_d))
print('  first float divergences (a,m,supp,exact,float,oracle):', bad_f[:3])
print('  first oracle divergences:', bad_d[:3])
def js_mul_first(a, m, supp): return jsround1(a * float(supp) * 30 / m)
print('  float multiply-first a*supp*30/m differs from exact:', sum(1 for (a, m, sp, ex, fl, od) in div if D(str(js_mul_first(a, m, sp))) != D(ex)), 'of', len(div))
o = oracle.compute(fx((1, 18, '.33'))); print('  oracle.compute P(1,18,.33) ->', [str(x) for x in o], '| exact compute ->', [str(x) for x in hpdi(compute(fx((1, 18, '.33'))))])
# Product order (hpdi-maturity.ts:90,98): oneDecimal((30*part)/whole), no Supp; H = oneDecimal(100-p-d-i)
bad_p = 0; n_p = 0
for whole in range(1, 2001):
    for part in range(0, whole + 1):
        exact_n = (600 * part + whole) // (2 * whole)          # exact half-up of 300*part/whole, in tenths
        prod_n = math.floor(((30 * part) / whole) * 10 + 0.5)
        n_p += 1; bad_p += (exact_n != prod_n)
print('product axis order oneDecimal(30*part/whole) vs exact half-up: points', n_p, 'divergences', bad_p)
bad_h = 0; n_h2 = 0
for pt in range(0, 301):
    for dt in range(0, 301):
        for it_ in range(0, 301, 13):
            prod_h = jsround1(100 - pt / 10 - dt / 10 - it_ / 10)
            n_h2 += 1; bad_h += (D(str(prod_h)) != D(1000 - pt - dt - it_) / 10)
print('product H = oneDecimal(100-p-d-i) vs exact residual: combinations', n_h2, 'divergences', bad_h)
n_h = 0; ex_h = None
for sp in itertools.product(('0.33', '0.66', '1'), ('0', '0.5', '1'), ('0', '0.33', '0.66', '1')):
    for (a1, m1), (a2, m2), (a3, m3) in itertools.product([(1, 3), (1, 7), (2, 9), (1, 6)], repeat=3):
        r = compute(fx((a1, m1, sp[0]), (a2, m2, sp[1]), (a3, m3, sp[2])))
        if r['H'] != r['H_if_rounded_from_raw']:
            n_h += 1
            if ex_h is None: ex_h = ((a1, m1, sp[0]), (a2, m2, sp[1]), (a3, m3, sp[2]), {k: float(v) for k, v in r['raw'].items()}, str(r['H']), str(r['H_if_rounded_from_raw']))
print('H derived from rounded P/D/I differs from round(100 - sum raw) in', n_h, 'sampled cases; example:', ex_h)

print('== G. Agriculture candidate catalog (Appendix I 7.2 + Appendix III dependencies) ==')
cat = json.load(open(HERE / 'agriculture_catalog_candidate.json'))['items']
byid = {x['id']: x for x in cat}
w_static = {x['id']: (D('0.5') if x['depends_on'] else D(1)) for x in cat}
parent = lambda i: byid[i]['depends_on'][0] if byid[i]['depends_on'] else None
print('items', len(cat), '| with dependency', sum(1 for x in cat if x['depends_on']), '| literal max (1 or 1/2 by catalog)', sum(w_static.values()))
for ax in ('P', 'D', 'I', None):
    ids = [x['id'] for x in cat if x['proposed_axis'] == ax]
    print('  axis', ax, 'items', len(ids), 'max', sum(w_static[i] for i in ids))
def score(sel, variant):
    s = D(0)
    for i in sel:
        dep = parent(i)
        if variant == 'A_static': s += w_static[i]
        elif variant == 'B_zero_if_prereq_absent': s += (D('0.5') if dep in sel else D(0)) if dep else D(1)
    return s
for label, sel in [('only #28 e-export', {'AGRI-7.2-28'}), ('chain 8,10,20,24,28', {f'AGRI-7.2-{n:02d}' for n in (8, 10, 20, 24, 28)}), ('all 28', set(byid))]:
    print('  selection', label, '| A_static', score(sel, 'A_static'), '| B_zero_if_prereq_absent', score(sel, 'B_zero_if_prereq_absent'))
chain = lambda i: 1 + (chain(parent(i)) if parent(i) else 0)
print('  longest dependency chain length', max(chain(i) for i in byid))

print('== H. Catalog answers -> axis achieved/max -> share (profile 16, equal-weight sum) ==')
def catalog_axes(ans, reading, na=frozenset()):
    """Equal-weight sum of Q2.x points and Q7.2 weights per axis; N/A items leave achieved AND max. Q2.6 and #17 are unscored."""
    ach = {'P': F(0), 'D': F(0), 'I': F(0)}; mx = {'P': F(0), 'D': F(0), 'I': F(0)}
    for ax, a, m in (('D', ans['q21'], 1), ('P', ans['q22'], 4), ('D', min(ans['q23'], 2), 2), ('I', 1 if ans['q23'] == 3 else 0, 1), ('P', ans['q24'], 4), ('P', ans['q25'], 5)):
        ach[ax] += a; mx[ax] += m
    sel = set(ans['sel']) - set(na)
    for it in cat:
        ax = it['proposed_axis']
        if ax is None or it['id'] in na: continue
        dep = it['depends_on'][0] if it['depends_on'] else None
        w = F(1) if not dep else F(1, 2)
        mx[ax] += w
        if it['id'] in sel and (reading == 'A' or not dep or dep in sel): ach[ax] += w
    return ach, mx
def share_from(ans, reading, supp, na=frozenset()):
    ach, mx = catalog_axes(ans, reading, na)
    axes = {k: (D(ach[k].numerator) / D(ach[k].denominator), D(mx[k].numerator) / D(mx[k].denominator), supp[k], 'verified') for k in 'PDI'}
    r = compute(axes); return {k: str(mx[k]) for k in 'PDI'}, {k: str(ach[k]) for k in 'PDI'}, hpdi(r)
ids = lambda *n: {f'AGRI-7.2-{x:02d}' for x in n}
full = dict(q21=1, q22=4, q23=3, q24=4, q25=5, sel=[i['id'] for i in cat])
none_ = dict(q21=0, q22=0, q23=0, q24=0, q25=0, sel=[])
mx, ac, h = share_from(full, 'A', {'P': 1, 'D': 1, 'I': 1})
check('GC60 axis max profile 16 (P 14.0+13 = 27, D 3.5+3 = 6.5, I 3.0+1 = 4)', mx, {'P': '27', 'D': '13/2', 'I': '4'})
check('GC60 everything answered at max, Supp 1 -> diamond (item #17 unscored)', h, L('10.0', '30.0', '30.0', '30.0'))
check('GC60 achieved equals max', ac, mx)
mx, ac, h = share_from(none_, 'A', {'P': None, 'D': 0, 'I': 0}); check('GC61 nothing answered', h, L('100.0', '0.0', '0.0', '0.0'))
mid = dict(q21=1, q22=2, q23=3, q24=2, q25=3, sel=sorted(ids(1, 2, 4, 8, 10, 20, 24, 28)))
sp = {'P': '.66', 'D': '.5', 'I': '.33'}
for rd in ('A', 'B0'):
    mx, ac, h = share_from(mid, rd, sp)
    check(f'GC62 chain answers, reading {rd}: achieved P 11, D 4, I 2 -> P 8.1, D 9.2, I 5.0 (4.95 tie up)', (ac, h), ({'P': '11', 'D': '4', 'I': '2'}, L('77.7', '8.1', '9.2', '5.0')))
only28 = dict(q21=0, q22=0, q23=0, q24=0, q25=0, sel=sorted(ids(28)))
spz = {'P': None, 'D': 0, 'I': '.33'}
mx, ac, h = share_from(only28, 'A', spz); check('GC63 only #28 selected, reading A: I achieved 1/2 of 4 -> I 1.2', (ac['I'], h), ('1/2', L('98.8', '0.0', '0.0', '1.2')))
mx, ac, h = share_from(only28, 'B0', spz); check('GC63 only #28 selected, reading B0 (parent #24 absent): I achieved 0', (ac['I'], h), ('0', L('100.0', '0.0', '0.0', '0.0')))
na = ids(28)
mx, ac, h = share_from(dict(q21=0, q22=0, q23=3, q24=0, q25=0, sel=sorted(ids(24))), 'A', spz, na)
check('GC64 N/A item #28 leaves max: I max 4 - 1/2 = 7/2, achieved 1 + 1/2 = 3/2 -> I 4.2', (mx['I'], ac['I'], h), ('7/2', '3/2', L('95.8', '0.0', '0.0', '4.2')))
mx0, _, _ = share_from(dict(q21=0, q22=0, q23=3, q24=0, q25=0, sel=sorted(ids(24))), 'A', spz)
check('GC64 same answers without the N/A: I max stays 4', mx0['I'], '4')
print('RESULT', 'ALL PASS' if not fails else f'{fails} FAIL')
raise SystemExit(1 if fails else 0)
