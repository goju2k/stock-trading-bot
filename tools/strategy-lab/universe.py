"""1년치 포착 재구성.

1) select: daily.csv에서 장중 고가가 전일 종가 대비 +MIN_HIGH% 이상인 종목·날짜를 골라 minute_list.csv로.
2) build:  받은 분봉(data-universe/minute/*.csv)으로 종목·날짜마다 '09:10~12:00 사이 처음 +X%를 넘은 분'을
           포착으로 만들고, 그 시점 특징(봇 순위표 행에 해당하는 값 + 직전 흐름)과 결과를 계산해 uevents.pkl로.

봇 조건 재현(trading_config, target-filter.ts, volume-rank 파라미터):
  가격 2,500~500,000, 누적거래량 >= 100,000, 전일대비 7.5% 이상 17% 미만, 거래증가율(누적/전일거래량) > 100%.
  거래증가율 상위 30위 안이었는지와 '먼저 순위에 보였으면 오늘 제외'(passedCodes)는 전 종목 분봉이 없어
  그대로 재현할 수 없다 - 대신 상승률 경로 특징(early_* : 포착 전에 이미 +X%를 넘었던 시각)으로 근사한다.
결과는 포착 분의 '다음' 분봉부터, 특징은 포착 분 '이전' 분봉까지만 쓴다(events.py와 같은 규칙).
"""
import glob
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
U = os.path.join(HERE, 'data-universe')
MIN_HIGH = 7.5
BAD_DATES = ('20261228',)  # 장중에 받은 날. 10시 개장일(20260102, 20261119)은 분봉 분석에서 따로 뺀다
LATE_OPEN = ('20260102', '20261119')


def load_daily():
    d = pd.read_csv(os.path.join(U, 'daily.csv'), header=None, dtype={0: str, 1: str},
                    names=['code', 'date', 'mkt', 'name', 'open', 'high', 'low', 'close', 'vol', 'amt'])
    d = d[d.date.notna() & (d.date != '')].copy()
    for c in ['open', 'high', 'low', 'close', 'vol', 'amt']:
        d[c] = pd.to_numeric(d[c], errors='coerce')
    # 분봉이 수정주가라 일봉도 수정주가를 쓴다(원주가로 두면 증자·분할 종목의 등락률이 전부 틀린다).
    # raw_close = 그날 실제로 보이던 가격(가격 조건용).
    a = pd.read_csv(os.path.join(U, 'daily_adj.csv'), header=None, dtype={0: str, 1: str},
                    names=['code', 'date', 'mkt', 'name', 'open', 'high', 'low', 'close', 'vol', 'amt'])
    a = a[a.date.notna() & (a.date != '')]
    raw = d[['code', 'date', 'close', 'amt']].rename(columns={'close': 'raw_close'})
    d = a.drop(columns='amt').merge(raw, on=['code', 'date'])
    for c in ['open', 'high', 'low', 'close', 'vol']:
        d[c] = pd.to_numeric(d[c], errors='coerce')
    d = d[~d.date.isin(BAD_DATES)]
    d = d.sort_values(['code', 'date'])
    g = d.groupby('code')
    d['prev_close'] = g.close.shift(1)
    d['prev_vol'] = g.vol.shift(1)
    d['prev_ret'] = (d.prev_close / g.close.shift(2) - 1) * 100
    d['vol20'] = g.vol.transform(lambda s: s.shift(1).rolling(20, min_periods=5).mean())
    d['ret5d'] = (d.prev_close / g.close.shift(6) - 1) * 100
    d['ret20d'] = (d.prev_close / g.close.shift(21) - 1) * 100
    d['high20'] = g.high.transform(lambda s: s.shift(1).rolling(20, min_periods=5).max())
    d['hi_pct'] = (d.high / d.prev_close - 1) * 100
    d['day_ret'] = (d.close / d.prev_close - 1) * 100
    d = d[(d.vol > 0) & d.prev_close.notna()]
    return d


def select():
    d = load_daily()
    s = d[(d.date >= '20260102') & (d.hi_pct >= MIN_HIGH) & (d.prev_close >= 2000) & (d.prev_close <= 500000)]
    s[['code', 'date']].to_csv(os.path.join(U, 'minute_list.csv'), index=False)
    per_day = s.groupby('date').size()
    print(f'종목·날짜 {len(s)}건, 거래일 {len(per_day)}, 하루 평균 {per_day.mean():.0f} (최소 {per_day.min()}, 최대 {per_day.max()})')


def first_hit(hi, lo, up, dn):
    for h, l in zip(hi, lo):
        u, dd = h >= up, l <= dn
        if u and dd:
            return 0.5
        if u:
            return 1.0
        if dd:
            return 0.0
    return np.nan


def build(threshold=7.5):
    daily = load_daily().set_index(['code', 'date'])
    files = glob.glob(os.path.join(U, 'minute', '*.csv'))
    bars = pd.concat([pd.read_csv(f, header=None, dtype={0: str, 1: str, 2: str},
                                  names=['code', 'date', 'time', 'open', 'high', 'low', 'close', 'volume']) for f in files])
    bars = bars[bars.time.notna()].drop_duplicates(['code', 'date', 'time'])
    bars = bars[bars.time <= '152000'].sort_values(['code', 'date', 'time'])
    out = []
    for (code, date), b in bars.groupby(['code', 'date']):
        if (code, date) not in daily.index:
            continue
        dy = daily.loc[(code, date)]
        pc, pv = dy.prev_close, dy.prev_vol
        b = b.reset_index(drop=True)
        hm = b.time.str[:4].astype(int).values
        cumv = b.volume.cumsum().values
        hi, lo, cl, op = b.high.values, b.low.values, b.close.values, b.open.values
        up_close = (cl / pc - 1) * 100
        # 포착: 09:10~11:59 봉 종가가 처음 threshold 이상(17% 미만)이고 봇 조건을 만족한 분.
        # 순위표는 체결가 기준이라 봉 종가를 그 분의 '현재가'로 본다. 진입은 그 다음 분 시가.
        ok = (hm >= 910) & (hm < 1200) & (up_close >= threshold) & (up_close < 17) & (cumv >= 100000) \
            & (cl >= 2500) & (cl <= 500000) & (cumv > pv)
        if not ok.any():
            continue
        i = int(np.argmax(ok))
        if i + 2 >= len(b):
            continue
        p0 = op[i + 1]  # 다음 분 시가에 시장가 매수했다고 본다
        f = dict(code=code, date=date, mkt=dy.mkt, name=dy['name'], hhmm=int(hm[i]), p0=p0, prev_close=pc)
        f['upPct'] = up_close[i]
        f['entry_up'] = (p0 / pc - 1) * 100
        f['vol_inrt'] = cumv[i] / pv * 100 if pv else np.nan
        f['vol_vs20'] = cumv[i] / dy.vol20 if dy.vol20 else np.nan
        f['tr_pbmn'] = (b.close.values[:i + 1] * b.volume.values[:i + 1]).sum() / 1e8
        f['gap'] = (op[0] / pc - 1) * 100
        f['from_open'] = (cl[i] / op[0] - 1) * 100
        f['pre_high_pct'] = (hi[:i + 1].max() / pc - 1) * 100
        f['dist_high'] = (cl[i] / hi[:i + 1].max() - 1) * 100
        for n in (1, 5, 15, 30):
            ref = cl[i - n] if i >= n else op[0]
            f[f'ret_{n}m'] = (cl[i] / ref - 1) * 100
        f['vol5_share'] = b.volume.values[max(0, i - 4):i + 1].sum() / max(cumv[i], 1)
        f['range5'] = ((hi[max(0, i - 4):i + 1] - lo[max(0, i - 4):i + 1]) / cl[max(0, i - 4):i + 1] * 100).mean()
        f['upper_wick5'] = ((hi[max(0, i - 4):i + 1] - np.maximum(op, cl)[max(0, i - 4):i + 1]) / cl[max(0, i - 4):i + 1] * 100).mean()
        # 포착 전 상승률 경로 - 봇의 passedCodes(먼저 순위에 보였으면 제외) 근사용
        for x in (3, 5):
            m = up_close[:i] >= x
            f[f'early_{x}'] = int(hm[int(np.argmax(m))]) if m.any() else np.nan
        f['min_since_5'] = ((hm[i] // 100 * 60 + hm[i] % 100) - (f['early_5'] // 100 * 60 + f['early_5'] % 100)) if not np.isnan(f['early_5']) else 0
        # 일봉 문맥
        for k in ('prev_ret', 'ret5d', 'ret20d'):
            f[k] = dy[k]
        f['vs_high20'] = (pc / dy.high20 - 1) * 100 if dy.high20 else np.nan
        f['prev_vol_vs20'] = pv / dy.vol20 if dy.vol20 else np.nan
        f['day_ret'] = dy.day_ret
        f['day_close_vs_p0'] = (dy.close / p0 - 1) * 100
        # 결과 (진입 분 = i+1의 시가에 샀으니 i+1 봉부터)
        j = i + 1
        H, L, C, T = hi[j:], lo[j:], cl[j:], hm[j:]
        noon = T < 1200
        f['fwd_noon'] = (C[noon][-1] / p0 - 1) * 100 if noon.any() else np.nan
        for m in (5, 15, 30, 60):
            f[f'fwd_{m}'] = (C[min(m, len(C)) - 1] / p0 - 1) * 100
        f['mfe_60'] = (H[:60].max() / p0 - 1) * 100
        f['mae_60'] = (L[:60].min() / p0 - 1) * 100
        f['s53'] = first_hit(H, L, p0 * 1.05, p0 * 0.97)
        f['s32'] = first_hit(H, L, p0 * 1.03, p0 * 0.98)
        # 간단 청산 시뮬(분봉, 보수적: 같은 봉에서 손절선 먼저): TP 1.5/SL 4, TP 3/SL 3, TP 5/SL 5, 12시 청산
        for tp, sl in ((1.5, 4), (3, 3), (5, 5)):
            r = None
            for h_, l_, t_ in zip(H, L, T):
                if t_ >= 1200:
                    break
                if l_ <= p0 * (1 - sl / 100):
                    r = -sl - 0.1
                    break
                if h_ >= p0 * (1 + tp / 100):
                    r = tp
                    break
            f[f'x_{tp}_{sl}'] = r if r is not None else f['fwd_noon']
        out.append(f)
    df = pd.DataFrame(out)
    df.to_pickle(os.path.join(U, f'uevents_{threshold}.pkl'))
    print(f'포착 {len(df)}건 (임계 {threshold}%), 거래일 {df.date.nunique()}')
    return df


if __name__ == '__main__':
    if sys.argv[1] == 'select':
        select()
    elif sys.argv[1] == 'build':
        build(float(sys.argv[2]) if len(sys.argv) > 2 else 7.5)
