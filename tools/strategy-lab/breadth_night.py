"""급락일 종가→다음 시가 지수 레버리지. 종목 일봉은 2021~뿐이라 2017~20은 지수 ETF 자체 등락으로 대신(처음 보는 자료)"""
import io,contextlib,csv,glob
c0=open('cross_close.py',encoding='utf-8').read()
with contextlib.redirect_stdout(io.StringIO()):exec(c0[:c0.index("R=[]\nfor k,x in B.items()")])
EO,EC,EL=[q.pivot(index='date',columns='code',values=k).sort_index() for k in 'ocl'];cc=EC.index;b10=pd.Series(cc.isin(bad),index=cc)
PP=[('17-18','2017','2018z'),('19-20','2019','2020z'),('21-23','2021','2023z'),('24-25','2024','2025z'),('26','2026','2026z')]
def show(nm,s,z,cost=.07):
    v=(z-cost)[s.reindex(cc).fillna(False).astype(bool)&~b10].dropna();o=[]
    for l,a_,b in PP:
        w=v[(v.index>=a_)&(v.index<=b)];o.append(f'{l} {w.mean():+.2f}(t{tt(w):.1f},{len(w)})' if len(w)>3 else f'{l} -')
    cu=v.cumsum();print(f'{nm}: {len(v)}회 {v.mean():+.2f} t{tt(v):.1f} 중앙{v.median():+.2f} 승률{(v>0).mean()*100:.0f} 큰5빼면{np.sort(v)[:-5].mean():+.2f} 최악{v.min():.1f} 낙폭{(cu-cu.cummax()).min():.0f} |',' '.join(o));return v
N=lambda e:(EO[e].shift(-1)/EC[e]-1)*100
x=B['평균'];pr=x.rolling(250,min_periods=120).rank(pct=True)
print('[종목 평균 등락 하위 10%/20%, 2021~]')
for t in(.05,.1,.2):show(f'하위{t}',pr<=t,N('233740'));
show('하위0.1 코스피레버',pr<=.1,N('122630'))
print('[지수 자체 하루 등락 하위, 2017~]')
for base,e in(('229200','233740'),('069500','122630')):
    rr=(EC[base]/EC[base].shift(1)-1)*100;dd=(EC[base]/EO[base]-1)*100;p1=rr.rolling(250,min_periods=120).rank(pct=True);p2=dd.rolling(250,min_periods=120).rank(pct=True)
    for t in(.05,.1,.2):show(f'{base} 하루등락 하위{t}',p1<=t,N(e))
    show(f'{base} 낮등락 하위.1',p2<=.1,N(e));show(f'{base} 상위.1(반대)',p1>.9,N(e));show(f'{base} 나머지',(p1>.1)&(p1<=.9),N(e))
    for th in(-1.5,-2,-3):show(f'{base} {th}% 이하',rr<=th,N(e))
    print('  비용.2:',end='');show('하위.1',p1<=.1,N(e),.2);show('  보유 다음날 종가까지',p1<=.1,(EC[e].shift(-1)/EC[e]-1)*100)
r1=(EC['229200']/EC['229200'].shift(1)-1)*100;p1=r1.rolling(250,min_periods=120).rank(pct=True)
print('[둘 다 하위 10%]');v=show('지수·종목 평균 모두',(p1<=.1)&(pr.reindex(cc)<=.1),N('233740'));print(v.groupby(v.index.str[:4]).agg(['size','mean']).round(2).T.to_string())
g=[]
s0=(p1<=.1).values
for s in range(300):
    z=(N('233740')-.07).values[np.roll(s0,np.random.default_rng(s).integers(60,len(s0)-60))];z=z[np.isfinite(z)];g.append(tt(z))
print('가짜 t 95%',np.quantile(g,.95).round(2),'최고',max(g).round(2))
