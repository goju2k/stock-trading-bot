import { SignalModel } from './model';

// 밤사이 매매 점수. tools/strategy-lab/night_refine.py + night_group.py와 같은 계산이어야 한다
// (대조: signals/parity.ts). 특징마다 그날 후보끼리 순위를 10칸으로 나누고 칸별 가중치를 더한다.
export interface Bar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number; // 거래대금(원)
}

export interface NightCandidate {
  code: string;
  score: number;
  close: number;
  dayReturn: number; // %
  avgAmount20: number;
}

const MIN_PRICE = 1000;
const MIN_AVG_AMOUNT = 3e9;
const PEER_MIN_AVG_AMOUNT = 1e9;
// 시장 폭·무리 계산에서 이보다 크게 움직인 값은 액면 변경 등 자료 오류로 본다.
const MAX_DAILY_MOVE = 31;

const clip = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

const mean = (values: number[]) => (values.length === 0 ? NaN : values.reduce((sum, v) => sum + v, 0) / values.length);

function stdev(values: number[]) {
  if (values.length < 2) return NaN;
  const avg = mean(values);
  return Math.sqrt(values.reduce((sum, v) => sum + (v - avg) ** 2, 0) / (values.length - 1));
}

// 끝에서 size개 중 유효한 값만. 유효한 값이 minCount보다 적으면 빈 배열(= 값 없음).
function tail(values: number[], size: number, minCount: number) {
  const window = values.slice(-size).filter(Number.isFinite);
  return window.length >= minCount ? window : [];
}

// 순위 백분율(동점은 평균 순위)을 0~9칸으로. 값이 없으면 가운데(5).
export function toDeciles(values: number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).filter((x) => Number.isFinite(x.value)).sort((a, b) => a.value - b.value);
  const result = new Array<number>(values.length).fill(5);
  for (let start = 0; start < order.length;) {
    let end = start;
    while (end + 1 < order.length && order[end + 1].value === order[start].value) end += 1;
    const pct = ((start + end) / 2 + 1) / order.length;
    for (let i = start; i <= end; i += 1) {
      result[order[i].index] = Math.min(Math.floor(pct * 10), 9);
    }
    start = end + 1;
  }
  return result;
}

interface StockDay {
  code: string;
  market: string;
  close: number;
  dayReturn: number;
  avgAmount20: number;
  features: Record<string, number>;
}

// bars: 오래된 것 -> 오늘 순서. 마지막이 오늘(15시 20분 무렵이면 지금까지의 값).
export function computeStockDay(code: string, market: string, bars: Bar[]): StockDay | null {
  const n = bars.length;
  if (n < 2) return null;
  const today = bars[n - 1];
  const prevClose = bars[n - 2].close;
  const closeAgo = (days: number) => (n - 1 - days >= 0 ? bars[n - 1 - days].close : NaN);
  const dayReturns = bars.map((bar, i) => (i === 0 ? NaN : (bar.close / bars[i - 1].close - 1) * 100));
  const gaps = bars.map((bar, i) => (i === 0 ? NaN : clip((bar.open / bars[i - 1].close - 1) * 100, -20, 20)));
  const intraday = bars.map((bar) => clip((bar.close / bar.open - 1) * 100, -25, 25));
  const before = bars.slice(0, -1);
  const avgAmount20 = mean(tail(bars.map((bar) => bar.amount), 20, 5));
  const priorHighs = tail(before.map((bar) => bar.high), 20, 5);
  const high20 = priorHighs.length > 0 ? Math.max(...priorHighs) : NaN;

  return {
    code,
    market,
    close: today.close,
    dayReturn: dayReturns[n - 1],
    avgAmount20,
    features: {
      당일등락: dayReturns[n - 1],
      종가위치: today.high === today.low ? NaN : (today.close - today.low) / (today.high - today.low),
      시가대비: today.close / today.open - 1,
      거래폭발: today.volume / mean(tail(before.map((bar) => bar.volume), 20, 5)),
      변동폭: today.high / today.low - 1,
      '5일': prevClose / closeAgo(6) - 1,
      '20일': prevClose / closeAgo(21) - 1,
      고점대비: today.close / high20 - 1,
      거래대금: Math.log(avgAmount20),
      오늘갭: gaps[n - 1],
      밤20일: mean(tail(gaps, 20, 10)),
      밤60일: mean(tail(gaps, 60, 20)),
      밤5일: mean(tail(gaps, 5, 3)),
      낮20일: mean(tail(intraday, 20, 10)),
      낮60일: mean(tail(intraday, 60, 20)),
      변동성20: stdev(tail(dayReturns, 20, 10)),
      가격: Math.log(today.close),
      '오늘대금/시총대용': today.amount / avgAmount20,
      '60일': today.close / closeAgo(60) - 1,
    },
  };
}

// 직전 거래일과 비교한 등락(%) - 어제 거래가 없던 종목은 제외한다.
function calendarReturn(bars: Bar[], prevTradingDate: string) {
  const n = bars.length;
  if (n < 2 || bars[n - 2].date !== prevTradingDate) return NaN;
  return (bars[n - 1].close / bars[n - 2].close - 1) * 100;
}

// 전 종목 평균 등락(%, ±15에서 자름) - '급락일 밤'의 판단값. tools/strategy-lab/cross_close.py '평균'.
export function marketBreadth(barsByCode: Map<string, Bar[]>, prevTradingDate: string) {
  const returns: number[] = [];
  barsByCode.forEach((bars) => {
    const value = calendarReturn(bars, prevTradingDate);
    if (Number.isFinite(value) && Math.abs(value) < MAX_DAILY_MOVE) returns.push(clip(value, -15, 15));
  });
  return mean(returns);
}

// 오늘 값이 최근 250일(오늘 포함) 중 하위 몇 %인가(동점은 평균 순위).
export function percentileInWindow(history: number[], today: number, window = 250) {
  const values = [ ...history.slice(-(window - 1)), today ];
  const below = values.filter((v) => v < today).length;
  const same = values.filter((v) => v === today).length;
  return (below + (same + 1) / 2) / values.length;
}

// 비슷한 10종목의 오늘 평균 초과등락(G)과 그중 +3%를 넘은 비율(G1).
function computePeers(model: SignalModel, barsByCode: Map<string, Bar[]>, tradingDates: string[]) {
  const prevTradingDate = tradingDates[tradingDates.length - 2];
  const windowStart = tradingDates[tradingDates.length - 20];
  const returns = new Map<string, number>();
  const liquid: number[] = [];
  barsByCode.forEach((bars, code) => {
    const value = calendarReturn(bars, prevTradingDate);
    if (!Number.isFinite(value)) return;
    const clipped = clip(value, -30, 30);
    returns.set(code, clipped);
    const last20 = bars.slice(-20);
    const isLiquid = last20.length === 20 && last20[0].date === windowStart
      && mean(last20.map((bar) => bar.amount)) >= PEER_MIN_AVG_AMOUNT && bars[bars.length - 1].close >= MIN_PRICE;
    if (isLiquid) liquid.push(clipped);
  });
  const market = mean(liquid);
  const excess = (code: string) => {
    const value = returns.get(code);
    return value === undefined ? 0 : value - market;
  };

  return (code: string) => {
    const peer = model.peers[code];
    if (!peer) return { average: NaN, strongShare: NaN };
    const [ codes, weights ] = peer;
    const values = codes.map(excess);
    const weightSum = weights.reduce((sum, w) => sum + w, 0);
    return {
      average: values.reduce((sum, v, i) => sum + v * weights[i], 0) / weightSum,
      strongShare: values.filter((v) => v > 3).length / values.length,
    };
  };
}

// barsByCode: 전 종목. tradingDates: 최근 거래일(오래된 것 -> 오늘), 20일 이상.
export function scoreNight(model: SignalModel, barsByCode: Map<string, Bar[]>, tradingDates: string[]): NightCandidate[] {
  const today = tradingDates[tradingDates.length - 1];
  const markets = new Map(model.universe.map(([ code, , market ]) => [ code, market ]));

  const days: StockDay[] = [];
  barsByCode.forEach((bars, code) => {
    if (bars.length === 0 || bars[bars.length - 1].date !== today) return;
    const day = computeStockDay(code, markets.get(code) ?? 'K', bars);
    if (!day) return;
    if (day.close >= MIN_PRICE && day.dayReturn < 29 && day.dayReturn > -30.5 && day.avgAmount20 >= MIN_AVG_AMOUNT) days.push(day);
  });
  if (days.length === 0) return [];

  const peersOf = computePeers(model, barsByCode, tradingDates);
  const peers = days.map((day) => peersOf(day.code));
  const market = mean(days.map((day) => day.dayReturn));
  const columns: Record<string, number[]> = {
    무리: toDeciles(peers.map((p) => p.average)),
    '무리3%비율': toDeciles(peers.map((p) => p.strongShare + p.average * 1e-4)),
    '무리-나': toDeciles(peers.map((p, i) => p.average - (days[i].dayReturn - market))),
    무리x나: toDeciles(peers.map((p, i) => (days[i].dayReturn >= 0 && days[i].dayReturn < 5 ? p.average + 100 : p.average))),
    코스닥: days.map((day) => (day.market === 'Q' ? 9 : 0)),
  };
  Object.keys(days[0].features).forEach((name) => {
    columns[name] = toDeciles(days.map((day) => day.features[name]));
  });
  const missing = model.features.filter((name) => !columns[name]);
  if (missing.length > 0) throw new Error(`점수표의 특징을 계산할 수 없음: ${missing.join(', ')}`);

  return days.map((day, i) => ({
    code: day.code,
    score: model.features.reduce((sum, name, f) => sum + model.weights[1 + f * 10 + columns[name][i]], model.weights[0]),
    close: day.close,
    dayReturn: day.dayReturn,
    avgAmount20: day.avgAmount20,
  })).sort((a, b) => b.score - a.score);
}