import { Bar } from './night-score';
import { Quote } from './types';

import { DailyBarItem } from '../kis/types';

export const toDate8 = (date: Date) => date.toISOString().slice(0, 10).replace(/-/g, '');

export function addDays(date8: string, days: number) {
  return toDate8(new Date(Date.UTC(Number(date8.slice(0, 4)), Number(date8.slice(4, 6)) - 1, Number(date8.slice(6, 8)) + days)));
}

// KIS 일봉(최신순) -> 오래된 것부터. 거래가 없던 날(거래정지)은 뺀다.
export function toBars(rows: DailyBarItem[]): Bar[] {
  return rows.map((row) => ({
    date: row.stck_bsop_date,
    open: Number(row.stck_oprc),
    high: Number(row.stck_hgpr),
    low: Number(row.stck_lwpr),
    close: Number(row.stck_clpr),
    volume: Number(row.acml_vol),
    amount: Number(row.acml_tr_pbmn),
  })).filter((bar) => bar.volume > 0 && bar.open > 0).sort((a, b) => a.date.localeCompare(b.date));
}

// 오늘 시세를 일봉 뒤에 붙인다. 오늘 권리락 등으로 기준가가 바뀐 종목은 과거 가격을 기준가에 맞춘다(수정주가와 같은 효과).
export function appendToday(history: Bar[], quote: Quote, today: string): Bar[] | null {
  if (quote.volume <= 0 || quote.open <= 0 || quote.price <= 0) return null;
  const past = history.filter((bar) => bar.date < today);
  const last = past[past.length - 1];
  const factor = last && quote.base > 0 ? quote.base / last.close : 1;
  const adjusted = Math.abs(factor - 1) < 0.001 ? past : past.map((bar) => ({ ...bar, open: bar.open * factor, high: bar.high * factor, low: bar.low * factor, close: bar.close * factor, volume: bar.volume / factor }));
  return [ ...adjusted, { date: today, open: quote.open, high: quote.high, low: quote.low, close: quote.price, volume: quote.volume, amount: quote.amount }];
}