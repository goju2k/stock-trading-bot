import { KisEnvName } from './env';

// 시세/기준정보 조회는 실전·모의 공통 tr_id.
export const COMMON_TR_ID = {
  volumeRank: 'FHPST01710000',
  businessDay: 'CTCA0903R',
  viStatus: 'FHPST01390000', // 변동성완화장치(VI) 현황
  foreignInstitutionTotal: 'FHPTJ04400000', // 국내기관_외국인 매매종목가집계
  fluctuation: 'FHPST01700000', // 등락률 순위
  indexPrice: 'FHPUP02100000', // 국내업종 현재지수 (코스피/코스닥 등)
  dailyMinuteChart: 'FHKST03010230', // 주식일별분봉조회 (실전 전용, 과거일자 가능, 1회 최대 120봉)
  askingPrice: 'FHKST01010200', // 주식현재가 호가/예상체결
  conclusion: 'FHKST01010300', // 주식현재가 체결 (최근 체결 30건 + 당일 체결강도)
  multiPrice: 'FHKST11300006', // 관심종목(멀티종목) 시세조회 (1회 30종목)
  newsTitle: 'FHKST01011800', // 종합 시황/공시(제목)
  dailyChart: 'FHKST03010100', // 국내주식기간별시세 (1회 최대 100일)
  overseasDaily: 'HHDFS76240000', // 해외주식 기간별시세
  paidInCapital: 'HHKDB669100C0', // 예탁원 유상증자일정
  listInfo: 'HHKDB669107C0', // 예탁원 상장정보일정
  publicOffer: 'HHKDB669108C0', // 예탁원 공모주청약일정
};

// 계좌/주문 tr_id는 모의투자가 'V', 실전투자가 'T' 접두사를 쓴다.
export const TR_ID = {
  buy: (env: KisEnvName) => (env === 'real' ? 'TTTC0802U' : 'VTTC0802U'),
  sell: (env: KisEnvName) => (env === 'real' ? 'TTTC0801U' : 'VTTC0801U'),
  // NOTE: 실전은 실현손익 포함 잔고조회(inquire-balance-rlz-pl, tr_id TTTC8494R)를 쓰지만,
  // 모의투자 계좌는 이 엔드포인트를 지원하지 않는 것으로 알려져 있어 일반 잔고조회
  // (inquire-balance, tr_id VTTC8434R)로 대체한다. 실계좌 전환 전 KIS 공식 문서로 재검증할 것.
  balance: (env: KisEnvName) => (env === 'real' ? 'TTTC8494R' : 'VTTC8434R'),
  dailyOrders: (env: KisEnvName) => (env === 'real' ? 'TTTC0081R' : 'VTTC0081R'), // 주식일별주문체결조회(3개월 이내)
  // 거래소를 지정하는 새 현금주문 - 대체거래소(NXT) 주문에만 쓴다. 모의투자 지원 여부 미확인(2026-12-29).
  buyOnExchange: (env: KisEnvName) => (env === 'real' ? 'TTTC0012U' : 'VTTC0012U'),
};

export function balancePath(env: KisEnvName) {
  return env === 'real' ? 'trading/inquire-balance-rlz-pl' : 'trading/inquire-balance';
}