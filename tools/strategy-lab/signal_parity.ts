// 서버의 밤사이 점수 계산이 연구 코드와 같은지 대조한다. 먼저 `python export_signal_model.py fixture`.
//   npx esbuild tools/strategy-lab/signal_parity.ts --bundle --platform=node | node
import { readFileSync } from 'fs';

import { signalModel } from '../../apps/trading-server/src/signals/model';
import { Bar, marketBreadth, scoreNight } from '../../apps/trading-server/src/signals/night-score';

type Row = [string, number, number, number, number, number, number];
const days = JSON.parse(readFileSync('tools/strategy-lab/data-universe/signal_fixture.json', 'utf8')) as
  { day: string; bars: Record<string, Row[]>; scores: Record<string, number>; breadth: number; }[];
days.forEach(({ day, bars, scores, breadth }) => {
  const byCode = new Map<string, Bar[]>(Object.entries(bars).map(([ code, rows ]) => [ code, rows.map(([ date, open, high, low, close, volume, amount ]) => ({ date, open, high, low, close, volume, amount })) ]));
  const dates = byCode.get('005930')!.map((b) => b.date);
  const result = scoreNight(signalModel, byCode, dates);
  const diffs = result.map((r) => Math.abs(r.score - scores[r.code]));
  const want = Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, 5).map((x) => x[0]);
  console.log(day, '후보', result.length, '/', Object.keys(scores).length, '점수 최대 차이', Math.max(...diffs).toFixed(5), '다른 종목', diffs.filter((d) => !(d < 1e-4)).length,
    '상위5 같음', want.join() === result.slice(0, 5).map((r) => r.code).join(), '시장폭', marketBreadth(byCode, dates[dates.length - 2]).toFixed(4), breadth.toFixed(4));
});
