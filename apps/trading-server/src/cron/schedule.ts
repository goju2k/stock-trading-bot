import * as cron from 'node-cron';

import { closeTodaySession, ensureTodaySessionOpen, liquidateTodaySession, openTodaySession } from './session';

import { todayDateOnly } from '../lib/date';
import { DISCORD_COLOR, sendDiscordMessage } from '../notify/discord';
import { collectTodayMinuteBars } from '../trading/minute-bars';

const TIMEZONE = 'Asia/Seoul';

// 2026-08-19 사고: openTodaySession()이 09:00에 실패(KIS chk-holiday 오류)했는데 이 래퍼가
// 로그만 남기고 조용히 넘어가서 아무도 모르는 채로 그날 세션이 통째로 안 열렸다 - 재시작해도
// resumeTodaySessionIfNeeded()는 "이미 열린 세션 복구"만 하지 "아직 한번도 안 열린 세션을
// 새로 여는" 로직이 아니라서 도움이 안 됐다. 이제 실패하면 디스코드로도 알린다 - 세 크론
// 태스크 모두 매매 자체를 좌우하는 중요한 트리거라 어떤 것도 조용히 묻히면 안 된다.
function runSafely(name: string, task: () => Promise<unknown>) {
  return async () => {
    try {
      await task();
    } catch (error) {
      console.error(`[cron] ${name} failed`, error);
      await sendDiscordMessage({
        title: '🔴 크론 실패',
        description: `[${name}] 실행 중 오류가 발생했습니다.\n${(error as Error).message}`,
        color: DISCORD_COLOR.red,
      });
    }
  };
}

export function startTradingCron() {
  // 09:00 평일 - 세션 시작 (개장일 체크 포함)
  cron.schedule('0 9 * * 1-5', runSafely('openTodaySession', openTodaySession), { timezone: TIMEZONE });

  // 09:05~11:45 평일 5분 간격(2026-12-14 전에는 14:55까지) - 09:00 정시 오픈이 실패했거나(위 사고) 그 시각에 프로세스가
  // 아예 안 떠 있었던 경우(배포/크래시 타이밍) 보완용 재시도. ensureTodaySessionOpen()은
  // 먼저 DB만 가볍게 확인해서 이미 열려있으면 아무 KIS 호출 없이 바로 리턴하므로, 정상적인
  // 날엔 매 5분 도는 것 자체는 거의 공짜다. 11:50 이후엔 12:00 일 마감까지 너무 짧아 의미가 없어서
  // 이 시각 이후로는 시도하지 않는다(함수 내부에서 자체 컷오프).
  // 분 필드를 5-55/5로 시작 - */5는 0도 포함해서 위 09:00 정시 오픈 크론과 정확히 같은 순간에
  // 같이 발화한다(2026-08-19 이 크론을 추가할 때부터 있던 버그, 2026-08-21 발견). 09:00 크론의
  // openTodaySession()이 KIS 호출(fetchBusinessDay/liquidateStalePositions, 레이트리밋으로
  // 몇 초 소요)을 끝내기 전에 이 크론의 "이미 열렸나" DB 체크가 끼어들면 세션이 아직 없는
  // 걸로 보고 openTodaySession()을 한 번 더 부른다 - upsert라 세션 자체는 안전하지만
  // liquidateStalePositions()가 09:00의 가장 혼잡한 순간에 중복 호출된다(2026-08-21 실측:
  // session_start 로그가 7초 간격으로 두 번 찍힘). 5-55/5로 0을 빼서 완전히 겹치지 않게 한다.
  cron.schedule('5-55/5 9-11 * * 1-5', runSafely('ensureTodaySessionOpen', ensureTodaySessionOpen), { timezone: TIMEZONE });

  // 12:00 평일 - 일 마감: 신규 매수 종료 + 잔여 포지션 전량 강제청산(session.ts NEW_ENTRY_CUTOFF_HHMMSS).
  // 2026-12-14 전에는 12:00 매수 종료(stopNewEntries) / 15:15 강제청산 / 15:30 세션 종료로 나뉘어 있었다.
  // 매수를 끊은 뒤에 포지션을 오후 내내 들고 있을 이유가 없다는 사용자 결정 - 청산은 수익을 기대하는
  // 행위가 아니라 그날 매매를 끝내는 것이다(오후까지 남는 포지션은 12시 매수분 기준 하루 1건 미만).
  cron.schedule('0 12 * * 1-5', runSafely('liquidateTodaySession', liquidateTodaySession), { timezone: TIMEZONE });

  // 12:15 평일 - 세션 종료 기록 + 요약. 청산 주문이 체결되고 부분체결 잔량 매도가 끝날 시간을 15분 둔다
  // (예전 15:15 청산 -> 15:30 종료와 같은 간격). 그때까지 못 끝난 포지션은 익일 09:00 정리 대상.
  cron.schedule('15 12 * * 1-5', runSafely('closeTodaySession', closeTodaySession), { timezone: TIMEZONE });

  // 15:40 평일 - 오늘 매수한 종목의 정규장 분봉 수집(회고용, trading/minute-bars.ts). 15:30
  // 종가 단일가 봉까지 확정된 뒤에 받는다. real 자격증명/레이트리밋 큐를 쓰므로 paper 매매와 안 겹친다.
  cron.schedule('40 15 * * 1-5', runSafely('collectTodayMinuteBars', () => collectTodayMinuteBars(todayDateOnly())), { timezone: TIMEZONE });

  console.log('[cron] trading schedule registered (09:00 start / 09:05~11:45 open catch-up / 12:00 day close (entry stop + liquidate) / 12:15 session close / 15:40 minute bars, Asia/Seoul)');
}