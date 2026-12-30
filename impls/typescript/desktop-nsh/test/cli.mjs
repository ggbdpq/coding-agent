import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { watch } from "../lifetime.ts";
import { connect, readEvents } from "../tcode.ts";

async function until(check) {
  const end = Date.now()+12000;
  while (Date.now()<end) {
    const result = check();
    if (result) return result;
    await sleep(20);
  }
  throw Error("等待超时 "+String(check));
}

test("同一桌面契约对比两端事件、模型请求、写入和重启恢复",async t=>{
  const result={};
  await t.test("TypeScript",async t=>{result.ts=await exercise(t,false)});
  await t.test("Go",async t=>{result.go=await exercise(t,true)});
  assert.ok(result.ts && result.go);
  assert.deepEqual(result.go,result.ts);
});

async function exercise(t,go){
  const base = mkdtempSync(join(tmpdir(),"tcode 离线 "));
  const data = join(base,"data"), project = join(base,"项目 A"), key = randomUUID();
  mkdirSync(project);
  execFileSync("git",["init","-q"],{cwd:project,windowsHide:true});
  const exe=go ? resolve(process.env.GCODE_EXE || ".nsh/gcode.exe") : process.execPath;
  const prefix=go ? [] : [resolve("../bin/tcode.js")];
  const env = {TCODE_DATA_DIR:data,TCODE_KEYSTORE:"off",GCODE_DATA_DIR:data,GCODE_KEYSTORE:"off",HOME:base,USERPROFILE:base};
  for (const k of ["PATH","SystemRoot","TEMP","TMP","ComSpec"]) if(process.env[k]) env[k]=process.env[k];
  const calls = [];
  let lastMessages=[];
  const model = createServer(async(req,res)=>{
    let body="";
    for await (const chunk of req) body+=chunk;
    const {messages,tools} = JSON.parse(body);
    lastMessages=messages;
    const user = tools ? messages.findLast(m=>m.role==="user").content : "compact";
    calls.push(user);
    if(user==="error") return res.writeHead(400).end(key);
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    const send = delta=>res.write("data: "+JSON.stringify({choices:[{delta}]})+"\n\n");
    if(user.startsWith("write") && messages.at(-1).role==="user") {
      send({tool_calls:[{index:0,id:"reused",function:{name:"write",arguments:JSON.stringify({file_path:user+".txt",content:"approved"})}}]});
    } else {
      send({content:"中文😀"});
      if(user.startsWith("wait")) await sleep(1200);
      send({content:"完成 "+user});
      res.write('data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7}}\n\n');
    }
    res.end("data: [DONE]\n\n");
  });
  let state, client, root, child, stop, failed=false, trace;
  const events=[];
  const publish = s=>{state=s;};
  async function close(){
    if(!child) return;
    const exited = child.exitCode===null && child.signalCode===null ? once(child,"close") : null;
    trace?.abort();
    client?.close();
    stop();
    await exited;
    assert.ok(child.exitCode!==null || child.signalCode!==null);
    child = null;
  }
  t.after(async()=>{
    await close();
    model.closeAllConnections();
    model.close();
    rmSync(base,{recursive:true,force:true,maxRetries:5});
  });
  model.listen(0,"127.0.0.1");
  await once(model,"listening");
  async function start(){
    state=undefined;
    root=undefined;
    assert.ok(existsSync(exe),"请先构建 .nsh/gcode.exe");
    child=spawn(exe,[...prefix,"web","--desktop"],{env,cwd:base,windowsHide:true});
    const lines=createInterface({input:child.stdout});
    stop=watch({kill:()=>child.kill(),on(k,f){
      if(k==="stdout") lines.on("line",f);
      else if(k==="stderr") child.stderr.on("data",f);
      else child.on("exit",f);
    }},url=>{root=url;client=connect(root,publish)},()=>{failed=true});
    await until(()=>state?.online);
    assert.equal(failed,false);
  }
  const send = text=>client.act({kind:"send",text});
  const idle = ()=>until(()=>state.online&&!state.busy);
  const post = async(path,body)=>(await fetch(root+path,{method:"POST",redirect:"error",body:JSON.stringify(body)})).status;
  await start();
  assert.equal(state.ready,false);
  assert.equal(state.project,"");
  const get=async path=>(await fetch(root+path,{redirect:"error"})).json();
  assert.equal(await post("send",[]),400);
  assert.equal(await post("send",{text:"cold"}),409);
  assert.equal(await post("runtime/prepare",{}),200);
  assert.equal(await post("workspace",{workspace:project}),409);
  assert.equal(await post("runtime/cancel",{}),200);
  assert.equal(await post("session/select",{id:"unknown"}),409);
  await client.act({kind:"project",path:project});
  const cfg={endpoint:"http://127.0.0.1:"+model.address().port+"/v1",name:"offline",protocol:"openai",limit:32000};
  await client.act({kind:"model",model:cfg,key});
  assert.ok(state.ready);
  // 用两个独立的本地档案验证工作台切换后的状态回读。
  for (const name of ["offline","backup"]) {
    assert.equal(await post("model-profiles/save",{name,model:name,baseUrl:cfg.endpoint,
      protocol:cfg.protocol,contextLimit:cfg.limit,apiKey:key}),200);
  }
  for (const value of [true,false]) {
    await client.act({kind:"yolo",value});
    assert.equal(state.yolo,value);
    assert.equal((await get("state")).yolo,value);
  }
  const original=state.profiles.find(p=>p.name==="offline");
  assert.ok(original?.hasApiKey);
  assert.notEqual(state.profile,original.id);
  await client.act({kind:"profile",id:original.id});
  assert.equal(state.profile,original.id);
  assert.equal(state.model.name,cfg.name);
  assert.equal((await get("state")).activeModelProfileId,original.id);

  assert.equal(await post("config",{baseUrl:cfg.endpoint+"/elsewhere"}),400);
  assert.equal(await post("queue",{id:"!"}),400);
  assert.equal(await post("queue/cancel",{id:"stale"}),404);
  assert.equal(await post("session/select",{id:"unknown"}),400);
  trace=new AbortController();
  const stream=await fetch(root+"events",{signal:trace.signal,redirect:"error"});
  let seq;
  const reading=readEvents(stream.body,e=>{
    if (e.type==="hello") {seq=e.state.seq; return}
    assert.equal(e.seq,++seq);
    if(e.type==="state") {assert.equal(e.state.seq,seq);return}
    assert.equal(e.sessionId,first);
    events.push([e.type,e.name,e.tool,e.reason,e.call_id,e.delta,e.prompt_tokens,e.completion_tokens]);
  }).catch(err=>{if(err.name!=="AbortError")return err});
  await assert.rejects(client.act({kind:"model",model:{...cfg,endpoint:cfg.endpoint+"/other"},key:""}),/密钥/);
  const first = state.session;
  await send("wait1");
  await until(()=>state.rows.at(-1)?.text==="中文😀");
  assert.ok(state.busy);
  const old = (await (await fetch(root+"state")).json()).queueOwner;
  assert.equal(await post("runtime/prepare",{}),409);
  assert.equal(await post("send",{text:"duplicate"}),409);
  await client.act({kind:"queue",text:"q1"});
  assert.ok(state.queued);
  assert.equal(await post("queue",{...old,id:state.queued.id,text:"q1"}),200);
  assert.equal(await post("queue",{...old,id:state.queued.id,text:"changed"}),409);
  assert.equal(await post("queue",{...old,id:"second",text:"q1"}),409);
  await idle();
  assert.equal(calls.filter(x=>x==="q1").length,1);
  assert.equal(state.input,22);
  client.close();
  state=undefined;
  client=connect(root,publish);
  await until(()=>state?.online);
  assert.equal(state.input,22);
  assert.equal(state.rows.filter(r=>r.text==="中文😀完成 q1").length,1);
  await send("wait2");
  assert.equal(await post("queue",{...old,id:"stale",text:"stale"}),409);
  await client.act({kind:"queue",text:"q2"});
  await client.act({kind:"cancel",id:state.queued.id});
  await idle();
  assert.ok(!calls.includes("q2")&&!calls.includes("stale"));
  for (const choice of ["allow","deny","stop"]) {
    const user="write"+choice;
    await send(user);
    const {id}=await until(()=>state.pending[0]);
    assert.equal(await post("runtime/prepare",{}),409);
    assert.equal(await post("permission",{id,decision:"invalid"}),404);
    if(choice==="stop") {
      await client.act({kind:"queue",text:"must not run"});
      await client.act({kind:"stop"});
      await idle();
      assert.equal(await post("permission",{id,decision:"allow"}),404);
    } else {
      await client.act({kind:"answer",id,choice});
      await idle();
      assert.equal(await post("permission",{id,decision:"allow"}),404);
    }
    const file=join(project,user+".txt");
    if(choice==="allow") assert.equal(readFileSync(file,"utf8"),"approved");
    else assert.ok(!existsSync(file));
    assert.equal(state.pending.length,0);
  }
  await send("error");
  await idle();
  assert.equal(state.status,"执行失败");
  assert.ok(!JSON.stringify(state).includes(key) && !JSON.stringify(state).includes(root));
  await send("after");
  await idle();
  for(const [index,m] of lastMessages.entries()) {
    if(!m.tool_calls?.length) continue;
    assert.equal(lastMessages[index+1]?.role,"tool");
    assert.equal(lastMessages[index+1]?.tool_call_id,"reused");
  }
  assert.equal(state.rows.at(-1).text,"中文😀完成 after");
  assert.ok(state.tools.includes("read"));
  await client.act({kind:"changes"});
  assert.ok(state.changes.files.some(f=>f.path==="writeallow.txt"));
  await until(()=>events.filter(e=>e[0]==="turn_end").length===8);
  trace.abort();
  assert.ifError(await reading);
  assert.ok(!calls.includes("must not run"));
  const totals=await get("usage");
  assert.equal(totals.inputTokens,state.input);
  assert.equal(totals.outputTokens,state.output);
  assert.equal(await post("memory",{content:"长期偏好"}),200);
  assert.deepEqual(await get("memory"),{content:"长期偏好"});
  assert.equal(await post("memory/clear",{}),200);
  assert.equal(await post("memory",{content:"新偏好"}),200);
  await client.act({kind:"rename",id:first,title:"第一会话"});
  await client.act({kind:"new"});
  assert.notEqual(state.session,first);
  assert.equal(state.rows.length,0);
  await client.act({kind:"select",id:first});
  assert.equal(state.title,"第一会话");
  // 切到空目录后重启，验证第一次快照就能列出别的项目，不需要先激活它。
  const source=state.project;
  const other=join(base,"项目 B");
  mkdirSync(other);
  await client.act({kind:"project",path:other});
  const target=state.project;
  assert.notEqual(target,source);
  await close();
  await start();
  assert.equal(state.project,target);
  const otherThreads=state.projects.find(p=>p.path===source)?.sessions;
  assert.ok(Array.isArray(otherThreads),"桌面快照缺少非活动项目的会话摘要");
  const summary=otherThreads.find(s=>s.id===first);
  assert.deepEqual(Object.keys(summary).sort(),["id","mtime","title"]);
  assert.equal(summary.title,"第一会话");
  assert.ok(!state.sessions.some(s=>s.id===first));
  const preview=()=>state.projects.find(p=>p.path===source).sessions.find(s=>s.id===first);
  const current=state.session;
  const dir=join(data,"sessions");
  const logs=()=>readdirSync(dir).filter(f=>f.endsWith(".jsonl")).sort().map(f=>[f,readFileSync(join(dir,f),"utf8")]);
  const before=logs();
  assert.equal(await post("session/rename",{id:first,workspace:target,title:"错误项目"}),400);
  assert.equal(await post("session/rename",{id:first,workspace:source,title:"  "}),400);
  const pin={kind:"pin",workspace:source,id:first,pinned:true};
  assert.equal(await post("session/pin",{workspace:target,id:first,pinned:true}),400);
  assert.equal(await post("session/pin",{workspace:source,id:first,pinned:"false"}),400);
  await client.act(pin);
  assert.equal(preview().pinned,true);
  assert.equal(state.project,target);
  assert.equal(state.session,current);
  assert.deepEqual(logs(),before,"固定不应改写消息");
  await client.act({kind:"rename",workspace:source,id:first,title:"跨项目标题"});
  assert.equal(preview().title,"跨项目标题");
  assert.equal(await post("session/archive",{workspace:target,id:first,archived:true}),400);
  assert.equal(await post("session/archive",{workspace:source,id:first,archived:"false"}),400);
  await client.act({kind:"archive",workspace:source,id:first,archived:true});
  assert.equal(preview().archived,true);
  assert.equal(state.project,target);
  assert.equal(state.session,current);
  assert.deepEqual(logs(),before,"跨项目改名、归档不得改写会话日志");
  await close();
  await start();
  assert.equal(state.project,target);
  assert.equal(preview().title,"跨项目标题");
  assert.equal(preview().pinned,true);
  assert.equal(preview().archived,true);
  await client.act({kind:"project",path:source});
  assert.notEqual(state.session,first,"不应自动打开已归档会话");
  assert.equal(state.sessions.find(s=>s.id===first).archived,true);
  const blank=state.session;
  await client.act({kind:"archive",workspace:source,id:first,archived:false});
  assert.equal(state.session,blank);
  assert.ok(!state.sessions.find(s=>s.id===first).archived);
  assert.equal(state.sessions.find(s=>s.id===first).pinned,true);
  assert.ok(!state.sessions.find(s=>s.id===blank)?.pinned);
  const beforeUnpin=logs();
  await client.act({...pin,pinned:false});
  assert.ok(!state.sessions.find(s=>s.id===first).pinned);
  assert.equal(state.session,blank);
  assert.deepEqual(logs(),beforeUnpin);
  await client.act({kind:"rename",workspace:source,id:first,title:"第一会话"});
  await client.act({kind:"project",path:target});
  await close();
  await start();
  assert.ok(!preview().archived);
  assert.ok(!preview().pinned);
  await client.act({kind:"select",workspace:source,id:first});
  assert.equal(state.project,source);
  assert.equal(state.session,first);
  assert.equal(state.title,"第一会话");
  assert.deepEqual(state.projects.find(p=>p.path===target)?.sessions,[]);
  const usage=state.input;
  await client.act(pin);
  await close();
  await start();
  assert.equal(state.session,first);
  assert.equal(state.sessions.find(s=>s.id===first).pinned,true);
  await client.act({...pin,pinned:false});
  await close();
  const pins=join(dir,"pinned.json");
  const oldPins=readFileSync(pins);
  writeFileSync(pins,"{");
  await start();
  assert.ok(state.warning.includes("固定"));
  assert.equal(await post("session/pin",{id:first,workspace:source,pinned:true}),500);
  assert.equal(readFileSync(pins,"utf8"),"{");
  await close();
  writeFileSync(pins,oldPins);
  // 即使启动时自动恢复了会话，也不能用空索引覆盖损坏的归档文件。
  const index=join(dir,"archived.json");
  const saved=readFileSync(index);
  writeFileSync(index,"{");
  await start();
  assert.ok(state.warning.includes("归档"));
  assert.equal(await post("session/archive",{id:state.session,workspace:source,archived:true}),500);
  assert.equal(readFileSync(index,"utf8"),"{");
  await close();
  writeFileSync(index,saved);
  for(let i=0;i<2;i++){
    await start();
    assert.equal(state.session,first);
    assert.equal(state.input,usage);
    assert.equal(state.rows.at(-1).text,"中文😀完成 after");
    assert.equal((await get("memory")).content,"新偏好");
    assert.deepEqual(await get("usage"),totals);
    if(i===1){
      assert.equal(await post("memory/clear",{}),200);
      assert.equal(await post("command",{line:"/memory 记住中文"}),200);
      assert.match((await get("memory")).content,/\[m1\] 记住中文 \[manual\|/);
      assert.equal(await post("command",{line:"/memory forget m1"}),200);
      assert.ok(!(await get("memory")).content.includes("记住中文"));
      await client.act({kind:"command",line:"/plan"});
      assert.equal(state.plan,true);
      await assert.rejects(client.act({kind:"revert",path:"writeallow.txt"}));
      assert.equal((await get("state")).planMode,true);
      await send("writeplan");
      await idle();
      assert.ok(!existsSync(join(project,"writeplan.txt")));
      await client.act({kind:"command",line:"/plan"});
      assert.equal(state.plan,false);
      assert.equal((await get("state")).planMode,false);
      await send("writeundo");
      const {id}=await until(()=>state.pending[0]);
      await client.act({kind:"answer",id,choice:"allow"});
      await idle();
      const path="writeundo.txt";
      assert.equal(readFileSync(join(project,path),"utf8"),"approved");
      await client.act({kind:"changes"});
      assert.ok(state.changes.files.some(f=>f.path===path && f.revertable));
      await client.act({kind:"revert",path});
      assert.ok(!existsSync(join(project,path)));
      assert.ok(!state.changes.files.some(f=>f.path===path));
      assert.equal(await post("config",{beforeTurn:"echo before > before.log",afterTurn:"echo after > after.log"}),200);
      await send("hooks");
      await idle();
      assert.match(readFileSync(join(project,"before.log"),"utf8"),/before/);
      assert.match(readFileSync(join(project,"after.log"),"utf8"),/after/);
      assert.equal(await post("command",{line:"/compact"}),200);
      assert.ok((await get("state")).messages.some(m=>m.content?.includes("完成 compact")));
      assert.equal(await post("command",{line:"/exit"}),200);
      await until(()=>child.exitCode===0);
    }
    await close();
  }
  for(const text of ["resume first","resume second"]){
    const repl=spawn(exe,prefix,{cwd:project,env,windowsHide:true});
    let stdout="";
    repl.stdout.setEncoding("utf8").on("data",s=>stdout+=s);
    repl.stderr.resume();
    const done=once(repl,"close");
    const prompt=go?"gcode❯":"tcode❯";
    try{
      await until(()=>stdout.split(prompt).length===2);
      repl.stdin.write("/resume 1\n");
      await until(()=>stdout.includes("已恢复") && stdout.split(prompt).length===3);
      repl.stdin.write(text+"\n");
      await until(()=>stdout.split(prompt).length===4);
      assert.equal(calls.at(-1),text);
      assert.ok(lastMessages.some(m=>m.content?.includes("完成 compact")));
      assert.equal(lastMessages.filter(m=>m.content==="resume first").length,1);
      repl.stdin.write("/exit\n");
      await until(()=>repl.exitCode===0);
    } finally {
      if(repl.exitCode===null) repl.kill();
      await done;
    }
  }
  return {events,calls,totals,usage,content:readFileSync(join(project,"writeallow.txt"),"utf8")};
}
