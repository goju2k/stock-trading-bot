"""남은 로컬 자료 시험: (1) 시장 폭(상승 종목 수·신저가 수·급락) 극단 다음날 지수 ETF (2) 종목 급락·연속하락 뒤 반등을 시장 폭과 묶기 (3) 거래정지 뒤 재개 (4) 액면가·가격대 (5) 거래량 메마름"""
import numpy as np,pandas as pd,warnings,os,itertools;warnings.filterwarnings('ignore')
from flow_long import cols,st
from universe import U
from etf_scan import tt
a=pd.read_csv(os.path.join(U,'daily_long.csv'),header=None,names=cols,dtype=st);n=pd.read_csv(os.path.join(U,'daily_adj.csv'),header=None,names=['code','date','mkt','name','open','high','low','close','vol','amt'],dtype={'code':str,'date':str})[cols]
d=pd.concat([a[a.date<n.date.min()],n]).drop_duplicates(['code','date'],keep='last');W=lambda c:d[d.vol>0].pivot(index='date',columns='code',values=c).sort_index().astype(float)
o,c,h,l,am=[W(k) for k in('open','close','high','low','amt')];cal=c.index;r=(c/c.shift(1)-1)*100;r=r.where(r.abs()<31);a20=am.rolling(20).mean()
q=pd.read_csv('data-universe/idx_etf.csv',header=None,names='code date o h l c v amt'.split(),dtype={0:str,1:str,'code':str,'date':str});EO,EC=[q.pivot(index='date',columns='code',values=k).sort_index().reindex(cal) for k in 'oc']
P=[('21-23','20210101','20231231'),('24-25','20240101','20251231'),('26','20260101','20261231')];bad=['20260102','20261119']
B={'상승비율':(r>0).sum(axis=1)/r.notna().sum(axis=1),'평균':r.clip(-15,15).mean(axis=1),'급락-10%수':(r<-10).sum(axis=1),'상한가근처수':(r>25).sum(axis=1),'신저가60':(c<=c.rolling(60).min()).sum(axis=1)/c.notna().sum(axis=1),'신고가60':(c>=c.rolling(60).max()).sum(axis=1)/c.notna().sum(axis=1),'20일선위':(c>c.rolling(20).mean()).sum(axis=1)/c.notna().sum(axis=1),'흩어짐':r.clip(-15,15).std(axis=1),'종가위치':((c-l)/(h-l)).mean(axis=1)}
for k in list(B):B[k+'5']=B[k].rolling(5).mean()
def stat(z,hh=1):
    m=[];t=[]
    for _,a_,b in P:
        w=z[(z.index>=a_)&(z.index<=b)&~z.index.isin(bad)].dropna();m.append(w.mean());t.append(np.mean([tt(w.iloc[i::hh]) if len(w.iloc[i::hh])>5 else 0 for i in range(hh)]))
    return *m,*t
R=[]
for k,x in B.items():
    pr=x.rolling(250,min_periods=120).rank(pct=True)
    for nm,s in(('하위10%',pr<=.1),('상위10%',pr>=.9),('하위3%',pr<=.03),('상위3%',pr>=.97)):
        for e in('122630','252670','233740','251340'):
            for hn,y,hh in(('종가→시가',EO[e].shift(-1)/EC[e]-1,1),('다음날 낮',EC[e].shift(-1)/EO[e].shift(-1)-1,1),('종가→3일',EC[e].shift(-3)/EC[e]-1,3),('종가→5일',EC[e].shift(-5)/EC[e]-1,5),('시가→5일',EC[e].shift(-5)/EO[e].shift(-1)-1,5)):
                z=(y*100-.07).where(s);R.append((k,nm,e,hn,int(s.sum()),*stat(z,hh)))
T=pd.DataFrame(R,columns='특징 쪽 ETF 보유 n a b c ta tb tc'.split());T['m']=T[['ta','tb']].min(axis=1);pd.set_option('display.width',220);print('[시장 폭→지수 ETF] 시험',len(T),'앞 두 기간 t>1.7:',(T.m>1.7).sum(),'그중 26 평균',T[T.m>1.7].c.mean());print(T.sort_values('m',ascending=False).head(12).round(2).to_string(index=False))
# 종목 사건
on=o.shift(-1);ok=(a20>=1e9)&(c>=1000);R=[];gapo=(on/c-1)*100
down=(r<0).astype(int);run=down.copy();
arr=down.values;ru=np.zeros_like(arr)
for t in range(1,len(arr)):ru[t]=np.where(arr[t]>0,ru[t-1]+1,0)
ru=pd.DataFrame(ru,index=cal,columns=c.columns);br=B['평균'];brk=br.reindex(cal)
idx=d[d.vol>0].groupby('code').date.apply(list);pos={x:i for i,x in enumerate(cal)}
halt=pd.DataFrame(False,index=cal,columns=c.columns)
for code,ds in idx.items():
    p=[pos[x] for x in ds]
    for i,j in zip(p,p[1:]):
        if j-i>=4:halt.iat[j,halt.columns.get_loc(code)]=True
dry=am/a20;ma=c.rolling(20).mean();E={'거래재개일(3일+ 정지)':halt,'재개일 -10%':halt&(r<-10),'재개일 +10%':halt&(r>10)}
for th in(5,7,10,15):E[f'{th}일 연속 하락']=ru==th
for th in(-10,-15,-20,-25):E[f'당일 {th}%']=(r<=th)&(r>-29.5)
for th in(-20,-30,-40):E[f'5일 {th}%']=(c/c.shift(5)-1)*100<=th
for k in list(E):
    if '당일' in k or '5일 -' in k or '연속' in k:
        E[k+' & 시장 -1.5%']=E[k]&pd.DataFrame(np.repeat((brk<-1.5).values[:,None],c.shape[1],1),index=cal,columns=c.columns);E[k+' & 시장 보합+']=E[k]&pd.DataFrame(np.repeat((brk>-.3).values[:,None],c.shape[1],1),index=cal,columns=c.columns)
E['거래 메마름 0.2 & 20일선 위']=(dry<.2)&(c>ma);E['거래 메마름 0.2 & 20일선 아래']=(dry<.2)&(c<ma);E['고가마감 신고가60 거래3배']=(c>=c.rolling(60).max())&(dry>3)&(c>=h*.995)&(r<29);E['아래꼬리 5%+ 신저가']=(l<=l.rolling(60).min())&(c/l-1>.05)
for k,s in E.items():
    s=s&ok
    for hn,y,hh in(('종가→시가',on/c-1,1),('다음날 낮',(c.shift(-1)/on-1).where(gapo.abs()<25),1),('종가→3일',c.shift(-3)/c-1,3),('종가→5일',c.shift(-5)/c-1,5),('시가→5일',(c.shift(-5)/on-1).where(gapo<25),5),('시가→20일',(c.shift(-20)/on-1).where(gapo<25),20)):
        y=(y*100).where(y.abs()<1.5);z=y.where(s).mean(axis=1)-.23;R.append((k,hn,int((s&y.notna()).sum().sum()),*stat(z,hh)))
T=pd.DataFrame(R,columns='사건 보유 n a b c ta tb tc'.split());T['m']=T[['ta','tb']].min(axis=1);print('\n[종목 사건, 비용 후·시장차감 없음] 시험',len(T),'앞 두 기간 t>1.7:',(T.m>1.7).sum());print(T.sort_values('m',ascending=False).head(25).round(2).to_string(index=False))
