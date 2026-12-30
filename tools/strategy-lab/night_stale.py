"""점수표를 새로 안 배우고 오래 쓰면 얼마나 나빠지나: 매달 갱신 vs 1년에 한 번 갱신 (무리 짝은 그대로 매달)"""
import io,contextlib
with contextlib.redirect_stdout(io.StringIO()):
    from night_group import *
def stale(z,R,fs,every,lam=1000.):
    k=1+10*len(fs);D=np.zeros((len(z),k),np.float32);D[:,0]=1
    for j,f in enumerate(fs):D[np.arange(len(z)),1+j*10+R[f]]=1
    A=np.zeros((k,k));b=np.zeros(k);p=np.full(len(z),np.nan);y=z.yy.values;w=None
    for i,(m_,ix) in enumerate(z.groupby('mo').indices.items()):
        X=D[ix].astype(float)
        if i>=3 and (w is None or (i%every==0)):M=A.copy();M[np.diag_indices(k)]+=lam;M[0,0]-=lam;w=np.linalg.solve(M,b)
        if w is not None:p[ix]=X@w
        A+=X.T@X;b+=X.T@y[ix]
    return p
for ev in(1,3,6,12):
    v=port(z,stale(z,R,B+gs,ev),5)[0];v=v[~v.index.isin(['20251231','20261118'])&(v.index>='20220101')];print(f'{ev}달마다',round(v.mean(),3),'t',round(tt(v),1),v.groupby(v.index.str[:4]).mean().round(2).to_dict())
