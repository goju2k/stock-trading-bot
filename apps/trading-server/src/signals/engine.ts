/* eslint-disable no-restricted-syntax, no-await-in-loop --
   주문은 순서가 중요하고(파는 것 먼저, 모의계좌는 1.1초에 1건) 장부 기록을 하나씩 끝내야 해서 일부러 차례대로 처리한다. */
import { appendToday } from './bars';
import { ETF_NAMES, KOSDAQ_BASE, KOSDAQ_INVERSE, KOSDAQ_LEVERAGE, SIGNALS, SignalKey } from './definitions';
import { INDEX_OPEN_THRESHOLD, UsClose, fitIndexOpen, predictIndexOpen } from './index-open';
import { SignalLedger, sizeOrder } from './ledger';
import { SignalModel } from './model';
import { Bar, marketBreadth, percentileInWindow, scoreNight } from './night-score';
import { StockRef, findRightsAfterSubscription, findRightsListings, isBuybackDisclosure, isEveningDrop, isSpac, isStrongIpoDay, marketHours, netLegs, shiftTime } from './rules';
import { BuyPlan, Clock, DayInfo, Gateway, Notifier, Quote, SignalDayRow, SignalPositionRow, SignalStore } from './types';

import { ListInfoItem, NewsTitleItem, PaidInCapitalItem, PublicOfferItem } from '../kis/types';
import { eachSafely, errorText } from '../lib/errors';

// 신호 매매 7종의 하루 진행. 1초마다 tick()이 불리고, 시각이 된 작업을 하루 한 번씩 돌린다. 끝낸 작업은 DB에 남겨
// 재시작해도 두 번 하지 않는다. 크론을 쓰지 않는 이유: 수능일·새해 첫날은 장 시간이 달라 모든 시각을 장 시간 기준으로 잡아야 한다.

// 시세·주문이 아닌 자료 조회. 테스트에서 바꿔 끼운다.
export interface SignalData {
  tradingDays(today: string): Promise<{ isBusinessDay: boolean; prevDay: string; prevPrevDay: string; nextDays: string[]; }>;
  equity(): Promise<number>;
  refreshBars(lastDay: string): Promise<void>;
  kosdaqHistory(today: string): Promise<Bar[]>;
  spyHistory(from: string): Promise<UsClose[]>;
  expectedPrice(code: string): Promise<{ price: number; volume: number; }>;
  news(): Promise<NewsTitleItem[]>;
  paidInCapital(today: string): Promise<PaidInCapitalItem[]>;
  listInfo(today: string): Promise<ListInfoItem[]>;
  publicOffers(today: string): Promise<PublicOfferItem[]>;
}

type ActiveDay = SignalDayRow & { info: DayInfo; };

interface Task {
  name: string;
  from: string;
  until: string;
  retryMs?: number; // 실패한 뒤 다시 하기까지, 기본 30초
  run: (day: ActiveDay) => Promise<void>;
}

interface PendingBuyback {
  date: string;
  code: string;
  title: string;
  disclosedAt: string;
  buyAt: string;
}

const MINUTE = 60;
const PREPARE_FROM = '080000';
const DAY_END = '235500';
const NIGHT_CANDIDATES = 10; // 한 칸 예산보다 비싼 종목은 건너뛰고 상위 10위 안에서 5칸을 채운다
const SELLOFF_PERCENTILE = 0.05;
const RIGHTS_MIN_AMOUNT = 3e8;
const RIGHTS_HOLD_DAYS = 7;
const BUYBACK_MIN_AMOUNT = 1e8;
const BUYBACK_MAX_AMOUNT = 5e9;
const BUYBACK_MAX_DELAY_SECONDS = 10 * MINUTE;
const STOP_LOSS_PCT = 10;
const RETRY_AFTER_FAILURE_MS = 30_000;

const average = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

// 어제까지의 20일 평균 거래대금.
function pastAmount20(bars: Bar[] | undefined, today: string) {
  const past = (bars ?? []).filter((bar) => bar.date < today).slice(-20);
  return past.length >= 5 ? average(past.map((bar) => bar.amount)) : 0;
}

function isDueAtOpen(position: SignalPositionRow, today: string) {
  return position.dueDate < today || (position.dueDate === today && position.dueAt === 'open');
}

export class SignalEngine {

  private bars = new Map<string, Bar[]>();

  private barsLoadedOn = '';

  // 하루 기록은 읽고 고쳐 쓰므로 한 번에 하나씩 한다(일정과 자료 준비가 동시에 돈다).
  private saving: Promise<unknown> = Promise.resolve();

  private readonly retryAt = new Map<string, number>();

  private readonly seenNews = new Set<string>();

  // 공시를 보고 '다음 1분'을 기다리는 매수.
  private pendingBuybacks: PendingBuyback[] = [];

  // eslint-disable-next-line no-useless-constructor
  constructor(
    private readonly model: SignalModel,
    private readonly store: SignalStore,
    private readonly gateway: Gateway,
    private readonly data: SignalData,
    private readonly notifier: Notifier,
    private readonly clock: Clock,
    private readonly ledger: SignalLedger,
  // eslint-disable-next-line no-empty-function
  ) {}

  // ---- 1초마다: 시각이 된 작업 ----
  async tick() {
    const day = await this.today();
    if (day) await this.runDue(day, this.tasks(day));
  }

  // ---- 1초마다: 오래 걸리는 자료 준비. 따로 돌아서 주문 시각을 막지 않는다 ----
  async tickSlow() {
    const day = await this.activeDay();
    if (day) await this.runDue(day, this.slowTasks(day));
  }

  private async runDue(day: ActiveDay, tasks: Task[]) {
    const { time } = this.clock.now();
    const task = tasks.find((t) => !day.tasks[t.name] && time >= t.from && time < t.until && this.canRun(`${day.date}/${t.name}`));
    if (task) await this.runTask(task, day);
  }

  // ---- 3초마다: 자사주 매입 공시 ----
  async watchDisclosures() {
    const day = await this.activeDay();
    if (!day || day.info.hours.lateOpen || day.info.nextLateOpen) return;
    const { open, close } = day.info.hours;
    const { time } = this.clock.now();
    if (time < shiftTime(open, MINUTE) || time >= shiftTime(close, -14 * MINUTE)) return;

    // 새 공시 조회가 실패하더라도 이미 찾은 것은 산다.
    await eachSafely([ () => this.buyDisclosed(day), () => this.findDisclosures(day, time) ], (step) => step());
  }

  private async findDisclosures(day: ActiveDay, time: string) {
    const { open, close } = day.info.hours;
    if (time < shiftTime(close, -15 * MINUTE)) {
      (await this.data.news()).forEach((item) => {
        if (this.seenNews.has(item.cntt_usiq_srno)) return;
        this.seenNews.add(item.cntt_usiq_srno);
        const tooEarly = item.data_tm < shiftTime(open, MINUTE);
        if (item.data_dt !== day.date || !/^\d{6}$/.test(item.data_tm) || tooEarly || !item.iscd1 || !isBuybackDisclosure(item.dorg, item.hts_pbnt_titl_cntt)) return;
        // 공시가 나온 다음 1분의 시작에 산다(연구와 같은 조건).
        const buyAt = shiftTime(`${item.data_tm.slice(0, 4)}00`, MINUTE);
        if (time < shiftTime(buyAt, BUYBACK_MAX_DELAY_SECONDS)) {
          this.pendingBuybacks.push({ date: day.date, code: item.iscd1, title: item.hts_pbnt_titl_cntt, disclosedAt: item.data_tm, buyAt });
        }
      });
    }
  }

  // 기다리던 시각이 된 공시 매수. 실패하면 3분까지 다시 시도한다 - 그보다 늦으면 검증한 매매가 아니다.
  private async buyDisclosed(day: ActiveDay) {
    const { time } = this.clock.now();
    const ready = this.pendingBuybacks.filter((p) => p.date === day.date && p.buyAt <= time);
    this.pendingBuybacks = this.pendingBuybacks.filter((p) => p.date === day.date && p.buyAt > time);
    await eachSafely(ready, async (item) => {
      try {
        await this.buyBuyback(day, item);
      } catch (error) {
        if (this.clock.now().time < shiftTime(item.buyAt, 3 * MINUTE)) this.pendingBuybacks.push(item);
        throw error;
      }
    });
  }

  // ---- 5초마다: 손절 ----
  async watchStops() {
    const day = await this.activeDay();
    if (!day) return;
    const { open, close } = day.info.hours;
    const { time } = this.clock.now();
    if (time < shiftTime(open, 20) || time >= shiftTime(close, -11 * MINUTE)) return;
    const targets = (await this.store.activePositions()).filter((p) => p.status === 'holding' && p.stopPct !== null && p.entryPrice !== null);
    if (targets.length === 0) return;
    const quotes = await this.gateway.quotes([ ...new Set(targets.map((p) => p.code)) ]);
    await eachSafely(targets, async (position) => {
      const quote = quotes.get(position.code);
      const line = (position.entryPrice as number) * (1 - (position.stopPct as number) / 100);
      if (quote && quote.volume > 0 && quote.price > 0 && quote.price <= line) await this.ledger.sell(position, 'intraday', `손절 -${position.stopPct}%`);
    });
  }

  // ---- 15초마다: 체결 반영 + 제때 못 판 것 다시 팔기 ----
  async settle() {
    const day = await this.activeDay();
    if (!day || day.tasks.report) return;
    const { open, close } = day.info.hours;
    const { time } = this.clock.now();
    if (time < open) return;
    try {
      await this.ledger.settle({ opened: time >= shiftTime(open, 20), closed: time >= shiftTime(close, 40) });
    } finally {
      // 체결 조회가 안 되는 동안에도 팔아야 할 것은 판다.
      await this.sellOverdue(day, time);
    }
  }

  private async sellOverdue(day: ActiveDay, time: string) {
    const { open, close } = day.info.hours;
    if (time < shiftTime(open, 30) || time >= shiftTime(close, -12 * MINUTE)) return;
    // 시가 동시호가 매도가 거부됐거나(모의계좌 지원 여부 미확인) 어제 못 판 것은 장이 열린 뒤 바로 판다.
    const overdue = (await this.store.activePositions()).filter((p) => p.status === 'holding' && isDueAtOpen(p, day.date));
    await eachSafely(overdue, (position) => this.ledger.sell(position, 'intraday', '시가 매도 못 함 - 장중 매도'));
  }

  // ---- 작업표 ----
  private tasks(day: ActiveDay): Task[] {
    const { open, close } = day.info.hours;
    // 매수 목록이 정해진 뒤에 종가 주문을 낸다. 판단이 계속 실패해도 매도는 나가야 하므로 마감 4분 전에는 매도만이라도 낸다.
    const closeOrdersFrom = shiftTime(close, day.tasks.closeDecision ? -9 * MINUTE - 45 : -4 * MINUTE);
    return [
      { name: 'account', from: PREPARE_FROM, until: close, run: (d) => this.account(d) },
      { name: 'openOrders', from: shiftTime(open, -10 * MINUTE), until: open, run: (d) => this.openOrders(d) },
      { name: 'indexOpen', from: shiftTime(open, -50), until: shiftTime(open, -5), retryMs: 5000, run: (d) => this.indexOpen(d) },
      { name: 'retryOpenBuys', from: shiftTime(open, 40), until: shiftTime(open, 3 * MINUTE), run: (d) => this.retryOpenBuys(d) },
      { name: 'closeDecision', from: shiftTime(close, -11 * MINUTE - 30), until: shiftTime(close, -4 * MINUTE), run: (d) => this.closeDecision(d) },
      { name: 'closeOrders', from: closeOrdersFrom, until: shiftTime(close, -30), run: (d) => this.closeOrders(d) },
      { name: 'report', from: shiftTime(close, 10 * MINUTE), until: '194500', run: (d) => this.report(d) },
      { name: 'evening', from: '195000', until: '195800', run: (d) => this.evening(d) },
      { name: 'eveningClose', from: '200200', until: DAY_END, run: (d) => this.finishOrders(d) },
    ];
  }

  // 회귀 계산이 먼저 - 개장 직전에 서버를 켜도 몇 초면 끝난다. 일봉은 전 종목이면 5분 안팎 걸린다.
  private slowTasks(day: ActiveDay): Task[] {
    const { open, close } = day.info.hours;
    return [
      { name: 'indexModel', from: PREPARE_FROM, until: shiftTime(open, -5), run: (d) => this.prepareIndexModel(d) },
      { name: 'dailyBars', from: PREPARE_FROM, until: shiftTime(close, -4 * MINUTE), run: (d) => this.refreshBars(d.info.prevDay) },
      { name: 'refreshBars', from: shiftTime(close, 40 * MINUTE), until: '194500', run: (d) => this.refreshBars(d.date) },
    ];
  }

  private canRun(id: string) {
    return (this.retryAt.get(id) ?? 0) <= Date.now();
  }

  // 실패하면 잠시 뒤 다시 하고, 알림은 처음 한 번만 보낸다.
  private async reportFailure(id: string, message: string, error: unknown, retryMs = RETRY_AFTER_FAILURE_MS) {
    console.error(`[signals] ${id} 실패`, error);
    const first = !this.retryAt.has(id);
    this.retryAt.set(id, Date.now() + retryMs);
    if (first) await this.notifier.problem(`${message}\n${errorText(error)}`);
  }

  private async runTask(task: Task, day: ActiveDay) {
    try {
      await task.run(day);
      await this.updateDay(day, (latest) => ({ tasks: { ...latest.tasks, [task.name]: this.clock.now().time } }));
      console.log(`[signals] ${task.name} 완료`);
    } catch (error) {
      await this.reportFailure(`${day.date}/${task.name}`, `신호 매매 작업 '${task.name}' 실패 - 정해진 시간 안에서 다시 시도합니다.`, error, task.retryMs);
    }
  }

  private updateDay(day: ActiveDay, change: (latest: SignalDayRow) => Partial<SignalDayRow>) {
    const next = this.saving.catch(() => undefined).then(async () => {
      const latest = (await this.store.getDay(day.date)) ?? day;
      await this.store.saveDay({ ...latest, ...change(latest) });
    });
    this.saving = next;
    return next;
  }

  // 한 신호의 자료가 안 받아질 때: giveUpAt까지는 작업 전체를 다시 시도하고, 그 뒤에는 이 신호만 쉬고 나머지를 진행한다.
  private async orSkip<T>(giveUpAt: string, label: string, fallback: T, run: () => Promise<T>) {
    try {
      return await run();
    } catch (error) {
      if (this.clock.now().time < giveUpAt) throw error;
      console.error(`[signals] ${label} 건너뜀`, error);
      await this.notifier.problem(`${label} - 오늘은 이 신호를 쉽니다.\n${errorText(error)}`);
      return fallback;
    }
  }

  private async activeDay(): Promise<ActiveDay | null> {
    const day = await this.store.getDay(this.clock.now().date);
    return day?.isBusinessDay && day.info ? day as ActiveDay : null;
  }

  // 개장일로 확인된 오늘. 아직 이르거나, 휴장일이거나, 개장 여부를 확인하지 못했으면 null - 그동안은 아무것도 하지 않는다.
  private async today(): Promise<ActiveDay | null> {
    const { date, time } = this.clock.now();
    if (await this.store.getDay(date)) return this.activeDay();
    if (time < PREPARE_FROM || time >= DAY_END || !this.canRun(`${date}/prepare`)) return null;
    try {
      await this.prepare(date);
    } catch (error) {
      await this.reportFailure(`${date}/prepare`, '오늘이 개장일인지 확인하지 못했습니다. 확인될 때까지 매매하지 않고 30초마다 다시 시도합니다.', error);
    }
    return this.activeDay();
  }

  private async prepare(date: string) {
    const closedDay = { date, isBusinessDay: false, info: null, equity: null, tasks: {}, plan: null, breadth: null };
    const weekday = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)))).getUTCDay();
    const days = weekday === 0 || weekday === 6 ? null : await this.data.tradingDays(date);
    if (!days?.isBusinessDay) {
      await this.store.saveDay(closedDay);
      console.log(`[signals] ${date} 휴장일 - 쉼`);
      return;
    }
    const [ next ] = days.nextDays;
    const info: DayInfo = {
      hours: marketHours(date, days.prevDay),
      prevDay: days.prevDay,
      prevPrevDay: days.prevPrevDay,
      nextDays: days.nextDays,
      nextLateOpen: next === undefined || marketHours(next, date).lateOpen,
    };
    await this.store.saveDay({ ...closedDay, isBusinessDay: true, info });
    this.seenNews.clear();
    console.log(`[signals] ${date} 개장일 - 장 ${info.hours.open}~${info.hours.close}`);
  }

  // 서버가 꺼져 있던 사이의 주문을 마무리하고 오늘 예산을 정한다. 안 되는 동안은 사지 않을 뿐 파는 것은 계속한다.
  private async account(day: ActiveDay) {
    await this.ledger.expireOpenOrders(day.info.prevDay);
    const equity = await this.data.equity();
    await this.updateDay(day, () => ({ equity }));
    console.log(`[signals] 평가금액 ${equity.toLocaleString('ko-KR')}원`);
  }

  private async prepareIndexModel(day: ActiveDay) {
    const history = await this.data.kosdaqHistory(day.date);
    if (history.length === 0) throw new Error('코스닥150 일봉 없음');
    const indexOpen = fitIndexOpen(history, await this.data.spyHistory(history[0].date), day.date);
    await this.updateDay(day, (latest) => ({ info: { ...(latest.info ?? day.info), indexOpen } }));
  }

  private async refreshBars(lastDay: string) {
    await this.data.refreshBars(lastDay);
    this.barsLoadedOn = ''; // 새로 받은 일봉을 다시 읽게 한다
  }

  private async history(): Promise<Map<string, Bar[]>> {
    const { date } = this.clock.now();
    if (this.barsLoadedOn !== date) {
      this.bars = new Map((await this.store.loadBars()).map((row) => [ row.code, row.bars ]));
      this.barsLoadedOn = date;
    }
    return this.bars;
  }

  // 신호를 껐거나, 칸이 찼거나, 오늘 이미 처리한 종목이면 null. leaving: 같은 동시호가에 팔려서 칸을 비우는 포지션.
  private async openPosition(day: ActiveDay, plan: BuyPlan, leaving = new Set<number>()): Promise<SignalPositionRow | null> {
    if (!day.equity || !await this.store.isTradingEnabled()) return null;
    const setting = (await this.store.getSettings())[plan.strategy];
    if (setting.mode === 'off') return null;
    const existing = (await this.store.positionsOf(plan.strategy, day.date)).find((p) => p.code === plan.code);
    if (existing) {
      // 앞서 실패해 주문을 못 낸 채 남은 것이면 이어서 낸다.
      const unsent = existing.status === 'buying' && (await this.store.ordersOf(existing.id)).length === 0;
      return unsent ? existing : null;
    }
    const { slots } = SIGNALS[plan.strategy];
    const occupied = (await this.store.activePositions()).filter((p) => p.strategy === plan.strategy && !leaving.has(p.id) && p.status !== 'selling');
    if (occupied.length >= slots) return null;
    const qty = sizeOrder(day.equity, setting, slots, plan);
    return qty > 0 ? this.ledger.createBuying(plan, setting.mode, qty) : null;
  }

  // 같은 동시호가에 파는 것과 사는 것을 함께 낸다. 두 신호가 같은 종목을 반대로 거래하면 겹치는 만큼은 장부에서만 넘긴다.
  private async auction(day: ActiveDay, phase: 'open' | 'close', sells: SignalPositionRow[], plans: BuyPlan[]) {
    const leaving = new Set(sells.map((p) => p.id));
    const buys: SignalPositionRow[] = [];
    const failures: unknown[] = [];
    const keepGoing = (error: unknown) => {
      failures.push(error);
    };
    await eachSafely(plans, async (plan) => {
      const position = await this.openPosition(day, plan, leaving);
      if (position) buys.push(position);
    }).catch(keepGoing);
    const isLive = (p: SignalPositionRow) => p.mode === 'live';
    const legs = netLegs(
      sells.filter(isLive).map((p) => ({ id: p.id, code: p.code, qty: p.qty - p.exitQty })),
      buys.filter(isLive).map((p) => ({ id: p.id, code: p.code, qty: p.plannedQty })),
    );
    const reason = phase === 'open' ? '시가 매도' : '종가 매도';
    await eachSafely(sells, (p) => this.ledger.sell(p, phase, reason, legs.sells.find((leg) => leg.id === p.id))).catch(keepGoing);
    await eachSafely(buys, async (p) => {
      // 파는 쪽이 실제로 넘긴 만큼만 받는다 - 그쪽 기록이 실패했으면 전부 주문해야 장부와 계좌가 맞는다.
      const transfers = (await this.store.ordersOn(day.date)).filter((o) => o.kind === 'transfer' && o.phase === phase && o.code === p.code);
      const available = transfers.reduce((sum, o) => sum + (o.side === 'sell' ? o.qty : -o.qty), 0);
      const transferQty = isLive(p) ? Math.min(available, p.plannedQty) : 0;
      await this.ledger.buy(p, phase, { transferQty, orderQty: p.plannedQty - transferQty });
    }).catch(keepGoing);
    // 낼 수 있는 주문은 다 낸 뒤에 실패를 알려 작업을 다시 돌린다 - 이미 낸 것은 건너뛰고 못 낸 것만 다시 낸다.
    if (failures.length > 0) throw failures[0];
  }

  // ---- 08:50 시가 동시호가: 밤새 든 것 팔기 + 유상증자 일정 사기 ----
  private async openOrders(day: ActiveDay) {
    const sells = (await this.store.activePositions()).filter((p) => p.status === 'holding' && isDueAtOpen(p, day.date));
    // 매도는 어떤 경우에도 나가야 하므로 08:55부터는 매수 없이 진행한다.
    const plans = await this.orSkip(shiftTime(day.info.hours.open, -5 * MINUTE), '유상증자 일정 확인 실패', [], () => this.rightsPlans(day));
    await this.auction(day, 'open', sells, plans);
  }

  private async rightsPlans(day: ActiveDay): Promise<BuyPlan[]> {
    if (day.equity === null) throw new Error('계좌 평가금액을 아직 확인하지 못함');
    const [ capital, listInfo ] = await Promise.all([ this.data.paidInCapital(day.date), this.data.listInfo(day.date) ]);
    const listings = findRightsListings(day.date, listInfo, capital);
    const afterEnd = findRightsAfterSubscription(day.info.prevDay, day.info.prevPrevDay, capital);
    const codes = [ ...new Set([ ...listings, ...afterEnd ].map((ref) => ref.code)) ];
    if (codes.length === 0) return [];

    const history = await this.history();
    if (history.size === 0) throw new Error('일봉을 아직 받지 못함');
    const quotes = await this.gateway.quotes(codes);
    const toPlan = (ref: StockRef, kind: string, exit: Pick<BuyPlan, 'dueDate' | 'dueAt' | 'stopPct'>): BuyPlan => ({
      strategy: 'rights',
      code: ref.code,
      name: ref.name,
      refPrice: quotes.get(ref.code)?.base ?? 0,
      avgAmount20: pastAmount20(history.get(ref.code), day.date),
      meta: { kind },
      ...exit,
    });
    // 산 날을 1일째로 세어 7거래일째 종가.
    const holdUntil = day.info.nextDays[RIGHTS_HOLD_DAYS - 2] ?? day.info.nextDays[day.info.nextDays.length - 1];
    return [
      ...listings.map((ref) => toPlan(ref, '신주 상장일', { dueDate: day.date, dueAt: 'close' })),
      ...afterEnd.map((ref) => toPlan(ref, '청약 마감 다음 날', { dueDate: holdUntil, dueAt: 'close', stopPct: STOP_LOSS_PCT })),
    ].filter((plan) => (plan.avgAmount20 ?? 0) >= RIGHTS_MIN_AMOUNT);
  }

  // ---- 08:59:10 코스닥 ETF 시가 방향 ----
  private async indexOpen(day: ActiveDay) {
    if (day.info.hours.lateOpen) return;
    const model = day.info.indexOpen;
    if (!model) throw new Error('회귀 계산이 아직 안 됨');
    if (day.equity === null) throw new Error('계좌 평가금액을 아직 확인하지 못함');
    const expected = await this.data.expectedPrice(KOSDAQ_BASE);
    if (!(expected.price > 0) || !(expected.volume > 0)) throw new Error('코스닥150 예상체결가 없음');
    const { gap, prediction } = predictIndexOpen(model, expected.price);
    console.log(`[signals] 코스닥 ETF 갭 ${gap.toFixed(2)}% SPY ${model.spyReturn.toFixed(2)}% 예측 ${prediction.toFixed(3)}`);
    if (Math.abs(prediction) <= INDEX_OPEN_THRESHOLD) return;
    const code = prediction > 0 ? KOSDAQ_LEVERAGE : KOSDAQ_INVERSE;
    const position = await this.openPosition(day, {
      strategy: 'index_open',
      code,
      name: ETF_NAMES[code],
      refPrice: (await this.gateway.quotes([ code ])).get(code)?.base ?? 0,
      avgAmount20: null,
      dueDate: day.date,
      dueAt: 'close',
      meta: { gap, prediction, spyReturn: model.spyReturn },
    });
    if (!position) return;
    // 응답이 늦어 이미 장이 열렸으면 시가가 아니다 - 검증한 매매가 아니므로 사지 않는다.
    if (this.clock.now().time >= day.info.hours.open) throw new Error('시가 동시호가를 놓침');
    await this.ledger.buy(position, 'open');
  }

  // 시가 동시호가 매수가 거부됐으면(모의계좌 지원 여부 미확인) 장이 열린 직후 한 번만 다시 산다.
  private async retryOpenBuys(day: ActiveDay) {
    for (const key of [ 'rights', 'index_open' ] as SignalKey[]) {
      const missed = (await this.store.positionsOf(key, day.date)).filter((p) => p.status === 'missed' && !p.meta?.retried);
      await eachSafely(missed, async (position) => {
        const rejectedAtOpen = (await this.store.ordersOf(position.id)).some((o) => o.phase === 'open' && o.status === 'rejected');
        if (rejectedAtOpen) await this.ledger.rebuy(position);
      });
    }
  }

  // ---- 공시가 나온 다음 1분: 자사주 매입 ----
  private async buyBuyback(day: ActiveDay, item: PendingBuyback) {
    const amount = pastAmount20((await this.history()).get(item.code), day.date);
    if (amount < BUYBACK_MIN_AMOUNT || amount >= BUYBACK_MAX_AMOUNT) return;
    const quote = (await this.gateway.quotes([ item.code ])).get(item.code);
    if (!quote || quote.volume <= 0 || quote.base < 500 || quote.price >= quote.base * 1.29) return;
    const position = await this.openPosition(day, {
      strategy: 'buyback',
      code: item.code,
      name: quote.name,
      refPrice: quote.ask || quote.price,
      avgAmount20: amount,
      dueDate: day.info.nextDays[0],
      dueAt: 'open',
      stopPct: STOP_LOSS_PCT,
      meta: { title: item.title, disclosedAt: item.disclosedAt },
    });
    if (position) await this.ledger.buy(position, 'intraday');
  }

  // ---- 15:18:30 전 종목 시세로 종가에 살 것 고르기 ----
  private async closeDecision(day: ActiveDay) {
    if (!day.tasks.dailyBars) throw new Error('어제까지의 일봉을 아직 다 받지 못함');
    if (day.equity === null) throw new Error('계좌 평가금액을 아직 확인하지 못함');
    const history = await this.history();
    // 아직 일봉이 하나도 없는 공모주 = 오늘이 첫날이거나 상장 전.
    const giveUpAt = shiftTime(day.info.hours.close, -7 * MINUTE);
    const offers = await this.orSkip(giveUpAt, '공모주 일정 확인 실패', [], () => this.data.publicOffers(day.date));
    const newcomers = offers
      .filter((offer) => !isSpac(offer.isin_name) && !(history.get(offer.sht_cd) ?? []).some((bar) => bar.date < day.date))
      .map((offer) => offer.sht_cd);
    const quotes = await this.gateway.quotes([ ...new Set([ ...history.keys(), ...newcomers, KOSDAQ_LEVERAGE ]) ]);

    const today = new Map<string, Bar[]>();
    history.forEach((bars, code) => {
      const quote = quotes.get(code);
      const merged = quote && appendToday(bars, quote, day.date);
      if (merged) today.set(code, merged);
    });
    if (today.size < history.size * 0.8) throw new Error(`시세를 받은 종목이 적음(${today.size}/${history.size})`);

    const breadth = marketBreadth(today, day.info.prevDay);
    if (!Number.isFinite(breadth)) throw new Error('시장 평균 등락을 계산할 수 없음');
    const percentile = percentileInWindow((await this.store.recentBreadth(day.date)).map((row) => row.value), breadth);
    // 다음 거래일이 10시 개장(수능일, 새해 첫날)이면 밤을 넘기는 매매를 쉰다 - 검증에서 뺀 날이다.
    const plan = day.info.nextLateOpen ? [] : [
      ...this.nightPlans(day, today, quotes),
      ...this.selloffPlans(day, percentile, breadth, quotes),
      ...this.ipoPlans(day, newcomers, quotes),
    ];
    await this.updateDay(day, () => ({ breadth, plan }));
    const names = plan.map((p) => `${SIGNALS[p.strategy].label} ${p.name}`).join(', ');
    console.log(`[signals] 마감 판단: 시장 평균 ${breadth.toFixed(2)}%(하위 ${(percentile * 100).toFixed(0)}%), 매수 후보 ${names || '없음'}`);
  }

  private nightPlans(day: ActiveDay, today: Map<string, Bar[]>, quotes: Map<string, Quote>): BuyPlan[] {
    const reference = today.get('005930');
    if (!reference) throw new Error('거래일 기준 종목(005930) 시세 없음');
    return scoreNight(this.model, today, reference.map((bar) => bar.date)).slice(0, NIGHT_CANDIDATES).map((pick, index) => ({
      strategy: 'night' as const,
      code: pick.code,
      name: quotes.get(pick.code)?.name ?? pick.code,
      refPrice: pick.close,
      avgAmount20: pick.avgAmount20,
      dueDate: day.info.nextDays[0],
      dueAt: 'open' as const,
      meta: { rank: index + 1, score: pick.score, dayReturn: pick.dayReturn },
    }));
  }

  private selloffPlans(day: ActiveDay, percentile: number, breadth: number, quotes: Map<string, Quote>): BuyPlan[] {
    const quote = quotes.get(KOSDAQ_LEVERAGE);
    if (percentile > SELLOFF_PERCENTILE || !quote) return [];
    return [{
      strategy: 'selloff',
      code: KOSDAQ_LEVERAGE,
      name: ETF_NAMES[KOSDAQ_LEVERAGE],
      refPrice: quote.price,
      avgAmount20: null,
      dueDate: day.info.nextDays[0],
      dueAt: 'open',
      meta: { breadth, percentile },
    }];
  }

  private ipoPlans(day: ActiveDay, newcomers: string[], quotes: Map<string, Quote>): BuyPlan[] {
    return newcomers.map((code) => quotes.get(code))
      .filter((quote): quote is Quote => quote !== undefined && quote.volume > 0 && isStrongIpoDay({ open: quote.open, high: quote.high, close: quote.price }))
      .map((quote) => ({
        strategy: 'ipo' as const,
        code: quote.code,
        name: quote.name,
        refPrice: quote.price,
        avgAmount20: null,
        dueDate: day.info.nextDays[0],
        dueAt: 'open' as const,
        meta: { sinceOpen: (quote.price / quote.open - 1) * 100 },
      }));
  }

  // ---- 15:20:15 종가 동시호가 ----
  private async closeOrders(day: ActiveDay) {
    const sells = (await this.store.activePositions()).filter((p) => p.status === 'holding' && p.dueDate === day.date && p.dueAt === 'close');
    await this.auction(day, 'close', sells, day.plan ?? []);
  }

  // ---- 15:40 하루 정리 ----
  private async finishOrders(day: ActiveDay) {
    await this.ledger.settle({ opened: true, closed: true });
    await this.ledger.expireOpenOrders(day.date);
  }

  private async report(day: ActiveDay) {
    await this.finishOrders(day);
    const orders = await this.store.ordersOn(day.date);
    const count = (side: string) => new Set(orders.filter((o) => o.side === side && o.filledQty > 0).map((o) => o.positionId)).size;
    const lines = (await this.store.stats()).map((stat) => {
      const label = `${SIGNALS[stat.strategy].label}${stat.mode === 'virtual' ? '(가상)' : ''}`;
      return `${label}: 누적 ${stat.count}건, 승률 ${((stat.wins / stat.count) * 100).toFixed(0)}%, 건당 ${(stat.returnSum / stat.count).toFixed(2)}%, 손익 ${stat.pnl.toLocaleString('ko-KR')}원`;
    });
    await this.notifier.report([ `신호 매매 마감 - 매수 ${count('buy')}건 / 매도 ${count('sell')}건`, ...lines ].join('\n'));
  }

  // ---- 19:50 대체거래소 저녁 급락 ----
  private async evening(day: ActiveDay) {
    if (day.info.nextLateOpen) return;
    const candidates = [ ...await this.history() ].filter(([ , bars ]) => bars[bars.length - 1]?.date === day.date)
      .map(([ code, bars ]) => ({ code, close: bars[bars.length - 1].close, amount: average(bars.slice(-20).map((bar) => bar.amount)) }))
      .filter((c) => c.close >= 1000 && c.amount >= 3e9);
    if (candidates.length === 0) throw new Error('오늘 일봉이 아직 없음');
    const quotes = await this.gateway.quotes(candidates.map((c) => c.code), 'NX');
    const drops = candidates.flatMap((c) => {
      const quote = quotes.get(c.code);
      return quote && quote.volume > 0 && quote.ask > 0 && isEveningDrop(c.close, quote.price, c.amount) ? [{ ...c, quote }] : [];
    }).sort((a, b) => a.quote.price / a.close - b.quote.price / b.close);
    await eachSafely(drops, async (drop) => {
      const position = await this.openPosition(day, {
        strategy: 'evening',
        code: drop.code,
        name: drop.quote.name,
        refPrice: drop.quote.ask,
        avgAmount20: drop.amount,
        dueDate: day.info.nextDays[0],
        dueAt: 'open',
        meta: { krxClose: drop.close, nxtPrice: drop.quote.price },
      });
      if (position) await this.ledger.buy(position, 'evening', undefined, drop.quote.ask);
    });
  }

}