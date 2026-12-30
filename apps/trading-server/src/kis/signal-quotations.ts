import { assertKisSuccess, getKisClient } from './client';
import { COMMON_TR_ID } from './tr-id';
import {
  BusinessDayItem,
  DailyBarItem,
  KisResponse,
  KisResponseMulti,
  ListInfoItem,
  MultiPriceItem,
  NewsTitleItem,
  OverseasDailyItem,
  PaidInCapitalItem,
  PublicOfferItem,
} from './types';

// 신호 매매(signals/)용 시세·일정 조회. 전부 real 자격증명으로 보낸다 - 모의투자에서 지원하지 않는 것이 섞여 있고,
// 모의의 초당 1건 큐를 주문·체결 조회 전용으로 남겨 두기 위해서다.

const MULTI_PRICE_LIMIT = 30;

export type QuoteMarket = 'J' | 'NX'; // J: 정규장(KRX), NX: 대체거래소(NXT)

export async function fetchMultiPrice(codes: string[], market: QuoteMarket = 'J'): Promise<MultiPriceItem[]> {
  const client = await getKisClient('real');
  const chunks: string[][] = [];
  for (let i = 0; i < codes.length; i += MULTI_PRICE_LIMIT) {
    chunks.push(codes.slice(i, i + MULTI_PRICE_LIMIT));
  }

  const pages = await Promise.all(chunks.map(async (chunk) => {
    const params: Record<string, string> = {};
    chunk.forEach((code, index) => {
      params[`FID_COND_MRKT_DIV_CODE_${index + 1}`] = market;
      params[`FID_INPUT_ISCD_${index + 1}`] = code;
    });
    const res = await client.get<KisResponse<MultiPriceItem[]>>(
      'uapi/domestic-stock/v1/quotations/intstock-multprice',
      { params, headers: { tr_id: COMMON_TR_ID.multiPrice } },
    );
    assertKisSuccess(res.data);
    return res.data.output || [];
  }));
  return pages.flat().filter((row) => row.inter_shrn_iscd);
}

// 가장 최근 시황/공시 제목 40건(최신순).
export async function fetchNewsTitles() {
  const client = await getKisClient('real');
  const res = await client.get<KisResponse<NewsTitleItem[]>>(
    'uapi/domestic-stock/v1/quotations/news-title',
    {
      params: {
        FID_NEWS_OFER_ENTP_CODE: '',
        FID_COND_MRKT_CLS_CODE: '',
        FID_INPUT_ISCD: '',
        FID_TITL_CNTT: '',
        FID_INPUT_DATE_1: '',
        FID_INPUT_HOUR_1: '',
        FID_RANK_SORT_CLS_CODE: '',
        FID_INPUT_SRNO: '',
      },
      headers: { tr_id: COMMON_TR_ID.newsTitle },
    },
  );
  assertKisSuccess(res.data);
  return res.data.output || [];
}

// 일봉(수정주가, 최신순, 1회 최대 100일).
export async function fetchDailyBars(code: string, from: string, to: string) {
  const client = await getKisClient('real');
  const res = await client.get<KisResponseMulti<unknown, DailyBarItem[]>>(
    'uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice',
    {
      params: {
        FID_COND_MRKT_DIV_CODE: 'J',
        FID_INPUT_ISCD: code,
        FID_INPUT_DATE_1: from,
        FID_INPUT_DATE_2: to,
        FID_PERIOD_DIV_CODE: 'D',
        FID_ORG_ADJ_PRC: '0', // 0: 수정주가
      },
      headers: { tr_id: COMMON_TR_ID.dailyChart },
    },
  );
  assertKisSuccess(res.data);
  return (res.data.output2 || []).filter((row) => row.stck_bsop_date);
}

// 미국 ETF 일봉(최신순, 1회 100일). baseDate(YYYYMMDD)가 비면 최근부터.
export async function fetchOverseasDaily(exchange: string, symbol: string, baseDate = '') {
  const client = await getKisClient('real');
  const res = await client.get<KisResponseMulti<unknown, OverseasDailyItem[]>>(
    'uapi/overseas-price/v1/quotations/dailyprice',
    {
      params: { AUTH: '', EXCD: exchange, SYMB: symbol, GUBN: '0', BYMD: baseDate, MODP: '1' },
      headers: { tr_id: COMMON_TR_ID.overseasDaily },
    },
  );
  assertKisSuccess(res.data);
  return (res.data.output2 || []).filter((row) => row.xymd);
}

// 정규장 동시호가 예상체결가. 동시호가 시간이 아니면 마지막 값이 남아 있을 수 있다.
export async function fetchExpectedPrice(code: string) {
  const client = await getKisClient('real');
  const res = await client.get<KisResponseMulti<unknown, { antc_cnpr: string; antc_vol: string; stck_sdpr: string; }>>(
    'uapi/domestic-stock/v1/quotations/inquire-asking-price-exp-ccn',
    { params: { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code }, headers: { tr_id: COMMON_TR_ID.askingPrice } },
  );
  assertKisSuccess(res.data);
  return res.data.output2;
}

// baseDate부터 약 3주치 개장 여부.
export async function fetchBusinessDays(baseDate: string) {
  const client = await getKisClient('real');
  const res = await client.get<KisResponse<BusinessDayItem[]>>(
    'uapi/domestic-stock/v1/quotations/chk-holiday',
    { params: { BASS_DT: baseDate, CTX_AREA_NK: '', CTX_AREA_FK: '' }, headers: { tr_id: COMMON_TR_ID.businessDay } },
  );
  assertKisSuccess(res.data);
  return res.data.output || [];
}

async function fetchSchedule<T>(path: string, trId: string, from: string, to: string, extra: Record<string, string> = {}) {
  const client = await getKisClient('real');
  const res = await client.get<KisResponseMulti<T[]> & { output?: T[]; }>(
    `uapi/domestic-stock/v1/ksdinfo/${path}`,
    { params: { CTS: '', F_DT: from, T_DT: to, SHT_CD: '', ...extra }, headers: { tr_id: trId } },
  );
  assertKisSuccess(res.data);
  const rows = res.data.output1 || res.data.output || [];
  return rows as T[];
}

// 청약일 기준 기간.
export function fetchPaidInCapital(from: string, to: string) {
  return fetchSchedule<PaidInCapitalItem>('paidin-capin', COMMON_TR_ID.paidInCapital, from, to, { GB1: '1' });
}

// 상장일 기준 기간. 빈 행이 섞여 온다.
export async function fetchListInfo(from: string, to: string) {
  return (await fetchSchedule<ListInfoItem>('list-info', COMMON_TR_ID.listInfo, from, to)).filter((row) => row.sht_cd);
}

// 청약일 기준 기간.
export function fetchPublicOffers(from: string, to: string) {
  return fetchSchedule<PublicOfferItem>('pub-offer', COMMON_TR_ID.publicOffer, from, to);
}