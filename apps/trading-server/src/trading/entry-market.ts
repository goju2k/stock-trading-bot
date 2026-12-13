import { fetchAskingPrice, fetchConclusion } from '../kis';
import { AskingPriceItem, ConclusionItem } from '../kis/types';

// 매수 판단 순간의 호가 잔량·체결강도 스냅샷(2026-12-13, 회고용 - 아직 매수 조건으로 쓰지 않는다).
// "급등을 가려내는 조건"을 찾으려는데 지금 쓰는 값(순위표 상승률/거래량, 분봉)만으로는 부족하고,
// 호가/체결강도는 KIS가 과거 값을 주지 않아 지금부터 쌓아야 검증할 수 있다.
// 매수 주문과 동시에 시작하고 기다리지 않는다(execute-buy.ts) - 매수가 늦어지면 안 되므로.

const LEVELS = 5;

export interface EntryMarketSnapshot {
  at: string; // 스냅샷 시작 시각(ISO)
  totalAsk: number | null; // 총 매도잔량
  totalBid: number | null; // 총 매수잔량
  asks: [number, number][]; // [가격, 잔량] 1~5호가
  bids: [number, number][];
  strength: number | null; // 당일 체결강도(가장 최근 체결 행 기준)
  ticks: [string, number, number, string][]; // 최근 체결 [HHMMSS, 가격, 체결량, 전일대비 부호] 최신순 최대 30건
}

const num = (v: string | undefined) => {
  const n = Number(v);
  return v === undefined || v === '' || !Number.isFinite(n) ? null : n;
};

export function buildEntryMarket(at: Date, book: AskingPriceItem | undefined, ticks: ConclusionItem[]): EntryMarketSnapshot {
  const levels = (side: 'askp' | 'bidp') => Array.from({ length: LEVELS }, (_, i) => [
    num(book?.[`${side}${i + 1}`]) ?? 0, num(book?.[`${side}_rsqn${i + 1}`]) ?? 0,
  ] as [number, number]);
  return {
    at: at.toISOString(),
    totalAsk: num(book?.total_askp_rsqn),
    totalBid: num(book?.total_bidp_rsqn),
    asks: book ? levels('askp') : [],
    bids: book ? levels('bidp') : [],
    strength: num(ticks[0]?.tday_rltv),
    ticks: ticks.map((t) => [ t.stck_cntg_hour, num(t.stck_prpr) ?? 0, num(t.cntg_vol) ?? 0, t.prdy_vrss_sign ]),
  };
}

// 실패해도 매수에 영향이 없도록 절대 throw하지 않는다 - 둘 다 실패하면 null.
export async function captureEntryMarket(code: string): Promise<EntryMarketSnapshot | null> {
  const at = new Date();
  const [ book, ticks ] = await Promise.allSettled([ fetchAskingPrice(code), fetchConclusion(code) ]);
  if (book.status === 'rejected' && ticks.status === 'rejected') {
    console.error(`[entry-market:${code}] snapshot failed`, book.reason);
    return null;
  }
  return buildEntryMarket(
    at,
    book.status === 'fulfilled' ? book.value : undefined,
    ticks.status === 'fulfilled' ? ticks.value : [],
  );
}