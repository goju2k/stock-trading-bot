/* eslint-disable no-restricted-syntax, no-await-in-loop --
   모의계좌는 1.1초에 1건이고 장부 기록은 순서가 중요해서 일부러 하나씩 처리한다. */
import { SIGNALS } from './definitions';
import { NettedLeg } from './rules';
import {
  BrokerOrder, BuyPlan, Clock, Gateway, Notifier, OrderKind, OrderPhase, OrderResult, OrderSide,
  SignalOrderRow, SignalPositionRow, SignalStore, StrategySetting,
} from './types';

import { eachSafely, errorText } from '../lib/errors';

// 신호 매매의 장부. 잔고 조회는 같은 종목을 합쳐서 돌려주므로 쓰지 않고, 주문 하나하나의 체결을 포지션에 붙인다.

// 거래가 적은 종목에서 가격을 밀지 않도록 주문 금액을 20일 평균 거래대금의 이 비율로 제한한다.
const MAX_SHARE_OF_AMOUNT = 0.02;
// 하루에 같은 포지션을 다시 팔아 보는 최대 횟수(거래정지 종목 등에서 주문을 무한히 넣지 않게).
const MAX_SELL_ATTEMPTS_PER_DAY = 5;
// '보내는 중' 기록만 남고 결과를 못 적은 주문(재시작 등)을 이 시간 뒤에 증권사 주문 내역에서 찾는다.
const SENDING_TIMEOUT_MS = 30_000;

export function sizeOrder(equity: number, setting: StrategySetting, slots: number, plan: Pick<BuyPlan, 'refPrice' | 'avgAmount20'>) {
  const perSlot = (equity * setting.budgetPct) / 100 / slots;
  const cap = plan.avgAmount20 === null ? perSlot : Math.min(perSlot, plan.avgAmount20 * MAX_SHARE_OF_AMOUNT);
  return plan.refPrice > 0 ? Math.floor(cap / plan.refPrice) : 0;
}

export function summarizeFills(orders: SignalOrderRow[], side: OrderSide) {
  const fills = orders.filter((o) => o.side === side && o.filledQty > 0 && o.avgPrice !== null);
  const qty = fills.reduce((sum, o) => sum + o.filledQty, 0);
  const amount = fills.reduce((sum, o) => sum + o.filledQty * (o.avgPrice ?? 0), 0);
  return { qty, price: qty > 0 ? amount / qty : null };
}

const sameOrderNo = (a: string, b: string) => a.replace(/^0+/, '') === b.replace(/^0+/, '');

export class SignalLedger {

  // 지금 주문을 내는 중인 포지션. 두 곳(손절 감시, 마감 매도)에서 동시에 팔지 않게 하고, 체결 반영이 주문을 절반만 낸
  // 상태를 보고 결론을 내리지 않게 한다.
  private readonly busy = new Set<number>();

  // 체결 반영과 마감 정리는 동시에 돌지 않는다 - 같은 체결을 두 번 알리게 된다.
  private settling: Promise<unknown> = Promise.resolve();

  // eslint-disable-next-line no-useless-constructor
  constructor(
    private readonly store: SignalStore,
    private readonly gateway: Gateway,
    private readonly notifier: Notifier,
    private readonly clock: Clock,
  // eslint-disable-next-line no-empty-function
  ) {}

  createBuying(plan: BuyPlan, mode: SignalPositionRow['mode'], plannedQty: number) {
    return this.store.createPosition({
      strategy: plan.strategy,
      mode,
      code: plan.code,
      name: plan.name,
      status: 'buying',
      entryDate: this.clock.now().date,
      dueDate: plan.dueDate,
      dueAt: plan.dueAt,
      stopPct: plan.stopPct ?? null,
      plannedQty,
      qty: 0,
      entryPrice: null,
      exitQty: 0,
      exitPrice: null,
      exitReason: null,
      returnPct: null,
      pnl: null,
      meta: plan.meta ?? null,
      closedAt: null,
    });
  }

  async buy(position: SignalPositionRow, phase: OrderPhase, leg?: Pick<NettedLeg, 'transferQty' | 'orderQty'>, limitPrice?: number) {
    this.busy.add(position.id);
    try {
      await this.place(position, 'buy', phase, leg ?? { transferQty: 0, orderQty: position.plannedQty }, limitPrice);
      await this.recompute(position.id);
    } finally {
      this.busy.delete(position.id);
    }
  }

  // 거부돼서 '못 삼'으로 끝난 매수를 장중에 다시 낸다.
  async rebuy(position: SignalPositionRow) {
    this.busy.add(position.id);
    try {
      const meta = { ...position.meta, retried: true, openMessage: position.exitReason };
      await this.store.updatePosition(position.id, { status: 'buying', closedAt: null, exitReason: null, meta });
      await this.buy(position, 'intraday');
    } finally {
      this.busy.delete(position.id);
    }
  }

  // 남은 수량 전부를 판다. 이미 파는 중이면 아무것도 하지 않는다.
  async sell(position: SignalPositionRow, phase: OrderPhase, reason: string, leg?: Pick<NettedLeg, 'transferQty' | 'orderQty'>) {
    if (this.busy.has(position.id)) return;
    this.busy.add(position.id);
    try {
      const current = (await this.store.activePositions()).find((p) => p.id === position.id);
      if (!current || current.status !== 'holding') return;
      const remaining = current.qty - current.exitQty;
      if (remaining <= 0) return;
      const { date } = this.clock.now();
      const attempts = (await this.store.ordersOf(position.id)).filter((o) => o.side === 'sell' && o.date === date).length;
      if (attempts >= MAX_SELL_ATTEMPTS_PER_DAY) return;
      await this.store.updatePosition(position.id, { status: 'selling', exitReason: reason });
      await this.place(current, 'sell', phase, leg ?? { transferQty: 0, orderQty: remaining });
      await this.recompute(position.id);
      if (attempts + 1 === MAX_SELL_ATTEMPTS_PER_DAY) {
        await this.notifier.problem(`${current.name}(${current.code}) 매도를 오늘 ${MAX_SELL_ATTEMPTS_PER_DAY}번 시도했습니다. 다음 거래일에 다시 시도합니다.`);
      }
    } finally {
      this.busy.delete(position.id);
    }
  }

  private exclusively(run: () => Promise<void>) {
    const next = this.settling.catch(() => undefined).then(run);
    this.settling = next.catch(() => undefined);
    return next;
  }

  settle(marketState: { opened: boolean; closed: boolean; }) {
    return this.exclusively(() => this.settleOnce(marketState));
  }

  expireOpenOrders(throughDate: string) {
    return this.exclusively(() => this.expireOnce(throughDate));
  }

  // throughDate까지의 남은 주문을 마무리한다 - 당일 주문은 다음 날로 넘어가지 않는다. 서버가 꺼져 있던 사이의 체결을
  // 놓치지 않게 그 날짜의 주문 내역을 먼저 확인한다.
  private async expireOnce(throughDate: string) {
    const remaining = async () => (await this.store.openOrders()).filter((o) => o.date <= throughDate);
    const live = (await remaining()).filter((o) => o.kind === 'live');
    await eachSafely(new Set(live.map((o) => o.date)), (date) => this.matchBrokerOrders(live.filter((o) => o.date === date), date));
    await eachSafely(await remaining(), (order) => this.store.updateOrder(order.id, { status: 'expired' }));
    // 주문을 내기 직전에 서버가 죽어 주문 기록 없이 '매수 중'으로 남은 것도 여기서 풀린다.
    const unsettled = (await this.store.activePositions()).filter((p) => p.status !== 'holding' && p.entryDate <= throughDate && !this.busy.has(p.id));
    await eachSafely(unsettled, (p) => this.recompute(p.id));
  }

  // 종목별로 이 장부가 갖고 있거나 방금 주문한 수량. 급등주 매매의 09:00 잔고 정리가 건드리지 않게 뺀다.
  async reservedQty() {
    const reserved = new Map<string, number>();
    (await this.store.activePositions()).filter((p) => p.mode === 'live').forEach((p) => {
      const held = p.status === 'buying' ? Math.max(p.plannedQty, p.qty) : p.qty;
      reserved.set(p.code, (reserved.get(p.code) ?? 0) + held - p.exitQty);
    });
    return reserved;
  }

  private async place(position: SignalPositionRow, side: OrderSide, phase: OrderPhase, leg: Pick<NettedLeg, 'transferQty' | 'orderQty'>, limitPrice?: number) {
    const base = { positionId: position.id, side, date: this.clock.now().date, phase, code: position.code, orderNo: null, filledQty: 0, avgPrice: null, message: null };
    // 마지막 안전장치 - 개장일로 확인된 날이 아니면 어떤 경로로 왔든 주문을 내지 않는다.
    if (position.mode === 'live' && !(await this.store.getDay(base.date))?.isBusinessDay) throw new Error('개장일로 확인되지 않아 주문을 내지 않았습니다');
    if (leg.transferQty > 0) await this.store.createOrder({ ...base, kind: 'transfer', qty: leg.transferQty, status: 'sent' });
    if (leg.orderQty <= 0) return;

    const kind: OrderKind = position.mode === 'live' ? 'live' : 'virtual';
    if (kind === 'virtual') {
      const order = await this.store.createOrder({ ...base, kind, qty: leg.orderQty, status: 'sent' });
      if (phase === 'intraday' || phase === 'evening') await this.fillFromQuote(order);
      return;
    }

    // 주문을 보내기 전에 기록부터 남긴다 - 보내고 나서 서버가 죽어도 장부에서 사라지지 않는다.
    const order = await this.store.createOrder({ ...base, kind, qty: leg.orderQty, status: 'sending' });
    let result: OrderResult;
    try {
      result = limitPrice === undefined
        ? await this.gateway.marketOrder(side, position.code, leg.orderQty)
        : await this.gateway.nxtLimitBuy(position.code, leg.orderQty, limitPrice);
    } catch (error) {
      // 응답을 못 받았을 뿐 접수됐을 수 있다 - 'sending'으로 두고 settle()이 주문 내역에서 확인한다.
      await this.store.updateOrder(order.id, { message: errorText(error) });
      return;
    }
    await this.store.updateOrder(order.id, { status: result.ok ? 'sent' : 'rejected', orderNo: result.orderNo, message: result.message });
  }

  private async settleOnce({ opened, closed }: { opened: boolean; closed: boolean; }) {
    const { date } = this.clock.now();
    // 동시호가 전에는 체결이 있을 수 없다.
    const due = (await this.store.openOrders()).filter((o) => o.date === date
      && (o.phase === 'intraday' || o.phase === 'evening' || (o.phase === 'open' ? opened : closed)));

    const live = due.filter((o) => o.kind === 'live');
    // 하나가 실패해도 나머지 체결은 반영한다.
    await eachSafely([
      async () => {
        if (live.length > 0) await this.matchBrokerOrders(live, date);
      },
      ...due.filter((o) => o.kind !== 'live').map((order) => () => this.fillFromQuote(order)),
      () => this.recomputeUnsettled(),
    ], (step) => step());
  }

  // 주문의 체결은 적었는데 포지션에 반영하기 전에 오류가 났던 것까지 다시 맞춘다. 매수 주문이 아직 하나도 없는 것은
  // 동시호가에서 자기 차례를 기다리는 중이라 건드리지 않는다.
  private async recomputeUnsettled() {
    const unsettled = (await this.store.activePositions()).filter((p) => p.status !== 'holding' && !this.busy.has(p.id));
    await eachSafely(unsettled, async (position) => {
      if ((await this.store.ordersOf(position.id)).length > 0 && !this.busy.has(position.id)) await this.recompute(position.id);
    });
  }

  private async matchBrokerOrders(orders: SignalOrderRow[], date: string) {
    const brokerOrders = await this.gateway.dailyOrders(date);
    const known = (await this.store.ordersOn(date)).map((o) => o.orderNo).filter((no): no is string => no !== null);
    const claimed = new Set<string>();

    await eachSafely(orders, async (order) => {
      let match: BrokerOrder | undefined;
      if (order.orderNo) {
        const { orderNo } = order;
        match = brokerOrders.find((b) => sameOrderNo(b.orderNo, orderNo));
      } else if (Date.now() - order.createdAt.getTime() > SENDING_TIMEOUT_MS) {
        match = brokerOrders.find((b) => b.code === order.code && b.side === order.side && b.qty === order.qty
          && !claimed.has(b.orderNo) && !known.some((no) => sameOrderNo(no, b.orderNo)));
        if (!match) await this.store.updateOrder(order.id, { status: 'rejected', message: order.message ?? '증권사 주문 내역에 없음' });
        else claimed.add(match.orderNo);
      }
      if (match) {
        // 수량은 있는데 값이 없으면 아직 집계 중인 응답이다 - 다음 확인 때 다시 본다.
        if (!Number.isFinite(match.filledQty) || (match.filledQty > 0 && !(match.avgPrice > 0))) return;
        const filled = match.filledQty >= order.qty;
        let status: SignalOrderRow['status'] = 'sent';
        if (filled) status = 'filled';
        else if (match.dead) status = 'rejected';
        await this.store.updateOrder(order.id, {
          orderNo: match.orderNo,
          filledQty: match.filledQty,
          avgPrice: match.filledQty > 0 ? match.avgPrice : null,
          status,
        });
      }
    });
  }

  // 가상 기록과 신호끼리 넘긴 수량은 그 시점의 시세로 체결된 것으로 적는다.
  private async fillFromQuote(order: SignalOrderRow) {
    const quote = (await this.gateway.quotes([ order.code ], order.phase === 'evening' ? 'NX' : 'J')).get(order.code);
    if (!quote || quote.volume <= 0) return;
    const immediate = (order.side === 'buy' ? quote.ask : quote.bid) || quote.price;
    const price = { open: quote.open, close: quote.price, intraday: immediate, evening: immediate }[order.phase];
    if (price > 0) await this.store.updateOrder(order.id, { filledQty: order.qty, avgPrice: price, status: 'filled' });
  }

  // 주문들의 체결을 모아 포지션 상태를 다시 계산한다.
  private async recompute(positionId: number) {
    const position = (await this.store.activePositions()).find((p) => p.id === positionId);
    if (!position) return;
    const orders = await this.store.ordersOf(positionId);
    const bought = summarizeFills(orders, 'buy');
    const sold = summarizeFills(orders, 'sell');
    const pending = (side: OrderSide) => orders.some((o) => o.side === side && (o.status === 'sending' || o.status === 'sent'));
    const update: Partial<SignalPositionRow> = { qty: bought.qty, entryPrice: bought.price, exitQty: sold.qty, exitPrice: sold.price };

    if (position.status === 'buying') {
      if (pending('buy')) {
        await this.store.updatePosition(positionId, update);
        return;
      }
      if (bought.qty === 0) {
        const reason = orders.filter((o) => o.side === 'buy').pop()?.message ?? null;
        await this.store.updatePosition(positionId, { ...update, status: 'missed', exitReason: reason, closedAt: new Date() });
        return;
      }
      await this.store.updatePosition(positionId, { ...update, status: 'holding' });
      await this.notifier.bought({ ...position, ...update, status: 'holding' });
      return;
    }

    if (position.status !== 'selling') return;
    if (sold.qty >= bought.qty && bought.price !== null && sold.price !== null) {
      const returnPct = (sold.price / bought.price - 1) * 100 - SIGNALS[position.strategy].costPct;
      const done = { ...update, status: 'done' as const, returnPct, pnl: Math.round((bought.qty * bought.price * returnPct) / 100), closedAt: new Date() };
      await this.store.updatePosition(positionId, done);
      await this.notifier.sold({ ...position, ...done });
      return;
    }
    // 주문이 거부되거나 일부만 체결된 채 끝났으면 다시 보유 상태로 돌려 다음 매도가 집어 가게 한다.
    await this.store.updatePosition(positionId, { ...update, status: pending('sell') ? 'selling' : 'holding' });
  }

}