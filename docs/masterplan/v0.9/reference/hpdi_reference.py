"""Reference oracle for approved HPDI inputs, not official DTI scoring or production code.
Source: TS. Ta Tuan Anh, DX-OS in Action, sections 2.4 and 2.6 (CC BY 4.0).
The precision and missing-data policy are OpenCoop proposed safeguards; approval required.
"""
from decimal import Decimal, ROUND_HALF_UP, InvalidOperation
D = Decimal
SUPP = {'P': {D('.33'),D('.66'),D('1')}, 'D': {D('0'),D('.5'),D('1')}, 'I': {D('0'),D('.33'),D('.66'),D('1')}}

def compute(axes, method_approved=True):
    if not method_approved or set(axes) != set(SUPP): return None
    raw = {}
    for axis, allowed in SUPP.items():
        achieved, maximum, supp, status = axes[axis]
        if status != 'verified': return None
        a,m,s = map(lambda x:D(str(x)), (achieved,maximum,supp))
        if not all(x.is_finite() for x in (a,m,s)) or m <= 0 or a < 0 or a > m or s not in allowed:
            raise ValueError('invalid evidence/axis inputs')
        raw[axis]=a/m*s*30
    share={axis:v.quantize(D('.1'),rounding=ROUND_HALF_UP) for axis,v in raw.items()}
    share['H']=D('100.0')-sum(share.values())
    return [share[a] for a in ('H','P','D','I')]

def mini(P,Dd,I):
    if any(type(x) is not int or x not in (0,10,20,30) for x in (P,Dd,I)): raise ValueError('invalid mini answer')
    H=100-P-Dd-I
    level = 1 if H>=80 else 2 if H>=60 else 3 if H>=40 else 4 if H>=20 else 5
    return H,level

def fixture(p=(100,100,'.33'),d=(0,100,'0'),i=(0,100,'0')):
    return {k:(*v,'verified') for k,v in zip(('P','D','I'),(p,d,i))}

def eq(name,actual,expected):
    assert actual == expected,(name,actual,expected)
    print('PASS',name,actual)

def reject(name,f):
    try: f()
    except (ValueError,InvalidOperation): print('PASS',name,'rejected');return
    raise AssertionError(name+' did not reject')

if __name__=='__main__':
    eq('HP01 author reference',compute(fixture()),list(map(D,['90.1','9.9','0.0','0.0'])))
    eq('HP02 all max',compute(fixture((100,100,1),(100,100,1),(100,100,1))),list(map(D,['10.0','30.0','30.0','30.0'])))
    a=fixture();a['D']=(0,100,0,'error');eq('HP03 missing/error',compute(a),None)
    eq('HP03 unapproved method',compute(fixture(),False),None)
    reject('HP04 zero denominator',lambda:compute(fixture((0,0,'.33'))))
    reject('HP04 achieved > max',lambda:compute(fixture((101,100,'.33'))))
    reject('HP05 invalid P supp',lambda:compute(fixture((100,100,'.5'))))
    eq('HP06 rounding',compute(fixture((1,3,'.66'),(1,7,'.5'),(1,9,'.33'))),list(map(D,['90.2','6.6','2.1','1.1'])))
    eq('HP07 mini',mini(20,10,10),(60,2))
    reject('HP07 invalid option',lambda:mini(15,10,10))
    eq('HP07 all max',mini(30,30,30),(10,5))
    eq('HP07 all zero',mini(0,0,0),(100,1))
    print('12 assertions passed. Reference oracle only; HP08-HP10 and all app/QA/UAT cases remain unexecuted.')
