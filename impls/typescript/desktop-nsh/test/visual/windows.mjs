import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,utimesSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {probe} from '../../bench/probe.mjs'
import {key,read,save,sizes,sha} from './scenes.mjs'
import {loadPNG, bounds} from './pixels.mjs'
import {setTimeout as wait} from 'node:timers/promises'


async function until(check,label){
  const deadline=Date.now()+17000
  while(Date.now()<deadline){
    const result=await check()
    if(result)return result
    await wait(130)
  }
  throw Error('等待超时 '+label)
}

function invalid(img,state,dark,scale){
  const color=img.data[4*(img.width-6+img.width*6)+1]
  if(state==='settings')return color>235 || color<100
  if(Math.abs(color-(dark?30:255))>4)return true
  const w=img.width
  const marker=(test,top,bottom)=>bounds(img,[0,Math.round(top*scale),w,Math.round(bottom*scale)],test)
  const orange=(g,r,b)=>r>205&&g<175&&b<100
  const green=(g,r,b)=>g>r+28&&g>b+10
  if(state==='new')return !marker(orange,70,350)
  if(state==='trace')return !marker(orange,120,620)
  if(state==='pending'||state==='folded')return !marker(orange,0,54)||!marker(green,54,400)
  return !marker(green,0,54)
}

export async function capture({exe,dpi,out,base,build}){
  const dir=mkdtempSync(join(tmpdir(),'Studio ')), project=join(dir,'coding-agent'), data=join(dir,'ts'),go=join(dir,'go')
  const projects=[project,join(dir,'agent-hub'),join(dir,'qoder-proxy-api')]
  for(const d of [...projects,join(project,'test'),join(project,'src/shell'),go,join(data,'sessions')])mkdirSync(d,{recursive:true})
  execFileSync('git',['init','-q','-b','codex/runtime-contracts'],{cwd:project,windowsHide:true})
  const path='test/stop-write.test.mjs'
  const q='给停止任务补一条回归测试。先让我看看你准备怎么改。'
  const title='停止任务后的写入保护'
  const a='现有用例只检查了任务是否停止，漏掉了已经在途的写入。在停止信号发出后再返回一次工具结果，验证它没有写入文件。'
  const old='test("stop blocks late writes", async () => {\n  const task = await startTask()\n})'
  const added=old.replace('})','  await task.stop()\n  await task.deliver("late result")\n  assert.equal(task.writes.length, 0)\n})')
  writeFileSync(join(project,path),'\n'.repeat(17)+old)
  writeFileSync(join(project,'src/shell/web.ts'),'export {}')
  const sessions=join(data,'sessions')
  for(const [i,name] of [title,'恢复中断的会话','补充 SSE 断流测试','整理双后端启动流程'].entries()){
   const file=join(sessions,'history'+i+'.jsonl')
   writeFileSync(file,[{type:'meta',sessionId:'task'+i,cwd:project,ts:Date.UTC(2026,11,29,4)-[0,1,4,5][i]*86400000},{type:'message',message:{role:'user',content:name}}].map(o=>JSON.stringify(o)).join('\n')+'\n')
   utimesSync(file,new Date(0),new Date(Date.UTC(2026,11,29,4)-[0,1,4,5][i]*86400000))
  }
  let requests=0, sent=[]
  const server=createServer(async(req,res)=>{
   let data=''
   for await(const c of req)data+=c
   const {messages}=JSON.parse(data)
   res.writeHead(200,{'content-type':'text/event-stream'})
   const send=delta=>res.write('data: '+JSON.stringify({choices:[{delta}]})+'\n\n')
   const call=(id,name,args)=>({index:id,id:'tool'+requests+'-'+id,function:{name,arguments:JSON.stringify(args)}})
   requests++
   sent.push(messages.findLast(m=>m.role==='user')?.content)
   if(requests===1||requests===4)send({tool_calls:[call(0,'read',{file_path:'src/shell/web.ts'}),call(1,'read',{file_path:path})]})
   else if(requests===2||requests===5) {
      send({content:a})
      send({tool_calls:[call(0,'edit',{file_path:path,old_string:old,new_string:added})]})
   }else send({content:'已收到工具返回。'})
   res.end('data: [DONE]\n\n')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  writeFileSync(join(data,'config.json'),JSON.stringify({workspace:project,projects,apiKey:'test-only',model:'GPT-5.4',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',protocol:'openai'}))
  writeFileSync(join(go,'config.json'),JSON.stringify({...read(join(data,'config.json')),model:'Go-test',apiKey:'test-go'}))
  const {ask,close}=await probe()
  const app=spawn(exe,[],{env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir,ComSpec:process.env.ComSpec,APPDATA:dir,LOCALAPPDATA:dir,HOME:dir,USERPROFILE:dir,TCODE_DATA_DIR:data,GCODE_DATA_DIR:go,TCODE_KEYSTORE:'off',GCODE_KEYSTORE:'off',GIT_CEILING_DIRECTORIES:dir},cwd:project})
  const exit=once(app,'exit')
  const frames={},checks=[]
  const click=async(x,y)=>{
    await ask('click',{x:Math.round(x*scale),y:Math.round(y*scale)})
    await ask('park')
    await wait(125)
  }
  const spec=(state,w=1366,h=900)=>read(join(base,key(w,h,state)+'.json')).elements
  const hit=async(selector,state='pending')=>{
    const [x,y,w,h]=spec(state)[selector].rect
    await click(x+w/2,y+h/2)
  }
  const files=()=>readdirSync(sessions).filter(n=>n.endsWith('.jsonl'))
  function idOf(n){
    const line=readFileSync(join(sessions,n),'utf8').split('\n')[0]
    return line && JSON.parse(line).sessionId
  }
  const fileContent=()=>readFileSync(join(project,path),'utf8')
  async function activate(selector,state,name){
    const prior=new Set(files())
    const next=()=>files().find(f=>!prior.has(f)&&idOf(f))
    if(selector==='.nav button'){
      const [x,y,w,h]=spec('new')[selector].rect.map(v=>Math.round(v*scale))
      // JSONL 在切换状态发布前生成，上一轮请求收尾时按钮仍可能禁用。
      await until(async()=> (await ask('shot',{boxes:[[x,y,w,h,0x242427,60]]})).counts[0]>20,'新建按钮恢复可用')
    }
    await hit(selector,state)
    const n=await until(next,name)
    await wait(510)
    return idOf(n)
  }
  async function newTask(previous){
    const id=await activate('.nav button','new','新建会话')
    assert.ok(id && id!==previous)
    if(!previous) return
    // 空续写不在侧栏重复展示同题样本。保留旧文件，避免后端枚举后再读取时文件已被移走。
    const meta={type:'meta',sessionId:previous,cwd:project,ts:Date.now()}
    writeFileSync(join(sessions,'fixture-'+requests+'.jsonl'),JSON.stringify(meta)+'\n')
    writeFileSync(join(sessions,'titles.json'),JSON.stringify({[id]:title}))
    await hit('#draft','new')
    await ask('input',{text:q})
    await wait(400)
    const next=requests+2
    await hit('#sendBtn','new')
    await until(()=>requests>=next,'模型读文件后请求 edit')
    await wait(380)
    assert.equal(sent.at(-1),q)
    assert.equal(requests,next)
    assert.ok(fileContent().endsWith(old))
    return id
  }
  let scale=1, win
  async function size(w,h){
    const target=[Math.round(w*scale),Math.round(h*scale)]
    let width=target[0],height=target[1]
    for(let i=0;i<4;i++){
      await ask('resize',{w:width,h:height})
      await wait(140)
      const frame=await ask('shot')
      if(frame.w===target[0] && frame.h===target[1]) return
      width+=target[0]-frame.w
      height+=target[1]-frame.h
    }
    throw Error('客户区不匹配 '+target)
  }
  async function snap(state,dark=false,w=1366,h=900){
    const name=key(w,h,state,dark)
    const file=join(out,name+'-nsh.png')
    await ask('park')
    await wait(240)
    let prev
    for(let k=0;k<14;k++){
      const frame=await ask('shot',{file})
      const hash=sha(file)
      if(hash===prev){
        assert.equal(frame.dpi,win.dpi)
        assert.equal(frame.w,Math.round(w*scale))
        assert.equal(frame.h,Math.round(h*scale))
        const img=loadPNG(file)
        assert.ok(!invalid(img,state,dark,scale),'状态异常 '+name)
        frames[name]={...frame,hash,stable:true,attempts:k+1}
        console.log('Win32',name)
        return img
      }
      prev=hash
      await wait(75)
    }
    throw Error('连续帧不同 '+name)
  }
  async function sweep(state){
    for(const dark of [false,true]){
      if(dark)await hit('.theme-button')
      for(const [w,h] of sizes){await size(w,h);await snap(state,dark,w,h)}
      await size(...sizes[0])
    }
    await hit('.theme-button')
  }
  async function decide(allow){
    const before=requests
    await hit(allow?'.decision .primary':'.decision .border')
    await until(()=>requests===before+1,'审批结果回执')
    await wait(720)
    assert.equal(fileContent(),'\n'.repeat(17)+(allow?added:old))
    checks.push(allow?'允许一次后文件内容匹配':'拒绝后文件不变')
    await snap(allow?'allow':'deny')
  }
  const children=async()=> (await ask('sample')).rows.filter(r=>!r.dead && r.id!==app.pid)
  const [screen]=sizes[0]
  const engine=async()=>click(screen-140,27)
  async function idleSwitch(go){
    await engine()
    await click(screen-165,go?103:70)
    const target=go?'gcode':'node'
    await until(async()=>{
      const rows=await children()
      if(!rows.some(r=>r.name===target)||rows.some(r=>r.name===(go?'node':'gcode')))return false
      const [x,y,w,h]=[screen-(go?173:220),12,32,28].map(v=>Math.round(v*scale))
      const frame=await ask('shot',{boxes:[[x,y,w,h,0x25a575,16]]})
      return frame.counts[0]>5
    },target+' 进程与连接状态')
    assert.equal((await ask('window')).hwnd,win.hwnd)
    await wait(550)
  }
  async function sendDraft(label,n){
    const file=join(out,'draft-'+n+'.png')
    await wait(260)
    await ask('shot',{file})
    const img=loadPNG(file)
    const [x,,w]=spec('new')['#sendBtn'].rect
    const from=spec('new')['#draft'].rect[1]
    const rect=bounds(img,[x,from,x+w,sizes[0][1]-40].map(v=>Math.round(v*scale)),c=>c<65)
    assert.ok(rect,'没有可发送的草稿')
    await click(x+w/2,rect[3]/scale-w/2)
    await until(()=>requests===n,label+' 草稿实际送达')
    assert.equal(sent[n-1],label)
    await wait(650)
  }
  try{
    await ask('own',{id:app.pid})
    win=await until(()=>ask('window'),'窗口句柄')
    assert.equal(win.id,app.pid)
    assert.ok(win.hwnd && win.path.toLowerCase()===exe.toLowerCase())
    assert.equal(win.dpi,dpi,'DPI 与 HTML 基线不一致')
    scale=win.dpi/96
    await size(...sizes[0])
    await until(()=>files().filter(f=>idOf(f)==='task0').length>=2,'恢复历史')
    await wait(750)
    await newTask()
    await sweep('new')
    const resumed=await activate('.continue','new','继续上次任务')
    assert.equal(resumed,'task0')
    assert.equal(requests,0,'历史不能自动重发')
    checks.push('继续上次任务恢复了同一会话，未重放请求')
    // 历史审批不可重放。通过本机模型在新会话发起相同的真实编辑请求。
    const pendingId=await newTask(resumed)
    await sweep('pending')
    await hit('.patch summary')
    const folded=await snap('folded')
    const [fx,fy,fw,fh]=spec('folded')['.decision .primary'].rect
    assert.ok(bounds(folded,[fx,fy,fx+fw,fy+fh].map(v=>Math.round(v*scale)),c=>c<60),'差异未折叠')
    checks.push('整行折叠后保留有效审批')
    await hit('.patch summary')
    await hit('.tabs button:last-child')
    const trace=await snap('trace')
    const [x,y,w]=spec('trace')['.event button'].rect
    // 轨迹事件数随真实工具记录而变，在“查看差异”列内找完整的按钮上边框。
    let top
    for(let j=Math.round((y-75)*scale);j<Math.round((y+150)*scale);j++){
      const v=trace.data[(j*trace.width+Math.round((x+w/2)*scale))*4+1]
      if(Math.abs(v-220)>3)continue
      let count=0
      for(let i=Math.round((x+10)*scale);i<(x+w-10)*scale;i++)
        if(Math.abs(trace.data[(j*trace.width+i)*4+1]-220)<=3)count++
      if(count>50*scale){top=j/scale;break}
    }
    assert.ok(top,'无法定位查看差异')
    await click(x+w/2,top+17)
    await wait(250)
    const located=await ask('shot',{boxes:[[...(spec('pending')['.decision .primary'].rect.map(v=>Math.round(v*scale))),0x242427,15]]})
    assert.ok(located.counts[0]>400*scale*scale,'未定位原审批')
    checks.push('轨迹返回原差异')
    await hit('.navfoot button:last-child')
    const settings=await snap('settings')
    const rect=bounds(settings,[0,0,settings.width,settings.height],g=>g>248)
    assert.ok(rect,'缺少设置框')
    await click(rect[2]/scale-38,rect[1]/scale+36)
    const current=(await children()).find(r=>r.name==='node')
    assert.ok(current)
    await engine()
    await click(screen-165,103)
    await wait(350)
    assert.ok((await children()).some(r=>r.id===current.id))
    await ask('shot',{file:join(out,'busy.png')})
    await engine()
    await decide(false)
    checks.push('忙时未换进程，原审批仍能拒绝')
    await newTask(pendingId)
    await decide(true)
    assert.equal(requests,6)
    await hit('#draft','allow')
    await ask('input',{text:'TS 未发送'})
    await idleSwitch(true)
    await hit('#draft','new')
    await ask('input',{text:'Go 独立草稿'})
    await sendDraft('Go 独立草稿',7)
    await idleSwitch(false)
    await sendDraft('TS 未发送',8)
    checks.push('同窗 TS → Go → TS，模型收到各自的独立草稿')
    assert.equal(sha(join(resolve(exe,'..'),'nsh/bundle.nshc')),build)
  } catch(error) {
    await ask('shot',{file:join(out,'failure.png')}).catch(()=>{})
    throw error
  } finally {
    save(join(out,'capture.json'),{win,frames,checks,build,requests})
    try{
      if(app.exitCode===null){
        await ask('close').catch(()=>{})
        await Promise.race([exit,wait(1800)])
        if(app.exitCode===null)app.kill()
      }
      await exit
    } finally {
      await close()
      server.closeAllConnections()
      server.close()
      rmSync(dir,{recursive:true,force:true,maxRetries:5})
    }
  }
}
