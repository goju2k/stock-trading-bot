import { Bar } from './night-score';
import { MemoryStore } from './testing';
import { BUYBACK, EVENING, IPO, NEXT_DAYS, RIGHTS_ENDED, RIGHTS_LISTED, TODAY, hold, pastDates, run, setup } from './testing-day';

const of = (store: MemoryStore, strategy: string) => store.positions.filter((p) => p.strategy === strategy && p.entryDate === TODAY);

describe('SignalEngine 하루', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: [ 'nextTick', 'setImmediate', 'queueMicrotask' ] });
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('시가에 팔고 사고, 공시·마감·저녁 신호까지 돌아 장부와 계좌 수량이 맞는다', async () => {
    const env = setup();
    env.store.breadth = env.store.breadth.map((row) => ({ ...row, value: 20 })); // 오늘이 최근 250일 중 가장 약한 날
    const old = await hold(env, { code: '005930' });
    const engine = env.makeEngine();
    await run(engine, '07:59:00', '20:03:00');

    const { store, broker } = env;
    expect(store.positions[old - 1]).toMatchObject({ status: 'done', exitPrice: broker.stocks.get('005930')?.open });
    expect(of(store, 'rights').map((p) => [ p.code, p.status, p.dueDate ])).toEqual([[ RIGHTS_LISTED, 'done', TODAY ], [ RIGHTS_ENDED, 'holding', NEXT_DAYS[5] ]]);
    expect(of(store, 'rights')[0]).toMatchObject({ entryPrice: broker.stocks.get(RIGHTS_LISTED)?.open, exitPrice: broker.stocks.get(RIGHTS_LISTED)?.close });
    expect(of(store, 'buyback')).toMatchObject([{ code: BUYBACK, status: 'holding', dueDate: NEXT_DAYS[0], dueAt: 'open' }]);
    expect(store.orders.find((o) => o.code === BUYBACK)?.createdAt.toISOString().slice(11, 16)).toBe('01:01'); // 10:01 KST
    expect(of(store, 'night')).toHaveLength(5);
    expect(of(store, 'night').every((p) => p.status === 'holding' && p.entryPrice === broker.stocks.get(p.code)?.close)).toBe(true);
    expect(of(store, 'selloff')).toMatchObject([{ code: '233740', status: 'holding' }]);
    expect(of(store, 'ipo')).toMatchObject([{ code: IPO, status: 'holding', dueDate: NEXT_DAYS[0] }]);
    expect(of(store, 'evening')).toMatchObject([{ code: EVENING, status: 'holding' }]);

    const booked = new Map<string, number>();
    store.positions.filter((p) => p.status === 'holding').forEach((p) => booked.set(p.code, (booked.get(p.code) ?? 0) + p.qty));
    expect(new Map([ ...broker.holdings ].filter(([ , qty ]) => qty !== 0))).toEqual(booked);
    expect(env.notifier.reports).toHaveLength(1);
    expect(env.notifier.problems.map((p) => p.split('\n')[0].replace(/^.*'(.*)'.*$/, '$1'))).toEqual([ 'indexModel', 'indexOpen' ]); // SPY 자료 없음 → 이 신호만 쉼
  });

  it('동시호가 주문이 거부되면 장이 열린 뒤 팔고 다시 산다', async () => {
    const env = setup();
    env.broker.rejectAuctions = true;
    const old = await hold(env, { code: '005930' });
    await run(env.makeEngine(), '08:00:00', '09:05:00');
    expect(env.store.positions[old - 1].status).toBe('done');
    expect(of(env.store, 'rights').map((p) => p.status)).toEqual([ 'holding', 'holding' ]);
    expect(env.broker.accepted.every((o) => o.time >= '090000')).toBe(true);
  });

  it('한 신호가 팔 종목을 다른 신호가 사면 겹치는 수량은 주문 없이 넘긴다', async () => {
    const env = setup();
    const old = await hold(env, { code: RIGHTS_LISTED }, 3);
    await run(env.makeEngine(), '08:00:00', '09:05:00');
    const bought = of(env.store, 'rights').find((p) => p.code === RIGHTS_LISTED)!;
    const open = env.broker.stocks.get(RIGHTS_LISTED)?.open;
    expect(env.store.positions[old - 1]).toMatchObject({ status: 'done', exitPrice: open });
    expect(bought).toMatchObject({ status: 'holding', qty: bought.plannedQty, entryPrice: open });
    expect(env.broker.accepted.filter((o) => o.code === RIGHTS_LISTED)).toMatchObject([{ side: 'buy', qty: bought.plannedQty - 3 }]);
    expect(env.broker.holdings.get(RIGHTS_LISTED)).toBe(bought.qty);
  });

  it('코스닥 시가가 예상보다 강하거나 약하면 레버리지/인버스를 사서 종가에 판다', async () => {
    const env = setup();
    // 시가 갭이 클수록 낮에 더 오르는 과거 자료 → 큰 갭 상승이면 레버리지, 큰 갭 하락이면 인버스
    const history = pastDates.concat(pastDates.map((d) => `2025${d.slice(4)}`), pastDates.map((d) => `2024${d.slice(4)}`)).sort().reduce<Bar[]>((bars, date, i) => {
      const prev = bars[bars.length - 1]?.close ?? 10_000;
      const gap = Math.sin(i) * 0.02;
      const open = prev * (1 + gap);
      return [ ...bars, { date, open, high: open, low: open, close: open * (1 + gap), volume: 1, amount: 1 }];
    }, []);
    env.data.kosdaqHistory = async () => history;
    env.data.spyHistory = async () => [ '20230101', ...history.map((bar) => bar.date) ].map((date, i) => ({ date, close: 500 + Math.cos(i) }));
    env.data.expectedPrice = async () => ({ price: history[history.length - 1].close * 0.98, volume: 100 });
    await run(env.makeEngine(), '08:00:00', '15:45:00');
    expect(of(env.store, 'index_open')).toMatchObject([{ code: '251340', status: 'done', entryPrice: 2990, exitPrice: 2950 }]);
    expect(env.notifier.problems).toHaveLength(0);
  });

  it('손절선에 닿으면 바로 판다', async () => {
    const env = setup();
    env.broker.stocks.set(BUYBACK, { base: 10_000, open: 10_000, close: 8000, priceAt: (t) => (t < '110000' ? 9500 : 8900) });
    const id = await hold(env, { strategy: 'rights', code: BUYBACK, dueDate: NEXT_DAYS[3], dueAt: 'close', stopPct: 10 });
    await run(env.makeEngine(), '08:00:00', '11:01:00');
    expect(env.store.positions[id - 1]).toMatchObject({ status: 'done', exitPrice: 8900, exitReason: '손절 -10%' });
  });

  it('중간에 재시작해도 같은 매매를 두 번 하지 않는다', async () => {
    const env = setup();
    await run(env.makeEngine(), '08:00:00', '10:05:00');
    await run(env.makeEngine(), '10:05:00', '15:22:00');
    await run(env.makeEngine(), '15:22:00', '15:45:00');
    expect(of(env.store, 'rights')).toHaveLength(2);
    expect(of(env.store, 'buyback')).toHaveLength(1);
    expect(of(env.store, 'night')).toHaveLength(5);
    expect(env.notifier.reports).toHaveLength(1);
  });

  it('마감 직전 서버가 꺼졌다 다음 날 켜져도 어제 체결을 장부에 넣는다', async () => {
    const env = setup();
    await run(env.makeEngine(), '08:00:00', '15:25:00');
    expect(of(env.store, 'night').every((p) => p.status === 'buying')).toBe(true);
    env.data.tradingDays = async () => ({ isBusinessDay: true, prevDay: TODAY, prevPrevDay: pastDates[69], nextDays: NEXT_DAYS.slice(1) });
    env.data.listInfo = async () => [];
    env.data.paidInCapital = async () => [];
    await run(env.makeEngine(), '08:00:00', '08:00:05', NEXT_DAYS[0]);
    expect(of(env.store, 'night').every((p) => p.status === 'holding' && p.qty === p.plannedQty)).toBe(true);
  });

  it('가상 모드는 주문을 내지 않고, 끈 신호는 사지 않는다', async () => {
    const env = setup();
    env.store.settings.rights = { mode: 'virtual', budgetPct: 14 };
    env.store.settings.night = { mode: 'off', budgetPct: 14 };
    env.store.settings.buyback = { mode: 'off', budgetPct: 14 };
    env.store.settings.ipo = { mode: 'off', budgetPct: 14 };
    await run(env.makeEngine(), '08:00:00', '15:45:00');
    expect(env.broker.accepted).toHaveLength(0);
    expect(of(env.store, 'rights').map((p) => p.status)).toEqual([ 'done', 'holding' ]);
  });

  it('다음 거래일이 10시 개장이면 밤을 넘기는 매매를 쉰다', async () => {
    const env = setup();
    env.data.tradingDays = async () => ({ isBusinessDay: true, prevDay: pastDates[69], prevPrevDay: pastDates[68], nextDays: [ '20280103' ] });
    env.data.paidInCapital = async () => [];
    await run(env.makeEngine(), '08:00:00', '20:03:00');
    expect(env.store.positions).toHaveLength(0);
  });

  it('휴장일에는 아무것도 하지 않는다', async () => {
    const env = setup();
    env.data.tradingDays = async () => ({ isBusinessDay: false, prevDay: '', prevPrevDay: '', nextDays: NEXT_DAYS });
    await run(env.makeEngine(), '08:00:00', '08:00:10');
    expect(env.store.days.get(TODAY)?.isBusinessDay).toBe(false);
    expect(env.notifier.problems).toHaveLength(0);
  });
});