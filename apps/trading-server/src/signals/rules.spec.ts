import { appendToday } from './bars';
import { findRightsAfterSubscription, findRightsListings, isBuybackDisclosure, isEveningDrop, isStrongIpoDay, marketHours, netLegs, shiftTime, subscriptionEnd } from './rules';
import { Quote } from './types';

import { ListInfoItem, PaidInCapitalItem } from '../kis/types';

const capital = (sub: string, qty: string, kind = '01') => ({ sht_cd: '000001', isin_name: '가나', stk_kind: kind, sub_term: sub, issue_stk_qty: qty }) as PaidInCapitalItem;
const listing = (type: string, qty: string) => ({ sht_cd: '000001', isin_name: '가나', list_dt: '20270303', issue_type: type, stk_kind: '보통', issue_stk_qty: qty }) as ListInfoItem;

describe('신호 규칙', () => {
  it('자사주 취득 공시만 고른다', () => {
    expect(isBuybackDisclosure('코스닥 공시', '가나(주) 자기주식취득 결정')).toBe(true);
    expect(isBuybackDisclosure('거래소 공시', '가나(주) 자기주식 취득 신탁계약 체결 결정')).toBe(true);
    expect(isBuybackDisclosure('거래소 공시', '[정정]가나(주) 자기주식취득 결정')).toBe(false);
    expect(isBuybackDisclosure('거래소 공시', '가나(주) 자기주식취득 신탁계약 해지 결정')).toBe(false);
    expect(isBuybackDisclosure('뉴스사', '가나 자기주식취득 결정')).toBe(false);
  });

  it('주주배정 유상증자의 상장일만 찾는다', () => {
    const rights = [ capital('2027/02/10 ~ 2027/02/11', '1000') ];
    expect(findRightsListings('20270303', [ listing('유상증자', '980') ], rights)).toHaveLength(1);
    expect(findRightsListings('20270303', [ listing('유상증자', '100') ], rights)).toHaveLength(0);
    expect(findRightsListings('20270303', [ listing('무상증자', '1000') ], rights)).toHaveLength(0);
    expect(findRightsListings('20270304', [ listing('유상증자', '1000') ], rights)).toHaveLength(0);
  });

  it('청약 마감이 휴일이어도 다음 거래일 하루에만 잡힌다', () => {
    expect(subscriptionEnd('2027/02/26 ~ 2027/02/27')).toBe('20270227');
    const rights = [ capital('2027/02/26 ~ 2027/02/27', '1000') ]; // 토요일 마감, 3/1 휴장
    expect(findRightsAfterSubscription('20270226', '20270225', rights)).toHaveLength(0);
    expect(findRightsAfterSubscription('20270302', '20270226', rights)).toHaveLength(1);
    expect(findRightsAfterSubscription('20270303', '20270302', rights)).toHaveLength(0);
  });

  it('공모주·저녁 급락 조건', () => {
    expect(isStrongIpoDay({ open: 1000, high: 1300, close: 1200 })).toBe(true);
    expect(isStrongIpoDay({ open: 1000, high: 1200, close: 1200 })).toBe(false); // 상한가에 잠김
    expect(isStrongIpoDay({ open: 1000, high: 1200, close: 1050 })).toBe(false);
    expect(isEveningDrop(10000, 9200, 5e9)).toBe(true);
    expect(isEveningDrop(10000, 9400, 5e9)).toBe(false);
    expect(isEveningDrop(10000, 9200, 1e9)).toBe(false);
  });

  it('장 시간', () => {
    expect(marketHours('20270104', '20261230')).toEqual({ open: '100000', close: '153000', lateOpen: true });
    expect(marketHours('20271118', '20271117')).toEqual({ open: '100000', close: '163000', lateOpen: true });
    expect(marketHours('20270303', '20270302').lateOpen).toBe(false);
    expect(shiftTime('090000', -50)).toBe('085910');
  });

  it('같은 종목을 사고파는 수량은 상계한다', () => {
    const legs = netLegs([{ id: 1, code: 'A', qty: 10 }, { id: 2, code: 'B', qty: 5 }], [{ id: 3, code: 'A', qty: 4 }]);
    expect(legs.sells).toEqual([{ id: 1, code: 'A', qty: 10, transferQty: 4, orderQty: 6 }, { id: 2, code: 'B', qty: 5, transferQty: 0, orderQty: 5 }]);
    expect(legs.buys).toEqual([{ id: 3, code: 'A', qty: 4, transferQty: 4, orderQty: 0 }]);
  });

  it('권리락이 있으면 과거 가격을 오늘 기준가에 맞춘다', () => {
    const past = [{ date: '20270302', open: 990, high: 1010, low: 980, close: 1000, volume: 100, amount: 1e5 }];
    const quote = { open: 510, high: 520, low: 500, price: 515, base: 500, volume: 10, amount: 5000 } as Quote;
    const bars = appendToday(past, quote, '20270303');
    expect(bars?.[0]).toMatchObject({ close: 500, open: 495, volume: 200, amount: 1e5 });
    expect(bars?.[1]).toMatchObject({ date: '20270303', close: 515 });
    expect(appendToday(past, { ...quote, volume: 0 }, '20270303')).toBeNull();
  });
});