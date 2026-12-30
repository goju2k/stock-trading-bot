import { SignalEngine } from './engine';
import { kisGateway, kstClock } from './gateway';
import { kisSignalData } from './market-data';
import { signalModel } from './model';
import { signalNotifier } from './notifier';
import { prismaSignalStore } from './store';

import { errorText } from '../lib/errors';

import { signalLedger } from './index';

const ALERT_INTERVAL_MS = 30 * 60_000;

// 한 번 도는 데 이보다 오래 걸리면 어딘가 멈춘 것이다. 전 종목 일봉 수집이 5분 안팎.
const STUCK_MS = 15 * 60_000;

// 오류가 이어지면 쉬는 시간을 두 배씩 늘리되 여기까지만 - 복구된 뒤 손절이 늦어지면 안 된다.
const MAX_BACKOFF_MS = 10_000;

// DB가 죽으면 다섯 루프가 같은 오류를 낸다. 같은 내용은 30분에 한 번만 알린다.
const alertedAt = new Map<string, number>();

async function alertOnce(name: string, error: unknown) {
  const reason = errorText(error);
  if (Date.now() - (alertedAt.get(reason) ?? 0) < ALERT_INTERVAL_MS) return;
  alertedAt.set(reason, Date.now());
  await signalNotifier.problem(`신호 매매 '${name}' 실패 - 계속 다시 시도합니다.\n${reason}`);
}

// 앞 실행이 끝난 뒤에 쉬었다 다시 돈다 - 겹쳐 돌지 않는다. 어떤 오류가 나도 루프는 끊기지 않는다.
export function startLoop(name: string, intervalMs: number, run: () => Promise<void>) {
  let failures = 0;
  const next = async () => {
    const stuck = setTimeout(() => signalNotifier.problem(`신호 매매 '${name}'이(가) 15분째 끝나지 않습니다. 서버를 확인하세요.`), STUCK_MS);
    try {
      await run();
      failures = 0;
    } catch (error) {
      failures += 1;
      console.error(`[signals] ${name} 실패 (${failures}번째)`, error);
      await alertOnce(name, error);
    } finally {
      clearTimeout(stuck);
      setTimeout(next, failures === 0 ? intervalMs : Math.max(intervalMs, Math.min(intervalMs * 2 ** failures, MAX_BACKOFF_MS)));
    }
  };
  next();
}

export function startSignalTrading() {
  const engine = new SignalEngine(signalModel, prismaSignalStore, kisGateway, kisSignalData, signalNotifier, kstClock, signalLedger);
  startLoop('하루 일정', 1000, () => engine.tick());
  startLoop('자료 준비', 1000, () => engine.tickSlow());
  startLoop('자사주 매입 공시 확인', 3000, () => engine.watchDisclosures());
  startLoop('손절 확인', 5000, () => engine.watchStops());
  startLoop('체결 확인', 15_000, () => engine.settle());
  console.log('[signals] 신호 매매 시작 (7종)');
}