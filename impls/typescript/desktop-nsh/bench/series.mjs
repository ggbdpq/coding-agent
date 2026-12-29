// 从同一 suite 的原始样本离线汇总，不启动被测程序。
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {quantile} from './decision.mjs'
const path=resolve(process.argv[2])
const list=f=>existsSync(join(path,f))?readFileSync(join(path,f),'utf8').split('\n').filter(Boolean).map(x=>JSON.parse(x)):[]
const save=(f,data)=>writeFileSync(join(path,f),data)
const median=a=>quantile(a,.5)
const sum=(a,k)=>a.reduce((n,x)=>n+(x[k]||0),0)
const fields=['private','working','handles','threads']
const memory=a=>Object.fromEntries(fields.map(k=>[k,sum(a.filter(p=>!p.dead),k)]))
const rounds=list('full/rounds.jsonl')
const details=['index,layer,scenario,batch,pair,backend,ok,part,samples,intervalP50,peakPrivate,lastPrivate,peakWorking,lastWorking,peakHandles,lastHandles,peakThreads,lastThreads,cpuMs']
const groups=new Map()
for(const {index,samples} of list('full/resources.jsonl')){
  const r=rounds[index]
  if(!r||r.index!==index)throw Error('采样与轮次不匹配')
  const role=p=>p.name==='Tcode'?'nsh':['node','gcode'].includes(p.name)?'backend':'child'
  for(const part of ['tree','nsh','backend','child']){
    const select=p=>part==='tree'||role(p)===part
    const live=samples.filter(s=>s.rows.some(p=>!p.dead&&select(p)))
    if(!live.length)continue
    const trajectory=live.map(s=>memory(s.rows.filter(select)))
    const cpu=new Map()
    for(const s of samples)for(const p of s.rows.filter(select))cpu.set(p.birth+'-'+p.id,p.cpu)
    const interval=median(live.slice(1).map((s,i)=>s.ms-live[i].ms))
    const peaks=fields.flatMap(k=>[Math.max(...trajectory.map(t=>t[k])),trajectory.at(-1)[k]])
    details.push([index,r.layer,r.scenario,r.batch,r.pair,r.backend,r.ok,part,live.length,interval,...peaks,[...cpu.values()].reduce((n,v)=>n+v,0)].join(','))
    if(part==='tree'&&r.ok&&r.pair>=0){
      const key=[r.layer,r.scenario,r.backend].join('/')
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push({interval,...r.metrics})
    }
  }
}
save('resource-summary.csv',details.join('\n')+'\n')
const reduce=key=>Object.fromEntries([...groups].map(([k,items])=>[k,median(items.map(x=>x[key]).filter(Number.isFinite))]))
const summary={rows:rounds.length,failed:rounds.filter(r=>!r.ok).length,sampleIntervalMedianMs:reduce('interval'),
  driverCpuMedianMs:reduce('driverCpuMs'),probeMedianMs:reduce('probeMs'),soak:{}}
const timeline=['backend,round,ms,private,working,handles,threads,driverCpu']
for(const b of ['ts','go']){
  const data=list('soak/soak-'+b+'.jsonl')
  const of=type=>data.filter(x=>x.type===type)
  const points=of('reference').map(({round,ms,rows,driverCpu})=>({round,ms,...memory(rows),driverCpu}))
  for(const p of points)timeline.push([b,p.round,p.ms,...fields.map(k=>p[k]),p.driverCpu].join(','))
  const last=of('end')[0]
  const growth=Object.fromEntries(fields.map(k=>{
    const y=points.map(p=>p[k])
    if(y.length<2)return [k,null]
    const x=points.map(p=>p.ms/3600000)
    const mean=v=>v.reduce((a,b)=>a+b,0)/v.length
    const center=x.map(t=>t-mean(x))
    const slope=center.reduce((a,t,i)=>a+t*y[i],0)/center.reduce((a,t)=>a+t*t,0)
    return [k,{start:y[0],end:y.at(-1),perHour:slope}]
  }))
  summary.soak[b]={turns:of('turn').length,reference:points.length,durationMs:of('duration')[0]?.durationMs,
    exitCode:last?.exitCode,cleanExit:last?.rows.every(p=>p.dead),overrun:of('overrun').length,
    failed:of('failed').map(r=>({stage:r.stage,round:r.round,error:r.error})),growth}
}
save('soak.csv',timeline.join('\n')+'\n')
const stability=list('stability/rounds.jsonl')
summary.stability={passedOpens:stability.filter(r=>r.ok&&r.scenario==='configured').length,
  switches:stability.find(r=>r.ok&&r.scenario==='switch')?.frames.length||0,failures:stability.filter(r=>!r.ok).length}
save('series.json',JSON.stringify(summary,null,2))
console.log({rows:summary.rows,failed:summary.failed,stability:summary.stability})