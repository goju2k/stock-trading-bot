import { KisRequestQueueImpl } from './request-queue';

describe('KisRequestQueueImpl', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('주문은 먼저 와 있던 조회보다 앞서고, 간격은 지킨다', async () => {
    const queue = new KisRequestQueueImpl(1000);
    const started: [string, number][] = [];
    const from = Date.now();
    const request = (name: string) => async () => {
      started.push([ name, Date.now() - from ]);
    };
    const all = Promise.all([
      queue.schedule(request('조회1')), queue.schedule(request('조회2')), queue.schedule(request('조회3')),
    ]);
    await jest.advanceTimersByTimeAsync(500);
    const order = queue.schedule(request('주문'), 'high');
    await jest.advanceTimersByTimeAsync(5000);
    await Promise.all([ all, order ]);
    expect(started).toEqual([[ '조회1', 0 ], [ '주문', 1000 ], [ '조회2', 2000 ], [ '조회3', 3000 ]]);
  });

  it('요청 하나가 실패해도 다음 요청은 나간다', async () => {
    const queue = new KisRequestQueueImpl(10);
    const failed = expect(queue.schedule(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    const next = queue.schedule(async () => 1);
    await jest.advanceTimersByTimeAsync(100);
    await failed;
    await expect(next).resolves.toBe(1);
  });
});