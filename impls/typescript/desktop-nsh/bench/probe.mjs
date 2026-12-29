import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join } from 'node:path'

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
