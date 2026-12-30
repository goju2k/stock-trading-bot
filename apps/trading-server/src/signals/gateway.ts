import axios from 'axios';

import { BrokerOrder, Clock, Gateway, OrderResult, Quote } from './types';

import { KisResponse, MultiPriceItem, OrderCacheResponseOutput, fetchMultiPrice, inquireDailyOrders, placeMarketOrder, placeNxtLimitBuy } from '../kis';
import { nowHHMMSS, todayYYYYMMDD } from '../lib/date';

// 빈 값이나 글자가 섞여 오면 0 - 0은 어디서나 '값 없음'으로 걸러진다(NaN은 비교를 빠져나간다).
function toNumber(value: string) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toQuote(row: MultiPriceItem): Quote {
  return {
    code: row.inter_shrn_iscd,
    name: row.inter_kor_isnm,
    price: toNumber(row.inter2_prpr),
    open: toNumber(row.inter2_oprc),
    high: toNumber(row.inter2_hgpr),
    low: toNumber(row.inter2_lwpr),
    base: toNumber(row.inter2_sdpr),
    ask: toNumber(row.inter2_askp),
    bid: toNumber(row.inter2_bidp),
    volume: toNumber(row.acml_vol),
    amount: toNumber(row.acml_tr_pbmn),
  };
}

function toResult(res: KisResponse<OrderCacheResponseOutput>): OrderResult {
  // 성공/거부를 알 수 없는 응답은 예외로 넘긴다 - 장부가 '보내는 중'으로 두고 주문 내역에서 확인한다.
  if (!res?.rt_cd || (res.rt_cd === '0' && !res.output?.ODNO)) throw new Error('주문 응답을 해석할 수 없습니다');
  const ok = res.rt_cd === '0';
  return { ok, orderNo: ok ? res.output.ODNO : null, message: res.msg1?.trim() ?? '' };
}

// KIS는 거부를 HTTP 500 + 정상 본문으로 주기도 한다. 그때는 접수되지 않은 것이 확실하다.
async function sendOrder(send: () => Promise<KisResponse<OrderCacheResponseOutput>>) {
  try {
    return toResult(await send());
  } catch (error) {
    const body = axios.isAxiosError(error) ? error.response?.data : undefined;
    if (body?.rt_cd && body.rt_cd !== '0') return toResult(body);
    throw error;
  }
}

export const kisGateway: Gateway = {
  async quotes(codes, market = 'J') {
    return new Map((await fetchMultiPrice(codes, market)).map((row) => [ row.inter_shrn_iscd, toQuote(row) ]));
  },

  async marketOrder(side, code, qty) {
    return sendOrder(() => placeMarketOrder({ buy: side === 'buy', code, qty: String(qty), retryUnanswered: false }));
  },

  async nxtLimitBuy(code, qty, price) {
    return sendOrder(() => placeNxtLimitBuy({ code, qty, price }));
  },

  async dailyOrders(date) {
    return (await inquireDailyOrders(date)).map((row): BrokerOrder => ({
      orderNo: row.odno,
      code: row.pdno,
      side: row.sll_buy_dvsn_cd === '01' ? 'sell' : 'buy',
      qty: toNumber(row.ord_qty),
      filledQty: toNumber(row.tot_ccld_qty),
      avgPrice: toNumber(row.avg_prvs),
      dead: row.cncl_yn === 'Y' || toNumber(row.rjct_qty) > 0,
    }));
  },
};

export const kstClock: Clock = { now: () => ({ date: todayYYYYMMDD(), time: nowHHMMSS() }) };