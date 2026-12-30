/* eslint-disable max-classes-per-file */
import { SIGNAL_KEYS, SignalKey } from './definitions';
import { SignalData } from './engine';
import { Bar } from './night-score';
import { BrokerOrder, Clock, Gateway, Notifier, OrderResult, OrderSide, Quote, SignalDayRow, SignalOrderRow, SignalPositionRow, SignalStore, StrategySetting } from './types';

import { nowHHMMSS, todayYYYYMMDD } from '../lib/date';

// 테스트 전용 - DB와 증권사를 메모리로 흉내 낸다. 시각은 jest 가짜 시계를 따른다.
export class MemoryStore implements SignalStore {

  settings = Object.fromEntries(SIGNAL_KEYS.map((key) => [ key, { mode: 'live', budgetPct: 14 }])) as Record<SignalKey, StrategySetting>;

  days = new Map<string, SignalDayRow>();

  positions: SignalPositionRow[] = [];

  orders: SignalOrderRow[] = [];

  bars = new Map<string, Bar[]>();

  breadth: { date: string; value: number; }[] = [];

  getSettings = async () => this.settings;

  isTradingEnabled = async () => true;

  getDay = async (date: string) => structuredClone(this.days.get(date) ?? null);

  async saveDay(day: SignalDayRow) {
    this.days.set(day.date, structuredClone(day));
  }

  recentBreadth = async () => this.breadth;

  activePositions = async () => structuredClone(this.positions.filter((p) => [ 'buying', 'holding', 'selling' ].includes(p.status)));

  positionsOf = async (strategy: SignalKey, entryDate: string) => structuredClone(
    this.positions.filter((p) => p.strategy === strategy && p.entryDate === entryDate),
  );

  async createPosition(input: Omit<SignalPositionRow, 'id'>) {
    const row = { ...input, id: this.positions.length + 1 };
    this.positions.push(row);
    return structuredClone(row);
  }

  async updatePosition(id: number, data: Partial<SignalPositionRow>) {
    Object.assign(this.positions[id - 1], data);
  }

  async createOrder(input: Omit<SignalOrderRow, 'id' | 'createdAt'>) {
    const row = { ...input, id: this.orders.length + 1, createdAt: new Date() };
    this.orders.push(row);
    return structuredClone(row);
  }

  async updateOrder(id: number, data: Partial<SignalOrderRow>) {
    Object.assign(this.orders[id - 1], data);
  }

  openOrders = async () => structuredClone(this.orders.filter((o) => [ 'sending', 'sent' ].includes(o.status)));

  ordersOf = async (positionId: number) => structuredClone(this.orders.filter((o) => o.positionId === positionId));

  ordersOn = async (date: string) => structuredClone(this.orders.filter((o) => o.date === date));

  loadBars = async () => [ ...this.bars ].map(([ code, bars ]) => ({ code, asOf: bars[bars.length - 1].date, bars }));

  async saveBars(code: string, bars: Bar[]) {
    this.bars.set(code, bars);
  }

  stats = async () => [];

}

export const testClock: Clock = { now: () => ({ date: todayYYYYMMDD(), time: nowHHMMSS() }) };

export interface FakeStock {
  name?: string;
  base: number;
  open: number;
  close: number;
  high?: number; // 없으면 시가와 현재가 중 높은 값
  volume?: number;
  priceAt?: (time: string) => number; // 장중 가격, 없으면 시가에서 종가까지 직선
  nxt?: number;
}

// 시장가는 장중이면 바로, 동시호가면 시가/종가에 체결된다.
export class FakeBroker implements Gateway {

  stocks = new Map<string, FakeStock>();

  accepted: (BrokerOrder & { date: string; time: string; })[] = [];

  holdings = new Map<string, number>();

  rejectAuctions = false;

  private priceOf(stock: FakeStock) {
    const time = nowHHMMSS();
    if (time < '090000') return 0;
    if (time >= '153000') return stock.close;
    if (stock.priceAt) return stock.priceAt(time);
    const minutes = (Number(time.slice(0, 2)) - 9) * 60 + Number(time.slice(2, 4));
    return Math.round(stock.open + (stock.close - stock.open) * (Math.min(minutes, 378) / 378));
  }

  async quotes(codes: string[], market: 'J' | 'NX' = 'J') {
    const quotes = codes.flatMap((code): [string, Quote][] => {
      const stock = this.stocks.get(code);
      if (!stock || (market === 'NX' && stock.nxt === undefined)) return [];
      const price = market === 'NX' ? stock.nxt as number : this.priceOf(stock);
      const volume = nowHHMMSS() < '090000' ? 0 : stock.volume ?? 1e6;
      return [[ code, {
        code,
        name: stock.name ?? code,
        price,
        open: volume ? stock.open : 0,
        high: stock.high ?? Math.max(stock.open, price),
        low: Math.min(stock.open, price),
        base: stock.base,
        ask: price,
        bid: price,
        volume,
        amount: volume * price,
      }]];
    });
    return new Map(quotes);
  }

  async marketOrder(side: OrderSide, code: string, qty: number): Promise<OrderResult> {
    const time = nowHHMMSS();
    const inAuction = time < '090000' || time >= '152000';
    if (time >= '153000' || (inAuction && this.rejectAuctions)) return { ok: false, orderNo: null, message: '장 시간이 아닙니다' };
    if (side === 'sell' && qty > (this.holdings.get(code) ?? 0)) return { ok: false, orderNo: null, message: '주문가능수량 초과' };
    const order = { orderNo: String(this.accepted.length + 1).padStart(10, '0'), code, side, qty, filledQty: 0, avgPrice: 0, dead: false, date: todayYYYYMMDD(), time };
    this.accepted.push(order);
    if (!inAuction) this.fill(order, this.priceOf(this.stocks.get(code) as FakeStock));
    return { ok: true, orderNo: order.orderNo, message: '' };
  }

  async nxtLimitBuy(code: string, qty: number, price: number): Promise<OrderResult> {
    const order = { orderNo: String(this.accepted.length + 1), code, side: 'buy' as const, qty, filledQty: 0, avgPrice: 0, dead: false, date: todayYYYYMMDD(), time: nowHHMMSS() };
    this.accepted.push(order);
    this.fill(order, price);
    return { ok: true, orderNo: order.orderNo, message: '' };
  }

  async dailyOrders(date: string) {
    this.runAuctions(date);
    return this.accepted.filter((o) => o.date === date).map((o) => ({ ...o }));
  }

  private runAuctions(date: string) {
    const now = nowHHMMSS();
    this.accepted.filter((o) => o.date === date && o.filledQty === 0).forEach((o) => {
      const stock = this.stocks.get(o.code) as FakeStock;
      const past = date < todayYYYYMMDD();
      if (o.time < '090000' && (past || now >= '090000')) this.fill(o, stock.open);
      if (o.time >= '152000' && (past || now >= '153000')) this.fill(o, stock.close);
    });
  }

  private fill(order: BrokerOrder, price: number) {
    Object.assign(order, { filledQty: order.qty, avgPrice: price });
    this.holdings.set(order.code, (this.holdings.get(order.code) ?? 0) + (order.side === 'buy' ? order.qty : -order.qty));
  }

}

export class RecordingNotifier implements Notifier {

  log: string[] = [];

  problems: string[] = [];

  reports: string[] = [];

  async bought(p: SignalPositionRow) {
    this.log.push(`buy ${p.strategy} ${p.code} ${p.qty}@${p.entryPrice}`);
  }

  async sold(p: SignalPositionRow) {
    this.log.push(`sell ${p.strategy} ${p.code} ${p.exitQty}@${p.exitPrice}`);
  }

  async problem(message: string) {
    this.problems.push(message);
  }

  async report(message: string) {
    this.reports.push(message);
  }

}

export function emptyData(tradingDays: Awaited<ReturnType<SignalData['tradingDays']>>): SignalData {
  return {
    tradingDays: async () => tradingDays,
    equity: async () => 10_000_000,
    refreshBars: async () => {},
    kosdaqHistory: async () => {
      throw new Error('자료 없음');
    },
    spyHistory: async () => [],
    expectedPrice: async () => ({ price: 0, volume: 0 }),
    news: async () => [],
    paidInCapital: async () => [],
    listInfo: async () => [],
    publicOffers: async () => [],
  };
}