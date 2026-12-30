import { ListInfoItem, PaidInCapitalItem } from '../kis/types';

// ---- 자사주 매입 공시 (tools/strategy-lab/buyback.py pick()) ----
const DISCLOSURE_SOURCE = /거래소 공시|코스닥 공시/;
const BUYBACK_TITLE = /자기주식 ?취득 ?결정|자기주식 ?취득 ?신탁계약 ?체결/;
const BUYBACK_EXCLUDE = /정정|해지|자회사/;

export function isBuybackDisclosure(source: string, title: string) {
  return DISCLOSURE_SOURCE.test(source) && BUYBACK_TITLE.test(title) && !BUYBACK_EXCLUDE.test(title);
}

// ---- 주주배정 유상증자 일정 (tools/strategy-lab/rights2.py, rights3.py) ----
const DATE_8 = /^20\d{6}$/;

export function digitsDate(value: string) {
  const digits = (value ?? '').replace(/\D/g, '');
  return DATE_8.test(digits) ? digits : null;
}

// '2026/12/21 ~ 2026/12/22' -> '20261222'
export function subscriptionEnd(term: string) {
  return digitsDate((term ?? '').split('~').pop() ?? '');
}

export function daysBetween(from: string, to: string) {
  const utc = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

export interface StockRef {
  code: string;
  name: string;
}

// 오늘 새 주식이 상장되는 종목. 유상증자 일정의 상장일은 상장 뒤에야 채워지는 일이 많아(2026-12-29 확인) 며칠 앞서
// 나오는 상장정보에서 찾고, 청약이 끝난 지 3~60일 된 증자와 수량이 맞는 것만 남긴다(제3자배정 등 제외).
export function findRightsListings(today: string, listInfo: ListInfoItem[], capital: PaidInCapitalItem[]): StockRef[] {
  const found = new Map<string, StockRef>();
  listInfo.filter((row) => row.list_dt === today && row.issue_type === '유상증자' && row.stk_kind === '보통').forEach((row) => {
    const matched = capital.some((item) => {
      const end = subscriptionEnd(item.sub_term);
      if (item.sht_cd !== row.sht_cd || item.stk_kind !== '01' || !end) return false;
      const days = daysBetween(end, today);
      const ratio = Number(row.issue_stk_qty) / Number(item.issue_stk_qty);
      return days >= 3 && days <= 60 && ratio > 0.5 && ratio < 1.2;
    });
    if (matched) found.set(row.sht_cd, { code: row.sht_cd, name: row.isin_name });
  });
  return [ ...found.values() ];
}

// 청약 마감 다음 거래일이 오늘인 종목. 마감일이 휴일이면 그다음 거래일을 마감일로 본다.
export function findRightsAfterSubscription(prevDay: string, prevPrevDay: string, capital: PaidInCapitalItem[]): StockRef[] {
  const found = new Map<string, StockRef>();
  capital.forEach((item) => {
    const end = subscriptionEnd(item.sub_term);
    if (item.stk_kind === '01' && end && end > prevPrevDay && end <= prevDay) found.set(item.sht_cd, { code: item.sht_cd, name: item.isin_name });
  });
  return [ ...found.values() ];
}

// ---- 공모주 첫날 강세 (tools/strategy-lab/ipo2.py) ----
export const isSpac = (name: string) => /스팩|기업인수목적/.test(name);

export function isStrongIpoDay({ open, high, close }: { open: number; high: number; close: number; }) {
  return open > 0 && close / open - 1 > 0.1 && close < high * 0.999;
}

// ---- 저녁 급락 (tools/strategy-lab/nx_eve_check.py) ----
export function isEveningDrop(krxClose: number, nxtPrice: number, avgAmount20: number) {
  const gap = nxtPrice / krxClose - 1;
  return krxClose >= 1000 && avgAmount20 >= 3e9 && gap < -0.07 && gap > -0.31;
}

// ---- 장 시간 ----
// 수능일은 10:00~16:30, 새해 첫 거래일은 10:00~15:30. 수능일은 해마다 발표를 보고 추가한다.
const CSAT_DAYS = [ '20261119', '20271118' ];

export interface MarketHours {
  open: string; // HHMMSS
  close: string;
  lateOpen: boolean;
}

export function marketHours(date: string, prevTradingDay: string): MarketHours {
  if (CSAT_DAYS.includes(date)) return { open: '100000', close: '163000', lateOpen: true };
  if (prevTradingDay.slice(0, 4) !== date.slice(0, 4)) return { open: '100000', close: '153000', lateOpen: true };
  return { open: '090000', close: '153000', lateOpen: false };
}

export function shiftTime(hhmmss: string, seconds: number) {
  const total = Number(hhmmss.slice(0, 2)) * 3600 + Number(hhmmss.slice(2, 4)) * 60 + Number(hhmmss.slice(4, 6)) + seconds;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(total / 3600))}${pad(Math.floor((total % 3600) / 60))}${pad(total % 60)}`;
}

// ---- 같은 동시호가에서 한 신호는 팔고 다른 신호는 사는 종목 ----
export interface Leg {
  id: number; // 포지션 id
  code: string;
  qty: number;
}

export interface NettedLeg extends Leg {
  transferQty: number; // 주문 없이 신호끼리 넘기는 수량
  orderQty: number; // 실제로 주문할 수량
}

// 같은 계좌가 같은 종목을 동시에 사고파는 주문을 내지 않도록, 겹치는 수량은 장부에서만 옮긴다.
export function netLegs(sells: Leg[], buys: Leg[]) {
  const toNetted = (leg: Leg): NettedLeg => ({ ...leg, transferQty: 0, orderQty: leg.qty });
  const nettedSells = sells.map(toNetted);
  const nettedBuys = buys.map(toNetted);
  nettedSells.forEach((sell) => {
    nettedBuys.filter((buy) => buy.code === sell.code).forEach((buy) => {
      const qty = Math.min(sell.orderQty, buy.orderQty);
      /* eslint-disable no-param-reassign */
      sell.orderQty -= qty;
      sell.transferQty += qty;
      buy.orderQty -= qty;
      buy.transferQty += qty;
      /* eslint-enable no-param-reassign */
    });
  });
  return { sells: nettedSells, buys: nettedBuys };
}