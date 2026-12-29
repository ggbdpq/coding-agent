import {spawn} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync } from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {seed} from './http.mjs'
const now=()=>performance.now()
const check=(x,msg)=>{ if(!x)throw Error(msg) }
export const scenarios=['empty','configured','history','short','long','tool','switch','idle']
const old={
  ts:[310,34],go:[389,34],draft:[500,656],send:[1036,735],
  active:{ts:[266,20,85,24,0x00786f,28],go:[378,20,35,24,0x00786f,28]},
  enabled:[1013,720,48,28,0x00786f,28],paint:[276,281,16,17,0x1d293d,120],
  idle:[34,151,155,19,0x00786f,28],allow:[375,595]
}
const fresh={
  ts:[825,28],go:[896,28],trajectory:[1011,28],draft:[500,660],send:[1043,720],
  active:{ts:[793,14,68,6,0xffffff,0],go:[883,14,29,6,0xffffff,0]},
  enabled:[1020,707,41,22,0x18181b,46],paint:[260,147,19,18,0x18181b,115],
  idle:[22,210,170,16,0x52525c,97],allow:[1010,597]
}
export async function run({dir,backend,scenario,observe,cpu,ask,ui,shots,cycles=1}){
  const layout=ui==='old'?old:fresh
  const d=mkdtempSync(join(tmpdir(),'tcode-p3-')), project=join(d,'示例项目')
  const storage=join(d,'dev.tcode.workbench')
  const pref=join(storage,'storage.json')
  const metrics={}, frames=[], requests=[], keys={}
  const text='请核对当前项目的测试结果'
  const first='本次检查已完成。'
  const chunks=[first,...(scenario==='long'?Array.from({length:40},(_,i)=>'第 '+(i+1)+' 组通过测试，已核对输入与输出。\n```js\nassert.equal(2 + 2, 4)\n```\n'):['\n\n全部 12 项测试通过，未发现失败用例。'])]
  let app,exit,started,modelError=false,owner=backend,t0
  const model=createServer(async(req,res)=>{
    try{
      let body=''
      for await (const c of req) body+=c
      const {messages}=JSON.parse(body)
      check(req.headers.authorization==='Bearer '+keys[owner] && messages.findLast(x=>x.role==='user').content===text,'模型请求归属或输入不一致')
      const trace={at:now()-t0,chunks:[]}
      requests.push(trace)
      res.writeHead(200,{'content-type':'text/event-stream'})
      const send=delta=>{trace.chunks.push(now()-t0);res.write('data: '+JSON.stringify({choices:[{delta}]})+'\n\n')}
      if(scenario==='tool' && requests.length===1){
        send({tool_calls:[{index:0,id:'review',function:{name:'write',arguments:JSON.stringify({file_path:'review.txt',content:'测试已完成'})}}]})
      }else{
        for(const [i,content] of chunks.entries()){
          if(i)await delay(i===1?360:24)
          send({content})
        }
      }
      res.write('data: '+JSON.stringify({usage:{prompt_tokens:11,completion_tokens:7},choices:[]})+'\n\n')
      res.end('data: [DONE]\n\n')
      trace.end=now()-t0
    }catch{modelError=true;res.destroy()}
  })
  const click=([x,y])=>ask('click',{x,y})
  const shot=(name,boxes=[])=>ask('shot',{file:name&&shots?join(shots,ui+'-'+backend+'-'+name+'.png'):undefined,boxes})
  async function until(fn,label,ms=15000){
    const start=now()
    do{
      check(app.exitCode===null && !modelError,'进程已退出或假模型验证失败')
      const r=await fn()
      if(r)return r
      await delay(16)
    }while(now()-start<ms)
    throw Error(label+' timeout')
  }
  const active=async b=>until(async()=>{
    const f=await shot('',[layout.active[b],layout.active[b==='ts'?'go':'ts']])
    if(f && !metrics.frameProxyMs){
      check(f.w===1100 && f.h===780 && f.dpi===96,'窗口尺寸或 DPI 与预注册条件不符')
      metrics.frameProxyMs=now()-started
    }
    return f && f.counts[0]>150 && f.counts[1]<50
  },'后端激活')
  async function capture(label){
    if(!shots)return
    await delay(180)
    frames.push({label,...await shot(label)})
  }
  async function sizes(label){
    if(!shots)return
    for(const [w,h] of [[1366,768],[1920,1080],[870,690]]){
      await ask('resize',{w,h})
      await capture(label+'-'+w)
    }
    await ask('resize',{w:1116,h:819})
    await delay(200)
  }
  try{
    model.listen(0,'127.0.0.1')
    await once(model,'listening')
    for(const b of ['ts','go'])keys[b]=seed(b,join(d,b),project,'http://127.0.0.1:'+model.address().port+'/v1',scenario)
    mkdirSync(storage)
    writeFileSync(pref,JSON.stringify({backend:backend==='ts'?'TypeScript':'Go'}))
    const env={...process.env,HOME:d,APPDATA:d,LOCALAPPDATA:d,USERPROFILE:d,GIT_CEILING_DIRECTORIES:d,
      TCODE_DATA_DIR:join(d,'ts'),GCODE_DATA_DIR:join(d,'go'),TCODE_KEYSTORE:'off',GCODE_KEYSTORE:'off'}
    started=now()
    app=spawn(join(dir,'Tcode.exe'),[],{cwd:project,env})
    exit=once(app,'exit')
    await observe(app.pid)
    await active(owner)
    metrics.activeMs=now()-started
    if(scenario==='switch'){
      for(let i=0;i<cycles;i++){
        const next=owner==='ts'?'go':'ts'
        const at=now()
        await click(layout[next])
        await active(next)
        owner=next
        frames.push({target:next,activeMs:now()-at})
      }
      metrics.switchActiveMs=frames.at(-1).activeMs
    }
    if(['empty','history','idle'].includes(scenario)){
      if(scenario==='idle')await delay(60000)
      await capture(scenario)
    }else{
      const inputAt=now()
      await click(layout.draft)
      await ask('input',{text})
      await capture('input')
      await until(async()=>(await shot('',[layout.enabled])).counts[0]>130,'输入可发送')
      metrics.readyMs=now()-started
      metrics.inputMs=now()-inputAt
      if(scenario==='switch')metrics.switchMs=metrics.switchActiveMs+metrics.inputMs
    }
    if(['short','long','tool'].includes(scenario)){
      const cpuStart=await cpu()
      t0=now()
      await click(layout.send)
      await until(()=>requests.length,'模型请求')
      metrics.modelReceiveMs=requests[0].at
      if(scenario==='tool'){
        const region=ui==='old'?[270,500,128,32,0x92400e,140]:[975,584,86,24,0x18181b,60]
        await until(async()=>(await shot('',[region])).counts[0]>20,'可审批')
        await capture('approval')
        await sizes('approval')
        const decision=now()
        await click(layout.allow)
        await until(()=>requests.length===2,'审批回流')
        metrics.approvalMs=now()-decision
        check(readFileSync(join(project,'review.txt'),'utf8')==='测试已完成','写入不一致')
      }
      if(scenario!=='tool'){
        await until(async()=>(await shot('',[layout.paint])).counts[0]>15,'首段文本')
        metrics.paintMs=now()-t0
        await capture('first')
      }
      await until(()=>requests.at(-1).end,'模型完成')
      const folder=join(d,owner,'sessions')
      await until(()=>readdirSync(folder).some(f=>f.endsWith('.jsonl') && readFileSync(join(folder,f),'utf8').includes(JSON.stringify(chunks.join('')))),'消息持久化')
      metrics.savedMs=now()-t0
      metrics.modelWaitMs=requests.reduce((sum,r)=>sum+r.end-r.at,0)
      await until(async()=>(await shot('',[layout.idle])).counts[0]>25,'空闲界面')
      metrics.idleMs=now()-t0
      metrics.cpuMs=await cpu()-cpuStart
      metrics.localMs=metrics.idleMs-metrics.modelWaitMs
      await capture(scenario)
      check(requests.length===(scenario==='tool'?2:1),'多余模型调用')
      if(shots && ui==='new' && scenario==='tool'){
        await click(layout.trajectory)
        await capture('trajectory')
      }
    }
    if(shots && ['empty','short','tool'].includes(scenario)){
      await sizes(scenario==='tool' && ui==='new'?'trajectory':scenario)
      if(ui==='new'){
        await click([80,680])
        await capture(scenario+'-dark')
      }
    }
    return {metrics,requests,frames,exitCode:0}
  }finally{
    model.close()
    model.closeAllConnections()
    if(app?.pid && app.exitCode===null){
      await ask('close')
      const limit=AbortSignal.timeout(6000)
      await Promise.race([exit,new Promise(resolve=>limit.addEventListener('abort',resolve))])
      check(app.exitCode===0,'实窗未正常退出，保留现场')
    }
    if(app?.exitCode===0 && scenario==='switch'){
      check(JSON.parse(readFileSync(pref)).backend===(owner==='go'?'Go':'TypeScript'),'退出后偏好未切换')
    }
    if(app?.exitCode===0)rmSync(d,{recursive:true,force:true,maxRetries:3})
  }
}