import { AxiosRequestConfig } from 'axios';

import { assertKisSuccess, getKisClient } from './client';
import { getKisEnvConfig } from './env';
import { TR_ID, balancePath } from './tr-id';
import {
  DailyOrderItem,
  InquireBalanceItem,
  InquireBalanceSummary,
  KisResponse,
  KisResponseMulti,
  OrderCacheResponseOutput,
} from './types';

// KIS 공식 예제(inquire_balance.py) 기준 1회 호출당 최대 건수: 실전 50건 / 모의 20건 - 이후는
// 연속조회(tr_cont 헤더 + CTX_AREA_FK100/NK100)로 넘겨받아야 한다. 안 따라가면 이 캡을 넘는
// 계좌는 뒤 페이지 종목이 BalancePoller/PositionWatcher/forceSell 전부에서 통째로 안 보인다
// (2026-08-04 사고: VI모멘텀 매수가 하루종일 쌓이며 모의계좌 동시 보유종목이 20건을 넘어서자
// 뒤로 밀린 포지션들이 "매수는 됐는데 잔고엔 안 보임" 상태로 방치, 15:25 강제청산도 못 잡음).
const MAX_BALANCE_PAGES = 10;

export async function inquireBalance() {
  const { env, cano } = getKisEnvConfig();
  const client = await getKisClient();

  let holdings: InquireBalanceItem[] = [];
  let summary: InquireBalanceSummary | undefined;
  let fk100 = '';
  let nk100 = '';
  let trCont = '';

  for (let page = 0; page < MAX_BALANCE_PAGES; page += 1) {
    // NOTE: 실전(inquire-balance-rlz-pl)과 모의(inquire-balance)의 요청 파라미터 형태가
    // 동일하다고 가정한다. 모의 계좌로 최초 실행할 때 KIS 응답을 확인해 필드 차이가 있으면 보정할 것.
    // eslint-disable-next-line no-await-in-loop
    const res = await client.get<KisResponseMulti<InquireBalanceItem[], InquireBalanceSummary[]>>(
      `uapi/domestic-stock/v1/${balancePath(env)}`,
      {
        params: {
          CANO: cano,
          ACNT_PRDT_CD: '01',
          AFHR_FLPR_YN: 'N',
          OFL_YN: '',
          INQR_DVSN: '01',
          UNPR_DVSN: '01',
          FUND_STTL_ICLD_YN: 'N',
          FNCG_AMT_AUTO_RDPT_YN: 'N',
          PRCS_DVSN: '01',
          CTX_AREA_FK100: fk100,
          CTX_AREA_NK100: nk100,
          COST_ICLD_YN: 'Y',
        },
        headers: { tr_id: TR_ID.balance(env), tr_cont: trCont },
      },
    );

    // rt_cd 확인 없이 output1을 바로 읽으면 레이트리밋 등으로 실패한 응답이 "보유종목 0개"로
    // 오인된다 - 2026-08-03 사고(보유 중인 종목들이 한 틱에 전부 "매도됨"으로 오판됨) 원인.
    assertKisSuccess(res.data);

    holdings = holdings.concat(res.data.output1 || []);
    if (!summary) {
      summary = res.data.output2?.[0];
    }

    fk100 = res.data.ctx_area_fk100?.trim() ?? '';
    nk100 = res.data.ctx_area_nk100?.trim() ?? '';
    const respTrCont = res.headers.tr_cont;

    // 다음 페이지 존재 신호(M/F, KIS 공식 예제 기준) + continuation key가 실제로 있을 때만 계속.
    // key가 비어있는데 tr_cont만 M/F인 이상 응답에 대비한 안전장치.
    if ((respTrCont !== 'M' && respTrCont !== 'F') || (!fk100 && !nk100)) {
      break;
    }
    trCont = 'N';
  }

  return { holdings, summary };
}

export interface PlaceOrderInput {
  buy: boolean;
  code: string; // PDNO
  qty: string; // ORD_QTY
  // 응답을 못 받았을 때 같은 주문을 다시 보낼지. 급등주 매도는 두 번 나가도 보유수량을 넘으면 거부되고, 잔고를 다시
  // 읽어 판단하므로 안전하다. 매수와 신호 매매(주문 내역으로 확인)는 다시 보내지 않는다.
  retryUnanswered?: boolean;
}

export async function placeMarketOrder({ buy, code, qty, retryUnanswered = !buy }: PlaceOrderInput) {
  const { env, cano } = getKisEnvConfig();
  const client = await getKisClient();

  const res = await client.post<KisResponse<OrderCacheResponseOutput>>(
    'uapi/domestic-stock/v1/trading/order-cash',
    {
      CANO: cano,
      ACNT_PRDT_CD: '01',
      PDNO: code,
      ORD_DVSN: '01', // 01: 시장가
      ORD_QTY: qty,
      ORD_UNPR: '0',
      ALGO_NO: '',
    },
    { headers: { tr_id: buy ? TR_ID.buy(env) : TR_ID.sell(env) }, retryUnanswered } as AxiosRequestConfig,
  );

  return res.data;
}

// 대체거래소(NXT) 지정가 매수. 20:00까지 열리는 애프터마켓용(signals/ '저녁 급락') - 이 시간대엔 시장가가 없다.
export async function placeNxtLimitBuy({ code, qty, price }: { code: string; qty: number; price: number; }) {
  const { env, cano } = getKisEnvConfig();
  const client = await getKisClient();

  const res = await client.post<KisResponse<OrderCacheResponseOutput>>(
    'uapi/domestic-stock/v1/trading/order-cash',
    {
      CANO: cano,
      ACNT_PRDT_CD: '01',
      PDNO: code,
      ORD_DVSN: '00', // 00: 지정가
      ORD_QTY: String(qty),
      ORD_UNPR: String(price),
      EXCG_ID_DVSN_CD: 'NXT',
    },
    { headers: { tr_id: TR_ID.buyOnExchange(env) } },
  );

  return res.data;
}

// 그날(YYYYMMDD) 넣은 주문 전부와 체결 수량·체결평균가. 잔고는 같은 종목을 여러 신호가 샀을 때 합쳐져 나오므로
// 신호 매매는 잔고가 아니라 이 주문별 체결을 기준으로 삼는다.
const MAX_ORDER_PAGES = 20;

export async function inquireDailyOrders(date: string): Promise<DailyOrderItem[]> {
  const { env, cano } = getKisEnvConfig();
  const client = await getKisClient();

  let orders: DailyOrderItem[] = [];
  let fk100 = '';
  let nk100 = '';
  let trCont = '';

  for (let page = 0; page < MAX_ORDER_PAGES; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await client.get<KisResponseMulti<DailyOrderItem[], unknown>>(
      'uapi/domestic-stock/v1/trading/inquire-daily-ccld',
      {
        params: {
          CANO: cano,
          ACNT_PRDT_CD: '01',
          INQR_STRT_DT: date,
          INQR_END_DT: date,
          SLL_BUY_DVSN_CD: '00',
          INQR_DVSN: '00',
          PDNO: '',
          CCLD_DVSN: '00',
          ORD_GNO_BRNO: '',
          ODNO: '',
          INQR_DVSN_3: '00',
          INQR_DVSN_1: '',
          EXCG_ID_DVSN_CD: env === 'real' ? 'ALL' : 'KRX',
          CTX_AREA_FK100: fk100,
          CTX_AREA_NK100: nk100,
        },
        headers: { tr_id: TR_ID.dailyOrders(env), tr_cont: trCont },
      },
    );
    assertKisSuccess(res.data);
    orders = orders.concat(res.data.output1 || []);

    fk100 = res.data.ctx_area_fk100?.trim() ?? '';
    nk100 = res.data.ctx_area_nk100?.trim() ?? '';
    const respTrCont = res.headers.tr_cont;
    if ((respTrCont !== 'M' && respTrCont !== 'F') || (!fk100 && !nk100)) return orders;
    trCont = 'N';
  }

  // 뒤 페이지를 못 읽은 채로 돌려주면 "체결 안 됨"으로 오판한다 - 실패로 드러낸다.
  throw new Error(`inquireDailyOrders: ${MAX_ORDER_PAGES}페이지를 넘음`);
}