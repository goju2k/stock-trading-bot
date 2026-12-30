export interface KisResponseBase {
  rt_cd: string;
  msg_cd: string;
  msg1: string;
}

export interface KisResponse<OUTPUT> extends KisResponseBase {
  output: OUTPUT;
}

export interface KisResponseMulti<OUTPUT1 = void, OUTPUT2 = void> extends KisResponseBase {
  output1: OUTPUT1;
  output2: OUTPUT2;
  // 연속조회(페이지네이션) 키 - 응답 헤더 tr_cont가 M/F(다음 페이지 있음)일 때 다음 요청의
  // CTX_AREA_FK100/NK100으로 그대로 넘겨야 다음 페이지를 받을 수 있다 (inquire-balance 전용).
  ctx_area_fk100?: string;
  ctx_area_nk100?: string;
}

export interface VolumeRankItem {
  hts_kor_isnm: string; // 종목명
  mksc_shrn_iscd: string; // 종목코드
  stck_prpr: string; // 현재가
  prdy_ctrt: string; // 전일대비율
  vol_inrt: string; // 거래량증가율
  acml_vol: string; // 누적거래량
}

// 주식일별분봉조회(inquire-time-dailychartprice) output2 한 행. 거래가 없던 분은 행 자체가 없다.
export interface MinuteBarItem {
  stck_bsop_date: string; // 영업일자 YYYYMMDD
  stck_cntg_hour: string; // 체결시각 HHMMSS
  stck_prpr: string; // 종가(해당 분 마지막 체결가)
  stck_oprc: string; // 시가
  stck_hgpr: string; // 고가
  stck_lwpr: string; // 저가
  cntg_vol: string; // 체결거래량
  acml_tr_pbmn: string; // 누적거래대금
}

export interface BusinessDayItem {
  bass_dt: string;
  opnd_yn: string; // 개장여부 Y/N
}

export interface InquireBalanceItem {
  pdno: string; // 종목코드
  prdt_name: string; // 종목명
  hldg_qty: string; // 보유수량
  // 주문가능수량 - 매도 주문이 걸려 있는 수량은 빠진다. 부분체결 잔량 매도(position-watcher.ts)에 쓴다.
  // 응답에 없을 수도 있다고 보고 optional로 둔다(없으면 잔량 매도를 하지 않는다).
  ord_psbl_qty?: string;
  prpr: string; // 현재가
  pchs_avg_pric: string; // 매입평균가격
  evlu_pfls_rt: string; // 평가손익율
  evlu_erng_rt: string; // 평가수익율
  evlu_pfls_amt: string; // 평가손익금액
}

// 실전(inquire-balance-rlz-pl)에서만 채워짐. 모의투자(inquire-balance)는 undefined.
export interface InquireBalanceSummary {
  rlzt_pfls?: string; // 실현손익
  rlzt_erng_rt?: string; // 실현손익율
  // 가수도정산금액 - 현재 보유 포지션에 묶인 금액을 뺀 실사용 가능 현금. dnca_tot_amt(예수금총금액)는
  // 보유종목과 무관하게 고정돼 있어 "지금 새로 매수 가능한 돈"으로 쓰기엔 부적합해서 이 필드를 쓴다
  // (2026-08-03 모의계좌 실측으로 확인). 실전 계좌에서도 동일 필드가 채워지는지는 아직 미검증 -
  // 실전 전환 전 반드시 재확인할 것 (kis/trading.ts의 다른 실전/모의 필드 차이 사례 참고).
  prvs_rcdl_excc_amt?: string;
  tot_evlu_amt?: string; // 총평가금액(현금 + 보유주식 평가) - 신호 매매가 신호별 예산을 나누는 기준
}

export interface OrderCacheResponseOutput {
  KRX_FWDG_ORD_ORGNO: string;
  ODNO: string;
  ORD_TMD: string;
}

// [국내주식] 주식현재가 호가/예상체결 output1 - 1~10단계 중 쓰는 필드만(나머지 단계도 같은 이름 패턴).
export interface AskingPriceItem {
  total_askp_rsqn: string; // 총 매도호가 잔량
  total_bidp_rsqn: string; // 총 매수호가 잔량
  [key: `askp${number}` | `bidp${number}` | `askp_rsqn${number}` | `bidp_rsqn${number}`]: string;
}

// [국내주식] 주식현재가 체결 output 한 행.
export interface ConclusionItem {
  stck_cntg_hour: string; // 체결시간 HHMMSS
  stck_prpr: string; // 체결가
  prdy_vrss_sign: string; // 전일대비 부호
  cntg_vol: string; // 체결량
  tday_rltv: string; // 당일 체결강도
  prdy_ctrt: string; // 전일대비율
}

// [국내주식] 변동성완화장치(VI) 현황 [v1_국내주식-055]
export interface ViStatusItem {
  hts_kor_isnm: string; // 종목명
  mksc_shrn_iscd: string; // 종목코드
  vi_cls_code: string; // VI발동상태
  bsop_date: string; // 영업일자
  cntg_vi_hour: string; // VI발동시간 (HHMMSS)
  vi_cncl_hour: string; // VI해제시간 (HHMMSS, 발동중이면 공란)
  vi_kind_code: string; // VI종류코드
  vi_prc: string; // VI발동가격
  vi_stnd_prc: string; // 정적VI발동기준가격
  vi_dprt: string; // 정적VI발동괴리율
  vi_count: string; // VI발동횟수
}

// [국내주식] 국내기관_외국인 매매종목가집계 [국내주식-037]
export interface ForeignInstitutionItem {
  hts_kor_isnm: string; // 종목명
  mksc_shrn_iscd: string; // 종목코드
  ntby_qty: string; // 순매수 수량 (합계)
  stck_prpr: string; // 현재가
  frgn_ntby_qty: string; // 외국인 순매수 수량
  orgn_ntby_qty: string; // 기관계 순매수 수량
}

// [국내주식] 등락률 순위 [v1_국내주식-088]. 종목코드 필드명이 다른 순위류 API와 다르게
// stck_shrn_iscd 인 점 주의 (volume-rank/vi-status/foreign-institution은 mksc_shrn_iscd).
export interface FluctuationItem {
  hts_kor_isnm: string; // 종목명
  stck_shrn_iscd: string; // 종목코드
  stck_prpr: string; // 현재가
  prdy_ctrt: string; // 전일 대비율 (현재가 vs 전일종가)
  oprc_vrss_prpr_rate: string; // 시가 대비 현재가 비율 (현재가 vs 시가) - 시가 역산에 사용
  acml_vol: string; // 누적거래량
}

// [국내주식] 업종/기타 > 국내업종 현재지수 [v1_국내주식-063]. 시장 레짐 필터(market-condition.ts)용.
export interface IndexPriceItem {
  bstp_nmix_prpr: string; // 업종 지수 현재가
  bstp_nmix_prdy_vrss: string; // 업종 지수 전일 대비
  prdy_vrss_sign: string; // 전일 대비 부호 (1:상한 2:상승 3:보합 4:하락 5:하한)
  bstp_nmix_prdy_ctrt: string; // 업종 지수 전일 대비율 (%)
}

// [국내주식] 관심종목(멀티종목) 시세조회 - 한 번에 30종목. 신호 매매(signals/)가 전 종목을 훑는 데 쓴다.
export interface MultiPriceItem {
  inter_shrn_iscd: string; // 종목코드
  inter_kor_isnm: string;
  inter2_prpr: string; // 현재가
  inter2_oprc: string;
  inter2_hgpr: string;
  inter2_lwpr: string;
  inter2_sdpr: string; // 기준가(권리락 등이 반영된 전일 종가)
  inter2_askp: string; // 매도 1호가
  inter2_bidp: string; // 매수 1호가
  acml_vol: string;
  acml_tr_pbmn: string;
}

// [국내주식] 종합 시황/공시(제목) - iscd1~10이 관련 종목.
export interface NewsTitleItem {
  cntt_usiq_srno: string; // 일련번호
  data_dt: string;
  data_tm: string;
  dorg: string; // 자료원 ('거래소 공시', '코스닥 공시' 등)
  hts_pbnt_titl_cntt: string; // 제목
  iscd1: string;
}

// [국내주식] 기간별시세 output2 한 행(일봉).
export interface DailyBarItem {
  stck_bsop_date: string;
  stck_oprc: string;
  stck_hgpr: string;
  stck_lwpr: string;
  stck_clpr: string;
  acml_vol: string;
  acml_tr_pbmn: string;
}

// [해외주식] 기간별시세 output2 한 행.
export interface OverseasDailyItem {
  xymd: string;
  clos: string;
}

// [예탁원] 유상증자 일정.
export interface PaidInCapitalItem {
  sht_cd: string;
  isin_name: string;
  issue_stk_qty: string;
  sub_term: string; // '2026/12/21 ~ 2026/12/22'
  list_date: string; // 상장 뒤에야 채워지는 경우가 많다 - 상장일은 ListInfoItem으로 찾을 것
  stk_kind: string; // 01: 보통주
}

// [예탁원] 상장정보 일정 - 며칠 앞선 상장 예정분까지 나온다.
export interface ListInfoItem {
  list_dt: string;
  sht_cd: string;
  isin_name: string;
  stk_kind: string; // '보통'
  issue_type: string; // '유상증자', '무상증자', '국내CB행사' ...
  issue_stk_qty: string;
}

// [예탁원] 공모주 청약 일정.
export interface PublicOfferItem {
  sht_cd: string;
  isin_name: string;
  subscr_dt: string;
  list_dt: string;
}

// [국내주식] 주식일별주문체결조회 output1 한 행.
export interface DailyOrderItem {
  odno: string;
  pdno: string;
  sll_buy_dvsn_cd: string; // 01: 매도 02: 매수
  ord_tmd: string;
  ord_qty: string;
  tot_ccld_qty: string;
  avg_prvs: string; // 체결평균가
  rmn_qty: string;
  rjct_qty: string;
  cncl_yn: string;
}