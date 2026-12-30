import rawModel from './model.json';

// tools/strategy-lab/export_signal_model.py가 만든 점수표. 1년에 한 번만 갱신해도 성적이 거의 같다(night_stale.py).
export interface SignalModel {
  asOf: string; // YYYYMMDD, 학습에 쓴 마지막 날
  features: string[];
  weights: number[]; // [절편, 특징마다 10칸]
  universe: [code: string, name: string, market: string][]; // 일반 주식 전 종목(ETF 제외), market K/Q
  peers: Record<string, [codes: string[], weights: number[]]>; // 최근 250일 가장 비슷하게 움직인 10종목
  breadth: [date: string, value: number][]; // 전 종목 평균 등락(%) 이력
}

export const signalModel = rawModel as unknown as SignalModel;