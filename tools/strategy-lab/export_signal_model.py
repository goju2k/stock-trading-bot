"""trading-server 신호 매매가 쓰는 점수표를 내보낸다 -> apps/trading-server/src/signals/model.json
  밤사이 매매: 릿지 가중치(특징 24개 x 10칸), 종목별 비슷한 10종목 / 급락일 밤: 최근 전 종목 평균 등락
연구 결과(night_group.py, breadth_night.py)와 같은 계산. 1년에 한 번만 갱신해도 성적이 거의 같다(night_stale.py).
  python export_signal_model.py            # 점수표
  python export_signal_model.py fixture    # + 서버 계산 대조용 자료 data-universe/signal_fixture.json
"""
import io,contextlib,json,sys
with contextlib.redirect_stdout(io.StringIO()):
    from night_group import *
    import group_lead as gl
fs=B+gs;k=1+10*len(fs);D=np.zeros((len(z),k),np.float32);D[:,0]=1
for a,f in enumerate(fs):D[np.arange(len(z)),1+a*10+R[f]]=1
A=np.zeros((k,k));b=np.zeros(k);y=z.yy.values
for m_,ix in z.groupby('mo').indices.items():X=D[ix].astype(float);A+=X.T@X;b+=X.T@y[ix]
A[np.diag_indices(k)]+=1000;A[0,0]-=1000;w=np.linalg.solve(A,b)
cal=gl.cal;T=len(cal);a0=T-250;codes=np.array(gl.c.columns)
u=np.flatnonzero(gl.Lq[-1]&(np.isfinite(gl.D_[a0:]).mean(0)>.95));Z=gl.R_[a0:][:,u];Z=(Z-Z.mean(0))/(Z.std(0)+1e-9);same=Z.T@Z/len(Z);np.fill_diagonal(same,0);nb=np.argsort(-same,axis=1)[:,:10];wt=np.take_along_axis(same,nb,1)
peers={codes[u[i]]:[[codes[u[q]] for q in nb[i]],[round(float(q),4) for q in wt[i]]] for i in range(len(u))}
c_,r_=gl.c,(gl.c/gl.c.shift(1)-1)*100;r_=r_.where(r_.abs()<31);br=r_.clip(-15,15).mean(axis=1)
n=pd.read_csv(os.path.join(U,'daily_adj.csv'),header=None,names=['code','date','mkt','name','open','high','low','close','vol','amt'],dtype={'code':str,'date':str});n=n[n.date==n.date.max()]
M=dict(asOf=str(cal[-1]),features=fs,weights=[round(float(q),6) for q in w],universe=[[r.code,r.name_,r.mkt] for r in n.rename(columns={'name':'name_'}).itertuples()],peers=peers,breadth=[[str(x),round(float(v),4)] for x,v in br.tail(260).items()])
p='../../apps/trading-server/src/signals/model.json';json.dump(M,open(p,'w',encoding='utf-8'),ensure_ascii=False,separators=(',',':'));print('점수표',M['asOf'],'특징',len(fs),'종목',len(M['universe']),'무리',len(peers),'크기KB',os.path.getsize(p)//1024)
if sys.argv[1:]==['fixture']:
    # 같은 가중치·같은 무리로 과거 며칠을 다시 계산해 서버 코드의 결과와 비교할 정답
    pidx={x:i for i,x in enumerate(codes)};out=[]
    raw=pd.read_csv(os.path.join(U,'daily_long.csv'),header=None,names=cols,dtype={0:str,1:str,'code':str,'date':str});raw=pd.concat([raw[raw.date<load_daily().date.min()],load_daily()[cols]]).drop_duplicates(['code','date'],keep='last');raw=raw[raw.vol>0].sort_values(['code','date'])
    for day in('20260316','20260708','20261013','20261127','20261222'):
        t=list(cal).index(day);G=np.full(len(codes),np.nan);G1=G.copy()
        x=gl.R_[t]
        for c0_,(q,v) in peers.items():
            j=[pidx[s] for s in q];v=np.array(v);G[pidx[c0_]]=(x[j]*v).sum()/v.sum();G1[pidx[c0_]]=(x[j]>3).mean()
        s=z.date.values==day;zz=z[s];ii=zz.code.map(pidx).values;g,g1=G[ii],G1[ii];mk=zz.day_ret.mean();own_=np.digitize(zz.day_ret,[-3,0,2,5,10])
        dd=lambda v:np.minimum((pd.Series(v).rank(pct=True).fillna(.5).values*10).astype(int),9)
        E_={'무리':dd(g),'무리3%비율':dd(g1+g*1e-4),'무리-나':dd(g-(zz.day_ret.values-mk)),'무리x나':dd(np.where((own_>=2)&(own_<=3),g+100,g))}
        pv=np.full(len(zz),w[0])
        for a,f in enumerate(fs):pv+=w[1+a*10+(E_[f] if f in E_ else R[f][s])]
        h=raw[raw.date<=day].groupby('code').tail(101);h=h[h.groupby('code').date.transform('max')==day]
        bars={c1:q[['date','open','high','low','close','vol','amt']].values.tolist() for c1,q in h.groupby('code')}
        out.append(dict(day=day,bars=bars,scores={c1:round(float(q),6) for c1,q in zip(zz.code,pv)},breadth=float(br[day])))
    json.dump(out,open('data-universe/signal_fixture.json','w'));print('대조 자료',[(o['day'],len(o['scores']),len(o['bars'])) for o in out])
