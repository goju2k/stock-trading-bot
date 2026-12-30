"""밤사이 매매 + 무리 특징(G=비슷한 10종목 오늘 평균 초과등락, G1=그중 3%+ 비율, G-나) """
from night_refine import *
z,R,P,Q=data();n=np.load(os.path.join(U,'group_ret.npz'),allow_pickle=True);ci={x:i for i,x in enumerate(n['cal'])};cj={x:i for i,x in enumerate(n['codes'])};i=z.date.map(ci).values;j=z.code.map(cj).values
G=n['G'][i,j];G1=n['G1'][i,j];mkt=z.day_ret.groupby(z.date).transform('mean')
def dec(v):v=pd.Series(v);return np.minimum((v.groupby(z.date).rank(pct=True).fillna(.5).values*10).astype(int),9)
R['무리']=dec(G);R['무리3%비율']=dec(G1+G*1e-4);R['무리-나']=dec(G-(z.day_ret-mkt));own=np.digitize(z.day_ret,[-3,0,2,5,10]);R['무리x나']=dec(np.where((own>=2)&(own<=3),G+100,G))
print('무리 있음',np.isfinite(G).mean().round(3));B=P+Q;gs=['무리','무리3%비율','무리-나','무리x나'];rows=[]
ms={'전부(보류 중)':B,**{'+'+g:B+[g] for g in gs},'+무리 4개':B+gs}
pr={k:model(z,R,f) for k,f in ms.items()}
for k,p in pr.items():
    for N in(3,5,10,20):r,_=port(z,p,N);v=r[~r.index.isin(['20251231','20261118'])];cu=v.cumsum();rows.append([k,N,v.mean(),tt(v),(v>0).mean()*100,(cu-cu.cummax()).min()]+line(v)+[v[v.index>='20260701'].mean()])
pd.set_option('display.width',240);print(pd.DataFrame(rows,columns=['구성','N','평균','t0','승률','낙폭']+H+['26하반기']).round(3).to_string())
z.assign(p=pr['+무리 4개'],G=G,G1=G1)[['date','code','close','on','day_ret','p','G','G1']].to_pickle(os.path.join(U,'night_group.pkl'))
