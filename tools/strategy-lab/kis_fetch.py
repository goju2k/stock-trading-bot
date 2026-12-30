"""과거 시세 일괄 수집(일회성 연구용). 서버를 거치지 않고 KIS 실전 시세 API를 직접 부른다.

자격증명: 앱키/시크릿은 trading-server 컨테이너 설정(docker inspect)에서, 토큰은 DB kis_tokens(real)에서
읽는다. 값은 메모리에서만 쓰고 출력/저장하지 않는다. 토큰이 만료됐으면 새로 받아 kis_tokens에 써 둔다
(서버가 다시 뜨면 그대로 이어 쓴다).

사용:
  python kis_fetch.py daily  FROM TO            # 전 종목 일봉 -> data-universe/daily.csv (종목 단위로 이어받기)
  python kis_fetch.py minute LIST.csv           # code,date 목록의 정규장 분봉 -> data-universe/minute/ (이어받기)
  환경변수 KIS_RATE(초당 호출, 기본 12 - 서버를 내렸으면 16), MINUTE_UNTIL(분봉 마지막 시각, 기본 153000)
  python kis_fetch.py index  FROM TO            # 코스피/코스닥 지수 일봉 -> data-universe/index_daily.csv

호출 간격은 RATE_PER_SEC(실전 한도 초당 18건 아래). EGW00201(초당 한도)은 쉬었다 재시도한다.
"""
import csv
import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'data-universe')
HOST = 'https://openapi.koreainvestment.com:9443'
RATE_PER_SEC = int(os.environ.get('KIS_RATE', '12'))
_last = [0.0]
_rate_lock = threading.Lock()
_token_lock = threading.Lock()


def psql(sql):
    r = subprocess.run(['docker', 'exec', '-i', 'my_postgres', 'psql', '-U', 'goju2k', '-d', 'stock_trading', '-At', '-c', sql],
                       capture_output=True, text=True, check=True)
    return r.stdout.strip()


def load_secrets():
    r = subprocess.run(['docker', 'inspect', 'trading-server', '--format', '{{json .Config.Env}}'], capture_output=True, text=True, check=True)
    env = dict(e.split('=', 1) for e in json.loads(r.stdout))
    return env['KIS_REAL_APP_KEY'], env['KIS_REAL_APP_SECRET']


class Kis:
    def __init__(self):
        self.key, self.secret = load_secrets()
        self.token = None
        self.exp = None
        self.ensure_token()

    def ensure_token(self):
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        if self.token and self.exp - now > timedelta(minutes=10):
            return
        row = psql("select \"accessToken\" || '|' || to_char(\"expiresAt\", 'YYYY-MM-DD HH24:MI:SS') from kis_tokens where env='real'")
        if row:
            tok, exp = row.split('|')
            exp = datetime.strptime(exp, '%Y-%m-%d %H:%M:%S')
            if exp - now > timedelta(minutes=10):
                self.token, self.exp = tok, exp
                return
        body = json.dumps({'grant_type': 'client_credentials', 'appkey': self.key, 'appsecret': self.secret}).encode()
        req = urllib.request.Request(HOST + '/oauth2/tokenP', data=body, headers={'content-type': 'application/json'})
        with urllib.request.urlopen(req, timeout=20) as res:
            j = json.loads(res.read())
        self.token = j['access_token']
        self.exp = now + timedelta(seconds=int(j['expires_in'])) - timedelta(minutes=5)
        psql(f"insert into kis_tokens(env, \"accessToken\", \"expiresAt\", \"updatedAt\") values ('real', '{self.token}', '{self.exp:%Y-%m-%d %H:%M:%S}', now()) "
             f"on conflict (env) do update set \"accessToken\"=excluded.\"accessToken\", \"expiresAt\"=excluded.\"expiresAt\", \"updatedAt\"=now()")
        print('[token] 새 실전 토큰 발급, kis_tokens 갱신', flush=True)

    def get(self, path, tr_id, params, tries=6):
        for i in range(tries):
            with _token_lock:
                self.ensure_token()
            with _rate_lock:
                wait = 1 / RATE_PER_SEC - (time.time() - _last[0])
                if wait > 0:
                    time.sleep(wait)
                _last[0] = time.time()
            url = HOST + path + '?' + urllib.parse.urlencode(params)
            req = urllib.request.Request(url, headers={
                'content-type': 'application/json; charset=utf-8', 'authorization': f'Bearer {self.token}',
                'appkey': self.key, 'appsecret': self.secret, 'tr_id': tr_id, 'custtype': 'P'})
            try:
                with urllib.request.urlopen(req, timeout=20) as res:
                    j = json.loads(res.read())
            except Exception as e:  # noqa: BLE001 - 네트워크/HTTP 오류는 쉬고 재시도
                msg = getattr(e, 'code', '') or type(e).__name__
                time.sleep(1 + i)
                if i == tries - 1:
                    raise RuntimeError(f'{tr_id} {params.get("FID_INPUT_ISCD")} 실패: {msg}') from None
                continue
            if j.get('rt_cd') == '0':
                return j
            if j.get('msg_cd') in ('EGW00201', 'EGW00215'):
                time.sleep(0.5 * (i + 1))
                continue
            if j.get('msg_cd') == 'EGW00123':
                self.token = None
                psql("update kis_tokens set \"expiresAt\" = now() - interval '1 day' where env='real'")
                continue
            raise RuntimeError(f'{tr_id} {params.get("FID_INPUT_ISCD")} 거절: {j.get("msg_cd")} {j.get("msg1")}')
        raise RuntimeError(f'{tr_id} 재시도 초과')


def universe():
    """종목 마스터에서 일반 주식(그룹 ST)·해외상장(FS)·DR만. ETF/ETN/리츠/수익증권 제외."""
    out = []
    for f, tail, mkt in (('kospi', 228, 'K'), ('kosdaq', 222, 'Q')):
        with open(os.path.join(OUT, 'master', f + '_code.mst'), 'rb') as fh:
            for raw in fh:
                line = raw.decode('cp949', errors='replace').rstrip('\r\n')
                grp = line[len(line) - tail:][0:2]
                etf = grp.endswith('E') and not line.startswith('Q')  # 이름이 길면 앞 글자가 이름 끝과 겹친다. Q = ETN
                if etf if os.environ.get('UNIVERSE') == 'etf' else grp in (' S', ' F', ' D'):
                    out.append((line[0:9].strip(), line[21:len(line) - tail].strip(), mkt))
    return out


def daily(frm, to):
    kis = Kis()
    adj = os.environ.get('DAILY_ADJ') == '1'  # 분봉은 수정주가라, 분봉과 함께 쓸 일봉은 수정주가여야 한다
    path = os.path.join(OUT, 'daily_etf.csv' if os.environ.get('UNIVERSE') == 'etf' else 'daily_adj.csv' if adj else 'daily.csv')
    done = set()
    if os.path.exists(path):
        with open(path, encoding='utf-8') as fh:
            done = {r[0] for r in csv.reader(fh)}
    codes = [u for u in universe() if u[0] not in done]
    print(f'[daily] 대상 {len(codes)}종목 (이미 받은 {len(done)})', flush=True)
    t0 = time.time()
    with open(path, 'a', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh)
        for n, (code, name, mkt) in enumerate(codes, 1):
            end = to
            rows = {}
            for _ in range(6):
                try:
                    j = kis.get('/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice', 'FHKST03010100', {
                        'FID_COND_MRKT_DIV_CODE': 'J', 'FID_INPUT_ISCD': code, 'FID_INPUT_DATE_1': frm,
                        'FID_INPUT_DATE_2': end, 'FID_PERIOD_DIV_CODE': 'D', 'FID_ORG_ADJ_PRC': '0' if adj else '1'})
                except RuntimeError as e:
                    print('[daily]', e, flush=True)
                    break
                page = [r for r in (j.get('output2') or []) if r.get('stck_bsop_date')]
                for r in page:
                    rows[r['stck_bsop_date']] = r
                if len(page) < 100:
                    break
                earliest = min(r['stck_bsop_date'] for r in page)
                if earliest <= frm:
                    break
                end = (datetime.strptime(earliest, '%Y%m%d') - timedelta(days=1)).strftime('%Y%m%d')
            if not rows:
                w.writerow([code, '', mkt, name, '', '', '', '', '', ''])  # 받은 것으로 표시(거래 없음/상장 전)
            for d in sorted(rows):
                r = rows[d]
                w.writerow([code, d, mkt, name, r['stck_oprc'], r['stck_hgpr'], r['stck_lwpr'], r['stck_clpr'], r['acml_vol'], r['acml_tr_pbmn']])
            if n % 100 == 0:
                fh.flush()
                el = time.time() - t0
                print(f'[daily] {n}/{len(codes)} {el / 60:.1f}분 경과, 남은 예상 {el / n * (len(codes) - n) / 60:.1f}분', flush=True)
    print('[daily] 완료', flush=True)


def fetch_day_bars(kis, code, date):
    bars = {}
    until = os.environ.get('MINUTE_UNTIL', '153000')
    cursor = until  # 받을 마지막 분(이 시각부터 거꾸로)
    for _ in range(8):
        try:
            j = kis.get('/uapi/domestic-stock/v1/quotations/inquire-time-dailychartprice', 'FHKST03010230', {
                'FID_COND_MRKT_DIV_CODE': 'J', 'FID_INPUT_ISCD': code, 'FID_INPUT_HOUR_1': cursor,
                'FID_INPUT_DATE_1': date, 'FID_PW_DATA_INCU_YN': 'Y', 'FID_FAKE_TICK_INCU_YN': ''})
        except RuntimeError as e:
            print('[minute]', e, flush=True)
            return None  # 실패 - 기록하지 않아서 다음 실행 때 다시 받는다
        rows = j.get('output2') or []
        same = [r for r in rows if r.get('stck_bsop_date') == date and '090000' <= r.get('stck_cntg_hour', '') <= until]
        for r in same:
            bars[r['stck_cntg_hour']] = r
        if not same or any(r.get('stck_bsop_date', date) < date for r in rows):
            break
        earliest = min(r['stck_cntg_hour'] for r in same)
        if earliest <= '090000':
            break
        mins = int(earliest[:2]) * 60 + int(earliest[2:4]) - 1
        nxt = f'{mins // 60:02d}{mins % 60:02d}00'
        if nxt >= cursor:
            break
        cursor = nxt
    return bars


def minute(list_path, workers=6):
    kis = Kis()
    d = os.path.join(OUT, os.environ.get('MINUTE_DIR', 'minute'))
    os.makedirs(d, exist_ok=True)
    with open(list_path, encoding='utf-8') as fh:
        items = [(r[0], r[1]) for r in csv.reader(fh) if r and r[0] != 'code']
    have = set()
    for f in os.listdir(d):
        if f.endswith('.csv'):
            with open(os.path.join(d, f), encoding='utf-8') as fh:
                have |= {(r[0], r[1]) for r in csv.reader(fh)}
    todo = [it for it in items if it not in have]
    print(f'[minute] 대상 {len(todo)} (이미 받은 {len(items) - len(todo)}), 동시 {workers}, 초당 {RATE_PER_SEC}', flush=True)
    t0 = time.time()
    out_path = os.path.join(d, f'bars_{datetime.now():%Y%m%d_%H%M%S}.csv')
    wlock = threading.Lock()
    done = [0]
    with open(out_path, 'a', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh)

        def job(it):
            code, date = it
            bars = fetch_day_bars(kis, code, date)
            if bars is None:
                return
            with wlock:
                if not bars:
                    w.writerow([code, date, '', '', '', '', '', ''])  # 받은 것으로 표시(거래 없음)
                for t in sorted(bars):
                    r = bars[t]
                    w.writerow([code, date, t, r['stck_oprc'], r['stck_hgpr'], r['stck_lwpr'], r['stck_prpr'], r['cntg_vol']])
                done[0] += 1
                if done[0] % 200 == 0:
                    fh.flush()
                    el = time.time() - t0
                    print(f'[minute] {done[0]}/{len(todo)} {el / 60:.1f}분 경과, 남은 예상 {el / done[0] * (len(todo) - done[0]) / 60:.1f}분', flush=True)

        with ThreadPoolExecutor(workers) as ex:
            list(ex.map(job, todo))
    print('[minute] 완료', out_path, flush=True)


def index(frm, to):
    kis = Kis()
    with open(os.path.join(OUT, 'index_daily.csv'), 'w', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh)
        for iscd, nm in (('0001', 'KOSPI'), ('1001', 'KOSDAQ')):
            end, rows = to, {}
            for _ in range(6):
                j = kis.get('/uapi/domestic-stock/v1/quotations/inquire-daily-indexchartprice', 'FHKUP03500100', {
                    'FID_COND_MRKT_DIV_CODE': 'U', 'FID_INPUT_ISCD': iscd, 'FID_INPUT_DATE_1': frm,
                    'FID_INPUT_DATE_2': end, 'FID_PERIOD_DIV_CODE': 'D'})
                page = [r for r in (j.get('output2') or []) if r.get('stck_bsop_date')]
                for r in page:
                    rows[r['stck_bsop_date']] = r
                if len(page) < 50:
                    break
                earliest = min(r['stck_bsop_date'] for r in page)
                if earliest <= frm:
                    break
                end = (datetime.strptime(earliest, '%Y%m%d') - timedelta(days=1)).strftime('%Y%m%d')
            for dd in sorted(rows):
                r = rows[dd]
                w.writerow([nm, dd, r.get('bstp_nmix_oprc'), r.get('bstp_nmix_hgpr'), r.get('bstp_nmix_lwpr'), r.get('bstp_nmix_prpr'), r.get('acml_vol')])
            print(f'[index] {nm} {len(rows)}일', flush=True)


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'daily':
        daily(sys.argv[2], sys.argv[3])
    elif cmd == 'minute':
        minute(sys.argv[2])
    elif cmd == 'index':
        index(sys.argv[2], sys.argv[3])
