/* eslint-disable no-await-in-loop, no-restricted-syntax -- 가짜 시계를 1초씩 순서대로 돌린다 */
import { SignalEngine } from './engine';
import { SignalLedger } from './ledger';
import { signalModel } from './model';
import { testClock } from './testing';
import { NEXT_DAYS, RIGHTS_LISTED, TODAY, at, hold, pastDates, setup } from './testing-day';

import { eachSafely, errorText } from '../lib/errors';

// 재현되는 난수.
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

// 모든 호출을 rate() 확률로 실패시킨다. 절반은 아예 실행되지 않고, 절반은 실행은 됐는데 응답만 끊긴다.
function flaky<T extends object>(target: T, rate: () => number, random: () => number, calls: { failed: number; }): T {
  return new Proxy(target, {
    get(object, key) {
      const value = Reflect.get(object, key);
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        const failing = random() < rate();
        if (failing) calls.failed += 1;
        if (failing && random() < 0.5) throw new Error(`${String(key)} 연결 끊김`);
        const result = await value.apply(object, args);
        if (failing) throw new Error(`${String(key)} 응답 없음`);
        return result;
      };
    },
  });
}

// runner.ts의 루프처럼 오류를 삼키고 계속 돈다.
async function runLoops(engine: SignalEngine, from: string, to: string, date = TODAY) {
  const swallow = () => undefined;
  const end = at(date, to).getTime();
  for (let now = at(date, from).getTime(); now < end; now += 1000) {
    jest.setSystemTime(now);
    const second = now / 1000;
    const loops = [ engine.tick(), engine.tickSlow() ];
    if (second % 3 === 0) loops.push(engine.watchDisclosures());
    if (second % 5 === 0) loops.push(engine.watchStops());
    if (second % 15 === 0) loops.push(engine.settle());
    await Promise.all(loops.map((loop) => loop.catch(swallow)));
  }
}

function setupFlaky(seed: number) {
  const env = setup();
  const state = { rate: 0, failed: 0 };
  const random = randomFrom(seed);
  const wrap = <T extends object>(target: T) => flaky(target, () => state.rate, random, state);
  const store = wrap(env.store);
  const broker = wrap(env.broker);
  const makeEngine = () => new SignalEngine(signalModel, store, broker, wrap(env.data), env.notifier, testClock, new SignalLedger(store, broker, env.notifier, testClock));
  return { ...env, state, makeEngine };
}

function heldInBooks(env: ReturnType<typeof setup>) {
  const booked = new Map<string, number>();
  env.store.positions.filter((p) => p.status === 'holding' && p.mode === 'live').forEach((p) => booked.set(p.code, (booked.get(p.code) ?? 0) + p.qty - p.exitQty));
  return booked;
}

const heldInAccount = (env: ReturnType<typeof setup>) => new Map([ ...env.broker.holdings ].filter(([ , qty ]) => qty !== 0));

describe('오류가 나도', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
    jest.useFakeTimers({ doNotFake: [ 'nextTick', 'setImmediate', 'queueMicrotask' ] });
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]); // 서버를 죽이는 놓친 예외가 하나도 없어야 한다
  });

  it.each([[ 0.02, 1 ], [ 0.02, 2 ], [ 0.1, 3 ], [ 0.1, 4 ], [ 0.1, 5 ], [ 0.3, 6 ], [ 0.3, 7 ], [ 0.3, 8 ]])(
    '모든 호출이 %p 확률로 실패하는 하루를 보내고도 장부와 계좌가 맞고 두 번 사지 않는다 (난수 %i)',
    async (rate, seed) => {
      const env = setupFlaky(seed);
      const old = await hold(env, { code: '005930' });
      await hold(env, { code: RIGHTS_LISTED }, 3); // 오늘 다른 신호가 살 종목 → 겹치는 수량은 넘긴다
      env.state.rate = rate;
      const engine = env.makeEngine();
      await runLoops(engine, '08:00:00', '15:45:00');
      env.state.rate = 0; // 저녁에 복구
      await runLoops(engine, '15:45:00', '20:04:00');

      expect(env.state.failed).toBeGreaterThan(100);
      expect(env.store.positions[old - 1].status).toBe('done');
      expect(heldInAccount(env)).toEqual(heldInBooks(env));
      env.store.positions.filter((p) => p.entryDate === TODAY).forEach((p) => expect(p.qty).toBeLessThanOrEqual(p.plannedQty));
      const keys = env.store.positions.map((p) => `${p.strategy}/${p.code}/${p.entryDate}`);
      expect(new Set(keys).size).toBe(keys.length);
      expect(env.store.orders.every((o) => o.status !== 'sending' && o.status !== 'sent')).toBe(true);
    },
  );

  it('개장 여부를 확인하지 못하는 동안에는 아무 주문도 내지 않고, 확인되면 이어서 한다', async () => {
    const env = setup();
    const old = await hold(env, { code: '005930' });
    const { tradingDays } = env.data;
    env.data.tradingDays = () => Promise.reject(new Error('휴장일 조회 실패'));
    const engine = env.makeEngine();
    await runLoops(engine, '08:00:00', '10:00:00');
    expect(env.broker.accepted).toHaveLength(0);
    expect(env.notifier.problems).toHaveLength(1); // 30초마다 다시 하지만 알림은 한 번
    env.data.tradingDays = tradingDays;
    await runLoops(engine, '10:00:00', '10:05:00');
    expect(env.store.positions[old - 1].status).toBe('done');
  });

  it('주말에는 KIS에 묻지도 않고 쉰다', async () => {
    const env = setup();
    await hold(env, { code: '005930' });
    env.data.tradingDays = jest.fn(env.data.tradingDays);
    await runLoops(env.makeEngine(), '08:00:00', '15:45:00', '20270306');
    expect(env.data.tradingDays).not.toHaveBeenCalled();
    expect(env.broker.accepted).toHaveLength(0);
  });

  it('계좌·일봉·일정 조회가 하루 종일 안 돼도 팔 것은 제때 판다', async () => {
    const env = setup();
    const atOpen = await hold(env, { code: '005930' });
    const atClose = await hold(env, { strategy: 'rights', code: '900003', dueAt: 'close' });
    const fail = () => Promise.reject(new Error('조회 실패'));
    Object.assign(env.data, { equity: fail, refreshBars: fail, paidInCapital: fail, listInfo: fail, publicOffers: fail, news: fail, kosdaqHistory: fail });
    await runLoops(env.makeEngine(), '08:00:00', '15:45:00');
    expect(env.store.positions[atOpen - 1]).toMatchObject({ status: 'done', exitPrice: env.broker.stocks.get('005930')?.open });
    expect(env.store.positions[atClose - 1]).toMatchObject({ status: 'done', exitPrice: env.broker.stocks.get('900003')?.close });
    expect(env.store.positions).toHaveLength(2);
    expect(env.notifier.problems.length).toBeLessThan(12); // 알림이 쏟아지지 않는다
  });

  it('주문 응답이 끊기면 다시 보내지 않고 주문 내역에서 찾는다', async () => {
    const env = setup();
    const send = env.broker.marketOrder.bind(env.broker);
    env.broker.marketOrder = async (...args) => {
      await send(...args);
      throw new Error('timeout of 7000ms exceeded');
    };
    await runLoops(env.makeEngine(), '08:00:00', '15:45:00');
    const codes = env.broker.accepted.map((o) => `${o.side}/${o.code}`);
    expect(codes.length).toBeGreaterThan(5);
    expect(new Set(codes).size).toBe(codes.length);
    expect(heldInAccount(env)).toEqual(heldInBooks(env));
  });

  it('개장일로 확인된 날이 아니면 장부가 주문을 거부한다', async () => {
    const env = setup();
    jest.setSystemTime(at(NEXT_DAYS[0], '10:00:00'));
    const id = await hold(env, { code: '005930' });
    const ledger = new SignalLedger(env.store, env.broker, env.notifier, testClock);
    const position = env.store.positions[id - 1];
    await expect(ledger.sell(position, 'intraday', '시험')).rejects.toThrow('개장일로 확인되지 않아');
    expect(env.broker.accepted).toHaveLength(0);
    expect(pastDates).toHaveLength(70);
  });

  it('무엇이 던져져도 알림 문장을 만들고, 하나가 실패해도 나머지를 처리한다', async () => {
    expect([ errorText(undefined), errorText('x'), errorText(new Error('y')) ]).toEqual([ '알 수 없는 오류', 'x', 'y' ]);
    const done: number[] = [];
    await expect(eachSafely([ 1, 2, 3 ], async (n) => {
      if (n === 1) throw new Error('첫째');
      done.push(n);
    })).rejects.toThrow('첫째');
    expect(done).toEqual([ 2, 3 ]);
  });
});