import { KisEnvName } from './env';

// KIS 공식 공지(API Portal 공지사항, 기준일 2026-04-20) 기준 REST 초당 호출 제한:
// 실전 18건(기존 20건에서 하향) / 모의 1건(기존 2건에서 하향), 계좌(앱키) 단위 적용.
// "동시 호출시 100~150ms 텀 권장"까지 감안해 한도보다 더 보수적으로 기본값을 잡고,
// 실측 후 조정할 수 있도록 env var로 오버라이드 가능하게 뒀다.
const DEFAULT_MIN_INTERVAL_MS: Record<KisEnvName, number> = {
  // 18건/초 한도(55.5ms)보다 여유 있게. 2026-12-29 실측: 60ms로 전 종목 시세를 연달아 받으면 열에 두셋이 EGW00201로 거절됐다.
  real: 80,
  paper: 1100, // 1건/초 한도보다 살짝 더 보수적으로
};

function resolveMinIntervalMs(env: KisEnvName): number {
  const override = process.env[env === 'real' ? 'KIS_RATE_LIMIT_REAL_MS' : 'KIS_RATE_LIMIT_PAPER_MS'];
  const parsed = override ? Number(override) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_MIN_INTERVAL_MS[env];
}

// env(paper/real)별로 별도 큐를 둔다 - 각각 별도 appkey/계좌라 레이트리밋 예산도 분리돼 있다.
// 버스트를 허용하는 토큰버킷 대신, 매 요청 "시작 시각" 사이에 최소 간격만 강제하는 직렬 큐로
// 단순하게 구현했다 (응답이 올 때까지 다음 요청을 막지는 않음 - 처리량은 유지하면서 발신 속도만
// 제한). 오늘(2026-08-02) 13종목을 몇 초 간격으로 연속 매수 + 1초 주기 잔고폴링이 겹치면서
// 모의투자 레이트리밋에 걸려 매도 주문 하나가 처리되지 않은 사고가 있었다 - 버스트를 원천적으로
// 막는 게 목적이라 직렬화를 택함.
// 2026-12-29: 주문(high)은 줄 맨 앞에 세운다 - 모의는 1.1초에 1건이라 조회가 몇 개만 밀려 있어도 공시 직후
// 매수나 손절이 그만큼 늦어진다. 같은 우선순위끼리는 들어온 순서를 지킨다.
export type KisRequestPriority = 'high' | 'normal';

export class KisRequestQueueImpl {

  private readonly waiting: Record<KisRequestPriority, (() => void)[]> = { high: [], normal: [] };

  private lastDispatchAt: number | null = null;

  private timer: ReturnType<typeof setTimeout> | null = null;

  // eslint-disable-next-line no-useless-constructor, no-empty-function
  constructor(private readonly minIntervalMs: number) {}

  schedule<T>(fn: () => Promise<T>, priority: KisRequestPriority = 'normal'): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.waiting[priority].push(() => {
        fn().then(resolve, reject);
      });
      this.pump();
    });
  }

  private pump() {
    if (this.timer || this.waiting.high.length + this.waiting.normal.length === 0) return;
    const waitMs = this.lastDispatchAt === null ? 0 : Math.max(0, this.minIntervalMs - (Date.now() - this.lastDispatchAt));
    this.timer = setTimeout(() => {
      this.timer = null;
      const next = this.waiting.high.shift() ?? this.waiting.normal.shift();
      this.lastDispatchAt = Date.now();
      next?.();
      this.pump();
    }, waitMs);
  }

}

// env별 별도 페이싱을 위해 큐 자체를 env별로 하나씩 둔다.
const queues = new Map<KisEnvName, KisRequestQueueImpl>();

function getQueue(env: KisEnvName): KisRequestQueueImpl {
  let queue = queues.get(env);
  if (!queue) {
    queue = new KisRequestQueueImpl(resolveMinIntervalMs(env));
    queues.set(env, queue);
  }
  return queue;
}

export function scheduleKisRequest<T>(env: KisEnvName, fn: () => Promise<T>, priority?: KisRequestPriority): Promise<T> {
  return getQueue(env).schedule(fn, priority);
}