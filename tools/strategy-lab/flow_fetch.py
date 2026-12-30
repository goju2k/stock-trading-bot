"""종목별 일별 수급(투자자)·프로그램·공매도 수집 -> data-universe/flow_{inv,prg,sht}.csv. 종목 단위로 이어받기(flow_done.txt).
사용: KIS_RATE=16 python flow_fetch.py 20251201 20261224
"""
import csv, os, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from kis_fetch import OUT, Kis
from universe import load_daily

INV = ['frgn_ntby_qty', 'orgn_ntby_qty', 'prsn_ntby_qty', 'scrt_ntby_qty', 'ivtr_ntby_qty', 'pe_fund_ntby_vol', 'fund_ntby_qty', 'insu_ntby_qty', 'etc_corp_ntby_vol',
       'frgn_ntby_tr_pbmn', 'orgn_ntby_tr_pbmn', 'prsn_ntby_tr_pbmn', 'ivtr_ntby_tr_pbmn', 'pe_fund_ntby_tr_pbmn', 'fund_ntby_tr_pbmn', 'frgn_shnu_vol', 'frgn_seln_vol', 'acml_vol']
PRG = ['whol_smtn_ntby_qty', 'whol_smtn_ntby_tr_pbmn', 'whol_smtn_shnu_vol', 'whol_smtn_seln_vol', 'acml_vol']
SHT = ['ssts_cntg_qty', 'ssts_vol_rlim', 'ssts_tr_pbmn', 'avrg_prc', 'acml_vol']
B = '/uapi/domestic-stock/v1/quotations/'


def pages(kis, path, tr, base, frm, to, out, rng=False):
    end, rows = to, {}
    for _ in range(70):
        q = dict(base, **({'FID_INPUT_DATE_1': frm, 'FID_INPUT_DATE_2': end} if rng else {'FID_INPUT_DATE_1': end}))
        j = kis.get(B + path, tr, q)
        p = [r for r in (j.get(out) or []) if r.get('stck_bsop_date')]
        new = [r for r in p if r['stck_bsop_date'] not in rows]
        for r in new:
            rows[r['stck_bsop_date']] = r
        if not new:
            break
        e = min(r['stck_bsop_date'] for r in p)
        if e <= frm:
            break
        end = (datetime.strptime(e, '%Y%m%d') - timedelta(days=1)).strftime('%Y%m%d')
    return {d: r for d, r in rows.items() if d >= frm}


def main(frm, to):
    kis = Kis()
    d = load_daily()
    a = d.groupby('code').amt.median()
    codes = list(a[a >= 2e8].sort_values(ascending=False).index)
    dp = os.path.join(OUT, 'flow_done.txt')
    done = set(open(dp).read().split()) if os.path.exists(dp) else set()
    todo = [c for c in codes if c not in done]
    print(f'[flow] 대상 {len(todo)} (받은 {len(done)})', flush=True)
    fs = {k: open(os.path.join(OUT, f'flow_{k}.csv'), 'a', newline='') for k in ('inv', 'prg', 'sht')}
    df, lk, t0, n = open(dp, 'a'), threading.Lock(), time.time(), [0]

    def one(c):
        b = {'FID_COND_MRKT_DIV_CODE': 'J', 'FID_INPUT_ISCD': c}
        try:
            r = {'inv': (pages(kis, 'investor-trade-by-stock-daily', 'FHPTJ04160001', dict(b, FID_ORG_ADJ_PRC='', FID_ETC_CLS_CODE='1'), frm, to, 'output2'), INV),
                 'prg': (pages(kis, 'program-trade-by-stock-daily', 'FHPPG04650201', b, frm, to, 'output'), PRG),
                 'sht': (pages(kis, 'daily-short-sale', 'FHPST04830000', b, frm, to, 'output2', True), SHT)}
        except Exception as e:  # noqa: BLE001 - 실패한 종목은 완료로 적지 않아 다음에 다시 받는다
            print('[flow] 실패', c, str(e)[:100], flush=True)
            return
        with lk:
            for k, (rows, cols) in r.items():
                csv.writer(fs[k]).writerows([c, dt] + [rows[dt].get(x, '') for x in cols] for dt in sorted(rows))
                fs[k].flush()
            df.write(c + '\n'); df.flush()
            n[0] += 1
            if n[0] % 100 == 0:
                el = time.time() - t0
                print(f'[flow] {n[0]}/{len(todo)} {el / 60:.1f}분, 남은 예상 {el / n[0] * (len(todo) - n[0]) / 60:.0f}분', flush=True)
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(one, todo))
    print('[flow] 완료', flush=True)


if __name__ == '__main__':
    main(*sys.argv[1:3])
