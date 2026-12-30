import { Router } from 'express';

import { getPrisma } from '../../lib/prisma';
import { SIGNALS, SIGNAL_KEYS, SIGNAL_MODES, SignalKey, SignalMode } from '../../signals/definitions';
import { prismaSignalStore } from '../../signals/store';
import { asyncHandler } from '../async-handler';

export const signalsRouter = Router();

// 신호별 설정과 누적 성적, 지금 든 포지션, 최근 하루 진행 상태.
signalsRouter.get('/', asyncHandler(async (_req, res) => {
  const [ settings, stats, positions, day ] = await Promise.all([
    prismaSignalStore.getSettings(),
    prismaSignalStore.stats(),
    prismaSignalStore.activePositions(),
    getPrisma().signalDay.findFirst({ orderBy: { date: 'desc' } }),
  ]);
  res.json({
    signals: SIGNAL_KEYS.map((key) => ({ ...SIGNALS[key], ...settings[key], stats: stats.filter((s) => s.strategy === key) })),
    positions,
    day,
  });
}));

signalsRouter.get('/positions', asyncHandler(async (req, res) => {
  const { strategy } = req.query;
  res.json(await getPrisma().signalPosition.findMany({ where: typeof strategy === 'string' ? { strategy } : {}, include: { orders: true }, orderBy: { id: 'desc' }, take: 200 }));
}));

// { mode?: 'live' | 'virtual' | 'off', budgetPct?: 0~100 }. 이미 든 포지션은 끄더라도 정해진 때에 판다.
signalsRouter.put('/:key', asyncHandler(async (req, res) => {
  const key = req.params.key as SignalKey;
  const { mode, budgetPct } = req.body ?? {};
  const validMode = mode === undefined || SIGNAL_MODES.includes(mode);
  const validBudget = budgetPct === undefined || (typeof budgetPct === 'number' && budgetPct >= 0 && budgetPct <= 100);
  if (!SIGNAL_KEYS.includes(key) || !validMode || !validBudget || (mode === undefined && budgetPct === undefined)) {
    res.status(400).json({ error: 'invalid signal key, mode or budgetPct' });
    return;
  }
  const settings = await prismaSignalStore.getSettings();
  const merged = { mode: (mode as SignalMode) ?? settings[key].mode, budgetPct: budgetPct ?? settings[key].budgetPct };
  const total = SIGNAL_KEYS.reduce((sum, k) => sum + (k === key ? merged.budgetPct : settings[k].budgetPct), 0);
  if (total > 100) {
    res.status(400).json({ error: `budgetPct total ${total} exceeds 100` });
    return;
  }
  res.json(await getPrisma().signalStrategy.upsert({ where: { key }, create: { key, ...merged }, update: merged }));
}));