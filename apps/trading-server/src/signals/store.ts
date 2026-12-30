import { Prisma } from '@prisma/client';

import { DEFAULT_BUDGET_PCT, SIGNALS, SIGNAL_KEYS, SignalKey, SignalMode } from './definitions';
import { signalModel } from './model';
import { Bar } from './night-score';
import { BuyPlan, DayInfo, SignalDayRow, SignalOrderRow, SignalPositionRow, SignalStore, StrategySetting, StrategyStats } from './types';

import { getTradingConfig } from '../config/trading-config';
import { getPrisma } from '../lib/prisma';

type BarTuple = [string, number, number, number, number, number, number];
type PositionRecord = Prisma.SignalPositionGetPayload<Record<string, never>>;
type OrderRecord = Prisma.SignalOrderGetPayload<Record<string, never>>;

const ACTIVE = [ 'buying', 'holding', 'selling' ];
const asJson = (value: unknown) => (value === null || value === undefined ? Prisma.DbNull : value as Prisma.InputJsonValue);
const asNumber = (value: Prisma.Decimal | null) => (value === null ? null : Number(value));

function toPosition(row: PositionRecord): SignalPositionRow {
  return { ...row, entryPrice: asNumber(row.entryPrice), exitPrice: asNumber(row.exitPrice) } as unknown as SignalPositionRow;
}

function toOrder(row: OrderRecord): SignalOrderRow {
  return { ...row, avgPrice: asNumber(row.avgPrice) } as unknown as SignalOrderRow;
}

export const prismaSignalStore: SignalStore = {
  async getSettings() {
    const rows = await getPrisma().signalStrategy.findMany();
    return Object.fromEntries(SIGNAL_KEYS.map((key) => {
      const row = rows.find((r) => r.key === key);
      return [ key, { mode: (row?.mode as SignalMode) ?? SIGNALS[key].defaultMode, budgetPct: row?.budgetPct ?? DEFAULT_BUDGET_PCT }];
    })) as Record<SignalKey, StrategySetting>;
  },

  async isTradingEnabled() {
    return (await getTradingConfig()).autoTradingEnabled;
  },

  async getDay(date) {
    const row = await getPrisma().signalDay.findUnique({ where: { date } });
    if (!row) return null;
    return {
      ...row,
      info: (row.isBusinessDay ? row.info : null) as unknown as DayInfo | null,
      tasks: row.tasks as Record<string, string>,
      plan: row.plan as unknown as BuyPlan[] | null,
    };
  },

  async saveDay(day: SignalDayRow) {
    const data = {
      isBusinessDay: day.isBusinessDay,
      info: (day.info ?? {}) as unknown as Prisma.InputJsonValue,
      equity: day.equity,
      tasks: day.tasks,
      plan: asJson(day.plan),
      breadth: day.breadth,
    };
    await getPrisma().signalDay.upsert({ where: { date: day.date }, create: { date: day.date, ...data }, update: data });
  },

  // 점수표에 들어 있는 이력 + 그 뒤로 서버가 매일 적은 값.
  async recentBreadth(beforeDate) {
    const rows = await getPrisma().signalDay.findMany({ where: { breadth: { not: null }, date: { gt: signalModel.asOf, lt: beforeDate } }, orderBy: { date: 'asc' }, select: { date: true, breadth: true } });
    return [
      ...signalModel.breadth.filter(([ date ]) => date < beforeDate).map(([ date, value ]) => ({ date, value })),
      ...rows.map((row) => ({ date: row.date, value: row.breadth as number })),
    ];
  },

  async activePositions() {
    return (await getPrisma().signalPosition.findMany({ where: { status: { in: ACTIVE } }, orderBy: { id: 'asc' } })).map(toPosition);
  },

  async positionsOf(strategy, entryDate) {
    return (await getPrisma().signalPosition.findMany({ where: { strategy, entryDate } })).map(toPosition);
  },

  async createPosition(input) {
    return toPosition(await getPrisma().signalPosition.create({ data: { ...input, meta: asJson(input.meta) } }));
  },

  async updatePosition(id, data) {
    const { meta, ...rest } = data;
    await getPrisma().signalPosition.update({ where: { id }, data: { ...rest, ...(meta === undefined ? {} : { meta: asJson(meta) }) } });
  },

  async createOrder(input) {
    return toOrder(await getPrisma().signalOrder.create({ data: input }));
  },

  async updateOrder(id, data) {
    await getPrisma().signalOrder.update({ where: { id }, data });
  },

  async openOrders() {
    return (await getPrisma().signalOrder.findMany({ where: { status: { in: [ 'sending', 'sent' ] } }, orderBy: { id: 'asc' } })).map(toOrder);
  },

  async ordersOf(positionId) {
    return (await getPrisma().signalOrder.findMany({ where: { positionId }, orderBy: { id: 'asc' } })).map(toOrder);
  },

  async ordersOn(date) {
    return (await getPrisma().signalOrder.findMany({ where: { date }, orderBy: { id: 'asc' } })).map(toOrder);
  },

  async loadBars() {
    return (await getPrisma().signalDailyBars.findMany()).map((row) => ({
      code: row.code,
      asOf: row.asOf,
      bars: (row.bars as unknown as BarTuple[]).map(([ date, open, high, low, close, volume, amount ]) => ({ date, open, high, low, close, volume, amount })),
    }));
  },

  async saveBars(code: string, bars: Bar[]) {
    const data = {
      asOf: bars[bars.length - 1].date,
      bars: bars.map((b) => [ b.date, b.open, b.high, b.low, b.close, b.volume, b.amount ]) as unknown as Prisma.InputJsonValue,
    };
    await getPrisma().signalDailyBars.upsert({ where: { code }, create: { code, ...data }, update: data });
  },

  async stats() {
    const rows = await getPrisma().signalPosition.findMany({ where: { status: 'done' }, select: { strategy: true, mode: true, returnPct: true, pnl: true } });
    const byKey = new Map<string, StrategyStats>();
    rows.forEach((row) => {
      const id = `${row.strategy}/${row.mode}`;
      const stat = byKey.get(id) ?? { strategy: row.strategy as SignalKey, mode: row.mode as SignalMode, count: 0, wins: 0, returnSum: 0, pnl: 0 };
      stat.count += 1;
      stat.wins += (row.returnPct ?? 0) > 0 ? 1 : 0;
      stat.returnSum += row.returnPct ?? 0;
      stat.pnl += row.pnl ?? 0;
      byKey.set(id, stat);
    });
    return [ ...byKey.values() ];
  },
};