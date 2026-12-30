import { Bar } from './night-score';

// 코스닥 ETF 시가 방향(tools/strategy-lab/us_index3.py 'SPY+갭'). 최근 500거래일로 "밤사이 SPY 등락 + 코스닥150 시가 갭
// -> 그날 시가 대비 종가"를 회귀(릿지 5)해 오늘 낮 방향을 예측한다.
export interface UsClose {
  date: string;
  close: number;
}

export interface IndexOpenModel {
  coefficients: [intercept: number, spy: number, gap: number];
  spyReturn: number; // 직전 거래일 이후 오늘 새벽까지 SPY 등락(%, 로그)
  prevClose: number;
}

const WINDOW = 500;
const MIN_DAYS = 140;
const RIDGE = 5;
export const INDEX_OPEN_THRESHOLD = 0.2;

function solve(matrix: number[][], vector: number[]) {
  const n = vector.length;
  const rows = matrix.map((row, i) => [ ...row, vector[i] ]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    [ rows[col], rows[pivot] ] = [ rows[pivot], rows[col] ];
    for (let row = 0; row < n; row += 1) {
      if (row !== col) {
        const factor = rows[row][col] / rows[col][col];
        for (let k = col; k <= n; k += 1) rows[row][k] -= factor * rows[col][k];
      }
    }
  }
  return rows.map((row, i) => row[n] / row[i]);
}

// date 아침까지 끝난 미국장의 마지막 종가. 미국 날짜가 한국 날짜보다 앞서야 이미 끝난 장이다.
function usCloseBefore(usCloses: UsClose[], date: string) {
  let found = NaN;
  usCloses.forEach((row) => {
    if (row.date < date) found = row.close;
  });
  return found;
}

// bars: 229200 일봉(오래된 것 -> 어제). usCloses: SPY 종가(오래된 것 -> 최근). today: YYYYMMDD.
export function fitIndexOpen(bars: Bar[], usCloses: UsClose[], today: string): IndexOpenModel {
  const usAt = bars.map((bar) => usCloseBefore(usCloses, bar.date));
  const rows: { x: number[]; y: number; }[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const spy = Math.log(usAt[i] / usAt[i - 1]) * 100;
    const gap = (bars[i].open / bars[i - 1].close - 1) * 100;
    if (Number.isFinite(spy) && Number.isFinite(gap)) rows.push({ x: [ 1, spy, gap ], y: (bars[i].close / bars[i].open - 1) * 100 });
  }
  const recent = rows.slice(-WINDOW);
  if (recent.length < MIN_DAYS) throw new Error(`코스닥 ETF 회귀 자료 부족(${recent.length}일)`);

  const xtx = [ 0, 1, 2 ].map((a) => [ 0, 1, 2 ].map((b) => recent.reduce((sum, r) => sum + r.x[a] * r.x[b], a === b ? RIDGE : 0)));
  const xty = [ 0, 1, 2 ].map((a) => recent.reduce((sum, r) => sum + r.x[a] * r.y, 0));
  const spyReturn = Math.log(usCloseBefore(usCloses, today) / usAt[usAt.length - 1]) * 100;
  if (!Number.isFinite(spyReturn)) throw new Error('SPY 종가 없음');
  return { coefficients: solve(xtx, xty) as IndexOpenModel['coefficients'], spyReturn, prevClose: bars[bars.length - 1].close };
}

export function predictIndexOpen(model: IndexOpenModel, openPrice: number) {
  const gap = (openPrice / model.prevClose - 1) * 100;
  const [ intercept, spy, gapCoefficient ] = model.coefficients;
  return { gap, prediction: intercept + spy * model.spyReturn + gapCoefficient * gap };
}