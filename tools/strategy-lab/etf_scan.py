"""ETF 장중 전략 탐색. 비용은 종목별 cost(수수료+호가 한 칸+미끄러짐). 상반기에서 고르고 하반기에서 확인.
1) timing: 기준 ETF의 직전 움직임 방향으로 레버리지/인버스를 산다(mom) 또는 반대로(rev).
2) cross: 그날 ETF들 사이 순위(위/아래 10%)로 산다. 일 단위 통계. 사용: python etf_scan.py
"""
import os
import sys
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings('ignore')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from liquid_scan import SPLIT, exits, feats  # noqa: E402
from universe import U  # noqa: E402

pd.set_option('display.width', 220)
HM = lambda t: f'{9 + t // 60:02d}:{t % 60:02d}'
tt = lambda s: s.mean() / s.std() * len(s) ** .5 if len(s) > 5 else np.nan
# (기준, 오를 때 살 것, 내릴 때 살 것)
PAIRS = {'코스피200(레버/인버스)': ('069500', '122630', '114800'), '코스피200(레버/곱버스)': ('069500', '122630', '252670'),
         '코스닥150(레버/인버스)': ('229200', '233740', '251340'), '하이닉스(레버/인버스2X)': ('0193T0', '0193T0', '0197X0'),
         '반도체(레버/현금)': ('091160', '494310', None), '2차전지(레버/현금)': ('305720', '462330', None)}


def load():
    z = np.load(os.path.join(U, 'etf.npz'))
    return pd.read_pickle(os.path.join(U, 'etf_meta.pkl')).reset_index(drop=True), {k: z[k] for k in z.files}


def stat(d):
    a, b = d[d.index < SPLIT], d[d.index >= SPLIT]
    mo = d.groupby(d.index.str[:6]).mean()
    trim = d.sort_values().iloc[:-3].mean() if len(d) > 10 else np.nan
    return dict(days=len(d), h1=a.mean(), t1=tt(a), h2=b.mean(), t2=tt(b), all=d.mean(), t=tt(d), trim3=trim, win=(d > 0).mean(), mon=f'{(mo > 0).sum()}/{len(mo)}')


def timing(m, P):
    ix = {c: g.set_index('date')['index'] for c, g in m.reset_index().groupby('code')}
    rows = []
    for nm, (base, up, dn) in PAIRS.items():
        days = ix[base].index
        def px(code, arr, t):
            s = ix[code].reindex(days)
            ok = s.notna().values
            o = np.full(len(days), np.nan)
            r = s[ok].astype(int).values
            o[ok] = (P['cl'][r] if t == 'close' else P[arr][r, t]) if t != 'cost' else m.cost.values[r]
            return o
        pc = m.prev_close.values[ix[base].values]
        op = m.open.values[ix[base].values]
        for t in (1, 5, 10, 15, 30, 60, 90, 120, 180, 240, 300, 330, 345, 360):
            c = px(base, 'C', t)
            sig = {'전일대비': c / pc - 1, '시가대비': c / op - 1}
            if t == 1:
                sig['갭'] = op / pc - 1
            for n in (5, 30, 60):
                if t >= n:
                    sig[f'직전{n}분'] = c / px(base, 'C', t - n) - 1
            for h in (15, 30, 60, 120, 'close'):
                if h != 'close' and t + 1 + h >= 380:
                    continue
                e = 'close' if h == 'close' else t + 1 + h
                ru = (px(up, 'O', e) / px(up, 'O', t + 1) - 1) * 100 - px(up, 'O', 'cost')
                rd = (px(dn, 'O', e) / px(dn, 'O', t + 1) - 1) * 100 - px(dn, 'O', 'cost') if dn else np.full(len(days), np.nan)
                for sn, s in sig.items():
                    for thq in (0, .5):  # 전부 / 크게 움직인 절반(그날 이전 60일 중앙값 기준 - 미래 정보 없음)
                        big = np.ones(len(s), bool) if thq == 0 else np.abs(s) > pd.Series(np.abs(s)).rolling(60, min_periods=15).median().shift(1).values
                        for side, sg in (('추세', 1), ('반대', -1)):
                            r = np.where(big, np.where(s * sg > 0, ru, np.where(s * sg < 0, rd, np.nan)), np.nan)
                            d = pd.Series(r, days).dropna()
                            if (d.index < SPLIT).sum() < 15 or (d.index >= SPLIT).sum() < 15:
                                continue
                            rows.append(dict(pair=nm, at=HM(t), h=h, sig=sn, big=thq, side=side, **stat(d)))
    return pd.DataFrame(rows)


def cross(m, P):
    ok0 = (~m.dup).values
    rows = []
    for t in (5, 15, 30, 60, 120, 180, 240, 300, 330, 350):
        F, X = feats(m, P, t), exits(m, P, t)
        for xn, r in X.items():
            r = r - m.cost.values
            ok = ok0 & np.isfinite(r)
            for fn in F:
                if fn == 'mkt':
                    continue
                q = F[fn].where(ok).groupby(m.date.values).rank(pct=True).values
                for k, s in (('하', q <= .1), ('상', q > .9)):
                    d = pd.Series(r[s & ok]).groupby(m.date.values[s & ok]).mean()
                    if len(d) < 60:
                        continue
                    rows.append(dict(at=HM(t), h=xn, feat=fn, dec=k, **stat(d)))
    return pd.DataFrame(rows)


def show(tag, r):
    s1 = r[r.t1 > 2]
    print(f'\n[{tag}] 시험 {len(r)}개, 상반기 t>2: {len(s1)}개, 그중 하반기도 t>2: {(s1.t2 > 2).sum()}, 하반기 플러스: {(s1.h2 > 0).sum()}, 상위 3일 빼도 플러스: {((s1.h2 > 0) & (s1.trim3 > 0)).sum()}  | 하반기 t>2 전체 {(r.t2 > 2).sum()}')
    print(r[(r.t1 > 1) & (r.t2 > 1) & (r.trim3 > 0)].sort_values('t', ascending=False).head(40).round(3).to_string())


if __name__ == '__main__':
    m, P = load()
    a = timing(m, P); a.to_pickle(os.path.join(U, 'etf_timing.pkl')); show('방향', a)
    b = cross(m, P); b.to_pickle(os.path.join(U, 'etf_cross.pkl')); show('종목 고르기', b)
