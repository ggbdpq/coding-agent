import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join } from 'node:path'
import { quantile } from './decision.mjs'

export async function probe(){
  const p=spawn('pwsh',['-NoProfile','-File',join(import.meta.dirname,'probe.ps1')],{windowsHide:true,stdio:['pipe','pipe','inherit']})
  const pending=[]
  createInterface({input:p.stdout}).on('line',line=>{
    const [yes,no]=pending.shift()
    try{
      const {value,error,line:where}=JSON.parse(line)
      if(error)no(Error(where+' '+error));else yes(value)
    }catch(e){no(e)}
  })
  p.once('exit',()=>{ for(const [,no] of pending)no(Error('测量进程退出')) })
  const ask=(op,fields={})=>new Promise((yes,no)=>{
    pending.push([yes,no])
    p.stdin.write(JSON.stringify({op,...fields})+'\n')
  })
  const {cores}=await ask('init')
  const close=async()=>{p.stdin.end();await once(p,'exit')}
  return {ask,close,cores}
}

export function record({ask,cores},children){
  const start=performance.now(), samples=[]
  let timer, running, error, last, initialized
  async function sample(op='sample'){
    const t=performance.now()
    const raw=await ask(op,{children})
    last={ms:t-start,elapsed:performance.now()-t,...raw}
    samples.push(last)
  }
  async function observe(id){
    if(initialized){
      clearInterval(timer)
      await running
      await sample('end')
    }
    initialized=ask('own',{id})
    await initialized
    await sample()
    timer=setInterval(()=>{
      if(!running)running=sample().catch(e=>error=e).finally(()=>{running=null})
    },200)
  }
  async function finish(){
    clearInterval(timer)
    if(!initialized)return {samples}
    await running
    try{await sample('end')}catch(e){error=e}
    const tree=samples.filter(x=>x.rows.some(r=>!r.dead)).map(x=>x.rows.reduce((a,r)=>a+(r.private||0),0))
    const cpu=last?.rows.reduce((a,r)=>a+r.cpu,0)
    const metrics=tree.length?{peakBytes:Math.max(...tree),driverCpuMs:last.driverCpu,
      probeMs:quantile(samples.map(s=>s.elapsed),.5),processCpuMs:cpu,cpuPercent:100*cpu/(cores*last.ms)}:{}
    if(tree.length>=280)metrics.steadyBytes=quantile(tree.slice(-250),.5)
    return {samples,metrics,error:error?.message,alive:last?.rows.filter(x=>!x.dead).map(x=>x.id)}
  }
  async function cpu(){
    const {rows}=await ask('sample',{children})
    return rows.reduce((sum,r)=>sum+r.cpu,0)
  }
  return {observe,finish,cpu}
}