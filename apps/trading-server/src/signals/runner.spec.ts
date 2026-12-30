import { signalNotifier } from './notifier';
import { startLoop } from './runner';

jest.mock('./index', () => ({ signalLedger: {} }));
jest.mock('./notifier', () => ({ signalNotifier: { problem: jest.fn(async () => undefined) } }));

describe('startLoop', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation();
    (signalNotifier.problem as jest.Mock).mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('계속 실패해도 끊기지 않고, 간격을 늘리며, 복구되면 원래 간격으로 돌아온다', async () => {
    let calls = 0;
    let broken = true;
    startLoop('시험', 1000, async () => {
      calls += 1;
      if (broken) throw new Error('DB 연결 안 됨');
    });
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toBeGreaterThan(25);
    expect(calls).toBeLessThan(40);
    broken = false;
    await jest.advanceTimersByTimeAsync(10_000); // 늦어도 10초 안에 복구를 알아챈다
    calls = 0;
    await jest.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(10);
  });

  it('여러 루프가 같은 오류를 내도 알림은 하나, 오류가 아닌 값이 던져져도 버틴다', async () => {
    const fail = (value: unknown) => () => Promise.reject(value);
    startLoop('가', 1000, fail(new Error('같은 오류')));
    startLoop('나', 1000, fail(new Error('같은 오류')));
    startLoop('다', 1000, fail(undefined));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(signalNotifier.problem).toHaveBeenCalledTimes(2);
  });

  it('응답 없이 멈춘 루프를 알린다', async () => {
    startLoop('멈춤', 1000, () => new Promise<void>(() => {}));
    await jest.advanceTimersByTimeAsync(16 * 60_000);
    expect(signalNotifier.problem).toHaveBeenCalledWith(expect.stringContaining('15분째'));
  });
});