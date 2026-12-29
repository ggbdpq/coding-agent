import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {compare,decide,gates,quantile} from './decision.mjs'

const dir=resolve(process.argv[2])
const read=f=>readFileSync(join(dir,f),'utf8').replace(/^\uFEFF/,'')
const {mode,plan}=JSON.parse(read('manifest.json'))
const all=read('rounds.jsonl').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s))
const measured=all.filter(x=>x.pair>=0)
const groups=Map.groupBy(measured,x=>[x.layer,x.scenario,x.batch].join('/'))
const rows=[], batches=[{},{}]
const ratio=(f,n)=>n?f/n:null
let verified=mode==='full' && all.length===plan.length && existsSync(join(dir,'end.json'))
const seen=new Set()
for(const x of all){
  if(seen.has(x.index)||!plan[x.index]||Object.entries(plan[x.index]).some(([k,v])=>x[k]!==v))throw Error('清单或轮次不匹配')
  seen.add(x.index)
  if(!x.ok)verified=false
}
function add(group,a,b,field,kind){
  const paired=[]
  const x=a.filter(row=>row.ok&&Number.isFinite(row.metrics[field]))
  const y=b.filter(row=>row.ok&&Number.isFinite(row.metrics[field]))
  const byPair=new Map(y.map(r=>[r.pair,r.metrics[field]]))
  for(const r of x)if(byPair.has(r.pair))paired.push([r.metrics[field],byPair.get(r.pair)])
  const failTS=ratio(a.filter(r=>!r.ok).length,a.length),failGo=ratio(b.filter(r=>!r.ok).length,b.length)
  const [layer,scenario,batch]=group.split('/')
  const base={kind,layer,scenario,batch,field,totalA:a.length,totalB:b.length,failTS,failGo}
  for(const [p,key] of [[.5,'P50'],[.95,'P95'],[1,'max']]){
    const c=compare(paired,p,mode==='full'?2000:500)
    const point={...base,stat:key,...c}
    if(c.n){
      point.a=c.ts;point.b=c.go
      delete point.ts;delete point.go
    }
    rows.push(point)
    if(kind==='go-ts'&&layer==='new')for(const [k,s,m,q] of gates){
      if(s===scenario&&field===m&&q===p)batches[Number(batch)-1][k]={...c,failTS,failGo}
    }
  }
}
for(const [group,data] of groups){
  const fields=new Set(data.flatMap(r=>Object.keys(r.metrics)))
  for(const field of fields){
    const split=b=>data.filter(x=>x.backend===b)
    add(group,split('ts'),split('go'),field,'go-ts')
    if(group.startsWith('new/')){
      const old=groups.get(group.replace('new/','old/'))
      if(old)for(const b of ['ts','go'])add(group,old.filter(x=>x.backend===b),split(b),field,'new-old-'+b)
    }
  }
}
const write=(f,s)=>writeFileSync(join(dir,f),s)
const cols='kind layer scenario batch field stat totalA totalB failTS failGo n a b diff value absLo absHi lo hi'.split(' ')
write('summary.csv',[cols.join(','),...rows.map(r=>cols.map(k=>r[k]??'').join(','))].join('\n')+'\n')
// 验收凭证须来自独立门禁，缺失时一律保留 TS。脚本不写客户端偏好。
const evidence=existsSync(join(dir,'checks.json'))?JSON.parse(read('checks.json')):{}
const checks=['tsCritical','goCritical','strict','switch','noLeaks','safety','twoHourSoak','noCrashes','complete','sameEnvironment']
const missing=checks.filter(k=>evidence[k]!==true)
const decision=decide(batches,verified&&!missing.length)
write('decision.json',JSON.stringify({decision,mode,missing,verified,batches,
  observed:all.length,expected:plan.length,failures:all.filter(r=>!r.ok).map(x=>x.index)},null,2))
const graph=rows.filter(r=>r.kind==='go-ts' && r.n && r.stat==='P50' && ['readyMs','paintMs','idleMs','firstSseMs','peakBytes','steadyBytes'].includes(r.field))
const body=graph.map((r,i)=>{
  const w=v=>Math.round(370*v/Math.max(r.a,r.b,1))
  const label=x=>r.field.endsWith('Bytes')?(x/1048576).toFixed(1)+' MiB':x.toFixed(1)+' ms'
  return '<g transform="translate(20 '+(85+i*38)+')"><text y="14">'+r.layer+' · '+r.scenario+' · '+r.batch+' / '+r.field+'  n='+r.n+'</text>'+
    '<rect x="395" width="'+w(r.a)+'" height="9" fill="#4666a8"/><rect x="395" y="12" width="'+w(r.b)+'" height="9" fill="#00816a"/>'+
    '<text x="785" y="14">'+label(r.a)+' / '+label(r.b)+'</text></g>'
}).join('')
write('chart.svg','<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="'+(105+graph.length*38)+'" font-family="Segoe UI, Microsoft YaHei" font-size="14" fill="#172434"><rect width="100%" height="100%" fill="#fff"/><text x="20" y="30" font-size="19">Tcode · '+mode+' · P50</text><text x="20" y="57">蓝色 TypeScript / 绿色 Go · 各行独立比例 · n 为有效配对数 · 失败率见 CSV</text>'+body+'</svg>')
console.log({decision,observed:all.length,expected:plan.length,failures:all.filter(r=>!r.ok).length,missing})