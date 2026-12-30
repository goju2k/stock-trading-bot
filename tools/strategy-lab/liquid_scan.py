"""거래대금 상위 200종목 장중 전략 탐색. 상반기에서 고르고 하반기에서 확인한다.
결정 시각 t까지의 정보로 특징을 만들고 다음 분 시가에 사서 exit 시각에 판다(비용 0.23% 차감).
통계는 날 단위(하루 평균 수익)로 낸다 - 같은 날 종목들은 같이 움직여서 종목 수로 세면 과신한다.
사용: python liquid_scan.py
"""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from universe import U  # noqa: E402

COST = 0.23
SPLIT = '20260701'


def load():
    z = np.load(os.path.join(U, 'liquid.npz'))
    return pd.read_pickle(os.path.join(U, 'liquid_meta.pkl')), {k: z[k] for k in z.files}


def feats(m, P, t):
    """t분(포함)까지의 특징."""
    C, O, H, L, V = P['C'], P['O'], P['H'], P['L'], P['V']
    pc = m.prev_close.values
    c = C[:, t]
    o0 = m.open.values
    hi, lo = np.nanmax(H[:, :t + 1], 1), np.nanmin(L[:, :t + 1], 1)
    f = pd.DataFrame({'gap': o0 / pc - 1, 'from_open': c / o0 - 1, 'from_prev': c / pc - 1,
                      'dist_high': c / hi - 1, 'dist_low': c / lo - 1,
                      'pos': (c - lo) / np.where(hi > lo, hi - lo, np.nan), 'range': hi / lo - 1})
    for n in (5, 15, 30, 60):
        if t >= n:
            f[f'ret_{n}m'] = c / C[:, t - n] - 1
    f['relvol'] = V[:, :t + 1].sum(1) / m.vol20.values
    f['vol5_share'] = V[:, t - 4:t + 1].sum(1) / np.maximum(V[:, :t + 1].sum(1), 1)
    f['vs_high20'] = c / m.high20.values - 1
    for k in ('prev_ret', 'ret5d', 'ret20d', 'amt_rank'):
        f[k] = m[k].values
    f['mkt'] = f.from_prev.groupby(m.date.values).transform('mean')  # 200종목 평균 = 장 분위기
    f['rel'] = f.from_prev - f.mkt
    return f


def exits(m, P, t):
    p0 = P['O'][:, t + 1]
    out = {}
    for n in (30, 60, 120):
        if t + 1 + n < 380:
            out[f'+{n}m'] = P['O'][:, t + 1 + n]
    out['종가'] = P['cl']
    out['익일시가'] = m.next_open.values
    return {k: (v / p0 - 1) * 100 for k, v in out.items()}


def main():
    m, P = load()
    h1 = (m.date < SPLIT).values
    base, rows = [], []
    for t in (5, 15, 30, 60, 120, 180, 240, 300, 350):
        F, X = feats(m, P, t), exits(m, P, t)
        hhmm = f'{9 + t // 60:02d}:{t % 60:02d}'
        for xn, r in X.items():
            dm = pd.Series(r).groupby(m.date.values).mean()
            base.append((hhmm, xn, dm[dm.index < SPLIT].mean(), dm[dm.index >= SPLIT].mean()))
            for fn in F:
                # 분위는 그날 안에서 매긴다(실제로 그 시각에 순위를 낼 수 있다). mkt는 날 전체 값이라 전체 분위.
                if fn == 'mkt':
                    q = np.floor(F[fn].rank(pct=True) * 9.999)
                else:
                    q = np.floor(F[fn].groupby(m.date.values).rank(pct=True) * 9.999)
                for k in (0, 9):
                    s = (q == k).values & np.isfinite(r)
                    d = pd.Series(r[s]).groupby(m.date.values[s]).mean() - COST
                    a, b = d[d.index < SPLIT], d[d.index >= SPLIT]
                    if len(a) < 5 or len(b) < 5:
                        continue
                    mo = d.groupby(d.index.str[:6]).mean()
                    rows.append((hhmm, xn, fn, k, len(d), a.mean(), a.mean() / a.std() * len(a) ** .5, b.mean(),
                                 b.mean() / b.std() * len(b) ** .5, (d > 0).mean(), f'{(mo > 0).sum()}/{len(mo)}'))
    pd.set_option('display.width', 200)
    print('== 조건 없이 사고팔기(비용 전, 상/하반기)')
    print(pd.DataFrame(base, columns=['t', 'exit', 'h1', 'h2']).pivot(index='t', columns='exit', values=['h1', 'h2']).round(2).to_string())
    r = pd.DataFrame(rows, columns=['t', 'exit', 'feat', 'dec', 'days', 'h1', 't1', 'h2', 't2', 'dayWin', '+월'])
    r.to_pickle(os.path.join(U, 'liquid_scan.pkl'))
    print(f'\n시험 {len(r)}개. 상반기 t>2: {(r.t1 > 2).sum()}개, 그중 하반기도 t>2: {((r.t1 > 2) & (r.t2 > 2)).sum()}, 하반기 플러스: {((r.t1 > 2) & (r.h2 > 0)).sum()}')
    print(f'반대 방향 비교: 하반기 t>2 전체 {(r.t2 > 2).sum()}개')
    print(r[r.t1 > 1.5].sort_values('t1', ascending=False).head(40).round(2).to_string())


if __name__ == '__main__':
    main()
