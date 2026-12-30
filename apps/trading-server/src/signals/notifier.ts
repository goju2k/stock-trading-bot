import { TradeEventType } from '@prisma/client';

import { SIGNALS } from './definitions';
import { Notifier, SignalPositionRow } from './types';

import { todayDateOnly } from '../lib/date';
import { getPrisma } from '../lib/prisma';
import { DISCORD_COLOR, sendDiscordMessage } from '../notify/discord';
import { logTradeEvent } from '../trading/log-trade-event';

const won = (value: number | null) => `${Math.round(value ?? 0).toLocaleString('ko-KR')}원`;
const label = (position: SignalPositionRow) => `${SIGNALS[position.strategy].label}${position.mode === 'virtual' ? ' · 가상' : ''}`;

async function log(type: TradeEventType, message: string, position?: SignalPositionRow) {
  // 알림이나 기록이 실패했다고 주문 흐름이 멈추면 안 된다.
  try {
    const session = await getPrisma().tradingSession.findUnique({ where: { sessionDate: todayDateOnly() }, select: { id: true } });
    await logTradeEvent({
      sessionId: session?.id ?? null,
      type,
      code: position?.code,
      name: position?.name,
      message,
      payload: position && { signalPositionId: position.id, strategy: position.strategy, mode: position.mode },
    });
  } catch (error) {
    console.error('[signals] 알림 기록 실패', error);
    // DB가 죽은 것이 문제일 때 그 사실조차 못 알리면 안 된다.
    if (type === 'error') await sendDiscordMessage({ title: '🔴 에러', description: message, color: DISCORD_COLOR.red });
  }
}

export const signalNotifier: Notifier = {
  bought: (position) => log('buy_executed', `(${label(position)}) ${position.qty}주 @ ${won(position.entryPrice)}`, position),
  sold: (position) => log(
    'sell_executed',
    `(${label(position)}) ${position.exitQty}주 @ ${won(position.exitPrice)} / ${(position.returnPct ?? 0).toFixed(2)}% ${won(position.pnl)} - ${position.exitReason}`,
    position,
  ),
  problem: (message) => log('error', message),
  // 급등주 매매가 꺼진 날은 12:15에 세션을 닫지 않으므로 신호 매매의 하루 정리가 닫는다.
  async report(message) {
    // 보고를 보낸 뒤에 실패하면 작업 전체가 다시 돌아 같은 보고가 반복되므로 세션부터 닫는다.
    await getPrisma().tradingSession.updateMany({ where: { sessionDate: todayDateOnly(), closedAt: null }, data: { closedAt: new Date() } });
    await log('session_end', message);
  },
};