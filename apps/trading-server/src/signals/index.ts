import { kisGateway, kstClock } from './gateway';
import { SignalLedger } from './ledger';
import { signalNotifier } from './notifier';
import { prismaSignalStore } from './store';

// 장부는 신호 매매(runner.ts)와 급등주 매매의 09:00 잔고 정리(cron/session.ts)가 함께 본다.
export const signalLedger = new SignalLedger(prismaSignalStore, kisGateway, signalNotifier, kstClock);