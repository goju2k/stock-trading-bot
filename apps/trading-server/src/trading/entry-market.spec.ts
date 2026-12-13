import { buildEntryMarket } from './entry-market';

describe('buildEntryMarket', () => {
  it('호가 5단계와 총잔량, 최근 체결의 체결강도를 숫자로 정리한다', () => {
    const book = {
      total_askp_rsqn: '12000',
      total_bidp_rsqn: '30000',
      askp1: '2830',
      askp_rsqn1: '500',
      askp2: '2835',
      askp_rsqn2: '700',
      bidp1: '2825',
      bidp_rsqn1: '900',
      bidp2: '2820',
      bidp_rsqn2: '1100',
    };
    const ticks = [
      { stck_cntg_hour: '131521', stck_prpr: '2830', prdy_vrss_sign: '2', cntg_vol: '15', tday_rltv: '135.20', prdy_ctrt: '12.30' },
      { stck_cntg_hour: '131520', stck_prpr: '2825', prdy_vrss_sign: '2', cntg_vol: '3', tday_rltv: '134.90', prdy_ctrt: '12.10' },
    ];
    const s = buildEntryMarket(new Date('2026-12-14T04:15:21Z'), book, ticks);
    expect(s.totalAsk).toBe(12000);
    expect(s.totalBid).toBe(30000);
    expect(s.asks[0]).toEqual([ 2830, 500 ]);
    expect(s.bids[1]).toEqual([ 2820, 1100 ]);
    expect(s.asks).toHaveLength(5);
    expect(s.asks[4]).toEqual([ 0, 0 ]);
    expect(s.strength).toBeCloseTo(135.2);
    expect(s.ticks[0]).toEqual([ '131521', 2830, 15, '2' ]);
  });

  it('호가 조회가 실패해도 체결만으로 만든다', () => {
    const s = buildEntryMarket(new Date(), undefined, []);
    expect(s.totalAsk).toBeNull();
    expect(s.asks).toEqual([]);
    expect(s.strength).toBeNull();
  });
});