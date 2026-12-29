// 在采样前固定，前 3 项为主项。CPU 和峰值按场景分别检查。
export const gates=[
  ['start','configured','readyMs',.5,30], ['memory','idle','steadyBytes',.5,30],
  ['first','short','paintMs',.95,100], ['longFirst','long','paintMs',.95,100],
  ['longEnd','long','idleMs',.95,100], ['toolTime','tool','idleMs',.95,100],
  ...['short','long','tool'].flatMap(s=>['cpuMs','peakBytes'].map(k=>[s+k,s,k,.5,30]))
]
export const seed=20261229
function random(s) {
  return ()=>((s=(Math.imul(1664525,s)+1013904223)>>>0)/4294967296)
}
export function order(n,s) {
  const r=random(s), a=Array.from({length:n},(_,i)=>i%2?['ts','go']:['go','ts'])
  for(let i=n-1;i>0;i--) {
    const j=Math.floor(r()*(i+1))
    ;[a[i],a[j]]=[a[j],a[i]]
  }
  return a
}
export function quantile(a,p) {
  if(!a.length)return null
  const b=a.toSorted((x,y)=>x-y)
  if(p===.5 && !(b.length%2))return (b[b.length/2-1]+b[b.length/2])/2
  return b[Math.ceil(b.length*p)-1]
}
export function compare(pairs,p,rounds=2000) {
  const stat=a=>{
    const ts=quantile(a.map(x=>x[0]),p), go=quantile(a.map(x=>x[1]),p)
    return {ts,go,diff:go-ts,value:ts>0?(go-ts)*100/ts:null}
  }
  if(!pairs.length)return {n:0}
  const point=stat(pairs), r=random(seed), delta=[], percent=[]
  for(let i=0;i<rounds;i++){
    const sample=stat(pairs.map(()=>pairs[Math.floor(r()*pairs.length)]))
    delta.push(sample.diff)
    percent.push(sample.value)
  }
  return {...point,n:pairs.length,absLo:quantile(delta,.025),absHi:quantile(delta,.975),
    lo:percent.includes(null)?null:quantile(percent,.025),hi:percent.includes(null)?null:quantile(percent,.975)}
}
export function decide(batches,verified=false) {
  if(verified!==true || batches.length!==2)return 'ts'
  for(const b of batches)for(const [k,,,,n] of gates){
    const x=b?.[k]
    if(!x || !Number.isInteger(x.n) || x.n<n || !Number.isFinite(x.value) || x.value>5 ||
       !Number.isFinite(x.hi) || !(x.failGo<=x.failTS))return 'ts'
  }
  return gates.slice(0,3).filter(([k])=>batches.every(b=>b[k].value<=-15 && b[k].hi<0)).length>=2?'go':'ts'
}