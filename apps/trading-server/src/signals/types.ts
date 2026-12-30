import { SignalKey, SignalMode } from './definitions';
import { IndexOpenModel } from './index-open';
import { Bar } from './night-score';
import { MarketHours } from './rules';

export type OrderSide = 'buy' | 'sell';
export type OrderKind = 'live' | 'virtual' | 'transfer';
export type OrderPhase = 'open' | 'intraday' | 'close' | 'evening';
export type OrderStatus = 'sending' | 'sent' | 'filled' | 'rejected' | 'expired';
export type PositionStatus = 'buying' | 'holding' | 'selling' | 'done' | 'missed';

export interface SignalOrderRow {
  id: number;
  positionId: number;
  side: OrderSide;
  kind: OrderKind;
  date: string;
  phase: OrderPhase;
  code: string;
  qty: number;
  orderNo: string | null;
  status: OrderStatus;
  filledQty: number;
  avgPrice: number | null;
  message: string | null;
  createdAt: Date;
}

export interface SignalPositionRow {
  id: number;
  strategy: SignalKey;
  mode: SignalMode;
  code: string;
  name: string;
  status: PositionStatus;
  entryDate: string;
  dueDate: string;
  dueAt: 'open' | 'close';
  stopPct: number | null;
  plannedQty: number;
  qty: number;
  entryPrice: number | null;
  exitQty: number;
  exitPrice: number | null;
  exitReason: string | null;
  returnPct: number | null;
  pnl: number | null;
  meta: Record<string, unknown> | null;
  closedAt: Date | null;
}

export interface BuyPlan {
  strategy: SignalKey;
  code: string;
  name: string;
  refPrice: number;
  avgAmount20: number | null; // 있으면 주문 금액을 하루 거래대금의 일부로 제한한다
  dueDate: string;
  dueAt: 'open' | 'close';
  stopPct?: number;
  meta?: Record<string, unknown>;
}

export interface DayInfo {
  hours: MarketHours;
  prevDay: string;
  prevPrevDay: string;
  // 오늘 이후 거래일(오늘 제외, 가까운 순서). 약 3주치.
  nextDays: string[];
  nextLateOpen: boolean;
  indexOpen?: IndexOpenModel;
}

export interface SignalDayRow {
  date: string;
  isBusinessDay: boolean;
  info: DayInfo | null;
  equity: number | null;
  tasks: Record<string, string>;
  plan: BuyPlan[] | null;
  breadth: number | null;
}

export interface StrategySetting {
  mode: SignalMode;
  budgetPct: number;
}

export interface StrategyStats {
  strategy: SignalKey;
  mode: SignalMode;
  count: number;
  wins: number;
  returnSum: number;
  pnl: number;
}

export interface SignalStore {
  getSettings(): Promise<Record<SignalKey, StrategySetting>>;
  isTradingEnabled(): Promise<boolean>;
  getDay(date: string): Promise<SignalDayRow | null>;
  saveDay(day: SignalDayRow): Promise<void>;
  recentBreadth(beforeDate: string): Promise<{ date: string; value: number; }[]>;
  activePositions(): Promise<SignalPositionRow[]>;
  positionsOf(strategy: SignalKey, entryDate: string): Promise<SignalPositionRow[]>;
  createPosition(input: Omit<SignalPositionRow, 'id'>): Promise<SignalPositionRow>;
  updatePosition(id: number, data: Partial<SignalPositionRow>): Promise<void>;
  createOrder(input: Omit<SignalOrderRow, 'id' | 'createdAt'>): Promise<SignalOrderRow>;
  updateOrder(id: number, data: Partial<SignalOrderRow>): Promise<void>;
  openOrders(): Promise<SignalOrderRow[]>; // sending, sent
  ordersOf(positionId: number): Promise<SignalOrderRow[]>;
  ordersOn(date: string): Promise<SignalOrderRow[]>;
  loadBars(): Promise<{ code: string; asOf: string; bars: Bar[]; }[]>;
  saveBars(code: string, bars: Bar[]): Promise<void>;
  stats(): Promise<StrategyStats[]>;
}

export interface Quote {
  code: string;
  name: string;
  price: number;
  open: number;
  high: number;
  low: number;
  base: number; // 기준가(권리락 등이 반영된 전일 종가)
  ask: number;
  bid: number;
  volume: number;
  amount: number;
}

export interface BrokerOrder {
  orderNo: string;
  code: string;
  side: OrderSide;
  qty: number;
  filledQty: number;
  avgPrice: number;
  dead: boolean; // 거부되었거나 취소돼 더 체결되지 않는다
}

export interface OrderResult {
  ok: boolean;
  orderNo: string | null;
  message: string;
}

// 증권사(KIS) 쪽 전부. 테스트에서는 가짜로 바꿔 끼운다.
export interface Gateway {
  quotes(codes: string[], market?: 'J' | 'NX'): Promise<Map<string, Quote>>;
  marketOrder(side: OrderSide, code: string, qty: number): Promise<OrderResult>;
  nxtLimitBuy(code: string, qty: number, price: number): Promise<OrderResult>;
  dailyOrders(date: string): Promise<BrokerOrder[]>;
}

export interface Clock {
  now(): { date: string; time: string; }; // KST YYYYMMDD, HHMMSS
}

export interface Notifier {
  bought(position: SignalPositionRow): Promise<void>;
  sold(position: SignalPositionRow): Promise<void>;
  problem(message: string): Promise<void>;
  report(message: string): Promise<void>;
}