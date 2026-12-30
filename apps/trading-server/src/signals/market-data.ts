import { addDays, toBars } from './bars';
import { KOSDAQ_BASE } from './definitions';
import { SignalData } from './engine';
import { UsClose } from './index-open';
import { signalModel } from './model';
import { Bar } from './night-score';
import { prismaSignalStore } from './store';

import {
  fetchBusinessDays, fetchDailyBars, fetchExpectedPrice, fetchListInfo, fetchNewsTitles, fetchOverseasDaily, fetchPaidInCapital, fetchPublicOffers,
  inquireBalance,
} from '../kis';

// 거래일 판단용 - 거래정지가 없다시피 한 종목.
const REFERENCE_CODE = '005930';
const REFRESH_CONCURRENCY = 8;
const INDEX_HISTORY_DAYS = 520;
const KEEP_BARS = 100;

async function tradingDays(today: string) {
  const [ past, upcoming ] = await Promise.all([
    fetchDailyBars(REFERENCE_CODE, addDays(today, -30), addDays(today, -1)),
    fetchBusinessDays(today),
  ]);
  const prev = toBars(past).map((bar) => bar.date);
  const open = upcoming.filter((row) => row.opnd_yn === 'Y').map((row) => row.bass_dt);
  if (prev.length < 2 || upcoming[0]?.bass_dt !== today) throw new Error('거래일 조회 결과가 비정상입니다');
  return { isBusinessDay: open[0] === today, prevDay: prev[prev.length - 1], prevPrevDay: prev[prev.length - 2], nextDays: open.filter((d) => d > today) };
}

async function kosdaqHistory(today: string): Promise<Bar[]> {
  let bars: Bar[] = [];
  let to = addDays(today, -1);
  while (bars.length < INDEX_HISTORY_DAYS) {
    // eslint-disable-next-line no-await-in-loop
    const page = toBars(await fetchDailyBars(KOSDAQ_BASE, addDays(to, -140), to));
    if (page.length === 0) break;
    bars = [ ...page, ...bars ];
    to = addDays(page[0].date, -1);
  }
  return bars;
}

async function spyHistory(from: string): Promise<UsClose[]> {
  const closes = new Map<string, number>();
  let base = '';
  for (let page = 0; page < 12; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const rows = await fetchOverseasDaily('AMS', 'SPY', base);
    rows.forEach((row) => closes.set(row.xymd, Number(row.clos)));
    const [ oldest ] = rows.map((row) => row.xymd).sort();
    if (!oldest || oldest <= from) break;
    base = addDays(oldest, -1);
  }
  return [ ...closes ].map(([ date, close ]) => ({ date, close })).filter((row) => row.close > 0).sort((a, b) => a.date.localeCompare(b.date));
}

// 점수표의 전 종목 + 그 뒤에 상장한 공모주. lastDay까지 이미 받은 종목은 건너뛴다.
async function refreshBars(lastDay: string) {
  const offers = await fetchPublicOffers(addDays(lastDay, -120), lastDay);
  const codes = [ ...new Set([ ...signalModel.universe.map(([ code ]) => code), ...offers.map((offer) => offer.sht_cd).filter(Boolean) ]) ];
  const have = new Map((await prismaSignalStore.loadBars()).map((row) => [ row.code, row.asOf ]));
  const todo = codes.filter((code) => (have.get(code) ?? '') < lastDay);
  let saved = 0;
  let failed = 0;
  const worker = async () => {
    for (let code = todo.shift(); code !== undefined; code = todo.shift()) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const bars = toBars(await fetchDailyBars(code, addDays(lastDay, -200), lastDay)).slice(-KEEP_BARS);
        if (bars.length > 0) {
          // eslint-disable-next-line no-await-in-loop
          await prismaSignalStore.saveBars(code, bars);
          saved += 1;
        }
      } catch (error) {
        failed += 1;
        console.error(`[signals] ${code} 일봉 수집 실패`, error);
      }
    }
  };
  await Promise.all(Array.from({ length: REFRESH_CONCURRENCY }, worker));
  console.log(`[signals] 일봉 갱신 ~${lastDay}: 저장 ${saved}, 실패 ${failed}`);
  // 몇 종목 빠지는 것은 괜찮지만 여럿 실패했으면 그날 점수를 믿을 수 없다.
  if (failed > codes.length * 0.05) throw new Error(`일봉 수집 실패가 많음(${failed}/${codes.length})`);
}

export const kisSignalData: SignalData = {
  tradingDays,
  refreshBars,
  kosdaqHistory,
  spyHistory,

  async equity() {
    const { summary } = await inquireBalance();
    const equity = Number(summary?.tot_evlu_amt);
    if (!Number.isFinite(equity) || equity <= 0) throw new Error('계좌 총평가금액을 읽지 못했습니다');
    return Math.round(equity);
  },

  async expectedPrice(code) {
    const row = await fetchExpectedPrice(code);
    return { price: Number(row?.antc_cnpr), volume: Number(row?.antc_vol) };
  },

  news: fetchNewsTitles,

  // 신주는 청약이 끝나고 보통 3주, 길어도 60일 안에 상장된다. 한 번에 100건까지만 오지만 두 달치는 20건 안팎이다.
  paidInCapital: (today) => fetchPaidInCapital(addDays(today, -65), today),
  listInfo: (today) => fetchListInfo(today, today),
  publicOffers: (today) => fetchPublicOffers(addDays(today, -45), today),
};