import { TradingConfig } from '@prisma/client';

import { getTradingConfig } from '../config/trading-config';
import { codeCandidatesForBalanceCode, fetchBusinessDay, inquireBalance, placeMarketOrder, toBalanceCode } from '../kis';
import { getKisEnvConfig } from '../kis/env';
import { nowHHMMSS, todayDateOnly, todayYYYYMMDD } from '../lib/date';
import { getPrisma } from '../lib/prisma';
import { signalLedger } from '../signals';
import {
  TradingRuntime,
  isScannerRunning,
  logTradeEvent,
  resumeOpenWatchers,
  startGapScanner,
  startMarketConditionCache,
  startScanner,
  startViScanner,
  stopForeignInstitutionCache,
  stopGapScanner,
  stopMarketConditionCache,
  stopScanner,
  stopViScanner,
  waitForPendingBuys,
} from '../trading';

// 신규 진입(매수)을 끊는 시각. 2026-12-14부터는 같은 시각에 남은 포지션도 모두 청산하고(일 마감)
// 15분 뒤 세션을 닫는다 - 청산은 수익을 기대하는 행위가 아니라 그날 매매를 끝내는 것이라는 사용자 결정.
// (그 전에는 매수만 먼저 끊고 보유 포지션은 15:15 강제청산까지 계속 관리했다.)
// 2026-11-25 14:30 -> 14:00: 15:15 강제청산까지 간 포지션은 9~11월 모두 승률 18~33%, 건당 -0.7~-0.9%였고,
// 분봉 재시뮬에서 14:00 이후 매수를 빼면 9/10/11월 6개 반기 모두 나았다(달마다 +2.6만/+3.7만/+4.7만,
// 빠지는 매수 9~19건). 시간손절(20~120분)은 달마다 엇갈려서 대신 쓰지 않았다.
// 2026-12-13 14:00 -> 12:00: 10/6~12/11 578건을 현행 매도규칙(익절 1.5%)으로 분봉 재시뮬하면 11:15 이후 매수가
// 4개 기간(약 2.5주씩) 모두 나머지보다 나빴고, 12:00 이전만 남기면 4개 기간 모두 개선(-72k -> +250k, 승률 38 -> 39%).
// 같은 날 targetUpRating 4 -> 7.5(설정값)와 같이 적용 - 둘 다 쓰면 +499k, 승률 43%, 하루 13 -> 6.5건.
export const NEW_ENTRY_CUTOFF_HHMMSS = '120000';

// 09:05~ 열기 재시도(ensureTodaySessionOpen)를 그만두는 시각 - 12:00 일 마감 직전에 여는 건 의미가 없다.
const OPEN_CATCH_UP_CUTOFF_HHMMSS = '115000';

// 익일 09:00 잔여 정리 결과를 전날 기록에 합친다(2026-11-25). 전날 15:15 강제청산은 58주 매도 주문을
// sellQty=58로 기록했는데 41주가 장 마감까지 안 팔려서 다음 날 팔렸고, 예전엔 그 41주 기록으로 통째로
// 덮어써서 전날 체결된 17주의 손익이 사라졌다. 실제 체결 내역은 저장하지 않으므로 근사한다: 전날 기록 중
// 실제로 팔린 수량 = 기록 수량 - 지금 남은 수량, 그 부분의 손익은 기록 손익을 수량 비율로 나눠 쓴다.
export function mergeStaleLiquidation(
  prev: { sellQty: number | null; sellPrice: number | null; pnl: number | null; },
  heldQty: number,
  price: number,
  pnl: number,
) {
  const prevQty = prev.sellQty ?? 0;
  const filledBefore = Math.max(0, prevQty - heldQty);
  if (filledBefore === 0 || prev.pnl === null || prev.sellPrice === null) {
    return { sellQty: heldQty, sellPrice: price, pnl };
  }
  const prevPnl = Math.round(prev.pnl * (filledBefore / prevQty));
  const sellQty = filledBefore + heldQty;
  return {
    sellQty,
    sellPrice: Math.round((prev.sellPrice * filledBefore + price * heldQty) / sellQty),
    pnl: prevPnl + pnl,
  };
}

// 2026-11-05: 쓰지 않는 루프는 띄우지 않는다. vi/gap 스캐너는 꺼져 있어도 3~5초마다 깨어나 설정을
// DB에서 읽고 있었고, 외국인/기관 순매수 캐시는 매수 조건(requireForeignInstitutionNetBuy)이 꺼져
// 있는데도 5분마다 paper로 KIS를 조회했다(paper 레이트리밋 1건/초를 주문/잔고 조회와 나눠 씀).
// - vi/gap: 세션 시작(또는 재시작 복구) 시점 설정이 켜져 있을 때만 띄운다. 장중에 켜면 다음 세션부터
//   반영된다. 둘 다 market-condition(코스피 등락 체크, 현재 비활성)의 isMarketBullish()가 true여야 사므로
//   다시 쓰려면 그것도 같이 켜야 한다.
// - 외국인/기관 캐시: scanner.ts가 requireForeignInstitutionNetBuy가 켜진 틱에서 필요할 때 띄운다.
function startAllScanners(sessionId: number, config: TradingConfig) {
  startMarketConditionCache();
  startScanner(sessionId);
  if (config.viStrategyEnabled) startViScanner(sessionId);
  if (config.gapStrategyEnabled) startGapScanner(sessionId);
}

function stopAllScanners() {
  stopScanner();
  stopViScanner();
  stopGapScanner();
  stopForeignInstitutionCache();
  stopMarketConditionCache();
}

// 09:00 세션 오픈 직전, 계좌에 아직 남아있는 잔여 포지션(전일 이전 세션에서 정상적으로
// 정리되지 못한 건 - done 오탐/누락으로 실제로는 계속 보유 중이던 경우 등)을 전부 시장가로
// 정리한다. 이 계좌는 프로그램매매 전용이라 잔고에 남아있는 건 전부 봇이 산 것으로 간주해도
// 안전하다 - DB 매칭 여부와 무관하게 잔고 전체를 대상으로 한다(계좌를 겸용으로 쓰게 되면 이
// 가정부터 재검토할 것). 대응하는 DB 건이 이미 done으로 잘못 기록돼 있어도(예: 2026-08-04
// inquire-balance 페이지네이션 누락 버그로 오탐 done 처리된 건들) 여기서 실제 잔고 기준으로
// 전부 덮어써서 현행화한다 - 정리 결과는 원래 Order의 sessionId로 기록해서, 이미 발송된 그날
// 리포트는 못 고쳐도 이후 월간 집계 등에서 정확한 데이터를 보게 한다.
// 반환값은 오늘의 startingCash로 쓸 가용현금 - 방금 넣은 매도주문은 아직 체결 반영 전이라
// inquireBalance()가 돌려주는 가용현금에 포함 안 되므로, 전량 체결된다는 전제로 각 정리 대상의
// 평가금액(현재가*수량)을 더해서 추정한다.
async function liquidateStalePositions(): Promise<number | undefined> {
  const prisma = getPrisma();

  try {
    const { holdings, summary } = await inquireBalance();
    const availableCash = Number(summary?.prvs_rcdl_excc_amt) || 0;
    // 신호 매매(src/signals)가 들고 있는 수량은 그쪽 일정대로 팔아야 하므로 뺀다. 매도 주문이 방금 나간 것까지
    // 포함해 넉넉히 빼므로 덜 파는 쪽으로만 틀릴 수 있다.
    const reserved = await signalLedger.reservedQty();
    const liveHoldings = holdings
      .map((h) => ({ ...h, hldg_qty: String(Number(h.hldg_qty) - (reserved.get(h.pdno) ?? 0)) }))
      .filter((h) => Number(h.hldg_qty) > 0);
    // 잔고 pdno엔 ETN의 Q 접두어가 없다 - DB 코드와 비교할 땐 toBalanceCode()로 맞춘다.
    const liveCodes = new Set(liveHoldings.map((h) => h.pdno));

    let estimatedProceeds = 0;
    let liquidatedCount = 0;

    // 1) 잔고에 실제로 남아있는 건 전부 매도. 개별 종목마다 디스코드 알림을 보내면 정리 대상이
    //    많은 날(예: 2026-08-04, 134건) 채널이 도배되므로 notify:false로 DB에만 기록하고,
    //    끝나고 요약 메시지 하나로 묶어 보낸다.
    await Promise.all(liveHoldings.map(async (holding) => {
      const price = Number(holding.prpr);
      estimatedProceeds += price * Number(holding.hldg_qty);

      let res;
      try {
        res = await placeMarketOrder({ buy: false, code: holding.pdno, qty: holding.hldg_qty });
      } catch (error) {
        console.error(`[cron] stale liquidation sell failed for ${holding.pdno}`, error);
        return;
      }
      if (res.rt_cd !== '0') {
        console.error(`[cron] stale liquidation sell rejected for ${holding.pdno}: ${res.msg1}`);
        return;
      }

      // 상태 필터 없이 최신 건 하나를 찾는다 - 이미 done/error로(잘못) 기록돼 있어도 이번
      // 정리 결과로 덮어써야 하므로 notIn 필터를 걸지 않는다.
      const watcher = await prisma.positionWatcher.findFirst({
        where: { code: { in: codeCandidatesForBalanceCode(holding.pdno) } },
        include: { order: true },
        orderBy: { id: 'desc' },
      });

      const pnl = Math.round((price - Number(holding.pchs_avg_pric)) * Number(holding.hldg_qty));

      if (watcher) {
        const merged = mergeStaleLiquidation(
          { sellQty: watcher.sellQty, sellPrice: watcher.sellPrice === null ? null : Number(watcher.sellPrice), pnl: watcher.pnl },
          Number(holding.hldg_qty),
          price,
          pnl,
        );
        await prisma.positionWatcher.update({
          where: { id: watcher.id },
          data: { state: 'done', stateMessage: '(정리) 익일 잔여 포지션 정리', ...merged, closedAt: new Date() },
        });
      }

      liquidatedCount += 1;
      await logTradeEvent({
        sessionId: watcher?.order.sessionId ?? null,
        type: 'forced_liquidation',
        code: watcher?.code ?? holding.pdno,
        name: watcher?.order.name ?? holding.prdt_name,
        message: '익일 잔여 포지션 정리',
        payload: { qty: holding.hldg_qty, price, pnl },
        notify: false,
      });
    }));

    // 2) DB엔 미종료로 남아있는데 실제 잔고엔 없는(이미 다른 경로로 사라진) 건 - 매도 없이
    //    done으로 현행화만 한다.
    const staleWatchers = await prisma.positionWatcher.findMany({ where: { state: { notIn: [ 'done', 'error' ] } } });
    const reconciledCodes = staleWatchers.filter((w) => !liveCodes.has(toBalanceCode(w.code)));
    await Promise.all(reconciledCodes.map((w) => prisma.positionWatcher.update({
      where: { id: w.id },
      data: { state: 'done', stateMessage: '(정리) 실보유 없음 확인', closedAt: new Date() },
    })));

    if (liquidatedCount > 0 || reconciledCodes.length > 0) {
      const reconciledNote = reconciledCodes.length > 0 ? ` (실보유 없음 확인 ${reconciledCodes.length}건 별도)` : '';
      await logTradeEvent({
        sessionId: null,
        type: 'forced_liquidation',
        message: `전일 잔여 포지션 정리 ${liquidatedCount}건 완료${reconciledNote}`,
      });
    }

    return availableCash + estimatedProceeds;
  } catch (error) {
    console.error('[cron] liquidateStalePositions failed - startingCash will be null today', error);
    return undefined;
  }
}

// 09:00 평일 트리거. 개장일이고 자동매매가 켜져 있으면 세션을 열고 스캐너들을 시작한다.
export async function openTodaySession() {
  const sessionDate = todayDateOnly();
  const businessDay = await fetchBusinessDay(todayYYYYMMDD());
  const isBusinessDay = businessDay?.opnd_yn === 'Y';
  const { env } = getKisEnvConfig();
  const prisma = getPrisma();
  const startingCash = isBusinessDay ? await liquidateStalePositions() : undefined;

  const session = await prisma.tradingSession.upsert({
    where: { sessionDate },
    create: {
      sessionDate,
      isBusinessDay,
      kisEnv: env,
      openedAt: isBusinessDay ? new Date() : null,
      startingCash,
    },
    update: {
      isBusinessDay,
      kisEnv: env,
      openedAt: isBusinessDay ? new Date() : undefined,
      startingCash,
    },
  });

  await logTradeEvent({
    sessionId: session.id,
    type: 'session_start',
    message: isBusinessDay ? `세션 시작 (개장일, ${env})` : '휴장일 - 세션 시작하지 않음',
  });

  if (isBusinessDay) {
    const config = await getTradingConfig();
    if (config.autoTradingEnabled && config.surgeStrategyEnabled) {
      startAllScanners(session.id, config);
    } else {
      console.log(`[cron] scanners not started (autoTradingEnabled=${config.autoTradingEnabled}, surgeStrategyEnabled=${config.surgeStrategyEnabled})`);
    }
  }

  console.log(`[cron] session opened for ${sessionDate.toISOString().slice(0, 10)} (businessDay=${isBusinessDay}, env=${env})`);
  return session;
}

// 09:00 정시 오픈이 실패했거나 그 시각에 프로세스가 안 떠 있었던 경우의 보완용 재시도
// (2026-08-19 사고: KIS chk-holiday 오류로 openTodaySession 실패 → runSafely가 로그만
// 남기고 조용히 넘어감 → 재시작해도 resumeTodaySessionIfNeeded()는 "이미 열린 세션 복구"만
// 하지 새로 열지는 않아서 그날 세션이 통째로 안 열림). schedule.ts에서 09:05~11:45 5분
// 간격으로 호출 - 먼저 DB만 가볍게 확인해서 이미 열려있으면(openedAt 존재) 바로 리턴하므로
// 정상적인 날엔 매 호출이 KIS를 부르지 않는다. 11:50 이후엔 12:00 일 마감까지 너무 짧아 의미가
// 없어서 시도하지 않는다.
export async function ensureTodaySessionOpen() {
  if (nowHHMMSS() >= OPEN_CATCH_UP_CUTOFF_HHMMSS) {
    return;
  }

  const sessionDate = todayDateOnly();
  const session = await getPrisma().tradingSession.findUnique({ where: { sessionDate } });
  // 휴장일로 이미 판정된 날(isBusinessDay=false)도 여기서 끝낸다 - 휴장일엔 openedAt이 계속
  // null이라 openedAt만 보면 "아직 안 열림"으로 오인해서 5분마다 KIS 휴장일 조회 + "휴장일"
  // 디스코드 알림을 하루 종일 반복했다(2026-10-05 발견).
  if (session?.openedAt || session?.isBusinessDay === false) {
    return;
  }

  console.log('[cron] today session not open yet - attempting catch-up open');
  await openTodaySession();
}

// 12:00 평일 트리거(일 마감, NEW_ENTRY_CUTOFF_HHMMSS). 신규 스캔 중단 + 잔여 포지션 전량 강제청산.
// 2026-12-14 전에는 15:15(정규장 마감 15분 전)였다.
export async function liquidateTodaySession() {
  const sessionDate = todayDateOnly();
  const prisma = getPrisma();
  const session = await prisma.tradingSession.findUnique({ where: { sessionDate } });

  if (!session || !session.openedAt) {
    console.log('[cron] liquidation skipped - no open session today');
    return;
  }

  stopAllScanners();
  // 스캐너를 멈추기 직전에 시작된 매수가 있으면 끝날 때까지 기다린다 - 그래야 방금 산 포지션도
  // 아래 active()에 잡혀 같이 청산된다(못 기다리면 익일 09:00 정리 대상).
  const buysSettled = await waitForPendingBuys();
  if (!buysSettled) {
    console.warn('[cron] liquidation proceeding while a buy is still in flight');
  }

  await prisma.tradingSession.update({
    where: { id: session.id },
    data: { liquidationAt: new Date() },
  });

  const activeWatchers = TradingRuntime.active();

  // 개별 종목마다 notify:true로 두면 청산 대상 수만큼 디스코드 알림이 각각 나간다(2026-08-05
  // 확인) - 트리거/개별 결과는 DB에만 기록(notify:false)하고, 끝난 뒤 요약 메시지 하나만 보낸다.
  await logTradeEvent({
    sessionId: session.id,
    type: 'forced_liquidation',
    message: `12:00 일 마감 강제청산 트리거 (대상 ${activeWatchers.length}건)`,
    notify: false,
  });

  console.log(`[cron] liquidating ${activeWatchers.length} open position(s)`);

  let failedCount = 0;
  await Promise.all(activeWatchers.map(async (watcher) => {
    try {
      await watcher.forceSell('12:00 일 마감 강제청산', { notify: false });
    } catch (error) {
      failedCount += 1;
      console.error(`[cron] forceSell failed for ${watcher.code}`, error);
    }
  }));

  const failedNote = failedCount > 0 ? ` (예외 발생 ${failedCount}건 - 로그 확인 필요)` : '';
  await logTradeEvent({
    sessionId: session.id,
    type: 'forced_liquidation',
    message: `12:00 일 마감 강제청산 완료 (대상 ${activeWatchers.length}건)${failedNote}`,
  });
}

interface StrategyStat {
  buys: number;
  wins: number;
  losses: number;
  winReturnPctSum: number;
  lossReturnPctSum: number;
}

// 오늘 세션의 매수/매도/실현손익 + 가용률 + 전략별 승률/손익비 요약 ("마감내역, 데일리 리포트") -
// session_end 알림 본문에 쓴다. 2026-08-05 이전엔 TradeEvent.payload(JSON)를 종목코드로 다시
// 매칭해서 손익을 복원했는데, forceSell()이 payload에 price/pnl을 안 남기는 경로가 있어서
// 강제청산 손익이 리포트에서 통째로 빠지는 버그가 있었다 - 이제 PositionWatcher.pnl(매도가
// 확정되는 모든 경로에서 직접 채워짐)을 그대로 읽는다.
async function buildSessionSummary(sessionId: number) {
  const prisma = getPrisma();
  const session = await prisma.tradingSession.findUnique({ where: { id: sessionId } });
  const orders = await prisma.order.findMany({
    where: { sessionId },
    include: { positionWatcher: true },
  });

  const totalBuys = orders.length;
  const doneCount = orders.filter((o) => o.positionWatcher?.state === 'done').length;
  const openCount = orders.filter((o) => o.positionWatcher && ![ 'done', 'error' ].includes(o.positionWatcher.state)).length;

  let realizedPnl = 0;
  const bySrc = new Map<string, StrategyStat>();
  orders.forEach((o) => {
    bySrc.set(o.sourceStrategy, { buys: (bySrc.get(o.sourceStrategy)?.buys ?? 0) + 1, wins: 0, losses: 0, winReturnPctSum: 0, lossReturnPctSum: 0 });
  });

  orders.forEach((o) => {
    const pnl = o.positionWatcher?.pnl;
    if (pnl === null || pnl === undefined) return;

    realizedPnl += pnl;

    const investedAmt = Number(o.buyPrice) * o.qty;
    const returnPct = investedAmt > 0 ? (pnl / investedAmt) * 100 : 0;
    const stat = bySrc.get(o.sourceStrategy);
    if (!stat) return;
    if (pnl > 0) {
      stat.wins += 1;
      stat.winReturnPctSum += returnPct;
    } else {
      stat.losses += 1;
      stat.lossReturnPctSum += returnPct;
    }
  });

  const investedTotal = orders.reduce((sum, o) => sum + Number(o.buyPrice) * o.qty, 0);
  const utilizationLine = session?.startingCash
    ? `\n가용률: 투입 ${investedTotal.toLocaleString('ko-KR')}원 / 가용 ${session.startingCash.toLocaleString('ko-KR')}원 (${((investedTotal / session.startingCash) * 100).toFixed(1)}%)`
    : '';

  const strategyLines = Array.from(bySrc.entries())
    .filter(([ , stat ]) => stat.buys > 0)
    .map(([ src, stat ]) => {
      const closed = stat.wins + stat.losses;
      if (closed === 0) return `${src}: 매수 ${stat.buys}건, 청산 0건`;
      const winRate = ((stat.wins / closed) * 100).toFixed(1);
      const avgWin = stat.wins > 0 ? (stat.winReturnPctSum / stat.wins).toFixed(2) : '-';
      const avgLoss = stat.losses > 0 ? (stat.lossReturnPctSum / stat.losses).toFixed(2) : '-';
      return `${src}: 매수 ${stat.buys}건, 청산 ${closed}건(승 ${stat.wins}/패 ${stat.losses}, 승률 ${winRate}%) 평균익절 +${avgWin}% 평균손절 ${avgLoss}%`;
    })
    .join('\n');

  // 매도 규칙 A/B 실험(trading/experiment.ts) 그룹별 당일 결과 - 실험 매수가 없는 날은 생략.
  const byArm = new Map<string, { n: number; wins: number; pnl: number; retSum: number; }>();
  orders.forEach((o) => {
    const w = o.positionWatcher;
    if (!w?.experimentKey || w.pnl === null) return;
    const label = `${w.experimentKey}/${w.experimentArm}`;
    const stat = byArm.get(label) ?? { n: 0, wins: 0, pnl: 0, retSum: 0 };
    const investedAmt = Number(o.buyPrice) * o.qty;
    stat.n += 1;
    stat.wins += w.pnl > 0 ? 1 : 0;
    stat.pnl += w.pnl;
    stat.retSum += investedAmt > 0 ? (w.pnl / investedAmt) * 100 : 0;
    byArm.set(label, stat);
  });
  const experimentLines = Array.from(byArm.entries())
    .map(([ label, stat ]) => `실험 ${label}: ${stat.n}건 승 ${stat.wins} 손익 ${stat.pnl.toLocaleString('ko-KR')}원 건당 ${(stat.retSum / stat.n).toFixed(2)}%`)
    .join('\n');

  return `매수 ${totalBuys}건 / 매도완료 ${doneCount}건 (미완료 ${openCount}건) / 실현손익 약 ${realizedPnl.toLocaleString('ko-KR')}원${
    utilizationLine
  }${strategyLines ? `\n${strategyLines}` : ''
  }${experimentLines ? `\n${experimentLines}` : ''}`;
}

// 12:15 평일 트리거(일 마감 청산 15분 뒤, 2026-12-14 전에는 15:30 정규장 마감). 세션 공식 종료 기록 + 마감내역 요약. 그날 안에 못 끝난
// 포지션은 더 지켜보지 않고 익일 09:00 liquidateStalePositions()의 정리 대상으로 넘긴다
// (2026-08-05: 세션 마감 후에도 sell_waiting 등에 걸린 watcher가 BalancePoller를 계속 붙잡고
// 있어서 밤새 초당 1회씩 KIS를 호출하던 문제 - 이전엔 "미종료 watcher는 계속 둔다"였음).
export async function closeTodaySession() {
  const sessionDate = todayDateOnly();
  const prisma = getPrisma();
  const session = await prisma.tradingSession.findUnique({ where: { sessionDate } });

  // 휴장일은 기록만 있고 연 적이 없다 - 닫을 것도, "세션 종료" 알림도 없다.
  if (!session?.openedAt) {
    console.log('[cron] close skipped - no open session today');
    return;
  }

  stopAllScanners();

  await prisma.tradingSession.update({
    where: { id: session.id },
    data: { closedAt: new Date() },
  });

  const stillActive = TradingRuntime.active();
  await Promise.all(stillActive.map(async (watcher) => {
    await watcher.stopWatching('장마감 - 익일 09:00 정리 대상');
    TradingRuntime.remove(watcher.code);
  }));
  if (stillActive.length > 0) {
    console.log(`[cron] stopped watching ${stillActive.length} unresolved position(s) at session close`);
  }

  const summary = await buildSessionSummary(session.id);

  await logTradeEvent({
    sessionId: session.id,
    type: 'session_end',
    message: `세션 종료 - ${summary}`,
  });

  console.log(`[cron] session closed (${summary})`);
}

// 급등주 매매를 쉬는 날인지. 장중에 껐다면 남은 포지션은 12:00 마감까지 정리해야 하므로 쉬는 날로 보지 않는다.
async function isSurgeIdle() {
  return !(await getTradingConfig()).surgeStrategyEnabled && TradingRuntime.active().length === 0;
}

// 크론용 - 급등주 매매가 꺼져 있으면 12:00/12:15 일 마감을 건너뛴다. 이때 세션은 신호 매매의 하루 정리
// (src/signals/notifier.ts report(), 장 마감 10분 뒤)가 닫는다.
export async function liquidateSurgeSession() {
  if (!await isSurgeIdle()) await liquidateTodaySession();
}

export async function closeSurgeSession() {
  if (!await isSurgeIdle()) await closeTodaySession();
}

// 서버 부팅 시 1회 호출. 오늘 세션이 열려있는데(closedAt 없음) 프로세스가 재시작된 경우
// (배포/크래시) 미종료 watcher와 스캐너 루프를 복구한다. 평범한 재기동(장 시작 전/마감 후)에는
// 오늘자 열린 세션이 없으니 아무 일도 하지 않는다.
export async function resumeTodaySessionIfNeeded() {
  const sessionDate = todayDateOnly();
  const prisma = getPrisma();
  const session = await prisma.tradingSession.findUnique({ where: { sessionDate } });

  if (!session || !session.openedAt || session.closedAt) {
    return;
  }

  await resumeOpenWatchers(session.id);

  // 12:00 일 마감 이후에 재시작되면(청산 크론을 놓친 경우 포함) 스캐너를 도로 살리지 않도록
  // liquidationAt과 별개로 같은 시각 기준을 여기서도 확인한다.
  const config = await getTradingConfig();
  if (config.autoTradingEnabled && config.surgeStrategyEnabled && !isScannerRunning() && !session.liquidationAt && nowHHMMSS() < NEW_ENTRY_CUTOFF_HHMMSS) {
    startAllScanners(session.id, config);
    console.log(`[cron] scanners resumed for session ${session.id} after restart`);
  }
}