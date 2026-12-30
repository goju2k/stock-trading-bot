"""5년 수급 검증. 수급은 장 마감 뒤 확정 -> 매수는 다음날 시가(또는 다음날 종가->그다음 시가).
고르기 21~23 / 확인 24~25 / 마지막 26. 수급 비율은 수급표의 자기 거래량(원주)으로 나눠 액면분할 영향을 없앤다."""
import os, warnings, numpy as np, pandas as pd
warnings.filterwarnings('ignore')
from universe import U, load_daily
from flow_fetch import INV
from etf_scan import tt
pd.set_option('display.width',240);C=.23
cols='code date mkt open high low close vol amt'.split();st={0:str,1:str,'code':str,'date':str}
PER=(('2021','2023'),('2024','2025'),('2026','2026'));H=['21~23','t','24~25','t','26','t']
WHO=(('외국인','frgn_ntby_qty'),('기관','orgn_ntby_qty'),('개인','prsn_ntby_qty'),('투신','ivtr_ntby_qty'),('사모','pe_fund_ntby_vol'),('연기금','fund_ntby_qty'),('증권','scrt_ntby_qty'),('기타법인','etc_corp_ntby_vol'))
def data():
    a=pd.read_csv(os.path.join(U,'daily_long.csv'),header=None,names=cols,dtype=st).drop_duplicates(['code','date'],keep='last')
    n=load_daily()[cols];d=pd.concat([a[a.date<n.date.min()],n]);d=d[d.vol>0]
    use=['code','date','acml_vol']+[c for _,c in WHO]
    i=pd.concat([pd.read_csv(os.path.join(U,f),header=None,names=['code','date']+INV,dtype=st,usecols=use) for f in('flow_inv_long.csv','flow_inv.csv')]).drop_duplicates(['code','date'],keep='last')
    for c in use[2:]:i[c]=pd.to_numeric(i[c],errors='coerce')
    d=d.merge(i,on=['code','date'],how='left').sort_values(['code','date']).reset_index(drop=True);g=d.groupby('code')
    R=lambda s,n,m=None,f='mean':getattr(s.groupby(d.code).rolling(n,min_periods=m or n),f)().reset_index(level=0,drop=True).sort_index()
    sh=lambda k:g.close.shift(k);d['day_ret']=(d.close/sh(1)-1)*100;r1=d.day_ret.clip(-30,30)
    night=((d.open/sh(1)-1)*100).clip(-20,20);day=((d.close/d.open-1)*100).clip(-25,25);d['amt20']=R(d.amt,20,10)
    P={'1일':r1,'5일':d.close/sh(5)-1,'20일':d.close/sh(20)-1,'60일':d.close/sh(60)-1,'250일(20일뺌)':sh(20)/sh(245)-1,'52주고가':d.close/R(d.high,245,60,'max')-1,'20일고가':d.close/R(d.high,20,20,'max')-1,
       '변동성20':R(r1,20,20,'std'),'최대상승20':R(r1,20,20,'max'),'거래증가':d.amt20/R(d.amt,60,30),'오늘거래':d.amt/d.amt20,'거래대금':np.log(d.amt20),'가격':np.log(d.close),'밤20':R(night,20),'밤60':R(night,60,30),'낮20':R(day,20),'종가위치':(d.close-d.low)/(d.high-d.low).replace(0,np.nan)}
    F={};v={n:R(d.acml_vol,n,n,'sum') for n in(1,5,20)}
    for k,c in WHO:
        for n in(1,5,20):F[f'{k}{n}']=R(d[c],n,n,'sum')/v[n].replace(0,np.nan)
    for n in(1,5,20):F[f'외+기{n}']=F[f'외국인{n}']+F[f'기관{n}']
    for k in('외국인','기관'):
        s=np.sign(d[dict(WHO)[k]]);b=(s!=s.groupby(d.code).shift()).cumsum();F[k+'연속']=(s.groupby(b).cumcount()+1)*s
    o=g.open.shift(-1)
    d['r낮1']=(g.close.shift(-1)/o-1)*100;d['r밤1']=(g.open.shift(-2)/g.close.shift(-1)-1)*100
    for h in(3,5,10,20):d[f'r{h}']=(g.close.shift(-h)/o-1)*100
    print('수급 있음(연도별, 거래대금 30억 이상)',(d[d.amt20>=3e9].assign(x=d.acml_vol.notna()).groupby(d.date.str[:4]).x.mean().round(3)).to_dict())
    m=(d.close>=1000)&(d.amt20>=3e9)&(d.day_ret<29)&d.acml_vol.gt(0)&sh(60).notna()&d['r낮1'].notna()
    # 다음날 시가가 상한가 근처면 못 산다
    m&=((o/d.close-1)*100<28)
    return d,m,P,F
def T_(v,h):return np.nanmean([tt(v.iloc[i::h]) for i in range(h)])
def line(r,h):
    o=[]
    for x,y in PER:
        q=r[(r.index.str[:4]>=x)&(r.index.str[:4]<=y)];o+=[q.mean(),T_(q,h)]
    return o
HS={'낮1':1,'밤1':1,'3':3,'5':5,'10':10,'20':20}
if __name__=='__main__':
    d,m,P,F=data();z=d[m].reset_index(drop=True);z['mo']=z.date.str[:6]
    dec=lambda v:np.minimum((v[m].reset_index(drop=True).replace([np.inf,-np.inf],np.nan).groupby(z.date).rank(pct=True).fillna(.5).values*10).astype(np.int32),9)
    Q={k:dec(v) for k,v in {**P,**F}.items()};del P,F,d
    print(len(z),z.date.min(),z.date.max(),'하루',round(len(z)/z.date.nunique()))
    cal=sorted(z.date.unique());pos={x:i for i,x in enumerate(cal)};di=z.date.map(pos).values;idx=z.groupby('mo').indices;mos=sorted(idx)
    fl=[k for k in Q if any(k.startswith(w) for w,_ in WHO) or k.startswith('외+기')];pr=[k for k in Q if k not in fl]
    sing=[];rows=[];mk=[]
    for h,n in HS.items():
        y=z[f'r{h}'];fin=y.notna().values;Um=y.groupby(z.date).mean();mk.append([h]+line((Um-C).dropna(),n))
        for f in fl:
            for lab,k in(('하',0),('상',9)):
                s=fin&(Q[f]==k);r=y[s].groupby(z.date[s]).mean();sing.append([h,f,lab]+line(r-C,n)+line((r-Um.reindex(r.index)),n))
        yy=y.clip(-40,60);yy=(yy-yy.groupby(z.date).transform('mean')).values
        for nm,fs in(('수급만',fl),('가격만',pr),('둘다',fl+pr)):
            K=1+10*len(fs);A=np.zeros((K,K));b=np.zeros(K);p=np.full(len(z),np.nan);used=np.zeros(len(z),bool)
            def X_(ix):
                X=np.zeros((len(ix),K),np.float32);X[:,0]=1;a=np.arange(len(ix))
                for j,f in enumerate(fs):X[a,1+j*10+Q[f][ix]]=1
                return X
            for i,mo in enumerate(mos):
                first=pos[z.date.values[idx[mo]].min()];ix=np.where(fin&~used&(di+n+1<first))[0]
                if len(ix):X=X_(ix);A+=(X.T@X).astype(float);b+=X.T@yy[ix];used[ix]=True
                if i>=8:
                    M=A.copy();M[np.diag_indices(K)]+=1000.;M[0,0]-=1000.;p[idx[mo]]=X_(idx[mo])@np.linalg.solve(M,b)
            z[f'p_{nm}_{h}']=p;q=z[np.isfinite(p)&fin];rk=q.groupby('date')[f'p_{nm}_{h}'].rank(ascending=False,method='first')
            ic=q.groupby('date').apply(lambda g:g[f'p_{nm}_{h}'].rank().corr(g[f'r{h}'].rank()))
            for N in(5,20,50):
                s=q[rk<=N];r=s.groupby('date')[f'r{h}'].mean();rows.append([h,nm,N,ic.mean()]+line(r-C,n)+['|']+line(r-Um.reindex(r.index),n)+[(s[f'r{h}']>C).mean()*100])
        print('끝',h,flush=True)
    print('\n[시장 평균, 비용 후]');print(pd.DataFrame(mk,columns=['보유']+H).round(2).to_string())
    print('\n[묶은 예측 상위 N] 왼쪽=비용 후 실제, 오른쪽=시장 대비(비용 전)');print(pd.DataFrame(rows,columns=['보유','재료','N','순위상관']+H+['|']+['비 '+x for x in H]+['승률']).round(3).to_string())
    S=pd.DataFrame(sing,columns=['보유','특징','쪽','a','at','b','bt','c','ct','x1','x1t','x2','x2t','x3','x3t'])
    print(f'\n[수급 하나씩] {len(S)}개 | 시장 대비 21~23 t>2 {(S.x1t>2).sum()}, 그중 24~25도 t>2 {((S.x1t>2)&(S.x2t>2)).sum()}, 26까지 {((S.x1t>2)&(S.x2t>2)&(S.x3t>2)).sum()} | 비용 후 세 기간 플러스 {((S.a>0)&(S.b>0)&(S.c>0)).sum()}')
    S['m']=S[['x1t','x2t']].min(axis=1);print(S.sort_values('m',ascending=False).head(24).drop(columns='m').round(2).to_string())
    print('못한 쪽');S['m']=S[['x1t','x2t']].max(axis=1);print(S.sort_values('m').head(14).drop(columns='m').round(2).to_string())
    print('비용 후 세 기간 플러스');print(S[(S.a>0)&(S.b>0)&(S.c>0)].sort_values('at',ascending=False).drop(columns='m').head(20).round(2).to_string())
    z.drop(columns=['high','low']+[c for _,c in WHO]).to_pickle(os.path.join(U,'flow_long.pkl'))
