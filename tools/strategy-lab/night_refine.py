"""밤사이 매매 다듬기. 고르기 2021~23 / 확인 2024~25 / 마지막 2026. 매달 앞으로 학습은 그대로."""
import os, warnings, numpy as np, pandas as pd
warnings.filterwarnings('ignore')
from universe import U, load_daily
from etf_scan import tt
pd.set_option('display.width',230)
C=.23;cols='code date mkt open high low close vol amt'.split()
def data():
    a=pd.read_csv(os.path.join(U,'daily_long.csv'),header=None,names=cols,dtype={0:str,1:str,'code':str,'date':str}).drop_duplicates(['code','date'],keep='last')
    n=load_daily()[cols];d=pd.concat([a[a.date<n.date.min()],n]);d=d[d.vol>0].sort_values(['code','date']).reset_index(drop=True);g=d.groupby('code')
    T=lambda s,f:s.groupby(d.code).transform(f)
    pc=g.close.shift(1);d['day_ret']=(d.close/pc-1)*100;cal=sorted(d.date.unique());nx=dict(zip(cal[:-1],cal[1:]))
    d['no']=g.open.shift(-1);d['on']=(d.no/d.close-1)*100;adj=g.date.shift(-1)==d.date.map(nx)
    past=((d.open/pc-1)*100).clip(-20,20);intr=((d.close/d.open-1)*100).clip(-25,25)
    amt20=T(d.amt,lambda s:s.rolling(20,min_periods=5).mean());h20=g.high.transform(lambda s:s.shift(1).rolling(20,min_periods=5).max())
    P={'당일등락':d.day_ret,'종가위치':(d.close-d.low)/(d.high-d.low).replace(0,np.nan),'시가대비':d.close/d.open-1,'거래폭발':d.vol/g.vol.transform(lambda s:s.shift(1).rolling(20,min_periods=5).mean()),'변동폭':d.high/d.low-1,
       '5일':pc/g.close.shift(6)-1,'20일':pc/g.close.shift(21)-1,'고점대비':d.close/h20-1,'거래대금':np.log(amt20)}
    Q={'오늘갭':past,'밤20일':T(past,lambda s:s.rolling(20,min_periods=10).mean()),'밤60일':T(past,lambda s:s.rolling(60,min_periods=20).mean()),'밤5일':T(past,lambda s:s.rolling(5,min_periods=3).mean()),
       '낮20일':T(intr,lambda s:s.rolling(20,min_periods=10).mean()),'낮60일':T(intr,lambda s:s.rolling(60,min_periods=20).mean()),'변동성20':T(d.day_ret,lambda s:s.rolling(20,min_periods=10).std()),'가격':np.log(d.close),
       '오늘대금/시총대용':d.amt/amt20,'60일':d.close/g.close.shift(60)-1,'코스닥':(d.mkt=='Q').astype(float)}
    ok=(d.close>=1000)&(d.day_ret<29)&(d.day_ret>-30.5)&(amt20>=3e9)&d.on.notna()&adj&pc.notna()
    z=d[ok].reset_index(drop=True);R={}
    for k,v in {**P,**Q}.items():
        v=v[ok].reset_index(drop=True);R[k]=np.minimum((v.groupby(z.date).rank(pct=True).fillna(.5).values*10).astype(int),9) if k!='코스닥' else (v.values*9).astype(int)
    y=z.on.clip(-20,20);z['yy']=y-y.groupby(z.date).transform('mean');z['mo']=z.date.str[:6];z['코스닥']=R['코스닥'];return z,R,list(P),list(Q)
def model(z,R,fs,lam=1000.,half=None):
    k=1+10*len(fs);D=np.zeros((len(z),k),np.float32);D[:,0]=1
    for j,f in enumerate(fs):D[np.arange(len(z)),1+j*10+R[f]]=1
    A=np.zeros((k,k));b=np.zeros(k);p=np.full(len(z),np.nan);y=z.yy.values
    for i,(m_,ix) in enumerate(z.groupby('mo').indices.items()):
        X=D[ix].astype(float)
        if i>=3:
            M=A.copy();M[np.diag_indices(k)]+=lam;M[0,0]-=lam;p[ix]=X@np.linalg.solve(M,b)
        if half:A*=.5**(1/half);b*=.5**(1/half)
        A+=X.T@X;b+=X.T@y[ix]
    return p
PER=(('21~23','2021','2023'),('24~25','2024','2025'),('26','2026','2026'))
def line(r):
    o=[]
    for _,a,b in PER:
        x=r[(r.index.str[:4]>=a)&(r.index.str[:4]<=b)];o+= [x.mean(),tt(x)]
    return o
def port(z,p,N=20,th=None):
    q=z.assign(p=p).dropna(subset=['p']);s=q[q.groupby('date').p.rank(ascending=False,method='first')<=N]
    if th is not None:s=s[s.p>th]
    return s.groupby('date').on.mean()-C,s
H=['21~23','t','24~25','t','26','t']
if __name__=='__main__':
    z,R,P,Q=data();print(len(z),z.date.min(),z.date.max())
    rows=[];base=model(z,R,P)
    ic=lambda p:(lambda q:q.groupby('date').apply(lambda g:g.p.rank().corr(g.on.rank())))(z.assign(p=p).dropna(subset=['p']))
    def add(l,p):
        r,_=port(z,p);rows.append([l,ic(p).mean()]+line(r))
    add('기본 9개',base)
    for f in Q:add('+'+f,model(z,R,P+[f]))
    full=model(z,R,P+Q);add('+전부',full)
    for h in(6,12,24):add(f'전부, 최근 가중(반감 {h}달)',model(z,R,P+Q,half=h))
    for l in(100.,10000.):add(f'전부, 릿지 {l:.0f}',model(z,R,P+Q,lam=l))
    print('[재료] 상위 20종목, 비용 후 하루 %');print(pd.DataFrame(rows,columns=['구성','순위상관']+H).round(3).to_string())
    z['p0']=base;z['p1']=full;z.drop(columns=['open','high','low','no']).to_pickle(os.path.join(U,'night_ref.pkl'))
    rows=[]
    for l,p in(('기본',base),('전부',full)):
        for N in(3,5,10,20,40):
            r,_=port(z,p,N);rows.append([l,N,'-',len(r)]+line(r))
        for th in(.1,.2,.3,.4,.5):
            r,s=port(z,p,20,th);rows.append([l,20,f'예상>{th}',len(r)]+line(r))
    print('\n[종목 수·문턱]');print(pd.DataFrame(rows,columns=['모델','N','문턱','날']+H).round(3).to_string())
