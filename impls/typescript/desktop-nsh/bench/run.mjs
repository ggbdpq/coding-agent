import {mkdirSync,writeFileSync,appendFileSync,readFileSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {cpus,freemem} from 'node:os'
import * as http from './http.mjs'
import * as window from './window.mjs'
import {record,probe} from './probe.mjs'
import {seed,order,gates} from './decision.mjs'
import {checkpoint} from './resume.mjs'

const [base,mode='pilot',filter='all',selection='all']=process.argv.slice(2)
if(!base||!['pilot','full','screens','stability'].includes(mode))throw Error('参数见 bench.ps1')
const root=resolve(import.meta.dirname,'../.nsh/phase3')
const output=resolve(base)
mkdirSync(output,{recursive:true})
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
function build(ui){
  const dir=join(root,ui,'Tcode')
  const backend=join(dir,'nsh/assets/backend')
  const inputs=readdirSync(backend,{recursive:true,withFileTypes:true}).filter(f=>f.isFile())
    .map(f=>[join(f.parentPath,f.name).slice(backend.length),hash(join(f.parentPath,f.name))]).sort()
  return {dir,zip:hash(join(dir,'../Tcode.zip')),exe:hash(join(dir,'Tcode.exe')),
    bundle:hash(join(dir,'nsh/bundle.nshc')),backend:inputs}
}
const old=build('old'),fresh=build('new')
if(JSON.stringify(old.backend)!==JSON.stringify(fresh.backend))throw Error('新旧包后端不一致')
const plan=[]
for(const [layer,driver] of [['old',window],['new',window],['http',http]]){
  if(selection!=='all' && !selection.split(',').includes(layer))continue
  if(mode==='screens'&&layer==='http'||mode==='stability'&&layer!=='new')continue
  const scenarios=mode==='stability'?['switch','configured']:mode==='screens'?['empty','short','tool','history']:driver.scenarios
  for(const scenario of scenarios){
    if(filter!=='all'&&!filter.split(',').includes(scenario))continue
    if(mode==='pilot'&&filter==='all'&&scenario==='idle')continue
    const special=layer==='http'&&['idle','slow','disconnect','truncated','retry'].includes(scenario)
    const n=layer!=='http'&&gates.some(([,s,,p])=>scenario===s&&p===.95)?100:30
    const pairs=mode==='stability'?(scenario==='configured'?15:1):mode==='full'?(special?1:n):1
    const batches=mode==='full'?2:1
    for(let batch=1;batch<=batches;batch++){
      const warm=mode==='full'&&!special?5:0
      const s=seed+batch*997+driver.scenarios.indexOf(scenario)
      for(const [index,seq] of [...order(warm,s+7),...order(pairs,s)].entries()){
        for(const backend of seq){
          if(mode==='stability'&&scenario==='switch'&&backend==='go')continue
          plan.push({layer,scenario,batch,backend,pair:index-warm,order:seq.join('-')})
        }
      }
    }
  }
}
if(!plan.length)throw Error('没有匹配场景')
const file=join(output,'rounds.jsonl')
const save=(name,obj)=>writeFileSync(join(output,name),JSON.stringify(obj,null,2),{flag:'wx'})
const manifest={mode,seed,filter,selection,old,fresh,node:process.version,nodeHash:hash(process.execPath),
    started:new Date(),gates,plan,scripts:Object.fromEntries(readdirSync(import.meta.dirname).map(f=>[f,hash(join(import.meta.dirname,f))]))}
let offset=0,failures=0
if(process.argv[6] && mode==='full'){
  const source=resolve(process.argv[6],'full')
  const read=name=>readFileSync(join(source,name),'utf8')
  const lines=name=>read(name).trim().split('\n').filter(Boolean)
  const rounds=lines('rounds.jsonl'),resources=lines('resources.jsonl')
  const data=rounds.map(s=>JSON.parse(s))
  offset=checkpoint(JSON.parse(read('manifest.json')),manifest,data,resources.map(s=>JSON.parse(s)))
  failures=data.slice(0,offset).filter(r=>!r.ok).length
  manifest.resume={source,offset,interruptedAt:rounds.length}
  for(const [name,items] of [['rounds',rounds],['resources',resources]])
    writeFileSync(join(output,name+'.jsonl'),items.slice(0,offset).map(x=>x+'\n').join(''),{flag:'wx'})
}else writeFileSync(file,'',{flag:'wx'})
save('manifest.json',manifest)
const p=await probe()
const cpu=()=>cpus().reduce(([idle,all],{times})=>[idle+times.idle,all+Object.values(times).reduce((x,y)=>x+y,0)],[0,0])
try{
  // 在正式启动前热身探针，避免把 PowerShell / Add-Type 的初始化计入。
  await p.ask('own',{id:process.pid})
  await p.ask('sample')
  await p.ask('end')
  for(const [i,item] of plan.entries()){
    if(i<offset)continue
    const {layer,scenario,backend}=item
    const driver=layer==='http'?http:window
    const tracker=record(p,layer!=='http'||scenario==='tool')
    const dir=layer==='old'?old.dir:fresh.dir
    const utc=new Date().toISOString(), start=performance.now(), [idle,total]=cpu()
    const result={...item,utc,index:i,mode,free:freemem(),ok:false}
    try{
      const data=await driver.run({...p,...tracker,dir,backend,scenario,ui:layer,
        shots:mode==='screens'?output:null,cycles:mode==='stability'?200:1})
      Object.assign(result,data,{ok:data.exitCode===0})
    }catch(e){
      result.error=e.message.replace(/https?:\/\/\S+/gi,'[地址]').replace(/Bearer\s+\S+/gi,'[认证]')
    }
    const sample=await tracker.finish()
    const [endIdle,endTotal]=cpu()
    result.hostBusy=endTotal>total?1-(endIdle-idle)/(endTotal-total):null
    result.elapsed=performance.now()-start
    result.metrics={...result.metrics,...sample.metrics}
    if(sample.error||sample.alive?.length){
      result.ok=false
      result.probeError=sample.error
      result.alive=sample.alive
    }
    appendFileSync(file,JSON.stringify(result)+'\n')
    appendFileSync(join(output,'resources.jsonl'),JSON.stringify({index:i,samples:sample.samples})+'\n')
    if(!result.ok)failures++
    if(!result.ok||i%10===0)console.log(i+1,'/',plan.length,layer,scenario,backend,result.ok?'ok':result.error||result.probeError||'exit')
    if(sample.alive?.length)throw Error('存在未退出进程，停止启动后续窗口')
  }
  save('end.json',{end:new Date(),failures,total:plan.length})
  if(failures)process.exitCode=1
}finally{await p.close()}
