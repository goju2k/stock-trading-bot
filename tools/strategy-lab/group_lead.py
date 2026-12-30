"""6년 일봉: 종목끼리 앞서고 뒤따름. 매달 직전 250일로 '어제 A가 오르면 오늘 B가 오른다' 짝을 찾아 다음 달에 써 본다 (대형주→중소형, 같은 움직임 무리의 늦은 종목)"""
import io,contextlib
c0=open('cross_close.py',encoding='utf-8').read()
with contextlib.redirect_stdout(io.StringIO()):exec(c0[:c0.index("B={'상승비율'")])
liq=(a20>=1e9)&(c>=1000);rr=(c/c.shift(1)-1).clip(-.3,.3)*100;dy=(c/o-1).clip(-.3,.3)*100;nt=(o/c.shift(1)-1)*100;nt=nt.where(nt.abs()<30);mk=lambda f:f.sub(f.where(liq).mean(axis=1),axis=0)
R_=mk(rr).fillna(0).values;D_=mk(dy).values;raw=dy.values;NTn=nt.shift(-1).values;Lq=liq.values;mon=np.array([x[:6] for x in cal]);T=len(cal)
gapn=(o.shift(-1)/c-1).values*100
out={}
def add(k,t,v):out.setdefault(k,{})[cal[t]]=v
for m_ in sorted(set(mon[260:])):
    ts=np.flatnonzero(mon==m_);a0=ts[0]-250;u=np.flatnonzero(Lq[ts[0]-1]&(np.isfinite(D_[a0:ts[0]]).mean(0)>.95));Z=R_[a0:ts[0]][:,u];Z=(Z-Z.mean(0))/(Z.std(0)+1e-9);n_=len(Z)
    Y=np.nan_to_num(D_[a0:ts[0]][:,u]);Y=(Y-Y.mean(0))/(Y.std(0)+1e-9)
    same=Z.T@Z/n_;np.fill_diagonal(same,0);lead=Z[:-1].T@Y[1:]/(n_-1);np.fill_diagonal(lead,0)
    nb=np.argsort(-same,axis=1)[:,:10];w=np.take_along_axis(same,nb,1)
    amt=a20.values[ts[0]-1][u];big=np.argsort(-amt)[:150];Lb=lead[big].copy()
    for t in ts:
        p=t-1;x=R_[p][u]
        grp=(x[nb]*w).sum(1)/w.sum(1)
        zt=(x-R_[a0:ts[0]][:,u].mean(0))/(R_[a0:ts[0]][:,u].std(0)+1e-9);zt=np.clip(zt,-4,4)
        th=np.where(np.abs(lead)>.2,lead,0)
        S_={'무리 앞섬-내가 늦음':grp-x,'무리 평균 상승':grp,'선행짝(|상관|>.2)':zt@th,'대형주 선행':zt[big]@np.where(np.abs(Lb)>.15,Lb,0)}
        for k,s in S_.items():
            y=raw[t][u];ok=np.isfinite(y)&np.isfinite(s)&Lq[p][u]
            if ok.sum()<100 or cal[t] in bad:continue
            j=np.flatnonzero(ok)[np.argsort(-s[ok])]
            add((k,'시가→종가 상위10'),t,y[j[:10]].mean()-.23);add((k,'시가→종가 상위10 시장차감'),t,np.nanmean(D_[t][u][j[:10]]));add((k,'시가→종가 하위10 시장차감'),t,np.nanmean(D_[t][u][j[-10:]]))
            g_=gapn[p][u][j[:10]];add((k,'전날종가→시가 상위10'),t,np.nanmean(np.where(np.abs(g_)<30,g_,np.nan))-.23)
for (k,h_),v in out.items():
    z=pd.Series(v);print(k,'|',h_,' '.join(f'{l} {z[(z.index>=a_)&(z.index<=b)].mean():+.2f}(t{tt(z[(z.index>=a_)&(z.index<=b)]):.1f})' for l,a_,b in P))
