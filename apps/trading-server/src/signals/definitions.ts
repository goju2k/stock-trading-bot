// 신호 매매 7종의 정의(2026-12-29). 근거와 과거 성적은 tools/strategy-lab의 각 스크립트와 CLAUDE.md "신호 매매" 절.
export const SIGNAL_KEYS = [ 'night', 'buyback', 'rights', 'index_open', 'evening', 'selloff', 'ipo' ] as const;

export type SignalKey = typeof SIGNAL_KEYS[number];

// live: 실제(모의계좌) 주문, virtual: 주문 없이 시세로만 기록, off: 끔.
export const SIGNAL_MODES = [ 'live', 'virtual', 'off' ] as const;

export type SignalMode = typeof SIGNAL_MODES[number];

export interface SignalDefinition {
  key: SignalKey;
  label: string;
  // 신호 예산을 몇 칸으로 나누는지 = 동시에 들 수 있는 최대 종목 수.
  slots: number;
  defaultMode: SignalMode;
  // 왕복 비용 추정(%) - 모의계좌는 실제 세금·수수료와 다를 수 있어 손익 기록에 같은 기준을 쓴다.
  costPct: number;
}

export const SIGNALS: Record<SignalKey, SignalDefinition> = {
  // 1. 점수 상위 5종목 종가 매수 -> 다음 거래일 시가 매도
  night: { key: 'night', label: '밤사이 매매', slots: 5, defaultMode: 'live', costPct: 0.23 },
  // 2. 장중 자사주 매입 공시 1분 뒤 매수 -> 다음 거래일 시가 매도, 손절 -10%
  buyback: { key: 'buyback', label: '자사주 매입 공시', slots: 5, defaultMode: 'live', costPct: 0.23 },
  // 3. 주주배정 유상증자: 새 주식 상장일 시가 -> 종가 / 청약 마감 다음 날 시가 -> 7거래일째 종가, 손절 -10%
  rights: { key: 'rights', label: '유상증자 일정', slots: 5, defaultMode: 'live', costPct: 0.23 },
  // 4. 코스닥150 시가가 미국장으로 설명되는 것보다 강하면 레버리지, 약하면 인버스. 시가 -> 종가
  index_open: { key: 'index_open', label: '코스닥 ETF 시가 방향', slots: 1, defaultMode: 'live', costPct: 0.07 },
  // 5. 19:50 대체거래소에서 정규장 종가보다 7%+ 빠진 종목 -> 다음 거래일 시가 매도.
  //    모의계좌의 대체거래소 주문 지원이 확인되지 않아 가상 기록이 기본.
  evening: { key: 'evening', label: '저녁 급락', slots: 5, defaultMode: 'virtual', costPct: 0.23 },
  // 6. 전 종목 평균 등락이 최근 250일 하위 5%인 날 종가에 코스닥150 레버리지 -> 다음 거래일 시가 매도
  selloff: { key: 'selloff', label: '급락일 밤', slots: 1, defaultMode: 'live', costPct: 0.07 },
  // 7. 상장 첫날 시가보다 10%+ 오르고 상한가에 잠기지 않은 공모주 종가 -> 다음 거래일 시가 매도
  ipo: { key: 'ipo', label: '공모주 첫날 강세', slots: 2, defaultMode: 'live', costPct: 0.23 },
};

// 7개에 똑같이 나눈다(합 98%).
export const DEFAULT_BUDGET_PCT = 14;

// 코스닥150: 기준 ETF / 레버리지 / 인버스
export const KOSDAQ_BASE = '229200';
export const KOSDAQ_LEVERAGE = '233740';
export const KOSDAQ_INVERSE = '251340';
export const ETF_NAMES: Record<string, string> = {
  [KOSDAQ_BASE]: 'KODEX 코스닥150',
  [KOSDAQ_LEVERAGE]: 'KODEX 코스닥150레버리지',
  [KOSDAQ_INVERSE]: 'KODEX 코스닥150선물인버스',
};