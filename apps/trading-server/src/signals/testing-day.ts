/* eslint-disable no-await-in-loop, @typescript-eslint/no-non-null-assertion -- 테스트 전용. 가짜 시계를 1초씩 순서대로 돌린다 */
import { SignalEngine } from './engine';
import { SignalLedger } from './ledger';
import { signalModel } from './model';
import { Bar } from './night-score';
import { FakeBroker, MemoryStore, RecordingNotifier, emptyData, testClock } from './testing';
import { SignalPositionRow } from './types';

import { ListInfoItem, NewsTitleItem, PaidInCapitalItem, PublicOfferItem } from '../kis/types';

// 신호 7종이 모두 걸리는 하루(2027-03-03 수요일).
export const TODAY = '20270303';
export const NEXT_DAYS = [ '20270304', '20270305', '20270308', '20270309', '20270310', '20270311', '20270312' ];
export const RIGHTS_LISTED = '900001';
export const RIGHTS_ENDED = '900002';
export const BUYBACK = '900003';
export const IPO = '900004';
export const EVENING = '900005';
export const at = (date: string, time: string) => new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T${time}+09:00`);

// TODAY 전 70거래일(주말만 뺀 달력).
export const pastDates: string[] = [];
for (let day = at(TODAY, '12:00:00').getTime() - 86_400_000; pastDates.length < 70; day -= 86_400_000) {
  const date = new Date(day);
  if (date.getUTCDay() % 6 !== 0) pastDates.unshift(date.toISOString().slice(0, 10).replace(/-/g, ''));
}

export function makeBars(seed: number, amount: number, from = 10_000): Bar[] {
  let close = from;
  return pastDates.map((date, i) => {
    const open = close * (1 + Math.sin(seed * 7 + i) * 0.01);
    close = open * (1 + Math.cos(seed * 3 + i * 1.7) * 0.02);
    return { date, open, high: Math.max(open, close) * 1.01, low: Math.min(open, close) * 0.99, close, volume: amount / close, amount };
  });
}

export function setup() {
  const store = new MemoryStore();
  const broker = new FakeBroker();
  const notifier = new RecordingNotifier();
  const add = (code: string, bars: Bar[], move: number, extra = {}) => {
    const base = Math.round(bars[bars.length - 1].close);
    store.bars.set(code, bars);
    broker.stocks.set(code, { base, open: Math.round(base * (1 + move / 200)), close: Math.round(base * (1 + move / 100)), ...extra });
  };
  [ '005930', ...signalModel.universe.map(([ code ]) => code).filter((code) => code !== '005930').slice(0, 60) ]
    .forEach((code, i) => add(code, makeBars(i, 5e10), Math.sin(i) * 4));
  add(RIGHTS_LISTED, makeBars(101, 2e9), 3);
  add(RIGHTS_ENDED, makeBars(102, 2e9), 2);
  add(BUYBACK, makeBars(103, 2e9), 5);
  add(EVENING, makeBars(104, 5e10), 1);
  (broker.stocks.get(EVENING) as { nxt?: number; }).nxt = Math.round(broker.stocks.get(EVENING)!.close * 0.9);
  broker.stocks.set(IPO, { name: '새내기', base: 20_000, open: 30_000, close: 36_000, high: 39_000 });
  broker.stocks.set('233740', { base: 10_000, open: 10_100, close: 10_300 });
  broker.stocks.set('251340', { base: 3000, open: 2990, close: 2950 });
  store.breadth = Array.from({ length: 249 }, (_, i) => ({ date: `h${i}`, value: Math.sin(i) }));

  const data = {
    ...emptyData({ isBusinessDay: true, prevDay: pastDates[69], prevPrevDay: pastDates[68], nextDays: NEXT_DAYS }),
    listInfo: async () => [ { sht_cd: RIGHTS_LISTED, isin_name: '상장', list_dt: TODAY, issue_type: '유상증자', stk_kind: '보통', issue_stk_qty: '100' } as ListInfoItem ],
    paidInCapital: async () => [
      { sht_cd: RIGHTS_LISTED, isin_name: '상장', stk_kind: '01', sub_term: '2027/02/10 ~ 2027/02/11', issue_stk_qty: '100' },
      { sht_cd: RIGHTS_ENDED, isin_name: '청약', stk_kind: '01', sub_term: '2027/03/01 ~ 2027/03/02', issue_stk_qty: '100' },
    ] as PaidInCapitalItem[],
    publicOffers: async () => [{ sht_cd: IPO, isin_name: '새내기' }, { sht_cd: '900009', isin_name: '하나스팩1호' }] as PublicOfferItem[],
    news: async () => (testClock.now().time >= '100020' ? [ { cntt_usiq_srno: '1', data_dt: TODAY, data_tm: '100015', dorg: '코스닥 공시', hts_pbnt_titl_cntt: '(주)자사 자기주식취득 결정', iscd1: BUYBACK } as NewsTitleItem ] : []),
    kosdaqHistory: async () => makeBars(7, 1e11).concat(),
    refreshBars: async (lastDay: string) => {
      if (lastDay !== TODAY) return;
      const quotes = await broker.quotes([ ...store.bars.keys() ]);
      store.bars.forEach((bars, code) => {
        const { price, open, high, low, volume, amount } = quotes.get(code)!;
        if (bars[bars.length - 1].date !== TODAY) store.bars.set(code, [ ...bars, { date: TODAY, open, high, low, close: price, volume, amount: Math.max(amount, 5e9) }]);
      });
    },
  };
  const makeEngine = () => new SignalEngine(signalModel, store, broker, data, notifier, testClock, new SignalLedger(store, broker, notifier, testClock));
  return { store, broker, notifier, data, makeEngine };
}

export async function run(engine: SignalEngine, from: string, to: string, date = TODAY) {
  const end = at(date, to).getTime();
  for (let now = at(date, from).getTime(); now < end; now += 1000) {
    jest.setSystemTime(now);
    const second = now / 1000;
    await engine.tick();
    await engine.tickSlow();
    if (second % 3 === 0) await engine.watchDisclosures();
    if (second % 5 === 0) await engine.watchStops();
    if (second % 15 === 0) await engine.settle();
  }
}

// 어제 산 포지션.
export async function hold(env: ReturnType<typeof setup>, input: Partial<SignalPositionRow> & { code: string; }, qty = 10) {
  const position = await env.store.createPosition({
    strategy: 'night',
    mode: 'live',
    name: input.code,
    status: 'holding',
    entryDate: pastDates[69],
    dueDate: TODAY,
    dueAt: 'open',
    stopPct: null,
    plannedQty: qty,
    qty,
    entryPrice: 10_000,
    exitQty: 0,
    exitPrice: null,
    exitReason: null,
    returnPct: null,
    pnl: null,
    meta: null,
    closedAt: null,
    ...input,
  });
  await env.store.createOrder({ positionId: position.id, side: 'buy', kind: 'live', date: pastDates[69], phase: 'close', code: input.code, qty, orderNo: 'old', status: 'filled', filledQty: qty, avgPrice: 10_000, message: null });
  if (position.mode === 'live') env.broker.holdings.set(input.code, (env.broker.holdings.get(input.code) ?? 0) + qty);
  return position.id;
}